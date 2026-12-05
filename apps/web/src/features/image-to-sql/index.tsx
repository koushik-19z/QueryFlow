// Image to SQL (F-010..F-012): upload an image, review and edit the proposed schema, preview the DDL,
// then approve (admin or owner, typed confirmation) to create the tables in the sandbox schema.
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Database, FileImage, RefreshCw } from "lucide-react";
import { Badge, Button, Card, cn, EmptyState, ErrorState, LoadingBlock, Page, PageHeader, Pagination, Select, SkeletonRows, Table, TBody, TD, TH, THead, TR } from "@/components";
import { isApiError } from "@/lib/api/client";
import { getProposal, listProposals } from "@/lib/api/endpoints";
import type { ReviewState } from "@/lib/api/types";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { useDocumentTitle } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { ReviewStateBadge, STATE_LABEL } from "./parts";
import { percent, SOURCE_TYPE_LABEL } from "./proposalModel";
import { ProposalWorkspace } from "./ProposalWorkspace";
import { UploadPanel } from "./UploadPanel";

const STATES: ReviewState[] = ["draft", "approved", "rejected"];
const PAGE_SIZE = 10;

function PreviousProposals({ onOpen }: { onOpen(id: string, fileName: string): void }) {
  const { workspace } = useWorkspace();
  const [state, setState] = useState<ReviewState | "">("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [state, workspace.id]);

  const proposals = useQuery({
    queryKey: ["proposals", workspace.id, "list", state, page, PAGE_SIZE],
    queryFn: () => listProposals({ workspace_id: workspace.id, review_state: state || undefined, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  return (
    <Card
      title="Previous proposals"
      description="Every analyzed image in this workspace, newest first."
      bodyClassName="p-0"
      actions={
        <div className="flex items-center gap-2">
          <Select aria-label="Filter by review state" wrapperClassName="w-52" value={state} onChange={(e) => setState(e.target.value as ReviewState | "")}>
            <option value="">All states</option>
            {STATES.map((value) => (
              <option key={value} value={value}>
                {STATE_LABEL[value]}
              </option>
            ))}
          </Select>
          <Button icon={<RefreshCw className={cn(proposals.isFetching && "animate-spin")} />} onClick={() => void proposals.refetch()} disabled={proposals.isFetching} aria-label="Refresh proposals">
            Refresh
          </Button>
        </div>
      }
    >
      {proposals.isLoading ? (
        <SkeletonRows rows={4} className="p-4" />
      ) : proposals.error ? (
        <ErrorState error={proposals.error} title="Could not load proposals" onRetry={() => void proposals.refetch()} />
      ) : !proposals.data || proposals.data.items.length === 0 ? (
        <EmptyState
          icon={<FileImage />}
          title={state ? `No ${STATE_LABEL[state].toLowerCase()} proposals` : "No proposals yet"}
          description={state ? "Try another review state." : "Analyze an image above and its proposal appears here."}
          action={
            state ? (
              <Button size="sm" onClick={() => setState("")}>
                Show all states
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className={cn("overflow-x-auto", proposals.isPlaceholderData && "opacity-60")}>
            <Table>
              <THead>
                <tr>
                  <TH>Image</TH>
                  <TH>State</TH>
                  <TH>Source</TH>
                  <TH className="text-right">Tables</TH>
                  <TH className="text-right">Relationships</TH>
                  <TH>Confidence</TH>
                  <TH>Uploaded by</TH>
                  <TH>When</TH>
                </tr>
              </THead>
              <TBody>
                {proposals.data.items.map((item) => (
                  <TR key={item.id} onActivate={() => onOpen(item.id, item.file_name)} aria-label={`Proposal from ${item.file_name}, ${STATE_LABEL[item.review_state]}. Open.`}>
                    <TD className="max-w-[16rem]">
                      <span className="block truncate font-medium" title={item.file_name}>
                        {item.file_name}
                      </span>
                    </TD>
                    <TD>
                      <ReviewStateBadge state={item.review_state} />
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted">{SOURCE_TYPE_LABEL[item.source_type] ?? item.source_type}</TD>
                    <TD className="text-right font-mono text-xs tabular-nums">{item.entity_count}</TD>
                    <TD className="text-right font-mono text-xs tabular-nums">{item.relationship_count}</TD>
                    <TD>
                      <Badge tone={item.confidence_summary.low_confidence_count > 0 ? "warning" : "success"}>
                        {percent(item.confidence_summary.overall)}
                        {item.confidence_summary.low_confidence_count > 0 ? ` · ${item.confidence_summary.low_confidence_count} low` : ""}
                      </Badge>
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted">{item.created_by?.display_name ?? item.created_by?.email ?? "-"}</TD>
                    <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(item.created_at)}>
                      {formatRelativeTime(item.created_at)}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
          <Pagination className="border-t border-line" page={proposals.data.page} pageSize={proposals.data.page_size} total={proposals.data.total} onPageChange={setPage} noun="proposals" disabled={proposals.isFetching} />
        </>
      )}
    </Card>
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
  const fileName = fileNameHint ?? names.data?.items.find((item) => item.id === proposalId)?.file_name ?? "Schema proposal";

  if (proposal.isLoading) return <LoadingBlock label="Loading proposal…" className="h-full" />;
  if (proposal.error || !proposal.data) {
    const missing = isApiError(proposal.error) && proposal.error.status === 404;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        {missing ? (
          <EmptyState icon={<FileImage />} title="Proposal not found" description="It may belong to another workspace or may have been removed." />
        ) : (
          <ErrorState error={proposal.error} title="Could not load this proposal" onRetry={() => void proposal.refetch()} />
        )}
        <Button onClick={onBack}>Back to Image to SQL</Button>
      </div>
    );
  }
  if (proposal.data.workspace_id !== workspace.id) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <EmptyState icon={<FileImage />} title="This proposal belongs to another workspace" description="Switch to its workspace in the top bar to open it." />
        <Button onClick={onBack}>Back to Image to SQL</Button>
      </div>
    );
  }
  return <ProposalWorkspace key={proposal.data.id} proposal={proposal.data} fileName={fileName} onBack={onBack} />;
}

export default function ImageToSqlPage() {
  useDocumentTitle("Image to SQL");
  const { connectionId, connectionsLoading, connectionsError } = useWorkspace();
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
      <div className="flex h-full items-center justify-center">
        {connectionsLoading ? (
          <LoadingBlock label="Loading connections…" />
        ) : connectionsError ? (
          <ErrorState error={connectionsError} title="Could not load connections" />
        ) : (
          <EmptyState
            icon={<Database />}
            title="No connection selected"
            description="Image to SQL proposes tables for the sandbox schema of a connected database."
            action={
              <Link to="/connections" className="qf-link text-sm">
                Open Connections
              </Link>
            }
          />
        )}
      </div>
    );
  }

  return (
    <Page wide>
      <PageHeader
        title="Image to SQL"
        description="Turn an ER diagram, table screenshot or handwritten sketch into reviewed CREATE TABLE statements. You edit the proposal, preview the DDL, and an admin approves before anything is created, always in the sandbox schema."
      />
      <ol className="mb-4 grid gap-2 text-xs text-muted sm:grid-cols-4" aria-label="How it works">
        {["Upload an image", "Review and correct the proposal", "Preview the DDL", "Approve to create tables in sandbox"].map((step, index) => (
          <li key={step} className="flex items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-2">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-2xs font-semibold text-accent" aria-hidden="true">
              {index + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
      <div className="space-y-4">
        <UploadPanel onAnalyzed={(result) => open(result.proposal.id, result.asset.file_name)} />
        <PreviousProposals onOpen={open} />
      </div>
    </Page>
  );
}
