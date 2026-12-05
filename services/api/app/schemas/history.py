"""Query-parameter types for /history and /audit-events (docs/API.md 3.10)."""

from __future__ import annotations

from typing import Literal

RunStatus = Literal["succeeded", "failed", "denied", "timeout", "rolled_back", "unknown"]
RunType = Literal["select", "explain", "mutation", "ddl", "import"]
RunSource = Literal["studio", "ask", "builder", "history_replay", "saved_query", "image", "data_browser", "import"]
AuditOutcome = Literal["success", "denied", "error"]
ActorScope = Literal["me", "all"]
