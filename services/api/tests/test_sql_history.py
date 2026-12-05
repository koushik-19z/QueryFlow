"""Run history, audit trail scoping and the saved-query library."""

from __future__ import annotations

import pytest
from conftest import AuthedClient
from sql_helpers import audit_events, execute, unique


@pytest.fixture(scope="module")
def editor(client, demo, _make_user_factory) -> AuthedClient:
    user = _make_user_factory("editor", demo["workspace_id"])
    return AuthedClient(client, user["headers"], **demo, user=user["user"])


def _history(client, **params):
    return client.get("/history", params={"workspace_id": client.context["workspace_id"], **params})


def _saved(client, **body):
    return client.post("/saved-queries", json={"workspace_id": client.context["workspace_id"], **body})


# ---- history --------------------------------------------------------------------------------------

def test_history_is_scoped_to_the_actor_unless_admin(editor, demo_client, viewer_client, other_workspace_client):
    marker = unique("hist")
    mine = execute(editor, f"SELECT student_name AS {marker} FROM students LIMIT 2").json()
    theirs = execute(demo_client, f"SELECT course_name AS {marker} FROM courses LIMIT 3", source="saved_query").json()
    denied = execute(editor, f"SELECT 1 AS {marker}; DROP TABLE students").json()["error"]["details"]["run_id"]
    failed = execute(editor, f"SELECT 1 / (student_id - student_id) AS {marker} FROM students").json()["error"][
        "details"]["run_id"]

    own = _history(editor, search=marker).json()
    assert own["total"] == 3 and {r["id"] for r in own["items"]} == {mine["run_id"], denied, failed}
    assert [r["id"] for r in own["items"]] == [failed, denied, mine["run_id"]]  # newest first
    entry = own["items"][2]
    assert entry["actor"]["id"] == editor.context["user"]["id"] and entry["run_type"] == "select"
    assert entry["status"] == "succeeded" and entry["row_count"] == 2 and entry["source"] == "studio"
    assert entry["sql_preview"] == f"SELECT student_name AS {marker} FROM students LIMIT 2"
    assert "sql_text" not in entry and "rows" not in entry

    assert _history(editor, search=marker, status="denied").json()["items"][0]["id"] == denied
    assert _history(editor, search=marker, status="failed").json()["items"][0]["error_code"] == "SQL_EXECUTION_ERROR"
    assert _history(editor, search=marker, run_type="mutation").json()["total"] == 0
    assert _history(editor, search=marker, source="saved_query").json()["total"] == 0
    assert _history(editor, search="courses", page_size=1).json()["page_size"] == 1
    assert _history(editor, search=marker, **{"from": "2999-01-01T00:00:00Z"}).json()["total"] == 0
    assert _history(editor, search=marker, **{"from": "2020-01-01T00:00:00Z", "to": "2999-01-01T00:00:00"}
                    ).json()["total"] == 3
    paged = _history(editor, search=marker, page=2, page_size=2).json()
    assert paged["total"] == 3 and [r["id"] for r in paged["items"]] == [mine["run_id"]]
    assert _history(editor, search="100%_literal").json()["total"] == 0  # LIKE wildcards are escaped

    for bad in ({"status": "exploded"}, {"run_type": "x"}, {"source": "y"}, {"actor": "them"}, {"from": "soon"},
                {"page_size": 0}):
        assert _history(editor, **bad).status_code == 422, bad
    assert editor.get("/history").status_code == 422

    # actor=all is admin+
    refused = _history(editor, actor="all")
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "INSUFFICIENT_ROLE"
    assert _history(viewer_client, actor="all").status_code == 403
    everyone = _history(demo_client, actor="all", search=marker).json()
    assert everyone["total"] == 4
    assert _history(demo_client, search=marker).json()["total"] == 1
    assert _history(demo_client, actor="all", search=marker, source="saved_query").json()["items"][0]["id"] == theirs[
        "run_id"]
    assert _history(viewer_client, search=marker).json()["total"] == 0
    outsider = other_workspace_client.get("/history", params={"workspace_id": editor.context["workspace_id"]})
    assert outsider.status_code == 404

    # run detail: own runs, or any run for admins; never across workspaces
    detail = editor.get(f"/history/{mine['run_id']}").json()
    assert detail["sql_text"] == f"SELECT student_name AS {marker} FROM students LIMIT 2"
    assert detail["tables_used"] == ["public.students"] and detail["column_names"] == [marker]
    assert detail["replayable"] is True and detail["policy"]["status"] == "allowed"
    assert detail["limits"]["max_rows"] > 0 and "rows" not in detail
    assert [e["event_type"] for e in detail["audit_events"]] == ["sql.executed"]
    assert editor.get(f"/history/{theirs['run_id']}").status_code == 404
    assert viewer_client.get(f"/history/{mine['run_id']}").status_code == 404
    assert demo_client.get(f"/history/{mine['run_id']}").json()["id"] == mine["run_id"]
    assert other_workspace_client.get(f"/history/{mine['run_id']}").status_code == 404
    assert editor.get("/history/00000000-0000-0000-0000-000000000000").status_code == 404
    assert editor.get("/history/" + "x" * 80).status_code == 404
    blocked = editor.get(f"/history/{denied}").json()
    assert blocked["status"] == "denied" and blocked["policy"]["status"] == "denied"
    assert "MULTIPLE_STATEMENTS" in str(blocked["policy"]["violations"])


