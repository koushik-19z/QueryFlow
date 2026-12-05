# QueryFlow architecture

This document explains how QueryFlow is put together: which parts talk to
which, where we draw the trust boundaries, and the conventions we agreed on so
that several of us could work on the code at the same time. The HTTP contract
and the shared Python and TypeScript interfaces are in [`API.md`](./API.md). The
reasons for the overall shape are in
[`adr/ADR-001-postgresql-first-modular-monolith.md`](./adr/ADR-001-postgresql-first-modular-monolith.md).
If the code has to differ from either document, we update the document in the
same change.

We split the work between sub-teams, and their short names appear below:
`be-foundation` (core backend, databases, auth), `be-sql` (SQL check, execution,
data browser, approvals, imports), `be-ai` (questions, explanations, diagram
reading), `fe-shell` (app shell, shared components, account pages), `fe-studio`
(SQL Studio), `fe-data` (table browser, builder, import) and `fe-ai` (Ask,
Diagram to tables, schema diagram). The names are about ownership only.

Contents

1. System overview
2. Trust boundaries
3. Request flows (A: natural language to result, B: image to schema, C: mutation approval)
4. Databases and roles
5. Backend structure and conventions
6. Repository layout and file-level ownership
7. Router auto-discovery (backend) and feature lazy-loading (frontend)
8. Frontend shared contract (routes, context hooks, shared components)
9. Runtime modes, configuration, ports
10. Audit, history and retention
11. Testing conventions

---

## 1. System overview

```
 Browser (React SPA)                       FastAPI process (services/api)
 +----------------------+   HTTPS/JSON   +------------------------------------------------+
 | app shell, auth      | -------------> | api/v1 routers (auth, RBAC, request validation) |
 | Ask / Image / Studio |  /api/v1/...   |   |                                             |
 | Data / Builder / ERD |                |   +-- services.schema       (introspection)     |
 | History / Approvals  | <------------- |   +-- services.sql_policy   (SQLGlot AST gate)  |
 +----------------------+                |   +-- services.execution    (bounded reads)     |
   holds: JWT only                       |   +-- services.mutations    (preview/approve)   |
   never: DB credentials, model key      |   +-- services.imports      (CSV/XLSX -> sandbox)|
                                         |   +-- services.ai           (Gemini adapter)    |
                                         |   +-- services.images       (Pillow + proposals)|
                                         |   +-- services.audit        (events + runs)     |
                                         +-----+------------------+-----------------+------+
                                               |                  |                 |
                                   platform DB "queryflow"   target DB "university"  Gemini REST API
                                   (users, workspaces,        reader / writer /      (generateContent,
                                    drafts, runs, audit)       owner roles            JSON schema output)
                                               |
                                        uploads dir (private, served only through
                                        authenticated /api/v1/assets/{id}/content)
```

There is one deployable. In production FastAPI serves `apps/web/dist` at `/`
with an SPA fallback (any non-`/api` path that is not a file returns
`index.html`) and the API under `/api/v1`. In development Vite (port 5173)
proxies `/api` to the API (port 8000). What each component is responsible for,
and what it must not do, follows section 4.2 of our project plan.

The web app is a light dashboard UI (white cards on a soft grey canvas, an
orange accent, an optional warm dark theme). The Home page gets its numbers
from one read-only route, `GET /overview`, which counts only the caller's own
runs and browses in a workspace and never returns SQL text or rows.

## 2. Trust boundaries

The rule we started from (plan 7.1) is: **the model proposes, the backend
validates, the database enforces, the user approves.** No single layer is
trusted on its own. "Model" here means the external query assistant service
that drafts SQL and reads diagrams; its output is always treated as untrusted
input.

| # | Boundary | What crosses it | Control |
|---|----------|-----------------|---------|
| 1 | Browser -> API | JWT, JSON, uploads | Everything from the client is untrusted: role, workspace id, connection id, SQL classification and "is this safe" are all recomputed server-side on every request. Pydantic models use `extra="forbid"`. |
| 2 | API -> model | Prompt, minimal schema metadata (names, types, keys, FKs), image bytes | No credentials, URLs, row data or hidden schemas are sent. The model has no tools. Output must match a strict JSON schema, and is then treated as untrusted text. |
| 3 | Model -> policy gate | Candidate SQL / proposal JSON | `sql_policy.validate_sql` parses with SQLGlot and checks statement class, single statement, functions, catalogs, and resolves every table and column against the current snapshot. Prompt text, image text, schema comments and imported files can never change policy. |
| 4 | API -> target DB | SQL text + bound parameters | Role is chosen by the server from the operation, never from the request: reader for reads, writer for approved DML, owner for approved sandbox DDL. `statement_timeout`, `lock_timeout`, row cap and byte cap apply. |
| 5 | Target DB | Native privileges | Reader cannot write (no privileges and `default_transaction_read_only=on`); writer cannot run DDL; `CREATE` on `public` is revoked from everyone but the owner. |
| 6 | User approval | Consequential change | Mutations and DDL run only after an explicit approve action by an admin/owner, with typed confirmation for high-risk operations and for all DDL. |

