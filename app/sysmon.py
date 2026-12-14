"""Lightweight zero-dependency system resource monitor (CPU, RAM, GPU/VRAM, Ollama).

Uses native Windows ctypes APIs on Windows, sysctl/vm_stat/ps on macOS, /proc on Linux,
nvidia-smi for NVIDIA GPU/VRAM stats (plus Apple Silicon Unified Memory detection on macOS),
and Ollama /api/ps for loaded models.
"""

from __future__ import annotations

import ctypes
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from typing import Optional

from .config import OLLAMA_BASE_URL

_last_cpu_times: Optional[tuple[int, int, int]] = None
_mac_chip_name: Optional[str] = None
_cache_ts: float = 0.0
_cache_data: Optional[dict] = None


def _read_cpu_percent() -> float:
    global _last_cpu_times
    if os.name == "nt":
        class FILETIME(ctypes.Structure):
            _fields_ = [("dwLowDateTime", ctypes.c_uint32), ("dwHighDateTime", ctypes.c_uint32)]

        idle, kernel, user = FILETIME(), FILETIME(), FILETIME()
        if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
            return 0.0

        def _to_int(ft: FILETIME) -> int:
            return (ft.dwHighDateTime << 32) | ft.dwLowDateTime

        cur = (_to_int(idle), _to_int(kernel), _to_int(user))
        prev = _last_cpu_times
        _last_cpu_times = cur
        if prev is None:
            return 0.0
        d_idle = cur[0] - prev[0]
        d_total = (cur[1] - prev[1]) + (cur[2] - prev[2])
        if d_total <= 0:
            return 0.0
        busy = max(0.0, min(100.0, (1.0 - (d_idle / d_total)) * 100.0))
        return round(busy, 1)

    if sys.platform == "darwin":
        try:
            res = subprocess.run(["ps", "-A", "-o", "%cpu"], capture_output=True, text=True, timeout=1.5)
            if res.returncode == 0:
                total = sum(float(x) for x in res.stdout.splitlines()[1:] if x.strip().replace(".", "", 1).isdigit())
                cores = max(1, os.cpu_count() or 1)
                return round(max(0.0, min(100.0, total / cores)), 1)
        except Exception:
            pass

    if hasattr(os, "getloadavg"):
        try:
            load1, _, _ = os.getloadavg()
            cores = max(1, os.cpu_count() or 1)
            return round(max(0.0, min(100.0, (load1 / cores) * 100.0)), 1)
        except Exception:
            pass
    return 0.0


def _read_ram() -> dict:
    if os.name == "nt":
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_uint32),
                ("dwMemoryLoad", ctypes.c_uint32),
                ("ullTotalPhys", ctypes.c_uint64),
                ("ullAvailPhys", ctypes.c_uint64),
                ("ullTotalPageFile", ctypes.c_uint64),
                ("ullAvailPageFile", ctypes.c_uint64),
                ("ullTotalVirtual", ctypes.c_uint64),
                ("ullAvailVirtual", ctypes.c_uint64),
                ("ullAvailExtendedVirtual", ctypes.c_uint64),
            ]

        st = MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
            return {"used_gb": 0.0, "total_gb": 0.0, "percent": 0.0}
        total = st.ullTotalPhys / (1024 ** 3)
        used = (st.ullTotalPhys - st.ullAvailPhys) / (1024 ** 3)
        pct = (used / total * 100.0) if total > 0 else 0.0
        return {"used_gb": round(used, 2), "total_gb": round(total, 2), "percent": round(pct, 1)}

    if sys.platform == "darwin":
        try:
            mem_bytes = int(subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=1.5).strip())
            vm_out = subprocess.check_output(["vm_stat"], text=True, timeout=1.5)
            ps_m = re.search(r"page size of (\d+) bytes", vm_out)
            page_size = int(ps_m.group(1)) if ps_m else 4096
            pages = {}
            for line in vm_out.splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    num = v.strip().rstrip(".")
                    if num.isdigit():
                        pages[k.strip().lower()] = int(num)
            used_pages = (
                pages.get("pages active", 0)
                + pages.get("pages wired down", 0)
                + pages.get("pages occupied by compressor", 0)
            )
            total = mem_bytes / (1024 ** 3)
            used = min(total, (used_pages * page_size) / (1024 ** 3))
            pct = (used / total * 100.0) if total > 0 else 0.0
            return {"used_gb": round(used, 2), "total_gb": round(total, 2), "percent": round(pct, 1)}
        except Exception:
            return {"used_gb": 0.0, "total_gb": 0.0, "percent": 0.0}

    if os.path.exists("/proc/meminfo"):
        try:
            info = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as fh:
                for line in fh:
                    parts = line.split()
                    if len(parts) >= 2 and parts[1].isdigit():
                        info[parts[0].rstrip(":")] = int(parts[1])
            total_kb = info.get("MemTotal", 0)
            avail_kb = info.get("MemAvailable", info.get("MemFree", 0))
            if total_kb > 0:
                total = total_kb / (1024 ** 2)
                used = max(0.0, (total_kb - avail_kb) / (1024 ** 2))
                return {"used_gb": round(used, 2), "total_gb": round(total, 2), "percent": round(used / total * 100.0, 1)}
        except Exception:
            pass
    return {"used_gb": 0.0, "total_gb": 0.0, "percent": 0.0}