def test_audit_events_scope_filters_and_chain(editor, demo_client, viewer_client, other_workspace_client, db):
    marker = unique("aud")
    execute(editor, f"SELECT 1 AS {marker}")
    execute(editor, f"DELETE FROM students WHERE student_id = 1 /* {marker} */")
    execute(viewer_client, f"SELECT 2 AS {marker}")

    mine = audit_events(editor)
    assert mine and {e["actor"]["id"] for e in mine} == {editor.context["user"]["id"]}
    spoofed = audit_events(editor, actor_id=demo_client.context["owner_id"])
    assert {e["actor"]["id"] for e in spoofed} == {editor.context["user"]["id"]}  # non-admins only see themselves
    assert {e["actor"]["id"] for e in audit_events(viewer_client)} == {demo_client.context["viewer_id"]}

    everything = audit_events(demo_client)
    assert len({e["actor"]["id"] for e in everything if e["actor"]}) >= 2
    only_viewer = audit_events(demo_client, actor_id=demo_client.context["viewer_id"])
    assert only_viewer and {e["actor"]["id"] for e in only_viewer} == {demo_client.context["viewer_id"]}

    prefixed = audit_events(demo_client, event_type="sql.")
    assert prefixed and all(e["event_type"].startswith("sql.") for e in prefixed)
    exact = audit_events(editor, event_type="sql.executed")
    assert exact and {e["event_type"] for e in exact} == {"sql.executed"}
    denied = audit_events(editor, outcome="denied")
    assert denied and {e["outcome"] for e in denied} == {"denied"}
    assert any(e["event_type"] == "sql.approval_required" or e["event_type"] == "sql.denied" for e in denied)
    assert audit_events(editor, **{"from": "2999-01-01T00:00:00Z"}) == []
    event = exact[0]
    assert set(event) >= {"id", "event_type", "outcome", "actor", "target_type", "target_id", "summary", "metadata",
                          "created_at"}
    assert "rows" not in event["metadata"]

    for bad in ({"event_type": "sql.*"}, {"event_type": "SQL"}, {"event_type": "a'; --"}, {"outcome": "maybe"}):
        response = editor.get("/audit-events", params={"workspace_id": editor.context["workspace_id"], **bad})
        assert response.status_code == 422, bad
    paged = demo_client.get("/audit-events", params={"workspace_id": demo_client.context["workspace_id"],
                                                     "page_size": 2, "page": 2}).json()
    assert len(paged["items"]) == 2 and paged["page"] == 2 and paged["total"] >= 4
    assert other_workspace_client.get("/audit-events", params={
        "workspace_id": editor.context["workspace_id"]}).status_code == 404

    from app.services.audit import verify_chain

    chain = verify_chain(db, demo_client.context["workspace_id"])
    assert chain["ok"] is True and chain["broken_at"] is None and chain["checked"] >= len(everything)


# ---- saved queries --------------------------------------------------------------------------------

