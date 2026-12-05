"""Shared test fixtures (docs/API.md section 4.9).

The whole test session runs one FastAPI app against an embedded PostgreSQL
(pgserver) in a per-run data directory. Agents working in parallel set a unique
QF_DATA_DIR in the environment before running pytest."""

from __future__ import annotations

import os
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[3]
_DATA_DIR = os.environ.get("QF_DATA_DIR") or str(_REPO_ROOT / ".qf-data-test")

# Forced BEFORE the app (and its settings) is imported.
os.environ["QF_EMBEDDED_PG"] = "1"
os.environ["QF_DATA_DIR"] = _DATA_DIR
os.environ["QF_SEED_DEMO"] = "1"
os.environ["APP_ENV"] = "test"
os.environ["UPLOAD_DIR"] = str(Path(_DATA_DIR) / "uploads")
os.environ["AI_RATE_LIMIT_PER_MIN"] = "10000"
os.environ.setdefault("LOG_LEVEL", "WARNING")
# Explicit database URLs from a developer's shell must not leak into tests.
for _key in ("PLATFORM_DATABASE_URL", "TARGET_READER_URL", "TARGET_WRITER_URL", "TARGET_OWNER_URL"):
    os.environ.pop(_key, None)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

DEMO_EMAIL = "demo@queryflow.test"
DEMO_PASSWORD = "demo-password-123"
VIEWER_EMAIL = "viewer@queryflow.test"
VIEWER_PASSWORD = "viewer-password-123"
TEST_PASSWORD = "test-password-123"
API = "/api/v1"


@pytest.fixture(scope="session")
def app() -> FastAPI:
    from app.core.config import get_settings

    get_settings.cache_clear()
    from app.main import app as fastapi_app

    return fastapi_app


@pytest.fixture(scope="session")
def client(app: FastAPI) -> Iterator[TestClient]:
    # Entering the context runs the lifespan: embedded PG, migrations, seed.
    with TestClient(app, base_url="http://testserver") as test_client:
        yield test_client


