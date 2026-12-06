"""Persistence: an in-memory repository that can be saved to a JSON file."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import asdict
from datetime import date
from typing import Dict, List

from .models import Book, Loan, Member


class Repository:
    """Holds all books, members and loans in memory."""

    def __init__(self) -> None:
        self.books: Dict[str, Book] = {}
        self.members: Dict[str, Member] = {}
        self.loans: Dict[str, Loan] = {}

    def add_book(self, book: Book) -> None:
        """Insert or replace a book in the catalogue."""
        self.books[book.book_id] = book

    def get_book(self, book_id: str) -> Book:
        """Return a book or raise KeyError if it does not exist."""
        return self.books[book_id]

    def find_member_by_email(self, email: str) -> Member | None:
        """Case-insensitive lookup of a member by e-mail address."""
        email = email.strip().lower()
        for member in self.members.values():
            if member.email.lower() == email:
                return member
        return None

    def active_loans_for(self, member_id: str) -> List[Loan]:
        """All loans of a member that have not been returned yet."""
        return [l for l in self.loans.values() if l.member_id == member_id and l.is_active]


class JsonStore:
    """Saves and loads a Repository to a single JSON file."""

    def __init__(self, path: str) -> None:
        self.path = path

    def load(self) -> Repository:
        """Read the JSON file. A missing file gives an empty repository."""
        repo = Repository()
        if not os.path.exists(self.path):
            return repo
        with open(self.path, encoding="utf-8") as fh:
            raw = json.load(fh)
        for b in raw.get("books", []):
            repo.add_book(Book(**b))
        for m in raw.get("members", []):
            repo.members[m["member_id"]] = Member(**m)
        for l in raw.get("loans", []):
            for key in ("borrowed_on", "due_on", "returned_on"):
                if l.get(key):
                    l[key] = date.fromisoformat(l[key])
            repo.loans[l["loan_id"]] = Loan(**l)
        return repo

    def save(self, repo: Repository) -> None:
        """Write atomically: dump to a temp file, then rename over the old file."""
        payload = {
            "books": [asdict(b) for b in repo.books.values()],
            "members": [asdict(m) for m in repo.members.values()],
            "loans": [asdict(l) for l in repo.loans.values()],
        }
        directory = os.path.dirname(os.path.abspath(self.path))
        fd, tmp = tempfile.mkstemp(dir=directory, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, default=str, indent=2)
        os.replace(tmp, self.path)
