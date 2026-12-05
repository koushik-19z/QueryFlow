import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { History as HistoryIcon, RefreshCw, Search } from "lucide-react";
import {
  Button,
  Card,
  cn,
  EmptyState,
  ErrorState,
  Input,
  Page,
  PageHeader,
  Pagination,
  Select,
  SkeletonRows,
  StatusBadge,
  Table,
  TabPanel,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "@/components";
import { listHistory } from "@/lib/api/endpoints";
import type { RunSource, RunStatus, RunType } from "@/lib/api/types";
import { formatDateTime, formatDuration, formatNumber, formatRelativeTime, humanize, truncateText } from "@/lib/format";
import { useDebouncedValue, useDocumentTitle } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { AuditTab } from "./AuditTab";
import { RunDetailDrawer } from "./RunDetailDrawer";

const STATUSES: RunStatus[] = ["succeeded", "failed", "denied", "timeout", "rolled_back", "unknown"];
const RUN_TYPES: RunType[] = ["select", "explain", "mutation", "ddl", "import"];
const SOURCES: RunSource[] = ["studio", "ask", "builder", "history_replay", "saved_query", "image", "data_browser", "import"];
const PAGE_SIZE = 25;

function RunsTab() {
  const { workspace, can } = useWorkspace();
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

  return (
    <>
      <Card bodyClassName="p-0">
        <div className="flex flex-wrap items-end gap-2 border-b border-line px-3 py-3">
          <div className="relative min-w-[14rem] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
            <Input type="search" aria-label="Search runs by SQL, prompt or table" placeholder="Search SQL, prompt or table name" className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select aria-label="Filter by status" wrapperClassName="w-36" value={status} onChange={(e) => setStatus(e.target.value as RunStatus | "")}>
            <option value="">Any status</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
          <Select aria-label="Filter by run type" wrapperClassName="w-32" value={runType} onChange={(e) => setRunType(e.target.value as RunType | "")}>
            <option value="">Any type</option>
            {RUN_TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </Select>
          <Select aria-label="Filter by source" wrapperClassName="w-40" value={source} onChange={(e) => setSource(e.target.value as RunSource | "")}>
            <option value="">Any source</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
          {can.admin && (
            <Select aria-label="Whose runs" wrapperClassName="w-36" value={actor} onChange={(e) => setActor(e.target.value as "me" | "all")}>
              <option value="me">My runs</option>
              <option value="all">Everyone</option>
            </Select>
          )}
          <Button icon={<RefreshCw className={cn(runs.isFetching && "animate-spin")} />} onClick={() => void runs.refetch()} disabled={runs.isFetching} aria-label="Refresh runs">
            Refresh
          </Button>
        </div>

        {runs.isLoading ? (
          <SkeletonRows rows={8} className="p-4" />
        ) : runs.error ? (
          <ErrorState error={runs.error} title="Could not load history" onRetry={() => void runs.refetch()} />
        ) : !runs.data || runs.data.items.length === 0 ? (
          <EmptyState
            icon={<HistoryIcon />}
            title={hasFilters ? "No runs match these filters" : "No runs yet"}
            description={hasFilters ? "Change or clear the filters to see more." : "Every query you run, and every statement the policy gate denies, is recorded here."}
            action={
              hasFilters ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setSearch("");
                    setStatus("");
                    setRunType("");
                    setSource("");
                  }}
                >
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className={cn(runs.isPlaceholderData && "opacity-60")}>
              <Table>
                <THead>
                  <tr>
                    <TH>Status</TH>
                    <TH>Type</TH>
                    <TH className="w-[45%]">SQL</TH>
                    <TH>Source</TH>
                    {effectiveActor === "all" && <TH>Actor</TH>}
                    <TH className="text-right">Rows</TH>
                    <TH className="text-right">Duration</TH>
                    <TH>When</TH>
                  </tr>
                </THead>
                <TBody>
                  {runs.data.items.map((run) => (
                    <TR key={run.id} selected={run.id === runId} onActivate={() => navigate(`/history/${run.id}${suffix}`)} aria-label={`Run ${run.status}, ${run.run_type}, ${formatDateTime(run.created_at)}. Open details.`}>
                      <TD>
                        <StatusBadge status={run.status} />
                      </TD>
                      <TD className="text-xs uppercase text-muted">{run.statement_type ?? run.run_type}</TD>
                      <TD className="max-w-0">
                        <span className="block truncate font-mono text-xs text-fg" title={run.sql_preview ?? undefined}>
                          {run.sql_preview ? truncateText(run.sql_preview.replace(/\s+/g, " "), 200) : <span className="font-sans italic text-subtle">SQL text not retained</span>}
                        </span>
                        {run.error_code && <span className="block font-mono text-2xs text-danger">{run.error_code}</span>}
                      </TD>
                      <TD className="whitespace-nowrap text-xs text-muted">{humanize(run.source)}</TD>
                      {effectiveActor === "all" && <TD className="whitespace-nowrap text-xs text-muted">{run.actor?.display_name ?? run.actor?.email ?? "-"}</TD>}
                      <TD className="text-right font-mono text-xs tabular-nums">
                        {run.row_count !== null ? formatNumber(run.row_count) : "-"}
                        {run.truncated && <span title="Result was truncated">+</span>}
                      </TD>
                      <TD className="whitespace-nowrap text-right font-mono text-xs tabular-nums">{formatDuration(run.duration_ms)}</TD>
                      <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(run.created_at)}>
                        {formatRelativeTime(run.created_at)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
            <Pagination className="border-t border-line" page={runs.data.page} pageSize={runs.data.page_size} total={runs.data.total} onPageChange={setPage} noun="runs" disabled={runs.isFetching} />
          </>
        )}
      </Card>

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
            ? "Query runs and the audit trail of this workspace. Result rows are never stored - only counts, timing and (per retention settings) SQL text."
            : "Your query runs and audit events. Result rows are never stored - only counts, timing and (per retention settings) SQL text."
        }
      />
      <Tabs
        label="History sections"
        className="mb-4"
        value={tab}
        onChange={(id) => {
          if (id === "audit") {
            if (runId) navigate("/history?tab=audit", { replace: true });
            else setParams({ tab: "audit" }, { replace: true });
          } else setParams({}, { replace: true });
        }}
        tabs={[
          { id: "runs", label: "Runs" },
          { id: "audit", label: "Audit events" },
        ]}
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
