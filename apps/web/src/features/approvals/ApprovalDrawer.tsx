import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, Eye, HelpCircle, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Avatar,
  Badge,
  Button,
  CodeBlock,
  Drawer,
  ErrorBanner,
  ErrorState,
  Modal,
  plainLanguage,
  PolicyChecks,
  ResultGrid,
  SkeletonRows,
  StatusPill,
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
import { approvalSummary, RiskPill } from "./labels";

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl bg-sunken/70 px-3.5 py-2.5">
      <dt className="text-2xs font-medium text-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium text-fg">{children}</dd>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {hint && <p className="mb-2 text-xs text-muted">{hint}</p>}
      <div className={hint ? undefined : "mt-2"}>{children}</div>
    </section>
  );
}

/** Truthful report of what the database did after an approval (API.md 3.9). */
function ExecutionReport({ execution }: { execution: ApprovalExecution }) {
  if (execution.status === "succeeded") {
    return (
      <div role="status" className="flex items-start gap-2 rounded-xl bg-success-soft px-4 py-3 text-sm ring-1 ring-success/20">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <p className="text-fg">
          Done. The change is saved.{" "}
          {execution.affected_rows !== null ? `${formatNumber(execution.affected_rows)} ${execution.affected_rows === 1 ? "row was" : "rows were"} changed` : "The database didn't say how many rows changed"}
          {execution.duration_ms !== null ? ` in ${formatDuration(execution.duration_ms)}` : ""}.
        </p>
      </div>
    );
  }
  if (execution.status === "failed") {
    return (
      <div role="alert" className="flex items-start gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm ring-1 ring-danger/20">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
        <div className="min-w-0 text-fg">
          <p className="font-medium">The database refused this change.</p>
          {execution.error && (
            <p className="mt-0.5 break-words">
              {plainLanguage(execution.error.message)}
              {execution.error.pg_code ? <span className="ml-2 font-mono text-2xs text-muted">Code {execution.error.pg_code}</span> : null}
            </p>
          )}
          <p className="mt-1 text-xs text-muted">
            {execution.rolled_back === true
              ? "Nothing was changed."
              : execution.rolled_back === false
                ? "We couldn't confirm that everything was undone. Check the table before trying again."
                : "We don't know whether it was undone. Check the table before trying again."}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div role="alert" className="flex items-start gap-2 rounded-xl bg-warning-soft px-4 py-3 text-sm ring-1 ring-warning/25">
      <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="text-fg">
        <p className="font-medium">We don't know if this was saved.</p>
        <p className="mt-0.5">The connection dropped while the change was running, so we can't tell whether it went through. We did not try again. Look at the table before doing anything else.</p>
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
  const who = approval.requested_by?.display_name || approval.requested_by?.email || "Someone";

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
      if (response.execution.status === "succeeded") toast.success("Approved. The change is saved.");
      else if (response.execution.status === "failed") toast.error("Approved, but the database refused the change. Nothing was changed.");
      else toast.error("Approved, but we can't tell whether it was saved. Check the table.");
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
      toast.success("Request rejected. Nothing was changed.");
    },
  });

  const cancel = useMutation<Approval, ApiError>({
    mutationFn: () => cancelApproval(approval.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(["approvals", "detail", approval.id], updated);
      refreshLists();
      setCancelOpen(false);
      toast.success("Request withdrawn.");
    },
  });

  return (
    <>
      <div className="flex items-start gap-3 rounded-2xl bg-surface px-4 py-3.5 shadow-soft ring-1 ring-line/70">
        <Avatar name={who} size="md" accent={isRequester} />
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold text-fg">{approvalSummary(approval)}</p>
          <p className="text-xs text-muted">
            Asked by {isRequester ? "you" : who} · {formatDateTime(approval.created_at)}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusPill status={approval.status} />
            <RiskPill risk={approval.risk} />
            {approval.requires_typed_confirmation && pending && <Badge size="md">Needs typed confirmation</Badge>}
          </div>
        </div>
      </div>

      {lastExecution && (
        <div className="mt-4">
          <ExecutionReport execution={lastExecution} />
        </div>
      )}

      {pending && !can.approve && (
        <div role="note" className="mt-4 flex items-start gap-3 rounded-xl bg-info-soft px-4 py-3 text-sm ring-1 ring-info/20">
          <Eye className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
          <p className="text-fg">
            <span className="font-medium">You can follow this request, but not decide on it.</span> Only admins and owners can approve or reject changes.
            {isRequester ? " You can still withdraw it if you no longer need it." : ""}
          </p>
        </div>
      )}

      <Section title="Why it was asked for">
        <p className="whitespace-pre-wrap break-words rounded-xl bg-sunken/70 px-4 py-3 text-sm">{approval.purpose}</p>
      </Section>

      {preview && preview.warnings.length > 0 && (
        <ul className="mt-4 space-y-1 rounded-xl bg-warning-soft px-4 py-3 ring-1 ring-warning/25" aria-label="Things to know">
          {preview.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-fg">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              {plainLanguage(warning)}
            </li>
          ))}
        </ul>
      )}

      {preview?.changes && preview.changes.length > 0 && (
        <Section title="Before and after" hint="Only these fields change. Everything else stays the same.">
          <div className="overflow-hidden rounded-2xl ring-1 ring-line/70">
            <Table aria-label="Before and after">
              <THead>
                <tr>
                  <TH>Field</TH>
                  <TH>Before</TH>
                  <TH>After</TH>
                </tr>
              </THead>
              <TBody>
                {preview.changes.map((change) => (
                  <TR key={change.column}>
                    <TD className="font-mono text-xs font-semibold">{change.column}</TD>
                    <TD className={`break-all text-xs ${change.before === null ? "italic text-subtle" : "text-muted line-through decoration-danger/60"}`}>
                      <span className="sr-only">Before: </span>
                      {change.before === null ? "empty" : formatCell(change.before)}
                    </TD>
                    <TD className={`break-all bg-success-soft/60 text-xs font-medium ${change.after === null ? "italic text-subtle" : "text-fg"}`}>
                      <span className="sr-only">After: </span>
                      {change.after === null ? "empty" : formatCell(change.after)}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        </Section>
      )}

      {preview && preview.before_rows.columns.length > 0 && (
        <Section
          title={approval.statement_type === "delete" ? "Rows that would be deleted" : "Rows as they are now"}
          hint={preview.before_rows.truncated ? "Showing the first 20." : approval.statement_type === "delete" ? "These rows disappear if the request is approved." : undefined}
        >
          <ResultGrid columns={preview.before_rows.columns} rows={preview.before_rows.rows} showChart={false} maxHeight={240} emptyMessage="No rows match right now." />
        </Section>
      )}

      <dl className="mt-6 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <Item label="Table">
          <span className="font-mono text-xs">{approval.target_table}</span>
        </Item>
        <Item label={pending ? "Rows affected (checked just now)" : "Rows affected (estimate)"}>
          {approval.affected_rows_estimate !== null ? formatNumber(approval.affected_rows_estimate) : "Not known"}
        </Item>
        <Item label="Asked by">{approval.requested_by ? approval.requested_by.display_name : "-"}</Item>
        <Item label="Asked on">{formatDateTime(approval.created_at)}</Item>
        {approval.risk_reasons.length > 0 && (
          <div className="col-span-2 min-w-0 rounded-xl bg-sunken/70 px-3.5 py-2.5 sm:col-span-2">
            <dt className="text-2xs font-medium text-muted">Why this risk level</dt>
            <dd className="mt-0.5 text-xs text-fg">{approval.risk_reasons.map(plainLanguage).join(" ")}</dd>
          </div>
        )}
        {approval.run_id && (
          <Item label="In History">
            <Link to={`/history/${approval.run_id}`} className="qf-link inline-flex items-center gap-1 text-xs">
              Open <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          </Item>
        )}
      </dl>

      <Section title="The SQL that will run" hint="For people who know SQL. The server checks it again right before it runs.">
        <CodeBlock code={approval.sql} language="sql" maxHeight={220} />
        {approval.parameters.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">Values sent separately ({approval.parameters.length})</summary>
            <div className="mt-2 space-y-2">
              <CodeBlock code={approval.parameterized_sql} language="sql" maxHeight={160} />
              <div className="overflow-hidden rounded-2xl ring-1 ring-line/70">
                <Table>
                  <THead>
                    <tr>
                      <TH>Name</TH>
                      <TH>Value</TH>
                      <TH>Kind</TH>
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
        {preview && (
          <details className="mt-2 rounded-xl bg-sunken/70 px-4 py-2.5">
            <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">Safety checks we ran</summary>
            <div className="mt-2">
              <PolicyChecks policy={preview.policy} compact />
            </div>
          </details>
        )}
      </Section>

      {pending && approval.preview_error && (
        <div role="alert" className="mt-4 flex items-start gap-2 rounded-xl bg-warning-soft px-4 py-3 text-sm ring-1 ring-warning/25">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="text-fg">
            <p className="font-medium">This request no longer matches the data.</p>
            <p className="mt-0.5 break-words">{plainLanguage(approval.preview_error)}</p>
            <p className="mt-1 text-xs text-muted">The table probably changed since it was asked for, so approving would fail. Reject or withdraw it, and make a new request.</p>
          </div>
        </div>
      )}

      {!pending && (
        <Section title="Decision">
          <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <Item label="Decision">{approval.decision ? <StatusPill status={approval.decision} /> : approval.status === "cancelled" ? "Withdrawn" : "-"}</Item>
            <Item label="Decided by">{approval.reviewer ? approval.reviewer.display_name : "-"}</Item>
            <Item label="Decided on">{formatDateTime(approval.decided_at)}</Item>
            <Item label="Applied on">{formatDateTime(approval.executed_at)}</Item>
            <Item label="Rows changed">{approval.affected_rows !== null ? formatNumber(approval.affected_rows) : "-"}</Item>
            <Item label="Undone">{approval.rolled_back === null ? "-" : approval.rolled_back ? "Yes, nothing changed" : "No"}</Item>
          </dl>
          {approval.decision_reason && <p className="mt-3 whitespace-pre-wrap break-words rounded-xl bg-sunken/70 px-4 py-3 text-sm">{approval.decision_reason}</p>}
          {approval.error_message && !lastExecution && (
            <p role="alert" className="mt-3 break-words rounded-xl bg-danger-soft px-4 py-3 text-sm text-fg ring-1 ring-danger/20">
              {plainLanguage(approval.error_message)}
            </p>
          )}
          {approval.status === "unknown" && !lastExecution && (
            <p role="alert" className="mt-3 rounded-xl bg-warning-soft px-4 py-3 text-sm text-fg ring-1 ring-warning/25">
              We don't know whether this change was saved: the connection dropped while it was running. It was not tried again. Check the table.
            </p>
          )}
        </Section>
      )}

      {pending && (can.approve || isRequester) && (
        <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-line/70 pt-4">
          {can.approve && isRequester && <span className="mr-auto text-xs text-muted">You asked for this yourself. If you approve it, the activity log notes that.</span>}
          <Button
            variant="outline"
            onClick={() => {
              cancel.reset();
              setCancelOpen(true);
            }}
          >
            Withdraw request
          </Button>
          {can.approve && (
            <Button
              variant="primary"
              onClick={() => {
                approve.reset();
                reject.reset();
                setReviewOpen(true);
              }}
            >
              Review and decide
            </Button>
          )}
        </div>
      )}

      <ApprovalModal
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        title={`Approve: ${approvalSummary(approval)}`}
        sql={approval.sql}
        purpose={approval.purpose}
        targetObjects={[approval.target_table]}
        affectedRows={approval.affected_rows_estimate}
        risk={approval.risk}
        riskReasons={approval.risk_reasons.map(plainLanguage)}
        confirmationPhrase={approval.requires_typed_confirmation ? approval.confirmation_phrase : null}
        confirmLabel="Approve and apply"
        busy={approve.isPending || reject.isPending}
        error={approve.error ?? reject.error}
        onConfirm={(input) => approve.mutate(input)}
        onReject={(input) => reject.mutate(input)}
      >
        {preview?.changes && preview.changes.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-semibold text-fg">Before and after</p>
            <ul className="space-y-1 rounded-xl bg-sunken/70 px-4 py-3 text-xs">
              {preview.changes.map((change) => (
                <li key={change.column} className="break-all font-mono">
                  <span className="font-semibold">{change.column}</span>: <span className="text-muted line-through">{formatCell(change.before)}</span> <span aria-hidden="true">→</span>
                  <span className="sr-only"> becomes </span> <span className="font-semibold text-success">{formatCell(change.after)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </ApprovalModal>

      <Modal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Withdraw this request?"
        size="sm"
        dismissable={!cancel.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCancelOpen(false)} disabled={cancel.isPending}>
              Keep it
            </Button>
            <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              Withdraw request
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <ErrorBanner error={cancel.error} />
          <p>The request is closed and nothing changes in the table. You can always make a new one later.</p>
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
    <Drawer open={!!approvalId} onClose={onClose} title="Change request" description={approval.data ? approvalSummary(approval.data) : undefined}>
      {approval.isLoading ? (
        <SkeletonRows rows={8} />
      ) : approval.error ? (
        <ErrorState error={approval.error} title="Couldn't load this request" onRetry={() => void approval.refetch()} />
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
