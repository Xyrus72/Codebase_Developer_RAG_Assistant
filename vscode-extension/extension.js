const vscode = require("vscode");
const http = require("http");
const https = require("https");
const net = require("net");
const os = require("os");
const path = require("path");
const fs = require("fs");
const { spawn, spawnSync } = require("child_process");

const BACKEND_DIR = path.join(os.homedir(), ".xyrus-backend");
const STATE_FILE = path.join(BACKEND_DIR, ".xyrus-state.json");

let serverProc = null;
let activePort = null;
let runTerminal = null;
let fullPanel = null;
let sidebarProvider = null;
let outputChannel = null;
let setupInProgress = false;
let setupLogs = [];
let setupStage = "";
let openPromise = null;

function log(msg) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel("Xyrus Setup & Server");
  }
  outputChannel.appendLine(line);
  setupLogs.push(line);
  if (setupLogs.length > 160) setupLogs = setupLogs.slice(-160);
  broadcastSetupProgress();
}

function getConfig() {
  const cfg = vscode.workspace.getConfiguration("xyrus");
  return {
    port: cfg.get("port", 8000),
    repoUrl: cfg.get("repoUrl", "https://github.com/Xyrus72/Codebase_Developer_RAG_Assistant.git"),
  };
}

function readSavedState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) || {};
    }
  } catch (_) {}
  return {};
}

function writeSavedState(patch) {
  try {
    fs.mkdirSync(BACKEND_DIR, { recursive: true });
    const next = { ...readSavedState(), ...patch };
    fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2), "utf8");
  } catch (_) {}
}

/* ===================================================== Cross-platform PATH & Binary Discovery */

function buildAugmentedEnv(extra = {}) {
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", ...extra };
  const home = os.homedir();
  const extraPaths = [];

  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const progFiles = process.env.ProgramFiles || "C:\\Program Files";
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    extraPaths.push(
      path.join(localApp, "Programs", "Ollama"),
      path.join(localApp, "Microsoft", "WinGet", "Links"),
      path.join(progFiles, "Git", "cmd"),
      path.join(progFiles, "Git", "bin"),
      path.join(localApp, "Programs", "Git", "cmd"),
      sysRoot,
      path.join(sysRoot, "System32")
    );
    for (const ver of ["313", "312", "311", "310"]) {
      extraPaths.push(
        path.join(localApp, "Programs", "Python", `Python${ver}`),
        path.join(localApp, "Programs", "Python", `Python${ver}`, "Scripts"),
        path.join(progFiles, `Python${ver}`),
        path.join(progFiles, `Python${ver}`, "Scripts")
      );
    }
  } else if (process.platform === "darwin") {
    extraPaths.push(
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      "/usr/local/sbin",
      "/Applications/Ollama.app/Contents/Resources",
      path.join(home, "Applications", "Ollama.app", "Contents", "Resources"),
      path.join(home, ".local", "bin"),
      path.join(home, ".pyenv", "shims")
    );
    for (const ver of ["3.13", "3.12", "3.11", "3.10"]) {
      extraPaths.push(`/Library/Frameworks/Python.framework/Versions/${ver}/bin`);
    }
  } else {
    extraPaths.push(
      "/usr/local/bin",
      "/snap/bin",
      path.join(home, ".local", "bin"),
      path.join(home, ".pyenv", "shims")
    );
  }

  const existing = (env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  const merged = [...extraPaths.filter((p) => { try { return fs.existsSync(p); } catch (_) { return false; } }), ...existing];
  const seen = new Set();
  const deduped = [];
  for (const p of merged) {
    const key = process.platform === "win32" ? p.toLowerCase() : p;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(p);
    }
  }
  env.PATH = deduped.join(path.delimiter);
  if (process.platform === "win32") env.Path = env.PATH;
  return env;
}

function buildAllowedRoots() {
  const roots = new Set([BACKEND_DIR, os.homedir()]);
  const folders = vscode.workspace.workspaceFolders || [];
  for (const f of folders) {
    if (f && f.uri && f.uri.fsPath) roots.add(f.uri.fsPath);
  }
  if (process.platform === "win32") {
    for (const code of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
      const drive = `${code}:\\`;
      try {
        if (fs.existsSync(drive)) roots.add(drive);
      } catch (_) {}
    }
  } else if (process.platform === "darwin") {
    for (const p of ["/Users", "/Volumes", "/tmp", "/opt"]) {
      try { if (fs.existsSync(p)) roots.add(p); } catch (_) {}
    }
  } else {
    for (const p of ["/home", "/mnt", "/media", "/tmp", "/opt", "/workspace", "/workspaces"]) {
      try { if (fs.existsSync(p)) roots.add(p); } catch (_) {}
    }
  }
  return Array.from(roots).join(path.delimiter);
}

function macHasXcodeClt() {
  if (process.platform !== "darwin") return true;
  try {
    const r = spawnSync("/usr/bin/xcode-select", ["-p"], { timeout: 2000, stdio: "ignore" });
    return r.status === 0;
  } catch (_) {
    return false;
  }
}

function runQuick(cmd, args, timeout = 4000) {
  try {
    const r = spawnSync(cmd, args, {
      env: buildAugmentedEnv(),
      encoding: "utf8",
      timeout,
      windowsHide: true,
    });
    return { ok: r.status === 0, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim() };
  } catch (_) {
    return { ok: false, stdout: "", stderr: "" };
  }
}

function findPython() {
  const home = os.homedir();
  const candidates = [];

  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const progFiles = process.env.ProgramFiles || "C:\\Program Files";
    for (const ver of ["3.12", "3.11", "3.10", "3.13"]) {
      candidates.push({ cmd: "py", args: [`-${ver}`] });
    }
    candidates.push({ cmd: "py", args: ["-3"] });
    for (const ver of ["312", "311", "310", "313"]) {
      const p1 = path.join(localApp, "Programs", "Python", `Python${ver}`, "python.exe");
      const p2 = path.join(progFiles, `Python${ver}`, "python.exe");
      if (fs.existsSync(p1)) candidates.push({ cmd: p1, args: [] });
      if (fs.existsSync(p2)) candidates.push({ cmd: p2, args: [] });
    }
    candidates.push({ cmd: "python", args: [] }, { cmd: "python3", args: [] });
  } else {
    const prefixes = process.platform === "darwin"
      ? ["/opt/homebrew/bin", "/usr/local/bin"]
      : ["/usr/local/bin", "/usr/bin"];
    for (const dir of prefixes) {
      for (const bin of ["python3.12", "python3.11", "python3.10", "python3.13", "python3"]) {
        const full = path.join(dir, bin);
        if (fs.existsSync(full)) candidates.push({ cmd: full, args: [] });
      }
    }
    if (process.platform === "darwin") {
      for (const ver of ["3.12", "3.11", "3.10", "3.13"]) {
        const fw = `/Library/Frameworks/Python.framework/Versions/${ver}/bin/python3`;
        if (fs.existsSync(fw)) candidates.push({ cmd: fw, args: [] });
      }
      if (macHasXcodeClt() && fs.existsSync("/usr/bin/python3")) {
        candidates.push({ cmd: "/usr/bin/python3", args: [] });
      }
    } else {
      candidates.push({ cmd: "python3.12", args: [] }, { cmd: "python3.11", args: [] }, { cmd: "python3.10", args: [] }, { cmd: "python3", args: [] }, { cmd: "python", args: [] });
    }
  }

  for (const c of candidates) {
    const r = runQuick(
      c.cmd,
      [...c.args, "-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}|{sys.executable}')"],
      4000
    );
    if (!r.ok || !r.stdout.includes("|")) continue;
    const [verStr, exePath] = r.stdout.split("|");
    if (process.platform === "win32" && exePath && exePath.toLowerCase().includes("\\windowsapps\\")) {
      // Verify it's a real interpreter and not the Microsoft Store alias stub
      const venvCheck = runQuick(c.cmd, [...c.args, "-m", "venv", "--help"], 3000);
      if (!venvCheck.ok) continue;
    }
    const [maj, min] = verStr.split(".").map((n) => parseInt(n, 10));
    if (maj === 3 && min >= 10) {
      return { cmd: c.cmd, args: c.args, version: verStr, executable: exePath };
    }
  }
  return null;
}

