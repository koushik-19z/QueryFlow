from __future__ import annotations

API = "/api/v1"


def test_health_is_public_and_touches_no_database(client):
    r = client.get(f"{API}/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["service"] == "queryflow-api"
    assert body["version"] == "0.1.0"
    assert body["env"] == "test"
    assert body["time"].endswith("Z")
    assert r.headers.get("X-Request-ID")


def test_ready_reports_all_checks(client):
    r = client.get(f"{API}/health/ready")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "ready"
    checks = body["checks"]
    assert checks["platform_db"]["ok"] is True
    assert checks["target_db"]["ok"] is True
    assert checks["target_db"]["target_key"] == "university"
    from app.db import bootstrap

    assert checks["migrations"] == {"ok": True, "revision": bootstrap.head_revision()}
    assert bootstrap.head_revision() == "0002_audit_seq_sandbox"
    assert set(checks["model"]) == {"configured", "provider"}
    assert checks["model"]["provider"] == "gemini"


def test_unknown_api_route_uses_error_envelope(client):
    r = client.get(f"{API}/definitely-not-a-route")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "NOT_FOUND"
    assert isinstance(r.json()["error"]["details"], dict)


def test_method_not_allowed_uses_error_envelope(client):
    r = client.delete(f"{API}/health")
    assert r.status_code in (404, 405)
    assert set(r.json()["error"]) == {"code", "message", "details"}


def test_settings_requires_auth_and_exposes_no_secrets(client, owner_headers):
    assert client.get(f"{API}/settings").status_code == 401

    r = client.get(f"{API}/settings", headers=owner_headers)
    assert r.status_code == 200
    body = r.json()
    assert body["app_env"] == "test"
    assert body["limits"]["sql_max_rows"] == 200
    assert body["limits"]["upload_allowed_types"] == ["image/png", "image/jpeg", "image/webp", "image/gif"]
    assert body["model"]["provider"] == "gemini"
    assert isinstance(body["model"]["configured"], bool)
    assert body["retention"]["store_result_rows"] is False
    assert body["security"] == {
        "read_only_default": True,
        "mutation_approval_required": True,
        "ddl_target_schema": "sandbox",
        "allowed_schemas": ["public", "sandbox"],
        "arbitrary_hosts_allowed": False,
        "supported_dialects": ["postgres"],
    }

    from app.core.config import get_settings

    settings = get_settings()
    text = r.text
    for secret in (settings.model_api_key, settings.app_secret_key, settings.platform_database_url,
                   settings.target_reader_url, settings.target_writer_url, settings.target_owner_url):
        if secret:
            assert secret not in text
    assert "postgresql" not in text


def test_cors_allows_the_dev_origin_only(client):
    ok = client.options(
        f"{API}/auth/login",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST"},
    )
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:5173"
    bad = client.options(
        f"{API}/auth/login",
        headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "POST"},
    )
    assert bad.headers.get("access-control-allow-origin") is None
