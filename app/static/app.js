/* Xyrus - ChatGPT-style front end for the codebase RAG backend. */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SAMPLE_QUESTIONS = [
  "How does borrowing a book work and what limits apply?",
  "How are late fees calculated?",
  "How are passwords stored?",
  "Which endpoints require authentication?",
];
const GENERIC_QUESTIONS = [
  "What does this project do?",
  "Explain the overall structure of this project",
  "Where is the main entry point?",
  "Which libraries or frameworks does it use?",
];

const ICON = {
  folder: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  up: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v11H3V10z"/><path d="M7 10l4-8a3 3 0 0 1 3 3v4h6a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21H7"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 14V3h4v11z"/><path d="M17 14l-4 8a3 3 0 0 1-3-3v-4H4a2 2 0 0 1-2-2.3l1.4-8A2 2 0 0 1 5.4 3H17"/></svg>',
};

/* ------------------------------------------------------------------ api */
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let msg = data.detail || res.statusText;
    if (Array.isArray(msg)) msg = msg.map((m) => m.msg || JSON.stringify(m)).join("; ");
    throw new Error(msg);
  }
  return data;
}

let toastTimer = null;
function toast(msg, ms = 3500) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => (t.hidden = true), ms);
}

/* ---------------------------------------------------------------- state */
const CHATS_KEY = "xyrus.chats.v1";
const REPO_KEY = "xyrus.repo";
let chats = [];
let chat = blankChat();
let busy = false;
let cfg = null; // upload limits from the server
let reposMeta = [];
let pendingEl = null;

const currentUiMode = () => ($("#app").classList.contains("ide-mode") ? "ide" : "chat");
let activeChatByMode = { chat: null, ide: null };

function blankChat(mode = "chat") {
  return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), mode, title: "New chat", repo: "", messages: [], updated: Date.now() };
}

function loadChats() {
  try {
    const raw = JSON.parse(localStorage.getItem(CHATS_KEY) || "[]");
    chats = Array.isArray(raw) ? raw : [];
  } catch (_) {
    chats = [];
  }
}

function saveChats() {
  const slim = chats.slice(0, 40).map((c) => ({
    ...c,
    messages: c.messages.map((m) => (m.citations
      ? { ...m, citations: m.citations.map((x) => ({ ...x, content: String(x.content || "").slice(0, 1500) })) }
      : m)),
  }));
  try {
    localStorage.setItem(CHATS_KEY, JSON.stringify(slim));
  } catch (_) {
    // storage full: keep only the 10 newest chats without sources
    try {
      localStorage.setItem(CHATS_KEY, JSON.stringify(slim.slice(0, 10).map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, citations: [] })) }))));
    } catch (__) { /* give up silently; chat still works in memory */ }
  }
}

function ensureSaved() {
  if (!chats.includes(chat)) chats.unshift(chat);
  chat.updated = Date.now();
}