function findOllama() {
  const home = os.homedir();
  const candidates = [];
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const p = path.join(localApp, "Programs", "Ollama", "ollama.exe");
    if (fs.existsSync(p)) candidates.push(p);
    candidates.push("ollama");
  } else if (process.platform === "darwin") {
    for (const p of [
      "/opt/homebrew/bin/ollama",
      "/usr/local/bin/ollama",
      "/Applications/Ollama.app/Contents/Resources/ollama",
      path.join(home, "Applications", "Ollama.app", "Contents", "Resources", "ollama"),
    ]) {
      if (fs.existsSync(p)) candidates.push(p);
    }
    candidates.push("ollama");
  } else {
    for (const p of ["/usr/local/bin/ollama", "/usr/bin/ollama"]) {
      if (fs.existsSync(p)) candidates.push(p);
    }
    candidates.push("ollama");
  }

  for (const bin of candidates) {
    if (runQuick(bin, ["--version"], 3500).ok) return bin;
  }
  return null;
}

function findGit() {
  if (process.platform === "darwin") {
    for (const p of ["/opt/homebrew/bin/git", "/usr/local/bin/git"]) {
      if (fs.existsSync(p) && runQuick(p, ["--version"], 3000).ok) return p;
    }
    if (!macHasXcodeClt()) return null;
  }
  if (runQuick("git", ["--version"], 3000).ok) return "git";
  return null;
}

function findBrew() {
  if (process.platform !== "darwin") return null;
  for (const p of ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]) {
    if (fs.existsSync(p)) return p;
  }
  return runQuick("brew", ["--version"], 3000).ok ? "brew" : null;
}

function findWinget() {
  if (process.platform !== "win32") return null;
  return runQuick("winget", ["--version"], 3500).ok ? "winget" : null;
}

function getVenvPython() {
  return process.platform === "win32"
    ? path.join(BACKEND_DIR, ".venv", "Scripts", "python.exe")
    : path.join(BACKEND_DIR, ".venv", "bin", "python");
}

/* ===================================================== HTTP & Port Helpers */

function httpGetJson(url, timeoutMs = 1800) {
  return new Promise((resolve) => {
    try {
      const req = http.get(url, { timeout: timeoutMs }, (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          try {
            resolve({ ok: res.statusCode === 200, status: res.statusCode, data: JSON.parse(raw || "{}") });
          } catch (_) {
            resolve({ ok: false, status: res.statusCode, data: null });
          }
        });
      });
      req.on("error", () => resolve({ ok: false, status: 0, data: null }));
      req.on("timeout", () => { req.destroy(); resolve({ ok: false, status: 0, data: null }); });
    } catch (_) {
      resolve({ ok: false, status: 0, data: null });
    }
  });
}

async function checkXyrusServer(port) {
  const res = await httpGetJson(`http://127.0.0.1:${port}/api/status`, 1800);
  if (!res.ok || !res.data || !Array.isArray(res.data.modes) || !res.data.ollama) {
    return null;
  }
  return res.data;
}

async function checkOllamaDaemon() {
  const res = await httpGetJson("http://127.0.0.1:11434/api/tags", 1800);
  if (!res.ok || !res.data) return null;
  const models = Array.isArray(res.data.models) ? res.data.models.map((m) => m.name || "").filter(Boolean) : [];
  return models;
}

function isTcpPortInUse(port) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(700);
    sock.once("connect", () => { sock.destroy(); resolve(true); });
    sock.once("timeout", () => { sock.destroy(); resolve(false); });
    sock.once("error", () => { sock.destroy(); resolve(false); });
    sock.connect(port, "127.0.0.1");
  });
}

async function resolveTargetPort(preferredPort) {
  if (await checkXyrusServer(preferredPort)) return preferredPort;
  if (!(await isTcpPortInUse(preferredPort))) return preferredPort;
  for (let p = preferredPort + 1; p <= preferredPort + 15; p++) {
    if (await checkXyrusServer(p)) return p;
    if (!(await isTcpPortInUse(p))) return p;
  }
  return preferredPort;
}

function postJson(port, endpoint, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: endpoint,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
        timeout: 180000,
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try { resolve({ status: res.statusCode, data: JSON.parse(data || "{}") }); }
          catch (_) { resolve({ status: res.statusCode, data: {} }); }
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(new Error("Request timed out")); });
    req.write(payload);
    req.end();
  });
}

function downloadFileHttps(url, destPath, maxRedirects = 6) {
  return new Promise((resolve, reject) => {
    if (maxRedirects < 0) return reject(new Error("Too many redirects"));
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.get(url, { headers: { "User-Agent": "Xyrus-VSCode-Extension" }, timeout: 120000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).toString();
        return downloadFileHttps(nextUrl, destPath, maxRedirects - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed (HTTP ${res.statusCode}) for ${url}`));
      }
      const file = fs.createWriteStream(destPath);
      res.pipe(file);
      file.on("finish", () => file.close(() => resolve(destPath)));
      file.on("error", (err) => {
        try { fs.unlinkSync(destPath); } catch (_) {}
        reject(err);
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error(`Download timed out for ${url}`)));
  });
}

function spawnLogged(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    log(`$ ${cmd} ${args.join(" ")}`);
    const child = spawn(cmd, args, {
      cwd: opts.cwd || os.homedir(),
      env: buildAugmentedEnv(opts.env || {}),
      windowsHide: true,
      shell: false,
    });
    let lastLine = "";
    const onChunk = (buf) => {
      const text = buf.toString("utf8");
      const lines = text.split(/[\r\n]+/).map((s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim()).filter(Boolean);
      for (const l of lines) {
        if (l !== lastLine) {
          lastLine = l;
          log(l.slice(0, 220));
        }
      }
    };
    if (child.stdout) child.stdout.on("data", onChunk);
    if (child.stderr) child.stderr.on("data", onChunk);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Command exited with code ${code}: ${path.basename(cmd)} ${args.join(" ")}`));
    });
  });
}

/* ===================================================== Environment Status & Backend Readiness */

async function getEnvStatus(port) {
  const py = findPython();
  const git = findGit();
  const ollama = findOllama();
  const ollamaModels = await checkOllamaDaemon();
  const targetPort = activePort || port;
  const serverStatus = await checkXyrusServer(targetPort);
  const hasBackend = fs.existsSync(path.join(BACKEND_DIR, "app", "main.py"));
  return {
    hasPython: Boolean(py),
    pythonVersion: py ? py.version : "",
    hasGit: Boolean(git),
    hasOllama: Boolean(ollama || ollamaModels),
    ollamaUp: Boolean(ollamaModels),
    ollamaModels: ollamaModels || [],
    hasBackend,
    serverUp: Boolean(serverStatus),
    serverStatus,
    backendDir: BACKEND_DIR,
    port: targetPort,
    savedModel: readSavedState().model || "qwen2.5-coder:3b",
  };
}

const CORE_SPEC_CHECK =
  "import importlib.util, sys; mods=('fastapi','uvicorn','pydantic','numpy','faiss','sentence_transformers','rank_bm25','faster_whisper','multipart'); sys.exit(0 if all(importlib.util.find_spec(m) for m in mods) else 1)";

function isBackendReady() {
  const venvPy = getVenvPython();
  if (!fs.existsSync(path.join(BACKEND_DIR, "app", "main.py")) || !fs.existsSync(venvPy)) {
    return false;
  }
  return runQuick(venvPy, ["-c", CORE_SPEC_CHECK], 5000).ok;
}

/* ===================================================== Cross-Platform Auto-Setup Pipeline */

