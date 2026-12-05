"""In-process sliding-window rate limiter (per user and bucket)."""

from __future__ import annotations

import math
import threading
import time
from collections import defaultdict, deque

from app.core.config import get_settings
from app.core.errors import AppError

_WINDOW_S = 60.0
_lock = threading.Lock()
_hits: dict[tuple[str, str], deque[float]] = defaultdict(deque)


def check_rate_limit(user_id: str, bucket: str, *, limit_per_min: int | None = None) -> None:
    """Records one call; raises AppError 429 RATE_LIMITED when over the limit."""
    limit = limit_per_min if limit_per_min is not None else get_settings().ai_rate_limit_per_min
    if limit <= 0:
        return
    now = time.monotonic()
    key = (user_id, bucket)
    with _lock:
        window = _hits[key]
        while window and now - window[0] >= _WINDOW_S:
            window.popleft()
        if len(window) >= limit:
            retry_after = max(1, math.ceil(_WINDOW_S - (now - window[0])))
            raise AppError(
                "RATE_LIMITED",
                f"Too many requests. Try again in {retry_after} seconds.",
                status_code=429,
                details={"retry_after_s": retry_after},
            )
        window.append(now)


def reset_rate_limits() -> None:
    """Test helper."""
    with _lock:
        _hits.clear()
