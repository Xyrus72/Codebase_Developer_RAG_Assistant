"""Central configuration. Everything can be overridden with environment variables."""

import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("CODERAG_DATA_DIR", PROJECT_ROOT / "data"))
INDEX_DIR = DATA_DIR / "indexes"
CLONE_DIR = DATA_DIR / "clones"
UPLOAD_DIR = DATA_DIR / "uploads"  # folders picked in the browser (plus button) are stored here
FEEDBACK_DB = DATA_DIR / "feedback.db"
REPORTS_DIR = PROJECT_ROOT / "reports"
SAMPLE_REPO = PROJECT_ROOT / "sample_repo"

# Local folders may only be imported from inside these roots (path-traversal guard).
_default_roots = [str(PROJECT_ROOT), str(Path.home())]
ALLOWED_IMPORT_ROOTS = [
    Path(p).resolve()
    for p in os.environ.get("CODERAG_ALLOWED_ROOTS", os.pathsep.join(_default_roots)).split(os.pathsep)
    if p.strip()
]

OLLAMA_BASE_URL = os.environ.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
EMBED_MODEL = os.environ.get("CODERAG_EMBED_MODEL", "ollama:bge-m3:latest")
RERANK_MODEL = os.environ.get("CODERAG_RERANK_MODEL", "cross-encoder/ms-marco-MiniLM-L-6-v2")
CLAUDE_MODEL = os.environ.get("CODERAG_CLAUDE_MODEL", "claude-opus-5-5")

MAX_FILE_BYTES = 200_000
MAX_FILES = 3000
FALLBACK_CHUNK_LINES = 60
FALLBACK_CHUNK_OVERLAP = 10
MAX_SYMBOL_LINES = 120  # longer functions/classes are split into windows

for d in (DATA_DIR, INDEX_DIR, CLONE_DIR, UPLOAD_DIR, REPORTS_DIR):
    d.mkdir(parents=True, exist_ok=True)
