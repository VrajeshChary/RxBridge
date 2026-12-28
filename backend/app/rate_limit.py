"""Sliding-window per-IP rate limiter for live AI endpoints."""

from __future__ import annotations

import math
import threading
import time
from collections import deque

from fastapi import Request, WebSocket

WINDOW_SECONDS = 60.0


def extract_client_ip(conn: Request | WebSocket, trusted_proxy_hops: int = 1) -> str:
    """Resolve client IP using rightmost untrusted X-Forwarded-For hop (Cloud Run GFE).

    Prevents leftmost-IP spoofing by selecting parts[-trusted_proxy_hops].
    """
    forwarded = conn.headers.get("x-forwarded-for", "").strip()
    if forwarded:
        parts = [p.strip() for p in forwarded.split(",") if p.strip()]
        if parts:
            idx = max(0, len(parts) - max(1, trusted_proxy_hops))
            return parts[idx]
    client = conn.client
    return client.host if client and client.host else "unknown"


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window limiter keyed by client IP."""

    def __init__(self, window_seconds: float = WINDOW_SECONDS) -> None:
        self._window = window_seconds
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}

    def check(self, key: str, limit: int) -> tuple[bool, int]:
        """Record a request if under limit; return (allowed, retry_after_seconds)."""
        if limit <= 0:
            return True, 0
        now = time.monotonic()
        cutoff = now - self._window
        with self._lock:
            dq = self._buckets.get(key)
            if dq is None:
                dq = deque()
                self._buckets[key] = dq
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= limit:
                retry_after = max(1, int(math.ceil(self._window - (now - dq[0]))))
                return False, retry_after
            dq.append(now)
            # Occasional lightweight pruning to avoid unbounded memory across ephemeral IPs.
            if len(self._buckets) > 2048:
                stale = [k for k, v in self._buckets.items() if not v or v[-1] <= cutoff]
                for k in stale:
                    self._buckets.pop(k, None)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


rate_limiter = SlidingWindowRateLimiter()
