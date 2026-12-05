"""Text-to-SQL draft pipeline and SQL explanation (plan 5.1, docs/API.md 3.13).

    schema retrieval -> model (strict JSON) -> parse / ground / policy through the
    REAL policy gate -> one automatic repair attempt -> stored draft

The model output is a candidate only. This module never executes SQL and never
opens a target connection; a draft whose candidate fails the gate is returned
with ``sql: null`` (``candidate_sql`` is display-only)."""

from __future__ import annotations

import re
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.v1.deps import ConnectionContext, get_connection_for_user, require_workspace_role, role_at_least
from app.core.config import get_settings
from app.core.errors import AppError, BadRequestError, ConflictError, NotFoundError
from app.core.time import iso, utcnow
from app.models import QueryDraft, User
from app.schemas.ai import ExplainSqlRequest, SqlDraftRequest
from app.schemas.schema import SchemaSnapshotOut
from app.services.ai import (
    PROMPT_VERSIONS,
    ModelResult,
    build_schema_context,
    get_provider,
    log_model_call,
    model_info,
    prompts,
    text_model_id,
)
from app.services.ai.base import friendly_failure
from app.services.audit import record_event
from app.services.schema import get_snapshot
from app.services.sql_policy import PolicyDecision, parse_one, validate_sql

MAX_TURNS = 6
NO_REPAIR_CODES = {"MUTATION_NOT_ALLOWED_IN_READ_ONLY", "ROLE_FORBIDDEN", "QUERY_TOO_LARGE"}
INTENT_KINDS = ("select", "insert", "update", "delete", "ddl", "other")
_BENGALI_RE = re.compile(r"[ঀ-৿]")
_LANG_RE = re.compile(r"^[a-zA-Z]{2,3}$")
_ID_RE = re.compile(r"^[0-9a-fA-F-]{1,64}$")


# --------------------------------------------------------------------------- #
# Normalisation of untrusted model output
# --------------------------------------------------------------------------- #

def _text(value: object, limit: int = 2000) -> str:
    return str(value).strip()[:limit] if isinstance(value, (str, int, float)) and not isinstance(value, bool) else ""


def _strings(value: object, *, max_items: int = 12, limit: int = 300) -> list[str]:
    if not isinstance(value, list):
        return []
    out = [_text(v, limit) for v in value]
    return [v for v in out if v][:max_items]


def _steps(value: object) -> list[dict]:
    steps = []
    for item in value if isinstance(value, list) else []:
        if isinstance(item, dict) and _text(item.get("detail")):
            steps.append({"title": _text(item.get("title"), 60) or "Step", "detail": _text(item.get("detail"), 600)})
    return steps[:8]


def _language(value: object, prompt: str) -> str:
    tag = _text(value, 12).split("-")[0].lower()
    if _LANG_RE.match(tag):
        return tag
    return "bn" if _BENGALI_RE.search(prompt) else "en"


def _intent(value: object, assumptions: list[str], clarification: bool, fallback_kind: str) -> dict:
    raw = value if isinstance(value, dict) else {}
    kind = _text(raw.get("intent"), 20).lower()
    filters = []
    for item in raw.get("filters") if isinstance(raw.get("filters"), list) else []:
        if isinstance(item, dict) and _text(item.get("field")):
            val = item.get("value")
            filters.append({"field": _text(item.get("field"), 120), "operator": _text(item.get("operator"), 20) or "=",
                            "value": val if isinstance(val, (str, int, float, bool)) or val is None else str(val)})
    aggregations = []
    for item in raw.get("aggregations") if isinstance(raw.get("aggregations"), list) else []:
        if isinstance(item, dict) and _text(item.get("function")):
            aggregations.append({"function": _text(item.get("function"), 40), "field": _text(item.get("field"), 120)})
    order_by = []
    for item in raw.get("order_by") if isinstance(raw.get("order_by"), list) else []:
        if isinstance(item, dict) and _text(item.get("field")):
            direction = _text(item.get("direction"), 8).lower()
            order_by.append({"field": _text(item.get("field"), 120),
                             "direction": direction if direction in ("asc", "desc") else "asc"})
    limit = raw.get("limit")
    return {
        "intent": kind if kind in INTENT_KINDS else fallback_kind,
        "entities": _strings(raw.get("entities"), max_items=20, limit=120),
        "fields": _strings(raw.get("fields"), max_items=40, limit=120),
        "filters": filters[:20],
        "aggregations": aggregations[:20],
        "group_by": _strings(raw.get("group_by"), max_items=20, limit=120),
        "order_by": order_by[:10],
        "limit": int(limit) if isinstance(limit, int) and not isinstance(limit, bool) and limit >= 0 else None,
        "assumptions": list(assumptions),
        "clarification_required": clarification,
    }