Two extra rules apply to the code that talks to the query assistant service
(be-ai):

- `services/ai` and `services/images` MUST NOT import `app.db.targets` engines for
  query execution and MUST NOT call `services.execution`. The single exception is
  `api/v1/proposals.py` `approve`, which runs already-previewed, re-validated DDL
  through `app.db.targets.target_connection(conn, "owner")` after the human
  approval checks pass.
- A draft whose candidate fails validation is returned with `sql: null`
  (`candidate_sql` is display-only). The client never decides a query is safe.

## 3. Request flows

### Flow A - natural language to result (F-005..F-012, F-022)

```
User prompt
  -> POST /ai/sql-drafts                         [router: ai.py]
       deps.get_connection_for_user              (workspace + connection authz)
       schema.get_snapshot                       (authorized metadata only)
       ai.build_schema_context                   (relevant tables only; no rows)
       ai provider.generate_json                 (intent + candidate SQL + explanation)
       sql_policy.validate_sql(candidate)        (parse, classify, ground, policy)
         - failed -> one repair attempt with the violations fed back; still failed -> status "rejected", sql null
         - clarification_required -> status "clarification_required", sql null
       persist query_drafts row; audit "ai.draft.created"
  <- SqlDraft (candidate only; nothing executed)
User reviews / edits in Monaco
  -> POST /sql/validate   (debounced on every edit; same gate; no side effects)
  -> POST /sql/execute                           [router: sql.py]
       sql_policy.validate_sql(sql, mode="read_only")
       execution.execute_select                  (reader role, READ ONLY tx, timeouts, row + byte caps)
       audit.record_run + audit.record_event     (success | denied | error | timeout)
  <- ExecuteResult (bounded rows, truncation notice, run_id)
  -> GET /history, GET /history/{run_id}, GET /audit-events
```

Bangla prompts (F-022) use the identical pipeline; the model is instructed to
return `language: "bn"` and write the explanation in the prompt's language. SQL
identifiers always come from the snapshot.

### Flow B - image to schema (F-013..F-015)

```
Upload
  -> POST /images/analyze (multipart)            [router: images.py]
       size check -> magic-byte sniff -> Pillow verify + dimension/pixel cap -> re-encode to PNG (strips metadata)
       store under UPLOAD_DIR/<workspace_id>/<asset_id>.png (private)
       vision provider.generate_json             (entities, attributes, keys, relationships, confidence, warnings)
       normalize names/types; persist uploaded_assets + image_proposals (review_state "draft")
  <- { asset, proposal }
User edits proposal
  -> PUT /proposals/{id}                         (clears any earlier DDL preview)
  -> POST /proposals/{id}/ddl-preview            (server builds DDL from the proposal with allow-listed identifiers
                                                  and types, targets schema "sandbox", validates with
                                                  sql_policy.validate_ddl, detects name conflicts; returns ddl_hash
                                                  and confirmation_phrase; nothing executed)
  -> POST /proposals/{id}/approve                (admin/owner; typed confirmation; ddl_hash must match)
       re-validate -> owner role -> one transaction: CREATE TABLEs, FKs, GRANTs -> commit
       failure -> rollback; report rolled_back truthfully
       schema.refresh_snapshot; audit.record_run(run_type="ddl"); audit "ddl.executed" / "ddl.failed"
  <- { proposal, execution }
```

### Flow C - mutation with approval (F-017, F-024)

