import type { ReactNode } from "react";
import { AlertTriangle, BookOpen } from "lucide-react";
import { Badge, StatusPill, plainLanguage } from "@/components";
import type { SqlExplanation } from "@/lib/api/types";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl bg-sunken/70 p-3.5 ring-1 ring-line/60">
      <h3 className="mb-1.5 text-xs font-semibold text-muted">{title}</h3>
      {children}
    </section>
  );
}

function MonoList({ items }: { items: string[] }) {
  return (
    <ul className="space-y-0.5">
      {items.map((item, i) => (
        <li key={i} className="break-words font-mono text-xs text-fg">
          {item}
        </li>
      ))}
    </ul>
  );
}

/** Plain-English explanation of the editor SQL (F-006). Tables and the safety verdict come from the server's checks. */
export function ExplanationView({ explanation, stale }: { explanation: SqlExplanation; stale: boolean }) {
  const e = explanation;
  return (
    <div className="space-y-4 p-4">
      {stale && (
        <p role="status" className="flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-xs text-fg ring-1 ring-warning/20">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
          The SQL in the editor has changed since this explanation was written. Choose "Explain this query" again to refresh it.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent" size="md" icon={<BookOpen />}>
          Plain-English explanation
        </Badge>
        <StatusPill status={e.policy.status} />
        <StatusPill tone={e.changes_data ? "warning" : "success"}>{e.changes_data ? "Changes data" : "Only reads data"}</StatusPill>
      </div>

      <p className="max-w-3xl text-[15px] leading-relaxed text-fg">{plainLanguage(e.summary)}</p>

      {e.warnings.length > 0 && (
        <ul className="space-y-1" aria-label="Things to watch out for">
          {e.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-fg">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="break-words">{plainLanguage(warning)}</span>
            </li>
          ))}
        </ul>
      )}

      {e.steps.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-semibold text-muted">Step by step</h3>
          <ol className="max-w-3xl space-y-2">
            {e.steps.map((step, i) => (
              <li key={i} className="flex gap-3 text-sm">
                <span className="mt-px inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="min-w-0 break-words">
                  <span className="font-semibold text-fg">{plainLanguage(step.title)}.</span> <span className="text-fg/90">{plainLanguage(step.detail)}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Section title="Tables used">{e.tables_used.length > 0 ? <MonoList items={e.tables_used} /> : <p className="text-sm text-muted">None.</p>}</Section>
        <Section title="Filters">{e.filters.length > 0 ? <MonoList items={e.filters} /> : <p className="text-sm text-muted">No filters.</p>}</Section>
        <Section title="Joins">{e.joins.length > 0 ? <MonoList items={e.joins} /> : <p className="text-sm text-muted">No joins.</p>}</Section>
      </div>

      {e.output_description && (
        <section>
          <h3 className="mb-1 text-xs font-semibold text-muted">What you'll get back</h3>
          <p className="max-w-3xl text-sm text-fg">{plainLanguage(e.output_description)}</p>
        </section>
      )}

      <p className="border-t border-line pt-3 text-xs text-muted">
        This explanation helps you read the query and may miss details. Whether a query is allowed to run is decided only by QueryFlow's safety check.
      </p>
    </div>
  );
}
