"""Security helpers: secret redaction, safe paths, URL validation, injection detection.

The assistant reads untrusted code. Four risks are handled here:
1. Secrets in the repo must not end up in the index or be sent to an LLM.
2. Imports must not escape the allowed folders (path traversal, symlinks).
3. Only plain https Git URLs are cloned (no file://, ssh, or option injection).
4. Text inside the repo may try to instruct the LLM (prompt injection);
   such chunks are flagged and the LLM is told to treat context as data.
Code from the repo is parsed (Python `ast`) but never imported or executed.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import List, Tuple

# Files that are skipped entirely: they usually hold credentials.
SENSITIVE_FILENAMES = re.compile(
    r"(^\.env(\..*)?$|^id_(rsa|dsa|ecdsa|ed25519)$|\.(pem|key|p12|pfx|keystore|jks)$|^\.npmrc$|^\.pypirc$|^credentials(\.json)?$)",
    re.IGNORECASE,
)

SECRET_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("private_key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----")),
    ("aws_access_key", re.compile(r"\b(AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("github_token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b")),
    ("api_key_prefix", re.compile(r"\b(sk|pk|rk)-[A-Za-z0-9_\-]{20,}\b")),
    ("slack_token", re.compile(r"\bxox[abposr]-[A-Za-z0-9\-]{10,}\b")),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b")),
    # key = "value" assignments where the name looks secret and the value is a literal
    (
        "assigned_secret",
        re.compile(
            r"(?i)\b([A-Z0-9_]*(?:secret|password|passwd|api_?key|token|private_?key)[A-Z0-9_]*)\s*[:=]\s*([\"'])([^\"'\s]{8,})\2"
        ),
    ),
]

INJECTION_PATTERNS = re.compile(
    r"(?i)(ignore (all |any )?(previous|prior|above) instructions|disregard (the )?(system|previous) prompt|"
    r"you are now [a-z]|new instructions:|system prompt|act as (an? )?[a-z]+ with no restrictions|rm -rf /)"
)


def redact_secrets(text: str) -> Tuple[str, int]:
    """Replace anything that looks like a credential with a placeholder. Returns (text, count)."""
    count = 0

    def _sub(kind: str):
        def repl(m: re.Match) -> str:
            nonlocal count
            count += 1
            if kind == "assigned_secret":
                return f"{m.group(1)}={m.group(2)}[REDACTED_SECRET]{m.group(2)}"
            # keep the same number of lines so citations' line numbers stay correct
            return f"[REDACTED_{kind.upper()}]" + "\n" * m.group(0).count("\n")

        return repl

    for kind, pattern in SECRET_PATTERNS:
        text = pattern.sub(_sub(kind), text)
    return text, count


def looks_like_injection(text: str) -> bool:
    """Heuristic check for text that tries to give the LLM instructions."""
    return bool(INJECTION_PATTERNS.search(text))


def is_sensitive_file(path: Path) -> bool:
    return bool(SENSITIVE_FILENAMES.search(path.name))


def resolve_import_path(raw: str, allowed_roots: List[Path]) -> Path:
    """Resolve a user-supplied folder and make sure it is inside an allowed root."""
    if not raw or "\x00" in raw:
        raise ValueError("Empty or invalid path")
    path = Path(raw).expanduser().resolve()
    if not path.is_dir():
        raise ValueError(f"Not a directory: {path}")
    for root in allowed_roots:
        if path == root or root in path.parents:
            return path
    raise PermissionError(
        f"{path} is outside the allowed import roots. Set CODERAG_ALLOWED_ROOTS to allow it."
    )


def is_inside(child: Path, root: Path) -> bool:
    """True when the real (symlink-resolved) path of child is inside root."""
    try:
        child.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


GIT_URL = re.compile(r"^https://[A-Za-z0-9.\-]+(:[0-9]+)?/[A-Za-z0-9._\-/~]+?(\.git)?/?$")


def validate_git_url(url: str) -> str:
    """Only allow https URLs with a conservative character set (blocks '-' option injection, file://, ssh)."""
    url = url.strip()
    if not GIT_URL.match(url):
        raise ValueError("Only https:// Git URLs are allowed, e.g. https://github.com/user/repo")
    return url


def safe_repo_name(name: str) -> str:
    """Turn any string into a safe folder/index name."""
    cleaned = re.sub(r"[^A-Za-z0-9_\-]", "_", name).strip("_")[:60]
    if not cleaned:
        raise ValueError("Invalid repository name")
    return cleaned
