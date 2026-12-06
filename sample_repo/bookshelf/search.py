"""Catalogue search with a simple weighted relevance score."""

from __future__ import annotations

import re
from typing import Iterable, List

from .models import Book

TITLE_WEIGHT = 3.0
AUTHOR_WEIGHT = 2.0
TAG_WEIGHT = 1.0


def tokenize(text: str) -> List[str]:
    """Lower-case words of at least two letters."""
    return [t for t in re.findall(r"[a-z0-9]+", text.lower()) if len(t) > 1]


def score_book(book: Book, terms: List[str]) -> float:
    """Weighted count of query terms found in title, author and tags."""
    title = set(tokenize(book.title))
    author = set(tokenize(book.author))
    tags = {t.lower() for t in book.tags}
    score = 0.0
    for term in terms:
        if term in title:
            score += TITLE_WEIGHT
        if term in author:
            score += AUTHOR_WEIGHT
        if term in tags:
            score += TAG_WEIGHT
    return score


def search_books(books: Iterable[Book], query: str, only_available: bool = False, limit: int = 20) -> List[Book]:
    """Return books matching the query, best score first.

    Books with a score of zero are dropped. Ties are broken by title so the
    order is stable.
    """
    terms = tokenize(query)
    if not terms:
        return []
    scored = []
    for book in books:
        if only_available and not book.available:
            continue
        s = score_book(book, terms)
        if s > 0:
            scored.append((s, book))
    scored.sort(key=lambda pair: (-pair[0], pair[1].title))
    return [b for _, b in scored[:limit]]
