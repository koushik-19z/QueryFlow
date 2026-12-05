"""Static SPA serving with fallback, and router auto-discovery."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def spa_client(tmp_path, client):
    """A second app instance pointed at a fake built SPA. The lifespan is not run
    (no ``with``): SPA routes need no database."""
    from app.core.config import get_settings
    from app.main import create_app

    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>QueryFlow</title><div id=root></div>", encoding="utf-8")
    (dist / "assets" / "app-abc123.js").write_text("console.log('qf')", encoding="utf-8")
    (dist / "favicon.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("outside dist", encoding="utf-8")

    settings = get_settings()
    previous = settings.web_dist_dir
    settings.web_dist_dir = str(dist)
    try:
        yield TestClient(create_app())
    finally:
        settings.web_dist_dir = previous


def test_index_assets_and_spa_fallback(spa_client):
    root = spa_client.get("/")
    assert root.status_code == 200 and "QueryFlow" in root.text
    assert root.headers["content-type"].startswith("text/html")
    assert root.headers["cache-control"] == "no-cache"

    asset = spa_client.get("/assets/app-abc123.js")
    assert asset.status_code == 200 and "console.log" in asset.text
    assert "immutable" in asset.headers["cache-control"]
    assert spa_client.get("/favicon.svg").status_code == 200

    # Client-side routes fall back to index.html.
    for path in ("/studio", "/data/public/students", "/history/123", "/login"):
        r = spa_client.get(path)
        assert r.status_code == 200 and "QueryFlow" in r.text, path

    # Missing files are real 404s, not the app shell.
    missing = spa_client.get("/assets/missing-file.js")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "NOT_FOUND"


def test_spa_never_serves_files_outside_dist_and_never_shadows_the_api(spa_client):
    for path in ("/../secret.txt", "/..%2Fsecret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"):
        r = spa_client.get(path)
        assert "outside dist" not in r.text, path

    api = spa_client.get("/api/v1/nope")
    assert api.status_code == 404 and api.json()["error"]["code"] == "NOT_FOUND"
    assert spa_client.get("/api/unknown").status_code == 404
    assert spa_client.get("/api/v1/health").json()["status"] == "ok"
    assert spa_client.post("/api/v1/nope", json={}).status_code == 404


def test_without_a_build_the_root_explains_itself(tmp_path, client):
    from app.core.config import get_settings
    from app.main import create_app

    settings = get_settings()
    previous = settings.web_dist_dir
    settings.web_dist_dir = str(tmp_path / "no-dist-here")
    try:
        r = TestClient(create_app()).get("/")
    finally:
        settings.web_dist_dir = previous
    assert r.status_code == 200
    assert r.json()["service"] == "queryflow-api" and r.json()["health"] == "/api/v1/health"


def test_router_auto_discovery_registers_foundation_routes_and_skips_private_modules(app):
    assert {"auth", "connections", "health", "schema", "settings", "workspaces"} <= set(app.state.routers)
    assert "deps" not in app.state.routers and "_common" not in app.state.routers
    paths = set(app.openapi()["paths"])
    for expected in (
        "/api/v1/health", "/api/v1/health/ready", "/api/v1/auth/register", "/api/v1/auth/login", "/api/v1/auth/me",
        "/api/v1/workspaces", "/api/v1/workspaces/{workspace_id}/members/{user_id}",
        "/api/v1/connections/targets", "/api/v1/connections/test", "/api/v1/connections/{connection_id}/health",
        "/api/v1/connections/{connection_id}/schema", "/api/v1/connections/{connection_id}/schema/refresh",
        "/api/v1/settings",
    ):
        assert expected in paths, expected


def test_unhandled_errors_return_the_envelope_with_a_request_id(client):
    from fastapi import APIRouter

    from app.main import create_app

    boom = create_app()
    router = APIRouter()

    @router.get("/api/v1/_boom")
    def _boom() -> dict:
        raise RuntimeError("secret detail postgresql://u:pw@h/db")

    boom.router.routes.insert(0, router.routes[0])
    r = TestClient(boom, raise_server_exceptions=False).get("/api/v1/_boom")
    assert r.status_code == 500
    err = r.json()["error"]
    assert err["code"] == "INTERNAL_ERROR" and "secret detail" not in r.text and "pw@" not in r.text
    assert err["details"]["request_id"]
