// Pure state model of the visual query builder (F-018). The browser only describes the query;
// the SQL text is always produced and validated by POST /query-builder/sql.
import type { Aggregate, BuilderColumnRef, BuilderFilter, BuilderJoin, BuilderOrder, QueryBuilderRequest, SchemaSnapshot, SchemaTable } from "@/lib/api/types";
import { allTables } from "@/lib/schema";
import { kindOfType } from "../data-browser/values";

export interface OutputColumn extends BuilderColumnRef {
  id: string;
  aggregate: Aggregate | null;
  alias: string;
}

export interface JoinState extends BuilderJoin {
  /** Constraint the join was suggested from (display only). */
  via: string;
}

export interface FilterState extends BuilderFilter {
  id: string;
}

export interface OrderState {
  id: string;
  /** "a:<alias>" for an output alias, "c:<table>|<column>" for a column. */
  ref: string;
  dir: "asc" | "desc";
}

export interface BuilderState {
  base: string | null;
  distinct: boolean;
  columns: OutputColumn[];
  joins: JoinState[];
  filters: FilterState[];
  groupBy: BuilderColumnRef[];
  orderBy: OrderState[];
  limit: number;
}

export const DEFAULT_LIMIT = 100;

export function emptyState(base: string | null = null): BuilderState {
  return { base, distinct: false, columns: [], joins: [], filters: [], groupBy: [], orderBy: [], limit: DEFAULT_LIMIT };
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

export const AGGREGATES: { value: Aggregate; label: string; numericOnly: boolean }[] = [
  { value: "count", label: "Count", numericOnly: false },
  { value: "count_distinct", label: "Count unique", numericOnly: false },
  { value: "sum", label: "Total (sum)", numericOnly: true },
  { value: "avg", label: "Average", numericOnly: true },
  { value: "min", label: "Lowest", numericOnly: false },
  { value: "max", label: "Highest", numericOnly: false },
];

export function aggregatesForType(type: string | undefined): typeof AGGREGATES {
  const kind = kindOfType(type);
  const numeric = kind === "integer" || kind === "number";
  return AGGREGATES.filter((a) => !a.numericOnly || numeric);
}

export const ALIAS_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

export function columnRefKey(ref: BuilderColumnRef): string {
  return `${ref.table}|${ref.column}`;
}

export function parseColumnRefKey(key: string): BuilderColumnRef {
  const index = key.indexOf("|");
  return { table: key.slice(0, index), column: key.slice(index + 1) };
}

/** Tables currently in the query: the base table followed by the joined tables. */
export function tablesInQuery(state: BuilderState): string[] {
  return state.base ? [state.base, ...state.joins.map((j) => j.table)] : [];
}

export function tableMap(snapshot: SchemaSnapshot | undefined): Map<string, SchemaTable> {
  return new Map(allTables(snapshot).map((t) => [t.qualified_name, t]));
}

/** Suggests "avg_cgpa" style aliases that do not collide with existing ones. */
export function suggestAlias(aggregate: Aggregate, column: string, taken: Set<string>): string {
  const base = `${aggregate}_${column}`.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 55);
  let alias = base;
  let n = 2;
  while (taken.has(alias)) {
    alias = `${base}_${n}`;
    n += 1;
  }
  return alias;
}

export interface JoinSuggestion {
  key: string;
  table: string;
  via: string;
  on: BuilderJoin["on"];
  /** "students.department_id = departments.department_id" */
  description: string;
}

function shortName(qualified: string): string {
  return qualified.startsWith("public.") ? qualified.slice("public.".length) : qualified;
}

/** Joins that follow a foreign key between a table already in the query and one that is not. */
export function joinSuggestions(state: BuilderState, tables: Map<string, SchemaTable>): JoinSuggestion[] {
  const inQuery = new Set(tablesInQuery(state));
  const out: JoinSuggestion[] = [];
  const describe = (on: BuilderJoin["on"]) => on.map((p) => `${shortName(p.left.table)}.${p.left.column} = ${shortName(p.right.table)}.${p.right.column}`).join(" AND ");

  for (const name of inQuery) {
    const table = tables.get(name);
    if (!table) continue;
    // Outgoing: this table references another one.
    for (const fk of table.foreign_keys) {
      const target = `${fk.ref_schema}.${fk.ref_table}`;
      if (inQuery.has(target) || !tables.has(target)) continue;
      const on = fk.columns.map((column, i) => ({ left: { table: name, column }, right: { table: target, column: fk.ref_columns[i] ?? "" } }));
      out.push({ key: `${name}>${fk.name}`, table: target, via: fk.name, on, description: describe(on) });
    }
  }
  // Incoming: another table references one in the query.
  for (const [name, table] of tables) {
    if (inQuery.has(name)) continue;
    for (const fk of table.foreign_keys) {
      const target = `${fk.ref_schema}.${fk.ref_table}`;
      if (!inQuery.has(target)) continue;
      const on = fk.columns.map((column, i) => ({ left: { table: target, column: fk.ref_columns[i] ?? "" }, right: { table: name, column } }));
      out.push({ key: `${name}<${fk.name}`, table: name, via: fk.name, on, description: describe(on) });
    }
  }
  return out;
}

