"""Domain exception types for explicit, zero-mock upstream failure handling."""

from __future__ import annotations


class LiveUpstreamError(Exception):
    """Raised when live Gemini / ADK upstream calls fail after retries.

    Never swallowed into mock or demo fallback data. Mapped by routers to HTTP 503.
    """

    def __init__(
        self,
        detail: str,
        stage: str = "gemini",
        retryable: bool = True,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.stage = stage
        self.retryable = retryable
