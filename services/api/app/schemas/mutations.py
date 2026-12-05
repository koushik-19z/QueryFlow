"""Request bodies for mutations and approvals (docs/API.md 3.9)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, model_validator

from app.schemas.common import StrictModel
from app.schemas.sql import SQL_FIELD_MAX

MutationKind = Literal["row_update", "row_insert", "row_delete", "sql"]
ApprovalStatus = Literal["pending", "executed", "failed", "rejected", "cancelled", "unknown"]


class MutationSpec(StrictModel):
    """One requested change. Exactly the fields of its ``kind`` may be present."""

    kind: MutationKind
    table: str | None = Field(default=None, max_length=200)
    primary_key: dict[str, Any] | None = None
    changes: dict[str, Any] | None = None
    values: dict[str, Any] | None = None
    sql: str | None = Field(default=None, max_length=SQL_FIELD_MAX)

    @model_validator(mode="after")
    def _shape(self) -> "MutationSpec":
        allowed = {
            "row_update": {"table", "primary_key", "changes"},
            "row_insert": {"table", "values"},
            "row_delete": {"table", "primary_key"},
            "sql": {"sql"},
        }[self.kind]
        for name in ("table", "primary_key", "changes", "values", "sql"):
            value = getattr(self, name)
            if name in allowed and value is None:
                raise ValueError(f"{name} is required for kind {self.kind}.")
            if name not in allowed and value is not None:
                raise ValueError(f"{name} is not used for kind {self.kind}.")
        for name in ("primary_key", "changes", "values"):
            value = getattr(self, name)
            if value is not None and len(value) > 200:
                raise ValueError(f"{name} has too many entries.")
        if self.kind == "sql" and not (self.sql or "").strip():
            raise ValueError("sql must not be empty.")
        return self

    def spec_dict(self) -> dict:
        """Canonical JSON form stored on approvals (no connection_id, no nulls)."""
        data = self.model_dump(mode="json", exclude_none=True)
        data.pop("connection_id", None)
        return data


class MutationRequest(MutationSpec):
    connection_id: str = Field(min_length=1, max_length=64)


class ApprovalCreateRequest(StrictModel):
    workspace_id: str = Field(min_length=1, max_length=64)
    connection_id: str = Field(min_length=1, max_length=64)
    purpose: str = Field(min_length=3, max_length=500)
    mutation: MutationSpec
    mutation_hash: str = Field(min_length=8, max_length=80)
    draft_id: str | None = Field(default=None, max_length=64)


class ApprovalDecisionRequest(StrictModel):
    reason: str | None = Field(default=None, max_length=500)
    confirmation_text: str | None = Field(default=None, max_length=300)
    expected_affected_rows: int | None = Field(default=None, ge=0)


class ApprovalRejectRequest(StrictModel):
    reason: str = Field(min_length=3, max_length=500)


class EmptyRequest(StrictModel):
    pass
