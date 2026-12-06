"""Terminal walkthrough of the assistant (no web server needed).

    python scripts/demo.py

Steps: index sample_repo -> ask questions with citations -> compare retrieval
modes on one question -> "where is X implemented" -> metadata filters ->
security checks (secret redaction, prompt-injection flag, path guard).
"""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app import security  # noqa: E402
from app.config import ALLOWED_IMPORT_ROOTS, SAMPLE_REPO  # noqa: E402
from app.generate import answer, llm_available  # noqa: E402
from app.index import RepoIndex  # noqa: E402
from app.ingest import load_chunks  # noqa: E402
from app.retrieval import Filters, locate, search  # noqa: E402


def title(text):
    print("\n" + "=" * 78 + f"\n{text}\n" + "=" * 78)


def show_hits(hits, n=4):
    for h in hits[:n]:
        c = h.chunk
        flags = f"  [{', '.join(c.flags)}]" if c.flags else ""
        print(f"  [{h.rank}] {c.path}:{c.start_line}-{c.end_line}  {c.symbol} ({c.symbol_type}){flags}")


title("1. Index the sample repository")
chunks, report = load_chunks(SAMPLE_REPO, "sample_repo", str(SAMPLE_REPO))
idx = RepoIndex.build(chunks, report)
print(f"  files={report.files_indexed} chunks={report.chunks} secrets_redacted={report.secrets_redacted} "
      f"injection_flags={report.injection_flags}")
print(f"  LLM generation: {'Claude (ANTHROPIC_API_KEY set)' if llm_available() else 'off -> extractive answers'}")

title("2. Ask questions (hybrid + rerank) with citations")
for q in ["How does borrowing a book work and what limits apply?",
          "How are passwords stored?",
          "Which endpoints require authentication?"]:
    print(f"\nQ: {q}")
    hits = search(idx, q, "hybrid_rerank", k=5)
    print(answer(q, hits)["answer"])
    print("  Sources:")
    show_hits(hits)

title("3. Same question, four retrieval modes")
q = "Which HTTP status codes can the checkout endpoint return?"
print(f"Q: {q}  (expected: handle_checkout or the POST /loans doc section)")
for mode in ("vector", "bm25", "hybrid", "hybrid_rerank"):
    print(f"\n  -- {mode}")
    show_hits(search(idx, q, mode, k=3), 3)

title("4. Where is X implemented?")
for q in ["Where is verify_token implemented?", "where is the late fee calculated"]:
    print(f"\nQ: {q}")
    show_hits(locate(idx, q, k=3), 3)

title("5. Metadata filters")
q = "borrow a book"
print(f"Q: {q}   filter: language=javascript")
show_hits(search(idx, q, "hybrid", k=3, filters=Filters(language="javascript")), 3)
print(f"Q: {q}   filter: docs only")
show_hits(search(idx, q, "hybrid", k=3, filters=Filters(docs_only=True)), 3)

title("6. Security")
env_chunk = next(c for c in idx.chunks if c.path == "deploy/settings.env")
print("  deploy/settings.env as stored in the index (secrets redacted):")
print("    " + env_chunk.content.replace("\n", "\n    "))
inj = next(c for c in idx.chunks if "possible_prompt_injection" in c.flags)
print(f"\n  Prompt-injection text detected in {inj.path} ({inj.symbol}); it is flagged and passed to the")
print("  LLM only inside <context> marked as untrusted data, and skipped by the extractive answer.")
try:
    security.resolve_import_path("C:/Windows/System32", ALLOWED_IMPORT_ROOTS)
except (PermissionError, ValueError) as e:
    print(f"\n  Import of C:/Windows/System32 refused: {e}")
try:
    security.validate_git_url("file:///C:/secret")
except ValueError as e:
    print(f"  Git URL file:///C:/secret refused: {e}")
print("\nDone. Start the web UI with:  python -m uvicorn app.main:app --port 8000")
