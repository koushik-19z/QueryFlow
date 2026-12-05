// Diagram to tables (F-010..F-012): upload a picture, review and edit the suggested tables, preview the SQL,
// then approve (admin or owner, typed confirmation) to create the tables in the sandbox schema.
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Database, FileImage, RefreshCw } from "lucide-react";
import {
  Avatar,
  Button,
  cn,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingBlock,
  Page,
  PageHeader,
  Pagination,
  SectionCard,
  SegmentedControl,
  SkeletonRows,
  Table,
  TBody,
  TD,
  TH,
  THead,
  Tooltip,
  TR,
} from "@/components";
import { isApiError } from "@/lib/api/client";
import { getProposal, listProposals } from "@/lib/api/endpoints";
import type { ReviewState } from "@/lib/api/types";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { useDocumentTitle } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { ConfidenceChip, ReviewStateBadge, STATE_LABEL, Stepper } from "./parts";
import { SOURCE_TYPE_LABEL } from "./proposalModel";
import { ProposalWorkspace } from "./ProposalWorkspace";
import { UploadPanel } from "./UploadPanel";

const PAGE_SIZE = 10;
type StateFilter = "all" | ReviewState;

function PreviousProposals({ onOpen }: { onOpen(id: string, fileName: string): void }) {
  const { workspace } = useWorkspace();
  const [state, setState] = useState<StateFilter>("all");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [state, workspace.id]);

  const proposals = useQuery({
    queryKey: ["proposals", workspace.id, "list", state === "all" ? "" : state, page, PAGE_SIZE],
    queryFn: () => listProposals({ workspace_id: workspace.id, review_state: state === "all" ? undefined : state, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  return (
    <SectionCard
      title="Earlier pictures"
      subtitle="Every picture read in this workspace, newest first. Open one to review it."
      bodyClassName="px-0 pb-2 pt-3"
      actions={
        <>
          <SegmentedControl<StateFilter>
            size="sm"
            label="Show"
            value={state}
            onChange={setState}
            options={[
              { value: "all", label: "All" },
              { value: "draft", label: "Waiting" },
              { value: "approved", label: "Approved" },
              { value: "rejected", label: "Rejected" },
            ]}
          />
          <Tooltip content="Refresh">
            <IconButton label="Refresh the list" variant="circle" size="sm" onClick={() => void proposals.refetch()} disabled={proposals.isFetching}>
              <RefreshCw className={cn(proposals.isFetching && "animate-spin")} />
            </IconButton>
          </Tooltip>
        </>
      }
    >
      {proposals.isLoading ? (
        <SkeletonRows rows={4} className="px-5 py-2" />
      ) : proposals.error ? (
        <ErrorState error={proposals.error} title="Couldn't load earlier pictures" onRetry={() => void proposals.refetch()} />
      ) : !proposals.data || proposals.data.items.length === 0 ? (
        <EmptyState
          icon={<FileImage />}
          title={state !== "all" ? `Nothing ${STATE_LABEL[state].toLowerCase()} yet` : "No pictures yet"}
          description={state !== "all" ? "Try showing all of them." : "Try a sample above, or upload your own picture. It shows up here."}
          action={
            state !== "all" ? (
              <Button size="sm" onClick={() => setState("all")}>
                Show all
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className={cn("overflow-x-auto", proposals.isPlaceholderData && "opacity-60")}>
            <Table aria-label="Earlier pictures">
              <THead>
                <tr>
                  <TH>Picture</TH>
                  <TH>Status</TH>
                  <TH className="hidden xl:table-cell">Kind</TH>
                  <TH className="text-right">Tables</TH>
                  <TH>How sure</TH>
                  <TH className="hidden lg:table-cell">By</TH>
                  <TH>When</TH>
                </tr>
              </THead>
              <TBody>
                {proposals.data.items.map((item) => {
                  const who = item.created_by?.display_name ?? item.created_by?.email ?? null;
                  return (
                    <TR key={item.id} onActivate={() => onOpen(item.id, item.file_name)} aria-label={`${item.file_name}, ${STATE_LABEL[item.review_state]}. Open.`}>
                      <TD className="max-w-[14rem]">
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line" aria-hidden="true">
                            <FileImage className="h-4 w-4" />
                          </span>
                          <span className="block truncate text-sm font-medium" title={item.file_name}>
                            {item.file_name}
                          </span>
                        </span>
                      </TD>
                      <TD>
                        <ReviewStateBadge state={item.review_state} roomy />
                      </TD>
                      <TD className="hidden whitespace-nowrap text-xs text-muted xl:table-cell">{SOURCE_TYPE_LABEL[item.source_type] ?? item.source_type}</TD>
                      <TD className="text-right text-sm tabular-nums">
                        {item.entity_count}
                        {item.relationship_count > 0 && <span className="text-xs text-muted"> · {item.relationship_count} links</span>}
                      </TD>
                      <TD>{item.entity_count > 0 ? <ConfidenceChip compact value={item.confidence_summary.overall} threshold={item.confidence_summary.threshold} /> : <span className="text-xs text-muted">-</span>}</TD>
                      <TD className="hidden lg:table-cell">
                        {who ? (
                          <span className="flex items-center gap-2 text-xs text-muted">
                            <Avatar name={who} size="xs" />
                            <span className="max-w-[8rem] truncate">{who}</span>
                          </span>
                        ) : (
                          <span className="text-xs text-muted">-</span>
                        )}
                      </TD>
                      <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(item.created_at)}>
                        {formatRelativeTime(item.created_at)}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </div>
          <Pagination className="border-t border-line" page={proposals.data.page} pageSize={proposals.data.page_size} total={proposals.data.total} onPageChange={setPage} noun="pictures" disabled={proposals.isFetching} />
        </>
      )}
    </SectionCard>
  );
}

function ProposalRoute({ proposalId, fileNameHint, onBack }: { proposalId: string; fileNameHint: string | null; onBack(): void }) {
  const { workspace } = useWorkspace();
  const proposal = useQuery({
    queryKey: ["proposals", "detail", proposalId],
    queryFn: () => getProposal(proposalId),
    staleTime: 15_000,
    retry: (count, error) => !(isApiError(error) && (error.status === 404 || error.status === 403)) && count < 2,
  });
  // The summary list knows the file name; the detail does not carry it.
  const names = useQuery({
    queryKey: ["proposals", workspace.id, "names"],
    queryFn: () => listProposals({ workspace_id: workspace.id, page_size: 100 }),
    enabled: !fileNameHint,
    staleTime: 60_000,
  });
  const fileName = fileNameHint ?? names.data?.items.find((item) => item.id === proposalId)?.file_name ?? "Suggested tables";

  if (proposal.isLoading) return <LoadingBlock label="Loading…" className="h-full" />;
  if (proposal.error || !proposal.data) {
    const missing = isApiError(proposal.error) && proposal.error.status === 404;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6">
        {missing ? (
          <EmptyState icon={<FileImage />} title="We couldn't find this" description="It may belong to another workspace, or it may have been removed." />
        ) : (
          <ErrorState error={proposal.error} title="Couldn't load this" onRetry={() => void proposal.refetch()} />
        )}
        <Button onClick={onBack}>Back to Diagram to tables</Button>
      </div>
    );
  }
  if (proposal.data.workspace_id !== workspace.id) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6">
        <EmptyState icon={<FileImage />} title="This belongs to another workspace" description="Switch to its workspace in the top bar to open it." />
        <Button onClick={onBack}>Back to Diagram to tables</Button>
      </div>
    );
  }
  return <ProposalWorkspace key={proposal.data.id} proposal={proposal.data} fileName={fileName} onBack={onBack} />;
}

export default function ImageToSqlPage() {
  useDocumentTitle("Diagram to tables");
  const { connectionId, connectionsLoading, connectionsError } = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const proposalId = params.get("proposal");
  const [fileNames, setFileNames] = useState<Record<string, string>>({});

  function open(id: string, fileName: string) {
    setFileNames((current) => ({ ...current, [id]: fileName }));
    setParams({ proposal: id });
  }

  if (proposalId) {
    return <ProposalRoute key={proposalId} proposalId={proposalId} fileNameHint={fileNames[proposalId] ?? null} onBack={() => setParams({})} />;
  }

  if (!connectionId) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        {connectionsLoading ? (
          <LoadingBlock label="Loading your databases…" />
        ) : connectionsError ? (
          <ErrorState error={connectionsError} title="Couldn't load your databases" />
        ) : (
          <div className="qf-card max-w-lg">
            <EmptyState
              icon={<Database />}
              title="Connect a database first"
              description="New tables are created in the separate Imported tables area of a connected database. Add or pick one to get started."
              action={
                <Button variant="primary" onClick={() => navigate("/connections")}>
                  Open Databases
                </Button>
              }
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Diagram to tables"
        description="Turn a picture of a database design into real tables. You check what we found, preview the SQL, and nothing is created until an admin approves it."
      />
      <Stepper current={0} className="mb-6" />
      <div className="space-y-5">
        <UploadPanel onAnalyzed={(result) => open(result.proposal.id, result.asset.file_name)} />
        <PreviousProposals onOpen={open} />
      </div>
    </Page>
  );
}
