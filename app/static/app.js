const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const EXAMPLES = [
  "How does borrowing a book work and what limits apply?",
  "How are late fees calculated?",
  "How are passwords stored?",
  "Which endpoints require authentication?",
  "How is data saved to disk?",
  "What does the front end call when a user borrows a book?",
];

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || res.statusText);
  return data;
}

// ---------- tabs
document.querySelectorAll(".tab").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === b));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === b.dataset.tab));
    if (b.dataset.tab === "repos") loadRepos();
    if (b.dataset.tab === "dash") loadDashboard();
  })
);

// ---------- repos
async function refreshRepoSelect(selected) {
  const status = await api("/api/status");
  const sel = $("#repo");
  const current = selected || sel.value || "sample_repo";
  sel.innerHTML = status.repos.map((r) => `<option ${r === current ? "selected" : ""}>${esc(r)}</option>`).join("");
  if (!status.repos.length) {
    sel.innerHTML = "<option value=''>indexing sample...</option>";
    setTimeout(() => refreshRepoSelect(), 3000);
  }
  return status;
}

async function loadRepos() {
  const repos = await api("/api/repos");
  const langs = new Set();
  repos.forEach((r) => Object.keys(r.languages).forEach((l) => langs.add(l)));
  $("#f-lang").innerHTML = "<option value=''>Any</option>" + [...langs].sort().map((l) => `<option>${esc(l)}</option>`).join("");
  $("#repo-list").innerHTML = `<div class="card"><h3>Indexed repositories</h3><table>
    <tr><th>Name</th><th>Source</th><th class="num">Files</th><th class="num">Chunks</th><th class="num">Secrets redacted</th><th class="num">Injection flags</th><th>Languages</th><th></th></tr>
    ${repos.map((r) => `<tr><td>${esc(r.repo)}</td><td><code>${esc(r.source)}</code></td>
      <td class="num">${r.files_indexed}</td><td class="num">${r.chunks}</td>
      <td class="num">${r.secrets_redacted}</td><td class="num">${r.injection_flags}</td>
      <td>${Object.entries(r.languages).map(([k, v]) => `${esc(k)} ${v}`).join(", ")}</td>
      <td><button class="ghost" data-del="${esc(r.repo)}">Remove</button></td></tr>
      ${r.skipped.length ? `<tr><td></td><td colspan="7" class="hint">Skipped: ${r.skipped.slice(0, 8).map(esc).join("; ")}${r.skipped.length > 8 ? " ..." : ""}</td></tr>` : ""}`).join("")}
  </table></div>`;
  document.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm(`Remove the index for ${b.dataset.del}?`)) return;
      await api("/api/repos/" + encodeURIComponent(b.dataset.del), { method: "DELETE" });
      await refreshRepoSelect();
      loadRepos();
    })
  );
}

$("#import-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  $("#import-msg").innerHTML = `<p class="hint">Importing and indexing. This can take a minute for larger repositories...</p>`;
  try {
    const r = await api("/api/repos/import", { method: "POST", body: JSON.stringify({ source: $("#import-src").value, name: $("#import-name").value || null }) });
    $("#import-msg").innerHTML = `<p class="hint">Indexed <b>${esc(r.repo)}</b>: ${r.files_indexed} files, ${r.chunks} chunks, ${r.secrets_redacted} secrets redacted.</p>`;
    await refreshRepoSelect(r.repo);
    loadRepos();
  } catch (err) {
    $("#import-msg").innerHTML = `<p class="error">${esc(err.message)}</p>`;
  } finally {
    btn.disabled = false;
  }
});

