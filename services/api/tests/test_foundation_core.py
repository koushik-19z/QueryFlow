"""Unit-level checks for core helpers and the audit service."""

from __future__ import annotations

import logging

import pytest

# --------------------------------------------------------------------------- #
# Identifiers
# --------------------------------------------------------------------------- #

def test_identifier_helpers():
    from app.core.identifiers import (
        ALLOWED_SCHEMAS,
        SANDBOX_SCHEMA,
        is_safe_identifier,
        qualified,
        quote_ident,
        sanitize_identifier,
        split_qualified,
    )

    assert ALLOWED_SCHEMAS == ("public", "sandbox") and SANDBOX_SCHEMA == "sandbox"
    assert is_safe_identifier("student_id") and is_safe_identifier("_x1")
    for bad in ("", "1abc", "Students", "a-b", "a b", 'a"b', "select", "a" * 64, "drop table x;--"):
        assert not is_safe_identifier(bad)

    assert quote_ident("students") == '"students"'
    assert quote_ident('we"ird') == '"we""ird"'
    assert qualified("public", "students") == '"public"."students"'
    with pytest.raises(ValueError):
        quote_ident("")
    with pytest.raises(ValueError):
        quote_ident("a\x00b")

    assert split_qualified("public.students") == ("public", "students")
    assert split_qualified("students") == ("public", "students")
    assert split_qualified("orders", "sandbox") == ("sandbox", "orders")
    assert split_qualified('"sandbox"."My Table"') == ("sandbox", "My Table")

    assert sanitize_identifier("Student Name") == "student_name"
    assert sanitize_identifier("studentID") == "student_id"
    assert sanitize_identifier("  Total (BDT) % ") == "total_bdt"
    assert sanitize_identifier("2024 revenue") == "col_2024_revenue"
    assert sanitize_identifier("order") == "order_col"
    assert sanitize_identifier("user", fallback="tbl") == "user_tbl"
    assert sanitize_identifier("") == "col" and sanitize_identifier("!!!", fallback="tbl") == "tbl"
    assert sanitize_identifier("ছাত্র") == "col"  # non-ASCII falls back
    long = sanitize_identifier("x" * 200)
    assert len(long) == 63 and is_safe_identifier(long)
    for raw in ("Student Name", "order", "2024 revenue", "x" * 200, "pg_class", "a;DROP TABLE b"):
        assert is_safe_identifier(sanitize_identifier(raw)), raw


def test_normalize_column_type():
    from app.core.identifiers import ALLOWED_COLUMN_TYPES, normalize_column_type

    cases = {
        "INT": ("integer", True), "integer": ("integer", True), "serial": ("integer", True),
        "BIGINT": ("bigint", True), "smallint": ("smallint", True),
        "varchar(120)": ("varchar(120)", True), "VARCHAR": ("varchar(255)", True),
        "character varying(50)": ("varchar(50)", True), "char(2)": ("varchar(2)", True),
        "decimal(10,2)": ("numeric(10,2)", True), "numeric": ("numeric", True), "NUMERIC(3, 2)": ("numeric(3,2)", True),
        "text": ("text", True), "string": ("text", True),
        "bool": ("boolean", True), "date": ("date", True),
        "datetime": ("timestamp", True), "timestamp with time zone": ("timestamptz", True),
        "timestamptz": ("timestamptz", True), "float": ("double precision", True),
        "double precision": ("double precision", True), "double_precision": ("double precision", True),
        "real": ("real", True), "uuid": ("uuid", True),
        "geometry": ("text", False), "": ("text", False), None: ("text", False),
        "int); DROP TABLE x;--": ("text", False), "varchar(0)": ("text", True),
    }
    for hint, expected in cases.items():
        assert normalize_column_type(hint) == expected, hint
        base = normalize_column_type(hint)[0].split("(")[0]
        assert base in ALLOWED_COLUMN_TYPES


# --------------------------------------------------------------------------- #
# Errors, crypto, rate limit, time
# --------------------------------------------------------------------------- #

