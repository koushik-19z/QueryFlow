import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, FileImage, KeyRound, Link2, RefreshCw, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Badge,
  Button,
  Card,
  cn,
  CodeBlock,
  Drawer,
  EmptyState,
  ErrorState,
  Pagination,
  PolicyChecks,
  Select,
  SkeletonRows,
  StatusBadge,
  Table,
  TBody,
  TD,
  TH,
  RiskBadge,
  THead,
  TR,
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { approveProposal, getProposal, listProposals, previewProposalDdl, rejectProposal } from "@/lib/api/endpoints";
import type { DdlPreview, Proposal, ProposalApproveResponse, ReviewState } from "@/lib/api/types";
import { formatDateTime, formatDuration, formatRelativeTime, humanize } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

const STATES: ReviewState[] = ["draft", "approved", "rejected"];
const STATE_LABEL: Record<ReviewState, string> = { draft: "Awaiting approval", approved: "Approved", rejected: "Rejected" };
const PAGE_SIZE = 25;

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="mt-5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

function ProposalBody({ proposal }: { proposal: Proposal }) {
  const { can, workspace } = useWorkspace();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [reviewOpen, setReviewOpen] = useState(false);

  const draft = proposal.review_state === "draft";
  const ddl = proposal.ddl;
  const body = proposal.proposal;
  const threshold = proposal.confidence_summary.threshold;

  function store(updated: Proposal) {
    queryClient.setQueryData(["proposals", "detail", proposal.id], updated);
  }
  function refreshLists() {
    void queryClient.invalidateQueries({ queryKey: ["proposals", workspace.id] });
    void queryClient.invalidateQueries({ queryKey: ["history"] });
    void queryClient.invalidateQueries({ queryKey: ["audit-events"] });
  }

  const preview = useMutation<DdlPreview, ApiError>({
    mutationFn: () => previewProposalDdl(proposal.id),
    onSuccess: (result) => store({ ...proposal, ddl: result }),
    onError: (error) => toast.error(error),
  });

  const approve = useMutation<ProposalApproveResponse, ApiError, { reason: string; confirmationText: string }>({
    mutationFn: ({ reason, confirmationText }) =>
      approveProposal(proposal.id, { confirmation_text: confirmationText, ddl_hash: ddl?.ddl_hash ?? "", reason: reason || undefined }),
    onSuccess: (response) => {
      store(response.proposal);
      refreshLists();
      // New sandbox tables: every schema snapshot and connection summary is now stale.
      void queryClient.invalidateQueries({ queryKey: ["schema"] });
      void queryClient.invalidateQueries({ queryKey: ["connections"] });
      setReviewOpen(false);
      if (response.execution.status === "succeeded") toast.success(`Created ${response.execution.created_tables.length} table(s) in sandbox.`);
      else toast.error(response.execution.error?.message ?? "DDL execution failed.");
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ["proposals", "detail", proposal.id] });
    },
  });

  const reject = useMutation<Proposal, ApiError, { reason: string }>({
    mutationFn: ({ reason }) => rejectProposal(proposal.id, reason),
    onSuccess: (updated) => {
      store(updated);
      refreshLists();
      setReviewOpen(false);
      toast.success("Proposal rejected. Nothing was created.");
    },
  });

  const execution = proposal.execution;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={proposal.review_state === "draft" ? "warning" : proposal.review_state === "approved" ? "success" : "danger"}>{STATE_LABEL[proposal.review_state]}</Badge>
        <Badge tone="info">{humanize(proposal.source_type)}</Badge>
        <Badge>Target schema: {proposal.target_schema}</Badge>
        <Badge tone={proposal.confidence_summary.low_confidence_count > 0 ? "warning" : "success"}>
          Confidence {percent(proposal.confidence_summary.overall)}
          {proposal.confidence_summary.low_confidence_count > 0 ? ` · ${proposal.confidence_summary.low_confidence_count} low` : ""}
        </Badge>
      </div>

      {execution && (
        <div
          role={execution.status === "failed" ? "alert" : "status"}
          className={cn("mt-4 flex items-start gap-2 rounded-md border px-3 py-2.5 text-sm", execution.status === "succeeded" ? "border-success/30 bg-success-soft" : "border-danger/30 bg-danger-soft")}
        >
          {execution.status === "succeeded" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />}
          <div className="min-w-0 text-fg">
            {execution.status === "succeeded" ? (
              <p>
                Created <span className="font-mono text-xs">{execution.created_tables.join(", ") || "no tables"}</span> ({execution.statements_executed} statements
                {execution.duration_ms !== null ? `, ${formatDuration(execution.duration_ms)}` : ""}). Schema is now version {execution.schema_version ?? "?"}.
              </p>
            ) : (
              <>
                <p className="font-medium">The last DDL execution failed.</p>
                {execution.error && <p className="mt-0.5 break-words">{execution.error.message}</p>}
                <p className="mt-1 text-xs text-muted">
                  {execution.rolled_back === true ? "Everything was rolled back; no tables were created." : "Rollback was not confirmed. Check the sandbox schema before retrying."}
                </p>
              </>
            )}
            {execution.run_id && (
              <Link to={`/history/${execution.run_id}`} className="qf-link mt-1 inline-flex items-center gap-1 text-xs">
                Open run <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>
      )}

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted">Uploaded by</dt>
          <dd className="mt-0.5">{proposal.created_by ? proposal.created_by.display_name : "-"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Created</dt>
          <dd className="mt-0.5">{formatDateTime(proposal.created_at)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Last edited</dt>
          <dd className="mt-0.5">{formatDateTime(proposal.updated_at)}</dd>
        </div>
        {proposal.decided_by && (
          <div>
            <dt className="text-xs text-muted">Decided by</dt>
            <dd className="mt-0.5">
              {proposal.decided_by.display_name} · {formatDateTime(proposal.decided_at)}
            </dd>
          </div>
        )}
      </dl>
      {proposal.decision_reason && <p className="mt-3 whitespace-pre-wrap break-words rounded-md border border-line bg-sunken px-3 py-2 text-sm">{proposal.decision_reason}</p>}

      {body.warnings.length > 0 && (
        <ul className="mt-4 space-y-1">
          {body.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-fg">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              {warning}
            </li>
          ))}
        </ul>
      )}

      <Section
        title={`Proposed tables (${body.entities.length})`}
        actions={
          <Link to={`/image-to-sql?proposal=${encodeURIComponent(proposal.id)}`} className="qf-link inline-flex items-center gap-1 text-xs">
            Open in Image to SQL to edit <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        }
      >
        {body.entities.length === 0 ? (
          <p className="text-sm text-muted">The analysis found no tables in this image{body.task_text ? "; it contains a written task instead." : "."}</p>
        ) : (
          <div className="space-y-3">
            {body.entities.map((entity) => (
              <div key={entity.name} className="overflow-hidden rounded-md border border-line">
                <div className="flex items-center justify-between gap-2 border-b border-line bg-sunken/60 px-3 py-1.5">
                  <span className="font-mono text-sm font-semibold">
                    {proposal.target_schema}.{entity.name}
                  </span>
                  <Badge tone={entity.confidence < threshold ? "warning" : "neutral"}>{percent(entity.confidence)}</Badge>
                </div>
                <ul className="divide-y divide-line">
                  {entity.attributes.map((attribute) => (
                    <li key={attribute.name} className={cn("flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5 text-xs", attribute.confidence < threshold && "bg-warning-soft/60")}>
                      <span className="inline-flex w-4 justify-center">
                        {attribute.key === "primary" ? (
                          <KeyRound className="h-3.5 w-3.5 text-warning" aria-label="Primary key" />
                        ) : attribute.key === "foreign" ? (
                          <Link2 className="h-3.5 w-3.5 text-info" aria-label="Foreign key" />
                        ) : null}
                      </span>
                      <span className="font-mono font-medium text-fg">{attribute.name}</span>
                      <span className="font-mono text-muted">{attribute.type_hint}</span>
                      {!attribute.nullable && <span className="text-subtle">NOT NULL</span>}
                      {attribute.key === "unique" && <span className="text-subtle">UNIQUE</span>}
                      {attribute.references && (
                        <span className="text-muted">
                          → {attribute.references.entity}.{attribute.references.attribute}
                        </span>
                      )}
                      <span className={cn("ml-auto", attribute.confidence < threshold ? "font-medium text-warning" : "text-subtle")}>
                        {percent(attribute.confidence)}
                        {attribute.confidence < threshold && " low"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="DDL preview"
        actions={
          draft ? (
            <Button size="sm" icon={<RefreshCw />} loading={preview.isPending} onClick={() => preview.mutate()}>
              {ddl ? "Regenerate preview" : "Generate preview"}
            </Button>
          ) : undefined
        }
      >
        {ddl ? (
          <div className="space-y-3">
            <p className="text-sm text-fg">{ddl.summary}</p>
            {draft && (
              <div className="flex flex-wrap items-start gap-2 text-xs text-muted">
                <RiskBadge risk={ddl.risk} />
                <span className="min-w-0 flex-1">{ddl.risk_reasons.join(" ")} DDL always needs a typed confirmation.</span>
              </div>
            )}
            <CodeBlock code={ddl.ddl_sql} language="sql" maxHeight={300} wrap={false} />
            {ddl.conflicts.length > 0 && (
              <ul role="alert" className="space-y-1 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm">
                {ddl.conflicts.map((conflict) => (
                  <li key={conflict.table}>
                    <span className="font-mono text-xs font-semibold">{conflict.table}</span>: {conflict.reason}
                  </li>
                ))}
              </ul>
            )}
            {ddl.warnings.length > 0 && (
              <ul className="space-y-1">
                {ddl.warnings.map((warning, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs text-muted">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                    {warning}
                  </li>
                ))}
              </ul>
            )}
            <PolicyChecks policy={ddl.validation} compact />
            <p className="text-2xs text-subtle">
              Generated {formatDateTime(ddl.generated_at)}.{" "}
              {draft
                ? execution?.status === "failed"
                  ? "The last execution attempt failed; see the result above."
                  : "Nothing has been executed."
                : proposal.review_state === "approved"
                  ? `These statements were executed${proposal.decided_at ? ` on ${formatDateTime(proposal.decided_at)}` : ""}.`
                  : "The proposal was rejected; these statements were never executed."}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted">
            {draft
              ? "No DDL preview yet. Generate one to see exactly which statements would run. Previewing executes nothing."
              : "No DDL preview is stored for this proposal."}
          </p>
        )}
      </Section>

      {draft && (
        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          {can.approve ? (
            <>
              <Button
                variant="primary"
                disabled={!ddl || !ddl.executable}
                onClick={() => {
                  approve.reset();
                  reject.reset();
                  setReviewOpen(true);
                }}
              >
                Review and decide
              </Button>
              {!ddl && <span className="text-xs text-muted">Generate the DDL preview first.</span>}
              {ddl && !ddl.executable && <span className="text-xs text-danger">This DDL cannot be executed (see conflicts and validation above). Edit the proposal first.</span>}
            </>
          ) : (
            <p className="text-sm text-muted">Waiting for an admin or owner. Tables are only created in the sandbox schema after approval.</p>
          )}
        </div>
      )}

      {ddl && (
        <ApprovalModal
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          title="Approve DDL"
          sql={ddl.ddl_sql}
          targetObjects={ddl.tables}
          risk={ddl.risk}
          riskReasons={[ddl.summary, ...ddl.risk_reasons, "DDL always requires typed confirmation, whatever the risk level."]}
          confirmationPhrase={ddl.confirmation_phrase}
          confirmLabel="Approve and create tables"
          confirmTone="danger"
          busy={approve.isPending || reject.isPending}
          error={approve.error ?? reject.error}
          onConfirm={(input) => approve.mutate(input)}
          onReject={(input) => reject.mutate(input)}
        />
      )}
    </>
  );
}

function ProposalDrawer({ proposalId, onClose }: { proposalId: string | null; onClose(): void }) {
  const proposal = useQuery({
    queryKey: ["proposals", "detail", proposalId],
    queryFn: () => getProposal(proposalId as string),
    enabled: !!proposalId,
    staleTime: 0,
  });
  return (
    <Drawer open={!!proposalId} onClose={onClose} title="Schema proposal" description="Proposed from an uploaded image. Tables are created only in the sandbox schema, only after approval.">
      {proposal.isLoading ? (
        <SkeletonRows rows={8} />
      ) : proposal.error ? (
        <ErrorState error={proposal.error} title="Could not load this proposal" onRetry={() => void proposal.refetch()} />
      ) : proposal.data ? (
        <ProposalBody proposal={proposal.data} />
      ) : null}
    </Drawer>
  );
}

export function ProposalApprovals() {
  const { workspace } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("proposal");
  const [state, setState] = useState<ReviewState | "">("draft");
  const [page, setPage] = useState(1);

  useEffect(() => setPage(1), [state, workspace.id]);

  const proposals = useQuery({
    queryKey: ["proposals", workspace.id, "list", state, page],
    queryFn: () => listProposals({ workspace_id: workspace.id, review_state: state || undefined, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  function select(id: string | null) {
    setParams(id ? { tab: "proposals", proposal: id } : { tab: "proposals" }, { replace: !id });
  }

  return (
    <>
      <Card bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-3">
          <Select aria-label="Filter by review state" wrapperClassName="w-48" value={state} onChange={(e) => setState(e.target.value as ReviewState | "")}>
            <option value="">All states</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {STATE_LABEL[s]}
              </option>
            ))}
          </Select>
          <p className="mr-auto text-xs text-muted">Table proposals from Image to SQL. Approving creates the tables in the sandbox schema.</p>
          <Button icon={<RefreshCw className={cn(proposals.isFetching && "animate-spin")} />} onClick={() => void proposals.refetch()} disabled={proposals.isFetching} aria-label="Refresh proposals">
            Refresh
          </Button>
        </div>

        {proposals.isLoading ? (
          <SkeletonRows rows={6} className="p-4" />
        ) : proposals.error ? (
          <ErrorState error={proposals.error} title="Could not load schema proposals" onRetry={() => void proposals.refetch()} />
        ) : !proposals.data || proposals.data.items.length === 0 ? (
          <EmptyState
            icon={<FileImage />}
            title={state === "draft" ? "No schema proposals are waiting" : "No schema proposals"}
            description="Upload an ER diagram or table screenshot in Image to SQL; the proposed tables appear here for approval."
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
            <div className={cn(proposals.isPlaceholderData && "opacity-60")}>
              <Table>
                <THead>
                  <tr>
                    <TH>State</TH>
                    <TH>Image</TH>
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
                    <TR key={item.id} selected={item.id === selectedId} onActivate={() => select(item.id)} aria-label={`Proposal from ${item.file_name}, ${STATE_LABEL[item.review_state]}. Open details.`}>
                      <TD>{item.review_state === "draft" ? <Badge tone="warning">{STATE_LABEL.draft}</Badge> : <StatusBadge status={item.review_state} />}</TD>
                      <TD className="max-w-[16rem]">
                        <span className="block truncate font-medium" title={item.file_name}>
                          {item.file_name}
                        </span>
                      </TD>
                      <TD className="whitespace-nowrap text-xs text-muted">{humanize(item.source_type)}</TD>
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

      <ProposalDrawer proposalId={selectedId} onClose={() => select(null)} />
    </>
  );
}
