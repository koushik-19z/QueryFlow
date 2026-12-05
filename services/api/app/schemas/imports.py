"""Request bodies for /imports/csv/* (docs/API.md 3.12)."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.common import StrictModel

ImportColumnType = Literal["text", "integer", "bigint", "numeric", "boolean", "date", "timestamp", "timestamptz"]
IMPORT_TYPES: tuple[str, ...] = ("text", "integer", "bigint", "numeric", "boolean", "date", "timestamp",
                                 "timestamptz")


class ImportColumnSpec(StrictModel):
    source_name: str = Field(max_length=300)
    name: str = Field(min_length=1, max_length=63)
    type: str = Field(min_length=1, max_length=32)   # checked against IMPORT_TYPES -> 400 BAD_REQUEST
    nullable: bool = True
    include: bool = True


class ImportCommitRequest(StrictModel):
    import_id: str = Field(min_length=1, max_length=64)
    connection_id: str = Field(min_length=1, max_length=64)
    table_name: str = Field(min_length=1, max_length=63)
    columns: list[ImportColumnSpec] = Field(min_length=1, max_length=100)
    add_id_column: bool = True
    confirm: bool = False
