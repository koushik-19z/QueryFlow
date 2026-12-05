"""In-memory University schema snapshot for pure policy tests (no database)."""

from __future__ import annotations

from datetime import datetime, timezone

from app.schemas.schema import ColumnInfo, SchemaInfo, SchemaSnapshotOut, TableInfo


def _table(schema: str, name: str, columns: list[tuple[str, str]], pk: list[str]) -> TableInfo:
    return TableInfo(
        schema=schema, name=name, qualified_name=f"{schema}.{name}", kind="table", row_estimate=10,
        columns=[
            ColumnInfo(name=col, type=typ, nullable=col not in pk, ordinal=i, is_primary_key=col in pk,
                       is_identity=col in pk)
            for i, (col, typ) in enumerate(columns, start=1)
        ],
        primary_key=pk,
    )


def university_snapshot(extra_sandbox: list[TableInfo] | None = None) -> SchemaSnapshotOut:
    public = [
        _table("public", "courses", [("course_id", "integer"), ("course_code", "character varying(20)"),
                                     ("course_name", "character varying(120)"), ("credits", "numeric(2,1)")],
               ["course_id"]),
        _table("public", "departments", [("department_id", "integer"), ("department_name", "character varying(80)")],
               ["department_id"]),
        _table("public", "enrollments", [("enrollment_id", "integer"), ("student_id", "integer"),
                                         ("course_id", "integer"), ("semester", "character varying(20)"),
                                         ("grade", "character varying(3)")], ["enrollment_id"]),
        _table("public", "students", [("student_id", "integer"), ("student_name", "character varying(120)"),
                                      ("email", "character varying(160)"), ("department_id", "integer"),
                                      ("cgpa", "numeric(3,2)"), ("created_at", "timestamp with time zone")],
               ["student_id"]),
    ]
    sandbox = [_table("sandbox", "notes", [("id", "bigint"), ("body", "text")], ["id"])] + list(extra_sandbox or [])
    return SchemaSnapshotOut(
        id="snap-1", connection_id="conn-1", version=7, hash="sha256:test",
        captured_at=datetime(2026, 12, 5, tzinfo=timezone.utc), table_count=len(public) + len(sandbox),
        column_count=sum(len(t.columns) for t in public + sandbox),
        schemas=[SchemaInfo(name="public", tables=public), SchemaInfo(name="sandbox", tables=sandbox)],
    )
