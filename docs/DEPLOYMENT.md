# Deploying QueryFlow

QueryFlow runs as one container: FastAPI serves the API under `/api/v1` and the
built web app at `/`. On Vercel the same server runs as a Python Function next to
the static web app (see [Vercel](#vercel-one-project-free)). It needs PostgreSQL 16. Asking questions, plain-English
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
- [Vercel (one project, free)](#vercel-one-project-free)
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
| Vercel (`vercel.json`, `api/index.py`, Neon) | **Not deployed from here.** The entry point and its path handling, the rewrite rules, Neon URL handling (pooled to direct host, `sslmode`/`channel_binding` kept in every URL), start-up without a database and uploads stored in the database are covered by `tests/test_deploy_vercel.py`; the first real deployment is the end-to-end check |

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
(`QF_ADMIN_DATABASE_URL`) always needs a real key, because every instance must
sign sessions with the same key (on Vercel a key derived from the database
password is used when none is set).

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
   derived with HMAC-SHA256 from the admin password in the URL (or from
   `APP_SECRET_KEY` when that password is shorter than 12 characters), so
   nothing extra has to be stored and every deployment that shares the database
   computes the same values, even with different `APP_SECRET_KEY`s. Rotating the
   admin password rotates them at the next start.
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
  and every API request answers `503 SERVICE_NOT_CONFIGURED` (the health check fails, so Render marks the deploy as failed). Fallback: create the two roles and the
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

## Vercel (one project, free)

One Vercel project runs all of QueryFlow:

- Vercel builds `apps/web` and serves the pages.
- Every address under `/api/` goes to one Python Function, [`api/index.py`](../api/index.py),
  which runs the same FastAPI server as every other setup. Its Python packages
  come from the root [`requirements.txt`](../requirements.txt), which has the same
  pins as `services/api/requirements.txt` minus the local and test tools.
- The database is a free Neon Postgres that you add from Vercel's Storage tab.
  QueryFlow uses it in [managed mode](#managed-single-instance-qf_admin_database_url):
  on its first start it creates the `university` sample database next to Neon's
  `neondb`, loads the sample data, creates the `queryflow_reader` and
  `queryflow_writer` roles, and creates the demo accounts.

All build settings are in [`vercel.json`](../vercel.json), so you don't need to
type any commands into Vercel.

### Steps

1. **Import the repository.** In Vercel choose **Add New… → Project**, pick the
   GitHub repository and click **Import**. If the project already exists, open it
   instead.
2. **Check the Root Directory.** Open **Settings → Build and Deployment**.
   - **Root Directory** must be empty, so the repository root is used (Vercel shows it as `./`).
     If it says `apps/web`, click **Edit**, clear the field and click **Save**.
     With `apps/web` as the root, Vercel publishes only the web pages and never
     sees the server, and the sign-in page then says the server can't be reached
     (older versions showed "Request failed: The page could not be found").
   - **Framework Preset**: **Other**. Leave the Build Command, Output Directory
     and Install Command overrides switched off. `vercel.json` sets them.
3. **Add the database.** Open the project's **Storage** tab and choose
   **Create Database**, then **Neon** (Vercel may send you through the
   Marketplace: **Install**, choose your team). On the configuration step:
   - pick the free plan and a region near your functions (Vercel runs them in
     Washington, D.C., `iad1`, unless you changed it);
   - switch **Auth** off. QueryFlow has its own sign-in and does not use Neon
     Auth or Neon's Data API; leave both off.

   Create the database. When asked to connect it to a project (or later from
   **Storage → your database → Connect Project**), choose this project:
   - tick **Production**;
   - tick **Preview** only together with **Create database branch for
     deployment → Preview**, so every preview gets its own copy of the database.
     Without branching, previews share the production database and a preview of
     newer code can change it under production. If you don't see that option,
     connect **Production** only;
   - leave **Custom Prefix** empty.

   This adds `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and similar variables to the
   project. QueryFlow picks them up by itself.
4. **Add your settings.** Open **Settings → Environment Variables**. Add each
   variable **once**, with Production and Preview both ticked, so both
   environments get the same value:
   - `MODEL_API_KEY`: your Google Gemini API key from Google AI Studio. It
     powers Ask, the plain-English explanations and Diagram to tables. Without
     it, those three say the query assistant isn't set up and everything else
     works. To get fixed demo answers with no key, set `MODEL_PROVIDER` to
     `mock` instead.
   - `APP_SECRET_KEY` (recommended): a long random value, for example the output
     of `python -c "import secrets; print(secrets.token_urlsafe(48))"`. It signs
     sign-in sessions. If you leave it out, QueryFlow derives a key from the
     database password, so it works but everyone is signed out whenever that
     password changes. The `queryflow_reader` / `queryflow_writer` passwords come
     from the database password, not from this key, so Production and Preview
     never fight over them.
5. **Redeploy.** Changes to the Root Directory and to environment variables only
   apply to new deployments. Open **Deployments**, click **⋯** next to the latest
   one and choose **Redeploy**. Pushing a commit to GitHub works too.
6. **Check it.** Open `https://<your-project>.vercel.app/api/v1/health`. You
   should see `"status": "ok"`. The first request after a deploy takes a few
   seconds while QueryFlow sets up the database. Then open the site and click
   **Use demo account** or **Use viewer account**.

### When something is wrong

The sign-in page checks the server when it opens and explains what it finds.
**Details for support** under the message shows the HTTP status, the address and
the server's own note.

| What you see | Usual cause | What to do |
|--------------|-------------|------------|
| "QueryFlow's server isn't running at this address", and `/api/v1/health` shows Vercel's 404 page | Root Directory is `apps/web`, or the deployment was made before `vercel.json` existed | Step 2, then step 5 |
| The build fails after 3 seconds with `cd: apps/web: No such file or directory` | Root Directory is still `apps/web`, so the build already starts inside it. While a build fails, Vercel keeps serving the last good deployment, so the site looks unchanged | Step 2 (clear Root Directory, Framework Preset **Other**), then step 5 |
| "QueryFlow isn't set up yet" and "its database isn't connected yet" | No database connected to this environment | Step 3, then step 5 |
| "QueryFlow isn't set up yet" and "a required setting is missing" | No `APP_SECRET_KEY`, and the database password is too short to derive one | Step 4, then step 5 |
| "QueryFlow isn't set up yet" and the server note mentions `CREATEDB` or `CREATEROLE` | The Neon role cannot create the `university` database or the two roles | In Neon's SQL Editor run `SELECT rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user;`. Both must be `t`. If not, use the owner role Neon created with the project, or the [explicit URLs](#explicit-urls) mode |
| "The database is waking up" | Neon was asleep, out of its monthly compute, or could not be reached. QueryFlow tries again by itself | Wait and click **Try again**. If it stays, check the Neon console, then open **Logs** in Vercel and look for "QueryFlow could not start" or "database unavailable" |
| Logs say "skipping migrations" | A newer deployment (usually a preview sharing the database) already migrated it | Connect Preview with database branching (step 3), and redeploy the latest code to Production |
| The deployment fails with a message about `maxDuration` | Fluid compute is off, which limits Hobby functions to 60 seconds | Turn on **Fluid Compute** under Settings → Functions, or change `maxDuration` in `vercel.json` to `60` |
| Ask or Diagram to tables stop after about two minutes | The function time limit (`maxDuration`, 120 s in `vercel.json`) | Set `GEMINI_MODEL` to `gemini-flash-lite-latest`, or raise `maxDuration` (300 at most on Hobby) |

### Limits on Vercel

- **Slow first request.** After a few idle minutes both the function and the Neon
  database sleep. The next request wakes them and repeats QueryFlow's start-up
  checks, which takes a few seconds.
- **4 MB uploads.** Vercel accepts request bodies up to 4.5 MB, so pictures and
  import files are capped at 4 MB there. The upload screens and Settings show
  the limit the server reports.
- **Temporary disk.** Each function instance has its own temporary folder. On
  Vercel QueryFlow therefore also stores uploaded pictures and staged imports in
  the database (`STORE_UPLOADS_IN_DB`), so a preview and its commit work even
  when they land on different instances. These copies count towards your Neon
  storage. Pictures are kept for `RETAIN_UPLOADS_DAYS` (30) days.
- **Large answers.** A response over 4.5 MB fails. Query results are capped well
  below that (`SQL_MAX_RESULT_BYTES`); very wide exports can still reach it.
- **Rate limits per instance.** The per-user limit on questions is counted in
  each function instance, so it is looser than on a single server.
- **Neon free plan.** It has monthly compute and storage limits. With a
  separate database branch for each preview deployment (step 3), each preview
  sets itself up again on its first request. If the database stops answering
  while the site is running, requests get a plain "couldn't connect to its
  database" message (`503 SERVICE_UNAVAILABLE`) instead of a generic error.
- **Python version.** The root `.python-version` pins the function to Python
  3.12; CI also runs the test suite on 3.12.
- **Demo accounts.** Their passwords are public (README). Set `QF_SEED_DEMO=0`
  before the first deploy if other people can reach the site.

### What the Vercel files set

| File | What it does |
|------|--------------|
| `vercel.json` | Builds `apps/web` (`npm ci`, `npm run build`), serves `apps/web/dist`, sends `/api/*` to `api/index.py`, and sends every other address that is not a file to `index.html`, so reloading `/login` or any page works. The function may run for 120 seconds and bundles `services/api`, `infra/sql` and the migrations. |
| `api/index.py` | Puts `services/api` on the import path, sets `QF_SERVERLESS=1`, `APP_ENV=production`, `QF_EMBEDDED_PG=0` and `QF_SEED_DEMO=1` unless you set them yourself, and runs the FastAPI app. |
| `requirements.txt` (root) | Python packages for the function only. A test keeps it in step with `services/api/requirements.txt`. Docker, Render and CI do not read it. |
| `.vercelignore` | Leaves local data, docs, evals and tests out of the upload. |

In serverless mode (`QF_SERVERLESS`, on whenever Vercel sets `VERCEL`) the server:

- keeps its files under the system temp folder;
- caps uploads at 4 MB;
- opens database connections per request instead of keeping a pool (each
  instance would otherwise hold idle connections and keep Neon awake);
- uses Neon's direct address even when it is given the pooled one, because
  start-up takes locks that Neon's pooler does not support;
- starts on the first request if the platform sends no start-up event, and while
  the database is missing or unreachable it answers every `/api` request with a
  `503` (`SERVICE_NOT_CONFIGURED` or `SERVICE_UNAVAILABLE`) and a plain
  explanation instead of crashing. It retries 10 seconds after a failure.

The same start-up behaviour applies to every other setup: a server whose
database is missing now answers `503` with an explanation (and fails its health
check) instead of exiting.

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
| Rotate `APP_SECRET_KEY` | Change it, restart. All sessions end. In managed mode the reader and writer passwords follow the admin database password instead (or this key, when that password is shorter than 12 characters) |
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
