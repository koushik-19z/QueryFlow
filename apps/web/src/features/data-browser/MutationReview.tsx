import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, HelpCircle, Inbox, Pencil, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
import { ApprovalModal, Button, Checkbox, cn, ErrorBanner, Modal, plainLanguage, PolicyChecks, Table, TBody, TD, TH, THead, TR } from "@/components";
import { isApiError } from "@/lib/api/client";
import { approveApproval, createApproval, previewMutation } from "@/lib/api/endpoints";
import type { Approval, ApprovalExecution, MutationPreview, MutationSpec } from "@/lib/api/types";
import { formatDuration, formatNumber, isNumericType } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { CellValue, roleName } from "./shared";
import { kindOfType, typeWord } from "./values";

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

const VERB: Record<MutationPreview["statement_type"], string> = { insert: "Add a row", update: "Edit a row", delete: "Delete a row" };

function shortName(qualified: string): string {
  return qualified.replace(/^public\./, "");
}

/** "This will change 1 row in students": the one-line, plain-language summary of a previewed change. */
export function changeSentence(type: MutationPreview["statement_type"], rows: number | null, table: string): string {
  const name = shortName(table);
  const noun = rows === 1 ? "row" : "rows";
  if (type === "insert") return rows === null || rows === 1 ? `This will add 1 new row to ${name}` : `This will add ${formatNumber(rows)} new rows to ${name}`;
  const n = rows === null ? "some" : formatNumber(rows);
  if (type === "delete") return `This will delete ${n} ${noun} from ${name}`;
  return `This will change ${n} ${noun} in ${name}`;
}

function SummaryCard({ preview }: { preview: MutationPreview }) {
  const type = preview.statement_type;
  const Icon = type === "delete" ? Trash2 : type === "insert" ? Plus : Pencil;
  const changed = preview.changes?.length ?? 0;
  return (
    <div className="flex items-start gap-3 rounded-2xl bg-surface px-4 py-3.5 shadow-soft ring-1 ring-line/70">
      <span
        className={cn(
          "flex h-10 w-10 shrink-0 items-center justify-center rounded-full ring-1",
          type === "delete" ? "bg-danger-soft text-danger ring-danger/20" : type === "insert" ? "bg-success-soft text-success ring-success/20" : "bg-accent-soft text-accent ring-accent/20",
        )}
        aria-hidden="true"
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <p className="text-base font-semibold text-fg">{changeSentence(type, preview.affected_rows_estimate, preview.target_table)}.</p>
        <p className="mt-0.5 text-xs text-muted">
          {type === "update" && changed > 0
            ? `${changed} ${changed === 1 ? "field changes" : "fields change"}. Everything else in the row stays the same.`
            : type === "delete"
              ? "Deleted rows can't be brought back from here. Check them below."
              : "Check the values below before you go on."}
        </p>
      </div>
    </div>
  );
}