/* ------------------------------------------------------------- markdown */
function inline(s) {
  return String(s).split(/(`[^`\n]+`)/).map((p, i) => {
    if (i % 2) return `<code>${esc(p.slice(1, -1))}</code>`;
    return esc(p)
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (m, g) => g.split(/\s*,\s*/).map((n) => `<span class="cref">${n}</span>`).join(""));
  }).join("");
}

function blocks(text) {
  const lines = text.split("\n");
  let html = "", list = null, para = [];
  const flushPara = () => { if (para.length) { html += `<p>${para.map(inline).join("<br>")}</p>`; para = []; } };
  const flushList = () => { if (list) { html += `</${list}>`; list = null; } };
  const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (line.trim().startsWith("|") && i + 1 < lines.length && isSep(lines[i + 1])) {
      flushPara(); flushList();
      const head = cells(line);
      i += 1;
      let rows = "";
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith("|")) { i += 1; rows += `<tr>${cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`; }
      html += `<div class="card" style="padding:0"><table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr>${rows}</table></div>`;
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flushPara(); flushList();
      const lvl = Math.min(m[1].length, 4);
      html += `<h${lvl}>${inline(m[2])}</h${lvl}>`;
    } else if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushPara(); flushList(); html += "<hr>";
    } else if ((m = /^\s*[-*\u2022]\s+(.*)$/.exec(line))) {
      flushPara();
      if (list !== "ul") { flushList(); html += "<ul>"; list = "ul"; }
      html += `<li>${inline(m[1])}</li>`;
    } else if ((m = /^\s*(\d+)[.)]\s+(.*)$/.exec(line))) {
      flushPara();
      if (list !== "ol") { flushList(); html += "<ol>"; list = "ol"; }
      html += `<li>${inline(m[2])}</li>`;
    } else if (!line.trim()) {
      flushPara(); flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara(); flushList();
  return html;
}

const _KW = new Set([
  "def","class","import","from","return","if","elif","else","for","while","try","except","finally",
  "with","as","async","await","yield","raise","pass","break","continue","lambda","in","is","not",
  "and","or","del","global","nonlocal","assert","const","let","var","function","export","default",
  "new","switch","case","throw","catch","typeof","instanceof","void","struct","enum","pub","fn",
  "match","impl","use","mod","package","interface","type","extends","implements","static","public",
  "private","protected","final","virtual","override","include","define",
]);
const _LIT = new Set(["None","True","False","null","true","false","undefined","self","cls","this","super"]);
const _TOK_RE = /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|@[A-Za-z_][\w.]*|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*(?=\s*\()|\b[A-Z][A-Za-z0-9_]*\b|\b[A-Za-z_]\w*\b)/g;

function highlightLine(line) {
  let out = "", last = 0;
  _TOK_RE.lastIndex = 0;
  for (let m; (m = _TOK_RE.exec(line)); ) {
    if (m.index > last) out += esc(line.slice(last, m.index));
    const t = m[0];
    let cls = "";
    if (t.startsWith("#") || t.startsWith("//") || t.startsWith("/*")) cls = "tok-com";
    else if (t[0] === '"' || t[0] === "'" || t[0] === "`") cls = "tok-str";
    else if (t[0] === "@") cls = "tok-dec";
    else if (/^\d/.test(t)) cls = "tok-num";
    else if (_KW.has(t)) cls = "tok-kw";
    else if (_LIT.has(t)) cls = "tok-lit";
    else if (line[m.index + t.length] === "(") cls = "tok-fn";
    else if (/^[A-Z]/.test(t) && /[a-z]/.test(t)) cls = "tok-cls";
    else if (/^[A-Z][A-Z0-9_]{2,}$/.test(t)) cls = "tok-const";
    out += cls ? `<span class="${cls}">${esc(t)}</span>` : esc(t);
    last = m.index + t.length;
  }
  if (last < line.length) out += esc(line.slice(last));
  return out;
}

function highlightCode(code) {
  return String(code ?? "").split("\n").map((line) => {
    const ln = line.match(/^(\s*\d+\|\s?)(.*)$/);
    if (ln) return `<span class="tok-ln">${esc(ln[1])}</span>${highlightLine(ln[2])}`;
    return highlightLine(line);
  }).join("\n");
}

function renderMarkdown(text) {
  return String(text ?? "").split("```").map((part, i) => {
    if (i % 2 === 0) return blocks(part);
    let lang = "", code = part;
    const nl = part.indexOf("\n");
    if (nl !== -1 && /^[\w+#.\-]*$/.test(part.slice(0, nl).trim())) { lang = part.slice(0, nl).trim(); code = part.slice(nl + 1); }
    return `<div class="codeblock"><div class="codehead"><span>${esc(lang || "code")}</span><button class="copy" type="button">Copy</button></div><pre><code>${highlightCode(code.replace(/\n$/, ""))}</code></pre></div>`;
  }).join("");
}

function renderCitations(cites, openFirst = false) {
  return cites.map((c, i) => `
    <details class="cite" ${openFirst && i === 0 ? "open" : ""}>
      <summary>
        <span class="num">${esc(c.rank)}</span>
        <span class="path">${esc(c.path)}:${c.start_line}-${c.end_line}</span>
        <span class="sym">${esc(c.symbol)}</span>
        <span class="badge">${esc(c.symbol_type)}</span>
        <span class="badge">${esc(c.language)}</span>
        ${(c.flags || []).map((f) => `<span class="badge flag">${esc(f.replace(/_/g, " "))}</span>`).join("")}
        <button type="button" class="cite-open-ide" data-path="${esc(c.path)}" data-s="${c.start_line}" data-e="${c.end_line}">Open in IDE</button>
        <span class="score">score ${esc(c.score)}</span>
      </summary>
      <pre>${highlightCode(c.content)}</pre>
    </details>`).join("");
}

/* -------------------------------------------------------------- views */
function showView(name) {
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
  document.querySelectorAll(".nav-item[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  if (name === "projects") loadProjects();
  if (name === "dash") loadDashboard();
  if (name === "locate") setTimeout(() => $("#locate-q").focus(), 50);
  if (name === "chat") setTimeout(() => $("#question").focus(), 50);
  closeSidebarOnMobile();
}

const isMobile = () => window.innerWidth <= 800;
function closeSidebarOnMobile() { if (isMobile()) $("#app").classList.remove("side-open"); }
$("#side-open").addEventListener("click", () => {
  if (isMobile()) $("#app").classList.add("side-open"); else $("#app").classList.remove("side-hidden");
});
$("#side-close").addEventListener("click", () => {
  if (isMobile()) $("#app").classList.remove("side-open"); else $("#app").classList.add("side-hidden");
});
$("#scrim").addEventListener("click", () => $("#app").classList.remove("side-open"));
document.querySelectorAll(".nav-item[data-view]").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
$("#nav-new").addEventListener("click", () => startNewChat());

function startNewChat() {
  if (busy) { toast("Please wait for the current answer to finish."); return; }
  const m = currentUiMode();
  chat = blankChat(m);
  chat.repo = $("#repo").value || localStorage.getItem(REPO_KEY) || "";
  activeChatByMode[m] = chat;
  renderAll();
  showView("chat");
}

/* ------------------------------------------------------------ sidebar */
function renderSidebar() {
  const list = $("#chat-list");
  const mode = currentUiMode();
  const visible = chats.filter((c) => (c.mode || "chat") === mode);
  if (!visible.length) { list.innerHTML = `<div class="no-chats">No chats yet</div>`; return; }
  list.innerHTML = visible.map((c) => `
    <div class="chat-item ${c === chat ? "active" : ""}" data-id="${esc(c.id)}">
      <button class="title" title="${esc(c.title)}">${esc(c.title)}</button>
      <button class="del" title="Delete chat" aria-label="Delete chat">${ICON.trash}</button>
    </div>`).join("");
}

$("#chat-list").addEventListener("click", (e) => {
  const item = e.target.closest(".chat-item");
  if (!item) return;
  const c = chats.find((x) => x.id === item.dataset.id);
  if (!c) return;
  if (e.target.closest(".del")) {
    if (busy && c === chat) { toast("Please wait for the current answer to finish."); return; }
    chats = chats.filter((x) => x !== c);
    saveChats();
    if (c === chat) { chat = blankChat(); chat.repo = $("#repo").value; }
    renderAll();
    return;
  }
  if (busy) { toast("Please wait for the current answer to finish."); return; }
  chat = c;
  if (chat.repo && [...$("#repo").options].some((o) => o.value === chat.repo)) $("#repo").value = chat.repo;
  renderAll();
  showView("chat");
});

/* ------------------------------------------------------------- thread */
function messageHtml(m, idx) {
  if (m.role === "user") {
    if (m.attachment) {
      return `<div class="msg user"><div class="attach"><div class="ico">${ICON.folder}</div>
        <div class="t"><b>${esc(m.attachment.name)}</b><small>Folder &middot; ${m.attachment.files} file${m.attachment.files === 1 ? "" : "s"}</small></div></div></div>`;
    }
    return `<div class="msg user"><div class="bubble">${esc(m.content)}</div></div>`;
  }
  if (m.error) {
    return `<div class="msg assistant"><div class="avatar">X</div><div class="body"><div class="answer err-msg">${esc(m.error)}</div></div></div>`;
  }
  const warn = (m.warnings || []).includes("possible_prompt_injection")
    ? `<div class="warning">One or more retrieved snippets contain text that looks like instructions to an AI (possible prompt injection). It was passed to the model as data only.</div>` : "";
  const meta = m.meta
    ? `<span class="meta-txt">${esc(m.meta.generator)} &middot; ${(m.meta.latency_ms / 1000).toFixed(1)} s</span>` : "";
  const rating = m.rating || 0;
  const feedback = m.question
    ? `<button class="act ${rating === 1 ? "chosen" : ""}" data-act="up" title="Helpful">${ICON.up}</button>
       <button class="act ${rating === -1 ? "chosen" : ""}" data-act="down" title="Not helpful">${ICON.down}</button>` : "";
  const sources = m.citations && m.citations.length
    ? `<details class="sources"><summary>Sources (${m.citations.length})</summary>${renderCitations(m.citations)}</details>`
    : (m.question ? `<p class="hint">No matching code was found. Try removing the filters in Search settings.</p>` : "");
  return `<div class="msg assistant" data-idx="${idx}"><div class="avatar">X</div><div class="body">
    ${warn}<div class="answer">${renderMarkdown(m.content)}</div>
    <div class="actions"><button class="act" data-act="copy" title="Copy">${ICON.copy}</button>${feedback}${meta}</div>
    ${sources}</div></div>`;
}

function renderThread() {
  $("#thread").innerHTML = chat.messages.map(messageHtml).join("");
  $("#view-chat").classList.toggle("has-messages", chat.messages.length > 0 || !!pendingEl);
  if (pendingEl) $("#thread").appendChild(pendingEl);
}

function renderEmpty() {
  const repo = $("#repo").value;
  const onlySample = reposMeta.length === 0 || (reposMeta.length === 1 && reposMeta[0].repo === "sample_repo");
  $("#empty-sub").textContent = onlySample
    ? "You are exploring the built-in sample project. Click the + button to add your own folder."
    : repo ? `Asking about ${repo}. Use the + button to add another project.` : "";
  const qs = repo === "sample_repo" ? SAMPLE_QUESTIONS : GENERIC_QUESTIONS;
  $("#chips").innerHTML = qs.map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join("");
}

function renderAll() {
  renderSidebar();
  renderThread();
  renderEmpty();
  scrollDown(false);
}

function scrollDown(smooth = true) {
  const s = $("#scroll");
  s.scrollTo({ top: s.scrollHeight, behavior: smooth ? "smooth" : "auto" });
}

function showPending(text) {
  if (!pendingEl) {
    pendingEl = document.createElement("div");
    pendingEl.className = "msg assistant";
    pendingEl.innerHTML = `<div class="avatar">X</div><div class="body"><div class="typing"><i></i><i></i><i></i></div><span class="status-txt"></span></div>`;
    $("#thread").appendChild(pendingEl);
    $("#view-chat").classList.add("has-messages");
  }
  pendingEl.querySelector(".status-txt").textContent = text || "";
  scrollDown();
}
function hidePending() { if (pendingEl) { pendingEl.remove(); pendingEl = null; } }

$("#thread").addEventListener("click", async (e) => {
  const openBtn = e.target.closest(".cite-open-ide");
  if (openBtn) {
    e.preventDefault();
    e.stopPropagation();
    jumpToIdeFile(openBtn.dataset.path, +openBtn.dataset.s || null, +openBtn.dataset.e || null);
    return;
  }
  const cref = e.target.closest(".cref");
  if (cref) {
    const msgEl = cref.closest(".msg");
    const m = msgEl ? chat.messages[+msgEl.dataset.idx] : null;
    const c = m && m.citations ? m.citations[+cref.textContent.trim() - 1] : null;
    if (c) jumpToIdeFile(c.path, c.start_line, c.end_line);
    return;
  }
  const cp = e.target.closest(".copy");
  if (cp) {
    const code = cp.closest(".codeblock").querySelector("pre").innerText;
    await navigator.clipboard.writeText(code).catch(() => {});
    cp.textContent = "Copied";
    setTimeout(() => (cp.textContent = "Copy"), 1500);
    return;
  }
  const act = e.target.closest(".act");
  if (!act) return;
  const msgEl = act.closest(".msg");
  const m = chat.messages[+msgEl.dataset.idx];
  if (!m) return;
  if (act.dataset.act === "copy") {
    await navigator.clipboard.writeText(m.content).catch(() => {});
    toast("Copied to clipboard", 1500);
  } else {
    const rating = act.dataset.act === "up" ? 1 : -1;
    m.rating = rating;
    saveChats();
    msgEl.querySelectorAll("[data-act=up],[data-act=down]").forEach((b) => b.classList.toggle("chosen", b === act));
    api("/api/feedback", { method: "POST", body: JSON.stringify({
      repo: m.repo || chat.repo, question: m.question, mode: m.mode || "hybrid_rerank", rating,
      latency_ms: m.meta ? m.meta.latency_ms : null,
      citations: (m.citations || []).map((c) => `${c.path}:${c.start_line}-${c.end_line}`) }) })
      .then(() => toast("Thanks, feedback recorded", 1800)).catch((err) => toast(err.message));
  }
});

/* ------------------------------------------------------------ composer */
const SEND_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
const STOP_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
let askController = null;

const qBox = $("#question");
function syncComposer() {
  qBox.style.height = "auto";
  qBox.style.height = Math.min(qBox.scrollHeight, 200) + "px";
  const btn = $("#send-btn");
  if (busy && askController) {
    btn.disabled = false;
    btn.classList.add("busy");
    btn.title = "Stop";
    btn.setAttribute("aria-label", "Stop");
    btn.innerHTML = STOP_ICON;
  } else {
    btn.classList.remove("busy");
    btn.title = "Send";
    btn.setAttribute("aria-label", "Send");
    btn.innerHTML = SEND_ICON;
    btn.disabled = busy || !qBox.value.trim();
  }
}
qBox.addEventListener("input", syncComposer);
qBox.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#ask-form").requestSubmit(); }
});
$("#ask-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (busy && askController) {
    askController.abort();
    return;
  }
  const q = qBox.value.trim();
  if (!q || busy) return;
  qBox.value = "";
  syncComposer();
  send(q);
});
$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (b) send(b.textContent);
});