def _login(client: TestClient, email: str, password: str) -> dict:
    response = client.post(f"{API}/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.fixture(scope="session")
def owner_headers(client: TestClient) -> dict:
    """Authorization header for demo@queryflow.test (owner of "Demo Workspace")."""
    return {"Authorization": f"Bearer {_login(client, DEMO_EMAIL, DEMO_PASSWORD)['access_token']}"}


@pytest.fixture(scope="session")
def viewer_headers(client: TestClient) -> dict:
    """Authorization header for viewer@queryflow.test (viewer in "Demo Workspace")."""
    return {"Authorization": f"Bearer {_login(client, VIEWER_EMAIL, VIEWER_PASSWORD)['access_token']}"}


@pytest.fixture(scope="session")
def demo(client: TestClient, owner_headers: dict) -> dict:
    """{"workspace_id", "connection_id", "owner_id", "viewer_id"} of the seeded demo workspace."""
    me = client.get(f"{API}/auth/me", headers=owner_headers).json()
    workspace = next(w for w in me["workspaces"] if w["name"] == "Demo Workspace" and w["role"] == "owner")
    connections = client.get(
        f"{API}/connections", params={"workspace_id": workspace["id"]}, headers=owner_headers
    ).json()["items"]
    connection = next(c for c in connections if c["display_name"] == "University (demo)")
    members = client.get(f"{API}/workspaces/{workspace['id']}/members", headers=owner_headers).json()["items"]
    viewer = next(m for m in members if m["email"] == VIEWER_EMAIL)
    return {
        "workspace_id": workspace["id"],
        "connection_id": connection["id"],
        "owner_id": me["user"]["id"],
        "viewer_id": viewer["user_id"],
    }


@pytest.fixture()
def db(client: TestClient) -> Iterator[Session]:
    """Platform database session, closed after the test."""
    from app.db.session import SessionLocal, get_engine

    get_engine()
    session = SessionLocal()
    try:
        yield session
    finally:
        session.rollback()
        session.close()


@pytest.fixture(scope="session")
def _make_user_factory(client: TestClient, owner_headers: dict) -> Callable[..., dict]:
    def make_user(role: str | None = None, workspace_id: str | None = None) -> dict:
        """Registers a fresh user (own workspace + "University (demo)" connection).
        When ``role`` and ``workspace_id`` are given, the demo owner also adds the user
        to that workspace with that role, and the returned ``workspace_id`` /
        ``connection_id`` refer to THAT workspace. Without them they refer to the
        user's personal workspace.

        -> {"headers", "user", "workspace_id", "connection_id", "email", "password",
            "personal_workspace_id", "personal_connection_id"}"""
        email = f"user-{uuid.uuid4().hex[:12]}@example.test"
        response = client.post(
            f"{API}/auth/register",
            json={"email": email, "password": TEST_PASSWORD, "display_name": f"Test {email[5:11]}"},
        )
        assert response.status_code == 201, response.text
        body = response.json()
        headers = {"Authorization": f"Bearer {body['access_token']}"}
        personal_ws = body["default_workspace_id"]
        personal_conn = client.get(
            f"{API}/connections", params={"workspace_id": personal_ws}, headers=headers
        ).json()["items"][0]["id"]
        result = {
            "headers": headers,
            "user": body["user"],
            "email": email,
            "password": TEST_PASSWORD,
            "workspace_id": personal_ws,
            "connection_id": personal_conn,
            "personal_workspace_id": personal_ws,
            "personal_connection_id": personal_conn,
        }
        if role and workspace_id:
            added = client.post(
                f"{API}/workspaces/{workspace_id}/members",
                json={"email": email, "role": role},
                headers=owner_headers,
            )
            assert added.status_code == 201, added.text
            shared = client.get(
                f"{API}/connections", params={"workspace_id": workspace_id}, headers=headers
            ).json()["items"]
            result["workspace_id"] = workspace_id
            result["connection_id"] = shared[0]["id"] if shared else None
        return result

    return make_user


@pytest.fixture()
def make_user(_make_user_factory: Callable[..., dict]) -> Callable[..., dict]:
    """make_user(role: str | None = None, workspace_id: str | None = None) -> dict (see factory docstring)."""
    return _make_user_factory


class AuthedClient:
    """Thin wrapper: a TestClient with fixed Authorization headers and the /api/v1 prefix.

    ``c.get("/auth/me")`` == ``client.get("/api/v1/auth/me", headers=...)``."""

    def __init__(self, client: TestClient, headers: dict, **context: object):
        self.client = client
        self.headers = dict(headers)
        self.context = context  # e.g. workspace_id, connection_id, user

    def _url(self, path: str) -> str:
        return path if path.startswith(API) else f"{API}{path}"

    def request(self, method: str, path: str, **kwargs):
        headers = {**self.headers, **(kwargs.pop("headers", None) or {})}
        return self.client.request(method, self._url(path), headers=headers, **kwargs)

    def get(self, path: str, **kwargs):
        return self.request("GET", path, **kwargs)

    def post(self, path: str, **kwargs):
        return self.request("POST", path, **kwargs)

    def put(self, path: str, **kwargs):
        return self.request("PUT", path, **kwargs)

    def patch(self, path: str, **kwargs):
        return self.request("PATCH", path, **kwargs)

    def delete(self, path: str, **kwargs):
        return self.request("DELETE", path, **kwargs)


@pytest.fixture(scope="session")
def demo_client(client: TestClient, owner_headers: dict, demo: dict) -> AuthedClient:
    """Demo owner, with ``.context`` = the ``demo`` dict."""
    return AuthedClient(client, owner_headers, **demo)


@pytest.fixture(scope="session")
def viewer_client(client: TestClient, viewer_headers: dict, demo: dict) -> AuthedClient:
    """Demo viewer (read-only member of the demo workspace)."""
    return AuthedClient(client, viewer_headers, **demo)


@pytest.fixture(scope="session")
def other_workspace_client(client: TestClient, _make_user_factory: Callable[..., dict]) -> AuthedClient:
    """A user who owns a different workspace and is NOT a member of the demo workspace."""
    other = _make_user_factory()
    return AuthedClient(
        client, other["headers"],
        workspace_id=other["workspace_id"], connection_id=other["connection_id"], user=other["user"],
    )
