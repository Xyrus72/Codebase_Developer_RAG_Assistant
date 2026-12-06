"""Retrieval-quality benchmark.

Indexes sample_repo from scratch, runs every question in eval/benchmark.json
through each retrieval mode, and writes:
  reports/retrieval_report.md    (human-readable)
  reports/retrieval_report.json  (read by the dashboard)

Metrics (computed per question, then averaged):
  recall@k       1 if an expected chunk is in the top k results, else 0
                 (with one relevant answer per question this equals hit@k)
  mrr@10         1 / rank of the first expected chunk (0 if not in the top 10)
  file_recall@5  like recall@5 but only the file has to match (looser)

Usage:  python eval/run_eval.py [--modes vector bm25 hybrid hybrid_rerank]
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.config import REPORTS_DIR, SAMPLE_REPO  # noqa: E402
from app.index import RepoIndex  # noqa: E402
from app.ingest import load_chunks  # noqa: E402
from app.retrieval import MODES, search  # noqa: E402

KS = (1, 3, 5, 10)


def matches(hit, exp: dict) -> bool:
    c = hit.chunk
    if c.path != exp["path"]:
        return False
    return "symbol" not in exp or c.symbol == exp["symbol"]


def first_rank(hits, expected, file_only=False) -> int | None:
    for r, h in enumerate(hits, 1):
        for e in expected:
            if (h.chunk.path == e["path"]) if file_only else matches(h, e):
                return r
    return None


def evaluate(idx: RepoIndex, questions: list, mode: str) -> dict:
    rows, latencies = [], []
    search(idx, "warm up", mode, 3)  # load models before timing
    for q in questions:
        t0 = time.perf_counter()
        hits = search(idx, q["question"], mode, k=10)
        latencies.append((time.perf_counter() - t0) * 1000)
        rank = first_rank(hits, q["expected"])
        frank = first_rank(hits, q["expected"], file_only=True)
        rows.append({
            "id": q["id"], "category": q["category"], "question": q["question"], "rank": rank,
            "top3": [f"{h.chunk.path}::{h.chunk.symbol}" for h in hits[:3]],
            **{f"recall@{k}": int(rank is not None and rank <= k) for k in KS},
            "mrr@10": 1.0 / rank if rank else 0.0,
            "file_recall@5": int(frank is not None and frank <= 5),
        })
    keys = [f"recall@{k}" for k in KS] + ["mrr@10", "file_recall@5"]
    avg = lambda rs, key: round(sum(r[key] for r in rs) / len(rs), 4)  # noqa: E731
    cats = sorted({r["category"] for r in rows})
    return {
        "mode": mode,
        "metrics": {k: avg(rows, k) for k in keys},
        "by_category": {c: {k: avg([r for r in rows if r["category"] == c], k) for k in keys} for c in cats},
        "avg_latency_ms": round(sum(latencies) / len(latencies), 1),
        "per_question": rows,
    }


def write_markdown(report: dict, path: Path) -> None:
    modes = report["modes"]
    keys = list(modes[0]["metrics"].keys())
    L = [
        "# Retrieval-quality report", "",
        f"Generated {report['generated_at']} by `python eval/run_eval.py`.", "",
        f"* Repository: `{report['repo']}` ({report['index']['files_indexed']} files, {report['index']['chunks']} chunks)",
        f"* Questions: {report['n_questions']} (see `eval/benchmark.json`)",
        f"* Embedding model: `{report['embed_model']}`; reranker: `{report['rerank_model']}`", "",
        "## Overall", "",
        "| Mode | " + " | ".join(keys) + " | avg latency (ms) |",
        "|---|" + "---:|" * (len(keys) + 1),
    ]
    for m in modes:
        L.append(f"| {m['mode']} | " + " | ".join(f"{m['metrics'][k]:.3f}" for k in keys) + f" | {m['avg_latency_ms']} |")
    L += ["", "## Recall@5 by question category", "",
          "| Category | " + " | ".join(m["mode"] for m in modes) + " |", "|---|" + "---:|" * len(modes)]
    for c in modes[0]["by_category"]:
        L.append(f"| {c} | " + " | ".join(f"{m['by_category'][c]['recall@5']:.2f}" for m in modes) + " |")
    L += ["", "## Rank of the first correct result per question", "",
          "`-` means not found in the top 10.", "",
          "| ID | Question | " + " | ".join(m["mode"] for m in modes) + " |", "|---|---|" + "---:|" * len(modes)]
    for i, q in enumerate(modes[0]["per_question"]):
        ranks = [m["per_question"][i]["rank"] for m in modes]
        L.append(f"| {q['id']} | {q['question']} | " + " | ".join(str(r) if r else "-" for r in ranks) + " |")
    best = max(modes, key=lambda m: m["metrics"]["mrr@10"])
    L += ["", "## Reading the results", "",
          f"* Best MRR@10: **{best['mode']}** ({best['metrics']['mrr@10']:.3f}).",
          "* BM25 is strong when the question contains an identifier (`verify_token`), weak on paraphrases.",
          "* Vector search handles paraphrases (\"not returned on time\" -> overdue) but can miss exact names.",
          "* Hybrid (Reciprocal Rank Fusion) merges both rankings. When BM25 is much weaker than vector search on",
          "  a question set (many paraphrased questions), equal-weight fusion can pull good vector hits down;",
          "  compare the `hybrid` row with `vector` above to see whether that happened in this run.",
          "* The cross-encoder reranker reads question and code together and mainly improves the top-1/top-3 order,",
          "  at the cost of extra latency.",
          "* The benchmark is small (one sample repo), so a difference of one question is about 4 percentage points.", ""]
    path.write_text("\n".join(L), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--modes", nargs="+", default=list(MODES))
    args = ap.parse_args()
    bench = json.loads((ROOT / "eval" / "benchmark.json").read_text(encoding="utf-8"))
    print("Indexing sample_repo ...")
    chunks, ingest_report = load_chunks(SAMPLE_REPO, bench["repo"], str(SAMPLE_REPO))
    idx = RepoIndex.build(chunks, ingest_report)
    from app.config import EMBED_MODEL, RERANK_MODEL
    results = []
    for mode in args.modes:
        print(f"Evaluating {mode} ...")
        results.append(evaluate(idx, bench["questions"], mode))
        print("   ", results[-1]["metrics"])
    report = {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"), "repo": bench["repo"],
        "n_questions": len(bench["questions"]), "embed_model": EMBED_MODEL, "rerank_model": RERANK_MODEL,
        "index": {"files_indexed": ingest_report.files_indexed, "chunks": ingest_report.chunks}, "modes": results,
    }
    (REPORTS_DIR / "retrieval_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    write_markdown(report, REPORTS_DIR / "retrieval_report.md")
    print(f"Wrote {REPORTS_DIR / 'retrieval_report.md'}")


if __name__ == "__main__":
    main()