function ChangeList({ preview }: { preview: MutationPreview }) {
  if (!preview.changes || preview.changes.length === 0) return null;
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold text-fg">Before and after</p>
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
                <TD className="max-w-[16rem] break-words text-xs text-muted">
                  <span className="sr-only">Before: </span>
                  <CellValue value={change.before} className="line-through decoration-danger/60" />
                </TD>
                <TD className="max-w-[16rem] break-words bg-success-soft/60 text-xs font-medium">
                  <span className="sr-only">After: </span>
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
        <p className="mb-1.5 text-xs font-semibold text-fg">The new row</p>
        <div className="overflow-hidden rounded-2xl ring-1 ring-line/70">
          <Table aria-label="The new row">
            <THead>
              <tr>
                <TH>Field</TH>
                <TH>Kind</TH>
                <TH>Value</TH>
              </tr>
            </THead>
            <TBody>
              {preview.parameters.map((p) => (
                <TR key={p.name}>
                  <TD className="font-mono text-xs font-semibold">{p.name.replace(/^v_/, "")}</TD>
                  <TD className="text-xs text-muted">{typeWord(kindOfType(p.type))}</TD>
                  <TD className="max-w-[20rem] break-words bg-success-soft/60 text-xs font-medium">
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
      <p className="mb-1.5 text-xs font-semibold text-fg">
        {preview.statement_type === "delete" ? (rows.length === 1 ? "The row that will be deleted" : "The rows that will be deleted") : rows.length === 1 ? "The row as it is now" : "The rows as they are now"}
        {truncated ? <span className="font-normal text-muted"> (first {formatNumber(rows.length)} shown)</span> : null}
      </p>
      <div className={cn("max-h-56 overflow-auto rounded-2xl ring-1", preview.statement_type === "delete" ? "ring-danger/25" : "ring-line/70")}>
        <Table>
          <THead className="sticky top-0 bg-surface">
            <tr>
              {columns.map((c) => (
                <TH key={c.name} className="normal-case tracking-normal">
                  <span className="font-mono">{c.name}</span>
                </TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {rows.map((row, i) => (
              <TR key={i} className={preview.statement_type === "delete" ? "bg-danger-soft/40" : undefined}>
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
      <div role="status" className="flex items-start gap-2 rounded-xl bg-success-soft px-4 py-3 text-sm ring-1 ring-success/20">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <p className="text-fg">
          Done. The change is saved.{" "}
          {execution.affected_rows !== null
            ? `${formatNumber(execution.affected_rows)} ${execution.affected_rows === 1 ? "row was" : "rows were"} changed`
            : "The database didn't say how many rows changed"}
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
              ? "Nothing was changed. Fix the values and try again."
              : "We couldn't confirm that everything was undone. Check the table before trying again."}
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
        <p className="mt-0.5">
          The connection dropped while the change was running, so we can't tell whether it went through. We did not try again. Look at the table before doing anything else.
        </p>
      </div>
    </div>
  );
}

function OutcomeDialog({ outcome, onClose }: { outcome: MutationOutcome; onClose(): void }) {
  const approvalLink = `/approvals/${encodeURIComponent(outcome.approval.id)}`;
  const title =
    outcome.kind === "requested"
      ? "Sent for approval"
      : outcome.kind === "approve_failed"
        ? "Saved as a request, not applied yet"
        : outcome.execution.status === "succeeded"
          ? "Change saved"
          : outcome.execution.status === "failed"
            ? "Change not saved"
            : "We're not sure it was saved";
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
          <div role="status" className="flex items-start gap-2 rounded-xl bg-info-soft px-4 py-3 ring-1 ring-info/20">
            <Inbox className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
            <p className="text-fg">
              An admin or owner will review it in Approvals. Nothing in <span className="font-mono text-xs">{shortName(outcome.approval.target_table)}</span> changes until they
              approve it.
            </p>
          </div>
        )}
        {outcome.kind === "executed" && <ExecutionReport execution={outcome.execution} />}
        {outcome.kind === "approve_failed" && (
          <>
            <ErrorBanner error={outcome.error} title="Your request was saved, but couldn't be applied" />
            <p className="text-muted">Nothing in the table changed. The request is waiting in Approvals, where you can try again.</p>
          </>
        )}
        <ul className="space-y-1 text-sm">
          <li>
            <Link to={approvalLink} className="qf-link inline-flex items-center gap-1">
              Open this request in Approvals <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </li>
          {outcome.kind === "executed" && outcome.execution.run_id && (
            <li>
              <Link to={`/history/${encodeURIComponent(outcome.execution.run_id)}`} className="qf-link inline-flex items-center gap-1">
                See it in History <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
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
  const title = applyNow ? `${verb}: check and save` : `${verb}: check and send for approval`;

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
      riskReasons={preview.risk_reasons.map(plainLanguage)}
      confirmationPhrase={applyNow && preview.requires_typed_confirmation ? preview.confirmation_phrase : null}
      requireReason
      reasonLabel="Why are you making this change?"
      confirmLabel={applyNow ? (preview.statement_type === "delete" ? "Delete now" : "Save change") : "Send for approval"}
      confirmTone={applyNow && preview.statement_type === "delete" ? "danger" : undefined}
      busy={submit.isPending || refresh.isPending}
      error={stale ? null : (submit.error ?? refresh.error)}
      onConfirm={(input) => submit.mutate(input)}
    >
      {stale && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warning-soft px-4 py-3 text-sm ring-1 ring-warning/25">
          <p className="flex items-start gap-2 text-fg">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            This data changed since you opened the check. Refresh it and look again.
          </p>
          <Button size="sm" icon={<RefreshCw />} loading={refresh.isPending} onClick={() => refresh.mutate(spec)}>
            Refresh the check
          </Button>
        </div>
      )}

      <SummaryCard preview={preview} />

      {preview.warnings.length > 0 && (
        <ul className="space-y-1 rounded-xl bg-warning-soft px-4 py-3 text-xs text-fg ring-1 ring-warning/25" aria-label="Things to know">
          {preview.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
              {plainLanguage(warning)}
            </li>
          ))}
        </ul>
      )}

      <ChangeList preview={preview} />
      <BeforeRows preview={preview} />

      <details className="rounded-xl bg-sunken/70 px-4 py-2.5 text-sm">
        <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">Safety checks we ran</summary>
        <div className="mt-2">
          <PolicyChecks policy={preview.policy} compact />
        </div>
      </details>

      {can.approve ? (
        <div className="rounded-xl bg-sunken px-4 py-3">
          <Checkbox
            checked={sendToInbox}
            disabled={submit.isPending}
            onChange={(e) => setSendToInbox(e.target.checked)}
            label="Don't save yet: send it to Approvals so another admin can check it"
          />
          <p className="mt-1.5 pl-6 text-xs text-muted">
            {sendToInbox
              ? "Nothing changes now. The request waits in Approvals."
              : `As ${roleName(role)} you can save this yourself. The activity log records that you approved it, and it's all-or-nothing: if any part fails, nothing changes.`}
          </p>
        </div>
      ) : (
        <p className="rounded-xl bg-sunken px-4 py-3 text-xs text-muted">
          As {roleName(role)} you can ask for this change. An admin or owner reviews it first; nothing changes until they approve.
        </p>
      )}
    </ApprovalModal>
  );
}
