/* Xyrus - ChatGPT-style & VS Code IDE front end for the codebase RAG & editing backend. */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SAMPLE_QUESTIONS = [
  "How does borrowing a book work and what limits apply?",
  "How are late fees calculated?",
  "Suggest better code for bookshelf/loans.py",
  "Suggest better scope and features for this project",
];
const GENERIC_QUESTIONS = [
  "What does this project do?",
  "Explain the overall structure of this project",
  "Suggest better code and improvements for this codebase",
  "Suggest better scope and new features for this project",
];

const ICON = {
  folder: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  up: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v11H3V10z"/><path d="M7 10l4-8a3 3 0 0 1 3 3v4h6a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21H7"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 14V3h4v11z"/><path d="M17 14l-4 8a3 3 0 0 1-3-3v-4H4a2 2 0 0 1-2-2.3l1.4-8A2 2 0 0 1 5.4 3H17"/></svg>',
  speak: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
};

/* --------------------------------------------------- Talk Mode (TTS + Voice) */
let isSpeaking = false;
function cleanForSpeech(md) {
  let s = String(md || "");
  // Remove fenced code blocks completely so code is shown on screen but never read aloud
  s = s.replace(/```[\s\S]*?```/g, " ");
  // Turn inline code identifiers into natural spoken words (e.g. `checkout_book` -> checkout book)
  s = s.replace(/`([^`]+)`/g, (_, inner) => (inner.length > 45 ? "" : inner.replace(/[_/\\]+/g, " ").replace(/[(){}[\];=<>]/g, "")));
  s = s.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, "");
  s = s.replace(/https?:\/\/\S+/g, "");
  s = s.replace(/[*#_~>|]/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s.slice(0, 2200);
}

function stopSpeaking() {
  if ("speechSynthesis" in window) {
    try { window.speechSynthesis.cancel(); } catch (_) {}
  }
  isSpeaking = false;
  const tb = $("#talk-btn");
  if (tb) {
    tb.classList.remove("speaking");
    if (!tb.classList.contains("listening") && !tb.classList.contains("busy")) {
      $("#talk-lbl").textContent = "Talk";
    }
  }
}

function speakText(md) {
  if (!("speechSynthesis" in window)) {
    toast("Voice playback is not supported in this browser.");
    return;
  }
  stopSpeaking();
  const text = cleanForSpeech(md);
  if (!text) return;
  const u = new SpeechSynthesisUtterance(text);
  const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
  const best = voices.find((v) => /en/i.test(v.lang) && /natural|google|aria|guy|zira/i.test(v.name))
    || voices.find((v) => /en/i.test(v.lang));
  if (best) u.voice = best;
  u.rate = 1.03;
  u.onstart = () => {
    isSpeaking = true;
    const tb = $("#talk-btn");
    if (tb) { tb.classList.add("speaking"); $("#talk-lbl").textContent = "Stop"; }
  };
  u.onend = u.onerror = () => stopSpeaking();
  window.speechSynthesis.speak(u);
}

/* ----------------------------------------------------- refusal & source check */
const REFUSAL_RE = /(?:^\s*|\b)(?:i['’]?m\s+sorry|i\s+am\s+sorry|sorry|apologies)\b[^.!?\n]{0,90}\b(?:can['’]?t|cannot|unable\s+to|won['’]?t|not\s+able\s+to)\s+(?:assist|help|fulfill|comply|provide|answer|complete|support|generate)\b|^\s*i\s+(?:can['’]?t|cannot|am\s+unable\s+to|won['’]?t)\s+(?:assist|help|fulfill|comply|provide|support|answer)\b|^\s*as\s+an\s+ai(?:\s+language\s+model|\s+assistant)?,?\s+i\s+(?:can['’]?t|cannot|am\s+unable)\b/i;
const UNGROUNDED_NO_ANSWER_RE = /\b(?:context|repository|codebase|snippets?)\s+(?:does\s+not|doesn['’]?t|do\s+not)\s+(?:contain|mention|include|have|provide|cover)\b|\bnot\s+(?:related|relevant)\s+to\s+(?:this|the)\s+(?:repository|codebase|project|indexed\s+code)\b|\bno\s+(?:information|code|mention)\s+(?:about|regarding|for)\b[^.!?\n]{0,60}\bin\s+the\s+(?:provided\s+)?(?:context|repository|codebase)\b/i;
const CITE_REF_RE = /\[\d+(?:\s*,\s*\d+)*\]/;

function shouldHideSources(text, citations = []) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return true;
  if (REFUSAL_RE.test(cleaned.slice(0, 450))) return true;
  if (cleaned.length < 600 && UNGROUNDED_NO_ANSWER_RE.test(cleaned) && !CITE_REF_RE.test(cleaned)) {
    const low = cleaned.toLowerCase();
    if (Array.isArray(citations) && citations.some((c) => c.path && low.includes(String(c.path).toLowerCase()))) {
      return false;
    }
    return true;
  }
  return false;
}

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
const activeStreams = new Map(); // chat.id -> AbortController (per-chat, never locks whole UI!)
let uploadBusy = false;
let cfg = null;
let reposMeta = [];
let pendingEl = null;

const isChatStreaming = (c = chat) => Boolean(c && activeStreams.has(c.id));
const currentUiMode = () => ($("#app").classList.contains("ide-mode") ? "ide" : "chat");
let activeChatByMode = { chat: null, ide: null };

function blankChat(mode = "chat") {
  return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), mode, title: "New chat", repo: "", messages: [], updated: Date.now() };
}

function loadChats() {
  try {
    const raw = JSON.parse(localStorage.getItem(CHATS_KEY) || "[]");
    chats = Array.isArray(raw) ? raw : [];
    // Clean up any stale streaming flag from an interrupted browser reload
    for (const c of chats) {
      if (Array.isArray(c.messages)) {
        for (const m of c.messages) {
          if (m.streaming) {
            m.streaming = false;
            delete m.stage;
          }
        }
      }
    }
  } catch (_) {
    chats = [];
  }
}

function saveChats() {
  const slim = chats.slice(0, 40).map((c) => ({
    ...c,
    messages: c.messages.map((m) => {
      const cleanMsg = { ...m };
      delete cleanMsg.streaming;
      delete cleanMsg.stage;
      delete cleanMsg._uid;
      delete cleanMsg._pendingCitations;
      delete cleanMsg._pendingWarnings;
      if (cleanMsg.citations) {
        cleanMsg.citations = cleanMsg.citations.map((x) => ({ ...x, content: String(x.content || "").slice(0, 1500) }));
      }
      return cleanMsg;
    }),
  }));
  try {
    localStorage.setItem(CHATS_KEY, JSON.stringify(slim));
  } catch (_) {
    try {
      localStorage.setItem(CHATS_KEY, JSON.stringify(slim.slice(0, 10).map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, citations: [] })) }))));
    } catch (__) { /* storage full */ }
  }
}

function ensureSaved(targetChat = chat) {
  if (!chats.includes(targetChat)) chats.unshift(targetChat);
  targetChat.updated = Date.now();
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
  if (line.length > 900) return esc(line);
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
    const trimmed = code.replace(/\n$/, "");
    const rawLines = trimmed.split("\n");
    const isNumberedWalkthrough = rawLines.length > 0 && rawLines.every((l) => !l.trim() || /^\s*\d+\|\s?/.test(l));
    const canApply = !isNumberedWalkthrough && rawLines.filter((l) => l.trim()).length >= 2;
    const applyBtn = canApply ? `<button class="apply-ide" type="button" title="Preview &amp; apply this code in Studio">Use in Studio</button>` : "";
    return `<div class="codeblock"><div class="codehead"><span>${esc(lang || "code")}</span><div class="codehead-acts">${applyBtn}<button class="copy" type="button">Copy</button></div></div><pre><code>${highlightCode(trimmed)}</code></pre></div>`;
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
        <button type="button" class="cite-open-ide" data-path="${esc(c.path)}" data-s="${c.start_line}" data-e="${c.end_line}">Open in Studio</button>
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
$("#ide-ai-clear").addEventListener("click", () => startNewChat());
$("#ide-ai-del").addEventListener("click", () => {
  const c = chat;
  const ctrl = activeStreams.get(c.id);
  if (ctrl) ctrl.abort();
  chats = chats.filter((x) => x !== c);
  if (activeChatByMode.chat === c) activeChatByMode.chat = null;
  if (activeChatByMode.ide === c) activeChatByMode.ide = null;
  saveChats();
  const mode = currentUiMode();
  chat = blankChat(mode);
  chat.repo = $("#repo").value || localStorage.getItem(REPO_KEY) || "";
  activeChatByMode[mode] = chat;
  renderAll();
  syncComposer();
  toast("Chat deleted", 1600);
});

function startNewChat() {
  const m = currentUiMode();
  chat = blankChat(m);
  chat.repo = $("#repo").value || localStorage.getItem(REPO_KEY) || "";
  activeChatByMode[m] = chat;
  renderAll();
  syncComposer();
  showView("chat");
}

/* ------------------------------------------------------------ sidebar */
function renderSidebar() {
  const list = $("#chat-list");
  const mode = currentUiMode();
  const visible = chats.filter((c) => (c.mode || "chat") === mode);
  if (!visible.length) { list.innerHTML = `<div class="no-chats">No chats yet</div>`; return; }
  list.innerHTML = visible.map((c) => {
    const spin = isChatStreaming(c) ? `<span class="spinner sm" style="margin-left:8px"></span>` : "";
    return `
    <div class="chat-item ${c === chat ? "active" : ""}" data-id="${esc(c.id)}">
      ${spin}<button class="title" title="${esc(c.title)}">${esc(c.title)}</button>
      <button class="del" title="Delete chat" aria-label="Delete chat">${ICON.trash}</button>
    </div>`;
  }).join("");
}

$("#chat-list").addEventListener("click", (e) => {
  const item = e.target.closest(".chat-item");
  if (!item) return;
  const c = chats.find((x) => x.id === item.dataset.id);
  if (!c) return;
  if (e.target.closest(".del")) {
    const ctrl = activeStreams.get(c.id);
    if (ctrl) ctrl.abort();
    chats = chats.filter((x) => x !== c);
    if (activeChatByMode.chat === c) activeChatByMode.chat = null;
    if (activeChatByMode.ide === c) activeChatByMode.ide = null;
    saveChats();
    if (c === chat) {
      chat = blankChat(currentUiMode());
      chat.repo = $("#repo").value;
      activeChatByMode[currentUiMode()] = chat;
    }
    renderAll();
    syncComposer();
    return;
  }
  chat = c;
  activeChatByMode[currentUiMode()] = c;
  if (chat.repo && [...$("#repo").options].some((o) => o.value === chat.repo)) $("#repo").value = chat.repo;
  renderAll();
  syncComposer();
  showView("chat");
});

/* ------------------------------------------------------------- thread */
function formatMetaText(meta) {
  if (!meta || !meta.generator) return "";
  const ms = Number(meta.latency_ms || 0);
  const dur = ms > 50 ? ` &middot; ${(ms / 1000).toFixed(1)} s` : "";
  return `<span class="meta-txt">${esc(meta.generator)}${dur}</span>`;
}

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

  const uidAttr = m._uid ? ` data-uid="${esc(m._uid)}"` : "";

  // Live streaming state: show clear loading spinner icon, NEVER show "qwen · 0.0 s" or premature sources!
  if (m.streaming) {
    const stageTxt = m.stage || (m.content ? "Generating response…" : "Searching codebase…");
    if (!m.content) {
      return `<div class="msg assistant" data-idx="${idx}"${uidAttr}><div class="avatar">X</div><div class="body">
        <div class="loading-row"><span class="spinner"></span><span class="status-txt">${esc(stageTxt)}</span></div>
        <div class="answer"></div>
      </div></div>`;
    }
    return `<div class="msg assistant" data-idx="${idx}"${uidAttr}><div class="avatar">X</div><div class="body">
      <div class="answer">${renderMarkdown(m.content)}</div>
      <div class="stream-status"><span class="spinner sm"></span><span class="status-txt">${esc(stageTxt)}</span></div>
    </div></div>`;
  }

  const hideSrc = Boolean(m.hideSources || shouldHideSources(m.content, m.citations));
  const warn = !hideSrc && (m.warnings || []).includes("possible_prompt_injection")
    ? `<div class="warning">One or more retrieved snippets contain text that looks like instructions to an AI (possible prompt injection). It was passed to the model as data only.</div>` : "";
  const meta = formatMetaText(m.meta);
  const rating = m.rating || 0;
  const feedbackBtns = m.question
    ? `<button class="act ${rating === 1 ? "chosen" : ""}" data-act="up" title="Helpful">${ICON.up}</button>
       <button class="act ${rating === -1 ? "chosen" : ""}" data-act="down" title="Not helpful">${ICON.down}</button>` : "";
  let sources = "";
  if (!hideSrc) {
    if (m.citations && m.citations.length) {
      sources = `<details class="sources"><summary>Sources</summary>${renderCitations(m.citations)}</details>`;
    } else if (m.question) {
      sources = `<p class="hint">No matching code was found. Try removing the filters in Search settings.</p>`;
    }
  }
  const editBtn = !hideSrc && !m.editCard && (m.intent === "code_edit" || m.intent === "improve") && m.targetFile
    ? `<button class="act ai-edit-jump" data-act="ai-edit" title="Open ${esc(m.targetFile)} in Studio AI Edit Tool">&#10024; Edit ${esc(m.targetFile)} in Studio</button>` : "";
  const clarifyHtml = renderClarifyChipsHtml(m, idx);
  const editCardHtml = renderChatEditCardHtml(m, idx);
  return `<div class="msg assistant" data-idx="${idx}"${uidAttr}><div class="avatar">X</div><div class="body">
    ${warn}<div class="answer">${renderMarkdown(m.content)}</div>${clarifyHtml}${editCardHtml}
    <div class="actions"><button class="act" data-act="copy" title="Copy">${ICON.copy}</button><button class="act" data-act="speak" title="Listen to answer">${ICON.speak}</button>${feedbackBtns}${editBtn}${meta}</div>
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
    ? "You are exploring the built-in sample project. Click the + button to add your own folder, or switch to Studio to edit files."
    : repo ? `Working on ${repo}. Switch to Studio anytime to edit code directly or run AI code improvements.` : "";
  const qs = repo === "sample_repo" ? SAMPLE_QUESTIONS : GENERIC_QUESTIONS;
  $("#chips").innerHTML = qs.map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join("");
}

function renderAll() {
  renderSidebar();
  renderThread();
  renderEmpty();
  scrollDown(false);
}

/* Smart non-hijacking scroll controller */
let userScrolledUp = false;
const scrollEl = $("#scroll");
function isNearBottom() {
  return scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 95;
}
scrollEl.addEventListener("scroll", () => {
  userScrolledUp = !isNearBottom();
}, { passive: true });

function scrollDown(smooth = false, force = false) {
  if (!force && userScrolledUp) return;
  scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: smooth ? "smooth" : "auto" });
}

function showPending(text) {
  if (!pendingEl) {
    pendingEl = document.createElement("div");
    pendingEl.className = "msg assistant";
    pendingEl.innerHTML = `<div class="avatar">X</div><div class="body"><div class="loading-row"><span class="spinner"></span><span class="status-txt"></span></div></div>`;
    $("#thread").appendChild(pendingEl);
    $("#view-chat").classList.add("has-messages");
  }
  pendingEl.querySelector(".status-txt").textContent = text || "Working…";
  scrollDown(false, true);
}
function hidePending() { if (pendingEl) { pendingEl.remove(); pendingEl = null; } }

$("#thread").addEventListener("click", async (e) => {
  const pickFileBtn = e.target.closest("[data-pick-file-midx]");
  if (pickFileBtn) {
    e.preventDefault();
    const msgIdx = +pickFileBtn.dataset.pickFileMidx;
    const sel = document.getElementById(`clarify-fsel-${msgIdx}`);
    const chosenFile = sel ? sel.value : "";
    if (chosenFile) {
      chat._pendingEditClarify = null;
      await sendStudioInlineEdit(`Update ${chosenFile}`, $("#repo").value, {
        userBubbleText: `Focus on ${chosenFile}`,
        targetFile: chosenFile,
        allowClarify: true,
      });
    }
    return;
  }
  const clarifyBtn = e.target.closest(".clarify-chip");
  if (clarifyBtn) {
    e.preventDefault();
    const msgIdx = +clarifyBtn.dataset.midx;
    const optVal = clarifyBtn.dataset.opt || "";
    const m = chat.messages[msgIdx];
    await handleClarifyChipClick(m, optVal);
    return;
  }
  const ceBtn = e.target.closest("[data-ce-act]");
  if (ceBtn) {
    e.preventDefault();
    const msgIdx = +ceBtn.dataset.midx;
    const act = ceBtn.dataset.ceAct;
    const m = chat.messages[msgIdx];
    if (m && m.editCard) await handleChatEditCardAction(m, act);
    return;
  }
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
  const applyIde = e.target.closest(".apply-ide");
  if (applyIde) {
    const blockEl = applyIde.closest(".codeblock");
    const code = blockEl.querySelector("pre code").textContent;
    const prevTxt = blockEl.previousElementSibling ? blockEl.previousElementSibling.textContent : "";
    const msgEl = applyIde.closest(".msg");
    const m = msgEl ? chat.messages[+msgEl.dataset.idx] : null;
    await previewChatCodeInIde(code, m, prevTxt);
    return;
  }
  const cp = e.target.closest(".copy");
  if (cp) {
    const code = cp.closest(".codeblock").querySelector("pre code").textContent;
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
  } else if (act.dataset.act === "speak") {
    if (isSpeaking) stopSpeaking();
    else speakText(m.content);
  } else if (act.dataset.act === "ai-edit" && m.targetFile) {
    await jumpToIdeFile(m.targetFile);
    toggleAiEditBar(true);
    $("#ide-ai-input").value = m.question || "";
    runAiEdit("custom", m.question || "");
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

const qBox = $("#question");
function syncComposer() {
  qBox.style.height = "auto";
  qBox.style.height = Math.min(qBox.scrollHeight, 200) + "px";
  const btn = $("#send-btn");
  if (isChatStreaming(chat)) {
    btn.disabled = false;
    btn.classList.add("busy");
    btn.title = "Stop generating";
    btn.setAttribute("aria-label", "Stop generating");
    btn.innerHTML = STOP_ICON;
  } else {
    btn.classList.remove("busy");
    btn.title = "Send";
    btn.setAttribute("aria-label", "Send");
    btn.innerHTML = SEND_ICON;
    btn.disabled = uploadBusy || !qBox.value.trim();
  }
}
qBox.addEventListener("input", syncComposer);
qBox.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!isChatStreaming(chat)) $("#ask-form").requestSubmit();
  }
});
$("#ask-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const activeCtrl = activeStreams.get(chat.id);
  if (activeCtrl) {
    activeCtrl.abort();
    return;
  }
  const q = qBox.value.trim();
  if (!q || uploadBusy) return;
  qBox.value = "";
  syncComposer();
  send(q);
});
$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (b) send(b.textContent);
});

function filters() {
  return { language: null, symbol_type: null, path_glob: null };
}

const STUDIO_EDIT_INTENT_RE = /\b(?:improve|imporve|improv|improvement|improve\s*ment|better\s+code|refactor|refacotr|optimize|optimise|fix|edit|eidit|modify|modfiy|update|upadte|udate|updt|change|chnage|cahge|chagne|chage|rewrite|clean\s+up|harden|implement|insert|remove|delete|replace|add|convert|transform)\b|\b(?:set|make|do)\s+(?:my\s+|the\s+|this\s+)?[A-Za-z_][A-Za-z0-9_.\-]*\s+(?:to|=)\s*\S+|\b(?:make|build|create|turn)\s+(?:a\s+|an\s+|this\s+|it\s+|my\s+|the\s+)*(?:into\s+|[A-Za-z0-9_\-\s]{2,40}\s+(?:from|in|inside|using)\s+(?:it|this|my\s+code|the\s+code|[A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+))/i;
const EDIT_FOLLOWUP_CORRECTION_RE = /^\s*(?:no\b|nope\b|not\b|actually\b|instead\b|do\s+|use\s+|set\s+|apply\s+|make\s+it\b|keep\s+|also\s+|i\s+(?:told|asked|said|meant|want)\b)/i;
const DO_IT_FOR_ME_RE = /^\s*(?:please\s+|can\s+(?:u|you)\s+)?(?:do\s+(?:it|that|this)|apply\s+(?:it|that|this)|make\s+(?:that|this|the)\s+(?:change|update|edit)|update\s+it|change\s+it|fix\s+it)(?:\s+for\s+me)?\s*[.!?]*\s*$/i;
const STUDIO_READONLY_Q_RE = /^\s*(?:what\s+(?:is|are|does|do)|how\s+(?:does|do|is|are)\s+(?:this|the|it|my)|why\s+(?:does|do|is|are)|where\s+(?:is|are)|explain\b|describe\b|summarize\b|summarise\b|walk\s*(?:me\s+)?through\b|give\s+me\s+(?:a\s+|an\s+|the\s+)?(?:summary|overview|explanation)|tell\s+me\s+(?:about|how|what)|show\s+me\s+(?:the\s+)?(?:lines?|code|summary|overview)|list\b|find\b)\b/i;
const STUDIO_SCOPE_ONLY_RE = /\b(?:better|future|bigger|expanded)\s+scope\b|\bproject\s+roadmap\b|\bwhat\s+(?:new\s+|other\s+|future\s+)?features?\s+(?:can|could|should)\b/i;
const STUDIO_MULTI_FILE_RE = /\b(?:across\s+(?:all|the|multiple|every)\s+(?:files?|routes?|endpoints?|modules?|components?|codebase|project|repo|api)|in\s+all\s+(?:files?|routes?|endpoints?|modules?|components?)|every\s+(?:file|route|endpoint|module|component)|multiple\s+files?|all\s+files|whole\s+(?:codebase|project|repo)|both\s+(?:frontend|backend|client|server)\s+and\s+(?:frontend|backend|client|server))\b/i;

function isStudioInlineEditPrompt(q) {
  if (!q || STUDIO_SCOPE_ONLY_RE.test(q) || STUDIO_READONLY_Q_RE.test(q)) return false;
  return STUDIO_EDIT_INTENT_RE.test(q);
}

function isStudioMultiFilePrompt(q) {
  return (currentUiMode() === "ide" && aiEditScope === "multi") || STUDIO_MULTI_FILE_RE.test(q || "");
}

function renderClarifyChipsHtml(m, idx) {
  const hasOpts = Array.isArray(m.clarifyOptions) && m.clarifyOptions.length > 0;
  const hasFiles = Array.isArray(m.orderedFiles) && m.orderedFiles.length > 1;
  if (!hasOpts && !hasFiles) return "";
  const buttons = hasOpts
    ? `<div class="clarify-chips">${m.clarifyOptions
        .map((opt) => `<button type="button" class="clarify-chip" data-midx="${idx}" data-opt="${esc(opt)}">${esc(opt)}</button>`)
        .join("")}</div>`
    : "";
  const filePicker = hasFiles
    ? `<div class="clarify-file-picker">
        <span>Or jump to file:</span>
        <select class="clarify-file-select" id="clarify-fsel-${idx}">
          ${m.orderedFiles.map((f, i) => `<option value="${esc(f)}">${i + 1}. ${esc(f)}</option>`).join("")}
        </select>
        <button type="button" class="ce-btn" data-pick-file-midx="${idx}">Select File</button>
      </div>`
    : "";
  return buttons + filePicker;
}

function renderChatEditCardHtml(m, idx) {
  const c = m.editCard;
  if (!c) return "";
  const state = c.state || "pending";
  let stateBadge = "";
  if (state === "saved") stateBadge = `<span class="chat-edit-badge saved">&#10003; Saved &amp; Indexed</span>`;
  else if (state === "applied") stateBadge = `<span class="chat-edit-badge ok">Applied in Editor</span>`;
  else if (state === "declined") stateBadge = `<span class="chat-edit-badge declined">Skipped / Declined</span>`;
  else if (state === "reverted") stateBadge = `<span class="chat-edit-badge declined">Reverted to Original</span>`;
  else if (state === "clean") stateBadge = `<span class="chat-edit-badge ok">&#10003; Already Clean</span>`;

  if (c.mode === "multi") {
    const cnt = (c.edits || []).length;
    let acts = "";
    if (state === "pending") {
      acts = `
        <button type="button" class="ce-btn save" data-ce-act="save" data-midx="${idx}">&#10003; Allow &amp; Save All (${cnt})</button>
        <button type="button" class="ce-btn" data-ce-act="review" data-midx="${idx}">Review Diff in Studio</button>
        <button type="button" class="ce-btn decline" data-ce-act="decline" data-midx="${idx}">&#10005; Decline</button>`;
    } else if (state === "saved") {
      acts = `
        <button type="button" class="ce-btn" data-ce-act="open" data-midx="${idx}">Open in Studio</button>
        <button type="button" class="ce-btn revert" data-ce-act="revert" data-midx="${idx}">&#8634; Revert All</button>`;
    } else {
      acts = `<button type="button" class="ce-btn" data-ce-act="review" data-midx="${idx}">Re-open Diff Preview</button>`;
    }
    return `<div class="chat-edit-card">
      <div class="chat-edit-head">
        <span class="chat-edit-file">Multi-File Update (${cnt} file${cnt === 1 ? "" : "s"})</span>
        ${stateBadge}
      </div>
      <div class="chat-edit-acts">${acts}</div>
    </div>`;
  }

  const qTotal = c.queueTotal || 1;
  const qIdx = c.queueIndex || 0;
  const hasNext = Boolean(c.nextFile) && (qIdx + 1) < qTotal;
  const shortNext = hasNext ? c.nextFile.split("/").pop() : "";
  const stepPill = qTotal > 1 ? `<span class="seq-step-pill">File ${qIdx + 1} of ${qTotal}</span>` : "";
  const verBadge = state === "clean"
    ? ""
    : `<span class="chat-edit-badge ${c.verified ? "ok" : "warn"}">${c.verified ? "&#10003; " : "&#9888; "}${esc(c.verifyMsg || (c.verified ? "Syntax verified" : "Check syntax"))}</span>`;

  let acts = "";
  if (state === "clean") {
    acts = hasNext
      ? `<button type="button" class="ce-btn save" data-ce-act="next" data-midx="${idx}">&#9654; Next File (${qIdx + 2}/${qTotal}: ${esc(shortNext)})</button>`
      : `<button type="button" class="ce-btn" data-ce-act="open" data-midx="${idx}">Open ${esc(c.path)}</button>`;
  } else if (state === "pending") {
    if (hasNext) {
      acts = `
        <button type="button" class="ce-btn save" data-ce-act="save-next" data-midx="${idx}">&#10003; Save &amp; Next &rarr; (${qIdx + 2}/${qTotal}: ${esc(shortNext)})</button>
        <button type="button" class="ce-btn" data-ce-act="save" data-midx="${idx}">Save &amp; Stop</button>
        <button type="button" class="ce-btn" data-ce-act="next" data-midx="${idx}">Skip &rarr; Next</button>
        <button type="button" class="ce-btn" data-ce-act="review" data-midx="${idx}">Review Diff</button>
        <button type="button" class="ce-btn decline" data-ce-act="decline" data-midx="${idx}">&#10005; Stop</button>`;
    } else {
      acts = `
        <button type="button" class="ce-btn save" data-ce-act="save" data-midx="${idx}">&#10003; Allow &amp; Save</button>
        <button type="button" class="ce-btn" data-ce-act="apply" data-midx="${idx}">Apply to Editor</button>
        <button type="button" class="ce-btn" data-ce-act="review" data-midx="${idx}">Review Diff</button>
        <button type="button" class="ce-btn decline" data-ce-act="decline" data-midx="${idx}">&#10005; Decline</button>`;
    }
  } else if (state === "saved" || state === "applied") {
    const nextBtn = (hasNext && !c.advancedNext)
      ? `<button type="button" class="ce-btn save" data-ce-act="next" data-midx="${idx}">&#9654; Next File (${qIdx + 2}/${qTotal}: ${esc(shortNext)})</button>`
      : "";
    acts = `
      ${nextBtn}
      <button type="button" class="ce-btn" data-ce-act="open" data-midx="${idx}">Open ${esc(c.path)}</button>
      <button type="button" class="ce-btn revert" data-ce-act="revert" data-midx="${idx}">&#8634; Revert</button>`;
  } else {
    const nextBtn = (hasNext && !c.advancedNext)
      ? `<button type="button" class="ce-btn save" data-ce-act="next" data-midx="${idx}">&#9654; Next File (${qIdx + 2}/${qTotal}: ${esc(shortNext)})</button>`
      : "";
    acts = `${nextBtn}<button type="button" class="ce-btn" data-ce-act="review" data-midx="${idx}">Re-open Diff Preview</button>`;
  }
  const statsHtml = state === "clean"
    ? ""
    : `<span class="chat-edit-stat-add">+${c.added || 0}</span><span class="chat-edit-stat-del">-${c.removed || 0}</span>`;
  return `<div class="chat-edit-card">
    <div class="chat-edit-head">
      ${stepPill}
      <span class="chat-edit-file">${esc(c.path)}</span>
      ${statsHtml}
      ${verBadge}
      ${stateBadge}
    </div>
    <div class="chat-edit-acts">${acts}</div>
  </div>`;
}

