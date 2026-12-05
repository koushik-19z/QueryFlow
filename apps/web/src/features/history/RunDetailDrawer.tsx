import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ExternalLink, Info, ShieldCheck } from "lucide-react";
import { Badge, Button, CodeBlock, Drawer, ErrorBanner, ErrorState, RiskBadge, SkeletonRows, StatusBadge, ValidationPanel } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { getRun, validateSql } from "@/lib/api/endpoints";
import type { PolicyResult, RunDetail } from "@/lib/api/types";
import { formatBytes, formatDateTime, formatDuration, formatNumber, humanize, shortHash } from "@/lib/format";
import { openInStudio } from "@/lib/handoff";
import { useWorkspace } from "@/lib/workspace";
import { AuditEventList } from "./AuditEventList";

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-fg">{children}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
      {children}
    </section>
  );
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
    // No autoRun: SQL Studio validates again and the user decides whether to run.
    openInStudio(navigate, { sql, title: `Replay of run ${run.id.slice(0, 8)}`, draftId: run.draft_id ?? undefined, source: "history_replay" });
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={run.status} />
        <Badge>{(run.statement_type ?? run.run_type).toUpperCase()}</Badge>
        <Badge tone="info">{humanize(run.source)}</Badge>
        {run.policy && <RiskBadge risk={run.policy.risk} />}
        {run.truncated && <Badge tone="warning">Truncated{run.truncation_reason ? ` (${humanize(run.truncation_reason).toLowerCase()})` : ""}</Badge>}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Item label="When">{formatDateTime(run.created_at)}</Item>
        <Item label="Actor">{run.actor ? `${run.actor.display_name} (${run.actor.email})` : "-"}</Item>
        <Item label="Duration">{formatDuration(run.duration_ms)}</Item>
        <Item label="Rows returned / affected">{run.row_count !== null ? formatNumber(run.row_count) : "-"}</Item>
        <Item label="Query hash">
          <span className="font-mono text-xs" title={run.query_hash}>
            {shortHash(run.query_hash, 16)}
          </span>
        </Item>
        <Item label="Run id">
          <span className="font-mono text-xs">{run.id}</span>
        </Item>
      </dl>

      {(run.error_message || run.error_code) && (
        <div role="alert" className="mt-4 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm">
          <p className="font-medium text-fg">
            {run.status === "denied" ? "Denied" : "Error"}
            {run.error_code && <span className="ml-2 font-mono text-2xs font-normal text-muted">{run.error_code}</span>}
          </p>
          {run.error_message && <p className="mt-0.5 break-words text-fg/90">{run.error_message}</p>}
        </div>
      )}

      {run.prompt && (
        <Section title="Prompt">
          <p className="whitespace-pre-wrap break-words rounded-md border border-line bg-sunken px-3 py-2 text-sm">{run.prompt}</p>
        </Section>
      )}

      <Section title="SQL">
        {sql ? (
          <CodeBlock code={sql} language="sql" maxHeight={260} />
        ) : (
          <p className="rounded-md border border-line bg-sunken px-3 py-2 text-sm text-muted">SQL text was not retained for this run (retention setting). Only its hash is stored.</p>
        )}
      </Section>

      <Section title="Validation at run time">
        {run.policy ? (
          <div className="rounded-md border border-line px-3 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={run.policy.status} />
              <span className="text-xs uppercase text-muted">{run.policy.statement_type}</span>
              <RiskBadge risk={run.policy.risk} />
            </div>
            {run.policy.violations.length > 0 ? (
              <ul className="mt-2 space-y-1 text-xs">
                {run.policy.violations.map((violation, i) => (
                  <li key={i} className="break-words text-danger">
                    {/^[A-Z_]+$/.test(violation) ? <span className="font-mono">{violation}</span> : violation}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1.5 text-xs text-muted">No policy violations were recorded.</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted">No policy record was stored for this run.</p>
        )}
      </Section>

      <Section title="Result summary">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Item label="Tables used">{run.tables_used.length > 0 ? <span className="font-mono text-xs">{run.tables_used.join(", ")}</span> : "-"}</Item>
          <Item label="Columns returned">{run.column_names.length > 0 ? <span className="font-mono text-xs">{run.column_names.join(", ")}</span> : "-"}</Item>
          <Item label="Limits applied">
            <span className="text-xs">
              {formatNumber(run.limits.max_rows)} rows · {formatBytes(run.limits.max_bytes)} · {formatDuration(run.limits.statement_timeout_ms)} timeout
            </span>
          </Item>
          <Item label="Stored result rows">
            <span className="text-xs">None - QueryFlow never stores result data.</span>
          </Item>
        </dl>
        {run.approval_id && (
          <p className="mt-3 text-sm">
            <Link to={`/approvals/${run.approval_id}`} className="qf-link">
              View the approval that executed this change
            </Link>
          </p>
        )}
      </Section>

      <Section title="Replay">
        {run.replayable && sql ? (
          <div className="space-y-3">
            <p className="flex items-start gap-2 text-sm text-muted">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              Replaying never re-runs blindly: the statement is validated again against today's policy and schema, then opened in SQL Studio where you choose whether to run it.
            </p>
            <ErrorBanner error={revalidate.error} title="Re-validation request failed" />
            {policy && policy.status !== "allowed" && <ValidationPanel policy={policy} title="Re-validation result" />}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" icon={<ShieldCheck />} loading={revalidate.isPending} disabled={!targetConnectionId} onClick={() => revalidate.mutate()}>
                Re-validate and open in SQL Studio
              </Button>
              {policy && policy.status !== "allowed" && (
                <Button icon={<ExternalLink />} onClick={open}>
                  Open in SQL Studio to edit
                </Button>
              )}
            </div>
            {!targetConnectionId && <p className="text-xs text-warning">Select a connection first.</p>}
          </div>
        ) : (
          <p className="flex items-start gap-2 text-sm text-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {run.run_type === "mutation" || run.run_type === "ddl" || run.run_type === "import"
              ? "Mutations, DDL and imports are never replayed from history. Create a new request and have it approved."
              : sql
                ? "Only read queries (SELECT and EXPLAIN) can be replayed. This statement was not one, so it is kept here for the record only."
                : "This run cannot be replayed because its SQL text was not retained."}
          </p>
        )}
      </Section>

      <Section title={`Audit trail (${run.audit_events.length})`}>
        {run.audit_events.length > 0 ? <AuditEventList events={run.audit_events} /> : <p className="text-sm text-muted">No audit events are linked to this run.</p>}
      </Section>
    </>
  );
}

/** Named after what the statement actually was: a refused DROP is not a "select run". */
function runLabel(run: RunDetail): string {
  const statement = run.statement_type && !["unknown", "other"].includes(run.statement_type) ? run.statement_type.toUpperCase() : null;
  if (run.status === "denied") return statement ? `Denied ${statement} statement` : "Denied statement";
  if (run.run_type === "import") return "Import run";
  return statement ? `${statement} run` : `${humanize(run.run_type)} run`;
}

export function RunDetailDrawer({ runId, onClose }: { runId: string | null; onClose(): void }) {
  const run = useQuery({
    queryKey: ["history", "run", runId],
    queryFn: () => getRun(runId as string),
    enabled: !!runId,
  });

  return (
    <Drawer open={!!runId} onClose={onClose} title="Run details" description={run.data ? `${runLabel(run.data)} from ${humanize(run.data.source)}` : undefined}>
      {run.isLoading ? (
        <SkeletonRows rows={8} />
      ) : run.error ? (
        <ErrorState error={run.error} title="Could not load this run" onRetry={() => void run.refetch()} />
      ) : run.data ? (
        <RunBody run={run.data} />
      ) : null}
    </Drawer>
  );
}