function filters() {
  return { language: $("#f-lang").value || null, symbol_type: $("#f-type").value || null, path_glob: $("#f-path").value || null };
}

async function send(q) {
  if (busy) return;
  const repo = $("#repo").value;
  if (!repo) { toast("No project is ready yet. Add one with the + button."); return; }
  showView("chat");
  const target = chat;
  target.repo = repo;
  ensureSaved();
  target.messages.push({ role: "user", content: q });
  if (target.title === "New chat") target.title = q.length > 46 ? q.slice(0, 46) + "…" : q;
  saveChats();
  busy = true;
  askController = new AbortController();
  syncComposer();
  renderThread();
  renderSidebar();
  showPending("Searching your code…");
  const mode = $("#mode").value;
  const assistantMsg = {
    role: "assistant", content: "", citations: [], warnings: [], question: q, repo, mode,
    meta: { generator: "", retrieval_ms: 0, latency_ms: 0 },
  };
  let liveAnswerEl = null;
  let pushed = false;
  const ensureLiveBubble = () => {
    if (pushed) return;
    pushed = true;
    hidePending();
    target.messages.push(assistantMsg);
    if (target === chat) {
      renderThread();
      const nodes = $("#thread").querySelectorAll(".msg.assistant .answer");
      liveAnswerEl = nodes[nodes.length - 1] || null;
      scrollDown(false);
    }
  };

  try {
    const res = await fetch("/api/ask/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: askController.signal,
      body: JSON.stringify({
        repo, question: q, mode, filters: filters(), session_id: target.id,
        active_file: ideState.repo === repo ? (ideState.path || null) : null,
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || res.statusText);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let eventName = "message";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const raw of lines) {
        const line = raw.trimEnd();
        if (!line) { eventName = "message"; continue; }
        if (line.startsWith("event:")) { eventName = line.slice(6).trim(); continue; }
        if (!line.startsWith("data:")) continue;
        let payload;
        try { payload = JSON.parse(line.slice(5).trim()); } catch (_) { continue; }
        if (eventName === "meta") {
          assistantMsg.citations = payload.citations || [];
          assistantMsg.warnings = payload.warnings || [];
          assistantMsg.meta.generator = payload.generator || "";
          assistantMsg.meta.retrieval_ms = payload.retrieval_ms || 0;
          ensureLiveBubble();
        } else if (eventName === "token") {
          ensureLiveBubble();
          assistantMsg.content += payload.t || "";
          if (target === chat && liveAnswerEl) {
            liveAnswerEl.innerHTML = renderMarkdown(assistantMsg.content);
            scrollDown(false);
          }
        } else if (eventName === "done") {
          assistantMsg.meta.latency_ms = payload.latency_ms || 0;
          if (payload.generator) assistantMsg.meta.generator = payload.generator;
        }
      }
    }
    if (!pushed) {
      assistantMsg.content = assistantMsg.content || "(No response)";
      target.messages.push(assistantMsg);
    }
  } catch (err) {
    if (err.name === "AbortError") {
      if (pushed) {
        assistantMsg.content = (assistantMsg.content ? assistantMsg.content + "\n\n" : "") + "*Stopped.*";
      } else {
        target.messages.push({ role: "assistant", content: "*Stopped.*" });
      }
    } else {
      target.messages.push({ role: "assistant", error: err.message });
    }
  } finally {
    busy = false;
    askController = null;
    hidePending();
    target.updated = Date.now();
    saveChats();
    if (target === chat) { renderThread(); scrollDown(); }
    renderSidebar();
    syncComposer();
  }
}