def test_saved_query_crud_rbac_and_search(editor, demo_client, viewer_client, other_workspace_client, client, demo,
                                          _make_user_factory):
    name = unique("Top students")
    created = _saved(editor, name=f"  {name}  ", description="CGPA leaderboard",
                     sql_text="SELECT student_name, cgpa FROM students ORDER BY cgpa DESC LIMIT 10",
                     tags=["reports", " reports ", "cgpa", ""], connection_id=editor.context["connection_id"])
    assert created.status_code == 201, created.text
    query = created.json()
    assert query["name"] == name and query["tags"] == ["reports", "cgpa"]
    assert query["owner"]["id"] == editor.context["user"]["id"]
    assert query["connection_id"] == editor.context["connection_id"] and query["created_at"]
    query_id = query["id"]
    try:
        duplicate = _saved(editor, name=name, sql_text="SELECT 1")
        assert duplicate.status_code == 409 and duplicate.json()["error"]["details"]["field"] == "name"
        refused = _saved(viewer_client, name=unique("v"), sql_text="SELECT 1")
        assert refused.status_code == 403 and refused.json()["error"]["code"] == "INSUFFICIENT_ROLE"
        assert _saved(editor, name="", sql_text="SELECT 1").status_code == 422
        assert _saved(editor, name=unique("n"), sql_text="").status_code == 422
        assert _saved(editor, name=unique("n"), sql_text="SELECT 1", tags=["x" * 31]).status_code == 422
        assert _saved(editor, name=unique("n"), sql_text="SELECT 1", tags=[f"t{i}" for i in range(11)]
                      ).status_code == 422
        assert _saved(editor, name=unique("n"), sql_text="SELECT 1",
                      connection_id=other_workspace_client.context["connection_id"]).status_code == 404
        assert _saved(other_workspace_client, name=unique("n"), sql_text="SELECT 1",
                      workspace_id=editor.context["workspace_id"]).status_code == 404

        # saving stores text only: unsafe SQL can be saved but is still refused when executed
        unsafe = _saved(editor, name=unique("unsafe"), sql_text="DROP TABLE students").json()
        assert execute(editor, unsafe["sql_text"], source="saved_query").status_code == 403
        assert editor.delete(f"/saved-queries/{unsafe['id']}").status_code == 204

        def listing(client_, **params) -> list[str]:
            response = client_.get("/saved-queries", params={"workspace_id": client_.context["workspace_id"],
                                                             **params})
            assert response.status_code == 200, response.text
            return [q["id"] for q in response.json()["items"]]

        assert query_id in listing(viewer_client)
        assert listing(viewer_client, search=name.upper()) == [query_id]
        assert listing(editor, search="leaderboard", tag="cgpa") == [query_id]
        assert query_id in listing(editor, tag="reports")
        assert query_id not in listing(editor, tag="nope")
        assert listing(editor, search="%") == []
        assert query_id not in listing(other_workspace_client)
        assert other_workspace_client.get("/saved-queries", params={
            "workspace_id": editor.context["workspace_id"]}).status_code == 404

        assert viewer_client.get(f"/saved-queries/{query_id}").json()["sql_text"].startswith("SELECT student_name")
        assert other_workspace_client.get(f"/saved-queries/{query_id}").status_code == 404
        assert editor.get("/saved-queries/00000000-0000-0000-0000-000000000000").status_code == 404

        # only the owner or an admin may change it
        other_editor = _make_user_factory("editor", demo["workspace_id"])
        stranger = AuthedClient(client, other_editor["headers"], **demo)
        for client_ in (stranger, viewer_client):
            response = client_.put(f"/saved-queries/{query_id}", json={"name": unique("stolen")})
            assert response.status_code == 403 and response.json()["error"]["code"] == "INSUFFICIENT_ROLE"
            assert client_.delete(f"/saved-queries/{query_id}").status_code == 403
        assert other_workspace_client.put(f"/saved-queries/{query_id}", json={"name": "x"}).status_code == 404
        assert other_workspace_client.delete(f"/saved-queries/{query_id}").status_code == 404

        assert editor.put(f"/saved-queries/{query_id}", json={}).status_code == 422
        assert editor.put(f"/saved-queries/{query_id}", json={"name": None}).status_code == 422
        assert editor.put(f"/saved-queries/{query_id}", json={"owner_id": "x"}).status_code == 422
        renamed = unique("Renamed")
        updated = editor.put(f"/saved-queries/{query_id}", json={
            "name": renamed, "description": None, "tags": [], "sql_text": "SELECT count(*) FROM students",
            "connection_id": None})
        assert updated.status_code == 200, updated.text
        body = updated.json()
        assert body["name"] == renamed and body["description"] is None and body["tags"] == []
        assert body["sql_text"] == "SELECT count(*) FROM students" and body["connection_id"] is None
        assert body["updated_at"] >= body["created_at"] and body["owner"]["id"] == editor.context["user"]["id"]
        by_admin = demo_client.put(f"/saved-queries/{query_id}", json={"tags": ["reviewed"]}).json()
        assert by_admin["tags"] == ["reviewed"] and by_admin["name"] == renamed
        second = _saved(editor, name=unique("second"), sql_text="SELECT 2").json()
        clash = editor.put(f"/saved-queries/{second['id']}", json={"name": renamed})
        assert clash.status_code == 409
        assert editor.delete(f"/saved-queries/{second['id']}").status_code == 204

        events = [e for e in audit_events(demo_client, event_type="saved_query.") if e["target_id"] == query_id]
        assert {e["event_type"] for e in events} == {"saved_query.created", "saved_query.updated"}
        assert all("sql_text" not in e["metadata"] for e in events)
    finally:
        assert demo_client.delete(f"/saved-queries/{query_id}").status_code == 204
    assert editor.get(f"/saved-queries/{query_id}").status_code == 404
    assert editor.delete(f"/saved-queries/{query_id}").status_code == 404
    deleted = [e for e in audit_events(demo_client, event_type="saved_query.deleted") if e["target_id"] == query_id]
    assert len(deleted) == 1
