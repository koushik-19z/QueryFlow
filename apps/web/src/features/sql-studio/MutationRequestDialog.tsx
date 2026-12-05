import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { ApprovalModal, Button, ErrorBanner, LoadingBlock, Modal, PolicyChecks, ResultGrid, plainLanguage } from "@/components";
import { isApiError, type ApiError } from "@/lib/api/client";
import { createApproval, previewMutation } from "@/lib/api/endpoints";
import type { Approval, MutationPreview } from "@/lib/api/types";
import { policyOf } from "./messages";

export interface MutationRequestDialogProps {
  /** The INSERT / UPDATE / DELETE to preview; null closes the dialog. */
  sql: string | null;
  workspaceId: string;
  connectionId: string;
  draftId?: string | null;
  onClose(): void;
  onRequested(approval: Approval): void;
  /** The preview or the request failed (already shown in the dialog); lets the page log it. */
  onError?(error: unknown, stage: "preview" | "request"): void;
}

const ESTIMATE_NOTE: Record<MutationPreview["estimate_method"], string> = {
  exact_count: "Counted just now with read-only access. The number can change before approval; the reviewer sees a fresh count.",
  values_count: "The number of rows in the VALUES list.",
  unavailable: "We couldn't work out how many rows this touches, so it's treated as high risk.",
};

/**
 * Editor SQL that changes data never runs from SQL Studio. This dialog asks the server for a preview
 * (affected-row estimate, risk, current rows) and files an approval request; an admin or owner executes it later.
 */
export function MutationRequestDialog({ sql, workspaceId, connectionId, draftId, onClose, onRequested, onError }: MutationRequestDialogProps) {
  const queryClient = useQueryClient();
  const open = sql !== null;

  const preview = useQuery<MutationPreview, ApiError>({
    queryKey: ["sql-studio", "mutation-preview", connectionId, sql],
    queryFn: async () => {
      try {
        return await previewMutation({ connection_id: connectionId, kind: "sql", sql: sql as string });
      } catch (error) {
        onError?.(error, "preview");
        throw error;
      }
    },
    enabled: open,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  const request = useMutation<Approval, ApiError, { purpose: string; data: MutationPreview }>({
    mutationFn: ({ purpose, data }) =>
      createApproval({
        workspace_id: workspaceId,
        connection_id: connectionId,
        purpose,
        mutation: { kind: "sql", sql: sql as string },
        mutation_hash: data.mutation_hash,
        draft_id: draftId ?? null,
      }),
    onSuccess: (approval) => {
      void queryClient.invalidateQueries({ queryKey: ["approvals", workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["audit-events", workspaceId] });
      onRequested(approval);
    },
    onError: (error) => onError?.(error, "request"),
  });

  function close() {
    request.reset();
    onClose();
  }

  if (!open) return null;

  const data = preview.data;
  if (!data || preview.isFetching) {
    const deniedPolicy = policyOf(preview.error);
    return (
      <Modal
        open
        onClose={close}
        title="Preview change"
        size="lg"
        description="We're working out what this query would change. Nothing is written."
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Close
            </Button>
            {preview.isError && !preview.isFetching && (
              <Button icon={<RefreshCw />} onClick={() => void preview.refetch()}>
                Try again
              </Button>
            )}
          </>
        }
      >
        {preview.isError && !preview.isFetching ? (
          <ErrorBanner error={preview.error}>{deniedPolicy && <PolicyChecks className="mt-2" policy={deniedPolicy} compact />}</ErrorBanner>
        ) : (
          <LoadingBlock label="Building the preview (read-only)…" />
        )}
      </Modal>
    );
  }

  const stale = isApiError(request.error) && (request.error.code === "STALE_PREVIEW" || request.error.code === "SCHEMA_CHANGED");

  return (
    <ApprovalModal
      open
      onClose={close}
      title={`Request approval: ${data.statement_type.toUpperCase()} on ${data.target_table}`}
      sql={data.sql}
      targetObjects={[data.target_table]}
      affectedRows={data.affected_rows_estimate}
      risk={data.risk}
      riskReasons={data.risk_reasons}
      requireReason
      reasonLabel="Purpose of this change"
      confirmLabel="Send for approval"
      confirmTone="primary"
      busy={request.isPending}
      error={request.error}
      onConfirm={({ reason }) => request.mutate({ purpose: reason, data })}
    >
      <div className="space-y-3">
        {stale && (
          <Button
            size="sm"
            icon={<RefreshCw />}
            onClick={() => {
              request.reset();
              void preview.refetch();
            }}
          >
            Refresh the preview
          </Button>
        )}

        <p className="flex items-start gap-2 rounded-xl bg-warning-soft px-3.5 py-2.5 text-sm text-fg ring-1 ring-warning/20">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <span>
            This query changes data. Sending the request changes nothing yet: an admin or owner of the workspace reviews it, and only if they approve is it checked again and
            applied, all at once or not at all.
            {data.requires_typed_confirmation && " Because the risk is high, the approver also has to type a confirmation phrase."}
          </span>
        </p>

        <p className="text-xs text-muted">{ESTIMATE_NOTE[data.estimate_method]}</p>

        {data.warnings.length > 0 && (
          <ul className="space-y-1" aria-label="Things to watch out for">
            {data.warnings.map((warning, i) => (
              <li key={i} className="flex items-start gap-2 text-sm text-fg">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <span className="break-words">{plainLanguage(warning)}</span>
              </li>
            ))}
          </ul>
        )}

        {data.before_rows.columns.length > 0 && data.before_rows.rows.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-muted">
              Rows this query would change, as they are now{data.before_rows.truncated ? ` (first ${data.before_rows.rows.length} shown)` : ""}
            </p>
            <ResultGrid columns={data.before_rows.columns} rows={data.before_rows.rows} showChart={false} maxHeight={200} />
          </div>
        )}
      </div>
    </ApprovalModal>
  );
}
