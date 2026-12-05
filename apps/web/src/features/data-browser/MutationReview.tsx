import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, HelpCircle, Inbox, RefreshCw, XCircle } from "lucide-react";
import { ApprovalModal, Button, Checkbox, ErrorBanner, Modal, PolicyChecks, Table, TBody, TD, TH, THead, TR } from "@/components";
import { isApiError } from "@/lib/api/client";
import { approveApproval, createApproval, previewMutation } from "@/lib/api/endpoints";
import type { Approval, ApprovalExecution, MutationPreview, MutationSpec } from "@/lib/api/types";
import { formatDuration, formatNumber, isNumericType } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { CellValue } from "./shared";

/** What happened after the user confirmed the review dialog. */
export type MutationOutcome =
  | { kind: "requested"; approval: Approval }
  | { kind: "executed"; approval: Approval; execution: ApprovalExecution }
  | { kind: "approve_failed"; approval: Approval; error: unknown };

/** POST /mutations/preview for the active connection. Nothing is written; the server returns SQL, risk and the rows it would touch. */
export function usePreviewMutation(connectionId: string) {
  return useMutation<MutationPreview, unknown, MutationSpec>({
    mutationFn: (spec) => previewMutation({ ...spec, connection_id: connectionId }),
  });
}

const VERB: Record<MutationPreview["statement_type"], string> = { insert: "Insert", update: "Update", delete: "Delete" };

function ChangeList({ preview }: { preview: MutationPreview }) {
  if (!preview.changes || preview.changes.length === 0) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted">Changes</p>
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
                <TD className="font-mono text-xs">{change.column}</TD>
                <TD className="max-w-[16rem] break-words bg-danger-soft/50 text-xs">
                  <CellValue value={change.before} />
                </TD>
                <TD className="max-w-[16rem] break-words bg-success-soft/50 text-xs">
                  <CellValue value={change.after} />
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </div>
  );
}