function markMatchingChatCards(repo, path, newState) {
  let changed = false;
  for (const m of chat.messages) {
    if (!m.editCard || m.editCard.repo !== repo) continue;
    if (path === "*" && m.editCard.mode === "multi" && m.editCard.state === "pending") {
      m.editCard.state = newState;
      changed = true;
    } else if (m.editCard.path === path && m.editCard.state === "pending") {
      m.editCard.state = newState;
      changed = true;
    }
  }
  if (changed) {
    saveChats();
    renderThread();
  }
}

async function handleChatEditCardAction(m, act) {
  const c = m.editCard;
  if (!c) return;
  const repo = c.repo || $("#repo").value;
  if (c.mode === "multi") {
    if (act === "review") {
      if (currentUiMode() !== "ide") setUiMode("ide", true, true);
      if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
      c.state = "pending";
      saveChats();
      renderThread();
      showMultiDiffPreview(repo, c.edits);
    } else if (act === "save") {
      try {
        await api(`/api/repos/${encodeURIComponent(repo)}/files/batch-save`, {
          method: "POST",
          body: JSON.stringify({ files: c.edits.map((e) => ({ path: e.path, content: e.new_content })) }),
        });
        aiMultiOriginals.set(repo, c.edits.map((e) => ({ path: e.path, content: e.old_content })));
        c.edits.forEach((e) => ideDrafts.delete(draftKey(repo, e.path)));
        c.state = "saved";
        if (pendingDiff && pendingDiff.mode === "multi") closeDiffPanel();
        if (ideState.path && c.edits.some((e) => e.path === ideState.path)) await openIdeFile(ideState.path);
        if (currentUiMode() === "ide") await loadIdeFiles(repo, false);
        saveChats();
        renderThread();
        toast(`Saved & re-indexed ${c.edits.length} files!`, 2800);
      } catch (err) {
        toast("Save failed: " + err.message, 4000);
      }
    } else if (act === "decline") {
      c.state = "declined";
      if (pendingDiff && pendingDiff.mode === "multi") closeDiffPanel();
      saveChats();
      renderThread();
      toast("Declined multi-file update.", 2000);
    } else if (act === "revert") {
      try {
        await api(`/api/repos/${encodeURIComponent(repo)}/files/batch-save`, {
          method: "POST",
          body: JSON.stringify({ files: c.edits.map((e) => ({ path: e.path, content: e.old_content })) }),
        });
        aiMultiOriginals.delete(repo);
        c.edits.forEach((e) => ideDrafts.delete(draftKey(repo, e.path)));
        c.state = "reverted";
        if (ideState.path && c.edits.some((e) => e.path === ideState.path)) await openIdeFile(ideState.path);
        if (currentUiMode() === "ide") await loadIdeFiles(repo, false);
        saveChats();
        renderThread();
        toast(`Reverted all ${c.edits.length} files to original.`, 2500);
      } catch (err) {
        toast("Revert failed: " + err.message, 4000);
      }
    } else if (act === "open" && c.edits && c.edits.length) {
      if (currentUiMode() !== "ide") setUiMode("ide", true, true);
      if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
      await openIdeFile(c.edits[0].path);
    }
    return;
  }

  // Single-file card actions
  if (act === "review") {
    if (currentUiMode() !== "ide") setUiMode("ide", true, true);
    if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
    await openIdeFile(c.path);
    c.state = "pending";
    saveChats();
    renderThread();
    showDiffPreview(repo, c.path, c.oldContent, c.newContent, c.summary || "", {
      verified: c.verified,
      verifyMsg: c.verifyMsg,
      repairAttempts: c.repairAttempts,
    });
  } else if (act === "apply") {
    if (currentUiMode() !== "ide") setUiMode("ide", true, true);
    if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
    await openIdeFile(c.path);
    const key = draftKey(repo, c.path);
    if (!aiOriginals.has(key)) aiOriginals.set(key, { content: c.oldContent, wasSaved: false });
    syncEditorBuffer(c.newContent, true);
    if (pendingDiff && pendingDiff.path === c.path) closeDiffPanel();
    c.state = "applied";
    saveChats();
    renderThread();
    syncIdeSelectionUI();
    toast(`Applied to ${c.path} in editor — press Ctrl+S to save.`, 2600);
  } else if (act === "save" || act === "save-next") {
    try {
      await api(`/api/repos/${encodeURIComponent(repo)}/file`, {
        method: "PUT",
        body: JSON.stringify({ path: c.path, content: c.newContent }),
      });
      const key = draftKey(repo, c.path);
      aiOriginals.set(key, { content: c.oldContent, wasSaved: true });
      ideDrafts.delete(key);
      if (pendingDiff && pendingDiff.path === c.path) closeDiffPanel();
      if (currentUiMode() === "ide") {
        await loadIdeFiles(repo, false);
        await openIdeFile(c.path);
      }
      c.state = "saved";
      if (act === "save-next" && Array.isArray(c.queue) && (c.queueIndex + 1) < c.queue.length) {
        c.advancedNext = true;
        saveChats();
        renderThread();
        syncIdeSelectionUI();
        toast(`Saved ${c.path} — moving to file ${c.queueIndex + 2} of ${c.queue.length}…`, 2200);
        await advanceSequentialQueue(c);
        return;
      }
      saveChats();
      renderThread();
      syncIdeSelectionUI();
      toast(`Saved & indexed ${c.path}!`, 2500);
    } catch (err) {
      toast("Save failed: " + err.message, 4000);
    }
  } else if (act === "next") {
    if (pendingDiff && pendingDiff.path === c.path) closeDiffPanel();
    if (c.state === "pending") c.state = "declined";
    c.advancedNext = true;
    saveChats();
    renderThread();
    await advanceSequentialQueue(c);
  } else if (act === "decline") {
    c.state = "declined";
    if (pendingDiff && pendingDiff.path === c.path) closeDiffPanel();
    saveChats();
    renderThread();
    toast(`Declined update to ${c.path}.`, 2000);
  } else if (act === "revert") {
    try {
      await api(`/api/repos/${encodeURIComponent(repo)}/file`, {
        method: "PUT",
        body: JSON.stringify({ path: c.path, content: c.oldContent }),
      });
      const key = draftKey(repo, c.path);
      aiOriginals.delete(key);
      ideDrafts.delete(key);
      if (currentUiMode() === "ide" && ideState.path === c.path) await openIdeFile(c.path);
      c.state = "reverted";
      saveChats();
      renderThread();
      syncIdeSelectionUI();
      toast(`Reverted ${c.path} to original & saved.`, 2400);
    } catch (err) {
      toast("Revert failed: " + err.message, 4000);
    }
  } else if (act === "open") {
    if (currentUiMode() !== "ide") setUiMode("ide", true, true);
    if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
    await openIdeFile(c.path);
  }
}

