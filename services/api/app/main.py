"""QueryFlow API application factory.

- API under /api/v1 (routers auto-discovered from app.api.v1).
- One error envelope for every non-2xx response.
- In production the built SPA (apps/web/dist) is served at / with SPA fallback."""

from __future__ import annotations

import importlib
import pkgutil
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

import app.api.v1 as v1_pkg
from app.core.config import APP_VERSION, get_settings
from app.core.errors import AppError
from app.core.logging import configure_logging, get_logger, request_id_var

API_PREFIX = "/api/v1"
log = get_logger("http")

_STATIC_SUFFIXES: tuple[str, ...] = (
    ".js", ".mjs", ".css", ".map", ".json", ".ico", ".png", ".jpg", ".jpeg", ".gif", ".svg",
    ".webp", ".woff", ".woff2", ".ttf", ".txt", ".xml", ".wasm", ".html",
)

_STATUS_CODES: dict[int, str] = {
    400: "BAD_REQUEST",
    401: "UNAUTHENTICATED",
    403: "INSUFFICIENT_ROLE",
    404: "NOT_FOUND",
    405: "BAD_REQUEST",
    408: "QUERY_TIMEOUT",
    409: "CONFLICT",
    413: "PAYLOAD_TOO_LARGE",
    415: "BAD_REQUEST",
    422: "VALIDATION_ERROR",
    429: "RATE_LIMITED",
    503: "CONNECTION_UNAVAILABLE",
}
_STATUS_MESSAGES: dict[int, str] = {
    401: "Authentication is required.",
    403: "You do not have permission to do this.",
    404: "Not found.",
    405: "Method not allowed.",
    413: "The request is too large.",
    415: "Unsupported media type.",
}


def error_response(status_code: int, code: str, message: str, details: dict | None = None,
                   headers: dict | None = None) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"error": {"code": code, "message": message, "details": details or {}}},
        headers=headers,
    )


def include_v1_routers(app: FastAPI) -> list[str]:
    """Registers every ``router`` found in app/api/v1/*.py. Modules starting with
    "_" and modules without a router (deps.py) are skipped. Import errors
    propagate: a broken route module must fail startup loudly."""
    included: list[str] = []
    for info in sorted(pkgutil.iter_modules(v1_pkg.__path__), key=lambda m: m.name):
        if info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{v1_pkg.__name__}.{info.name}")
        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            app.include_router(router, prefix=API_PREFIX)
            included.append(info.name)
    return included


def _validation_fields(exc: RequestValidationError) -> list[dict]:
    fields = []
    for err in exc.errors()[:50]:
        loc = [str(part) for part in err.get("loc", ())]
        message = str(err.get("msg", "Invalid value."))
        if message.startswith("Value error, "):
            message = message[len("Value error, "):]
        fields.append({"loc": loc, "message": message})
    return fields


def _install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:
        headers = None
        if exc.status_code == 401:
            headers = {"WWW-Authenticate": "Bearer"}
        elif exc.status_code == 429 and "retry_after_s" in exc.details:
            headers = {"Retry-After": str(exc.details["retry_after_s"])}
        return error_response(exc.status_code, exc.code, exc.message, exc.details, headers)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = _validation_fields(exc)
        first = fields[0] if fields else None
        where = ".".join(p for p in first["loc"] if p not in ("body", "query", "path")) if first else ""
        message = "The request is invalid."
        if first:
            message = f"Invalid request: {where + ': ' if where else ''}{first['message']}"
        return error_response(422, "VALIDATION_ERROR", message, {"fields": fields})

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = _STATUS_CODES.get(exc.status_code, "INTERNAL_ERROR" if exc.status_code >= 500 else "BAD_REQUEST")
        detail = exc.detail if isinstance(exc.detail, str) else None
        message = _STATUS_MESSAGES.get(exc.status_code) or detail or "Request failed."
        details: dict = {}
        if exc.status_code == 404:
            details = {"resource": "route", "id": request.url.path}
        return error_response(exc.status_code, code, message, details, getattr(exc, "headers", None))

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        request_id = getattr(request.state, "request_id", None) or request_id_var.get() or str(uuid.uuid4())
        if is_database_unavailable(exc):
            log.warning("database unavailable on %s %s: %s", request.method, request.url.path, type(exc).__name__)
            return database_unavailable_response(request_id)
        log.error(
            "unhandled error on %s %s: %s", request.method, request.url.path, type(exc).__name__,
            exc_info=(type(exc), exc, exc.__traceback__),
        )
        return error_response(
            500, "INTERNAL_ERROR", "Something went wrong on our side. Try again.",
            {"request_id": request_id}, {"X-Request-ID": request_id},
        )


