"""Code-aware chunking.

A "chunk" is the unit that gets embedded and retrieved. Good chunks follow the
structure of the code, so one chunk = one function, method or class, and one
Markdown section = one chunk. That way a citation points at something
meaningful ("LoanService.checkout_book, lines 45-66") instead of an arbitrary
window of text.

Strategies:
* Python  -> the standard `ast` module (parses, never executes).
* JS / TS -> regex detection of function / class / arrow-function starts.
* Markdown / RST -> split by headings.
* Anything else -> fixed windows of lines with overlap (fallback).
"""

from __future__ import annotations

import ast
import re
from dataclasses import asdict, dataclass, field
from typing import List, Optional

from .config import FALLBACK_CHUNK_LINES, FALLBACK_CHUNK_OVERLAP, MAX_SYMBOL_LINES

LANGUAGE_BY_EXT = {
    ".py": "python", ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript",
    ".ts": "typescript", ".tsx": "typescript", ".java": "java", ".go": "go", ".rs": "rust",
    ".c": "c", ".h": "c", ".cpp": "cpp", ".hpp": "cpp", ".cs": "csharp", ".rb": "ruby",
    ".php": "php", ".kt": "kotlin", ".swift": "swift", ".sh": "shell", ".ps1": "powershell",
    ".sql": "sql", ".html": "html", ".css": "css", ".md": "markdown", ".rst": "markdown",
    ".txt": "text", ".toml": "config", ".yaml": "config", ".yml": "config", ".json": "config",
    ".ini": "config", ".cfg": "config", ".env": "config",
}
DOC_LANGS = {"markdown", "text"}


@dataclass
class Chunk:
    chunk_id: str
    repo: str
    path: str
    language: str
    symbol: str  # e.g. "LoanService.checkout_book", "## Authentication", "file.py#L1-60"
    symbol_type: str  # function | method | class | module | doc_section | block
    start_line: int
    end_line: int
    content: str
    docstring: str = ""
    is_doc: bool = False
    flags: List[str] = field(default_factory=list)

    def header(self) -> str:
        """Context line prepended before embedding so the vector knows where the code lives."""
        return f"File: {self.path} | {self.symbol_type} {self.symbol} | language: {self.language}"

    def embed_text(self) -> str:
        """Full string sent to the embedding model (header + code).

        Example:
            "File: app/auth.py | function login | language: python\\ndef login(): ..."
        """
        return f"{self.header()}\n{self.content}"

    def to_dict(self) -> dict:
        return asdict(self)


def detect_language(path: str) -> str:
    """Guess the programming language from a filename's extension.

    Examples:
        detect_language("app/main.py")   -> "python"
        detect_language("Dockerfile")    -> "config"
        detect_language("notes.unknown") -> "text"
    """
    lower = path.lower()
    for ext, lang in LANGUAGE_BY_EXT.items():
        if lower.endswith(ext):
            return lang
    if lower.endswith(("dockerfile", "makefile")):
        return "config"
    return "text"


def _window(lines: List[str], start: int, end: int, size: int, overlap: int):
    """Slide a fixed-size window over lines[start..end] (1-based inclusive) with overlap.

    Why overlap? So a line of code right at a split boundary isn't cut off from its neighbors.

    Example:
        _window(lines, start=1, end=100, size=60, overlap=10)
        yields: (1, 60), then (51, 100)
    """
    s = start
    while s <= end:
        e = min(end, s + size - 1)
        yield s, e
        if e == end:
            break
        s = e - overlap + 1


