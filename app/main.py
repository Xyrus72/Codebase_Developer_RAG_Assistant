"""FastAPI backend and static web UI.

Run:  python -m uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import json
import threading
import time
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import feedback
from .config import PROJECT_ROOT, REPORTS_DIR, SAMPLE_REPO
from .generate import answer, llm_available
from .index import RepoIndex, registry
from .ingest import load_chunks, resolve_source
from .retrieval import MODES, Filters, locate, search
from .security import safe_repo_name

app = FastAPI(title="Codebase RAG Assistant")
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


def index_source(source: str, name: Optional[str] = None) -> dict:
    with _import_lock:
        folder, repo = resolve_source(source, name)
        chunks, report = load_chunks(folder, repo, source)
        idx = RepoIndex.build(chunks, report)
        registry.put(idx)
        return idx.report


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
    return {"repos": registry.names(), "llm": llm_available(), "modes": MODES}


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


@app.delete("/api/repos/{name}")
def delete_repo(name: str):
    registry.delete(safe_repo_name(name))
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