async def _ensure_ready(path: str) -> JSONResponse | None:
    """Starts the databases on the first API request when the host sent no lifespan event,
    and answers 503 with a plain explanation while the start-up is failing."""
    if not path.startswith("/api/"):
        return None
    from app.db import bootstrap

    if bootstrap.is_ready():
        return None
    from starlette.concurrency import run_in_threadpool

    failure = await run_in_threadpool(bootstrap.ensure_bootstrapped)
    if failure is None:
        return None
    retry = int(failure.get("retry_after_s") or 10)
    details = {"server_note": failure.get("hint", ""), "retry_after_s": retry}
    if failure.get("reason"):
        details["reason"] = failure["reason"]
    return error_response(503, failure["code"], failure["message"], details, {"Retry-After": str(retry)})


DB_RETRY_AFTER_S = 5


def is_database_unavailable(exc: BaseException) -> bool:
    """True when ``exc`` means the database could not be reached (connection refused or lost,
    server shut down, compute suspended) rather than a bug or a bad statement."""
    import psycopg
    from sqlalchemy import exc as sa_exc

    if isinstance(exc, sa_exc.DBAPIError):
        if exc.connection_invalidated:
            return True
        exc = exc.orig if exc.orig is not None else exc
    if isinstance(exc, (sa_exc.TimeoutError, sa_exc.DisconnectionError, psycopg.InterfaceError)):
        return True
    if not isinstance(exc, psycopg.OperationalError):
        return False
    # OperationalError also covers statement timeouts and lock timeouts (57014, 55P03): those
    # are not outages. Connection failures carry no SQLSTATE (client side) or class 08; 57P01-03
    # are shutdowns / "cannot connect now"; 53300 is "too many connections".
    sqlstate = getattr(exc, "sqlstate", None) or ""
    return not sqlstate or sqlstate.startswith("08") or sqlstate in {"57P01", "57P02", "57P03", "53300"}


def database_unavailable_response(request_id: str | None = None) -> JSONResponse:
    headers = {"Retry-After": str(DB_RETRY_AFTER_S)}
    if request_id:
        headers["X-Request-ID"] = request_id
    return error_response(
        503, "SERVICE_UNAVAILABLE",
        "QueryFlow couldn't connect to its database. Wait a few seconds and try again.",
        {"server_note": "The database stopped answering after the server had started.",
         "retry_after_s": DB_RETRY_AFTER_S},
        headers,
    )


def _install_middleware(app: FastAPI) -> None:
    settings = get_settings()

    @app.middleware("http")
    async def _request_context(request: Request, call_next):
        incoming = request.headers.get("x-request-id", "")
        request_id = incoming if 8 <= len(incoming) <= 64 and incoming.replace("-", "").isalnum() else str(uuid.uuid4())
        request.state.request_id = request_id
        token = request_id_var.set(request_id)
        started = time.perf_counter()
        status = 500
        try:
            not_ready = await _ensure_ready(request.url.path) if request.method != "OPTIONS" else None
            response: Response = not_ready if not_ready is not None else await call_next(request)
            status = response.status_code
            response.headers["X-Request-ID"] = request_id
            response.headers.setdefault("X-Content-Type-Options", "nosniff")
            response.headers.setdefault("Referrer-Policy", "no-referrer")
            response.headers.setdefault("X-Frame-Options", "DENY")
            if request.url.path.startswith("/api/"):
                response.headers.setdefault("Cache-Control", "no-store")
            return response
        finally:
            path = request.url.path
            if path.startswith("/api/") and not path.startswith(f"{API_PREFIX}/health"):
                log.info(
                    "%s %s -> %s", request.method, path, status,
                    extra={"qf": {
                        "method": request.method, "path": path, "status": status,
                        "duration_ms": int((time.perf_counter() - started) * 1000),
                        "user_id": getattr(request.state, "user_id", None),
                    }},
                )
            request_id_var.reset(token)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-ID"],
        expose_headers=["X-Request-ID", "X-QueryFlow-Truncated", "Content-Disposition", "Retry-After"],
        max_age=600,
    )


