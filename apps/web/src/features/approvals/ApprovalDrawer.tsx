import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, HelpCircle, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Badge,
  Button,
  CodeBlock,
  Drawer,
  ErrorBanner,
  ErrorState,
  Modal,
  PolicyChecks,
  ResultGrid,
  RiskBadge,
  SkeletonRows,
  StatusBadge,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { approveApproval, cancelApproval, getApproval, rejectApproval } from "@/lib/api/endpoints";
import type { Approval, ApprovalExecution, ApprovalExecutionResponse } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { formatCell, formatDateTime, formatDuration, formatNumber } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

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

/** Truthful report of what the database did after an approval (API.md 3.9). */
function ExecutionReport({ execution }: { execution: ApprovalExecution }) {
  if (execution.status === "succeeded") {
    return (
      <div role="status" className="flex items-start gap-2 rounded-md border border-success/30 bg-success-soft px-3 py-2.5 text-sm">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <p className="text-fg">
          Executed and committed. {execution.affected_rows !== null ? `${formatNumber(execution.affected_rows)} ${execution.affected_rows === 1 ? "row" : "rows"} affected` : "Row count not reported"}
          {execution.duration_ms !== null ? ` in ${formatDuration(execution.duration_ms)}` : ""}.
        </p>
      </div>
    );
  }
  if (execution.status === "failed") {
    return (
      <div role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
        <div className="min-w-0 text-fg">
          <p className="font-medium">The database rejected the change.</p>
          {execution.error && (
            <p className="mt-0.5 break-words">
              {execution.error.message}
              {execution.error.pg_code ? <span className="ml-2 font-mono text-2xs text-muted">SQLSTATE {execution.error.pg_code}</span> : null}
            </p>
          )}
          <p className="mt-1 text-xs text-muted">
            {execution.rolled_back === true
              ? "The transaction was rolled back; no data was changed."
              : execution.rolled_back === false
                ? "The rollback was not confirmed. Check the table before retrying."
                : "Rollback status is unknown. Check the table before retrying."}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm">
      <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="text-fg">
        <p className="font-medium">Outcome unknown.</p>
        <p className="mt-0.5">The connection was lost while the change was running, so QueryFlow cannot tell whether it was committed. It was not retried. Check the target table before doing anything else.</p>
      </div>
    </div>
  );
}

function ApprovalBody({ approval, lastExecution, onExecuted }: { approval: Approval; lastExecution: ApprovalExecution | null; onExecuted(response: ApprovalExecutionResponse): void }) {
  const { can } = useWorkspace();
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  const pending = approval.status === "pending";
  const isRequester = !!user && approval.requested_by?.id === user.id;
  const preview = approval.preview;

  function refreshLists() {
    void queryClient.invalidateQueries({ queryKey: ["approvals"] });
    void queryClient.invalidateQueries({ queryKey: ["history"] });
    void queryClient.invalidateQueries({ queryKey: ["audit-events"] });
    // Approved changes alter table data shown elsewhere.
    void queryClient.invalidateQueries({ queryKey: ["table-rows"] });
  }

  const approve = useMutation<ApprovalExecutionResponse, ApiError, { reason: string; confirmationText: string }>({
    mutationFn: ({ reason, confirmationText }) =>
      approveApproval(approval.id, {
        reason: reason || undefined,
        confirmation_text: approval.requires_typed_confirmation ? confirmationText : null,
        // The reviewer approved this many rows; if reality differs the server rolls back (409 AFFECTED_ROWS_CHANGED).
        expected_affected_rows: approval.affected_rows_estimate,
      }),
    onSuccess: (response) => {
      queryClient.setQueryData(["approvals", "detail", approval.id], response.approval);
      refreshLists();
      setReviewOpen(false);
      onExecuted(response);
      if (response.execution.status === "succeeded") toast.success("Change approved and executed.");
      else if (response.execution.status === "failed") toast.error("Approved, but the database rejected the change. Nothing was written.");
      else toast.error("Approved, but the outcome is unknown. Check the table.");
    },
    onError: () => {
      // The live preview may have changed (schema, row counts); reload it behind the modal.
      void queryClient.invalidateQueries({ queryKey: ["approvals", "detail", approval.id] });
    },
  });

  const reject = useMutation<Approval, ApiError, { reason: string }>({
    mutationFn: ({ reason }) => rejectApproval(approval.id, reason),
    onSuccess: (updated) => {
      queryClient.setQueryData(["approvals", "detail", approval.id], updated);
      refreshLists();
      setReviewOpen(false);
      toast.success("Request rejected. Nothing was executed.");
    },
  });

  const cancel = useMutation<Approval, ApiError>({
    mutationFn: () => cancelApproval(approval.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(["approvals", "detail", approval.id], updated);
      refreshLists();
      setCancelOpen(false);
      toast.success("Request cancelled.");
    },
  });

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={approval.status} />
        <Badge>{approval.statement_type.toUpperCase()}</Badge>
        <RiskBadge risk={approval.risk} />
        {approval.requires_typed_confirmation && pending && <Badge tone="danger">Typed confirmation required</Badge>}
      </div>

      {lastExecution && (
        <div className="mt-4">
          <ExecutionReport execution={lastExecution} />
        </div>
      )}

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Item label="Target table">
          <span className="font-mono text-xs">{approval.target_table}</span>
        </Item>
        <Item label={pending ? "Affected rows (live estimate)" : "Affected rows (estimate)"}>{approval.affected_rows_estimate !== null ? formatNumber(approval.affected_rows_estimate) : "Unavailable"}</Item>
        <Item label="Requested by">{approval.requested_by ? `${approval.requested_by.display_name} (${approval.requested_by.email})` : "-"}</Item>
        <Item label="Requested">{formatDateTime(approval.created_at)}</Item>
        <Item label="Schema version">v{approval.schema_version}</Item>
        {approval.run_id && (
          <Item label="Run">
            <Link to={`/history/${approval.run_id}`} className="qf-link inline-flex items-center gap-1 text-xs">
              Open run <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          </Item>
        )}
      </dl>

      <Section title="Purpose">
        <p className="whitespace-pre-wrap break-words rounded-md border border-line bg-sunken px-3 py-2 text-sm">{approval.purpose}</p>
      </Section>

      {approval.risk_reasons.length > 0 && (
        <Section title="Why this risk level">
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted">
            {approval.risk_reasons.map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="SQL">
        <CodeBlock code={approval.sql} language="sql" maxHeight={220} />
        {approval.parameters.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">Parameterized statement and bound values ({approval.parameters.length})</summary>
            <div className="mt-2 space-y-2">
              <CodeBlock code={approval.parameterized_sql} language="sql" maxHeight={160} />
              <div className="overflow-hidden rounded-md border border-line">
                <Table>
                  <THead>
                    <tr>
                      <TH>Parameter</TH>
                      <TH>Value</TH>
                      <TH>Type</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {approval.parameters.map((parameter) => (
                      <TR key={parameter.name}>
                        <TD className="font-mono text-xs">:{parameter.name}</TD>
                        <TD className={`break-all font-mono text-xs ${parameter.value === null ? "italic text-subtle" : ""}`}>{formatCell(parameter.value)}</TD>
                        <TD className="font-mono text-xs text-muted">{parameter.type}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </div>
          </details>
        )}
      </Section>

      {pending && approval.preview_error && (
        <div role="alert" className="mt-4 flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="text-fg">
            <p className="font-medium">This request can no longer be previewed.</p>
            <p className="mt-0.5 break-words">{approval.preview_error}</p>
            <p className="mt-1 text-xs text-muted">The schema or data may have changed since it was requested. Approving will fail; reject or cancel it and create a new request.</p>
          </div>
        </div>
      )}

      {preview && (
        <>
          {preview.warnings.length > 0 && (
            <ul className="mt-4 space-y-1">
              {preview.warnings.map((warning, i) => (
                <li key={i} className="flex items-start gap-2 text-sm text-fg">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                  {warning}
                </li>
              ))}
            </ul>
          )}
          {preview.changes && preview.changes.length > 0 && (
            <Section title="Column changes">
              <div className="overflow-hidden rounded-md border border-line">
                <Table>
                  <THead>
                    <tr>
                      <TH>Column</TH>
                      <TH>Current value</TH>
                      <TH>New value</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {preview.changes.map((change) => (
                      <TR key={change.column}>
                        <TD className="font-mono text-xs font-medium">{change.column}</TD>
                        <TD className={`break-all font-mono text-xs ${change.before === null ? "italic text-subtle" : "text-danger"}`}>{formatCell(change.before)}</TD>
                        <TD className={`break-all font-mono text-xs ${change.after === null ? "italic text-subtle" : "text-success"}`}>{formatCell(change.after)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </Section>
          )}
          {preview.before_rows.columns.length > 0 && (
            <Section title={`Rows as they are now${preview.before_rows.truncated ? " (first 20)" : ""}`}>
              <ResultGrid columns={preview.before_rows.columns} rows={preview.before_rows.rows} showChart={false} maxHeight={240} emptyMessage="No rows currently match." />
            </Section>
          )}
          <Section title="Server validation">
            <PolicyChecks policy={preview.policy} compact />
          </Section>
        </>
      )}

      {!pending && (
        <Section title="Decision">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            <Item label="Decision">{approval.decision ? <StatusBadge status={approval.decision} /> : approval.status === "cancelled" ? "Cancelled by requester or admin" : "-"}</Item>
            <Item label="Reviewer">{approval.reviewer ? `${approval.reviewer.display_name} (${approval.reviewer.email})` : "-"}</Item>
            <Item label="Decided">{formatDateTime(approval.decided_at)}</Item>
            <Item label="Executed">{formatDateTime(approval.executed_at)}</Item>
            <Item label="Rows affected">{approval.affected_rows !== null ? formatNumber(approval.affected_rows) : "-"}</Item>
            <Item label="Rolled back">{approval.rolled_back === null ? "-" : approval.rolled_back ? "Yes" : "No"}</Item>
          </dl>
          {approval.decision_reason && <p className="mt-3 whitespace-pre-wrap break-words rounded-md border border-line bg-sunken px-3 py-2 text-sm">{approval.decision_reason}</p>}
          {approval.error_message && !lastExecution && (
            <p role="alert" className="mt-3 break-words rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-fg">
              {approval.error_message}
            </p>
          )}
          {approval.status === "unknown" && !lastExecution && (
            <p role="alert" className="mt-3 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-fg">
              The outcome of this change is unknown (the connection was lost mid-transaction). It was not retried. Check the target table.
            </p>
          )}
        </Section>
      )}

      {pending && (
        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          {can.approve ? (
            <Button variant="primary" onClick={() => { approve.reset(); reject.reset(); setReviewOpen(true); }}>
              Review and decide
            </Button>
          ) : (
            <p className="text-sm text-muted">Waiting for an admin or owner to approve or reject.</p>
          )}
          {(isRequester || can.approve) && (
            <Button variant="ghost" onClick={() => { cancel.reset(); setCancelOpen(true); }}>
              Cancel request
            </Button>
          )}
          {can.approve && isRequester && <span className="text-xs text-muted">You requested this change; approving it yourself is recorded in the audit trail.</span>}
        </div>
      )}

      <ApprovalModal
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        title="Approve mutation"
        sql={approval.sql}
        purpose={approval.purpose}
        targetObjects={[approval.target_table]}
        affectedRows={approval.affected_rows_estimate}
        risk={approval.risk}
        riskReasons={approval.risk_reasons}
        confirmationPhrase={approval.requires_typed_confirmation ? approval.confirmation_phrase : null}
        confirmLabel="Approve and execute"
        busy={approve.isPending || reject.isPending}
        error={approve.error ?? reject.error}
        onConfirm={(input) => approve.mutate(input)}
        onReject={(input) => reject.mutate(input)}
      >
        {preview?.changes && preview.changes.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-muted">Column changes</p>
            <ul className="space-y-1 rounded-md border border-line px-3 py-2 text-xs">
              {preview.changes.map((change) => (
                <li key={change.column} className="break-all font-mono">
                  <span className="font-semibold">{change.column}</span>: <span className="text-danger">{formatCell(change.before)}</span> <span aria-hidden="true">→</span>
                  <span className="sr-only"> becomes </span> <span className="text-success">{formatCell(change.after)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </ApprovalModal>

      <Modal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancel this request?"
        size="sm"
        dismissable={!cancel.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCancelOpen(false)} disabled={cancel.isPending}>
              Keep request
            </Button>
            <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              Cancel request
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <ErrorBanner error={cancel.error} />
          <p>The request is closed without executing anything. A new request can be created later.</p>
        </div>
      </Modal>
    </>
  );
}

export function ApprovalDrawer({ approvalId, onClose }: { approvalId: string | null; onClose(): void }) {
  const [execution, setExecution] = useState<{ id: string; execution: ApprovalExecution } | null>(null);
  const approval = useQuery({
    queryKey: ["approvals", "detail", approvalId],
    queryFn: () => getApproval(approvalId as string),
    enabled: !!approvalId,
    staleTime: 0,
  });

  useEffect(() => {
    if (execution && execution.id !== approvalId) setExecution(null);
  }, [approvalId, execution]);

  return (
    <Drawer open={!!approvalId} onClose={onClose} title="Change request" description={approval.data ? `${approval.data.statement_type.toUpperCase()} on ${approval.data.target_table}` : undefined}>
      {approval.isLoading ? (
        <SkeletonRows rows={8} />
      ) : approval.error ? (
        <ErrorState error={approval.error} title="Could not load this request" onRetry={() => void approval.refetch()} />
      ) : approval.data ? (
        <ApprovalBody
          approval={approval.data}
          lastExecution={execution && execution.id === approval.data.id ? execution.execution : null}
          onExecuted={(response) => setExecution({ id: response.approval.id, execution: response.execution })}
        />
      ) : null}
    </Drawer>
  );
}