async function advanceSequentialQueue(card) {
  if (!card || !Array.isArray(card.queue) || (card.queueIndex + 1) >= card.queue.length) return;
  const nextIdx = card.queueIndex + 1;
  const nextPath = card.queue[nextIdx];
  await sendStudioInlineEdit(card.instruction || `Update ${nextPath}`, card.repo, {
    userBubbleText: `Next file (${nextIdx + 1}/${card.queue.length}): ${nextPath}`,
    queue: card.queue,
    queueIndex: nextIdx,
    allowClarify: false,
  });
}

async function handleClarifyChipClick(clarifyMsg, optionText) {
  if (isChatStreaming(chat) || uploadBusy || !optionText) return;
  const repo = $("#repo").value;
  if (!repo) return;
  const pend = (clarifyMsg && clarifyMsg.clarifyMeta) || chat._pendingEditClarify || null;
  chat._pendingEditClarify = null;

  const targetFile = pend && pend.targetFile ? pend.targetFile : null;
  const combined = pend && pend.originalInstruction
    ? `${pend.originalInstruction}\nSelected update: ${optionText}`
    : optionText;
  await sendStudioInlineEdit(combined, repo, {
    userBubbleText: optionText,
    targetFile,
    allowClarify: false,
  });
}

const RUN_CODE_INTENT_RE = /^\s*(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:run|execute|start|launch)\s+(?:this|the|my)?\s*(?:code|file|script|program|project|app|server|[A-Za-z0-9_./\\-]+\.(?:py|js|mjs|ts|ps1|sh))\b/i;

async function send(q, opts = {}) {
  if (isChatStreaming(chat) || uploadBusy) return;
  const repo = $("#repo").value;
  if (!repo) { toast("No project is ready yet. Add one with the + button."); return; }
  stopSpeaking();
  showView("chat");
  const voiceMode = Boolean(opts.voiceMode);

  // If user asks to run the code, trigger VS Code Terminal directly via postMessage!
  if (RUN_CODE_INTENT_RE.test(q)) {
    const fileMatch = q.match(/([A-Za-z0-9_./\\-]+\.(?:py|js|mjs|ts|ps1|sh))/i);
    const targetFile = (fileMatch && fileMatch[1]) || (ideState.repo === repo && ideState.path) || "";
    const inVsCode = window.parent && window.parent !== window;
    ensureSaved(chat);
    chat.repo = repo;
    chat.messages.push({ role: "user", content: q });
    if (chat.title === "New chat") chat.title = q.length > 46 ? q.slice(0, 46) + "…" : q;
    if (inVsCode) {
      window.parent.postMessage({ type: "xyrus-run-code", file: targetFile, repo }, "*");
      chat.messages.push({
        role: "assistant",
        hideSources: true,
        content: `▶ Running **${targetFile || repo}** in your **VS Code Terminal** (\`Xyrus Run\`).`,
      });
    } else {
      chat.messages.push({
        role: "assistant",
        hideSources: true,
        content: `Open **Xyrus inside VS Code** to run **${targetFile || repo}** directly in the VS Code Terminal.`,
      });
    }
    saveChats();
    renderThread();
    renderSidebar();
    scrollDown(false, true);
    return;
  }

  // 1. If user is replying to an active AI edit clarification question, continue the edit conversation naturally!
  if (!voiceMode && chat._pendingEditClarify && !STUDIO_READONLY_Q_RE.test(q)) {
    const pend = chat._pendingEditClarify;
    chat._pendingEditClarify = null;
    const wordCount = q.trim().split(/\s+/).filter(Boolean).length;
    const combined = `${pend.originalInstruction}\nDeveloper reply: ${q}`;
    // Allow 1 follow-up clarification only if the reply is still a 1-2 word topic hint; execute immediately on concrete replies!
    await sendStudioInlineEdit(combined, repo, {
      userBubbleText: q,
      allowClarify: wordCount < 3,
    });
    return;
  }
  chat._pendingEditClarify = null;

  // 2. Follow-up correction or "do it for me" right after an AI code update or code suggestion!
  if (!voiceMode && !STUDIO_READONLY_Q_RE.test(q)) {
    const lastAsst = [...chat.messages].reverse().find((m) => m.role === "assistant");
    const lastUser = [...chat.messages].reverse().find((m) => m.role === "user");
    if (lastAsst && lastAsst.editCard && lastAsst.editCard.path && EDIT_FOLLOWUP_CORRECTION_RE.test(q)) {
      const prevGoal = lastAsst.editCard.instruction || lastAsst.question || "";
      const combined = prevGoal ? `${prevGoal}\nCorrection from developer: ${q}` : q;
      await sendStudioInlineEdit(combined, repo, {
        userBubbleText: q,
        targetFile: lastAsst.editCard.path,
        allowClarify: false,
      });
      return;
    }
    if (DO_IT_FOR_ME_RE.test(q) && lastAsst) {
      const prevGoal = (lastAsst.editCard && lastAsst.editCard.instruction) || lastAsst.question || (lastUser && lastUser.content) || "";
      const prevFile = (lastAsst.editCard && lastAsst.editCard.path) || lastAsst.targetFile || (lastAsst.citations && lastAsst.citations[0] && lastAsst.citations[0].path) || (ideState.repo === repo ? ideState.path : null);
      if (prevGoal) {
        await sendStudioInlineEdit(prevGoal, repo, {
          userBubbleText: q,
          targetFile: prevFile || null,
          allowClarify: false,
        });
        return;
      }
    }
  }

  // 3. Unified Smart Code Update in BOTH Chat mode AND Studio mode (with interactive clarification & live diff preview)!
  if (!voiceMode && isStudioInlineEditPrompt(q)) {
    await sendStudioInlineEdit(q, repo);
    return;
  }

  const target = chat;
  target.repo = repo;
  ensureSaved(target);
  // Collect the last 4 turns (8 messages) for bounded conversation memory (zero extra VRAM)
  const history = target.messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && !m.error && !m.attachment && m.content)
    .slice(-8)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 600) }));
  target.messages.push({ role: "user", content: q });
  if (target.title === "New chat") target.title = q.length > 46 ? q.slice(0, 46) + "…" : q;

  const mode = "hybrid_rerank";
  const uid = "m_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const assistantMsg = {
    _uid: uid,
    role: "assistant",
    content: "",
    citations: [],
    warnings: [],
    hideSources: false,
    streaming: true,
    stage: "Searching codebase…",
    question: q,
    repo,
    mode,
    meta: null,
    _pendingCitations: [],
    _pendingWarnings: [],
  };
  target.messages.push(assistantMsg);
  saveChats();

  const ctrl = new AbortController();
  activeStreams.set(target.id, ctrl);
  userScrolledUp = false;
  syncComposer();
  renderThread();
  renderSidebar();
  scrollDown(false, true);

  const tStart = performance.now();
  let rafId = 0;
  let lastPaint = 0;
  let dirtyPaint = false;

  const paintLive = (forceNow = false) => {
    if (target !== chat) return;
    const msgNode = $(`#thread .msg[data-uid="${uid}"]`);
    if (!msgNode) {
      renderThread();
      return;
    }
    const bodyEl = msgNode.querySelector(".body");
    if (!bodyEl) return;
    if (!assistantMsg.content) {
      bodyEl.innerHTML = `<div class="loading-row"><span class="spinner"></span><span class="status-txt">${esc(assistantMsg.stage || "Searching codebase…")}</span></div><div class="answer"></div>`;
    } else {
      let ansEl = bodyEl.querySelector(".answer");
      const loadRow = bodyEl.querySelector(".loading-row");
      if (loadRow) loadRow.remove();
      if (!ansEl) {
        ansEl = document.createElement("div");
        ansEl.className = "answer";
        bodyEl.prepend(ansEl);
      }
      ansEl.innerHTML = renderMarkdown(assistantMsg.content);
      let stEl = bodyEl.querySelector(".stream-status");
      if (!stEl) {
        stEl = document.createElement("div");
        stEl.className = "stream-status";
        stEl.innerHTML = `<span class="spinner sm"></span><span class="status-txt"></span>`;
        bodyEl.appendChild(stEl);
      }
      stEl.querySelector(".status-txt").textContent = assistantMsg.stage || "Generating…";
    }
    lastPaint = performance.now();
    dirtyPaint = false;
    scrollDown(false, forceNow);
  };

  const scheduleLivePaint = () => {
    dirtyPaint = true;
    if (rafId) return;
    const delay = Math.max(0, 45 - (performance.now() - lastPaint));
    rafId = setTimeout(() => {
      rafId = 0;
      requestAnimationFrame(() => {
        if (dirtyPaint && assistantMsg.streaming) paintLive(false);
      });
    }, delay);
  };

  const hasActiveIdeFile = ideState.repo === repo && ideState.path;

  try {
    const res = await fetch("/api/ask/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        repo,
        question: q,
        mode,
        filters: filters(),
        session_id: target.id,
        active_file: hasActiveIdeFile ? ideState.path : null,
        sel_start: hasActiveIdeFile ? ideState.selStart : null,
        sel_end: hasActiveIdeFile ? ideState.selEnd : null,
        history,
        voice_mode: voiceMode,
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
    let generatorName = "";
    let retrievalMs = 0;
    let finalLatencyMs = 0;
    let backendHideSources = false;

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
        if (eventName === "status") {
          assistantMsg.stage = payload.stage || "Searching codebase…";
          scheduleLivePaint();
        } else if (eventName === "meta") {
          assistantMsg._pendingCitations = payload.citations || [];
          assistantMsg._pendingWarnings = payload.warnings || [];
          generatorName = payload.generator || "";
          retrievalMs = payload.retrieval_ms || 0;
          assistantMsg.stage = payload.stage || "Generating response…";
          scheduleLivePaint();
        } else if (eventName === "token") {
          assistantMsg.content += payload.t || "";
          assistantMsg.stage = "Generating…";
          scheduleLivePaint();
        } else if (eventName === "done") {
          finalLatencyMs = payload.latency_ms || Math.round(performance.now() - tStart);
          if (payload.generator) generatorName = payload.generator;
          if (payload.hide_sources) backendHideSources = true;
          if (payload.intent) assistantMsg.intent = payload.intent;
          if (payload.target_file) assistantMsg.targetFile = payload.target_file;
        }
      }
    }

    assistantMsg.streaming = false;
    delete assistantMsg.stage;
    if (!assistantMsg.content) assistantMsg.content = "(No response)";

    const hideSrc = Boolean(backendHideSources || shouldHideSources(assistantMsg.content, assistantMsg._pendingCitations));
    assistantMsg.hideSources = hideSrc;
    assistantMsg.citations = hideSrc ? [] : (assistantMsg._pendingCitations || []);
    assistantMsg.warnings = hideSrc ? [] : (assistantMsg._pendingWarnings || []);
    assistantMsg.meta = {
      generator: generatorName,
      retrieval_ms: retrievalMs,
      latency_ms: finalLatencyMs || Math.round(performance.now() - tStart),
    };
    if (voiceMode && assistantMsg.content && !assistantMsg.error) {
      speakText(assistantMsg.content);
    }
  } catch (err) {
    assistantMsg.streaming = false;
    delete assistantMsg.stage;
    if (err.name === "AbortError") {
      assistantMsg.content = (assistantMsg.content ? assistantMsg.content + "\n\n" : "") + "*Stopped.*";
      assistantMsg.hideSources = shouldHideSources(assistantMsg.content, assistantMsg._pendingCitations);
      assistantMsg.citations = assistantMsg.hideSources ? [] : (assistantMsg._pendingCitations || []);
      assistantMsg.meta = null;
    } else {
      assistantMsg.error = err.message;
    }
  } finally {
    if (rafId) clearTimeout(rafId);
    delete assistantMsg._pendingCitations;
    delete assistantMsg._pendingWarnings;
    activeStreams.delete(target.id);
    target.updated = Date.now();
    saveChats();
    if (target === chat) {
      renderThread();
      scrollDown(false);
    }
    setLiveEditVisual(repo, "", "", null);
    renderSidebar();
    syncComposer();
  }
}

function setLiveEditVisual(repo, filePath, labelText, ctrl) {
  ideState.aiEditingPath = filePath || "";
  const banner = $("#ide-live-banner");
  const txt = $("#ide-live-txt");
  const stopBtn = $("#ide-live-stop");
  if (banner && txt) {
    if (labelText) {
      txt.innerHTML = labelText;
      banner.hidden = false;
      if (stopBtn) {
        stopBtn.onclick = () => { if (ctrl) ctrl.abort(); };
      }
    } else {
      banner.hidden = true;
    }
  }
  if (ideState.repo === repo) {
    renderIdeTree();
    if (filePath) {
      const el = $("#ide-tree")?.querySelector(`.tree-file[data-path="${CSS.escape(filePath)}"]`);
      if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
}

async function sendStudioInlineEdit(q, repo, editOpts = {}) {
  const target = chat;
  target.repo = repo;
  ensureSaved(target);
  const history = target.messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && !m.error && !m.attachment && m.content)
    .slice(-8)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 600) }));

  const displayMsg = editOpts.userBubbleText || q;
  target.messages.push({ role: "user", content: displayMsg });
  if (target.title === "New chat") target.title = displayMsg.length > 46 ? displayMsg.slice(0, 46) + "…" : displayMsg;

  const hasActiveFile = ideState.repo === repo && Boolean(ideState.path);
  const isMulti = Boolean(editOpts.multiFile) || (isStudioMultiFilePrompt(q) && !(hasActiveFile && ideState.selStart != null && ideState.selEnd != null));
  const hasSel = !isMulti && !editOpts.queue && hasActiveFile && ideState.selStart != null && ideState.selEnd != null;
  const allowClarify = editOpts.allowClarify !== undefined ? Boolean(editOpts.allowClarify) : true;
  const qArr = Array.isArray(editOpts.queue) ? editOpts.queue : null;
  const qIdx = typeof editOpts.queueIndex === "number" ? editOpts.queueIndex : 0;
  const targetHint = (qArr && qArr[qIdx]) || editOpts.targetFile || (hasActiveFile ? ideState.path : repo);
  const stageLabel = qArr
    ? `Updating file ${qIdx + 1} of ${qArr.length}: ${qArr[qIdx]}…`
    : `Preparing syntax-verified update for ${hasSel ? `${ideState.path} (L${ideState.selStart}-L${ideState.selEnd})` : targetHint}…`;
  const uid = "m_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const assistantMsg = {
    _uid: uid,
    role: "assistant",
    content: "",
    citations: [],
    warnings: [],
    hideSources: true,
    streaming: true,
    stage: stageLabel,
    question: q,
    repo,
    mode: "ide_edit",
    meta: null,
  };
  target.messages.push(assistantMsg);
  saveChats();

  const ctrl = new AbortController();
  activeStreams.set(target.id, ctrl);
  userScrolledUp = false;
  syncComposer();
  renderThread();
  renderSidebar();
  scrollDown(false, true);

  const snapshotPath = hasActiveFile ? ideState.path : null;
  const snapshotContent = hasActiveFile ? ideState.content : null;
  const tStart = performance.now();

  // Immediately focus Studio & open the exact file being updated so the user sees WHERE updates are happening live!
  let liveTarget = (qArr && qArr[qIdx]) || editOpts.targetFile || "";
  if (!liveTarget && ideState.files && ideState.files.length) {
    const qLow = (q || "").toLowerCase();
    const matched = ideState.files.find((f) => {
      const p = f.path.toLowerCase();
      const base = p.split("/").pop();
      return qLow.includes(p) || (base && base.includes(".") && qLow.includes(base));
    });
    if (matched) liveTarget = matched.path;
  }
  if (liveTarget) {
    if (currentUiMode() !== "ide") setUiMode("ide", true, true);
    if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
    if (ideState.files.some((f) => f.path === liveTarget) && ideState.path !== liveTarget) {
      await openIdeFile(liveTarget);
    }
    const stepTag = qArr ? `File ${qIdx + 1} of ${qArr.length} · ` : "";
    setLiveEditVisual(repo, liveTarget, `Updating <b>${esc(stepTag)}</b><code>${esc(liveTarget)}</code> — analyzing &amp; generating changes…`, ctrl);
  } else if (currentUiMode() === "ide" && snapshotPath && !allowClarify) {
    setLiveEditVisual(repo, snapshotPath, `Updating <code>${esc(snapshotPath)}</code> — analyzing &amp; generating changes…`, ctrl);
  }

  try {
    const res = await fetch(`/api/repos/${encodeURIComponent(repo)}/edit-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        instruction: q,
        active_file: snapshotPath,
        active_content: snapshotContent,
        start_line: hasSel ? ideState.selStart : null,
        end_line: hasSel ? ideState.selEnd : null,
        target_file: editOpts.targetFile || null,
        queue: qArr,
        queue_index: qIdx,
        allow_clarify: allowClarify,
        multi_file: isMulti,
        session_id: target.id,
        history,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || res.statusText);

    assistantMsg.streaming = false;
    delete assistantMsg.stage;

    if (data.needs_clarification) {
      assistantMsg.content = data.question || "What specific update would you like me to make?";
      assistantMsg.clarifyOptions = Array.isArray(data.options) ? data.options : [];
      assistantMsg.orderedFiles = Array.isArray(data.ordered_files) ? data.ordered_files : [];
      const clarifyMeta = {
        originalInstruction: q,
        clarifyKind: data.clarify_kind || "details",
        targetFile: data.path || editOpts.targetFile || null,
      };
      assistantMsg.clarifyMeta = clarifyMeta;
      target._pendingEditClarify = clarifyMeta;
      assistantMsg.meta = {
        generator: data.generator || "fast_planner",
        retrieval_ms: 0,
        latency_ms: data.latency_ms || Math.round(performance.now() - tStart),
      };
    } else {
      const filePath = data.path || snapshotPath;
      const oldContent = (data.old_content !== undefined ? data.old_content : (snapshotContent || "")).replace(/\r\n/g, "\n");
      const newContent = (data.new_content || "").replace(/\r\n/g, "\n");
      const ops = computeLineDiff(oldContent, newContent);
      const added = ops.filter((o) => o.type === "add").length;
      const removed = ops.filter((o) => o.type === "del").length;
      const retQueue = Array.isArray(data.queue) ? data.queue : [filePath];
      const retIdx = typeof data.queue_index === "number" ? data.queue_index : 0;
      const retTotal = data.queue_total || retQueue.length;
      const nextFile = data.next_file || null;
      const stepPrefix = retTotal > 1 ? `**[File ${retIdx + 1} of ${retTotal}]** ` : "";

      if (added === 0 && removed === 0) {
        assistantMsg.content = `${stepPrefix}\`${filePath}\` is already clean for this update (no changes needed).`;
        if (nextFile) {
          assistantMsg.editCard = {
            mode: "single",
            repo,
            path: filePath,
            instruction: q,
            queue: retQueue,
            queueIndex: retIdx,
            queueTotal: retTotal,
            nextFile,
            state: "clean",
          };
        }
      } else {
        const isNewFile = Boolean(data.is_new_file);
        assistantMsg.targetFile = filePath;
        assistantMsg.content = `${stepPrefix}Prepared ${isNewFile ? "new file" : "update for"} \`${filePath}\`:\n\n${data.summary || "- Applied requested code update."}`;
        assistantMsg.editCard = {
          mode: "single",
          repo,
          path: filePath,
          isNewFile,
          instruction: q,
          queue: retQueue,
          queueIndex: retIdx,
          queueTotal: retTotal,
          nextFile,
          oldContent,
          newContent: data.new_content,
          summary: data.summary || "",
          verified: Boolean(data.verified),
          verifyMsg: data.verify_msg || (data.verified ? "Syntax verified" : "Check syntax"),
          repairAttempts: data.repair_attempts || 0,
          added,
          removed,
          state: "pending",
        };
        if (currentUiMode() !== "ide") setUiMode("ide", true, true);
        if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
        if (!isNewFile && (ideState.repo !== repo || ideState.path !== filePath)) {
          await openIdeFile(filePath);
        }
        showDiffPreview(repo, filePath, oldContent, data.new_content, data.summary || "", {
          verified: data.verified,
          verifyMsg: data.verify_msg,
          repairAttempts: data.repair_attempts,
        });
        if (pendingDiff) pendingDiff.isNewFile = isNewFile;
      }
      assistantMsg.meta = {
        generator: `${data.generator || "ollama"} (${retTotal > 1 ? `file ${retIdx + 1}/${retTotal}` : "code update"})`,
        retrieval_ms: 0,
        latency_ms: data.latency_ms || Math.round(performance.now() - tStart),
      };
    }
  } catch (err) {
    assistantMsg.streaming = false;
    delete assistantMsg.stage;
    if (err.name === "AbortError") {
      assistantMsg.content = "*Stopped.*";
      assistantMsg.meta = null;
    } else {
      assistantMsg.error = err.message;
    }
  } finally {
    activeStreams.delete(target.id);
    target.updated = Date.now();
    saveChats();
    if (target === chat) {
      renderThread();
      scrollDown(false);
    }
    setLiveEditVisual(repo, "", "", null);
    renderSidebar();
    syncComposer();
  }
}

