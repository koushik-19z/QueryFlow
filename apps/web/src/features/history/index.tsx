import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Blocks, FileUp, History as HistoryIcon, ImageUp, MessageSquareText, PlayCircle, RefreshCw, Search, Table2, TerminalSquare, X } from "lucide-react";
import {
  Avatar,
  Button,
  cn,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  Page,
  PageHeader,
  Pagination,
  SectionCard,
  SegmentedControl,
  SkeletonRows,
  StatusPill,
  Table,
  TabPanel,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  Tooltip,
  TR,
} from "@/components";
import { listHistory } from "@/lib/api/endpoints";
import type { RunSource, RunStatus, RunType } from "@/lib/api/types";
import { formatDateTime, formatDuration, formatNumber, formatRelativeTime, truncateText } from "@/lib/format";
import { useDebouncedValue, useDocumentTitle } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { AuditTab } from "./AuditTab";
import { FilterPill } from "./FilterPill";
import { RUN_TYPE_NAMES, SOURCE_NAMES } from "./labels";
import { RunDetailDrawer } from "./RunDetailDrawer";

const STATUS_OPTIONS: { value: RunStatus; label: string }[] = [
  { value: "succeeded", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "denied", label: "Blocked" },
  { value: "timeout", label: "Timed out" },
  { value: "rolled_back", label: "Rolled back" },
  { value: "unknown", label: "Unknown" },
];
const RUN_TYPES: RunType[] = ["select", "explain", "mutation", "ddl", "import"];
const SOURCES: RunSource[] = ["ask", "studio", "builder", "data_browser", "saved_query", "history_replay", "image", "import"];
const PAGE_SIZE = 25;

const SOURCE_ICONS: Record<RunSource, ReactNode> = {
  studio: <TerminalSquare />,
  ask: <MessageSquareText />,
  builder: <Blocks />,
  history_replay: <HistoryIcon />,
  saved_query: <PlayCircle />,
  image: <ImageUp />,
  data_browser: <Table2 />,
  import: <FileUp />,
};