def _clean_sql(value: object) -> str:
    sql = str(value).strip() if isinstance(value, str) else ""
    if sql.startswith("```"):
        sql = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", sql).strip()
    while sql.endswith(";"):
        sql = sql[:-1].rstrip()
    return sql


def _validation(decision: PolicyDecision | None, status: str) -> dict:
    if decision is None:
        return {"status": "skipped", "checks": [], "violations": []}
    body = decision.to_dict()
    return {"status": status, "checks": body["checks"], "violations": body["violations"]}


def _violation_lines(decision: PolicyDecision) -> list[str]:
    lines = []
    for violation in decision.violations:
        line = f"{violation.code}: {violation.message}"
        suggestions = violation.detail.get("suggestions") if isinstance(violation.detail, dict) else None
        if suggestions:
            line += f" (closest existing names: {', '.join(str(s) for s in suggestions[:5])})"
        lines.append(line)
    return lines or ["The statement was denied by policy."]


# --------------------------------------------------------------------------- #
# Conversation handling
# --------------------------------------------------------------------------- #

def _own_draft(db: Session, user: User, draft_id: str, *, workspace_id: str | None = None) -> QueryDraft:
    row = db.get(QueryDraft, draft_id) if _ID_RE.match(draft_id or "") else None
    if row is None or row.user_id != user.id or (workspace_id and row.workspace_id != workspace_id):
        raise NotFoundError("draft", draft_id)
    return row


def _resolve_conversation(db: Session, user: User, workspace_id: str, conversation_id: str | None,
                          parent_draft_id: str | None) -> tuple[str, QueryDraft | None]:
    parent = _own_draft(db, user, parent_draft_id, workspace_id=workspace_id) if parent_draft_id else None
    if conversation_id:
        if not _ID_RE.match(conversation_id):
            raise NotFoundError("conversation", conversation_id)
        if parent is not None and parent.conversation_id != conversation_id:
            raise BadRequestError("parent_draft_id does not belong to conversation_id.",
                                  details={"conversation_id": conversation_id})
        exists = db.execute(
            select(func.count()).select_from(QueryDraft).where(
                QueryDraft.conversation_id == conversation_id, QueryDraft.workspace_id == workspace_id,
                QueryDraft.user_id == user.id)
        ).scalar_one()
        if not exists:
            raise NotFoundError("conversation", conversation_id)
        return conversation_id, parent
    if parent is not None:
        return parent.conversation_id, parent
    return str(uuid.uuid4()), None


def _load_turns(db: Session, user: User, workspace_id: str, conversation_id: str,
                before: QueryDraft | None = None) -> list[dict]:
    query = select(QueryDraft).where(
        QueryDraft.conversation_id == conversation_id, QueryDraft.workspace_id == workspace_id,
        QueryDraft.user_id == user.id)
    if before is not None:
        query = query.where(QueryDraft.created_at < before.created_at)
    rows = list(db.execute(query.order_by(QueryDraft.created_at.desc()).limit(MAX_TURNS)).scalars())
    turns = []
    for row in reversed(rows):
        stored = row.response_json or {}
        turns.append({
            "prompt": row.prompt or stored.get("prompt") or "",
            "sql": row.sql_text or None,
            "question": stored.get("clarification_question") if row.status == "clarification_required" else None,
            "status": row.status,
        })
    return turns


# --------------------------------------------------------------------------- #
# The pipeline
# --------------------------------------------------------------------------- #