/* --------------------------------------------------- popovers + dialogs */
const plusPop = $("#plus-pop");
$("#plus-btn").addEventListener("click", (e) => { e.stopPropagation(); plusPop.hidden = !plusPop.hidden; });
document.addEventListener("click", (e) => {
  if (!plusPop.contains(e.target)) plusPop.hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { plusPop.hidden = true; closeGitModal(); }
});

function triggerFolderPicker() {
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: "xyrus-pick-folder" }, "*");
    return;
  }
  $("#folder-input").click();
}

function openGitModal() {
  plusPop.hidden = true;
  $("#import-msg").innerHTML = "";
  if ($("#import-src")) $("#import-src").value = "";
  $("#git-modal").hidden = false;
  setTimeout(() => $("#import-src")?.focus(), 50);
}
function closeGitModal() { $("#git-modal").hidden = true; }
$("#pick-git").addEventListener("click", openGitModal);
$("#projects-add").addEventListener("click", () => { showView("chat"); triggerFolderPicker(); });
$("#import-cancel").addEventListener("click", closeGitModal);
$("#import-upload-folder").addEventListener("click", () => { closeGitModal(); triggerFolderPicker(); });
$("#git-modal").addEventListener("mousedown", (e) => { if (e.target === $("#git-modal")) closeGitModal(); });
$("#import-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const src = ($("#import-src")?.value || "").trim();
  if (!src) { triggerFolderPicker(); closeGitModal(); return; }
  const btn = $("#import-submit");
  if (btn) btn.disabled = true;
  $("#import-msg").textContent = "Indexing repository…";
  try {
    const rep = await api("/api/repos/import", {
      method: "POST",
      body: JSON.stringify({ source: src }),
    });
    closeGitModal();
    const repoName = rep.repo;
    await refreshAll(repoName);
    if (repoName) {
      $("#repo").value = repoName;
      $("#repo").dispatchEvent(new Event("change"));
    }
    toast(`Indexed "${repoName}" (${rep.files_indexed || 0} files).`);
  } catch (err) {
    $("#import-msg").textContent = err.message || "Import failed.";
  } finally {
    if (btn) btn.disabled = false;
  }
});

/* -------------------------------------------------------------- repos */
async function refreshStatus(selected) {
  const status = await api("/api/status");
  cfg = status.upload;
  const o = status.ollama || {};
  $("#llm-dot").className = "dot " + (o.up && o.installed ? "on" : "off");
  $("#llm-label").textContent = !o.up ? "Ollama is not running" : !o.installed ? `Model ${o.model} not installed` : `${o.model} · ready`;
  const msel = $("#model-select");
  if (msel && Array.isArray(o.models) && o.models.length) {
    const mHtml = o.models.map((m) => `<option value="${esc(m)}" ${m === o.model ? "selected" : ""}>${esc(m)}</option>`).join("");
    if (msel.dataset.sig !== mHtml) { msel.innerHTML = mHtml; msel.dataset.sig = mHtml; }
    msel.value = o.model;
  }

  const sel = $("#repo");
  const current = selected || chat.repo || sel.value || localStorage.getItem(REPO_KEY) || "";
  if (!status.repos.length) {
    sel.innerHTML = "<option value=''>No project indexed — click + to add a folder</option>";
    sel.dataset.sig = "";
  } else {
    const pick = status.repos.includes(current) ? current : (status.repos.find((r) => r !== "sample_repo") || status.repos[0]);
    const html = status.repos.map((r) => `<option value="${esc(r)}" ${r === pick ? "selected" : ""}>${esc(r)}</option>`).join("");
    if (sel.dataset.sig !== html) { sel.innerHTML = html; sel.dataset.sig = html; }
    sel.value = pick;
  }
  return status;
}

async function refreshRepos() {
  reposMeta = await api("/api/repos");
  return reposMeta;
}

async function refreshAll(selected) {
  await refreshStatus(selected);
  await refreshRepos();
  renderEmpty();
  if ($("#app").classList.contains("ide-mode")) loadIdeFiles($("#repo").value);
}

function switchChatForRepo(repo, mode = currentUiMode()) {
  const existing = chats.find((c) => c.repo === repo && (c.mode || "chat") === mode);
  if (existing) {
    chat = existing;
  } else {
    chat = blankChat(mode);
    chat.repo = repo;
  }
  activeChatByMode[mode] = chat;
}

const modelSel = $("#model-select");
if (modelSel) {
  modelSel.addEventListener("change", async () => {
    const chosen = modelSel.value;
    if (!chosen) return;
    try {
      await api("/api/model", { method: "POST", body: JSON.stringify({ model: chosen }) });
      localStorage.setItem("xyrus.model", chosen);
      await refreshStatus();
      toast(`Switched model to ${chosen}`, 2000);
    } catch (err) {
      toast("Model switch failed: " + err.message, 3500);
    }
  });
}

$("#repo").addEventListener("change", () => {
  const v = $("#repo").value;
  localStorage.setItem(REPO_KEY, v);
  switchChatForRepo(v, currentUiMode());
  renderAll();
  syncComposer();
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
      <button class="ghost" data-ide="${esc(r.repo)}">Open in Studio</button>
      <button class="ghost" data-use="${esc(r.repo)}">Chat</button>
      <button class="ghost" data-del="${esc(r.repo)}">Remove</button>
    </div>`).join("") : `<p class="hint">No projects yet.</p>`;
}

$("#repo-list").addEventListener("click", async (e) => {
  const editIde = e.target.closest("[data-ide]");
  if (editIde) {
    $("#repo").value = editIde.dataset.ide;
    $("#repo").dispatchEvent(new Event("change"));
    setUiMode("ide");
    return;
  }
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
$("#pick-folder").addEventListener("click", () => { plusPop.hidden = true; triggerFolderPicker(); });
$("#folder-input").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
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
  if (uploadBusy) { toast("An upload is already in progress."); return; }
  if (!cfg) { try { await refreshStatus(); } catch (_) { toast("The server is not reachable."); return; } }
  const rootName = (files[0].webkitRelativePath || "folder").split("/")[0] || "folder";
  const name = rootName.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "project";
  const keep = pickFiles(files);
  showView("chat");
  if (!keep.length) { toast(`No supported code or text files found in "${rootName}".`, 5000); return; }

  const target = chat;
  ensureSaved(target);
  target.messages.push({ role: "user", attachment: { name: rootName, files: keep.length } });
  if (target.title === "New chat") target.title = rootName;
  saveChats();
  uploadBusy = true;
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
        if (content.includes("\u0000")) continue;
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
        + `.\n\nAsk me anything about this project, ask for **better code** or **better scope**, or switch to **IDE** mode at the top right to edit files directly.`,
    });
  } catch (err) {
    target.messages.push({ role: "assistant", error: `Could not add "${rootName}": ${err.message}` });
  } finally {
    uploadBusy = false;
    hidePending();
    target.updated = Date.now();
    saveChats();
    if (target === chat) { renderThread(); scrollDown(false, true); }
    renderSidebar();
    syncComposer();
  }
}

/* -------------------------------------------- import via link or path */
$("#import-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#import-go");
  btn.disabled = true;
  $("#import-msg").innerHTML = `<div class="loading-row"><span class="spinner sm"></span><span class="status-txt">Importing and indexing…</span></div>`;
  try {
    const r = await api("/api/repos/import", { method: "POST", body: JSON.stringify({ source: $("#import-src").value, name: $("#import-name").value || null }) });
    await refreshAll(r.repo);
    closeGitModal();
    $("#import-src").value = ""; $("#import-name").value = "";
    ensureSaved(chat);
    chat.repo = r.repo;
    chat.messages.push({ role: "assistant", content: `I've indexed **${r.repo}**: ${r.files_indexed} files split into ${r.chunks} searchable pieces. Ask me anything about it or switch to **IDE** mode to edit its source code.` });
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

/* ------------------------------------------------------ offline STT + Talk Mode */
(function initSTT() {
  const micBtn = $("#mic-btn");
  const talkBtn = $("#talk-btn");
  if (!micBtn && !talkBtn) return;
  let recorder = null, stream = null, chunks = [], sttBusy = false, activeMode = "mic", nativeRec = false;

  const stopTracks = () => { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } };
  const isRecordingNow = () => nativeRec || Boolean(recorder && recorder.state === "recording");

  async function stopNativeAndDeliver() {
    nativeRec = false;
    if (micBtn) micBtn.classList.remove("recording");
    if (talkBtn) { talkBtn.classList.remove("listening"); $("#talk-lbl").textContent = "Thinking…"; }
    sttBusy = true;
    if (micBtn) micBtn.classList.add("busy");
    if (talkBtn) talkBtn.classList.add("busy");
    try {
      const data = await api("/api/stt/record/stop", { method: "POST" });
      const txt = (data.text || "").trim();
      if (txt) {
        if (activeMode === "talk") {
          send(txt, { voiceMode: true });
        } else {
          const q = $("#question");
          q.value = q.value ? q.value.trimEnd() + " " + txt : txt;
          q.dispatchEvent(new Event("input"));
          q.focus();
        }
      } else {
        toast("No speech detected.");
      }
    } catch (err) {
      toast("Voice failed: " + err.message);
    } finally {
      sttBusy = false;
      if (micBtn) micBtn.classList.remove("busy");
      if (talkBtn) {
        talkBtn.classList.remove("busy");
        if (!isSpeaking) $("#talk-lbl").textContent = "Talk";
      }
    }
  }

  async function startNative(mode) {
    activeMode = mode;
    await api("/api/stt/record/start", { method: "POST" });
    nativeRec = true;
    if (mode === "talk" && talkBtn) {
      talkBtn.classList.add("listening");
      $("#talk-lbl").textContent = "Listening…";
    } else if (micBtn) {
      micBtn.classList.add("recording");
      micBtn.title = "Click to stop recording";
    }
  }

  async function toggleRecord(mode) {
    if (sttBusy) return;
    if (mode === "talk" && isSpeaking) {
      stopSpeaking();
      return;
    }
    if (nativeRec) {
      await stopNativeAndDeliver();
      return;
    }
    if (recorder && recorder.state === "recording") {
      recorder.stop();
      return;
    }
    stopSpeaking();
    const inVsCode = window.parent && window.parent !== window;
    if (inVsCode || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      try {
        await startNative(mode);
      } catch (err) {
        toast("Microphone error: " + err.message);
      }
      return;
    }
    activeMode = mode;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunks = [];
      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = async () => {
        if (micBtn) micBtn.classList.remove("recording");
        if (talkBtn) { talkBtn.classList.remove("listening"); $("#talk-lbl").textContent = "Thinking…"; }
        stopTracks();
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        recorder = null;
        if (blob.size < 200) {
          if (talkBtn) $("#talk-lbl").textContent = "Talk";
          return;
        }
        sttBusy = true;
        if (micBtn) micBtn.classList.add("busy");
        if (talkBtn) talkBtn.classList.add("busy");
        try {
          const fd = new FormData();
          fd.append("audio", blob, "recording.webm");
          const r = await fetch("/api/stt", { method: "POST", body: fd });
          const data = await r.json();
          if (!r.ok) throw new Error(data.detail || r.statusText);
          const txt = (data.text || "").trim();
          if (txt) {
            if (activeMode === "talk") {
              send(txt, { voiceMode: true });
            } else {
              const q = $("#question");
              q.value = q.value ? q.value.trimEnd() + " " + txt : txt;
              q.dispatchEvent(new Event("input"));
              q.focus();
            }
          } else {
            toast("No speech detected.");
          }
        } catch (err) {
          toast("Voice failed: " + err.message);
        } finally {
          sttBusy = false;
          if (micBtn) micBtn.classList.remove("busy");
          if (talkBtn) {
            talkBtn.classList.remove("busy");
            if (!isSpeaking) $("#talk-lbl").textContent = "Talk";
          }
        }
      };
      recorder.start();
      if (mode === "talk" && talkBtn) {
        talkBtn.classList.add("listening");
        $("#talk-lbl").textContent = "Listening…";
      } else if (micBtn) {
        micBtn.classList.add("recording");
        micBtn.title = "Click to stop recording";
      }
    } catch (err) {
      stopTracks();
      // Fallback to native OS mic recording if browser blocked getUserMedia!
      try {
        await startNative(mode);
      } catch (nativeErr) {
        toast("Microphone access denied: " + nativeErr.message);
      }
    }
  }

  if (micBtn) micBtn.addEventListener("click", () => toggleRecord("mic"));
  if (talkBtn) talkBtn.addEventListener("click", () => { talkBtn.blur(); toggleRecord("talk"); });

  // Long-press Space (2s) to start Talk Mode; release Space to send!
  // Works anywhere except when actively editing code or typing into a non-empty input.
  let spaceHoldTimer = null;
  let spaceHoldStartedTalk = false;
  function isActivelyTyping() {
    const el = document.activeElement;
    if (!el) return false;
    if (el.id === "question") return el.value.trim().length > 0;
    const tag = (el.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || el.isContentEditable;
  }
  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space") return;
    if (isActivelyTyping()) return;
    e.preventDefault();
    if (e.repeat) return;
    if (isSpeaking) {
      stopSpeaking();
      return;
    }
    if (isRecordingNow() && activeMode === "talk") {
      toggleRecord("talk");
      return;
    }
    clearTimeout(spaceHoldTimer);
    spaceHoldStartedTalk = false;
    if (talkBtn && !sttBusy) $("#talk-lbl").textContent = "Hold…";
    spaceHoldTimer = setTimeout(() => {
      spaceHoldTimer = null;
      spaceHoldStartedTalk = true;
      if ($("#question") && !$("#question").value.trim()) $("#question").value = "";
      toggleRecord("talk");
    }, 2000);
  }, true);
  window.addEventListener("keyup", (e) => {
    if (e.code !== "Space") return;
    if (spaceHoldTimer) {
      clearTimeout(spaceHoldTimer);
      spaceHoldTimer = null;
      if (talkBtn && !isSpeaking && !sttBusy && !isRecordingNow()) {
        $("#talk-lbl").textContent = "Talk";
      }
    }
    if (spaceHoldStartedTalk) {
      spaceHoldStartedTalk = false;
      if (isRecordingNow() && activeMode === "talk") {
        toggleRecord("talk");
      }
    }
  }, true);
})();

