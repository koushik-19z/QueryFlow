"""AI orchestration package (docs/API.md 4.8).

``get_provider()`` is the single entry point to a model. The provider is chosen
by ``MODEL_PROVIDER`` (``gemini`` | ``mock``); tests inject fakes with
``set_provider_override``. Nothing in this package executes SQL or opens a
target database connection: model output is a candidate that the policy gate
validates and a person reviews."""

from __future__ import annotations

import threading

from app.core.config import get_settings
from app.core.logging import get_logger
from app.services.ai.base import (
    ModelProvider,
    ModelResult,
    TextModel,
    VisionModel,
    model_error,
    model_not_configured,
    model_timeout,
)
from app.services.ai.context import build_schema_context
from app.services.ai.prompts import PROMPT_VERSIONS

log = get_logger("ai")

_override: ModelProvider | None = None
_cached: tuple[tuple, ModelProvider] | None = None
_lock = threading.Lock()


def set_provider_override(provider: ModelProvider | None) -> None:
    """Tests inject a fake provider; ``None`` restores the configured one."""
    global _override
    _override = provider


def get_provider() -> ModelProvider:
    """Provider from MODEL_PROVIDER; honours the override."""
    global _cached
    if _override is not None:
        return _override
    settings = get_settings()
    name = (settings.model_provider or "gemini").strip().lower()
    key = (name, settings.model_api_key, settings.gemini_api_base, settings.gemini_model)
    with _lock:
        if _cached is not None and _cached[0] == key:
            return _cached[1]
        if name == "mock":
            from app.services.ai.mock import MockProvider

            provider: ModelProvider = MockProvider()
        elif name == "gemini":
            from app.services.ai.gemini import GeminiProvider

            provider = GeminiProvider()
        else:
            raise model_not_configured(name)
        _cached = (key, provider)
        return provider


def model_configured() -> bool:
    """True when a model call can be attempted (used by /health/ready and /settings)."""
    if _override is not None:
        return True
    settings = get_settings()
    name = (settings.model_provider or "").strip().lower()
    if name == "mock":
        return True
    return name == "gemini" and bool(settings.model_api_key)


def text_model_id(provider: ModelProvider | None = None) -> str | None:
    """Model id for text calls; None lets a non-Gemini provider use its own default."""
    provider = provider or get_provider()
    return get_settings().gemini_model if provider.name == "gemini" else None


def vision_model_id(provider: ModelProvider | None = None) -> str | None:
    provider = provider or get_provider()
    return get_settings().gemini_vision_model if provider.name == "gemini" else None


def model_info(results: list[ModelResult], prompt_key: str) -> dict:
    """``ModelInfo`` JSON for one logical operation that made one or more model calls."""
    last = results[-1]
    inputs = [r.input_tokens for r in results if r.input_tokens is not None]
    outputs = [r.output_tokens for r in results if r.output_tokens is not None]
    return {
        "provider": last.provider,
        "model": last.model,
        "prompt_version": PROMPT_VERSIONS[prompt_key],
        "latency_ms": int(sum(r.latency_ms for r in results)),
        "input_tokens": sum(inputs) if inputs else None,
        "output_tokens": sum(outputs) if outputs else None,
        "attempts": int(sum(max(1, r.attempts) for r in results)),
    }


def log_model_call(operation: str, info: dict, outcome: str) -> None:
    """One structured line per logical model operation. No prompt, SQL, schema or key."""
    log.info(
        "model call %s -> %s", operation, outcome,
        extra={"qf": {"operation": operation, "outcome": outcome, "provider": info.get("provider"),
                      "model": info.get("model"), "prompt_version": info.get("prompt_version"),
                      "latency_ms": info.get("latency_ms"), "input_tokens": info.get("input_tokens"),
                      "output_tokens": info.get("output_tokens"), "attempts": info.get("attempts")}},
    )


__all__ = [
    "ModelResult", "ModelProvider", "TextModel", "VisionModel", "PROMPT_VERSIONS",
    "get_provider", "set_provider_override", "model_configured", "text_model_id", "vision_model_id",
    "model_info", "log_model_call", "build_schema_context", "model_error", "model_timeout", "model_not_configured",
]
