"""Request bodies for /ai/* (docs/API.md 3.13). Responses are plain dicts built
by app.services.ai.drafts in the exact ``SqlDraft`` / ``SqlExplanation`` shapes."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.common import Dialect, StrictModel


class SqlDraftRequest(StrictModel):
    workspace_id: str = Field(min_length=1, max_length=64)
    connection_id: str = Field(min_length=1, max_length=64)
    prompt: str = Field(min_length=1, max_length=2000)
    dialect: Dialect = "postgres"
    mode: Literal["read_only", "read_write"] = "read_only"
    conversation_id: str | None = Field(default=None, max_length=64)
    parent_draft_id: str | None = Field(default=None, max_length=64)
    current_sql: str | None = Field(default=None, max_length=20000)


class RegenerateRequest(StrictModel):
    feedback: str | None = Field(default=None, max_length=1000)


class ExplainSqlRequest(StrictModel):
    connection_id: str = Field(min_length=1, max_length=64)
    sql: str = Field(min_length=1)
    language: Literal["en", "bn"] = "en"
