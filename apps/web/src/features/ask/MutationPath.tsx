// Approval path for a suggested change: preview -> request approval. Never a direct run.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, Eye, Hourglass, Send } from "lucide-react";
import { ApprovalModal, Badge, Button, CodeBlock, ErrorBanner, ResultGrid, RiskBadge } from "@/components";
import type { ApiError } from "@/lib/api/client";
import { createApproval, previewMutation } from "@/lib/api/endpoints";
import type { Approval, MutationPreview } from "@/lib/api/types";
import { formatNumber } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

export interface MutationPathProps {
  sql: string;
  draftId: string;
  connectionId: string;
  /** True while the edited SQL is still being validated; the preview button waits. */
  disabled?: boolean;
}

export function MutationPath({ sql, draftId, connectionId, disabled = false }: MutationPathProps) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);

  const preview = useMutation<MutationPreview, ApiError>({
    mutationFn: () => previewMutation({ connection_id: connectionId, kind: "sql", sql }),
  });

  const request = useMutation<Approval, ApiError, { reason: string }>({
    mutationFn: ({ reason }) =>
      createApproval({
        workspace_id: workspace.id,
        connection_id: connectionId,
        purpose: reason,
        mutation: { kind: "sql", sql },
        mutation_hash: preview.data?.mutation_hash ?? "",
        draft_id: draftId,
      }),
    onSuccess: (created) => {
      setApproval(created);
      setModalOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["approvals", workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events"] });
    },
  });

  // A preview belongs to one exact statement: editing the SQL discards it.
  useEffect(() => {
    preview.reset();
    request.reset();
    setApproval(null);
    setModalOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sql, connectionId]);

  const data = preview.data;

  return (
    <section aria-label="Change approval" className="overflow-hidden rounded-2xl bg-warning-soft/50 ring-1 ring-warning/25">
      <header className="flex flex-wrap items-center gap-2 px-4 pb-1 pt-3.5">
        <Hourglass className="h-4 w-4 text-warning" aria-hidden="true" />
        <h3 className="mr-auto text-sm font-semibold">This changes data, so it needs approval</h3>
        <Badge tone="warning" dot>Won't run on its own</Badge>
      </header>
      <div className="space-y-3 px-4 pb-4 pt-2">
        <p className="text-xs text-muted">
          Nothing changes from this page. First preview which rows would change, then send it to an admin or owner. It only runs after they approve it.
        </p>

        {!can.edit ? (
          <p className="rounded-xl bg-surface px-4 py-3 text-sm text-muted ring-1 ring-line">Read-only: you can look at data but not change it. Ask an editor or admin of this workspace to request this change.</p>
        ) : approval ? (
          <div role="status" className="flex items-start gap-2 rounded-xl bg-success-soft px-4 py-3 text-sm ring-1 ring-success/20">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium text-fg">Approval requested. Nothing has been changed yet.</p>
              <p className="mt-0.5 text-xs text-muted">
                {can.approve ? "You can review and approve it under Approvals." : "An admin or owner of this workspace has to approve it before it runs."}
              </p>
              <Link to={`/approvals/${approval.id}`} className="qf-link mt-1.5 inline-flex items-center gap-1 text-xs">
                Open the approval <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            </div>
          </div>
        ) : (
          <>
            {!data && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" icon={<Eye />} loading={preview.isPending} disabled={disabled} onClick={() => preview.mutate()}>
                  Preview the change
                </Button>
                <span className="text-xs text-muted">Shows which rows would change. Nothing is written.</span>
              </div>
            )}
            <ErrorBanner error={preview.error} title="Couldn't preview the change" onRetry={() => preview.mutate()} />

            {data && (
              <div className="space-y-3 rounded-xl bg-surface p-4 ring-1 ring-line/70">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>{data.statement_type.toUpperCase()}</Badge>
                  <span className="font-mono text-xs font-semibold">{data.target_table}</span>
                  <RiskBadge risk={data.risk} />
                  <Badge tone={data.affected_rows_estimate === null ? "warning" : "info"}>
                    {data.affected_rows_estimate === null ? "Row count not available" : `${formatNumber(data.affected_rows_estimate)} ${data.affected_rows_estimate === 1 ? "row" : "rows"} would change`}
                  </Badge>
                </div>
                {data.risk_reasons.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                    {data.risk_reasons.map((reason, i) => (
                      <li key={i}>{reason}</li>
                    ))}
                  </ul>
                )}
                {data.warnings.length > 0 && (
                  <ul className="space-y-1">
                    {data.warnings.map((warning, i) => (
                      <li key={i} className="flex items-start gap-2 text-xs text-fg">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                        {warning}
                      </li>
                    ))}
                  </ul>
                )}
                <CodeBlock code={data.sql} language="sql" maxHeight={180} />
                {data.before_rows.columns.length > 0 && (
                  <div>
                    <h4 className="mb-1 text-xs font-semibold text-muted">
                      Current rows that would be {data.statement_type === "delete" ? "deleted" : "changed"}
                      {data.before_rows.truncated ? " (first rows only)" : ""}
                    </h4>
                    <ResultGrid columns={data.before_rows.columns} rows={data.before_rows.rows} showChart={false} maxHeight={200} emptyMessage="No rows currently match." />
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
                  <Button variant="ghost" loading={preview.isPending} onClick={() => preview.mutate()}>
                    Refresh preview
                  </Button>
                  <Button
                    variant="primary"
                    icon={<Send />}
                    onClick={() => {
                      request.reset();
                      setModalOpen(true);
                    }}
                  >
                    Request approval
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {data && (
        <ApprovalModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          title="Request approval"
          sql={data.sql}
          targetObjects={[data.target_table]}
          affectedRows={data.affected_rows_estimate}
          risk={data.risk}
          riskReasons={data.risk_reasons}
          requireReason
          reasonLabel="Why is this change needed?"
          confirmLabel="Send for approval"
          confirmTone="primary"
          busy={request.isPending}
          error={request.error}
          onConfirm={({ reason }) => request.mutate({ reason })}
        >
          {request.error?.code === "STALE_PREVIEW" && (
            <p className="mt-2 text-xs text-muted">The data or schema changed since this preview was made. Close this dialog and refresh the preview.</p>
          )}
        </ApprovalModal>
      )}
    </section>
  );
}