/* ===================================================== Editable VS Code IDE + AI Editing Tool */
const UI_MODE_KEY = "xyrus.ui_mode";
const IDE_TABS_KEY = "xyrus.ide_tabs.v1";
const ideDrafts = new Map(); // `${repo}:${path}` -> { content, savedContent, lang, diskPath }
let openTabsByRepo = {}; // { [repo]: [{ path, language }] }
try { openTabsByRepo = JSON.parse(localStorage.getItem(IDE_TABS_KEY) || "{}") || {}; } catch (_) { openTabsByRepo = {}; }
function saveIdeTabs() {
  try { localStorage.setItem(IDE_TABS_KEY, JSON.stringify(openTabsByRepo)); } catch (_) {}
}
function getRepoTabs(repo) {
  if (!repo) return [];
  if (!Array.isArray(openTabsByRepo[repo])) openTabsByRepo[repo] = [];
  return openTabsByRepo[repo];
}
function ensureIdeTab(repo, path, language) {
  if (!repo || !path) return;
  const tabs = getRepoTabs(repo);
  const existing = tabs.find((t) => t.path === path);
  if (existing) {
    if (language) existing.language = language;
  } else {
    tabs.push({ path, language: language || "text" });
  }
  saveIdeTabs();
  renderIdeTabs();
}
function renderIdeTabs() {
  const bar = $("#ide-tabs");
  if (!bar) return;
  const repo = ideState.repo || $("#repo").value;
  const tabs = getRepoTabs(repo);
  if (!tabs.length) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  // Disambiguate duplicate basenames (e.g. frontend/index.html vs app/index.html)
  const baseCounts = {};
  tabs.forEach((t) => { const b = t.path.split("/").pop(); baseCounts[b] = (baseCounts[b] || 0) + 1; });
  bar.hidden = false;
  bar.innerHTML = tabs.map((t) => {
    const base = t.path.split("/").pop();
    const label = baseCounts[base] > 1 ? t.path.split("/").slice(-2).join("/") : base;
    const dirty = isPathDirty(repo, t.path);
    const active = t.path === ideState.path ? "active" : "";
    return `<div class="ide-tab ${active}" data-tab="${esc(t.path)}" title="${esc(t.path)}">
      <span class="t-dot ${dotClass(t.language)}"></span>
      <span>${esc(label)}</span>
      ${dirty ? `<span class="t-dirty" title="Unsaved changes"></span>` : ""}
      <button type="button" class="t-close" data-tclose="${esc(t.path)}" title="Close tab">&times;</button>
    </div>`;
  }).join("");
  const actEl = bar.querySelector(".ide-tab.active");
  if (actEl) actEl.scrollIntoView({ inline: "nearest", block: "nearest" });
}
async function closeIdeTab(path, skipConfirm = false) {
  const repo = ideState.repo || $("#repo").value;
  if (!repo || !path) return;
  if (!skipConfirm && isPathDirty(repo, path)) {
    if (!confirm(`Discard unsaved changes in "${path}"?`)) return;
  }
  ideDrafts.delete(draftKey(repo, path));
  const tabs = getRepoTabs(repo);
  const idx = tabs.findIndex((t) => t.path === path);
  if (idx !== -1) tabs.splice(idx, 1);
  saveIdeTabs();
  if (ideState.path === path) {
    const next = tabs[Math.min(idx, tabs.length - 1)];
    if (next) await openIdeFile(next.path);
    else clearIdeEditor();
  }
  renderIdeTabs();
  renderIdeTree();
}
const ideState = {
  repo: "",
  files: [],
  path: "",
  content: "",
  savedContent: "",
  lang: "text",
  diskPath: "",
  selStart: null,
  selEnd: null,
  saving: false,
  justSavedFlash: false,
};

let aiEditCtrl = null;
let aiEditScope = "file"; // "file" | "multi"
let pendingDiff = null; // single-file or multi-file diff state
const aiOriginals = new Map(); // `${repo}::${path}` -> { content, wasSaved }
const aiMultiOriginals = new Map(); // repo -> [{ path, content }]
let hlDebounceTimer = null;
let lastGutterCount = -1;

const draftKey = (repo, path) => `${repo}::${path}`;
const isIdeDirty = () => Boolean(ideState.path && ideState.content !== ideState.savedContent);
const isPathDirty = (repo, path) => {
  if (ideState.repo === repo && ideState.path === path) return isIdeDirty();
  const d = ideDrafts.get(draftKey(repo, path));
  return Boolean(d && d.content !== d.savedContent);
};

function dotClass(lang) {
  if (lang === "python") return "py";
  if (lang === "javascript" || lang === "typescript") return "js";
  if (lang === "markdown") return "md";
  if (lang === "html" || lang === "css") return "html";
  if (lang === "config") return "cfg";
  return "";
}

function indentUnit(lang) {
  return ["javascript", "typescript", "html", "css", "config", "markdown"].includes(lang) ? "  " : "    ";
}

function setUiMode(mode, skipAutoOpen = false, preserveCurrentChat = false) {
  const isIde = mode === "ide";
  const next = isIde ? "ide" : "chat";
  const prev = currentUiMode();
  const repo = $("#repo").value || localStorage.getItem(REPO_KEY) || "";
  if (preserveCurrentChat && chat) {
    chat.mode = next;
    activeChatByMode[next] = chat;
    saveChats();
  } else if (prev !== next) {
    activeChatByMode[prev] = chat;
    const saved = activeChatByMode[next];
    if (saved && saved.repo === repo) {
      chat = saved;
    } else {
      switchChatForRepo(repo, next);
    }
  } else if (repo && chat.repo !== repo) {
    switchChatForRepo(repo, next);
  }
  localStorage.setItem(UI_MODE_KEY, next);
  $("#app").classList.toggle("ide-mode", isIde);
  $("#app").classList.toggle("side-hidden", isIde);
  document.querySelectorAll("#ui-switch .ui-tab").forEach((b) => b.classList.toggle("active", b.dataset.ui === next));
  renderAll();
  syncComposer();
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
    // Prune any saved tabs that no longer exist in this repo
    const validSet = new Set(ideState.files.map((f) => f.path));
    if (Array.isArray(openTabsByRepo[repo])) {
      openTabsByRepo[repo] = openTabsByRepo[repo].filter((t) => validSet.has(t.path));
      saveIdeTabs();
    }
    renderIdeTree();
    renderIdeTabs();
    if (autoOpen) {
      const stillValid = ideState.path && ideState.files.some((f) => f.path === ideState.path);
      if (!stillValid) {
        const tabs = getRepoTabs(repo);
        const tabFirst = tabs.length ? ideState.files.find((f) => f.path === tabs[0].path) : null;
        const readme = ideState.files.find((f) => !f.secondary && /^readme/i.test(f.path));
        const first = tabFirst || readme || ideState.files.find((f) => !f.secondary) || ideState.files[0];
        if (first) await openIdeFile(first.path);
        else clearIdeEditor();
      }
    }
  } catch (err) {
    $("#ide-tree").innerHTML = `<div class="no-chats">${esc(err.message)}</div>`;
  }
}

function clearIdeEditor() {
  ideState.path = "";
  ideState.content = "";
  ideState.savedContent = "";
  ideState.selStart = null;
  ideState.selEnd = null;
  lastGutterCount = -1;
  closeDiffPanel();
  $("#ide-crumb").textContent = "Select a file from the explorer";
  $("#ide-actions").hidden = true;
  $("#ide-ai-bar").hidden = true;
  if ($("#ide-ai-tool-btn")) $("#ide-ai-tool-btn").classList.remove("open");
  $("#ide-empty").hidden = false;
  $("#ide-editor-wrap").hidden = true;
  $("#ide-statusbar").hidden = true;
  $("#ide-code-input").value = "";
  $("#ide-hl-code").innerHTML = "";
  $("#ide-gutter").innerHTML = "";
  $("#ide-sel-layer").innerHTML = "";
  syncIdeSelectionUI();
}

function getPendingAiPaths() {
  const set = new Set();
  if (!pendingDiff) return set;
  if (pendingDiff.mode === "multi" && Array.isArray(pendingDiff.edits)) {
    pendingDiff.edits.forEach((e) => set.add(e.path));
  } else if (pendingDiff.path) {
    set.add(pendingDiff.path);
  }
  return set;
}

