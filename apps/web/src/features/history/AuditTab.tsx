import { Fragment, useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Info, RefreshCw, ScrollText, Search, X } from "lucide-react";
import { Avatar, Button, cn, EmptyState, ErrorState, IconButton, Input, Pagination, SectionCard, SkeletonRows, StatusPill, Table, TBody, TD, TH, THead, Tooltip } from "@/components";
import { listAuditEvents } from "@/lib/api/endpoints";
import type { AuditOutcome } from "@/lib/api/types";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { useDebouncedValue } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { FilterPill } from "./FilterPill";
import { EVENT_GROUPS, eventDetails, eventName, eventSummary } from "./labels";

const OUTCOME_OPTIONS: { value: AuditOutcome; label: string }[] = [
  { value: "success", label: "Done" },
  { value: "denied", label: "Blocked" },
  { value: "error", label: "Error" },
];
const OUTCOME_LABEL: Record<AuditOutcome, string> = { success: "Done", denied: "Blocked", error: "Error" };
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

  function clearFilters() {
    setSearch("");
    setEventType("");
    setOutcome("");
  }

  return (
    <SectionCard
      title="Activity log"
      subtitle={can.admin ? "Everything that happened in this workspace, by everyone. Entries can't be edited or deleted." : "Everything you did in this workspace. Admins and owners see everyone's activity."}
      bodyClassName="!px-0 !pb-1 !pt-4"
      actions={
        <Tooltip content="Refresh">
          <IconButton label="Refresh the activity log" variant="circle" size="sm" onClick={() => void events.refetch()} disabled={events.isFetching}>
            <RefreshCw className={cn(events.isFetching && "animate-spin")} />
          </IconButton>
        </Tooltip>
      }
    >
      <div className="flex flex-wrap items-center gap-2 px-5 pb-4">
        <div className="relative min-w-[13rem] flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
          <Input type="search" aria-label="Search the activity log" placeholder="Search what happened" className="rounded-full pl-10" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <FilterPill name="Type" anyLabel="Everything" value={eventType} onChange={setEventType} options={EVENT_GROUPS} />
        <FilterPill<AuditOutcome> name="Result" anyLabel="Any" value={outcome} onChange={setOutcome} options={OUTCOME_OPTIONS} />
        {hasFilters && (
          <Button size="sm" variant="ghost" icon={<X />} onClick={clearFilters}>
            Clear
          </Button>
        )}
      </div>

      {events.isLoading ? (
        <SkeletonRows rows={8} className="px-5 pb-4" />
      ) : events.error ? (
        <ErrorState error={events.error} title="Couldn't load the activity log" onRetry={() => void events.refetch()} />
      ) : !events.data || events.data.items.length === 0 ? (
        <EmptyState
          icon={<ScrollText />}
          title={hasFilters ? "Nothing matches these filters" : "Nothing here yet"}
          description={hasFilters ? "Try a different word or clear the filters to see everything." : "Queries, blocked requests, approvals, imports and sign-ins are listed here as they happen."}
          action={hasFilters ? <Button onClick={clearFilters}>Clear filters</Button> : undefined}
        />
      ) : (
        <>
          <div className={cn("border-t border-line/70", events.isPlaceholderData && "opacity-60")}>
            <Table aria-label="Activity log">
              <THead>
                <tr>
                  <TH>What happened</TH>
                  <TH>Who</TH>
                  <TH>Result</TH>
                  <TH>When</TH>
                  <TH className="w-12">
                    <span className="sr-only">Details</span>
                  </TH>
                </tr>
              </THead>
              <TBody>
                {events.data.items.map((event) => {
                  const open = expanded === event.id;
                  const name = eventName(event.event_type);
                  const who = event.actor?.display_name || event.actor?.email || "QueryFlow";
                  const details = open ? eventDetails(event) : [];
                  return (
                    <Fragment key={event.id}>
                      <tr className={cn("transition-colors hover:bg-sunken/70", open && "bg-sunken/50")}>
                        <TD className="max-w-0 w-[50%]">
                          <span className="block truncate text-sm font-medium text-fg">{name}</span>
                          <span className="block truncate text-xs text-muted" title={eventSummary(event)}>
                            {eventSummary(event)}
                          </span>
                        </TD>
                        <TD className="whitespace-nowrap">
                          <span className="flex items-center gap-2">
                            <Avatar name={who} size="xs" />
                            <span className="max-w-[9rem] truncate text-xs text-fg">{who}</span>
                          </span>
                        </TD>
                        <TD>
                          <StatusPill status={event.outcome}>{OUTCOME_LABEL[event.outcome] ?? event.outcome}</StatusPill>
                        </TD>
                        <TD className="whitespace-nowrap text-xs text-muted" title={formatDateTime(event.created_at)}>
                          {formatRelativeTime(event.created_at)}
                        </TD>
                        <TD className="text-right">
                          <IconButton label={`${open ? "Hide" : "Show"} details of "${name}"`} aria-expanded={open} size="sm" onClick={() => setExpanded(open ? null : event.id)}>
                            {open ? <ChevronDown /> : <ChevronRight />}
                          </IconButton>
                        </TD>
                      </tr>
                      {open && (
                        <tr className="bg-sunken/50">
                          <td colSpan={5} className="px-5 pb-4 pt-1">
                            <div className="rounded-xl bg-surface p-4 ring-1 ring-line/70">
                              <p className="break-words text-sm text-fg">{eventSummary(event)}</p>
                              <dl className="mt-3 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
                                <div>
                                  <dt className="text-muted">Exact time</dt>
                                  <dd className="text-fg">{formatDateTime(event.created_at)}</dd>
                                </div>
                                <div>
                                  <dt className="text-muted">Who</dt>
                                  <dd className="break-words text-fg">{event.actor ? `${event.actor.display_name} (${event.actor.email})` : "QueryFlow itself"}</dd>
                                </div>
                                {details.map((item) => (
                                  <div key={item.label}>
                                    <dt className="text-muted">{item.label}</dt>
                                    <dd className="break-words text-fg">{item.value}</dd>
                                  </div>
                                ))}
                              </dl>
                              {details.length === 0 && (
                                <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
                                  <Info className="h-3.5 w-3.5" aria-hidden="true" /> No extra details for this entry.
                                </p>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </TBody>
            </Table>
          </div>
          <Pagination className="border-t border-line/70" page={events.data.page} pageSize={events.data.page_size} total={events.data.total} onPageChange={setPage} noun="entries" disabled={events.isFetching} />
        </>
      )}
    </SectionCard>
  );
}
