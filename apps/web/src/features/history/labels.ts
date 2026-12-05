import { plainLanguage } from "@/components";
import type { AuditEvent, JsonValue, RunSource, RunType } from "@/lib/api/types";
import { formatDuration, humanize, shortHash } from "@/lib/format";

/** Plain names for where a query came from (matches the Home page wording). */
export const SOURCE_NAMES: Record<RunSource, string> = {
  studio: "SQL Studio",
  ask: "Ask QueryFlow",
  builder: "Query Builder",
  history_replay: "Run again from history",
  saved_query: "Saved query",
  image: "Diagram to tables",
  data_browser: "Table change",
  import: "File import",
};

/** Plain names for the kind of query. */
export const RUN_TYPE_NAMES: Record<RunType, string> = {
  select: "Read data",
  explain: "Speed check",
  mutation: "Data change",
  ddl: "New tables",
  import: "File import",
};

/** Event-type prefixes for the activity log filter (the API accepts a prefix ending in "."). */
export const EVENT_GROUPS: { value: string; label: string }[] = [
  { value: "sql.", label: "Queries" },
  { value: "ai.", label: "Questions and explanations" },
  { value: "mutation.", label: "Data changes" },
  { value: "approval.", label: "Approvals" },
  { value: "ddl.", label: "New tables" },
  { value: "proposal.", label: "Table designs" },
  { value: "image.", label: "Diagrams" },
  { value: "import.", label: "File imports" },
  { value: "table.", label: "Browsing and exports" },
  { value: "saved_query.", label: "Saved queries" },
  { value: "schema.", label: "Table list updates" },
  { value: "connection.", label: "Databases" },
  { value: "member.", label: "Members" },
  { value: "workspace.", label: "Workspaces" },
  { value: "access.", label: "Blocked by role" },
  { value: "auth.", label: "Sign-ins and accounts" },
];

const EVENT_NAMES: Record<string, string> = {
  "sql.executed": "Query ran",
  "sql.explained": "Speed check ran",
  "sql.denied": "Blocked: not allowed",
  "sql.failed": "Query failed",
  "sql.timeout": "Query took too long",
  "ai.draft.created": "Question answered",
  "ai.draft.failed": "Couldn't answer a question",
  "ai.explain": "Query explained",
  "mutation.previewed": "Change previewed",
  "mutation.executed": "Change applied",
  "mutation.failed": "Change failed",
  "mutation.unknown": "Change result unclear",
  "approval.requested": "Approval requested",
  "approval.approved": "Change approved",
  "approval.rejected": "Change rejected",
  "approval.cancelled": "Request cancelled",
  "ddl.previewed": "New tables previewed",
  "ddl.executed": "Tables created",
  "ddl.failed": "Creating tables failed",
  "proposal.approved": "Table design approved",
  "proposal.updated": "Table design edited",
  "proposal.rejected": "Table design rejected",
  "image.analyzed": "Diagram read",
  "image.analysis_failed": "Couldn't read a diagram",
  "image.rejected": "Picture not accepted",
  "import.previewed": "File checked",
  "import.committed": "File imported",
  "import.failed": "Import failed",
  "table.browsed": "Table opened",
  "table.exported": "Table exported",
  "saved_query.created": "Query saved",
  "saved_query.updated": "Saved query updated",
  "saved_query.deleted": "Saved query deleted",
  "schema.refreshed": "Table list updated",
  "connection.created": "Database added",
  "connection.updated": "Database renamed",
  "connection.deleted": "Database removed",
  "connection.tested": "Connection tested",
  "member.added": "Member added",
  "member.role_changed": "Role changed",
  "member.removed": "Member removed",
  "workspace.created": "Workspace created",
  "access.denied": "Blocked: role not allowed",
  "auth.registered": "Account created",
  "auth.login": "Signed in",
  "auth.login_failed": "Sign-in failed",
};

/** "sql.executed" -> "Query ran". Unknown types fall back to readable words with no technology names. */
export function eventName(eventType: string): string {
  const known = EVENT_NAMES[eventType];
  if (known) return known;
  const words = eventType.startsWith("ai.") ? `Question help ${eventType.slice(3)}` : eventType;
  return plainLanguage(humanize(words));
}