function renderIdeTree() {
  const q = ($("#ide-filter").value || "").trim().toLowerCase();
  const treeEl = $("#ide-tree");
  if (!ideState.files.length) {
    treeEl.innerHTML = `<div class="no-chats">No indexed files</div>`;
    return;
  }
  const pendingPaths = getPendingAiPaths();
  const workingPath = ideState.aiEditingPath || "";
  const dirtyBadge = (path) => (isPathDirty(ideState.repo, path) ? `<span class="dirty-dot" title="Unsaved changes"></span>` : "");
  const aiBadge = (path) => {
    if (workingPath && path === workingPath) return `<span class="ai-working-pill" title="AI is currently updating this file">Editing…</span>`;
    return pendingPaths.has(path) ? `<span class="ai-pill" title="AI suggested update">AI</span>` : "";
  };

  if (q) {
    const matches = ideState.files.filter((f) => f.path.toLowerCase().includes(q)).slice(0, 200);
    treeEl.innerHTML = matches.length
      ? matches.map((f) => `<button type="button" class="tree-file ${f.path === ideState.path ? "active" : ""} ${f.path === workingPath ? "ai-working" : ""} ${pendingPaths.has(f.path) ? "ai-pending" : ""}" data-path="${esc(f.path)}" title="${esc(f.path)}"><span class="f-dot ${dotClass(f.language)}"></span><span class="f-name">${esc(f.path)}</span>${aiBadge(f.path)}${dirtyBadge(f.path)}</button>`).join("")
      : `<div class="no-chats">No matching files</div>`;
    return;
  }

  const root = { dirs: new Map(), files: [], count: 0, secondary: false, hasPending: false };
  for (const f of ideState.files) {
    const isPend = pendingPaths.has(f.path) || (workingPath && f.path === workingPath);
    const parts = f.path.split("/");
    let cur = root;
    cur.count++;
    if (isPend) cur.hasPending = true;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (!cur.dirs.has(seg)) cur.dirs.set(seg, { name: seg, dirs: new Map(), files: [], count: 0, secondary: i === 0 && f.secondary, hasPending: false });
      cur = cur.dirs.get(seg);
      cur.count++;
      if (isPend) cur.hasPending = true;
    }
    cur.files.push(f);
  }

  function renderNode(node, depth) {
    let html = "";
    const dirs = [...node.dirs.values()].sort((a, b) => (a.secondary - b.secondary) || a.name.localeCompare(b.name));
    for (const d of dirs) {
      const open = d.hasPending || (!d.secondary && depth < 1) ? "open" : "";
      html += `<details class="tree-dir ${d.secondary ? "secondary" : ""}" ${open}>
        <summary><span class="chev">&#9654;</span><span>${esc(d.name)}</span><span class="dir-cnt">${d.count}</span></summary>
        <div class="tree-children">${renderNode(d, depth + 1)}</div>
      </details>`;
    }
    const files = [...node.files].sort((a, b) => a.path.localeCompare(b.path));
    for (const f of files) {
      const fname = f.path.split("/").pop();
      html += `<button type="button" class="tree-file ${f.path === ideState.path ? "active" : ""} ${f.path === workingPath ? "ai-working" : ""} ${pendingPaths.has(f.path) ? "ai-pending" : ""}" data-path="${esc(f.path)}" title="${esc(f.path)} (${f.lines} lines)"><span class="f-dot ${dotClass(f.language)}"></span><span class="f-name">${esc(fname)}</span>${aiBadge(f.path)}${dirtyBadge(f.path)}</button>`;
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
$("#ide-tabs").addEventListener("click", (e) => {
  const closeBtn = e.target.closest("[data-tclose]");
  if (closeBtn) {
    e.stopPropagation();
    closeIdeTab(closeBtn.dataset.tclose);
    return;
  }
  const tab = e.target.closest(".ide-tab");
  if (tab && tab.dataset.tab !== ideState.path) openIdeFile(tab.dataset.tab);
});
$("#ide-tabs").addEventListener("auxclick", (e) => {
  if (e.button !== 1) return;
  const tab = e.target.closest(".ide-tab");
  if (tab) {
    e.preventDefault();
    closeIdeTab(tab.dataset.tab);
  }
});

function persistCurrentDraft() {
  if (ideState.repo && ideState.path) {
    const k = draftKey(ideState.repo, ideState.path);
    if (ideState.content !== ideState.savedContent) {
      ideDrafts.set(k, {
        content: ideState.content,
        savedContent: ideState.savedContent,
        lang: ideState.lang,
        diskPath: ideState.diskPath,
      });
    } else {
      ideDrafts.delete(k);
    }
  }
}

function updateIdeHeaderAndStatus() {
  if (!ideState.path) return;
  const lineCount = Math.max(1, ideState.content.split("\n").length);
  const dirty = isIdeDirty();
  let statePill = "";
  if (dirty) statePill = `<span class="dirty-pill">&#9679; Unsaved</span>`;
  else if (ideState.justSavedFlash) statePill = `<span class="saved-pill">&#10003; Saved &amp; indexed</span>`;

  $("#ide-crumb").innerHTML = `<span title="${esc(ideState.diskPath || ideState.path)}">${esc(ideState.path)}</span>${statePill}<span class="muted">${esc(ideState.lang)} &middot; ${lineCount} lines</span>`;

  const saveBtn = $("#ide-save-btn");
  if (saveBtn) {
    saveBtn.classList.toggle("accent", dirty);
    saveBtn.textContent = ideState.saving ? "Saving…" : (dirty ? "Save *" : "Save");
    saveBtn.disabled = ideState.saving;
  }
  if ($("#ide-revert-btn")) $("#ide-revert-btn").hidden = !dirty || ideState.saving;

  const saveStateEl = $("#ide-save-state");
  if (ideState.saving) {
    saveStateEl.textContent = "Saving & re-indexing…";
    saveStateEl.className = "saved";
  } else if (dirty) {
    saveStateEl.textContent = "Unsaved edits (Ctrl+S to save)";
    saveStateEl.className = "unsaved";
  } else {
    saveStateEl.textContent = "Saved & indexed";
    saveStateEl.className = "saved";
  }
  $("#ide-lang-badge").textContent = ideState.lang || "text";
}

function renderGutterAndSelection() {
  const lineCount = Math.max(1, ideState.content.split("\n").length);
  const gutter = $("#ide-gutter");
  if (lineCount !== lastGutterCount) {
    lastGutterCount = lineCount;
    let gHtml = "";
    for (let n = 1; n <= lineCount; n++) {
      const isSel = ideState.selStart != null && n >= ideState.selStart && n <= ideState.selEnd;
      gHtml += `<div class="ide-ln${isSel ? " sel" : ""}" data-ln="${n}">${n}</div>`;
    }
    gutter.innerHTML = gHtml;
  } else {
    gutter.querySelectorAll(".ide-ln").forEach((el) => {
      const n = +el.dataset.ln;
      el.classList.toggle("sel", ideState.selStart != null && n >= ideState.selStart && n <= ideState.selEnd);
    });
  }

  const selLayer = $("#ide-sel-layer");
  if (ideState.selStart != null && ideState.selEnd != null) {
    const topPx = 12 + (ideState.selStart - 1) * 20;
    const heightPx = (ideState.selEnd - ideState.selStart + 1) * 20;
    selLayer.innerHTML = `<div class="ide-sel-band" style="top:${topPx}px;height:${heightPx}px"></div>`;
  } else {
    selLayer.innerHTML = "";
  }
}

function paintHighlightNow() {
  // Trailing space after newline ensures <pre> height matches <textarea> when ending in \n
  $("#ide-hl-code").innerHTML = highlightCode(ideState.content) + "\n ";
}

function syncEditorBuffer(newText, immediateHighlight = false) {
  ideState.content = newText;
  const ta = $("#ide-code-input");
  if (ta.value !== newText) ta.value = newText;
  ta.scrollTop = 0;
  ta.scrollLeft = 0;

  const lineCount = newText.split("\n").length;
  if (ideState.selStart != null && ideState.selStart > lineCount) {
    ideState.selStart = ideState.selEnd = null;
  } else if (ideState.selEnd != null && ideState.selEnd > lineCount) {
    ideState.selEnd = lineCount;
  }

  if (immediateHighlight || lineCount <= 1200) {
    clearTimeout(hlDebounceTimer);
    paintHighlightNow();
  } else {
    clearTimeout(hlDebounceTimer);
    hlDebounceTimer = setTimeout(paintHighlightNow, 55);
  }

  renderGutterAndSelection();
  persistCurrentDraft();
  updateIdeHeaderAndStatus();
  syncIdeSelectionUI();
}

async function openIdeFile(path, startLine = null, endLine = null) {
  const repo = $("#repo").value;
  if (!repo || !path) return;
  persistCurrentDraft();
  if (pendingDiff && pendingDiff.path !== path) closeDiffPanel();
  try {
    const r = await api(`/api/repos/${encodeURIComponent(repo)}/file?path=${encodeURIComponent(path)}&session_id=${encodeURIComponent(chat.id)}`);
    const existingDraft = ideDrafts.get(draftKey(repo, r.path));
    const diskText = typeof r.content === "string" ? r.content : (r.lines || []).join("\n");

    ideState.repo = repo;
    ideState.path = r.path;
    ideState.savedContent = diskText;
    ideState.content = existingDraft ? existingDraft.content : diskText;
    ideState.lang = r.language || "text";
    ideState.diskPath = r.disk_path || r.path;
    ideState.justSavedFlash = false;

    const totalLines = Math.max(1, ideState.content.split("\n").length);
    ideState.selStart = startLine ? Math.max(1, Math.min(totalLines, startLine)) : null;
    ideState.selEnd = endLine ? Math.max(ideState.selStart || 1, Math.min(totalLines, endLine)) : ideState.selStart;

    $("#ide-actions").hidden = false;
    $("#ide-empty").hidden = true;
    $("#ide-editor-wrap").hidden = false;
    $("#ide-statusbar").hidden = false;

    lastGutterCount = -1;
    syncEditorBuffer(ideState.content, true);
    ensureIdeTab(repo, r.path, ideState.lang);
    renderIdeTree();
    updateCursorPosUI();

    const scroller = $("#ide-code-scroll");
    if (ideState.selStart) {
      const targetY = Math.max(0, 12 + (ideState.selStart - 1) * 20 - scroller.clientHeight * 0.35);
      scroller.scrollTo({ top: targetY, behavior: "smooth" });
    } else {
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
    }
  } catch (err) {
    toast("Could not load file: " + err.message);
  }
}

function syncIdeSelectionUI() {
  const pill = $("#ide-ctx-pill");
  const askSel = $("#ide-ask-sel"), expSel = $("#ide-explain-sel"), clrSel = $("#ide-clear-sel");
  const aiTarget = $("#ide-ai-target");
  if (!ideState.path) {
    pill.hidden = true;
    if (askSel) askSel.hidden = true;
    if (expSel) expSel.hidden = true;
    if (clrSel) clrSel.hidden = true;
    return;
  }
  const hasSel = ideState.selStart != null && ideState.selEnd != null;
  const rangeTxt = hasSel ? (ideState.selStart === ideState.selEnd ? `L${ideState.selStart}` : `L${ideState.selStart}-L${ideState.selEnd}`) : "";
  pill.hidden = false;
  pill.textContent = hasSel ? `${ideState.path}:${rangeTxt}` : ideState.path;
  pill.title = `Active context: ${pill.textContent}`;
  if (askSel) { askSel.hidden = !hasSel; if (hasSel) askSel.textContent = `Ask AI (${rangeTxt})`; }
  if (expSel) { expSel.hidden = !hasSel; if (hasSel) expSel.textContent = `Explain ${rangeTxt}`; }
  if (clrSel) clrSel.hidden = !hasSel;
  if (aiTarget) {
    if (aiEditScope === "multi") {
      aiTarget.textContent = `Target: Multi-File (${ideState.repo || "project"})`;
    } else {
      aiTarget.textContent = hasSel ? `Target: ${ideState.path} (${rangeTxt})` : `Target: ${ideState.path} (whole file)`;
    }
  }
  const revBtn = $("#ide-ai-revert-btn");
  if (revBtn) {
    revBtn.hidden = !aiOriginals.has(draftKey(ideState.repo, ideState.path));
  }
  const revAllBtn = $("#ide-ai-revert-all-btn");
  if (revAllBtn) {
    const multiBak = aiMultiOriginals.get(ideState.repo);
    revAllBtn.hidden = !(multiBak && multiBak.length);
    if (multiBak && multiBak.length) revAllBtn.textContent = `↺ Revert All (${multiBak.length})`;
  }
}

/* Editor textarea interactions: typing, Tab/Shift+Tab, auto-indent Enter, cursor & text selection */
const codeInput = $("#ide-code-input");

function updateCursorPosUI() {
  if (!ideState.path) return;
  const pos = codeInput.selectionStart || 0;
  const before = codeInput.value.slice(0, pos);
  const linesBefore = before.split("\n");
  const ln = linesBefore.length;
  const col = linesBefore[linesBefore.length - 1].length + 1;
  const selA = codeInput.selectionStart || 0, selB = codeInput.selectionEnd || 0;
  if (selB > selA) {
    const startLn = codeInput.value.slice(0, selA).split("\n").length;
    let endSlice = codeInput.value.slice(0, selB);
    if (endSlice.endsWith("\n") && selB > selA + 1) endSlice = endSlice.slice(0, -1);
    const endLn = Math.max(startLn, endSlice.split("\n").length);
    if (ideState.selStart !== startLn || ideState.selEnd !== endLn) {
      ideState.selStart = startLn;
      ideState.selEnd = endLn;
      renderGutterAndSelection();
      syncIdeSelectionUI();
    }
    $("#ide-pos").textContent = `Ln ${ln}, Col ${col} (${selB - selA} chars, L${startLn}-L${endLn})`;
  } else {
    $("#ide-pos").textContent = `Ln ${ln}, Col ${col}`;
  }
}

codeInput.addEventListener("input", () => {
  const wasDirty = isIdeDirty();
  syncEditorBuffer(codeInput.value, false);
  if (wasDirty !== isIdeDirty()) {
    renderIdeTree();
    renderIdeTabs();
  }
  updateCursorPosUI();
});

codeInput.addEventListener("scroll", () => {
  if (codeInput.scrollTop !== 0) codeInput.scrollTop = 0;
  if (codeInput.scrollLeft !== 0) codeInput.scrollLeft = 0;
});

["keyup", "mouseup", "click", "select"].forEach((ev) => {
  codeInput.addEventListener(ev, updateCursorPosUI);
});

codeInput.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    const unit = indentUnit(ideState.lang);
    const val = codeInput.value;
    const start = codeInput.selectionStart;
    const end = codeInput.selectionEnd;

    if (start !== end || e.shiftKey) {
      const lineStart = val.lastIndexOf("\n", start - 1) + 1;
      const actualEnd = end > start && val[end - 1] === "\n" ? end - 1 : end;
      const nextNl = val.indexOf("\n", actualEnd);
      const lineEnd = nextNl === -1 ? val.length : nextNl;
      const block = val.slice(lineStart, lineEnd);
      const lines = block.split("\n");
      const transformed = lines.map((l) => {
        if (e.shiftKey) {
          if (l.startsWith(unit)) return l.slice(unit.length);
          if (l.startsWith("\t")) return l.slice(1);
          const sp = l.match(/^ +/);
          return sp ? l.slice(Math.min(sp[0].length, unit.length)) : l;
        }
        return l.length ? unit + l : l;
      }).join("\n");
      codeInput.value = val.slice(0, lineStart) + transformed + val.slice(lineEnd);
      codeInput.selectionStart = lineStart;
      codeInput.selectionEnd = lineStart + transformed.length;
    } else {
      codeInput.value = val.slice(0, start) + unit + val.slice(end);
      codeInput.selectionStart = codeInput.selectionEnd = start + unit.length;
    }
    codeInput.dispatchEvent(new Event("input"));
    return;
  }

  if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    const val = codeInput.value;
    const start = codeInput.selectionStart;
    const end = codeInput.selectionEnd;
    const lineStart = val.lastIndexOf("\n", start - 1) + 1;
    const curLineBefore = val.slice(lineStart, start);
    const leading = (curLineBefore.match(/^[ \t]*/) || [""])[0];
    const trimmedBefore = curLineBefore.trimEnd();
    const extra = /[:{(\[]$/.test(trimmedBefore) ? indentUnit(ideState.lang) : "";
    const insert = "\n" + leading + extra;
    codeInput.value = val.slice(0, start) + insert + val.slice(end);
    codeInput.selectionStart = codeInput.selectionEnd = start + insert.length;
    codeInput.dispatchEvent(new Event("input"));
  }
});

/* Gutter line-number selection */
$("#ide-gutter").addEventListener("click", (e) => {
  const lnEl = e.target.closest(".ide-ln");
  if (!lnEl) return;
  const ln = +lnEl.dataset.ln;
  if (!ln) return;
  if (e.shiftKey && ideState.selStart != null) {
    const a = Math.min(ideState.selStart, ln), b = Math.max(ideState.selStart, ln);
    ideState.selStart = a; ideState.selEnd = b;
  } else if (ideState.selStart === ln && ideState.selEnd === ln) {
    ideState.selStart = ideState.selEnd = null;
  } else {
    ideState.selStart = ideState.selEnd = ln;
  }
  renderGutterAndSelection();
  syncIdeSelectionUI();
});

if ($("#ide-clear-sel")) $("#ide-clear-sel").addEventListener("click", () => {
  ideState.selStart = ideState.selEnd = null;
  if (codeInput.selectionStart !== codeInput.selectionEnd) {
    codeInput.selectionEnd = codeInput.selectionStart;
  }
  renderGutterAndSelection();
  syncIdeSelectionUI();
  updateCursorPosUI();
});

/* Save, Revert, Create, Delete, and Export ZIP */
async function saveIdeFile() {
  if (!ideState.repo || !ideState.path || ideState.saving) return;
  ideState.saving = true;
  updateIdeHeaderAndStatus();
  try {
    const r = await api(`/api/repos/${encodeURIComponent(ideState.repo)}/file`, {
      method: "PUT",
      body: JSON.stringify({ path: ideState.path, content: ideState.content }),
    });
    ideState.savedContent = ideState.content;
    ideState.diskPath = r.disk_path || ideState.diskPath;
    ideState.justSavedFlash = true;
    ideDrafts.delete(draftKey(ideState.repo, ideState.path));
    const entry = ideState.files.find((f) => f.path === ideState.path);
    if (entry) entry.lines = r.total_lines;
    else await loadIdeFiles(ideState.repo, false);
    renderIdeTree();
    renderIdeTabs();
    toast(`Saved ${ideState.path} & updated RAG index`, 2200);
    setTimeout(() => {
      ideState.justSavedFlash = false;
      updateIdeHeaderAndStatus();
    }, 2500);
  } catch (err) {
    toast("Save failed: " + err.message, 4500);
  } finally {
    ideState.saving = false;
    updateIdeHeaderAndStatus();
  }
}

if ($("#ide-save-btn")) $("#ide-save-btn").addEventListener("click", saveIdeFile);

if ($("#ide-revert-btn")) $("#ide-revert-btn").addEventListener("click", () => {
  if (!isIdeDirty()) return;
  if (!confirm(`Discard unsaved changes in ${ideState.path}?`)) return;
  ideDrafts.delete(draftKey(ideState.repo, ideState.path));
  syncEditorBuffer(ideState.savedContent, true);
  renderIdeTree();
  renderIdeTabs();
  toast("Reverted to saved file", 1800);
});

if ($("#ide-open-folder-btn")) {
  $("#ide-open-folder-btn").addEventListener("click", () => {
    if (window.parent && window.parent !== window) triggerFolderPicker();
    else openGitModal();
  });
}

$("#ide-new-file-btn").addEventListener("click", () => {
  const form = $("#ide-newfile-form");
  form.hidden = !form.hidden;
  if (!form.hidden) {
    const dirPrefix = ideState.path && ideState.path.includes("/") ? ideState.path.slice(0, ideState.path.lastIndexOf("/") + 1) : "";
    const inp = $("#ide-newfile-input");
    inp.value = dirPrefix;
    inp.focus();
    inp.setSelectionRange(dirPrefix.length, dirPrefix.length);
  }
});

$("#ide-newfile-cancel").addEventListener("click", () => {
  $("#ide-newfile-form").hidden = true;
});

$("#ide-newfile-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const repo = $("#repo").value;
  const rawPath = ($("#ide-newfile-input").value || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!repo || !rawPath) return;
  try {
    const r = await api(`/api/repos/${encodeURIComponent(repo)}/file`, {
      method: "PUT",
      body: JSON.stringify({ path: rawPath, content: "", create_only: true }),
    });
    $("#ide-newfile-form").hidden = true;
    $("#ide-newfile-input").value = "";
    await loadIdeFiles(repo, false);
    await openIdeFile(r.path);
    codeInput.focus();
    toast(`Created ${r.path}`, 2000);
  } catch (err) {
    toast(err.message, 4000);
  }
});

if ($("#ide-delete-file")) $("#ide-delete-file").addEventListener("click", async () => {
  if (!ideState.repo || !ideState.path) return;
  if (!confirm(`Delete "${ideState.path}" from disk and remove it from the index?`)) return;
  const victim = ideState.path;
  closeDiffPanel();
  try {
    await api(`/api/repos/${encodeURIComponent(ideState.repo)}/file?path=${encodeURIComponent(victim)}`, { method: "DELETE" });
    ideDrafts.delete(draftKey(ideState.repo, victim));
    aiOriginals.delete(draftKey(ideState.repo, victim));
    const rTabs = getRepoTabs(ideState.repo);
    const tIdx = rTabs.findIndex((t) => t.path === victim);
    if (tIdx !== -1) { rTabs.splice(tIdx, 1); saveIdeTabs(); }
    ideState.path = "";
    await loadIdeFiles(ideState.repo, true);
    toast(`Deleted ${victim}`, 2200);
  } catch (err) {
    toast("Delete failed: " + err.message, 4000);
  }
});

$("#ide-export-btn").addEventListener("click", () => {
  const repo = $("#repo").value;
  if (!repo) { toast("Select a project first."); return; }
  if (isIdeDirty() && !confirm("You have unsaved changes in the open file. Export saved files anyway? (Cancel to press Ctrl+S first)")) {
    return;
  }
  const a = document.createElement("a");
  a.href = `/api/repos/${encodeURIComponent(repo)}/download`;
  a.download = `${repo}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
});

/* IDE Quick Chat Actions */
if ($("#ide-ask-sel")) $("#ide-ask-sel").addEventListener("click", () => {
  if (!ideState.path || ideState.selStart == null) return;
  const r = `L${ideState.selStart}-L${ideState.selEnd}`;
  qBox.value = `In ${ideState.path} ${r}: `;
  syncComposer();
  qBox.focus();
});

if ($("#ide-explain-sel")) $("#ide-explain-sel").addEventListener("click", () => {
  if (!ideState.path || ideState.selStart == null) return;
  send(`Explain ${ideState.path} lines ${ideState.selStart}-${ideState.selEnd}`);
});

if ($("#ide-explain-file")) $("#ide-explain-file").addEventListener("click", () => {
  if (!ideState.path) return;
  send(`Explain how ${ideState.path} works and its main functions`);
});

if ($("#ide-better-scope-btn")) $("#ide-better-scope-btn").addEventListener("click", () => {
  if ($("#app").classList.contains("ide-ai-hidden")) {
    $("#ide-ai-toggle").click();
  }
  if (ideState.path) {
    send(`Suggest better scope, missing features, and architectural improvements for ${ideState.path} and this project`);
  } else {
    send("Suggest better scope, high-impact features, and architectural upgrades for this project");
  }
});

if ($("#ide-copy-file")) $("#ide-copy-file").addEventListener("click", async () => {
  const lines = ideState.content.split("\n");
  if (!lines.length) return;
  const slice = ideState.selStart != null ? lines.slice(ideState.selStart - 1, ideState.selEnd) : lines;
  await navigator.clipboard.writeText(slice.join("\n")).catch(() => {});
  toast(ideState.selStart != null ? `Copied lines ${ideState.selStart}-${ideState.selEnd}` : "Copied file to clipboard", 1500);
});

/* Word Wrap toggle (Alt+Z) */
(function initWordWrap() {
  const KEY = "xyrus.ide_wrap";
  const btn = $("#ide-wrap-btn");
  const wrapEl = $("#ide-editor-wrap");
  if (!btn || !wrapEl) return;
  const apply = (on) => {
    wrapEl.classList.toggle("wrap-on", on);
    codeInput.setAttribute("wrap", on ? "soft" : "off");
    btn.classList.toggle("active", on);
    localStorage.setItem(KEY, on ? "1" : "0");
  };
  apply(localStorage.getItem(KEY) === "1");
  btn.addEventListener("click", () => apply(!wrapEl.classList.contains("wrap-on")));
  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "z" && $("#app").classList.contains("ide-mode")) {
      e.preventDefault();
      apply(!wrapEl.classList.contains("wrap-on"));
    }
  });
})();

if ($("#ide-run-btn")) {
  $("#ide-run-btn").addEventListener("click", () => {
    const file = ideState.path || "";
    const repo = ideState.repo || $("#repo").value || "";
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "xyrus-run-code", file, repo }, "*");
      toast(`▶ Running ${file || repo} in VS Code Terminal…`, 2200);
    } else {
      toast("Open Xyrus inside VS Code to run code in the VS Code Terminal.", 3000);
    }
  });
}

/* ===================================================== AI Source Code Editing Tool & Unified Diff */
function toggleAiEditBar(forceOpen = null) {
  if (!ideState.path) {
    toast("Open a file first to use the AI Code Editor.");
    return;
  }
  const bar = $("#ide-ai-bar");
  const open = forceOpen !== null ? forceOpen : bar.hidden;
  bar.hidden = !open;
  if ($("#ide-ai-tool-btn")) $("#ide-ai-tool-btn").classList.toggle("open", open);
  syncIdeSelectionUI();
  if (open) setTimeout(() => $("#ide-ai-input").focus(), 30);
}

$("#ide-scope-switch").addEventListener("click", (e) => {
  const b = e.target.closest(".ai-scope-tab");
  if (!b) return;
  aiEditScope = b.dataset.scope === "multi" ? "multi" : "file";
  document.querySelectorAll("#ide-scope-switch .ai-scope-tab").forEach((t) => t.classList.toggle("active", t.dataset.scope === aiEditScope));
  syncIdeSelectionUI();
});

$("#ide-run-tests-btn").addEventListener("click", async () => {
  const repo = $("#repo").value;
  if (!repo) return;
  const btn = $("#ide-run-tests-btn");
  btn.disabled = true;
  btn.textContent = "Testing…";
  try {
    const r = await api(`/api/repos/${encodeURIComponent(repo)}/run-tests`, { method: "POST" });
    toast(r.ok ? `✓ Tests passed (${r.command})` : `✗ Tests failed (${r.command})`, 3500);
    if (r.output) {
      ensureSaved(chat);
      chat.messages.push({
        role: "assistant",
        hideSources: true,
        content: `### Test Run (\`${r.command}\`) — ${r.ok ? "**PASSED**" : "**FAILED**"}\n\n\`\`\`text\n${r.output.slice(0, 2500)}\n\`\`\``,
      });
      saveChats();
      renderThread();
      scrollDown(false, true);
    }
  } catch (err) {
    toast("Test run failed: " + err.message, 4000);
  } finally {
    btn.disabled = false;
    btn.textContent = "Run Tests";
  }
});

