"""Application settings read from environment variables."""

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    """Runtime configuration for the Bookshelf server."""

    port: int
    data_file: str
    secret_key: str
    smtp_host: str
    token_ttl_seconds: int


def load_settings() -> Settings:
    """Build a Settings object from BOOKSHELF_* environment variables.

    Raises RuntimeError when BOOKSHELF_SECRET_KEY is missing, because session
    tokens cannot be signed safely without it.
    """
    secret = os.environ.get("BOOKSHELF_SECRET_KEY")
    if not secret:
        raise RuntimeError("BOOKSHELF_SECRET_KEY must be set")
    return Settings(
        port=int(os.environ.get("BOOKSHELF_PORT", "8080")),
        data_file=os.environ.get("BOOKSHELF_DATA", "bookshelf.json"),
        secret_key=secret,
        smtp_host=os.environ.get("BOOKSHELF_SMTP_HOST", "localhost"),
        token_ttl_seconds=int(os.environ.get("BOOKSHELF_TOKEN_TTL", "86400")),
    )
