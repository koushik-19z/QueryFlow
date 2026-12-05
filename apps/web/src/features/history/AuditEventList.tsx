import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StatusPill } from "@/components";
import type { AuditEvent } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import { eventDetails, eventName, eventSummary } from "./labels";

const OUTCOME_LABEL: Record<string, string> = { success: "Done", denied: "Blocked", error: "Error" };

/** Compact, expandable list of log entries (used in the query details drawer). */
export function AuditEventList({ events }: { events: AuditEvent[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="divide-y divide-line/70 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
      {events.map((event) => {
        const expanded = open === event.id;
        const details = expanded ? eventDetails(event) : [];
        return (
          <li key={event.id}>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : event.id)}
              className="flex w-full items-start gap-2.5 px-4 py-3 text-left transition-colors hover:bg-sunken/70"
            >
              {expanded ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-subtle" aria-hidden="true" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-subtle" aria-hidden="true" />}
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-fg">{eventName(event.event_type)}</span>
                  <StatusPill status={event.outcome}>{OUTCOME_LABEL[event.outcome] ?? event.outcome}</StatusPill>
                </span>
                <span className="mt-0.5 block break-words text-xs text-muted">{eventSummary(event)}</span>
                <span className="mt-0.5 block text-2xs text-subtle">
                  {formatDateTime(event.created_at)}
                  {event.actor ? ` · ${event.actor.display_name}` : ""}
                </span>
              </span>
            </button>
            {expanded && (
              <div className="px-4 pb-3 pl-11">
                {details.length > 0 ? (
                  <dl className="grid gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
                    {details.map((item) => (
                      <div key={item.label}>
                        <dt className="text-muted">{item.label}</dt>
                        <dd className="break-words text-fg">{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="text-xs text-muted">No extra details for this entry.</p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
