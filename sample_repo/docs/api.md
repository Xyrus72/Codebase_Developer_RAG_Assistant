# HTTP API

All bodies are JSON. Endpoints marked *auth* need `Authorization: Bearer <token>`.

## `POST /login`

Body: `{"email": "...", "password": "..."}`. Returns `{"token": "..."}`.
Returns 401 if the credentials are wrong.

## `GET /books?q=<query>`

Searches the catalogue by title, author and tags. Returns a ranked list.

## `POST /loans` (auth)

Body: `{"book_id": "..."}`. Borrows a book for the logged-in member.
Errors: 404 unknown book, 409 book already on loan, 422 loan limit reached.

## `POST /loans/<loan_id>/return` (auth)

Returns a book. The response includes `late_fee` in cents.

## `POST /loans/<loan_id>/renew` (auth)

Extends the due date by one loan period. At most `MAX_RENEWALS` renewals,
and overdue loans cannot be renewed.