async function ensurePythonInstalled() {
  let py = findPython();
  if (py) {
    log(`Found Python ${py.version} (${py.executable})`);
    return py;
  }

  setupStage = "Installing Python 3.11…";
  log("Python 3.10+ not found. Attempting automatic installation…");

  if (process.platform === "win32") {
    const winget = findWinget();
    if (winget) {
      try {
        await spawnLogged(winget, [
          "install", "-e", "--id", "Python.Python.3.11",
          "--accept-package-agreements", "--accept-source-agreements", "--silent",
        ]);
      } catch (e) {
        log(`winget Python install warning: ${e.message}`);
      }
      py = findPython();
      if (py) return py;
    }

    const archSuffix = process.arch === "arm64" ? "arm64" : "amd64";
    const installerUrl = `https://www.python.org/ftp/python/3.11.9/python-3.11.9-${archSuffix}.exe`;
    const installerPath = path.join(os.tmpdir(), `python-3.11.9-${archSuffix}.exe`);
    log(`Downloading official Python 3.11 installer from python.org…`);
    await downloadFileHttps(installerUrl, installerPath);
    log("Running Python 3.11 silent user installer…");
    await spawnLogged(installerPath, ["/quiet", "InstallAllUsers=0", "PrependPath=1", "Include_test=0"]);
    py = findPython();
    if (py) return py;
  } else if (process.platform === "darwin") {
    const brew = findBrew();
    if (brew) {
      log("Installing python@3.11 via Homebrew…");
      await spawnLogged(brew, ["install", "python@3.11"]);
      py = findPython();
      if (py) return py;
    }

    const pkgUrl = "https://www.python.org/ftp/python/3.11.9/python-3.11.9-macos11.pkg";
    const pkgPath = path.join(os.tmpdir(), "python-3.11.9-macos11.pkg");
    log("Downloading official macOS Python 3.11 universal2 installer…");
    await downloadFileHttps(pkgUrl, pkgPath);
    log("Opening macOS Python installer — complete the installer prompt to continue…");
    await spawnLogged("/usr/bin/open", ["-W", pkgPath]);
    py = findPython();
    if (py) return py;
  }

  throw new Error("Python 3.10+ could not be installed automatically. Install Python 3.11+ from https://www.python.org/downloads/ and click Retry.");
}

async function ensureOllamaInstalledAndRunning() {
  let ollamaBin = findOllama();
  let runningModels = await checkOllamaDaemon();

  if (!ollamaBin && !runningModels) {
    setupStage = "Installing Ollama…";
    log("Ollama not found. Installing Ollama automatically…");

    if (process.platform === "win32") {
      const winget = findWinget();
      if (winget) {
        try {
          await spawnLogged(winget, [
            "install", "-e", "--id", "Ollama.Ollama",
            "--accept-package-agreements", "--accept-source-agreements", "--silent",
          ]);
        } catch (e) {
          log(`winget Ollama install warning: ${e.message}`);
        }
        ollamaBin = findOllama();
      }
      if (!ollamaBin) {
        const exePath = path.join(os.tmpdir(), "OllamaSetup.exe");
        log("Downloading official OllamaSetup.exe from ollama.com…");
        await downloadFileHttps("https://ollama.com/download/OllamaSetup.exe", exePath);
        log("Running Ollama installer…");
        await spawnLogged(exePath, ["/SILENT"]);
        ollamaBin = findOllama();
      }
    } else if (process.platform === "darwin") {
      const brew = findBrew();
      if (brew) {
        try {
          await spawnLogged(brew, ["install", "--cask", "ollama"]);
        } catch (_) {
          try { await spawnLogged(brew, ["install", "ollama"]); } catch (_) {}
        }
        ollamaBin = findOllama();
      }
      if (!ollamaBin) {
        const zipPath = path.join(os.tmpdir(), "Ollama-darwin.zip");
        log("Downloading Ollama for macOS from ollama.com…");
        await downloadFileHttps("https://ollama.com/download/Ollama-darwin.zip", zipPath);
        let targetApps = "/Applications";
        try {
          fs.accessSync("/Applications", fs.constants.W_OK);
        } catch (_) {
          targetApps = path.join(os.homedir(), "Applications");
          fs.mkdirSync(targetApps, { recursive: true });
        }
        log(`Extracting Ollama.app into ${targetApps}…`);
        await spawnLogged("/usr/bin/ditto", ["-x", "-k", zipPath, targetApps]);
        ollamaBin = findOllama();
      }
    } else {
      if (runQuick("curl", ["--version"]).ok) {
        await spawnLogged("sh", ["-c", "curl -fsSL https://ollama.com/install.sh | sh"]);
        ollamaBin = findOllama();
      }
    }
  }

  if (!ollamaBin && !(await checkOllamaDaemon())) {
    throw new Error("Ollama is not installed yet. Install it from https://ollama.com/download and click Retry.");
  }

  // Ensure the Ollama daemon (127.0.0.1:11434) is actually running
  runningModels = await checkOllamaDaemon();
  if (!runningModels) {
    setupStage = "Starting Ollama background service…";
    log("Starting local Ollama service on 127.0.0.1:11434…");

    if (process.platform === "darwin") {
      const appCandidates = [
        "/Applications/Ollama.app",
        path.join(os.homedir(), "Applications", "Ollama.app"),
      ];
      const foundApp = appCandidates.find((p) => fs.existsSync(p));
      if (foundApp) {
        try { spawnSync("/usr/bin/open", ["-g", "-a", foundApp], { timeout: 4000 }); } catch (_) {}
      }
    } else if (process.platform === "win32") {
      const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
      const guiExe = path.join(localApp, "Programs", "Ollama", "ollama app.exe");
      if (fs.existsSync(guiExe)) {
        try {
          const p = spawn(guiExe, [], { detached: true, stdio: "ignore", windowsHide: true, env: buildAugmentedEnv() });
          p.unref();
        } catch (_) {}
      }
    }

    // Wait briefly for GUI app, otherwise fall back to `ollama serve`
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 800));
      runningModels = await checkOllamaDaemon();
      if (runningModels) break;
    }

    if (!runningModels && ollamaBin) {
      try {
        const p = spawn(ollamaBin, ["serve"], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: buildAugmentedEnv(),
        });
        p.unref();
      } catch (e) {
        log(`ollama serve spawn note: ${e.message}`);
      }
    }

    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      runningModels = await checkOllamaDaemon();
      if (runningModels) break;
    }
  }

  if (!runningModels) {
    throw new Error("Ollama is installed, but the Ollama service on 127.0.0.1:11434 did not respond. Open the Ollama app once, then click Retry.");
  }

  log(`Ollama service is online (${runningModels.length} local model(s) detected).`);
  return { ollamaBin: ollamaBin || findOllama() || "ollama", models: runningModels };
}

function findLocalSourceBackend() {
  const candidates = [];
  const folders = vscode.workspace.workspaceFolders || [];
  for (const f of folders) {
    if (!f || !f.uri || !f.uri.fsPath) continue;
    candidates.push(f.uri.fsPath);
    candidates.push(path.join(f.uri.fsPath, "Codebase_Developer_RAG_Assistant"));
  }
  for (const dir of candidates) {
    if (
      dir !== BACKEND_DIR &&
      fs.existsSync(path.join(dir, "app", "main.py")) &&
      fs.existsSync(path.join(dir, "app", "retrieval.py")) &&
      fs.existsSync(path.join(dir, "requirements.txt"))
    ) {
      return dir;
    }
  }
  return null;
}

function copyDirRecursiveSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name === ".DS_Store") continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursiveSync(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function githubZipUrlFromRepo(repoUrl) {
  const clean = repoUrl.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  if (clean.includes("github.com/")) {
    return `${clean}/archive/refs/heads/main.zip`;
  }
  return "https://github.com/Xyrus72/Codebase_Developer_RAG_Assistant/archive/refs/heads/main.zip";
}

async function ensureBackendFiles(pyInfo, repoUrl) {
  setupStage = "Preparing Xyrus backend files…";
  fs.mkdirSync(BACKEND_DIR, { recursive: true });

  // 1. If the user has the Xyrus source repo open locally, sync directly (works 100% offline & keeps latest code)
  const localSrc = findLocalSourceBackend();
  if (localSrc) {
    log(`Syncing backend files from local workspace (${localSrc})…`);
    copyDirRecursiveSync(path.join(localSrc, "app"), path.join(BACKEND_DIR, "app"));
    fs.copyFileSync(path.join(localSrc, "requirements.txt"), path.join(BACKEND_DIR, "requirements.txt"));
    return;
  }

  // 2. If git is available, clone or fast-forward update
  const gitBin = findGit();
  if (gitBin) {
    if (fs.existsSync(path.join(BACKEND_DIR, ".git")) && fs.existsSync(path.join(BACKEND_DIR, "app", "main.py"))) {
      log("Updating existing ~/.xyrus-backend repository via git pull…");
      try {
        await spawnLogged(gitBin, ["-C", BACKEND_DIR, "pull", "--ff-only"]);
        return;
      } catch (e) {
        log(`git pull skipped (${e.message}); using existing files.`);
        return;
      }
    }
    if (!fs.existsSync(path.join(BACKEND_DIR, "app", "main.py"))) {
      const tmpClone = path.join(os.tmpdir(), `xyrus-clone-${Date.now()}`);
      try {
        log(`Cloning ${repoUrl}…`);
        await spawnLogged(gitBin, ["clone", "--depth", "1", repoUrl, tmpClone]);
        copyDirRecursiveSync(tmpClone, BACKEND_DIR);
        try { fs.rmSync(tmpClone, { recursive: true, force: true }); } catch (_) {}
        return;
      } catch (e) {
        log(`git clone fallback note: ${e.message}`);
        try { fs.rmSync(tmpClone, { recursive: true, force: true }); } catch (_) {}
      }
    }
  }

  if (fs.existsSync(path.join(BACKEND_DIR, "app", "main.py"))) {
    log("Backend files are present.");
    return;
  }

  // 3. Git-free HTTPS ZIP download + Python extraction (works on clean Windows & Mac without Git!)
  const zipUrl = githubZipUrlFromRepo(repoUrl);
  const zipPath = path.join(os.tmpdir(), `xyrus-backend-${Date.now()}.zip`);
  log(`Downloading backend archive via HTTPS (${zipUrl})…`);
  await downloadFileHttps(zipUrl, zipPath);
  log("Extracting backend archive…");
  const extractScript = [
    "import os, shutil, sys, tempfile, zipfile",
    "zip_path, dest = sys.argv[1], sys.argv[2]",
    "tmp = tempfile.mkdtemp(prefix='xyrus_unz_')",
    "with zipfile.ZipFile(zip_path, 'r') as z: z.extractall(tmp)",
    "entries = [os.path.join(tmp, x) for x in os.listdir(tmp)]",
    "root = entries[0] if len(entries) == 1 and os.path.isdir(entries[0]) else tmp",
    "os.makedirs(dest, exist_ok=True)",
    "for name in os.listdir(root):",
    "    s, d = os.path.join(root, name), os.path.join(dest, name)",
    "    if os.path.isdir(s): shutil.copytree(s, d, dirs_exist_ok=True)",
    "    else: shutil.copy2(s, d)",
    "shutil.rmtree(tmp, ignore_errors=True)",
  ].join("\n");
  await spawnLogged(pyInfo.cmd, [...pyInfo.args, "-c", extractScript, zipPath, BACKEND_DIR]);
  try { fs.unlinkSync(zipPath); } catch (_) {}

  if (!fs.existsSync(path.join(BACKEND_DIR, "app", "main.py"))) {
    throw new Error("Backend files could not be downloaded into ~/.xyrus-backend.");
  }
}

async function ensureVenvAndPackages(pyInfo) {
  setupStage = "Setting up Python virtual environment & packages…";
  const venvDir = path.join(BACKEND_DIR, ".venv");
  const venvPy = getVenvPython();

  // Recreate venv if missing or broken
  if (!fs.existsSync(venvPy) || !runQuick(venvPy, ["-c", "import sys; print(sys.version)"], 4000).ok) {
    if (fs.existsSync(venvDir)) {
      log("Removing incomplete virtual environment and recreating cleanly…");
      try { fs.rmSync(venvDir, { recursive: true, force: true }); } catch (_) {}
    }
    log("Creating Python virtual environment (.venv)…");
    await spawnLogged(pyInfo.cmd, [...pyInfo.args, "-m", "venv", venvDir], { cwd: BACKEND_DIR });
  }

  // On macOS with Homebrew, install portaudio quietly if missing so native microphone recording works out-of-the-box
  if (process.platform === "darwin") {
    const brew = findBrew();
    if (brew && !fs.existsSync("/opt/homebrew/lib/libportaudio.dylib") && !fs.existsSync("/usr/local/lib/libportaudio.dylib")) {
      try {
        log("Installing PortAudio via Homebrew for macOS microphone support…");
        await spawnLogged(brew, ["install", "portaudio"]);
      } catch (e) {
        log(`PortAudio optional install skipped: ${e.message}`);
      }
    }
  }

  const reqPath = path.join(BACKEND_DIR, "requirements.txt");
  const reqText = fs.existsSync(reqPath) ? fs.readFileSync(reqPath, "utf8") : "";
  const stampFile = path.join(venvDir, ".xyrus-reqs.stamp");
  const prevStamp = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, "utf8") : "";

  const importsOk = runQuick(venvPy, ["-c", CORE_SPEC_CHECK], 5000).ok;

  if (importsOk && prevStamp === reqText) {
    log("Python packages are already installed and verified.");
    return venvPy;
  }

  log("Installing Python dependencies into .venv (first run may take 1–3 minutes)…");
  try {
    await spawnLogged(venvPy, ["-m", "pip", "install", "--upgrade", "pip", "--quiet"], { cwd: BACKEND_DIR });
  } catch (_) {}

  try {
    await spawnLogged(venvPy, ["-m", "pip", "install", "-r", "requirements.txt"], { cwd: BACKEND_DIR });
  } catch (err) {
    // Fallback if optional sounddevice wheel fails on a system without PortAudio headers
    log(`Full requirements install hit an error (${err.message}); installing core RAG packages…`);
    const corePkgs = [
      "fastapi>=0.100",
      "uvicorn>=0.23",
      "pydantic>=2.0",
      "numpy>=1.24",
      "sentence-transformers>=2.6",
      "faiss-cpu>=1.7.4",
      "rank-bm25>=0.2.2",
      "faster-whisper>=1.0",
      "python-multipart>=0.0.9",
    ];
    await spawnLogged(venvPy, ["-m", "pip", "install", ...corePkgs], { cwd: BACKEND_DIR });
    try {
      await spawnLogged(venvPy, ["-m", "pip", "install", "sounddevice>=0.4.6"], { cwd: BACKEND_DIR });
    } catch (sdErr) {
      log(`Optional sounddevice skipped: ${sdErr.message}`);
    }
  }

  const verify = runQuick(venvPy, ["-c", CORE_SPEC_CHECK], 5000);
  if (!verify.ok) {
    throw new Error(`Python package verification failed: ${verify.stderr || "missing core modules"}`);
  }
  try { fs.writeFileSync(stampFile, reqText, "utf8"); } catch (_) {}
  log("All Python dependencies verified.");
  return venvPy;
}

function hasModelInstalled(installedModels, target) {
  const t = target.toLowerCase();
  const tBase = t.split(":")[0];
  return installedModels.some((m) => {
    const low = m.toLowerCase();
    if (low === t) return true;
    if (!target.includes(":") && low.split(":")[0] === tBase) return true;
    if (t.endsWith(":latest") && low === tBase) return true;
    return false;
  });
}

async function ensureModelsPulled(ollamaBin, chosenModel) {
  const installed = (await checkOllamaDaemon()) || [];

  if (!hasModelInstalled(installed, "bge-m3:latest") && !hasModelInstalled(installed, "bge-m3")) {
    setupStage = "Downloading embedding model (bge-m3:latest)…";
    log("Pulling embedding model bge-m3:latest…");
    await spawnLogged(ollamaBin, ["pull", "bge-m3:latest"]);
  } else {
    log("Embedding model bge-m3 is already installed.");
  }

  const refreshed = (await checkOllamaDaemon()) || installed;
  if (!hasModelInstalled(refreshed, chosenModel)) {
    setupStage = `Downloading ${chosenModel}…`;
    log(`Pulling LLM model ${chosenModel}…`);
    await spawnLogged(ollamaBin, ["pull", chosenModel]);
  } else {
    log(`LLM model ${chosenModel} is already installed.`);
  }
}

