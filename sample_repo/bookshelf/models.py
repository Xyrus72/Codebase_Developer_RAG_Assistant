"""Domain models for books, members and loans."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import List, Optional


@dataclass
class Book:
    """A book in the catalogue."""

    book_id: str
    title: str
    author: str
    isbn: str
    tags: List[str] = field(default_factory=list)
    available: bool = True


@dataclass
class Member:
    """A library member who can borrow books."""

    member_id: str
    name: str
    email: str
    password_hash: str
    is_admin: bool = False


@dataclass
class Loan:
    """A book lent to a member. ``returned_on`` is None while the loan is active."""

    loan_id: str
    book_id: str
    member_id: str
    borrowed_on: date
    due_on: date
    renewals: int = 0
    returned_on: Optional[date] = None

    @property
    def is_active(self) -> bool:
        """True while the book has not been returned."""
        return self.returned_on is None

    def days_overdue(self, today: date) -> int:
        """Number of whole days past the due date (0 if not overdue)."""
        end = self.returned_on or today
        return max(0, (end - self.due_on).days)