class _Outcome:
    """What one model answer amounts to after the policy gate."""

    def __init__(self, data: dict, snapshot: SchemaSnapshotOut, mode: str, role: str):
        self.data = data
        model_status = _text(data.get("status"), 40).lower()
        self.sql = _clean_sql(data.get("sql"))
        self.decision: PolicyDecision | None = None
        question = _text(data.get("clarification_question"), 600)
        if model_status == "refused":
            self.kind = "refused"
        elif model_status == "clarification_required" or (not self.sql and question):
            self.kind = "clarification_required"
        else:
            # Parse, ground and classify with the same gate that guards execution.
            self.decision = validate_sql(self.sql, snapshot, "read_write" if mode == "read_write" else "read_only",
                                         role)
            self.kind = "rejected" if self.decision.denied else "ready"

    @property
    def repairable(self) -> bool:
        return (self.kind == "rejected" and self.decision is not None
                and not (set(self.decision.violation_codes()) & NO_REPAIR_CODES))


def _fail(db: Session, ctx: ConnectionContext, exc: AppError, *, operation: str, event_type: str,
          metadata: dict | None = None) -> None:
    db.rollback()
    try:
        record_event(
            db, workspace_id=ctx.workspace_id, actor_id=ctx.user.id, event_type=event_type, outcome="error",
            target_type="connection", target_id=ctx.connection.id,
            summary=f"{operation} failed: {friendly_failure(exc.code)}",
            metadata={"error_code": exc.code, "provider": exc.details.get("provider"),
                      "attempts": exc.details.get("attempts"), "reason": exc.details.get("reason"),
                      **(metadata or {})},
        )
    except Exception:  # noqa: BLE001 - never mask the model error
        db.rollback()