/* ===================================================== Managed Backend Server Lifecycle */

function stopManagedServer() {
  if (serverProc) {
    try {
      serverProc.kill();
    } catch (_) {}
    serverProc = null;
  }
}

async function startOrReuseServer(chosenModel) {
  const { port: preferredPort } = getConfig();
  const model = (chosenModel || readSavedState().model || "qwen2.5-coder:3b").trim();
  writeSavedState({ model });

  // Make sure Ollama daemon is running before backend talks to it
  try {
    const daemon = await checkOllamaDaemon();
    if (!daemon && findOllama()) {
      await ensureOllamaInstalledAndRunning();
    }
  } catch (_) {}

  const port = await resolveTargetPort(preferredPort);
  activePort = port;

  // If Xyrus is ALREADY running on this port, reuse it and switch active model cleanly!
  const existing = await checkXyrusServer(port);
  if (existing) {
    log(`Reusing active Xyrus server on http://127.0.0.1:${port}`);
    if (chosenModel) {
      try { await postJson(port, "/api/model", { model }); } catch (_) {}
    }
    return port;
  }

  const venvPy = getVenvPython();
  if (!fs.existsSync(venvPy)) {
    throw new Error("Xyrus backend virtual environment is not installed yet.");
  }

  stopManagedServer();
  setupStage = `Starting Xyrus server on port ${port}…`;
  log(`Starting Xyrus FastAPI server on http://127.0.0.1:${port} (model: ${model})…`);

  const env = buildAugmentedEnv({
    OLLAMA_MODEL: model,
    CODERAG_ALLOWED_ROOTS: buildAllowedRoots(),
  });

  serverProc = spawn(
    venvPy,
    ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(port)],
    {
      cwd: BACKEND_DIR,
      env,
      windowsHide: true,
      shell: false,
    }
  );

  let earlyExitErr = null;
  const onOut = (buf) => {
    const lines = buf.toString("utf8").split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
    for (const l of lines) log(`[server] ${l}`);
  };
  if (serverProc.stdout) serverProc.stdout.on("data", onOut);
  if (serverProc.stderr) serverProc.stderr.on("data", onOut);
  serverProc.on("error", (err) => {
    earlyExitErr = err;
    log(`[server error] ${err.message}`);
  });
  serverProc.on("exit", (code) => {
    if (code !== null && code !== 0) {
      earlyExitErr = new Error(`Xyrus server exited with code ${code}. Click "View Logs" for details.`);
    }
    serverProc = null;
  });

  // Poll up to 90s for cold imports (torch / sentence-transformers / faiss)
  for (let i = 0; i < 120; i++) {
    if (earlyExitErr) throw earlyExitErr;
    const st = await checkXyrusServer(port);
    if (st) {
      log(`Xyrus server is ready at http://127.0.0.1:${port}`);
      return port;
    }
    await new Promise((r) => setTimeout(r, 750));
  }

  throw new Error("Timed out waiting for Xyrus server to start. Click 'View Logs' to inspect startup output.");
}

async function autoIndexWorkspaceIfEmpty(port) {
  try {
    const st = await checkXyrusServer(port);
    const folders = vscode.workspace.workspaceFolders;
    if (!st || !folders || !folders.length) return "";
    const folderPath = folders[0].uri.fsPath;
    const folderName = path.basename(folderPath);
    if (Array.isArray(st.repos) && st.repos.length > 0) {
      return st.repos.includes(folderName) ? folderName : "";
    }
    log(`Auto-indexing open VS Code workspace "${folderName}"…`);
    const res = await postJson(port, "/api/repos/import", { source: folderPath, name: folderName });
    if (res.status === 200 && res.data && res.data.repo) {
      log(`Indexed workspace "${res.data.repo}" (${res.data.files_indexed || 0} files).`);
      return res.data.repo;
    }
  } catch (e) {
    log(`Workspace auto-index skipped: ${e.message}`);
  }
  return "";
}

async function runAutoSetup(chosenModel) {
  if (setupInProgress) {
    vscode.window.showInformationMessage("Xyrus setup is already running.");
    return;
  }
  const { repoUrl } = getConfig();
  const model = (chosenModel || "qwen2.5-coder:3b").trim();

  setupInProgress = true;
  setupLogs = [];
  setupStage = "Checking system prerequisites…";

  // Ensure the main panel is visible immediately so the user sees live progress and opens right into Studio!
  ensureFullPanel();
  broadcastSetupProgress();

  try {
    log(`Starting Xyrus 1-Click Setup (${process.platform}/${process.arch}) with model "${model}"…`);
    const pyInfo = await ensurePythonInstalled();
    const { ollamaBin } = await ensureOllamaInstalledAndRunning();
    await ensureBackendFiles(pyInfo, repoUrl);
    await ensureVenvAndPackages(pyInfo);
    await ensureModelsPulled(ollamaBin, model);
    const port = await startOrReuseServer(model);
    const autoRepo = await autoIndexWorkspaceIfEmpty(port);

    setupInProgress = false;
    setupStage = "Ready!";
    vscode.window.showInformationMessage(`Xyrus is ready on port ${port} (${model})!`);

    await showStudioInMainPanel(port, autoRepo);
    if (sidebarProvider) await sidebarProvider.refresh(false);
  } catch (err) {
    setupInProgress = false;
    setupStage = `Setup error: ${err.message}`;
    log(`ERROR: ${err.message}`);
    vscode.window.showErrorMessage(`Xyrus Setup failed: ${err.message}`, "View Logs").then((pick) => {
      if (pick === "View Logs" && outputChannel) outputChannel.show(true);
    });
    const env = await getEnvStatus(getConfig().port);
    if (fullPanel) fullPanel.webview.html = getSetupHtml(env, err.message);
    if (sidebarProvider) await sidebarProvider.refresh(true, err.message);
  }
}

/* ===================================================== Indexing, Folder Picker & Code Runner */

