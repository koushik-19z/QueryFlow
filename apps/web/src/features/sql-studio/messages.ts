// Message log entries for the Messages tab, including the plain-language explanations of failure states
// required by plan section 7.5. Wording rules: never suggest bypassing a control, never claim more than the
// server reported.
import { describeError } from "@/components";
import { isApiError } from "@/lib/api/client";
import type { PolicyResult } from "@/lib/api/types";

export type MessageLevel = "info" | "success" | "warning" | "error";
export type MessageAction = "refresh_schema" | "request_approval" | "validation_details";

export interface StudioMessage {
  id: string;
  at: number;
  level: MessageLevel;
  title: string;
  /** Short description of what happened. */
  body?: string;
  /** Plain-language explanation of what it means and what the user can safely do. */
  guidance?: string;
  lines?: string[];
  code?: string | null;
  runId?: string | null;
  sql?: string;
  action?: MessageAction;
}

export type MessageInput = Omit<StudioMessage, "id" | "at">;

let counter = 0;
export function makeMessage(input: MessageInput): StudioMessage {
  counter += 1;
  return { ...input, id: `m${Date.now().toString(36)}-${counter}`, at: Date.now() };
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

const SCHEMA_VIOLATIONS = new Set(["UNKNOWN_TABLE", "UNKNOWN_COLUMN", "AMBIGUOUS_COLUMN", "SCHEMA_NOT_ALLOWED"]);

export function policyOf(error: unknown): PolicyResult | null {
  if (!isApiError(error)) return null;
  const policy = error.details.policy;
  if (policy && typeof policy === "object" && "status" in policy && "checks" in policy) return policy as PolicyResult;
  return null;
}

function runIdOf(error: unknown): string | null {
  return isApiError(error) && typeof error.details.run_id === "string" ? error.details.run_id : null;
}

/** Friendly guidance for an error code (plan 7.5). Returns undefined when the server message is enough. */
export function guidanceFor(error: unknown): { guidance?: string; action?: MessageAction; lines?: string[] } {
  if (!isApiError(error)) return {};
  const d = error.details;
  switch (error.code) {
    case "QUERY_TIMEOUT": {
      const limit = typeof d.timeout_ms === "number" ? ` of ${(d.timeout_ms / 1000).toLocaleString()} s` : "";
      const serverSuggestions = Array.isArray(d.suggestions) && d.suggestions.length > 0;
      return {
        guidance: `The statement was cancelled because it ran past the server's time limit${limit}. Nothing was changed.`,
        lines: serverSuggestions
          ? undefined
          : ["Narrow the WHERE filters so fewer rows are scanned.", "Use a smaller date range.", "Add a LIMIT, or select fewer columns and joins.", "Open the Plan tab (Explain plan) to see which step is expensive."],
      };
    }
    case "DB_PERMISSION_DENIED":
      return {
        guidance:
          "The database role QueryFlow uses for this connection does not have the access this statement needs. This is enforced by the database itself. If you need this data, ask a workspace admin whether the connection's role should be granted access.",
      };
    case "SCHEMA_CHANGED":
      return {
        guidance: "The database schema changed after this SQL was written, so it no longer matches. Refresh the schema, then re-validate or adjust the SQL before running it.",
        action: "refresh_schema",
      };
    case "POLICY_DENIED": {
      const policy = policyOf(error);
      const schemaIssue = policy?.violations.some((v) => SCHEMA_VIOLATIONS.has(v.code)) ?? false;
      return schemaIssue
        ? {
            guidance:
              "The statement refers to a table or column that is not in the current schema snapshot. If the database changed recently, refresh the schema and validate again; otherwise correct the name.",
            action: "refresh_schema",
          }
        : { guidance: "The server's policy gate blocked this statement, so it was not sent to the database. The reasons are listed below.", action: "validation_details" };
    }
    case "APPROVAL_REQUIRED":
      return {
        guidance: "This statement changes data, so it cannot run from the editor. Preview its effect and send it for approval; an admin or owner must approve before anything is written.",
        action: "request_approval",
      };
    case "SQL_EXECUTION_ERROR": {
      const lines: string[] = [];
      if (typeof d.pg_code === "string") lines.push(`PostgreSQL error code ${d.pg_code}.`);
      if (typeof d.position === "number") lines.push(`Near character ${d.position} of the statement.`);
      return { guidance: "The statement passed validation but the database rejected it. It ran in a read-only transaction, so nothing was changed.", lines };
    }
    case "CONNECTION_UNAVAILABLE":
      return {
        guidance: "QueryFlow could not reach the target database. Read queries change nothing, so it is safe to try again once the connection is healthy (see Connections).",
      };
    case "PAYLOAD_TOO_LARGE":
      return { guidance: "The SQL text is longer than the server accepts. Shorten the statement." };
    case "SQL_PARSE_ERROR":
      return { guidance: "The server could not parse this text as a single PostgreSQL statement. Check the position below for a typo or a missing keyword." };
    case "INSUFFICIENT_ROLE":
      return { guidance: "Your workspace role does not allow this action. A workspace admin can change roles under Settings > Members." };
    case "RATE_LIMITED":
      return { guidance: "Too many AI requests in a short time. Wait a moment and try again." };
    case "MODEL_NOT_CONFIGURED":
      return { guidance: "No AI model key is configured on the server, so explanations are unavailable. Validation, Run and Explain plan do not need the model and still work." };
    case "MODEL_ERROR":
    case "MODEL_TIMEOUT":
      return { guidance: "The AI model did not return a usable answer. This does not affect your SQL; you can try again, or use Validate and Explain plan, which do not use the model." };
    case "NETWORK_ERROR":
    case "API_UNAVAILABLE":
      return { guidance: "The QueryFlow server could not be reached. Check that it is running, then try again." };
    default:
      return {};
  }
}

/** Builds a Messages-tab entry from any thrown value. */
export function errorToMessage(error: unknown, context: string, sql?: string): MessageInput {
  const info = describeError(error);
  const extra = guidanceFor(error);
  const timedOut = isApiError(error) && error.code === "QUERY_TIMEOUT";
  return {
    level: timedOut || (isApiError(error) && error.code === "APPROVAL_REQUIRED") ? "warning" : "error",
    title: `${context}: ${info.title}`,
    body: info.message,
    guidance: extra.guidance,
    lines: [...info.lines, ...(extra.lines ?? [])],
    code: info.code,
    runId: runIdOf(error),
    sql,
    action: extra.action,
  };
}