function BeforeRows({ preview }: { preview: MutationPreview }) {
  const { columns, rows, truncated } = preview.before_rows;
  if (preview.statement_type === "insert") {
    if (preview.parameters.length === 0) return null;
    return (
      <div>
        <p className="mb-1 text-xs font-medium text-muted">Values to insert</p>
        <div className="overflow-hidden rounded-md border border-line">
          <Table>
            <THead>
              <tr>
                <TH>Parameter</TH>
                <TH>Type</TH>
                <TH>Value</TH>
              </tr>
            </THead>
            <TBody>
              {preview.parameters.map((p) => (
                <TR key={p.name}>
                  <TD className="font-mono text-xs">{p.name}</TD>
                  <TD className="text-xs text-muted">{p.type}</TD>
                  <TD className="max-w-[20rem] break-words text-xs">
                    <CellValue value={p.value} />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      </div>
    );
  }
  if (rows.length === 0) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted">
        {preview.statement_type === "delete" ? "Rows that will be deleted" : "Current rows (before the change)"}
        {truncated ? ` - first ${formatNumber(rows.length)} shown` : ""}
      </p>
      <div className="max-h-56 overflow-auto rounded-md border border-line">
        <Table>
          <THead className="sticky top-0 bg-sunken">
            <tr>
              {columns.map((c) => (
                <TH key={c.name}>
                  <span className="font-mono">{c.name}</span>
                </TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {rows.map((row, i) => (
              <TR key={i}>
                {columns.map((c, j) => (
                  <TD key={c.name} className="max-w-[14rem] truncate text-xs">
                    <CellValue value={row[j]} numeric={isNumericType(c.type)} />
                  </TD>
                ))}
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </div>
  );
}

function ExecutionReport({ execution }: { execution: ApprovalExecution }) {
  if (execution.status === "succeeded") {
    return (
      <div role="status" className="flex items-start gap-2 rounded-md border border-success/30 bg-success-soft px-3 py-2.5 text-sm">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <p className="text-fg">
          Executed and committed.{" "}
          {execution.affected_rows !== null ? `${formatNumber(execution.affected_rows)} ${execution.affected_rows === 1 ? "row" : "rows"} affected` : "Row count not reported"}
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
              : "The rollback was not confirmed. Check the table before trying again."}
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
        <p className="mt-0.5">
          The connection was lost while the change was running, so QueryFlow cannot tell whether it was committed. It was not retried. Check the table before
          doing anything else.
        </p>
      </div>
    </div>
  );
}

function OutcomeDialog({ outcome, onClose }: { outcome: MutationOutcome; onClose(): void }) {
  const approvalLink = `/approvals/${encodeURIComponent(outcome.approval.id)}`;
  const title =
    outcome.kind === "requested"
      ? "Approval requested"
      : outcome.kind === "approve_failed"
        ? "Request saved, not applied"
        : outcome.execution.status === "succeeded"
          ? "Change applied"
          : outcome.execution.status === "failed"
            ? "Change not applied"
            : "Outcome unknown";
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      size="md"
      footer={
        <Button variant="primary" onClick={onClose} data-autofocus="">
          Done
        </Button>
      }
    >
      <div className="space-y-3 text-sm">
        {outcome.kind === "requested" && (
          <div role="status" className="flex items-start gap-2 rounded-md border border-info/30 bg-info-soft px-3 py-2.5">
            <Inbox className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
            <p className="text-fg">
              Your request is waiting for an admin or owner. Nothing has been written to <span className="font-mono text-xs">{outcome.approval.target_table}</span>{" "}
              yet.
            </p>
          </div>
        )}
        {outcome.kind === "executed" && <ExecutionReport execution={outcome.execution} />}
        {outcome.kind === "approve_failed" && (
          <>
            <ErrorBanner error={outcome.error} title="The request could not be approved" />
            <p className="text-muted">The request itself was saved and is still pending. Nothing was written. You can review it again from the approvals inbox.</p>
          </>
        )}
        <ul className="space-y-1 text-sm">
          <li>
            <Link to={approvalLink} className="qf-link inline-flex items-center gap-1">
              Open the approval record <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </li>
          {outcome.kind === "executed" && outcome.execution.run_id && (
            <li>
              <Link to={`/history/${encodeURIComponent(outcome.execution.run_id)}`} className="qf-link inline-flex items-center gap-1">
                Open the run in history <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </li>
          )}
        </ul>
      </div>
    </Modal>
  );
}

export interface MutationReviewProps {
  /** The mutation being reviewed and its server preview; `null` closes the dialog. */
  review: { spec: MutationSpec; preview: MutationPreview } | null;
  connectionId: string;
  /** Closes the dialog without requesting anything. */
  onCancel(): void;
  /** Called once the user dismisses the outcome (request created or change executed). */
  onFinished(outcome: MutationOutcome): void;
  /** Replaces the preview after a STALE_PREVIEW answer. */
  onPreviewRefreshed(preview: MutationPreview): void;
}

/**
 * The gated write path for row edits (F-017 / F-024): shows the server preview (SQL, diff, affected rows,
 * risk) in the shared ApprovalModal. Editors create an approval request; admins and owners may also approve
 * and run it in the same step, with typed confirmation when the server marks the change high risk.
 */
export function MutationReview({ review, connectionId, onCancel, onFinished, onPreviewRefreshed }: MutationReviewProps) {
  const { workspace, can, role } = useWorkspace();
  const queryClient = useQueryClient();
  const [sendToInbox, setSendToInbox] = useState(false);
  const [outcome, setOutcome] = useState<MutationOutcome | null>(null);

  const hash = review?.preview.mutation_hash ?? null;
  useEffect(() => {
    setSendToInbox(false);
  }, [hash]);

  const applyNow = can.approve && !sendToInbox;

  const submit = useMutation<MutationOutcome, unknown, { reason: string; confirmationText: string }>({
    mutationFn: async ({ reason, confirmationText }) => {
      if (!review) throw new Error("Nothing to submit.");
      const { spec, preview } = review;
      const approval = await createApproval({
        workspace_id: workspace.id,
        connection_id: connectionId,
        purpose: reason,
        mutation: spec,
        mutation_hash: preview.mutation_hash,
      });
      if (!applyNow) return { kind: "requested", approval };
      try {
        const response = await approveApproval(approval.id, {
          confirmation_text: preview.requires_typed_confirmation ? confirmationText : null,
          // The reviewer saw this number; if the statement touches a different number of rows the server rolls back.
          expected_affected_rows: preview.affected_rows_estimate,
        });
        return { kind: "executed", approval: response.approval, execution: response.execution };
      } catch (error) {
        return { kind: "approve_failed", approval, error };
      }
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
      void queryClient.invalidateQueries({ queryKey: ["history"] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events"] });
      if (result.kind === "executed") {
        void queryClient.invalidateQueries({ queryKey: ["table-rows"] });
        void queryClient.invalidateQueries({ queryKey: ["table-meta"] });
      }
      setOutcome(result);
    },
  });

  const refresh = useMutation<MutationPreview, unknown, MutationSpec>({
    mutationFn: (spec) => previewMutation({ ...spec, connection_id: connectionId }),
    onSuccess: (preview) => {
      submit.reset();
      onPreviewRefreshed(preview);
    },
  });

  if (outcome) {
    return (
      <OutcomeDialog
        outcome={outcome}
        onClose={() => {
          const finished = outcome;
          setOutcome(null);
          submit.reset();
          onFinished(finished);
        }}
      />
    );
  }
  if (!review) return null;

  const { preview, spec } = review;
  const stale = isApiError(submit.error) && submit.error.code === "STALE_PREVIEW";
  const verb = VERB[preview.statement_type];
  const title = applyNow ? `${verb}: review and apply` : `${verb}: request approval`;

  return (
    <ApprovalModal
      open
      onClose={() => {
        submit.reset();
        refresh.reset();
        onCancel();
      }}
      title={title}
      sql={preview.sql}
      targetObjects={[preview.target_table]}
      affectedRows={preview.affected_rows_estimate}
      risk={preview.risk}
      riskReasons={preview.risk_reasons}
      confirmationPhrase={applyNow && preview.requires_typed_confirmation ? preview.confirmation_phrase : null}
      requireReason
      reasonLabel="Purpose of this change"
      confirmLabel={applyNow ? "Approve and run" : "Request approval"}
      confirmTone={applyNow && preview.statement_type === "delete" ? "danger" : undefined}
      busy={submit.isPending || refresh.isPending}
      error={stale ? null : (submit.error ?? refresh.error)}
      onConfirm={(input) => submit.mutate(input)}
    >
      {stale && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm">
          <p className="flex items-start gap-2 text-fg">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            The data or schema changed since this preview was made. Refresh it and review again.
          </p>
          <Button size="sm" icon={<RefreshCw />} loading={refresh.isPending} onClick={() => refresh.mutate(spec)}>
            Refresh preview
          </Button>
        </div>
      )}

      {preview.warnings.length > 0 && (
        <ul className="space-y-1 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-fg" aria-label="Warnings">
          {preview.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
              {warning}
            </li>
          ))}
        </ul>
      )}

      <ChangeList preview={preview} />
      <BeforeRows preview={preview} />

      <details className="rounded-md border border-line px-3 py-2 text-sm">
        <summary className="cursor-pointer select-none text-xs font-medium text-muted">Server policy checks</summary>
        <div className="mt-2">
          <PolicyChecks policy={preview.policy} compact />
        </div>
      </details>

      {can.approve ? (
        <div className="rounded-md border border-line bg-sunken px-3 py-2.5">
          <Checkbox
            checked={sendToInbox}
            disabled={submit.isPending}
            onChange={(e) => setSendToInbox(e.target.checked)}
            label="Only create the request; let another admin review it in the approvals inbox"
          />
          <p className="mt-1.5 pl-6 text-xs text-muted">
            {sendToInbox
              ? "Nothing runs now. The request waits as pending."
              : `As ${role} you may approve your own request. The audit trail records it as self-approved, and the change runs with the writer role inside one transaction.`}
          </p>
        </div>
      ) : (
        <p className="rounded-md border border-line bg-sunken px-3 py-2.5 text-xs text-muted">
          As {role} you can request this change. It runs only after an admin or owner approves it; until then nothing is written.
        </p>
      )}
    </ApprovalModal>
  );
}
