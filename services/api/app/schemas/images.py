"""Request bodies for /images/* and /proposals/* (docs/API.md 3.14).

The body models are deliberately permissive about *content* (names, type hints)
because the server re-normalises every identifier and type; they are strict
about *shape* (unknown fields are rejected)."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.common import StrictModel

SOURCE_TYPES: tuple[str, ...] = ("erd", "table_screenshot", "sql_task", "handwritten", "unknown")
SOURCE_TYPE_HINTS: tuple[str, ...] = ("auto", "erd", "table_screenshot", "sql_task", "handwritten")
CARDINALITIES: tuple[str, ...] = ("one_to_one", "one_to_many", "many_to_one", "many_to_many")
MAX_ENTITIES = 30
MAX_ATTRIBUTES = 60


class AttributeReference(StrictModel):
    entity: str = Field(min_length=1, max_length=200)
    attribute: str = Field(min_length=1, max_length=200)


class ProposalAttributeIn(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    type_hint: str = Field(default="text", max_length=80)
    key: Literal["primary", "foreign", "unique"] | None = None
    nullable: bool = True
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    references: AttributeReference | None = None


class ProposalEntityIn(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    attributes: list[ProposalAttributeIn] = Field(default_factory=list, max_length=200)


class ProposalRelationshipIn(StrictModel):
    from_entity: str = Field(min_length=1, max_length=200)
    to_entity: str = Field(min_length=1, max_length=200)
    from_attribute: str | None = Field(default=None, max_length=200)
    to_attribute: str | None = Field(default=None, max_length=200)
    cardinality: Literal["one_to_one", "one_to_many", "many_to_one", "many_to_many"] = "one_to_many"
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)


class SampleRowsIn(StrictModel):
    columns: list[str] = Field(default_factory=list, max_length=100)
    rows: list[list[str | None]] = Field(default_factory=list, max_length=50)


class ProposalBodyIn(StrictModel):
    source_type: Literal["erd", "table_screenshot", "sql_task", "handwritten", "unknown"] = "unknown"
    entities: list[ProposalEntityIn] = Field(default_factory=list, max_length=200)
    relationships: list[ProposalRelationshipIn] = Field(default_factory=list, max_length=400)
    warnings: list[str] = Field(default_factory=list, max_length=100)
    task_text: str | None = Field(default=None, max_length=8000)
    sample_rows: SampleRowsIn | None = None


class ProposalUpdateRequest(StrictModel):
    proposal: ProposalBodyIn


class ProposalApproveRequest(StrictModel):
    confirmation_text: str = Field(min_length=1, max_length=200)
    ddl_hash: str = Field(min_length=1, max_length=80)
    reason: str | None = Field(default=None, max_length=500)


class ProposalRejectRequest(StrictModel):
    reason: str = Field(min_length=3, max_length=500)
