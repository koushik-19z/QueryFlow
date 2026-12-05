"""Request body for POST /query-builder/sql (docs/API.md 3.8)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, model_validator

from app.schemas.common import StrictModel
from app.schemas.tables import FilterOp

Aggregate = Literal["count", "count_distinct", "sum", "avg", "min", "max"]


class BuilderColumnRef(StrictModel):
    table: str = Field(min_length=1, max_length=200)
    column: str = Field(min_length=1, max_length=200)


class BuilderColumn(BuilderColumnRef):
    aggregate: Aggregate | None = None
    alias: str | None = Field(default=None, max_length=63)


class BuilderJoinOn(StrictModel):
    left: BuilderColumnRef
    right: BuilderColumnRef


class BuilderJoin(StrictModel):
    type: Literal["inner", "left"] = "inner"
    table: str = Field(min_length=1, max_length=200)
    on: list[BuilderJoinOn] = Field(default_factory=list, max_length=8)


class BuilderFilter(BuilderColumnRef):
    op: FilterOp
    value: Any = None


class BuilderOrder(StrictModel):
    table: str | None = Field(default=None, max_length=200)
    column: str | None = Field(default=None, max_length=200)
    alias: str | None = Field(default=None, max_length=63)
    dir: Literal["asc", "desc"] = "asc"

    @model_validator(mode="after")
    def _one_target(self) -> "BuilderOrder":
        if not self.alias and not (self.table and self.column):
            raise ValueError("Give either alias, or table and column.")
        return self


class QueryBuilderRequest(StrictModel):
    connection_id: str = Field(min_length=1, max_length=64)
    base_table: str = Field(min_length=1, max_length=200)
    distinct: bool = False
    columns: list[BuilderColumn] = Field(default_factory=list, max_length=100)
    joins: list[BuilderJoin] = Field(default_factory=list, max_length=20)
    filters: list[BuilderFilter] = Field(default_factory=list, max_length=50)
    group_by: list[BuilderColumnRef] = Field(default_factory=list, max_length=60)
    order_by: list[BuilderOrder] = Field(default_factory=list, max_length=20)
    limit: int | None = Field(default=None, ge=1)
