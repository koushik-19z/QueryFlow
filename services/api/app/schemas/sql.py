"""Request bodies for /sql/* (docs/API.md 3.6). Responses are the dictionaries
produced by the policy and execution services (shapes in section 7)."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.common import Dialect, StrictModel

# Larger than SQL_MAX_QUERY_CHARS on purpose: oversize SQL must reach the gate so
# it is reported as a policy decision / 413, not as a schema validation error.
SQL_FIELD_MAX = 400_000

ExecuteSource = Literal["studio", "ask", "builder", "history_replay", "saved_query", "image"]


class ValidateRequest(StrictModel):
    connection_id: str = Field(min_length=1, max_length=64)
    sql: str = Field(min_length=1, max_length=SQL_FIELD_MAX)
    mode: Literal["read_only", "read_write"] = "read_write"


class ExecuteRequest(StrictModel):
    connection_id: str = Field(min_length=1, max_length=64)
    sql: str = Field(min_length=1, max_length=SQL_FIELD_MAX)
    source: ExecuteSource = "studio"
    draft_id: str | None = Field(default=None, max_length=64)
    max_rows: int | None = Field(default=None, ge=1, le=1_000_000)


class ExplainRequest(StrictModel):
    connection_id: str = Field(min_length=1, max_length=64)
    sql: str = Field(min_length=1, max_length=SQL_FIELD_MAX)
    analyze: bool = False


class FormatRequest(StrictModel):
    sql: str = Field(min_length=1, max_length=SQL_FIELD_MAX)
    dialect: Dialect = "postgres"
