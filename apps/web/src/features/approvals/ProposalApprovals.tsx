import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, Eye, ImageUp, KeyRound, Link2, RefreshCw, XCircle } from "lucide-react";
import {
  ApprovalModal,
  Avatar,
  Badge,
  Button,
  cn,
  CodeBlock,
  Drawer,
  EmptyState,
  ErrorState,
  IconButton,
  Pagination,
  plainLanguage,
  PolicyChecks,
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
  useToast,
} from "@/components";
import type { ApiError } from "@/lib/api/client";
import { approveProposal, getProposal, listProposals, previewProposalDdl, rejectProposal } from "@/lib/api/endpoints";
import type { DdlPreview, Proposal, ProposalApproveResponse, ReviewState } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { formatDateTime, formatDuration, formatRelativeTime, pluralize } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { REVIEW_STATE_LABEL, REVIEW_STATE_TONE, RiskPill, SOURCE_LABELS, sureness, SurenessPill } from "./labels";

type StateFilter = ReviewState | "all";
const FILTERS: { value: StateFilter; label: string }[] = [
  { value: "draft", label: "Waiting" },
  { value: "approved", label: "Created" },
  { value: "rejected", label: "Rejected" },
  { value: "all", label: "All" },
];
const PAGE_SIZE = 25;

