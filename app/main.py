"""FastAPI backend and static web UI.

Run:  python -m uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import json
import shutil
import threading
import time
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import feedback
from .chunker import LANGUAGE_BY_EXT
from .config import MAX_FILE_BYTES, MAX_FILES, PROJECT_ROOT, REPORTS_DIR, SAMPLE_REPO, UPLOAD_DIR
from .generate import answer, llm_available, ollama_status
from .index import RepoIndex, registry
from .ingest import SKIP_DIRS, TEXT_EXTS_EXTRA, load_chunks, resolve_source
from .retrieval import MODES, Filters, locate, search
from .security import SENSITIVE_FILENAMES, is_inside, is_sensitive_file, safe_repo_name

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


@app.post("/api/ask")
def ask(body: AskIn):
    if body.mode not in MODES:
        raise HTTPException(400, f"mode must be one of {MODES}")
    idx = _get(body.repo)
    t0 = time.perf_counter()
    hits = search(idx, body.question, body.mode, body.k, body.filters.to_filters())
    t_retrieval = (time.perf_counter() - t0) * 1000
    result = answer(body.question, hits)
    latency = (time.perf_counter() - t0) * 1000
    feedback.log_query(idx.name, body.question, body.mode, latency, len(hits), result["generator"])
    return {**result, "citations": [h.to_dict() for h in hits],
            "retrieval_ms": round(t_retrieval, 1), "latency_ms": round(latency, 1),
            "warnings": sorted({f for h in hits for f in h.chunk.flags})}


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


@app.get("/api/dashboard")
def dashboard():
    report_path = REPORTS_DIR / "retrieval_report.json"
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else None
    return {"feedback": feedback.stats(), "eval": report, "repos": registry.names()}
