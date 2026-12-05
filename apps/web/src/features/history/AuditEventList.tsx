import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { CodeBlock, StatusBadge } from "@/components";
import type { AuditEvent } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";

/** Compact, expandable list of audit events (used in the run drawer and the approvals drawer). */
export function AuditEventList({ events }: { events: AuditEvent[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="divide-y divide-line rounded-md border border-line">
      {events.map((event) => {
        const expanded = open === event.id;
        const hasMetadata = Object.keys(event.metadata ?? {}).length > 0;
        return (
          <li key={event.id}>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : event.id)}
              className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-sunken/70"
            >
              {expanded ? <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" /> : <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" />}
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-medium text-fg">{event.event_type}</span>
                  <StatusBadge status={event.outcome} />
                </span>
                <span className="mt-0.5 block break-words text-xs text-muted">{event.summary}</span>
                <span className="mt-0.5 block text-2xs text-subtle">
                  {formatDateTime(event.created_at)}
                  {event.actor ? ` · ${event.actor.display_name}` : ""}
                </span>
              </span>
            </button>
            {expanded && (
              <div className="px-3 pb-3 pl-8">
                {hasMetadata ? <CodeBlock code={JSON.stringify(event.metadata, null, 2)} language="json" maxHeight={220} /> : <p className="text-xs text-muted">No additional metadata.</p>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
