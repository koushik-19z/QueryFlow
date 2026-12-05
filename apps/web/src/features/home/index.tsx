import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Blocks,
  Cable,
  CheckSquare,
  FileUp,
  History as HistoryIcon,
  ImageUp,
  MessageSquareText,
  Network,
  RefreshCw,
  Sparkles,
  Table2,
  TerminalSquare,
} from "lucide-react";
import { Badge, Button, Card, cn, EmptyState, ErrorBanner, Page, PageHeader, SkeletonRows, StatusBadge, Tooltip } from "@/components";
import { listApprovals, listHistory } from "@/lib/api/endpoints";
import { useAuth } from "@/lib/auth";
import { formatDuration, formatNumber, formatRelativeTime, humanize, truncateText } from "@/lib/format";
import { openInAsk } from "@/lib/handoff";
import { useConnectionHealth, useDocumentTitle, useSchema } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

interface TaskCard {
  to: string;
  title: string;
  text: string;
  icon: ReactNode;
  minRole?: "editor";
}

const TASKS: TaskCard[] = [
  { to: "/ask", title: "Ask in plain language", text: "Describe what you need. Review the generated SQL and explanation before anything runs.", icon: <MessageSquareText /> },
  { to: "/image-to-sql", title: "Turn an image into a schema", text: "Upload an ER diagram or table screenshot and review the proposed tables.", icon: <ImageUp />, minRole: "editor" },
  { to: "/studio", title: "Write SQL", text: "Editor with schema-aware autocomplete, server validation, EXPLAIN and results.", icon: <TerminalSquare /> },
  { to: "/data", title: "Browse tables", text: "Page through rows, filter, sort, export and request row changes.", icon: <Table2 /> },
  { to: "/builder", title: "Build a query visually", text: "Pick tables, columns, joins and filters; get editable SQL.", icon: <Blocks /> },
  { to: "/import", title: "Import a CSV or Excel file", text: "Preview, adjust column types and load into the sandbox schema.", icon: <FileUp />, minRole: "editor" },
  { to: "/erd", title: "See the schema as a diagram", text: "Tables, keys and relationships of the active database.", icon: <Network /> },
];

const EXAMPLE_PROMPTS: { prompt: string; note?: string }[] = [
  { prompt: "Show the 10 highest-CGPA students in CSE" },
  { prompt: "How many students are enrolled in each course?" },
  { prompt: "Average CGPA by department, highest first" },
  { prompt: "List students who are not enrolled in any course" },
  { prompt: "Which courses have more than 10 enrollments?" },
  { prompt: "প্রতিটি বিভাগে কতজন শিক্ষার্থী আছে দেখাও", note: "Bangla" },
];

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-medium text-fg" title={hint}>
        {value}
      </dd>
    </div>
  );
}

