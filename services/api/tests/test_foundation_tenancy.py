"""Tenant isolation and RBAC: guessing another workspace/connection id -> 404;
visible but under-privileged -> 403 INSUFFICIENT_ROLE."""

from __future__ import annotations

import uuid

API = "/api/v1"


def _code(response) -> str:
    return response.json()["error"]["code"]


# --------------------------------------------------------------------------- #
# Cross-tenant access
# --------------------------------------------------------------------------- #

def test_outsider_cannot_see_demo_workspace_or_connection(client, demo, other_workspace_client):
    ws, conn = demo["workspace_id"], demo["connection_id"]
    o = other_workspace_client

    for response in (
        o.get(f"/workspaces/{ws}"),
        o.get(f"/workspaces/{ws}/members"),
        o.post(f"/workspaces/{ws}/members", json={"email": "viewer@queryflow.test", "role": "admin"}),
        o.patch(f"/workspaces/{ws}/members/{demo['viewer_id']}", json={"role": "admin"}),
        o.delete(f"/workspaces/{ws}/members/{demo['viewer_id']}"),
        o.get("/connections", params={"workspace_id": ws}),
        o.post("/connections/test", json={"workspace_id": ws, "target_key": "university"}),
        o.post("/connections", json={"workspace_id": ws, "target_key": "university", "display_name": "Hijack"}),
        o.patch(f"/connections/{conn}", json={"display_name": "Hijacked"}),
        o.delete(f"/connections/{conn}"),
        o.get(f"/connections/{conn}/health"),
        o.get(f"/connections/{conn}/schema"),
        o.post(f"/connections/{conn}/schema/refresh"),
    ):
        assert response.status_code == 404, (response.request.method, response.request.url, response.text)
        assert _code(response) == "NOT_FOUND"

    # Nothing changed for the real owner.
    names = [w["id"] for w in o.get("/workspaces").json()["items"]]
    assert ws not in names


def test_unknown_and_malformed_ids_are_404(demo_client):
    c = demo_client
    random_id = str(uuid.uuid4())
    assert c.get(f"/workspaces/{random_id}").status_code == 404
    assert c.get(f"/connections/{random_id}/schema").status_code == 404
    assert c.get("/connections/not-a-uuid/health").status_code == 404
    assert c.get("/connections/%27%20OR%201%3D1--/schema").status_code == 404
    assert c.get("/connections", params={"workspace_id": random_id}).status_code == 404
    assert c.get("/connections").status_code == 422  # workspace_id is required


def test_workspace_list_only_contains_own_workspaces(demo_client, other_workspace_client, demo):
    mine = {w["id"] for w in demo_client.get("/workspaces").json()["items"]}
    theirs = {w["id"] for w in other_workspace_client.get("/workspaces").json()["items"]}
    assert demo["workspace_id"] in mine
    assert not (mine & theirs)


# --------------------------------------------------------------------------- #
# Roles inside a workspace
# --------------------------------------------------------------------------- #

def test_viewer_can_read_but_not_administer(viewer_client, demo):
    ws, conn = demo["workspace_id"], demo["connection_id"]
    v = viewer_client
    assert v.get(f"/workspaces/{ws}").json()["role"] == "viewer"
    assert v.get(f"/workspaces/{ws}/members").status_code == 200
    assert v.get("/connections", params={"workspace_id": ws}).status_code == 200
    assert v.get(f"/connections/{conn}/schema").status_code == 200
    assert v.get(f"/connections/{conn}/health").status_code == 200

    for response in (
        v.post(f"/workspaces/{ws}/members", json={"email": "demo@queryflow.test", "role": "viewer"}),
        v.patch(f"/workspaces/{ws}/members/{demo['owner_id']}", json={"role": "viewer"}),
        v.delete(f"/workspaces/{ws}/members/{demo['owner_id']}"),
        v.post("/connections", json={"workspace_id": ws, "target_key": "university", "display_name": "Nope"}),
        v.patch(f"/connections/{conn}", json={"display_name": "Nope"}),
        v.delete(f"/connections/{conn}"),
    ):
        assert response.status_code == 403, response.text
        err = response.json()["error"]
        assert err["code"] == "INSUFFICIENT_ROLE"
        assert err["details"] == {"required": "admin", "actual": "viewer"}


