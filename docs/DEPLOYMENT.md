# Deploying QueryFlow

QueryFlow runs as one container: FastAPI serves the API under `/api/v1` and the
built web app at `/`. It needs PostgreSQL 16. Asking questions, plain-English
explanations and reading diagrams also need a key for the query assistant
service (Google Gemini API) in `MODEL_API_KEY`; everything else works without
it.

This is a prototype. Deploy it for demonstrations with the seeded University
data only. Do not point it at real data and do not treat a public deployment as
secure. We list the gaps under [Production readiness](#production-readiness).

- [Verification status](#verification-status)
- [The image](#the-image)
- [Database modes](#database-modes)
- [Docker Compose (local)](#docker-compose-local)
- [Render](#render)
- [Railway](#railway)
- [Fly.io](#flyio)
- [Any Docker host](#any-docker-host)
- [Operations](#operations)
- [Production readiness](#production-readiness)
- [Publishing the repository to GitHub](#publishing-the-repository-to-github)

## Verification status

We had no Docker and no git on the development machine. This table says
exactly what we ran and what we did not:

| Item | Status |
|------|--------|
| The application started with the image's exact command (`python -m uvicorn app.main:app --no-access-log`, `APP_ENV=production`) | Run on Windows; health, login, schema, SELECT, denied DROP and the served web app checked over HTTP |
| Managed mode (`QF_ADMIN_DATABASE_URL`) with a **non-superuser** admin role on PostgreSQL 16 | Run for real against a throwaway PostgreSQL 16 cluster, as a pytest test (`tests/test_devops_managed_pg.py`) and as a full application start |
| Explicit-URL mode | Run by the backend team against the embedded PostgreSQL |
| `npm ci` from the lockfile, type-check and build | Run on Windows |
| Linux wheels exist for every pinned Python dependency (Python 3.11, manylinux x86-64) | Checked with a pip dry-run resolve |
| `Dockerfile`, `docker-compose.yml`, `infra/docker/docker-compose.db.yml` | **Never built or started.** Written against the code paths above; the CI `docker` job is their first real run |
| `infra/sql/*.sql` as `docker-entrypoint-initdb.d` scripts | **Not run under Docker.** The same files are applied through psycopg in embedded and managed mode |
| `render.yaml` | **Never applied.** Field names were checked against Render's Blueprint reference; privileges of Render's database user are an assumption (see [Render](#render)) |
| Railway and Fly.io instructions | **Not run.** Written from how the image is configured |
| Embedded PostgreSQL on macOS/Linux | Unit-tested URL handling only; the CI Ubuntu job is its first real run |

If the first CI run on GitHub shows the `docker` job red, the log step prints the
container logs.

## The image

```bash
docker build -t queryflow .
```

Two stages: `node:22-bookworm-slim` runs `npm ci` and `npm run build` in
`apps/web`; `python:3.11-slim` installs `services/api/requirements.txt` without
`pgserver`, `pytest`, `pytest-asyncio` and `ruff` (embedded PostgreSQL and the
test tools are not needed in the image), then copies the API code, `infra/sql`
and the built web app.

| Property | Value |
|----------|-------|
| User | `queryflow` (uid 10001), not root |
| Port | `$PORT`, default 8000 |
| Command | `python -m uvicorn app.main:app --host 0.0.0.0 --port $PORT --no-access-log` (one worker) |
| Migrations | `alembic upgrade head` runs inside application startup, under an advisory lock, before requests are accepted |
| Health check | `GET /api/v1/health` (liveness, no database). Readiness: `GET /api/v1/health/ready` (platform DB, target reader, migrations) |
| Writable path | `/data` (`QF_DATA_DIR`): uploaded images and import staging files. Mount a volume to keep them |
| Defaults baked in | `APP_ENV=production`, `QF_EMBEDDED_PG=0`, `QF_REPO_ROOT=/app`, `QF_DATA_DIR=/data`, `UPLOAD_DIR=/data/uploads` |
| Secrets baked in | None. `.env` is excluded by `.dockerignore` |

Because `APP_ENV=production` is the image default, the container refuses to
start until `APP_SECRET_KEY` is set to a private value (a missing key or a
published placeholder is rejected). The bundled `docker-compose.yml` sets
`APP_ENV=local` instead; there a missing or placeholder key is never used for
signing either: the app generates a random key once, stores it in
`/data/app_secret.key` (the `app_data` volume) and logs a warning. Managed mode
(`QF_ADMIN_DATABASE_URL`) always needs a real key, because the target role
passwords are derived from it.

Run a single worker. The rate limiter and the schema-snapshot cache live in
process memory; several workers or replicas would each have their own.

## Database modes

QueryFlow always uses two logical databases: the **platform** database (its own
tables, managed by Alembic) and the **target** database `university` (the data
users query, with the `sandbox` schema for approved DDL). Three roles act on the
target: `queryflow_reader` for every read, `queryflow_writer` for approved
mutations, and an owner role for introspection and approved sandbox DDL.

### Explicit URLs

You create the databases and roles; the app only migrates the platform database.

```
PLATFORM_DATABASE_URL=postgresql+psycopg://<platform-owner>:<pw>@<host>:5432/queryflow
TARGET_OWNER_URL=postgresql+psycopg://<target-owner>:<pw>@<host>:5432/university
TARGET_READER_URL=postgresql+psycopg://queryflow_reader:<pw>@<host>:5432/university
TARGET_WRITER_URL=postgresql+psycopg://queryflow_writer:<pw>@<host>:5432/university
```

Setting up the target by hand:

```bash
# as the role that should own the tables, connected to the university database
psql "$TARGET_OWNER_DSN" -v ON_ERROR_STOP=1 -f infra/sql/01-university.sql
# as a role that may create roles (superuser, or CREATEROLE and owner of the tables)
psql "$TARGET_ADMIN_DSN" -v ON_ERROR_STOP=1 -f infra/sql/02-roles.sql
psql "$TARGET_ADMIN_DSN" -c "ALTER ROLE queryflow_reader PASSWORD '<new>'" \
                         -c "ALTER ROLE queryflow_writer PASSWORD '<new>'"
```

`02-roles.sql` creates the two roles with placeholder passwords: change them
before the database is reachable by anyone else. If the platform and target
databases share one PostgreSQL instance, also run
`REVOKE ALL ON DATABASE <platform-db> FROM PUBLIC;` so the target roles cannot
connect to the platform database. `postgres://` and `postgresql://` URL
spellings are accepted and normalised to the psycopg 3 driver.

### Managed single instance (`QF_ADMIN_DATABASE_URL`)

For hosts that give you **one** PostgreSQL instance with **one** user and one
database (Render, Railway, Fly Postgres, most managed offerings). Set:

```
QF_EMBEDDED_PG=0
QF_ADMIN_DATABASE_URL=postgresql://<user>:<password>@<host>:5432/<database>
APP_SECRET_KEY=<a private random value>
```

At every startup, `app.db.bootstrap.provision_managed` does the following,
idempotently and under an advisory lock:

1. Uses the database in the URL as the **platform** database.
2. Creates `queryflow_reader` and `queryflow_writer` if missing (`LOGIN
   NOINHERIT`, no other attributes) and sets their passwords. The passwords are
   derived from `APP_SECRET_KEY` with HMAC-SHA256, so nothing extra has to be
   stored and every instance of the app computes the same values. Rotating
   `APP_SECRET_KEY` rotates them at the next start (and signs everyone out).
3. Creates the database `university` in the same instance if missing.
4. Applies `infra/sql/01-university.sql` and `02-roles.sql` to it as the admin
   role: the Appendix A tables and seed data in `public`, the empty `sandbox`
   schema, the grants, default privileges and role-level settings
   (`default_transaction_read_only = on` for the reader, timeouts for both).
5. Revokes all privileges on the platform database from `PUBLIC` and from both
   target roles, then **checks** that neither role has `CONNECT` on it. If either
   still does, startup fails instead of continuing.
6. Derives the four URLs in memory. Any of them that you set explicitly is kept.

So one instance hosts two databases, and separation between them is enforced by
PostgreSQL's per-database `CONNECT` privilege:

```
PostgreSQL instance
├── database <platform>      owner: admin role      CONNECT: admin role only
│     public.*               users, workspaces, drafts, runs, approvals, audit (Alembic)
└── database university      owner: admin role      CONNECT: admin, queryflow_reader, queryflow_writer
      public.*               departments, students, courses, enrollments   reader: SELECT · writer: SELECT/INSERT/UPDATE/DELETE
      sandbox.*              tables from approved image proposals / imports   same grants through default privileges
```

Requirements and trade-offs:

- The admin role needs **CREATEDB** (unless `university` already exists) and
  **CREATEROLE** (unless both roles already exist and it may alter them), and it
  must own the platform database. It does not need to be a superuser; this was
  tested with a plain `CREATEDB CREATEROLE` role on PostgreSQL 16. When a
  privilege is missing, startup stops with a message naming it.
- **The target owner and the platform owner are the same role in this mode.**
  With Docker Compose they are different roles on different servers. The owner
  connection is only used for schema introspection and for DDL that the policy
  gate has confined to `sandbox` and an admin has approved, but the database
  itself would not stop that role from reaching the platform database. For
  stronger separation use explicit URLs with a dedicated target owner, or two
  instances.
- The database name `university` is fixed.
- A connection pooler in transaction mode (PgBouncer) is not supported for
  these URLs: the app relies on session and `SET LOCAL` semantics and on
  advisory locks. Use direct connection strings.

### Embedded (`QF_EMBEDDED_PG=1`)

Local development and tests only. Not available in the Docker image (the
package is not installed there).

## Docker Compose (local)

```bash
cp .env.example .env     # optional: MODEL_API_KEY=..., or MODEL_PROVIDER=mock
docker compose up --build
# http://localhost:8000
```

- `platform-db` and `university-db` are separate `postgres:16-alpine`
  containers. `university-db` mounts `infra/sql/01-university.sql` and
  `02-roles.sql` read-only into `/docker-entrypoint-initdb.d`; they run once,
  when the volume is empty. `docker compose down -v` resets everything.
- The app uses explicit URLs with the placeholder passwords written in
  `docker-compose.yml` and `02-roles.sql`. They are marked local-only. Database
  ports are published on `127.0.0.1` only (5433 and 5434).
- In the official PostgreSQL image the `POSTGRES_USER` (`db_owner`) is that
  server's superuser. That matches the plan's Appendix A and is acceptable for a
  local demo; it is another reason not to expose this stack.
- Compose reads `.env` for substitution only. Just these variables are passed
  through: `APP_SECRET_KEY`, `MODEL_PROVIDER`, `MODEL_API_KEY`, `GEMINI_MODEL`,
  `GEMINI_FALLBACK_MODEL`, `LOG_LEVEL`, `QF_HTTP_PORT`.
- To run the API from source against containers, use
  `docker compose -f infra/docker/docker-compose.db.yml up -d` and the URLs in
  that file's header.

## Render

[`render.yaml`](../render.yaml) is a Blueprint with one Docker web service and
one managed PostgreSQL 16 instance, wired through managed mode.

1. Push the repository to GitHub.
2. Render dashboard: **New → Blueprint**, select the repository.
3. Enter `MODEL_API_KEY` (the query assistant key) when asked. It is declared
   `sync: false`, so it lives only in Render. Leave it empty to deploy without
   questions, explanations and diagram reading, or change `MODEL_PROVIDER` to
   `mock` for fixed demo answers.
4. Apply. The first start provisions the databases and roles and seeds the demo
   accounts.

What the Blueprint sets: `APP_ENV=production`, a generated `APP_SECRET_KEY`,
`QF_EMBEDDED_PG=0`, `QF_ADMIN_DATABASE_URL` from the database's
`connectionString`, `QF_SEED_DEMO=1`, the query assistant settings
(`MODEL_PROVIDER`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`), `LOG_LEVEL`, and the
health check path `/api/v1/health`. Render injects `PORT`.

We could not check these assumptions from the development machine:

- **Privileges of Render's database user.** Managed mode needs CREATEDB and
  CREATEROLE. Render documents creating additional databases with
  `CREATE DATABASE`; whether the user may also create roles is not stated there.
  If it may not, the service log shows
  `The role in QF_ADMIN_DATABASE_URL cannot create the role queryflow_reader (it lacks CREATEROLE)`
  and the service does not start. Fallback: create the two roles and the
  `university` database another way (or use a second database service), run the
  two SQL files as shown under [Explicit URLs](#explicit-urls), and set the four
  explicit URLs as environment variables instead of `QF_ADMIN_DATABASE_URL`.
- **Free plans.** The Blueprint asks for the free web and database plans. Free
  web services sleep when idle and have no persistent disk, so uploaded images
  disappear on restart (schema proposals already saved keep working; only the
  stored picture is lost). Free databases are removed by Render after a limited
  period. Check Render's current terms; move to paid plans and add a disk at
  `/data` to keep data.
- **Response time of the query assistant service.** A call to the default
  `gemini-flash-latest` can take longer than a minute. If the platform's request
  timeout is shorter, set `GEMINI_MODEL` to `gemini-flash-lite-latest`.

`QF_SEED_DEMO=1` creates accounts whose passwords are printed in the README.
For anything but a throwaway demo set it to `0` **before the first deploy**
(changing it later does not remove accounts that already exist) and register
your own account.

## Railway

1. New project → **Deploy from GitHub repo**. Railway builds the root
   `Dockerfile`.
2. Add a **PostgreSQL** service to the project.
3. On the app service set variables:
   - `QF_ADMIN_DATABASE_URL` = `${{Postgres.DATABASE_URL}}` (the reference to
     the database service's private URL)
   - `APP_SECRET_KEY` = a long random value
   - `MODEL_API_KEY` = your key (or `MODEL_PROVIDER=mock`)
   - optionally `QF_SEED_DEMO=0`
4. Railway injects `PORT`; set the health check path to `/api/v1/health`.
5. Attach a volume at `/data` to keep uploads.

The Dockerfile deliberately has no `VOLUME` instruction because Railway rejects
it. Railway's PostgreSQL user is normally the instance superuser, which
satisfies managed mode.

## Fly.io

There is no `fly.toml` in the repository. The outline:

```bash
fly launch --no-deploy                 # detects the Dockerfile; set internal_port = 8000
fly postgres create                    # or Fly's managed Postgres
fly postgres attach <pg-app-name>      # sets DATABASE_URL on the app
fly secrets set QF_ADMIN_DATABASE_URL="<the DATABASE_URL value>" \
                APP_SECRET_KEY="$(openssl rand -base64 48)" \
                MODEL_API_KEY="<key>"
fly volumes create qf_data --size 1    # mount at /data in fly.toml
fly deploy
```

The app does not read `DATABASE_URL`; copy its value into
`QF_ADMIN_DATABASE_URL`. `fly postgres attach` creates a dedicated user; if it
lacks CREATEDB or CREATEROLE, use the cluster's `postgres` operator credentials
for `QF_ADMIN_DATABASE_URL` or fall back to explicit URLs. Add an HTTP health
check on `/api/v1/health` and keep the machine count at one.

## Any Docker host

```bash
docker build -t queryflow .
docker run -d --name queryflow -p 8000:8000 -v queryflow_data:/data \
  -e APP_SECRET_KEY="$(openssl rand -base64 48)" \
  -e QF_ADMIN_DATABASE_URL="postgresql://<user>:<password>@<db-host>:5432/<database>" \
  -e MODEL_API_KEY="<key>" \
  queryflow
```

Put a TLS-terminating reverse proxy in front (Caddy, nginx, Traefik, a cloud
load balancer). Recommended proxy settings:

- request body limit around 12 MB (uploads are capped at `UPLOAD_MAX_MB=10` and
  `IMPORT_MAX_MB=5`, but the application only measures a body after receiving it);
- read timeout of at least 120 s for `/api/v1/ai/*` and `/api/v1/images/*`
  (`MODEL_TIMEOUT_S` is 90, with retries);
- no caching of `/api/*` (the app already sends `Cache-Control: no-store`).

The app sets `X-Content-Type-Options`, `X-Frame-Options: DENY` and
`Referrer-Policy` itself. It does not set HSTS or a Content-Security-Policy for
the web app; add them at the proxy.

## Operations

| Task | How |
|------|-----|
| Liveness / readiness | `GET /api/v1/health`, `GET /api/v1/health/ready` |
| Logs | JSON lines on stdout with a request id; registered secrets and credential-like keys are redacted |
| Non-secret runtime summary | `python -m app.cli info` (from `/app/services/api` in the container) |
| Migrate only | `python -m app.cli migrate` |
| Seed demo accounts | `python -m app.cli seed` |
| Restore the University demo data | `python -m app.cli reset-university --yes` (drops and re-creates the four demo tables and everything in `sandbox`) |
| Rotate the query assistant key | Change `MODEL_API_KEY`, restart |
| Rotate `APP_SECRET_KEY` | Change it, restart. All sessions end; in managed mode the reader and writer passwords change with it |
| Backups | Not provided. Use the database host's backups for the platform database; the demo target can be re-created from `infra/sql` |
| Upgrades | Deploy the new image; migrations run at startup. There is no downgrade automation |

## Production readiness

Section 11.2 of our plan lists the minimum before real users. This is where
the prototype stands against it:

| Area | Minimum readiness | State in this repository |
|------|-------------------|--------------------------|
| Network | TLS; private DB networks; egress control; no public DB port; secure outbound connector | TLS is the host's job. Compose binds DB ports to localhost. No egress control. There is no connector: only the preconfigured target exists |
| Secrets | Managed secret storage; encryption; rotation and revocation runbook; none in source control | Secrets come from environment variables; `.env` is gitignored; no runbook; database role passwords in Compose are placeholders |
| Identity | Strong authentication; session expiry; MFA for admins | Email + password with bcrypt; JWT expiry (12 h default); a per-email login throttle. No MFA, no password reset, no email verification, no token revocation, open registration |
| Authorization | Workspace, connection, table and operation checks on every request; access review | Workspace, connection and operation checks are enforced and tested. No per-table permissions inside a target; no access review tooling |
| Reliability | Backups, tested restore, migrations, health checks, rate limits, incident runbook | Migrations, health checks and in-process rate limits exist. No backups, no restore test, no runbook, single process |
| Observability | Structured logs, metrics, trace IDs, model latency, SQL outcomes, PII redaction | Structured logs with request ids, plus latency and token counts of query assistant calls; run outcomes in the database. No metrics endpoint, no tracing, no dashboards |
| Data governance | Retention policy for prompts, SQL, images, previews, audit | Switches for prompts, SQL text and upload lifetime. Audit events and run history are kept indefinitely; no deletion or export tooling |
| Security testing | Dependency scanning, secret scanning, threat model review, external test | A written threat model (docs/SECURITY.md) and a large policy test suite. No dependency or secret scanning in CI, no external review |

Until those gaps are closed: demo data only, treat every account on a public
deployment as untrusted, and delete the deployment when the demo is over.

## Publishing the repository to GitHub

From the repository root, on a machine with git:

```bash
git init -b main
git add .
git status          # confirm that .env, .qf-data/, node_modules/ and apps/web/dist/ are NOT listed
git commit -m "QueryFlow v0.1.0 prototype"
git remote add origin https://github.com/<you>/queryflow.git
git push -u origin main
```

`.gitignore` already excludes `.env`, local data directories, virtualenvs,
`node_modules` and build output. The real `MODEL_API_KEY` exists only in `.env`;
we scanned the repository again during the documentation pass and no other file
contains it. CI starts on the first push and needs no repository secrets.
