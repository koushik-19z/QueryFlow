"""Smoke test for a running QueryFlow instance (standard library only).

    python .github/scripts/compose_smoke.py http://127.0.0.1:8000

Checks readiness, the built web app, the seeded demo login, the live schema, a
bounded SELECT through the reader role, that DROP TABLE is denied by the policy
gate, that DML is not executed directly, and that the viewer cannot request
writes. With MODEL_PROVIDER=mock it also checks a text-to-SQL draft.
Exits non-zero on the first failed check."""

from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000").rstrip("/")
API = BASE + "/api/v1"
# Seeded local test accounts (documented in README.md).
DEMO = {"email": "demo@queryflow.test", "password": "demo-password-123"}
VIEWER = {"email": "viewer@queryflow.test", "password": "viewer-password-123"}


def call(method: str, url: str, body: dict | None = None, token: str | None = None) -> tuple[int, object]:
    request = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None)
    if body is not None:
        request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            raw = response.read()
            is_json = "json" in response.headers.get("content-type", "")
            return response.status, json.loads(raw) if is_json else raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            return error.code, json.loads(raw)
        except ValueError:
            return error.code, raw.decode("utf-8", "replace")


def check(name: str, condition: bool, detail: object = "") -> None:
    print(("ok   " if condition else "FAIL ") + name + (f"  -> {detail}" if not condition else ""), flush=True)
    if not condition:
        raise SystemExit(1)


def error_code(body: object) -> str | None:
    return body.get("error", {}).get("code") if isinstance(body, dict) else None


def main() -> None:
    status, ready = 0, None
    for _ in range(60):
        try:
            status, ready = call("GET", API + "/health/ready")
            if status == 200:
                break
        except OSError:
            pass
        time.sleep(2)
    check("readiness (platform DB, target reader, migrations)", status == 200, ready)

    status, page = call("GET", BASE + "/")
    check("web app served at /", status == 200 and isinstance(page, str) and '<div id="root">' in page, status)
    status, page = call("GET", BASE + "/studio")
    check("SPA fallback for client routes", status == 200 and isinstance(page, str) and "<html" in page, status)
    status, body = call("GET", API + "/auth/me")
    check("unauthenticated request is rejected", status == 401, status)

    status, login = call("POST", API + "/auth/login", DEMO)
    check("demo owner can sign in", status == 200 and "access_token" in login, status)
    token = login["access_token"]

    status, me = call("GET", API + "/auth/me", token=token)
    workspace = next((w for w in me.get("workspaces", []) if w["name"] == "Demo Workspace"), None)
    check("demo workspace present with role owner", bool(workspace) and workspace["role"] == "owner", me)

    status, connections = call("GET", f"{API}/connections?workspace_id={workspace['id']}", token=token)
    check("University (demo) connection present", status == 200 and len(connections["items"]) >= 1, connections)
    connection_id = connections["items"][0]["id"]

    status, schema = call("GET", f"{API}/connections/{connection_id}/schema", token=token)
    tables = {s["name"]: sorted(t["name"] for t in s["tables"]) for s in schema.get("schemas", [])}
    check("schema lists the four University tables",
          status == 200 and tables.get("public") == ["courses", "departments", "enrollments", "students"], tables)
    check("sandbox schema exists", "sandbox" in tables, tables)

    select = "SELECT student_name, cgpa FROM students ORDER BY cgpa DESC LIMIT 5"
    status, result = call("POST", API + "/sql/execute", {"connection_id": connection_id, "sql": select}, token)
    check("bounded SELECT runs through the reader role", status == 200 and len(result.get("rows", [])) == 5, result)

    status, body = call("POST", API + "/sql/execute", {"connection_id": connection_id, "sql": "DROP TABLE students"},
                        token)
    check("DROP TABLE is denied by the policy gate", status == 403 and error_code(body) == "POLICY_DENIED", body)

    status, body = call("POST", API + "/sql/execute",
                        {"connection_id": connection_id, "sql": "SELECT 1; SELECT 2"}, token)
    check("multiple statements are denied", status == 403, body)

    update = "UPDATE students SET cgpa = 4.00 WHERE student_id = 1"
    status, body = call("POST", API + "/sql/execute", {"connection_id": connection_id, "sql": update}, token)
    check("DML is not executed directly (approval required)",
          status == 409 and error_code(body) == "APPROVAL_REQUIRED", body)

    preview = {"connection_id": connection_id, "kind": "sql", "sql": update}
    status, body = call("POST", API + "/mutations/preview", preview, token)
    check("owner can preview a mutation (nothing is written)", status == 200, body)

    status, viewer_login = call("POST", API + "/auth/login", VIEWER)
    check("viewer can sign in", status == 200, status)
    status, body = call("POST", API + "/mutations/preview", preview, viewer_login["access_token"])
    check("viewer cannot preview a mutation", status == 403, body)

    status, settings = call("GET", API + "/settings", token=token)
    provider = settings.get("model", {}).get("provider") if isinstance(settings, dict) else None
    if provider == "mock":
        status, draft = call("POST", API + "/ai/sql-drafts", {
            "workspace_id": workspace["id"], "connection_id": connection_id, "dialect": "postgres",
            "mode": "read_only", "prompt": "Show the 10 students with the highest CGPA in CSE",
        }, token)
        check("text-to-SQL draft (mock provider) passes the gate",
              status == 201 and draft.get("status") == "ready" and bool(draft.get("sql")), draft)
    else:
        print(f"skip text-to-SQL draft (provider is {provider!r}, not the offline mock)", flush=True)

    print("All smoke checks passed.", flush=True)


if __name__ == "__main__":
    main()
