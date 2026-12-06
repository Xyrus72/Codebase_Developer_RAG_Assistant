"""Overdue reminder e-mails."""

from __future__ import annotations

import smtplib
from datetime import date
from email.message import EmailMessage
from typing import List

from .loans import LoanService, calculate_late_fee
from .storage import Repository


class EmailNotifier:
    """Sends plain-text e-mails through an SMTP server."""

    def __init__(self, smtp_host: str, sender: str = "library@bookshelf.local") -> None:
        self.smtp_host = smtp_host
        self.sender = sender

    def send(self, to: str, subject: str, body: str) -> None:
        """Send one e-mail."""
        msg = EmailMessage()
        msg["From"] = self.sender
        msg["To"] = to
        msg["Subject"] = subject
        msg.set_content(body)
        with smtplib.SMTP(self.smtp_host) as smtp:
            smtp.send_message(msg)


def build_reminder(title: str, days: int) -> str:
    """Text of the reminder for one overdue book."""
    fee = calculate_late_fee(days) / 100
    return f"'{title}' is {days} day(s) overdue. Current late fee: ${fee:.2f}."


def send_overdue_reminders(repo: Repository, notifier: EmailNotifier, today: date) -> List[str]:
    """E-mail every member who has an overdue loan. Returns the addresses contacted."""
    contacted = []
    for loan in LoanService(repo).overdue_loans(today):
        member = repo.members[loan.member_id]
        book = repo.get_book(loan.book_id)
        notifier.send(member.email, "Overdue book", build_reminder(book.title, loan.days_overdue(today)))
        contacted.append(member.email)
    return contacted