class _Builder:
    """Helper that collects Chunk objects for a single file and auto-splits huge functions.

    Example:
        b = _Builder("my_app", "app/main.py", "python", file_text)
        b.add("login", "function", 10, 35)  # adds 1 chunk for lines 10..35
    """

    def __init__(self, repo: str, path: str, language: str, text: str):
        self.repo, self.path, self.language = repo, path, language
        self.lines = text.splitlines()
        self.chunks: List[Chunk] = []

    def add(self, symbol: str, symbol_type: str, start: int, end: int, docstring: str = "", is_doc=False):
        """Add one symbol (function/class/section). If it's longer than MAX_SYMBOL_LINES, split into parts.

        Example:
            300-line `big_fn` -> creates "big_fn (part 1)" and "big_fn (part 2)"
        """
        end = max(start, min(end, len(self.lines)))
        if end - start + 1 > MAX_SYMBOL_LINES and not is_doc:
            parts = list(_window(self.lines, start, end, MAX_SYMBOL_LINES, FALLBACK_CHUNK_OVERLAP))
            for i, (s, e) in enumerate(parts, 1):
                self._push(f"{symbol} (part {i})", symbol_type, s, e, docstring if i == 1 else "", is_doc)
        else:
            self._push(symbol, symbol_type, start, end, docstring, is_doc)

    def _push(self, symbol, symbol_type, start, end, docstring, is_doc):
        """Slice lines[start-1:end], skip empty blocks, and append a new Chunk with a unique ID.

        Example:
            _push("login", "function", 10, 25, "", False)
            -> appends Chunk(chunk_id="my_app:app/auth.py:10-25:0", ...)
        """
        content = "\n".join(self.lines[start - 1:end]).strip("\n")
        if not content.strip():
            return
        cid = f"{self.repo}:{self.path}:{start}-{end}:{len(self.chunks)}"
        self.chunks.append(Chunk(cid, self.repo, self.path, self.language, symbol, symbol_type,
                                 start, end, content, docstring, is_doc))


