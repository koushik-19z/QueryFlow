"""Types for the visual data browser (docs/API.md 3.7)."""

from __future__ import annotations

from typing import Literal

FilterOp = Literal[
    "eq", "neq", "gt", "gte", "lt", "lte", "contains", "starts_with", "ends_with", "in", "is_null", "is_not_null",
]
SortDirection = Literal["asc", "desc"]
