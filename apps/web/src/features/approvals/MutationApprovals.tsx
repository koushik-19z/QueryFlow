import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowRight, CheckSquare, Pencil, Plus, RefreshCw, Table2, Trash2 } from "lucide-react";
import {
  Avatar,
  Button,
  cn,
  EmptyState,
  ErrorState,
  IconButton,
  Pagination,
  SectionCard,
  SegmentedControl,
  SkeletonRows,
  StatusPill,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "@/components";
import { listApprovals } from "@/lib/api/endpoints";
import type { ApprovalStatus } from "@/lib/api/types";
import { formatDateTime, formatRelativeTime, truncateText } from "@/lib/format";
import { useAuth } from "@/lib/auth";
import { useWorkspace } from "@/lib/workspace";
import { ApprovalDrawer } from "./ApprovalDrawer";
import { approvalSummary, RiskPill } from "./labels";

type StatusFilter = ApprovalStatus | "all";
const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "pending", label: "Waiting" },
  { value: "executed", label: "Applied" },
  { value: "rejected", label: "Rejected" },
  { value: "failed", label: "Failed" },
  { value: "all", label: "All" },
];
const PAGE_SIZE = 25;

const KIND_ICON = { insert: <Plus />, update: <Pencil />, delete: <Trash2 /> } as const;

export function MutationApprovals() {
  const { workspace, can } = useWorkspace();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { approvalId } = useParams();
  const [status, setStatus] = useState<StatusFilter>("pending");
  const [page, setPage] = useState(1);

  useEffect(() => setPage(1), [status, workspace.id]);

  const apiStatus = status === "all" ? "" : status;
  const approvals = useQuery({
    queryKey: ["approvals", workspace.id, "list", apiStatus, page],
    queryFn: () => listApprovals({ workspace_id: workspace.id, status: apiStatus || undefined, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  const emptyTitle =
    status === "pending" ? "Nothing is waiting for a decision" : status === "all" ? "No change requests yet" : `No ${FILTERS.find((f) => f.value === status)?.label.toLowerCase()} requests`;

  return (
    <>
      <SectionCard
        title="Change requests"
        subtitle="Edits, new rows and deletes people asked for from Tables, SQL Studio and Ask."
        bodyClassName="px-0 pb-1 pt-3"
        actions={
          <>
            <SegmentedControl<StatusFilter> label="Show requests that are" size="sm" value={status} onChange={setStatus} options={FILTERS} />
            <IconButton label="Refresh the list" variant="circle" size="sm" onClick={() => void approvals.refetch()} disabled={approvals.isFetching}>
              <RefreshCw className={cn(approvals.isFetching && "animate-spin")} />
            </IconButton>
          </>
        }
      >
        {approvals.isLoading ? (
          <SkeletonRows rows={6} className="px-5 py-2" />
        ) : approvals.error ? (
          <ErrorState error={approvals.error} title="Couldn't load the requests" onRetry={() => void approvals.refetch()} />
        ) : !approvals.data || approvals.data.items.length === 0 ? (
          <EmptyState
            icon={<CheckSquare />}
            title={emptyTitle}
            description={
              status === "pending"
                ? can.approve
                  ? "You're all caught up. When someone asks to change data, it shows up here for you to check."
                  : "When you or a teammate asks to change data, the request waits here until an admin decides."
                : "Try another filter to see more requests."
            }
            action={
              status !== "all" ? (
                <>
                  <Button onClick={() => setStatus("all")}>Show all requests</Button>
                  <Button variant="primary" icon={<Table2 />} onClick={() => navigate("/data")}>
                    Go to Tables
                  </Button>
                </>
              ) : (
                <Button variant="primary" icon={<Table2 />} onClick={() => navigate("/data")}>
                  Go to Tables
                </Button>
              )
            }
          />
        ) : (
          <>
            <div className={cn(approvals.isPlaceholderData && "opacity-60")}>
              <Table aria-label="Change requests">
                <THead>
                  <tr>
                    <TH>Requested by</TH>
                    <TH>What</TH>
                    <TH>Status</TH>
                    <TH className="hidden xl:table-cell">Date</TH>
                    <TH>Risk</TH>
                    <TH className="w-10">
                      <span className="sr-only">Open</span>
                    </TH>
                  </tr>
                </THead>
                <TBody>
                  {approvals.data.items.map((approval) => {
                    const who = approval.requested_by?.display_name || approval.requested_by?.email || "Someone";
                    const isMe = !!user && approval.requested_by?.id === user.id;
                    return (
                      <TR
                        key={approval.id}
                        selected={approval.id === approvalId}
                        onActivate={() => navigate(`/approvals/${approval.id}`)}
                        aria-label={`${approvalSummary(approval)}, requested by ${who}. Open details.`}
                      >
                        <TD className="whitespace-nowrap">
                          <span className="flex items-center gap-2.5">
                            <Avatar name={who} size="sm" accent={isMe} />
                            <span className="min-w-0">
                              <span className="block max-w-[8rem] truncate text-sm font-medium text-fg xl:max-w-[12rem]">{isMe ? `${who} (you)` : who}</span>
                              <span className="block text-2xs text-muted xl:hidden" title={formatDateTime(approval.created_at)}>
                                {formatRelativeTime(approval.created_at)}
                              </span>
                            </span>
                          </span>
                        </TD>
                        <TD className="min-w-[13rem] max-w-[26rem]">
                          <span className="flex min-w-0 items-center gap-2.5">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden="true">
                              {KIND_ICON[approval.statement_type]}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium text-fg">{approvalSummary(approval)}</span>
                              <span className="block truncate text-xs text-muted" title={approval.purpose}>
                                {truncateText(approval.purpose, 140)}
                              </span>
                            </span>
                          </span>
                        </TD>
                        <TD>
                          <StatusPill status={approval.status} />
                        </TD>
                        <TD className="hidden whitespace-nowrap text-xs text-muted xl:table-cell" title={formatDateTime(approval.created_at)}>
                          {formatRelativeTime(approval.created_at)}
                        </TD>
                        <TD>
                          <RiskPill risk={approval.risk} />
                        </TD>
                        <TD className="text-right">
                          <ArrowRight className="ml-auto h-4 w-4 text-subtle" aria-hidden="true" />
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            </div>
            <Pagination className="border-t border-line/70" page={approvals.data.page} pageSize={approvals.data.page_size} total={approvals.data.total} onPageChange={setPage} noun="requests" disabled={approvals.isFetching} />
          </>
        )}
      </SectionCard>

      <ApprovalDrawer approvalId={approvalId ?? null} onClose={() => navigate("/approvals")} />
    </>
  );
}