function Section({ title, hint, children, actions }: { title: string; hint?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-fg">{title}</h3>
          {hint && <p className="text-xs text-muted">{hint}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function SureWord({ value, threshold }: { value: number; threshold: number }) {
  const { word, tone } = sureness(value, threshold);
  return (
    <Badge tone={tone} title={`How sure we are that we read this table correctly: ${word}`}>
      {word === "Low" ? "Please check" : word === "Medium" ? "Fairly sure" : "Sure"}
    </Badge>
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
      if (response.execution.status === "succeeded") toast.success(`Created ${pluralize(response.execution.created_tables.length, "table")}.`);
      else toast.error(plainLanguage(response.execution.error?.message ?? "The tables couldn't be created."));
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
      toast.success("Rejected. No tables were created.");
    },
  });

  const execution = proposal.execution;

  return (
    <>
      <div className="flex items-start gap-3 rounded-2xl bg-surface px-4 py-3.5 shadow-soft ring-1 ring-line/70">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
          <ImageUp className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold text-fg">
            {body.entities.length === 0 ? "No tables found in this picture" : `Create ${pluralize(body.entities.length, "new table")}`}
          </p>
          <p className="text-xs text-muted">
            From a {SOURCE_LABELS[proposal.source_type].toLowerCase()} uploaded by {proposal.created_by?.display_name ?? "someone"} · {formatDateTime(proposal.created_at)}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusPill tone={REVIEW_STATE_TONE[proposal.review_state]}>{REVIEW_STATE_LABEL[proposal.review_state]}</StatusPill>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted">
              How sure we are: <SurenessPill summary={proposal.confidence_summary} />
            </span>
          </div>
        </div>
      </div>

      {execution && (
        <div
          role={execution.status === "failed" ? "alert" : "status"}
          className={cn("mt-4 flex items-start gap-2 rounded-xl px-4 py-3 text-sm ring-1", execution.status === "succeeded" ? "bg-success-soft ring-success/20" : "bg-danger-soft ring-danger/20")}
        >
          {execution.status === "succeeded" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />}
          <div className="min-w-0 text-fg">
            {execution.status === "succeeded" ? (
              <p>
                Created <span className="font-mono text-xs">{execution.created_tables.join(", ") || "no tables"}</span>
                {execution.duration_ms !== null ? ` in ${formatDuration(execution.duration_ms)}` : ""}. You'll find them in Tables, under "Imported tables".
              </p>
            ) : (
              <>
                <p className="font-medium">The tables couldn't be created last time.</p>
                {execution.error && <p className="mt-0.5 break-words">{plainLanguage(execution.error.message)}</p>}
                <p className="mt-1 text-xs text-muted">
                  {execution.rolled_back === true ? "Everything was undone; no tables were created." : "We couldn't confirm that everything was undone. Check Tables before trying again."}
                </p>
              </>
            )}
            {execution.run_id && (
              <Link to={`/history/${execution.run_id}`} className="qf-link mt-1 inline-flex items-center gap-1 text-xs">
                See it in History <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>
      )}

      {draft && !can.approve && (
        <div role="note" className="mt-4 flex items-start gap-3 rounded-xl bg-info-soft px-4 py-3 text-sm ring-1 ring-info/20">
          <Eye className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
          <p className="text-fg">
            <span className="font-medium">You can look, but not decide.</span> An admin or owner approves new tables. They're only created after that, and only in the separate area for
            imported tables.
          </p>
        </div>
      )}

      {proposal.decided_by && (
        <p className="mt-4 text-xs text-muted">
          Decided by {proposal.decided_by.display_name} · {formatDateTime(proposal.decided_at)}
        </p>
      )}
      {proposal.decision_reason && <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-sunken/70 px-4 py-3 text-sm">{proposal.decision_reason}</p>}

      {body.warnings.length > 0 && (
        <ul className="mt-4 space-y-1 rounded-xl bg-warning-soft px-4 py-3 ring-1 ring-warning/25" aria-label="Things to check">
          {body.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-fg">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              {plainLanguage(warning)}
            </li>
          ))}
        </ul>
      )}

      <Section
        title={`Tables we found (${body.entities.length})`}
        hint="Fields marked “Please check” were hard to read. Fix them in Diagram to tables if they look wrong."
        actions={
          <Link to={`/image-to-sql?proposal=${encodeURIComponent(proposal.id)}`} className="qf-link inline-flex items-center gap-1 text-xs font-medium">
            Edit in Diagram to tables <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        }
      >
        {body.entities.length === 0 ? (
          <p className="rounded-xl bg-sunken/70 px-4 py-3 text-sm text-muted">We found no tables in this picture{body.task_text ? "; it looks like a written task instead." : "."}</p>
        ) : (
          <div className="space-y-3">
            {body.entities.map((entity) => (
              <div key={entity.name} className="overflow-hidden rounded-2xl ring-1 ring-line/70">
                <div className="flex items-center justify-between gap-2 bg-sunken/70 px-4 py-2">
                  <span className="font-mono text-sm font-semibold">{entity.name}</span>
                  <SureWord value={entity.confidence} threshold={threshold} />
                </div>
                <ul className="divide-y divide-line/70">
                  {entity.attributes.map((attribute) => {
                    const low = attribute.confidence < threshold;
                    return (
                      <li key={attribute.name} className={cn("flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2 text-xs", low && "bg-warning-soft/60")}>
                        <span className="inline-flex w-4 justify-center">
                          {attribute.key === "primary" ? (
                            <KeyRound className="h-3.5 w-3.5 text-accent" aria-label="Row ID" />
                          ) : attribute.key === "foreign" ? (
                            <Link2 className="h-3.5 w-3.5 text-muted" aria-label="Link to another table" />
                          ) : null}
                        </span>
                        <span className="font-mono font-semibold text-fg">{attribute.name}</span>
                        <span className="font-mono text-muted">{attribute.type_hint}</span>
                        {!attribute.nullable && <span className="text-muted">required</span>}
                        {attribute.key === "unique" && <span className="text-muted">unique</span>}
                        {attribute.references && (
                          <span className="text-muted">
                            → {attribute.references.entity}.{attribute.references.attribute}
                          </span>
                        )}
                        {low && <span className="ml-auto font-medium text-warning">Please check</span>}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="The SQL that creates the tables"
        hint="For people who know SQL. Preparing it doesn't create anything."
        actions={
          draft ? (
            <Button size="sm" icon={<RefreshCw />} loading={preview.isPending} onClick={() => preview.mutate()}>
              {ddl ? "Prepare again" : "Prepare the SQL"}
            </Button>
          ) : undefined
        }
      >
        {ddl ? (
          <div className="space-y-3">
            <p className="text-sm text-fg">{plainLanguage(ddl.summary)}</p>
            {draft && (
              <div className="flex flex-wrap items-start gap-2 text-xs text-muted">
                <RiskPill risk={ddl.risk} />
                <span className="min-w-0 flex-1">{ddl.risk_reasons.map(plainLanguage).join(" ")} Creating tables always needs a typed confirmation.</span>
              </div>
            )}
            <CodeBlock code={ddl.ddl_sql} language="sql" maxHeight={300} wrap={false} />
            {ddl.conflicts.length > 0 && (
              <ul role="alert" className="space-y-1 rounded-xl bg-danger-soft px-4 py-3 text-sm ring-1 ring-danger/20">
                {ddl.conflicts.map((conflict) => (
                  <li key={conflict.table}>
                    <span className="font-mono text-xs font-semibold">{conflict.table}</span>: {plainLanguage(conflict.reason)}
                  </li>
                ))}
              </ul>
            )}
            {ddl.warnings.length > 0 && (
              <ul className="space-y-1">
                {ddl.warnings.map((warning, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs text-muted">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                    {plainLanguage(warning)}
                  </li>
                ))}
              </ul>
            )}
            <details className="rounded-xl bg-sunken/70 px-4 py-2.5">
              <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">Safety checks we ran</summary>
              <div className="mt-2">
                <PolicyChecks policy={ddl.validation} compact />
              </div>
            </details>
            <p className="text-2xs text-muted">
              Prepared {formatDateTime(ddl.generated_at)}.{" "}
              {draft
                ? execution?.status === "failed"
                  ? "The last attempt failed; see above."
                  : "Nothing has been created yet."
                : proposal.review_state === "approved"
                  ? `These tables were created${proposal.decided_at ? ` on ${formatDateTime(proposal.decided_at)}` : ""}.`
                  : "This was rejected, so nothing was created."}
            </p>
          </div>
        ) : (
          <p className="rounded-xl bg-sunken/70 px-4 py-3 text-sm text-muted">
            {draft ? "Not prepared yet. Prepare it to see exactly what would be created. This doesn't create anything." : "No SQL was saved for this one."}
          </p>
        )}
      </Section>

      {draft && can.approve && (
        <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-line/70 pt-4">
          {!ddl && <span className="mr-auto text-xs text-muted">Prepare the SQL first, so you can see what will be created.</span>}
          {ddl && !ddl.executable && <span className="mr-auto text-xs text-danger">These tables can't be created as they are (see the problems above). Edit them in Diagram to tables first.</span>}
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
        </div>
      )}

      {ddl && (
        <ApprovalModal
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          title={`Create ${pluralize(ddl.tables.length, "new table")}`}
          sql={ddl.ddl_sql}
          targetObjects={ddl.tables}
          risk={ddl.risk}
          riskReasons={[plainLanguage(ddl.summary), ...ddl.risk_reasons.map(plainLanguage), "Creating tables always needs a typed confirmation, whatever the risk level."]}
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
    <Drawer open={!!proposalId} onClose={onClose} title="New tables from a diagram" description="Tables are only created after an admin approves, and only in the separate area for imported tables.">
      {proposal.isLoading ? (
        <SkeletonRows rows={8} />
      ) : proposal.error ? (
        <ErrorState error={proposal.error} title="Couldn't load this request" onRetry={() => void proposal.refetch()} />
      ) : proposal.data ? (
        <ProposalBody proposal={proposal.data} />
      ) : null}
    </Drawer>
  );
}

export function ProposalApprovals() {
  const { workspace, can } = useWorkspace();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("proposal");
  const [state, setState] = useState<StateFilter>("draft");
  const [page, setPage] = useState(1);

  useEffect(() => setPage(1), [state, workspace.id]);

  const apiState = state === "all" ? "" : state;
  const proposals = useQuery({
    queryKey: ["proposals", workspace.id, "list", apiState, page],
    queryFn: () => listProposals({ workspace_id: workspace.id, review_state: apiState || undefined, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  function select(id: string | null) {
    setParams(id ? { tab: "proposals", proposal: id } : { tab: "proposals" }, { replace: !id });
  }

  return (
    <>
      <SectionCard
        title="New tables from diagrams"
        subtitle="Tables found in pictures uploaded to Diagram to tables. Approving creates them."
        bodyClassName="px-0 pb-1 pt-3"
        actions={
          <>
            <SegmentedControl<StateFilter> label="Show requests that are" size="sm" value={state} onChange={setState} options={FILTERS} />
            <IconButton label="Refresh the list" variant="circle" size="sm" onClick={() => void proposals.refetch()} disabled={proposals.isFetching}>
              <RefreshCw className={cn(proposals.isFetching && "animate-spin")} />
            </IconButton>
          </>
        }
      >
        {proposals.isLoading ? (
          <SkeletonRows rows={6} className="px-5 py-2" />
        ) : proposals.error ? (
          <ErrorState error={proposals.error} title="Couldn't load these requests" onRetry={() => void proposals.refetch()} />
        ) : !proposals.data || proposals.data.items.length === 0 ? (
          <EmptyState
            icon={<ImageUp />}
            title={state === "draft" ? "Nothing is waiting" : "Nothing here yet"}
            description="Upload a picture of a table design in Diagram to tables. The tables we find show up here for approval."
            action={
              <>
                {state !== "all" && <Button onClick={() => setState("all")}>Show all</Button>}
                {can.edit && (
                  <Button variant="primary" icon={<ImageUp />} onClick={() => navigate("/image-to-sql")}>
                    Open Diagram to tables
                  </Button>
                )}
              </>
            }
          />
        ) : (
          <>
            <div className={cn(proposals.isPlaceholderData && "opacity-60")}>
              <Table aria-label="New tables from diagrams">
                <THead>
                  <tr>
                    <TH>Uploaded by</TH>
                    <TH>What</TH>
                    <TH>Status</TH>
                    <TH className="hidden xl:table-cell">Date</TH>
                    <TH>How sure we are</TH>
                    <TH className="w-10">
                      <span className="sr-only">Open</span>
                    </TH>
                  </tr>
                </THead>
                <TBody>
                  {proposals.data.items.map((item) => {
                    const who = item.created_by?.display_name || item.created_by?.email || "Someone";
                    const isMe = !!user && item.created_by?.id === user.id;
                    return (
                      <TR key={item.id} selected={item.id === selectedId} onActivate={() => select(item.id)} aria-label={`Tables from ${item.file_name}, ${REVIEW_STATE_LABEL[item.review_state]}. Open details.`}>
                        <TD className="whitespace-nowrap">
                          <span className="flex items-center gap-2.5">
                            <Avatar name={who} size="sm" accent={isMe} />
                            <span className="block max-w-[8rem] truncate text-sm font-medium text-fg xl:max-w-[12rem]">{isMe ? `${who} (you)` : who}</span>
                          </span>
                        </TD>
                        <TD className="min-w-[13rem] max-w-[26rem]">
                          <span className="block truncate text-sm font-medium text-fg">
                            {pluralize(item.entity_count, "table")}
                            {item.relationship_count > 0 ? `, ${pluralize(item.relationship_count, "link")}` : ""}
                          </span>
                          <span className="block truncate text-xs text-muted" title={item.file_name}>
                            {SOURCE_LABELS[item.source_type]} · {item.file_name}
                          </span>
                        </TD>
                        <TD>
                          <StatusPill tone={REVIEW_STATE_TONE[item.review_state]}>{REVIEW_STATE_LABEL[item.review_state]}</StatusPill>
                        </TD>
                        <TD className="hidden whitespace-nowrap text-xs text-muted xl:table-cell" title={formatDateTime(item.created_at)}>
                          {formatRelativeTime(item.created_at)}
                        </TD>
                        <TD>
                          <SurenessPill summary={item.confidence_summary} />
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
            <Pagination className="border-t border-line/70" page={proposals.data.page} pageSize={proposals.data.page_size} total={proposals.data.total} onPageChange={setPage} noun="requests" disabled={proposals.isFetching} />
          </>
        )}
      </SectionCard>

      <ProposalDrawer proposalId={selectedId} onClose={() => select(null)} />
    </>
  );
}
