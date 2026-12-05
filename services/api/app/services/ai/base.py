"""Provider-agnostic model interfaces (plan 5.5).

The rest of the codebase talks to ``ModelProvider`` only. A provider turns one
system instruction + one user message (+ optional images) into ONE JSON object
that matches a response schema. Providers have no tools: they cannot execute
SQL, read files or reach the database."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from app.core.errors import AppError


@dataclass
class ModelResult:
    data: dict                 # parsed JSON object that matched the response schema
    model: str
    provider: str
    latency_ms: int
    input_tokens: int | None
    output_tokens: int | None
    attempts: int


@runtime_checkable
class ModelProvider(Protocol):
    name: str

    def generate_json(self, *, system: str, user: str, response_schema: dict, model: str | None = None,
                      images: list[tuple[str, bytes]] | None = None,   # (mime_type, bytes)
                      temperature: float = 0.1, timeout_s: float | None = None) -> ModelResult:
        """Raises AppError MODEL_ERROR (502) / MODEL_TIMEOUT (504) / MODEL_NOT_CONFIGURED (503)."""
        ...


# One adapter serves both roles today; the aliases keep call sites explicit about
# which capability they need so a vendor can be swapped per role later.
TextModel = ModelProvider
VisionModel = ModelProvider


def model_error(message: str, *, provider: str, attempts: int, reason: str | None = None) -> AppError:
    details: dict = {"provider": provider, "attempts": attempts}
    if reason:
        details["reason"] = reason
    return AppError("MODEL_ERROR", message, status_code=502, details=details)


def model_timeout(timeout_s: float, *, provider: str, attempts: int) -> AppError:
    return AppError(
        "MODEL_TIMEOUT",
        f"The query assistant did not answer within {int(timeout_s)} seconds. Try again, or ask a shorter question.",
        status_code=504, details={"provider": provider, "attempts": attempts, "timeout_s": timeout_s},
    )


def model_not_configured(provider: str) -> AppError:
    return AppError(
        "MODEL_NOT_CONFIGURED",
        "Plain-language questions are not set up on this server yet. Ask an administrator to turn them on.",
        status_code=503, details={"provider": provider},
    )


_FRIENDLY_FAILURES = {
    "MODEL_ERROR": "no usable answer",
    "MODEL_TIMEOUT": "took too long",
    "MODEL_NOT_CONFIGURED": "not set up on this server",
}


def friendly_failure(code: str) -> str:
    """Plain words for an audit summary; the raw code stays in the event metadata."""
    return _FRIENDLY_FAILURES.get(code, code)