/** Drops everything that refers to a table no longer in the query (after a join is removed or the base changes). */
export function prune(state: BuilderState): BuilderState {
  // A join survives only while the tables its ON clause starts from are still present.
  const kept: JoinState[] = [];
  const present = new Set<string>(state.base ? [state.base] : []);
  for (const join of state.joins) {
    if (join.on.every((pair) => present.has(pair.left.table))) {
      kept.push(join);
      present.add(join.table);
    }
  }
  const columns = state.columns.filter((c) => present.has(c.table));
  const aliases = new Set(columns.map((c) => c.alias.trim()).filter(Boolean));
  return {
    ...state,
    joins: kept,
    columns,
    filters: state.filters.filter((f) => present.has(f.table)),
    groupBy: state.groupBy.filter((g) => present.has(g.table)),
    orderBy: state.orderBy.filter((o) => (o.ref.startsWith("a:") ? aliases.has(o.ref.slice(2)) : present.has(parseColumnRefKey(o.ref.slice(2)).table))),
  };
}

export interface BuilderProblem {
  message: string;
}

/** Things the server would reject with 400; shown as guidance instead of sending the request. */
export function findProblems(state: BuilderState): BuilderProblem[] {
  const problems: BuilderProblem[] = [];
  if (!state.base) return problems;
  if (state.joins.length > 0 && state.columns.length === 0) problems.push({ message: "Pick at least one column in step 2. When you add related tables, choose which columns to show." });
  const seen = new Set<string>();
  for (const column of state.columns) {
    const alias = column.alias.trim();
    if (!alias) continue;
    if (!ALIAS_PATTERN.test(alias)) problems.push({ message: `The column name "${alias}" can't be used. Use letters, digits and underscores, starting with a letter or underscore.` });
    else if (seen.has(alias.toLowerCase())) problems.push({ message: `The column name "${alias}" is used more than once.` });
    seen.add(alias.toLowerCase());
  }
  if (!Number.isInteger(state.limit) || state.limit < 1) problems.push({ message: "The row limit must be a whole number of at least 1." });
  return problems;
}

export function toRequest(state: BuilderState, connectionId: string): QueryBuilderRequest | null {
  if (!state.base) return null;
  const aliases = new Set(state.columns.map((c) => c.alias.trim()).filter(Boolean));
  const orderBy: BuilderOrder[] = [];
  for (const order of state.orderBy) {
    if (order.ref.startsWith("a:")) {
      const alias = order.ref.slice(2);
      if (aliases.has(alias)) orderBy.push({ alias, dir: order.dir });
    } else {
      orderBy.push({ ...parseColumnRefKey(order.ref.slice(2)), dir: order.dir });
    }
  }
  return {
    connection_id: connectionId,
    base_table: state.base,
    distinct: state.distinct,
    columns: state.columns.map((c) => ({ table: c.table, column: c.column, aggregate: c.aggregate, alias: c.alias.trim() || null })),
    joins: state.joins.map((j) => ({ type: j.type, table: j.table, on: j.on })),
    filters: state.filters.map((f) => (f.value === undefined ? { table: f.table, column: f.column, op: f.op } : { table: f.table, column: f.column, op: f.op, value: f.value })),
    group_by: state.groupBy.map((g) => ({ table: g.table, column: g.column })),
    order_by: orderBy,
    limit: state.limit,
  };
}

/** True when a restored state still fits the current schema snapshot. */
export function isValidFor(state: BuilderState, tables: Map<string, SchemaTable>): boolean {
  if (!state.base) return true;
  const has = (ref: BuilderColumnRef) => !!tables.get(ref.table)?.columns.some((c) => c.name === ref.column);
  if (!tables.has(state.base)) return false;
  if (!state.joins.every((j) => tables.has(j.table) && j.on.every((p) => has(p.left) && has(p.right)))) return false;
  if (!state.columns.every(has) || !state.filters.every(has) || !state.groupBy.every(has)) return false;
  return state.orderBy.every((o) => o.ref.startsWith("a:") || has(parseColumnRefKey(o.ref.slice(2))));
}

const STORAGE_PREFIX = "qf.query-builder.state.";

/** The builder definition (never results) is kept for the browser session so a trip to SQL Studio and back does not lose it. */
export function loadState(connectionId: string): BuilderState | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_PREFIX + connectionId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BuilderState> | null;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.columns) || !Array.isArray(parsed.joins)) return null;
    return { ...emptyState(), ...parsed } as BuilderState;
  } catch {
    return null;
  }
}

export function saveState(connectionId: string, state: BuilderState): void {
  try {
    window.sessionStorage.setItem(STORAGE_PREFIX + connectionId, JSON.stringify(state));
  } catch {
    // ignore
  }
}
