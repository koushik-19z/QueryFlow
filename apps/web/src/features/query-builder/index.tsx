// Visual query builder (F-018). Mounted by the shell at /builder/*.
// The browser describes the query (tables, joins, columns, filters, grouping, order, limit); the SQL text
// comes from POST /query-builder/sql and runs through /sql/validate + /sql/execute like any other query.
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, Check, CopyPlus, Play, Plus, RotateCcw, TerminalSquare, Trash2, X } from "lucide-react";
import {
  Button,
  Checkbox,
  CodeBlock,
  ErrorBanner,
  ErrorState,
  IconButton,
  Input,
  ResultGrid,
  Select,
  Skeleton,
  SkeletonRows,
  Spinner,
  StatusPill,
  ValidationPanel,
  cn,
  isMacLike,
  plainLanguage,
} from "@/components";
import { buildQuery, executeSql, validateSql } from "@/lib/api/endpoints";
import type { Aggregate, BuilderColumnRef, ExecuteResult, PolicyResult, QueryBuilderRequest, SchemaSnapshot, SchemaTable } from "@/lib/api/types";
import { formatDuration, pluralize } from "@/lib/format";
import { openInStudio } from "@/lib/handoff";
import { useDebouncedValue, useDocumentTitle, useSchema, useSettings } from "@/lib/hooks";
import { allTables } from "@/lib/schema";
import { useWorkspace } from "@/lib/workspace";
import { FilterBuilder, FilterChips, type FilterColumn } from "../data-browser/FilterBuilder";
import { ConnectionGate } from "../data-browser/shared";
import { MAX_FILTERS } from "../data-browser/values";
import {
  aggregatesForType,
  columnRefKey,
  emptyState,
  findProblems,
  isValidFor,
  joinSuggestions,
  loadState,
  parseColumnRefKey,
  prune,
  saveState,
  suggestAlias,
  tableMap,
  tablesInQuery,
  toRequest,
  uid,
  type BuilderState,
  type OutputColumn,
} from "./state";

function shortName(qualified: string): string {
  return qualified.startsWith("public.") ? qualified.slice("public.".length) : qualified;
}

/** One numbered step card. `done` ticks the number; `locked` greys the card until a table is picked. */
function Step({ step, title, hint, done, locked, children }: { step: number; title: string; hint?: ReactNode; done?: boolean; locked?: boolean; children?: ReactNode }) {
  return (
    <section aria-labelledby={`qb-step-${step}`} className={cn("qf-card", locked && "opacity-60")}>
      <header className="flex items-start gap-3 px-5 pt-5">
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
            done ? "bg-brand-solid text-brand-fg" : locked ? "bg-sunken text-muted ring-1 ring-line" : "bg-accent-soft text-accent",
          )}
          aria-hidden="true"
        >
          {done ? <Check className="h-4 w-4" /> : step}
        </span>
        <div className="min-w-0">
          <h2 id={`qb-step-${step}`} className="text-base font-semibold leading-6">
            <span className="sr-only">Step {step}: </span>
            {title}
          </h2>
          {hint !== undefined && <p className="mt-0.5 text-xs leading-5 text-muted">{hint}</p>}
        </div>
      </header>
      <div className="px-5 pb-5 pt-4">{children}</div>
    </section>
  );
}

function SubHeading({ children }: { children: ReactNode }) {
  return <p className="mb-2 text-xs font-semibold text-muted">{children}</p>;
}

interface RunOutcome {
  sql: string;
  policy: PolicyResult;
  result: ExecuteResult | null;
}