if ($("#ide-ai-tool-btn")) $("#ide-ai-tool-btn").addEventListener("click", () => toggleAiEditBar());
$("#ide-ai-close").addEventListener("click", () => toggleAiEditBar(false));

if ($("#ide-better-code-btn")) $("#ide-better-code-btn").addEventListener("click", () => {
  toggleAiEditBar(true);
  runAiEdit("better_code", $("#ide-ai-input").value.trim());
});

$("#ide-ai-presets").addEventListener("click", (e) => {
  const p = e.target.closest(".ai-preset");
  if (!p) return;
  runAiEdit(p.dataset.action, $("#ide-ai-input").value.trim());
});

$("#ide-ai-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const instr = $("#ide-ai-input").value.trim();
  if (!instr) {
    runAiEdit("better_code", "");
  } else {
    runAiEdit("custom", instr);
  }
});

$("#ide-ai-cancel").addEventListener("click", () => {
  if (aiEditCtrl) aiEditCtrl.abort();
});

async function runAiEdit(action = "better_code", instruction = "") {
  if (!ideState.repo || !ideState.path) return;
  if (aiEditCtrl) aiEditCtrl.abort();
  aiEditCtrl = new AbortController();

  const statusRow = $("#ide-ai-status");
  const runBtn = $("#ide-ai-run");
  statusRow.hidden = false;
  runBtn.disabled = true;
  const isMulti = aiEditScope === "multi" && !(ideState.selStart != null && ideState.selEnd != null);
  const hasSel = !isMulti && ideState.selStart != null && ideState.selEnd != null;
  const scopeLabel = isMulti ? `multiple files in ${ideState.repo}` : (hasSel ? `${ideState.path} (L${ideState.selStart}-L${ideState.selEnd})` : ideState.path);
  $("#ide-ai-status-txt").textContent = `AI is crafting & syntax-checking code for ${scopeLabel}…`;

  const snapshotRepo = ideState.repo;
  const snapshotPath = ideState.path;
  const snapshotContent = ideState.content;

  try {
    if (isMulti) {
      const res = await fetch(`/api/repos/${encodeURIComponent(snapshotRepo)}/edit-multi`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: aiEditCtrl.signal,
        body: JSON.stringify({
          instruction: instruction || action,
          action,
          active_file: snapshotPath || null,
          max_files: 3,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || res.statusText);
      if (!data.edits || !data.edits.length) {
        toast("No multi-file changes were needed.", 3000);
      } else {
        showMultiDiffPreview(snapshotRepo, data.edits);
      }
    } else {
      const res = await fetch(`/api/repos/${encodeURIComponent(snapshotRepo)}/edit-ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: aiEditCtrl.signal,
        body: JSON.stringify({
          path: snapshotPath,
          content: snapshotContent,
          instruction: instruction || null,
          action,
          start_line: hasSel ? ideState.selStart : null,
          end_line: hasSel ? ideState.selEnd : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || res.statusText);

      if (ideState.repo !== snapshotRepo || ideState.path !== snapshotPath) {
        await openIdeFile(snapshotPath);
      }
      showDiffPreview(snapshotRepo, snapshotPath, snapshotContent, data.new_content, data.summary || "Proposed AI improvements:", {
        verified: data.verified,
        verifyMsg: data.verify_msg,
        repairAttempts: data.repair_attempts,
      });
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      toast("AI Edit: " + err.message, 4500);
    }
  } finally {
    aiEditCtrl = null;
    statusRow.hidden = true;
    runBtn.disabled = false;
  }
}

/* Clean LCS Line Diff Builder with context collapsing */
function computeLineDiff(oldText, newText) {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  // Trim common prefix & suffix fast so even 2,000-line files diff instantaneously!
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ type: "ctx", line: a[i], oldLn: i + 1, newLn: i + 1 });

  if (midA.length * midB.length <= 220_000) {
    const m = midA.length, n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: "ctx", line: midA[i], oldLn: start + i + 1, newLn: start + j + 1 });
        i++; j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: "del", line: midA[i], oldLn: start + i + 1, newLn: null });
        i++;
      } else {
        ops.push({ type: "add", line: midB[j], oldLn: null, newLn: start + j + 1 });
        j++;
      }
    }
    while (i < m) { ops.push({ type: "del", line: midA[i], oldLn: start + i + 1, newLn: null }); i++; }
    while (j < n) { ops.push({ type: "add", line: midB[j], oldLn: null, newLn: start + j + 1 }); j++; }
  } else {
    midA.forEach((l, i) => ops.push({ type: "del", line: l, oldLn: start + i + 1, newLn: null }));
    midB.forEach((l, j) => ops.push({ type: "add", line: l, oldLn: null, newLn: start + j + 1 }));
  }

  const tailLen = a.length - 1 - endA;
  for (let k = 0; k < tailLen; k++) {
    ops.push({ type: "ctx", line: a[endA + 1 + k], oldLn: endA + 2 + k, newLn: endB + 2 + k });
  }
  return ops;
}

function renderSingleDiffBody(path, oldContent, newContent, summaryMd, verifyInfo = null, isMulti = false) {
  const ops = computeLineDiff(oldContent.replace(/\r\n/g, "\n"), newContent.replace(/\r\n/g, "\n"));
  const added = ops.filter((o) => o.type === "add").length;
  const removed = ops.filter((o) => o.type === "del").length;

  $("#ide-diff-stats").innerHTML = `<span class="add">+${added}</span><span class="del">-${removed}</span>`;
  const vBadge = $("#ide-diff-verify");
  if (verifyInfo && typeof verifyInfo.verified === "boolean") {
    vBadge.hidden = false;
    vBadge.className = "verify-pill " + (verifyInfo.verified ? "ok" : "warn");
    const rep = verifyInfo.repairAttempts > 0 ? ` (auto-repaired)` : "";
    vBadge.textContent = (verifyInfo.verified ? "✓ " : "⚠ ") + (verifyInfo.verifyMsg || (verifyInfo.verified ? "Syntax verified" : "Check syntax")) + rep;
  } else {
    vBadge.hidden = true;
  }
  $("#ide-diff-summary").innerHTML = renderMarkdown(summaryMd || "");

  let html = "";
  let firstChangeInserted = false;
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.type !== "ctx" && !firstChangeInserted) {
      firstChangeInserted = true;
      const saveLbl = isMulti ? "&#10003; Allow &amp; Save All" : "&#10003; Allow &amp; Save";
      const applyBtnHtml = isMulti ? "" : `<button type="button" class="ide-btn" data-diff-act="apply">Apply to Editor</button>`;
      html += `<div class="diff-inline-bar" id="diff-first-hunk">
        <span class="diff-inline-lbl">Proposed change on L${o.oldLn || o.newLn} (+${added} / -${removed})</span>
        <button type="button" class="ide-btn accent" data-diff-act="save">${saveLbl}</button>
        ${applyBtnHtml}
        <button type="button" class="ide-btn danger" data-diff-act="decline">&#10005; Decline</button>
      </div>`;
    }
    const ln = o.type === "del" ? o.oldLn : o.newLn;
    const sign = o.type === "add" ? "+" : (o.type === "del" ? "-" : " ");
    html += `<div class="diff-row ${o.type}"><span class="d-ln">${ln ?? ""}</span><span class="d-sign">${sign}</span><span class="d-txt">${highlightLine(o.line)}</span></div>`;
  }

  $("#ide-diff-body").innerHTML = html;
  $("#ide-code-scroll").hidden = true;
  $("#ide-diff-panel").hidden = false;

  const firstHunk = $("#diff-first-hunk");
  if (firstHunk) {
    requestAnimationFrame(() => firstHunk.scrollIntoView({ block: "center", behavior: "smooth" }));
  }
}

function showDiffPreview(repo, path, oldContent, newContent, summaryMd, verifyInfo = null) {
  if (oldContent.replace(/\r\n/g, "\n") === newContent.replace(/\r\n/g, "\n")) {
    toast("The code already matches the suggested version (no diff).", 3000);
    return;
  }
  pendingDiff = { mode: "single", repo, path, oldContent, newContent, verifyInfo };
  $("#ide-diff-files").hidden = true;
  $("#ide-diff-apply").hidden = false;
  $("#ide-diff-apply-save").innerHTML = "&#10003; Allow &amp; Save";
  $("#ide-diff-heading").textContent = `Permission to update ${path}?`;
  renderSingleDiffBody(path, oldContent, newContent, summaryMd, verifyInfo, false);
  renderIdeTree();
}

function renderMultiDiffView() {
  if (!pendingDiff || pendingDiff.mode !== "multi") return;
  const edits = pendingDiff.edits;
  const active = edits[pendingDiff.activeIdx] || edits[0];
  const checkedCount = edits.filter((e) => e.checked).length;

  $("#ide-diff-heading").textContent = `Multi-File Update (${edits.length} files)`;
  $("#ide-diff-apply").hidden = true;
  $("#ide-diff-apply-save").innerHTML = `&#10003; Allow &amp; Save Selected (${checkedCount})`;
  $("#ide-diff-apply-save").disabled = checkedCount === 0;

  const filesBar = $("#ide-diff-files");
  filesBar.hidden = false;
  filesBar.innerHTML = edits.map((ed, idx) => `
    <div class="diff-file-tab ${idx === pendingDiff.activeIdx ? "active" : ""}" data-midx="${idx}">
      <input type="checkbox" ${ed.checked ? "checked" : ""} data-mchk="${idx}" title="Include this file">
      <span>${esc(ed.path)}</span>
      <span style="color:${ed.verified ? "#4ade80" : "#fbbf24"}">${ed.verified ? "✓" : "⚠"}</span>
    </div>`).join("");

  renderSingleDiffBody(
    active.path,
    active.old_content,
    active.new_content,
    active.summary,
    { verified: active.verified, verifyMsg: active.verify_msg, repairAttempts: active.repair_attempts },
    true,
  );
}

function showMultiDiffPreview(repo, edits) {
  pendingDiff = {
    mode: "multi",
    repo,
    activeIdx: 0,
    edits: edits.map((e) => ({ ...e, checked: true })),
  };
  renderMultiDiffView();
  renderIdeTree();
}

$("#ide-diff-files").addEventListener("click", (e) => {
  if (!pendingDiff || pendingDiff.mode !== "multi") return;
  const chk = e.target.closest("[data-mchk]");
  if (chk) {
    const idx = +chk.dataset.mchk;
    pendingDiff.edits[idx].checked = chk.checked;
    const cnt = pendingDiff.edits.filter((x) => x.checked).length;
    $("#ide-diff-apply-save").innerHTML = `&#10003; Allow &amp; Save Selected (${cnt})`;
    $("#ide-diff-apply-save").disabled = cnt === 0;
    return;
  }
  const tab = e.target.closest(".diff-file-tab");
  if (tab) {
    pendingDiff.activeIdx = +tab.dataset.midx;
    renderMultiDiffView();
  }
});

function closeDiffPanel() {
  pendingDiff = null;
  $("#ide-diff-panel").hidden = true;
  $("#ide-diff-files").hidden = true;
  $("#ide-diff-apply").hidden = false;
  $("#ide-diff-apply-save").disabled = false;
  $("#ide-diff-body").innerHTML = "";
  $("#ide-code-scroll").hidden = false;
  renderIdeTree();
}

$("#ide-diff-discard").addEventListener("click", () => {
  if (pendingDiff) {
    markMatchingChatCards(pendingDiff.repo, pendingDiff.mode === "multi" ? "*" : pendingDiff.path, "declined");
  }
  closeDiffPanel();
});

$("#ide-diff-body").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-diff-act]");
  if (!btn) return;
  const act = btn.dataset.diffAct;
  if (act === "save") $("#ide-diff-apply-save").click();
  else if (act === "apply") $("#ide-diff-apply").click();
  else if (act === "decline") $("#ide-diff-discard").click();
});

$("#ide-diff-apply").addEventListener("click", () => {
  if (!pendingDiff) return;
  const pRepo = pendingDiff.repo, pPath = pendingDiff.path;
  const key = draftKey(pRepo, pPath);
  if (!aiOriginals.has(key)) {
    aiOriginals.set(key, { content: pendingDiff.oldContent, wasSaved: false });
  }
  syncEditorBuffer(pendingDiff.newContent, true);
  renderIdeTree();
  closeDiffPanel();
  markMatchingChatCards(pRepo, pPath, "applied");
  syncIdeSelectionUI();
  toast("Applied to editor — press Ctrl+S to save, or Revert to Original in AI Edit", 2800);
});

$("#ide-diff-apply-save").addEventListener("click", async () => {
  if (!pendingDiff) return;
  if (pendingDiff.mode === "multi") {
    const chosen = pendingDiff.edits.filter((e) => e.checked);
    if (!chosen.length) return;
    const repo = pendingDiff.repo;
    try {
      await api(`/api/repos/${encodeURIComponent(repo)}/files/batch-save`, {
        method: "POST",
        body: JSON.stringify({ files: chosen.map((e) => ({ path: e.path, content: e.new_content })) }),
      });
      aiMultiOriginals.set(repo, chosen.map((e) => ({ path: e.path, content: e.old_content })));
      chosen.forEach((e) => ideDrafts.delete(draftKey(repo, e.path)));
      closeDiffPanel();
      markMatchingChatCards(repo, "*", "saved");
      if (ideState.path && chosen.some((e) => e.path === ideState.path)) {
        await openIdeFile(ideState.path);
      }
      await loadIdeFiles(repo, false);
      syncIdeSelectionUI();
      toast(`Saved & re-indexed ${chosen.length} files (Revert All available in AI Edit)`, 3000);
    } catch (err) {
      toast("Batch save failed: " + err.message, 4500);
    }
    return;
  }
  const pRepo = pendingDiff.repo, pPath = pendingDiff.path, pNew = pendingDiff.newContent, pIsNew = Boolean(pendingDiff.isNewFile);
  const key = draftKey(pRepo, pPath);
  if (!aiOriginals.has(key)) {
    aiOriginals.set(key, { content: pendingDiff.oldContent, wasSaved: true });
  } else {
    aiOriginals.get(key).wasSaved = true;
  }
  if (pIsNew || ideState.repo !== pRepo || ideState.path !== pPath) {
    closeDiffPanel();
    try {
      await api(`/api/repos/${encodeURIComponent(pRepo)}/file`, {
        method: "PUT",
        body: JSON.stringify({ path: pPath, content: pNew }),
      });
      ideDrafts.delete(key);
      await loadIdeFiles(pRepo, false);
      await openIdeFile(pPath);
      markMatchingChatCards(pRepo, pPath, "saved");
      syncIdeSelectionUI();
      toast(`Saved & indexed ${pPath}`, 2200);
    } catch (err) {
      toast("Save failed: " + err.message, 4000);
    }
    return;
  }
  syncEditorBuffer(pNew, true);
  closeDiffPanel();
  await saveIdeFile();
  markMatchingChatCards(pRepo, pPath, "saved");
  syncIdeSelectionUI();
});

$("#ide-ai-revert-all-btn").addEventListener("click", async () => {
  const repo = ideState.repo || $("#repo").value;
  const bak = aiMultiOriginals.get(repo);
  if (!repo || !bak || !bak.length) return;
  try {
    await api(`/api/repos/${encodeURIComponent(repo)}/files/batch-save`, {
      method: "POST",
      body: JSON.stringify({ files: bak }),
    });
    aiMultiOriginals.delete(repo);
    bak.forEach((f) => ideDrafts.delete(draftKey(repo, f.path)));
    if (ideState.path && bak.some((f) => f.path === ideState.path)) {
      await openIdeFile(ideState.path);
    }
    await loadIdeFiles(repo, false);
    syncIdeSelectionUI();
    toast(`Reverted all ${bak.length} files to original`, 2500);
  } catch (err) {
    toast("Revert All failed: " + err.message, 4000);
  }
});

$("#ide-ai-revert-btn").addEventListener("click", async () => {
  if (!ideState.repo || !ideState.path) return;
  const key = draftKey(ideState.repo, ideState.path);
  const orig = aiOriginals.get(key);
  if (!orig) return;
  syncEditorBuffer(orig.content, true);
  aiOriginals.delete(key);
  if (orig.wasSaved) {
    await saveIdeFile();
    toast(`Reverted ${ideState.path} to original & saved`, 2400);
  } else {
    renderIdeTree();
    toast(`Reverted ${ideState.path} to original`, 2200);
  }
  syncIdeSelectionUI();
});

function detectTargetFileForSnippet(codeSnippet, prevHeadingText, files) {
  if (!Array.isArray(files) || !files.length) return "";
  const firstTwo = String(codeSnippet || "").split("\n").slice(0, 2).join("\n");
  const haystack = `${firstTwo}\n${prevHeadingText || ""}`.replace(/\\/g, "/").toLowerCase();
  // 1. Exact full-path match (longest first)
  const byLen = [...files].sort((a, b) => b.path.length - a.path.length);
  for (const f of byLen) {
    if (haystack.includes(f.path.toLowerCase())) return f.path;
  }
  // 2. Suffix / partial path match (e.g. "models/user.js" -> "backend/src/models/User.js", "auth.js" -> "backend/src/routes/auth.js")
  const pathTokens = haystack.match(/[a-z0-9_.\-/]+\.[a-z0-9]{1,8}/g) || [];
  for (const tok of pathTokens) {
    const clean = tok.replace(/^\.?\//, "");
    const match = byLen.find((f) => {
      const p = f.path.toLowerCase();
      return p === clean || p.endsWith("/" + clean);
    });
    if (match) return match.path;
  }
  return "";
}

async function previewChatCodeInIde(codeSnippet, msg, prevHeadingText = "") {
  const repo = $("#repo").value;
  if (!repo) return;
  if (!$("#app").classList.contains("ide-mode")) setUiMode("ide", true, true);
  if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);

  // Detect the exact file targeted by this code block first!
  let targetPath = detectTargetFileForSnippet(codeSnippet, prevHeadingText, ideState.files);
  if (!targetPath && ideState.repo === repo && ideState.path) targetPath = ideState.path;
  if (!targetPath && msg && Array.isArray(msg.citations) && msg.citations.length) targetPath = msg.citations[0].path;

  if (targetPath && ideState.path !== targetPath) {
    await openIdeFile(targetPath);
  }
  if (!ideState.path) {
    toast("Open or create a target file in the Explorer first, then click Use in Studio.");
    return;
  }
  let candidateContent = codeSnippet;
  let verifyInfo = null;
  if (ideState.selStart != null && ideState.selEnd != null && targetPath === ideState.path) {
    const lines = ideState.content.split("\n");
    const merged = [...lines.slice(0, ideState.selStart - 1), ...codeSnippet.split("\n"), ...lines.slice(ideState.selEnd)];
    candidateContent = merged.join("\n");
  } else {
    try {
      const sp = await api(`/api/repos/${encodeURIComponent(repo)}/splice-snippet`, {
        method: "POST",
        body: JSON.stringify({ path: ideState.path, content: ideState.content, snippet: codeSnippet }),
      });
      candidateContent = sp.new_content;
      verifyInfo = { verified: sp.verified, verifyMsg: sp.verify_msg, repairAttempts: 0 };
    } catch (_) {
      if (ideState.content.endsWith("\n") && !candidateContent.endsWith("\n")) candidateContent += "\n";
    }
  }
  showDiffPreview(
    repo,
    ideState.path,
    ideState.content,
    candidateContent,
    `Previewing update for **${ideState.path}**:`,
    verifyInfo
  );
}

async function jumpToIdeFile(path, startLine = null, endLine = null) {
  if (!$("#app").classList.contains("ide-mode")) setUiMode("ide", true, true);
  else showView("chat");
  const repo = $("#repo").value;
  if (ideState.repo !== repo || !ideState.files.length) await loadIdeFiles(repo, false);
  await openIdeFile(path, startLine, endLine);
}

/* Global IDE keyboard shortcuts: Ctrl+S (Save) and Ctrl+K (AI Edit Tool) */
document.addEventListener("keydown", (e) => {
  if (!$("#app").classList.contains("ide-mode")) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (ideState.path) saveIdeFile();
  } else if (mod && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    toggleAiEditBar(true);
  }
});

window.addEventListener("beforeunload", (e) => {
  if (isIdeDirty() || ideDrafts.size > 0) {
    e.preventDefault();
    e.returnValue = "";
  }
});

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

/* ------------------------------------------- Studio Bottom System Monitor */
(function initSysMonitor() {
  const toggleBtn = $("#ide-sys-toggle");
  const closeBtn = $("#ide-sys-close");
  const pauseBtn = $("#sys-pause-btn");
  const resetBtn = $("#sys-reset-btn");
  const panel = $("#ide-syspanel");
  if (!toggleBtn || !panel) return;
  let timer = null;
  let ecgRaf = 0;
  let paused = false;
  const CIRC = 113.1;
  const hist = { cpu: [], ram: [], gpu: [] };
  const liveVal = { cpu: 0, ram: 0, gpu: 0 };
  const displayVal = { cpu: 0, ram: 0, gpu: 0 };
  const phase = { cpu: 0, ram: 0.33, gpu: 0.66 };

  // Classic P-Q-R-S-T ECG heartbeat wave scaled strictly by real-time load %
  function ecgSample(t, pct) {
    const p = Math.max(0, Math.min(1, pct / 100));
    const amp = p < 0.03 ? 0.6 : (1.5 + Math.pow(p, 0.85) * 16.5);
    const baseline = 21 - p * 4; // baseline rises slightly under heavy load
    let y = 0;
    if (t > 0.10 && t < 0.18) y = 0.18 * Math.sin(((t - 0.10) / 0.08) * Math.PI); // P wave
    else if (t >= 0.22 && t < 0.25) y = -0.25 * ((t - 0.22) / 0.03); // Q dip
    else if (t >= 0.25 && t < 0.29) y = -0.25 + 1.25 * ((t - 0.25) / 0.04); // R peak up
    else if (t >= 0.29 && t < 0.33) y = 1.0 - 1.35 * ((t - 0.29) / 0.04); // S sharp down
    else if (t >= 0.33 && t < 0.37) y = -0.35 + 0.35 * ((t - 0.33) / 0.04); // S return
    else if (t >= 0.44 && t < 0.56) y = 0.26 * Math.sin(((t - 0.44) / 0.12) * Math.PI); // T wave
    return Math.max(2, Math.min(25, baseline - y * amp));
  }

  let lastEcgTs = 0;
  function tickEcg(ts) {
    if (panel.hidden || !$("#app").classList.contains("ide-mode")) {
      ecgRaf = 0;
      return;
    }
    if (!paused && ts - lastEcgTs >= 30) {
      const dt = Math.min(0.1, (ts - (lastEcgTs || ts)) / 1000);
      lastEcgTs = ts;
      for (const key of ["cpu", "ram", "gpu"]) {
        // Smoothly interpolate toward live percentage so surges animate organically
        displayVal[key] += (liveVal[key] - displayVal[key]) * 0.14;
        const v = displayVal[key];
        const p = v / 100;
        const speed = 0.18 + Math.pow(p, 1.1) * 1.45; // 0% = very slow, 50% = steady, 100% = rapid!
        const cycles = 1.0 + p * 1.4;                 // more beats visible across the card at high load
        phase[key] = (phase[key] + dt * speed) % 1;
        const spark = $(`#sys-${key}-spark`);
        if (spark) {
          const pts = [];
          const N = 56;
          for (let i = 0; i <= N; i++) {
            const x = (i / N) * 120;
            const u = ((i / N) * cycles - phase[key] + 8) % 1;
            pts.push(`${x.toFixed(1)},${ecgSample(u, v).toFixed(1)}`);
          }
          spark.setAttribute("points", pts.join(" "));
        }
      }
    }
    ecgRaf = requestAnimationFrame(tickEcg);
  }

  function updateMetric(key, pct, subText) {
    const val = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    liveVal[key] = pct == null ? 0 : val;
    const arr = hist[key];
    arr.push(val);
    if (arr.length > 28) arr.shift();
    const peak = Math.max(...arr);
    const avg = Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
    const tier = val >= 85 ? " high" : val >= 65 ? " mid" : "";

    $(`#sys-${key}-val`).textContent = pct == null ? "N/A" : `${val}%`;
    const ring = $(`#sys-${key}-ring`);
    if (ring) {
      ring.setAttribute("stroke-dashoffset", String(CIRC * (1 - val / 100)));
      ring.setAttribute("class", "ring-fg" + tier);
    }
    $(`#sys-${key}-sub`).textContent = subText;
    $(`#sys-${key}-meta`).textContent = pct == null ? "—" : `Peak ${peak}% · Avg ${avg}%`;

    const spark = $(`#sys-${key}-spark`);
    if (spark) spark.setAttribute("class", "spark-line" + tier);
  }

  async function pollOnce() {
    if (paused || panel.hidden || !$("#app").classList.contains("ide-mode")) return;
    try {
      const d = await api("/api/system");
      const cpu = d.cpu || {}, ram = d.ram || {}, gpu = d.gpu || {};
      updateMetric("cpu", cpu.percent, `${cpu.cores || 1} logical cores`);
      updateMetric("ram", ram.percent, `${ram.used_gb ?? 0} / ${ram.total_gb ?? 0} GB`);
      if (gpu.available) {
        updateMetric("gpu", gpu.percent, `${gpu.name}${gpu.temp_c != null ? ` · ${gpu.temp_c}°C` : ""}`);
      } else {
        updateMetric("gpu", null, gpu.name || "No dedicated GPU");
      }
      const loaded = d.ollama_loaded || [];
      $("#sys-ollama-pill").textContent = loaded.length ? `Loaded: ${loaded.join(", ")}` : "Ollama idle";
    } catch (_) { /* ignore transient errors */ }
  }

  function setOpen(open) {
    panel.hidden = !open;
    toggleBtn.classList.toggle("active", open);
    clearInterval(timer);
    timer = null;
    if (ecgRaf) { cancelAnimationFrame(ecgRaf); ecgRaf = 0; }
    if (open) {
      pollOnce();
      timer = setInterval(pollOnce, 2000);
      ecgRaf = requestAnimationFrame(tickEcg);
    }
  }

  toggleBtn.addEventListener("click", () => setOpen(panel.hidden));
  if (closeBtn) closeBtn.addEventListener("click", () => setOpen(false));
  if (pauseBtn) {
    pauseBtn.addEventListener("click", () => {
      paused = !paused;
      pauseBtn.textContent = paused ? "Resume" : "Pause";
      $("#sys-live-dot").classList.toggle("paused", paused);
      if (!paused) pollOnce();
    });
  }
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      hist.cpu = []; hist.ram = []; hist.gpu = [];
      pollOnce();
    });
  }
  panel.addEventListener("click", (e) => {
    const card = e.target.closest(".sys-card.interactive");
    if (!card) return;
    card.classList.toggle("pinned");
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j" && $("#app").classList.contains("ide-mode")) {
      e.preventDefault();
      setOpen(panel.hidden);
    }
  });
})();

