// Visual query builder (F-018). Mounted by the shell at /builder/*.
// The browser describes the query (tables, joins, columns, filters, grouping, order, limit); the SQL text
// comes from POST /query-builder/sql and runs through /sql/validate + /sql/execute like any other query.
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, Blocks, CopyPlus, Play, Plus, RotateCcw, TerminalSquare, Trash2, X } from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  CodeBlock,
  EmptyState,
  ErrorBanner,
  ErrorState,
  IconButton,
  Input,
  LoadingBlock,
  ResultGrid,
  Select,
  Spinner,
  ValidationPanel,
} from "@/components";
import { buildQuery, executeSql, validateSql } from "@/lib/api/endpoints";
import type { Aggregate, BuilderColumnRef, ExecuteResult, PolicyResult, QueryBuilderRequest, SchemaSnapshot, SchemaTable } from "@/lib/api/types";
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

function Section({ step, title, hint, children }: { step: number; title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface shadow-card">
      <header className="border-b border-line px-4 py-2.5">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft text-2xs font-semibold text-accent" aria-hidden="true">
            {step}
          </span>
          {title}
        </h2>
        {hint !== undefined && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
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

  // ---- server-generated SQL -------------------------------------------------------------------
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

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          runNow();
        }
      }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3 sm:px-6">
        <div className="min-w-0">
          <h1 className="text-lg leading-6">Query builder</h1>
          <p className="text-xs text-muted">Pick tables, columns and conditions. The SQL is generated and validated by the server, and stays editable in SQL Studio.</p>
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
            Reset
          </Button>
          <Button icon={<TerminalSquare />} disabled={!sql || !settled} onClick={() => sql && openInStudio(navigate, { sql, title: "Query builder", source: "builder" })}>
            Open in SQL Studio
          </Button>
          <Button variant="primary" icon={<Play />} disabled={!canRun} loading={run.isPending} onClick={runNow} title="Validate and run (Ctrl+Enter)">
            Run
          </Button>
        </div>
      </header>

      {/* Side by side only from xl: below that the output pane would be too narrow for SQL and results. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden">
        {/* ---- definition ---- */}
        <div className="w-full shrink-0 space-y-4 border-b border-line p-4 xl:w-[30rem] xl:overflow-y-auto xl:border-b-0 xl:border-r 2xl:w-[34rem]">
          <Section step={1} title="Table" hint="The table the query starts from.">
            <label htmlFor={baseId} className="sr-only">
              Base table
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
          </Section>

          {state.base && (
            <>
              <Section step={2} title="Joins" hint="Suggested from foreign keys between the tables in the query and the rest of the schema.">
                {state.joins.length > 0 && (
                  <ul className="mb-3 space-y-2">
                    {state.joins.map((join) => (
                      <li key={join.table} className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-sunken/60 px-2.5 py-2">
                        <Select
                          wrapperClassName="w-28"
                          aria-label={`Join type for ${join.table}`}
                          value={join.type}
                          onChange={(e) => update((s) => ({ ...s, joins: s.joins.map((j) => (j.table === join.table ? { ...j, type: e.target.value === "left" ? "left" : "inner" } : j)) }))}
                        >
                          <option value="inner">Inner join</option>
                          <option value="left">Left join</option>
                        </Select>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-mono text-xs font-medium">{shortName(join.table)}</p>
                          <p className="truncate font-mono text-2xs text-muted" title={join.via}>
                            on {join.on.map((p) => `${shortName(p.left.table)}.${p.left.column} = ${shortName(p.right.table)}.${p.right.column}`).join(" and ")}
                          </p>
                        </div>
                        <IconButton
                          size="sm"
                          label={`Remove join to ${join.table}`}
                          onClick={() => update((s) => prune({ ...s, joins: s.joins.filter((j) => j.table !== join.table) }))}
                        >
                          <Trash2 aria-hidden="true" />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                )}
                {suggestions.length === 0 ? (
                  <p className="text-xs text-muted">
                    {state.joins.length === 0 ? "No foreign keys connect this table to another one, so there is nothing to join." : "Every related table is already joined."}
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {suggestions.map((s) => (
                      <li key={s.key}>
                        <button
                          type="button"
                          disabled={state.joins.some((j) => j.table === s.table)}
                          onClick={() => update((cur) => ({ ...cur, joins: [...cur.joins, { type: "inner", table: s.table, on: s.on, via: s.via }] }))}
                          className="flex w-full items-center gap-2 rounded-md border border-dashed border-line-strong px-2.5 py-1.5 text-left hover:border-accent hover:bg-accent-soft/50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                          <span className="min-w-0">
                            <span className="block truncate font-mono text-xs font-medium">Join {shortName(s.table)}</span>
                            <span className="block truncate font-mono text-2xs text-muted">{s.description}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section
                step={3}
                title="Columns"
                hint={state.columns.length === 0 && state.joins.length === 0 ? "Nothing ticked means every column of the table (SELECT *)." : "Tick the columns to return, then adjust aggregates and aliases below."}
              >
                <div className="space-y-3">
                  {queryTables.map((table) => {
                    const selectedHere = new Set(state.columns.filter((c) => c.table === table.qualified_name).map((c) => c.column));
                    return (
                      <fieldset key={table.qualified_name}>
                        <legend className="mb-1 flex w-full items-center justify-between gap-2">
                          <span className="font-mono text-xs font-medium">{shortName(table.qualified_name)}</span>
                          <span className="flex items-center gap-2 text-xs">
                            <button type="button" className="qf-link" onClick={() => setAllColumns(table, true)}>
                              All
                            </button>
                            <button type="button" className="qf-link" onClick={() => setAllColumns(table, false)}>
                              None
                            </button>
                          </span>
                        </legend>
                        <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                          {table.columns.map((column) => (
                            <Checkbox
                              key={column.name}
                              checked={selectedHere.has(column.name)}
                              onChange={(e) => toggleColumn({ table: table.qualified_name, column: column.name }, e.target.checked)}
                              label={
                                <span className="inline-flex min-w-0 items-baseline gap-1.5">
                                  <span className="truncate font-mono text-xs">{column.name}</span>
                                  <span className="truncate text-2xs text-subtle">{column.type}</span>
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
                  <div className="mt-4">
                    <p className="mb-1.5 text-xs font-medium text-muted">Output columns, in order</p>
                    <ol className="space-y-1.5">
                      {state.columns.map((column, index) => {
                        const alias = column.alias.trim();
                        return (
                          <li key={column.id} className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-sunken/60 px-2 py-1.5">
                            <span className="min-w-[7rem] flex-1 truncate font-mono text-xs" title={`${column.table}.${column.column}`}>
                              {displayRef(column)}
                            </span>
                            <Select
                              wrapperClassName="w-[8.5rem]"
                              className="h-7 py-0 text-xs"
                              aria-label={`Aggregate for ${displayRef(column)}`}
                              value={column.aggregate ?? ""}
                              onChange={(e) => setAggregate(column, (e.target.value || null) as Aggregate | null)}
                            >
                              <option value="">No aggregate</option>
                              {aggregatesForType(typeOf(column)).map((a) => (
                                <option key={a.value} value={a.value}>
                                  {a.label}
                                </option>
                              ))}
                            </Select>
                            <Input
                              className="h-7 w-28 py-0 font-mono text-xs"
                              aria-label={`Alias for ${displayRef(column)}`}
                              placeholder="alias"
                              value={column.alias}
                              invalid={alias !== "" && !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(alias)}
                              onChange={(e) => patchColumn(column.id, { alias: e.target.value })}
                            />
                            <IconButton size="sm" label="Move up" disabled={index === 0} onClick={() => moveColumn(index, -1)}>
                              <ArrowUp aria-hidden="true" />
                            </IconButton>
                            <IconButton size="sm" label="Move down" disabled={index === state.columns.length - 1} onClick={() => moveColumn(index, 1)}>
                              <ArrowDown aria-hidden="true" />
                            </IconButton>
                            <IconButton
                              size="sm"
                              label={`Add another output of ${displayRef(column)}`}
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
              </Section>

              <Section step={4} title="Filters" hint="Conditions are combined with AND.">
                <FilterBuilder
                  columns={allColumns}
                  disabled={state.filters.length >= MAX_FILTERS}
                  disabledReason={`At most ${MAX_FILTERS} filters.`}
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
              </Section>

              <Section
                step={5}
                title="Group by"
                hint={
                  aggregated
                    ? "Output columns without an aggregate are grouped automatically. Add extra grouping columns here if needed."
                    : "Choose an aggregate on an output column to summarise rows; grouping columns can be added here."
                }
              >
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[10rem] flex-1">
                    <label htmlFor={groupId} className="mb-1 block text-xs font-medium text-muted">
                      Column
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
                  <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Group by columns">
                    {state.groupBy.map((g, index) => (
                      <li key={columnRefKey(g)} className="inline-flex items-center gap-1 rounded-full border border-line bg-sunken py-0.5 pl-2.5 pr-1 font-mono text-xs">
                        {displayRef(g)}
                        <button
                          type="button"
                          aria-label={`Remove grouping by ${displayRef(g)}`}
                          onClick={() => update((s) => ({ ...s, groupBy: s.groupBy.filter((_, i) => i !== index) }))}
                          className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-fg"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section step={6} title="Sort and limit">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[10rem] flex-1">
                    <label htmlFor={orderId} className="mb-1 block text-xs font-medium text-muted">
                      Order by
                    </label>
                    <Select id={orderId} value={orderPick} onChange={(e) => setOrderPick(e.target.value)}>
                      <option value="">Choose a column or alias…</option>
                      {aliasOptions.length > 0 && (
                        <optgroup label="Output aliases">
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
                  <Select wrapperClassName="w-32" aria-label="Sort direction" value={orderDir} onChange={(e) => setOrderDir(e.target.value === "desc" ? "desc" : "asc")}>
                    <option value="asc">Ascending</option>
                    <option value="desc">Descending</option>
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
                  <ol className="mt-3 space-y-1.5" aria-label="Sort order">
                    {state.orderBy.map((order, index) => (
                      <li key={order.id} className="flex items-center gap-2 rounded-md border border-line bg-sunken/60 px-2.5 py-1.5">
                        <span className="text-2xs tabular-nums text-subtle">{index + 1}</span>
                        <span className="min-w-0 flex-1 truncate font-mono text-xs">{order.ref.startsWith("a:") ? order.ref.slice(2) : displayRef(parseColumnRefKey(order.ref.slice(2)))}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={order.dir === "asc" ? <ArrowUp /> : <ArrowDown />}
                          aria-label={`Sorted ${order.dir === "asc" ? "ascending" : "descending"}; switch direction`}
                          onClick={() => update((s) => ({ ...s, orderBy: s.orderBy.map((o) => (o.id === order.id ? { ...o, dir: o.dir === "asc" ? "desc" : "asc" } : o)) }))}
                        >
                          {order.dir === "asc" ? "Asc" : "Desc"}
                        </Button>
                        <IconButton size="sm" label="Remove sort" onClick={() => update((s) => ({ ...s, orderBy: s.orderBy.filter((o) => o.id !== order.id) }))}>
                          <X aria-hidden="true" />
                        </IconButton>
                      </li>
                    ))}
                  </ol>
                )}

                <div className="mt-4 flex flex-wrap items-end gap-4">
                  <div className="w-32">
                    <label htmlFor={limitId} className="mb-1 block text-xs font-medium text-muted">
                      Limit (1-{maxLimit})
                    </label>
                    <Input
                      id={limitId}
                      inputMode="numeric"
                      value={limitText}
                      invalid={limitInvalid}
                      onChange={(e) => {
                        setLimitText(e.target.value);
                        const n = Number(e.target.value);
                        if (Number.isInteger(n) && n >= 1 && n <= maxLimit) update((s) => ({ ...s, limit: n }));
                      }}
                      onBlur={() => setLimitText(String(state.limit))}
                    />
                  </div>
                  <div className="pb-2">
                    <Checkbox checked={state.distinct} onChange={(e) => update((s) => ({ ...s, distinct: e.target.checked }))} label="Distinct rows only" />
                  </div>
                </div>
              </Section>
            </>
          )}
        </div>

        {/* ---- output ---- */}
        <div className="min-w-0 flex-1 space-y-4 p-4 xl:overflow-y-auto">
          {!state.base ? (
            <EmptyState
              className="h-full min-h-[280px]"
              icon={<Blocks />}
              title="Choose a table to start"
              description={
                tableList.length === 0 ? "The connected database has no tables yet." : "The generated SQL appears here as you pick columns, joins and filters. Nothing runs until you press Run."
              }
            />
          ) : (
            <>
              <section className="rounded-lg border border-line bg-surface shadow-card" aria-label="Generated SQL">
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
                  <h2 className="text-sm font-semibold">Generated SQL</h2>
                  <div className="flex items-center gap-2 text-xs text-muted">
                    {(built.isFetching || (!!request && request !== debouncedRequest)) && <Spinner size="sm" label="Updating…" />}
                    <Badge>built by the server</Badge>
                  </div>
                </header>
                <div className="space-y-3 p-4">
                  {problems.length > 0 ? (
                    <ul className="space-y-1 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-fg" role="status">
                      {problems.map((p, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                          {p.message}
                        </li>
                      ))}
                    </ul>
                  ) : built.isError ? (
                    <ErrorBanner error={built.error} title="The server could not build this query" onRetry={() => void built.refetch()} />
                  ) : built.data ? (
                    <>
                      <div className={settled ? undefined : "opacity-60"}>
                        <CodeBlock code={built.data.sql} language="sql" maxHeight={300} />
                      </div>
                      {built.data.warnings.length > 0 && (
                        <ul className="space-y-1 text-xs text-muted" aria-label="Builder notes">
                          {built.data.warnings.map((w, i) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                              {w}
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  ) : (
                    <LoadingBlock label="Building SQL…" className="min-h-[96px]" />
                  )}
                </div>
              </section>

              {problems.length === 0 && !built.isError && (
                <ValidationPanel
                  compact
                  policy={run.data && !resultStale ? run.data.policy : (built.data?.policy ?? null)}
                  loading={!built.data && built.isPending}
                  title={run.data && !resultStale ? "Server validation (at run time)" : "Server validation"}
                />
              )}

              <section aria-label="Results">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Results</h2>
                  {resultStale && run.data?.result && (
                    <p className="flex items-center gap-1.5 text-xs text-warning" role="status">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      The query changed since these rows were fetched. Run again to refresh.
                    </p>
                  )}
                </div>
                {run.isPending ? (
                  <ResultGrid columns={[]} rows={[]} loading />
                ) : run.isError ? (
                  <ErrorBanner error={run.error} title="The query did not run" onRetry={canRun ? runNow : undefined} />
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
                  <p role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm text-fg">
                    The server did not allow this statement to run as a read query. See the validation details above.
                  </p>
                ) : (
                  <div className="rounded-lg border border-dashed border-line-strong">
                    <EmptyState
                      icon={<Play />}
                      title="Not run yet"
                      description="Run validates the generated SQL again and executes it with the read-only database role."
                      action={
                        <Button variant="primary" icon={<Play />} disabled={!canRun} onClick={runNow}>
                          Run
                        </Button>
                      }
                    />
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const DEFAULT_LIMIT_TEXT = "100";

function BuilderLoader({ connectionId }: { connectionId: string }) {
  const schema = useSchema(connectionId);
  if (schema.isPending) return <LoadingBlock label="Loading schema…" className="h-full" />;
  if (schema.isError) return <ErrorState error={schema.error} title="Could not load the schema" onRetry={() => void schema.refetch()} className="h-full" />;
  // Remount when the schema version changes so a stored definition is re-checked against it.
  return <Builder key={`${connectionId}:${schema.data.version}`} connectionId={connectionId} snapshot={schema.data} />;
}

export default function QueryBuilderPage() {
  useDocumentTitle("Query builder");
  return <ConnectionGate>{(connectionId) => <BuilderLoader connectionId={connectionId} />}</ConnectionGate>;
}