/* --------------------------------------------------- popovers + dialogs */
const plusPop = $("#plus-pop"), settingsPop = $("#settings-pop");
$("#plus-btn").addEventListener("click", (e) => { e.stopPropagation(); settingsPop.hidden = true; plusPop.hidden = !plusPop.hidden; });
$("#settings-btn").addEventListener("click", (e) => { e.stopPropagation(); plusPop.hidden = true; settingsPop.hidden = !settingsPop.hidden; });
document.addEventListener("click", (e) => {
  if (!plusPop.contains(e.target)) plusPop.hidden = true;
  if (!settingsPop.contains(e.target)) settingsPop.hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { plusPop.hidden = true; settingsPop.hidden = true; closeGitModal(); }
});

function openGitModal() {
  plusPop.hidden = true;
  $("#import-msg").innerHTML = "";
  $("#git-modal").hidden = false;
  setTimeout(() => $("#import-src").focus(), 50);
}
function closeGitModal() { $("#git-modal").hidden = true; }
$("#pick-git").addEventListener("click", openGitModal);
$("#projects-add").addEventListener("click", () => { showView("chat"); $("#folder-input").click(); });
$("#import-cancel").addEventListener("click", closeGitModal);
$("#git-modal").addEventListener("mousedown", (e) => { if (e.target === $("#git-modal")) closeGitModal(); });

/* -------------------------------------------------------------- repos */
async function refreshStatus(selected) {
  const status = await api("/api/status");
  cfg = status.upload;
  const o = status.ollama || {};
  $("#llm-dot").className = "dot " + (o.up && o.installed ? "on" : "off");
  $("#llm-label").textContent = !o.up ? "Ollama is not running" : !o.installed ? `Model ${o.model} not installed` : `${o.model} · ready`;

  const sel = $("#repo");
  const current = selected || chat.repo || sel.value || localStorage.getItem(REPO_KEY) || "";
  if (!status.repos.length) {
    sel.innerHTML = "<option value=''>Preparing sample project…</option>";
    sel.dataset.sig = "";
    setTimeout(() => refreshStatus().then(renderEmpty).catch(() => {}), 3000);
  } else {
    const pick = status.repos.includes(current) ? current : (status.repos.find((r) => r !== "sample_repo") || status.repos[0]);
    const html = status.repos.map((r) => `<option value="${esc(r)}" ${r === pick ? "selected" : ""}>${esc(r)}</option>`).join("");
    if (sel.dataset.sig !== html) { sel.innerHTML = html; sel.dataset.sig = html; } // do not rebuild (and close) an open dropdown
    sel.value = pick;
  }
  return status;
}

async function refreshRepos() {
  reposMeta = await api("/api/repos");
  const langs = new Set();
  reposMeta.forEach((r) => Object.keys(r.languages).forEach((l) => langs.add(l)));
  const keep = $("#f-lang").value;
  $("#f-lang").innerHTML = "<option value=''>Any</option>" + [...langs].sort().map((l) => `<option>${esc(l)}</option>`).join("");
  $("#f-lang").value = keep;
  return reposMeta;
}

async function refreshAll(selected) {
  await refreshStatus(selected);
  await refreshRepos();
  renderEmpty();
  if ($("#app").classList.contains("ide-mode")) loadIdeFiles($("#repo").value);
}

$("#repo").addEventListener("change", () => {
  const v = $("#repo").value;
  localStorage.setItem(REPO_KEY, v);
  chat.repo = v;
  if (chats.includes(chat)) saveChats();
  renderEmpty();
  if ($("#app").classList.contains("ide-mode")) loadIdeFiles(v, true);
});

async function loadProjects() {
  const repos = await refreshRepos();
  $("#repo-list").innerHTML = repos.length ? repos.map((r) => `
    <div class="proj">
      <div class="ico">${ICON.folder}</div>
      <div class="info"><b>${esc(r.repo)}</b>
        <small>${esc(r.source)}</small>
        <small>${r.files_indexed} files &middot; ${r.chunks} chunks &middot; ${r.secrets_redacted} secrets redacted${r.injection_flags ? ` &middot; ${r.injection_flags} injection flags` : ""}</small>
        <small>${Object.entries(r.languages).map(([k, v]) => `${esc(k)} ${v}`).join(", ")}</small>
      </div>
      <button class="ghost" data-use="${esc(r.repo)}">Chat</button>
      <button class="ghost" data-del="${esc(r.repo)}">Remove</button>
    </div>`).join("") : `<p class="hint">No projects yet.</p>`;
}

