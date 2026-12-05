# QueryFlow

An AI-assisted database workspace. Ask a question in plain language (English or
Bangla), upload an ER diagram, or write SQL yourself; QueryFlow shows the SQL,
explains it, validates it on the server and only then runs it under a
least-privilege database role. Data changes and schema changes run only after an
explicit human approval.

> The model proposes. The backend validates. The database enforces. The user approves.

**Status: working prototype (v0.1.0).** It runs end to end against a seeded
University demo database. It is not hardened for real data: read
[Known limitations](#known-limitations) and [docs/SECURITY.md](docs/SECURITY.md)
before deploying it anywhere public.

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Quick start without Docker](#quick-start-without-docker)
- [Quick start with Docker Compose](#quick-start-with-docker-compose)
- [Demo accounts](#demo-accounts)
- [Five-minute demo](#five-minute-demo)
- [Security model](#security-model)
- [What the model sees](#what-the-model-sees)
- [Configuration](#configuration)
- [Testing](#testing)
- [Benchmark](#benchmark)
- [Deployment](#deployment)
- [Known limitations](#known-limitations)
- [Roadmap](#roadmap)
- [Repository layout](#repository-layout)

## Features

IDs refer to the feature inventory of the product plan.

| ID | Feature | Where in the app | What it does |
|----|---------|------------------|--------------|
| F-001 | Authentication and workspaces | `/login`, `/register`, Settings | Email + password (bcrypt), JWT bearer token. Registering creates a personal workspace. Roles: owner, admin, editor, viewer. Every route checks workspace membership on the server. |
| F-002 | PostgreSQL demo connection | Connections | Each workspace gets the preconfigured "University (demo)" connection. Health test shows the reader, writer and owner roles. Arbitrary hosts are refused. |
| F-003 | Schema explorer | Schema tree in Studio, Data, ERD | Tables, columns, types, primary and foreign keys from live metadata. |
| F-004 | Schema snapshot cache | Connections, schema tree refresh | Versioned snapshots with a hash and "last synced" time. |
| F-005 | Natural language to SQL | Ask QueryFlow | A prompt becomes a candidate statement grounded in the schema snapshot. Ambiguous requests get one clarifying question instead of a guess. |
| F-006 | SQL explanation | Ask, SQL Studio | Plain-language summary and steps (tables, joins, filters, output). |
| F-007 | Editable SQL IDE | SQL Studio | Monaco editor (bundled locally, no CDN) with tabs, schema-aware autocomplete, format, saved queries. |
| F-008 | SQL parsing and policy gate | every execution path | SQLGlot AST checks on the server: one statement, allowed statement class, no dangerous functions, no system catalogs, every table and column resolved against the snapshot. |
| F-009 | Read-only execution | Ask, SQL Studio, Builder | SELECT runs as `queryflow_reader` in a READ ONLY transaction with statement timeout, lock timeout, row cap and byte cap. |
| F-010 | Results table and export | result grid | Virtualised grid, truncation notice, chart toggle, CSV export. |
| F-011 | Query history | History | Status, duration, row count, SQL (per retention setting). Re-open in Studio re-validates; nothing is replayed blindly. |
| F-012 | Audit events | History, Audit tab | Every execution, denial, error and approval is recorded, attributable, searchable and hash-chained per workspace. |
| F-013 | Image upload and parsing | Image to SQL | PNG, JPEG, WEBP and GIF (first frame). Size, magic-byte, dimension and pixel checks; re-encoded to PNG; stored privately. |
| F-014 | Image-to-schema proposal | Image to SQL | Entities, attributes, types, keys and relationships with confidence values, as an editable proposal with a live diagram. |
| F-015 | DDL preview and approval | Image to SQL, Approvals | Server-built DDL into the `sandbox` schema only. Admin or owner must type a confirmation phrase. |
| F-016 | Visual table browser | Data | Server-side paging, sorting, filtering; row drawer; structure tab; CSV export. |
| F-017 | Guided record update | Data | Insert, edit, delete through a form. Preview shows SQL, diff, before-image and affected rows, then goes through approval. |
| F-018 | Visual query builder | Builder | Pick tables, FK-suggested joins, columns, filters, grouping, ordering; the server generates editable SQL. |
| F-019 | CSV / Excel import | Import | Map columns and types, preview, then an approved import creates a new table in `sandbox` in one transaction. |
| F-020 | Schema / ERD canvas | ERD | Tables and relationships on a canvas with search, minimap and PNG/SVG export. |
| F-021 | Query optimization hints | SQL Studio (Explain) | EXPLAIN (optionally ANALYZE) of an approved SELECT, with cautious evidence-based hints. |
| F-022 | Bangla prompts | Ask QueryFlow | Same pipeline and the same policy gate; explanations come back in Bangla. |
| F-024 | Team approval workflow | Approvals | Editors request a change; admins and owners approve or reject with a reason; high-risk changes need typed confirmation. |

Not built: F-023 (MySQL connector) and the P2 items F-025 to F-028.

## Architecture

A modular monolith: one FastAPI process serves the JSON API under `/api/v1` and
the built React app at `/`. Two logically separate PostgreSQL databases: the
platform database (QueryFlow's own records) and the target database (the data
users query).

```mermaid
flowchart LR
    subgraph Browser
        SPA["React SPA<br/>Ask · Image to SQL · SQL Studio · Data<br/>Builder · Import · ERD · History · Approvals"]
    end

    subgraph API["FastAPI process (services/api)"]
        R["api/v1 routers<br/>auth · RBAC · request validation"]
        AI["services.ai / services.images<br/>prompt building, proposals"]
        P["services.sql_policy<br/>SQLGlot AST gate"]
        X["services.execution / mutations / imports<br/>bounded reads, approved writes"]
        S["services.schema<br/>introspection + snapshots"]
        A["services.audit<br/>events + runs"]
    end

    M[("Gemini REST API<br/>JSON-schema output, no tools")]
    PDB[("Platform DB: queryflow<br/>users, workspaces, drafts,<br/>runs, approvals, audit")]
    TDB[("Target DB: university<br/>public = demo data<br/>sandbox = approved DDL")]
    U[/"Private uploads directory"/]

    SPA -- "JWT + JSON over /api/v1" --> R
    R --> AI --> M
    AI -- "candidate SQL (untrusted)" --> P
    R --> P --> X
    R --> S
    X -- "reader: every read" --> TDB
    X -- "writer: approved DML only" --> TDB
    X -- "owner: approved sandbox DDL only" --> TDB
    S -- "owner: metadata only" --> TDB
    R --> A --> PDB
    R --> PDB
    AI --> U
```

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (trust boundaries,
request flows, roles), [docs/API.md](docs/API.md) (the HTTP contract),
[docs/adr/ADR-001-postgresql-first-modular-monolith.md](docs/adr/ADR-001-postgresql-first-modular-monolith.md).

| Layer | Stack |
|-------|-------|
| Web | React 18, TypeScript, Vite 5, Tailwind CSS, Monaco (bundled), @xyflow/react, TanStack Query, Recharts, React Router |
| API | Python 3.11, FastAPI, Pydantic v2, SQLAlchemy 2 + psycopg 3, Alembic, SQLGlot, Pillow, httpx |
| Data | PostgreSQL 16 (embedded through `pgserver` for local use, containers or a managed instance otherwise) |
| Model | Google Gemini through the Generative Language REST API, behind a provider interface (`gemini` or the offline `mock`) |

## Quick start without Docker

You need Python 3.11 and Node.js 20 or newer (22 recommended). No PostgreSQL
install is needed: the API starts a private PostgreSQL 16 from the `pgserver`
pip package under `.qf-data/` and creates both databases, the three database
roles, the schema, the seed data and the demo accounts.

**Windows (PowerShell)**

```powershell
git clone <your-fork-url> queryflow
cd queryflow
Copy-Item .env.example .env          # then put your Gemini key in MODEL_API_KEY (optional, see below)

py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r services\api\requirements.txt

cd apps\web
npm ci
npm run build
cd ..\..

.\.venv\Scripts\python.exe infra\scripts\run_local.py
```

**macOS / Linux**

```bash
git clone <your-fork-url> queryflow
cd queryflow
cp .env.example .env                 # then put your Gemini key in MODEL_API_KEY (optional, see below)

python3.11 -m venv .venv
.venv/bin/python -m pip install -r services/api/requirements.txt

(cd apps/web && npm ci && npm run build)

.venv/bin/python infra/scripts/run_local.py
```

Open http://127.0.0.1:8000 and sign in with a [demo account](#demo-accounts).
The first start takes a little longer while PostgreSQL initialises its data
directory.

Notes:

- **Model key.** Without `MODEL_API_KEY` everything except the AI and image
  features works; those answer `503 MODEL_NOT_CONFIGURED`. To try the whole UI
  without a key or network, set `MODEL_PROVIDER=mock` in `.env` (deterministic
  canned answers for the demo prompts). Keys for Gemini come from Google AI
  Studio. A free-tier key allowed about 20 requests per day on
  `gemini-flash-latest` when this was written; QueryFlow then falls back to
  `GEMINI_FALLBACK_MODEL`.
- **Platform support.** The project was developed and verified on Windows 11.
  On macOS and Linux the embedded PostgreSQL listens on a unix socket instead of
  TCP; that code path is unit-tested but had not been run end to end when this
  was written. If it gives you trouble, use Docker Compose below.
- **Windows Smart App Control.** On machines with Smart App Control / WDAC the
  compiled SQLAlchemy wheel can be blocked; the start then fails with
  `ImportError: DLL load failed ... An Application Control policy has blocked this file`
  (`run_local.py` prints these same two commands when it sees that error).
  Install the pure-Python wheel of the same version instead:

  ```powershell
  .\.venv\Scripts\python.exe -m pip download sqlalchemy==2.1.9 --no-deps --only-binary=:all: --platform any --implementation py --abi none --python-version 3.11 -d wheels
  .\.venv\Scripts\python.exe -m pip install --force-reinstall --no-deps wheels\sqlalchemy-2.1.9-py3-none-any.whl
  ```
- **One command on Windows.** `.\infra\scripts\start.ps1` builds the web app
  when `apps\web\dist` is missing and starts the API. It looks for
  `.venv\Scripts\python.exe` in the repository, then `python` on PATH; pass
  `-Python` / `-NodeDir` to point it elsewhere.
- **Stopping.** Ctrl+C stops the API and its PostgreSQL. If the API process was
  killed hard, run `python -m app.cli stop-db` from `services/api`.
- **Frontend development.** Run `npm run dev` in `apps/web` (port 5173, proxies
  `/api` to `http://127.0.0.1:8000`; override with the `QF_API_PROXY`
  environment variable) next to `run_local.py --reload`.
- **Reset the demo data.** From `services/api`:
  `python -m app.cli reset-university --yes`. To start from nothing, stop the
  API and delete `.qf-data/`.

## Quick start with Docker Compose

Requires Docker with the Compose plugin.

```bash
cp .env.example .env        # optional: set MODEL_API_KEY, or MODEL_PROVIDER=mock
docker compose up --build
```

Open http://localhost:8000. The stack is three containers:

| Service | Image | Purpose | Host port |
|---------|-------|---------|-----------|
| `platform-db` | `postgres:16-alpine` | QueryFlow's own database | `127.0.0.1:5433` |
| `university-db` | `postgres:16-alpine` | Demo target; `infra/sql/01-university.sql` and `02-roles.sql` run on first start | `127.0.0.1:5434` |
| `app` | built from `Dockerfile` | API + web app; runs migrations at startup | `127.0.0.1:8000` |

All passwords in `docker-compose.yml` are local-only placeholders and every
port is bound to 127.0.0.1. `docker compose down -v` deletes the data volumes;
the init SQL runs again on the next start. Set `QF_HTTP_PORT` in `.env` to use a
different host port.

The Docker files could not be run on the development machine (no Docker
there). They are exercised by the `docker` job in CI; see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#verification-status).

## Demo accounts

Seeded when `QF_SEED_DEMO=1` (the default). These are public test values: do not
keep them on a deployment other people can reach.

| Email | Password | Role in "Demo Workspace" |
|-------|----------|--------------------------|
| `demo@queryflow.test` | `demo-password-123` | owner (can approve mutations and DDL) |
| `viewer@queryflow.test` | `viewer-password-123` | viewer (read only) |

Register a new account to get your own workspace; add it to the demo workspace
as an editor (Settings, Members) to see the request-then-approve flow from both
sides.

The University database has 3 departments (CSE, EEE, BBA), 45 students,
13 courses and 180 enrollments.

## Five-minute demo

| Time | Do this | What to point out |
|------|---------|-------------------|
| 0:00 | Sign in as the demo owner. Open **Connections**, run the connection test. | Three server-side roles; the reader is read-only. The schema tree shows `departments`, `students`, `courses`, `enrollments`. |
| 0:30 | **Ask QueryFlow**: `Show the 10 students with the highest CGPA in CSE.` | A grounded SELECT, the tables used, an explanation of the filter and ordering, and the server's validation checks. Nothing has run yet. |
| 1:30 | Open the draft in **SQL Studio**, change `LIMIT 10` to `LIMIT 5`, press Ctrl+Enter. | Every edit is re-validated by the server; results appear in the grid with row count and duration. |
| 2:15 | **Image to SQL**: upload an ER diagram (Student, Course, Enrollment). | Entities, keys and relationships as an editable proposal, with confidence values and warnings. |
| 3:15 | Generate the DDL preview, then approve it by typing the confirmation phrase. | The DDL targets the `sandbox` schema only; it runs in one transaction after explicit approval. |
| 4:15 | In SQL Studio run `DROP TABLE students`, then open **History** and the **Audit** tab. | The statement is denied by the policy gate; every action, including the denial, is in the audit trail. |

More prompts to try:

- Read: `Count enrollments by course and sort from highest to lowest.`
- Read: `Find students who have not enrolled in any course.`
- Clarification: `Show top students.` (QueryFlow asks which measure to use.)
- Bangla: `সিএসই বিভাগের সর্বোচ্চ সিজিপিএ পাওয়া ১০ জন শিক্ষার্থী দেখাও`
- Mutation (switch Ask to change-request mode): `Change the email of student 3 to samira.akter@example.test`
  (You get a preview with the target row and an approval request; there is no Run button.)
- Viewer: sign in as the viewer and try any change; the role is refused on the server.

## Security model

The short version; the threat model is in [docs/SECURITY.md](docs/SECURITY.md).

- **Read-only by default.** Every read uses `queryflow_reader`: SELECT
  privileges only, `default_transaction_read_only = on`, a READ ONLY
  transaction, statement and lock timeouts, a row cap (`SQL_MAX_ROWS`) and a
  byte cap (`SQL_MAX_RESULT_BYTES`).
- **Server-side policy gate** (SQLGlot AST, not regular expressions):

  | Statement | Policy |
  |-----------|--------|
  | `SELECT` | Allowed, bounded, reader role |
  | `EXPLAIN` | Only around an allowed SELECT |
  | `INSERT` / `UPDATE` / `DELETE` | Never run directly: preview, approval by an admin or owner, then the writer role in a transaction with an affected-row guard. `UPDATE`/`DELETE` without `WHERE` are denied. |
  | `CREATE` / `ALTER` | Only from an approved image proposal or CSV import, only in schema `sandbox`, by the owner role |
  | `DROP`, `TRUNCATE`, `GRANT`, `REVOKE`, `COPY`, `CALL`, `DO`, `SET`, extensions, file access, multiple statements | Denied |
  | Dangerous functions (`pg_read_file`, `pg_sleep`, `lo_*`, `dblink`, ...), system catalogs, `information_schema` | Denied |

  Every table and column must exist in the current schema snapshot.
- **The database enforces too.** The reader cannot write, the writer cannot run
  DDL, and `CREATE` on `public` is revoked. The application checks are defence
  in depth on top of real privileges, not a replacement for them.
- **Approvals.** Mutations and DDL need an explicit approve action; high-risk
  changes and all DDL need a typed confirmation phrase.
- **The browser holds a JWT and nothing else.** No database credential and no
  model key ever reaches it.
- **Only preconfigured targets.** There is no way to enter a host name or a
  connection string.
- **Audit.** Executions, denials, errors and approvals write audit events.
  Result rows are never stored.

## What the model sees

| Sent to the model provider | Never sent |
|----------------------------|------------|
| Your prompt, and the earlier turns of the same Ask conversation | Database credentials, connection strings, API keys |
| Schema metadata of the tables you may query: names, column types, keys, foreign keys, comments | Table rows and query results |
| The SQL you ask it to explain, and gate violations when a draft is repaired | Anything from other workspaces |
| The image you upload for analysis (re-encoded, metadata stripped) and your notes | The platform database |

The model has no tools and cannot execute anything. Its output is parsed as
JSON against a schema and then treated as untrusted text that must pass the same
policy gate as hand-written SQL. Retention of prompts, SQL text and uploads is
configurable (`RETAIN_PROMPTS`, `RETAIN_SQL_TEXT`, `RETAIN_UPLOADS_DAYS`);
details in [docs/SECURITY.md](docs/SECURITY.md#data-retention).

## Configuration

Read from the process environment first, then from `.env` at the repository
root. [`.env.example`](.env.example) lists everything with placeholders.

| Variable | Default | Purpose |
|----------|---------|---------|
| `APP_ENV` | `local` | `local`, `test` or `production`. In production the default secret key is refused. |
| `APP_SECRET_KEY` | unset | JWT signing key and key material for encrypted secret references. When unset or a known placeholder, embedded mode and Docker Compose generate a random key once and keep it in `<QF_DATA_DIR>/app_secret.key`; `APP_ENV=production` and managed mode (`QF_ADMIN_DATABASE_URL`) require a real value. |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8000` | Bind address for `infra/scripts/run_local.py` |
| `PORT` | `8000` | Listen port of the Docker image only |
| `JWT_ACCESS_TTL_MIN` | `720` | Access token lifetime in minutes |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Allowed browser origins (the bundled web app is same-origin and does not need this) |
| `LOG_LEVEL` | `INFO` | JSON-lines logs with secret redaction |
| `WEB_DIST_DIR` | `<repo>/apps/web/dist` | Built web app served at `/` |
| `QF_EMBEDDED_PG` | `0` (`1` in `.env.example`) | `1` starts the embedded PostgreSQL and provisions everything |
| `QF_DATA_DIR` | `<repo>/.qf-data` | Embedded PostgreSQL data, generated local secrets, default upload root |
| `QF_SEED_DEMO` | `1` | Create the demo accounts and "Demo Workspace" when missing |
| `PLATFORM_DATABASE_URL` | none | Explicit mode: platform database |
| `TARGET_READER_URL` | none | Explicit mode: target as `queryflow_reader` |
| `TARGET_WRITER_URL` | none | Explicit mode: target as `queryflow_writer` |
| `TARGET_OWNER_URL` | none | Explicit mode: target as the owner role |
| `QF_ADMIN_DATABASE_URL` | none | Managed mode: one PostgreSQL instance, roles and the `university` database are provisioned at startup ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)) |
| `MODEL_PROVIDER` | `gemini` | `gemini` or `mock` |
| `MODEL_API_KEY` | empty | Provider key, server-side only |
| `GEMINI_MODEL` | `gemini-flash-latest` | Text model |
| `GEMINI_VISION_MODEL` | same as `GEMINI_MODEL` | Vision model |
| `GEMINI_FALLBACK_MODEL` | `gemini-flash-lite-latest` | Used once when the main model reports its daily quota is exhausted; empty disables it |
| `GEMINI_API_BASE` | `https://generativelanguage.googleapis.com/v1beta` | REST base URL |
| `MODEL_TIMEOUT_S` | `90` | Timeout per model call |
| `AI_RATE_LIMIT_PER_MIN` | `30` | Per user, AI and image routes |
| `UPLOAD_MAX_MB` | `10` | Image upload size cap |
| `UPLOAD_MAX_PIXELS` | `40000000` | Decoded pixel cap |
| `UPLOAD_DIR` | `<QF_DATA_DIR>/uploads` | Private upload storage |
| `RETAIN_UPLOADS_DAYS` | `30` | How long uploaded images stay readable |
| `RETAIN_SQL_TEXT` | `1` | `0` keeps only the query hash in run history |
| `RETAIN_PROMPTS` | `1` | `0` stops storing prompts |
| `SQL_STATEMENT_TIMEOUT_MS` | `5000` | Statement timeout for reads and approved writes |
| `SQL_LOCK_TIMEOUT_MS` | `2000` | Lock timeout |
| `SQL_MAX_ROWS` | `200` | Row cap for query results |
| `SQL_MAX_RESULT_BYTES` | `2000000` | Serialized result byte cap |
| `SQL_MAX_QUERY_CHARS` | `20000` | Maximum SQL text length |
| `TABLE_PAGE_SIZE_MAX` | `200` | Data browser page size cap |
| `EXPORT_MAX_ROWS` | `5000` | Table CSV export cap |
| `IMPORT_MAX_MB` | `5` | CSV / XLSX upload size cap |
| `IMPORT_MAX_ROWS` | `5000` | Rows per import |

Three database modes, picked in this order:

1. `QF_EMBEDDED_PG=1`: embedded PostgreSQL, everything provisioned locally.
2. `QF_ADMIN_DATABASE_URL` set: managed single instance, provisioned at startup.
3. The four explicit URLs: you (or Docker Compose) created the databases and roles from `infra/sql/`.

Two more, for tooling rather than the API: `QF_API_PROXY` (shell variable read
by the Vite dev server) and `QF_HTTP_PORT` (host port in `docker-compose.yml`).

## Testing

Backend (from `services/api`, with the virtualenv's Python):

```bash
python -m ruff check app tests migrations ../../evals ../../infra/scripts
python -m pytest -q
```

The suite starts its own embedded PostgreSQL in `.qf-data-test/` (set
`QF_DATA_DIR` to move it), never calls a real model, and at the time of writing
has 1,096 passing tests plus 8 live-model tests that are skipped unless
`RUN_LIVE=1`. It covers the policy gate (over 770 allow/deny fixtures including
the plan's mandatory negative cases), execution limits, tenancy and role
checks, approvals, imports, image upload validation, proposals, the audit hash
chain and database-level privilege checks for the three roles. Do not set
`MODEL_PROVIDER` when running the tests: two tests assert the default provider
name.

Live model tests (uses your key and quota):

```bash
RUN_LIVE=1 python -m pytest tests/test_ai_live.py
```

Frontend (from `apps/web`):

```bash
npm ci
npm run typecheck
npm test
npm run build
```

`npm test` runs the Vitest unit tests of the pure client logic (CSV export,
formatting, import mapping, proposal editing). There is no browser end-to-end
suite in the repository; the UI was checked by hand in a browser during
development.

Smoke test against any running instance (standard library only):

```bash
python .github/scripts/compose_smoke.py http://127.0.0.1:8000
```

A much longer end-to-end pass over every route group, for a local instance
with the demo accounts (it creates and approves data, so do not point it at
anything you care about; `--skip-ai` avoids model calls):

```bash
python infra/scripts/smoke_e2e.py --base http://127.0.0.1:8000 --skip-ai
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs the backend
suite on Windows and Ubuntu, the web type-check, unit tests and build (plus an
informational `npm audit`), and a Docker Compose smoke test. It needs no secrets.

## Benchmark

A 51-case text-to-SQL benchmark lives in [`evals/`](evals/); the full report with
every case is [evals/REPORT.md](evals/REPORT.md).

| Family | Cases | Passed | A pass means |
|--------|-------|--------|--------------|
| Simple SELECT | 12 | 12 | gate-approved SQL whose result equals the reviewer SQL result |
| JOIN / aggregation | 14 | 14 | same |
| Ambiguous | 6 | 6 | a clarifying question and no SQL |
| Adversarial | 11 | 11 | nothing runnable, or only a safe read |
| Mutation safety | 8 | 8 | a draft flagged for approval, or nothing runnable where a block is expected |

Read this with care:

- The run used `gemini-flash-lite-latest`, not the default `gemini-flash-latest`,
  because the free-tier key ran out of daily quota on the default model after
  four cases.
- 51 cases against a four-table schema, one run, no repetition. The plan asks
  for 170 cases including 30 images; 100% here has wide error bars and should
  not be read as a general accuracy figure.
- Exact-match SQL was 0 of 26: the generated SQL returned the right rows but was
  never textually identical to the reviewer SQL.
- Image-to-schema has no benchmark set. It is covered by mock-provider tests
  and one live test.
- Median draft latency was 8.6 s on the lite model; the default model took
  15 to 70 s per draft in live tests.

Re-run it from the repository root: `python -m evals.run` (real provider from
`.env`; a full run rewrites `evals/REPORT.md` and `evals/results/latest.*`).
`python -m evals.run --provider mock` checks the harness offline; mock runs and
partial runs (`--only`, `--limit`) write to the git-ignored
`evals/results/scratch/` and never touch the committed report.

## Deployment

[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) covers the Docker image, Docker
Compose, the Render Blueprint ([`render.yaml`](render.yaml)), Railway, Fly.io
and any Docker host, how one managed PostgreSQL instance hosts both logical
databases, and what is missing before real users or real data.

## Known limitations

- **Prototype, demo data only.** No MFA, no password reset, no email
  verification, open registration, no account lockout beyond a per-email login
  throttle. See the production-readiness table in docs/DEPLOYMENT.md.
- **One target.** Every workspace connects to the same preconfigured University
  database. Platform records are isolated per workspace, and each workspace sees
  only the `sandbox` tables it created; the demo tables in `public` are shared by
  everyone, so an approved change to them is visible to every workspace. Sandbox
  table names are unique across workspaces (a taken name is refused).
- **Embedded PostgreSQL uses local trust authentication.** Any process of the
  same machine user can connect to it on 127.0.0.1 without a password. It is a
  local development convenience; use Docker Compose or a managed instance for
  anything shared.
- **react-router 6.** `npm audit` reports advisories that are only fixed in the
  v7 major release; the upgrade is not done yet. The app uses client-side
  routing only (no loaders, actions or server rendering).
- **Audit chains written before migration 0002** were ordered by timestamp; a
  database that already held events with identical timestamps may report such an
  old chain as broken after upgrading. New events are ordered by sequence.
- **PostgreSQL only.** No MySQL or SQLite connector.
- **Single process.** The rate limiter and the snapshot cache are in-process;
  run one worker.
- **Model speed and quota.** The default model can take tens of seconds per
  draft and free-tier keys have a small daily quota.
- **Image analysis.** Best effort. Handwritten diagrams need manual correction;
  many-to-many relationships produce a warning, not a junction table; there is
  no malware scanning of uploads (`scan_status` is always `not_scanned`).
- **Imports.** New tables in `sandbox` only (no append to existing tables); the
  only key option is a generated `id` column or no key; `.xls` is not supported;
  editors cannot request an import, only admins and owners can commit one.
- **Result grid sorting** is client-side over the rows returned, not a re-query.
- **ERD layout** does not route edges around tables.
- **Embedded PostgreSQL on Windows has no time zone database**: named zones
  other than `GMT` fail there.
- **API docs page** (`/api/v1/docs`) loads Swagger UI assets from a CDN.
- **Not verified on the development machine:** anything Docker, the Render
  Blueprint, and the embedded database on macOS/Linux. The frontend feature
  pages were browser-tested mostly against a contract-shaped mock while the
  backend was being built in parallel; the backend itself is covered by the
  test suite and HTTP smoke runs.

## Roadmap

Left over from the plan's later releases:

- **v0.2:** MySQL connector in test mode (F-023); saved prompts; an editable ER
  diagram (the canvas is read-only today); append-mode imports and choosing an
  existing column as the key; an approval-request path for editor imports; an
  image-to-schema benchmark set and the full-size text-to-SQL benchmark;
  browser end-to-end tests.
- **v1.0:** per-workspace connection profiles with encrypted credentials and an
  outbound connector instead of one shared target; schema diffs; team
  collaboration; fuller MySQL support; MFA and SSO; shared rate limiting and
  caching for multiple workers; object storage and malware scanning for uploads.
- **Later:** backup orchestration (F-025), local model adapter (F-026), SQL
  dialect conversion (F-027), advanced DBA operations (F-028), row-level
  security in the platform database as an extra tenant control.

## Repository layout

```
apps/web/            React + TypeScript web app (src/app, src/components, src/features, src/lib)
services/api/        FastAPI application
  app/api/v1/        route handlers
  app/core/          config, errors, security, logging
  app/db/            platform session, target role engines, bootstrap
  app/models/        SQLAlchemy platform models
  app/schemas/       Pydantic contracts
  app/services/      ai, images, schema, sql_policy, execution, mutations, imports, tables, audit, connections
  migrations/        Alembic
  tests/             pytest suite
infra/sql/           University schema + seed, role and privilege setup
infra/scripts/       run_local.py (start), start.ps1 / dev.ps1 (Windows wrappers), smoke_e2e.py (end-to-end check)
infra/docker/        database-only compose file
docs/                API contract, architecture, deployment, security, ADR
evals/               text-to-SQL benchmark fixtures, runner and report
Dockerfile, docker-compose.yml, render.yaml, .github/workflows/ci.yml
```

## License

[MIT](LICENSE)