def test_error_classes_carry_contract_codes():
    from app.core.errors import (
        AppError,
        BadRequestError,
        ConflictError,
        ForbiddenError,
        NotFoundError,
        ServiceUnavailableError,
        UnauthenticatedError,
    )

    nf = NotFoundError("connection", "abc")
    assert (nf.status_code, nf.code, nf.details) == (404, "NOT_FOUND", {"resource": "connection", "id": "abc"})
    assert NotFoundError("table", code="TABLE_NOT_FOUND").code == "TABLE_NOT_FOUND"
    fb = ForbiddenError("no", details={"required": "admin", "actual": "viewer"})
    assert (fb.status_code, fb.code) == (403, "INSUFFICIENT_ROLE")
    assert ForbiddenError("no", code="POLICY_DENIED").code == "POLICY_DENIED"
    assert (ConflictError("x").status_code, ConflictError("x").code) == (409, "CONFLICT")
    assert (BadRequestError("x").status_code, BadRequestError("x", code="SQL_PARSE_ERROR").code) == (400, "SQL_PARSE_ERROR")
    assert (UnauthenticatedError().status_code, UnauthenticatedError().code) == (401, "UNAUTHENTICATED")
    su = ServiceUnavailableError("down")
    assert (su.status_code, su.code) == (503, "CONNECTION_UNAVAILABLE")
    timeout = AppError("QUERY_TIMEOUT", "slow", status_code=408, details={"timeout_ms": 5000})
    assert timeout.to_body() == {"error": {"code": "QUERY_TIMEOUT", "message": "slow", "details": {"timeout_ms": 5000}}}
    assert AppError("X", "y").details == {}


def test_secret_ref_encryption_roundtrip():
    from app.core.crypto import decrypt_secret_ref, encrypt_secret_ref

    token = encrypt_secret_ref("env:TARGET_*:university")
    assert "university" not in token and "TARGET" not in token
    assert decrypt_secret_ref(token) == "env:TARGET_*:university"
    assert encrypt_secret_ref("env:TARGET_*:university") != token  # random IV
    assert decrypt_secret_ref("garbage") is None
    assert decrypt_secret_ref(token[:-4] + "AAAA") is None


def test_rate_limit_raises_429_with_retry_after():
    from app.core.errors import AppError
    from app.core.ratelimit import check_rate_limit

    user = "rl-test-user"
    for _ in range(3):
        check_rate_limit(user, "bucket-a", limit_per_min=3)
    with pytest.raises(AppError) as info:
        check_rate_limit(user, "bucket-a", limit_per_min=3)
    assert info.value.status_code == 429 and info.value.code == "RATE_LIMITED"
    assert 1 <= info.value.details["retry_after_s"] <= 60
    check_rate_limit(user, "bucket-b", limit_per_min=3)       # buckets are independent
    check_rate_limit("someone-else", "bucket-a", limit_per_min=3)  # users are independent


def test_utcnow_and_iso():
    from datetime import datetime, timedelta, timezone

    from app.core.time import iso, utcnow

    now = utcnow()
    assert now.tzinfo is not None and now.utcoffset() == timedelta(0)
    assert iso(datetime(2026, 12, 5, 10, 15, 30, 120000, tzinfo=timezone.utc)) == "2026-12-05T10:15:30.120000Z"
    dhaka = timezone(timedelta(hours=6))
    assert iso(datetime(2026, 12, 5, 16, 15, 30, tzinfo=dhaka)) == "2026-12-05T10:15:30Z"
    assert iso(None) is None


# --------------------------------------------------------------------------- #
# Logging redaction
# --------------------------------------------------------------------------- #

def test_log_redaction_scrubs_secrets():
    from app.core.logging import REDACTED, redact, register_secret

    register_secret("super-secret-model-key-123")
    samples = {
        "calling model with key super-secret-model-key-123 now": "super-secret-model-key-123",
        "connect postgresql+psycopg://queryflow_reader:p4ssw0rd@127.0.0.1:5432/university failed": "p4ssw0rd",
        "header Authorization: Bearer abc.def.ghi": "abc.def.ghi",
        'payload {"password": "hunter2-hunter2"}': "hunter2-hunter2",
        "GET https://example.test/v1/models?key=AIzaSyExample123&x=1": "AIzaSyExample123",
        "x-goog-api-key: AQ.someKeyValue": "AQ.someKeyValue",
        "api_key=abcdef123456": "abcdef123456",
    }
    for message, secret in samples.items():
        cleaned = redact(message)
        assert secret not in cleaned, message
        assert REDACTED in cleaned
    assert redact("SELECT student_name FROM students WHERE cgpa > 3.5") == \
        "SELECT student_name FROM students WHERE cgpa > 3.5"


def test_logging_filter_redacts_formatted_records_and_tracebacks():
    import io

    from app.core.logging import JsonFormatter, RedactionFilter, register_secret

    register_secret("tb-secret-value-999")
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(JsonFormatter())
    handler.addFilter(RedactionFilter())
    logger = logging.getLogger("queryflow.test.redaction")
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    try:
        logger.info("token=%s url=%s", "abc123456", "postgresql://u:pw-123@h/db")
        try:
            raise RuntimeError("boom tb-secret-value-999")
        except RuntimeError:
            logger.exception("failed")
    finally:
        logger.removeHandler(handler)
    out = stream.getvalue()
    assert "abc123456" not in out and "pw-123" not in out and "tb-secret-value-999" not in out
    assert '"level": "INFO"' in out and '"logger": "queryflow.test.redaction"' in out


