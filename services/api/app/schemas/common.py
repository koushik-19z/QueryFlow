"""Shared Pydantic base types (docs/API.md sections 1 and 7)."""

from __future__ import annotations

from typing import Generic, Literal, TypeVar

from pydantic import BaseModel, ConfigDict

T = TypeVar("T")

WorkspaceRole = Literal["viewer", "editor", "admin", "owner"]
AssignableRole = Literal["viewer", "editor", "admin"]
RiskLevel = Literal["low", "medium", "high"]
Dialect = Literal["postgres"]


class StrictModel(BaseModel):
    """Base for every request body: unknown fields are rejected (422)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ApiModel(BaseModel):
    """Base for response bodies."""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)


class UserRef(ApiModel):
    id: str
    email: str
    display_name: str


class ItemList(ApiModel, Generic[T]):
    items: list[T]


class Paginated(ApiModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


class ErrorDetail(ApiModel):
    code: str
    message: str
    details: dict = {}


class ErrorBody(ApiModel):
    error: ErrorDetail


def paginated(items: list, total: int, page: int, page_size: int) -> dict:
    return {"items": items, "total": int(total), "page": page, "page_size": page_size}
