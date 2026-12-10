const vscode = require("vscode");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");

const BACKEND_DIR = path.join(os.homedir(), ".xyrus-backend");
let serverTerminal = null;
let runTerminal = null;
let fullPanel = null;
let sidebarProvider = null;

function getConfig() {
  const cfg = vscode.workspace.getConfiguration("xyrus");
  return {
    port: cfg.get("port", 8000),
    repoUrl: cfg.get("repoUrl", "https://github.com/Xyrus72/Codebase_Developer_RAG_Assistant.git"),
  };
}

function cmdExists(cmd) {
  try {
    const check = process.platform === "win32" ? `where ${cmd}` : `which ${cmd}`;
    execSync(check, { stdio: "ignore", timeout: 2500 });
    return true;
  } catch (_) {
    return false;
  }
}

function checkServerUp(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/status`, { timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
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
    req.write(payload);
    req.end();
  });
}

function getEnvStatus(port) {
  const hasPython = cmdExists("python") || cmdExists("python3");
  const hasGit = cmdExists("git");
  const hasOllama = cmdExists("ollama");
  const hasBackend = fs.existsSync(path.join(BACKEND_DIR, "app", "main.py"));
  return checkServerUp(port).then((serverUp) => ({
    hasPython,
    hasGit,
    hasOllama,
    hasBackend,
    serverUp,
    backendDir: BACKEND_DIR,
    port,
  }));
}

function isBackendReady() {
  const py = process.platform === "win32"
    ? path.join(BACKEND_DIR, ".venv", "Scripts", "python.exe")
    : path.join(BACKEND_DIR, ".venv", "bin", "python");
  return fs.existsSync(path.join(BACKEND_DIR, "app", "main.py")) && fs.existsSync(py);
}

function startExistingServer() {
  const { port } = getConfig();
  if (!isBackendReady()) return false;
  if (serverTerminal && serverTerminal.exitStatus === undefined) return true;
  serverTerminal = vscode.window.createTerminal({ name: "Xyrus Server", hideFromUser: false });
  if (process.platform === "win32") {
    const dir = BACKEND_DIR.replace(/'/g, "''");
    serverTerminal.sendText(`Set-Location '${dir}'; .\\.venv\\Scripts\\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port ${port}`);
  } else {
    const dir = BACKEND_DIR.replace(/"/g, '\\"');
    serverTerminal.sendText(`cd "${dir}" && ./.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port ${port}`);
  }
  return true;
}

function runAutoSetup(chosenModel) {
  const { port, repoUrl } = getConfig();
  const model = (chosenModel || "qwen2.5-coder:3b").trim();
  if (serverTerminal) {
    try { serverTerminal.dispose(); } catch (_) {}
  }
  serverTerminal = vscode.window.createTerminal({ name: "Xyrus Setup & Server" });
  serverTerminal.show(true);

  if (process.platform === "win32") {
    const dir = BACKEND_DIR.replace(/'/g, "''");
    const cmd = [
      `$ErrorActionPreference = 'Stop'`,
      `if (-not (Test-Path '${dir}\\app\\main.py')) { git clone '${repoUrl}' '${dir}' }`,
      `Set-Location '${dir}'`,
      `if (-not (Test-Path '.\\.venv\\Scripts\\python.exe')) { python -m venv .venv; .\\.venv\\Scripts\\python.exe -m pip install -q -r requirements.txt }`,
      `$ol = (ollama list 2>&1) -join "\`n"`,
      `if ($ol -notmatch 'bge-m3') { ollama pull bge-m3:latest }`,
      `if ($ol -notmatch [regex]::Escape('${model}')) { ollama pull '${model}' }`,
      `$env:OLLAMA_MODEL = '${model}'`,
      `.\\.venv\\Scripts\\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port ${port}`,
    ].join("; ");
    serverTerminal.sendText(cmd);
  } else {
    const dir = BACKEND_DIR.replace(/"/g, '\\"');
    const cmd = [
      `if [ ! -f "${dir}/app/main.py" ]; then git clone "${repoUrl}" "${dir}"; fi`,
      `cd "${dir}"`,
      `if [ ! -f ".venv/bin/python" ]; then python3 -m venv .venv && ./.venv/bin/python -m pip install -q -r requirements.txt; fi`,
      `ollama list 2>&1 | grep -q "bge-m3" || ollama pull bge-m3:latest`,
      `ollama list 2>&1 | grep -q "${model}" || ollama pull "${model}"`,
      `OLLAMA_MODEL="${model}" ./.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port ${port}`,
    ].join(" && ");
    serverTerminal.sendText(cmd);
  }

  vscode.window.showInformationMessage(`Starting Xyrus with ${model}… (already-installed models & packages are skipped automatically).`);

  // Poll until server is ready, then refresh views automatically
  let tries = 0;
  const poll = setInterval(async () => {
    tries += 1;
    if (tries > 240) { clearInterval(poll); return; }
    if (await checkServerUp(port)) {
      clearInterval(poll);
      vscode.window.showInformationMessage("Xyrus is ready!");
      if (sidebarProvider) sidebarProvider.refresh();
      if (fullPanel) fullPanel.webview.html = getLiveAppHtml(port);
    }
  }, 3000);
}

async function indexCurrentWorkspace() {
  const { port } = getConfig();
  if (!(await checkServerUp(port))) {
    vscode.window.showWarningMessage("Start Xyrus first before indexing your workspace.");
    return;
  }
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || !folders.length) {
    vscode.window.showWarningMessage("Open a folder in VS Code first to index it in Xyrus.");
    return;
  }
  const folderPath = folders[0].uri.fsPath;
  const folderName = path.basename(folderPath);
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Xyrus: Indexing ${folderName}…`, cancellable: false },
    async () => {
      try {
        const res = await postJson(port, "/api/repos/import", { source: folderPath, name: folderName });
        if (res.status === 200) {
          const repoName = res.data.repo || folderName;
          vscode.window.showInformationMessage(`Xyrus indexed "${repoName}" (${res.data.files_indexed || 0} files). Studio is now editing your real VS Code files.`);
          if (sidebarProvider) sidebarProvider.showLive(repoName);
          if (fullPanel) fullPanel.webview.html = getLiveAppHtml(port, repoName);
        } else {
          vscode.window.showErrorMessage(`Xyrus import failed: ${res.data.detail || res.status}`);
        }
      } catch (err) {
        vscode.window.showErrorMessage(`Xyrus import error: ${err.message}`);
      }
    }
  );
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

  let cmd = "";
  let cwd = root || (activeFile ? path.dirname(activeFile) : os.homedir());

  if (activeFile) {
    const ext = path.extname(activeFile).toLowerCase();
    const q = `"${activeFile}"`;
    if (ext === ".py") cmd = `python ${q}`;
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
          cmd = cand.endsWith(".py") ? `python "${full}"` : `node "${full}"`;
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

function getLiveAppHtml(port, repoName = "") {
  const url = `http://127.0.0.1:${port}${repoName ? `/?repo=${encodeURIComponent(repoName)}` : ""}`;
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0d1016; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .bar { display: flex; align-items: center; gap: 6px; padding: 6px 10px; background: #131720; border-bottom: 1px solid #262b36; color: #cbd5e1; font-size: 12px; }
    .bar b { color: #10a37f; }
    .spacer { flex: 1; }
    .btn { background: #1e2430; border: 1px solid #334155; color: #e2e8f0; border-radius: 6px; padding: 3px 9px; font-size: 11.5px; cursor: pointer; }
    .btn:hover { background: #10a37f; border-color: #10a37f; color: #fff; }
    .btn.run { background: #10a37f; border-color: #10a37f; color: #fff; font-weight: 600; }
    .btn.run:hover { filter: brightness(1.1); }
    iframe { width: 100%; height: calc(100% - 35px); border: 0; display: block; }
  </style>
</head>
<body>
  <div class="bar">
    <b>Xyrus</b><span>Local AI</span>
    <span class="spacer"></span>
    <button class="btn" onclick="vscode.postMessage({type:'setup'})">Setup / Model</button>
  </div>
  <iframe src="${url}" allow="microphone; clipboard-read; clipboard-write"></iframe>
  <script>
    const vscode = acquireVsCodeApi();
    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "xyrus-run-code") {
        vscode.postMessage({ type: "runCode", file: e.data.file || "" });
      }
    });
  </script>
</body>
</html>`;
}

function getSetupHtml(env) {
  const badge = (ok, label) =>
    `<div class="chk ${ok ? "ok" : "miss"}"><span>${ok ? "✓" : "✗"}</span><span>${label}</span></div>`;
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { margin: 0; padding: 18px 16px; background: #0f1219; color: #e5e7eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; line-height: 1.5; }
    .logo { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
    .mark { width: 32px; height: 32px; border-radius: 9px; background: #10a37f; color: #fff; display: grid; place-items: center; font-weight: 800; font-size: 18px; }
    h2 { margin: 0; font-size: 16px; }
    p { color: #9ca3af; margin: 4px 0 14px; font-size: 12.5px; }
    .checks { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 16px; }
    .chk { display: flex; align-items: center; gap: 7px; padding: 7px 10px; border-radius: 8px; background: #161b25; border: 1px solid #262d3d; font-size: 12px; }
    .chk.ok span:first-child { color: #34d399; font-weight: 700; }
    .chk.miss span:first-child { color: #f87171; font-weight: 700; }
    label { display: block; font-size: 12px; color: #cbd5e1; margin-bottom: 5px; font-weight: 600; }
    select, input { width: 100%; box-sizing: border-box; background: #161b25; border: 1px solid #334155; color: #f8fafc; border-radius: 8px; padding: 8px 10px; font-size: 13px; margin-bottom: 12px; outline: none; }
    select:focus, input:focus { border-color: #10a37f; }
    .btn { width: 100%; border: 0; border-radius: 9px; padding: 10px 14px; font-size: 13.5px; font-weight: 600; cursor: pointer; margin-bottom: 8px; }
    .btn.primary { background: linear-gradient(180deg, #12b88f, #0d9472); color: #fff; }
    .btn.primary:hover { filter: brightness(1.08); }
    .btn.ghost { background: #1c222e; border: 1px solid #334155; color: #e2e8f0; }
    .btn.ghost:hover { background: #262f40; }
    .hint { font-size: 11.5px; color: #8b949e; margin-top: 6px; }
  </style>
</head>
<body>
  <div class="logo"><div class="mark">X</div><div><h2>Xyrus Local AI Setup</h2></div></div>
  <p>Choose your local Ollama model and click once to automatically download dependencies, pull the model, and start Xyrus.</p>

  <div class="checks">
    ${badge(env.hasPython, "Python 3.10+")}
    ${badge(env.hasGit, "Git")}
    ${badge(env.hasOllama, "Ollama")}
    ${badge(env.serverUp, "Xyrus Server")}
  </div>

  <label for="model">Choose Ollama Model</label>
  <select id="model">
    <option value="qwen2.5-coder:3b">qwen2.5-coder:3b (Fast · ~2.0 GB · 4–8 GB VRAM)</option>
    <option value="qwen2.5-coder:7b">qwen2.5-coder:7b (Smarter · ~4.7 GB · 8–16 GB VRAM)</option>
    <option value="qwen3:4b">qwen3:4b (Balanced · ~2.5 GB)</option>
    <option value="gemma3:4b">gemma3:4b (General + Code · ~3.4 GB)</option>
    <option value="__custom__">Custom Ollama model name…</option>
  </select>
  <input id="custom" placeholder="e.g. deepseek-coder:6.7b" style="display:none">

  <button class="btn primary" id="go">1-Click Install &amp; Start Xyrus</button>
  ${env.serverUp ? `<button class="btn ghost" id="back-studio">&larr; Back to Studio</button>` : ""}
  ${!env.hasOllama ? `<button class="btn ghost" id="ollama-dl">Download Ollama (Required)</button>` : ""}
  <button class="btn ghost" id="recheck">Re-check Status</button>

  <div class="hint">Installs cleanly into <code>${env.backendDir}</code>. Everything runs 100% locally on your PC.</div>

  <script>
    const vscode = acquireVsCodeApi();
    const sel = document.getElementById("model");
    const cust = document.getElementById("custom");
    sel.addEventListener("change", () => { cust.style.display = sel.value === "__custom__" ? "block" : "none"; });
    document.getElementById("go").addEventListener("click", () => {
      const m = sel.value === "__custom__" ? cust.value.trim() : sel.value;
      vscode.postMessage({ type: "runSetup", model: m || "qwen2.5-coder:3b" });
    });
    const backBtn = document.getElementById("back-studio");
    if (backBtn) backBtn.addEventListener("click", () => vscode.postMessage({ type: "backToStudio" }));
    const dl = document.getElementById("ollama-dl");
    if (dl) dl.addEventListener("click", () => vscode.postMessage({ type: "openOllama" }));
    document.getElementById("recheck").addEventListener("click", () => vscode.postMessage({ type: "recheck" }));
  </script>
</body>
</html>`;
}

function wireWebviewMessages(webview) {
  webview.onDidReceiveMessage(async (msg) => {
    if (msg.type === "runSetup") runAutoSetup(msg.model);
    else if (msg.type === "openOllama") vscode.env.openExternal(vscode.Uri.parse("https://ollama.com/download"));
    else if (msg.type === "recheck") { if (sidebarProvider) sidebarProvider.refresh(); }
    else if (msg.type === "backToStudio") {
      const { port } = getConfig();
      if (sidebarProvider) sidebarProvider.showLive();
      if (fullPanel) fullPanel.webview.html = getLiveAppHtml(port);
    }
    else if (msg.type === "openBrowser") {
      const { port } = getConfig();
      vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${port}`));
    }
    else if (msg.type === "runCode") runProjectCode(msg.file || "");
    else if (msg.type === "index") await indexCurrentWorkspace();
    else if (msg.type === "openFull") vscode.commands.executeCommand("xyrus.open");
    else if (msg.type === "setup") vscode.commands.executeCommand("xyrus.setup");
  });
}

function getSidebarLauncherHtml(env) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { margin: 0; padding: 16px 14px; background: #0f1219; color: #e5e7eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; }
    .logo { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; }
    .mark { width: 28px; height: 28px; border-radius: 8px; background: #10a37f; color: #fff; display: grid; place-items: center; font-weight: 800; font-size: 16px; }
    h3 { margin: 0; font-size: 14.5px; }
    p { color: #9ca3af; font-size: 12px; margin: 0 0 14px; line-height: 1.45; }
    .btn { width: 100%; border: 0; border-radius: 8px; padding: 9px 12px; font-size: 12.5px; font-weight: 600; cursor: pointer; margin-bottom: 8px; }
    .btn.primary { background: linear-gradient(180deg, #12b88f, #0d9472); color: #fff; }
    .btn.ghost { background: #1c222e; border: 1px solid #334155; color: #e2e8f0; }
    .btn.ghost:hover { background: #262f40; }
  </style>
</head>
<body>
  <div class="logo"><div class="mark">X</div><h3>Xyrus AI Studio</h3></div>
  <p>Xyrus opens in the main center editor area so you have full space for your code and AI assistant.</p>
  <button class="btn primary" onclick="vscode.postMessage({type:'openFull'})">Open Xyrus in Main Editor</button>
  <button class="btn ghost" onclick="vscode.postMessage({type:'index'})">Index Current Workspace</button>
  <button class="btn ghost" onclick="vscode.postMessage({type:'setup'})">Setup / Choose Model</button>
  <script>const vscode = acquireVsCodeApi();</script>
</body>
</html>`;
}

class XyrusSidebarProvider {
  constructor() { this._view = null; }
  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    wireWebviewMessages(webviewView.webview);
    this.refresh();
    // Automatically open Xyrus in the main center editor area when clicking the X icon!
    vscode.commands.executeCommand("xyrus.open");
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) vscode.commands.executeCommand("xyrus.open");
    });
  }
  showLive(repoName = "") {
    const { port } = getConfig();
    if (fullPanel) fullPanel.webview.html = getLiveAppHtml(port, repoName);
    this.refresh();
  }
  async refresh(forceSetup = false) {
    if (!this._view) return;
    const { port } = getConfig();
    const env = await getEnvStatus(port);
    this._view.webview.html = forceSetup ? getSetupHtml(env) : getSidebarLauncherHtml(env);
  }
}

function activate(context) {
  sidebarProvider = new XyrusSidebarProvider();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("xyrus.sidebar", sidebarProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.open", async () => {
      const { port } = getConfig();
      let env = await getEnvStatus(port);
      // If already installed on this PC but server isn't running yet, auto-start it without re-installing!
      if (!env.serverUp && isBackendReady()) {
        startExistingServer();
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 750));
          if (await checkServerUp(port)) { env.serverUp = true; break; }
        }
      }
      if (fullPanel) {
        fullPanel.reveal(vscode.ViewColumn.One);
      } else {
        fullPanel = vscode.window.createWebviewPanel("xyrusFull", "Xyrus Studio", vscode.ViewColumn.One, {
          enableScripts: true,
          retainContextWhenHidden: true,
        });
        wireWebviewMessages(fullPanel.webview);
        fullPanel.onDidDispose(() => { fullPanel = null; });
      }
      fullPanel.webview.html = env.serverUp ? getLiveAppHtml(port) : getSetupHtml(env);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.setup", async () => {
      if (sidebarProvider) await sidebarProvider.refresh(true);
      const { port } = getConfig();
      const env = await getEnvStatus(port);
      if (fullPanel) fullPanel.webview.html = getSetupHtml(env);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.runCode", runProjectCode)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.indexWorkspace", indexCurrentWorkspace)
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("xyrus.stop", () => {
      if (serverTerminal) {
        serverTerminal.dispose();
        serverTerminal = null;
        vscode.window.showInformationMessage("Xyrus local server stopped.");
      }
    })
  );
}

function deactivate() {
  if (serverTerminal) {
    try { serverTerminal.dispose(); } catch (_) {}
    serverTerminal = null;
  }
}

module.exports = { activate, deactivate };
