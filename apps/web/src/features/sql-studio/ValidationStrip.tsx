import { ChevronDown, ChevronUp, RotateCw, ShieldAlert } from "lucide-react";
import { Button, Spinner, StatusPill, ValidationPanel, plainLanguage, type BadgeTone } from "@/components";
import { errorMessage } from "@/lib/api/client";
import type { PolicyResult } from "@/lib/api/types";

export interface ValidationStripProps {
  /** Result for exactly the text in the editor, or null when there is none (yet). */
  policy: PolicyResult | null;
  /** A validation request is in flight or the debounce is still waiting. */
  pending: boolean;
  empty: boolean;
  error: unknown;
  expanded: boolean;
  canRequestApproval: boolean;
  onToggle(): void;
  onRetry(): void;
  onRequestApproval(): void;
}

/** Violation codes that mean "this kind of statement is never run from the editor". */
const BLOCKED_KIND = new Set(["DDL_NOT_ALLOWED_HERE", "STATEMENT_NOT_ALLOWED"]);

/** One friendly sentence for the server's answer. Everything here is derived from the server's result. */
export function statusLine(policy: PolicyResult): { tone: BadgeTone; label: string; text: string } {
  if (policy.status === "denied") {
    const first = policy.violations[0];
    const more = policy.violations.length > 1 ? ` (+${policy.violations.length - 1} more)` : "";
    if (first && BLOCKED_KIND.has(first.code) && policy.statement_type !== "unknown" && policy.statement_type !== "other") {
      return { tone: "danger", label: "Not allowed", text: `${policy.statement_type.toUpperCase()} statements are blocked to protect your data.${more}` };
    }
    return { tone: "danger", label: "Not allowed", text: `${plainLanguage(first?.message ?? "This query isn't allowed by the safety rules.")}${more}` };
  }
  if (policy.status === "requires_approval") {
    const where = policy.tables_used.length > 0 ? ` in ${policy.tables_used.join(", ")}` : "";
    const what = policy.statement_type === "unknown" || policy.statement_type === "other" ? "query" : policy.statement_type.toUpperCase();
    return { tone: "warning", label: "Needs approval", text: `This ${what} changes data${where}. It runs only after an admin or owner approves it.` };
  }
  if (policy.warnings.length > 0) return { tone: "success", label: "Ready to run", text: plainLanguage(policy.warnings[0] ?? "") };
  if (policy.statement_type === "explain") return { tone: "success", label: "Ready to run", text: "Read-only: shows how the database would run a query." };
  return { tone: "success", label: "Ready to run", text: "Read-only: this query only looks at data and can't change anything." };
}

/** Live status line under the editor with expandable details. Everything shown is the server's answer. */
export function ValidationStrip({ policy, pending, empty, error, expanded, canRequestApproval, onToggle, onRetry, onRequestApproval }: ValidationStripProps) {
  const mutation = policy?.status === "requires_approval";
  const line = policy ? statusLine(policy) : null;
  return (
    <section aria-label="Query status" className="qf-card shrink-0 overflow-hidden">
      <div className="flex min-h-[2.75rem] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2" aria-live="polite">
        {error ? (
          <>
            <StatusPill tone="danger">Couldn't check</StatusPill>
            <span role="alert" className="min-w-0 flex-1 truncate text-sm text-fg" title={errorMessage(error)}>
              {plainLanguage(errorMessage(error))}
            </span>
            <Button size="sm" icon={<RotateCw />} onClick={onRetry}>
              Try again
            </Button>
          </>
        ) : empty ? (
          <>
            <StatusPill tone="neutral">Waiting for a query</StatusPill>
            <span className="min-w-0 flex-1 text-sm text-muted">Write one SQL statement. We check it as you type, and Run turns on once it's safe.</span>
          </>
        ) : policy && line ? (
          <>
            <StatusPill tone={line.tone}>{line.label}</StatusPill>
            <span className={`min-w-0 flex-1 truncate text-sm ${line.tone === "danger" ? "text-danger" : "text-fg"}`} title={line.text}>
              {line.text}
            </span>
            {pending && <Spinner size="sm" label="Checking again…" />}
            <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls="studio-validation-details" onClick={onToggle} iconRight={expanded ? <ChevronDown /> : <ChevronUp />}>
              {expanded ? "Hide details" : "Details"}
            </Button>
          </>
        ) : (
          <>
            <StatusPill tone="neutral">Checking</StatusPill>
            <Spinner size="sm" label="Checking your query…" />
          </>
        )}
      </div>

      {mutation && !pending && policy && (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-t border-warning/20 bg-warning-soft px-4 py-2.5">
          <ShieldAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-fg">
            <span className="font-semibold">This query changes data.</span> SQL Studio never runs it straight away: you see which rows it would touch, then an admin or owner approves
            it before anything is written.
          </p>
          {canRequestApproval ? (
            <Button size="sm" variant="primary" onClick={onRequestApproval}>
              Preview and request approval
            </Button>
          ) : (
            <span className="text-xs text-muted">Your role can look at data but can't ask for changes.</span>
          )}
        </div>
      )}

      {expanded && policy && !error && (
        <div id="studio-validation-details" className="max-h-56 overflow-y-auto border-t border-line px-2 pb-2 pt-1">
          <ValidationPanel policy={policy} loading={pending} title="Safety check details" className="border-0" />
        </div>
      )}
    </section>
  );
}
