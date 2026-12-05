// Diagram model + layered auto layout shared by the live schema ERD and the Image-to-SQL proposal canvas.
import type { SchemaSnapshot, SchemaTable } from "@/lib/api/types";

export interface DiagramColumn {
  name: string;
  type: string;
  pk: boolean;
  fk: boolean;
  nullable: boolean;
  unique?: boolean;
  /** Low-confidence (proposals) - highlighted. */
  low?: boolean;
}

export interface DiagramTable {
  id: string;
  /** Name shown in the header (table name). */
  title: string;
  /** Small prefix, normally the schema. */
  schema?: string;
  /** Right-aligned header note (row estimate, confidence...). */
  note?: string;
  columns: DiagramColumn[];
  low?: boolean;
}

/** A relationship drawn from the referenced ("one") table to the referencing ("many") table. */
export interface DiagramLink {
  id: string;
  from: string;
  fromColumn: string | null;
  to: string;
  toColumn: string | null;
  label: string;
  low?: boolean;
  /** Tooltip / accessible description. */
  title?: string;
}

export const NODE_WIDTH = 248;
export const HEADER_HEIGHT = 38;
export const ROW_HEIGHT = 24;
export const NODE_PADDING_BOTTOM = 6;
const EMPTY_ROW_HEIGHT = 28;
const GAP_X = 120;
const GAP_Y = 36;

export function nodeHeight(table: DiagramTable): number {
  const body = table.columns.length > 0 ? table.columns.length * ROW_HEIGHT : EMPTY_ROW_HEIGHT;
  return HEADER_HEIGHT + body + NODE_PADDING_BOTTOM;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Layered left-to-right layout: tables that reference nothing sit in the first column, each
 * referencing table one column right of its deepest parent. Rows inside a column follow the average
 * position of their parents so connected tables stay close. Cycles and self references are tolerated.
 */
export function layoutDiagram(tables: DiagramTable[], links: DiagramLink[]): Record<string, Point> {
  const ids = new Set(tables.map((t) => t.id));
  const parents = new Map<string, Set<string>>();
  for (const t of tables) parents.set(t.id, new Set());
  for (const link of links) {
    if (link.from === link.to || !ids.has(link.from) || !ids.has(link.to)) continue;
    parents.get(link.to)?.add(link.from);
  }

  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  function depth(id: string): number {
    const known = layer.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // cycle: break here
    visiting.add(id);
    let d = 0;
    for (const p of parents.get(id) ?? []) d = Math.max(d, depth(p) + 1);
    visiting.delete(id);
    layer.set(id, d);
    return d;
  }
  for (const t of tables) depth(t.id);

  const columns: DiagramTable[][] = [];
  for (const t of tables) {
    const d = layer.get(t.id) ?? 0;
    (columns[d] ??= []).push(t);
  }

  // Unconnected tables would all pile into the first column; wrap long columns into several.
  const MAX_PER_COLUMN = 6;
  const wrapped: DiagramTable[][] = [];
  for (const column of columns) {
    if (!column) continue;
    for (let i = 0; i < column.length; i += MAX_PER_COLUMN) wrapped.push(column.slice(i, i + MAX_PER_COLUMN));
  }

  const positions: Record<string, Point> = {};
  const centerY = new Map<string, number>();
  wrapped.forEach((column, columnIndex) => {
    const ordered = [...column].sort((a, b) => {
      const ka = barycenter(a.id);
      const kb = barycenter(b.id);
      if (ka !== kb) return ka - kb;
      return a.title.localeCompare(b.title);
    });
    const total = ordered.reduce((sum, t) => sum + nodeHeight(t), 0) + GAP_Y * Math.max(0, ordered.length - 1);
    let y = -total / 2;
    for (const t of ordered) {
      const h = nodeHeight(t);
      positions[t.id] = { x: columnIndex * (NODE_WIDTH + GAP_X), y: Math.round(y) };
      centerY.set(t.id, y + h / 2);
      y += h + GAP_Y;
    }
  });

  function barycenter(id: string): number {
    const ps = [...(parents.get(id) ?? [])].filter((p) => centerY.has(p));
    if (ps.length === 0) return 0;
    return ps.reduce((sum, p) => sum + (centerY.get(p) ?? 0), 0) / ps.length;
  }

  return positions;
}

/** Changes whenever the set of tables, their sizes or their links change (triggers a re-layout). */
export function diagramSignature(tables: DiagramTable[], links: DiagramLink[]): string {
  return `${tables.map((t) => `${t.id}:${t.columns.length}`).join("|")}#${links.map((l) => `${l.from}>${l.to}`).join("|")}`;
}

function shortType(type: string): string {
  return type
    .replace("character varying", "varchar")
    .replace("timestamp with time zone", "timestamptz")
    .replace("timestamp without time zone", "timestamp")
    .replace("double precision", "double");
}

function rowNote(table: SchemaTable): string | undefined {
  if (table.kind === "view") return "view";
  if (table.row_estimate === null || table.row_estimate < 0) return undefined;
  return `${new Intl.NumberFormat().format(table.row_estimate)} rows`;
}

/** Live schema snapshot -> diagram (only the given schemas; links to hidden tables are dropped). */
export function snapshotToDiagram(snapshot: SchemaSnapshot | undefined, visibleSchemas: Set<string>): { tables: DiagramTable[]; links: DiagramLink[] } {
  if (!snapshot) return { tables: [], links: [] };
  const source = snapshot.schemas.filter((ns) => visibleSchemas.has(ns.name)).flatMap((ns) => ns.tables);
  const visible = new Set(source.map((t) => t.qualified_name));
  const tables: DiagramTable[] = source.map((t) => ({
    id: t.qualified_name,
    title: t.name,
    schema: t.schema,
    note: rowNote(t),
    columns: t.columns.map((c) => ({ name: c.name, type: shortType(c.type), pk: c.is_primary_key, fk: c.is_foreign_key, nullable: c.nullable, unique: c.is_unique })),
  }));
  const links: DiagramLink[] = [];
  for (const t of source) {
    for (const fk of t.foreign_keys) {
      const parent = `${fk.ref_schema}.${fk.ref_table}`;
      if (!visible.has(parent)) continue;
      const column = fk.columns[0] ?? null;
      const unique = fk.columns.length === 1 && !!t.columns.find((c) => c.name === column)?.is_unique;
      links.push({
        id: `${t.qualified_name}:${fk.name}`,
        from: parent,
        fromColumn: fk.ref_columns[0] ?? null,
        to: t.qualified_name,
        toColumn: column,
        label: unique ? "1 : 1" : "1 : N",
        title: `${t.qualified_name} (${fk.columns.join(", ")}) references ${parent} (${fk.ref_columns.join(", ")})`,
      });
    }
  }
  return { tables, links };
}
