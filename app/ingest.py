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

SKIP_DIRS = {".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", "venv", "env", "dist", "build",
             ".idea", ".vscode", ".mypy_cache", ".pytest_cache", ".tox", "target", ".next", "coverage"}
TEXT_EXTS_EXTRA = {"dockerfile", "makefile", "license"}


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
    with open(path, "rb") as fh:
        return b"\x00" in fh.read(2048)


def clone_git_repo(url: str, name: str) -> Path:
    """Shallow-clone an https Git URL into data/clones/<name>.

    Hardening: URL whitelist, `--` before the URL, symlinks checked out as plain
    files, no submodules, and a timeout. Cloning does not run repository hooks.
    """
    url = security.validate_git_url(url)
    dest = CLONE_DIR / security.safe_repo_name(name)
    if dest.exists():
        shutil.rmtree(dest, ignore_errors=True)
    cmd = ["git", "-c", "core.symlinks=false", "-c", "protocol.file.allow=never",
           "clone", "--depth", "1", "--no-recurse-submodules", "--", url, str(dest)]
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=180, env=env)
    if result.returncode != 0:
        raise RuntimeError(f"git clone failed: {result.stderr.strip()[:400]}")
    return dest


def iter_source_files(root: Path, report: IngestReport):
    """Yield (path, relative posix path) for indexable text files under root."""
    count = 0
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for fname in sorted(filenames):
            path = Path(dirpath) / fname
            rel = path.relative_to(root).as_posix()
            if path.is_symlink() or not security.is_inside(path, root):
                report.skipped.append(f"{rel} (symlink/outside root)")
                continue
            if security.is_sensitive_file(path):
                report.skipped.append(f"{rel} (sensitive file name)")
                continue
            lang = detect_language(fname)
            if lang == "text" and "." in fname and fname.lower().rsplit(".", 1)[-1] not in ("txt",) \
                    and fname.lower() not in TEXT_EXTS_EXTRA:
                report.skipped.append(f"{rel} (unsupported type)")
                continue
            try:
                if path.stat().st_size > MAX_FILE_BYTES or _is_binary(path):
                    report.skipped.append(f"{rel} (binary or too large)")
                    continue
            except OSError:
                continue
            count += 1
            if count > MAX_FILES:
                report.skipped.append("... file limit reached")
                return
            yield path, rel


def load_chunks(root: Path, repo: str, source: str) -> tuple[List[Chunk], IngestReport]:
    """Read, redact and chunk every file in root."""
    report = IngestReport(repo=repo, source=source)
    chunks: List[Chunk] = []
    for path, rel in iter_source_files(root, report):
        text = path.read_text(encoding="utf-8", errors="replace")
        text, n_secrets = security.redact_secrets(text)
        report.secrets_redacted += n_secrets
        file_chunks = chunk_file(repo, rel, text)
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
    """Turn a URL or folder path into (local folder, repo name)."""
    source = source.strip()
    if source.lower().startswith(("http://", "https://", "git@", "ssh://", "file://")):
        repo = security.safe_repo_name(name or source.rstrip("/").rsplit("/", 1)[-1].removesuffix(".git"))
        return clone_git_repo(source, repo), repo
    folder = security.resolve_import_path(source, ALLOWED_IMPORT_ROOTS)
    return folder, security.safe_repo_name(name or folder.name)