def test_role_denials_are_audited(viewer_client, demo, db):
    from sqlalchemy import select

    from app.models import AuditEvent

    viewer_client.patch(f"/connections/{demo['connection_id']}", json={"display_name": "Nope"})
    event = db.execute(
        select(AuditEvent)
        .where(AuditEvent.workspace_id == demo["workspace_id"], AuditEvent.event_type == "access.denied")
        .order_by(AuditEvent.created_at.desc())
        .limit(1)
    ).scalar_one()
    assert event.outcome == "denied"
    assert event.actor_id == demo["viewer_id"]
    assert event.metadata_json == {"required": "admin", "actual": "viewer"}


def test_member_management_lifecycle(client, demo_client, demo, make_user, db):
    ws = demo["workspace_id"]
    newcomer = make_user()

    unknown = demo_client.post(f"/workspaces/{ws}/members", json={"email": "nobody-here@example.test", "role": "editor"})
    assert unknown.status_code == 404 and _code(unknown) == "USER_NOT_FOUND"

    owner_role = demo_client.post(f"/workspaces/{ws}/members", json={"email": newcomer["email"], "role": "owner"})
    assert owner_role.status_code == 422  # owner is never assignable

    added = demo_client.post(f"/workspaces/{ws}/members", json={"email": newcomer["email"], "role": "editor"})
    assert added.status_code == 201, added.text
    assert added.json()["role"] == "editor"
    assert added.json()["user_id"] == newcomer["user"]["id"]

    again = demo_client.post(f"/workspaces/{ws}/members", json={"email": newcomer["email"], "role": "viewer"})
    assert again.status_code == 409 and _code(again) == "ALREADY_MEMBER"

    # The new editor now sees the workspace, but cannot administer it.
    uid = newcomer["user"]["id"]
    assert client.get(f"{API}/workspaces/{ws}", headers=newcomer["headers"]).json()["role"] == "editor"
    denied = client.patch(
        f"{API}/workspaces/{ws}/members/{demo['viewer_id']}", json={"role": "editor"}, headers=newcomer["headers"]
    )
    assert denied.status_code == 403

    promoted = demo_client.patch(f"/workspaces/{ws}/members/{uid}", json={"role": "admin"})
    assert promoted.status_code == 200 and promoted.json()["role"] == "admin"

    # An admin cannot touch the owner or themself.
    on_owner = client.patch(
        f"{API}/workspaces/{ws}/members/{demo['owner_id']}", json={"role": "viewer"}, headers=newcomer["headers"]
    )
    assert on_owner.status_code == 409 and _code(on_owner) == "INVALID_STATE"
    on_self = client.delete(f"{API}/workspaces/{ws}/members/{uid}", headers=newcomer["headers"])
    assert on_self.status_code == 409 and _code(on_self) == "INVALID_STATE"
    owner_self = demo_client.delete(f"/workspaces/{ws}/members/{demo['owner_id']}")
    assert owner_self.status_code == 409

    removed = demo_client.delete(f"/workspaces/{ws}/members/{uid}")
    assert removed.status_code == 204
    assert client.get(f"{API}/workspaces/{ws}", headers=newcomer["headers"]).status_code == 404
    assert demo_client.delete(f"/workspaces/{ws}/members/{uid}").status_code == 404

    from sqlalchemy import select

    from app.models import AuditEvent

    types = set(
        db.execute(
            select(AuditEvent.event_type).where(AuditEvent.workspace_id == ws, AuditEvent.target_id == uid)
        ).scalars()
    )
    assert {"member.added", "member.role_changed", "member.removed"} <= types


def test_make_user_with_role_joins_the_workspace(client, demo, make_user):
    editor = make_user(role="editor", workspace_id=demo["workspace_id"])
    assert editor["workspace_id"] == demo["workspace_id"]
    assert editor["connection_id"] == demo["connection_id"]
    r = client.get(f"{API}/connections/{demo['connection_id']}/schema", headers=editor["headers"])
    assert r.status_code == 200


def test_create_workspace_gets_default_connection(demo_client):
    r = demo_client.post("/workspaces", json={"name": f"Research Lab {uuid.uuid4().hex[:6]}"})
    assert r.status_code == 201, r.text
    ws = r.json()
    assert ws["role"] == "owner" and ws["member_count"] == 1
    conns = demo_client.get("/connections", params={"workspace_id": ws["id"]}).json()["items"]
    assert [c["display_name"] for c in conns] == ["University (demo)"]
    assert demo_client.post("/workspaces", json={"name": ""}).status_code == 422
    assert demo_client.post("/workspaces", json={"name": "x" * 81}).status_code == 422


