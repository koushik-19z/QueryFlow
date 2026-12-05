# QueryFlow - single deployable image: FastAPI serves the API under /api/v1 and the
# built React app at /. Build from the repository root:
#
#   docker build -t queryflow .
#
# The image contains NO secrets and NO database. Configure it with environment
# variables at run time (see .env.example and docs/DEPLOYMENT.md):
#   - explicit mode: PLATFORM_DATABASE_URL + TARGET_READER_URL + TARGET_WRITER_URL + TARGET_OWNER_URL
#   - managed mode:  QF_ADMIN_DATABASE_URL (one PostgreSQL instance; roles are provisioned at startup)
# Migrations (alembic upgrade head) run automatically at application startup,
# serialised with an advisory lock, before the server accepts requests.

# ---------------------------------------------------------------- 1. web build
# Debian (glibc) rather than Alpine: the lockfile carries glibc-only optional
# native packages, and esbuild's Linux binary works on both.
FROM node:22-bookworm-slim AS web
WORKDIR /build/apps/web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY apps/web/ ./
# "build" = tsc --noEmit && vite build  ->  /build/apps/web/dist
RUN npm run build

# ------------------------------------------------------------------ 2. runtime
FROM python:3.11-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Runtime dependencies only. requirements.txt is the single pinned list; the
# embedded-PostgreSQL package (pgserver, used for local dev/tests and imported
# lazily only when QF_EMBEDDED_PG=1) and the test/lint tools are left out.
COPY services/api/requirements.txt /tmp/requirements.txt
RUN grep -Ev '^(pgserver|pytest|pytest-asyncio|ruff)==' /tmp/requirements.txt > /tmp/requirements.runtime.txt \
    && pip install -r /tmp/requirements.runtime.txt \
    && rm /tmp/requirements.txt /tmp/requirements.runtime.txt

# Application code. The repo layout is kept (/app/services/api, /app/infra/sql,
# /app/apps/web/dist) because app.core.config resolves these paths from the repo root.
COPY services/api/alembic.ini services/api/pyproject.toml /app/services/api/
COPY services/api/app /app/services/api/app
COPY services/api/migrations /app/services/api/migrations
COPY infra/sql /app/infra/sql
COPY --from=web /build/apps/web/dist /app/apps/web/dist

# Non-root user; /data holds uploaded images and import staging files (mount a
# volume there to keep them across restarts).
RUN useradd --system --uid 10001 --user-group --no-create-home queryflow \
    && mkdir -p /data/uploads \
    && chown -R queryflow:queryflow /data

ENV APP_ENV=production \
    QF_REPO_ROOT=/app \
    QF_EMBEDDED_PG=0 \
    QF_DATA_DIR=/data \
    UPLOAD_DIR=/data/uploads \
    PORT=8000

USER queryflow
WORKDIR /app/services/api
EXPOSE 8000

# Liveness only (no database round trip). Readiness is /api/v1/health/ready.
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8000') + '/api/v1/health', timeout=4)" || exit 1

# One worker: the rate limiter and the schema-snapshot cache are in-process.
# $PORT is honoured for platforms that inject it (Render, Railway, Fly.io, ...).
CMD ["sh", "-c", "exec python -m uvicorn app.main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --no-access-log"]
