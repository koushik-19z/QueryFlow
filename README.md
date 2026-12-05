# QueryFlow

QueryFlow is a web workspace for working with a PostgreSQL database. You can ask
a question in plain English or Bangla, turn a picture of a table design into
real tables, or write SQL yourself. Every query is checked by the server before
it runs, reads run under a read-only database role, and nothing changes the
data until someone with the right role approves it.

We built it as a university DBMS project. It runs end to end against a seeded
University demo database (3 departments, 45 students, 13 courses, 180
enrollments). It is a prototype (v0.1.0) and is not hardened for real data:
read [Known limitations](#known-limitations) and
[docs/SECURITY.md](docs/SECURITY.md) before you put it anywhere public.

## Contents

- [What you can do](#what-you-can-do)
- [Quick start](#quick-start)
- [Demo accounts](#demo-accounts)
- [A five-minute walkthrough](#a-five-minute-walkthrough)
- [How safety works](#how-safety-works)
- [Configuration](#configuration)
- [Testing](#testing)
- [Project layout](#project-layout)
- [Known limitations](#known-limitations)
- [Roadmap](#roadmap)
- [License](#license)

## What you can do

The web app is a light dashboard with a sidebar (Main menu, Data, Review,
Account), an orange accent colour and an optional dark theme. Home shows your
own activity for the last 7 or 30 days, a short "Get started" checklist and
recent queries. Press Ctrl+K (Cmd+K on a Mac) anywhere to search pages and
tables.

**Ask a question.** Type something like "Show the 10 students with the highest
CGPA in CSE" on the *Ask QueryFlow* page. You get a suggested SQL query, a
plain-language explanation of what it does, and the result of the server's
checks. Nothing runs until you press Run. If the question is unclear (for
example "Show top students"), QueryFlow asks one follow-up question instead of
guessing. Questions in Bangla work the same way and the explanation comes back
in Bangla. With "Allow change requests" switched on, an editor can also ask for
a data change; that becomes an approval request, never a direct write.

**Turn a diagram into tables.** On *Diagram to tables* you upload a PNG, JPEG,
WEBP or GIF of an ER diagram or a table screenshot. QueryFlow reads it and
shows the tables, columns, keys and relationships it found as an editable
proposal with a live diagram, and says how sure it is about each part. When you
are happy with it, the server builds the `CREATE TABLE` statements. An admin or
owner then approves them by typing a confirmation phrase, and the tables are
created in the `sandbox` schema.

**Write SQL.** *SQL Studio* is a Monaco editor (bundled, no CDN) with tabs,
autocomplete for your tables and columns, formatting, saved queries and
Ctrl+Enter to run. The server re-checks the SQL on every edit and shows what it
found. *Explain* runs `EXPLAIN` (optionally `ANALYZE`) on a SELECT and gives a
few careful tuning hints. The *Query Builder* lets you pick tables, joins,
columns, filters and grouping without typing SQL, and hands you editable SQL.

**Browse and change data.** *Tables* is a spreadsheet-like browser with
server-side paging, sorting, filtering, a row drawer, a structure tab and CSV
export. You can insert, edit or delete a row through a form; the preview shows
the SQL, the before and after values and the number of affected rows, and then
it goes to approval. *Import a file* loads a CSV or Excel file into a new table
in `sandbox` after an admin or owner approves it. *Schema diagram* draws the
tables and their foreign keys, with search, a minimap and PNG/SVG export.

**Approve changes.** Editors request changes; admins and owners see them under
*Approvals* (with a counter in the sidebar) and approve or reject them with a
reason. High-risk changes and all table creation need a typed confirmation.

**Look back.** *History* lists every run with status, duration and row count.
Opening an old query in SQL Studio checks it again; nothing is replayed blindly.
The *Audit* tab lists every execution, denial, error and approval. Audit events
are hash-chained per workspace, so editing them afterwards is detectable.

Accounts use email and password. Registering creates a personal workspace, and
each workspace has the roles owner, admin, editor and viewer. Every route
checks membership and role on the server.

Not built yet: a MySQL connector and the later "P2" items of our plan (backups,
a local language adapter, dialect conversion, DBA tools).

## Quick start

You need Python 3.11 and Node.js 20 or newer (we use 22). You do not need to
install PostgreSQL for the local setup: the API starts its own PostgreSQL 16
from the `pgserver` pip package under `.qf-data/` and creates both databases,
the three database roles, the schema, the seed data and the demo accounts.

### Windows, without Docker

```powershell
git clone <your-fork-url> queryflow
cd queryflow
Copy-Item .env.example .env          # optional: add MODEL_API_KEY, see Configuration

py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r services\api\requirements.txt

.\infra\scripts\start.ps1
```

`start.ps1` runs `npm ci` and `npm run build` in `apps/web` when the build is
missing, then starts the API on port 8000. It looks for `.venv\Scripts\python.exe`
first and then for `python` on PATH; use `-Python` and `-NodeDir` to point it
somewhere else, `-Port` to change the port and `-Rebuild` to force a new web
build. If you prefer to do it by hand, run `npm ci` and `npm run build` in
`apps\web` and then `.\.venv\Scripts\python.exe infra\scripts\run_local.py`.

Open http://127.0.0.1:8000 and sign in with a [demo account](#demo-accounts).
The first start is slower because PostgreSQL has to set up its data directory.

On macOS and Linux the steps are the same with `cp`, `.venv/bin/python` and
`(cd apps/web && npm ci && npm run build)` before `run_local.py`. There the
embedded PostgreSQL uses a unix socket instead of TCP. That code path has unit
tests and the Ubuntu CI job runs it, but we have not run it end to end on our
own machines. If it gives you trouble, use Docker Compose.

A few things that are useful to know:

- Ctrl+C stops the API and its PostgreSQL. If the process was killed hard, run
  `python -m app.cli stop-db` from `services/api`.
- To work on the frontend, run `npm run dev` in `apps/web` (port 5173). It
  proxies `/api` to `http://127.0.0.1:8000`; set `QF_API_PROXY` to change that.
  Start the API with `run_local.py --reload` next to it.
- To reset the demo data, run `python -m app.cli reset-university --yes` from
  `services/api`. To start from nothing, stop the API and delete `.qf-data/`.
- On machines with Windows Smart App Control the compiled SQLAlchemy wheel can
  be blocked, and the start fails with
  `ImportError: DLL load failed ... An Application Control policy has blocked this file`.
  `run_local.py` prints the fix when it sees this. It is to install the
  pure-Python wheel of the same version:

  ```powershell
  .\.venv\Scripts\python.exe -m pip download sqlalchemy==2.1.9 --no-deps --only-binary=:all: --platform any --implementation py --abi none --python-version 3.11 -d wheels
  .\.venv\Scripts\python.exe -m pip install --force-reinstall --no-deps wheels\sqlalchemy-2.1.9-py3-none-any.whl
  ```

### Docker Compose

```bash
cp .env.example .env        # optional: set MODEL_API_KEY, or MODEL_PROVIDER=mock
docker compose up --build
```

Then open http://localhost:8000. The stack has three containers:

| Service | Image | Purpose | Host port |
|---------|-------|---------|-----------|
| `platform-db` | `postgres:16-alpine` | QueryFlow's own database | `127.0.0.1:5433` |
| `university-db` | `postgres:16-alpine` | Demo target; `infra/sql/01-university.sql` and `02-roles.sql` run on first start | `127.0.0.1:5434` |
| `app` | built from `Dockerfile` | API and web app; runs migrations at startup | `127.0.0.1:8000` |

The passwords in `docker-compose.yml` are local-only placeholders and every port
is bound to 127.0.0.1. `docker compose down -v` deletes the data volumes, and
the init SQL runs again on the next start. Set `QF_HTTP_PORT` in `.env` to use a
different host port. We had no Docker on the development machine, so these
files are tested only by the `docker` job in CI (see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#verification-status)).

### Render

[`render.yaml`](render.yaml) is a Render Blueprint with one Docker web service
and one PostgreSQL 16 database. Push the repository to GitHub, choose
**New → Blueprint** in the Render dashboard, select the repository and enter
`MODEL_API_KEY` when Render asks for it. On the first start the app creates the
second database, the roles and the demo accounts by itself. The details, the
assumptions we could not test, and the steps for Railway, Fly.io and any other
Docker host are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

### Vercel

[`vercel.json`](vercel.json) puts the web app and the server in one Vercel
project: Vercel serves the pages, and [`api/index.py`](api/index.py) runs the
QueryFlow server as a Python Function. The database is a free Neon Postgres
added from Vercel's Storage tab. In short: import the repository, keep
**Root Directory** at the repository root (not `apps/web`), add Neon under
**Storage** and connect it to the project, add `MODEL_API_KEY`, and redeploy.
The click-by-click steps, the limits (4 MB uploads, slow first request after a
pause) and a troubleshooting table are in
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#vercel-one-project-free).

## Demo accounts

These are created when `QF_SEED_DEMO=1` (the default). The passwords are public,
so do not keep them on a deployment other people can reach.

| Email | Password | Role in "Demo Workspace" |
|-------|----------|--------------------------|
| `demo@queryflow.test` | `demo-password-123` | owner (can approve data and table changes) |
| `viewer@queryflow.test` | `viewer-password-123` | viewer (read only) |

To see the request-then-approve flow from both sides, register a new account
and add it to the demo workspace as an editor (Settings, Members).

## A five-minute walkthrough

| Time | Do this | What to look at |
|------|---------|-----------------|
| 0:00 | Sign in as the demo owner. Open **Connections** and run the connection test. | Three database roles on the server; the reader is read-only. The schema tree shows `departments`, `students`, `courses` and `enrollments`. |
| 0:30 | In **Ask QueryFlow**, type `Show the 10 students with the highest CGPA in CSE.` | A SELECT on the right tables, an explanation of the filter and the order, and the server's checks. Nothing has run yet. |
| 1:30 | Open it in **SQL Studio**, change `LIMIT 10` to `LIMIT 5` and press Ctrl+Enter. | The server checks every edit again; the grid shows the rows, the row count and the time taken. |
| 2:15 | In **Diagram to tables**, upload an ER diagram (Student, Course, Enrollment). | Tables, keys and relationships as an editable proposal, with how sure QueryFlow is and any warnings. |
| 3:15 | Create the table preview and approve it by typing the confirmation phrase. | The statements only touch the `sandbox` schema and run in one transaction after approval. |
| 4:15 | In SQL Studio run `DROP TABLE students`, then open **History** and its **Audit** tab. | The statement is blocked, and the block itself is in the audit trail. |

More questions to try in Ask:

- `Count enrollments by course and sort from highest to lowest.`
- `Find students who have not enrolled in any course.`
- `Show top students.` (QueryFlow asks which measure you mean.)
- `সিএসই বিভাগের সর্বোচ্চ সিজিপিএ পাওয়া ১০ জন শিক্ষার্থী দেখাও`
- With "Allow change requests" on: `Change the email of student 3 to samira.akter@example.test`.
  You get a preview of the row and an approval request, but no Run button.
- Sign in as the viewer and try any change. The server refuses it because of the role.

## How safety works

Suggested SQL, SQL you type yourself, SQL from the builder and SQL reopened from
history all go through the same server-side check before anything runs. The
check parses the statement with SQLGlot (not regular expressions), allows only
one statement, rejects dangerous functions and system catalogs, and makes sure
every table and column exists in the current schema snapshot. Reads then run as
`queryflow_reader`, a role with SELECT privileges only and
`default_transaction_read_only = on`, inside a READ ONLY transaction with a
statement timeout, a lock timeout, a row cap (`SQL_MAX_ROWS`) and a byte cap
(`SQL_MAX_RESULT_BYTES`). The database privileges are the real limit; the
application checks sit on top of them. The browser only ever holds a session
token (JWT), never a database password or an API key, and there is no way to
enter a host name or connection string.

| Statement | What happens |
|-----------|--------------|
| `SELECT` | Allowed, with limits, as the reader role |
| `EXPLAIN` | Only around an allowed SELECT |
| `INSERT` / `UPDATE` / `DELETE` | Never run directly. Preview, approval by an admin or owner, then the writer role in one transaction with a check on the number of affected rows. `UPDATE` and `DELETE` without `WHERE` are refused. |
| `CREATE` / `ALTER` | Only from an approved diagram proposal or file import, only in schema `sandbox`, run by the owner role |
| `DROP`, `TRUNCATE`, `GRANT`, `REVOKE`, `COPY`, `CALL`, `DO`, `SET`, extensions, file access, more than one statement | Refused |
| Dangerous functions (`pg_read_file`, `pg_sleep`, `lo_*`, `dblink`, ...), system catalogs, `information_schema` | Refused |

Executions, denials, errors and approvals are written to the audit log. Result
rows are never stored.

When you use Ask, ask for a plain-English explanation of a query, or upload a
diagram, the server sends the query
assistant service your question (and earlier turns of the same conversation),
the schema metadata of the tables you may query (names, types, keys, comments),
the SQL to explain, or the uploaded image after it has been re-encoded and
stripped of metadata. It never sends table rows, query results, credentials or
anything from other workspaces. The service has no tools and cannot run
anything: its answer is parsed as JSON and then treated like any other untrusted
SQL. You can turn off storing questions and SQL text with `RETAIN_PROMPTS` and
`RETAIN_SQL_TEXT`. The full threat model and retention table are in
[docs/SECURITY.md](docs/SECURITY.md).

## Configuration

Settings are read from the process environment first and then from `.env` at
the repository root. [`.env.example`](.env.example) lists all of them with
placeholders.

Ask, the plain-English explanation in SQL Studio and Diagram to tables use the
query assistant service (Google Gemini API). Put your key in `MODEL_API_KEY`; you can create one in Google AI
Studio. Without a key everything else works and those three features answer
`503 MODEL_NOT_CONFIGURED`. To try the whole UI with no key and no network, set
`MODEL_PROVIDER=mock`, which returns fixed answers for the demo questions. When
we wrote this, a free-tier key allowed about 20 requests per day on
`gemini-flash-latest`; after that QueryFlow switches once to
`GEMINI_FALLBACK_MODEL`.

| Variable | Default | Purpose |
|----------|---------|---------|
| `APP_ENV` | `local` | `local`, `test` or `production`. Production refuses the default secret key. |
| `APP_SECRET_KEY` | unset | Signs session tokens and protects stored secret references. If it is unset or a known placeholder, embedded mode and Docker Compose generate a random key once and keep it in `<QF_DATA_DIR>/app_secret.key`. `APP_ENV=production` and managed mode (`QF_ADMIN_DATABASE_URL`) need a real value; on a serverless host (Vercel) an unset key is derived from the database password instead. |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8000` | Bind address for `infra/scripts/run_local.py` |
| `PORT` | `8000` | Listen port of the Docker image only |
| `JWT_ACCESS_TTL_MIN` | `720` | Session lifetime in minutes |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Allowed browser origins (the bundled web app is same-origin and does not need this) |
| `LOG_LEVEL` | `INFO` | JSON-lines logs with secret redaction |
| `WEB_DIST_DIR` | `<repo>/apps/web/dist` | Built web app served at `/` |
| `QF_EMBEDDED_PG` | `0` (`1` in `.env.example`) | `1` starts the embedded PostgreSQL and sets everything up |
| `QF_DATA_DIR` | `<repo>/.qf-data` (the temp folder on serverless hosts) | Embedded PostgreSQL data, generated local secrets, default upload folder |
| `QF_SEED_DEMO` | `1` | Create the demo accounts and "Demo Workspace" when missing |
| `PLATFORM_DATABASE_URL` | none | Explicit mode: platform database |
| `TARGET_READER_URL` | none | Explicit mode: target as `queryflow_reader` |
| `TARGET_WRITER_URL` | none | Explicit mode: target as `queryflow_writer` |
| `TARGET_OWNER_URL` | none | Explicit mode: target as the owner role |
| `QF_ADMIN_DATABASE_URL` | none | Managed mode: one PostgreSQL instance; roles and the `university` database are created at startup ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)). When it and `PLATFORM_DATABASE_URL` are unset and `QF_EMBEDDED_PG` is off, `DATABASE_URL_UNPOOLED`, `POSTGRES_URL_NON_POOLING`, `DATABASE_URL` or `POSTGRES_URL` (the first one set) is used instead |
| `QF_SERVERLESS` | on when `VERCEL` is set | Serverless host: files under the temp folder, uploads capped at 4 MB, no connection pool, embedded PostgreSQL off |
| `STORE_UPLOADS_IN_DB` | on for serverless, else off | Also keep uploaded pictures and staged imports in the platform database, so any server instance can read them |
| `MODEL_PROVIDER` | `gemini` | `gemini` or `mock` |
| `MODEL_API_KEY` | empty | Key for the query assistant service, kept on the server only |
| `GEMINI_MODEL` | `gemini-flash-latest` | Model used for questions and explanations |
| `GEMINI_VISION_MODEL` | same as `GEMINI_MODEL` | Model used for diagrams |
| `GEMINI_FALLBACK_MODEL` | `gemini-flash-lite-latest` | Used once when the main model's daily quota runs out; empty turns it off |
| `GEMINI_API_BASE` | `https://generativelanguage.googleapis.com/v1beta` | REST base URL |
| `MODEL_TIMEOUT_S` | `90` | Timeout per call to the service |
| `AI_RATE_LIMIT_PER_MIN` | `30` | Per-user limit per minute for the question, explanation and image routes |
| `UPLOAD_MAX_MB` | `10` (at most `4` on serverless hosts) | Image upload size limit |
| `UPLOAD_MAX_PIXELS` | `40000000` | Decoded pixel limit |
| `UPLOAD_DIR` | `<QF_DATA_DIR>/uploads` | Private upload folder |
| `RETAIN_UPLOADS_DAYS` | `30` | How long uploaded images stay readable |
| `RETAIN_SQL_TEXT` | `1` | `0` keeps only the query hash in run history |
| `RETAIN_PROMPTS` | `1` | `0` stops storing questions |
| `SQL_STATEMENT_TIMEOUT_MS` | `5000` | Statement timeout for reads and approved writes |
| `SQL_LOCK_TIMEOUT_MS` | `2000` | Lock timeout |
| `SQL_MAX_ROWS` | `200` | Row limit for query results |
| `SQL_MAX_RESULT_BYTES` | `2000000` | Size limit of a serialised result |
| `SQL_MAX_QUERY_CHARS` | `20000` | Maximum SQL text length |
| `TABLE_PAGE_SIZE_MAX` | `200` | Page size limit in the table browser |
| `EXPORT_MAX_ROWS` | `5000` | Row limit for table CSV export |
| `IMPORT_MAX_MB` | `5` (at most `4` on serverless hosts) | CSV / XLSX upload size limit |
| `IMPORT_MAX_ROWS` | `5000` | Rows per import |

The API picks one of three database modes, in this order:

1. `QF_EMBEDDED_PG=1`: embedded PostgreSQL, everything created locally.
2. `QF_ADMIN_DATABASE_URL` is set: one managed instance, set up at startup.
3. The four explicit URLs: you (or Docker Compose) created the databases and
   roles from `infra/sql/`.

Two more variables are for tooling, not the API: `QF_API_PROXY` (read by the
Vite dev server) and `QF_HTTP_PORT` (host port in `docker-compose.yml`).

## Testing

Backend, from `services/api` with the virtualenv's Python:

```bash
python -m ruff check app tests migrations ../../evals ../../infra/scripts
python -m pytest -q
```

The suite starts its own embedded PostgreSQL in `.qf-data-test/` (set
`QF_DATA_DIR` to move it) and never calls the real query assistant service.
When we wrote this it had a little over 1,100 tests, plus 8 live tests that are
skipped unless `RUN_LIVE=1`. More than 770 of them are allow/deny cases for the
SQL check, including the mandatory negative cases from our plan. The rest cover
execution limits, workspace isolation and roles, approvals, imports, image
upload checks, diagram proposals, the audit hash chain, the Home overview
numbers, and the privileges of the three database roles checked against the
database itself. Do not set `MODEL_PROVIDER` when you run the tests, because two
tests check the default value.

The live tests use your key and quota:

```bash
RUN_LIVE=1 python -m pytest tests/test_ai_live.py
```

Frontend, from `apps/web`:

```bash
npm ci
npm run typecheck
npm test
npm run build
```

`npm test` runs the Vitest unit tests for the client-side logic (CSV export,
formatting, import mapping, proposal editing, plain-language error messages).
There is no browser end-to-end suite yet; we checked the UI by hand in a
browser.

Two scripts exercise a running instance. The first is a short smoke test that
needs only the standard library:

```bash
python .github/scripts/compose_smoke.py http://127.0.0.1:8000
```

The second goes through every route group with the demo accounts. It creates
and approves data, so only point it at a local instance; `--skip-ai` skips the
calls to the query assistant service:

```bash
python infra/scripts/smoke_e2e.py --base http://127.0.0.1:8000 --skip-ai
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs the backend
suite on Windows and Ubuntu, the web type-check, unit tests and build (plus an
informational `npm audit`), and a Docker Compose smoke test. It needs no
secrets.

We also have a small question-to-SQL benchmark in [`evals/`](evals/). The last
run passed all 51 cases (simple reads, joins and aggregation, unclear
questions, attack attempts and change requests), but that is one run on a
four-table schema, so the error bars are wide. Read
[evals/REPORT.md](evals/REPORT.md) for the details and caveats. Run it with
`python -m evals.run` from the repository root; `--provider mock` checks the
harness offline without touching the committed report.

## Project layout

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
infra/sql/           University schema and seed, roles and privileges
infra/scripts/       run_local.py (start), start.ps1 / dev.ps1 (Windows wrappers), smoke_e2e.py (end-to-end check)
infra/docker/        compose file with only the databases
docs/                API contract, architecture, deployment, security, ADR
evals/               question-to-SQL benchmark fixtures, runner and report
api/index.py         Vercel entry point (runs services/api as a Python Function)
Dockerfile, docker-compose.yml, render.yaml, vercel.json, requirements.txt (Vercel only), .github/workflows/ci.yml
```

The stack is React 18, TypeScript, Vite 5, Tailwind CSS, Monaco, @xyflow/react,
TanStack Query, Recharts and React Router on the web side, and Python 3.11,
FastAPI, Pydantic v2, SQLAlchemy 2 with psycopg 3, Alembic, SQLGlot, Pillow and
httpx on the server. Everything is stored in PostgreSQL 16. It is a modular
monolith: one FastAPI process serves the JSON API under `/api/v1` and the built
web app at `/`, and it talks to two separate databases, the platform database
(our own records) and the target database (the data you query). The reasons are
in [docs/adr/ADR-001-postgresql-first-modular-monolith.md](docs/adr/ADR-001-postgresql-first-modular-monolith.md),
and the request flows and roles are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
The HTTP contract is [docs/API.md](docs/API.md).

## Known limitations

- **Prototype, demo data only.** No MFA, no password reset, no email
  verification, open registration, and no lockout beyond a per-email login
  throttle. The production-readiness table is in docs/DEPLOYMENT.md.
- **One target database.** Every workspace connects to the same University
  database. Platform records are separate per workspace, and a workspace sees
  only the `sandbox` tables it created. The demo tables in `public` are shared,
  so an approved change to them shows up in every workspace. Sandbox table
  names are unique across workspaces (a taken name is refused).
- **Embedded PostgreSQL uses local trust authentication.** Any process of the
  same machine user can connect to it on 127.0.0.1 without a password. It is for
  local development only; use Docker Compose or a managed instance for anything
  shared.
- **PostgreSQL only.** There is no MySQL or SQLite connector.
- **Single process.** The rate limiter and the schema cache live in memory, so
  run one worker.
- **Speed and quota of the query assistant service.** An answer can take tens of
  seconds, and free-tier keys have a small daily quota.
- **Diagram reading is best effort.** Handwritten diagrams usually need manual
  fixes. Many-to-many relationships give a warning instead of a junction table.
  Uploads are not scanned for malware (`scan_status` is always `not_scanned`).
- **Imports** only create new tables in `sandbox` (no appending), the only key
  options are a generated `id` column or no key, `.xls` is not supported, and
  only admins and owners can commit an import.
- **Sorting in the result grid** happens in the browser over the rows already
  returned; it does not run a new query.
- **Schema diagram layout** does not route lines around tables.
- **Embedded PostgreSQL on Windows has no time zone database**, so named zones
  other than `GMT` fail there.
- **react-router 6.** `npm audit` reports advisories that are only fixed in v7,
  and we have not upgraded yet. The app uses client-side routing only (no
  loaders, actions or server rendering).
- **Old audit chains.** Events written before migration 0002 were ordered by
  timestamp. A database that already had events with identical timestamps may
  report such an old chain as broken after the upgrade. New events are ordered
  by sequence.
- **The API docs page** (`/api/v1/docs`) loads Swagger UI from a CDN.
- **Not verified on the development machine:** anything with Docker, the Render
  Blueprint, and the embedded database on macOS and Linux. Most feature pages
  were first tested in a browser against a mock of the API while the backend was
  being built; the backend itself is covered by the test suite and HTTP smoke
  runs.

## Roadmap

These are the parts of our plan that are still open.

- **v0.2:** a MySQL connector in test mode, saved questions, an editable schema
  diagram (it is read-only today), appending imports and choosing an existing
  column as the key, an approval path for imports requested by editors, a
  benchmark set for diagrams and the full-size question-to-SQL benchmark, and
  browser end-to-end tests.
- **v1.0:** per-workspace connection profiles with encrypted credentials and an
  outbound connector instead of one shared target, schema diffs, team
  collaboration, fuller MySQL support, MFA and SSO, shared rate limiting and
  caching for several workers, and object storage with malware scanning for
  uploads.
- **Later:** backup orchestration, a locally hosted language adapter, SQL
  dialect conversion, advanced DBA operations, and row-level security in the
  platform database as an extra tenant control.

## License

[MIT](LICENSE)