function Builder({ connectionId, snapshot }: { connectionId: string; snapshot: SchemaSnapshot }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const settings = useSettings();
  const [searchParams, setSearchParams] = useSearchParams();
  const baseId = useId();
  const limitId = useId();
  const groupId = useId();
  const orderId = useId();

  const tables = useMemo(() => tableMap(snapshot), [snapshot]);
  const tableList = useMemo(() => allTables(snapshot), [snapshot]);
  const maxLimit = typeof settings.data?.limits.sql_max_rows === "number" ? settings.data.limits.sql_max_rows : 200;

  const [state, setState] = useState<BuilderState>(() => {
    const requested = searchParams.get("table");
    if (requested && tables.has(requested)) return emptyState(requested);
    const stored = loadState(connectionId);
    return stored && isValidFor(stored, tables) ? stored : emptyState();
  });
  const [groupPick, setGroupPick] = useState("");
  const [orderPick, setOrderPick] = useState("");
  const [orderDir, setOrderDir] = useState<"asc" | "desc">("asc");
  const [limitText, setLimitText] = useState(String(state.limit));

  // ?table= is a one-time preset from the data browser; drop it so a reload keeps the user's work.
  useEffect(() => {
    if (searchParams.has("table")) setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    saveState(connectionId, state);
  }, [connectionId, state]);

  const inQuery = useMemo(() => tablesInQuery(state), [state]);
  const queryTables = useMemo(() => inQuery.map((name) => tables.get(name)).filter((t): t is SchemaTable => !!t), [inQuery, tables]);
  const suggestions = useMemo(() => joinSuggestions(state, tables), [state, tables]);
  const problems = useMemo(() => findProblems(state), [state]);

  const allColumns: FilterColumn[] = useMemo(
    () => queryTables.flatMap((t) => t.columns.map((c) => ({ id: columnRefKey({ table: t.qualified_name, column: c.name }), label: c.name, type: c.type, group: shortName(t.qualified_name) }))),
    [queryTables],
  );
  const typeOf = (ref: BuilderColumnRef): string | undefined => tables.get(ref.table)?.columns.find((c) => c.name === ref.column)?.type;
  const displayRef = (ref: BuilderColumnRef): string => (inQuery.length > 1 ? `${shortName(ref.table)}.${ref.column}` : ref.column);

  const update = (fn: (current: BuilderState) => BuilderState) => setState((current) => fn(current));

  // ---- server-built SQL -----------------------------------------------------------------------
  const request = useMemo(() => (problems.length === 0 ? toRequest(state, connectionId) : null), [state, connectionId, problems.length]);
  const debouncedRequest = useDebouncedValue<QueryBuilderRequest | null>(request, 300);
  const built = useQuery({
    queryKey: ["query-builder", "sql", connectionId, debouncedRequest],
    queryFn: ({ signal }) => buildQuery(debouncedRequest as QueryBuilderRequest, signal),
    enabled: !!debouncedRequest,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 30_000,
  });
  const settled = !!request && request === debouncedRequest && built.isSuccess && !built.isFetching && !built.isPlaceholderData;
  const sql = request && built.data && !built.isError ? built.data.sql : null;

  const run = useMutation<RunOutcome, unknown, string>({
    mutationFn: async (text) => {
      // Rule: validate first, execute only what the server allows as a read.
      const policy = await validateSql({ connection_id: connectionId, sql: text, mode: "read_only" });
      if (policy.status !== "allowed") return { sql: text, policy, result: null };
      const result = await executeSql({ connection_id: connectionId, sql: text, source: "builder" });
      return { sql: text, policy: result.policy, result };
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["history", workspace.id] });
    },
  });
  const canRun = settled && !!sql && !run.isPending;
  const runNow = () => {
    if (canRun && sql) run.mutate(sql);
  };
  const resultStale = !!run.data && run.data.sql !== sql;

  // ---- state transitions ------------------------------------------------------------------------
  function setBase(next: string) {
    run.reset();
    setState(emptyState(next || null));
    setLimitText(DEFAULT_LIMIT_TEXT);
  }

  function toggleColumn(ref: BuilderColumnRef, checked: boolean) {
    update((s) =>
      checked
        ? { ...s, columns: [...s.columns, { id: uid(), table: ref.table, column: ref.column, aggregate: null, alias: "" }] }
        : prune({ ...s, columns: s.columns.filter((c) => !(c.table === ref.table && c.column === ref.column)) }),
    );
  }

  function setAllColumns(table: SchemaTable, checked: boolean) {
    update((s) => {
      const others = s.columns.filter((c) => c.table !== table.qualified_name);
      if (!checked) return prune({ ...s, columns: others });
      const existing = new Set(s.columns.filter((c) => c.table === table.qualified_name).map((c) => c.column));
      const added: OutputColumn[] = table.columns.filter((c) => !existing.has(c.name)).map((c) => ({ id: uid(), table: table.qualified_name, column: c.name, aggregate: null, alias: "" }));
      return { ...s, columns: [...s.columns, ...added] };
    });
  }

  function patchColumn(id: string, patch: Partial<OutputColumn>) {
    update((s) => {
      const before = s.columns.find((c) => c.id === id);
      const columns = s.columns.map((c) => (c.id === id ? { ...c, ...patch } : c));
      // Keep ORDER BY entries pointing at a renamed alias.
      let orderBy = s.orderBy;
      if (before && patch.alias !== undefined && before.alias.trim() && before.alias.trim() !== patch.alias.trim()) {
        const next = patch.alias.trim();
        orderBy = next ? s.orderBy.map((o) => (o.ref === `a:${before.alias.trim()}` ? { ...o, ref: `a:${next}` } : o)) : s.orderBy.filter((o) => o.ref !== `a:${before.alias.trim()}`);
      }
      return { ...s, columns, orderBy };
    });
  }

  function setAggregate(column: OutputColumn, aggregate: Aggregate | null) {
    const taken = new Set(state.columns.filter((c) => c.id !== column.id).map((c) => c.alias.trim()).filter(Boolean));
    const autoAlias = column.aggregate ? suggestAlias(column.aggregate, column.column, new Set()) : "";
    // Replace the alias only when it is empty or still the one suggested for the previous aggregate.
    const untouched = column.alias.trim() === "" || (autoAlias !== "" && column.alias.trim().startsWith(autoAlias));
    patchColumn(column.id, { aggregate, alias: untouched ? (aggregate ? suggestAlias(aggregate, column.column, taken) : "") : column.alias });
  }

  function moveColumn(index: number, delta: number) {
    update((s) => {
      const target = index + delta;
      if (target < 0 || target >= s.columns.length) return s;
      const columns = [...s.columns];
      const [item] = columns.splice(index, 1);
      if (!item) return s;
      columns.splice(target, 0, item);
      return { ...s, columns };
    });
  }

  const aggregated = state.columns.some((c) => c.aggregate);
  const aliasOptions = state.columns.map((c) => c.alias.trim()).filter((a) => a !== "");
  const limitValue = Number(limitText);
  const limitInvalid = !Number.isInteger(limitValue) || limitValue < 1 || limitValue > maxLimit;
  const locked = !state.base;
  const runHint = isMacLike() ? "⌘ ↵" : "Ctrl ↵";
  const shownPolicy = run.data && !resultStale ? run.data.policy : (built.data?.policy ?? null);

  return (
    <div
      className="h-full overflow-y-auto"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          runNow();
        }
      }}
    >
      <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
        {/* Page header */}
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">Query Builder</h1>
            <p className="mt-1.5 max-w-3xl text-sm text-muted">Build a query by picking options, no SQL needed. We write the SQL for you, check it, and you can keep editing it in SQL Studio.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              icon={<RotateCcw />}
              disabled={!state.base}
              onClick={() => {
                run.reset();
                setState(emptyState());
                setLimitText(DEFAULT_LIMIT_TEXT);
              }}
            >
              Start over
            </Button>
            <Button variant="outline" icon={<TerminalSquare />} disabled={!sql || !settled} onClick={() => sql && openInStudio(navigate, { sql, title: "Query builder", source: "builder" })}>
              Open in SQL Studio
            </Button>
            <Button variant="primary" icon={<Play />} disabled={!canRun} loading={run.isPending} onClick={runNow} title="Check and run this query, read-only" aria-keyshortcuts="Control+Enter Meta+Enter">
              Run
              <span className="ml-0.5 hidden rounded-full bg-black/10 px-1.5 py-px text-[10px] font-medium leading-4 sm:inline" aria-hidden="true">
                {runHint}
              </span>
            </Button>
          </div>
        </div>

        {/* Side by side from xl; below that the preview follows the steps. */}
        <div className="grid gap-5 xl:grid-cols-[minmax(0,30rem)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,34rem)_minmax(0,1fr)]">
          {/* ---- steps ---- */}
          <div className="space-y-4">
            <Step step={1} title="Pick a table" hint="The table your answer comes from. You can add related tables too." done={!!state.base}>
              <label htmlFor={baseId} className="mb-1.5 block text-xs font-medium text-muted">
                Table
              </label>
              <Select id={baseId} value={state.base ?? ""} onChange={(e) => setBase(e.target.value)}>
                <option value="">Choose a table…</option>
                {snapshot.schemas.map((ns) =>
                  ns.tables.length === 0 ? null : (
                    <optgroup key={ns.name} label={ns.name}>
                      {ns.tables.map((t) => (
                        <option key={t.qualified_name} value={t.qualified_name}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                  ),
                )}
              </Select>
              {tableList.length === 0 && <p className="mt-2 text-xs text-muted">This database has no tables yet. Create or import one first.</p>}

              {state.base && (
                <div className="mt-5">
                  <SubHeading>Related tables</SubHeading>
                  {state.joins.length > 0 && (
                    <ul className="mb-3 space-y-2">
                      {state.joins.map((join) => (
                        <li key={join.table} className="flex flex-wrap items-center gap-2 rounded-xl bg-sunken/80 px-3 py-2 ring-1 ring-line/60">
                          <Select
                            wrapperClassName="w-40"
                            className="h-8 rounded-full py-0 text-xs"
                            aria-label={`How to match rows from ${join.table}`}
                            title="Only matching rows: keep a row only when both tables have it. Keep all rows: keep every row from the first table, even without a match."
                            value={join.type}
                            onChange={(e) => update((s) => ({ ...s, joins: s.joins.map((j) => (j.table === join.table ? { ...j, type: e.target.value === "left" ? "left" : "inner" } : j)) }))}
                          >
                            <option value="inner">Only matching rows</option>
                            <option value="left">Keep all rows</option>
                          </Select>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-mono text-xs font-semibold">{shortName(join.table)}</p>
                            <p className="truncate font-mono text-2xs text-muted" title={join.via}>
                              matched on {join.on.map((p) => `${shortName(p.left.table)}.${p.left.column} = ${shortName(p.right.table)}.${p.right.column}`).join(" and ")}
                            </p>
                          </div>
                          <IconButton size="sm" label={`Remove ${join.table}`} onClick={() => update((s) => prune({ ...s, joins: s.joins.filter((j) => j.table !== join.table) }))}>
                            <Trash2 aria-hidden="true" />
                          </IconButton>
                        </li>
                      ))}
                    </ul>
                  )}
                  {suggestions.length === 0 ? (
                    <p className="text-xs text-muted">
                      {state.joins.length === 0 ? "No other table is linked to this one, so there's nothing to add." : "Every linked table is already added."}
                    </p>
                  ) : (
                    <ul className="flex flex-wrap gap-2">
                      {suggestions.map((s) => (
                        <li key={s.key} className="min-w-0 max-w-full">
                          <button
                            type="button"
                            disabled={state.joins.some((j) => j.table === s.table)}
                            onClick={() => update((cur) => ({ ...cur, joins: [...cur.joins, { type: "inner", table: s.table, on: s.on, via: s.via }] }))}
                            title={s.description}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-dashed border-line-strong bg-surface px-3 py-1.5 text-left text-xs font-medium hover:border-brand hover:bg-accent-soft/60 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Plus className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                            <span className="truncate">Add {shortName(s.table)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </Step>

            <Step
              step={2}
              title="Choose columns"
              locked={locked}
              done={!locked && state.columns.length > 0}
              hint={
                locked
                  ? "Pick a table first."
                  : state.columns.length === 0 && state.joins.length === 0
                    ? "Leave everything unticked to show every column."
                    : "Tick the columns to show. Below, you can summarise them (count, average…) and rename them."
              }
            >
              {!locked && (
                <>
                  <div className="space-y-4">
                    {queryTables.map((table) => {
                      const selectedHere = new Set(state.columns.filter((c) => c.table === table.qualified_name).map((c) => c.column));
                      return (
                        <fieldset key={table.qualified_name}>
                          <legend className="mb-1.5 flex w-full items-center justify-between gap-2">
                            <span className="font-mono text-xs font-semibold">{shortName(table.qualified_name)}</span>
                            <span className="flex items-center gap-3 text-xs">
                              <button type="button" className="qf-link" onClick={() => setAllColumns(table, true)}>
                                Select all
                              </button>
                              <button type="button" className="qf-link" onClick={() => setAllColumns(table, false)}>
                                Clear
                              </button>
                            </span>
                          </legend>
                          <div className="grid grid-cols-1 gap-x-4 gap-y-1 rounded-xl bg-sunken/60 p-3 ring-1 ring-line/50 sm:grid-cols-2">
                            {table.columns.map((column) => (
                              <Checkbox
                                key={column.name}
                                checked={selectedHere.has(column.name)}
                                onChange={(e) => toggleColumn({ table: table.qualified_name, column: column.name }, e.target.checked)}
                                label={
                                  <span className="inline-flex min-w-0 items-baseline gap-1.5">
                                    <span className="truncate font-mono text-xs">{column.name}</span>
                                    <span className="truncate text-2xs text-muted">{column.type}</span>
                                  </span>
                                }
                              />
                            ))}
                          </div>
                        </fieldset>
                      );
                    })}
                  </div>

                  {state.columns.length > 0 && (
                    <div className="mt-5">
                      <SubHeading>Columns in your results, in order</SubHeading>
                      <ol className="space-y-2">
                        {state.columns.map((column, index) => {
                          const alias = column.alias.trim();
                          return (
                            <li key={column.id} className="flex flex-wrap items-center gap-1.5 rounded-xl bg-sunken/80 px-2.5 py-2 ring-1 ring-line/60">
                              <span className="min-w-[7rem] flex-1 truncate font-mono text-xs font-medium" title={`${column.table}.${column.column}`}>
                                {displayRef(column)}
                              </span>
                              <Select
                                wrapperClassName="w-[9rem]"
                                className="h-8 rounded-full py-0 text-xs"
                                aria-label={`Summary for ${displayRef(column)}`}
                                value={column.aggregate ?? ""}
                                onChange={(e) => setAggregate(column, (e.target.value || null) as Aggregate | null)}
                              >
                                <option value="">Show as is</option>
                                {aggregatesForType(typeOf(column)).map((a) => (
                                  <option key={a.value} value={a.value}>
                                    {a.label}
                                  </option>
                                ))}
                              </Select>
                              <Input
                                className="h-8 w-32 rounded-full py-0 font-mono text-xs"
                                aria-label={`Name in results for ${displayRef(column)} (optional)`}
                                placeholder="rename (optional)"
                                value={column.alias}
                                invalid={alias !== "" && !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(alias)}
                                onChange={(e) => patchColumn(column.id, { alias: e.target.value })}
                              />
                              <IconButton size="sm" label={`Move ${displayRef(column)} up`} disabled={index === 0} onClick={() => moveColumn(index, -1)}>
                                <ArrowUp aria-hidden="true" />
                              </IconButton>
                              <IconButton size="sm" label={`Move ${displayRef(column)} down`} disabled={index === state.columns.length - 1} onClick={() => moveColumn(index, 1)}>
                                <ArrowDown aria-hidden="true" />
                              </IconButton>
                              <IconButton
                                size="sm"
                                label={`Show ${displayRef(column)} once more`}
                                onClick={() =>
                                  update((s) => {
                                    const columns = [...s.columns];
                                    columns.splice(index + 1, 0, { id: uid(), table: column.table, column: column.column, aggregate: null, alias: "" });
                                    return { ...s, columns };
                                  })
                                }
                              >
                                <CopyPlus aria-hidden="true" />
                              </IconButton>
                              <IconButton size="sm" label={`Remove ${displayRef(column)}`} onClick={() => update((s) => prune({ ...s, columns: s.columns.filter((c) => c.id !== column.id) }))}>
                                <X aria-hidden="true" />
                              </IconButton>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}
                </>
              )}
            </Step>

            <Step
              step={3}
              title="Filter rows"
              locked={locked}
              done={!locked && state.filters.length > 0}
              hint={locked ? "Pick a table first." : "Optional. Keep only the rows you want. Rows must match every filter."}
            >
              {!locked && (
                <>
                  <FilterBuilder
                    columns={allColumns}
                    disabled={state.filters.length >= MAX_FILTERS}
                    disabledReason={`You can add up to ${MAX_FILTERS} filters.`}
                    onAdd={(draft) => {
                      const ref = parseColumnRefKey(draft.columnId);
                      update((s) => ({ ...s, filters: [...s.filters, { id: uid(), table: ref.table, column: ref.column, op: draft.op, ...(draft.value === undefined ? {} : { value: draft.value }) }] }));
                    }}
                  />
                  <FilterChips
                    className="mt-3"
                    chips={state.filters.map((f) => ({ key: f.id, label: displayRef(f), op: f.op, value: f.value }))}
                    onRemove={(index) => update((s) => ({ ...s, filters: s.filters.filter((_, i) => i !== index) }))}
                    onClear={() => update((s) => ({ ...s, filters: [] }))}
                  />
                </>
              )}
            </Step>

            <Step
              step={4}
              title="Group & sort"
              locked={locked}
              done={!locked && (state.groupBy.length > 0 || state.orderBy.length > 0)}
              hint={locked ? "Pick a table first." : "Optional. Group rows together, choose the order, and how many rows to show."}
            >
              {!locked && (
                <div className="space-y-5">
                  <div>
                    <SubHeading>Group by</SubHeading>
                    <p className="-mt-1 mb-2 text-xs text-muted">
                      {aggregated
                        ? "Columns you didn't summarise are grouped automatically. Add more grouping columns here if you need them."
                        : "Pick a summary (like Count) for a column in step 2 to combine rows; add grouping columns here."}
                    </p>
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="min-w-[10rem] flex-1">
                        <label htmlFor={groupId} className="sr-only">
                          Column to group by
                        </label>
                        <Select id={groupId} value={groupPick} onChange={(e) => setGroupPick(e.target.value)}>
                          <option value="">Choose a column…</option>
                          {queryTables.map((t) => (
                            <optgroup key={t.qualified_name} label={shortName(t.qualified_name)}>
                              {t.columns.map((c) => {
                                const key = columnRefKey({ table: t.qualified_name, column: c.name });
                                return (
                                  <option key={key} value={key} disabled={state.groupBy.some((g) => columnRefKey(g) === key)}>
                                    {c.name}
                                  </option>
                                );
                              })}
                            </optgroup>
                          ))}
                        </Select>
                      </div>
                      <Button
                        icon={<Plus />}
                        disabled={!groupPick}
                        onClick={() => {
                          update((s) => ({ ...s, groupBy: [...s.groupBy, parseColumnRefKey(groupPick)] }));
                          setGroupPick("");
                        }}
                      >
                        Add
                      </Button>
                    </div>
                    {state.groupBy.length > 0 && (
                      <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Grouped by">
                        {state.groupBy.map((g, index) => (
                          <li key={columnRefKey(g)} className="inline-flex items-center gap-1 rounded-full bg-accent-soft py-1 pl-3 pr-1 font-mono text-xs ring-1 ring-accent/20">
                            {displayRef(g)}
                            <button
                              type="button"
                              aria-label={`Stop grouping by ${displayRef(g)}`}
                              onClick={() => update((s) => ({ ...s, groupBy: s.groupBy.filter((_, i) => i !== index) }))}
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-fg"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div>
                    <SubHeading>Sort by</SubHeading>
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="min-w-[10rem] flex-1">
                        <label htmlFor={orderId} className="sr-only">
                          Column to sort by
                        </label>
                        <Select id={orderId} value={orderPick} onChange={(e) => setOrderPick(e.target.value)}>
                          <option value="">Choose a column…</option>
                          {aliasOptions.length > 0 && (
                            <optgroup label="Renamed columns">
                              {aliasOptions.map((a) => (
                                <option key={`a:${a}`} value={`a:${a}`}>
                                  {a}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {queryTables.map((t) => (
                            <optgroup key={t.qualified_name} label={shortName(t.qualified_name)}>
                              {t.columns.map((c) => {
                                const key = `c:${columnRefKey({ table: t.qualified_name, column: c.name })}`;
                                return (
                                  <option key={key} value={key}>
                                    {c.name}
                                  </option>
                                );
                              })}
                            </optgroup>
                          ))}
                        </Select>
                      </div>
                      <Select wrapperClassName="w-40" aria-label="Sort direction" value={orderDir} onChange={(e) => setOrderDir(e.target.value === "desc" ? "desc" : "asc")}>
                        <option value="asc">Smallest first (A→Z)</option>
                        <option value="desc">Largest first (Z→A)</option>
                      </Select>
                      <Button
                        icon={<Plus />}
                        disabled={!orderPick || state.orderBy.some((o) => o.ref === orderPick)}
                        onClick={() => {
                          update((s) => ({ ...s, orderBy: [...s.orderBy, { id: uid(), ref: orderPick, dir: orderDir }] }));
                          setOrderPick("");
                        }}
                      >
                        Add
                      </Button>
                    </div>
                    {state.orderBy.length > 0 && (
                      <ol className="mt-3 space-y-2" aria-label="Sort order">
                        {state.orderBy.map((order, index) => (
                          <li key={order.id} className="flex items-center gap-2 rounded-xl bg-sunken/80 px-3 py-1.5 ring-1 ring-line/60">
                            <span className="text-2xs tabular-nums text-muted">{index + 1}</span>
                            <span className="min-w-0 flex-1 truncate font-mono text-xs">{order.ref.startsWith("a:") ? order.ref.slice(2) : displayRef(parseColumnRefKey(order.ref.slice(2)))}</span>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={order.dir === "asc" ? <ArrowUp /> : <ArrowDown />}
                              aria-label={`Sorted ${order.dir === "asc" ? "smallest first" : "largest first"}; switch direction`}
                              onClick={() => update((s) => ({ ...s, orderBy: s.orderBy.map((o) => (o.id === order.id ? { ...o, dir: o.dir === "asc" ? "desc" : "asc" } : o)) }))}
                            >
                              {order.dir === "asc" ? "Smallest first" : "Largest first"}
                            </Button>
                            <IconButton size="sm" label="Remove this sort" onClick={() => update((s) => ({ ...s, orderBy: s.orderBy.filter((o) => o.id !== order.id) }))}>
                              <X aria-hidden="true" />
                            </IconButton>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>

                  <div className="flex flex-wrap items-end gap-5">
                    <div className="w-36">
                      <label htmlFor={limitId} className="mb-1.5 block text-xs font-semibold text-muted">
                        Most rows to show
                      </label>
                      <Input
                        id={limitId}
                        inputMode="numeric"
                        value={limitText}
                        invalid={limitInvalid}
                        aria-describedby={`${limitId}-hint`}
                        onChange={(e) => {
                          setLimitText(e.target.value);
                          const n = Number(e.target.value);
                          if (Number.isInteger(n) && n >= 1 && n <= maxLimit) update((s) => ({ ...s, limit: n }));
                        }}
                        onBlur={() => setLimitText(String(state.limit))}
                      />
                      <p id={`${limitId}-hint`} className="mt-1 text-2xs text-muted">
                        From 1 to {maxLimit}.
                      </p>
                    </div>
                    <div className="pb-6">
                      <Checkbox checked={state.distinct} onChange={(e) => update((s) => ({ ...s, distinct: e.target.checked }))} label="Hide duplicate rows" />
                    </div>
                  </div>
                </div>
              )}
            </Step>
          </div>

          {/* ---- preview and results ---- */}
          <div className="min-w-0 space-y-4 xl:sticky xl:top-0 xl:self-start">
            <section className="qf-card" aria-label="SQL preview">
              <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold leading-6">SQL preview</h2>
                  <p className="mt-0.5 text-xs text-muted">Updates live as you choose. This is exactly what will run.</p>
                </div>
                <div className="flex items-center gap-2">
                  {(built.isFetching || (!!request && request !== debouncedRequest)) && <Spinner size="sm" label="Updating…" />}
                  {!locked && shownPolicy && problems.length === 0 && !built.isError && <StatusPill status={shownPolicy.status} />}
                </div>
              </header>
              <div className="space-y-3 px-5 pb-5 pt-4">
                {locked ? (
                  <div className="rounded-xl border border-dashed border-line-strong px-4 py-8 text-center">
                    <p className="text-sm font-semibold text-fg">Pick a table to start</p>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-muted">
                      {tableList.length === 0 ? "This database has no tables yet." : "Your SQL appears here as you pick columns, filters and sorting. Nothing runs until you press Run."}
                    </p>
                  </div>
                ) : problems.length > 0 ? (
                  <ul className="space-y-1 rounded-xl bg-warning-soft px-3.5 py-2.5 text-sm text-fg ring-1 ring-warning/20" role="status">
                    {problems.map((p, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                        {p.message}
                      </li>
                    ))}
                  </ul>
                ) : built.isError ? (
                  <ErrorBanner error={built.error} title="We couldn't build this query" onRetry={() => void built.refetch()} />
                ) : built.data ? (
                  <>
                    <div className={settled ? undefined : "opacity-60"}>
                      <CodeBlock code={built.data.sql} language="sql" maxHeight={300} />
                    </div>
                    {built.data.warnings.length > 0 && (
                      <ul className="space-y-1 text-xs text-muted" aria-label="Notes about this query">
                        {built.data.warnings.map((w, i) => (
                          <li key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                            {plainLanguage(w)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <div className="space-y-2" aria-busy="true">
                    <span className="sr-only">Writing the SQL…</span>
                    <Skeleton className="h-4 w-1/2" />
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-4 w-2/5" />
                  </div>
                )}
              </div>
            </section>

            {!locked && problems.length === 0 && !built.isError && (
              <ValidationPanel
                compact
                policy={shownPolicy}
                loading={!built.data && built.isPending}
                title={run.data && !resultStale ? "Safety check (when it ran)" : "Safety check"}
                className="shadow-card"
              />
            )}

            <section className="qf-card" aria-label="Results">
              <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold leading-6">Results</h2>
                  <p className="mt-0.5 text-xs text-muted">
                    {run.data?.result ? `${pluralize(run.data.result.row_count, "row")} in ${formatDuration(run.data.result.duration_ms)}` : "Runs read-only: looking never changes your data."}
                  </p>
                </div>
                {resultStale && run.data?.result && (
                  <p className="flex items-center gap-1.5 rounded-full bg-warning-soft px-3 py-1 text-xs text-fg ring-1 ring-warning/20" role="status">
                    <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                    You changed the query. Run again to refresh.
                  </p>
                )}
              </header>
              <div className="px-5 pb-5 pt-4">
                {run.isPending ? (
                  <div aria-busy="true">
                    <span className="sr-only">Running your query…</span>
                    <SkeletonRows rows={5} />
                  </div>
                ) : run.isError ? (
                  <ErrorBanner error={run.error} title="The query didn't run" onRetry={canRun ? runNow : undefined} />
                ) : run.data?.result ? (
                  <ResultGrid
                    columns={run.data.result.columns}
                    rows={run.data.result.rows}
                    rowCount={run.data.result.row_count}
                    truncated={run.data.result.truncated}
                    truncationReason={run.data.result.truncation_reason}
                    durationMs={run.data.result.duration_ms}
                    exportFileName="query-builder"
                    maxHeight={460}
                  />
                ) : run.data ? (
                  <p role="alert" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm text-fg ring-1 ring-danger/20">
                    This query isn't allowed to run as a read-only query. The safety check above explains why.
                  </p>
                ) : (
                  <div className="flex flex-col items-center rounded-xl border border-dashed border-line-strong px-4 py-8 text-center">
                    <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
                      <Play className="h-5 w-5" />
                    </span>
                    <p className="text-sm font-semibold text-fg">Not run yet</p>
                    <p className="mt-1 max-w-sm text-xs text-muted">{locked ? "Pick a table in step 1, then press Run to see the rows." : "Press Run to check the query again and see the rows."}</p>
                    <Button variant="primary" className="mt-4" icon={<Play />} disabled={!canRun} onClick={runNow}>
                      Run
                    </Button>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

const DEFAULT_LIMIT_TEXT = "100";

function BuilderLoader({ connectionId }: { connectionId: string }) {
  const schema = useSchema(connectionId);
  if (schema.isPending)
    return (
      <div className="mx-auto w-full max-w-[1600px] space-y-4 px-4 py-6 sm:px-6 lg:px-8" aria-busy="true">
        <span className="sr-only">Loading your tables…</span>
        <Skeleton className="h-9 w-64 rounded-full" />
        <Skeleton className="h-4 w-96 max-w-full" />
        <div className="grid gap-5 xl:grid-cols-[30rem_1fr]">
          <Skeleton className="h-64 rounded-2xl" />
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      </div>
    );
  if (schema.isError) return <ErrorState error={schema.error} title="We couldn't load your tables" onRetry={() => void schema.refetch()} className="h-full" />;
  // Remount when the schema version changes so a stored definition is re-checked against it.
  return <Builder key={`${connectionId}:${schema.data.version}`} connectionId={connectionId} snapshot={schema.data} />;
}

export default function QueryBuilderPage() {
  useDocumentTitle("Query builder");
  return <ConnectionGate>{(connectionId) => <BuilderLoader connectionId={connectionId} />}</ConnectionGate>;
}