$("#repo-list").addEventListener("click", async (e) => {
  const use = e.target.closest("[data-use]");
  if (use) {
    $("#repo").value = use.dataset.use;
    $("#repo").dispatchEvent(new Event("change"));
    if (chat.messages.length) startNewChat(); else { chat.repo = use.dataset.use; showView("chat"); }
    return;
  }
  const del = e.target.closest("[data-del]");
  if (del) {
    if (!confirm(`Remove the project "${del.dataset.del}"? Its index will be deleted.`)) return;
    try {
      await api("/api/repos/" + encodeURIComponent(del.dataset.del), { method: "DELETE" });
      await refreshStatus();
      await loadProjects();
      renderEmpty();
    } catch (err) { toast(err.message); }
  }
});

/* -------------------------------------------------- folder upload (+) */
$("#pick-folder").addEventListener("click", () => { plusPop.hidden = true; $("#folder-input").click(); });
$("#folder-input").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = ""; // allow picking the same folder again
  if (files.length) await uploadFolder(files);
});

function pickFiles(files) {
  const ext = new Set(cfg.extensions), extra = new Set(cfg.extra_names), skipDirs = new Set(cfg.skip_dirs);
  const sensitive = new RegExp(cfg.sensitive_pattern, "i");
  const keep = [];
  for (const f of files) {
    const parts = (f.webkitRelativePath || f.name).split("/").slice(1);
    if (!parts.length) continue;
    const fname = parts[parts.length - 1], lower = fname.toLowerCase();
    if (parts.slice(0, -1).some((d) => skipDirs.has(d) || d.startsWith("."))) continue;
    if (sensitive.test(fname)) continue;
    if (lower.includes(".") && !ext.has(lower.slice(lower.lastIndexOf("."))) && !extra.has(lower)) continue;
    if (f.size > cfg.max_file_bytes || f.size === 0) continue;
    keep.push({ file: f, path: parts.join("/") });
    if (keep.length >= cfg.max_files) break;
  }
  return keep;
}

async function uploadFolder(files) {
  if (busy) { toast("Please wait for the current task to finish."); return; }
  if (!cfg) { try { await refreshStatus(); } catch (_) { toast("The server is not reachable."); return; } }
  const rootName = (files[0].webkitRelativePath || "folder").split("/")[0] || "folder";
  const name = rootName.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "project";
  const keep = pickFiles(files);
  showView("chat");
  if (!keep.length) { toast(`No supported code or text files found in "${rootName}".`, 5000); return; }

  const target = chat;
  ensureSaved();
  target.messages.push({ role: "user", attachment: { name: rootName, files: keep.length } });
  if (target.title === "New chat") target.title = rootName;
  saveChats();
  busy = true;
  syncComposer();
  renderThread();
  renderSidebar();

  try {
    let sent = 0, written = 0, first = true, i = 0;
    while (i < keep.length) {
      const batch = []; let bytes = 0;
      while (i < keep.length && batch.length < 100 && (batch.length === 0 || bytes + keep[i].file.size < 3_000_000)) {
        bytes += keep[i].file.size; batch.push(keep[i]); i += 1;
      }
      showPending(`Uploading ${rootName}… ${sent}/${keep.length} files`);
      const payload = [];
      for (const it of batch) {
        const content = await it.file.text();
        if (content.includes("\u0000")) continue; // binary file
        payload.push({ path: it.path, content });
      }
      const r = await api("/api/uploads", { method: "POST", body: JSON.stringify({ name, reset: first, files: payload }) });
      first = false;
      sent += batch.length;
      written += r.written;
    }
    showPending(`Reading and indexing ${written} files… this can take a minute`);
    const rep = await api("/api/uploads/index", { method: "POST", body: JSON.stringify({ name, label: rootName }) });
    await refreshAll(rep.repo);
    target.repo = rep.repo;
    target.messages.push({
      role: "assistant",
      content: `I've indexed **${rootName}**: ${rep.files_indexed} files split into ${rep.chunks} searchable pieces`
        + (rep.secrets_redacted ? `, with ${rep.secrets_redacted} secret${rep.secrets_redacted === 1 ? "" : "s"} redacted` : "")
        + `.\n\nAsk me anything about this project, for example how a function works or where something is implemented.`,
    });
  } catch (err) {
    target.messages.push({ role: "assistant", error: `Could not add "${rootName}": ${err.message}` });
  } finally {
    busy = false;
    hidePending();
    target.updated = Date.now();
    saveChats();
    if (target === chat) { renderThread(); scrollDown(); }
    renderSidebar();
    syncComposer();
  }
}

/* -------------------------------------------- import via link or path */
$("#import-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#import-go");
  btn.disabled = true;
  $("#import-msg").innerHTML = `<p class="hint">Importing and indexing. This can take a minute for larger repositories…</p>`;
  try {
    const r = await api("/api/repos/import", { method: "POST", body: JSON.stringify({ source: $("#import-src").value, name: $("#import-name").value || null }) });
    await refreshAll(r.repo);
    closeGitModal();
    $("#import-src").value = ""; $("#import-name").value = "";
    ensureSaved();
    chat.repo = r.repo;
    chat.messages.push({ role: "assistant", content: `I've indexed **${r.repo}**: ${r.files_indexed} files split into ${r.chunks} searchable pieces. Ask me anything about it.` });
    if (chat.title === "New chat") chat.title = r.repo;
    saveChats();
    renderAll();
    showView("chat");
  } catch (err) {
    $("#import-msg").innerHTML = `<p class="error">${esc(err.message)}</p>`;
  } finally {
    btn.disabled = false;
  }
});

/* ------------------------------------------------------------- locate */
$("#locate-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#locate-q").value.trim();
  if (!q) return;
  $("#locate-out").innerHTML = `<p class="hint">Searching…</p>`;
  try {
    const r = await api("/api/locate", { method: "POST", body: JSON.stringify({ repo: $("#repo").value, query: q }) });
    $("#locate-out").innerHTML = `<p class="hint">${r.results.length} results in ${r.latency_ms} ms</p>` + renderCitations(r.results, true);
  } catch (err) {
    $("#locate-out").innerHTML = `<div class="card error">${esc(err.message)}</div>`;
  }
});