```
Row form (Data browser) or DML in SQL Studio
  -> POST /mutations/preview                     (editor+; builds parameterized SQL from allow-listed identifiers
                                                  or validates user DML; reader role computes affected-row estimate
                                                  and before-image; nothing written)
  -> POST /approvals                             (editor+; stores the request, mutation_hash, purpose)
Reviewer
  -> GET /approvals, GET /approvals/{id}         (preview recomputed live)
  -> POST /approvals/{id}/approve                (admin/owner; typed confirmation when high risk)
       re-validate against current snapshot -> writer role -> transaction -> rowcount guard -> commit
       failure -> rollback (reported only when the driver confirmed it); connection lost -> status "unknown"
  -> POST /approvals/{id}/reject                 (reason required)
```

## 4. Databases and roles

### 4.1 Platform database `queryflow`

Owned by the platform role in `PLATFORM_DATABASE_URL`. Managed only by Alembic
(`services/api/migrations`). Tables: `users`, `workspaces`, `workspace_members`,
`db_connections`, `schema_snapshots`, `query_drafts`, `query_runs`, `approvals`,
`uploaded_assets`, `image_proposals`, `audit_events`, `saved_queries`,
`sandbox_tables`. The column-level
definitions are in `API.md` section 5, and everyone follows them, because be-sql
and be-ai write to models that be-foundation owns.

### 4.2 Target database `university`

- Schema `public`: the exact Appendix A tables (`departments`, `students`,
  `courses`, `enrollments`) with the Appendix A columns, constraints and indexes.
  Seed: 3 departments (CSE, EEE, BBA), at least 40 students including the five
  named Appendix A students with their exact ids 1-5, at least 8 courses, at
  least 80 enrollments. Student 102 is NOT required to exist; demo prompts use
  ids that exist.
- Schema `sandbox`: empty at bootstrap. The only place approved DDL (image
  proposals, CSV imports) may create tables. Each table belongs to the workspace
  that created it (platform table `sandbox_tables`); a workspace's schema
  snapshot, and therefore the policy gate and everything built on it, contains
  only its own sandbox tables.

### 4.3 Target roles

| Role | Env URL | Privileges | Used for |
|------|---------|------------|----------|
| owner (`db_owner` or the embedded superuser-created owner) | `TARGET_OWNER_URL` | Owns `public` and `sandbox` | Schema introspection, bootstrap, approved DDL into `sandbox`, the single atomic CSV import transaction (create + load) |
| `queryflow_reader` | `TARGET_READER_URL` | `CONNECT`, `USAGE` on `public`,`sandbox`; `SELECT` on all tables; `default_transaction_read_only=on`; NOSUPERUSER NOCREATEDB NOCREATEROLE | Every read: `/sql/execute`, `/sql/explain`, table browse, export, mutation previews and estimates, health |
| `queryflow_writer` | `TARGET_WRITER_URL` | `CONNECT`, `USAGE`; `SELECT, INSERT, UPDATE, DELETE` on tables in `public`,`sandbox`; `USAGE` on sequences; no DDL | Approved mutations only |

Bootstrap also runs: `REVOKE CREATE ON SCHEMA public FROM PUBLIC`;
`REVOKE ALL ON SCHEMA sandbox FROM PUBLIC`;
`ALTER DEFAULT PRIVILEGES FOR ROLE <owner> IN SCHEMA public, sandbox GRANT SELECT ON TABLES TO queryflow_reader`;
`... GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO queryflow_writer`;
`... GRANT USAGE ON SEQUENCES TO queryflow_writer`.
Approved DDL additionally issues explicit `GRANT`s for the tables it creates
(defence against default-privilege drift).

The writer needs `SELECT` because `UPDATE ... WHERE` and `DELETE ... WHERE` read
the filter columns; it is still never used for user reads.

### 4.4 Session settings applied by the server

| Operation | Role | Transaction | Settings (`SET LOCAL`) |
|-----------|------|-------------|------------------------|
| SELECT / EXPLAIN / browse / preview | reader | `BEGIN READ ONLY` ... `ROLLBACK` | `statement_timeout=SQL_STATEMENT_TIMEOUT_MS`, `lock_timeout=SQL_LOCK_TIMEOUT_MS`, `idle_in_transaction_session_timeout=15000` |
| Approved mutation | writer | `BEGIN` ... `COMMIT` / `ROLLBACK` | same timeouts |
| Approved DDL / CSV import | owner | `BEGIN` ... `COMMIT` / `ROLLBACK` | `statement_timeout=30000`, `lock_timeout=SQL_LOCK_TIMEOUT_MS`, `search_path=sandbox` |

Engines are created once per `(target_key, role)` with small pools
(`pool_size=5`, `max_overflow=5`, `pool_pre_ping=True`).

## 5. Backend structure and conventions

