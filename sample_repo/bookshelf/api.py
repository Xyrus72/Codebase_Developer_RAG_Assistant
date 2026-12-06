"""A tiny HTTP router and the request handlers of the Bookshelf API."""

from __future__ import annotations

import json
import re
from datetime import date
from functools import wraps
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Callable, Dict, List, Tuple

from . import auth
from .config import load_settings
from .loans import BookUnavailableError, LoanLimitError, LoanService, RenewalError
from .search import search_books
from .storage import JsonStore

Response = Tuple[int, dict]


class Router:
    """Maps (method, path pattern) pairs to handler functions."""

    def __init__(self) -> None:
        self.routes: List[Tuple[str, re.Pattern, Callable]] = []

    def route(self, method: str, pattern: str):
        """Decorator that registers a handler. ``<name>`` in the pattern becomes a parameter."""
        regex = re.compile("^" + re.sub(r"<(\w+)>", r"(?P<\1>[^/]+)", pattern) + "$")

        def decorator(fn: Callable) -> Callable:
            self.routes.append((method, regex, fn))
            return fn

        return decorator

    def dispatch(self, method: str, path: str, request: dict) -> Response:
        """Find the matching handler and call it; 404 if none matches."""
        for m, regex, fn in self.routes:
            match = regex.match(path)
            if m == method and match:
                return fn(request, **match.groupdict())
        return 404, {"error": "not found"}


router = Router()
settings = load_settings()
store = JsonStore(settings.data_file)
repo = store.load()
loans = LoanService(repo)


def require_auth(fn: Callable) -> Callable:
    """Reject the request with 401 unless it carries a valid Bearer token."""

    @wraps(fn)
    def wrapper(request: dict, **kwargs) -> Response:
        header = request.get("headers", {}).get("Authorization", "")
        token = header[7:] if header.startswith("Bearer ") else ""
        member_id = auth.verify_token(token, settings.secret_key)
        if member_id is None:
            return 401, {"error": "unauthorized"}
        request["member_id"] = member_id
        return fn(request, **kwargs)

    return wrapper


@router.route("POST", "/login")
def handle_login(request: dict) -> Response:
    """Exchange e-mail and password for a session token."""
    body = request["json"]
    member = repo.find_member_by_email(body.get("email", ""))
    if member is None or not auth.verify_password(body.get("password", ""), member.password_hash):
        return 401, {"error": "invalid credentials"}
    return 200, {"token": auth.create_token(member.member_id, settings.secret_key, settings.token_ttl_seconds)}


@router.route("GET", "/books")
def handle_search(request: dict) -> Response:
    """Search the catalogue with the ``q`` query parameter."""
    query = request.get("query", {}).get("q", "")
    results = search_books(repo.books.values(), query)
    return 200, {"books": [b.__dict__ for b in results]}


@router.route("POST", "/loans")
@require_auth
def handle_checkout(request: dict) -> Response:
    """Borrow a book for the logged-in member."""
    try:
        loan = loans.checkout_book(request["member_id"], request["json"]["book_id"], date.today())
    except KeyError:
        return 404, {"error": "unknown book"}
    except BookUnavailableError:
        return 409, {"error": "book already on loan"}
    except LoanLimitError:
        return 422, {"error": "loan limit reached"}
    store.save(repo)
    return 201, {"loan_id": loan.loan_id, "due_on": loan.due_on.isoformat()}


@router.route("POST", "/loans/<loan_id>/return")
@require_auth
def handle_return(request: dict, loan_id: str) -> Response:
    """Return a borrowed book and report the late fee."""
    fee = loans.return_book(loan_id, date.today())
    store.save(repo)
    return 200, {"late_fee": fee}


@router.route("POST", "/loans/<loan_id>/renew")
@require_auth
def handle_renew(request: dict, loan_id: str) -> Response:
    """Renew a loan if the rules allow it."""
    try:
        loan = loans.renew_loan(loan_id, date.today())
    except RenewalError as exc:
        return 409, {"error": str(exc)}
    store.save(repo)
    return 200, {"due_on": loan.due_on.isoformat()}


class Handler(BaseHTTPRequestHandler):
    """Adapter from http.server to the Router."""

    def _handle(self, method: str) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}")
        path, _, qs = self.path.partition("?")
        query: Dict[str, str] = dict(p.split("=", 1) for p in qs.split("&") if "=" in p)
        status, payload = router.dispatch(method, path, {"json": body, "query": query, "headers": dict(self.headers)})
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        self._handle("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._handle("POST")


def main() -> None:
    """Start the HTTP server on settings.port."""
    HTTPServer(("0.0.0.0", settings.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