$("#locate-out").addEventListener("click", (e) => {
  const openBtn = e.target.closest(".cite-open-ide");
  if (openBtn) {
    e.preventDefault();
    e.stopPropagation();
    jumpToIdeFile(openBtn.dataset.path, +openBtn.dataset.s || null, +openBtn.dataset.e || null);
  }
});

/* ---------------------------------------------------------- dashboard */
const pct = (v) => (v == null ? "-" : (v * 100).toFixed(1) + "%");

async function loadDashboard() {
  $("#dash-out").innerHTML = `<p class="hint">Loading…</p>`;
  let d;
  try { d = await api("/api/dashboard"); } catch (err) { $("#dash-out").innerHTML = `<p class="error">${esc(err.message)}</p>`; return; }
  const f = d.feedback;
  let html = `<div class="kpis">
    <div class="kpi"><div class="v">${f.queries}</div><div class="l">Questions asked</div></div>
    <div class="kpi"><div class="v">${f.avg_latency_ms} ms</div><div class="l">Average latency</div></div>
    <div class="kpi"><div class="v"><span class="up">${f.thumbs_up}</span> / <span class="down">${f.thumbs_down}</span></div><div class="l">Helpful / not helpful</div></div>
    <div class="kpi"><div class="v">${pct(f.satisfaction)}</div><div class="l">Satisfaction</div></div>
  </div>`;

  if (d.eval) {
    const modes = d.eval.modes;
    const metrics = ["recall@1", "recall@3", "recall@5", "recall@10", "mrr@10", "file_recall@5"];
    const best = {};
    metrics.forEach((m) => (best[m] = Math.max(...modes.map((x) => x.metrics[m]))));
    html += `<div class="card"><h3>Retrieval benchmark (${d.eval.n_questions} questions, ${esc(d.eval.repo)})</h3>
      <table><tr><th>Mode</th>${metrics.map((m) => `<th class="num">${m}</th>`).join("")}<th class="num">avg ms</th></tr>
      ${modes.map((x) => `<tr><td>${esc(x.mode)}</td>${metrics.map((m) => `<td class="num ${x.metrics[m] === best[m] ? "best" : ""}">${x.metrics[m].toFixed(3)}</td>`).join("")}<td class="num">${x.avg_latency_ms}</td></tr>`).join("")}
      </table>
      <p class="hint">Recall@k: share of questions whose expected function/section appears in the top k results. MRR: average of 1/rank of the first correct result. Generated ${esc(d.eval.generated_at)} by <code>python eval/run_eval.py</code>.</p></div>`;
    const cats = Object.keys(modes[0].by_category);
    html += `<div class="card"><h3>Recall@5 by question category</h3><table><tr><th>Category</th>${modes.map((x) => `<th>${esc(x.mode)}</th>`).join("")}</tr>
      ${cats.map((c) => `<tr><td>${esc(c)}</td>${modes.map((x) => { const v = x.by_category[c]["recall@5"]; return `<td><div style="display:flex;gap:8px;align-items:center"><div class="bar"><div style="width:${v * 100}%"></div></div>${v.toFixed(2)}</div></td>`; }).join("")}</tr>`).join("")}
      </table></div>`;
  } else {
    html += `<div class="card hint">No benchmark report yet. Run <code>python eval/run_eval.py</code>.</div>`;
  }

  html += `<div class="card"><h3>Recent feedback</h3>${f.recent.length ? `<table><tr><th>Question</th><th>Mode</th><th>Rating</th></tr>
    ${f.recent.map((r) => `<tr><td>${esc(r.question)}</td><td>${esc(r.mode)}</td><td class="${r.rating > 0 ? "up" : "down"}">${r.rating > 0 ? "helpful" : "not helpful"}</td></tr>`).join("")}</table>` : "<p class='hint'>No feedback yet.</p>"}</div>`;
  $("#dash-out").innerHTML = html;
}

/* ------------------------------------------------------ offline STT */
(function initSTT() {
  const btn = $("#mic-btn");
  if (!btn) return;
  let recorder = null, stream = null, chunks = [], busy = false;

  const stopTracks = () => { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } };

  btn.addEventListener("click", async () => {
    if (busy) return;
    if (recorder && recorder.state === "recording") {
      recorder.stop();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("Microphone not supported in this browser.");
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunks = [];
      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = async () => {
        btn.classList.remove("recording");
        btn.title = "Transcribing...";
        stopTracks();
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        recorder = null;
        if (blob.size < 200) { btn.title = "Voice input (offline Whisper)"; return; }
        busy = true;
        btn.classList.add("busy");
        try {
          const fd = new FormData();
          fd.append("audio", blob, "recording.webm");
          const r = await fetch("/api/stt", { method: "POST", body: fd });
          const data = await r.json();
          if (!r.ok) throw new Error(data.detail || r.statusText);
          const txt = (data.text || "").trim();
          if (txt) {
            const q = $("#question");
            q.value = q.value ? q.value.trimEnd() + " " + txt : txt;
            q.dispatchEvent(new Event("input"));
            q.focus();
          } else {
            toast("No speech detected.");
          }
        } catch (err) {
          toast("STT failed: " + err.message);
        } finally {
          busy = false;
          btn.classList.remove("busy");
          btn.title = "Voice input (offline Whisper)";
        }
      };
      recorder.start();
      btn.classList.add("recording");
      btn.title = "Click to stop recording";
    } catch (err) {
      stopTracks();
      toast("Microphone access denied: " + err.message);
    }
  });
})();

/* ---------------------------------------------------- VS Code IDE mode */
const UI_MODE_KEY = "xyrus.ui_mode";
const ideState = { repo: "", files: [], path: "", lines: [], lang: "", selStart: null, selEnd: null };

function dotClass(lang) {
  if (lang === "python") return "py";
  if (lang === "javascript" || lang === "typescript") return "js";
  if (lang === "markdown") return "md";
  if (lang === "html" || lang === "css") return "html";
  if (lang === "config") return "cfg";
  return "";
}

