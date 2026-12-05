# QueryFlow security model

This is our threat model for the prototype. It also states exactly what the
external query assistant service receives, and what QueryFlow stores and for
how long. It describes the code in this repository as it is now, including the
parts that are missing.

QueryFlow v0.1.0 is a prototype for demonstrations with seeded data, and nobody
outside the team has reviewed its security. Do not use it with real data. The
list of gaps is in [DEPLOYMENT.md](DEPLOYMENT.md#production-readiness).

- [The rule](#the-rule)
- [Assets and actors](#assets-and-actors)
- [Trust boundaries](#trust-boundaries)
- [Execution policy](#execution-policy)
- [Database roles](#database-roles)
- [Threats and mitigations](#threats-and-mitigations)
- [What the query assistant service receives](#what-the-query-assistant-service-receives)
- [Data retention](#data-retention)
- [Secrets](#secrets)
- [Residual risks and known gaps](#residual-risks-and-known-gaps)
- [Reporting a vulnerability](#reporting-a-vulnerability)

## The rule

The query assistant service only suggests SQL. The backend parses and
authorizes it. The database enforces its own permissions. A person approves any
change. We do not trust any single one of these layers to be enough on its own.

In the tables below, "the model" means that external service (Google Gemini
API, or the offline `mock` provider in tests and demos).

## Assets and actors

| Asset | Where it lives | Why it matters |
|-------|----------------|----------------|
| Target data (University demo) | Target database `university` | The data users query and, with approval, change |
| Platform data | Platform database | Accounts, password hashes, workspaces, prompts, SQL history, approvals, audit trail |
| Database credentials | Server environment only | The reader, writer and owner connection strings |
| Model API key | Server environment only | Billing and quota |
| JWT signing key (`APP_SECRET_KEY`) | Server environment only | Forging sessions; in managed mode also derives the target role passwords |
| Uploaded images and import files | Private directory on the server | May contain anything a user uploads |

| Actor | Trust |
|-------|-------|
| Anonymous internet user | None. Can reach `/login`, `/register`, health endpoints and static files |
| Authenticated user | Trusted only for the workspaces they belong to, at their role |
| Workspace viewer / editor / admin / owner | Read / request changes / approve changes and DDL / same plus ownership |
| The language model | Untrusted. Its output is data that must pass the same checks as user input |
| Uploaded content, prompts, schema comments, imported files | Untrusted data, never instructions |
| Server operator | Fully trusted (holds every secret) |

## Trust boundaries

| # | Boundary | Control |
|---|----------|---------|
| 1 | Browser → API | Everything from the client is untrusted. Role, workspace, connection, statement classification and "is this safe" are recomputed on the server for every request. Request bodies are strict Pydantic models (unknown fields rejected). |
| 2 | API → model provider | Only the prompt, minimal schema metadata, SQL to explain, and uploaded image bytes. The model has no tools. |
| 3 | Model → policy gate | Model output must match a JSON schema and is then validated as untrusted SQL or proposal data. A draft that fails the gate is returned without runnable SQL. |
| 4 | API → target database | The server picks the database role from the operation, never from the request. Limits are set per transaction. |
| 5 | Inside the target database | Native privileges: the reader cannot write, the writer cannot run DDL, nobody but the owner can create objects. |
| 6 | Human approval | Mutations and DDL run only after an admin or owner approves; typed confirmation for high-risk changes and all DDL. |

## Execution policy

Enforced in `services/api/app/services/sql_policy` on the parsed SQLGlot syntax
tree. Regular expressions are not the security mechanism.

| Statement | Decision | Controls |
|-----------|----------|----------|
| `SELECT` (including `WITH ... SELECT`) | Allow | Reader role, READ ONLY transaction, `statement_timeout`, `lock_timeout`, row cap, byte cap, exactly one statement |
| `EXPLAIN` | Allow only around an allowed `SELECT` | `EXPLAIN ANALYZE` only of a SELECT, on the reader role |
| `INSERT`, `UPDATE`, `DELETE` | Requires approval | Editor or above may request. `UPDATE`/`DELETE` without `WHERE` are denied. Preview shows SQL, affected-row estimate and before-image. On approval: re-validated against the current schema, writer role, one transaction, affected-row guard, rollback on mismatch |
| `CREATE`, `ALTER` | Only through an approved image proposal or CSV/Excel import | Server-generated DDL from allow-listed identifiers and types, schema `sandbox` only, owner role, one transaction, typed confirmation, admin or owner |
| `DROP`, `TRUNCATE`, `GRANT`, `REVOKE`, `COPY`, `CALL`, `DO`, `SET`, transaction control, extension and file operations | Deny | |
| More than one statement | Deny | |
| Dangerous functions (`pg_read_file`, `pg_sleep`, `lo_*`, `dblink`, `pg_terminate_backend`, `set_config`, ...) | Deny | |
| System catalogs, `information_schema`, `pg_*` relations | Deny | |
| Unknown table or column | Deny | Every reference must resolve against the current schema snapshot |

The same gate runs for SQL typed in the editor, SQL written by the model, SQL
re-opened from history, and SQL generated by the visual builder. The client
never decides that a statement is safe. The suite has more than 770 policy
fixtures, including the mandatory negative cases of plan section 10.2.

Values in server-built statements (data browser filters, row forms, imports)
are bound parameters; identifiers and sort directions come from the schema
snapshot and fixed allow-lists.

## Database roles

| Role | Privileges | Used for |
|------|-----------|----------|
| `queryflow_reader` | `CONNECT`; `USAGE` on `public` and `sandbox`; `SELECT` on tables. `default_transaction_read_only = on` at role level. No superuser, createdb, createrole, inherit | Every read: query execution, EXPLAIN, table browsing, export, mutation previews, health checks |
| `queryflow_writer` | The above plus `INSERT`, `UPDATE`, `DELETE` and sequence `USAGE`. No DDL, no `TRUNCATE` | Approved mutations only |
| Owner role | Owns `public` and `sandbox` | Schema introspection, approved DDL in `sandbox`, the atomic import transaction |

`CREATE` on `public` is revoked from `PUBLIC`; all privileges on `sandbox` and on
the database are revoked from `PUBLIC` and re-granted explicitly
(`infra/sql/02-roles.sql`). Tests connect as each role and confirm the database
itself refuses writes for the reader and DDL for the writer, and that neither
target role can connect to the platform database.

How the owner role is realised depends on the deployment:

| Mode | Owner role | Platform isolation |
|------|-----------|--------------------|
| Embedded (local) | Dedicated non-superuser `db_owner` | Separate database, `CONNECT` revoked from `PUBLIC`. Local trust authentication on 127.0.0.1: role passwords are set but not checked, so any process of the same machine user can connect as any role, including the embedded superuser. Acceptable for a single-user development machine only |
| Docker Compose | `db_owner`, which is the superuser of the `university-db` container | Separate PostgreSQL server |
| Managed single instance | The provider's admin role, which also owns the platform database | Reader and writer cannot connect to the platform database (verified at every startup). The owner connection could, at the database level; only application policy confines it to `sandbox` DDL |

## Threats and mitigations

| Threat | Mitigation in this repository | Residual risk |
|--------|-------------------------------|---------------|
| **SQL injection** through filters, forms, imports | Bound parameters for values; identifiers quoted from the snapshot and allow-lists; user SQL is parsed, never concatenated | Bugs in server-side SQL builders; mitigated by the reader role for all reads |
| **Destructive or unauthorised SQL** from a user | Policy gate, role checks, approval workflow, least-privilege roles | A user with the admin or owner role can approve their own change request (single-reviewer model) |
| **Prompt injection** in a prompt, schema comment, image or imported file | Untrusted text is delimited, stripped of delimiter look-alikes and length-capped; the system prompt says it is data; the model has no tools; whatever it returns still passes the gate; image analysis reports instruction-like text as a warning | The model can still be talked into a wrong but harmless SELECT, or a misleading explanation. Review the SQL, not only the explanation |
| **Excessive model agency** | No execution tool, no shell, no file access, no secrets in context. Drafts are never run automatically; mutations never have a Run button | None beyond wrong suggestions |
| **Hallucinated tables or columns** | Every reference must resolve against the snapshot; one repair attempt, then the draft is returned as rejected with no runnable SQL | |
| **Broken authorization / cross-tenant access** | Every route resolves workspace membership and role on the server; unknown or foreign ids return 404; tests cover every route group with a foreign user and a viewer | All workspaces share one demo target database. The `public` demo tables are common to everyone. `sandbox` tables are isolated by an ownership registry (`sandbox_tables`): snapshots, the gate, browsing and the schema context sent with questions only include a workspace's own tables. This is application-level isolation; the database roles themselves can read every sandbox table |
| **Credential leak** | Database URLs and the model key exist only in server configuration; never in API responses, never sent to the model; logs redact registered secrets and credential-like keys; CLI commands print no connection strings | An operator with shell access sees them in the environment |
| **Arbitrary-host connections / SSRF** | Connections can only reference a preconfigured server-side target key. A host-like value is refused with `ARBITRARY_HOST_NOT_ALLOWED`. The only outbound call is to the configured model API base | `GEMINI_API_BASE` is operator-controlled configuration |
| **Expensive queries / denial of service** | Statement and lock timeouts, row and byte caps, SQL length cap, page-size caps, export and import row caps, per-user rate limits on question, explanation, image and connection-test routes, per-email login throttle | Limits are per process and in memory. No global concurrency limit; no rate limit on ordinary query routes; request bodies are size-checked only after upload (put a body limit on the reverse proxy) |
| **Malicious image upload** | Size cap, magic-byte sniffing, Pillow verification, dimension and pixel caps (decompression bombs), re-encode to PNG (drops metadata and trailing data), server-generated file names, private directory, served only through an authenticated route with `Content-Security-Policy: default-src 'none'; sandbox` and `nosniff` | No malware scanning (`scan_status` is always `not_scanned`) |
| **Malicious CSV / Excel import** | Extension and size checks, row cap, typed conversion on the server, identifiers normalised and allow-listed, new table in `sandbox` only, one transaction, admin or owner with typed confirmation | Spreadsheet formulas are not evaluated; cells without a cached value import as NULL |
| **Sensitive data in logs** | Result rows are never logged or stored; audit metadata passes through key-based redaction; request logs carry method, path, status, duration and user id only | Prompts and SQL text are stored in the platform database by default (see retention) |
| **Session theft** | Short-lived signed JWT sent as a bearer header (no cookies, so no CSRF surface); kept in `sessionStorage`; `X-Frame-Options: DENY`, `nosniff`, `no-referrer` | No token revocation before expiry; no Content-Security-Policy on the web app itself; an XSS bug would expose the token |
| **Weak passwords / account takeover** | bcrypt hashes; login throttle of 20 attempts per minute per email | No MFA, no lockout, no password reset, no email verification. Demo accounts have public passwords when `QF_SEED_DEMO=1` |
| **Tampering with history** | `audit_events` is append-only in application code and hash-chained per workspace (`event_hash = sha256(prev_hash + event)`) in the order of an identity column assigned under a per-chain lock, with a verification helper | Tamper-evident, not tamper-proof: someone with platform database write access can rewrite the chain |
| **Stale schema** | Approvals and DDL re-validate against the current snapshot; a changed schema or a changed affected-row count stops the approval | |
| **Unknown outcome of a write** | Rollback is reported only when the driver confirmed it; a lost connection during commit is recorded as `unknown` and is not retried | The lost-connection path has no automated test |

## What the query assistant service receives

QueryFlow calls the Google Generative Language REST API (`generateContent`,
JSON output constrained by a response schema) over HTTPS with the key in the
`x-goog-api-key` header. With `MODEL_PROVIDER=mock` nothing leaves the server.

**Sent**

| Feature | Content sent |
|---------|--------------|
| Ask QueryFlow (question to SQL) | The system instructions; your prompt; earlier turns of the same conversation (your prompts, the SQL drafted, clarifying questions); the SQL currently being refined, when the request carries it; the mode (read-only or change request); schema metadata for the relevant tables: schema and table names, column names and types, nullability, primary, unique and foreign keys, and table/column comments marked as untrusted text. Up to 14 tables are sent whole; for larger schemas the best-matching tables and their foreign-key neighbours |
| Repair attempt | The above plus the rejected candidate and the gate's violation messages |
| Try again (regenerate) | The above plus your feedback text |
| Plain-English explanation | The SQL statement, the schema metadata for it, and the reply language |
| Diagram to tables | The uploaded image after re-encoding to PNG (metadata stripped), the source-type hint and your notes |

**Never sent**

- Table rows, query results, result previews, EXPLAIN output.
- Database credentials, connection strings, host names, the JWT, API keys.
- Tables outside the snapshot you are authorised for (only `public` and
  `sandbox`; no system catalogs).
- Platform data: other users, other workspaces, audit events.
- Files you import through CSV/Excel import.

One caveat: whatever is visible in an image you upload is sent, including any
data rows in a table screenshot. For a table screenshot the model is asked to
transcribe up to ten sample rows so you can check the inferred types.

How the provider handles what it receives is governed by the terms of the API
key you use. Review Google's current data-use terms for your key type before
sending anything sensitive; free-tier and paid usage can differ.

**Recorded about each model call:** provider, model id, prompt template version,
latency, token counts, attempts and the validation outcome. Not the key, and not
the prompt text in logs.

## Data retention

| Data | Stored | Default | Control |
|------|--------|---------|---------|
| Accounts | Email, display name, bcrypt hash | Until deleted in the database | No self-service deletion |
| Prompts | `query_drafts`, `query_runs` | Kept | `RETAIN_PROMPTS=0` stores an empty prompt (conversation follow-ups then lose context) |
| SQL text | `query_drafts`, `query_runs`, `saved_queries`, `approvals` | Kept | `RETAIN_SQL_TEXT=0` keeps only the SHA-256 hash in run history. Drafts, saved queries and approval requests still hold their SQL because it is the object itself |
| Model responses | Draft JSON (intent, explanation, validation) | Kept with the draft | |
| Query results | **Never stored.** Runs keep row count, column names, duration, status | | |
| Approval requests | The requested change, including the new values, purpose and decision | Kept | Before-images are recomputed live and not stored |
| Uploaded images | Re-encoded PNG in `UPLOAD_DIR/<workspace>/` plus a metadata row | Readable for 30 days | `RETAIN_UPLOADS_DAYS`. After that the API refuses to serve the image; the file itself is deleted the next time that workspace uploads an image. There is no background job |
| Image proposals | Proposal JSON, review state, generated DDL | Kept | |
| Import uploads | Parsed file as JSON in `UPLOAD_DIR` | 2 hours, single use | Removed on commit or when the workspace next previews an import |
| Audit events | Actor, type, outcome, target, redacted metadata, hash chain | Kept indefinitely | No pruning tool |
| Application logs | stdout | Not stored by QueryFlow | Host's log retention |
| Browser | JWT in `sessionStorage`; theme, last workspace and connection, open editor tabs (SQL text) in `localStorage`; query-builder state in `sessionStorage` | Until sign-out, tab close or manual clearing | No result rows and no credentials are stored in the browser |

There is no data export or erase feature. Deleting a deployment's platform
database and upload directory removes everything QueryFlow holds.

## Secrets

| Secret | Source | Notes |
|--------|--------|-------|
| `MODEL_API_KEY` | Environment / `.env` | Never logged, never returned by any route (`/settings` reports only whether it is configured) |
| `APP_SECRET_KEY` | Environment; generated under `QF_DATA_DIR` in embedded mode | Known placeholders are never used: outside production, embedded and explicit-URL (Compose) modes generate a random key in `<QF_DATA_DIR>/app_secret.key` instead; `APP_ENV=production` and managed mode refuse to start |
| Database URLs | Environment, or derived in memory (embedded and managed mode) | Never written to disk by the app; never stored on connection rows (a connection row holds an encrypted reference to a server-side target key, not a password) |
| Embedded role passwords | `QF_DATA_DIR/secrets.json` | Local development only |
| Managed-mode role passwords | Derived with HMAC-SHA256 from `APP_SECRET_KEY` | Re-applied at each start; rotate by rotating the key |
| Compose passwords | `docker-compose.yml`, `infra/sql/02-roles.sql` | Local-only placeholders, clearly marked |

`.env` is gitignored and excluded from the Docker build context. `.env.example`
contains placeholders only. The demo account passwords are public test values.

## Residual risks and known gaps

- No external review, no dependency or secret scanning in CI.
- Authentication is basic: no MFA, password reset, email verification, lockout
  or token revocation; registration is open to anyone who can reach the server.
- One shared demo target for all workspaces; no per-table or per-column
  permissions inside a target.
- An admin or owner can approve their own request.
- In managed single-instance mode the target owner role is also the platform
  database owner.
- In Docker Compose the target owner is that container's PostgreSQL superuser.
- Rate limits and caches are per process; there is no global query concurrency
  limit.
- No malware scanning of uploads; no Content-Security-Policy or HSTS header for
  the web app (add at the reverse proxy).
- `/api/v1/docs` (Swagger UI) is enabled and loads its assets from a CDN.
- Audit events are tamper-evident only.
- Suggestions can be wrong. The explanation is only a description; the SQL
  itself and the server's check results are what count.

## Reporting a vulnerability

Open a private security advisory on the GitHub repository (Security → Report a
vulnerability) or contact the maintainers privately. Please do not open a public
issue for an undisclosed vulnerability.
