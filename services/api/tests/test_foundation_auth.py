from __future__ import annotations

import uuid

import jwt

API = "/api/v1"


def _email() -> str:
    return f"auth-{uuid.uuid4().hex[:12]}@example.test"


def test_login_demo_returns_token_user_and_workspace(client):
    r = client.post(f"{API}/auth/login", json={"email": "demo@queryflow.test", "password": "demo-password-123"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["token_type"] == "bearer"
    assert body["expires_in"] == 720 * 60
    assert body["user"]["email"] == "demo@queryflow.test"
    assert body["user"]["display_name"] == "Demo Owner"
    assert body["user"]["status"] == "active"
    assert "password_hash" not in body["user"]
    demo_ws = [w for w in body["workspaces"] if w["name"] == "Demo Workspace"]
    assert len(demo_ws) == 1
    assert demo_ws[0]["role"] == "owner"
    assert demo_ws[0]["member_count"] >= 2
    assert body["default_workspace_id"] == demo_ws[0]["id"]
    claims = jwt.decode(body["access_token"], options={"verify_signature": False})
    assert claims["sub"] == body["user"]["id"]
    assert claims["email"] == "demo@queryflow.test"
    assert claims["exp"] - claims["iat"] == 720 * 60


def test_login_is_case_insensitive_on_email(client):
    r = client.post(f"{API}/auth/login", json={"email": "Demo@QueryFlow.test", "password": "demo-password-123"})
    assert r.status_code == 200


def test_login_wrong_password_and_unknown_email_look_the_same(client):
    wrong = client.post(f"{API}/auth/login", json={"email": "demo@queryflow.test", "password": "nope-nope-nope"})
    unknown = client.post(f"{API}/auth/login", json={"email": _email(), "password": "nope-nope-nope"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json()["error"]["code"] == unknown.json()["error"]["code"] == "INVALID_CREDENTIALS"
    assert wrong.json()["error"]["message"] == unknown.json()["error"]["message"]


def test_viewer_account_is_viewer_in_demo_workspace(client, viewer_headers, demo):
    me = client.get(f"{API}/auth/me", headers=viewer_headers).json()
    assert me["user"]["email"] == "viewer@queryflow.test"
    roles = {w["id"]: w["role"] for w in me["workspaces"]}
    assert roles[demo["workspace_id"]] == "viewer"


def test_register_creates_user_workspace_and_default_connection(client):
    email = _email()
    r = client.post(
        f"{API}/auth/register",
        json={"email": email.upper(), "password": "correct-horse-9", "display_name": "Ayesha Rahman"},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["user"]["email"] == email  # normalized to lower case
    assert body["user"]["display_name"] == "Ayesha Rahman"
    assert len(body["workspaces"]) == 1
    ws = body["workspaces"][0]
    assert ws["name"] == "Ayesha Rahman's Workspace"
    assert ws["role"] == "owner"
    assert ws["member_count"] == 1
    assert ws["owner_user_id"] == body["user"]["id"]
    assert body["default_workspace_id"] == ws["id"]

    headers = {"Authorization": f"Bearer {body['access_token']}"}
    conns = client.get(f"{API}/connections", params={"workspace_id": ws["id"]}, headers=headers).json()["items"]
    assert [c["display_name"] for c in conns] == ["University (demo)"]
    assert conns[0]["target_key"] == "university"
    assert conns[0]["read_only_default"] is True

    # The new account can sign in.
    again = client.post(f"{API}/auth/login", json={"email": email, "password": "correct-horse-9"})
    assert again.status_code == 200


def test_register_defaults_display_name_to_email_local_part(client):
    email = _email()
    r = client.post(f"{API}/auth/register", json={"email": email, "password": "correct-horse-9"})
    assert r.status_code == 201
    local = email.split("@")[0]
    assert r.json()["user"]["display_name"] == local
    assert r.json()["workspaces"][0]["name"] == f"{local}'s Workspace"


def test_register_duplicate_email_conflicts(client):
    r = client.post(f"{API}/auth/register", json={"email": "demo@queryflow.test", "password": "another-pass-1"})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "EMAIL_TAKEN"


def test_register_validation_errors(client):
    short = client.post(f"{API}/auth/register", json={"email": _email(), "password": "short"})
    assert short.status_code == 422
    err = short.json()["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert any("password" in f["loc"] for f in err["details"]["fields"])

    bad_email = client.post(f"{API}/auth/register", json={"email": "not-an-email", "password": "long-enough-1"})
    assert bad_email.status_code == 422

    extra = client.post(
        f"{API}/auth/register", json={"email": _email(), "password": "long-enough-1", "role": "owner"}
    )
    assert extra.status_code == 422  # unknown fields are rejected


def test_protected_routes_reject_missing_invalid_and_forged_tokens(client, owner_headers):
    from app.core.config import get_settings

    assert client.get(f"{API}/auth/me").status_code == 401
    assert client.get(f"{API}/auth/me").json()["error"]["code"] == "UNAUTHENTICATED"
    assert client.get(f"{API}/auth/me", headers={"Authorization": "Bearer not.a.jwt"}).status_code == 401
    assert client.get(f"{API}/auth/me", headers={"Authorization": "Basic abc"}).status_code == 401

    real = jwt.decode(owner_headers["Authorization"].split()[1], options={"verify_signature": False})
    forged = jwt.encode(real, "some-other-secret-key-that-is-long-enough", algorithm="HS256")
    assert client.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {forged}"}).status_code == 401

    expired = jwt.encode({**real, "iat": 1, "exp": 2}, get_settings().app_secret_key, algorithm="HS256")
    r = client.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {expired}"})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "UNAUTHENTICATED"

    unsigned = jwt.encode(real, None, algorithm="none")
    assert client.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {unsigned}"}).status_code == 401


def test_disabled_user_cannot_login_or_use_old_token(client, make_user, db):
    from app.models import User

    u = make_user()
    assert client.get(f"{API}/auth/me", headers=u["headers"]).status_code == 200
    row = db.get(User, u["user"]["id"])
    row.status = "disabled"
    db.commit()
    assert client.get(f"{API}/auth/me", headers=u["headers"]).status_code == 401
    r = client.post(f"{API}/auth/login", json={"email": u["email"], "password": u["password"]})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "INVALID_CREDENTIALS"


def test_auth_events_are_audited_without_secrets(client, db):
    from sqlalchemy import select

    from app.models import AuditEvent

    email = _email()
    client.post(f"{API}/auth/register", json={"email": email, "password": "correct-horse-9"})
    client.post(f"{API}/auth/login", json={"email": email, "password": "wrong-password-1"})
    client.post(f"{API}/auth/login", json={"email": email, "password": "correct-horse-9"})

    events = db.execute(
        select(AuditEvent).where(AuditEvent.event_type.like("auth.%")).order_by(AuditEvent.created_at.desc()).limit(50)
    ).scalars().all()
    mine = [e for e in events if e.metadata_json.get("email") == email or e.event_type == "auth.login"]
    types = {e.event_type for e in mine}
    assert {"auth.registered", "auth.login_failed", "auth.login"} <= types
    failed = next(e for e in events if e.event_type == "auth.login_failed" and e.metadata_json.get("email") == email)
    assert failed.outcome == "denied"
    for e in events:
        blob = f"{e.summary} {e.metadata_json}"
        assert "correct-horse-9" not in blob and "wrong-password-1" not in blob
        assert e.event_hash.startswith("sha256:")


def test_password_hashing_roundtrip_and_long_passwords():
    from app.core.security import hash_password, verify_password

    hashed = hash_password("demo-password-123")
    assert hashed.startswith("$2") and "demo-password-123" not in hashed
    assert verify_password("demo-password-123", hashed)
    assert not verify_password("demo-password-124", hashed)
    long_a = "a" * 100 + "X"
    long_b = "a" * 100 + "Y"
    assert verify_password(long_a, hash_password(long_a))
    assert not verify_password(long_b, hash_password(long_a))  # no silent 72-byte truncation
    assert not verify_password("x", "not-a-hash")
