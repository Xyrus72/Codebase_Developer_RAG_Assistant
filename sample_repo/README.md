# Bookshelf

Bookshelf is a small library lending service. Members can search the catalogue,
borrow books, return them, and get reminded when a loan is overdue.

It is intentionally small: it exists as a sample repository for the
Codebase RAG Assistant to index and answer questions about.

## Layout

| Path | Purpose |
|------|---------|
| `bookshelf/models.py` | Dataclasses for `Book`, `Member` and `Loan` |
| `bookshelf/storage.py` | JSON file persistence (`JsonStore`) and the in-memory `Repository` |
| `bookshelf/loans.py` | Lending rules: checkout, return, renewals, late fees |
| `bookshelf/search.py` | Catalogue search with a simple relevance score |
| `bookshelf/auth.py` | Password hashing and signed session tokens |
| `bookshelf/api.py` | Tiny HTTP router and request handlers |
| `bookshelf/notifications.py` | Overdue reminder e-mails |
| `bookshelf/config.py` | Settings loaded from environment variables |
| `web/app.js` | Browser front end that calls the API |

## Running

```bash
pip install -r requirements.txt
python -m bookshelf.api
```

The server listens on port 8080 by default (`BOOKSHELF_PORT` changes it).

## Lending rules (summary)

* A member may hold at most `MAX_ACTIVE_LOANS` (5) books at once.
* A loan lasts `LOAN_PERIOD_DAYS` (14) days and can be renewed twice.
* Late returns cost `DAILY_LATE_FEE` per day, capped at `MAX_LATE_FEE`.

See `docs/architecture.md` and `docs/api.md` for details.
