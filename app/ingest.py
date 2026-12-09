"""Import a repository (local folder or https Git URL) and turn it into chunks."""

from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import List

from . import security
from .chunker import Chunk, chunk_file, detect_language
from .config import ALLOWED_IMPORT_ROOTS, CLONE_DIR, MAX_FILE_BYTES, MAX_FILES

# Folders we ALWAYS skip when scanning a project (dependencies, caches, build output, IDE folders).
# Example: skipping "node_modules" avoids indexing 50,000 third-party JS files!
SKIP_DIRS = {".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", "venv", "env", "dist", "build",
             ".idea", ".vscode", ".mypy_cache", ".pytest_cache", ".tox", "target", ".next", "coverage"}

# Extensionless filenames that ARE still plain text and worth indexing.
# Example: "Dockerfile", "Makefile", "LICENSE"
TEXT_EXTS_EXTRA = {"dockerfile", "makefile", "license"}


# Summary card returned after indexing a repo (shown in the Projects tab & report.json).
# Example: IngestReport(repo="sample_repo", files_indexed=17, chunks=94, secrets_redacted=3)
@dataclass
class IngestReport:
    repo: str
    source: str
    files_indexed: int = 0
    chunks: int = 0
    secrets_redacted: int = 0
    injection_flags: int = 0
    skipped: List[str] = field(default_factory=list)


def _is_binary(path: Path) -> bool:
    """Quick binary-file check: read the first 2 KB and look for a null byte (\\x00).

    Example:
        _is_binary(Path("logo.png"))  -> True  (contains \\x00 bytes)
        _is_binary(Path("main.py"))   -> False (plain UTF-8 text)
    """
    with open(path, "rb") as fh:
        return b"\x00" in fh.read(2048)


def clone_git_repo(url: str, name: str) -> Path:
    """Shallow-clone an https Git URL into data/clones/<name>.

    Hardening: URL whitelist, `--` before the URL, symlinks checked out as plain
    files, no submodules, and a timeout. Cloning does not run repository hooks.

    Example:
        clone_git_repo("https://github.com/user/demo.git", "demo")
        -> Path("data/clones/demo")
    """
    # 1. Verify it is a clean https:// URL (blocks file://, ssh, and flag injection).
    url = security.validate_git_url(url)
    # 2. Build a safe destination folder inside data/clones/ and wipe any old copy.
    dest = CLONE_DIR / security.safe_repo_name(name)
    if dest.exists():
        shutil.rmtree(dest, ignore_errors=True)
    # 3. Run `git clone --depth 1` (latest commit only -> fast & small):
    #    - core.symlinks=false       -> don't create symlinks pointing outside the repo
    #    - protocol.file.allow=never -> block local file:// protocol
    #    - --no-recurse-submodules   -> don't auto-clone nested repos
    #    - "--"                      -> tells git everything after this is a URL, not a flag
    cmd = ["git", "-c", "core.symlinks=false", "-c", "protocol.file.allow=never",
           "clone", "--depth", "1", "--no-recurse-submodules", "--", url, str(dest)]
    # Disable interactive username/password prompts so private repos fail fast instead of hanging.
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=180, env=env)
    if result.returncode != 0:
        raise RuntimeError(f"git clone failed: {result.stderr.strip()[:400]}")
    return dest


