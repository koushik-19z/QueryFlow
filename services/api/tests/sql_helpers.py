"""Helpers shared by the be-sql integration tests (not a test module)."""

from __future__ import annotations

import io
import json
import uuid

API = "/api/v1"


def unique(prefix: str = "t") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


def drop_sandbox_table(name: str) -> None:
    """Test cleanup only: the application itself never drops tables."""
    from app.db.targets import get_target_engine

    with get_target_engine("university", "owner").begin() as conn:
        conn.exec_driver_sql(f'DROP TABLE IF EXISTS sandbox."{name}" CASCADE')
    from sqlalchemy import delete

    from app.db.session import session_scope
    from app.models import SandboxTable

    with session_scope() as db:  # the name is free again for every workspace
        db.execute(delete(SandboxTable).where(SandboxTable.table_name == name))


def refresh_schema(client) -> dict:
    response = client.post(f"/connections/{client.context['connection_id']}/schema/refresh", json={})
    assert response.status_code == 200, response.text
    return response.json()


def upload(client, content: bytes | str, file_name: str = "data.csv", **form) -> object:
    data = content.encode("utf-8") if isinstance(content, str) else content
    fields = {"workspace_id": client.context["workspace_id"], "connection_id": client.context["connection_id"]}
    fields.update({k: str(v) for k, v in form.items()})
    return client.post("/imports/csv/preview", data=fields,
                       files={"file": (file_name, io.BytesIO(data), "application/octet-stream")})


def commit_body(client, preview: dict, table: str, **overrides) -> dict:
    body = {
        "import_id": preview["import_id"],
        "connection_id": client.context["connection_id"],
        "table_name": table,
        "columns": [
            {"source_name": c["source_name"], "name": c["name"], "type": c["inferred_type"],
             "nullable": c["nullable"], "include": True}
            for c in preview["columns"]
        ],
        "add_id_column": True,
        "confirm": True,
    }
    body.update(overrides)
    return body


def import_table(client, rows: int = 30, table: str | None = None) -> str:
    """Creates sandbox.<table>(id, label, amount) with ``rows`` rows through the import API."""
    table = table or unique("imp")
    lines = ["label,amount"] + [f"item {i},{i}" for i in range(1, rows + 1)]
    preview = upload(client, "\n".join(lines) + "\n", f"{table}.csv")
    assert preview.status_code == 200, preview.text
    done = client.post("/imports/csv/commit", json=commit_body(client, preview.json(), table))
    assert done.status_code == 201, done.text
    return table


def execute(client, sql: str, **extra):
    return client.post("/sql/execute", json={"connection_id": client.context["connection_id"], "sql": sql, **extra})


def rows_of(client, table: str, **params) -> dict:
    query = {"connection_id": client.context["connection_id"], **params}
    if "filters" in query and not isinstance(query["filters"], str):
        query["filters"] = json.dumps(query["filters"])
    response = client.get(f"/tables/{table}/rows", params=query)
    assert response.status_code == 200, response.text
    return response.json()


def preview_mutation(client, mutation: dict):
    return client.post("/mutations/preview", json={"connection_id": client.context["connection_id"], **mutation})


def request_approval(client, mutation: dict, purpose: str = "Requested by an automated test.") -> dict:
    preview = preview_mutation(client, mutation)
    assert preview.status_code == 200, preview.text
    response = client.post("/approvals", json={
        "workspace_id": client.context["workspace_id"], "connection_id": client.context["connection_id"],
        "purpose": purpose, "mutation": mutation, "mutation_hash": preview.json()["mutation_hash"],
    })
    assert response.status_code == 201, response.text
    return response.json()


def audit_events(client, **params) -> list[dict]:
    response = client.get("/audit-events", params={"workspace_id": client.context["workspace_id"],
                                                   "page_size": 100, **params})
    assert response.status_code == 200, response.text
    return response.json()["items"]
