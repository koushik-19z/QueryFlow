"""Request bodies for /saved-queries (docs/API.md 3.11)."""

from __future__ import annotations

from pydantic import Field, field_validator, model_validator

from app.schemas.common import StrictModel
from app.schemas.sql import SQL_FIELD_MAX


def _clean_tags(tags: list[str] | None) -> list[str] | None:
    if tags is None:
        return None
    cleaned: list[str] = []
    for tag in tags:
        text = (tag or "").strip()
        if not text:
            continue
        if len(text) > 30:
            raise ValueError("Each tag is at most 30 characters.")
        if text not in cleaned:
            cleaned.append(text)
    if len(cleaned) > 10:
        raise ValueError("At most 10 tags are allowed.")
    return cleaned


class SavedQueryCreate(StrictModel):
    workspace_id: str = Field(min_length=1, max_length=64)
    connection_id: str | None = Field(default=None, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    sql_text: str = Field(min_length=1, max_length=SQL_FIELD_MAX)
    tags: list[str] | None = Field(default=None, max_length=50)

    _tags = field_validator("tags")(_clean_tags)


class SavedQueryUpdate(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    sql_text: str | None = Field(default=None, min_length=1, max_length=SQL_FIELD_MAX)
    tags: list[str] | None = Field(default=None, max_length=50)
    connection_id: str | None = Field(default=None, max_length=64)

    _tags = field_validator("tags")(_clean_tags)

    @model_validator(mode="after")
    def _at_least_one(self) -> "SavedQueryUpdate":
        if not self.model_fields_set:
            raise ValueError("Send at least one field to change.")
        for name in ("name", "sql_text"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null.")
        return self