def _generate(db: Session, user: User, ctx: ConnectionContext, *, prompt: str, requested_mode: str,
              conversation_id: str, parent: QueryDraft | None, turns: list[dict], current_sql: str | None = None,
              previous_candidate: str | None = None, feedback: str | None = None,
              regenerate: bool = False) -> dict:
    settings = get_settings()
    mode = requested_mode if (requested_mode == "read_write" and role_at_least(ctx.role, "editor")) else "read_only"
    snapshot = get_snapshot(db, ctx.connection)
    retrieval_text = " ".join([t.get("prompt") or "" for t in turns] + [prompt, feedback or ""])
    schema_text, context_tables = build_schema_context(snapshot, retrieval_text)

    provider = get_provider()
    model_id = text_model_id(provider)
    results: list[ModelResult] = []

    def call(**extra: object) -> dict:
        result = provider.generate_json(
            system=prompts.SQL_DRAFT_SYSTEM,
            user=prompts.build_sql_draft_user(
                mode=mode, schema_text=schema_text, schema_version=snapshot.version, prompt=prompt, turns=turns,
                current_sql=current_sql, **extra),  # type: ignore[arg-type]
            response_schema=prompts.SQL_DRAFT_SCHEMA, model=model_id,
            temperature=0.5 if regenerate else 0.1,
        )
        results.append(result)
        return result.data if isinstance(result.data, dict) else {}

    try:
        data = call(previous_candidate=previous_candidate, feedback=feedback, regenerate=regenerate)
    except AppError as exc:
        _fail(db, ctx, exc, operation="Question answer", event_type="ai.draft.failed", metadata={"mode": mode})
        raise

    outcome = _Outcome(data, snapshot, mode, ctx.role)
    first_rejected: _Outcome | None = None
    repaired = False
    if outcome.repairable:
        first_rejected = outcome
        try:
            retry = _Outcome(
                call(previous_candidate=outcome.sql or "(empty)",
                     validation_errors=_violation_lines(outcome.decision)),  # type: ignore[arg-type]
                snapshot, mode, ctx.role)
            repaired = True
            outcome = retry
        except AppError:
            # The repair call failed; the first candidate stays rejected (never runnable).
            pass

    data = outcome.data
    decision = outcome.decision
    status = outcome.kind
    language = _language(data.get("language"), prompt)
    assumptions = _strings(data.get("assumptions"))
    explanation = _text(data.get("explanation"), 2000)
    steps = _steps(data.get("explanation_steps"))
    question: str | None = None
    options: list[str] = []
    sql: str | None = None
    candidate_sql: str | None = None
    tables_used: list[str] = []
    risk = "low"
    requires_approval = False
    validation_status = "skipped"

    if status == "ready" and decision is not None:
        sql = outcome.sql
        tables_used = list(decision.tables_used)
        risk = decision.risk
        requires_approval = bool(decision.requires_approval)
        validation_status = "requires_approval" if decision.status == "requires_approval" else "passed"
        if repaired and first_rejected is not None and first_rejected.decision is not None:
            assumptions.append("The first try did not pass the safety checks ("
                               + first_rejected.decision.first_message()[:200] + ") and was fixed automatically.")
        if not explanation:
            explanation = "Suggested query for your question. Check it before running."
    elif status == "rejected" and decision is not None:
        candidate_sql = outcome.sql or None
        tables_used = list(decision.tables_used)
        risk = decision.risk
        validation_status = "failed"
        steps = []
        reason = decision.first_message()
        if "MUTATION_NOT_ALLOWED_IN_READ_ONLY" in decision.violation_codes():
            explanation = ("This request would change data, but you asked in read-only mode. "
                           "Switch to \"Allow changes\" to prepare it for approval. "
                           "Nothing can be run from this answer.")
        elif "ROLE_FORBIDDEN" in decision.violation_codes():
            explanation = ("Your role in this workspace cannot request data changes. Nothing can be run from this "
                           "answer.")
        else:
            explanation = ("I could not write a query for this that passes QueryFlow's safety checks: "
                           f"{reason} Nothing can be run from this answer. Try rephrasing with the table and column "
                           "names shown under Tables.")
    elif status == "clarification_required":
        question = _text(data.get("clarification_question"), 600) or "Could you say more precisely what you need?"
        options = _strings(data.get("clarification_options"), max_items=4, limit=120)
        if not explanation:
            explanation = "Your question can be read in more than one way, so I need one detail first."
    else:  # refused
        steps = []
        if not explanation:
            explanation = ("I can't help with that request. QueryFlow only answers questions about the tables of the "
                           "connected database, within its safety rules.")

    fallback_kind = decision.statement_type if decision is not None and decision.statement_type in INTENT_KINDS \
        else ("select" if status in ("ready", "clarification_required") else "other")
    info = model_info(results, "sql_draft")
    now = utcnow()
    draft_id = str(uuid.uuid4())
    response = {
        "draft_id": draft_id,
        "conversation_id": conversation_id,
        "parent_draft_id": parent.id if parent is not None else None,
        "workspace_id": ctx.workspace_id,
        "connection_id": ctx.connection.id,
        "prompt": prompt,
        "language": language,
        "dialect": "postgres",
        "mode": mode,
        "status": status,
        "sql": sql,
        "candidate_sql": candidate_sql,
        "explanation": explanation,
        "explanation_steps": steps,
        "intent": _intent(data.get("intent"), assumptions, status == "clarification_required", fallback_kind),
        "assumptions": assumptions,
        "clarification_required": status == "clarification_required",
        "clarification_question": question,
        "clarification_options": options,
        "tables_used": tables_used,
        "risk": risk,
        "requires_approval": requires_approval,
        "validation": _validation(decision, validation_status),
        "model": info,
        "schema_version": snapshot.version,
        "created_at": iso(now),
    }

    stored = dict(response)
    if not settings.retain_prompts:
        stored["prompt"] = ""
    db.add(QueryDraft(
        id=draft_id, workspace_id=ctx.workspace_id, connection_id=ctx.connection.id, user_id=user.id,
        conversation_id=conversation_id, parent_draft_id=parent.id if parent is not None else None, source="ai",
        prompt=prompt if settings.retain_prompts else "", sql_text=sql, candidate_sql=candidate_sql,
        dialect="postgres", mode=mode, status=status, validation_state=validation_status, response_json=stored,
        model_name=info["model"], prompt_version=info["prompt_version"], latency_ms=info["latency_ms"],
        input_tokens=info["input_tokens"], output_tokens=info["output_tokens"], schema_version=snapshot.version,
        created_at=now,
    ))
    db.flush()
    summaries = {
        "ready": f"Suggested a {decision.statement_type.upper() if decision else 'SQL'} query for a question"
                 + (" that requires approval" if requires_approval else ""),
        "clarification_required": "Asked a follow-up question instead of guessing",
        "rejected": "Suggested query failed the safety checks and was not offered to run",
        "refused": "Declined a request outside the safety rules",
    }
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=user.id, event_type="ai.draft.created",
        outcome="denied" if status == "rejected" else "success", target_type="draft", target_id=draft_id,
        summary=summaries[status],
        metadata={
            "status": status, "validation_status": validation_status, "mode": mode, "language": language,
            "provider": info["provider"], "model": info["model"], "prompt_version": info["prompt_version"],
            "latency_ms": info["latency_ms"], "input_tokens": info["input_tokens"],
            "output_tokens": info["output_tokens"], "attempts": info["attempts"], "model_calls": len(results),
            "repair_attempted": first_rejected is not None, "repaired": bool(repaired and status == "ready"),
            "tables": tables_used, "context_tables": len(context_tables), "schema_version": snapshot.version,
            "violations": decision.violation_codes() if decision is not None else [],
            "statement_type": decision.statement_type if decision is not None else None,
            "query_hash": decision.query_hash if decision is not None and sql else None,
            "conversation_id": conversation_id, "regenerated": regenerate,
        },
        commit=False,
    )
    db.commit()
    log_model_call("sql_draft", info, f"{status}/{validation_status}")
    return response