function setUiMode(mode, skipAutoOpen = false) {
  const isIde = mode === "ide";
  const next = isIde ? "ide" : "chat";
  const prev = currentUiMode();
  if (prev !== next) {
    activeChatByMode[prev] = chat;
    if (!activeChatByMode[next]) {
      const existing = chats.find((c) => (c.mode || "chat") === next);
      activeChatByMode[next] = existing || blankChat(next);
      if (!activeChatByMode[next].repo) activeChatByMode[next].repo = $("#repo").value || localStorage.getItem(REPO_KEY) || "";
    }
    chat = activeChatByMode[next];
  }
  localStorage.setItem(UI_MODE_KEY, next);
  $("#app").classList.toggle("ide-mode", isIde);
  $("#app").classList.toggle("side-hidden", isIde);
  document.querySelectorAll("#ui-switch .ui-tab").forEach((b) => b.classList.toggle("active", b.dataset.ui === next));
  renderAll();
  showView("chat");
  if (isIde) {
    const repo = $("#repo").value;
    if (repo && (ideState.repo !== repo || !ideState.files.length)) {
      loadIdeFiles(repo, !skipAutoOpen);
    }
  }
}

$("#ui-switch").addEventListener("click", (e) => {
  const b = e.target.closest(".ui-tab");
  if (b) setUiMode(b.dataset.ui);
});

async function loadIdeFiles(repo, autoOpen = true) {
  if (!repo) {
    $("#ide-tree").innerHTML = `<div class="no-chats">No project selected</div>`;
    $("#ide-file-count").textContent = "0";
    return;
  }
  try {
    const r = await api(`/api/repos/${encodeURIComponent(repo)}/files`);
    ideState.repo = repo;
    ideState.files = r.files || [];
    $("#ide-file-count").textContent = String(ideState.files.length);
    renderIdeTree();
    if (autoOpen) {
      const stillValid = ideState.path && ideState.files.some((f) => f.path === ideState.path);
      if (!stillValid) {
        const readme = ideState.files.find((f) => !f.secondary && /^readme/i.test(f.path));
        const first = readme || ideState.files.find((f) => !f.secondary) || ideState.files[0];
        if (first) await openIdeFile(first.path);
        else clearIdeEditor();
      }
    }
  } catch (err) {
    $("#ide-tree").innerHTML = `<div class="no-chats">${esc(err.message)}</div>`;
  }
}

function clearIdeEditor() {
  ideState.path = ""; ideState.lines = []; ideState.selStart = null; ideState.selEnd = null;
  $("#ide-crumb").textContent = "Select a file from the explorer";
  $("#ide-actions").hidden = true;
  $("#ide-empty").hidden = false;
  $("#ide-code-table").hidden = true;
  $("#ide-code-body").innerHTML = "";
  syncIdeSelectionUI();
}

function renderIdeTree() {
  const q = ($("#ide-filter").value || "").trim().toLowerCase();
  const treeEl = $("#ide-tree");
  if (!ideState.files.length) {
    treeEl.innerHTML = `<div class="no-chats">No indexed files</div>`;
    return;
  }
  if (q) {
    const matches = ideState.files.filter((f) => f.path.toLowerCase().includes(q)).slice(0, 200);
    treeEl.innerHTML = matches.length
      ? matches.map((f) => `<button type="button" class="tree-file ${f.path === ideState.path ? "active" : ""}" data-path="${esc(f.path)}" title="${esc(f.path)}"><span class="f-dot ${dotClass(f.language)}"></span><span class="f-name">${esc(f.path)}</span></button>`).join("")
      : `<div class="no-chats">No matching files</div>`;
    return;
  }

  const root = { dirs: new Map(), files: [], count: 0, secondary: false };
  for (const f of ideState.files) {
    const parts = f.path.split("/");
    let cur = root;
    cur.count++;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (!cur.dirs.has(seg)) cur.dirs.set(seg, { name: seg, dirs: new Map(), files: [], count: 0, secondary: i === 0 && f.secondary });
      cur = cur.dirs.get(seg);
      cur.count++;
    }
    cur.files.push(f);
  }

  function renderNode(node, depth) {
    let html = "";
    const dirs = [...node.dirs.values()].sort((a, b) => (a.secondary - b.secondary) || a.name.localeCompare(b.name));
    for (const d of dirs) {
      const open = !d.secondary && depth < 1 ? "open" : "";
      html += `<details class="tree-dir ${d.secondary ? "secondary" : ""}" ${open}>
        <summary><span class="chev">&#9654;</span><span>${esc(d.name)}</span><span class="dir-cnt">${d.count}</span></summary>
        <div class="tree-children">${renderNode(d, depth + 1)}</div>
      </details>`;
    }
    const files = [...node.files].sort((a, b) => a.path.localeCompare(b.path));
    for (const f of files) {
      const fname = f.path.split("/").pop();
      html += `<button type="button" class="tree-file ${f.path === ideState.path ? "active" : ""}" data-path="${esc(f.path)}" title="${esc(f.path)} (${f.lines} lines)"><span class="f-dot ${dotClass(f.language)}"></span><span class="f-name">${esc(fname)}</span></button>`;
    }
    return html;
  }
  treeEl.innerHTML = renderNode(root, 0);
}

$("#ide-filter").addEventListener("input", renderIdeTree);
$("#ide-tree").addEventListener("click", (e) => {
  const btn = e.target.closest(".tree-file");
  if (btn) openIdeFile(btn.dataset.path);
});

async function openIdeFile(path, startLine = null, endLine = null) {
  const repo = $("#repo").value;
  if (!repo || !path) return;
  try {
    const r = await api(`/api/repos/${encodeURIComponent(repo)}/file?path=${encodeURIComponent(path)}&session_id=${encodeURIComponent(chat.id)}`);
    ideState.repo = repo;
    ideState.path = r.path;
    ideState.lines = r.lines || [];
    ideState.lang = r.language || "text";
    ideState.selStart = startLine ? Math.max(1, Math.min(ideState.lines.length, startLine)) : null;
    ideState.selEnd = endLine ? Math.max(ideState.selStart || 1, Math.min(ideState.lines.length, endLine)) : ideState.selStart;

    $("#ide-crumb").innerHTML = `${esc(r.path)}<span class="muted">${esc(r.language)} &middot; ${r.total_lines} lines</span>`;
    $("#ide-actions").hidden = false;
    $("#ide-empty").hidden = true;
    $("#ide-code-table").hidden = false;
    $("#ide-code-body").innerHTML = ideState.lines.map((line, i) => {
      const n = i + 1;
      const sel = ideState.selStart && n >= ideState.selStart && n <= ideState.selEnd ? "sel" : "";
      return `<tr data-ln="${n}" class="${sel}"><td class="ln">${n}</td><td class="cd">${highlightLine(line)}</td></tr>`;
    }).join("");

    document.querySelectorAll("#ide-tree .tree-file").forEach((b) => b.classList.toggle("active", b.dataset.path === r.path));
    syncIdeSelectionUI();

    if (ideState.selStart) {
      const row = $(`#ide-code-body tr[data-ln="${ideState.selStart}"]`);
      if (row) row.scrollIntoView({ block: "center", behavior: "smooth" });
    } else {
      $("#ide-code-scroll").scrollTop = 0;
    }
  } catch (err) {
    toast("Could not load file: " + err.message);
  }
}

