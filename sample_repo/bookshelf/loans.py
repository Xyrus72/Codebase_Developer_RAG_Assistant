"""Lending rules: checkout, return, renewal and late fees."""

from __future__ import annotations

import uuid
from datetime import date, timedelta

from .models import Loan
from .storage import Repository

MAX_ACTIVE_LOANS = 5
LOAN_PERIOD_DAYS = 14
MAX_RENEWALS = 2
DAILY_LATE_FEE = 25  # cents per day
MAX_LATE_FEE = 1000  # cents


class LoanError(Exception):
    """Base class for lending rule violations."""


class BookUnavailableError(LoanError):
    """The book is already on loan."""


class LoanLimitError(LoanError):
    """The member already has MAX_ACTIVE_LOANS active loans."""


class RenewalError(LoanError):
    """The loan cannot be renewed (too many renewals or overdue)."""


def calculate_late_fee(days_overdue: int) -> int:
    """Late fee in cents: DAILY_LATE_FEE per day, capped at MAX_LATE_FEE."""
    if days_overdue <= 0:
        return 0
    return min(days_overdue * DAILY_LATE_FEE, MAX_LATE_FEE)


class LoanService:
    """Applies the lending rules on top of a Repository."""

    def __init__(self, repo: Repository) -> None:
        self.repo = repo

    def checkout_book(self, member_id: str, book_id: str, today: date) -> Loan:
        """Lend a book to a member.

        Raises KeyError for an unknown book, BookUnavailableError when it is
        already lent out and LoanLimitError when the member has too many loans.
        """
        book = self.repo.get_book(book_id)
        if not book.available:
            raise BookUnavailableError(book_id)
        if len(self.repo.active_loans_for(member_id)) >= MAX_ACTIVE_LOANS:
            raise LoanLimitError(member_id)
        loan = Loan(
            loan_id=uuid.uuid4().hex,
            book_id=book_id,
            member_id=member_id,
            borrowed_on=today,
            due_on=today + timedelta(days=LOAN_PERIOD_DAYS),
        )
        book.available = False
        self.repo.loans[loan.loan_id] = loan
        return loan

    def return_book(self, loan_id: str, today: date) -> int:
        """Close a loan, make the book available again and return the late fee in cents."""
        loan = self.repo.loans[loan_id]
        if not loan.is_active:
            return 0
        loan.returned_on = today
        self.repo.get_book(loan.book_id).available = True
        return calculate_late_fee(loan.days_overdue(today))

    def renew_loan(self, loan_id: str, today: date) -> Loan:
        """Push the due date back by LOAN_PERIOD_DAYS, at most MAX_RENEWALS times."""
        loan = self.repo.loans[loan_id]
        if loan.renewals >= MAX_RENEWALS:
            raise RenewalError("renewal limit reached")
        if loan.days_overdue(today) > 0:
            raise RenewalError("overdue loans cannot be renewed")
        loan.due_on += timedelta(days=LOAN_PERIOD_DAYS)
        loan.renewals += 1
        return loan

    def overdue_loans(self, today: date) -> list:
        """All active loans whose due date has passed."""
        return [l for l in self.repo.loans.values() if l.is_active and l.days_overdue(today) > 0]