def create_draft(db: Session, user: User, body: SqlDraftRequest) -> dict:
    require_workspace_role(db, user, body.workspace_id)
    ctx = get_connection_for_user(db, user, body.connection_id)
    if ctx.workspace_id != body.workspace_id:
        raise NotFoundError("connection", body.connection_id)
    conversation_id, parent = _resolve_conversation(db, user, ctx.workspace_id, body.conversation_id,
                                                    body.parent_draft_id)
    turns = _load_turns(db, user, ctx.workspace_id, conversation_id) if (body.conversation_id or parent) else []
    return _generate(
        db, user, ctx, prompt=body.prompt, requested_mode=body.mode, conversation_id=conversation_id, parent=parent,
        turns=turns, current_sql=(body.current_sql or "").strip() or None,
    )


def regenerate_draft(db: Session, user: User, draft_id: str, feedback: str | None) -> dict:
    draft = _own_draft(db, user, draft_id)
    require_workspace_role(db, user, draft.workspace_id)
    if not draft.connection_id:
        raise ConflictError("The connection this draft was made for no longer exists.", code="INVALID_STATE",
                            details={"state": "connection_deleted", "allowed": []})
    ctx = get_connection_for_user(db, user, draft.connection_id)
    if not draft.prompt:
        raise ConflictError("The original request was not retained, so it cannot be regenerated. Ask again instead.",
                            code="INVALID_STATE", details={"state": "prompt_not_retained", "allowed": []})
    turns = _load_turns(db, user, draft.workspace_id, draft.conversation_id, before=draft)
    return _generate(
        db, user, ctx, prompt=draft.prompt, requested_mode=draft.mode, conversation_id=draft.conversation_id,
        parent=draft, turns=turns, previous_candidate=draft.sql_text or draft.candidate_sql or None,
        feedback=(feedback or "").strip() or None, regenerate=True,
    )


# --------------------------------------------------------------------------- #
# Reading drafts
# --------------------------------------------------------------------------- #

def draft_to_dict(row: QueryDraft) -> dict:
    body = dict(row.response_json or {})
    body.setdefault("draft_id", row.id)
    body["connection_id"] = row.connection_id or body.get("connection_id")
    return body


def list_drafts(db: Session, user: User, workspace_id: str, *, conversation_id: str | None, offset: int,
                limit: int) -> tuple[list[dict], int]:
    require_workspace_role(db, user, workspace_id)
    conditions = [QueryDraft.workspace_id == workspace_id, QueryDraft.user_id == user.id, QueryDraft.source == "ai"]
    if conversation_id:
        conditions.append(QueryDraft.conversation_id == conversation_id)
    total = db.execute(select(func.count()).select_from(QueryDraft).where(*conditions)).scalar_one()
    order = (QueryDraft.created_at.asc(), QueryDraft.id) if conversation_id else (QueryDraft.created_at.desc(),
                                                                                  QueryDraft.id)
    rows = db.execute(select(QueryDraft).where(*conditions).order_by(*order).offset(offset).limit(limit)).scalars()
    return [draft_to_dict(r) for r in rows], int(total)