# --------------------------------------------------------------------------- #
# Connections: preconfigured targets only
# --------------------------------------------------------------------------- #

def test_targets_list_has_no_connection_details(demo_client):
    items = demo_client.get("/connections/targets").json()["items"]
    assert items == [{
        "target_key": "university",
        "display_name": "University (demo)",
        "dialect": "postgres",
        "database_name": "university",
        "description": "Seeded university sample database (students, courses, enrollments, departments).",
    }]


def test_connection_test_reports_three_roles(demo_client, demo):
    r = demo_client.post("/connections/test", json={"workspace_id": demo["workspace_id"], "target_key": "university"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    assert body["database_name"] == "university"
    assert body["server_version"].startswith("PostgreSQL ")
    assert body["roles"]["reader"] == {"ok": True, "read_only": True, "message": None}
    assert body["roles"]["writer"] == {"ok": True, "read_only": False, "message": None}
    assert body["roles"]["owner"] == {"ok": True, "read_only": False, "message": None}


def test_arbitrary_hosts_and_credentials_are_refused(demo_client, demo):
    ws = demo["workspace_id"]
    for key in ("db.internal.example:5432", "postgresql://u:p@10.0.0.5/app", "localhost", "production"):
        r = demo_client.post("/connections/test", json={"workspace_id": ws, "target_key": key})
        assert r.status_code == 403, r.text
        assert _code(r) == "ARBITRARY_HOST_NOT_ALLOWED"
        assert r.json()["error"]["details"]["allowed_targets"] == ["university"]
        r = demo_client.post("/connections", json={"workspace_id": ws, "target_key": key, "display_name": "X"})
        assert r.status_code == 403 and _code(r) == "ARBITRARY_HOST_NOT_ALLOWED"

    for extra in ({"host": "10.0.0.5"}, {"url": "postgresql://u:p@h/db"}, {"password": "x"}, {"port": 5432}):
        r = demo_client.post("/connections/test", json={"workspace_id": ws, "target_key": "university", **extra})
        assert r.status_code == 422 and _code(r) == "VALIDATION_ERROR"


def test_connection_crud_never_exposes_secrets(demo_client, demo, db):
    from app.core.config import get_settings
    from app.models import DbConnection

    ws = demo["workspace_id"]
    name = f"University (analytics {uuid.uuid4().hex[:6]})"
    created = demo_client.post("/connections", json={"workspace_id": ws, "target_key": "university", "display_name": name})
    assert created.status_code == 201, created.text
    conn = created.json()
    assert conn["display_name"] == name
    assert conn["status"] == "healthy"
    assert conn["schema_version"] == 1  # snapshot version 1 captured on create
    assert conn["last_schema_sync_at"] is not None
    assert set(conn) == {
        "id", "workspace_id", "display_name", "dialect", "target_key", "database_name", "status",
        "read_only_default", "last_checked_at", "last_schema_sync_at", "schema_version", "created_by", "created_at",
    }

    dup = demo_client.post("/connections", json={"workspace_id": ws, "target_key": "university", "display_name": name})
    assert dup.status_code == 409 and _code(dup) == "CONFLICT"

    renamed = demo_client.patch(f"/connections/{conn['id']}", json={"display_name": name + " v2"})
    assert renamed.status_code == 200 and renamed.json()["display_name"] == name + " v2"

    # The stored secret reference is encrypted and is a reference, never a credential.
    row = db.get(DbConnection, conn["id"])
    settings = get_settings()
    assert "TARGET" not in row.encrypted_secret_ref and "postgresql" not in row.encrypted_secret_ref
    from app.core.crypto import decrypt_secret_ref

    assert decrypt_secret_ref(row.encrypted_secret_ref) == "env:TARGET_*:university"
    listing = demo_client.get("/connections", params={"workspace_id": ws}).text
    for secret in (settings.target_reader_url, settings.target_writer_url, settings.target_owner_url,
                   row.encrypted_secret_ref):
        assert secret and secret not in listing

    health = demo_client.get(f"/connections/{conn['id']}/health").json()
    assert health["status"] == "healthy" and health["reader_read_only"] is True

    assert demo_client.delete(f"/connections/{conn['id']}").status_code == 204
    assert demo_client.get(f"/connections/{conn['id']}/health").status_code == 404
