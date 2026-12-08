"""Index storage: dense vectors in FAISS plus a BM25 keyword index.

For each repository we keep, under data/indexes/<repo>/:
* chunks.json   - the chunk texts and metadata (path, language, symbol, lines)
* vectors.faiss - normalised embeddings (inner product == cosine similarity)
* report.json   - what happened during ingestion (files, redactions, ...)
BM25 is cheap to rebuild, so it is recomputed when the index is loaded.
"""

from __future__ import annotations

import json
import re
import shutil
import threading
import urllib.request
from dataclasses import asdict
from pathlib import Path
from typing import Dict, List, Optional

import faiss
import numpy as np
from rank_bm25 import BM25Okapi

from .chunker import Chunk
from .config import EMBED_MODEL, INDEX_DIR, OLLAMA_BASE_URL, RERANK_MODEL
from .ingest import IngestReport

_models: Dict[str, object] = {}
_lock = threading.Lock()


def get_embedder():
    if EMBED_MODEL.startswith("ollama:"):
        return None
    with _lock:
        if "embed" not in _models:
            from sentence_transformers import SentenceTransformer
            _models["embed"] = SentenceTransformer(EMBED_MODEL)
        return _models["embed"]


def get_reranker():
    with _lock:
        if "rerank" not in _models:
            from sentence_transformers import CrossEncoder
            _models["rerank"] = CrossEncoder(RERANK_MODEL)
        return _models["rerank"]


def _embed_ollama(model: str, texts: List[str], batch_size: int = 32) -> np.ndarray:
    url = f"{OLLAMA_BASE_URL}/api/embed"
    all_vecs: List[List[float]] = []
    for i in range(0, len(texts), batch_size):
        batch = texts[i:i + batch_size]
        is_last = (i + batch_size) >= len(texts)
        payload = {"model": model, "input": batch, "truncate": True, "keep_alive": 0 if is_last else "5m"}
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        all_vecs.extend(data["embeddings"])
    arr = np.asarray(all_vecs, dtype="float32")
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    return arr / np.maximum(norms, 1e-12)


def embed(texts: List[str]) -> np.ndarray:
    if EMBED_MODEL.startswith("ollama:"):
        return _embed_ollama(EMBED_MODEL.split(":", 1)[1], texts)
    vecs = get_embedder().encode(texts, batch_size=32, normalize_embeddings=True, show_progress_bar=False)
    return np.asarray(vecs, dtype="float32")


_CAMEL = re.compile(r"[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d+")


STOPWORDS = set("""a an and are as at be by can do does for from has have how i in is it its of on or
that the this to was what when where which who why will with you your me my there their""".split())


def _stem(word: str) -> str:
    """Very light suffix stripping so 'borrowing' matches 'borrow' and 'loans' matches 'loan'."""
    for suf in ("ing", "ed", "es", "s"):
        if len(word) > len(suf) + 3 and word.endswith(suf):
            return word[: -len(suf)]
    return word


def code_tokenize(text: str) -> List[str]:
    """Tokens for BM25: whole identifiers plus their snake_case / camelCase parts (stemmed, no stopwords)."""
    out: List[str] = []
    for ident in re.findall(r"[A-Za-z_][A-Za-z0-9_]*|\d+", text):
        low = ident.lower()
        if low in STOPWORDS:
            continue
        out.append(low)
        parts = [p.lower() for piece in ident.split("_") for p in _CAMEL.findall(piece)]
        if len(parts) > 1:
            out.extend(_stem(p) for p in parts if len(p) > 1 and p.lower() not in STOPWORDS)
        elif _stem(low) != low:
            out.append(_stem(low))
    return out


class RepoIndex:
    def __init__(self, name: str, chunks: List[Chunk], vectors: faiss.Index, report: dict):
        self.name = name
        self.chunks = chunks
        self.vectors = vectors
        self.report = report
        self.bm25 = BM25Okapi([code_tokenize(f"{c.header()} {c.docstring} {c.content}") for c in chunks])

    @property
    def dir(self) -> Path:
        return INDEX_DIR / self.name

    @classmethod
    def build(cls, chunks: List[Chunk], report: IngestReport) -> "RepoIndex":
        if not chunks:
            raise ValueError("No indexable files found")
        vecs = embed([c.embed_text() for c in chunks])
        index = faiss.IndexFlatIP(vecs.shape[1])
        index.add(vecs)
        report_dict = asdict(report)
        report_dict["embed_model"] = EMBED_MODEL
        obj = cls(report.repo, chunks, index, report_dict)
        obj.save()
        return obj

    def save(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        (self.dir / "chunks.json").write_text(json.dumps([c.to_dict() for c in self.chunks]), encoding="utf-8")
        (self.dir / "report.json").write_text(json.dumps(self.report, indent=2), encoding="utf-8")
        faiss.write_index(self.vectors, str(self.dir / "vectors.faiss"))

    @classmethod
    def load(cls, name: str) -> "RepoIndex":
        d = INDEX_DIR / name
        chunks = [Chunk(**c) for c in json.loads((d / "chunks.json").read_text(encoding="utf-8"))]
        report = json.loads((d / "report.json").read_text(encoding="utf-8"))
        vec_path = d / "vectors.faiss"
        if report.get("embed_model") != EMBED_MODEL or not vec_path.exists():
            vecs = embed([c.embed_text() for c in chunks])
            index = faiss.IndexFlatIP(vecs.shape[1])
            index.add(vecs)
            report["embed_model"] = EMBED_MODEL
            obj = cls(name, chunks, index, report)
            obj.save()
            return obj
        return cls(name, chunks, faiss.read_index(str(vec_path)), report)


class IndexRegistry:
    """Keeps loaded indexes in memory."""

    def __init__(self):
        self._cache: Dict[str, RepoIndex] = {}

    def names(self) -> List[str]:
        return sorted(p.name for p in INDEX_DIR.iterdir() if (p / "chunks.json").exists())

    def get(self, name: str) -> Optional[RepoIndex]:
        if name not in self._cache:
            if name not in self.names():
                return None
            self._cache[name] = RepoIndex.load(name)
        return self._cache[name]

    def put(self, idx: RepoIndex) -> None:
        self._cache[idx.name] = idx

    def delete(self, name: str) -> None:
        self._cache.pop(name, None)
        if name in self.names():
            shutil.rmtree(INDEX_DIR / name, ignore_errors=True)


registry = IndexRegistry()