def _read_gpu(ram_stats: Optional[dict] = None) -> dict:
    global _mac_chip_name
    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            res = subprocess.run(
                [smi, "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                timeout=2,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if res.returncode == 0 and res.stdout.strip():
                parts = [p.strip() for p in res.stdout.strip().splitlines()[0].split(",")]
                name = parts[0]
                util = float(parts[1])
                v_used = float(parts[2]) / 1024.0
                v_total = float(parts[3]) / 1024.0
                v_pct = (v_used / v_total * 100.0) if v_total > 0 else 0.0
                temp = int(float(parts[4])) if len(parts) > 4 and parts[4].replace(".", "", 1).isdigit() else None
                return {
                    "available": True,
                    "name": name,
                    "percent": round(util, 1),
                    "vram_used_gb": round(v_used, 2),
                    "vram_total_gb": round(v_total, 2),
                    "vram_percent": round(v_pct, 1),
                    "temp_c": temp,
                }
        except Exception:
            pass

    if sys.platform == "darwin":
        if _mac_chip_name is None:
            try:
                _mac_chip_name = subprocess.check_output(
                    ["sysctl", "-n", "machdep.cpu.brand_string"], text=True, timeout=1.5
                ).strip() or "Apple Metal GPU"
            except Exception:
                _mac_chip_name = "Apple Metal GPU"
        if "apple" in _mac_chip_name.lower():
            ram = ram_stats or {"used_gb": 0.0, "total_gb": 0.0, "percent": 0.0}
            return {
                "available": True,
                "name": f"{_mac_chip_name} (Metal Unified)",
                "percent": ram.get("percent", 0.0),
                "vram_used_gb": ram.get("used_gb", 0.0),
                "vram_total_gb": ram.get("total_gb", 0.0),
                "vram_percent": ram.get("percent", 0.0),
                "temp_c": None,
            }

    return {"available": False, "name": "No dedicated GPU", "percent": 0.0, "vram_used_gb": 0.0, "vram_total_gb": 0.0, "vram_percent": 0.0, "temp_c": None}


def _read_ollama_loaded() -> list[str]:
    try:
        with urllib.request.urlopen(f"{OLLAMA_BASE_URL}/api/ps", timeout=1.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return [m.get("name", "") for m in data.get("models", []) if m.get("name")]
    except Exception:
        return []


def get_system_stats() -> dict:
    """Return cached (1.5s TTL) CPU, RAM, GPU/VRAM, and loaded Ollama model stats."""
    global _cache_ts, _cache_data
    now = time.monotonic()
    if _cache_data is not None and (now - _cache_ts) < 1.0:
        return _cache_data
    ram = _read_ram()
    data = {
        "cpu": {"percent": _read_cpu_percent(), "cores": os.cpu_count() or 1},
        "ram": ram,
        "gpu": _read_gpu(ram),
        "ollama_loaded": _read_ollama_loaded(),
    }
    _cache_ts = now
    _cache_data = data
    return data
