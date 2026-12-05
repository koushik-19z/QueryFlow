import { useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Info } from "lucide-react";
import { Badge, CodeBlock, cn } from "@/components";
import type { ExplainResult, JsonValue } from "@/lib/api/types";
import { formatDuration, formatNumber } from "@/lib/format";

type PlanNode = { [key: string]: JsonValue };

/** PostgreSQL reports planning and execution time in fractional milliseconds; keep the precision below 10 ms. */
function planTime(ms: number): string {
  return ms < 10 ? `${ms.toLocaleString(undefined, { maximumFractionDigits: 3 })} ms` : formatDuration(ms);
}

function isNode(value: JsonValue | undefined): value is PlanNode {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** EXPLAIN (FORMAT JSON) answers `[{"Plan": {...}, "Planning Time": ..}]`; tolerate a bare object too. */
function rootNode(plan: JsonValue): PlanNode | null {
  const first = Array.isArray(plan) ? plan[0] : plan;
  if (!isNode(first)) return null;
  const inner = first["Plan"];
  if (isNode(inner)) return inner;
  return typeof first["Node Type"] === "string" ? first : null;
}

function num(node: PlanNode, key: string): number | null {
  const value = node[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(node: PlanNode, key: string): string | null {
  const value = node[key];
  if (typeof value === "string" && value) return value;
  if (Array.isArray(value) && value.length > 0) return value.map(String).join(", ");
  return null;
}

const CONDITION_KEYS = ["Index Cond", "Recheck Cond", "Hash Cond", "Merge Cond", "Join Filter", "Filter", "Sort Key", "Group Key", "Output"];

function nodeTitle(node: PlanNode): string {
  const type = str(node, "Node Type") ?? "Plan node";
  const join = str(node, "Join Type");
  const parts = [join && /join|loop/i.test(type) ? `${type} (${join})` : type];
  const relation = str(node, "Relation Name");
  const alias = str(node, "Alias");
  const index = str(node, "Index Name");
  if (index) parts.push(`using ${index}`);
  if (relation) parts.push(`on ${relation}${alias && alias !== relation ? ` ${alias}` : ""}`);
  const cte = str(node, "CTE Name") ?? str(node, "Subplan Name");
  if (cte) parts.push(`[${cte}]`);
  return parts.join(" ");
}

function PlanNodeRow({ node, depth, rootCost, analyzed }: { node: PlanNode; depth: number; rootCost: number; analyzed: boolean }) {
  const [open, setOpen] = useState(true);
  const children = (Array.isArray(node["Plans"]) ? node["Plans"] : []).filter(isNode);
  const total = num(node, "Total Cost");
  const startup = num(node, "Startup Cost");
  const rows = num(node, "Plan Rows");
  const actualRows = num(node, "Actual Rows");
  const actualTime = num(node, "Actual Total Time");
  const loops = num(node, "Actual Loops");
  const removed = num(node, "Rows Removed by Filter");
  const share = total !== null && rootCost > 0 ? Math.min(100, Math.max(0, (total / rootCost) * 100)) : null;
  const conditions = CONDITION_KEYS.filter((key) => key !== "Output").flatMap((key) => {
    const value = str(node, key);
    return value ? [{ key, value }] : [];
  });

  return (
    <li role="treeitem" aria-expanded={children.length > 0 ? open : undefined} className="min-w-0">
      <div className="flex items-start gap-1.5 rounded-md px-1.5 py-1 hover:bg-sunken" style={{ marginLeft: depth * 18 }}>
        {children.length > 0 ? (
          <button
            type="button"
            aria-label={open ? "Collapse node" : "Expand node"}
            onClick={() => setOpen((v) => !v)}
            className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-subtle hover:text-fg"
          >
            {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        ) : (
          <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-line-strong mx-1.5" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="break-words text-sm font-medium text-fg">{nodeTitle(node)}</span>
            <span className="font-mono text-2xs text-muted">
              {total !== null && `cost ${startup !== null ? `${formatNumber(startup)}..` : ""}${formatNumber(total)}`}
              {rows !== null && ` · est. ${formatNumber(rows)} rows`}
              {analyzed && actualRows !== null && ` · actual ${formatNumber(actualRows)} rows`}
              {analyzed && actualTime !== null && ` · ${formatNumber(actualTime)} ms`}
              {analyzed && loops !== null && loops > 1 && ` · ${formatNumber(loops)} loops`}
            </span>
          </div>
          {share !== null && (
            <div className="mt-1 h-1 w-full max-w-xs overflow-hidden rounded-full bg-line" title={`${share.toFixed(0)}% of the plan's total estimated cost (cumulative)`}>
              <div className="h-full rounded-full bg-accent/70" style={{ width: `${share}%` }} />
            </div>
          )}
          {(conditions.length > 0 || removed !== null) && (
            <dl className="mt-1 space-y-0.5 text-xs">
              {conditions.map(({ key, value }) => (
                <div key={key} className="flex gap-1.5">
                  <dt className="shrink-0 text-muted">{key}:</dt>
                  <dd className="min-w-0 break-words font-mono text-fg">{value}</dd>
                </div>
              ))}
              {removed !== null && (
                <div className="flex gap-1.5">
                  <dt className="shrink-0 text-muted">Rows removed by filter:</dt>
                  <dd className="font-mono text-fg">{formatNumber(removed)}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
      </div>
      {open && children.length > 0 && (
        <ul role="group">
          {children.map((child, i) => (
            <PlanNodeRow key={i} node={child} depth={depth + 1} rootCost={rootCost} analyzed={analyzed} />
          ))}
        </ul>
      )}
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line bg-surface px-3 py-2">
      <dt className="text-2xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium text-fg">{value}</dd>
    </div>
  );
}

type View = "tree" | "text" | "json";

/** EXPLAIN output: summary numbers, cautious rule-based hints with their evidence, and the plan as tree / text / JSON. */
export function PlanView({ explain }: { explain: ExplainResult }) {
  const [view, setView] = useState<View>("tree");
  const root = useMemo(() => rootNode(explain.plan), [explain.plan]);
  const json = useMemo(() => JSON.stringify(explain.plan, null, 2), [explain.plan]);
  const s = explain.summary;
  const rootCost = s.total_cost ?? (root ? (num(root, "Total Cost") ?? 0) : 0);

  return (
    <div className="space-y-4 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={s.analyzed ? "warning" : "info"}>{s.analyzed ? "EXPLAIN ANALYZE (the query was executed)" : "EXPLAIN (estimates only, not executed)"}</Badge>
        {s.relations.length > 0 && <span className="text-xs text-muted">Relations: <span className="font-mono text-fg">{s.relations.join(", ")}</span></span>}
      </div>

      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Total cost" value={formatNumber(s.total_cost)} />
        <Stat label="Startup cost" value={formatNumber(s.startup_cost)} />
        <Stat label="Estimated rows" value={formatNumber(s.plan_rows)} />
        <Stat label="Planning time" value={s.planning_time_ms === null ? "-" : planTime(s.planning_time_ms)} />
        <Stat label="Execution time" value={s.execution_time_ms === null ? (s.analyzed ? "-" : "Not executed") : planTime(s.execution_time_ms)} />
      </dl>

      <section aria-label="Optimization hints">
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Hints</h3>
        {explain.hints.length === 0 ? (
          <p className="text-sm text-muted">No hints for this plan. That is not a guarantee the query is optimal; it means none of the rule-based checks found something worth pointing out.</p>
        ) : (
          <>
            <ul className="space-y-2">
              {explain.hints.map((hint, i) => (
                <li key={i} className={cn("rounded-md border px-3 py-2", hint.severity === "warning" ? "border-warning/30 bg-warning-soft" : "border-line bg-surface")}>
                  <div className="flex items-start gap-2">
                    {hint.severity === "warning" ? (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                    ) : (
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-fg">{hint.title}</p>
                      <p className="mt-0.5 break-words text-sm text-fg/90">{hint.detail}</p>
                      {hint.evidence && (
                        <p className="mt-1 break-words text-xs text-muted">
                          Evidence: <span className="font-mono">{hint.evidence}</span>
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-xs text-subtle">Hints are observations from the plan above, not guarantees. Measure before and after changing anything.</p>
          </>
        )}
      </section>

      <section aria-label="Query plan">
        <div className="mb-1.5 flex items-center gap-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Plan</h3>
          <div className="inline-flex overflow-hidden rounded-md border border-line-strong" role="group" aria-label="Plan format">
            {(["tree", "text", "json"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => setView(option)}
                className={cn(
                  "h-7 border-l border-line-strong px-2.5 text-xs first:border-l-0",
                  view === option ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-sunken",
                )}
              >
                {option === "json" ? "JSON" : option === "tree" ? "Tree" : "Text"}
              </button>
            ))}
          </div>
          <span className="ml-auto text-xs text-muted">Explained in {formatDuration(explain.duration_ms)}</span>
        </div>
        {view === "tree" ? (
          root ? (
            <ul role="tree" aria-label="Plan nodes" className="rounded-md border border-line bg-surface p-1.5">
              <PlanNodeRow node={root} depth={0} rootCost={rootCost} analyzed={s.analyzed} />
            </ul>
          ) : (
            <p className="text-sm text-muted">The plan could not be shown as a tree. Use the Text or JSON view.</p>
          )
        ) : view === "text" ? (
          explain.plan_text ? <CodeBlock code={explain.plan_text} language="text" wrap={false} /> : <p className="text-sm text-muted">The server returned no text plan.</p>
        ) : (
          <CodeBlock code={json} language="json" wrap={false} maxHeight={480} />
        )}
      </section>
    </div>
  );
}