def get_draft(db: Session, user: User, draft_id: str) -> dict:
    row = db.get(QueryDraft, draft_id) if _ID_RE.match(draft_id or "") else None
    if row is None:
        raise NotFoundError("draft", draft_id)
    try:
        member = require_workspace_role(db, user, row.workspace_id)
    except NotFoundError:
        raise NotFoundError("draft", draft_id) from None
    if row.user_id != user.id and not role_at_least(member.role, "admin"):
        raise NotFoundError("draft", draft_id)
    return draft_to_dict(row)


# --------------------------------------------------------------------------- #
# Explain arbitrary editor SQL
# --------------------------------------------------------------------------- #

BLOCKED_WARNING = "This statement is blocked by QueryFlow policy and cannot be run."
APPROVAL_WARNING = "This statement changes data. It can only run through an approved change request."
CHANGE_TYPES = {"insert", "update", "delete", "create", "alter", "drop", "truncate", "grant", "revoke", "copy"}


def explain_sql(db: Session, user: User, body: ExplainSqlRequest) -> dict:
    ctx = get_connection_for_user(db, user, body.connection_id)
    limit = get_settings().sql_max_query_chars
    if len(body.sql) > limit:
        raise AppError("PAYLOAD_TOO_LARGE", f"The SQL text is longer than {limit} characters.", status_code=413,
                       details={"limit": limit})
    parse_one(body.sql)  # 400 SQL_PARSE_ERROR before any model call
    snapshot = get_snapshot(db, ctx.connection)
    decision = validate_sql(body.sql, snapshot, "read_write", ctx.role)
    schema_text, _ = build_schema_context(snapshot, body.sql, must_include=list(decision.tables_used))

    provider = get_provider()
    try:
        result = provider.generate_json(
            system=prompts.SQL_EXPLAIN_SYSTEM,
            user=prompts.build_sql_explain_user(sql=body.sql, schema_text=schema_text,
                                                schema_version=snapshot.version, language=body.language),
            response_schema=prompts.SQL_EXPLAIN_SCHEMA, model=text_model_id(provider), temperature=0.1,
        )
    except AppError as exc:
        _fail(db, ctx, exc, operation="Query explanation", event_type="ai.explain",
              metadata={"query_hash": decision.query_hash})
        raise
    data = result.data if isinstance(result.data, dict) else {}
    info = model_info([result], "sql_explain")

    warnings: list[str] = []
    if decision.denied:
        warnings.append(BLOCKED_WARNING)
        warnings.extend(v.message for v in decision.violations[:3])
    elif decision.requires_approval:
        warnings.append(APPROVAL_WARNING)
    warnings.extend(decision.warnings)
    warnings.extend(_strings(data.get("warnings"), max_items=6, limit=300))
    seen: set[str] = set()
    warnings = [w for w in warnings if not (w in seen or seen.add(w))]

    response = {
        "summary": _text(data.get("summary"), 1500) or "No explanation was produced for this statement.",
        "steps": _steps(data.get("steps")),
        "tables_used": list(decision.tables_used),          # from the gate, not the model
        "filters": _strings(data.get("filters"), max_items=20, limit=300),
        "joins": _strings(data.get("joins"), max_items=20, limit=300),
        "output_description": _text(data.get("output_description"), 1000),
        "changes_data": decision.statement_type in CHANGE_TYPES,   # from the gate, not the model
        "warnings": warnings,
        "policy": decision.to_dict(),
        "model": info,
    }
    record_event(
        db, workspace_id=ctx.workspace_id, actor_id=user.id, event_type="ai.explain", target_type="connection",
        target_id=ctx.connection.id, summary=f"Explained a {decision.statement_type.upper()} statement "
        "in plain English",
        metadata={"statement_type": decision.statement_type, "policy_status": decision.status,
                  "query_hash": decision.query_hash, "tables": list(decision.tables_used), "language": body.language,
                  "provider": info["provider"], "model": info["model"], "prompt_version": info["prompt_version"],
                  "latency_ms": info["latency_ms"], "input_tokens": info["input_tokens"],
                  "output_tokens": info["output_tokens"], "attempts": info["attempts"]},
    )
    log_model_call("sql_explain", info, decision.status)
    return response


__all__ = ["create_draft", "regenerate_draft", "list_drafts", "get_draft", "explain_sql", "draft_to_dict",
           "PROMPT_VERSIONS"]
