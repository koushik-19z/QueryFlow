import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, CheckCircle2, ExternalLink, Info, ShieldCheck } from "lucide-react";
import { Avatar, Badge, Button, CodeBlock, Drawer, ErrorBanner, ErrorState, plainLanguage, RiskBadge, SkeletonRows, StatusPill, ValidationPanel } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { getRun, validateSql } from "@/lib/api/endpoints";
import type { PolicyResult, RunDetail } from "@/lib/api/types";
import { formatBytes, formatDateTime, formatDuration, formatNumber, shortHash } from "@/lib/format";
import { openInStudio } from "@/lib/handoff";
import { useWorkspace } from "@/lib/workspace";
import { AuditEventList } from "./AuditEventList";
import { RUN_TYPE_NAMES, SOURCE_NAMES } from "./labels";

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium text-fg">{children}</dd>
    </div>
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

// Codes that would name the technology behind question answering are not shown.
const HIDDEN_CODE = /(^|_)(AI|MODEL|GEMINI|LLM|PROMPT)(_|$)/;
// "TABLE_NOT_ALLOWED" style violation codes get readable words.
function violationText(text: string): string {
  if (/^[A-Z_]+$/.test(text)) {
    const words = text.toLowerCase().replace(/_/g, " ");
    return plainLanguage(words.charAt(0).toUpperCase() + words.slice(1));
  }
  return plainLanguage(text);
}

