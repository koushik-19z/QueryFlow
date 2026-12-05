import { ChevronDown, ChevronUp, RotateCw, ShieldAlert } from "lucide-react";
import { Badge, Button, PolicyBadge, RiskBadge, Spinner, ValidationPanel } from "@/components";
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

function summary(policy: PolicyResult): string {
  if (policy.violations.length > 0) {
    const first = policy.violations[0]?.message ?? "";
    return policy.violations.length > 1 ? `${first} (+${policy.violations.length - 1} more)` : first;
  }
  if (policy.status === "requires_approval") return "Changes data: cannot run from the editor; needs an approved request.";
  if (policy.warnings.length > 0) return policy.warnings[0] ?? "";
  const passed = policy.checks.filter((c) => c.passed).length;
  return `${passed} of ${policy.checks.length} server checks passed.`;
}

/** Live status line under the editor with an expandable ValidationPanel. Everything shown is the server's answer. */
export function ValidationStrip({ policy, pending, empty, error, expanded, canRequestApproval, onToggle, onRetry, onRequestApproval }: ValidationStripProps) {
  const mutation = policy?.status === "requires_approval";
  return (
    <div className="shrink-0 border-t border-line bg-surface">
      <div className="flex min-h-[2.25rem] flex-wrap items-center gap-2 px-3 py-1" aria-live="polite">
        <span className="text-2xs font-semibold uppercase tracking-wide text-muted">Server validation</span>
        {error ? (
          <>
            <span role="alert" className="min-w-0 flex-1 truncate text-xs text-danger">
              Validation request failed: {errorMessage(error)}
            </span>
            <Button size="sm" icon={<RotateCw />} onClick={onRetry}>
              Retry
            </Button>
          </>
        ) : empty ? (
          <span className="text-xs text-muted">Write one statement. It is checked by the server as you type; Run unlocks only when the server allows it.</span>
        ) : policy ? (
          <>
            <PolicyBadge status={policy.status} />
            {policy.statement_type !== "unknown" && <Badge>{policy.statement_type.toUpperCase()}</Badge>}
            <RiskBadge risk={policy.risk} />
            <span className={`min-w-0 flex-1 truncate text-xs ${policy.status === "denied" ? "text-danger" : "text-muted"}`} title={summary(policy)}>
              {summary(policy)}
            </span>
            {pending && <Spinner size="sm" label="Re-validating…" />}
            <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls="studio-validation-details" onClick={onToggle} icon={expanded ? <ChevronDown /> : <ChevronUp />}>
              {expanded ? "Hide details" : "Details"}
            </Button>
          </>
        ) : (
          <Spinner size="sm" label="Validating with the server…" />
        )}
      </div>

      {mutation && !pending && policy && (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-t border-warning/30 bg-warning-soft px-3 py-2">
          <ShieldAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-fg">
            <span className="font-medium">Destructive operation.</span> This {policy.statement_type.toUpperCase()} changes data
            {policy.tables_used.length > 0 && (
              <>
                {" "}
                in <span className="font-mono text-xs">{policy.tables_used.join(", ")}</span>
              </>
            )}
            . SQL Studio never runs it directly: preview the affected rows and send it for approval by an admin or owner.
          </p>
          {canRequestApproval ? (
            <Button size="sm" variant="primary" onClick={onRequestApproval}>
              Preview and request approval
            </Button>
          ) : (
            <span className="text-xs text-muted">Your role cannot request data changes.</span>
          )}
        </div>
      )}

      {expanded && policy && !error && (
        <div id="studio-validation-details" className="max-h-56 overflow-y-auto border-t border-line p-2">
          <ValidationPanel policy={policy} loading={pending} className="border-0" />
        </div>
      )}
    </div>
  );
}