- Python 3.11, FastAPI, Pydantic v2, SQLAlchemy 2 (sync) + psycopg 3, SQLGlot,
  Pillow, httpx. **All route handlers are plain `def` (not `async def`)** and use
  the sync `Session` from `app.db.session.get_db`.
- Import root is `app` (run from `services/api`): `uvicorn app.main:app`.
- IDs are UUIDv4 strings. Timestamps are timezone-aware UTC, serialized ISO 8601
  with `Z` (for example `2026-12-05T10:15:30.123456Z`).
- Errors: raise `app.core.errors.AppError` (or a subclass). `main.py` installs
  handlers that convert `AppError`, `RequestValidationError`, `HTTPException` and
  unhandled exceptions to the single envelope
  `{"error": {"code", "message", "details"}}`. Routers never return ad-hoc error
  shapes and never leak driver messages that contain connection strings.
- Authorization is done in the route with the helpers in `app.api.v1.deps`
  (`API.md` section 4.2). Role order: `viewer < editor < admin < owner`.
- Identifiers that reach SQL text must come from the snapshot (allow-list) and be
  quoted with `app.core.identifiers.quote_ident`. Values are always bound
  parameters (`sqlalchemy.text` with named binds). The query builder is the one
  place values become literals, and it renders them with SQLGlot literal nodes
  because its output is editable SQL text that is re-validated before execution.
- Logging: `logging.getLogger("queryflow.<area>")`. Never log secrets, tokens,
  passwords, model keys, raw result rows or full upload bytes.
- Each service package exposes its public API from `__init__.py`; other packages
  import only those names.

## 6. Repository layout and file-level ownership

Each sub-team creates and edits files only inside its own paths. If you need
something in another team's file, make the smallest additive edit and tell
them.

```
queryflow/
  .env                      (gitignored; real secrets)            [orchestrator]
  .env.example  .gitignore  README.md  docker-compose.yml  Dockerfile   [orchestrator / be-foundation for infra pieces below]
  docs/
    API.md  ARCHITECTURE.md  adr/ADR-001-...md                     [architect]
  infra/
    sql/                    01-university.sql (schema + seed), 02-roles.sql   [be-foundation]
    scripts/                run_local.py, seed/reset helpers                  [be-foundation]
  evals/                    NL-to-SQL / image / policy fixtures + runner      [be-ai]
  services/api/
    requirements.txt  pyproject.toml  alembic.ini                  [be-foundation]
    migrations/             env.py, versions/*.py                  [be-foundation]
    app/
      main.py               app factory, error handlers, CORS, router auto-discovery, SPA static   [be-foundation]
      core/                 config.py, errors.py, security.py, identifiers.py, logging.py, ratelimit.py, time.py   [be-foundation]
      db/                   session.py (platform), targets.py (target engines), bootstrap.py (embedded PG, roles, seed), base.py   [be-foundation]
      models/               one module per platform table + __init__ re-exports    [be-foundation]
      schemas/              common.py, auth.py, workspace.py, connection.py, schema.py (shared Pydantic contracts)   [be-foundation]
                            sql.py, history.py, tables.py, mutations.py, saved_queries.py, imports.py, query_builder.py   [be-sql]
                            ai.py, images.py                                         [be-ai]
      services/
        schema/             introspection + snapshot cache          [be-foundation]
        audit/              record_event, record_run, hash chain    [be-foundation]
        connections/        target registry, health, secret refs    [be-foundation]
        sql_policy/         SQLGlot gate, formatter                 [be-sql]
        execution/          bounded reader execution, EXPLAIN, hints, value serialization   [be-sql]
        mutations/          preview, approval execution             [be-sql]
        imports/            CSV/XLSX parsing, type inference, sandbox load   [be-sql]
        ai/                 provider interface, Gemini adapter, prompts, draft orchestration   [be-ai]
        images/             validation, storage, proposal normalization, DDL builder   [be-ai]
      api/v1/
        deps.py  health.py  auth.py  workspaces.py  connections.py  schema.py  settings.py   [be-foundation]
        sql.py  history.py  tables.py  mutations.py  approvals.py  saved_queries.py  imports.py  query_builder.py   [be-sql]
        ai.py  images.py  proposals.py                                                   [be-ai]
    tests/
      conftest.py  test_foundation*.py                             [be-foundation]
      test_sql_*.py  test_policy*.py  test_tables*.py  test_approvals*.py   [be-sql]
      test_ai*.py  test_images*.py                                 [be-ai]
  apps/web/
    package.json  vite.config.ts  tsconfig*.json  tailwind/postcss config  index.html   [fe-shell]
    src/
      main.tsx  app/ (App.tsx, router.tsx, AppShell.tsx, providers)   [fe-shell]
      components/           design system + shared components (section 8.3)   [fe-shell]
      lib/                  api/ (client.ts, types.ts, endpoints.ts), auth.tsx, workspace.tsx, handoff.ts, format.ts, csv.ts, monaco.ts   [fe-shell]
      features/
        auth/  home/  connections/  settings/  history/  approvals/   [fe-shell]
        sql-studio/         SQL Studio + saved queries UI           [fe-studio]
        data-browser/  query-builder/  import/                      [fe-data]
        ask/  image-to-sql/  erd/                                   [fe-ai]
```