// ---------- rendering
function renderMarkdown(text) {
  const lines = esc(text).split("\n");
  let html = "", inList = false;
  for (const raw of lines) {
    const line = raw.replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    if (/^\s*[-*] /.test(line)) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${line.replace(/^\s*[-*] /, "")}</li>`;
    } else {
      if (inList) { html += "</ul>"; inList = false; }
      if (line.trim()) html += `<p>${line}</p>`;
    }
  }
  return html + (inList ? "</ul>" : "");
}

function renderCitations(cites, openFirst = true) {
  return cites.map((c, i) => `
    <details class="cite" ${openFirst && i === 0 ? "open" : ""}>
      <summary>
        <span class="num">${c.rank}</span>
        <span class="path">${esc(c.path)}:${c.start_line}-${c.end_line}</span>
        <span class="sym">${esc(c.symbol)}</span>
        <span class="badge">${esc(c.symbol_type)}</span>
        <span class="badge">${esc(c.language)}</span>
        ${c.flags.map((f) => `<span class="badge flag">${esc(f.replace(/_/g, " "))}</span>`).join("")}
        <span class="score">score ${c.score}</span>
      </summary>
      <pre>${esc(c.content)}</pre>
    </details>`).join("");
}

function filters() {
  return { language: $("#f-lang").value || null, symbol_type: $("#f-type").value || null, path_glob: $("#f-path").value || null };
}

// ---------- ask
$("#examples").innerHTML = EXAMPLES.map((q) => `<button type="button">${esc(q)}</button>`).join("");
$("#examples").addEventListener("click", (e) => {
  if (e.target.tagName === "BUTTON") { $("#question").value = e.target.textContent; $("#ask-form").requestSubmit(); }
});
$("#question").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#ask-form").requestSubmit(); }
});

$("#ask-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#question").value.trim();
  if (!q) return;
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  $("#ask-out").innerHTML = `<div class="card hint">Retrieving relevant code...</div>`;
  const payload = { repo: $("#repo").value, question: q, mode: $("#mode").value, filters: filters() };
  try {
    const r = await api("/api/ask", { method: "POST", body: JSON.stringify(payload) });
    const warn = r.warnings.includes("possible_prompt_injection")
      ? `<div class="warning">One or more retrieved snippets contain text that looks like instructions to an AI (possible prompt injection). It was passed to the model as data only.</div>` : "";
    $("#ask-out").innerHTML = `
      <div class="card">${warn}
        <div class="answer">${renderMarkdown(r.answer)}</div>
        <div class="meta">
          <span>Generator: ${esc(r.generator)}</span><span>Retrieval: ${r.retrieval_ms} ms</span><span>Total: ${r.latency_ms} ms</span>
          <span>Helpful?</span>
          <button class="ghost" data-rate="1">Yes</button><button class="ghost" data-rate="-1">No</button>
          <span id="fb-msg"></span>
        </div>
      </div>
      <h3>Sources</h3>
      ${r.citations.length ? renderCitations(r.citations) : "<p class='hint'>No matching code. Try removing filters.</p>"}`;
    document.querySelectorAll("[data-rate]").forEach((b) =>
      b.addEventListener("click", async () => {
        document.querySelectorAll("[data-rate]").forEach((x) => x.classList.toggle("chosen", x === b));
        await api("/api/feedback", { method: "POST", body: JSON.stringify({
          repo: payload.repo, question: q, mode: payload.mode, rating: +b.dataset.rate, latency_ms: r.latency_ms,
          citations: r.citations.map((c) => `${c.path}:${c.start_line}-${c.end_line}`) }) });
        $("#fb-msg").textContent = "Thanks, recorded.";
      })
    );
  } catch (err) {
    $("#ask-out").innerHTML = `<div class="card error">${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
});

// ---------- locate
$("#locate-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#locate-q").value.trim();
  if (!q) return;
  try {
    const r = await api("/api/locate", { method: "POST", body: JSON.stringify({ repo: $("#repo").value, query: q }) });
    $("#locate-out").innerHTML = `<p class="hint">${r.results.length} results in ${r.latency_ms} ms</p>` + renderCitations(r.results);
  } catch (err) {
    $("#locate-out").innerHTML = `<div class="card error">${esc(err.message)}</div>`;
  }
});

// ---------- dashboard
const pct = (v) => (v == null ? "-" : (v * 100).toFixed(1) + "%");

async function loadDashboard() {
  const d = await api("/api/dashboard");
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

// ---------- init
refreshRepoSelect().then(loadRepos).catch(() => {});