# --------------------------------------------------------------------------- #
# Audit service
# --------------------------------------------------------------------------- #

def test_sql_hash_is_whitespace_insensitive():
    from app.services.audit import sql_hash

    a = sql_hash("SELECT 1\n  FROM   students")
    assert a == sql_hash("  SELECT 1 FROM students  ")
    assert a.startswith("sha256:") and len(a) == 7 + 64
    assert a != sql_hash("SELECT 2 FROM students")


def test_record_event_redacts_metadata_and_chains_hashes(make_user, db):
    from app.services.audit import list_events, record_event, verify_chain

    me = make_user()
    ws, uid = me["workspace_id"], me["user"]["id"]
    first = record_event(
        db, workspace_id=ws, actor_id=uid, event_type="sql.executed", target_type="query_run", target_id="run-1",
        summary="SELECT executed",
        metadata={
            "row_count": 5, "input_tokens": 120, "password": "hunter2", "api_key": "k-123", "access_token": "t-1",
            "database_url": "postgresql://u:p@h/db", "nested": {"Authorization": "Bearer zzz", "ok": True},
            "note": "see postgresql://reader:secretpw@127.0.0.1/university",
        },
    )
    assert first.metadata_json["row_count"] == 5
    assert first.metadata_json["input_tokens"] == 120  # token counts are not secrets
    for key in ("password", "api_key", "access_token", "database_url"):
        assert first.metadata_json[key] == "[redacted]"
    assert first.metadata_json["nested"] == {"Authorization": "[redacted]", "ok": True}
    assert "secretpw" not in first.metadata_json["note"]

    second = record_event(
        db, workspace_id=ws, actor_id=uid, event_type="sql.denied", outcome="denied", summary="DROP denied",
        metadata={"violations": ["STATEMENT_NOT_ALLOWED"]},
    )
    assert second.prev_hash == first.event_hash
    assert second.event_hash != first.event_hash and second.event_hash.startswith("sha256:")
    assert verify_chain(db, ws)["ok"] is True

    events, total = list_events(db, workspace_id=ws, event_type="sql.")
    assert total == 2 and [e.event_type for e in events] == ["sql.denied", "sql.executed"]
    events, total = list_events(db, workspace_id=ws, outcome="denied")
    assert total == 1 and events[0].id == second.id
    events, total = list_events(db, workspace_id=ws, search="statement_not_allowed")
    assert total == 1
    events, total = list_events(db, workspace_id=ws, event_type="sql.executed", limit=1, offset=0)
    assert total == 1 and events[0].id == first.id

    with pytest.raises(ValueError):
        record_event(db, workspace_id=ws, actor_id=uid, event_type="x.y", outcome="maybe")  # type: ignore[arg-type]

    # Tampering with a stored event breaks the chain.
    first.summary = "tampered"
    db.commit()
    assert verify_chain(db, ws) == {"ok": False, "checked": verify_chain(db, ws)["checked"], "broken_at": first.id}


def test_record_run_never_stores_rows_and_honours_retention(make_user, db):
    from app.core.config import get_settings
    from app.models import QueryRun
    from app.services.audit import record_run, sql_hash

    me = make_user()
    sql = "SELECT student_name, cgpa FROM students ORDER BY cgpa DESC LIMIT 5"
    run = record_run(
        db, workspace_id=me["workspace_id"], connection_id=me["connection_id"], actor_id=me["user"]["id"],
        run_type="select", source="studio", status="succeeded", statement_type="select", sql_text=sql,
        prompt="top five students", tables_used=["public.students"], column_names=["student_name", "cgpa"],
        row_count=5, duration_ms=12,
        policy={"status": "allowed", "statement_type": "select", "risk": "low", "violations": []},
    )
    stored = db.get(QueryRun, run.id)
    assert stored.sql_text == sql and stored.prompt == "top five students"
    assert stored.query_hash == sql_hash(sql)
    assert stored.column_names == ["student_name", "cgpa"] and stored.row_count == 5
    assert not {c.name for c in QueryRun.__table__.columns} & {"rows", "result", "result_rows", "result_json"}

    settings = get_settings()
    settings.retain_sql_text, settings.retain_prompts = False, False
    try:
        hashed_only = record_run(
            db, workspace_id=me["workspace_id"], connection_id=me["connection_id"], actor_id=me["user"]["id"],
            run_type="select", source="ask", status="failed", sql_text=sql, prompt="secret prompt",
            error_code="SQL_EXECUTION_ERROR",
            error_message="could not connect to postgresql://reader:pw-xyz@db/university",
        )
    finally:
        settings.retain_sql_text, settings.retain_prompts = True, True
    assert hashed_only.sql_text is None and hashed_only.prompt is None
    assert hashed_only.query_hash == sql_hash(sql)
    assert "pw-xyz" not in hashed_only.error_message