function RunBody({ run }: { run: RunDetail }) {
  const navigate = useNavigate();
  const { connections, connectionId, setConnectionId } = useWorkspace();
  const [policy, setPolicy] = useState<PolicyResult | null>(null);

  // Replay target: the run's own connection when it still exists, else the active one.
  const targetConnectionId = connections.find((c) => c.id === run.connection_id)?.id ?? connectionId;
  const sql = run.sql_text;

  const revalidate = useMutation<PolicyResult, ApiError>({
    mutationFn: () => validateSql({ connection_id: targetConnectionId as string, sql: sql as string, mode: "read_write" }),
    onSuccess: (result) => {
      setPolicy(result);
      if (result.status === "allowed") open();
    },
  });

  useEffect(() => {
    setPolicy(null);
    revalidate.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.id]);

  function open() {
    if (!sql) return;
    if (targetConnectionId && targetConnectionId !== connectionId) setConnectionId(targetConnectionId);
    // No autoRun: SQL Studio checks again and the user decides whether to run.
    openInStudio(navigate, { sql, title: `Run again: query #${run.id.slice(0, 6)}`, draftId: run.draft_id ?? undefined, source: "history_replay" });
  }

  const who = run.actor?.display_name || run.actor?.email || null;
  const changeKind = run.run_type === "mutation" || run.run_type === "ddl" || run.run_type === "import";

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill status={run.status} />
        <Badge size="md">{RUN_TYPE_NAMES[run.run_type] ?? run.run_type}</Badge>
        {run.statement_type && !["unknown", "other"].includes(run.statement_type) && <Badge size="md">{run.statement_type.toUpperCase()}</Badge>}
        {run.truncated && <Badge tone="warning">Only the first rows were shown</Badge>}
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 rounded-2xl bg-sunken/70 p-4 ring-1 ring-line/60 sm:grid-cols-3">
        <Item label="When">{formatDateTime(run.created_at)}</Item>
        <Item label="Who">
          {who ? (
            <span className="flex min-w-0 items-center gap-2">
              <Avatar name={who} size="xs" />
              <span className="truncate" title={run.actor?.email}>
                {who}
              </span>
            </span>
          ) : (
            "-"
          )}
        </Item>
        <Item label="From">{SOURCE_NAMES[run.source] ?? run.source}</Item>
        <Item label="Time taken">{formatDuration(run.duration_ms)}</Item>
        <Item label={changeKind ? "Rows changed" : "Rows returned"}>{run.row_count !== null ? formatNumber(run.row_count) : "-"}</Item>
        <Item label="Reference ID">
          <span className="font-mono text-xs font-normal" title={`Full ID: ${run.id}. Query fingerprint: ${run.query_hash}`}>
            #{run.id.slice(0, 8)} · {shortHash(run.query_hash, 8)}
          </span>
        </Item>
      </dl>

      {(run.error_message || run.error_code) && (
        <div role="alert" className="mt-4 flex items-start gap-2.5 rounded-2xl bg-danger-soft px-4 py-3 text-sm ring-1 ring-danger/20">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold text-fg">{run.status === "denied" ? "A safety rule stopped this query" : run.status === "timeout" ? "This query took too long and was stopped" : "This query didn't work"}</p>
            {run.error_message && <p className="mt-0.5 break-words text-fg/90">{plainLanguage(run.error_message)}</p>}
            {run.error_code && !HIDDEN_CODE.test(run.error_code) && <p className="mt-1 font-mono text-2xs text-muted">Reference: {run.error_code}</p>}
          </div>
        </div>
      )}

      {run.prompt && (
        <Section title="Question asked">
          <p className="whitespace-pre-wrap break-words rounded-xl bg-sunken px-4 py-3 text-sm ring-1 ring-line/60">{run.prompt}</p>
        </Section>
      )}

      <Section title="The query">
        {sql ? (
          <CodeBlock code={sql} language="sql" maxHeight={260} />
        ) : (
          <p className="rounded-xl bg-sunken px-4 py-3 text-sm text-muted ring-1 ring-line/60">This workspace doesn't keep query text, so only a fingerprint of it was saved.</p>
        )}
      </Section>

      <Section title="Safety check when it ran" subtitle="QueryFlow checks every query against the workspace rules before it touches the database.">
        {run.policy ? (
          <div className="rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line/70">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={run.policy.status} />
              <RiskBadge risk={run.policy.risk} />
            </div>
            {run.policy.violations.length > 0 ? (
              <ul className="mt-2.5 space-y-1 text-xs">
                {run.policy.violations.map((violation, i) => (
                  <li key={i} className="flex items-start gap-1.5 break-words text-danger">
                    <span aria-hidden="true">•</span>
                    {violationText(violation)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
                <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" /> Passed every safety rule.
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted">No safety check record was kept for this query.</p>
        )}
      </Section>

      <Section title="Result">
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Item label="Tables used">{run.tables_used.length > 0 ? <span className="font-mono text-xs font-normal">{run.tables_used.join(", ")}</span> : "-"}</Item>
          <Item label="Columns returned">{run.column_names.length > 0 ? <span className="font-mono text-xs font-normal">{run.column_names.join(", ")}</span> : "-"}</Item>
          <Item label="Limits that applied">
            <span className="text-xs font-normal">
              Up to {formatNumber(run.limits.max_rows)} rows · {formatBytes(run.limits.max_bytes)} · stops after {formatDuration(run.limits.statement_timeout_ms)}
            </span>
          </Item>
          <Item label="Result rows kept">
            <span className="text-xs font-normal">None. QueryFlow never stores your data.</span>
          </Item>
        </dl>
        {run.approval_id && (
          <p className="mt-3 text-sm">
            <Link to={`/approvals/${run.approval_id}`} className="qf-link inline-flex items-center gap-1">
              See the approval for this change <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </p>
        )}
      </Section>

      <Section title="Run it again">
        {run.replayable && sql ? (
          <div className="space-y-3">
            <p className="flex items-start gap-2 text-sm text-muted">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              We check the query again against today's rules and tables, then open it in SQL Studio. Nothing runs until you press Run.
            </p>
            <ErrorBanner error={revalidate.error} title="Couldn't check the query" />
            {policy && policy.status !== "allowed" && <ValidationPanel policy={policy} title="Result of the new check" />}
            <div className="flex flex-wrap gap-2">
              {policy && policy.status !== "allowed" && (
                <Button icon={<ExternalLink />} onClick={open}>
                  Open in SQL Studio to edit
                </Button>
              )}
              <Button variant="primary" icon={<ShieldCheck />} loading={revalidate.isPending} disabled={!targetConnectionId} onClick={() => revalidate.mutate()}>
                Check and open in SQL Studio
              </Button>
            </div>
            {!targetConnectionId && <p className="text-xs text-warning">Choose a database first (top bar).</p>}
          </div>
        ) : (
          <p className="flex items-start gap-2 text-sm text-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {changeKind
              ? "Changes, new tables and imports are never repeated from history. To do it again, make a new request so it can be approved."
              : sql
                ? "Only queries that read data can be run again. This one was kept for the record."
                : "This query can't be run again because its text wasn't kept."}
          </p>
        )}
      </Section>

      <Section title={`What happened (${run.audit_events.length})`}>
        {run.audit_events.length > 0 ? <AuditEventList events={run.audit_events} /> : <p className="text-sm text-muted">No log entries are linked to this query.</p>}
      </Section>
    </>
  );
}

/** Named after what the statement actually was: a blocked DROP is not a "read". */
function runLabel(run: RunDetail): string {
  const statement = run.statement_type && !["unknown", "other"].includes(run.statement_type) ? run.statement_type.toUpperCase() : null;
  const from = SOURCE_NAMES[run.source] ?? "QueryFlow";
  if (run.status === "denied") return `Blocked ${statement ? `${statement} ` : ""}query from ${from}`;
  return `${RUN_TYPE_NAMES[run.run_type] ?? "Query"}${statement ? ` (${statement})` : ""} from ${from}`;
}

export function RunDetailDrawer({ runId, onClose }: { runId: string | null; onClose(): void }) {
  const run = useQuery({
    queryKey: ["history", "run", runId],
    queryFn: () => getRun(runId as string),
    enabled: !!runId,
  });

  return (
    <Drawer open={!!runId} onClose={onClose} title="Query details" description={run.data ? runLabel(run.data) : undefined}>
      {run.isLoading ? (
        <SkeletonRows rows={8} />
      ) : run.error ? (
        <ErrorState error={run.error} title="Couldn't load this query" onRetry={() => void run.refetch()} />
      ) : run.data ? (
        <RunBody run={run.data} />
      ) : null}
    </Drawer>
  );
}