def iter_source_files(root: Path, report: IngestReport):
    """Walk `root` and yield (full_path, relative_posix_path) for every safe, indexable text file.

    Example yielded item:
        (Path("C:/.../sample_repo/bookshelf/loans.py"), "bookshelf/loans.py")
    """
    count = 0
    # followlinks=False prevents infinite loops or escaping the repo via folder symlinks.
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        # Modifying dirnames[:] in-place tells os.walk NOT to enter skipped/hidden folders.
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for fname in sorted(filenames):
            path = Path(dirpath) / fname
            # Always use "/" separators (e.g. "app/main.py") even on Windows for consistent citations.
            rel = path.relative_to(root).as_posix()

            # Guard 1: Skip symlinks or anything resolving outside the repo root.
            if path.is_symlink() or not security.is_inside(path, root):
                report.skipped.append(f"{rel} (symlink/outside root)")
                continue
            # Guard 2: Skip credential files (.env, id_rsa, *.pem, credentials.json).
            if security.is_sensitive_file(path):
                report.skipped.append(f"{rel} (sensitive file name)")
                continue
            # Guard 3: Skip unknown file extensions (like .png, .pdf, .zip) unless .txt or Dockerfile/Makefile/LICENSE.
            lang = detect_language(fname)
            if lang == "text" and "." in fname and fname.lower().rsplit(".", 1)[-1] not in ("txt",) \
                    and fname.lower() not in TEXT_EXTS_EXTRA:
                report.skipped.append(f"{rel} (unsupported type)")
                continue
            # Guard 4: Skip files larger than MAX_FILE_BYTES (200 KB) or binary files.
            try:
                if path.stat().st_size > MAX_FILE_BYTES or _is_binary(path):
                    report.skipped.append(f"{rel} (binary or too large)")
                    continue
            except OSError:
                continue
            # Guard 5: Stop once we hit MAX_FILES (3,000) so huge repos don't overload memory.
            count += 1
            if count > MAX_FILES:
                report.skipped.append("... file limit reached")
                return
            yield path, rel


def load_chunks(root: Path, repo: str, source: str) -> tuple[List[Chunk], IngestReport]:
    """Read every allowed file in `root`, redact secrets, split into chunks, and flag injections.

    Example:
        chunks, report = load_chunks(Path("sample_repo"), "sample_repo", "sample_repo")
        -> 94 Chunk objects + IngestReport(files_indexed=17, chunks=94, secrets_redacted=3)
    """
    report = IngestReport(repo=repo, source=source)
    chunks: List[Chunk] = []
    for path, rel in iter_source_files(root, report):
        # 1. Read file as UTF-8 (replace any weird/corrupt bytes instead of crashing).
        text = path.read_text(encoding="utf-8", errors="replace")
        # 2. Scrub any hardcoded API keys / passwords BEFORE chunking or storing.
        text, n_secrets = security.redact_secrets(text)
        report.secrets_redacted += n_secrets
        # 3. Split the file into code-aware chunks (1 per function/class/Markdown section).
        file_chunks = chunk_file(repo, rel, text)
        # 4. Tag chunks that look like prompt injection or had secrets redacted (shown as badges in UI).
        for c in file_chunks:
            if security.looks_like_injection(c.content):
                c.flags.append("possible_prompt_injection")
                report.injection_flags += 1
            if "[REDACTED_" in c.content:
                c.flags.append("secret_redacted")
        chunks.extend(file_chunks)
        report.files_indexed += 1
    report.chunks = len(chunks)
    return chunks, report


def resolve_source(source: str, name: str | None) -> tuple[Path, str]:
    """Turn a user-provided Git URL or local folder path into (local_folder, safe_repo_name).

    Examples:
        resolve_source("https://github.com/Xyrus72/rag.git", None)
        -> clones into data/clones/rag, returns (Path("data/clones/rag"), "rag")

        resolve_source("C:\\Users\\msi\\my_app", None)
        -> checks allowed roots, returns (Path("C:\\Users\\msi\\my_app"), "my_app")
    """
    source = source.strip()
    if source.lower().startswith(("http://", "https://", "git@", "ssh://", "file://")):
        # Pick repo name from the URL's last segment if user didn't provide a custom name.
        repo = security.safe_repo_name(name or source.rstrip("/").rsplit("/", 1)[-1].removesuffix(".git"))
        return clone_git_repo(source, repo), repo
    folder = security.resolve_import_path(source, ALLOWED_IMPORT_ROOTS)
    return folder, security.safe_repo_name(name or folder.name)
