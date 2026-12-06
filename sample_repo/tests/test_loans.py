from datetime import date, timedelta

import pytest

from bookshelf.loans import LoanLimitError, LoanService, MAX_ACTIVE_LOANS, calculate_late_fee
from bookshelf.models import Book
from bookshelf.storage import Repository


def make_repo(n_books: int = 10) -> Repository:
    repo = Repository()
    for i in range(n_books):
        repo.add_book(Book(book_id=str(i), title=f"Book {i}", author="A", isbn=str(i)))
    return repo


def test_late_fee_is_capped():
    assert calculate_late_fee(0) == 0
    assert calculate_late_fee(2) == 50
    assert calculate_late_fee(1000) == 1000


def test_loan_limit():
    service = LoanService(make_repo())
    today = date(2024, 1, 1)
    for i in range(MAX_ACTIVE_LOANS):
        service.checkout_book("m1", str(i), today)
    with pytest.raises(LoanLimitError):
        service.checkout_book("m1", "9", today)


def test_return_charges_fee():
    service = LoanService(make_repo())
    loan = service.checkout_book("m1", "0", date(2024, 1, 1))
    fee = service.return_book(loan.loan_id, loan.due_on + timedelta(days=3))
    assert fee == 75
