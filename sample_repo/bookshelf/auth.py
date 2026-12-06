"""Password hashing and signed session tokens."""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import time

PBKDF2_ITERATIONS = 200_000


def hash_password(password: str) -> str:
    """Hash a password with PBKDF2-HMAC-SHA256 and a random salt.

    The result is ``salt$hash`` with both parts base64-encoded.
    """
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(digest).decode()


def verify_password(password: str, stored: str) -> bool:
    """Check a password against a ``salt$hash`` string in constant time."""
    salt_b64, hash_b64 = stored.split("$", 1)
    salt = base64.b64decode(salt_b64)
    expected = base64.b64decode(hash_b64)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS)
    return hmac.compare_digest(digest, expected)


def _sign(message: str, secret_key: str) -> str:
    return hmac.new(secret_key.encode(), message.encode(), hashlib.sha256).hexdigest()


def create_token(member_id: str, secret_key: str, ttl_seconds: int) -> str:
    """Create a session token ``member_id.expiry.signature``."""
    expiry = int(time.time()) + ttl_seconds
    body = f"{member_id}.{expiry}"
    return f"{body}.{_sign(body, secret_key)}"


def verify_token(token: str, secret_key: str) -> str | None:
    """Return the member id if the token is valid and not expired, else None."""
    try:
        member_id, expiry, signature = token.rsplit(".", 2)
    except ValueError:
        return None
    if not hmac.compare_digest(_sign(f"{member_id}.{expiry}", secret_key), signature):
        return None
    if int(expiry) < time.time():
        return None
    return member_id
