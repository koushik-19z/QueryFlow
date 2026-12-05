"""Schema snapshot contracts (JSON shape = SchemaSnapshot in docs/API.md 3.4).

Serialize for responses with ``snapshot.model_dump(mode="json", by_alias=True)``."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class _Model(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


class ColumnInfo(_Model):
    name: str
    type: str
    nullable: bool
    default: str | None = None
    is_primary_key: bool = False
    is_foreign_key: bool = False
    is_unique: bool = False
    is_identity: bool = False
    ordinal: int
    comment: str | None = None


class ForeignKeyInfo(_Model):
    name: str
    columns: list[str]
    ref_schema: str
    ref_table: str
    ref_columns: list[str]
    on_update: str = "NO ACTION"
    on_delete: str = "NO ACTION"


class UniqueConstraintInfo(_Model):
    name: str
    columns: list[str]


class CheckConstraintInfo(_Model):
    name: str
    definition: str


class IndexInfo(_Model):
    name: str
    columns: list[str]
    unique: bool
    primary: bool
    definition: str


class TableInfo(_Model):
    # "schema" shadows a BaseModel attribute, hence the alias.
    schema_name: str = Field(alias="schema")
    name: str
    qualified_name: str
    kind: Literal["table", "view"] = "table"
    comment: str | None = None
    row_estimate: int | None = None
    columns: list[ColumnInfo] = Field(default_factory=list)
    primary_key: list[str] = Field(default_factory=list)
    foreign_keys: list[ForeignKeyInfo] = Field(default_factory=list)
    unique_constraints: list[UniqueConstraintInfo] = Field(default_factory=list)
    check_constraints: list[CheckConstraintInfo] = Field(default_factory=list)
    indexes: list[IndexInfo] = Field(default_factory=list)

    def column(self, name: str) -> ColumnInfo | None:
        for col in self.columns:
            if col.name == name:
                return col
        lowered = (name or "").lower()
        for col in self.columns:
            if col.name.lower() == lowered:
                return col
        return None

    def column_names(self) -> list[str]:
        return [col.name for col in self.columns]


class SchemaInfo(_Model):
    name: str
    tables: list[TableInfo] = Field(default_factory=list)


class SchemaSnapshotOut(_Model):
    id: str
    connection_id: str
    version: int
    hash: str
    captured_at: datetime
    dialect: str = "postgres"
    table_count: int
    column_count: int
    schemas: list[SchemaInfo]

    def tables(self) -> list[TableInfo]:
        return [table for schema in self.schemas for table in schema.tables]

    def find_table(self, name: str, schema: str | None = None) -> TableInfo | None:
        """Accepts ``students``, ``public.students`` or ``(name, schema)``. Unqualified
        names resolve ``public`` first, then ``sandbox``. Case-insensitive on unquoted names."""
        if not name:
            return None
        text = name.strip()
        if schema is None and "." in text:
            schema, _, text = text.rpartition(".")
        text = text.strip().strip('"')
        schema = schema.strip().strip('"') if schema else None
        candidates = self.schemas
        if schema is not None:
            wanted = schema.lower()
            candidates = [s for s in self.schemas if s.name.lower() == wanted]
        for exact in (True, False):
            for namespace in candidates:
                for table in namespace.tables:
                    if (table.name == text) if exact else (table.name.lower() == text.lower()):
                        return table
        return None

    def table_names(self) -> list[str]:
        return [table.qualified_name for table in self.tables()]

    def schema_names(self) -> list[str]:
        return [schema.name for schema in self.schemas]


class SchemaRefreshResult(_Model):
    changed: bool
    previous_version: int | None
    snapshot: SchemaSnapshotOut