export default function HomePage() {
  useDocumentTitle("Home");
  const { user } = useAuth();
  const { workspace, role, connection, connectionId, can, connectionsLoading, connectionsError } = useWorkspace();
  const navigate = useNavigate();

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

  const status = health.data?.status ?? connection?.status ?? "unknown";
  const firstName = (user?.display_name ?? "").split(/\s+/)[0] || "there";

  return (
    <Page>
      <PageHeader
        title={`Welcome, ${firstName}`}
        description={
          <>
            <span className="font-medium text-fg">{workspace.name}</span> · your role: <span className="capitalize">{role}</span>. Pick a task below, or ask a question about the active database.
          </>
        }
        actions={
          <Button variant="primary" icon={<Sparkles />} onClick={() => navigate("/ask")} disabled={!connection}>
            Ask QueryFlow
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Connection health */}
        <Card
          className="lg:col-span-1"
          title="Active database"
          description="Choose a database before asking or running anything."
          actions={
            <Tooltip content="Check again">
              <Button size="sm" variant="ghost" icon={<RefreshCw className={cn(health.isFetching && "animate-spin")} />} onClick={() => void health.refetch()} disabled={!connectionId || health.isFetching} aria-label="Re-check connection health" />
            </Tooltip>
          }
        >
          {connectionsError ? (
            <ErrorBanner error={connectionsError} title="Could not load connections" />
          ) : connectionsLoading ? (
            <SkeletonRows rows={3} />
          ) : !connection ? (
            <EmptyState
              icon={<Cable />}
              title="No connection in this workspace"
              description={can.admin ? "Add a connection profile to start." : "Ask a workspace admin to add a connection."}
              action={
                <Button size="sm" onClick={() => navigate("/connections")}>
                  Open Connections
                </Button>
              }
              className="py-4"
            />
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="truncate text-base font-semibold">{connection.display_name}</span>
                <StatusBadge status={status} />
              </div>
              {health.data?.message && status !== "healthy" && <p className="mt-1 text-xs text-danger">{health.data.message}</p>}
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
                <Stat label="Database" value={connection.database_name} />
                <Stat label="Dialect" value="PostgreSQL" hint={health.data?.server_version ?? undefined} />
                <Stat label="Latency" value={health.data?.latency_ms != null ? `${health.data.latency_ms} ms` : "-"} />
                <Stat label="Access" value={connection.read_only_default ? "Read-only" : "Read / write"} hint={connection.read_only_default ? "Queries use a read-only role by default" : undefined} />
                <Stat label="Tables" value={schema.data ? formatNumber(schema.data.table_count) : schema.isLoading ? "…" : "-"} />
                <Stat label="Schema synced" value={formatRelativeTime(schema.data?.captured_at ?? connection.last_schema_sync_at)} />
              </dl>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => navigate("/data")} icon={<Table2 />}>
                  Browse data
                </Button>
                <Button size="sm" variant="ghost" onClick={() => navigate("/connections")}>
                  Connection details
                </Button>
              </div>
            </>
          )}
        </Card>

        {/* Example prompts */}
        <Card className="lg:col-span-2" title="Try an example" description="Opens Ask QueryFlow with the prompt filled in. You review the SQL before it runs.">
          <ul className="grid gap-2 sm:grid-cols-2">
            {EXAMPLE_PROMPTS.map((example) => (
              <li key={example.prompt}>
                <button
                  type="button"
                  disabled={!connection}
                  onClick={() => openInAsk(navigate, { prompt: example.prompt })}
                  className="group flex h-full w-full items-start gap-2.5 rounded-md border border-line px-3 py-2.5 text-left transition-colors hover:border-accent/50 hover:bg-accent-soft/50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                  <span className="min-w-0 flex-1 text-sm text-fg">
                    {example.prompt}
                    {example.note && (
                      <Badge tone="accent" className="ml-2 align-middle">
                        {example.note}
                      </Badge>
                    )}
                  </span>
                  <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {/* Task cards */}
      <h2 className="mb-2 mt-6 text-sm font-semibold">Start a task</h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {TASKS.map((task) => {
          const locked = task.minRole === "editor" && !can.edit;
          return (
            <li key={task.to}>
              <Link
                to={task.to}
                className="group flex h-full flex-col rounded-lg border border-line bg-surface p-4 shadow-card transition-colors hover:border-accent/50"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-md bg-accent-soft text-accent [&>svg]:h-[18px] [&>svg]:w-[18px]" aria-hidden="true">
                  {task.icon}
                </span>
                <span className="mt-3 flex items-center gap-2 text-sm font-semibold text-fg">
                  {task.title}
                  {locked && <Badge title="Your role can open this page but cannot submit here.">Editor role needed</Badge>}
                </span>
                <span className="mt-1 text-xs leading-relaxed text-muted">{task.text}</span>
              </Link>
            </li>
          );
        })}
      </ul>

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        {/* Recent queries */}
        <Card
          className="lg:col-span-2"
          title="Recent queries"
          description="Your latest runs in this workspace."
          bodyClassName="p-0"
          actions={
            <Button size="sm" variant="ghost" onClick={() => navigate("/history")} icon={<HistoryIcon />}>
              All history
            </Button>
          }
        >
          {recent.isLoading ? (
            <SkeletonRows rows={4} className="p-4" />
          ) : recent.error ? (
            <ErrorBanner error={recent.error} title="Could not load recent queries" onRetry={() => void recent.refetch()} className="m-4" />
          ) : !recent.data || recent.data.items.length === 0 ? (
            <EmptyState icon={<HistoryIcon />} title="No queries yet" description="Runs from Ask, SQL Studio and the Query Builder appear here." className="py-8" />
          ) : (
            <ul className="divide-y divide-line">
              {recent.data.items.map((run) => (
                <li key={run.id}>
                  <Link to={`/history/${run.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-sunken/70">
                    <StatusBadge status={run.status} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-xs text-fg">{run.sql_preview ? truncateText(run.sql_preview.replace(/\s+/g, " "), 140) : "SQL text not retained"}</span>
                      <span className="mt-0.5 block text-xs text-muted">
                        {humanize(run.source)} · {formatRelativeTime(run.created_at)}
                        {run.row_count !== null && ` · ${formatNumber(run.row_count)} rows`}
                        {run.duration_ms !== null && ` · ${formatDuration(run.duration_ms)}`}
                      </span>
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-subtle" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Pending approvals */}
        <Card
          title="Waiting for approval"
          description={can.approve ? "Change requests you can review." : "Change requests in this workspace."}
          bodyClassName="p-0"
          actions={
            <Button size="sm" variant="ghost" onClick={() => navigate("/approvals")} icon={<CheckSquare />}>
              Inbox
            </Button>
          }
        >
          {pending.isLoading ? (
            <SkeletonRows rows={3} className="p-4" />
          ) : pending.error ? (
            <ErrorBanner error={pending.error} title="Could not load approvals" onRetry={() => void pending.refetch()} className="m-4" />
          ) : !pending.data || pending.data.items.length === 0 ? (
            <EmptyState icon={<CheckSquare />} title="Nothing pending" description="Inserts, updates and deletes wait here until an admin approves them." className="py-8" />
          ) : (
            <ul className="divide-y divide-line">
              {pending.data.items.map((approval) => (
                <li key={approval.id}>
                  <Link to={`/approvals/${approval.id}`} className="block px-4 py-2.5 hover:bg-sunken/70">
                    <span className="flex items-center gap-2 text-sm font-medium text-fg">
                      <span className="uppercase">{approval.statement_type}</span>
                      <span className="truncate font-mono text-xs font-normal text-muted">{approval.target_table}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted">{approval.purpose}</span>
                  </Link>
                </li>
              ))}
              {pending.data.total > pending.data.items.length && (
                <li className="px-4 py-2 text-xs text-muted">+{pending.data.total - pending.data.items.length} more in the inbox</li>
              )}
            </ul>
          )}
        </Card>
      </div>
    </Page>
  );
}
