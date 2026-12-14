"""Lightweight Named Entity Recognition (NER) and Intent Recognition for developer queries.

Runs in <2ms with zero external NLP dependencies:
- Extracts codebase-aware entities: files, symbols, line ranges, tech/languages, and repo references.
- Classifies user intent: 'general_concept' | 'scope' | 'improve' | 'overview' | 'walkthrough' | 'rag'.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Iterable, List, Optional, Tuple


_LINE_RANGE_RE = re.compile(r"(?:#?L|\blines?\s*)(\d+)\s*(?:-|–|to|until|through)\s*L?(\d+)", re.I)

_TECH_RE = re.compile(
    r"\b(python|javascript|typescript|react|redux|vue|angular|next\.?js|node\.?js|express|fastapi|flask|django|"
    r"mongodb|mongoose|postgres(?:ql)?|mysql|sqlite|redis|sql\s*injection|sqli|xss|csrf|jwt|oauth|bcrypt|"
    r"docker|kubernetes|github\s*actions|git\s*actions|ci/cd|git|rest\s*api|graphql|websocket|html|css|tailwind|"
    r"jest|pytest|testing|security|vulnerability|vulnerabilities|authentication|authorization)\b",
    re.I,
)

_REPO_REF_RE = re.compile(
    r"\b(this|the|my|our)\s+(repo|repository|codebase|project|app|application|code|file|backend|frontend|server|api|system|platform|module|function|class|component|script)\b"
    r"|\b(in\s+here|in\s+this|here\b|my\s+code|the\s+code)\b",
    re.I,
)

_GENERAL_CONCEPT_RE = re.compile(
    r"^\s*(?:what\s+(?:is|are)\s+(?:a\s+|an\s+|the\s+)?(?:basics?\s+of\s+)?|define\s+|explain\s+(?:what\s+|the\s+basics?\s+of\s+)?|"
    r"difference\s+between\s+|compare\s+|how\s+do(?:es)?\s+(?:a\s+|an\s+)?(?:sql\s*injection|xss|csrf|jwt|oauth|http|https|tcp|udp|dns|cors|git|docker|rest|graphql|hashing|encryption))\b",
    re.I,
)


@dataclass
class QueryAnalysis:
    intent: str  # general_concept | scope | improve | overview | walkthrough | rag
    files: List[str] = field(default_factory=list)
    symbols: List[str] = field(default_factory=list)
    tech_terms: List[str] = field(default_factory=list)
    line_range: Optional[Tuple[int, int]] = None
    has_repo_ref: bool = False
    use_repo_context: bool = True

    def to_dict(self) -> dict:
        return {
            "intent": self.intent,
            "files": self.files,
            "symbols": self.symbols,
            "tech_terms": self.tech_terms,
            "line_range": list(self.line_range) if self.line_range else None,
            "use_repo_context": self.use_repo_context,
        }


def extract_entities(
    question: str,
    repo_paths: Iterable[str] = (),
    repo_symbols: Iterable[str] = (),
) -> Tuple[List[str], List[str], List[str], Optional[Tuple[int, int]], bool]:
    """Extract (files, symbols, tech_terms, line_range, has_repo_ref) from a developer query."""
    q = question or ""
    q_low = q.lower()

    # 1. File entities (exact path or basename match)
    files: List[str] = []
    seen_files = set()
    for p in sorted(set(repo_paths), key=len, reverse=True):
        p_low = p.lower()
        base = p_low.rsplit("/", 1)[-1]
        if p_low in q_low or ("." in base and re.search(rf"(?<![\w.]){re.escape(base)}(?![\w])", q_low)):
            if p not in seen_files:
                files.append(p)
                seen_files.add(p)
                if len(files) >= 5:
                    break

    # 2. Symbol entities (functions/classes/methods from the indexed repo)
    symbols: List[str] = []
    seen_syms = set()
    tokens = set(re.findall(r"[A-Za-z_][A-Za-z0-9_]{2,}", q_low))
    if tokens:
        for sym in repo_symbols:
            leaf = sym.rsplit(".", 1)[-1].lower()
            if len(leaf) >= 4 and leaf in tokens and sym not in seen_syms:
                symbols.append(sym)
                seen_syms.add(sym)
                if len(symbols) >= 6:
                    break

    # 3. Tech / domain entities
    tech_terms: List[str] = []
    for m in _TECH_RE.finditer(q):
        term = " ".join(m.group(0).lower().split())
        if term not in tech_terms:
            tech_terms.append(term)

    # 4. Line range entity
    rng_m = _LINE_RANGE_RE.search(q)
    rng = (min(int(rng_m.group(1)), int(rng_m.group(2))), max(int(rng_m.group(1)), int(rng_m.group(2)))) if rng_m else None

    # 5. Repo-reference signal
    has_repo_ref = bool(_REPO_REF_RE.search(q))

    return files, symbols, tech_terms, rng, has_repo_ref


_CODE_EDIT_RE = re.compile(
    r"\b(?:edit|modify|update|change|patch|rewrite|alter|insert|append|add|remove|delete|replace|fix|implement|refactor|optimize|optimise|convert|transform)\b"
    r"[^.!?\n]{0,70}\b(?:in\s+|to\s+|from\s+|for\s+|into\s+|this\s+|the\s+|my\s+|our\s+)?(?:file|code|codebase|project|app|program|function|method|class|line|lines|component|endpoint|route|script|module|ui|page|html|css|js|ts|py)\b"
    r"|\b(?:make|build|create|turn)\s+(?:a\s+|an\s+|this\s+|it\s+|the\s+\w+\s+)*(?:into\s+|from\s+(?:it|this)\b|[A-Za-z0-9_\-\s]{2,40}\s+(?:in|inside|from|using)\s+(?:it|this|my\s+code|the\s+code|[A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+))"
    r"|^\s*(?:please\s+|can\s+you\s+|could\s+you\s+|i\s+want\s+(?:you\s+)?to\s+)?(?:edit|modify|update|change|rewrite|patch|fix|refactor)\s+(?:my\s+|the\s+|this\s+|our\s+)?(?:[A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+|code\b|file\b|script\b|app\b|program\b)",
    re.I,
)


def is_code_edit_query(question: str, files: List[str], symbols: List[str]) -> bool:
    """Return True when the user's intent is to directly edit/modify source code."""
    q = (question or "").strip()
    if not q:
        return False
    if re.match(r"^\s*(?:what\s+(?:is|are|does|do)|how\s+(?:does|do|is|are)\s+(?:this|the|it)\s+work|why\s+(?:does|do|is)|where\s+(?:is|are)|explain\b|summarize\b|summarise\b|walk\s*(?:me\s+)?through\b)", q, re.I):
        return False
    if _CODE_EDIT_RE.search(q):
        return True
    if (files or symbols) and re.search(r"\b(edit|modify|update|change|add|remove|replace|fix|refactor|implement|make|build|create|convert)\b", q, re.I):
        return True
    return False


_MULTI_FILE_EDIT_RE = re.compile(
    r"\b(?:across\s+(?:all|the|multiple|every)\s+(?:files?|routes?|endpoints?|modules?|components?|codebase|project|repo|api)|"
    r"in\s+all\s+(?:files?|routes?|endpoints?|modules?|components?)|"
    r"every\s+(?:file|route|endpoint|module|component)|"
    r"multiple\s+files?|all\s+files|whole\s+(?:codebase|project|repo)|"
    r"both\s+(?:frontend|backend|client|server)\s+and\s+(?:frontend|backend|client|server))\b",
    re.I,
)


def is_multi_file_edit_query(question: str, files: List[str] = ()) -> bool:
    """Return True when the user's edit request targets multiple files."""
    if len(files) >= 2:
        return True
    return bool(_MULTI_FILE_EDIT_RE.search(question or ""))


def is_general_concept_query(
    question: str,
    files: List[str],
    symbols: List[str],
    has_repo_ref: bool,
) -> bool:
    """Return True when the user is asking a general CS/dev/security concept question unrelated to repo files."""
    if files or symbols or has_repo_ref:
        return False
    return bool(_GENERAL_CONCEPT_RE.search(question or ""))
