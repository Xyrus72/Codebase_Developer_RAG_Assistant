"""FastAPI backend and static web UI.

Run:  python -m uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import io
import json
import os
import re
import shutil
import threading
import time
import zipfile
from pathlib import Path
from typing import Optional, Tuple

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import feedback
from .chunker import LANGUAGE_BY_EXT, detect_language
from .config import ALLOWED_IMPORT_ROOTS, CLONE_DIR, MAX_FILE_BYTES, MAX_FILES, PROJECT_ROOT, REPORTS_DIR, SAMPLE_REPO, UPLOAD_DIR
from .generate import (
    OLLAMA_MODEL,
    ai_edit_code,
    analyze_query,
    answer,
    better_scope,
    extractive_answer,
    extractive_repo_overview,
    format_raw_lines,
    general_concept,
    get_active_model,
    improve_code,
    line_range,
    llm_available,
    ollama_status,
    plan_sequential_update,
    repo_overview,
    route_query,
    set_active_model,
    should_hide_sources,
    stream_answer,
    stream_better_scope,
    stream_general_concept,
    stream_improve_code,
    stream_repo_overview,
    stream_walkthrough,
    try_splice_partial_code,
    walkthrough,
    wants_raw_lines,
)
from .index import RepoIndex, registry
from .ingest import SKIP_DIRS, TEXT_EXTS_EXTRA, load_chunks, resolve_source
from .retrieval import MODES, Filters, Hit, is_secondary_path, locate, search
from .security import (
    SENSITIVE_FILENAMES,
    is_inside,
    is_sensitive_file,
    redact_secrets,
    redact_secrets_reversible,
    restore_redacted_secrets,
    safe_repo_name,
)
from .stt import start_native_recording, stop_native_recording, transcribe_bytes
from .nlp import extract_entities, is_multi_file_edit_query
from .sysmon import get_system_stats
from .verify import run_repo_tests, verify_syntax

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


class HistoryMsg(BaseModel):
    role: str = Field(..., max_length=20)
    content: str = Field(..., max_length=2000)


class AskIn(BaseModel):
    repo: str
    question: str = Field(..., min_length=2, max_length=2000)
    mode: str = "hybrid_rerank"
    k: int = Field(6, ge=1, le=20)
    filters: FilterIn = FilterIn()
    session_id: Optional[str] = Field(None, max_length=120)
    active_file: Optional[str] = Field(None, max_length=500)
    sel_start: Optional[int] = Field(None, ge=1, le=200000)
    sel_end: Optional[int] = Field(None, ge=1, le=200000)
    history: list[HistoryMsg] = Field(default_factory=list, max_length=12)
    voice_mode: bool = False


class SaveFileIn(BaseModel):
    path: str = Field(..., min_length=1, max_length=500)
    content: str = Field(..., max_length=1_000_000)
    create_only: bool = False


class AiEditIn(BaseModel):
    path: str = Field(..., min_length=1, max_length=500)
    content: str = Field(..., max_length=300_000)
    instruction: Optional[str] = Field(None, max_length=2500)
    action: str = Field("better_code", max_length=40)
    start_line: Optional[int] = Field(None, ge=1, le=200000)
    end_line: Optional[int] = Field(None, ge=1, le=200000)
    allow_clarify: bool = False
    history: list[HistoryMsg] = Field(default_factory=list, max_length=12)


class MultiEditIn(BaseModel):
    instruction: str = Field(..., min_length=2, max_length=2500)
    action: str = Field("custom", max_length=40)
    paths: Optional[list[str]] = Field(None, max_length=6)
    active_file: Optional[str] = Field(None, max_length=500)
    max_files: int = Field(3, ge=1, le=5)
    history: list[HistoryMsg] = Field(default_factory=list, max_length=12)


class ChatEditIn(BaseModel):
    instruction: str = Field(..., min_length=1, max_length=2500)
    active_file: Optional[str] = Field(None, max_length=500)
    active_content: Optional[str] = Field(None, max_length=300_000)
    start_line: Optional[int] = Field(None, ge=1, le=200000)
    end_line: Optional[int] = Field(None, ge=1, le=200000)
    target_file: Optional[str] = Field(None, max_length=500)
    queue: Optional[list[str]] = Field(None, max_length=60)
    queue_index: int = Field(0, ge=0, le=59)
    allow_clarify: bool = True
    multi_file: bool = False
    session_id: Optional[str] = Field(None, max_length=120)
    history: list[HistoryMsg] = Field(default_factory=list, max_length=12)


class SpliceIn(BaseModel):
    path: str = Field(..., min_length=1, max_length=500)
    content: str = Field(..., max_length=300_000)
    snippet: str = Field(..., min_length=1, max_length=300_000)


class BatchFileItem(BaseModel):
    path: str = Field(..., min_length=1, max_length=500)
    content: str = Field(..., max_length=1_000_000)


class BatchSaveIn(BaseModel):
    files: list[BatchFileItem] = Field(..., min_length=1, max_length=10)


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
def _warmup_models() -> None:
    def work():
        # Let uvicorn finish binding the HTTP port first so /api/status responds immediately.
        time.sleep(1.5)
        try:
            from .index import get_embedder, get_reranker
            get_embedder()
            get_reranker()
        except Exception:
            pass

    threading.Thread(target=work, daemon=True).start()


@app.get("/")
def home():
    return FileResponse(
        STATIC / "index.html",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"},
    )


class ModelIn(BaseModel):
    model: str = Field(..., min_length=1, max_length=120)


@app.post("/api/model")
def switch_model(body: ModelIn):
    try:
        active = set_active_model(body.model)
        return {"ok": True, "model": active, "ollama": ollama_status()}
    except ValueError as e:
        raise HTTPException(400, str(e))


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


def _resolve_repo_root(idx: RepoIndex, ensure_writable: bool = False) -> Tuple[Optional[Path], str]:
    """Locate the real directory on disk backing an indexed repository."""
    if idx.name == "sample_repo" and SAMPLE_REPO.is_dir():
        return SAMPLE_REPO.resolve(), "sample"
    source = str((idx.report or {}).get("source", "")).strip()
    if source and not source.lower().startswith(("http://", "https://", "git@", "ssh://", "file://", "uploaded")):
        cand = Path(source)
        try:
            resolved = cand.expanduser().resolve()
            if resolved.is_dir() and any(resolved == r or r in resolved.parents for r in ALLOWED_IMPORT_ROOTS):
                return resolved, "local"
        except OSError:
            pass
    up_dir = (UPLOAD_DIR / idx.name).resolve()
    if up_dir.is_dir():
        return up_dir, "upload"
    cl_dir = (CLONE_DIR / idx.name).resolve()
    if cl_dir.is_dir():
        return cl_dir, "clone"
    if ensure_writable:
        up_dir.mkdir(parents=True, exist_ok=True)
        # Materialize known files from chunks if directory wasn't on disk yet
        by_path: dict[str, dict[int, str]] = {}
        for c in sorted(idx.chunks, key=lambda c: c.start_line):
            if c.symbol_type in ("function", "method", "block", "doc_section", "module"):
                fmap = by_path.setdefault(c.path, {})
                for n, l in enumerate(c.content.splitlines(), c.start_line):
                    fmap.setdefault(n, l)
        for rel, lmap in by_path.items():
            if not lmap:
                continue
            try:
                clean = _clean_rel(rel)
                target = up_dir.joinpath(*clean.split("/"))
                if is_inside(target, up_dir) and not target.exists():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    reconstructed = "\n".join(lmap.get(n, "") for n in range(1, max(lmap) + 1)) + "\n"
                    target.write_text(reconstructed, encoding="utf-8")
            except (ValueError, OSError):
                continue
        return up_dir, "upload"
    return None, "unknown"


def _raw_file_text(idx: RepoIndex, rel_path: str) -> Optional[str]:
    """Read the unredacted file text from disk for IDE editing (falling back to chunks if missing)."""
    has_chunk = any(c.path == rel_path for c in idx.chunks)
    root, _ = _resolve_repo_root(idx, ensure_writable=False)
    if root is not None:
        f = root.joinpath(*rel_path.split("/"))
        if f.is_file() and is_inside(f, root) and not is_sensitive_file(f):
            return f.read_text(encoding="utf-8", errors="replace")
    if not has_chunk:
        return None
    lines: dict = {}
    for c in sorted(idx.chunks, key=lambda c: c.start_line):
        if c.path == rel_path and c.symbol_type in ("function", "method", "block", "doc_section", "module"):
            for n, l in enumerate(c.content.splitlines(), c.start_line):
                lines.setdefault(n, l)
    if not lines:
        return ""
    return "\n".join(lines.get(n, "") for n in range(1, max(lines) + 1))


def _file_lines(idx: RepoIndex, rel_path: str) -> Optional[list]:
    """Full, secret-redacted lines of one indexed file (safe to send to an LLM)."""
    if not any(c.path == rel_path for c in idx.chunks):
        return None
    raw = _raw_file_text(idx, rel_path)
    if raw is None:
        return None
    clean, _ = redact_secrets(raw)
    return clean.splitlines()


@app.get("/api/repos/{name}/search")
def search_repo_text(
    name: str,
    q: str = "",
    case_sensitive: bool = False,
    use_regex: bool = False,
    limit: int = 120,
):
    """Fast Ctrl+F codebase-wide text/regex search across all indexed repository files."""
    idx = _get(name)
    query = (q or "").strip()
    if not query:
        return {"repo": idx.name, "query": "", "total_matches": 0, "files_matched": 0, "results": []}
    limit = max(1, min(300, limit))
    flags = 0 if case_sensitive else re.IGNORECASE
    try:
        pattern = re.compile(query if use_regex else re.escape(query), flags)
    except re.error as exc:
        raise HTTPException(400, f"Invalid regex pattern: {exc}")

    primary_paths = sorted({c.path for c in idx.chunks if not is_secondary_path(c.path)}, key=str.lower)
    secondary_paths = sorted({c.path for c in idx.chunks if is_secondary_path(c.path)}, key=str.lower)
    ordered_paths = primary_paths + secondary_paths

    results = []
    total_matches = 0
    for rel in ordered_paths:
        if total_matches >= limit:
            break
        raw = _raw_file_text(idx, rel)
        if not raw:
            continue
        file_matches = []
        for ln_no, line in enumerate(raw.splitlines(), 1):
            m = pattern.search(line)
            if not m:
                continue
            file_matches.append({
                "line": ln_no,
                "col": m.start() + 1,
                "text": line[:240],
                "match_start": min(m.start(), 240),
                "match_end": min(m.end(), 240),
            })
            total_matches += 1
            if total_matches >= limit:
                break
        if file_matches:
            results.append({
                "path": rel,
                "language": detect_language(rel),
                "matches": file_matches,
            })

    return {
        "repo": idx.name,
        "query": query,
        "total_matches": total_matches,
        "files_matched": len(results),
        "truncated": total_matches >= limit,
        "results": results,
    }


@app.get("/api/repos/{name}/files")
def repo_files(name: str):
    idx = _get(name)
    root, root_type = _resolve_repo_root(idx, ensure_writable=False)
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
    return {"repo": idx.name, "files": files, "writable": True, "root_type": root_type}


@app.get("/api/repos/{name}/file")
def repo_file(name: str, path: str, session_id: Optional[str] = None):
    idx = _get(name)
    try:
        clean = _clean_rel(path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    raw = _raw_file_text(idx, clean)
    if raw is None:
        raise HTTPException(404, f"File not found in index: {clean}")
    lines = raw.splitlines()
    lang = next((c.language for c in idx.chunks if c.path == clean), detect_language(clean))
    root, root_type = _resolve_repo_root(idx, ensure_writable=False)
    if session_id:
        _remember_file(session_id, idx.name, clean)
    return {
        "repo": idx.name,
        "path": clean,
        "language": lang,
        "total_lines": len(lines),
        "lines": lines,
        "content": raw,
        "writable": True,
        "root_type": root_type,
        "disk_path": str((root / clean) if root else clean),
    }


@app.put("/api/repos/{name}/file")
def save_repo_file(name: str, body: SaveFileIn):
    idx = _get(name)
    try:
        clean = _clean_rel(body.path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if is_sensitive_file(Path(clean)):
        raise HTTPException(400, "Sensitive credential/key files (.env, *.pem, id_rsa, etc.) cannot be created or edited.")
    normalized = body.content.replace("\r\n", "\n")
    encoded = normalized.encode("utf-8", "replace")
    if len(encoded) > 1_000_000:
        raise HTTPException(413, "File exceeds 1 MB editor limit.")

    with _import_lock:
        root, root_type = _resolve_repo_root(idx, ensure_writable=True)
        if root is None:
            raise HTTPException(500, "Could not resolve writable directory for repository.")
        target = root.joinpath(*clean.split("/"))
        if not is_inside(target, root):
            raise HTTPException(400, "Invalid file path (outside repository root).")
        if body.create_only and target.exists():
            raise HTTPException(409, f"File '{clean}' already exists.")
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(normalized, encoding="utf-8", newline="\n")
        except OSError as e:
            raise HTTPException(500, f"Could not write file: {e}")

        idx.upsert_file(clean, normalized)
        registry.put(idx)

    lines = normalized.splitlines()
    return {
        "ok": True,
        "repo": idx.name,
        "path": clean,
        "language": detect_language(clean),
        "total_lines": len(lines),
        "files_indexed": idx.report.get("files_indexed", 0),
        "chunks": idx.report.get("chunks", 0),
        "root_type": root_type,
        "disk_path": str(target),
    }


@app.delete("/api/repos/{name}/file")
def delete_repo_file(name: str, path: str):
    idx = _get(name)
    try:
        clean = _clean_rel(path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    unique_files = {c.path for c in idx.chunks}
    if clean in unique_files and len(unique_files) <= 1:
        raise HTTPException(400, "Cannot delete the last remaining file in a project.")

    with _import_lock:
        root, _ = _resolve_repo_root(idx, ensure_writable=False)
        if root is not None:
            target = root.joinpath(*clean.split("/"))
            if is_inside(target, root) and target.is_file():
                try:
                    target.unlink()
                except OSError as e:
                    raise HTTPException(500, f"Could not delete file on disk: {e}")
        removed = idx.remove_file(clean)
        if not removed:
            raise HTTPException(404, f"File not found in index: {clean}")
        registry.put(idx)

    return {
        "ok": True,
        "repo": idx.name,
        "deleted": clean,
        "files_indexed": idx.report.get("files_indexed", 0),
        "chunks": idx.report.get("chunks", 0),
    }


@app.post("/api/repos/{name}/edit-ai")
def edit_repo_file_ai(name: str, body: AiEditIn):
    idx = _get(name)
    try:
        clean = _clean_rel(body.path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    t0 = time.perf_counter()
    lang = next((c.language for c in idx.chunks if c.path == clean), detect_language(clean))
    norm_old = body.content.replace("\r\n", "\n")
    safe_content, secret_map = redact_secrets_reversible(norm_old)
    if not llm_available() and not body.allow_clarify:
        raise HTTPException(503, "Local Ollama service (127.0.0.1:11434) is not running. Start Ollama to generate AI code updates.")
    q_hint = f"{clean} {(body.instruction or '').strip()} {body.action}".strip()
    try:
        ctx_hits = search(idx, q_hint[:400], "bm25", 3)
    except Exception:
        ctx_hits = []
    same_file_hits = []
    if len(norm_old.splitlines()) > 120:
        try:
            same_file_hits = search(idx, (body.instruction or body.action)[:300], "hybrid_rerank", 4, Filters(path_glob=clean))
        except Exception:
            same_file_hits = []
    hist = [{"role": m.role, "content": m.content} for m in body.history]
    try:
        res = ai_edit_code(
            path=clean,
            language=lang,
            full_text=safe_content,
            instruction=body.instruction,
            action=body.action,
            start_line=body.start_line,
            end_line=body.end_line,
            context_hits=ctx_hits,
            same_file_hits=same_file_hits,
            allow_clarify=body.allow_clarify,
            history=hist,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, f"AI code edit failed: {type(e).__name__}: {e}")
    if not res.get("needs_clarification") and "new_content" in res:
        res["new_content"] = restore_redacted_secrets(res["new_content"], secret_map)
        res["old_content"] = norm_old
    latency = (time.perf_counter() - t0) * 1000
    feedback.log_query(idx.name, f"[IDE Edit:{body.action}] {clean}: {body.instruction or body.action}"[:500], "ide_edit", latency, len(ctx_hits), res["generator"])
    return {**res, "mode": "single", "latency_ms": round(latency, 1)}


@app.post("/api/repos/{name}/edit-multi")
def edit_repo_multi_ai(name: str, body: MultiEditIn):
    """Find the most relevant primary files and generate syntax-verified AI edits across them."""
    idx = _get(name)
    t0 = time.perf_counter()
    repo_paths = {c.path for c in idx.chunks if not is_secondary_path(c.path)} or {c.path for c in idx.chunks}
    repo_symbols = {c.symbol for c in idx.chunks if c.symbol_type in ("function", "method", "class")}
    hist = [{"role": m.role, "content": m.content} for m in body.history]

    target_paths: list[str] = []
    if body.paths:
        for p in body.paths:
            try:
                clean = _clean_rel(p)
                if clean in repo_paths and clean not in target_paths:
                    target_paths.append(clean)
            except ValueError:
                continue
    else:
        ner_files, _, _, _, _ = extract_entities(body.instruction, repo_paths, repo_symbols)
        for p in ner_files:
            if p in repo_paths and p not in target_paths:
                target_paths.append(p)
        hits = search(idx, body.instruction, "hybrid_rerank", 12, Filters(code_only=True))
        if not hits:
            hits = search(idx, body.instruction, "hybrid_rerank", 12)
        for h in hits:
            p = h.chunk.path
            if p in repo_paths and p not in target_paths:
                target_paths.append(p)
            if len(target_paths) >= body.max_files:
                break
        if body.active_file and body.active_file in repo_paths and body.active_file not in target_paths and len(target_paths) < body.max_files:
            target_paths.append(body.active_file)

    target_paths = target_paths[: body.max_files]
    if not target_paths:
        raise HTTPException(400, "Could not find any matching code files to edit.")

    ctx_hits = search(idx, body.instruction[:400], "hybrid", 4)
    edits = []
    for rel in target_paths:
        raw = _raw_file_text(idx, rel)
        if raw is None:
            continue
        norm_old = raw.replace("\r\n", "\n")
        safe_old, secret_map = redact_secrets_reversible(norm_old)
        lang = next((c.language for c in idx.chunks if c.path == rel), detect_language(rel))
        try:
            res = ai_edit_code(
                path=rel,
                language=lang,
                full_text=safe_old,
                instruction=body.instruction,
                action=body.action,
                context_hits=ctx_hits,
                allow_clarify=False,
                history=hist,
            )
            restored_new = restore_redacted_secrets(res["new_content"], secret_map)
            if restored_new.replace("\r\n", "\n") != norm_old:
                edits.append({
                    "path": rel,
                    "language": lang,
                    "summary": res["summary"],
                    "old_content": norm_old,
                    "new_content": restored_new,
                    "verified": res.get("verified", True),
                    "verify_msg": res.get("verify_msg", ""),
                    "repair_attempts": res.get("repair_attempts", 0),
                })
        except Exception:
            continue

    latency = (time.perf_counter() - t0) * 1000
    feedback.log_query(idx.name, f"[Multi-Edit:{len(edits)} files] {body.instruction}"[:500], "ide_multi_edit", latency, len(edits), f"ollama:{OLLAMA_MODEL}")
    return {
        "mode": "multi",
        "needs_clarification": False,
        "repo": idx.name,
        "edits": edits,
        "considered_files": target_paths,
        "latency_ms": round(latency, 1),
        "generator": f"ollama:{OLLAMA_MODEL}",
    }


@app.post("/api/repos/{name}/edit-chat")
def edit_repo_from_chat(name: str, body: ChatEditIn):
    """Lightweight sequential file-by-file planner & executor: plans in <15ms and updates strictly 1 file per step."""
    idx = _get(name)
    t0 = time.perf_counter()
    primary_paths = sorted({c.path for c in idx.chunks if not is_secondary_path(c.path)})
    all_paths = primary_paths or sorted({c.path for c in idx.chunks})
    if not all_paths:
        raise HTTPException(400, "This repository has no indexed files to update.")

    has_sel = body.start_line is not None and body.end_line is not None

    # 1. Continuing an active sequential file queue (Step k of N) -> 0ms planning, edit queue[queue_index] directly!
    if body.queue:
        valid_q = [_clean_rel(p) for p in body.queue if p]
        if not valid_q or body.queue_index >= len(valid_q):
            raise HTTPException(400, "Sequential update queue is finished.")
        queue = valid_q
        q_idx = body.queue_index
    else:
        # 2. Instant (<15ms) lightweight sequential planning
        repo_symbols = {c.symbol for c in idx.chunks if c.symbol_type in ("function", "method", "class")}
        ner_files, _, _, line_rng, _ = extract_entities(body.instruction, set(all_paths), repo_symbols)
        explicit = _explicit_file(idx, body.instruction)
        if explicit and explicit not in ner_files:
            ner_files.insert(0, explicit)
        if body.target_file and body.target_file in all_paths and body.target_file not in ner_files:
            ner_files = [body.target_file]

        # First run <2ms clarification check BEFORE doing any embedding/search work!
        pre_plan = plan_sequential_update(
            repo_name=idx.name,
            chunks=idx.chunks,
            instruction=body.instruction,
            explicit_files=ner_files,
            ranked_hit_files=[],
            active_file=body.active_file,
            has_selection=has_sel,
            allow_clarify=body.allow_clarify,
            whole_codebase_hint=body.multi_file,
        )
        if pre_plan.get("needs_clarification"):
            plan = pre_plan
        elif ner_files or body.multi_file:
            plan = pre_plan
        else:
            code_paths = [p for p in all_paths if detect_language(p) not in ("markdown", "text")]
            ranked_hits: list[str] = []
            try:
                hits = search(idx, body.instruction[:300], "hybrid", 6, Filters(code_only=bool(code_paths)))
                for h in hits:
                    if h.chunk.path in all_paths and h.chunk.path not in ranked_hits:
                        ranked_hits.append(h.chunk.path)
            except Exception:
                pass
            plan = plan_sequential_update(
                repo_name=idx.name,
                chunks=idx.chunks,
                instruction=body.instruction,
                explicit_files=ner_files,
                ranked_hit_files=ranked_hits,
                active_file=body.active_file,
                has_selection=has_sel,
                allow_clarify=body.allow_clarify,
                whole_codebase_hint=body.multi_file,
            )
        if plan.get("needs_clarification"):
            latency = (time.perf_counter() - t0) * 1000
            feedback.log_query(idx.name, f"[Fast Clarify] {body.instruction}"[:500], "ide_clarify", latency, 0, plan.get("generator", "fast_planner"))
            return {
                "mode": "clarify",
                "needs_clarification": True,
                "clarify_kind": plan.get("clarify_kind", "sequential_setup"),
                "path": plan.get("path"),
                "question": plan["question"],
                "options": plan.get("options", []),
                "ordered_files": plan.get("ordered_files", []),
                "latency_ms": round(latency, 1),
                "generator": plan.get("generator", "fast_planner"),
            }
        queue = plan.get("queue") or [all_paths[0]]
        q_idx = 0
        if not has_sel and line_rng and len(queue) == 1:
            body.start_line, body.end_line = line_rng
            has_sel = True

    chosen_path = _clean_rel(queue[q_idx])
    if is_sensitive_file(Path(chosen_path)):
        raise HTTPException(400, "Sensitive credential/key files cannot be edited.")

    is_new = chosen_path not in all_paths
    if body.session_id and not is_new:
        _remember_file(body.session_id, idx.name, chosen_path)

    if is_new:
        raw_content = ""
    else:
        use_live_buf = (chosen_path == body.active_file) and (body.active_content is not None)
        raw_content = body.active_content if use_live_buf else _raw_file_text(idx, chosen_path)
        if raw_content is None:
            raw_content = ""

    sel_s = body.start_line if (has_sel and (chosen_path == body.active_file or len(queue) == 1)) else None
    sel_e = body.end_line if (has_sel and (chosen_path == body.active_file or len(queue) == 1)) else None

    res = edit_repo_file_ai(
        name,
        AiEditIn(
            path=chosen_path,
            content=raw_content,
            instruction=body.instruction,
            action="custom",
            start_line=sel_s,
            end_line=sel_e,
            allow_clarify=False,
            history=body.history,
        ),
    )
    next_file = queue[q_idx + 1] if (q_idx + 1) < len(queue) else None
    res["is_new_file"] = is_new
    res["queue"] = queue
    res["queue_index"] = q_idx
    res["queue_total"] = len(queue)
    res["next_file"] = next_file
    res["latency_ms"] = round((time.perf_counter() - t0) * 1000, 1)
    return res


@app.post("/api/repos/{name}/splice-snippet")
def splice_snippet_endpoint(name: str, body: SpliceIn):
    """Smartly merge a chat code block into an existing file (splices matching functions/classes without wiping the rest of the file)."""
    _get(name)
    try:
        clean = _clean_rel(body.path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    norm_old = body.content.replace("\r\n", "\n")
    norm_snip = body.snippet.replace("\r\n", "\n")
    spliced = try_splice_partial_code(clean, norm_old, norm_snip)
    merged = spliced if spliced is not None else (norm_snip + ("\n" if norm_old.endswith("\n") and not norm_snip.endswith("\n") else ""))
    ok, msg = verify_syntax(clean, merged)
    return {
        "path": clean,
        "new_content": merged,
        "spliced_partial": spliced is not None,
        "verified": ok,
        "verify_msg": msg,
    }


@app.post("/api/repos/{name}/files/batch-save")
def batch_save_repo_files(name: str, body: BatchSaveIn):
    """Save and incrementally re-index multiple files in one call (used by Allow All and Revert All)."""
    idx = _get(name)
    saved: list[str] = []
    with _import_lock:
        root, _ = _resolve_repo_root(idx, ensure_writable=True)
        if root is None:
            raise HTTPException(500, "Could not resolve writable directory for repository.")
        for item in body.files:
            try:
                clean = _clean_rel(item.path)
            except ValueError as e:
                raise HTTPException(400, str(e))
            if is_sensitive_file(Path(clean)):
                continue
            normalized = item.content.replace("\r\n", "\n")
            if len(normalized.encode("utf-8", "replace")) > 1_000_000:
                continue
            target = root.joinpath(*clean.split("/"))
            if not is_inside(target, root):
                raise HTTPException(400, f"Invalid path: {clean}")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(normalized, encoding="utf-8", newline="\n")
            idx.upsert_file(clean, normalized)
            saved.append(clean)
        registry.put(idx)
    return {"ok": True, "repo": idx.name, "saved": saved, "count": len(saved)}


@app.post("/api/repos/{name}/run-tests")
def run_tests_endpoint(name: str):
    idx = _get(name)
    root, _ = _resolve_repo_root(idx, ensure_writable=False)
    if root is None:
        raise HTTPException(404, "Repository files not found on disk.")
    return run_repo_tests(root)


@app.get("/api/repos/{name}/download")
def download_repo_zip(name: str):
    idx = _get(name)
    root, _ = _resolve_repo_root(idx, ensure_writable=True)
    if root is None or not root.is_dir():
        raise HTTPException(404, "Repository files are not available on disk.")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
            for fname in sorted(filenames):
                fpath = Path(dirpath) / fname
                if fpath.is_symlink() or not is_inside(fpath, root) or is_sensitive_file(fpath):
                    continue
                rel = fpath.relative_to(root).as_posix()
                try:
                    if fpath.stat().st_size <= 5_000_000:
                        zf.write(fpath, arcname=f"{idx.name}/{rel}")
                except OSError:
                    continue
    headers = {"Content-Disposition": f'attachment; filename="{idx.name}.zip"'}
    return Response(content=buf.getvalue(), media_type="application/zip", headers=headers)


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


def _active_selection(body: AskIn) -> Optional[Tuple[int, int]]:
    if body.sel_start is not None and body.sel_end is not None:
        return (min(body.sel_start, body.sel_end), max(body.sel_start, body.sel_end))
    if body.sel_start is not None:
        return (body.sel_start, body.sel_start)
    return None


@app.post("/api/ask")
def ask(body: AskIn):
    if body.mode not in MODES:
        raise HTTPException(400, f"mode must be one of {MODES}")
    idx = _get(body.repo)
    t0 = time.perf_counter()
    filt = body.filters.to_filters()
    repo_paths = {c.path for c in idx.chunks}
    repo_symbols = {c.symbol for c in idx.chunks if c.symbol_type in ("function", "method", "class")}
    qa = analyze_query(body.question, repo_paths, repo_symbols)
    explicit_path = qa.files[0] if qa.files else _explicit_file(idx, body.question)
    active_valid = body.active_file if (body.active_file and any(c.path == body.active_file for c in idx.chunks)) else None
    if explicit_path:
        _remember_file(body.session_id, idx.name, explicit_path)
    elif active_valid:
        _remember_file(body.session_id, idx.name, active_valid)
    route = qa.intent
    rng = qa.line_range or (_active_selection(body) if not explicit_path and active_valid else None)
    hist = [{"role": m.role, "content": m.content} for m in body.history]

    if route == "general_concept":
        t_retrieval = (time.perf_counter() - t0) * 1000
        hits = []
        result = general_concept(body.question, history=hist)
    elif route == "overview":
        allowed_chunks = [c for c in idx.chunks if filt.allows(c)]
        t_retrieval = (time.perf_counter() - t0) * 1000
        result, hits = repo_overview(idx.name, body.question, allowed_chunks, history=hist)
    elif route == "scope":
        allowed_chunks = [c for c in idx.chunks if filt.allows(c)]
        hits = search(idx, body.question, body.mode, body.k, filt)
        t_retrieval = (time.perf_counter() - t0) * 1000
        focus_path = explicit_path or active_valid
        focus_lines = _file_lines(idx, focus_path) if focus_path else None
        result, hits = better_scope(idx.name, body.question, allowed_chunks, hits, focus_path, focus_lines, history=hist)
    elif route in ("improve", "code_edit"):
        hits = search(idx, body.question, body.mode, body.k, filt)
        t_retrieval = (time.perf_counter() - t0) * 1000
        focus_path = explicit_path or active_valid or (hits[0].chunk.path if hits else None)
        focus_lines = _file_lines(idx, focus_path) if focus_path else None
        if focus_path and not any(h.chunk.path == focus_path for h in hits):
            extra = [Hit(c, 1.0, 1) for c in idx.chunks if c.path == focus_path][:2]
            hits = extra + hits
            for rank_i, h_item in enumerate(hits, 1):
                h_item.rank = rank_i
        result = improve_code(body.question, hits, focus_path, focus_lines, rng, history=hist)
    else:
        q_rng = line_range(body.question)
        target_path = explicit_path or (_last_file.get((body.session_id or "default", idx.name)) if q_rng else None)
        if q_rng and not target_path:
            t_retrieval = (time.perf_counter() - t0) * 1000
            hits = []
            result = {
                "answer": f"Please mention which file you want lines {q_rng[0]}-{q_rng[1]} from (e.g. `app/server.py L{q_rng[0]}-L{q_rng[1]}`).",
                "generator": "direct",
            }
        elif q_rng and target_path and wants_raw_lines(body.question):
            t_retrieval = (time.perf_counter() - t0) * 1000
            lines = _file_lines(idx, target_path)
            hits = [Hit(c, 1.0, 1) for c in idx.chunks if c.path == target_path][:1]
            if lines:
                result = {"answer": format_raw_lines(target_path, lines, q_rng[0], q_rng[1]), "generator": "direct"}
            else:
                result = {"answer": f"Could not read `{target_path}`.", "generator": "direct"}
        else:
            hits = search(idx, body.question, body.mode, body.k, filt)
            t_retrieval = (time.perf_counter() - t0) * 1000
            result = None
            if route == "walkthrough":
                path = target_path or active_valid or (hits[0].chunk.path if hits else None)
                if path:
                    _remember_file(body.session_id, idx.name, path)
                lines = _file_lines(idx, path) if path else None
                if lines:
                    start, end = q_rng or (1, len(lines))
                    try:
                        result = {"answer": walkthrough(path, lines, start, end), "generator": f"ollama:{OLLAMA_MODEL} (walkthrough)"}
                    except Exception as exc:
                        result = {"answer": f"(LLM call failed: {type(exc).__name__}: {exc})", "generator": "error"}
            if result is None:
                result = answer(body.question, hits, history=hist)
    latency = (time.perf_counter() - t0) * 1000
    hide_src = (route == "general_concept") or should_hide_sources(result.get("answer", ""), hits)
    shown_hits = [] if hide_src else hits
    feedback.log_query(idx.name, body.question, body.mode, latency, len(shown_hits), result["generator"])
    return {
        **result,
        "citations": [h.to_dict() for h in shown_hits],
        "hide_sources": hide_src,
        "intent": route,
        "target_file": explicit_path or active_valid or (shown_hits[0].chunk.path if shown_hits else None),
        "retrieval_ms": round(t_retrieval, 1),
        "latency_ms": round(latency, 1),
        "warnings": sorted({f for h in shown_hits for f in h.chunk.flags}),
    }


@app.post("/api/ask/stream")
def ask_stream(body: AskIn):
    if body.mode not in MODES:
        raise HTTPException(400, f"mode must be one of {MODES}")
    idx = _get(body.repo)
    t0 = time.perf_counter()
    filt = body.filters.to_filters()
    repo_paths = {c.path for c in idx.chunks}
    repo_symbols = {c.symbol for c in idx.chunks if c.symbol_type in ("function", "method", "class")}
    qa = analyze_query(body.question, repo_paths, repo_symbols)
    explicit_path = qa.files[0] if qa.files else _explicit_file(idx, body.question)
    active_valid = body.active_file if (body.active_file and any(c.path == body.active_file for c in idx.chunks)) else None
    if explicit_path:
        _remember_file(body.session_id, idx.name, explicit_path)
    elif active_valid:
        _remember_file(body.session_id, idx.name, active_valid)
    route = qa.intent

    def _sse(event: str, payload: dict) -> str:
        return f"event: {event}\ndata: {json.dumps(payload)}\n\n"

    def event_gen():
        nonlocal route
        # Flush initial status immediately so the browser shows the loading spinner right away
        yield _sse("status", {"stage": "Searching codebase…"})

        q_rng = line_range(body.question)
        sel_rng = q_rng or (_active_selection(body) if not explicit_path and active_valid else None)
        target_path = explicit_path or (_last_file.get((body.session_id or "default", idx.name)) if q_rng else None)
        generator = f"ollama:{OLLAMA_MODEL}"
        hits = []
        tok_iter = None
        fallback_fn = None

        hist = [{"role": m.role, "content": m.content} for m in body.history]
        vm = body.voice_mode
        if route == "general_concept":
            t_retrieval = (time.perf_counter() - t0) * 1000
            generator = f"ollama:{OLLAMA_MODEL} (concept)"
            hits = []
            tok_iter = stream_general_concept(body.question, history=hist, voice_mode=vm)
        elif route == "overview":
            allowed_chunks = [c for c in idx.chunks if filt.allows(c)]
            t_retrieval = (time.perf_counter() - t0) * 1000
            tok_iter, generator, hits = stream_repo_overview(idx.name, body.question, allowed_chunks, history=hist, voice_mode=vm)
            fallback_fn = lambda: extractive_repo_overview(idx.name, allowed_chunks, hits)
        elif route == "scope":
            allowed_chunks = [c for c in idx.chunks if filt.allows(c)]
            hits = search(idx, body.question, body.mode, body.k, filt)
            t_retrieval = (time.perf_counter() - t0) * 1000
            focus_path = explicit_path or active_valid
            focus_lines = _file_lines(idx, focus_path) if focus_path else None
            tok_iter, generator, hits = stream_better_scope(idx.name, body.question, allowed_chunks, hits, focus_path, focus_lines, history=hist, voice_mode=vm)
            fallback_fn = lambda: extractive_answer(body.question, hits)
        elif route in ("improve", "code_edit"):
            hits = search(idx, body.question, body.mode, body.k, filt)
            t_retrieval = (time.perf_counter() - t0) * 1000
            focus_path = explicit_path or active_valid or (hits[0].chunk.path if hits else None)
            focus_lines = _file_lines(idx, focus_path) if focus_path else None
            if focus_path and not any(h.chunk.path == focus_path for h in hits):
                extra = [Hit(c, 1.0, 1) for c in idx.chunks if c.path == focus_path][:2]
                hits = extra + hits
                for rank_i, h_item in enumerate(hits, 1):
                    h_item.rank = rank_i
            generator = f"ollama:{OLLAMA_MODEL} ({route})"
            tok_iter = stream_improve_code(body.question, hits, focus_path, focus_lines, sel_rng, history=hist, voice_mode=vm)
            fallback_fn = lambda: extractive_answer(body.question, hits)
        elif q_rng and not target_path:
            t_retrieval = (time.perf_counter() - t0) * 1000
            generator = "direct"
            tok_iter = iter([f"Please mention which file you want lines {q_rng[0]}-{q_rng[1]} from (e.g. `app/server.py L{q_rng[0]}-L{q_rng[1]}`)."])
        elif q_rng and target_path and wants_raw_lines(body.question):
            t_retrieval = (time.perf_counter() - t0) * 1000
            lines = _file_lines(idx, target_path)
            hits = [Hit(c, 1.0, 1) for c in idx.chunks if c.path == target_path][:1]
            generator = "direct"
            text = format_raw_lines(target_path, lines, q_rng[0], q_rng[1]) if lines else f"Could not read `{target_path}`."
            tok_iter = iter([text])
        else:
            hits = search(idx, body.question, body.mode, body.k, filt)
            t_retrieval = (time.perf_counter() - t0) * 1000
            if route == "walkthrough":
                path = target_path or active_valid or (hits[0].chunk.path if hits else None)
                if path:
                    _remember_file(body.session_id, idx.name, path)
                lines = _file_lines(idx, path) if path else None
                if lines:
                    start, end = q_rng or (1, len(lines))
                    generator = f"ollama:{OLLAMA_MODEL} (walkthrough)"
                    tok_iter = stream_walkthrough(path, lines, start, end)
            if tok_iter is None:
                tok_iter = stream_answer(body.question, hits, history=hist, voice_mode=vm)
                fallback_fn = lambda: extractive_answer(body.question, hits)

        yield _sse("meta", {
            "citations": [h.to_dict() for h in hits],
            "warnings": sorted({f for h in hits for f in h.chunk.flags}),
            "generator": generator,
            "retrieval_ms": round(t_retrieval, 1),
            "stage": "Generating response…",
        })

        collected: list[str] = []
        try:
            for tok in tok_iter:
                collected.append(tok)
                yield _sse("token", {"t": tok})
        except Exception as exc:
            generator = "extractive"
            if fallback_fn:
                err_tok = f"(LLM call failed: {type(exc).__name__}: {exc}; showing extractive answer)\n\n{fallback_fn()}"
            else:
                err_tok = f"\n\n(LLM call failed: {type(exc).__name__}: {exc})"
            collected.append(err_tok)
            yield _sse("token", {"t": err_tok})

        full_text = "".join(collected)
        hide_src = (route == "general_concept") or should_hide_sources(full_text, hits)
        latency = (time.perf_counter() - t0) * 1000
        feedback.log_query(idx.name, body.question, body.mode, latency, 0 if hide_src else len(hits), generator)
        resolved_target = explicit_path or active_valid or (hits[0].chunk.path if hits else None)
        yield _sse("done", {
            "latency_ms": round(latency, 1),
            "generator": generator,
            "hide_sources": hide_src,
            "intent": route,
            "target_file": None if hide_src else resolved_target,
        })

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


@app.post("/api/stt/record/start")
def stt_record_start():
    try:
        return start_native_recording()
    except Exception as e:
        raise HTTPException(500, f"Could not access system microphone: {e}")


@app.post("/api/stt/record/stop")
def stt_record_stop():
    try:
        return stop_native_recording()
    except Exception as e:
        raise HTTPException(500, f"Transcription failed: {e}")


@app.get("/api/system")
def system_stats():
    return get_system_stats()


@app.get("/api/dashboard")
def dashboard():
    report_path = REPORTS_DIR / "retrieval_report.json"
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else None
    return {"feedback": feedback.stats(), "eval": report, "repos": registry.names()}
