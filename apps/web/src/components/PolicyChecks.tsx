import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Hourglass, MinusCircle, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import type { DraftValidation, PolicyCheck, PolicyResult, PolicyViolation } from "@/lib/api/types";
import { humanize } from "@/lib/format";
import { Badge, RiskBadge, type BadgeTone } from "./Badge";
import { describeError, plainLanguage, Spinner } from "./Feedback";
import { cn } from "./cn";

type AnyPolicy = PolicyResult | DraftValidation;
type AnyStatus = AnyPolicy["status"];

function isPolicyResult(policy: AnyPolicy): policy is PolicyResult {
  return "statement_type" in policy;
}

const STATUS_META: Record<AnyStatus, { tone: BadgeTone; label: string; icon: ReactNode }> = {
  allowed: { tone: "success", label: "Allowed", icon: <ShieldCheck /> },
  passed: { tone: "success", label: "Checks passed", icon: <ShieldCheck /> },
  requires_approval: { tone: "warning", label: "Needs approval", icon: <Hourglass /> },
  denied: { tone: "danger", label: "Blocked by a safety rule", icon: <ShieldAlert /> },
  failed: { tone: "danger", label: "Checks failed", icon: <ShieldAlert /> },
  skipped: { tone: "neutral", label: "Not checked", icon: <MinusCircle /> },
};

/** Compact status pill for a server validation result. */
export function PolicyBadge({ status, className }: { status: AnyStatus; className?: string }) {
  const meta = STATUS_META[status] ?? STATUS_META.skipped;
  return (
    <Badge tone={meta.tone} icon={meta.icon} className={className}>
      {meta.label}
    </Badge>
  );
}

function detailText(violation: PolicyViolation): string | null {
  const detail = violation.detail ?? {};
  const suggestions = (detail as { suggestions?: unknown }).suggestions;
  if (Array.isArray(suggestions) && suggestions.length > 0) return `Did you mean: ${suggestions.map(String).join(", ")}?`;
  return null;
}

/** Plain names for the server's check ids, plus the sentence shown when the check passed. */
const CHECK_INFO: Record<string, { label: string; ok?: string }> = {
  size_limit: { label: "Not too long", ok: "The SQL is within the length limit." },
  parse: { label: "SQL is readable", ok: "QueryFlow could read the SQL." },
  single_statement: { label: "One statement", ok: "There is exactly one statement." },
  statement_type: { label: "Allowed kind of query" },
  dangerous_constructs: { label: "No blocked functions", ok: "No blocked functions or clauses are used." },
  system_catalogs: { label: "No hidden system tables", ok: "Only your own tables are used." },
  schema_grounding: { label: "Tables and columns exist", ok: "Every table and column it uses exists." },
  role_permission: { label: "Your role allows it" },
};

function checkLabel(name: string): string {
  return CHECK_INFO[name]?.label ?? humanize(name);
}

function checkMessage(check: PolicyCheck): string {
  if (check.passed) {
    const ok = CHECK_INFO[check.name]?.ok;
    if (ok) return ok;
    if (check.name === "statement_type") return /approv/i.test(check.message) ? "Allowed after review and approval." : "This kind of query is allowed.";
  }
  return plainLanguage(check.message);
}

function CheckRow({ check }: { check: PolicyCheck }) {
  return (
    <li className="flex items-start gap-2">
      {check.passed ? (
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
      ) : (
        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
      )}
      <span className="min-w-0">
        <span className="sr-only">{check.passed ? "Passed: " : "Failed: "}</span>
        <span className="font-medium text-fg">{checkLabel(check.name)}</span>
        <span className="text-muted"> - {checkMessage(check)}</span>
      </span>
    </li>
  );
}

export interface PolicyChecksProps {
  policy: AnyPolicy;
  /** Compact: violations and warnings only (plus a one-line summary of passed checks). */
  compact?: boolean;
  className?: string;
}

/** The server's check list, violations and warnings. Display only - the client never decides safety. */
export function PolicyChecks({ policy, compact = false, className }: PolicyChecksProps) {
  const checks = policy.checks ?? [];
  const violations = policy.violations ?? [];
  const warnings = isPolicyResult(policy) ? (policy.warnings ?? []) : [];
  const passed = checks.filter((c) => c.passed).length;

  return (
    <div className={cn("space-y-2 text-xs", className)}>
      {violations.length > 0 && (
        <ul className="space-y-1.5" aria-label="Problems found">
          {violations.map((violation, i) => {
            const extra = detailText(violation);
            return (
              <li key={`${violation.code}-${i}`} className="flex items-start gap-2 rounded-xl border border-danger/20 bg-danger-soft px-3 py-2">
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="break-words text-fg">{plainLanguage(violation.message)}</span>
                  {extra && <span className="block text-muted">{extra}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="space-y-1" aria-label="Warnings">
          {warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-fg">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
              <span className="break-words">{plainLanguage(warning)}</span>
            </li>
          ))}
        </ul>
      )}
      {compact ? (
        checks.length > 0 && (
          <p className="text-muted">
            {passed} of {checks.length} safety checks passed.
          </p>
        )
      ) : checks.length > 0 ? (
        <ul className="space-y-1" aria-label="Safety checks">
          {checks.map((check) => (
            <CheckRow key={check.name} check={check} />
          ))}
        </ul>
      ) : (
        violations.length === 0 && warnings.length === 0 && <p className="text-muted">No safety checks were run.</p>
      )}
    </div>
  );
}

export interface ValidationPanelProps {
  /** Latest server result; undefined/null before the first validation. */
  policy?: AnyPolicy | null;
  /** True while /sql/validate is in flight. */
  loading?: boolean;
  /** A failed validation request (network, 404...). */
  error?: unknown;
  compact?: boolean;
  title?: string;
  className?: string;
  /** Extra controls on the header's right (for example a "Request approval" button). */
  actions?: ReactNode;
}

/** Header (status, statement type, risk, tables) + PolicyChecks. Shared by Studio, Ask, Builder and History. */
export function ValidationPanel({ policy, loading = false, error, compact = false, title = "Safety check", className, actions }: ValidationPanelProps) {
  const full = policy && isPolicyResult(policy) ? policy : null;
  return (
    <section className={cn("rounded-2xl border border-line bg-surface", className)} aria-label={title}>
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <h3 className="mr-auto text-sm font-semibold text-fg">{title}</h3>
        {loading && <Spinner size="sm" label="Checking…" />}
        {policy && <PolicyBadge status={policy.status} />}
        {full && full.statement_type !== "unknown" && <Badge>{full.statement_type.toUpperCase()}</Badge>}
        {full && <RiskBadge risk={full.risk} />}
        {actions}
      </header>
      <div className="px-4 py-3">
        {error ? (
          <p role="alert" className="text-xs text-danger">
            The safety check could not run: {describeError(error).message}
          </p>
        ) : policy ? (
          <>
            <PolicyChecks policy={policy} compact={compact} />
            {full && full.tables_used.length > 0 && (
              <p className="mt-2 text-xs text-muted">
                Tables: <span className="font-mono text-fg">{full.tables_used.join(", ")}</span>
              </p>
            )}
          </>
        ) : (
          <p className="text-xs text-muted">{loading ? "Checking the query against the safety rules…" : "Not checked yet. Every query is checked by the server before it can run."}</p>
        )}
      </div>
    </section>
  );
}