# ---------------------------------------------------------------- Python
def _chunk_python(b: _Builder, text: str) -> bool:
    """Parse Python with `ast.parse` (safe, never executes code) into functions, classes, methods, and module code.

    Example:
        A file with `class Auth:` + `def login(self):` + top-level imports produces:
        1. Class summary chunk: "Auth" (signature + docstring + method list)
        2. Method chunk:        "Auth.login"
        3. Module chunk:        "auth.py" (imports & constants)
    """
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return False

    def start_of(node) -> int:
        decos = getattr(node, "decorator_list", [])
        return min([node.lineno] + [d.lineno for d in decos])

    covered = set()
    module_name = b.path.rsplit("/", 1)[-1]
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            s, e = start_of(node), node.end_lineno
            b.add(node.name, "function", s, e, ast.get_docstring(node) or "")
            covered.update(range(s, e + 1))
        elif isinstance(node, ast.ClassDef):
            s, e = start_of(node), node.end_lineno
            methods = [n for n in node.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
            # Class chunk = signature, docstring, class attributes and method signatures.
            first_method = min((start_of(m) for m in methods), default=e + 1)
            head_end = first_method - 1
            sigs = [f"    def {m.name}(...)  # line {m.lineno}" for m in methods]
            head = "\n".join(b.lines[s - 1:head_end]).rstrip()
            content = head + ("\n    # methods:\n" + "\n".join(sigs) if sigs else "")
            cid = f"{b.repo}:{b.path}:{s}-{e}:{len(b.chunks)}"
            b.chunks.append(Chunk(cid, b.repo, b.path, b.language, node.name, "class", s, e,
                                  content, ast.get_docstring(node) or ""))
            for m in methods:
                b.add(f"{node.name}.{m.name}", "method", start_of(m), m.end_lineno, ast.get_docstring(m) or "")
            covered.update(range(s, e + 1))
    # Module chunk(s): docstring, imports, constants, top-level script code (everything not inside a def/class).
    rest = [i for i in range(1, len(b.lines) + 1) if i not in covered and b.lines[i - 1].strip()]
    if rest:
        doc = ast.get_docstring(tree) or ""
        if len(rest) <= FALLBACK_CHUNK_LINES:
            content = "\n".join(b.lines[i - 1] for i in rest)
            cid = f"{b.repo}:{b.path}:{rest[0]}-{rest[-1]}:{len(b.chunks)}"
            b.chunks.append(Chunk(cid, b.repo, b.path, b.language, module_name, "module", rest[0], rest[-1],
                                  content, doc))
        else:
            for idx, (ws, we) in enumerate(_window(rest, 1, len(rest), FALLBACK_CHUNK_LINES, FALLBACK_CHUNK_OVERLAP)):
                slice_lines = rest[ws - 1:we]
                s, e = slice_lines[0], slice_lines[-1]
                content = "\n".join(b.lines[i - 1] for i in slice_lines)
                cid = f"{b.repo}:{b.path}:{s}-{e}:{len(b.chunks)}"
                b.chunks.append(Chunk(cid, b.repo, b.path, b.language, f"{module_name}#L{s}-{e}", "module",
                                      s, e, content, doc if idx == 0 else ""))
    return True


# ---------------------------------------------------------------- JavaScript / TypeScript
JS_START = re.compile(
    r"^\s*(?:export\s+)?(?:default\s+)?(?:"
    r"(?:async\s+)?function\s*\*?\s*(?P<f>[A-Za-z_$][\w$]*)"
    r"|class\s+(?P<c>[A-Za-z_$][\w$]*)"
    r"|(?:const|let|var)\s+(?P<a>[A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>"
    r")"
)


def _chunk_js(b: _Builder) -> bool:
    """Split JavaScript/TypeScript files wherever a function, class, or arrow function starts.

    Example:
        Line 1-5: imports          -> "server.js" (module)
        Line 6-20: async function start() -> "start" (function)
        Line 21-40: const login = () =>   -> "login" (function)
    """
    starts = []
    for i, line in enumerate(b.lines, 1):
        m = JS_START.match(line)
        if m:
            name = m.group("f") or m.group("c") or m.group("a")
            starts.append((i, name, "class" if m.group("c") else "function"))
    if not starts:
        return False
    if starts[0][0] > 1:
        b.add(b.path.rsplit("/", 1)[-1], "module", 1, starts[0][0] - 1)
    for idx, (line, name, kind) in enumerate(starts):
        end = starts[idx + 1][0] - 1 if idx + 1 < len(starts) else len(b.lines)
        b.add(name, kind, line, end)
    return True


# ---------------------------------------------------------------- Markdown
HEADING = re.compile(r"^(#{1,6})\s+(.*)")


def _chunk_markdown(b: _Builder):
    """Split Markdown docs by headings (`#`, `##`, ...), ignoring `#` inside ``` code blocks.

    Example:
        "# Setup" (lines 1-15) -> doc_section "Setup"
        "## API"  (lines 16-40) -> doc_section "API"
    """
    heads = []
    in_fence = False
    for i, line in enumerate(b.lines, 1):
        if line.strip().startswith("```"):
            in_fence = not in_fence
        m = HEADING.match(line) if not in_fence else None
        if m:
            heads.append((i, m.group(2).strip()))
    if not heads or heads[0][0] > 1:
        heads.insert(0, (1, b.path.rsplit("/", 1)[-1]))
    for idx, (line, title) in enumerate(heads):
        end = heads[idx + 1][0] - 1 if idx + 1 < len(heads) else len(b.lines)
        if end - line + 1 > FALLBACK_CHUNK_LINES * 2:
            for s, e in _window(b.lines, line, end, FALLBACK_CHUNK_LINES, FALLBACK_CHUNK_OVERLAP):
                b._push(title, "doc_section", s, e, "", True)
        else:
            b._push(title, "doc_section", line, end, "", True)


def _chunk_fallback(b: _Builder):
    """Fallback for JSON, CSS, HTML, or broken syntax: slice into overlapping fixed-size line windows.

    Example:
        150-line style.css -> "style.css#L1-80", "style.css#L71-150"
    """
    for s, e in _window(b.lines, 1, len(b.lines), FALLBACK_CHUNK_LINES, FALLBACK_CHUNK_OVERLAP):
        b._push(f"{b.path.rsplit('/', 1)[-1]}#L{s}-{e}", "block", s, e, "", b.language in DOC_LANGS)


def chunk_file(repo: str, path: str, text: str, language: Optional[str] = None) -> List[Chunk]:
    """Main entry point: pick the best chunker for `path`'s language and return its list of Chunks.

    Example:
        chunk_file("my_app", "app/main.py", code_str) -> [Chunk(...), Chunk(...), ...]
    """
    language = language or detect_language(path)
    b = _Builder(repo, path, language, text)
    if not b.lines:
        return []
    ok = False
    if language == "python":
        ok = _chunk_python(b, text)
    elif language in ("javascript", "typescript"):
        ok = _chunk_js(b)
    elif language == "markdown":
        _chunk_markdown(b)
        ok = True
    if not ok:
        b.chunks.clear()
        _chunk_fallback(b)
    return b.chunks