/* ----------------------------------------------------- Dark / Light theme */
const THEME_KEY = "xyrus.theme";
const SUN_ICON = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
const MOON_ICON = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

function applyTheme(theme) {
  const t = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = t;
  localStorage.setItem(THEME_KEY, t);
  const btn = $("#theme-btn");
  if (btn) {
    btn.innerHTML = t === "light" ? MOON_ICON : SUN_ICON;
    btn.title = t === "light" ? "Switch to Dark mode" : "Switch to Light mode";
  }
}

$("#theme-btn").addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
});

/* ----------------------------------------- Ctrl+F Codebase Search Modal */
(function initCodebaseSearch() {
  const modal = $("#search-modal");
  const inp = $("#cs-input");
  const meta = $("#cs-meta");
  const resBox = $("#cs-results");
  const caseBtn = $("#cs-case");
  const regexBtn = $("#cs-regex");
  const closeBtn = $("#cs-close");
  const openBtn = $("#code-search-btn");
  if (!modal || !inp || !resBox) return;

  let caseSens = false;
  let useRegex = false;
  let timer = null;
  let activeIdx = -1;
  let flatHits = [];

  function openSearch() {
    const repo = $("#repo").value;
    if (!repo) { toast("Open or index a project first to search."); return; }
    modal.hidden = false;
    inp.focus();
    inp.select();
    if (inp.value.trim()) runSearch();
  }

  function closeSearch() {
    modal.hidden = true;
  }

  function highlightMatch(text, s, e) {
    if (s == null || e == null || e <= s || s < 0) return esc(text);
    return esc(text.slice(0, s)) + `<mark>${esc(text.slice(s, e))}</mark>` + esc(text.slice(e));
  }

  function setActive(idx) {
    const items = resBox.querySelectorAll(".cs-hit");
    if (!items.length) { activeIdx = -1; return; }
    activeIdx = ((idx % items.length) + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle("active", i === activeIdx));
    items[activeIdx].scrollIntoView({ block: "nearest" });
  }

  async function jumpHit(hit) {
    if (!hit) return;
    closeSearch();
    await jumpToIdeFile(hit.path, hit.line, hit.line);
  }

  async function runSearch() {
    const repo = $("#repo").value;
    const q = inp.value.trim();
    if (!repo || !q) {
      meta.textContent = "Type to search across all files in the current project.";
      resBox.innerHTML = "";
      flatHits = [];
      activeIdx = -1;
      return;
    }
    meta.textContent = "Searching…";
    try {
      const qs = new URLSearchParams({
        q,
        case_sensitive: caseSens ? "true" : "false",
        use_regex: useRegex ? "true" : "false",
        limit: "120",
      });
      const data = await api(`/api/repos/${encodeURIComponent(repo)}/search?${qs.toString()}`);
      flatHits = [];
      if (!data.results || !data.results.length) {
        meta.textContent = `No matches for "${q}" in ${repo}.`;
        resBox.innerHTML = "";
        activeIdx = -1;
        return;
      }
      meta.textContent = `${data.total_matches}${data.truncated ? "+" : ""} match${data.total_matches === 1 ? "" : "es"} in ${data.files_matched} file${data.files_matched === 1 ? "" : "s"}`;
      let html = "";
      for (const grp of data.results) {
        html += `<div class="cs-group"><div class="cs-file"><span class="f-dot ${dotClass(grp.language)}"></span><span>${esc(grp.path)}</span><span class="cs-cnt">${grp.matches.length}</span></div>`;
        for (const m of grp.matches) {
          const hitIdx = flatHits.length;
          flatHits.push({ path: grp.path, line: m.line });
          html += `<button type="button" class="cs-hit" data-hidx="${hitIdx}"><span class="cs-ln">L${m.line}</span><span class="cs-txt">${highlightMatch(m.text, m.match_start, m.match_end)}</span></button>`;
        }
        html += `</div>`;
      }
      resBox.innerHTML = html;
      setActive(0);
    } catch (err) {
      meta.textContent = err.message || "Search failed.";
      resBox.innerHTML = "";
      flatHits = [];
      activeIdx = -1;
    }
  }

  inp.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(runSearch, 140);
  });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(activeIdx + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(activeIdx - 1); }
    else if (e.key === "Enter" && activeIdx >= 0 && flatHits[activeIdx]) {
      e.preventDefault();
      jumpHit(flatHits[activeIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeSearch();
    }
  });
  caseBtn.addEventListener("click", () => { caseSens = !caseSens; caseBtn.classList.toggle("active", caseSens); runSearch(); inp.focus(); });
  regexBtn.addEventListener("click", () => { useRegex = !useRegex; regexBtn.classList.toggle("active", useRegex); runSearch(); inp.focus(); });
  closeBtn.addEventListener("click", closeSearch);
  if (openBtn) openBtn.addEventListener("click", openSearch);
  modal.addEventListener("mousedown", (e) => { if (e.target === modal) closeSearch(); });
  resBox.addEventListener("click", (e) => {
    const btn = e.target.closest(".cs-hit");
    if (btn) jumpHit(flatHits[+btn.dataset.hidx]);
  });

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openSearch();
    } else if (e.key === "Escape" && !modal.hidden) {
      closeSearch();
    }
  });
})();

/* --------------------------------------------------------------- init */
applyTheme(localStorage.getItem(THEME_KEY) || "dark");
const _urlParams = new URLSearchParams(window.location.search);
const _urlRepo = _urlParams.get("repo") || "";
const _urlUi = _urlParams.get("ui") || "";
if (_urlRepo) localStorage.setItem(REPO_KEY, _urlRepo);
loadChats();
chat.repo = _urlRepo || localStorage.getItem(REPO_KEY) || "";
renderAll();
syncComposer();
const _inVsCodeInit = window.parent && window.parent !== window;
if (_urlUi === "ide" || localStorage.getItem(UI_MODE_KEY) === "ide" || (_inVsCodeInit && !localStorage.getItem(UI_MODE_KEY))) {
  setUiMode("ide");
}
refreshAll(_urlRepo || undefined).catch(() => toast("Could not reach the server."));
setInterval(() => refreshStatus().catch(() => {}), 20000);
window.addEventListener("message", async (e) => {
  if (e.data && e.data.type === "xyrus-repo-indexed" && e.data.repo) {
    const repoName = e.data.repo;
    localStorage.setItem(REPO_KEY, repoName);
    await refreshAll(repoName);
    $("#repo").value = repoName;
    $("#repo").dispatchEvent(new Event("change"));
    toast(`Switched to "${repoName}".`, 2200);
  }
});
