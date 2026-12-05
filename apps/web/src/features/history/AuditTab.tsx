import { Fragment, useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, RefreshCw, ScrollText, Search } from "lucide-react";
import { Button, Card, cn, CodeBlock, EmptyState, ErrorState, Input, Pagination, Select, SkeletonRows, StatusBadge, Table, TBody, TD, TH, THead } from "@/components";
import { listAuditEvents } from "@/lib/api/endpoints";
import type { AuditOutcome } from "@/lib/api/types";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { useDebouncedValue } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

// Event-type prefixes (API.md: `event_type` accepts an exact type or a prefix ending in ".").
const EVENT_GROUPS: { value: string; label: string }[] = [
  { value: "sql.", label: "SQL runs and denials" },
  { value: "ai.", label: "AI drafts and explanations" },
  { value: "mutation.", label: "Mutations" },
  { value: "approval.", label: "Approvals" },
  { value: "ddl.", label: "DDL" },
  { value: "proposal.", label: "Schema proposals" },
  { value: "image.", label: "Image analysis" },
  { value: "import.", label: "Imports" },
  { value: "table.", label: "Table browse / export" },
  { value: "saved_query.", label: "Saved queries" },
  { value: "schema.", label: "Schema refresh" },
  { value: "connection.", label: "Connections" },
  { value: "member.", label: "Membership" },
  { value: "workspace.", label: "Workspaces" },
  { value: "access.", label: "Access denied" },
  { value: "auth.", label: "Sign-in and registration" },
];
const OUTCOMES: AuditOutcome[] = ["success", "denied", "error"];
const PAGE_SIZE = 25;

export function AuditTab() {
  const { workspace, can } = useWorkspace();
  const [search, setSearch] = useState("");
  const [eventType, setEventType] = useState("");
  const [outcome, setOutcome] = useState<AuditOutcome | "">("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);

  useEffect(() => setPage(1), [debouncedSearch, eventType, outcome, workspace.id]);

  const params = {
    workspace_id: workspace.id,
    event_type: eventType || undefined,
    outcome: outcome || undefined,
    search: debouncedSearch || undefined,
    page,
    page_size: PAGE_SIZE,
  };
  const events = useQuery({
    queryKey: ["audit-events", workspace.id, params],
    queryFn: () => listAuditEvents(params),
    placeholderData: keepPreviousData,
  });

  const hasFilters = !!(debouncedSearch || eventType || outcome);

  return (
    <Card bodyClassName="p-0">
      <div className="flex flex-wrap items-end gap-2 border-b border-line px-3 py-3">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
          <Input type="search" aria-label="Search audit events" placeholder="Search summaries and metadata" className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select aria-label="Filter by event group" wrapperClassName="w-56" value={eventType} onChange={(e) => setEventType(e.target.value)}>
          <option value="">All event types</option>
          {EVENT_GROUPS.map((group) => (
            <option key={group.value} value={group.value}>
              {group.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Filter by outcome" wrapperClassName="w-36" value={outcome} onChange={(e) => setOutcome(e.target.value as AuditOutcome | "")}>
          <option value="">Any outcome</option>
          {OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {o.charAt(0).toUpperCase() + o.slice(1)}
            </option>
          ))}
        </Select>
        <Button icon={<RefreshCw className={cn(events.isFetching && "animate-spin")} />} onClick={() => void events.refetch()} disabled={events.isFetching} aria-label="Refresh audit events">
          Refresh
        </Button>
      </div>
      <p className="border-b border-line bg-sunken/50 px-3 py-1.5 text-xs text-muted">
        {can.admin ? "Showing events from everyone in this workspace." : "Showing your own events. Admins and owners see the whole workspace."} The audit trail is append-only and hash-chained.
      </p>

      {events.isLoading ? (
        <SkeletonRows rows={8} className="p-4" />
      ) : events.error ? (
        <ErrorState error={events.error} title="Could not load audit events" onRetry={() => void events.refetch()} />
      ) : !events.data || events.data.items.length === 0 ? (
        <EmptyState
          icon={<ScrollText />}
          title={hasFilters ? "No events match these filters" : "No audit events yet"}
          description={hasFilters ? "Change or clear the filters to see more." : "Executions, denials, approvals, imports and sign-ins are recorded here."}
          action={
            hasFilters ? (
              <Button
                size="sm"
                onClick={() => {
                  setSearch("");
                  setEventType("");
                  setOutcome("");
                }}
              >
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className={cn(events.isPlaceholderData && "opacity-60")}>
            <Table>
              <THead>
                <tr>
                  <TH className="w-8">
                    <span className="sr-only">Expand</span>
                  </TH>
                  <TH>When</TH>
                  <TH>Event</TH>
                  <TH>Outcome</TH>
                  <TH>Actor</TH>
                  <TH className="w-[40%]">Summary</TH>
                </tr>
              </THead>
              <TBody>
                {events.data.items.map((event) => {
                  const open = expanded === event.id;
                  return (
                    <Fragment key={event.id}>
                      <tr className="hover:bg-sunken/70">
                        <TD className="pr-0">
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={`${open ? "Hide" : "Show"} details of ${event.event_type}`}
                            onClick={() => setExpanded(open ? null : event.id)}
                            className="inline-flex h-6 w-6 items-center justify-center rounded text-subtle hover:bg-line/60 hover:text-fg"
                          >
                            {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                          </button>
                        </TD>
                        <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(event.created_at)}>
                          {formatRelativeTime(event.created_at)}
                        </TD>
                        <TD className="whitespace-nowrap font-mono text-xs">{event.event_type}</TD>
                        <TD>
                          <StatusBadge status={event.outcome} />
                        </TD>
                        <TD className="whitespace-nowrap text-xs text-muted">{event.actor?.display_name ?? event.actor?.email ?? "System"}</TD>
                        <TD className="max-w-0">
                          <span className="block truncate text-sm" title={event.summary}>
                            {event.summary}
                          </span>
                        </TD>
                      </tr>
                      {open && (
                        <tr className="bg-sunken/40">
                          <td colSpan={6} className="px-4 py-3">
                            <dl className="mb-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
                              <div>
                                <dt className="inline text-muted">Time: </dt>
                                <dd className="inline">{formatDateTime(event.created_at)}</dd>
                              </div>
                              <div>
                                <dt className="inline text-muted">Target: </dt>
                                <dd className="inline font-mono">{event.target_type ? `${event.target_type}${event.target_id ? ` ${event.target_id}` : ""}` : "-"}</dd>
                              </div>
                              <div>
                                <dt className="inline text-muted">Actor: </dt>
                                <dd className="inline">{event.actor ? `${event.actor.display_name} (${event.actor.email})` : "System"}</dd>
                              </div>
                            </dl>
                            <p className="mb-2 break-words text-sm">{event.summary}</p>
                            {Object.keys(event.metadata ?? {}).length > 0 ? (
                              <CodeBlock code={JSON.stringify(event.metadata, null, 2)} language="json" maxHeight={240} />
                            ) : (
                              <p className="text-xs text-muted">No additional metadata.</p>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </TBody>
            </Table>
          </div>
          <Pagination className="border-t border-line" page={events.data.page} pageSize={events.data.page_size} total={events.data.total} onPageChange={setPage} noun="events" disabled={events.isFetching} />
        </>
      )}
    </Card>
  );
}
