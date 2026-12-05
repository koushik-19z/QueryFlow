"""Gemini adapter (Google Generative Language REST API, v1beta).

``POST {GEMINI_API_BASE}/models/{model}:generateContent`` with the key in the
``x-goog-api-key`` header (never in the URL), JSON mode with a response schema,
a per-call timeout and bounded retries on 429 / 5xx / unusable JSON.

The key is never logged, never echoed in an error and never stored."""

from __future__ import annotations

import base64
import json
import re
import time
from collections.abc import Callable

import httpx

from app.core.config import get_settings
from app.core.errors import AppError
from app.core.logging import get_logger, redact, register_secret
from app.services.ai.base import ModelResult, model_error, model_not_configured, model_timeout

log = get_logger("ai.gemini")

MAX_ATTEMPTS = 3                     # 1 call + up to 2 retries
RETRY_STATUS = {429, 500, 502, 503, 504}
BACKOFF_S = (1.5, 4.0)
MAX_RETRY_AFTER_S = 12.0
MAX_OUTPUT_TOKENS = 8192
QUOTA_EXHAUSTED = "quota_exhausted"  # the model's per-day quota is used up; retrying cannot help
_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]{0,99}$")
_NOT_SET_UP_MESSAGE = (
    "The query assistant is not set up correctly on this server. Ask an administrator to check its settings."
)


