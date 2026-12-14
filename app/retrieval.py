"""Retrieval pipeline: vector search, BM25, hybrid fusion, reranking, filters.

modes:
  vector         - cosine similarity between question and chunk embeddings
  bm25           - keyword scoring (good at exact identifiers like `verify_token`)
  hybrid         - Reciprocal Rank Fusion (RRF) of vector + BM25 rankings
  hybrid_rerank  - hybrid candidates re-scored by a cross-encoder that reads
                   the question and the chunk together (slower, more precise)
"""

from __future__ import annotations

import fnmatch
import re
from dataclasses import dataclass
from typing import Dict, List, Optional

import numpy as np

from .chunker import Chunk
from .index import RepoIndex, code_tokenize, embed, get_reranker

MODES = ("vector", "bm25", "hybrid", "hybrid_rerank")
RRF_K = 60
CANDIDATES = 30
SECONDARY_ROOTS = {
    "third_party", "3rdparty", "vendor", "vendors", "external", "extern",
    "deps", "submodules", "site-packages", "models", "checkpoints",
    "weights", "outputs", "output", "runs", "logs",
}


LOCKFILES = {"package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock", "composer.lock", "cargo.lock"}


def is_secondary_path(path: str) -> bool:
    top = path.split("/", 1)[0].lower() if "/" in path else ""
    base = path.rsplit("/", 1)[-1].lower()
    return top in SECONDARY_ROOTS or base in LOCKFILES


@dataclass
class Filters:
    language: Optional[str] = None
    path_glob: Optional[str] = None  # e.g. "bookshelf/*" or "*.md"
    symbol_type: Optional[str] = None  # function | method | class | module | doc_section | block
    docs_only: bool = False
    code_only: bool = False

    def allows(self, c: Chunk) -> bool:
        if self.language and c.language != self.language:
            return False
        if self.symbol_type and c.symbol_type != self.symbol_type:
            return False
        if self.path_glob and not (fnmatch.fnmatch(c.path, self.path_glob) or c.path.startswith(self.path_glob.rstrip("*"))):
            return False
        if self.docs_only and not c.is_doc:
            return False
        if self.code_only and c.is_doc:
            return False
        return True


@dataclass
class Hit:
    chunk: Chunk
    score: float
    rank: int = 0

    def to_dict(self) -> dict:
        c = self.chunk
        return {
            "rank": self.rank, "score": round(float(self.score), 4), "path": c.path, "symbol": c.symbol,
            "symbol_type": c.symbol_type, "language": c.language, "start_line": c.start_line,
            "end_line": c.end_line, "content": c.content, "flags": c.flags,
        }


def _allowed_ids(idx: RepoIndex, filters: Optional[Filters]) -> np.ndarray:
    if not filters:
        return np.arange(len(idx.chunks))
    return np.array([i for i, c in enumerate(idx.chunks) if filters.allows(c)], dtype=int)


def vector_ranking(idx: RepoIndex, query: str, allowed: np.ndarray, n: int, qv: Optional[np.ndarray] = None) -> List[tuple]:
    if qv is None:
        qv = embed([query])
    # The repos are small, so search everything and filter afterwards.
    scores, ids = idx.vectors.search(qv, len(idx.chunks))
    allowed_set = set(allowed.tolist())
    out = [(int(i), float(s)) for s, i in zip(scores[0], ids[0]) if int(i) in allowed_set]
    return out[:n]


def bm25_ranking(idx: RepoIndex, query: str, allowed: np.ndarray, n: int) -> List[tuple]:
    if not idx.bm25:
        return []
    scores = idx.bm25.get_scores(code_tokenize(query))
    order = sorted(allowed.tolist(), key=lambda i: -scores[i])
    return [(i, float(scores[i])) for i in order[:n] if scores[i] > 0]