async function indexFolderInXyrus(folderPath) {
  const port = activePort || getConfig().port;
  if (!(await checkXyrusServer(port))) {
    vscode.window.showWarningMessage("Start Xyrus first before indexing a folder.");
    return;
  }
  const folderName = path.basename(folderPath);
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Xyrus: Indexing ${folderName}…`, cancellable: false },
    async () => {
      try {
        const res = await postJson(port, "/api/repos/import", { source: folderPath, name: folderName });
        if (res.status === 200) {
          const repoName = res.data.repo || folderName;
          vscode.window.showInformationMessage(
            `Xyrus indexed "${repoName}" (${res.data.files_indexed || 0} files). Edits in Studio update your real files on disk.`
          );
          if (fullPanel) {
            fullPanel.webview.postMessage({ type: "repoIndexed", repo: repoName });
          } else {
            await showStudioInMainPanel(port, repoName);
          }
          if (sidebarProvider) sidebarProvider.refresh(false);
        } else {
          vscode.window.showErrorMessage(`Xyrus import failed: ${res.data.detail || res.status}`);
        }
      } catch (err) {
        vscode.window.showErrorMessage(`Xyrus import error: ${err.message}`);
      }
    }
  );
}

async function indexCurrentWorkspace() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || !folders.length) {
    return pickAndIndexFolder();
  }
  await indexFolderInXyrus(folders[0].uri.fsPath);
}

async function pickAndIndexFolder() {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: "Index Folder in Xyrus",
  });
  if (!picked || !picked.length) return;
  await indexFolderInXyrus(picked[0].fsPath);
}

function runProjectCode(relFile = "") {
  const folders = vscode.workspace.workspaceFolders;
  const root = folders && folders.length ? folders[0].uri.fsPath : null;
  const activeEd = vscode.window.activeTextEditor;
  let activeFile = activeEd && activeEd.document && !activeEd.document.isUntitled ? activeEd.document.uri.fsPath : null;
  if (relFile && root) {
    const candidate = path.join(root, relFile.replace(/\//g, path.sep));
    if (fs.existsSync(candidate)) activeFile = candidate;
  }

  const py = findPython();
  const pyCmd = py ? `"${py.executable || py.cmd}"` : (process.platform === "win32" ? "python" : "python3");
  let cmd = "";
  let cwd = root || (activeFile ? path.dirname(activeFile) : os.homedir());

  if (activeFile) {
    const ext = path.extname(activeFile).toLowerCase();
    const q = `"${activeFile}"`;
    if (ext === ".py") cmd = `${pyCmd} ${q}`;
    else if (ext === ".js" || ext === ".mjs" || ext === ".cjs") cmd = `node ${q}`;
    else if (ext === ".ts") cmd = `npx ts-node ${q}`;
    else if (ext === ".ps1") cmd = `powershell -ExecutionPolicy Bypass -File ${q}`;
    else if (ext === ".sh") cmd = `bash ${q}`;
  }

  if (!cmd && root) {
    const pkgPath = path.join(root, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        const scripts = pkg.scripts || {};
        if (scripts.dev) cmd = "npm run dev";
        else if (scripts.start) cmd = "npm start";
      } catch (_) {}
    }
    if (!cmd) {
      for (const cand of ["main.py", "app.py", "run.py", "server.js", "index.js", "src/server.js", "src/index.js"]) {
        const full = path.join(root, cand);
        if (fs.existsSync(full)) {
          cmd = cand.endsWith(".py") ? `${pyCmd} "${full}"` : `node "${full}"`;
          break;
        }
      }
    }
  }

  if (!cmd) {
    vscode.window.showWarningMessage("Open a .py / .js / .ts file in VS Code (or a folder with package.json / main.py) to run it.");
    return;
  }

  if (!runTerminal || runTerminal.exitStatus !== undefined) {
    runTerminal = vscode.window.createTerminal({ name: "Xyrus Run", cwd });
  }
  runTerminal.show(true);
  runTerminal.sendText(cmd);
}

/* ===================================================== Webview HTML Builders */

function escHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function broadcastSetupProgress() {
  if (!setupInProgress) return;
  const payload = {
    type: "setupProgress",
    stage: setupStage,
    logs: setupLogs.slice(-45).join("\n"),
  };
  if (fullPanel) {
    try { fullPanel.webview.postMessage(payload); } catch (_) {}
  }
  if (sidebarProvider && sidebarProvider._view) {
    try { sidebarProvider._view.webview.postMessage(payload); } catch (_) {}
  }
}

async function getLiveAppHtml(port, repoName = "") {
  const baseUri = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${port}`));
  const baseStr = baseUri.toString().replace(/\/+$/, "");
  const qs = new URLSearchParams();
  if (repoName) qs.set("repo", repoName);
  qs.set("ui", "ide");
  qs.set("_v", String(Date.now()));
  const iframeUrl = `${baseStr}/?${qs.toString()}`;

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src http: https:; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0d1016; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .bar { display: flex; align-items: center; gap: 6px; padding: 5px 10px; height: 26px; background: #131720; border-bottom: 1px solid #262b36; color: #cbd5e1; font-size: 12px; }
    .bar b { color: #10a37f; }
    .pill { font-size: 11px; color: #94a3b8; background: #1a202c; padding: 1px 7px; border-radius: 999px; border: 1px solid #2d3748; }
    .spacer { flex: 1; }
    .btn { background: #1e2430; border: 1px solid #334155; color: #e2e8f0; border-radius: 6px; padding: 3px 9px; font-size: 11.5px; cursor: pointer; white-space: nowrap; }
    .btn:hover { background: #10a37f; border-color: #10a37f; color: #fff; }
    .btn.accent { background: #10a37f; border-color: #10a37f; color: #fff; font-weight: 600; }
    .btn.accent:hover { filter: brightness(1.1); }
    iframe { width: 100%; height: calc(100% - 37px); border: 0; display: block; background: #0d1016; }
  </style>
</head>
<body>
  <div class="bar">
    <b>Xyrus</b><span class="pill">127.0.0.1:${port}</span>
    <span class="spacer"></span>
    <button class="btn accent" onclick="vscode.postMessage({type:'index'})" title="Index the currently open VS Code workspace">Index Workspace</button>
    <button class="btn" onclick="vscode.postMessage({type:'pickFolder'})" title="Choose any folder on your Mac/PC to index">Open Folder…</button>
    <button class="btn" onclick="vscode.postMessage({type:'runCode'})" title="Run active file or project in VS Code Terminal">&#9654; Run</button>
    <button class="btn" onclick="vscode.postMessage({type:'setup'})" title="Switch or download Ollama models">Setup / Model</button>
    <button class="btn" onclick="reloadFrame()" title="Reload Xyrus Studio">&#8635;</button>
    <button class="btn" onclick="vscode.postMessage({type:'openBrowser'})" title="Open in external web browser">Browser &#8599;</button>
  </div>
  <iframe id="xyrus-frame" src="${escHtml(iframeUrl)}" allow="microphone; clipboard-read; clipboard-write"></iframe>
  <script>
    const vscode = acquireVsCodeApi();
    const frame = document.getElementById("xyrus-frame");
    function reloadFrame() {
      const u = new URL(frame.src);
      u.searchParams.set("_v", Date.now());
      frame.src = u.toString();
    }
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (!d || !d.type) return;
      if (d.type === "xyrus-run-code") {
        vscode.postMessage({ type: "runCode", file: d.file || "" });
      } else if (d.type === "xyrus-pick-folder") {
        vscode.postMessage({ type: "pickFolder" });
      } else if (d.type === "repoIndexed" && frame && frame.contentWindow) {
        frame.contentWindow.postMessage({ type: "xyrus-repo-indexed", repo: d.repo }, "*");
      }
    });
  </script>
</body>
</html>`;
}

function getStartingHtml(stageText = "Starting Xyrus Local AI Server…") {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { margin: 0; height: 100vh; display: grid; place-items: center; background: #0f1219; color: #e5e7eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .card { max-width: 460px; width: 90%; background: #151a24; border: 1px solid #262f40; border-radius: 14px; padding: 24px 22px; text-align: center; }
    .mark { width: 42px; height: 42px; margin: 0 auto 12px; border-radius: 11px; background: #10a37f; color: #fff; display: grid; place-items: center; font-weight: 800; font-size: 22px; }
    h3 { margin: 0 0 8px; font-size: 16px; }
    p { margin: 0 0 16px; color: #9ca3af; font-size: 12.5px; line-height: 1.5; }
    .bar { height: 5px; background: #1f2735; border-radius: 99px; overflow: hidden; margin-bottom: 14px; }
    .fill { width: 42%; height: 100%; background: #10a37f; border-radius: 99px; animation: slide 1.3s infinite ease-in-out; }
    @keyframes slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(340%); } }
    .acts { display: flex; gap: 8px; justify-content: center; }
    .btn { background: #1e2533; border: 1px solid #334155; color: #e2e8f0; border-radius: 7px; padding: 6px 12px; font-size: 12px; cursor: pointer; }
    .btn:hover { background: #293346; }
  </style>
</head>
<body>
  <div class="card">
    <div class="mark">X</div>
    <h3 id="st">${escHtml(stageText)}</h3>
    <p>Loading FAISS vector engine, cross-encoder reranker, and local Ollama connection. Studio will open automatically in a few seconds.</p>
    <div class="bar"><div class="fill"></div></div>
    <div class="acts">
      <button class="btn" onclick="vscode.postMessage({type:'showLogs'})">View Logs</button>
      <button class="btn" onclick="vscode.postMessage({type:'setup'})">Setup / Choose Model</button>
    </div>
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "setupProgress" && e.data.stage) {
        document.getElementById("st").textContent = e.data.stage;
      }
    });
  </script>
</body>
</html>`;
}

function getSetupHtml(env, errorMsg = "") {
  const badge = (ok, label) =>
    `<div class="chk ${ok ? "ok" : "miss"}"><span>${ok ? "✓" : "•"}</span><span>${escHtml(label)}</span></div>`;

  const presetModels = [
    { id: "qwen2.5-coder:3b", label: "qwen2.5-coder:3b (Recommended · Fast · ~2.0 GB · 4–8 GB RAM/VRAM)" },
    { id: "qwen2.5-coder:7b", label: "qwen2.5-coder:7b (Smarter · ~4.7 GB · 8–16 GB RAM/VRAM)" },
    { id: "qwen3:4b", label: "qwen3:4b (Balanced · ~2.5 GB)" },
    { id: "gemma3:4b", label: "gemma3:4b (General + Code · ~3.4 GB)" },
  ];
  const saved = env.savedModel || "qwen2.5-coder:3b";
  const isCustom = !presetModels.some((m) => m.id === saved);

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { margin: 0; padding: 20px 18px; background: #0f1219; color: #e5e7eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; line-height: 1.5; max-width: 640px; }
    .logo { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
    .mark { width: 34px; height: 34px; border-radius: 9px; background: #10a37f; color: #fff; display: grid; place-items: center; font-weight: 800; font-size: 18px; }
    h2 { margin: 0; font-size: 16.5px; }
    p { color: #9ca3af; margin: 4px 0 14px; font-size: 12.5px; }
    .checks { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 16px; }
    .chk { display: flex; align-items: center; gap: 7px; padding: 7px 10px; border-radius: 8px; background: #161b25; border: 1px solid #262d3d; font-size: 12px; }
    .chk.ok span:first-child { color: #34d399; font-weight: 700; }
    .chk.miss span:first-child { color: #fbbf24; font-weight: 700; }
    label { display: block; font-size: 12px; color: #cbd5e1; margin-bottom: 5px; font-weight: 600; }
    select, input { width: 100%; box-sizing: border-box; background: #161b25; border: 1px solid #334155; color: #f8fafc; border-radius: 8px; padding: 8px 10px; font-size: 13px; margin-bottom: 12px; outline: none; }
    select:focus, input:focus { border-color: #10a37f; }
    .btn { width: 100%; border: 0; border-radius: 9px; padding: 10px 14px; font-size: 13.5px; font-weight: 600; cursor: pointer; margin-bottom: 8px; }
    .btn:disabled { opacity: 0.6; cursor: wait; }
    .btn.primary { background: linear-gradient(180deg, #12b88f, #0d9472); color: #fff; }
    .btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
    .btn.ghost { background: #1c222e; border: 1px solid #334155; color: #e2e8f0; }
    .btn.ghost:hover:not(:disabled) { background: #262f40; }
    .row { display: flex; gap: 8px; }
    .row .btn { flex: 1; }
    .err { background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; padding: 9px 11px; border-radius: 8px; font-size: 12px; margin-bottom: 12px; }
    .prog { background: #141923; border: 1px solid #283244; border-radius: 9px; padding: 10px 12px; margin-bottom: 12px; }
    .prog-stage { font-weight: 600; color: #34d399; font-size: 12.5px; margin-bottom: 6px; }
    pre.logs { margin: 0; max-height: 170px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; color: #94a3b8; white-space: pre-wrap; word-break: break-word; }
    .hint { font-size: 11.5px; color: #8b949e; margin-top: 6px; }
  </style>
</head>
<body>
  <div class="logo"><div class="mark">X</div><div><h2>Xyrus Local AI Setup (Windows &amp; macOS)</h2></div></div>
  <p>One click sets up Python, Ollama, backend packages, embeddings (<code>bge-m3</code>), and your chosen local coding model, then opens Xyrus Studio automatically.</p>

  <div class="checks">
    ${badge(env.hasPython, env.hasPython ? `Python ${env.pythonVersion}` : "Python 3.10+ (auto-installs)")}
    ${badge(env.hasOllama, env.ollamaUp ? "Ollama Online" : env.hasOllama ? "Ollama Installed" : "Ollama (auto-installs)")}
    ${badge(env.hasBackend, env.hasBackend ? "Backend Ready" : "Backend (auto-downloads)")}
    ${badge(env.serverUp, env.serverUp ? `Server Up (:${env.port})` : "Xyrus Server")}
  </div>

  ${errorMsg ? `<div class="err">${escHtml(errorMsg)}</div>` : ""}

  <div class="prog" id="prog-box" style="display:${setupInProgress ? "block" : "none"}">
    <div class="prog-stage" id="prog-stage">${escHtml(setupStage || "Setting up Xyrus…")}</div>
    <pre class="logs" id="prog-logs">${escHtml(setupLogs.slice(-45).join("\n"))}</pre>
  </div>

  <label for="model">Choose Local Ollama Model</label>
  <select id="model" ${setupInProgress ? "disabled" : ""}>
    ${presetModels.map((m) => `<option value="${escHtml(m.id)}" ${m.id === saved ? "selected" : ""}>${escHtml(m.label)}</option>`).join("")}
    <option value="__custom__" ${isCustom ? "selected" : ""}>Custom Ollama model name…</option>
  </select>
  <input id="custom" placeholder="e.g. deepseek-coder:6.7b" value="${isCustom ? escHtml(saved) : ""}" style="display:${isCustom ? "block" : "none"}">

  <button class="btn primary" id="go" ${setupInProgress ? "disabled" : ""}>
    ${setupInProgress ? "Installing &amp; Starting Xyrus…" : "1-Click Install &amp; Open Xyrus Studio"}
  </button>

  ${env.serverUp ? `<button class="btn ghost" id="back-studio">&larr; Open Running Xyrus Studio</button>` : ""}

  <div class="row">
    <button class="btn ghost" id="recheck">Re-check Status</button>
    <button class="btn ghost" id="show-logs">View Full Logs</button>
  </div>
  ${!env.hasOllama ? `<button class="btn ghost" id="ollama-dl">Download Ollama Manually</button>` : ""}

  <div class="hint">Installed locally in <code>${escHtml(env.backendDir)}</code>. Works 100% privately on Windows &amp; macOS (no Git or API keys required).</div>

  <script>
    const vscode = acquireVsCodeApi();
    const sel = document.getElementById("model");
    const cust = document.getElementById("custom");
    sel.addEventListener("change", () => { cust.style.display = sel.value === "__custom__" ? "block" : "none"; });
    document.getElementById("go").addEventListener("click", () => {
      const m = sel.value === "__custom__" ? cust.value.trim() : sel.value;
      document.getElementById("prog-box").style.display = "block";
      document.getElementById("go").disabled = true;
      document.getElementById("go").textContent = "Installing & Starting Xyrus…";
      vscode.postMessage({ type: "runSetup", model: m || "qwen2.5-coder:3b" });
    });
    const backBtn = document.getElementById("back-studio");
    if (backBtn) backBtn.addEventListener("click", () => vscode.postMessage({ type: "backToStudio" }));
    const dl = document.getElementById("ollama-dl");
    if (dl) dl.addEventListener("click", () => vscode.postMessage({ type: "openOllama" }));
    document.getElementById("recheck").addEventListener("click", () => vscode.postMessage({ type: "recheck" }));
    document.getElementById("show-logs").addEventListener("click", () => vscode.postMessage({ type: "showLogs" }));

    window.addEventListener("message", (e) => {
      const d = e.data;
      if (d && d.type === "setupProgress") {
        const box = document.getElementById("prog-box");
        const st = document.getElementById("prog-stage");
        const lg = document.getElementById("prog-logs");
        box.style.display = "block";
        if (d.stage) st.textContent = d.stage;
        if (typeof d.logs === "string") {
          lg.textContent = d.logs;
          lg.scrollTop = lg.scrollHeight;
        }
      }
    });
  </script>
</body>
</html>`;
}

function getSidebarLauncherHtml(env) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { margin: 0; padding: 16px 14px; background: #0f1219; color: #e5e7eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; }
    .logo { display: flex; align-items: center; gap: 9px; margin-bottom: 10px; }
    .mark { width: 28px; height: 28px; border-radius: 8px; background: #10a37f; color: #fff; display: grid; place-items: center; font-weight: 800; font-size: 16px; }
    h3 { margin: 0; font-size: 14.5px; }
    .status { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: #9ca3af; margin-bottom: 12px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: ${env.serverUp ? "#34d399" : "#fbbf24"}; }
    p { color: #9ca3af; font-size: 12px; margin: 0 0 14px; line-height: 1.45; }
    .btn { width: 100%; border: 0; border-radius: 8px; padding: 9px 12px; font-size: 12.5px; font-weight: 600; cursor: pointer; margin-bottom: 8px; }
    .btn.primary { background: linear-gradient(180deg, #12b88f, #0d9472); color: #fff; }
    .btn.ghost { background: #1c222e; border: 1px solid #334155; color: #e2e8f0; }
    .btn.ghost:hover { background: #262f40; }
  </style>
</head>
<body>
  <div class="logo"><div class="mark">X</div><h3>Xyrus AI Studio</h3></div>
  <div class="status"><span class="dot"></span><span>${env.serverUp ? `Online (127.0.0.1:${env.port})` : setupInProgress ? "Setup in progress…" : "Ready to launch"}</span></div>
  <p>Open Xyrus in the main editor for full-screen RAG chat, code editing, inline diffs, and live telemetry.</p>
  <button class="btn primary" onclick="vscode.postMessage({type:'openFull'})">Open Xyrus Studio</button>
  <button class="btn ghost" onclick="vscode.postMessage({type:'index'})">Index Current Workspace</button>
  <button class="btn ghost" onclick="vscode.postMessage({type:'pickFolder'})">Open &amp; Index Folder…</button>
  <button class="btn ghost" onclick="vscode.postMessage({type:'setup'})">Setup / Choose Model</button>
  <button class="btn ghost" onclick="vscode.postMessage({type:'showLogs'})">View Server Logs</button>
  <script>const vscode = acquireVsCodeApi();</script>
</body>
</html>`;
}

/* ===================================================== Panel & Sidebar Wiring */

function wireWebviewMessages(webview) {
  webview.onDidReceiveMessage(async (msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === "runSetup") await runAutoSetup(msg.model);
    else if (msg.type === "openOllama") vscode.env.openExternal(vscode.Uri.parse("https://ollama.com/download"));
    else if (msg.type === "recheck") {
      const env = await getEnvStatus(getConfig().port);
      if (sidebarProvider) await sidebarProvider.refresh(false);
      if (fullPanel) {
        if (env.serverUp) await showStudioInMainPanel(env.port);
        else fullPanel.webview.html = getSetupHtml(env);
      }
    } else if (msg.type === "backToStudio") {
      const port = activePort || getConfig().port;
      await showStudioInMainPanel(port);
    } else if (msg.type === "openBrowser") {
      const port = activePort || getConfig().port;
      vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${port}`));
    } else if (msg.type === "showLogs") {
      if (!outputChannel) outputChannel = vscode.window.createOutputChannel("Xyrus Setup & Server");
      outputChannel.show(true);
    } else if (msg.type === "runCode") runProjectCode(msg.file || "");
    else if (msg.type === "index") await indexCurrentWorkspace();
    else if (msg.type === "pickFolder") await pickAndIndexFolder();
    else if (msg.type === "openFull") vscode.commands.executeCommand("xyrus.open");
    else if (msg.type === "setup") vscode.commands.executeCommand("xyrus.setup");
  });
}

function ensureFullPanel(portHint) {
  const port = portHint || activePort || getConfig().port;
  if (fullPanel) {
    fullPanel.reveal(vscode.ViewColumn.One);
    return fullPanel;
  }
  fullPanel = vscode.window.createWebviewPanel("xyrusFull", "Xyrus Studio", vscode.ViewColumn.One, {
    enableScripts: true,
    retainContextWhenHidden: true,
    portMapping: [
      { webviewPort: port, extensionHostPort: port },
      { webviewPort: 8000, extensionHostPort: 8000 },
    ],
  });
  wireWebviewMessages(fullPanel.webview);
  fullPanel.onDidDispose(() => { fullPanel = null; });
  return fullPanel;
}

async function showStudioInMainPanel(port, repoName = "") {
  const panel = ensureFullPanel(port);
  panel.webview.options = {
    enableScripts: true,
    portMapping: [{ webviewPort: port, extensionHostPort: port }],
  };
  panel.webview.html = await getLiveAppHtml(port, repoName);
}

async function openXyrusMain() {
  if (openPromise) return openPromise;
  openPromise = (async () => {
    const { port: preferredPort } = getConfig();
    const panel = ensureFullPanel(preferredPort);

    if (setupInProgress) {
      const env = await getEnvStatus(preferredPort);
      panel.webview.html = getSetupHtml(env);
      return;
    }

    const env = await getEnvStatus(preferredPort);
    if (env.serverUp) {
      activePort = env.port;
      const autoRepo = await autoIndexWorkspaceIfEmpty(env.port);
      await showStudioInMainPanel(env.port, autoRepo);
      if (sidebarProvider) sidebarProvider.refresh(false);
      return;
    }

    // Sync local source changes if running inside Xyrus repo, then auto-start existing backend
    const localSrc = findLocalSourceBackend();
    if (localSrc && fs.existsSync(path.join(BACKEND_DIR, ".venv"))) {
      try {
        copyDirRecursiveSync(path.join(localSrc, "app"), path.join(BACKEND_DIR, "app"));
      } catch (_) {}
    }

    if (isBackendReady()) {
      panel.webview.html = getStartingHtml("Starting Xyrus Local AI Server…");
      try {
        const port = await startOrReuseServer();
        const autoRepo = await autoIndexWorkspaceIfEmpty(port);
        await showStudioInMainPanel(port, autoRepo);
        if (sidebarProvider) sidebarProvider.refresh(false);
        return;
      } catch (err) {
        log(`Auto-start failed: ${err.message}`);
        const refreshedEnv = await getEnvStatus(preferredPort);
        panel.webview.html = getSetupHtml(refreshedEnv, err.message);
        return;
      }
    }

    panel.webview.html = getSetupHtml(env);
  })().finally(() => {
    openPromise = null;
  });
  return openPromise;
}

class XyrusSidebarProvider {
  constructor() { this._view = null; }
  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    wireWebviewMessages(webviewView.webview);
    this.refresh();
    vscode.commands.executeCommand("xyrus.open");
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible && !fullPanel) {
        vscode.commands.executeCommand("xyrus.open");
      }
    });
  }
  async refresh(forceSetup = false, errorMsg = "") {
    if (!this._view) return;
    const env = await getEnvStatus(getConfig().port);
    this._view.webview.html = forceSetup ? getSetupHtml(env, errorMsg) : getSidebarLauncherHtml(env);
  }
}

/* ===================================================== Activation & Commands */

function activate(context) {
  sidebarProvider = new XyrusSidebarProvider();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("xyrus.sidebar", sidebarProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.open", () => openXyrusMain())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.setup", async () => {
      const env = await getEnvStatus(getConfig().port);
      const panel = ensureFullPanel(env.port);
      panel.webview.html = getSetupHtml(env);
      if (sidebarProvider) await sidebarProvider.refresh(true);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.runCode", () => runProjectCode())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.indexWorkspace", () => indexCurrentWorkspace())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.pickFolder", () => pickAndIndexFolder())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.showLogs", () => {
      if (!outputChannel) outputChannel = vscode.window.createOutputChannel("Xyrus Setup & Server");
      outputChannel.show(true);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.stop", () => {
      stopManagedServer();
      vscode.window.showInformationMessage("Xyrus managed server stopped.");
      if (sidebarProvider) sidebarProvider.refresh(false);
    })
  );
}

function deactivate() {
  stopManagedServer();
}

module.exports = { activate, deactivate };
