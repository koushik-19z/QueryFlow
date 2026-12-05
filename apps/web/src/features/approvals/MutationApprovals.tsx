import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CheckSquare, RefreshCw } from "lucide-react";
import { Button, Card, cn, EmptyState, ErrorState, Pagination, RiskBadge, Select, SkeletonRows, StatusBadge, Table, TBody, TD, TH, THead, TR } from "@/components";
import { listApprovals } from "@/lib/api/endpoints";
import type { ApprovalStatus } from "@/lib/api/types";
import { formatDateTime, formatNumber, formatRelativeTime, humanize, truncateText } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { ApprovalDrawer } from "./ApprovalDrawer";

const STATUSES: ApprovalStatus[] = ["pending", "executed", "failed", "rejected", "cancelled", "unknown"];
const PAGE_SIZE = 25;

export function MutationApprovals() {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const { approvalId } = useParams();
  const [status, setStatus] = useState<ApprovalStatus | "">("pending");
  const [page, setPage] = useState(1);

  useEffect(() => setPage(1), [status, workspace.id]);

  const approvals = useQuery({
    queryKey: ["approvals", workspace.id, "list", status, page],
    queryFn: () => listApprovals({ workspace_id: workspace.id, status: status || undefined, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <Card bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-3">
          <Select aria-label="Filter by approval status" wrapperClassName="w-44" value={status} onChange={(e) => setStatus(e.target.value as ApprovalStatus | "")}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
          <p className="mr-auto text-xs text-muted">INSERT, UPDATE and DELETE requests from the Data browser, SQL Studio and Ask QueryFlow.</p>
          <Button icon={<RefreshCw className={cn(approvals.isFetching && "animate-spin")} />} onClick={() => void approvals.refetch()} disabled={approvals.isFetching} aria-label="Refresh approvals">
            Refresh
          </Button>
        </div>

        {approvals.isLoading ? (
          <SkeletonRows rows={6} className="p-4" />
        ) : approvals.error ? (
          <ErrorState error={approvals.error} title="Could not load approvals" onRetry={() => void approvals.refetch()} />
        ) : !approvals.data || approvals.data.items.length === 0 ? (
          <EmptyState
            icon={<CheckSquare />}
            title={status === "pending" ? "Nothing is waiting for approval" : status ? `No ${humanize(status).toLowerCase()} requests` : "No change requests yet"}
            description="When an editor requests an insert, update or delete, it appears here with its SQL, purpose, affected-row estimate and risk level."
            action={
              status ? (
                <Button size="sm" onClick={() => setStatus("")}>
                  Show all statuses
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className={cn(approvals.isPlaceholderData && "opacity-60")}>
              <Table>
                <THead>
                  <tr>
                    <TH>Status</TH>
                    <TH>Change</TH>
                    <TH className="w-[32%]">Purpose</TH>
                    <TH>Risk</TH>
                    <TH className="text-right">Rows</TH>
                    <TH>Requested by</TH>
                    <TH>When</TH>
                  </tr>
                </THead>
                <TBody>
                  {approvals.data.items.map((approval) => (
                    <TR
                      key={approval.id}
                      selected={approval.id === approvalId}
                      onActivate={() => navigate(`/approvals/${approval.id}`)}
                      aria-label={`${approval.statement_type} on ${approval.target_table}, ${approval.status}. Open details.`}
                    >
                      <TD>
                        <StatusBadge status={approval.status} />
                      </TD>
                      <TD>
                        <span className="block text-xs font-semibold uppercase">{approval.statement_type}</span>
                        <span className="block font-mono text-xs text-muted">{approval.target_table}</span>
                      </TD>
                      <TD className="max-w-0">
                        <span className="block truncate" title={approval.purpose}>
                          {truncateText(approval.purpose, 160)}
                        </span>
                      </TD>
                      <TD>
                        <RiskBadge risk={approval.risk} />
                      </TD>
                      <TD className="text-right font-mono text-xs tabular-nums" title={approval.affected_rows !== null ? "Rows actually affected" : "Estimated rows"}>
                        {approval.affected_rows !== null ? formatNumber(approval.affected_rows) : approval.affected_rows_estimate !== null ? `~${formatNumber(approval.affected_rows_estimate)}` : "?"}
                      </TD>
                      <TD className="whitespace-nowrap text-xs text-muted">{approval.requested_by?.display_name ?? approval.requested_by?.email ?? "-"}</TD>
                      <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(approval.created_at)}>
                        {formatRelativeTime(approval.created_at)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
            <Pagination className="border-t border-line" page={approvals.data.page} pageSize={approvals.data.page_size} total={approvals.data.total} onPageChange={setPage} noun="requests" disabled={approvals.isFetching} />
          </>
        )}
      </Card>

      <ApprovalDrawer approvalId={approvalId ?? null} onClose={() => navigate("/approvals")} />
    </>
  );
}
