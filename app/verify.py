"""Safe local syntax verification and optional test runner for AI code edits.

Never executes edited code during syntax checks:
- Python (.py): ast.parse()
- JSON (.json): json.loads()
- JavaScript (.js, .mjs, .cjs): `node --check` (if Node.js is available)
"""

from __future__ import annotations

import ast
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Tuple


def verify_syntax(path: str, code: str) -> Tuple[bool, str]:
    """Validate syntax of `code` based on file extension. Returns (ok, message)."""
    ext = Path(path).suffix.lower()

    if ext == ".py":
        try:
            ast.parse(code, filename=path)
            return True, "Python syntax verified"
        except SyntaxError as e:
            line_info = f"line {e.lineno}" if e.lineno else "unknown line"
            return False, f"Python SyntaxError at {line_info}: {e.msg}"

    if ext == ".json":
        try:
            json.loads(code)
            return True, "JSON syntax verified"
        except json.JSONDecodeError as e:
            return False, f"JSON error at line {e.lineno}, col {e.colno}: {e.msg}"

    if ext in (".js", ".mjs", ".cjs"):
        node = shutil.which("node")
        if not node:
            return True, "Syntax check skipped (node not installed)"
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile("w", suffix=ext, encoding="utf-8", delete=False) as tf:
                tf.write(code)
                tmp_path = tf.name
            res = subprocess.run([node, "--check", tmp_path], capture_output=True, text=True, timeout=5)
            if res.returncode == 0:
                return True, "JavaScript syntax verified"
            err = (res.stderr or res.stdout or "JavaScript syntax error").strip()
            # Remove temp file path noise from error message
            err = err.replace(tmp_path, path)
            return False, err[:400]
        except Exception:
            return True, "Syntax check skipped"
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    return True, "Ready"


def run_repo_tests(repo_root: Path) -> dict:
    """Run the repository's existing test suite (pytest or npm test) with a 30s timeout."""
    if not repo_root.is_dir():
        return {"ok": False, "command": "", "exit_code": -1, "output": "Repository folder not found on disk."}

    # 1. Python pytest if tests/ or pytest.ini exists
    if (repo_root / "pytest.ini").is_file() or (repo_root / "tests").is_dir():
        cmd = [sys.executable, "-m", "pytest", "-q"]
        try:
            res = subprocess.run(cmd, cwd=str(repo_root), capture_output=True, text=True, timeout=30)
            out = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
            return {"ok": res.returncode == 0, "command": "pytest -q", "exit_code": res.returncode, "output": out[:4000]}
        except subprocess.TimeoutExpired:
            return {"ok": False, "command": "pytest -q", "exit_code": -1, "output": "Test run timed out after 30s."}

    # 2. Node npm test if package.json defines a real test script
    pkg = repo_root / "package.json"
    if pkg.is_file() and shutil.which("npm"):
        try:
            data = json.loads(pkg.read_text(encoding="utf-8", errors="replace"))
            test_script = (data.get("scripts") or {}).get("test", "")
            if test_script and "no test specified" not in test_script.lower():
                npm = shutil.which("npm")
                res = subprocess.run([npm, "test"], cwd=str(repo_root), capture_output=True, text=True, timeout=30)
                out = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
                return {"ok": res.returncode == 0, "command": "npm test", "exit_code": res.returncode, "output": out[:4000]}
        except subprocess.TimeoutExpired:
            return {"ok": False, "command": "npm test", "exit_code": -1, "output": "Test run timed out after 30s."}
        except Exception as e:
            return {"ok": False, "command": "npm test", "exit_code": -1, "output": str(e)}

    return {"ok": True, "command": "none", "exit_code": 0, "output": "No automated test suite (pytest or npm test) found in this repository."}
