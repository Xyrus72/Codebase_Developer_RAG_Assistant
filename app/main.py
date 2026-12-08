"""FastAPI backend and static web UI.

Run:  python -m uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import json
import re
import shutil
import threading
import time
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import feedback
from .chunker import LANGUAGE_BY_EXT
from .config import CLONE_DIR, MAX_FILE_BYTES, MAX_FILES, PROJECT_ROOT, REPORTS_DIR, SAMPLE_REPO, UPLOAD_DIR
from .generate import (
    OLLAMA_MODEL,
    answer,
    extractive_answer,
    extractive_repo_overview,
    format_raw_lines,
    line_range,
    llm_available,
    ollama_status,
    repo_overview,
    route_query,
    stream_answer,
    stream_repo_overview,
    stream_walkthrough,
    walkthrough,
    wants_raw_lines,
)
from .index import RepoIndex, registry
from .ingest import SKIP_DIRS, TEXT_EXTS_EXTRA, load_chunks, resolve_source
from .retrieval import MODES, Filters, Hit, is_secondary_path, locate, search
from .security import SENSITIVE_FILENAMES, is_inside, is_sensitive_file, redact_secrets, safe_repo_name
from .stt import transcribe_bytes

app = FastAPI(title="Xyrus")
STATIC = PROJECT_ROOT / "app" / "static"
app.mount("/static", StaticFiles(directory=STATIC), name="static")
_import_lock = threading.Lock()


class FilterIn(BaseModel):
    language: Optional[str] = None
    path_glob: Optional[str] = None
    symbol_type: Optional[str] = None
    docs_only: bool = False
    code_only: bool = False

    def to_filters(self) -> Filters:
        return Filters(self.language or None, self.path_glob or None, self.symbol_type or None,
                       self.docs_only, self.code_only)


class ImportIn(BaseModel):
    source: str = Field(..., max_length=500)
    name: Optional[str] = Field(None, max_length=60)


class AskIn(BaseModel):
    repo: str
    question: str = Field(..., min_length=2, max_length=2000)
    mode: str = "hybrid_rerank"
    k: int = Field(6, ge=1, le=20)
    filters: FilterIn = FilterIn()
    session_id: Optional[str] = Field(None, max_length=120)
    active_file: Optional[str] = Field(None, max_length=500)


class LocateIn(BaseModel):
    repo: str
    query: str = Field(..., min_length=2, max_length=300)
    k: int = Field(8, ge=1, le=20)
    filters: FilterIn = FilterIn()


class FeedbackIn(BaseModel):
    repo: str
    question: str = Field(..., max_length=2000)
    mode: str
    rating: int
    comment: Optional[str] = Field(None, max_length=1000)
    citations: list = []
    latency_ms: Optional[float] = None


def _get(repo: str) -> RepoIndex:
    idx = registry.get(safe_repo_name(repo))
    if idx is None:
        raise HTTPException(404, f"Repository '{repo}' is not indexed")
    return idx


def _build(folder: Path, repo: str, source: str) -> dict:
    chunks, report = load_chunks(folder, repo, source)
    if not chunks:
        raise ValueError("No supported text or code files were found in that folder.")
    idx = RepoIndex.build(chunks, report)
    registry.put(idx)
    return idx.report


def index_source(source: str, name: Optional[str] = None) -> dict:
    with _import_lock:
        folder, repo = resolve_source(source, name)
        return _build(folder, repo, source)


class UploadedFile(BaseModel):
    path: str = Field(..., max_length=500)
    content: str


class UploadIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    reset: bool = False
    files: list[UploadedFile] = Field(default_factory=list, max_length=300)


class UploadIndexIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    label: Optional[str] = Field(None, max_length=200)


def _clean_rel(raw: str) -> str:
    """Validate a browser-supplied relative path (no traversal, no drive letters, no empty parts)."""
    rel = raw.replace("\\", "/").strip("/")
    parts = rel.split("/")
    if not rel or "\x00" in rel or any(p in ("", ".", "..") or ":" in p for p in parts):
        raise ValueError(f"Invalid file path: {raw[:80]}")
    return "/".join(parts)


@app.on_event("startup")
def _ensure_sample() -> None:
    def work():
        if "sample_repo" not in registry.names():
            index_source(str(SAMPLE_REPO), "sample_repo")
        # Load both models now so the first question is not slow.
        from .index import get_embedder, get_reranker
        get_embedder()
        get_reranker()

    threading.Thread(target=work, daemon=True).start()


@app.get("/")
def home():
    return FileResponse(STATIC / "index.html")


@app.get("/api/status")
def status():
    return {
        "repos": registry.names(),
        "llm": llm_available(),
        "ollama": ollama_status(),
        "modes": MODES,
        "upload": {
            "extensions": sorted(LANGUAGE_BY_EXT),
            "extra_names": sorted(TEXT_EXTS_EXTRA),
            "skip_dirs": sorted(SKIP_DIRS),
            "sensitive_pattern": SENSITIVE_FILENAMES.pattern,
            "max_file_bytes": MAX_FILE_BYTES,
            "max_files": MAX_FILES,
        },
    }


@app.get("/api/repos")
def repos():
    out = []
    for n in registry.names():
        idx = registry.get(n)
        langs: dict = {}
        for c in idx.chunks:
            langs[c.language] = langs.get(c.language, 0) + 1
        out.append({**idx.report, "languages": langs})
    return out


@app.post("/api/repos/import")
def import_repo(body: ImportIn):
    try:
        return index_source(body.source, body.name)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except (ValueError, RuntimeError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/uploads")
def upload_files(body: UploadIn):
    """Receive a batch of files from a folder picked in the browser and store them under data/uploads."""
    try:
        repo = safe_repo_name(body.name)
    except ValueError as e:
        raise HTTPException(400, str(e))
    dest = UPLOAD_DIR / repo
    written = 0
    with _import_lock:
        if body.reset and dest.exists():
            shutil.rmtree(dest, ignore_errors=True)
        dest.mkdir(parents=True, exist_ok=True)
        for f in body.files:
            try:
                rel = _clean_rel(f.path)
            except ValueError as e:
                raise HTTPException(400, str(e))
            target = dest.joinpath(*rel.split("/"))
            if not is_inside(target, dest):
                raise HTTPException(400, "Invalid file path")
            if is_sensitive_file(target):
                continue  # .env, *.pem, ... never leave the browser's folder into the index
            data = f.content.encode("utf-8", "replace")
            if len(data) > MAX_FILE_BYTES:
                continue
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            except OSError:
                continue
            written += 1
    return {"repo": repo, "written": written}


@app.post("/api/uploads/index")
def index_upload(body: UploadIndexIn):
    try:
        repo = safe_repo_name(body.name)
    except ValueError as e:
        raise HTTPException(400, str(e))
    dest = UPLOAD_DIR / repo
    if not dest.is_dir():
        raise HTTPException(400, "Nothing was uploaded for this project")
    label = (body.label or repo).strip()[:200] or repo
    with _import_lock:
        try:
            return _build(dest, repo, f"uploaded folder: {label}")
        except ValueError as e:
            raise HTTPException(400, str(e))


@app.delete("/api/repos/{name}")
def delete_repo(name: str):
    safe = safe_repo_name(name)
    registry.delete(safe)
    shutil.rmtree(UPLOAD_DIR / safe, ignore_errors=True)
    return {"deleted": name}


def _file_lines(idx: RepoIndex, rel_path: str) -> Optional[list]:
    """Full, secret-redacted text of one indexed file, read from where the repo was imported from."""
    if not any(c.path == rel_path for c in idx.chunks):
        return None  # only files that are actually part of the index
    roots = [UPLOAD_DIR / idx.name, CLONE_DIR / idx.name]
    if idx.name == "sample_repo":
        roots.insert(0, SAMPLE_REPO)
    source = str((idx.report or {}).get("source", ""))
    if source and not source.lower().startswith(("http", "git@", "ssh:", "file:", "uploaded")):
        roots.append(Path(source))
    for root in roots:
        f = root / rel_path
        if f.is_file() and is_inside(f, root) and not is_sensitive_file(f):
            text, _ = redact_secrets(f.read_text(encoding="utf-8", errors="replace"))
            return text.splitlines()
    # Fallback: rebuild from the indexed chunks (function/method chunks keep exact line positions).
    lines: dict = {}
    for c in sorted(idx.chunks, key=lambda c: c.start_line):
        if c.path == rel_path and c.symbol_type in ("function", "method", "block", "doc_section"):
            for n, l in enumerate(c.content.splitlines(), c.start_line):
                lines.setdefault(n, l)
    if not lines:
        return None
    return [lines.get(n, "") for n in range(1, max(lines) + 1)]


@app.get("/api/repos/{name}/files")
def repo_files(name: str):
    idx = _get(name)
    by_path: dict[str, dict] = {}
    for c in idx.chunks:
        entry = by_path.get(c.path)
        if entry is None:
            by_path[c.path] = {
                "path": c.path,
                "language": c.language,
                "lines": c.end_line,
                "secondary": is_secondary_path(c.path),
            }
        elif c.end_line > entry["lines"]:
            entry["lines"] = c.end_line
    files = sorted(by_path.values(), key=lambda x: (x["secondary"], x["path"].lower()))
    return {"repo": idx.name, "files": files}


@app.get("/api/repos/{name}/file")
def repo_file(name: str, path: str, session_id: Optional[str] = None):
    idx = _get(name)
    clean = path.replace("\\", "/").lstrip("/")
    lines = _file_lines(idx, clean)
    if lines is None:
        raise HTTPException(404, f"File not found in index: {clean}")
    lang = next((c.language for c in idx.chunks if c.path == clean), "text")
    if session_id:
        _remember_file(session_id, idx.name, clean)
    return {"repo": idx.name, "path": clean, "language": lang, "total_lines": len(lines), "lines": lines}


def _explicit_file(idx: RepoIndex, question: str) -> Optional[str]:
    """Return an indexed relative path ONLY if the question explicitly mentions it."""
    q = question.lower()
    paths = sorted({c.path for c in idx.chunks}, key=len, reverse=True)
    for p in paths:
        if p.lower() in q:
            return p
    for p in paths:
        base = p.rsplit("/", 1)[-1].lower()
        if ("." in base or base in TEXT_EXTS_EXTRA) and re.search(rf"(?<![\w.]){re.escape(base)}(?![\w])", q):
            return p
    return None


_last_file: dict[tuple[str, str], str] = {}


def _remember_file(session_id: Optional[str], repo: str, path: str) -> None:
    if len(_last_file) > 500:
        _last_file.pop(next(iter(_last_file)))
    _last_file[(session_id or "default", repo)] = path


@app.post("/api/ask")
def ask(body: AskIn):
    if body.mode not in MODES:
        raise HTTPException(400, f"mode must be one of {MODES}")
    idx = _get(body.repo)
    t0 = time.perf_counter()
    filt = body.filters.to_filters()
    explicit_path = _explicit_file(idx, body.question)
    if explicit_path:
        _remember_file(body.session_id, idx.name, explicit_path)
    elif body.active_file and any(c.path == body.active_file for c in idx.chunks):
        _remember_file(body.session_id, idx.name, body.active_file)
    route = route_query(body.question, has_explicit_file=explicit_path is not None)

    if route == "overview":
        allowed_chunks = [c for c in idx.chunks if filt.allows(c)]
        t_retrieval = (time.perf_counter() - t0) * 1000
        result, hits = repo_overview(idx.name, body.question, allowed_chunks)
    else:
        rng = line_range(body.question)
        target_path = explicit_path or (_last_file.get((body.session_id or "default", idx.name)) if rng else None)
        if rng and not target_path:
            t_retrieval = (time.perf_counter() - t0) * 1000
            hits = []
            result = {
                "answer": f"Please mention which file you want lines {rng[0]}-{rng[1]} from (e.g. `app/server.py L{rng[0]}-L{rng[1]}`).",
                "generator": "direct",
            }
        elif rng and target_path and wants_raw_lines(body.question):
            t_retrieval = (time.perf_counter() - t0) * 1000
            lines = _file_lines(idx, target_path)
            hits = [Hit(c, 1.0, 1) for c in idx.chunks if c.path == target_path][:1]
            if lines:
                result = {"answer": format_raw_lines(target_path, lines, rng[0], rng[1]), "generator": "direct"}
            else:
                result = {"answer": f"Could not read `{target_path}`.", "generator": "direct"}
        else:
            hits = search(idx, body.question, body.mode, body.k, filt)
            t_retrieval = (time.perf_counter() - t0) * 1000
            result = None
            if route == "walkthrough":
                path = target_path or (hits[0].chunk.path if hits else None)
                if path:
                    _remember_file(body.session_id, idx.name, path)
                lines = _file_lines(idx, path) if path else None
                if lines:
                    start, end = rng or (1, len(lines))
                    try:
                        result = {"answer": walkthrough(path, lines, start, end), "generator": f"ollama:{OLLAMA_MODEL} (walkthrough)"}
                    except Exception as exc:
                        result = {"answer": f"(LLM call failed: {type(exc).__name__}: {exc})", "generator": "error"}
            if result is None:
                result = answer(body.question, hits)
    latency = (time.perf_counter() - t0) * 1000
    feedback.log_query(idx.name, body.question, body.mode, latency, len(hits), result["generator"])
    return {**result, "citations": [h.to_dict() for h in hits],
            "retrieval_ms": round(t_retrieval, 1), "latency_ms": round(latency, 1),
            "warnings": sorted({f for h in hits for f in h.chunk.flags})}


@app.post("/api/ask/stream")
def ask_stream(body: AskIn):
    if body.mode not in MODES:
        raise HTTPException(400, f"mode must be one of {MODES}")
    idx = _get(body.repo)
    t0 = time.perf_counter()
    filt = body.filters.to_filters()
    explicit_path = _explicit_file(idx, body.question)
    if explicit_path:
        _remember_file(body.session_id, idx.name, explicit_path)
    elif body.active_file and any(c.path == body.active_file for c in idx.chunks):
        _remember_file(body.session_id, idx.name, body.active_file)
    route = route_query(body.question, has_explicit_file=explicit_path is not None)

    def _sse(event: str, payload: dict) -> str:
        return f"event: {event}\ndata: {json.dumps(payload)}\n\n"

    def event_gen():
        nonlocal route
        rng = line_range(body.question)
        target_path = explicit_path or (_last_file.get((body.session_id or "default", idx.name)) if rng else None)
        generator = f"ollama:{OLLAMA_MODEL}"
        hits = []
        tok_iter = None
        fallback_fn = None

        if route == "overview":
            allowed_chunks = [c for c in idx.chunks if filt.allows(c)]
            t_retrieval = (time.perf_counter() - t0) * 1000
            tok_iter, generator, hits = stream_repo_overview(idx.name, body.question, allowed_chunks)
            fallback_fn = lambda: extractive_repo_overview(idx.name, allowed_chunks, hits)
        elif rng and not target_path:
            t_retrieval = (time.perf_counter() - t0) * 1000
            generator = "direct"
            tok_iter = iter([f"Please mention which file you want lines {rng[0]}-{rng[1]} from (e.g. `app/server.py L{rng[0]}-L{rng[1]}`)."])
        elif rng and target_path and wants_raw_lines(body.question):
            t_retrieval = (time.perf_counter() - t0) * 1000
            lines = _file_lines(idx, target_path)
            hits = [Hit(c, 1.0, 1) for c in idx.chunks if c.path == target_path][:1]
            generator = "direct"
            text = format_raw_lines(target_path, lines, rng[0], rng[1]) if lines else f"Could not read `{target_path}`."
            tok_iter = iter([text])
        else:
            hits = search(idx, body.question, body.mode, body.k, filt)
            t_retrieval = (time.perf_counter() - t0) * 1000
            if route == "walkthrough":
                path = target_path or (hits[0].chunk.path if hits else None)
                if path:
                    _remember_file(body.session_id, idx.name, path)
                lines = _file_lines(idx, path) if path else None
                if lines:
                    start, end = rng or (1, len(lines))
                    generator = f"ollama:{OLLAMA_MODEL} (walkthrough)"
                    tok_iter = stream_walkthrough(path, lines, start, end)
            if tok_iter is None:
                tok_iter = stream_answer(body.question, hits)
                fallback_fn = lambda: extractive_answer(body.question, hits)

        yield _sse("meta", {
            "citations": [h.to_dict() for h in hits],
            "warnings": sorted({f for h in hits for f in h.chunk.flags}),
            "generator": generator,
            "retrieval_ms": round(t_retrieval, 1),
        })

        try:
            for tok in tok_iter:
                yield _sse("token", {"t": tok})
        except Exception as exc:
            generator = "extractive"
            if fallback_fn:
                yield _sse("token", {"t": f"(LLM call failed: {type(exc).__name__}: {exc}; showing extractive answer)\n\n{fallback_fn()}"})
            else:
                yield _sse("token", {"t": f"\n\n(LLM call failed: {type(exc).__name__}: {exc})"})

        latency = (time.perf_counter() - t0) * 1000
        feedback.log_query(idx.name, body.question, body.mode, latency, len(hits), generator)
        yield _sse("done", {"latency_ms": round(latency, 1), "generator": generator})

    return StreamingResponse(event_gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/locate")
def locate_symbol(body: LocateIn):
    idx = _get(body.repo)
    t0 = time.perf_counter()
    hits = locate(idx, body.query, body.k, body.filters.to_filters())
    latency = (time.perf_counter() - t0) * 1000
    feedback.log_query(idx.name, body.query, "locate", latency, len(hits), "none")
    return {"results": [h.to_dict() for h in hits], "latency_ms": round(latency, 1)}


@app.post("/api/feedback")
def post_feedback(body: FeedbackIn):
    feedback.add_feedback(body.repo, body.question, body.mode, body.rating, body.comment,
                          body.citations, body.latency_ms)
    return {"ok": True}


@app.post("/api/stt")
async def stt(audio: UploadFile = File(...)):
    data = await audio.read()
    if not data:
        raise HTTPException(400, "Empty audio")
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(413, "Audio file too large")
    try:
        return transcribe_bytes(data, audio.filename or "audio.webm")
    except Exception as e:
        raise HTTPException(500, f"Transcription failed: {e}")


@app.get("/api/dashboard")
def dashboard():
    report_path = REPORTS_DIR / "retrieval_report.json"
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else None
    return {"feedback": feedback.stats(), "eval": report, "repos": registry.names()}