def rrf(rankings: List[List[tuple]], k: int = RRF_K) -> List[tuple]:
    """Reciprocal Rank Fusion: score = sum over rankings of 1 / (k + rank)."""
    fused: Dict[int, float] = {}
    for ranking in rankings:
        for rank, (i, _) in enumerate(ranking, 1):
            fused[i] = fused.get(i, 0.0) + 1.0 / (k + rank)
    return sorted(fused.items(), key=lambda kv: -kv[1])


def rerank(idx: RepoIndex, query: str, candidates: List[tuple], n: int) -> List[tuple]:
    if not candidates:
        return []
    pairs = [(query, idx.chunks[i].embed_text()[:4000]) for i, _ in candidates]
    scores = get_reranker().predict(pairs, show_progress_bar=False)
    # Small tie-breaker toward the fused rank without overpowering [0, 1] reranker probabilities.
    scored = [(i, float(s) + 0.05 / (1 + r)) for r, ((i, _), s) in enumerate(zip(candidates, scores))]
    return sorted(scored, key=lambda kv: -kv[1])[:n]


def search(idx: RepoIndex, query: str, mode: str = "hybrid_rerank", k: int = 8,
           filters: Optional[Filters] = None) -> List[Hit]:
    if mode not in MODES:
        raise ValueError(f"mode must be one of {MODES}")
    allowed = _allowed_ids(idx, filters)
    if len(allowed) == 0:
        return []
    if mode == "vector":
        try:
            ranked = vector_ranking(idx, query, allowed, k)
        except Exception:
            ranked = bm25_ranking(idx, query, allowed, k)
    elif mode == "bm25":
        ranked = bm25_ranking(idx, query, allowed, k)
    else:
        try:
            qv = embed([query])
            lists = [vector_ranking(idx, query, allowed, CANDIDATES, qv=qv), bm25_ranking(idx, query, allowed, CANDIDATES)]
            primary_allowed = np.array([i for i in allowed.tolist() if not is_secondary_path(idx.chunks[i].path)], dtype=int)
            if 0 < len(primary_allowed) < len(allowed):
                lists.append(vector_ranking(idx, query, primary_allowed, CANDIDATES, qv=qv))
                lists.append(bm25_ranking(idx, query, primary_allowed, CANDIDATES))
            fused = rrf(lists)
        except Exception:
            fused = bm25_ranking(idx, query, allowed, CANDIDATES)
        ranked = rerank(idx, query, fused[:18], k) if mode == "hybrid_rerank" else fused[:k]
    return [Hit(idx.chunks[i], s, r) for r, (i, s) in enumerate(ranked, 1)]


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def locate(idx: RepoIndex, query: str, k: int = 8, filters: Optional[Filters] = None) -> List[Hit]:
    """'Where is X implemented?' - exact/partial symbol-name matches first, then semantic hits.

    Docs are excluded because the user wants the implementation.
    """
    f = filters or Filters()
    f.code_only = True
    words = re.findall(r"[A-Za-z_][A-Za-z0-9_.]*", query)
    stop = {"where", "is", "the", "implemented", "defined", "how", "what", "does", "function", "class", "method", "a", "of", "in"}
    terms = [_norm(w) for w in words if w.lower() not in stop and len(w) > 2]
    exact, partial = [], []
    for c in idx.chunks:
        if not f.allows(c) or c.symbol_type == "module":
            continue
        name = _norm(c.symbol)
        leaf = _norm(c.symbol.rsplit(".", 1)[-1])
        if any(t == name or t == leaf for t in terms):
            exact.append(c)
        elif any(t and t in name for t in terms):
            partial.append(c)
    hits = [Hit(c, 2.0) for c in exact] + [Hit(c, 1.0) for c in partial]
    seen = {h.chunk.chunk_id for h in hits}
    for h in search(idx, query, "hybrid_rerank", k, f):
        if h.chunk.chunk_id not in seen:
            hits.append(h)
            seen.add(h.chunk.chunk_id)
    hits = hits[:k]
    for r, h in enumerate(hits, 1):
        h.rank = r
    return hits
