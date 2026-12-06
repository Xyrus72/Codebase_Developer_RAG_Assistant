# Bookshelf architecture

## Layers

1. **HTTP layer** (`bookshelf/api.py`). A minimal `Router` maps a method and a
   path to a handler function. Handlers parse JSON, call the service layer and
   return a `(status, body)` tuple. Authentication is checked by the
   `require_auth` decorator, which reads the `Authorization: Bearer` header.
2. **Service layer** (`bookshelf/loans.py`, `bookshelf/search.py`,
   `bookshelf/notifications.py`). Business rules live here. `LoanService`
   enforces loan limits and computes late fees.
3. **Storage layer** (`bookshelf/storage.py`). `Repository` keeps books,
   members and loans in dictionaries and `JsonStore` writes them to a single
   JSON file. Writes are atomic: data goes to a temporary file which is then
   renamed over the old one.

## Request flow for borrowing a book

1. The browser calls `POST /loans` with a `book_id` (see `web/app.js`,
   `borrowBook`).
2. `Router.dispatch` finds `handle_checkout`.
3. `require_auth` verifies the session token with `auth.verify_token`.
4. `LoanService.checkout_book` checks availability and the member's loan count,
   creates a `Loan`, and marks the book as unavailable.
5. `JsonStore.save` persists the repository.

## Authentication

Passwords are hashed with PBKDF2-HMAC-SHA256 (`auth.hash_password`) using a
random 16-byte salt and 200,000 iterations. Session tokens are
`member_id.expiry.signature`, where the signature is an HMAC of the first two
parts using `Settings.secret_key`.

## Dependencies

Bookshelf only uses the Python standard library at runtime. `pytest` is used
for tests.
