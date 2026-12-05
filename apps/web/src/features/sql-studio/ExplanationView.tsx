import type { ReactNode } from "react";
import { AlertTriangle, Sparkles } from "lucide-react";
import { Badge, PolicyBadge } from "@/components";
import type { SqlExplanation } from "@/lib/api/types";
import { formatDuration } from "@/lib/format";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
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

/** Plain-language explanation of the editor SQL (F-006). Tables and the policy verdict come from the server gate, not the model. */
export function ExplanationView({ explanation, stale }: { explanation: SqlExplanation; stale: boolean }) {
  const e = explanation;
  return (
    <div className="space-y-4 p-3">
      {stale && (
        <p role="status" className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-fg">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
          The SQL in the editor has changed since this explanation was written. Explain again to refresh it.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent" icon={<Sparkles />}>
          AI explanation
        </Badge>
        <PolicyBadge status={e.policy.status} />
        <Badge tone={e.changes_data ? "warning" : "success"}>{e.changes_data ? "Changes data" : "Read only"}</Badge>
      </div>

      <p className="max-w-3xl text-sm leading-relaxed text-fg">{e.summary}</p>

      {e.warnings.length > 0 && (
        <ul className="space-y-1" aria-label="Warnings">
          {e.warnings.map((warning, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-fg">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="break-words">{warning}</span>
            </li>
          ))}
        </ul>
      )}

      {e.steps.length > 0 && (
        <Section title="Step by step">
          <ol className="max-w-3xl space-y-1.5">
            {e.steps.map((step, i) => (
              <li key={i} className="flex gap-2.5 text-sm">
                <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-2xs font-semibold text-accent" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="min-w-0 break-words">
                  <span className="font-medium text-fg">{step.title}.</span> <span className="text-fg/90">{step.detail}</span>
                </span>
              </li>
            ))}
          </ol>
        </Section>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Section title="Tables used">{e.tables_used.length > 0 ? <MonoList items={e.tables_used} /> : <p className="text-sm text-muted">None.</p>}</Section>
        <Section title="Filters">{e.filters.length > 0 ? <MonoList items={e.filters} /> : <p className="text-sm text-muted">No filters.</p>}</Section>
        <Section title="Joins">{e.joins.length > 0 ? <MonoList items={e.joins} /> : <p className="text-sm text-muted">No joins.</p>}</Section>
      </div>

      {e.output_description && (
        <Section title="Expected output">
          <p className="max-w-3xl text-sm text-fg">{e.output_description}</p>
        </Section>
      )}

      <p className="border-t border-line pt-2 text-xs text-subtle">
        Written by {e.model.provider} {e.model.model} in {formatDuration(e.model.latency_ms)} ({e.model.prompt_version}). The explanation is a reading aid and can be wrong; the
        server's validation result is what decides whether a statement may run.
      </p>
    </div>
  );
}
