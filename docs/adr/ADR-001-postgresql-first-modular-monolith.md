# ADR-001: PostgreSQL-first modular monolith

- Status: Accepted
- Date: 2026-12-05
- Deciders: the QueryFlow team (everyone working on the prototype follows it)
- Plan references: sections 4, 7, 8.2, 13.1, 13.2 (task 1)

## Context

QueryFlow turns plain-language questions and pictures of table designs into SQL
that a person can review, and runs it under strict controls. The first release
is a university DBMS project built by a small team working in parallel. It has
to be believable on safety (plan 7.1: "the model proposes, the backend
validates, the database enforces, the user approves"), and it has to actually
run on a laptop and in a single container.

What pushed us toward this decision:

1. Safety logic (parse, ground, authorize, limit, audit) must sit in ONE place
   that every execution path goes through. Spreading it across network services
   multiplies the ways a path can skip it.
2. SQL dialects differ in syntax, catalogs and permission semantics. Each dialect
   needs its own policy fixtures before it can be trusted.
3. Arbitrary remote database connections create SSRF and credential-theft paths
   that the MVP has no budget to defend.
4. The team is small; operational overhead (queues, service mesh, per-service
   deploys) would consume the schedule without improving the demo.

## Decision

1. **Modular monolith.** One FastAPI process (`services/api`) containing clearly
   separated service packages: `schema`, `connections`, `audit`, `sql_policy`,
   `execution`, `mutations`, `imports`, `ai`, `images`. Packages talk through the
   Python interfaces fixed in `docs/API.md` section 4, never by reaching into each
   other's internals. The same process serves the built React SPA in production.
2. **PostgreSQL only.** The platform metadata store and the only supported target
   dialect are PostgreSQL. SQLGlot always parses with `dialect="postgres"`.
   A `dialect` field exists on connections and drafts so a later connector is an
   additive change, but any value other than `postgres` is rejected today.
3. **Two logically separate databases.** `queryflow` (platform metadata) and
   `university` (target). They never share a schema and the platform never
   stores target rows.
4. **Three target roles, chosen by the server per operation.**
   `queryflow_reader` (SELECT only, `default_transaction_read_only=on`) for all
   reads; `queryflow_writer` (INSERT/UPDATE/DELETE only) for approved mutations;
   the owner role only for schema introspection bootstrap and approved DDL, which
   is confined to the `sandbox` schema.
5. **Preconfigured targets only.** A connection profile references a server-side
   `target_key`. No host, port, user, password or URL is ever accepted from a
   client or returned to one.
6. **The query assistant service only proposes.** Its adapter (`services.ai`)
   returns JSON. It has no database handle and no tools, and its output goes
   through exactly the same SQLGlot policy gate as hand-written SQL.
7. **Synchronous request handling.** Route handlers are plain `def` functions run
   in FastAPI's threadpool with synchronous SQLAlchemy/psycopg and `httpx.Client`.
   No job queue; strict timeouts instead.
8. **Two run modes.** Explicit database URLs from the environment (Docker Compose
   or hosted), or `QF_EMBEDDED_PG=1`, which starts an embedded PostgreSQL 16
   (`pgserver`) under `QF_DATA_DIR` and provisions both databases, roles and seed
   data automatically.

## Consequences

Positive:

- One policy gate, one audit writer, one deployable; a new route cannot bypass
  validation without visibly importing around it.
- The database remains the final authority: even a policy-gate bug cannot write
  through the reader role or create objects outside `sandbox`.
- Local setup is one command; the same image deploys to any container host.
- Parallel work is possible because module boundaries are file-level ownership
  boundaries (see `docs/ARCHITECTURE.md` section 6).

Negative / accepted trade-offs:

- No MySQL/SQLite support (F-023 is out of scope). Adding one requires a new
  introspection adapter, dialect-specific policy fixtures and role bootstrap.
- Vertical scaling only. Calls to the query assistant service hold a worker thread for their duration;
  acceptable for a demo, revisit with a queue if concurrency grows.
- In-process rate limiting and a local upload directory are single-node designs.
- Approved DDL is limited to creating new tables in `sandbox`; QueryFlow cannot
  alter or drop existing objects by design.

## Alternatives considered

- **Microservices (policy, execution and the query assistant adapter as separate services):** rejected;
  adds network trust boundaries and deployment cost with no MVP benefit.
- **Multi-dialect from day one via SQLGlot transpilation:** rejected; transpiled
  SQL is not proof of equivalent permission behaviour.
- **User-supplied connection strings:** rejected for the MVP (SSRF, credential
  custody). A later release should use an outbound customer-side connector.
- **Letting the query assistant service call an execution tool:** rejected outright (plan 5.5).

## Revisit when

- A second dialect is funded, or
- an external (non-preconfigured) database must be reached, or
- slow diagram reading or slow answers from the query assistant service require background jobs.