function RunsTab() {
  const { workspace, can, connection } = useWorkspace();
  const navigate = useNavigate();
  const { runId } = useParams();
  const [searchParams] = useSearchParams();

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<RunStatus | "">("");
  const [runType, setRunType] = useState<RunType | "">("");
  const [source, setSource] = useState<RunSource | "">("");
  const [actor, setActor] = useState<"me" | "all">("me");
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);

  // Any filter change returns to the first page; switching workspace resets everything.
  useEffect(() => setPage(1), [debouncedSearch, status, runType, source, actor]);
  useEffect(() => {
    setActor("me");
    setPage(1);
  }, [workspace.id]);

  const effectiveActor = can.admin ? actor : "me";
  const params = {
    workspace_id: workspace.id,
    status: status || undefined,
    run_type: runType || undefined,
    source: source || undefined,
    search: debouncedSearch || undefined,
    actor: effectiveActor,
    page,
    page_size: PAGE_SIZE,
  };
  const runs = useQuery({
    queryKey: ["history", workspace.id, "list", params],
    queryFn: () => listHistory(params),
    placeholderData: keepPreviousData,
  });

  const hasFilters = !!(debouncedSearch || status || runType || source);
  const suffix = searchParams.toString() ? `?${searchParams.toString()}` : "";
  const showPerson = effectiveActor === "all";

  function clearFilters() {
    setSearch("");
    setStatus("");
    setRunType("");
    setSource("");
  }

  return (
    <>
      <SectionCard
        title={showPerson ? "Everyone's queries" : "Your queries"}
        subtitle="Select a row to see the full query, its safety check and what happened."
        bodyClassName="!px-0 !pb-1 !pt-4"
        actions={
          <>
            {can.admin && (
              <SegmentedControl<"me" | "all">
                label="Whose queries"
                size="sm"
                value={actor}
                onChange={setActor}
                options={[
                  { value: "me", label: "Mine" },
                  { value: "all", label: "Everyone" },
                ]}
              />
            )}
            <Tooltip content="Refresh">
              <IconButton label="Refresh the list" variant="circle" size="sm" onClick={() => void runs.refetch()} disabled={runs.isFetching}>
                <RefreshCw className={cn(runs.isFetching && "animate-spin")} />
              </IconButton>
            </Tooltip>
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-2 px-5 pb-4">
          <div className="relative min-w-[13rem] flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
            <Input
              type="search"
              aria-label="Search by query text, question or table name"
              placeholder="Search queries or tables"
              className="rounded-full pl-10"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <FilterPill<RunStatus> name="Status" anyLabel="Any" value={status} onChange={setStatus} options={STATUS_OPTIONS} />
          <FilterPill<RunType> name="Kind" anyLabel="Any" value={runType} onChange={setRunType} options={RUN_TYPES.map((t) => ({ value: t, label: RUN_TYPE_NAMES[t] }))} />
          <FilterPill<RunSource> name="From" anyLabel="Anywhere" value={source} onChange={setSource} options={SOURCES.map((s) => ({ value: s, label: SOURCE_NAMES[s] }))} />
          {hasFilters && (
            <Button size="sm" variant="ghost" icon={<X />} onClick={clearFilters}>
              Clear
            </Button>
          )}
        </div>

        {runs.isLoading ? (
          <SkeletonRows rows={8} className="px-5 pb-4" />
        ) : runs.error ? (
          <ErrorState error={runs.error} title="Couldn't load your history" onRetry={() => void runs.refetch()} />
        ) : !runs.data || runs.data.items.length === 0 ? (
          <EmptyState
            icon={<HistoryIcon />}
            title={hasFilters ? "Nothing matches these filters" : "No queries yet"}
            description={
              hasFilters
                ? "Try a different word or clear the filters to see everything."
                : "Every query you run shows up here, including ones a safety rule stopped. Ask a question to get started."
            }
            action={
              hasFilters ? (
                <Button onClick={clearFilters}>Clear filters</Button>
              ) : (
                <Button variant="primary" icon={<MessageSquareText />} onClick={() => navigate("/ask")} disabled={!connection}>
                  Ask a question
                </Button>
              )
            }
          />
        ) : (
          <>
            <div className={cn("border-t border-line/70", runs.isPlaceholderData && "opacity-60")}>
              <Table aria-label="Query history">
                <THead>
                  <tr>
                    <TH className="w-[44%]">Query</TH>
                    {showPerson && <TH>Who</TH>}
                    <TH className="hidden xl:table-cell">ID</TH>
                    <TH>Status</TH>
                    <TH className="text-right">Rows</TH>
                    <TH className="hidden text-right lg:table-cell">Time taken</TH>
                    <TH>When</TH>
                  </tr>
                </THead>
                <TBody>
                  {runs.data.items.map((run) => {
                    const who = run.actor?.display_name || run.actor?.email || "Unknown";
                    return (
                      <TR
                        key={run.id}
                        selected={run.id === runId}
                        onActivate={() => navigate(`/history/${run.id}${suffix}`)}
                        aria-label={`${SOURCE_NAMES[run.source] ?? "Query"}, ${run.status === "succeeded" ? "completed" : run.status}, ${formatDateTime(run.created_at)}. Open details.`}
                      >
                        <TD className="max-w-0">
                          <span className="flex min-w-0 items-center gap-3">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                              {SOURCE_ICONS[run.source] ?? <TerminalSquare />}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium text-fg">
                                {SOURCE_NAMES[run.source] ?? "Query"}
                                <span className="font-normal text-muted"> · {RUN_TYPE_NAMES[run.run_type] ?? run.run_type}</span>
                              </span>
                              <span className="block truncate font-mono text-2xs text-muted" title={run.sql_preview ?? undefined}>
                                {run.sql_preview ? truncateText(run.sql_preview.replace(/\s+/g, " "), 160) : <span className="font-sans italic">Query text not kept</span>}
                              </span>
                            </span>
                          </span>
                        </TD>
                        {showPerson && (
                          <TD className="whitespace-nowrap">
                            <span className="flex items-center gap-2" title={who}>
                              <Avatar name={who} size="xs" />
                              <span className="sr-only max-w-[9rem] truncate text-xs text-fg xl:not-sr-only">{who}</span>
                            </span>
                          </TD>
                        )}
                        <TD className="hidden whitespace-nowrap font-mono text-xs text-muted xl:table-cell">#{run.id.slice(0, 6)}</TD>
                        <TD>
                          <StatusPill status={run.status} />
                        </TD>
                        <TD className="whitespace-nowrap text-right text-xs tabular-nums">
                          {run.row_count !== null ? formatNumber(run.row_count) : <span className="text-subtle">-</span>}
                          {run.truncated && (
                            <span className="text-subtle" title="Only the first rows were shown">
                              +
                            </span>
                          )}
                        </TD>
                        <TD className="hidden whitespace-nowrap text-right text-xs tabular-nums text-muted lg:table-cell">{formatDuration(run.duration_ms)}</TD>
                        <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(run.created_at)}>
                          {formatRelativeTime(run.created_at)}
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            </div>
            <Pagination className="border-t border-line/70" page={runs.data.page} pageSize={runs.data.page_size} total={runs.data.total} onPageChange={setPage} noun="queries" disabled={runs.isFetching} />
          </>
        )}
      </SectionCard>

      <RunDetailDrawer runId={runId ?? null} onClose={() => navigate(`/history${suffix}`)} />
    </>
  );
}

export default function HistoryPage() {
  useDocumentTitle("History");
  const { can } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const { runId } = useParams();
  const navigate = useNavigate();
  const tab = params.get("tab") === "audit" && !runId ? "audit" : "runs";

  return (
    <Page wide>
      <PageHeader
        title="History"
        description={
          can.admin
            ? "Every query run in this workspace and a log of everything that happened. Result rows are never kept, only counts and timing."
            : "Every query you ran and a log of your activity. Result rows are never kept, only counts and timing."
        }
        actions={
          <Tabs
            label="History sections"
            value={tab}
            onChange={(id) => {
              if (id === "audit") {
                if (runId) navigate("/history?tab=audit", { replace: true });
                else setParams({ tab: "audit" }, { replace: true });
              } else setParams({}, { replace: true });
            }}
            tabs={[
              { id: "runs", label: "Queries" },
              { id: "audit", label: "Activity log" },
            ]}
          />
        }
      />
      {tab === "runs" ? (
        <TabPanel id="runs">
          <RunsTab />
        </TabPanel>
      ) : (
        <TabPanel id="audit">
          <AuditTab />
        </TabPanel>
      )}
    </Page>
  );
}
