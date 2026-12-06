"""Thumbs up/down feedback stored in SQLite, plus summary statistics for the dashboard."""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Optional

from .config import FEEDBACK_DB


def _conn() -> sqlite3.Connection:
    conn = sqlite3.connect(FEEDBACK_DB)
    conn.execute(
        """CREATE TABLE IF NOT EXISTS feedback (
            id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, repo TEXT, question TEXT, mode TEXT,
            rating INTEGER, comment TEXT, citations TEXT, latency_ms REAL)"""
    )
    conn.execute(
        """CREATE TABLE IF NOT EXISTS queries (
            id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, repo TEXT, question TEXT, mode TEXT,
            latency_ms REAL, n_hits INTEGER, generator TEXT)"""
    )
    return conn


def log_query(repo: str, question: str, mode: str, latency_ms: float, n_hits: int, generator: str) -> int:
    with _conn() as conn:
        cur = conn.execute(
            "INSERT INTO queries (ts, repo, question, mode, latency_ms, n_hits, generator) VALUES (?,?,?,?,?,?,?)",
            (time.time(), repo, question, mode, latency_ms, n_hits, generator),
        )
        return cur.lastrowid


def add_feedback(repo: str, question: str, mode: str, rating: int, comment: Optional[str],
                 citations: list, latency_ms: Optional[float]) -> None:
    with _conn() as conn:
        conn.execute(
            "INSERT INTO feedback (ts, repo, question, mode, rating, comment, citations, latency_ms) VALUES (?,?,?,?,?,?,?,?)",
            (time.time(), repo, question, mode, 1 if rating > 0 else -1, (comment or "")[:1000],
             json.dumps(citations)[:5000], latency_ms),
        )


def stats() -> dict:
    with _conn() as conn:
        up = conn.execute("SELECT COUNT(*) FROM feedback WHERE rating > 0").fetchone()[0]
        down = conn.execute("SELECT COUNT(*) FROM feedback WHERE rating < 0").fetchone()[0]
        by_mode = [
            {"mode": m, "up": u, "down": d}
            for m, u, d in conn.execute(
                "SELECT mode, SUM(rating > 0), SUM(rating < 0) FROM feedback GROUP BY mode ORDER BY mode")
        ]
        recent = [
            {"ts": ts, "repo": r, "question": q, "mode": m, "rating": rt, "comment": c}
            for ts, r, q, m, rt, c in conn.execute(
                "SELECT ts, repo, question, mode, rating, comment FROM feedback ORDER BY ts DESC LIMIT 15")
        ]
        q_total, q_lat = conn.execute("SELECT COUNT(*), AVG(latency_ms) FROM queries").fetchone()
        lat_by_mode = [
            {"mode": m, "count": n, "avg_latency_ms": round(a or 0, 1)}
            for m, n, a in conn.execute("SELECT mode, COUNT(*), AVG(latency_ms) FROM queries GROUP BY mode")
        ]
    total = up + down
    return {
        "thumbs_up": up, "thumbs_down": down, "satisfaction": round(up / total, 3) if total else None,
        "by_mode": by_mode, "recent": recent, "queries": q_total,
        "avg_latency_ms": round(q_lat or 0, 1), "latency_by_mode": lat_by_mode,
    }