function syncIdeSelectionUI() {
  const pill = $("#ide-ctx-pill");
  const askSel = $("#ide-ask-sel"), expSel = $("#ide-explain-sel"), clrSel = $("#ide-clear-sel");
  if (!ideState.path) {
    pill.hidden = true;
    askSel.hidden = expSel.hidden = clrSel.hidden = true;
    return;
  }
  const hasSel = ideState.selStart != null && ideState.selEnd != null;
  const rangeTxt = hasSel ? (ideState.selStart === ideState.selEnd ? `L${ideState.selStart}` : `L${ideState.selStart}-L${ideState.selEnd}`) : "";
  pill.hidden = false;
  pill.textContent = hasSel ? `${ideState.path}:${rangeTxt}` : ideState.path;
  pill.title = `Active context: ${pill.textContent}`;
  askSel.hidden = expSel.hidden = clrSel.hidden = !hasSel;
  if (hasSel) {
    askSel.textContent = `Ask AI (${rangeTxt})`;
    expSel.textContent = `Explain ${rangeTxt}`;
  }
}

$("#ide-code-body").addEventListener("click", (e) => {
  const td = e.target.closest("td.ln");
  if (!td) return;
  const ln = +td.parentElement.dataset.ln;
  if (!ln) return;
  if (e.shiftKey && ideState.selStart != null) {
    const a = Math.min(ideState.selStart, ln), b = Math.max(ideState.selStart, ln);
    ideState.selStart = a; ideState.selEnd = b;
  } else if (ideState.selStart === ln && ideState.selEnd === ln) {
    ideState.selStart = ideState.selEnd = null;
  } else {
    ideState.selStart = ideState.selEnd = ln;
  }
  document.querySelectorAll("#ide-code-body tr").forEach((tr) => {
    const n = +tr.dataset.ln;
    tr.classList.toggle("sel", ideState.selStart != null && n >= ideState.selStart && n <= ideState.selEnd);
  });
  syncIdeSelectionUI();
});

$("#ide-clear-sel").addEventListener("click", () => {
  ideState.selStart = ideState.selEnd = null;
  document.querySelectorAll("#ide-code-body tr.sel").forEach((tr) => tr.classList.remove("sel"));
  syncIdeSelectionUI();
});

$("#ide-ask-sel").addEventListener("click", () => {
  if (!ideState.path || ideState.selStart == null) return;
  const r = `L${ideState.selStart}-L${ideState.selEnd}`;
  qBox.value = `In ${ideState.path} ${r}: `;
  syncComposer();
  qBox.focus();
});

$("#ide-explain-sel").addEventListener("click", () => {
  if (!ideState.path || ideState.selStart == null) return;
  send(`Explain ${ideState.path} lines ${ideState.selStart}-${ideState.selEnd}`);
});

$("#ide-explain-file").addEventListener("click", () => {
  if (!ideState.path) return;
  send(`Explain how ${ideState.path} works and its main functions`);
});

$("#ide-copy-file").addEventListener("click", async () => {
  if (!ideState.lines.length) return;
  const slice = ideState.selStart != null ? ideState.lines.slice(ideState.selStart - 1, ideState.selEnd) : ideState.lines;
  await navigator.clipboard.writeText(slice.join("\n")).catch(() => {});
  toast(ideState.selStart != null ? `Copied lines ${ideState.selStart}-${ideState.selEnd}` : "Copied file to clipboard", 1500);
});

async function jumpToIdeFile(path, startLine = null, endLine = null) {
  if (!$("#app").classList.contains("ide-mode")) setUiMode("ide", true);
  else showView("chat");
  const repo = $("#repo").value;
  if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
  await openIdeFile(path, startLine, endLine);
}

(function initIdeResizer() {
  const handle = $("#ide-resizer");
  if (!handle) return;
  const W_KEY = "xyrus.ide_chat_w";
  const applyW = (w) => {
    const clamped = Math.max(280, Math.min(Math.floor(window.innerWidth * 0.72), Math.round(w)));
    document.documentElement.style.setProperty("--ide-chat-w", clamped + "px");
    localStorage.setItem(W_KEY, String(clamped));
  };
  const saved = +localStorage.getItem(W_KEY);
  if (saved >= 280) document.documentElement.style.setProperty("--ide-chat-w", saved + "px");

  let dragging = false;
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    handle.classList.add("dragging");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  });
  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    applyW(window.innerWidth - e.clientX);
  });
  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  });
  handle.addEventListener("dblclick", () => applyW(410));
})();

(function initExplorerToggle() {
  const expBtn = $("#ide-explorer-toggle"), aiBtn = $("#ide-ai-toggle");
  const H_KEY = "xyrus.ide_explorer_hidden", A_KEY = "xyrus.ide_ai_hidden";
  const applyExp = (hidden) => {
    $("#app").classList.toggle("ide-explorer-hidden", hidden);
    localStorage.setItem(H_KEY, hidden ? "1" : "0");
  };
  const applyAi = (hidden) => {
    $("#app").classList.toggle("ide-ai-hidden", hidden);
    localStorage.setItem(A_KEY, hidden ? "1" : "0");
  };
  if (localStorage.getItem(H_KEY) === "1") $("#app").classList.add("ide-explorer-hidden");
  if (localStorage.getItem(A_KEY) === "1") $("#app").classList.add("ide-ai-hidden");
  if (expBtn) expBtn.addEventListener("click", () => applyExp(!$("#app").classList.contains("ide-explorer-hidden")));
  if (aiBtn) aiBtn.addEventListener("click", () => applyAi(!$("#app").classList.contains("ide-ai-hidden")));
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && $("#app").classList.contains("ide-mode")) {
      e.preventDefault();
      if (e.shiftKey) applyAi(!$("#app").classList.contains("ide-ai-hidden"));
      else applyExp(!$("#app").classList.contains("ide-explorer-hidden"));
    }
  });
})();

/* --------------------------------------------------------------- init */
loadChats();
chat.repo = localStorage.getItem(REPO_KEY) || "";
renderAll();
syncComposer();
if (localStorage.getItem(UI_MODE_KEY) === "ide") setUiMode("ide");
refreshAll().catch(() => toast("Could not reach the server."));
setInterval(() => refreshStatus().catch(() => {}), 20000);
