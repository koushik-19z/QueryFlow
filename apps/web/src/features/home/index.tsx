import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Cable,
  CalendarDays,
  Check,
  CheckSquare,
  ChevronDown,
  Download,
  FileUp,
  History as HistoryIcon,
  ImageUp,
  ListChecks,
  MessageSquareText,
  PlayCircle,
  Plus,
  ShieldX,
  Table2,
  TerminalSquare,
  X,
} from "lucide-react";
import {
  Button,
  cn,
  Dropdown,
  EmptyState,
  ErrorBanner,
  IconButton,
  MiniBarChart,
  Page,
  PageHeader,
  percentChange,
  SectionCard,
  Skeleton,
  SkeletonRows,
  StatCard,
  StatusPill,
  Table,
  TBody,
  TD,
  TH,
  THead,
  Tooltip,
  TR,
  useToast,
} from "@/components";
import { listApprovals, listHistory } from "@/lib/api/endpoints";
import type { RunSource } from "@/lib/api/types";
import { useAuth } from "@/lib/auth";
import { downloadText } from "@/lib/csv";
import { formatDateTime, formatDuration, formatNumber, formatRelativeTime, truncateText } from "@/lib/format";
import { openInAsk } from "@/lib/handoff";
import { useConnectionHealth, useDocumentTitle } from "@/lib/hooks";
import { useSchema } from "@/lib/schema";
import { useWorkspace } from "@/lib/workspace";
import { historyCsv, parseLocalDate, SOURCE_LABELS, useOverview, type Period } from "./overview";

const EXAMPLE_QUESTIONS: { text: string; note?: string }[] = [
  { text: "Show the 10 highest-CGPA students in CSE" },
  { text: "How many students are enrolled in each course?" },
  { text: "Average CGPA by department, highest first" },
  { text: "List students who are not enrolled in any course" },
  { text: "Which courses have more than 10 enrollments?" },
  { text: "প্রতিটি বিভাগে কতজন শিক্ষার্থী আছে দেখাও", note: "Bangla" },
];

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

const PERIOD_LABEL: Record<Period, string> = { 7: "Last 7 days", 30: "Last 30 days" };
const CHECKLIST_KEY = "qf.home.checklistHidden";

function useChecklistHidden(userId: string | undefined): [boolean, (hidden: boolean) => void] {
  const key = `${CHECKLIST_KEY}.${userId ?? "anon"}`;
  const [hidden, setHidden] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  return [
    hidden,
    (next: boolean) => {
      setHidden(next);
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {
        // ignore
      }
    },
  ];
}

interface ChecklistItem {
  id: string;
  title: string;
  text: string;
  to: string;
  done: boolean;
  /** Not available for this role (shown, not counted). */
  locked?: string;
}