function capitalize(text: string): string {
  // Leave emails and identifiers ("viewer@x.test removed ...") untouched.
  if (!text || /^\S*[@._]\S*/.test(text.split(" ")[0] ?? "")) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function plainSummary(text: string): string {
  return plainLanguage(text)
    .replace(/\bdenied by policy\b/gi, "blocked by a safety rule")
    .replace(/^Schema refreshed\b/i, "Table list read again");
}

function metaString(event: AuditEvent, key: string): string | null {
  const value = event.metadata?.[key];
  return typeof value === "string" && value ? value : null;
}

/** One readable sentence for an event. Question-answering events get fixed wording; everything else is cleaned server text. */
export function eventSummary(event: AuditEvent): string {
  const statement = metaString(event, "statement_type");
  const kind = statement && !["unknown", "other"].includes(statement) ? `${statement.toUpperCase()} ` : "";
  if (event.event_type === "ai.draft.created") {
    switch (metaString(event, "status")) {
      case "ready":
        return `Suggested a ${kind}query${metaString(event, "validation_status") === "requires_approval" ? " that needs approval before it can run" : ""}.`;
      case "clarification_required":
        return "Asked a follow-up question instead of guessing.";
      case "rejected":
        return "The suggested query didn't pass the safety checks, so it was not offered.";
      case "refused":
        return "Declined a request that isn't allowed.";
      default:
        return "Answered a question.";
    }
  }
  if (event.event_type === "ai.draft.failed") return "Couldn't answer the question this time. Trying again usually works.";
  if (event.event_type === "ai.explain") {
    return event.outcome === "success" ? `Explained a ${kind}query in plain English.` : "Couldn't explain the query this time.";
  }
  if (event.event_type === "image.analysis_failed") return "Couldn't read the picture. Try a clearer or smaller image.";
  return capitalize(plainSummary(event.summary));
}

// Metadata keys that describe how questions are answered internally; never shown to people.
const HIDDEN_KEY = /model|provider|token|prompt|latency|attempt|temperature|context_tables|repair|regenerat|conversation_id/i;
const HIDDEN_VALUE = /gemini|gpt|openai|anthropic|claude|\bllm\b/i;

export interface DetailItem {
  label: string;
  value: string;
}

const KEY_LABELS: Record<string, string> = {
  error_code: "Reference code",
  duration_ms: "Time taken",
  source: "From",
  run_type: "Kind",
  run_id: "Query ID",
  truncated: "Only first rows shown",
  query_hash: "Query fingerprint",
  schema_version: "Table list version",
  statement_type: "Kind of statement",
  policy_status: "Safety check",
  validation_status: "Safety check",
  tables: "Tables",
  row_count: "Rows",
  rows: "Rows",
  status: "Result",
  mode: "Mode",
  language: "Language",
  violations: "Rules broken",
  known_account: "Known account",
  email: "Email",
};

const VALUE_WORDS: Record<string, string> = {
  read_only: "Read-only",
  read_write: "Read and write",
  requires_approval: "Needs approval",
  passed: "Passed",
  failed: "Failed",
  allowed: "Allowed",
  denied: "Blocked",
  ready: "Ready",
  clarification_required: "Needed more detail",
  rejected: "Not offered",
  refused: "Declined",
};

function formatValue(value: JsonValue): string | null {
  if (value === null || value === "") return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return value.toLocaleString();
  if (typeof value === "string") {
    if (HIDDEN_VALUE.test(value)) return null;
    return VALUE_WORDS[value] ?? plainLanguage(value);
  }
  if (Array.isArray(value)) {
    const parts = value.map(formatValue).filter((v): v is string => !!v);
    return parts.length ? parts.join(", ") : null;
  }
  const nested = Object.entries(value)
    .filter(([k]) => !HIDDEN_KEY.test(k))
    .map(([k, v]) => {
      const text = formatValue(v);
      return text ? `${humanize(k)}: ${text}` : null;
    })
    .filter((v): v is string => !!v);
  return nested.length ? nested.join("; ") : null;
}

/** Keys whose values need their own formatting. */
function special(key: string, value: JsonValue): string | null {
  if (key === "duration_ms" && typeof value === "number") return formatDuration(value);
  if (key === "source" && typeof value === "string") return SOURCE_NAMES[value as RunSource] ?? humanize(value);
  if (key === "query_hash" && typeof value === "string") return shortHash(value, 12);
  if (key === "statement_type" && typeof value === "string") return value.toUpperCase();
  if (key === "run_type" && typeof value === "string") return RUN_TYPE_NAMES[value as RunType] ?? humanize(value);
  return null;
}

/** Readable "label: value" pairs from an event's metadata, with internal details removed. */
export function eventDetails(event: AuditEvent): DetailItem[] {
  return Object.entries(event.metadata ?? {})
    .filter(([key, value]) => !HIDDEN_KEY.test(key) && !(typeof value === "string" && /(^|_)(AI|MODEL|GEMINI|LLM|PROMPT)(_|$)/.test(value)))
    .map(([key, value]) => {
      const text = special(key, value) ?? formatValue(value);
      return text ? { label: KEY_LABELS[key] ?? humanize(key), value: text } : null;
    })
    .filter((item): item is DetailItem => !!item);
}
