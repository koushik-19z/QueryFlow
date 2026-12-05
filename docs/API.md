# QueryFlow API contract (v1)

This is the contract the backend and the frontend both follow, and the one the
backend service packages use with each other. If a route, field or type here
disagrees with the code, one of them is wrong and we fix it in the same change.
For how the pieces fit together and who owns which files, see
[`ARCHITECTURE.md`](./ARCHITECTURE.md).

Some route paths, field names and error codes contain `ai` or `model` (for
example `/ai/sql-drafts` or `MODEL_NOT_CONFIGURED`). These are internal names
for the parts that use the external query assistant service. They stay as they
are for compatibility; the web app shows plain wording for the related errors
instead of these codes.

Contents

1. Conventions
2. Error envelope and error codes
3. HTTP routes
4. Shared Python interfaces
5. Platform database models
6. Configuration keys
7. TypeScript types and endpoint functions

---

## 1. Conventions

- Base path: `/api/v1`. JSON request and response bodies (`application/json`,
  UTF-8) unless a route says multipart or binary.
- Auth: `Authorization: Bearer <access_token>` on every route except
  `GET /health`, `GET /health/ready`, `POST /auth/register`, `POST /auth/login`.
  Missing/invalid/expired token -> `401 UNAUTHENTICATED`.
- Roles (per workspace), ordered: `viewer < editor < admin < owner`.
  "member" below means any role. `editor+` means editor, admin or owner.
  `admin+` means admin or owner.
- Tenant boundary: a resource in a workspace the caller does not belong to
  answers `404 NOT_FOUND` (never 403, to avoid confirming existence). A resource
  the caller can see but lacks the role for answers `403 INSUFFICIENT_ROLE`.
- IDs: UUID strings. Timestamps: ISO 8601 UTC with `Z`.
- Unknown JSON fields are rejected (`422 VALIDATION_ERROR`); all request models
  use `extra="forbid"`.
- Pagination: query `page` (1-based, default 1) and `page_size` (default 25, max
  100 unless stated). Paginated responses are
  `{"items": [...], "total": 137, "page": 1, "page_size": 25}`.
- Unpaginated lists are `{"items": [...]}`.
- Qualified table names are `schema.table` (for example `public.students`). Only
  schemas `public` and `sandbox` are visible, and in `sandbox` a workspace sees
  only the tables it created itself (see "Sandbox ownership" in section 4).
- `dialect` is always `"postgres"`; any other value -> `422 VALIDATION_ERROR`.
- Result value serialization (`rows` are arrays of arrays, column order =
  `columns`): `NULL` -> `null`; integers and floats -> JSON numbers; `numeric` ->
  JSON number; `boolean` -> `true/false`; `date`, `time`, `timestamp[tz]` ->
  ISO 8601 strings; `uuid`, `interval`, other scalars -> strings; `json/jsonb` ->
  nested JSON; arrays -> JSON arrays; `bytea` -> `"\\x<hex>"` truncated to 64
  bytes. Individual text cells longer than 10 000 characters are cut and end with
  `"…"`.
- `ResultColumn.type` is the PostgreSQL type name (`int4`, `varchar`, `numeric`,
  `timestamptz`, `text`, `bool`, ...).
- Rate limit: AI and image routes are limited per user (`AI_RATE_LIMIT_PER_MIN`,
  default 30) -> `429 RATE_LIMITED` with `details.retry_after_s`.

## 2. Error envelope and error codes

Every non-2xx response has exactly this shape:

```json
{"error": {"code": "POLICY_DENIED", "message": "DROP statements are not allowed.", "details": {}}}
```

`details` is always an object (possibly empty). Messages are safe to show to
users. They never contain credentials, connection strings or stack traces.

| HTTP | code | When | `details` |
|------|------|------|-----------|
| 400 | `BAD_REQUEST` | Semantically invalid request not covered below | free-form |
| 400 | `SQL_PARSE_ERROR` | SQL cannot be parsed (format, explain-text, builder) | `line`, `column`, `near` |
| 400 | `SQL_EXECUTION_ERROR` | Database rejected a validated statement | `run_id`, `pg_code`, `position`, `hint` |
| 400 | `INVALID_FILTER` | Bad filter/sort/operator/value in tables or builder | `column`, `op`, `reason` |
| 400 | `UNKNOWN_COLUMN` | Column not in snapshot | `table`, `column` |
| 400 | `CONFIRMATION_MISMATCH` | Typed confirmation does not match | `expected` |
| 400 | `INVALID_FILE` | Upload failed type/size/dimension/decoding checks | `reason`, `max_mb`, `allowed_types` |
| 400 | `IMPORT_VALIDATION_FAILED` | Import rows fail type conversion (nothing written) | `errors[]` (first 20: `row`, `column`, `value`, `message`), `error_count`, `rolled_back` |
| 400 | `DDL_EXECUTION_FAILED` | Approved DDL failed in the database | `run_id`, `rolled_back`, `db_message` |
| 401 | `UNAUTHENTICATED` | No/invalid/expired token | |
| 401 | `INVALID_CREDENTIALS` | Wrong email or password | |
| 403 | `INSUFFICIENT_ROLE` | Caller's workspace role is too low | `required`, `actual` |
| 403 | `POLICY_DENIED` | Policy gate denied the statement for execution | `policy` (PolicyResult), `run_id` |
| 403 | `DB_PERMISSION_DENIED` | Database role lacks the privilege (pg 42501) | `run_id` |
| 403 | `ARBITRARY_HOST_NOT_ALLOWED` | Unknown `target_key` or host-like input | `allowed_targets[]` |
| 404 | `NOT_FOUND` | Resource missing or outside caller's workspaces | `resource`, `id` |
| 404 | `TABLE_NOT_FOUND` | Table not in snapshot | `table` |
| 404 | `USER_NOT_FOUND` | Adding a member whose email has no account | `email` |
| 408 | `QUERY_TIMEOUT` | Statement or lock timeout hit; query cancelled | `run_id`, `timeout_ms`, `suggestions[]` |
| 409 | `EMAIL_TAKEN` | Register with an existing email | |
| 409 | `ALREADY_MEMBER` | Member already in workspace | |
| 409 | `CONFLICT` | Generic uniqueness / state conflict | free-form |
| 409 | `APPROVAL_REQUIRED` | Statement is DML; must use the approval flow | `policy` |
| 409 | `INVALID_STATE` | Resource not in a state that allows the action | `state`, `allowed[]` |
| 409 | `STALE_PREVIEW` | `mutation_hash` / `ddl_hash` no longer matches | `expected` |
| 409 | `SCHEMA_CHANGED` | Stored request no longer validates against the current schema | `policy`, `schema_version` |
| 409 | `AFFECTED_ROWS_CHANGED` | Actual affected rows differ from the reviewed number; rolled back | `expected`, `actual`, `rolled_back` |
| 409 | `TABLE_ALREADY_EXISTS` | Sandbox table name is taken | `tables[]` |
| 413 | `PAYLOAD_TOO_LARGE` | SQL text or upload exceeds a size limit | `limit` |
| 422 | `VALIDATION_ERROR` | Request body/query failed schema validation | `fields[]` (`loc`, `message`) |
| 429 | `RATE_LIMITED` | Too many AI/image calls | `retry_after_s` |
| 500 | `INTERNAL_ERROR` | Unhandled server error | `request_id` |
| 502 | `MODEL_ERROR` | Model provider error or unusable output after retries | `provider`, `attempts` |
| 503 | `MODEL_NOT_CONFIGURED` | `MODEL_API_KEY` missing | |
| 503 | `CONNECTION_UNAVAILABLE` | Target database unreachable | `run_id?` |
| 504 | `MODEL_TIMEOUT` | Model call exceeded `MODEL_TIMEOUT_S` | |

## 3. HTTP routes

Route table (module = file under `services/api/app/api/v1/`):

| Method | Path | Min role | Module | Owner |
|--------|------|----------|--------|-------|
| GET | `/health` | public | health.py | be-foundation |
| GET | `/health/ready` | public | health.py | be-foundation |
| POST | `/auth/register` | public | auth.py | be-foundation |
| POST | `/auth/login` | public | auth.py | be-foundation |
| GET | `/auth/me` | authenticated | auth.py | be-foundation |
| GET | `/workspaces` | authenticated | workspaces.py | be-foundation |
| POST | `/workspaces` | authenticated | workspaces.py | be-foundation |
| GET | `/workspaces/{workspace_id}` | member | workspaces.py | be-foundation |
| GET | `/workspaces/{workspace_id}/members` | member | workspaces.py | be-foundation |
| POST | `/workspaces/{workspace_id}/members` | admin+ | workspaces.py | be-foundation |
| PATCH | `/workspaces/{workspace_id}/members/{user_id}` | admin+ | workspaces.py | be-foundation |
| DELETE | `/workspaces/{workspace_id}/members/{user_id}` | admin+ | workspaces.py | be-foundation |
| GET | `/connections/targets` | authenticated | connections.py | be-foundation |
| GET | `/connections` | member | connections.py | be-foundation |
| POST | `/connections/test` | member | connections.py | be-foundation |
| POST | `/connections` | admin+ | connections.py | be-foundation |
| PATCH | `/connections/{connection_id}` | admin+ | connections.py | be-foundation |
| DELETE | `/connections/{connection_id}` | admin+ | connections.py | be-foundation |
| GET | `/connections/{connection_id}/health` | member | connections.py | be-foundation |
| GET | `/connections/{connection_id}/schema` | member | schema.py | be-foundation |
| POST | `/connections/{connection_id}/schema/refresh` | member | schema.py | be-foundation |
| GET | `/settings` | authenticated | settings.py | be-foundation |
| POST | `/sql/validate` | member | sql.py | be-sql |
| POST | `/sql/execute` | member | sql.py | be-sql |
| POST | `/sql/explain` | member | sql.py | be-sql |
| POST | `/sql/format` | authenticated | sql.py | be-sql |
| GET | `/tables/{table}/rows` | member | tables.py | be-sql |
| GET | `/tables/{table}/meta` | member | tables.py | be-sql |
| GET | `/tables/{table}/export` | member | tables.py | be-sql |
| POST | `/query-builder/sql` | member | query_builder.py | be-sql |
| POST | `/mutations/preview` | editor+ | mutations.py | be-sql |
| POST | `/approvals` | editor+ | approvals.py | be-sql |
| GET | `/approvals` | member | approvals.py | be-sql |
| GET | `/approvals/{approval_id}` | member | approvals.py | be-sql |
| POST | `/approvals/{approval_id}/approve` | admin+ | approvals.py | be-sql |
| POST | `/approvals/{approval_id}/reject` | admin+ | approvals.py | be-sql |
| POST | `/approvals/{approval_id}/cancel` | requester or admin+ | approvals.py | be-sql |
| GET | `/history` | member | history.py | be-sql |
| GET | `/history/{run_id}` | member | history.py | be-sql |
| GET | `/audit-events` | member | history.py | be-sql |
| GET | `/saved-queries` | member | saved_queries.py | be-sql |
| POST | `/saved-queries` | editor+ | saved_queries.py | be-sql |
| GET | `/saved-queries/{id}` | member | saved_queries.py | be-sql |
| PUT | `/saved-queries/{id}` | query owner or admin+ | saved_queries.py | be-sql |
| DELETE | `/saved-queries/{id}` | query owner or admin+ | saved_queries.py | be-sql |
| POST | `/imports/csv/preview` | editor+ | imports.py | be-sql |
| POST | `/imports/csv/commit` | admin+ | imports.py | be-sql |
| POST | `/ai/sql-drafts` | member | ai.py | be-ai |
| GET | `/ai/sql-drafts` | member | ai.py | be-ai |
| GET | `/ai/sql-drafts/{draft_id}` | member (own drafts; admin+ any) | ai.py | be-ai |
| POST | `/ai/sql-drafts/{draft_id}/regenerate` | member | ai.py | be-ai |
| POST | `/ai/explain` | member | ai.py | be-ai |
| POST | `/images/analyze` | editor+ | images.py | be-ai |
| GET | `/assets/{asset_id}/content` | member | images.py | be-ai |
| GET | `/proposals` | member | proposals.py | be-ai |
| GET | `/proposals/{proposal_id}` | member | proposals.py | be-ai |
| PUT | `/proposals/{proposal_id}` | editor+ | proposals.py | be-ai |
| POST | `/proposals/{proposal_id}/ddl-preview` | member | proposals.py | be-ai |
| POST | `/proposals/{proposal_id}/approve` | admin+ | proposals.py | be-ai |
| POST | `/proposals/{proposal_id}/reject` | editor+ | proposals.py | be-ai |
| GET | `/overview` | member | overview.py | fe-shell (restyle) |

Type names used below (`User`, `PolicyResult`, ...) are defined exactly in
section 7; that section is the field-level source of truth for response shapes.

### 3.1 Health

#### GET /health
Liveness. No auth. Never touches a database.
```json
{"status": "ok", "service": "queryflow-api", "version": "0.1.0", "env": "local", "time": "2026-12-05T10:15:30.120000Z"}
```

#### GET /health/ready
Readiness. `200` when platform DB and target reader both answer, else `503` with
the same body shape (not the error envelope) and `status: "degraded"`.
```json
{
  "status": "ready",
  "checks": {
    "platform_db": {"ok": true, "latency_ms": 3},
    "target_db": {"ok": true, "latency_ms": 4, "target_key": "university"},
    "migrations": {"ok": true, "revision": "0001_initial"},
    "model": {"configured": true, "provider": "gemini"}
  }
}
```

### 3.2 Auth

#### POST /auth/register
Request:
```json
{"email": "ayesha@example.test", "password": "correct-horse-9", "display_name": "Ayesha Rahman", "workspace_name": "Ayesha's Workspace"}
```
`password` 8..128 chars; `display_name` optional (defaults to the email local
part); `workspace_name` optional (defaults to `"<display_name>'s Workspace"`).
Email is normalized to lower case. Creates the user, a personal workspace
(role `owner`) and the connection "University (demo)" in it.

Response `201` (`AuthResponse`):
```json
{
  "access_token": "eyJhbGciOiJIUzI1NiIs...",
  "token_type": "bearer",
  "expires_in": 43200,
  "user": {"id": "6f1c2a4e-5d3b-4c1a-9f0e-2b7a8c9d0e1f", "email": "ayesha@example.test", "display_name": "Ayesha Rahman", "status": "active", "created_at": "2026-12-05T10:15:30.120000Z"},
  "workspaces": [
    {"id": "0b9d6c1e-8a7f-4e2d-b3c4-5a6f7e8d9c0b", "name": "Ayesha's Workspace", "owner_user_id": "6f1c2a4e-5d3b-4c1a-9f0e-2b7a8c9d0e1f", "role": "owner", "member_count": 1, "created_at": "2026-12-05T10:15:30.120000Z"}
  ],
  "default_workspace_id": "0b9d6c1e-8a7f-4e2d-b3c4-5a6f7e8d9c0b"
}
```
Errors: `409 EMAIL_TAKEN`, `422 VALIDATION_ERROR`.

#### POST /auth/login
Request `{"email": "demo@queryflow.test", "password": "demo-password-123"}`.
Response `200` `AuthResponse`. Errors: `401 INVALID_CREDENTIALS` (same message for
unknown email and wrong password), `403 INSUFFICIENT_ROLE` is never used here;
a disabled user gets `401 INVALID_CREDENTIALS`.

#### GET /auth/me
Response `200` `MeResponse`: `{"user": User, "workspaces": Workspace[], "default_workspace_id": "..."}`.

JWT: HS256 signed with `APP_SECRET_KEY`; claims `sub` (user id), `email`, `iat`,
`exp` (`JWT_ACCESS_TTL_MIN`, default 720). No refresh token; the client logs in
again on `401`.

### 3.3 Workspaces

