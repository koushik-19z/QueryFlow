"""Vercel entry point: runs the existing QueryFlow FastAPI app (services/api, package "app")
as one Python Function. vercel.json sends every /api/... request here.

Nothing in this file is used by local development, Docker or Render."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import quote, unquote

ROOT = Path(__file__).resolve().parent.parent
API_DIR = ROOT / "services" / "api"
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

# Serverless defaults. Anything set in the Vercel project settings wins.
os.environ.setdefault("QF_REPO_ROOT", str(ROOT))
os.environ.setdefault("QF_SERVERLESS", "1")
os.environ.setdefault("APP_ENV", "production")
os.environ.setdefault("QF_EMBEDDED_PG", "0")
os.environ.setdefault("QF_SEED_DEMO", "1")

from app.main import app as fastapi_app  # noqa: E402

# vercel.json rewrites /api/<rest> to /api/index?__qf_path=/api/<rest>. Vercel normally keeps
# the original URL for the function; if it ever hands over the rewritten one instead, the
# original path is restored from that parameter. The parameter never reaches the app.
PATH_PARAM = "__qf_path"


def _restore_path(scope: dict) -> dict:
    """Removes the __qf_path parameter and, when the function was handed the rewritten
    /api/index URL, restores the original path. The query string is split by hand (not
    parse_qsl) so the other parameters keep their exact bytes, and the path is decoded with
    unquote (not unquote_plus): a "+" or an encoded "/" in a path segment stays what it was."""
    raw_query = scope.get("query_string") or b""
    marker = PATH_PARAM.encode() + b"="
    if marker not in raw_query:
        return scope
    original_raw = None
    rest: list[bytes] = []
    for part in raw_query.split(b"&"):
        if part.startswith(marker) and original_raw is None:
            original_raw = part[len(marker):]
        elif part:
            rest.append(part)
    scope = dict(scope)
    scope["query_string"] = b"&".join(rest)
    raw_path = original_raw or b""
    original = unquote(raw_path.decode("latin-1"), encoding="utf-8", errors="replace")
    path = scope.get("path") or ""
    if original.startswith("/api/") and not path.startswith("/api/v"):
        scope["path"] = original
        # ASGI raw_path is the percent-encoded form. Keep the bytes as sent, unless the whole
        # value arrived encoded (for example "%2Fapi%2Fv1..."), in which case re-encode the path.
        scope["raw_path"] = raw_path if raw_path.startswith(b"/") else quote(original, safe="/").encode("ascii")
    return scope


async def app(scope, receive, send):
    """ASGI app that Vercel runs (it looks for the top-level name ``app``)."""
    if scope.get("type") == "http":
        scope = _restore_path(scope)
    await fastapi_app(scope, receive, send)