class GeminiProvider:
    name = "gemini"

    def __init__(self, *, api_key: str | None = None, api_base: str | None = None, default_model: str | None = None,
                 transport: httpx.BaseTransport | None = None, sleep: Callable[[float], None] = time.sleep,
                 fallback_model: str | None = None):
        settings = get_settings()
        self._api_key = settings.model_api_key if api_key is None else api_key
        self._api_base = (api_base or settings.gemini_api_base).rstrip("/")
        self._default_model = default_model or settings.gemini_model
        self._fallback_model = settings.gemini_fallback_model if fallback_model is None else fallback_model
        self._transport = transport
        self._sleep = sleep
        register_secret(self._api_key)

    # ------------------------------------------------------------------ #
    def _body(self, system: str, user: str, response_schema: dict, images: list[tuple[str, bytes]] | None,
              temperature: float) -> dict:
        parts: list[dict] = [{"text": user}]
        for mime_type, data in images or []:
            parts.append({"inlineData": {"mimeType": mime_type, "data": base64.b64encode(data).decode("ascii")}})
        return {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseSchema": response_schema,
                "temperature": temperature,
                "maxOutputTokens": MAX_OUTPUT_TOKENS,
            },
        }

    @staticmethod
    def _retry_after(response: httpx.Response, fallback: float) -> float:
        header = response.headers.get("retry-after")
        try:
            if header:
                return min(max(float(header), 0.5), MAX_RETRY_AFTER_S)
        except ValueError:
            pass
        try:
            for detail in response.json().get("error", {}).get("details", []):
                delay = str(detail.get("retryDelay", ""))
                if delay.endswith("s"):
                    return min(max(float(delay[:-1]), 0.5), MAX_RETRY_AFTER_S)
        except (ValueError, AttributeError, TypeError):
            pass
        return fallback

    @staticmethod
    def _error_status(response: httpx.Response) -> str:
        try:
            status = response.json().get("error", {}).get("status")
            return str(status)[:60] if status else f"HTTP_{response.status_code}"
        except (ValueError, AttributeError):
            return f"HTTP_{response.status_code}"

    @staticmethod
    def _extract(payload: dict) -> tuple[dict | None, str]:
        """-> (parsed object or None, reason when None)."""
        feedback = payload.get("promptFeedback") or {}
        if feedback.get("blockReason"):
            return None, f"blocked:{feedback['blockReason']}"
        candidates = payload.get("candidates") or []
        if not candidates:
            return None, "no_candidates"
        candidate = candidates[0]
        finish = str(candidate.get("finishReason") or "")
        parts = (candidate.get("content") or {}).get("parts") or []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought"))
        if not text.strip():
            return None, f"empty_output:{finish or 'unknown'}"
        text = text.strip()
        if text.startswith("```"):
            text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text).strip()
        try:
            data = json.loads(text)
        except ValueError:
            return None, f"invalid_json:{finish or 'unknown'}"
        if not isinstance(data, dict):
            return None, "not_an_object"
        return data, ""

    # ------------------------------------------------------------------ #
    def generate_json(self, *, system: str, user: str, response_schema: dict, model: str | None = None,
                      images: list[tuple[str, bytes]] | None = None, temperature: float = 0.1,
                      timeout_s: float | None = None) -> ModelResult:
        if not self._api_key:
            raise model_not_configured(self.name)
        model_id = model or self._default_model
        try:
            return self._call(model_id, system, user, response_schema, images, temperature, timeout_s)
        except AppError as exc:
            fallback = self._fallback_model
            if (exc.details or {}).get("reason") != QUOTA_EXHAUSTED or not fallback or fallback == model_id:
                raise
            log.warning("gemini daily quota exhausted model=%s; using fallback model=%s", model_id, fallback)
            return self._call(fallback, system, user, response_schema, images, temperature, timeout_s)

    @staticmethod
    def _daily_quota_exhausted(response: httpx.Response) -> bool:
        """True when a 429 says the per-day quota of this model is used up."""
        try:
            for detail in response.json().get("error", {}).get("details", []):
                for violation in detail.get("violations", []) or []:
                    if "perday" in str(violation.get("quotaId", "")).lower():
                        return True
        except (ValueError, AttributeError, TypeError):
            pass
        return False

    def _call(self, model_id: str, system: str, user: str, response_schema: dict,
              images: list[tuple[str, bytes]] | None, temperature: float, timeout_s: float | None) -> ModelResult:
        if not _MODEL_ID_RE.match(model_id or ""):
            raise model_error(_NOT_SET_UP_MESSAGE, provider=self.name, attempts=0, reason="bad_model_id")
        timeout = float(timeout_s or get_settings().model_timeout_s)
        url = f"{self._api_base}/models/{model_id}:generateContent"
        headers = {"x-goog-api-key": self._api_key, "content-type": "application/json"}
        body = self._body(system, user, response_schema, images, temperature)

        started = time.perf_counter()
        attempts = 0
        last_reason = "unknown"
        with httpx.Client(timeout=httpx.Timeout(timeout, connect=min(10.0, timeout)),
                          transport=self._transport) as client:
            while attempts < MAX_ATTEMPTS:
                attempts += 1
                try:
                    response = client.post(url, headers=headers, json=body)
                except httpx.TimeoutException:
                    log.warning("gemini timeout model=%s attempt=%s timeout_s=%s", model_id, attempts, timeout)
                    raise model_timeout(timeout, provider=self.name, attempts=attempts) from None
                except httpx.HTTPError as exc:
                    last_reason = f"network:{type(exc).__name__}"
                    log.warning("gemini network error model=%s attempt=%s kind=%s", model_id, attempts,
                                type(exc).__name__)
                    if attempts < MAX_ATTEMPTS:
                        self._sleep(BACKOFF_S[min(attempts - 1, len(BACKOFF_S) - 1)])
                    continue

                if response.status_code == 200:
                    try:
                        payload = response.json()
                    except ValueError:
                        payload = {}
                    data, reason = self._extract(payload if isinstance(payload, dict) else {})
                    if data is not None:
                        usage = payload.get("usageMetadata") or {}
                        output = usage.get("candidatesTokenCount")
                        thoughts = usage.get("thoughtsTokenCount")
                        if isinstance(output, int) and isinstance(thoughts, int):
                            output += thoughts
                        latency_ms = int((time.perf_counter() - started) * 1000)
                        log.info(
                            "gemini ok model=%s resolved=%s attempts=%s latency_ms=%s in=%s out=%s",
                            model_id, payload.get("modelVersion"), attempts, latency_ms,
                            usage.get("promptTokenCount"), output,
                        )
                        return ModelResult(
                            data=data, model=model_id, provider=self.name, latency_ms=latency_ms,
                            input_tokens=usage.get("promptTokenCount") if isinstance(
                                usage.get("promptTokenCount"), int) else None,
                            output_tokens=output if isinstance(output, int) else None, attempts=attempts,
                        )
                    last_reason = reason
                    log.warning("gemini unusable output model=%s attempt=%s reason=%s", model_id, attempts, reason)
                    if reason.startswith("blocked"):
                        break
                    if attempts < MAX_ATTEMPTS:
                        self._sleep(BACKOFF_S[min(attempts - 1, len(BACKOFF_S) - 1)])
                    continue

                last_reason = self._error_status(response)
                log.warning("gemini http error model=%s attempt=%s status=%s reason=%s", model_id, attempts,
                            response.status_code, redact(last_reason))
                if response.status_code == 429 and self._daily_quota_exhausted(response):
                    last_reason = QUOTA_EXHAUSTED
                    break
                if response.status_code in RETRY_STATUS and attempts < MAX_ATTEMPTS:
                    self._sleep(self._retry_after(response, BACKOFF_S[min(attempts - 1, len(BACKOFF_S) - 1)]))
                    continue
                if response.status_code in RETRY_STATUS:
                    break
                raise self._fatal(response.status_code, last_reason, attempts)

        if last_reason == QUOTA_EXHAUSTED:
            message = ("The query assistant has reached its daily limit. Try again later, or ask an administrator "
                       "to raise the limit.")
        elif last_reason == "RESOURCE_EXHAUSTED" or last_reason == "HTTP_429":
            message = "The query assistant is busy right now. Wait a moment and try again."
        elif last_reason.startswith("blocked"):
            message = "This request could not be answered. Try rephrasing it."
        else:
            message = "We could not prepare an answer this time. Please try again."
        raise model_error(message, provider=self.name, attempts=attempts, reason=last_reason)

    def _fatal(self, status_code: int, reason: str, attempts: int) -> AppError:
        if status_code in (401, 403):
            message = "The query assistant could not sign in. Ask an administrator to check its settings."
        elif status_code == 404:
            message = _NOT_SET_UP_MESSAGE
        else:
            message = "The request could not be answered. Try rephrasing it."
        return model_error(message, provider=self.name, attempts=attempts, reason=reason)