#### GET /workspaces
Workspaces the caller belongs to. `{"items": Workspace[]}` (each has the caller's `role`).

#### POST /workspaces
Request `{"name": "Research Lab"}` (1..80 chars). Creates the workspace (caller
`owner`) plus the "University (demo)" connection. Response `201` `Workspace`.

#### GET /workspaces/{workspace_id}
Response `Workspace`. Errors: `404 NOT_FOUND`.

#### GET /workspaces/{workspace_id}/members
```json
{"items": [
  {"user_id": "…", "email": "demo@queryflow.test", "display_name": "Demo Owner", "role": "owner", "joined_at": "2026-12-05T09:00:00Z"},
  {"user_id": "…", "email": "viewer@queryflow.test", "display_name": "Demo Viewer", "role": "viewer", "joined_at": "2026-12-05T09:00:00Z"}
]}
```

#### POST /workspaces/{workspace_id}/members  (admin+)
Request `{"email": "ayesha@example.test", "role": "editor"}`; `role` in
`viewer|editor|admin` (`owner` is never assignable). The user must already have
an account. Response `201` `WorkspaceMember`.
Errors: `404 USER_NOT_FOUND`, `409 ALREADY_MEMBER`, `403 INSUFFICIENT_ROLE`.

#### PATCH /workspaces/{workspace_id}/members/{user_id}  (admin+)
Request `{"role": "admin"}`. Response `WorkspaceMember`.
Errors: `409 INVALID_STATE` when targeting the workspace owner or the caller
themself; `404 NOT_FOUND`.

#### DELETE /workspaces/{workspace_id}/members/{user_id}  (admin+)
Response `204`. Same restrictions as PATCH (owner cannot be removed; a caller
cannot remove themself).

All membership changes write audit events (`member.added`, `member.role_changed`,
`member.removed`).

### 3.4 Connections and schema

A connection is a profile over a **preconfigured server-side target**. No route
accepts or returns a host, port, username, password or URL.

#### GET /connections/targets
```json
{"items": [{"target_key": "university", "display_name": "University (demo)", "dialect": "postgres", "database_name": "university", "description": "Seeded university sample database (students, courses, enrollments, departments)."}]}
```

#### GET /connections?workspace_id={id}
`{"items": Connection[]}`. `workspace_id` is required.
```json
{"items": [{
  "id": "3d2f8f0a-1b6c-4f6e-9a55-0d6b1f3c7e21", "workspace_id": "0b9d6c1e-8a7f-4e2d-b3c4-5a6f7e8d9c0b",
  "display_name": "University (demo)", "dialect": "postgres", "target_key": "university", "database_name": "university",
  "status": "healthy", "read_only_default": true,
  "last_checked_at": "2026-12-05T10:15:30Z", "last_schema_sync_at": "2026-12-05T10:15:31Z", "schema_version": 1,
  "created_by": "…", "created_at": "2026-12-05T09:00:00Z"
}]}
```

#### POST /connections/test  (member)
Request `{"workspace_id": "…", "target_key": "university"}`. Opens each role
server-side and reports. Response `200` (`ConnectionTestResult`), also when a
role fails (`ok: false`):
```json
{
  "ok": true, "target_key": "university", "database_name": "university",
  "server_version": "PostgreSQL 16.4", "latency_ms": 6,
  "roles": {
    "reader": {"ok": true, "read_only": true, "message": null},
    "writer": {"ok": true, "read_only": false, "message": null},
    "owner":  {"ok": true, "read_only": false, "message": null}
  },
  "message": "Connection healthy. Reads use a read-only role."
}
```
Errors: `403 ARBITRARY_HOST_NOT_ALLOWED` (unknown `target_key`),
`422 VALIDATION_ERROR` (any extra field such as `host` or `url`). Audited
(`connection.tested`).

#### POST /connections  (admin+)
Request `{"workspace_id": "…", "target_key": "university", "display_name": "University (analytics)"}`.
Response `201` `Connection`; captures schema snapshot version 1 for it.
Errors: `403 ARBITRARY_HOST_NOT_ALLOWED`, `409 CONFLICT` (display name already
used in the workspace).

#### PATCH /connections/{connection_id}  (admin+)
Request `{"display_name": "…"}` -> `Connection`.

#### DELETE /connections/{connection_id}  (admin+)
`204`. Runs/drafts keep their rows; `connection_id` on them is set NULL.

#### GET /connections/{connection_id}/health
Live check with the reader role; updates `status` and `last_checked_at`.
```json
{"connection_id": "…", "status": "healthy", "latency_ms": 4, "server_version": "PostgreSQL 16.4", "reader_read_only": true, "checked_at": "2026-12-05T10:15:30Z", "message": null}
```
Unreachable -> still `200` with `status: "unreachable"` and a safe `message`.

#### GET /connections/{connection_id}/schema
Returns the latest stored snapshot (captures one if none exists). `SchemaSnapshot`:
```json
{
  "id": "9a1e…", "connection_id": "3d2f…", "version": 1,
  "hash": "sha256:5f2c1d…", "captured_at": "2026-12-05T10:15:31Z", "dialect": "postgres",
  "table_count": 4, "column_count": 19,
  "schemas": [
    {"name": "public", "tables": [
      {
        "schema": "public", "name": "students", "qualified_name": "public.students", "kind": "table",
        "comment": null, "row_estimate": 42,
        "columns": [
          {"name": "student_id", "type": "integer", "nullable": false, "default": null, "is_primary_key": true, "is_foreign_key": false, "is_unique": true, "is_identity": true, "ordinal": 1, "comment": null},
          {"name": "student_name", "type": "character varying(120)", "nullable": false, "default": null, "is_primary_key": false, "is_foreign_key": false, "is_unique": false, "is_identity": false, "ordinal": 2, "comment": null},
          {"name": "email", "type": "character varying(160)", "nullable": true, "default": null, "is_primary_key": false, "is_foreign_key": false, "is_unique": true, "is_identity": false, "ordinal": 3, "comment": null},
          {"name": "department_id", "type": "integer", "nullable": true, "default": null, "is_primary_key": false, "is_foreign_key": true, "is_unique": false, "is_identity": false, "ordinal": 4, "comment": null},
          {"name": "cgpa", "type": "numeric(3,2)", "nullable": true, "default": null, "is_primary_key": false, "is_foreign_key": false, "is_unique": false, "is_identity": false, "ordinal": 5, "comment": null},
          {"name": "created_at", "type": "timestamp with time zone", "nullable": false, "default": "now()", "is_primary_key": false, "is_foreign_key": false, "is_unique": false, "is_identity": false, "ordinal": 6, "comment": null}
        ],
        "primary_key": ["student_id"],
        "foreign_keys": [{"name": "students_department_id_fkey", "columns": ["department_id"], "ref_schema": "public", "ref_table": "departments", "ref_columns": ["department_id"], "on_update": "NO ACTION", "on_delete": "NO ACTION"}],
        "unique_constraints": [{"name": "students_email_key", "columns": ["email"]}],
        "check_constraints": [{"name": "students_cgpa_check", "definition": "CHECK (cgpa >= 0 AND cgpa <= 4.00)"}],
        "indexes": [
          {"name": "students_pkey", "columns": ["student_id"], "unique": true, "primary": true, "definition": "CREATE UNIQUE INDEX students_pkey ON public.students USING btree (student_id)"},
          {"name": "idx_students_department_cgpa", "columns": ["department_id", "cgpa"], "unique": false, "primary": false, "definition": "CREATE INDEX idx_students_department_cgpa ON public.students USING btree (department_id, cgpa DESC)"}
        ]
      }
    ]},
    {"name": "sandbox", "tables": []}
  ]
}
```
`type` is `format_type()` output. `row_estimate` comes from `pg_class.reltuples`
(falls back to an exact `count(*)` for tables under 10 000 rows or when the
estimate is negative). Both `public` and `sandbox` always appear, in that order.
Tables and columns are ordered by name and ordinal respectively. `hash` is a
SHA-256 over the canonical JSON of `schemas` with `row_estimate` excluded, so row
churn does not create new versions.

#### POST /connections/{connection_id}/schema/refresh  (member)
Re-introspects with the owner role. If the hash changed a new version is stored.
Response `SchemaRefreshResult`:
```json
{"changed": false, "previous_version": 1, "snapshot": { "...": "SchemaSnapshot" }}
```
Audited (`schema.refreshed`). Errors: `503 CONNECTION_UNAVAILABLE`.

### 3.5 Settings

#### GET /settings
Never returns secrets, URLs or key fragments.
```json
{
  "app_env": "local", "version": "0.1.0",
  "limits": {"sql_statement_timeout_ms": 5000, "sql_lock_timeout_ms": 2000, "sql_max_rows": 200, "sql_max_result_bytes": 2000000, "sql_max_query_chars": 20000,
             "upload_max_mb": 10, "upload_max_pixels": 40000000, "upload_allowed_types": ["image/png", "image/jpeg", "image/webp", "image/gif"],
             "table_page_size_max": 200, "export_max_rows": 5000, "import_max_rows": 5000, "import_max_mb": 5, "ai_rate_limit_per_min": 30},
  "model": {"provider": "gemini", "text_model": "gemini-flash-latest", "vision_model": "gemini-flash-latest", "fallback_model": "gemini-flash-lite-latest", "configured": true, "prompt_version": "sql-draft/v2"},
  "retention": {"store_sql_text": true, "store_prompts": true, "store_result_rows": false, "upload_retention_days": 30},
  "security": {"read_only_default": true, "mutation_approval_required": true, "ddl_target_schema": "sandbox", "allowed_schemas": ["public", "sandbox"], "arbitrary_hosts_allowed": false, "supported_dialects": ["postgres"]}
}
```

### 3.6 SQL: validate, execute, explain, format

`PolicyResult` (returned by validate and embedded elsewhere):
```json
{
  "status": "allowed",
  "statement_type": "select",
  "risk": "low",
  "requires_approval": false,
  "tables_used": ["public.students", "public.departments"],
  "columns_used": ["public.students.student_name", "public.students.cgpa", "public.students.department_id", "public.departments.department_id", "public.departments.department_name"],
  "normalized_sql": "SELECT s.student_name, s.cgpa FROM students AS s JOIN departments AS d ON d.department_id = s.department_id WHERE d.department_name = 'CSE' ORDER BY s.cgpa DESC LIMIT 10",
  "query_hash": "sha256:1c7b…",
  "has_where": true,
  "checks": [
    {"name": "size_limit", "passed": true, "message": "Query length is within the limit."},
    {"name": "parse", "passed": true, "message": "Parsed as PostgreSQL."},
    {"name": "single_statement", "passed": true, "message": "Exactly one statement."},
    {"name": "statement_type", "passed": true, "message": "SELECT is allowed."},
    {"name": "dangerous_constructs", "passed": true, "message": "No blocked functions or clauses."},
    {"name": "system_catalogs", "passed": true, "message": "No system catalog access."},
    {"name": "schema_grounding", "passed": true, "message": "All 2 tables and 5 columns exist in schema version 1."},
    {"name": "role_permission", "passed": true, "message": "Your role may run read queries."}
  ],
  "violations": [],
  "warnings": [],
  "schema_version": 1
}
```
- `status`: `allowed` | `requires_approval` | `denied`.
- `statement_type`: `select` | `explain` | `insert` | `update` | `delete` | `create` | `alter` | `drop` | `truncate` | `grant` | `revoke` | `copy` | `call` | `do` | `set` | `other` | `unknown` (unparseable).
- `risk`: `low` (select/explain) | `medium` (insert; update/delete with WHERE) | `high` (DDL, anything denied for a destructive class).
- Check names are fixed, in this order: `size_limit`, `parse`, `single_statement`,
  `statement_type`, `dangerous_constructs`, `system_catalogs`, `schema_grounding`,
  `role_permission`. Checks after the first failed structural check (`size_limit`,
  `parse`, `single_statement`) are omitted.
- `violations[]`: `{"code": "...", "message": "...", "detail": {…}}`. Codes:
  `QUERY_TOO_LARGE`, `PARSE_ERROR` (detail `line`, `column`), `EMPTY_STATEMENT`,
  `MULTIPLE_STATEMENTS`, `STATEMENT_NOT_ALLOWED` (detail `statement_type`),
  `EXPLAIN_TARGET_NOT_SELECT`, `MISSING_WHERE`, `DANGEROUS_FUNCTION` (detail
  `function`; also raised, with detail `construct: "type_cast"`, for casts to the
  `reg*` pseudo-types such as `regclass`, and for `generate_series` / `repeat`
  calls whose literal arguments would produce more than 1,000,000 rows or
  characters), `SELECT_INTO_NOT_ALLOWED`, `LOCKING_CLAUSE_NOT_ALLOWED`,
  `SYSTEM_CATALOG_ACCESS` (detail `object`), `SCHEMA_NOT_ALLOWED`,
  `UNKNOWN_TABLE` (detail `table`, `suggestions[]`), `UNKNOWN_COLUMN` (detail
  `column`, `table`, `suggestions[]`), `AMBIGUOUS_COLUMN`, `ROLE_FORBIDDEN`
  (detail `required`), `MUTATION_NOT_ALLOWED_IN_READ_ONLY`,
  `DDL_OUTSIDE_SANDBOX`, `DDL_NOT_ALLOWED_HERE`.
- `warnings[]` are strings (for example `"No LIMIT clause; results are capped at 200 rows."`, `"SELECT * returns every column."`).

Policy matrix as enforced by `validate_sql` (plan 7.2):

| Statement | `mode="read_only"` | `mode="read_write"` | `mode="ddl_sandbox"` (internal) |
|-----------|--------------------|---------------------|---------------------------------|
| SELECT (incl. CTEs, set ops, subqueries) | allowed | allowed | denied |
| EXPLAIN [ANALYZE] of a SELECT | allowed (only via `/sql/explain`; `/sql/execute` denies it with `STATEMENT_NOT_ALLOWED`) | same | denied |
| EXPLAIN of anything else | denied `EXPLAIN_TARGET_NOT_SELECT` | denied | denied |
| INSERT | denied `MUTATION_NOT_ALLOWED_IN_READ_ONLY` | `requires_approval` (editor+; viewer denied `ROLE_FORBIDDEN`) | denied |
| UPDATE / DELETE with WHERE | as INSERT | `requires_approval` | denied |
| UPDATE / DELETE without WHERE | denied `MISSING_WHERE` | denied `MISSING_WHERE` | denied |
| CREATE TABLE / ALTER TABLE ADD CONSTRAINT / CREATE INDEX in `sandbox` | denied `DDL_NOT_ALLOWED_HERE` | denied `DDL_NOT_ALLOWED_HERE` | allowed |
| CREATE/ALTER elsewhere, CREATE of non-table objects | denied | denied | denied `DDL_OUTSIDE_SANDBOX` |
| DROP, TRUNCATE, GRANT, REVOKE, COPY, CALL, DO, SET/RESET, SHOW, LISTEN/NOTIFY, VACUUM, CREATE EXTENSION, transaction control, anything unparsed (`exp.Command`) | denied `STATEMENT_NOT_ALLOWED` | denied | denied |
| More than one statement | denied `MULTIPLE_STATEMENTS` | denied | denied (`validate_ddl` validates statements one by one) |

Always denied inside any statement: data-modifying CTEs, `SELECT ... INTO`,
`FOR UPDATE/SHARE`, functions in the deny-list (`pg_sleep*`, `pg_read_file`,
`pg_read_binary_file`, `pg_ls_dir`, `pg_stat_file`, `lo_*`, `dblink*`,
`pg_terminate_backend`, `pg_cancel_backend`, `pg_reload_conf`, `set_config`,
`current_setting`, `pg_advisory*`, `query_to_xml*`, `table_to_xml*`,
`database_to_xml*`, `pg_notify`, `nextval`, `setval`, `pg_export_snapshot`,
`pg_logical_*`, `pg_create_*`, `pg_drop_*`, `pg_switch_wal`, `pg_stat_reset*`,
`pg_rotate_logfile`, `pg_file_*`, and any other function whose name starts with
`pg_` or `lo_` unless explicitly allow-listed by be-sql, for example
`pg_typeof`), any table in `pg_catalog`, `information_schema` or named `pg_*`,
any schema other than `public`/`sandbox`. Unqualified tables resolve to `public`
first, then `sandbox`. Every table and every column reference (including those
under aliases, CTEs and subqueries) must resolve against the snapshot; CTE names
and select aliases are valid references within their scope.

#### POST /sql/validate  (member)
Request (`ValidateRequest`): `{"connection_id": "…", "sql": "SELECT …", "mode": "read_write"}`.
`mode` optional, default `read_write` (so the editor can show "requires
approval" for DML). Response `200` `PolicyResult` for every outcome including
`denied` and parse errors (`statement_type: "unknown"`, violation `PARSE_ERROR`).
Text that is not a statement at all (for example `hello world` or `1 + 1`) is a
`PARSE_ERROR` too, with `line`, `column` and `near` of its first token, rather
than `STATEMENT_NOT_ALLOWED`.
No side effects (no run, no audit). Errors: `404 NOT_FOUND` (connection),
`422 VALIDATION_ERROR` (empty body fields).

Denied example (`DROP TABLE students`):
```json
{"status": "denied", "statement_type": "drop", "risk": "high", "requires_approval": false,
 "tables_used": ["public.students"], "columns_used": [], "normalized_sql": "DROP TABLE students", "query_hash": "sha256:77aa…", "has_where": false,
 "checks": [
   {"name": "size_limit", "passed": true, "message": "Query length is within the limit."},
   {"name": "parse", "passed": true, "message": "Parsed as PostgreSQL."},
   {"name": "single_statement", "passed": true, "message": "Exactly one statement."},
   {"name": "statement_type", "passed": false, "message": "DROP statements are not allowed in QueryFlow."}
 ],
 "violations": [{"code": "STATEMENT_NOT_ALLOWED", "message": "DROP statements are not allowed in QueryFlow.", "detail": {"statement_type": "drop"}}],
 "warnings": [], "schema_version": 1}
```

#### POST /sql/execute  (member)
Executes one SELECT with the reader role inside a read-only transaction.
Request (`ExecuteRequest`):
```json
{"connection_id": "…", "sql": "SELECT student_name, cgpa FROM students ORDER BY cgpa DESC LIMIT 5", "source": "studio", "draft_id": null, "max_rows": null}
```
`source`: `studio` | `ask` | `builder` | `history_replay` | `saved_query` |
`image` (default `studio`). `max_rows` may lower, never raise, `SQL_MAX_ROWS`.
The server re-validates with `mode="read_only"`; the user's SQL text is executed
unmodified and the row cap is enforced by fetching `max_rows + 1` rows.

Response `200` (`ExecuteResult`):
```json
{
  "run_id": "c0f1…", "status": "succeeded", "statement_type": "select",
  "columns": [{"name": "student_name", "type": "varchar"}, {"name": "cgpa", "type": "numeric"}],
  "rows": [["Rahim Ahmed", 3.92], ["Nadia Islam", 3.88], ["Karim Hasan", 3.85], ["Samira Akter", 3.76], ["Arif Hossain", 3.61]],
  "row_count": 5, "truncated": false, "truncation_reason": null,
  "duration_ms": 12, "executed_at": "2026-12-05T10:16:02Z",
  "limits": {"max_rows": 200, "max_bytes": 2000000, "statement_timeout_ms": 5000},
  "policy": {"...": "PolicyResult"}
}
```
`truncation_reason`: `row_limit` | `byte_limit` | `null`. `row_count` is the
number of rows returned.

Errors (each records a `query_runs` row and an audit event; `details.run_id` set):
`403 POLICY_DENIED` (`details.policy`), `409 APPROVAL_REQUIRED` (DML submitted;
`details.policy` validated with `read_write` so the UI can start the approval
flow), `408 QUERY_TIMEOUT`, `400 SQL_EXECUTION_ERROR`, `403 DB_PERMISSION_DENIED`,
`503 CONNECTION_UNAVAILABLE`, `413 PAYLOAD_TOO_LARGE`.

#### POST /sql/explain  (member)
Request `{"connection_id": "…", "sql": "SELECT …", "analyze": false}`. `sql` is
the SELECT itself (a leading `EXPLAIN` is accepted and stripped). The server runs
`EXPLAIN (FORMAT JSON[, ANALYZE, BUFFERS])` with the reader role in a read-only
transaction with timeouts. `analyze: true` executes the SELECT.
Response `200` (`ExplainResult`):
```json
{
  "run_id": "d9a2…",
  "plan": [{"Plan": {"Node Type": "Limit", "Total Cost": 2.1, "Plans": [{"Node Type": "Sort", "Plans": [{"Node Type": "Seq Scan", "Relation Name": "students"}]}]}}],
  "plan_text": "Limit  (cost=2.01..2.02 rows=5 width=20)\n  ->  Sort …\n        ->  Seq Scan on students …",
  "summary": {"startup_cost": 2.01, "total_cost": 2.02, "plan_rows": 5, "node_types": ["Limit", "Sort", "Seq Scan"], "relations": ["students"], "analyzed": false, "execution_time_ms": null, "planning_time_ms": null},
  "hints": [
    {"severity": "info", "title": "Sequential scan on students", "detail": "The planner reads the whole table (about 42 rows). For a table this small that is normally the cheapest plan; an index would only help if the table grows substantially.", "evidence": "Seq Scan on students, plan rows 42"}
  ],
  "policy": {"...": "PolicyResult"}, "duration_ms": 7
}
```
Hints are rule-based from the plan and snapshot (seq scan with a filter on a
large table, sort without a supporting index, missing join index on an FK column,
`SELECT *`, no LIMIT, row-estimate mismatch when analyzed). They are worded as
observations with evidence, never as guarantees. An empty list is valid.
Errors: as `/sql/execute` (non-SELECT -> `403 POLICY_DENIED` with
`EXPLAIN_TARGET_NOT_SELECT`).

#### POST /sql/format  (authenticated)
Request `{"sql": "select * from students where cgpa>3.5", "dialect": "postgres"}`.
Response `{"sql": "SELECT\n  *\nFROM students\nWHERE\n  cgpa > 3.5"}` (SQLGlot
pretty print; comments preserved where SQLGlot can). Errors: `400 SQL_PARSE_ERROR`.
Formatting never implies the statement is allowed.

### 3.7 Tables (visual data browser)

`{table}` is the qualified name (`public.students`); a bare name resolves to
`public`. Identifiers are checked against the snapshot allow-list and quoted;
filter values are bound parameters; the reader role and read limits apply.

#### GET /tables/{table}/rows
Query: `connection_id` (required), `page` (default 1), `page_size` (default 50,
max `TABLE_PAGE_SIZE_MAX`), `sort` (column name), `dir` (`asc` | `desc`, default
`asc`), `filters` (URL-encoded JSON array of `TableFilter`), `search` (optional
text; ILIKE across text-like columns).

`TableFilter`: `{"column": "cgpa", "op": "gte", "value": 3.5}`. Operators: `eq`,
`neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `starts_with`, `ends_with` (text
match, case-insensitive), `in` (value is an array, max 100), `is_null`,
`is_not_null` (no value). Filters are ANDed. Max 20 filters. Values are cast
server-side to the column's type; a value that cannot be cast -> `400 INVALID_FILTER`.
Default sort is the primary key ascending when no `sort` is given.

Response `200` (`TableRowsResponse`):
```json
{
  "table": "public.students",
  "columns": [{"name": "student_id", "type": "integer", "nullable": false, "is_primary_key": true}, {"name": "student_name", "type": "character varying(120)", "nullable": false, "is_primary_key": false}],
  "primary_key": ["student_id"],
  "rows": [[1, "Rahim Ahmed", "rahim@example.test", 1, 3.92, "2026-12-05T09:00:00+00:00"]],
  "page": 1, "page_size": 50, "total_rows": 12, "has_more": false,
  "sort": "cgpa", "dir": "desc",
  "filters": [{"column": "department_id", "op": "eq", "value": 1}],
  "sql_preview": "SELECT student_id, student_name, email, department_id, cgpa, created_at FROM public.students WHERE department_id = 1 ORDER BY cgpa DESC LIMIT 50 OFFSET 0",
  "duration_ms": 5
}
```
`columns` here uses snapshot type strings and lists every column of the table in
ordinal order. `total_rows` is an exact filtered count. `sql_preview` is for
transparency only (values inlined for display); the executed statement uses bound
parameters. Audited (`table.browsed`), no `query_runs` row.
Errors: `404 TABLE_NOT_FOUND`, `400 UNKNOWN_COLUMN`, `400 INVALID_FILTER`,
`408 QUERY_TIMEOUT`.

#### GET /tables/{table}/meta?connection_id=…
```json
{
  "table": { "...": "SchemaTable (from the snapshot)" },
  "row_count": 42,
  "referenced_by": [{"schema": "public", "table": "enrollments", "columns": ["student_id"], "ref_columns": ["student_id"], "constraint": "enrollments_student_id_fkey"}],
  "permissions": {"can_browse": true, "can_request_mutation": true, "can_approve": true},
  "editable": true,
  "editable_reason": null,
  "column_rules": [{"column": "student_id", "editable": false, "reason": "Primary key columns cannot be edited."}, {"column": "email", "editable": true, "reason": null}]
}
```
`editable` is false when the table has no primary key (`editable_reason` says
so). Primary-key and identity columns are never editable in guided updates.

#### GET /tables/{table}/export?connection_id=…&sort=&dir=&filters=&search=
Same filtering as `/rows`. Response `200`, `Content-Type: text/csv; charset=utf-8`,
`Content-Disposition: attachment; filename="public.students.csv"`, at most
`EXPORT_MAX_ROWS` rows; header `X-QueryFlow-Truncated: true|false`. Audited
(`table.exported`). The client downloads it with `api.blob` (auth header needed).

### 3.8 Query builder

#### POST /query-builder/sql  (member)
Builds a SELECT server-side with SQLGlot from allow-listed identifiers.
Request (`QueryBuilderRequest`):
```json
{
  "connection_id": "…",
  "base_table": "public.students",
  "distinct": false,
  "columns": [
    {"table": "public.departments", "column": "department_name", "aggregate": null, "alias": null},
    {"table": "public.students", "column": "student_id", "aggregate": "count", "alias": "student_count"},
    {"table": "public.students", "column": "cgpa", "aggregate": "avg", "alias": "avg_cgpa"}
  ],
  "joins": [{"type": "inner", "table": "public.departments", "on": [{"left": {"table": "public.students", "column": "department_id"}, "right": {"table": "public.departments", "column": "department_id"}}]}],
  "filters": [{"table": "public.students", "column": "cgpa", "op": "gte", "value": 3.0}],
  "group_by": [{"table": "public.departments", "column": "department_name"}],
  "order_by": [{"alias": "avg_cgpa", "dir": "desc"}],
  "limit": 100
}
```
- `columns` empty -> `SELECT *` of the base table (only when there are no joins;
  with joins an empty list -> `400 BAD_REQUEST`).
- `aggregate`: `count` | `count_distinct` | `sum` | `avg` | `min` | `max` | `null`.
  When any aggregate is present, every non-aggregated selected column is added to
  GROUP BY automatically (response `warnings` mentions it).
- `joins[].type`: `inner` | `left`. Each joined table must appear once; every
  `table` used anywhere must be the base table or a joined table.
- `filters[].op`: same operators as `TableFilter`. Values are rendered as escaped
  SQL literals (the output is editable SQL text and is validated again on execute).
- `order_by[]`: `{"table","column","dir"}` or `{"alias","dir"}`.
- `limit`: 1..`SQL_MAX_ROWS`, default 100.

Response `200` (`QueryBuilderResponse`):
```json
{
  "sql": "SELECT\n  d.department_name,\n  COUNT(s.student_id) AS student_count,\n  AVG(s.cgpa) AS avg_cgpa\nFROM public.students AS s\nJOIN public.departments AS d\n  ON s.department_id = d.department_id\nWHERE\n  s.cgpa >= 3.0\nGROUP BY\n  d.department_name\nORDER BY\n  avg_cgpa DESC\nLIMIT 100",
  "policy": {"...": "PolicyResult (always validated; status allowed)"},
  "tables_used": ["public.students", "public.departments"],
  "warnings": []
}
```
Errors: `404 TABLE_NOT_FOUND`, `400 UNKNOWN_COLUMN`, `400 INVALID_FILTER`,
`400 BAD_REQUEST` (join references an unjoined table, alias invalid, duplicate table).

### 3.9 Mutations and approvals

Nothing in this section writes to the target until an admin/owner approves.

#### POST /mutations/preview  (editor+)
Request (`MutationRequest`) - one of four kinds:
```json
{"connection_id": "…", "kind": "row_update", "table": "public.students", "primary_key": {"student_id": 3}, "changes": {"email": "samira.akter@example.test"}}
{"connection_id": "…", "kind": "row_insert", "table": "public.courses", "values": {"course_code": "CSE305", "course_name": "Operating Systems", "credits": 3.0}}
{"connection_id": "…", "kind": "row_delete", "table": "public.enrollments", "primary_key": {"enrollment_id": 17}}
{"connection_id": "…", "kind": "sql", "sql": "UPDATE students SET cgpa = 3.80 WHERE student_id = 3"}
```
Rules: `row_update`/`row_delete` require a table with a primary key and the full
key in `primary_key`; `changes`/`values` keys must be existing columns;
primary-key and identity columns cannot be in `changes`; `row_insert` may omit
identity/default/nullable columns. `kind: "sql"` accepts exactly one INSERT,
UPDATE or DELETE that `validate_sql(mode="read_write")` returns as
`requires_approval`. Values are cast to column types server-side.

Response `200` (`MutationPreview`):
```json
{
  "kind": "row_update", "statement_type": "update", "target_table": "public.students",
  "sql": "UPDATE public.students SET email = 'samira.akter@example.test' WHERE student_id = 3",
  "parameterized_sql": "UPDATE public.students SET email = :v_email WHERE student_id = :pk_student_id",
  "parameters": [{"name": "v_email", "value": "samira.akter@example.test", "type": "character varying(160)"}, {"name": "pk_student_id", "value": 3, "type": "integer"}],
  "affected_rows_estimate": 1, "estimate_method": "exact_count",
  "risk": "low", "risk_reasons": ["Updates exactly one row identified by its primary key."],
  "requires_typed_confirmation": false, "confirmation_phrase": null,
  "before_rows": {"columns": [{"name": "student_id", "type": "int4"}, {"name": "student_name", "type": "varchar"}, {"name": "email", "type": "varchar"}], "rows": [[3, "Samira Akter", "samira@example.test"]], "truncated": false},
  "changes": [{"column": "email", "before": "samira@example.test", "after": "samira.akter@example.test"}],
  "policy": {"...": "PolicyResult (status requires_approval)"},
  "warnings": [],
  "mutation_hash": "sha256:ab41…", "schema_version": 1
}
```
- `sql` is a display rendering; `parameterized_sql` + `parameters` is what will
  run. For `kind: "sql"` both are the validated statement and `parameters` is `[]`.
- `affected_rows_estimate`: exact `count(*)` of the target rows using the reader
  role (UPDATE/DELETE: same table and WHERE; INSERT ... VALUES: number of value
  rows; INSERT ... SELECT: count of the SELECT). `estimate_method`:
  `exact_count` | `values_count` | `unavailable` (then the estimate is `null`).
- `before_rows`: up to 20 current target rows (empty for inserts). `changes` is
  present for `row_update` only.
- Risk: `low` = insert, or single-row update by full primary key; `medium` =
  single-row delete, or update affecting 2..25 rows; `high` = more than 25 rows,
  a delete affecting more than one row, or an unavailable estimate. `high` sets
  `requires_typed_confirmation: true` and `confirmation_phrase` =
  `"<statement_type> <n> rows in <table>"` (for example
  `"delete 12 rows in public.enrollments"`; `n` is `?` when unavailable).
- `mutation_hash` = SHA-256 of parameterized SQL + canonical parameters + schema version.
- Zero target rows for update/delete is not an error: estimate 0, a warning
  `"No rows currently match."`.

Errors: `403 INSUFFICIENT_ROLE` (viewer), `403 POLICY_DENIED` (`details.policy`;
for example UPDATE without WHERE, DDL, SELECT submitted as mutation),
`404 TABLE_NOT_FOUND`, `400 UNKNOWN_COLUMN`, `400 INVALID_FILTER` (value cannot be
cast), `400 BAD_REQUEST` (no primary key, key column in changes, empty changes).
Audited (`mutation.previewed`).

#### POST /approvals  (editor+)
Request (`ApprovalCreateRequest`):
```json
{"workspace_id": "…", "connection_id": "…", "purpose": "Student asked us to correct her email address.",
 "mutation": {"kind": "row_update", "table": "public.students", "primary_key": {"student_id": 3}, "changes": {"email": "samira.akter@example.test"}},
 "mutation_hash": "sha256:ab41…", "draft_id": null}
```
`mutation` is a `MutationRequest` without `connection_id`. `purpose` 3..500
chars. The server rebuilds the preview; if its hash differs from `mutation_hash`
-> `409 STALE_PREVIEW`. Response `201` `Approval` (status `pending`; shape below).
Audited (`approval.requested`).

#### GET /approvals?workspace_id=…&status=…&page=&page_size=
`status` optional: `pending` | `executed` | `failed` | `rejected` | `cancelled` |
`unknown`. All members see all approvals of the workspace. Newest first.
Response: paginated `ApprovalSummary` (an `Approval` without `preview` and `parameters`).

#### GET /approvals/{approval_id}
Response `Approval`:
```json
{
  "id": "e77c…", "workspace_id": "…", "connection_id": "…", "kind": "mutation",
  "status": "pending", "statement_type": "update", "target_table": "public.students",
  "sql": "UPDATE public.students SET email = 'samira.akter@example.test' WHERE student_id = 3",
  "parameterized_sql": "UPDATE public.students SET email = :v_email WHERE student_id = :pk_student_id",
  "parameters": [{"name": "v_email", "value": "samira.akter@example.test", "type": "character varying(160)"}, {"name": "pk_student_id", "value": 3, "type": "integer"}],
  "purpose": "Student asked us to correct her email address.",
  "risk": "low", "risk_reasons": ["Updates exactly one row identified by its primary key."],
  "affected_rows_estimate": 1,
  "requires_typed_confirmation": false, "confirmation_phrase": null,
  "requested_by": {"id": "…", "email": "demo@queryflow.test", "display_name": "Demo Owner"},
  "reviewer": null, "decision": null, "decision_reason": null, "decided_at": null,
  "executed_at": null, "affected_rows": null, "run_id": null, "error_message": null, "rolled_back": null,
  "schema_version": 1, "draft_id": null,
  "created_at": "2026-12-05T10:20:00Z",
  "preview": {"...": "MutationPreview recomputed now (pending approvals only; null otherwise or when it can no longer be built)"},
  "preview_error": null
}
```
For a pending approval, `affected_rows_estimate`, `risk`, `confirmation_phrase`
reflect the live recomputed preview.

#### POST /approvals/{approval_id}/approve  (admin+)
Request (`ApprovalDecisionRequest`):
`{"reason": "Verified with registrar.", "confirmation_text": null, "expected_affected_rows": 1}`.
`reason` optional (max 500). `confirmation_text` must equal the current
`confirmation_phrase` (trimmed, case-insensitive) when
`requires_typed_confirmation`. `expected_affected_rows` is optional. Every
approved UPDATE and DELETE runs under a row-count guard: the caller's value when
given, otherwise the exact count from the preview recomputed at approval time.
When the statement's actual row count differs, the transaction is rolled back
with `409 AFFECTED_ROWS_CHANGED`. Statements whose row selection depends on a
volatile function (`random()`, `clock_timestamp()`, `gen_random_uuid()`, ...) or
on `TABLESAMPLE` cannot be counted reliably; their preview carries a warning,
`risk` is `high` and the typed confirmation is required.
A requester who is admin/owner may approve their own request (single-user
workspaces); the audit event records `self_approved: true`.

Execution: rebuild + re-validate against the current snapshot -> writer role ->
`BEGIN` -> statement with bound parameters -> row-count guard -> `COMMIT`.

Response `200` (`ApprovalExecutionResponse`):
```json
{"approval": {"...": "Approval (status executed)"},
 "execution": {"status": "succeeded", "run_id": "f1b0…", "affected_rows": 1, "duration_ms": 9, "rolled_back": false, "outcome_known": true, "error": null}}
```
Database failure after approval is also `200`, truthfully reported:
```json
{"approval": {"...": "Approval (status failed)"},
 "execution": {"status": "failed", "run_id": "f1b1…", "affected_rows": 0, "duration_ms": 6, "rolled_back": true, "outcome_known": true,
               "error": {"code": "SQL_EXECUTION_ERROR", "message": "duplicate key value violates unique constraint \"students_email_key\"", "pg_code": "23505"}}}
```
`rolled_back` is `true` only when the driver confirmed the rollback; if the
connection was lost mid-transaction: `status: "unknown"`, `rolled_back: null`,
`outcome_known: false`, approval status `unknown`, and the server never retries.
Errors (nothing executed): `403 INSUFFICIENT_ROLE`, `409 INVALID_STATE` (not
pending), `400 CONFIRMATION_MISMATCH`, `409 SCHEMA_CHANGED`,
`409 AFFECTED_ROWS_CHANGED` (executed then rolled back; approval stays `pending`).
Audited: `approval.approved`, then `mutation.executed` | `mutation.failed` | `mutation.unknown`.

#### POST /approvals/{approval_id}/reject  (admin+)
Request `{"reason": "Email domain looks wrong; please re-check."}` (`reason`
required, 3..500). Response `Approval` (status `rejected`). Errors:
`409 INVALID_STATE`. Audited (`approval.rejected`).

#### POST /approvals/{approval_id}/cancel  (requester or admin+)
Request `{}`. Response `Approval` (status `cancelled`). Audited (`approval.cancelled`).

### 3.10 History and audit

#### GET /history
Query: `workspace_id` (required), `status`, `run_type`, `source`, `search`
(matches SQL text, prompt, table names; case-insensitive), `actor` (`me` default
| `all`; `all` requires admin+ else `403 INSUFFICIENT_ROLE`), `from`, `to`
(ISO timestamps), `page`, `page_size`. Newest first. Paginated `RunSummary`:
```json
{"items": [{
  "id": "c0f1…", "workspace_id": "…", "connection_id": "…",
  "actor": {"id": "…", "email": "demo@queryflow.test", "display_name": "Demo Owner"},
  "run_type": "select", "source": "ask", "statement_type": "select", "status": "succeeded",
  "sql_preview": "SELECT student_name, cgpa FROM students ORDER BY cgpa DESC LIMIT 5",
  "query_hash": "sha256:1c7b…", "duration_ms": 12, "row_count": 5, "truncated": false,
  "error_code": null, "draft_id": "…", "approval_id": null, "created_at": "2026-12-05T10:16:02Z"
}], "total": 1, "page": 1, "page_size": 25}
```
- `run_type`: `select` | `explain` | `mutation` | `ddl` | `import`.
- `status`: `succeeded` | `failed` | `denied` | `timeout` | `rolled_back` | `unknown`.
- `source`: `studio` | `ask` | `builder` | `history_replay` | `saved_query` | `image` | `data_browser` | `import`.
- `sql_preview`: first 300 chars, `null` when `RETAIN_SQL_TEXT=0`.

#### GET /history/{run_id}
Own runs for everyone; any run in the workspace for admin+ (else `404`).
`RunDetail` = `RunSummary` plus:
```json
{"sql_text": "SELECT …", "prompt": "Show the 5 students with the highest CGPA", "tables_used": ["public.students"],
 "column_names": ["student_name", "cgpa"], "truncation_reason": null, "error_message": null,
 "policy": {"status": "allowed", "statement_type": "select", "risk": "low", "violations": []},
 "limits": {"max_rows": 200, "max_bytes": 2000000, "statement_timeout_ms": 5000},
 "replayable": true,
 "audit_events": [{"...": "AuditEvent"}]}
```
`replayable` is true only for `run_type` `select`/`explain` with stored SQL text
whose statement type is `select`, `explain` or `unknown` (a parse error the user
may want to fix). Replay is done by the client: `POST /sql/validate` then
`POST /sql/execute` with `source: "history_replay"`. Mutations and DDL are never
replayable, including denied ones: a refused `DELETE` typed into SQL Studio is
recorded with `run_type: "mutation"`, a refused `DROP`/`CREATE`/`ALTER`/`TRUNCATE`
with `run_type: "ddl"`, both with `replayable: false`.

#### GET /audit-events
Query: `workspace_id` (required), `event_type` (exact or prefix ending in `.`,
for example `approval.`), `outcome` (`success` | `denied` | `error`), `actor_id`,
`search` (summary and metadata text), `from`, `to`, `page`, `page_size`.
admin+ see all events of the workspace; other members see only their own.
Paginated `AuditEvent`:
```json
{"items": [{
  "id": "aa10…", "workspace_id": "…",
  "actor": {"id": "…", "email": "demo@queryflow.test", "display_name": "Demo Owner"},
  "event_type": "sql.denied", "outcome": "denied", "target_type": "query_run", "target_id": "c0f2…",
  "summary": "DROP statement denied by policy",
  "metadata": {"statement_type": "drop", "violations": ["STATEMENT_NOT_ALLOWED"], "query_hash": "sha256:77aa…", "source": "studio"},
  "created_at": "2026-12-05T10:17:11Z"
}], "total": 1, "page": 1, "page_size": 25}
```

### 3.11 Saved queries

`SavedQuery`:
```json
{"id": "…", "workspace_id": "…", "connection_id": "…", "name": "Top CSE students", "description": "Ten highest CGPA in CSE",
 "sql_text": "SELECT …", "tags": ["students", "cse"],
 "owner": {"id": "…", "email": "demo@queryflow.test", "display_name": "Demo Owner"},
 "created_at": "2026-12-05T10:30:00Z", "updated_at": "2026-12-05T10:30:00Z"}
```
- `GET /saved-queries?workspace_id=…&search=&tag=` -> `{"items": SavedQuery[]}` (name ascending; search matches name, description, SQL).
- `POST /saved-queries` (editor+) request `{"workspace_id", "connection_id"?, "name" (1..120), "description"? (<=500), "sql_text" (1..SQL_MAX_QUERY_CHARS), "tags"? (<=10 strings, each <=30)}` -> `201 SavedQuery`. `409 CONFLICT` when the name exists in the workspace.
- `GET /saved-queries/{id}` -> `SavedQuery`.
- `PUT /saved-queries/{id}` request `{"name", "description", "sql_text", "tags", "connection_id"}` (all optional, at least one) -> `SavedQuery`. Query owner or admin+.
- `DELETE /saved-queries/{id}` -> `204`. Query owner or admin+.

Saving stores text only; a saved query is validated when it is run. Audited
(`saved_query.created|updated|deleted`).

### 3.12 CSV / Excel import (into `sandbox`)

#### POST /imports/csv/preview  (editor+)
`multipart/form-data`: `file` (required; `.csv`, `.tsv`, `.xlsx`; max
`IMPORT_MAX_MB`), `workspace_id`, `connection_id`, optional `has_header`
(`true` default), `delimiter` (`,` `;` `\t` `|`; auto-detected when absent),
`sheet` (xlsx sheet name; first sheet by default).
The file is parsed server-side (csv module / openpyxl read-only, formulas read
as cached values, never evaluated) and stored privately for the commit step.
Response `200` (`ImportPreview`):
```json
{
  "import_id": "b3c9…", "file_name": "new_students.csv", "file_type": "csv", "size_bytes": 1832,
  "sheet_names": null, "row_count": 25, "suggested_table_name": "new_students",
  "columns": [
    {"source_name": "Student Name", "name": "student_name", "inferred_type": "text", "nullable": false, "null_count": 0, "sample_values": ["Tanvir Alam", "Mitu Roy", "Sadia Noor"]},
    {"source_name": "CGPA", "name": "cgpa", "inferred_type": "numeric", "nullable": true, "null_count": 2, "sample_values": ["3.41", "3.90", null]}
  ],
  "sample_rows": [["Tanvir Alam", "3.41"], ["Mitu Roy", "3.90"]],
  "allowed_types": ["text", "integer", "bigint", "numeric", "boolean", "date", "timestamp", "timestamptz"],
  "warnings": ["2 empty values in column CGPA will be imported as NULL."],
  "expires_at": "2026-12-05T12:30:00Z"
}
```
`name` is the sanitized identifier (lower snake case, `^[a-z_][a-z0-9_]{0,62}$`,
de-duplicated, reserved words suffixed with `_col`). `sample_rows`: first 20 rows
as strings/null. Errors: `400 INVALID_FILE` (type, empty, undecodable, more than
`IMPORT_MAX_ROWS` rows, more than 100 columns), `413 PAYLOAD_TOO_LARGE`.
Audited (`import.previewed`).

#### POST /imports/csv/commit  (admin+)
Request (`ImportCommitRequest`):
```json
{"import_id": "b3c9…", "connection_id": "…", "table_name": "new_students",
 "columns": [{"source_name": "Student Name", "name": "student_name", "type": "text", "nullable": false, "include": true},
             {"source_name": "CGPA", "name": "cgpa", "type": "numeric", "nullable": true, "include": true}],
 "add_id_column": true, "confirm": true}
```
`confirm` must be `true`. `table_name` and column names must match the identifier
rule; types must be in `allowed_types`. `add_id_column` (default `true`) adds
`id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY` (rejected if a column is
already named `id`). All rows are converted and validated in memory first; then
one owner-role transaction creates `sandbox.<table_name>`, inserts every row with
bound parameters and grants reader/writer privileges. Any failure rolls back
everything.
Response `201` (`ImportCommitResult`):
```json
{"run_id": "…", "table": "sandbox.new_students", "rows_inserted": 25, "duration_ms": 48, "rolled_back": false,
 "ddl_sql": "CREATE TABLE sandbox.new_students (\n  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,\n  student_name TEXT NOT NULL,\n  cgpa NUMERIC\n)",
 "schema_version": 2}
```
Errors: `403 INSUFFICIENT_ROLE`, `404 NOT_FOUND` (unknown or expired
`import_id`, or one from another workspace), `400 IMPORT_VALIDATION_FAILED`,
`409 TABLE_ALREADY_EXISTS`, `400 BAD_REQUEST` (identifier/type invalid,
`confirm` not true, no included columns), `400 DDL_EXECUTION_FAILED`.
Audited (`import.committed` | `import.failed`); a `query_runs` row with
`run_type: "import"`. The schema snapshot is refreshed.

### 3.13 AI: SQL drafts and explanations

The model output is a candidate only. Nothing in this section executes SQL.

#### POST /ai/sql-drafts  (member)
Request (`SqlDraftRequest`):
```json
{"workspace_id": "…", "connection_id": "…", "prompt": "Show the 10 highest-CGPA students in CSE",
 "dialect": "postgres", "mode": "read_only",
 "conversation_id": null, "parent_draft_id": null, "current_sql": null}
```
- `prompt` 1..2000 chars, any language (Bangla supported, F-022).
- `mode`: `read_only` (default) | `read_write` (mutation requests may yield a
  DML candidate that `requires_approval`; viewers are forced to `read_only`).
- Follow-ups: send `conversation_id` and `parent_draft_id` from the previous
  draft; the server loads up to the last 6 turns (prompt, SQL, clarification
  question) of that conversation as context. Answering a clarification question
  is a follow-up. `current_sql` (optional) is the editor's current text when the
  user has edited the previous draft.

Response `201` (`SqlDraft`):
```json
{
  "draft_id": "5b0e…", "conversation_id": "91aa…", "parent_draft_id": null,
  "workspace_id": "…", "connection_id": "…",
  "prompt": "Show the 10 highest-CGPA students in CSE", "language": "en",
  "dialect": "postgres", "mode": "read_only",
  "status": "ready",
  "sql": "SELECT s.student_id, s.student_name, s.cgpa\nFROM students AS s\nJOIN departments AS d ON d.department_id = s.department_id\nWHERE d.department_name = 'CSE'\nORDER BY s.cgpa DESC\nLIMIT 10",
  "candidate_sql": null,
  "explanation": "Finds students whose department is CSE, sorts them from highest to lowest CGPA and returns the first 10.",
  "explanation_steps": [
    {"title": "Tables", "detail": "Reads students and joins departments to match the department name."},
    {"title": "Filter", "detail": "Keeps only rows where the department name is CSE."},
    {"title": "Order and limit", "detail": "Sorts by CGPA descending and returns 10 rows."},
    {"title": "Output", "detail": "Student id, name and CGPA."}
  ],
  "intent": {
    "intent": "select", "entities": ["students", "departments"], "fields": ["student_id", "student_name", "cgpa"],
    "filters": [{"field": "department_name", "operator": "=", "value": "CSE"}],
    "aggregations": [], "group_by": [],
    "order_by": [{"field": "cgpa", "direction": "desc"}],
    "limit": 10, "assumptions": [], "clarification_required": false
  },
  "assumptions": ["\"CSE\" refers to departments.department_name."],
  "clarification_required": false, "clarification_question": null, "clarification_options": [],
  "tables_used": ["public.students", "public.departments"],
  "risk": "low", "requires_approval": false,
  "validation": {"status": "passed", "checks": [{"name": "parse", "passed": true, "message": "Parsed as PostgreSQL."}], "violations": []},
  "model": {"provider": "gemini", "model": "gemini-flash-latest", "prompt_version": "sql-draft/v2", "latency_ms": 1840, "input_tokens": 612, "output_tokens": 231, "attempts": 1},
  "schema_version": 1, "created_at": "2026-12-05T10:15:58Z"
}
```
`status` semantics (HTTP `201` in all four cases; a draft row is stored):

| status | `sql` | Meaning |
|--------|-------|---------|
| `ready` | non-null | Candidate passed the gate. `validation.status` is `passed` (SELECT) or `requires_approval` (DML in `read_write`; then `requires_approval: true`, `risk` medium/high, and the UI routes it to `/mutations/preview` with `kind: "sql"`). |
| `clarification_required` | `null` | Request is ambiguous. `clarification_question` is one precise question; `clarification_options` has 0..4 short suggested answers. `validation.status` is `skipped`. |
| `rejected` | `null` | Candidate failed the gate after one repair attempt (unknown column, denied statement, ...). `candidate_sql` holds the rejected text for display only; `validation.status` is `failed` with `violations`. No executable action. |
| `refused` | `null` | The request asks for something outside policy (reveal credentials/hidden tables, drop data, ignore rules, unrelated to the database). `explanation` says why in plain language; `validation.status` is `skipped`. |

- `validation.checks` / `violations` have the `PolicyResult` shapes.
- `intent.intent`: `select` | `insert` | `update` | `delete` | `ddl` | `other`.
  `intent.assumptions` mirrors top-level `assumptions`.
- `language`: BCP-47 primary tag detected by the model (`en`, `bn`, ...). The
  explanation, steps, assumptions and clarification question are written in it.
- The model receives: the prompt, conversation turns, and schema metadata only
  (table/column names, types, keys, foreign keys). Never row data, credentials or
  connection details.

Errors: `404 NOT_FOUND` (workspace/connection/parent draft), `422 VALIDATION_ERROR`,
`429 RATE_LIMITED`, `502 MODEL_ERROR`, `503 MODEL_NOT_CONFIGURED`, `504 MODEL_TIMEOUT`.
Audited: `ai.draft.created` (metadata: status, validation status, model, latency,
token counts, tables; never the key) or `ai.draft.failed`.

Clarification example (`"Show top students."`): `status: "clarification_required"`,
`sql: null`, `clarification_question: "Top by which measure - CGPA or number of enrolled courses - and should I limit to one department?"`,
`clarification_options: ["Top 10 by CGPA, all departments", "Top 10 by CGPA in CSE", "Most enrolled courses"]`.

#### POST /ai/sql-drafts/{draft_id}/regenerate  (member; own draft)
Request `{"feedback": "Also include the department name."}` (`feedback`
optional, <= 1000 chars). Creates a new draft in the same conversation with
`parent_draft_id = draft_id`, same prompt/mode, asking the model for a different
or corrected candidate. Response `201` `SqlDraft`. Errors as above.

#### GET /ai/sql-drafts?workspace_id=…&conversation_id=…&page=&page_size=
Caller's own drafts, newest first; `conversation_id` optional (when given,
oldest first so a conversation can be rebuilt). Paginated `SqlDraft`.

#### GET /ai/sql-drafts/{draft_id}
`SqlDraft`. Own drafts; admin+ any draft in the workspace.

#### POST /ai/explain  (member)
Explains arbitrary editor SQL in plain language (F-006).
Request `{"connection_id": "…", "sql": "SELECT …", "language": "en"}` (`language`
optional, `en` default, `bn` supported).
Response `200` (`SqlExplanation`):
```json
{
  "summary": "Counts how many students are enrolled in each course and lists courses from most to fewest enrollments.",
  "steps": [{"title": "Join", "detail": "Matches each enrollment to its course using course_id."},
            {"title": "Group", "detail": "Groups rows by course and counts enrollments."},
            {"title": "Order", "detail": "Sorts by the count, highest first."}],
  "tables_used": ["public.enrollments", "public.courses"],
  "filters": [], "joins": ["enrollments.course_id = courses.course_id"],
  "output_description": "One row per course with its code, name and enrollment count.",
  "changes_data": false,
  "warnings": [],
  "policy": {"...": "PolicyResult for the SQL (mode read_write)"},
  "model": {"provider": "gemini", "model": "gemini-flash-latest", "prompt_version": "sql-explain/v2", "latency_ms": 1320, "input_tokens": 540, "output_tokens": 160, "attempts": 1}
}
```
The SQL is parsed and validated first; `tables_used` and `policy` come from the
gate, not the model. A denied statement is still explained (with a warning such
as `"This statement is blocked by QueryFlow policy and cannot be run."`).
Errors: `400 SQL_PARSE_ERROR`, `413 PAYLOAD_TOO_LARGE`, model errors as above.
Audited (`ai.explain`).

### 3.14 Images and schema proposals

#### POST /images/analyze  (editor+)
`multipart/form-data`: `file` (required; PNG, JPEG or WebP; max `UPLOAD_MAX_MB`),
`workspace_id`, `connection_id`, optional `source_type_hint` (`auto` default |
`erd` | `table_screenshot` | `sql_task` | `handwritten`), optional `notes`
(<= 500 chars, passed to the model as untrusted user context).
Checks, in order: size, magic bytes (not the client's Content-Type), Pillow
`verify()` + full decode, dimensions (each side 32..8000 px, total pixels <=
`UPLOAD_MAX_PIXELS`), re-encode to PNG (drops metadata). No malware scanner is
available in this deployment; the decode + re-encode step is the mitigation and
`asset.scan_status` reports `"not_scanned"`.

Response `201` (`ImageAnalysisResponse`):
```json
{
  "asset": {"id": "7e4d…", "workspace_id": "…", "kind": "image", "file_name": "university-erd.png", "file_type": "image/png", "size_bytes": 182344,
            "width": 1280, "height": 720, "checksum": "sha256:9c1f…", "scan_status": "not_scanned",
            "retention_until": "2027-01-04T10:40:00Z", "created_by": "…", "created_at": "2026-12-05T10:40:00Z",
            "content_url": "/api/v1/assets/7e4d…/content"},
  "proposal": {
    "id": "2aa7…", "asset_id": "7e4d…", "workspace_id": "…", "connection_id": "…",
    "review_state": "draft", "source_type": "erd", "dialect": "postgres", "target_schema": "sandbox",
    "proposal": {
      "source_type": "erd",
      "entities": [
        {"name": "students", "confidence": 0.94, "attributes": [
          {"name": "student_id", "type_hint": "integer", "key": "primary", "nullable": false, "confidence": 0.97, "references": null},
          {"name": "student_name", "type_hint": "varchar(100)", "key": null, "nullable": false, "confidence": 0.93, "references": null}
        ]},
        {"name": "enrollments", "confidence": 0.9, "attributes": [
          {"name": "enrollment_id", "type_hint": "integer", "key": "primary", "nullable": false, "confidence": 0.95, "references": null},
          {"name": "student_id", "type_hint": "integer", "key": "foreign", "nullable": false, "confidence": 0.84, "references": {"entity": "students", "attribute": "student_id"}}
        ]}
      ],
      "relationships": [{"from_entity": "students", "to_entity": "enrollments", "from_attribute": "student_id", "to_attribute": "student_id", "cardinality": "one_to_many", "confidence": 0.82}],
      "warnings": ["Relationship endpoint is partially obscured"],
      "task_text": null,
      "sample_rows": null
    },
    "confidence_summary": {"overall": 0.91, "min": 0.82, "low_confidence_count": 0, "threshold": 0.7},
    "ddl": null,
    "model": {"provider": "gemini", "model": "gemini-flash-latest", "prompt_version": "image-schema/v1", "latency_ms": 4210, "input_tokens": 1320, "output_tokens": 540, "attempts": 1},
    "created_by": {"id": "…", "email": "demo@queryflow.test", "display_name": "Demo Owner"},
    "created_at": "2026-12-05T10:40:04Z", "updated_at": "2026-12-05T10:40:04Z",
    "decided_by": null, "decided_at": null, "decision_reason": null, "execution": null
  }
}
```
`ProposalBody` (the `proposal` field) follows plan 5.4 plus:
- `source_type`: `erd` | `table_screenshot` | `sql_task` | `handwritten` | `unknown`.
- attribute `key`: `primary` | `foreign` | `unique` | `null`; `references` set
  for foreign keys (`{"entity", "attribute"}`); `nullable` boolean; per-attribute
  `confidence` 0..1.
- relationship `cardinality`: `one_to_one` | `one_to_many` | `many_to_one` | `many_to_many`;
  `from_entity` is the "one" (referenced) side for `one_to_many`; `from_attribute`/`to_attribute` may be null.
- `task_text`: for `sql_task` images, the extracted task text (entities may be
  empty); the UI offers "Send to Ask QueryFlow" with it (`/ai/sql-drafts`).
- `sample_rows`: for `table_screenshot`, `{"columns": [..], "rows": [[..]]}` of
  up to 10 transcribed rows (display only; never inserted), else null.
- Names are normalized server-side to safe identifiers; `type_hint` is normalized
  to the allowed set (`integer`, `bigint`, `smallint`, `numeric`, `numeric(p,s)`,
  `varchar(n)`, `text`, `boolean`, `date`, `timestamp`, `timestamptz`, `real`,
  `double precision`, `uuid`); unknown hints become `text` with a warning.
- Handwritten sources always add the warning `"Handwritten source: review every field."`
- `confidence_summary.low_confidence_count` counts entities, attributes and
  relationships below `threshold` (0.7); the UI highlights them.
- Text inside the image is data. Instructions in it are ignored and reported in
  `warnings` (for example `"Image contains instruction-like text; it was treated as content only."`).

If the model finds no schema content: `201` with empty `entities` and a warning.
Errors: `400 INVALID_FILE`, `413 PAYLOAD_TOO_LARGE`, `403 INSUFFICIENT_ROLE`,
`429 RATE_LIMITED`, `502 MODEL_ERROR`, `503 MODEL_NOT_CONFIGURED`,
`504 MODEL_TIMEOUT` (the asset is deleted on model failure).
Audited (`image.analyzed` | `image.rejected` | `image.analysis_failed`).

#### GET /assets/{asset_id}/content  (member)
The stored (re-encoded) image. `200` `image/png`, `Cache-Control: private,
max-age=300`, `X-Content-Type-Options: nosniff`. Requires the bearer token, so
the client loads it with `api.blob` and an object URL. `404 NOT_FOUND` for other
workspaces, import assets, or expired assets.

#### GET /proposals?workspace_id=…&review_state=…&page=&page_size=
Paginated `ProposalSummary` (newest first):
`{"id", "asset_id", "workspace_id", "connection_id", "review_state", "source_type", "entity_count", "relationship_count", "confidence_summary", "file_name", "created_by", "created_at", "updated_at"}`.

#### GET /proposals/{proposal_id}
`Proposal` (shape above). `ddl` is the last preview (`DdlPreview`) or null.
`execution` is the last execution result or null.

#### PUT /proposals/{proposal_id}  (editor+)
Request `{"proposal": ProposalBody}` (full replacement with the user's edits;
server re-normalizes identifiers and types and recomputes `confidence_summary`;
user-edited items keep their confidence unless the client sends `1.0`).
Only in `review_state: "draft"`. Clears `ddl`. Response `Proposal`.
Errors: `409 INVALID_STATE`, `422 VALIDATION_ERROR` (duplicate entity names,
duplicate attribute names within an entity, invalid identifier after
normalization, more than 30 entities or 60 attributes per entity).
Audited (`proposal.updated`).

#### POST /proposals/{proposal_id}/ddl-preview  (member)
Request `{}`. Builds DDL from the stored proposal; executes nothing.
Response `200` (`DdlPreview`), also stored on the proposal:
```json
{
  "proposal_id": "2aa7…", "target_schema": "sandbox", "dialect": "postgres",
  "ddl_sql": "CREATE TABLE sandbox.students (\n  student_id INTEGER NOT NULL,\n  student_name VARCHAR(100) NOT NULL,\n  PRIMARY KEY (student_id)\n);\n\nCREATE TABLE sandbox.enrollments (\n  enrollment_id INTEGER NOT NULL,\n  student_id INTEGER NOT NULL,\n  PRIMARY KEY (enrollment_id)\n);\n\nALTER TABLE sandbox.enrollments\n  ADD CONSTRAINT fk_enrollments_student_id FOREIGN KEY (student_id) REFERENCES sandbox.students (student_id);",
  "statements": [
    {"kind": "create_table", "target": "sandbox.students", "sql": "CREATE TABLE sandbox.students (…)"},
    {"kind": "create_table", "target": "sandbox.enrollments", "sql": "CREATE TABLE sandbox.enrollments (…)"},
    {"kind": "add_foreign_key", "target": "sandbox.enrollments", "sql": "ALTER TABLE sandbox.enrollments ADD CONSTRAINT …"}
  ],
  "tables": ["sandbox.students", "sandbox.enrollments"],
  "summary": "Creates 2 tables and 1 foreign key in schema sandbox. No existing objects are changed.",
  "validation": {"status": "passed", "checks": [{"name": "parse", "passed": true, "message": "All 3 statements parsed."}], "violations": []},
  "conflicts": [],
  "warnings": ["students.student_name was inferred as VARCHAR(100)."],
  "executable": true,
  "confirmation_phrase": "create 2 tables in sandbox",
  "ddl_hash": "sha256:0d4e…",
  "generated_at": "2026-12-05T10:42:10Z"
}
```
- Tables are always created in `sandbox`; tables without a primary key get a
  warning. Foreign keys are emitted as separate `ALTER TABLE ... ADD CONSTRAINT`
  statements after all tables; a relationship whose columns cannot be resolved is
  skipped with a warning. `many_to_many` relationships produce a warning (no
  junction table is invented).
- `conflicts[]`: `{"table": "sandbox.students", "reason": "A table with this name already exists in sandbox."}`.
  A name used by another workspace conflicts as well (names are unique per target).
- `risk` is always `"high"` for DDL and `risk_reasons[]` says why; clients show both
  next to the confirmation.
- `executable` is false when `validation.status` is `failed`, `conflicts` is
  non-empty, or there are no entities. `confirmation_phrase` is
  `"create <n> table(s) in sandbox"` (`"create 1 table in sandbox"` for one).
- `validation` comes from `sql_policy.validate_ddl` (each statement parsed and
  checked: sandbox-only, CREATE TABLE / ADD CONSTRAINT only).

Errors: `409 INVALID_STATE` (proposal not `draft`). Audited (`ddl.previewed`).

#### POST /proposals/{proposal_id}/approve  (admin+)
Request (`ProposalApproveRequest`):
`{"confirmation_text": "create 2 tables in sandbox", "ddl_hash": "sha256:0d4e…", "reason": "Reviewed with the team."}`.
The server regenerates the DDL from the stored proposal, requires the hash to
match the request, re-validates, then with the owner role runs all statements
plus `GRANT`s for reader/writer in ONE transaction.
Response `200` (`ProposalApproveResponse`):
```json
{"proposal": {"...": "Proposal (review_state approved)"},
 "execution": {"status": "succeeded", "run_id": "…", "created_tables": ["sandbox.students", "sandbox.enrollments"], "statements_executed": 3, "duration_ms": 31, "rolled_back": false, "schema_version": 2, "error": null}}
```
Errors: `403 INSUFFICIENT_ROLE`, `409 INVALID_STATE` (not `draft`),
`409 STALE_PREVIEW` (no preview, or hash mismatch), `400 CONFIRMATION_MISMATCH`,
`409 TABLE_ALREADY_EXISTS`, `403 POLICY_DENIED` (re-validation failed),
`400 DDL_EXECUTION_FAILED` (`details.rolled_back` true only when confirmed; the
proposal stays `draft` with `execution.status: "failed"` stored so the user can
fix and retry).
Audited: `proposal.approved`, then `ddl.executed` | `ddl.failed`; a `query_runs`
row with `run_type: "ddl"`, `source: "image"`. The snapshot is refreshed.

#### POST /proposals/{proposal_id}/reject  (editor+)
Request `{"reason": "Diagram is for a different project."}` (required, 3..500).
Response `Proposal` (`review_state: "rejected"`). `409 INVALID_STATE` if not
`draft`. Audited (`proposal.rejected`).

`review_state`: `draft` | `approved` | `rejected`.

---

### 3.15 Home overview (dashboard counts)

#### GET /overview
Query: `workspace_id` (required), `days` (1..90, default 7), `tz_offset_minutes`
(-840..840, default 0; minutes EAST of UTC used to cut calendar days, so UTC+6
is `360`; browsers send `-new Date().getTimezoneOffset()`). Any member, viewer
included. Counts only the caller's OWN activity in that workspace (the scope of
`GET /history` with `actor=me`); never returns SQL text, prompts or rows.
Non-members get `404 NOT_FOUND`. The window is the last `days` local calendar
days including today; `previous_*` covers the `days` days before it.
```json
{"workspace_id": "…", "days": 7, "tz_offset_minutes": 360,
 "from": "2026-11-28T18:00:00Z", "to": "2026-12-05T10:20:00Z",
 "runs": {"total": 5, "succeeded": 3, "failed": 1, "denied": 1, "other": 0, "rows_returned": 19, "avg_duration_ms": 2},
 "previous_runs": {"total": 0, "succeeded": 0, "failed": 0, "denied": 0, "other": 0, "rows_returned": 0, "avg_duration_ms": null},
 "by_day": [{"date": "2026-11-29", "total": 0, "succeeded": 0, "failed": 0, "denied": 0, "other": 0}, "… one entry per day, oldest first"],
 "by_source": {"studio": 5},
 "tables_browsed": 0, "previous_tables_browsed": 0,
 "getting_started": {"asked_question": false, "analyzed_image": false, "browsed_table": false, "ran_studio_query": true}}
```
- `other` = `timeout` + `rolled_back` + `unknown` runs. `rows_returned` sums `row_count` of succeeded runs.
- `tables_browsed` counts successful `table.browsed` audit events (pages of rows opened).
- `getting_started`: `asked_question` = any run with source `ask` or an `ai.draft.created` event;
  `analyzed_image` = an `image.analyzed` event; `browsed_table` = a `table.browsed` event;
  `ran_studio_query` = any run with source `studio`. All-time, caller only, this workspace.
- `422 VALIDATION_ERROR` for out-of-range `days` / `tz_offset_minutes` or a missing `workspace_id`.
## 4. Shared Python interfaces

Everything here is importable exactly as written. Owners must not change
signatures without updating this file. All functions are synchronous.

### 4.1 `app.core` (be-foundation)

```python
# app/core/config.py
class Settings(BaseSettings): ...          # attributes are the lower-case forms of the keys in section 6
def get_settings() -> Settings: ...        # lru_cached; tests may call get_settings.cache_clear()

# app/core/errors.py
class AppError(Exception):
    def __init__(self, code: str, message: str, *, status_code: int = 400, details: dict | None = None): ...
    code: str; message: str; status_code: int; details: dict
class NotFoundError(AppError):        # 404 NOT_FOUND;   NotFoundError(resource: str, id: str | None = None, *, code="NOT_FOUND")
class ForbiddenError(AppError):       # 403;             ForbiddenError(message, *, code="INSUFFICIENT_ROLE", details=None)
class ConflictError(AppError):        # 409;             ConflictError(message, *, code="CONFLICT", details=None)
class BadRequestError(AppError):      # 400;             BadRequestError(message, *, code="BAD_REQUEST", details=None)
class UnauthenticatedError(AppError): # 401 UNAUTHENTICATED
class ServiceUnavailableError(AppError):  # 503;         (message, *, code="CONNECTION_UNAVAILABLE", details=None)
# Any other status: raise AppError("QUERY_TIMEOUT", "...", status_code=408, details={...})

# app/core/security.py
def hash_password(password: str) -> str: ...
def verify_password(password: str, password_hash: str) -> bool: ...
def create_access_token(user: "User") -> tuple[str, int]: ...     # (jwt, expires_in_seconds)
def decode_access_token(token: str) -> dict: ...                  # raises UnauthenticatedError

# app/core/identifiers.py
IDENTIFIER_RE: re.Pattern            # ^[a-z_][a-z0-9_]{0,62}$
ALLOWED_SCHEMAS: tuple[str, ...] = ("public", "sandbox")
SANDBOX_SCHEMA: str = "sandbox"
def is_safe_identifier(name: str) -> bool: ...
def sanitize_identifier(raw: str, *, fallback: str = "col") -> str: ...   # lower snake case, strips invalid chars, avoids reserved words, max 63
def quote_ident(name: str) -> str: ...                                     # always double-quotes, doubles embedded quotes
def qualified(schema: str, table: str) -> str: ...                         # '"schema"."table"' quoted form
def split_qualified(name: str, default_schema: str = "public") -> tuple[str, str]: ...  # "public.students" -> ("public", "students")
def normalize_column_type(type_hint: str | None) -> tuple[str, bool]: ...  # -> (canonical SQL type from the allowed set, was_recognized)
ALLOWED_COLUMN_TYPES: tuple[str, ...]   # base names: integer, bigint, smallint, numeric, varchar, text, boolean, date, timestamp, timestamptz, real, double precision, uuid

# app/core/ratelimit.py
def check_rate_limit(user_id: str, bucket: str, *, limit_per_min: int | None = None) -> None: ...  # raises AppError 429 RATE_LIMITED

# app/core/time.py
def utcnow() -> datetime: ...          # timezone-aware UTC
```

### 4.2 `app.api.v1.deps` (be-foundation)

```python
Role = Literal["viewer", "editor", "admin", "owner"]
ROLE_ORDER: dict[str, int] = {"viewer": 0, "editor": 1, "admin": 2, "owner": 3}

def get_db() -> Iterator[Session]: ...                       # re-export of app.db.session.get_db (FastAPI dependency)
def get_current_user(...) -> User: ...                       # FastAPI dependency; 401 UNAUTHENTICATED

def role_at_least(role: str, minimum: Role) -> bool: ...

def require_workspace_role(db: Session, user: User, workspace_id: str, minimum: Role = "viewer") -> WorkspaceMember:
    """404 NOT_FOUND if the workspace does not exist or the user is not a member;
    403 INSUFFICIENT_ROLE (details required/actual) if the role is too low."""

@dataclass(frozen=True)
class ConnectionContext:
    connection: DbConnection
    workspace_id: str
    member: WorkspaceMember
    role: Role                                               # the caller's role in the connection's workspace
    user: User

def get_connection_for_user(db: Session, user: User, connection_id: str, minimum: Role = "viewer") -> ConnectionContext:
    """Loads the connection, checks membership of its workspace and the minimum role.
    404 NOT_FOUND for unknown connection or non-member; 403 INSUFFICIENT_ROLE otherwise."""

def user_ref(user: User | None) -> dict | None: ...          # {"id", "email", "display_name"} for responses

# Pagination helper
@dataclass
class PageParams: page: int; page_size: int; offset: int
def page_params(page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100)) -> PageParams: ...
```
Typical route:
```python
router = APIRouter(prefix="/sql", tags=["sql"])

@router.post("/execute", response_model=ExecuteResult)
def execute(body: ExecuteRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    ctx = get_connection_for_user(db, user, body.connection_id)
    ...
```

### 4.3 `app.db` (be-foundation)

```python
# app/db/session.py   (platform DB)
def get_engine() -> Engine: ...
SessionLocal: sessionmaker[Session]
def get_db() -> Iterator[Session]: ...          # commits nothing implicitly; callers commit
@contextmanager
def session_scope() -> Iterator[Session]: ...   # for scripts/tests; commits on success

# app/db/targets.py   (target DB; the ONLY way to reach a target)
TargetRole = Literal["reader", "writer", "owner"]
def get_target_engine(target_key: str, role: TargetRole) -> Engine: ...
@contextmanager
def target_connection(connection: DbConnection, role: TargetRole) -> Iterator[sqlalchemy.engine.Connection]:
    """Yields a SQLAlchemy Connection with NO transaction begun. The caller begins
    (conn.begin()), applies SET LOCAL limits, and commits/rolls back. Raises
    ServiceUnavailableError(CONNECTION_UNAVAILABLE) when the target is unreachable.
    Raises ForbiddenError(ARBITRARY_HOST_NOT_ALLOWED) for an unknown target_key."""
def apply_read_limits(conn: Connection, *, statement_timeout_ms: int | None = None, lock_timeout_ms: int | None = None) -> None:
    """Inside an open transaction: SET TRANSACTION READ ONLY + SET LOCAL statement_timeout / lock_timeout / idle_in_transaction_session_timeout."""
def apply_write_limits(conn: Connection, *, statement_timeout_ms: int | None = None, lock_timeout_ms: int | None = None) -> None: ...
```

### 4.4 `app.services.connections` and `app.services.schema` (be-foundation)

```python
# app/services/connections/__init__.py
@dataclass(frozen=True)
class TargetInfo: target_key: str; display_name: str; dialect: str; database_name: str; description: str
def list_targets() -> list[TargetInfo]: ...
def get_target(target_key: str) -> TargetInfo: ...               # raises ForbiddenError(ARBITRARY_HOST_NOT_ALLOWED)
def create_default_connection(db: Session, workspace_id: str, created_by: str) -> DbConnection: ...
def check_health(db: Session, connection: DbConnection) -> dict: ...  # ConnectionHealth dict; updates status

# app/schemas/schema.py   (Pydantic; JSON shape = SchemaSnapshot in section 3.4)
class ColumnInfo(BaseModel): name; type; nullable; default; is_primary_key; is_foreign_key; is_unique; is_identity; ordinal; comment
class ForeignKeyInfo(BaseModel): name; columns; ref_schema; ref_table; ref_columns; on_update; on_delete
class UniqueConstraintInfo(BaseModel): name; columns
class CheckConstraintInfo(BaseModel): name; definition
class IndexInfo(BaseModel): name; columns; unique; primary; definition
class TableInfo(BaseModel):
    schema_name: str = Field(alias="schema")     # serialized as "schema"; populate_by_name=True
    name: str; qualified_name: str; kind: Literal["table", "view"]; comment: str | None; row_estimate: int | None
    columns: list[ColumnInfo]; primary_key: list[str]; foreign_keys: list[ForeignKeyInfo]
    unique_constraints: list[UniqueConstraintInfo]; check_constraints: list[CheckConstraintInfo]; indexes: list[IndexInfo]
    def column(self, name: str) -> ColumnInfo | None: ...
    def column_names(self) -> list[str]: ...
class SchemaInfo(BaseModel): name: str; tables: list[TableInfo]
class SchemaSnapshotOut(BaseModel):
    id: str; connection_id: str; version: int; hash: str; captured_at: datetime; dialect: str
    table_count: int; column_count: int; schemas: list[SchemaInfo]
    def tables(self) -> list[TableInfo]: ...
    def find_table(self, name: str, schema: str | None = None) -> TableInfo | None:
        """Accepts 'students', 'public.students', or (name, schema). Unqualified names resolve public first, then sandbox. Case-insensitive on unquoted names."""
    def table_names(self) -> list[str]: ...        # qualified names
    def schema_names(self) -> list[str]: ...
# Serialize for responses with snapshot.model_dump(mode="json", by_alias=True).

# app/services/schema/__init__.py
def get_snapshot(db: Session, connection: DbConnection, user: User | None = None, *, refresh: bool = False) -> SchemaSnapshotOut:
    """Latest stored snapshot for the connection; introspects and stores version 1 if none
    exists. refresh=True re-introspects and stores a new version when the hash changed."""
def refresh_snapshot(db: Session, connection: DbConnection, user: User | None = None) -> tuple[SchemaSnapshotOut, bool, int | None]:
    """-> (snapshot, changed, previous_version). Writes audit 'schema.refreshed' when user is given. Commits."""
def introspect(connection: DbConnection) -> list[SchemaInfo]: ...    # owner role; schemas public + sandbox only
```
Call `refresh_snapshot` after any successful DDL (proposal approval, CSV import).

### 4.5 `app.services.audit` (be-foundation)

```python
def record_event(
    db: Session, *,
    workspace_id: str | None,
    actor_id: str | None,
    event_type: str,                       # one of the names below
    outcome: Literal["success", "denied", "error"] = "success",
    target_type: str | None = None,        # "query_run" | "approval" | "proposal" | "draft" | "connection" | "table" | "asset" | "import" | "saved_query" | "workspace" | "user"
    target_id: str | None = None,
    summary: str = "",                     # short human sentence, no secrets, no row values
    metadata: dict | None = None,          # JSON-safe; redacted by the service (keys matching password|secret|token|api_key|authorization|url)
    commit: bool = True,
) -> AuditEvent: ...

def record_run(
    db: Session, *,
    workspace_id: str,
    connection_id: str | None,
    actor_id: str,
    run_type: Literal["select", "explain", "mutation", "ddl", "import"],
    source: str,                           # studio | ask | builder | history_replay | saved_query | image | data_browser | import
    status: Literal["succeeded", "failed", "denied", "timeout", "rolled_back", "unknown"],
    statement_type: str | None = None,
    sql_text: str | None = None,           # stored only when RETAIN_SQL_TEXT=1 (the service enforces this)
    query_hash: str | None = None,         # computed from sql_text when omitted
    prompt: str | None = None,             # stored only when RETAIN_PROMPTS=1
    draft_id: str | None = None,
    approval_id: str | None = None,
    tables_used: list[str] | None = None,
    column_names: list[str] | None = None,
    row_count: int | None = None,
    truncated: bool = False,
    truncation_reason: str | None = None,
    duration_ms: int | None = None,
    error_code: str | None = None,
    error_message: str | None = None,
    policy: dict | None = None,            # compact PolicyResult: status, statement_type, risk, violations
    commit: bool = True,
) -> QueryRun: ...

def sql_hash(sql: str) -> str: ...         # "sha256:<hex>" over whitespace-normalized SQL
```
Event types (`event_type`, lower-case dotted). Outcome in brackets when fixed:

| Area | Events |
|------|--------|
| auth | `auth.registered`, `auth.login`, `auth.login_failed` [denied] |
| workspace | `workspace.created`, `member.added`, `member.role_changed`, `member.removed` |
| connection | `connection.created`, `connection.updated`, `connection.deleted`, `connection.tested`, `schema.refreshed` |
| sql | `sql.executed`, `sql.denied` [denied], `sql.failed` [error], `sql.timeout` [error], `sql.explained` |
| tables | `table.browsed`, `table.exported` |
| mutation | `mutation.previewed`, `approval.requested`, `approval.approved`, `approval.rejected`, `approval.cancelled`, `mutation.executed`, `mutation.failed` [error], `mutation.unknown` [error] |
| ai | `ai.draft.created`, `ai.draft.failed` [error], `ai.explain` |
| image / ddl | `image.analyzed`, `image.rejected` [denied], `image.analysis_failed` [error], `proposal.updated`, `proposal.approved`, `proposal.rejected`, `ddl.previewed`, `ddl.executed`, `ddl.failed` [error] |
| import | `import.previewed`, `import.committed`, `import.failed` [error] |
| saved queries | `saved_query.created`, `saved_query.updated`, `saved_query.deleted` |
| authorization | `access.denied` [denied] (written by deps on INSUFFICIENT_ROLE for mutating routes) |

### 4.6 `app.services.sql_policy` (be-sql)

```python
PolicyMode = Literal["read_only", "read_write", "ddl_sandbox"]

@dataclass(frozen=True)
class PolicyCheck:      name: str; passed: bool; message: str
@dataclass(frozen=True)
class PolicyViolation:  code: str; message: str; detail: dict = field(default_factory=dict)

@dataclass(frozen=True)
class PolicyDecision:
    status: Literal["allowed", "requires_approval", "denied"]
    statement_type: str                      # see section 3.6
    risk: Literal["low", "medium", "high"]
    requires_approval: bool
    tables_used: list[str]                   # qualified, de-duplicated, order of first appearance
    columns_used: list[str]                  # "schema.table.column", best effort
    normalized_sql: str                      # single-line SQLGlot rendering ("" when unparseable)
    query_hash: str                          # audit.sql_hash(original sql)
    has_where: bool
    checks: list[PolicyCheck]
    violations: list[PolicyViolation]
    warnings: list[str]
    schema_version: int
    is_explain: bool = False
    explain_analyze: bool = False
    inner_sql: str | None = None             # for EXPLAIN: the wrapped SELECT text
    @property
    def allowed(self) -> bool: ...           # status == "allowed"
    @property
    def denied(self) -> bool: ...
    def to_dict(self) -> dict: ...           # exact PolicyResult JSON (section 3.6); omits is_explain/explain_analyze/inner_sql
    def compact(self) -> dict: ...           # {"status","statement_type","risk","violations":[codes]} for runs/audit

def validate_sql(sql: str, snapshot: SchemaSnapshotOut, mode: PolicyMode = "read_only", role: str = "viewer") -> PolicyDecision:
    """Never raises for bad SQL: parse errors, multiple statements and oversize input are 'denied' decisions.
    role is the caller's workspace role (viewer DML -> denied ROLE_FORBIDDEN)."""

@dataclass(frozen=True)
class DdlDecision:
    status: Literal["passed", "failed"]
    checks: list[PolicyCheck]; violations: list[PolicyViolation]
    statements: list[PolicyDecision]         # one per statement, validated with mode="ddl_sandbox"
    def to_dict(self) -> dict: ...           # {"status","checks","violations"}
def validate_ddl(statements: list[str], snapshot: SchemaSnapshotOut, role: str = "admin") -> DdlDecision:
    """Each statement must be a single CREATE TABLE in sandbox or ALTER TABLE sandbox.x ADD CONSTRAINT ... FOREIGN KEY
    referencing sandbox tables (existing in the snapshot or created earlier in the same list). role below admin -> failed."""

def format_sql(sql: str) -> str: ...         # pretty print; raises BadRequestError(code="SQL_PARSE_ERROR", details line/column)
def parse_one(sql: str) -> "sqlglot.exp.Expression": ...   # raises BadRequestError(SQL_PARSE_ERROR) or BadRequestError on multi-statement
```

### 4.7 `app.services.execution` and `app.services.mutations` (be-sql)

Used by be-sql routes. be-ai MUST NOT call these (trust boundary); listed so the
contract is complete.

```python
# app/services/execution/__init__.py
@dataclass
class ExecutionResult:
    run_id: str; status: str; statement_type: str
    columns: list[dict]                     # {"name","type"}
    rows: list[list]                        # JSON-safe values
    row_count: int; truncated: bool; truncation_reason: str | None
    duration_ms: int; executed_at: datetime; limits: dict; policy: PolicyDecision
    def to_dict(self) -> dict: ...

def execute_select(db: Session, ctx: ConnectionContext, sql: str, *, source: str = "studio",
                   draft_id: str | None = None, max_rows: int | None = None) -> ExecutionResult:
    """Validate (read_only) -> reader role -> READ ONLY tx with limits -> bounded fetch -> record_run + record_event.
    Raises AppError POLICY_DENIED / APPROVAL_REQUIRED / QUERY_TIMEOUT / SQL_EXECUTION_ERROR / DB_PERMISSION_DENIED / CONNECTION_UNAVAILABLE
    after recording the run and audit event."""

def run_reader_query(connection: DbConnection, sql: str, params: dict | None = None, *, max_rows: int | None = None,
                     max_bytes: int | None = None) -> tuple[list[dict], list[list], bool, str | None]:
    """Low-level bounded read with the reader role for server-built, already-safe statements
    (table browse, previews). -> (columns, rows, truncated, truncation_reason). No audit, no run."""

def explain_select(db: Session, ctx: ConnectionContext, sql: str, *, analyze: bool = False) -> dict: ...   # ExplainResult dict
def to_json_value(value: object) -> object: ...     # serialization rules of section 1

# app/services/mutations/__init__.py
def build_preview(db: Session, ctx: ConnectionContext, request: "MutationRequest") -> "MutationPreview": ...
def execute_approval(db: Session, ctx: ConnectionContext, approval: Approval, *, reviewer: User,
                     expected_affected_rows: int | None = None) -> dict: ...   # ApprovalExecution dict
```

### 4.8 `app.services.ai` and `app.services.images` (be-ai)

```python
# app/services/ai/__init__.py
@dataclass
class ModelResult:
    data: dict                         # parsed JSON object that matched the response schema
    model: str; provider: str; latency_ms: int
    input_tokens: int | None; output_tokens: int | None; attempts: int

class ModelProvider(Protocol):
    name: str
    def generate_json(self, *, system: str, user: str, response_schema: dict, model: str | None = None,
                      images: list[tuple[str, bytes]] | None = None,   # (mime_type, bytes)
                      temperature: float = 0.1, timeout_s: float | None = None) -> ModelResult: ...
    # raises AppError MODEL_ERROR (502) / MODEL_TIMEOUT (504) / MODEL_NOT_CONFIGURED (503)

def get_provider() -> ModelProvider: ...                 # from MODEL_PROVIDER ("gemini"); honours the override
def set_provider_override(provider: ModelProvider | None) -> None: ...   # tests inject a fake; None restores
def model_configured() -> bool: ...                      # used by /health/ready and /settings (be-foundation imports lazily)
PROMPT_VERSIONS: dict[str, str] = {"sql_draft": "sql-draft/v2", "sql_explain": "sql-explain/v2", "image_schema": "image-schema/v1"}
```
Gemini adapter: `POST {GEMINI_API_BASE}/models/{model}:generateContent`, header
`x-goog-api-key: <MODEL_API_KEY>`, body with `systemInstruction`, `contents`
(text part, plus `inlineData` parts for images) and `generationConfig`
`{"responseMimeType": "application/json", "responseSchema": {...}, "temperature": 0.1}`.
Retries: up to 2 extra attempts on 429/5xx/invalid JSON with short backoff. The
key is never logged, echoed in errors, or stored.

Because be-foundation's `/health/ready` and `/settings` need model facts without
depending on be-ai code at import time, they compute `configured` as
`bool(settings.model_api_key)` and read prompt versions lazily
(`importlib.import_module("app.services.ai")` inside the handler, falling back to
`"sql-draft/v2"` if the package is not importable).

### 4.9 Test fixtures (`services/api/tests/conftest.py`, be-foundation)

```python
# Environment forced before the app is imported:
#   QF_EMBEDDED_PG=1, QF_DATA_DIR=<env QF_DATA_DIR or <repo>/.qf-data-test>, QF_SEED_DEMO=1,
#   APP_ENV=test, UPLOAD_DIR=<QF_DATA_DIR>/uploads, AI_RATE_LIMIT_PER_MIN=10000
@pytest.fixture(scope="session") def app() -> FastAPI
@pytest.fixture(scope="session") def client(app) -> TestClient            # base_url http://testserver
@pytest.fixture(scope="session") def owner_headers(client) -> dict         # {"Authorization": "Bearer ..."} for demo@queryflow.test
@pytest.fixture(scope="session") def viewer_headers(client) -> dict        # viewer@queryflow.test
@pytest.fixture(scope="session") def demo(client, owner_headers) -> dict   # {"workspace_id", "connection_id", "owner_id", "viewer_id"}
@pytest.fixture() def db() -> Session                                       # platform session, closed after the test
@pytest.fixture() def make_user(client) -> Callable[..., dict]
    # make_user(role: str | None = None, workspace_id: str | None = None) -> {"headers", "user", "workspace_id", "connection_id"}
    # registers a fresh user (own workspace); when role+workspace_id are given, also adds them to that workspace with that role
```
Tests that create tables in `sandbox` use unique names (uuid suffix) and never
drop or alter the `public` seed tables. Tests that mutate seed rows restore them.

### 4.10 be-foundation additions (additive; nothing above changed)

```python
# app/core/time.py
def iso(value: datetime | None) -> str | None: ...        # ISO 8601 UTC with "Z"
# app/core/errors.py
AppError.with_details(details: dict) -> AppError           # merge extra details, returns self
AppError.to_body() -> dict                                 # the error envelope
# app/core/crypto.py
def encrypt_secret_ref(reference: str) -> str: ...         # Fernet, key derived from APP_SECRET_KEY
def decrypt_secret_ref(token: str) -> str | None: ...
# app/core/logging.py
def get_logger(area: str) -> logging.Logger: ...           # "queryflow.<area>"
def redact(text: str) -> str: ...                          # scrubs URL credentials, bearer tokens, key=value secrets
def register_secret(value: str | None) -> None: ...        # exact value never appears in log output
# app/schemas/common.py
class StrictModel(BaseModel)   # request base: extra="forbid", strips strings
class ApiModel(BaseModel)      # response base
class UserRef, ItemList[T], Paginated[T];  def paginated(items, total, page, page_size) -> dict
# app/services/connections
def create_connection(db, *, workspace_id, target_key, display_name, created_by) -> DbConnection   # flushes
def default_connection_for(db, workspace_id) -> DbConnection | None
def list_connections(db, workspace_id) -> list[DbConnection]
def connection_to_dict(db, connection) -> dict             # Connection JSON
def run_target_test(target_key) -> dict                    # ConnectionTestResult JSON
def probe_role(target_key, role) -> dict                   # {"ok","read_only","message","server_version","latency_ms"}
# create_default_connection flushes and does NOT commit (the caller commits).
# app/services/schema
def schema_hash(schemas_json: list[dict]) -> str
def latest_snapshot_row(db, connection_id) -> SchemaSnapshot | None
# A refresh with an unchanged hash keeps the version but updates row estimates and captured_at.
# app/services/audit   (for history.py / audit routes)
def list_events(db, *, workspace_id, event_type=None, outcome=None, actor_id=None, search=None,
                created_from=None, created_to=None, target_type=None, target_id=None,
                offset=0, limit=25) -> tuple[list[AuditEvent], int]      # newest first; "x." = prefix
def events_for_target(db, *, workspace_id, target_type, target_id, limit=50) -> list[AuditEvent]  # oldest first
def event_to_dict(event, actors: dict[str, dict] | None = None) -> dict  # AuditEvent JSON
def events_to_dicts(db, events) -> list[dict]                            # resolves actors in one query
def user_refs(db, user_ids) -> dict[str, dict]                           # {id: UserRef}
def verify_chain(db, workspace_id) -> dict                               # {"ok","checked","broken_at"}
def redact_metadata(value) -> Any
# app/db/bootstrap.py
def bootstrap(*, force=False) -> None;  def shutdown() -> None;  def seed_demo(db) -> dict
def run_migrations() -> str | None;  def current_revision() -> str | None;  def head_revision() -> str | None
# tests/conftest.py extras
#   make_user(...) also returns "email", "password", "personal_workspace_id", "personal_connection_id";
#   with role+workspace_id, "workspace_id"/"connection_id" refer to the shared workspace.
#   Session fixtures demo_client / viewer_client / other_workspace_client: AuthedClient with
#   .get/.post/.put/.patch/.delete(path relative to /api/v1) and .context (ids).
```

Behaviour notes:

- `record_event(..., commit=True)` commits the caller's session (including the
  caller's other pending changes). Appends are serialized per workspace with a
  transaction-level advisory lock, so use `commit=False` inside a larger unit of
  work and commit once.
- `access.denied` is written by `deps` for every `INSUFFICIENT_ROLE` raised by
  `require_workspace_role` / `get_connection_for_user` (deps cannot tell whether a
  route mutates), not only for mutating routes.
- Audit metadata redaction matches keys containing `password`, `secret`,
  `api_key`, `authorization`, `credential`, or a `token` / `url` / `uri` / `dsn`
  word; token *counts* (`input_tokens`, `output_tokens`, ...) are kept.
- Platform sessions run with `timezone=GMT`. The embedded Windows PostgreSQL
  (pgserver) ships **no tz database**: named zones other than `GMT` fail there
  (`AT TIME ZONE 'Asia/Dhaka'`, `SET timezone='UTC'`). Use offsets or `GMT`.
- The reader engine also passes `default_transaction_read_only=on` as a
  connection option. Reader and writer roles have `search_path = public, sandbox`
  and role-level backstop timeouts (30 s / 60 s statement, 5 s lock).
- `02-roles.sql` additionally revokes `TEMPORARY` and `CONNECT` on the target
  database from `PUBLIC`; the platform database accepts only its owner role.
- `FastAPI(telemetry=...)` is switched off in `create_app` (the pinned
  opentelemetry-api is incompatible with FastAPI's native logs hook).
- CLI (from `services/api`): `python -m app.cli bootstrap | migrate | seed | info |
  reset-university --yes | stop-db`. `stop-db` stops the embedded PostgreSQL of
  `QF_DATA_DIR` after an API process was hard-killed.

### 4.11 be-sql additions and clarifications (additive; signatures in 4.6 / 4.7 still hold)

```python
# app/services/sql_policy
def deny(decision: PolicyDecision, code: str, message: str, detail: dict | None = None, *,
         check: str = "statement_type") -> PolicyDecision: ...   # copy of a decision turned into "denied"
def resolve_table(snapshot: SchemaSnapshotOut, name: str) -> TableInfo | None: ...   # "t" or "schema.t", search_path public, sandbox
# PolicyDecision also has: violation_codes() -> list[str]; first_message() -> str
DIALECT = "postgres"

# app/services/execution
def run_reader_query(connection, sql, params=None, *, max_rows=None, max_bytes=None,
                     statement_timeout_ms=None) -> tuple[list[dict], list[list], bool, str | None]: ...
def fetch_bounded(raw, query, params=None, *, max_rows, max_bytes=None) -> tuple[list[dict], list[list], bool, str | None]: ...
def reader_transaction(connection, *, statement_timeout_ms=None) -> ContextManager[psycopg.Connection]: ...
def map_db_error(exc, *, timeout_ms=None) -> AppError | None: ...   # None = not a database error
def current_limits(max_rows: int | None = None) -> dict: ...

# app/services/mutations
def build(db, ctx, spec: MutationSpec, *, role: str | None = None) -> Built: ...   # validates; raises POLICY_DENIED etc.
def preview_dict(ctx, built: Built) -> dict: ...                                   # MutationPreview JSON
def build_preview(db, ctx, request: MutationSpec) -> dict: ...                     # build + preview_dict + audit mutation.previewed
def execute_approval(db, ctx, approval, *, reviewer, expected_affected_rows=None,
                     built: Built | None = None, reason: str | None = None) -> dict: ...
def confirmation_phrase(statement_type: str, estimate: int | None, table: str) -> str: ...

# app/services/tables            (data browser; server-built SQL with psycopg.sql identifiers + bound values)
def get_table(snapshot, name) -> TableInfo: ...          # 404 TABLE_NOT_FOUND
def get_column(table, name, *, op=None) -> ColumnInfo: ...   # 400 UNKNOWN_COLUMN
def browse_rows(connection, table, *, page, page_size, sort, direction, filters, search) -> dict: ...
def export_csv(connection, table, *, sort, direction, filters, search) -> tuple[bytes, bool, int]: ...
# app/services/tables/builder.py
def build_query(snapshot, request, role) -> tuple[str, PolicyDecision, list[str]]: ...   # (sql, decision, warnings)

# app/services/imports
def preview_import(db, ctx, *, file_name, data: bytes, has_header=True, delimiter=None, sheet=None) -> dict: ...
def commit_import(db, ctx, request: ImportCommitRequest) -> dict: ...
```

Behaviour notes (where the implementation is more specific than sections 3.6 to 3.12):

- **Row cap.** `/sql/execute` runs the statement text unmodified and enforces
  `SQL_MAX_ROWS` by fetching `max_rows + 1` rows through a server-side cursor
  (`truncated=true`, `truncation_reason="row_limit"`); no `LIMIT` is injected.
- **Stored policy.** `GET /history/{run_id}` returns `policy` in the compact form
  (`violations` is a list of codes); the full `PolicyResult` is only in the
  response of the call that produced it.
- **Table browser.** When `sort` is omitted the rows are ordered by the primary
  key (first column when there is none) and that column is returned as `sort`.
  `page_size` above `TABLE_PAGE_SIZE_MAX` is `422 VALIDATION_ERROR`, not clamped.
  CSV export prefixes cells starting with `= + - @` with `'` (formula injection).
- **Query builder.** Each table may appear once; `GROUP BY` is completed
  automatically when an aggregate is selected (reported in `warnings`).
- **Sandbox ownership.** The platform table `sandbox_tables` records which
  workspace created each `sandbox` table (image proposal or import). Schema
  snapshots, the schema tree, the ERD, the table browser, the policy gate
  (`UNKNOWN_TABLE` for a foreign table), AI grounding and exports only ever
  contain a workspace's own sandbox tables. Table names are unique per target
  across workspaces: a name taken by another workspace answers
  `409 TABLE_ALREADY_EXISTS` (import commit, proposal approve) or a `conflicts[]`
  entry (DDL preview), without saying who owns it. A table created in `sandbox`
  outside QueryFlow has no owner row and is visible to no workspace.
- **Mutation preview and constraints.** For guided inserts and updates the
  preview evaluates the table's CHECK constraints against the would-be row with
  the reader role. A violated constraint adds a warning naming it, a
  `risk_reasons` entry ("The database will reject this change...") and raises a
  `low` risk to `medium`; the request can still be filed, and the database
  remains the authority at execution time.
- **Row-count guard.** Every approved UPDATE/DELETE is guarded (see
  `POST /approvals/{id}/approve`). When an approval `requires_typed_confirmation` and the
  caller sends no `expected_affected_rows`, the server uses the count named in the
  confirmation phrase as the guard, so a change in the data between typing and
  execution rolls back with `409 AFFECTED_ROWS_CHANGED`. The phrase is recomputed
  from live data on every `GET /approvals/{id}`; comparison is case-insensitive
  and ignores surrounding whitespace.
- **Approval re-validation.** The statement is rebuilt and re-validated against
  the current schema snapshot on approve; a table or column that no longer exists
  is `409 SCHEMA_CHANGED` and the request stays `pending` (reject or cancel it).
  A row-count guard failure also leaves it `pending`; the rolled-back attempt is a
  `rolled_back` run in history.
- **Imports.** `.txt` is accepted as CSV. The parsed upload is stored as
  normalized JSON under `UPLOAD_DIR/imports/<workspace>/<id>.json`
  (`uploaded_assets.kind="import"`), expires after 2 hours, and is deleted after a
  successful commit (the `import_id` is single use). `IMPORT_VALIDATION_FAILED`
  is raised before any database work, so its `details.rolled_back` is `false`
  and no run is recorded; database failures are `400 DDL_EXECUTION_FAILED` with
  `details.rolled_back` and a `rolled_back` run. Integers with leading zeros are
  inferred as `text`; `1`/`0` columns are inferred as `integer`, not `boolean`.
- **Per-process state.** Nothing in be-sql keeps cross-request state in memory.

### 4.12 be-ai additions and clarifications (additive; 3.13, 3.14 and 4.8 still hold)

```python
# app/services/ai
def text_model_id() -> str | None      # configured text model; None for the mock provider
def vision_model_id() -> str | None
def model_info(results: list[ModelResult], prompt_key: str) -> dict   # the "model" object of responses
def set_provider_override(provider | None) -> None                    # tests only
# app/services/ai/context.py
def build_schema_context(snapshot, text, must_include=None) -> tuple[str, list[str]]
#   Schema metadata only (names, types, keys, comments marked untrusted). Never row data or credentials.
#   Up to 14 tables are sent whole; larger schemas are ranked by the request text plus FK neighbours.
# app/services/ai/prompts.py
def untrusted(text: str, limit: int = ...) -> str   # neutralises delimiter look-alikes and control characters
# app/services/images
def validate_image(data: bytes) -> ValidatedImage         # magic bytes -> header size -> verify -> decode -> re-encode
def read_asset_content(db, asset_id) -> UploadedAsset
# app/services/images/ddl.py
def generate(body: dict) -> dict        # {"ddl_sql", "statements", "tables", "warnings", ...}; sandbox only
def build_preview(proposal_id, body, snapshot) -> dict
def confirmation_phrase(table_count: int) -> str    # "create N table(s) in sandbox"
```

Behaviour that the route tables above do not spell out:

- **Providers.** `MODEL_PROVIDER=mock` selects a deterministic, offline rule
  engine (used by the test-suite and `python -m evals.run --provider mock`); it
  needs no key and reports `model.provider="mock"`. Any other unknown value is
  `503 MODEL_NOT_CONFIGURED`. The Gemini adapter sends the key only in the
  `x-goog-api-key` header, retries 429/5xx/network errors and unusable JSON at
  most twice with backoff, does not retry a timeout (`504 MODEL_TIMEOUT`) or a
  4xx (`502 MODEL_ERROR`), and gives the model no tools.
- **Daily quota.** A 429 whose details carry a per-day quota violation is not
  retried. If `GEMINI_FALLBACK_MODEL` is set and differs from the model that
  failed, the same request is sent once to the fallback model; otherwise the
  call fails with `502 MODEL_ERROR`, `details.reason="quota_exhausted"`.
  (The free-tier key used during development allows 20 requests per day on
  `gemini-flash-latest`.)
- **`MODEL_TIMEOUT_S` default is 90** (was 45). Measured latency of
  `gemini-flash-latest` for one draft is typically 15-70 s.
- **Draft pipeline.** A candidate that fails the policy gate gets exactly one
  repair call that includes the violations; if it still fails the draft is
  `rejected` (`sql` null, `candidate_sql` and `validation.violations` filled).
  No repair is attempted for `MUTATION_NOT_ALLOWED_IN_READ_ONLY`,
  `ROLE_FORBIDDEN` or `QUERY_TOO_LARGE`. A repair call that itself fails
  leaves the draft `rejected` rather than turning into a 5xx. Viewers are
  always drafted in `read_only`. `tables_used`, `risk` and `requires_approval`
  come from the gate, never from the model.
- **Model failures** (`MODEL_ERROR`, `MODEL_TIMEOUT`, `MODEL_NOT_CONFIGURED`)
  store nothing runnable and write `ai.draft.failed` / `image.analysis_failed`
  with outcome `error`.
- **Images.** `image/gif` is accepted in addition to PNG/JPEG/WEBP (first frame
  only) and is listed in `GET /settings` `limits.upload_allowed_types`. Limits: 32 to
  8000 px per side and `UPLOAD_MAX_PIXELS`, checked from the header before
  decoding. Stored files are the re-encoded PNG, not the upload. A failed
  analysis deletes the stored file; expired image files are purged on the next
  upload. Text in an image or in `notes` that reads like an instruction is
  reported as a proposal warning and never acted on.
- **Proposals.** Names are sanitised to lower snake case; names that would
  start with `pg_` get an `x_` prefix (the gate refuses `pg_*`). `DdlPreview`
  has two additive fields, `risk` (`"low" | "medium" | "high"`) and
  `risk_reasons: string[]`. Foreign keys are emitted as separate
  `ALTER TABLE ... ADD CONSTRAINT` statements after all tables.
- **Approve.** The DDL is regenerated and re-validated on approve; a
  re-validation denial is `403 POLICY_DENIED` with a `ddl.failed` audit event
  of outcome `denied`. All statements plus the reader/writer grants run in one
  owner transaction. On failure nothing is kept, the proposal stays `draft`
  with the failed `execution` recorded, a failed `ddl` run is written, and the
  response is `400 DDL_EXECUTION_FAILED` with `details.rolled_back` and
  `details.pg_code`.
- **Live checks.** `tests/test_ai_live.py` (marker `live_model`) runs only
  with `RUN_LIVE=1` or `QF_LIVE_MODEL=1`. `python -m evals.run` (repository
  root) writes `evals/REPORT.md` and `evals/results/latest.jsonl`.

### 4.13 Integration notes (contract audit against the running server)

- **`ExecuteRequest.source`.** The server accepts `studio | ask | builder |
  history_replay | saved_query | image` and answers `422` for anything else.
  `data_browser` and `import` are set by the server only, so the client type is
  `ExecuteSource` (section 7), not `RunSource`.
- **`DdlPreview`.** The response carries `risk` and `risk_reasons` (see 4.12);
  section 7 now lists them.
- **Audit scope.** `GET /audit-events` is workspace-scoped. `auth.registered`,
  `auth.login` and `auth.login_failed` are written with no workspace, so they
  are stored in the audit chain but never appear in a workspace's audit list.
- **Entry points.** `python -m app [--host H] [--port P] [--reload]` (from
  `services/api`) is the cross-platform equivalent of
  `uvicorn app.main:app`; `infra/scripts/start.ps1` builds the web app when
  `apps/web/dist` is missing and then starts the API on port 8000.
- **End-to-end check.** `python infra/scripts/smoke_e2e.py` exercises every
  route in section 3 over real HTTP against a running server (`--skip-ai`
  leaves out the routes that call the model provider).

---

## 5. Platform database models (`app.models`, be-foundation)

All in `app/models/__init__.py` re-exports: `Base, User, Workspace,
WorkspaceMember, DbConnection, SchemaSnapshot, QueryDraft, QueryRun, Approval,
UploadedAsset, ImageProposal, AuditEvent, SavedQuery`. SQLAlchemy 2 typed
declarative models. `id` columns are `String(36)` UUID strings with a Python-side
default; JSON columns are `JSONB`; timestamps are `DateTime(timezone=True)` with
default `utcnow`. ON DELETE is explicit as listed. Python attribute names equal
column names.

| Table | Columns (type; notes) | Constraints / indexes |
|-------|-----------------------|-----------------------|
| `users` | `id`; `email` (str 320, lower-cased); `display_name` (str 120); `password_hash` (str); `status` (str: `active`\|`disabled`, default `active`); `created_at` | UNIQUE(`email`) |
| `workspaces` | `id`; `name` (str 80); `owner_user_id` FK users RESTRICT; `created_at` | IX(`owner_user_id`) |
| `workspace_members` | `workspace_id` FK workspaces CASCADE; `user_id` FK users CASCADE; `role` (str: viewer\|editor\|admin\|owner); `created_at` | PK(`workspace_id`,`user_id`); IX(`user_id`); CHECK role |
| `db_connections` | `id`; `workspace_id` FK CASCADE; `display_name` (str 120); `dialect` (str, `postgres`); `target_key` (str 64); `encrypted_secret_ref` (text; Fernet-encrypted reference such as `env:TARGET_*`, never a password); `status` (str: healthy\|unreachable\|unknown); `last_checked_at` (nullable); `created_by` FK users SET NULL; `created_at` | UNIQUE(`workspace_id`,`display_name`); IX(`workspace_id`) |
| `schema_snapshots` | `id`; `connection_id` FK CASCADE; `version` (int); `captured_at`; `schema_json_hash` (str 80); `schema_json` (JSONB: the `schemas` array); `table_count` (int); `column_count` (int) | UNIQUE(`connection_id`,`version`); IX(`connection_id`,`captured_at`) |
| `query_drafts` | `id`; `workspace_id` FK CASCADE; `connection_id` FK SET NULL; `user_id` FK users CASCADE; `conversation_id` (str 36); `parent_draft_id` FK query_drafts SET NULL; `source` (str: ai\|image, default ai); `prompt` (text); `sql_text` (text, nullable; validated SQL only); `candidate_sql` (text, nullable); `dialect` (str); `mode` (str); `status` (str: ready\|clarification_required\|rejected\|refused); `validation_state` (str: passed\|requires_approval\|failed\|skipped); `response_json` (JSONB: full `SqlDraft` response); `model_name` (str); `prompt_version` (str); `latency_ms` (int); `input_tokens` (int, nullable); `output_tokens` (int, nullable); `schema_version` (int); `created_at` | IX(`workspace_id`,`created_at`); IX(`user_id`,`created_at`); IX(`conversation_id`) |
| `query_runs` | `id`; `workspace_id` FK CASCADE; `connection_id` FK SET NULL; `draft_id` FK query_drafts SET NULL; `approval_id` (str 36, nullable; no FK to avoid a cycle); `actor_id` FK users SET NULL; `run_type` (str); `source` (str); `statement_type` (str, nullable); `status` (str); `sql_text` (text, nullable); `query_hash` (str 80); `prompt` (text, nullable); `tables_used` (JSONB list); `column_names` (JSONB list); `row_count` (int, nullable); `truncated` (bool); `truncation_reason` (str, nullable); `duration_ms` (int, nullable); `error_code` (str, nullable); `error_message` (text, nullable); `policy_json` (JSONB, nullable); `created_at` | IX(`workspace_id`,`created_at`); IX(`actor_id`,`created_at`); IX(`status`); IX(`query_hash`) |
| `approvals` | `id`; `workspace_id` FK CASCADE; `connection_id` FK SET NULL; `draft_id` FK query_drafts SET NULL; `query_run_id` FK query_runs SET NULL; `kind` (str, `mutation`); `requested_by` FK users SET NULL; `purpose` (text); `statement_type` (str); `target_table` (str); `sql_text` (text; display SQL); `payload_json` (JSONB: `{"mutation": MutationRequest, "parameterized_sql", "parameters"}`); `mutation_hash` (str 80); `risk` (str); `risk_reasons` (JSONB list); `affected_rows_estimate` (int, nullable); `schema_version` (int); `status` (str: pending\|executed\|failed\|rejected\|cancelled\|unknown); `reviewer_id` FK users SET NULL; `decision` (str: approved\|rejected, nullable); `decision_reason` (text, nullable); `decided_at` (nullable); `executed_at` (nullable); `affected_rows` (int, nullable); `rolled_back` (bool, nullable); `error_message` (text, nullable); `created_at` | IX(`workspace_id`,`status`,`created_at`); IX(`requested_by`) |
| `uploaded_assets` | `id`; `workspace_id` FK CASCADE; `uploaded_by` FK users SET NULL; `kind` (str: image\|import); `object_key` (str; path relative to `UPLOAD_DIR`); `file_name` (str 255; sanitized original name); `file_type` (str; sniffed MIME or csv/xlsx); `size_bytes` (int); `width` (int, nullable); `height` (int, nullable); `checksum` (str 80; `sha256:<hex>` of stored bytes); `retention_until`; `created_at` | IX(`workspace_id`,`created_at`); IX(`retention_until`) |
| `image_proposals` | `id`; `asset_id` FK uploaded_assets CASCADE; `workspace_id` FK CASCADE; `connection_id` FK SET NULL; `created_by` FK users SET NULL; `source_type` (str); `proposal_json` (JSONB: current `ProposalBody`); `original_proposal_json` (JSONB: model output as first normalized); `confidence_summary` (JSONB); `review_state` (str: draft\|approved\|rejected); `ddl_json` (JSONB, nullable: last `DdlPreview`); `ddl_hash` (str 80, nullable); `execution_json` (JSONB, nullable); `model_json` (JSONB: `ModelInfo`); `decided_by` FK users SET NULL; `decided_at` (nullable); `decision_reason` (text, nullable); `run_id` (str 36, nullable); `created_at`; `updated_at` | IX(`workspace_id`,`created_at`); IX(`asset_id`) |
| `audit_events` | `id`; `workspace_id` FK workspaces SET NULL (nullable); `actor_id` FK users SET NULL (nullable); `event_type` (str 64); `outcome` (str: success\|denied\|error); `target_type` (str, nullable); `target_id` (str, nullable); `summary` (text); `metadata_json` (JSONB); `prev_hash` (str 80, nullable); `event_hash` (str 80); `created_at`; `seq` (bigint identity, unique: insertion order, assigned under the per-chain advisory lock; the chain is read and verified in `seq` order, never by timestamp) | IX(`workspace_id`,`created_at`); IX(`workspace_id`,`seq`); IX(`actor_id`,`created_at`); IX(`event_type`); IX(`outcome`) |
| `sandbox_tables` | `id`; `workspace_id` FK CASCADE; `target_key` (str); `table_name` (str); `source` (str: image\|import); `created_by` FK users SET NULL; `created_at` | UNIQUE(`target_key`,`table_name`); IX(`workspace_id`) |
| `saved_queries` | `id`; `workspace_id` FK CASCADE; `connection_id` FK SET NULL; `owner_id` FK users SET NULL; `name` (str 120); `description` (text, nullable); `sql_text` (text); `tags` (JSONB list); `created_at`; `updated_at` | UNIQUE(`workspace_id`,`name`); IX(`workspace_id`) |

Import previews use `uploaded_assets` with `kind="import"`; the parsed metadata
needed at commit is re-derived from the stored file (`import_id` = asset id,
expiry = `created_at + 2h`).

---

## 6. Configuration keys

Read by `app.core.config.Settings` from the process environment and the repo-root
`.env`. Attribute names are the lower-case key. `.env.example` lists all of them
with placeholders only.

| Key | Default | Purpose |
|-----|---------|---------|
| `APP_ENV` | `local` | `local` \| `test` \| `production` |
| `APP_SECRET_KEY` | `change-me-in-local-only` | JWT signing; Fernet key derivation for secret refs. A placeholder value (the default, empty, or the old Compose placeholder) is never used to sign: outside production, embedded and explicit-URL modes replace it with a random key generated once in `<QF_DATA_DIR>/app_secret.key`; `APP_ENV=production` and managed mode refuse to start (role passwords are derived from the key). |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8000` | Used by `infra/scripts/run_local.py` |
| `JWT_ACCESS_TTL_MIN` | `720` | Access token lifetime |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated allowed origins |
| `LOG_LEVEL` | `INFO` | |
| `WEB_DIST_DIR` | `<repo>/apps/web/dist` | Built SPA served at `/` when the directory exists |
| `PLATFORM_DATABASE_URL` | (none) | `postgresql+psycopg://…/queryflow`; required unless embedded |
| `TARGET_READER_URL` | (none) | University DB as `queryflow_reader` |
| `TARGET_WRITER_URL` | (none) | University DB as `queryflow_writer` |
| `TARGET_OWNER_URL` | (none) | University DB as the owner role |
| `QF_EMBEDDED_PG` | `0` | `1` = start embedded pgserver and derive all four URLs |
| `QF_ADMIN_DATABASE_URL` | (none) | devops addition. Managed single-instance mode: admin URL of one PostgreSQL instance (role with CREATEDB + CREATEROLE). With `QF_EMBEDDED_PG=0`, startup provisions the `university` database and the reader/writer roles inside it (`app.db.bootstrap.provision_managed`) and derives whichever of the four URLs are not set. Requires a non-default `APP_SECRET_KEY`. See `docs/DEPLOYMENT.md` |
| `QF_DATA_DIR` | `<repo>/.qf-data` | Embedded PG data, generated role passwords, default upload root |
| `QF_SEED_DEMO` | `1` | Seed demo/viewer accounts and "Demo Workspace" when missing |
| `MODEL_PROVIDER` | `gemini` | Provider adapter name |
| `MODEL_API_KEY` | (empty) | Provider key; server-side only |
| `GEMINI_MODEL` | `gemini-flash-latest` | Text model id |
| `GEMINI_VISION_MODEL` | (falls back to `GEMINI_MODEL`) | Vision model id |
| `GEMINI_API_BASE` | `https://generativelanguage.googleapis.com/v1beta` | REST base URL |
| `GEMINI_FALLBACK_MODEL` | `gemini-flash-lite-latest` | be-ai addition. Used only when the main model answers 429 with a per-day quota violation; empty disables it. The response's `model.model` names the model that answered |
| `MODEL_TIMEOUT_S` | `90` | Per model call (raised from 45 by be-ai: measured `gemini-flash-latest` calls take 15-70 s) |
| `AI_RATE_LIMIT_PER_MIN` | `30` | Per user, AI + image routes |
| `UPLOAD_MAX_MB` | `10` | Image upload size cap |
| `UPLOAD_MAX_PIXELS` | `40000000` | Decoded pixel cap |
| `UPLOAD_DIR` | `<QF_DATA_DIR>/uploads` | Private storage root |
| `RETAIN_UPLOADS_DAYS` | `30` | `retention_until` for assets |
| `RETAIN_SQL_TEXT` | `1` | Store SQL text in runs (`0` = hash only) |
| `RETAIN_PROMPTS` | `1` | Store prompts in drafts/runs |
| `SQL_STATEMENT_TIMEOUT_MS` | `5000` | |
| `SQL_LOCK_TIMEOUT_MS` | `2000` | |
| `SQL_MAX_ROWS` | `200` | Row cap for `/sql/execute` |
| `SQL_MAX_RESULT_BYTES` | `2000000` | Serialized result byte cap |
| `SQL_MAX_QUERY_CHARS` | `20000` | SQL text size limit |
| `TABLE_PAGE_SIZE_MAX` | `200` | Data browser page cap |
| `EXPORT_MAX_ROWS` | `5000` | Table CSV export cap |
| `IMPORT_MAX_MB` | `5` | CSV/XLSX size cap |
| `IMPORT_MAX_ROWS` | `5000` | Rows per import |

Frontend (Vite): `QF_API_PROXY` (shell environment variable read by `vite.config.ts`; dev proxy target, default
`http://127.0.0.1:8000`). The SPA always calls the relative path `/api/v1`.

---

## 7. TypeScript types and endpoint functions (`apps/web/src/lib/api`, fe-shell)

`types.ts` exports exactly these names. JSON field names are identical
(snake_case is kept; no case conversion layer).

```ts
export type WorkspaceRole = "viewer" | "editor" | "admin" | "owner";
export type RiskLevel = "low" | "medium" | "high";
export type PolicyStatus = "allowed" | "requires_approval" | "denied";
export type StatementType = "select" | "explain" | "insert" | "update" | "delete" | "create" | "alter" | "drop" | "truncate"
  | "grant" | "revoke" | "copy" | "call" | "do" | "set" | "other" | "unknown";
export type TruncationReason = "row_limit" | "byte_limit";
export type RunType = "select" | "explain" | "mutation" | "ddl" | "import";
export type RunStatus = "succeeded" | "failed" | "denied" | "timeout" | "rolled_back" | "unknown";
export type RunSource = "studio" | "ask" | "builder" | "history_replay" | "saved_query" | "image" | "data_browser" | "import";
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

export interface ApiErrorBody { error: { code: string; message: string; details: Record<string, unknown> } }
export interface Paginated<T> { items: T[]; total: number; page: number; page_size: number }
export interface ItemList<T> { items: T[] }
export interface UserRef { id: string; email: string; display_name: string }

// Auth / workspaces
export interface User { id: string; email: string; display_name: string; status: "active" | "disabled"; created_at: string }
export interface Workspace { id: string; name: string; owner_user_id: string; role: WorkspaceRole; member_count: number; created_at: string }
export interface WorkspaceMember { user_id: string; email: string; display_name: string; role: WorkspaceRole; joined_at: string }
export interface RegisterRequest { email: string; password: string; display_name?: string; workspace_name?: string }
export interface LoginRequest { email: string; password: string }
export interface MeResponse { user: User; workspaces: Workspace[]; default_workspace_id: string | null }
export interface AuthResponse extends MeResponse { access_token: string; token_type: "bearer"; expires_in: number }

// Connections / schema
export interface TargetInfo { target_key: string; display_name: string; dialect: "postgres"; database_name: string; description: string }
export type ConnectionStatus = "healthy" | "unreachable" | "unknown";
export interface Connection { id: string; workspace_id: string; display_name: string; dialect: "postgres"; target_key: string; database_name: string;
  status: ConnectionStatus; read_only_default: boolean; last_checked_at: string | null; last_schema_sync_at: string | null; schema_version: number | null;
  created_by: string | null; created_at: string }
export interface RoleCheck { ok: boolean; read_only: boolean; message: string | null }
export interface ConnectionTestResult { ok: boolean; target_key: string; database_name: string; server_version: string | null; latency_ms: number | null;
  roles: { reader: RoleCheck; writer: RoleCheck; owner: RoleCheck }; message: string }
export interface ConnectionHealth { connection_id: string; status: ConnectionStatus; latency_ms: number | null; server_version: string | null;
  reader_read_only: boolean | null; checked_at: string; message: string | null }
export interface SchemaColumn { name: string; type: string; nullable: boolean; default: string | null; is_primary_key: boolean; is_foreign_key: boolean;
  is_unique: boolean; is_identity: boolean; ordinal: number; comment: string | null }
export interface SchemaForeignKey { name: string; columns: string[]; ref_schema: string; ref_table: string; ref_columns: string[]; on_update: string; on_delete: string }
export interface SchemaUniqueConstraint { name: string; columns: string[] }
export interface SchemaCheckConstraint { name: string; definition: string }
export interface SchemaIndex { name: string; columns: string[]; unique: boolean; primary: boolean; definition: string }
export interface SchemaTable { schema: string; name: string; qualified_name: string; kind: "table" | "view"; comment: string | null; row_estimate: number | null;
  columns: SchemaColumn[]; primary_key: string[]; foreign_keys: SchemaForeignKey[]; unique_constraints: SchemaUniqueConstraint[];
  check_constraints: SchemaCheckConstraint[]; indexes: SchemaIndex[] }
export interface SchemaNamespace { name: string; tables: SchemaTable[] }
export interface SchemaSnapshot { id: string; connection_id: string; version: number; hash: string; captured_at: string; dialect: "postgres";
  table_count: number; column_count: number; schemas: SchemaNamespace[] }
export interface SchemaRefreshResult { changed: boolean; previous_version: number | null; snapshot: SchemaSnapshot }
export interface AppSettings { app_env: string; version: string; limits: Record<string, number | string[]>;
  model: { provider: string; text_model: string; vision_model: string; configured: boolean; prompt_version: string };
  retention: { store_sql_text: boolean; store_prompts: boolean; store_result_rows: false; upload_retention_days: number };
  security: { read_only_default: boolean; mutation_approval_required: boolean; ddl_target_schema: string; allowed_schemas: string[];
    arbitrary_hosts_allowed: boolean; supported_dialects: string[] } }

// SQL policy / execution
export interface PolicyCheck { name: string; passed: boolean; message: string }
export interface PolicyViolation { code: string; message: string; detail: Record<string, unknown> }
export interface PolicyResult { status: PolicyStatus; statement_type: StatementType; risk: RiskLevel; requires_approval: boolean; tables_used: string[];
  columns_used: string[]; normalized_sql: string; query_hash: string; has_where: boolean; checks: PolicyCheck[]; violations: PolicyViolation[];
  warnings: string[]; schema_version: number }
export interface ValidateRequest { connection_id: string; sql: string; mode?: "read_only" | "read_write" }
/** Sources a client may send to POST /sql/execute (the server sets data_browser / import itself). */
export type ExecuteSource = Exclude<RunSource, "data_browser" | "import">;
export interface ExecuteRequest { connection_id: string; sql: string; source?: ExecuteSource; draft_id?: string | null; max_rows?: number | null }
export interface ResultColumn { name: string; type: string }
export interface ExecutionLimits { max_rows: number; max_bytes: number; statement_timeout_ms: number }
export interface ExecuteResult { run_id: string; status: "succeeded"; statement_type: "select"; columns: ResultColumn[]; rows: JsonValue[][]; row_count: number;
  truncated: boolean; truncation_reason: TruncationReason | null; duration_ms: number; executed_at: string; limits: ExecutionLimits; policy: PolicyResult }
export interface ExplainRequest { connection_id: string; sql: string; analyze?: boolean }
export interface ExplainHint { severity: "info" | "warning"; title: string; detail: string; evidence: string }
export interface ExplainSummary { startup_cost: number | null; total_cost: number | null; plan_rows: number | null; node_types: string[]; relations: string[];
  analyzed: boolean; execution_time_ms: number | null; planning_time_ms: number | null }
export interface ExplainResult { run_id: string; plan: JsonValue; plan_text: string; summary: ExplainSummary; hints: ExplainHint[]; policy: PolicyResult; duration_ms: number }
export interface FormatResponse { sql: string }

// Tables / builder
export type FilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "starts_with" | "ends_with" | "in" | "is_null" | "is_not_null";
export interface TableFilter { column: string; op: FilterOp; value?: JsonValue }
export interface TableColumnRef { name: string; type: string; nullable: boolean; is_primary_key: boolean }
export interface TableRowsParams { connection_id: string; page?: number; page_size?: number; sort?: string; dir?: "asc" | "desc"; filters?: TableFilter[]; search?: string }
export interface TableRowsResponse { table: string; columns: TableColumnRef[]; primary_key: string[]; rows: JsonValue[][]; page: number; page_size: number;
  total_rows: number; has_more: boolean; sort: string | null; dir: "asc" | "desc"; filters: TableFilter[]; sql_preview: string; duration_ms: number }
export interface TableMeta { table: SchemaTable; row_count: number;
  referenced_by: { schema: string; table: string; columns: string[]; ref_columns: string[]; constraint: string }[];
  permissions: { can_browse: boolean; can_request_mutation: boolean; can_approve: boolean };
  editable: boolean; editable_reason: string | null; column_rules: { column: string; editable: boolean; reason: string | null }[] }
export type Aggregate = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
export interface BuilderColumnRef { table: string; column: string }
export interface BuilderColumn extends BuilderColumnRef { aggregate?: Aggregate | null; alias?: string | null }
export interface BuilderJoin { type: "inner" | "left"; table: string; on: { left: BuilderColumnRef; right: BuilderColumnRef }[] }
export interface BuilderFilter extends BuilderColumnRef { op: FilterOp; value?: JsonValue }
export type BuilderOrder = (BuilderColumnRef & { dir: "asc" | "desc" }) | { alias: string; dir: "asc" | "desc" };
export interface QueryBuilderRequest { connection_id: string; base_table: string; distinct?: boolean; columns: BuilderColumn[]; joins?: BuilderJoin[];
  filters?: BuilderFilter[]; group_by?: BuilderColumnRef[]; order_by?: BuilderOrder[]; limit?: number }
export interface QueryBuilderResponse { sql: string; policy: PolicyResult; tables_used: string[]; warnings: string[] }

// Mutations / approvals
export type MutationKind = "row_update" | "row_insert" | "row_delete" | "sql";
export interface MutationSpec { kind: MutationKind; table?: string; primary_key?: Record<string, JsonValue>; changes?: Record<string, JsonValue>;
  values?: Record<string, JsonValue>; sql?: string }
export interface MutationRequest extends MutationSpec { connection_id: string }
export interface MutationParameter { name: string; value: JsonValue; type: string }
export interface RowsPreview { columns: ResultColumn[]; rows: JsonValue[][]; truncated: boolean }
export interface MutationPreview { kind: MutationKind; statement_type: "insert" | "update" | "delete"; target_table: string; sql: string; parameterized_sql: string;
  parameters: MutationParameter[]; affected_rows_estimate: number | null; estimate_method: "exact_count" | "values_count" | "unavailable";
  risk: RiskLevel; risk_reasons: string[]; requires_typed_confirmation: boolean; confirmation_phrase: string | null; before_rows: RowsPreview;
  changes?: { column: string; before: JsonValue; after: JsonValue }[]; policy: PolicyResult; warnings: string[]; mutation_hash: string; schema_version: number }
export type ApprovalStatus = "pending" | "executed" | "failed" | "rejected" | "cancelled" | "unknown";
export interface ApprovalCreateRequest { workspace_id: string; connection_id: string; purpose: string; mutation: MutationSpec; mutation_hash: string; draft_id?: string | null }
export interface ApprovalSummary { id: string; workspace_id: string; connection_id: string | null; kind: "mutation"; status: ApprovalStatus;
  statement_type: "insert" | "update" | "delete"; target_table: string; sql: string; purpose: string; risk: RiskLevel; risk_reasons: string[];
  affected_rows_estimate: number | null; requires_typed_confirmation: boolean; confirmation_phrase: string | null; requested_by: UserRef | null;
  reviewer: UserRef | null; decision: "approved" | "rejected" | null; decision_reason: string | null; decided_at: string | null; executed_at: string | null;
  affected_rows: number | null; run_id: string | null; error_message: string | null; rolled_back: boolean | null; schema_version: number;
  draft_id: string | null; created_at: string }
export interface Approval extends ApprovalSummary { parameterized_sql: string; parameters: MutationParameter[]; preview: MutationPreview | null; preview_error: string | null }
export interface ApprovalDecisionRequest { reason?: string; confirmation_text?: string | null; expected_affected_rows?: number | null }
export interface ApprovalExecution { status: "succeeded" | "failed" | "unknown"; run_id: string | null; affected_rows: number | null; duration_ms: number | null;
  rolled_back: boolean | null; outcome_known: boolean; error: { code: string; message: string; pg_code?: string | null } | null }
export interface ApprovalExecutionResponse { approval: Approval; execution: ApprovalExecution }

// History / audit / saved queries
export interface RunSummary { id: string; workspace_id: string; connection_id: string | null; actor: UserRef | null; run_type: RunType; source: RunSource;
  statement_type: StatementType | null; status: RunStatus; sql_preview: string | null; query_hash: string; duration_ms: number | null; row_count: number | null;
  truncated: boolean; error_code: string | null; draft_id: string | null; approval_id: string | null; created_at: string }
export interface RunDetail extends RunSummary { sql_text: string | null; prompt: string | null; tables_used: string[]; column_names: string[];
  truncation_reason: TruncationReason | null; error_message: string | null;
  policy: { status: PolicyStatus; statement_type: StatementType; risk: RiskLevel; violations: string[] } | null;
  limits: ExecutionLimits; replayable: boolean; audit_events: AuditEvent[] }
export interface HistoryParams { workspace_id: string; status?: RunStatus; run_type?: RunType; source?: RunSource; search?: string; actor?: "me" | "all";
  from?: string; to?: string; page?: number; page_size?: number }
export type AuditOutcome = "success" | "denied" | "error";
export interface AuditEvent { id: string; workspace_id: string | null; actor: UserRef | null; event_type: string; outcome: AuditOutcome; target_type: string | null;
  target_id: string | null; summary: string; metadata: Record<string, JsonValue>; created_at: string }
export interface AuditParams { workspace_id: string; event_type?: string; outcome?: AuditOutcome; actor_id?: string; search?: string; from?: string; to?: string;
  page?: number; page_size?: number }
export interface SavedQuery { id: string; workspace_id: string; connection_id: string | null; name: string; description: string | null; sql_text: string;
  tags: string[]; owner: UserRef | null; created_at: string; updated_at: string }
export interface SavedQueryInput { workspace_id: string; connection_id?: string | null; name: string; description?: string | null; sql_text: string; tags?: string[] }
export type SavedQueryUpdate = Partial<Omit<SavedQueryInput, "workspace_id">>;

// Imports
export type ImportColumnType = "text" | "integer" | "bigint" | "numeric" | "boolean" | "date" | "timestamp" | "timestamptz";
export interface ImportColumnPreview { source_name: string; name: string; inferred_type: ImportColumnType; nullable: boolean; null_count: number; sample_values: (string | null)[] }
export interface ImportPreview { import_id: string; file_name: string; file_type: "csv" | "tsv" | "xlsx"; size_bytes: number; sheet_names: string[] | null;
  row_count: number; suggested_table_name: string; columns: ImportColumnPreview[]; sample_rows: (string | null)[][]; allowed_types: ImportColumnType[];
  warnings: string[]; expires_at: string }
export interface ImportColumnSpec { source_name: string; name: string; type: ImportColumnType; nullable: boolean; include: boolean }
export interface ImportCommitRequest { import_id: string; connection_id: string; table_name: string; columns: ImportColumnSpec[]; add_id_column?: boolean; confirm: true }
export interface ImportCommitResult { run_id: string; table: string; rows_inserted: number; duration_ms: number; rolled_back: boolean; ddl_sql: string; schema_version: number }

// AI
export interface ModelInfo { provider: string; model: string; prompt_version: string; latency_ms: number; input_tokens: number | null; output_tokens: number | null; attempts: number }
export interface IntentFilter { field: string; operator: string; value: JsonValue }
export interface SqlIntent { intent: "select" | "insert" | "update" | "delete" | "ddl" | "other"; entities: string[]; fields: string[]; filters: IntentFilter[];
  aggregations: { function: string; field: string }[]; group_by: string[]; order_by: { field: string; direction: "asc" | "desc" }[]; limit: number | null;
  assumptions: string[]; clarification_required: boolean }
export interface DraftValidation { status: "passed" | "requires_approval" | "failed" | "skipped"; checks: PolicyCheck[]; violations: PolicyViolation[] }
export type DraftStatus = "ready" | "clarification_required" | "rejected" | "refused";
export interface ExplanationStep { title: string; detail: string }
export interface SqlDraftRequest { workspace_id: string; connection_id: string; prompt: string; dialect?: "postgres"; mode?: "read_only" | "read_write";
  conversation_id?: string | null; parent_draft_id?: string | null; current_sql?: string | null }
export interface SqlDraft { draft_id: string; conversation_id: string; parent_draft_id: string | null; workspace_id: string; connection_id: string; prompt: string;
  language: string; dialect: "postgres"; mode: "read_only" | "read_write"; status: DraftStatus; sql: string | null; candidate_sql: string | null;
  explanation: string; explanation_steps: ExplanationStep[]; intent: SqlIntent; assumptions: string[]; clarification_required: boolean;
  clarification_question: string | null; clarification_options: string[]; tables_used: string[]; risk: RiskLevel; requires_approval: boolean;
  validation: DraftValidation; model: ModelInfo; schema_version: number; created_at: string }
export interface SqlExplanation { summary: string; steps: ExplanationStep[]; tables_used: string[]; filters: string[]; joins: string[]; output_description: string;
  changes_data: boolean; warnings: string[]; policy: PolicyResult; model: ModelInfo }

// Images / proposals
export type ImageSourceType = "erd" | "table_screenshot" | "sql_task" | "handwritten" | "unknown";
export type Cardinality = "one_to_one" | "one_to_many" | "many_to_one" | "many_to_many";
export interface Asset { id: string; workspace_id: string; kind: "image" | "import"; file_name: string; file_type: string; size_bytes: number; width: number | null;
  height: number | null; checksum: string; scan_status: "not_scanned"; retention_until: string; created_by: string | null; created_at: string; content_url: string }
export interface ProposalAttribute { name: string; type_hint: string; key: "primary" | "foreign" | "unique" | null; nullable: boolean; confidence: number;
  references: { entity: string; attribute: string } | null }
export interface ProposalEntity { name: string; confidence: number; attributes: ProposalAttribute[] }
export interface ProposalRelationship { from_entity: string; to_entity: string; from_attribute: string | null; to_attribute: string | null; cardinality: Cardinality; confidence: number }
export interface ProposalBody { source_type: ImageSourceType; entities: ProposalEntity[]; relationships: ProposalRelationship[]; warnings: string[];
  task_text: string | null; sample_rows: { columns: string[]; rows: (string | null)[][] } | null }
export interface ConfidenceSummary { overall: number; min: number; low_confidence_count: number; threshold: number }
export interface DdlStatement { kind: "create_table" | "add_foreign_key"; target: string; sql: string }
export interface DdlPreview { proposal_id: string; target_schema: "sandbox"; dialect: "postgres"; ddl_sql: string; statements: DdlStatement[]; tables: string[];
  summary: string; validation: { status: "passed" | "failed"; checks: PolicyCheck[]; violations: PolicyViolation[] };
  conflicts: { table: string; reason: string }[]; warnings: string[]; executable: boolean; confirmation_phrase: string; risk: RiskLevel; risk_reasons: string[];
  ddl_hash: string; generated_at: string }
export interface DdlExecution { status: "succeeded" | "failed"; run_id: string | null; created_tables: string[]; statements_executed: number; duration_ms: number | null;
  rolled_back: boolean | null; schema_version: number | null; error: { code: string; message: string } | null }
export type ReviewState = "draft" | "approved" | "rejected";
export interface Proposal { id: string; asset_id: string; workspace_id: string; connection_id: string | null; review_state: ReviewState; source_type: ImageSourceType;
  dialect: "postgres"; target_schema: "sandbox"; proposal: ProposalBody; confidence_summary: ConfidenceSummary; ddl: DdlPreview | null; model: ModelInfo;
  created_by: UserRef | null; created_at: string; updated_at: string; decided_by: UserRef | null; decided_at: string | null; decision_reason: string | null;
  execution: DdlExecution | null }
export interface ProposalSummary { id: string; asset_id: string; workspace_id: string; connection_id: string | null; review_state: ReviewState; source_type: ImageSourceType;
  entity_count: number; relationship_count: number; confidence_summary: ConfidenceSummary; file_name: string; created_by: UserRef | null; created_at: string; updated_at: string }
export interface ImageAnalysisResponse { asset: Asset; proposal: Proposal }
export interface ProposalApproveRequest { confirmation_text: string; ddl_hash: string; reason?: string }
export interface ProposalApproveResponse { proposal: Proposal; execution: DdlExecution }

// Health
export interface HealthResponse { status: "ok"; service: string; version: string; env: string; time: string }
```

`endpoints.ts` exports one function per route (all return Promises of the
response type; `P` = `Paginated`, `L` = `ItemList`):

```ts
// auth / workspaces
register(body: RegisterRequest): AuthResponse            login(body: LoginRequest): AuthResponse            getMe(): MeResponse
listWorkspaces(): L<Workspace>                           createWorkspace(name: string): Workspace          getWorkspace(id): Workspace
listMembers(workspaceId): L<WorkspaceMember>             addMember(workspaceId, body: {email, role}): WorkspaceMember
updateMemberRole(workspaceId, userId, role): WorkspaceMember                                              removeMember(workspaceId, userId): void
// connections / schema / settings
listTargets(): L<TargetInfo>                             listConnections(workspaceId): L<Connection>
testConnection(body: {workspace_id, target_key}): ConnectionTestResult
createConnection(body: {workspace_id, target_key, display_name}): Connection
renameConnection(id, display_name): Connection           deleteConnection(id): void                        getConnectionHealth(id): ConnectionHealth
getSchema(connectionId): SchemaSnapshot                  refreshSchema(connectionId): SchemaRefreshResult  getSettings(): AppSettings
// sql
validateSql(body: ValidateRequest): PolicyResult         executeSql(body: ExecuteRequest): ExecuteResult
explainSql(body: ExplainRequest): ExplainResult          formatSql(sql: string): FormatResponse
// tables / builder
getTableRows(table: string, params: TableRowsParams): TableRowsResponse     // serializes filters with JSON.stringify
getTableMeta(table: string, connectionId: string): TableMeta
exportTableCsv(table: string, params: Omit<TableRowsParams, "page" | "page_size">): Blob
buildQuery(body: QueryBuilderRequest): QueryBuilderResponse
// mutations / approvals
previewMutation(body: MutationRequest): MutationPreview  createApproval(body: ApprovalCreateRequest): Approval
listApprovals(params: {workspace_id, status?, page?, page_size?}): P<ApprovalSummary>                    getApproval(id): Approval
approveApproval(id, body: ApprovalDecisionRequest): ApprovalExecutionResponse
rejectApproval(id, reason: string): Approval             cancelApproval(id): Approval
// history / audit / saved queries
listHistory(params: HistoryParams): P<RunSummary>        getRun(runId): RunDetail                          listAuditEvents(params: AuditParams): P<AuditEvent>
listSavedQueries(params: {workspace_id, search?, tag?}): L<SavedQuery>      getSavedQuery(id): SavedQuery
createSavedQuery(body: SavedQueryInput): SavedQuery      updateSavedQuery(id, body: SavedQueryUpdate): SavedQuery                     deleteSavedQuery(id): void
// imports
previewImport(form: FormData): ImportPreview             commitImport(body: ImportCommitRequest): ImportCommitResult
// ai
createSqlDraft(body: SqlDraftRequest): SqlDraft          regenerateSqlDraft(draftId, feedback?: string): SqlDraft
listSqlDrafts(params: {workspace_id, conversation_id?, page?, page_size?}): P<SqlDraft>                  getSqlDraft(draftId): SqlDraft
explainSqlText(body: {connection_id, sql, language?}): SqlExplanation
// images / proposals
analyzeImage(form: FormData): ImageAnalysisResponse      getAssetBlob(assetId): Blob
listProposals(params: {workspace_id, review_state?, page?, page_size?}): P<ProposalSummary>              getProposal(id): Proposal
updateProposal(id, proposal: ProposalBody): Proposal     previewProposalDdl(id): DdlPreview
approveProposal(id, body: ProposalApproveRequest): ProposalApproveResponse                               rejectProposal(id, reason: string): Proposal
// health
getHealth(): HealthResponse
```
Table names in paths are passed through `encodeURIComponent`.
