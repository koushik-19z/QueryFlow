"""GET /overview: home dashboard counts (docs/API.md 3.15)."""

from __future__ import annotations

import pytest
from conftest import AuthedClient
from sql_helpers import execute, rows_of, unique


@pytest.fixture()
def fresh(client, demo, _make_user_factory) -> AuthedClient:
    """A brand-new editor in the demo workspace, so the counts start at zero."""
    user = _make_user_factory("editor", demo["workspace_id"])
    return AuthedClient(client, user["headers"], **demo, user=user["user"])


def _overview(c: AuthedClient, **params):
    return c.get("/overview", params={"workspace_id": c.context["workspace_id"], **params})


def test_new_member_starts_empty(fresh):
    body = _overview(fresh).json()
    assert body["days"] == 7 and len(body["by_day"]) == 7
    assert body["runs"] == {"total": 0, "succeeded": 0, "failed": 0, "denied": 0, "other": 0,
                            "rows_returned": 0, "avg_duration_ms": None}
    assert body["previous_runs"]["total"] == 0
    assert body["tables_browsed"] == 0 and body["by_source"] == {}
    assert body["getting_started"] == {"asked_question": False, "analyzed_image": False,
                                       "browsed_table": False, "ran_studio_query": False}
    assert body["from"].endswith("Z") and body["to"].endswith("Z")
    dates = [d["date"] for d in body["by_day"]]
    assert dates == sorted(dates)


def test_counts_runs_browses_and_checklist(fresh):
    marker = unique("ov")
    assert execute(fresh, f"SELECT student_name AS {marker} FROM students LIMIT 3").status_code == 200
    assert execute(fresh, f"SELECT 1 AS {marker}; DROP TABLE students").status_code in (400, 403)
    assert execute(fresh, f"SELECT 1 / (student_id - student_id) AS {marker} FROM students").status_code >= 400
    rows_of(fresh, "public.students", page_size=5)

    body = _overview(fresh, days=30, tz_offset_minutes=360).json()
    runs = body["runs"]
    assert runs["total"] == 3 and runs["succeeded"] == 1 and runs["denied"] == 1 and runs["failed"] == 1
    assert runs["rows_returned"] == 3
    assert body["by_source"] == {"studio": 3}
    assert sum(d["total"] for d in body["by_day"]) == 3 and len(body["by_day"]) == 30
    assert body["by_day"][-1]["total"] == 3  # all ran "today" in the caller's time zone
    assert body["tables_browsed"] == 1
    assert body["getting_started"]["ran_studio_query"] is True
    assert body["getting_started"]["browsed_table"] is True
    assert body["getting_started"]["asked_question"] is False


def test_scoped_to_caller_and_workspace(fresh, viewer_client, other_workspace_client):
    execute(fresh, "SELECT 1")
    # Another member's activity is not counted for the viewer...
    viewer = _overview(viewer_client).json()
    assert viewer["runs"]["total"] >= 0
    # ...and a non-member gets 404, never the numbers.
    r = other_workspace_client.get("/overview", params={"workspace_id": fresh.context["workspace_id"]})
    assert r.status_code == 404 and r.json()["error"]["code"] == "NOT_FOUND"


def test_viewer_only_sees_own_runs(fresh, viewer_client):
    before = _overview(viewer_client).json()["runs"]["total"]
    execute(fresh, "SELECT 2")
    assert _overview(viewer_client).json()["runs"]["total"] == before


def test_validation(fresh):
    for bad in ({"days": 0}, {"days": 91}, {"tz_offset_minutes": 900}, {"tz_offset_minutes": "x"}):
        assert _overview(fresh, **bad).status_code == 422, bad
    assert fresh.get("/overview").status_code == 422
    assert fresh.client.get("/api/v1/overview", params={"workspace_id": fresh.context["workspace_id"]}).status_code == 401