function GetStartedCard({ items, loading, onHide }: { items: ChecklistItem[]; loading: boolean; onHide(): void }) {
  const counted = items.filter((i) => !i.locked);
  const done = counted.filter((i) => i.done).length;
  const complete = counted.length > 0 && done === counted.length;
  const percent = counted.length ? Math.round((done / counted.length) * 100) : 0;
  return (
    <SectionCard
      title={complete ? "You're all set" : "Get started"}
      subtitle={complete ? "You've tried every main feature. Nice work." : "Four quick steps to learn QueryFlow. They tick off as you go."}
      icon={<ListChecks />}
      actions={
        <IconButton label="Hide the get-started list" variant="circle" size="sm" onClick={onHide}>
          <X />
        </IconButton>
      }
    >
      <div className="mb-4 flex items-center gap-3">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-sunken ring-1 ring-line/60" role="progressbar" aria-valuemin={0} aria-valuemax={counted.length} aria-valuenow={done} aria-label="Steps done">
          <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${percent}%` }} />
        </div>
        <span className="shrink-0 text-xs font-medium text-muted">
          {loading ? "…" : `${done} of ${counted.length} done`}
        </span>
      </div>
      <ol className="space-y-1.5">
        {items.map((item, index) => (
          <li key={item.id}>
            <Link
              to={item.to}
              className={cn(
                "group flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-sunken",
                item.locked && "opacity-70",
              )}
            >
              <span
                className={cn(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  item.done ? "bg-brand-solid text-brand-fg" : "bg-surface text-muted ring-1 ring-line-strong",
                )}
                aria-hidden="true"
              >
                {item.done ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm font-medium", item.done ? "text-muted line-through decoration-line-strong" : "text-fg")}>{item.title}</span>
                <span className="block truncate text-xs text-muted">{item.locked ?? item.text}</span>
              </span>
              <span className="sr-only">{item.done ? "(done)" : item.locked ? "(not available for your role)" : "(not done yet)"}</span>
              <ArrowRight className="h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ol>
    </SectionCard>
  );
}

export default function HomePage() {
  useDocumentTitle("Home");
  const { user } = useAuth();
  const { workspace, connection, connectionId, can, connectionsLoading, connectionsError } = useWorkspace();
  const navigate = useNavigate();
  const toast = useToast();
  const [period, setPeriod] = useState<Period>(7);
  const [exporting, setExporting] = useState(false);
  const [checklistHidden, setChecklistHidden] = useChecklistHidden(user?.id);

  const overview = useOverview(workspace.id, period);
  const health = useConnectionHealth(connectionId);
  const schema = useSchema(connectionId);
  const recent = useQuery({
    queryKey: ["history", workspace.id, "recent"],
    queryFn: () => listHistory({ workspace_id: workspace.id, page: 1, page_size: 6 }),
  });
  const pending = useQuery({
    queryKey: ["approvals", workspace.id, "pending-preview"],
    queryFn: () => listApprovals({ workspace_id: workspace.id, status: "pending", page: 1, page_size: 3 }),
    retry: false,
  });

  const firstName = (user?.display_name ?? "").trim().split(/\s+/)[0] || "there";
  const status = health.data?.status ?? connection?.status ?? "unknown";
  const data = overview.data;

  const chart = useMemo(() => {
    if (!data) return [];
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
    const full = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
    return data.by_day.map((day, i) => {
      const date = parseLocalDate(day.date);
      const label = data.days <= 7 ? weekday.format(date) : i % 5 === 0 || i === data.by_day.length - 1 ? String(date.getDate()) : "";
      return { label, title: full.format(date), value: day.succeeded, secondary: day.total - day.succeeded };
    });
  }, [data]);

  const daily = data?.by_day.map((d) => d.total) ?? [];
  const dailyProblems = data?.by_day.map((d) => d.failed + d.denied) ?? [];
  const problems = data ? data.runs.failed + data.runs.denied : 0;
  const previousProblems = data ? data.previous_runs.failed + data.previous_runs.denied : 0;
  const periodWord = period === 7 ? "last week" : "the 30 days before";

  const checklist: ChecklistItem[] = [
    { id: "ask", title: "Ask a question", text: "Type a question in plain English or Bangla.", to: "/ask", done: !!data?.getting_started.asked_question },
    {
      id: "image",
      title: "Try a sample diagram",
      text: "Turn a picture of a table design into real tables.",
      to: "/image-to-sql",
      done: !!data?.getting_started.analyzed_image,
      locked: can.edit ? undefined : "Needs the editor role. Ask an admin if you need it.",
    },
    { id: "browse", title: "Browse a table", text: "Look through rows, filter and sort them.", to: "/data", done: !!data?.getting_started.browsed_table },
    { id: "studio", title: "Run a query in SQL Studio", text: "Write SQL with autocomplete and safety checks.", to: "/studio", done: !!data?.getting_started.ran_studio_query },
  ];

  async function exportHistory() {
    if (!data || exporting) return;
    setExporting(true);
    try {
      const { csv, count, capped } = await historyCsv(workspace.id, data.from);
      if (count === 0) {
        toast.info(`There are no queries in the ${PERIOD_LABEL[period].toLowerCase()} to export.`);
        return;
      }
      downloadText(`queryflow-history-${data.by_day[0]?.date ?? "period"}-to-${data.by_day[data.by_day.length - 1]?.date ?? "today"}.csv`, csv, "text/csv");
      toast.success(capped ? `Exported the newest ${formatNumber(count)} queries.` : `Exported ${formatNumber(count)} ${count === 1 ? "query" : "queries"}.`);
    } catch (err) {
      toast.error(err);
    } finally {
      setExporting(false);
    }
  }

  return (
    <Page>
      <PageHeader
        title={`Welcome back, ${firstName}!`}
        description={
          <>
            Here's your activity in <span className="font-medium text-fg">{workspace.name}</span>. Ask a question, browse a table, or pick up where you left off.
          </>
        }
        actions={
          <>
            <Dropdown
              label={`Time period: ${PERIOD_LABEL[period]}. Change period`}
              trigger={
                <>
                  <CalendarDays className="h-4 w-4 text-muted" aria-hidden="true" />
                  {PERIOD_LABEL[period]}
                  <ChevronDown className="h-4 w-4 text-muted" aria-hidden="true" />
                </>
              }
              items={([7, 30] as Period[]).map((p) => ({ id: String(p), label: PERIOD_LABEL[p], selected: p === period, onSelect: () => setPeriod(p) }))}
            />
            <Button icon={<Download />} onClick={() => void exportHistory()} loading={exporting} disabled={!data} title="Download your queries of this period as a CSV file">
              Export
            </Button>
            <Button variant="primary" icon={<Plus />} onClick={() => navigate("/ask")} disabled={!connection}>
              New query
            </Button>
          </>
        }
      />

      {/* Database problems first: nothing else works without one. */}
      {connectionsError ? (
        <ErrorBanner error={connectionsError} title="Couldn't load this workspace's databases" className="mb-5" />
      ) : !connectionsLoading && !connection ? (
        <SectionCard className="mb-5">
          <EmptyState
            icon={<Cable />}
            title="No database in this workspace yet"
            description={can.admin ? "Add a database connection to start asking questions and browsing tables." : "Ask a workspace admin to add a database connection."}
            action={
              <Button variant="primary" onClick={() => navigate("/connections")}>
                Open Databases
              </Button>
            }
            className="py-6"
          />
        </SectionCard>
      ) : status === "unreachable" ? (
        <div role="alert" className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl bg-danger-soft px-4 py-3 text-sm ring-1 ring-danger/20">
          <AlertTriangle className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
          <span className="min-w-0 flex-1 text-fg">
            <span className="font-semibold">Can't reach {connection?.display_name}.</span> {health.data?.message ?? "Queries will fail until the database is back."}
          </span>
          <Button size="sm" onClick={() => void health.refetch()} loading={health.isFetching}>
            Check again
          </Button>
        </div>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-5">
        {/* Summary */}
        <SectionCard
          className="xl:col-span-2"
          title="Summary"
          subtitle={`Queries you ran, ${PERIOD_LABEL[period].toLowerCase()}.`}
          actions={
            <Tooltip content="Open history">
              <IconButton label="Open history" variant="circle" size="sm" onClick={() => navigate("/history")}>
                <ArrowUpRight />
              </IconButton>
            </Tooltip>
          }
          tone="muted"
        >
          <div className="rounded-2xl bg-surface p-4 shadow-soft ring-1 ring-line/70 sm:p-5">
            {overview.error ? (
              <ErrorBanner error={overview.error} title="Couldn't load your numbers" onRetry={() => void overview.refetch()} />
            ) : (
              <>
                <dl className="flex items-stretch gap-4">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                      <Check className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <dt className="truncate text-2xs font-medium text-muted">Completed</dt>
                      <dd className="text-xl font-semibold tabular-nums">{data ? formatNumber(data.runs.succeeded) : <Skeleton className="mt-1 h-6 w-12" />}</dd>
                    </div>
                  </div>
                  <div className="w-px bg-line" aria-hidden="true" />
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line" aria-hidden="true">
                      <Table2 className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <dt className="truncate text-2xs font-medium text-muted">Rows returned</dt>
                      <dd className="text-xl font-semibold tabular-nums">{data ? formatNumber(data.runs.rows_returned) : <Skeleton className="mt-1 h-6 w-12" />}</dd>
                    </div>
                  </div>
                </dl>
                <div className="mt-5">
                  {data ? (
                    <MiniBarChart
                      data={chart}
                      height={150}
                      valueLabel="Completed"
                      secondaryLabel="Failed or blocked"
                      ariaLabel={`Queries per day, ${PERIOD_LABEL[period].toLowerCase()}`}
                      highlightIndex={chart.length - 1}
                    />
                  ) : (
                    <div className="flex h-[170px] items-end gap-2.5" aria-hidden="true">
                      {[50, 30, 80, 65, 40, 75, 55].map((height, i) => (
                        <div key={i} className="flex h-full flex-1 items-end">
                          <div className="w-full animate-pulse rounded-full bg-line/80" style={{ height: `${height}%` }} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-chart-1" aria-hidden="true" /> Completed
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-chart-2" aria-hidden="true" /> Failed or blocked
                  </span>
                  {data && data.runs.total === 0 && <span className="ml-auto">No queries yet in this period.</span>}
                </div>
              </>
            )}
          </div>
        </SectionCard>

        {/* Activity */}
        <SectionCard
          className="xl:col-span-3"
          tone="muted"
          title="Activity"
          subtitle={`Compared with ${periodWord}.`}
          actions={
            <Tooltip content="See all your queries">
              <IconButton label="See all your queries" variant="circle" size="sm" onClick={() => navigate("/history")}>
                <ArrowUpRight />
              </IconButton>
            </Tooltip>
          }
        >
          <div className="grid h-full gap-3 sm:grid-cols-3">
            <StatCard
              icon={<PlayCircle />}
              label="Queries run"
              loading={!data && !overview.error}
              value={data ? formatNumber(data.runs.total) : "-"}
              trend={data ? percentChange(data.runs.total, data.previous_runs.total) : undefined}
              hint={data?.runs.avg_duration_ms != null ? `About ${formatDuration(data.runs.avg_duration_ms)} each` : "Across every page"}
              sparkline={daily.length > 1 ? daily : undefined}
              sparklineLabel="Queries per day"
            />
            <StatCard
              icon={<Table2 />}
              label="Tables browsed"
              loading={!data && !overview.error}
              value={data ? formatNumber(data.tables_browsed) : "-"}
              trend={data ? percentChange(data.tables_browsed, data.previous_tables_browsed) : undefined}
              hint="Pages of rows you opened"
              footer={
                <Link to="/data" className="qf-link inline-flex items-center gap-1">
                  Browse tables <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              }
            />
            <StatCard
              variant="feature"
              icon={<ShieldX />}
              label="Failed or blocked"
              loading={!data && !overview.error}
              value={data ? formatNumber(problems) : "-"}
              trend={data ? percentChange(problems, previousProblems) : undefined}
              trendGoodWhen="down"
              hint="Stopped by a safety rule or the database"
              sparkline={dailyProblems.length > 1 ? dailyProblems : undefined}
              sparklineLabel="Failed or blocked queries per day"
            />
          </div>
        </SectionCard>

        {/* Left column: two small stats + checklist */}
        <div className="flex flex-col gap-5 xl:col-span-2">
          <div className="grid grid-cols-2 gap-3">
            <StatCard
              icon={<Table2 />}
              label="Tables"
              loading={schema.isLoading}
              value={schema.data ? formatNumber(schema.data.table_count) : "-"}
              hint={schema.data ? `${formatNumber(schema.data.column_count)} columns in ${connection?.display_name ?? "this database"}` : connection ? "Not loaded" : "No database"}
            />
            <StatCard
              icon={<CheckSquare />}
              label="Waiting for approval"
              loading={pending.isLoading}
              value={pending.data ? formatNumber(pending.data.total) : "-"}
              hint={can.approve ? "Change requests you can review" : "Change requests in this workspace"}
              footer={
                <Link to="/approvals" className="qf-link inline-flex items-center gap-1">
                  Open approvals <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              }
            />
          </div>
          {!checklistHidden ? (
            <GetStartedCard items={checklist} loading={!data} onHide={() => setChecklistHidden(true)} />
          ) : (
            <button
              type="button"
              onClick={() => setChecklistHidden(false)}
              className="flex items-center justify-between gap-3 rounded-2xl bg-surface px-5 py-4 text-left shadow-card ring-1 ring-line/70 transition-colors hover:bg-sunken"
            >
              <span className="text-sm font-medium text-fg">Show the get-started list</span>
              <ListChecks className="h-4 w-4 text-muted" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Recent activity */}
        <SectionCard
          className="xl:col-span-3"
          title="Recent activity"
          subtitle="Your latest queries. Select one to see the details."
          bodyClassName="px-0 pb-2 pt-2"
          actions={
            <Button size="sm" onClick={() => navigate("/history")} iconRight={<ArrowRight />}>
              All history
            </Button>
          }
        >
          {recent.isLoading ? (
            <SkeletonRows rows={5} className="px-5 py-2" />
          ) : recent.error ? (
            <ErrorBanner error={recent.error} title="Couldn't load recent queries" onRetry={() => void recent.refetch()} className="mx-5 my-2" />
          ) : !recent.data || recent.data.items.length === 0 ? (
            <EmptyState
              icon={<HistoryIcon />}
              title="No queries yet"
              description="Ask a question or run SQL, and your queries will show up here."
              action={
                <Button variant="primary" icon={<MessageSquareText />} onClick={() => navigate("/ask")} disabled={!connection}>
                  Ask a question
                </Button>
              }
              className="py-8"
            />
          ) : (
            <Table aria-label="Recent queries">
              <THead>
                <tr>
                  <TH>What</TH>
                  <TH className="hidden 2xl:table-cell">ID</TH>
                  <TH>Status</TH>
                  <TH>When</TH>
                  <TH className="hidden text-right sm:table-cell">Time</TH>
                </tr>
              </THead>
              <TBody>
                {recent.data.items.map((run) => (
                  <TR key={run.id} onActivate={() => navigate(`/history/${run.id}`)} aria-label={`Open query from ${formatDateTime(run.created_at)}`}>
                    <TD className="max-w-0 w-[55%]">
                      <span className="flex min-w-0 items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
                          {SOURCE_ICONS[run.source] ?? <TerminalSquare />}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-fg">
                            {SOURCE_LABELS[run.source] ?? run.source}
                            {run.row_count !== null && (
                              <span className="font-normal text-muted">
                                {" "}
                                · {formatNumber(run.row_count)} {run.row_count === 1 ? "row" : "rows"}
                              </span>
                            )}
                          </span>
                          <span className="block truncate font-mono text-2xs text-muted">
                            {run.sql_preview ? truncateText(run.sql_preview.replace(/\s+/g, " "), 120) : "SQL text not kept"}
                          </span>
                        </span>
                      </span>
                    </TD>
                    <TD className="hidden whitespace-nowrap font-mono text-xs text-muted 2xl:table-cell">#{run.id.slice(0, 6)}</TD>
                    <TD>
                      <StatusPill status={run.status} />
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(run.created_at)}>
                      {formatRelativeTime(run.created_at)}
                    </TD>
                    <TD className="hidden whitespace-nowrap text-right text-xs tabular-nums text-muted sm:table-cell">{formatDuration(run.duration_ms)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </SectionCard>

        {/* Example questions */}
        <SectionCard
          className="xl:col-span-5"
          title="Try asking"
          subtitle="Pick a question to open it in Ask QueryFlow. You see the query and a plain-English explanation before anything runs."
        >
          <ul className="flex flex-wrap gap-2">
            {EXAMPLE_QUESTIONS.map((example) => (
              <li key={example.text}>
                <button
                  type="button"
                  disabled={!connection}
                  onClick={() => openInAsk(navigate, { prompt: example.text })}
                  className="group inline-flex items-center gap-2 rounded-full border border-line-strong bg-surface py-2 pl-4 pr-2.5 text-left text-sm text-fg transition-colors hover:border-brand/40 hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span>{example.text}</span>
                  {example.note && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-2xs font-semibold text-accent">{example.note}</span>}
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-sunken text-muted transition-colors group-hover:bg-brand-solid group-hover:text-brand-fg" aria-hidden="true">
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </SectionCard>
      </div>
    </Page>
  );
}
