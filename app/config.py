"""Central configuration. Everything can be overridden with environment variables."""

# Built-in module for reading environment variables (like $env:OLLAMA_BASE_URL)
# and OS-specific path separators (";" on Windows, ":" on Linux/Mac).
import os

from pathlib import Path

# Find the root folder of this project automatically:
#   __file__        -> ".../project/app/config.py"
#   .resolve()      -> full absolute path
#   .parent         -> ".../project/app"
#   .parent.parent  -> ".../project"
PROJECT_ROOT = Path(__file__).resolve().parent.parent

# Main folder where all runtime data is stored (git-ignored).
# Uses CODERAG_DATA_DIR if set, otherwise defaults to "<project>/data".
# Example: C:\...\project\data
DATA_DIR = Path(os.environ.get("CODERAG_DATA_DIR", PROJECT_ROOT / "data"))

# Stores each indexed repo's chunks.json, vectors.faiss, and report.json.
# Example: data/indexes/sample_repo/
INDEX_DIR = DATA_DIR / "indexes"

# Stores repositories cloned from https:// GitHub URLs.
# Example: data/clones/my_repo/
CLONE_DIR = DATA_DIR / "clones"

# Stores folders uploaded directly from the browser's "+" button.
# Example: data/uploads/project_virtual_dress/
UPLOAD_DIR = DATA_DIR / "uploads"

# SQLite database file that logs query latency and thumbs up/down feedback.
# Example: data/feedback.db
FEEDBACK_DB = DATA_DIR / "feedback.db"

# Folder where eval/run_eval.py saves retrieval_report.md and retrieval_report.json.
REPORTS_DIR = PROJECT_ROOT / "reports"

# Built-in mini demo repository ("Bookshelf") indexed automatically on first start.
SAMPLE_REPO = PROJECT_ROOT / "sample_repo"

# Security: local folders may ONLY be imported from inside these allowed parent folders
# (prevents someone from importing C:\Windows or sensitive system folders).
# Example default: ["C:\...\project", "C:\Users\msi"]
_default_roots = [str(PROJECT_ROOT), str(Path.home())]

# Reads CODERAG_ALLOWED_ROOTS (separated by ";" on Windows), skips empty entries,
# and converts each one into a clean absolute Path.
# Example: CODERAG_ALLOWED_ROOTS="D:\code;C:\Users\msi" -> [Path("D:\code"), Path("C:\Users\msi")]
ALLOWED_IMPORT_ROOTS = [
    Path(p).resolve()
    for p in os.environ.get("CODERAG_ALLOWED_ROOTS", os.pathsep.join(_default_roots)).split(os.pathsep)
    if p.strip()
]

# Address of your local Ollama server. .rstrip("/") removes any trailing "/" so
# joining "/api/embed" produces "http://127.0.0.1:11434/api/embed" (never "//api/embed").
OLLAMA_BASE_URL = os.environ.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")

# Embedding model that converts code/docs into vectors for semantic search.
# Prefix "ollama:" tells index.py to call Ollama; without it, it loads from Hugging Face.
# Example: "ollama:bge-m3:latest" or "sentence-transformers/all-MiniLM-L6-v2"
EMBED_MODEL = os.environ.get("CODERAG_EMBED_MODEL", "ollama:bge-m3:latest")

# Cross-encoder reranker that re-scores top search results for higher accuracy (runs on CPU).
# Example: "cross-encoder/ms-marco-MiniLM-L-6-v2" (~90 MB, fast)
RERANK_MODEL = os.environ.get("CODERAG_RERANK_MODEL", "cross-encoder/ms-marco-MiniLM-L-6-v2")

# Skip any single file larger than 200 KB (avoids minified JS bundles or huge data dumps).
# Example: a 500 KB minified bundle is skipped; a 12 KB server.py is indexed.
MAX_FILE_BYTES = 200_000

# Maximum number of files indexed per repository so huge repos don't overload your PC.
MAX_FILES = 3000

# For file types without a function/heading parser (e.g. .txt, .json), split every 60 lines.
# Example: a 150-line file becomes lines 1-60, 51-110, 101-150.
FALLBACK_CHUNK_LINES = 60

# Overlap between consecutive 60-line chunks so code near a boundary isn't cut in half.
# Example: chunk 1 ends at line 60, chunk 2 starts at line 51 (10 lines shared).
FALLBACK_CHUNK_OVERLAP = 10

# If one Python function or class is longer than 120 lines, split it into smaller windows.
# Example: a 250-line class becomes "MyClass (part 1)", "MyClass (part 2)", etc.
MAX_SYMBOL_LINES = 120

# Automatically create all required folders on startup if they don't exist yet.
# parents=True creates parent folders if needed; exist_ok=True avoids errors if already created.
for d in (DATA_DIR, INDEX_DIR, CLONE_DIR, UPLOAD_DIR, REPORTS_DIR):
    d.mkdir(parents=True, exist_ok=True)