def _install_spa(app: FastAPI) -> None:
    """Serves apps/web/dist at / with SPA fallback. The directory is checked per
    request, so a build that finishes after startup is picked up without a restart."""
    dist: Path = get_settings().web_dist_path

    def _api_not_found(path: str) -> JSONResponse:
        return error_response(404, "NOT_FOUND", "Not found.", {"resource": "route", "id": "/" + path})

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def _unknown_api(rest: str) -> JSONResponse:
        return _api_not_found("api/" + rest)

    @app.get("/{full_path:path}", include_in_schema=False)
    def _spa(full_path: str) -> Response:
        root = dist.resolve()
        index = root / "index.html"
        if full_path and not full_path.startswith("."):
            candidate = (root / full_path).resolve()
            if candidate.is_file() and candidate.is_relative_to(root):
                headers = {}
                if candidate.parent.name == "assets":
                    headers["Cache-Control"] = "public, max-age=31536000, immutable"
                return FileResponse(candidate, headers=headers)
            # A missing static asset is a real 404, not an app route. App routes can
            # contain dots too (/data/public.students), so match known asset shapes only.
            last = full_path.rsplit("/", 1)[-1].lower()
            if full_path.startswith("assets/") or last.endswith(_STATIC_SUFFIXES):
                return _api_not_found(full_path)
        if index.is_file():
            return FileResponse(index, media_type="text/html", headers={"Cache-Control": "no-cache"})
        return JSONResponse(
            status_code=200,
            content={
                "service": "queryflow-api",
                "version": APP_VERSION,
                "message": "The API is running. The web app has not been built yet "
                           "(run `npm run build` in apps/web, or use the Vite dev server on port 5173).",
                "api": API_PREFIX,
                "health": f"{API_PREFIX}/health",
            },
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    from starlette.concurrency import run_in_threadpool

    from app.db import bootstrap

    configure_logging(get_settings().log_level)
    # A failed start does not stop the process: API requests answer 503 with a plain
    # explanation (and retry the start-up) instead, and /api/v1/health reports the failure.
    failure = await run_in_threadpool(bootstrap.ensure_bootstrapped)
    if failure is None:
        log.info("QueryFlow API %s ready (env=%s)", APP_VERSION, get_settings().app_env)
    else:
        log.error("QueryFlow API %s started WITHOUT a working database (%s): %s",
                  APP_VERSION, failure["code"], failure.get("hint", ""))
    try:
        yield
    finally:
        await run_in_threadpool(bootstrap.shutdown)


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(settings.log_level)
    app = FastAPI(
        title="QueryFlow API",
        version=APP_VERSION,
        description="Database workspace. Suggested queries are checked by the server, "
                    "the database enforces permissions, and people approve every change.",
        docs_url=f"{API_PREFIX}/docs",
        redoc_url=None,
        openapi_url=f"{API_PREFIX}/openapi.json",
        lifespan=lifespan,
        # No OpenTelemetry export in this deployment. Switching FastAPI's native
        # telemetry off also avoids its logs hook, which is incompatible with the
        # pinned opentelemetry-api (get_logger signature mismatch at request time).
        telemetry={"tracing": False, "metrics": False, "logs": False},
    )
    _install_middleware(app)
    _install_error_handlers(app)
    app.state.routers = include_v1_routers(app)
    _install_spa(app)  # last: catch-all routes
    return app


app = create_app()