Notes on additions relative to the task brief (all additive, all auto-discovered):
`api/v1/settings.py` (be-foundation), `api/v1/mutations.py` and
`api/v1/query_builder.py` (be-sql), `features/approvals/` (fe-shell). The asset
download route `GET /assets/{id}/content` lives in `api/v1/images.py` (be-ai).
The redesign later added `api/v1/overview.py` (the Home dashboard counts) with
its tests in `tests/test_overview.py`.

`schemas/` split: a team adds its own modules there (listed above). Nobody edits
another team's schema module; shared base types come from `schemas/common.py`.

## 7. Registration without shared edits

### 7.1 Backend: router auto-discovery

`app/main.py` (be-foundation) contains, in effect:

```python
import importlib, pkgutil
from fastapi import APIRouter
import app.api.v1 as v1_pkg

def include_v1_routers(app):
    for info in sorted(pkgutil.iter_modules(v1_pkg.__path__), key=lambda m: m.name):
        if info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{v1_pkg.__name__}.{info.name}")
        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            app.include_router(router, prefix="/api/v1")
```

Rules for every route module:

- Expose a module-level `router = APIRouter(prefix="/<area>", tags=["<area>"])`.
  The prefix is relative to `/api/v1` (for example `prefix="/sql"`). A module may
  use an empty prefix and declare full relative paths when it serves more than
  one area (for example `history.py` serves `/history` and `/audit-events`).
- `deps.py` has no `router` and is skipped. Modules whose name starts with `_`
  are skipped.
- An import error in any route module must fail startup loudly (do not swallow).
- Two modules must not register the same method + path. The route table in
  `API.md` section 3 assigns every path to exactly one module.
- Adding a route file therefore requires no edit anywhere else.

Service packages are imported lazily by the route modules that use them, so a
missing teammate package only breaks that teammate's routes during integration,
not application start-up of unrelated tests. (Do not wrap imports in try/except to
hide this; just keep imports at module top and accept the failure signal.)

### 7.2 Frontend: lazy feature entry points

`apps/web/src/app/router.tsx` (fe-shell) declares one lazy import per feature:

```tsx
const Ask          = lazy(() => import("../features/ask"));
const ImageToSql   = lazy(() => import("../features/image-to-sql"));
const SqlStudio    = lazy(() => import("../features/sql-studio"));
const DataBrowser  = lazy(() => import("../features/data-browser"));
const QueryBuilder = lazy(() => import("../features/query-builder"));
const ImportData   = lazy(() => import("../features/import"));
const Erd          = lazy(() => import("../features/erd"));
```

- Each feature folder has `index.tsx` with a **default export** React component
  that renders the whole page (inside the shell's content area). fe-shell
  committed a working placeholder `index.tsx` in each of the seven feature
  folders, and the owning feature team replaced it. Feature teams do not edit
  `router.tsx`.
- Each feature route is mounted with a trailing splat (`/studio/*`), so a feature
  may declare its own nested `<Routes>` relative to its mount point.

## 8. Frontend shared contract

Stack: React + TypeScript + Vite, Tailwind CSS (class-based dark mode, `dark` on
`<html>`), `@tanstack/react-query`, `react-router-dom`, `@monaco-editor/react`
with `monaco-editor` bundled locally (`loader.config({ monaco })` plus Vite
`?worker` imports in `lib/monaco.ts`; no CDN), `@xyflow/react`, `recharts`,
`lucide-react` icons. Path alias `@/` -> `apps/web/src/`.

### 8.1 Routes

| Path | Owner | Entry |
|------|-------|-------|
| `/login`, `/register` | fe-shell | `features/auth` |
| `/` | fe-shell | `features/home` |
| `/ask/*` | fe-ai | `features/ask/index.tsx` |
| `/image-to-sql/*` | fe-ai | `features/image-to-sql/index.tsx` |
| `/erd/*` | fe-ai | `features/erd/index.tsx` |
| `/studio/*` (saved queries at `/studio/saved`) | fe-studio | `features/sql-studio/index.tsx` |
| `/data/*` (table detail at `/data/:schema/:table`) | fe-data | `features/data-browser/index.tsx` |
| `/builder/*` | fe-data | `features/query-builder/index.tsx` |
| `/import/*` | fe-data | `features/import/index.tsx` |
| `/history`, `/history/:runId` (tabs: Runs, Audit) | fe-shell | `features/history` |
| `/approvals`, `/approvals/:approvalId` | fe-shell | `features/approvals` |
| `/connections`, `/settings` | fe-shell | `features/connections`, `features/settings` |

All routes except `/login` and `/register` require authentication; the shell
redirects to `/login` and back. The paths kept their original names, but the
sidebar labels changed in the redesign: `/image-to-sql` is "Diagram to tables",
`/data` is "Tables", `/erd` is "Schema diagram" and `/import` is "Import a file".

### 8.2 Context hooks (fe-shell, `@/lib`)

```ts
// @/lib/auth
function useAuth(): {
  user: User | null; token: string | null; isAuthenticated: boolean; isLoading: boolean;
  login(email: string, password: string): Promise<void>;
  register(input: RegisterRequest): Promise<void>;
  logout(): void;
};

// @/lib/workspace  (always non-null inside authenticated feature pages unless noted)
function useWorkspace(): {
  workspaces: Workspace[];
  workspace: Workspace;                 // currently selected
  role: WorkspaceRole;                  // caller's role in it
  connections: Connection[];
  connection: Connection | null;        // null only while a workspace has no connection
  connectionId: string | null;
  setWorkspaceId(id: string): void;
  setConnectionId(id: string): void;
  can: { edit: boolean; approve: boolean; admin: boolean };  // editor+, admin+, admin+
};

// @/lib/schema
function useSchema(connectionId?: string | null): UseQueryResult<SchemaSnapshot>;  // query key ["schema", connectionId]
function useRefreshSchema(): UseMutationResult<SchemaRefreshResult, ApiError, string>; // invalidates ["schema", id]

// @/lib/handoff
interface StudioHandoff { sql: string; title?: string; draftId?: string; savedQueryId?: string; autoRun?: boolean }
function openInStudio(navigate: NavigateFunction, handoff: StudioHandoff): void; // navigate("/studio", { state: { handoff } })
function useStudioHandoff(): StudioHandoff | null;                                // read once in sql-studio
interface AskHandoff { prompt: string }
function openInAsk(navigate: NavigateFunction, handoff: AskHandoff): void;       // navigate("/ask", { state: { handoff } })
function useAskHandoff(): AskHandoff | null;

// @/lib/api
class ApiError extends Error { status: number; code: string; details: Record<string, unknown> }
const api: { get<T>(path, params?): Promise<T>; post<T>(path, body?): Promise<T>; put<T>(...); patch<T>(...);
             delete<T>(path): Promise<T>; upload<T>(path, form: FormData): Promise<T>; blob(path, params?): Promise<Blob> };
// plus one typed function per route in @/lib/api/endpoints (names in API.md section 7)
```

- Storage keys: `qf.token` (JWT), `qf.workspaceId`, `qf.connectionId`, `qf.theme`.
  The JWT is an application session token, not a database credential.
- `api` prefixes `/api/v1`, attaches `Authorization: Bearer`, parses the error
  envelope into `ApiError`, and on `401` clears the session and redirects to
  `/login`.
- React Query keys start with the resource name: `["schema", id]`,
  `["connections", workspaceId]`, `["history", ...]`, `["approvals", ...]`,
  `["saved-queries", ...]`, `["proposals", ...]`, `["table-rows", ...]`.

### 8.3 Shared components (fe-shell, `@/components`)

Feature pages import these instead of writing their own. All are named exports
from `@/components` (barrel) and support dark mode. The list below is the
original contract; the redesign added variants and new components (stat cards,
sparklines, bar charts, status pills, avatars, a segmented control). The current
props are documented in the "Design system" section of
[`apps/web/README.md`](../apps/web/README.md).

```ts
// Primitives
Button({ variant?: "primary"|"secondary"|"ghost"|"danger"; size?: "sm"|"md"; loading?: boolean; icon?: ReactNode } & ButtonHTMLAttributes)
Input, Textarea, Select, Checkbox, Label        // thin styled wrappers over native elements, forwardRef
Card({ title?, description?, actions?, className?, children })
Badge({ tone?: "neutral"|"info"|"success"|"warning"|"danger"; children })
Tabs({ tabs: {id: string; label: ReactNode; badge?: ReactNode}[]; value: string; onChange(id): void })
Modal({ open: boolean; onClose(): void; title: string; description?: string; size?: "sm"|"md"|"lg"|"xl"; footer?: ReactNode; children })
Spinner({ size?: "sm"|"md"|"lg"; label?: string })
EmptyState({ icon?: ReactNode; title: string; description?: string; action?: ReactNode })
ErrorState({ error: unknown; title?: string; onRetry?(): void })     // understands ApiError codes
PageHeader({ title: string; description?: string; actions?: ReactNode })
CodeBlock({ code: string; language?: "sql"|"json"|"text"; copyable?: boolean; maxHeight?: number })
Tooltip({ content: ReactNode; children })
useToast(): { success(msg: string): void; error(msg: string | unknown): void; info(msg: string): void }

// Domain
RiskBadge({ risk: RiskLevel })
PolicyChecks({ policy: PolicyResult | DraftValidation; compact?: boolean })    // checks + violations list
RoleGate({ min: WorkspaceRole; fallback?: ReactNode; children })

SchemaTree({
  snapshot: SchemaSnapshot | undefined; loading?: boolean; error?: unknown;
  selected?: string;                                   // qualified table name
  onSelectTable?(table: SchemaTable): void;
  onInsertText?(text: string): void;                   // double-click on table/column name
  onRefresh?(): void; refreshing?: boolean;
  searchable?: boolean; className?: string;
})

SqlEditor({
  value: string; onChange?(value: string): void;
  readOnly?: boolean; height?: number | string;        // default "100%"
  snapshot?: SchemaSnapshot;                           // enables table/column autocomplete
  markers?: { line: number; column: number; endLine?: number; endColumn?: number; message: string; severity: "error"|"warning"|"info" }[];
  onRun?(sql: string): void;                           // Ctrl/Cmd+Enter (selection if any, else whole text)
  onFormat?(): void;                                   // Shift+Alt+F
  editorRef?: MutableRefObject<SqlEditorHandle | null>;
})
interface SqlEditorHandle { insertText(text: string): void; getSelectionOrValue(): string; focus(): void }

ResultGrid({
  columns: ResultColumn[]; rows: unknown[][];
  rowCount?: number; truncated?: boolean; truncationReason?: TruncationReason | null;
  durationMs?: number; loading?: boolean; error?: unknown;
  exportFileName?: string;                             // enables client-side CSV export of the rows shown
  showChart?: boolean;                                 // default true: Table | Chart toggle (recharts)
  onRowClick?(row: unknown[], index: number): void;
  emptyMessage?: string; maxHeight?: number | string; className?: string;
})

ApprovalModal({
  open: boolean; onClose(): void;
  title: string;                                       // e.g. "Request approval", "Approve mutation", "Approve DDL"
  sql: string; purpose?: string;
  targetObjects: string[];
  affectedRows?: number | null;
  risk: RiskLevel; riskReasons?: string[];
  confirmationPhrase?: string | null;                  // when set, confirm is disabled until typed exactly (case-insensitive)
  requireReason?: boolean; reasonLabel?: string;       // shows a reason / purpose textarea
  confirmLabel?: string; confirmTone?: "primary"|"danger";
  busy?: boolean; error?: unknown;
  onConfirm(input: { reason: string; confirmationText: string }): void;
  onReject?(input: { reason: string }): void;          // shows a Reject button when provided
  children?: ReactNode;                                // extra preview content (before-image grid, DDL statements)
})
```

`@/lib/format`: `formatDateTime`, `formatDuration(ms)`, `formatNumber`,
`formatBytes`, `qualifiedName(schema, table)`. `@/lib/csv`: `toCsv(columns, rows)`,
`downloadText(filename, text, mime)`, `downloadBlob(filename, blob)`.

A feature that needs an API call missing from `endpoints.ts` adds a local
`api.ts` inside their feature folder using `api` from `@/lib/api`; they do not
edit `lib/`.

## 9. Runtime modes, configuration, ports

Configuration is read once by `app.core.config.get_settings()` (pydantic-settings,
`.env` at the repo root, env vars win). The full key list is `API.md` section 6.

- **Explicit mode** (Docker Compose / hosted): `PLATFORM_DATABASE_URL`,
  `TARGET_READER_URL`, `TARGET_WRITER_URL`, `TARGET_OWNER_URL` are set. On start
  the app runs Alembic migrations to head and seeds the demo accounts if absent
  (`QF_SEED_DEMO=1`). The target schema and roles are created by
  `infra/sql/*.sql` (mounted as init scripts in Compose).
- **Managed single-instance mode** (`QF_ADMIN_DATABASE_URL`, hosted): one
  PostgreSQL instance and one admin role (CREATEDB + CREATEROLE, no superuser
  needed). The admin URL's database is the platform database;
  `app.db.bootstrap.provision_managed` creates the `university` database beside
  it, applies `infra/sql/*.sql`, creates the reader/writer roles with passwords
  derived from `APP_SECRET_KEY`, revokes their access to the platform database
  and derives the URLs that are not set explicitly. Here the target owner role is
  the same role as the platform owner (see `docs/DEPLOYMENT.md` for the trade-off).
- **Embedded mode** (`QF_EMBEDDED_PG=1`): `app.db.bootstrap` starts/reuses
  `pgserver` under `QF_DATA_DIR` (default `<repo>/.qf-data`), creates databases
  `queryflow` and `university`, applies `infra/sql/*.sql` through psycopg (never
  `server.psql()`), creates the three roles with locally generated passwords
  stored only under `QF_DATA_DIR`, derives the four URLs in memory, runs
  migrations and seeds. Idempotent on restart.
- Ports: API 8000 and Vite 5173 in normal use. When several people run the app
  on one machine, each picks a free port and their own `QF_DATA_DIR`.
- Seeded accounts (local test values): `demo@queryflow.test` /
  `demo-password-123` (owner of "Demo Workspace") and `viewer@queryflow.test` /
  `viewer-password-123` (viewer in the same workspace). "Demo Workspace" has the
  connection "University (demo)" (`target_key="university"`). Every newly
  registered user gets a personal workspace with the same connection profile
  created automatically.

## 10. Audit, history and retention

- `audit.record_event` is called for: every execution outcome (success, denied,
  error, timeout), every approval request/decision/execution, every DDL preview
  and execution, draft creation and failed calls to the query assistant service, image analysis, imports,
  auth events (register, login success/failure), membership and connection
  changes, schema refresh, table browse and export. Event types are enumerated in
  `API.md` section 4.5.
- `audit_events` is append-only (no update/delete code paths) and hash-chained per
  workspace: `event_hash = sha256(prev_hash + canonical_json(event))`, ordered by
  the identity column `seq` (not by timestamp).
- `query_runs` holds one row per execution attempt that reached the execution
  layer or was denied at `/sql/execute`, `/sql/explain`, approval execution, DDL
  approval or import commit. `/sql/validate` and table browsing do not create
  runs.
- **Result rows are never stored** in the platform DB. Runs keep row count,
  column names, duration, hash, status and (when `RETAIN_SQL_TEXT=1`) SQL text.
  Approvals store the pending change's parameters because they are the change
  itself; before-images are recomputed live and never persisted.
- Uploads are stored re-encoded, private, with `retention_until = now +
  RETAIN_UPLOADS_DAYS`.

## 11. Testing conventions

- Run from `services/api` with the venv interpreter:
  `python -m pytest -q tests/test_<area>*.py`.
- `tests/conftest.py` (be-foundation) forces embedded mode, a per-run
  `QF_DATA_DIR` (from the environment, so parallel runs can use separate ones), and provides
  session-scoped fixtures documented in `API.md` section 4.9 (`client`,
  `owner_headers`, `viewer_headers`, `demo`, `db`, `make_user`).
- Tests never call the real query assistant service unless `RUN_LIVE=1` (or
  `QF_LIVE_MODEL=1`) is set; be-ai tests inject a fake provider through
  `app.services.ai.set_provider_override`.
- Policy tests must include every item in plan 10.2 (mandatory negative cases).
- Frontend: `npm run build` (type-check and bundle) and `npm test` must pass. We
  check features by hand in a real browser against a running API; there is no
  automated browser suite yet.
