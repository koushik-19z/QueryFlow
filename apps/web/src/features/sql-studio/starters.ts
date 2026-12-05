// Starter queries for the empty results panel, built from the connected database's own tables so they always
// refer to real names. They are only loaded into the editor; the server checks them like any other text.
import type { SchemaSnapshot, SchemaTable } from "@/lib/api/types";

export interface StarterQuery {
  id: string;
  title: string;
  description: string;
  sql: string;
}

function ident(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

function tableRef(table: SchemaTable): string {
  return table.schema === "public" ? ident(table.name) : `${ident(table.schema)}.${ident(table.name)}`;
}

const TEXTY = /char|text|name/i;

function labelColumn(table: SchemaTable): string | null {
  const preferred = table.columns.find((c) => !c.is_primary_key && !c.is_foreign_key && /^(name|title|full_name|label)$/i.test(c.name));
  const texty = table.columns.find((c) => !c.is_primary_key && !c.is_foreign_key && TEXTY.test(c.type));
  return (preferred ?? texty)?.name ?? null;
}

function sortedTables(snapshot: SchemaSnapshot): SchemaTable[] {
  const all = snapshot.schemas.flatMap((ns) => ns.tables).filter((t) => t.kind !== "view" && t.columns.length > 0);
  // Public tables first, then the bigger ones (more interesting to look at).
  return all.sort((a, b) => Number(b.schema === "public") - Number(a.schema === "public") || (b.row_estimate ?? 0) - (a.row_estimate ?? 0) || a.name.localeCompare(b.name));
}

/** Up to three example queries for the tables in `snapshot`. */
export function starterQueries(snapshot: SchemaSnapshot | undefined): StarterQuery[] {
  if (!snapshot) return [];
  const tables = sortedTables(snapshot);
  const first = tables[0];
  if (!first) return [];
  const out: StarterQuery[] = [
    { id: "preview", title: `Look at ${first.name}`, description: "The first 20 rows of the table.", sql: `SELECT *\nFROM ${tableRef(first)}\nLIMIT 20;` },
  ];

  // A "count per parent" query along a real foreign key, when there is one.
  const byQualified = new Map(tables.map((t) => [t.qualified_name, t]));
  let joined: StarterQuery | null = null;
  for (const child of tables) {
    for (const fk of child.foreign_keys) {
      const parent = byQualified.get(`${fk.ref_schema}.${fk.ref_table}`);
      const fkColumn = fk.columns[0];
      const refColumn = fk.ref_columns[0];
      if (!parent || parent.qualified_name === child.qualified_name || !fkColumn || !refColumn || fk.columns.length !== 1) continue;
      const label = labelColumn(parent) ?? refColumn;
      const countAlias = ident(`${child.name}_count`.toLowerCase().replace(/[^a-z0-9_]/g, "_"));
      const groupBy = label === refColumn ? `p.${ident(refColumn)}` : `p.${ident(refColumn)}, p.${ident(label)}`;
      joined = {
        id: "per-parent",
        title: `Count ${child.name} by ${parent.name}`,
        description: `For each row in ${parent.name}, how many ${child.name} rows link to it.`,
        sql: `SELECT p.${ident(label)}, COUNT(*) AS ${countAlias}\nFROM ${tableRef(child)} c\nJOIN ${tableRef(parent)} p ON p.${ident(refColumn)} = c.${ident(fkColumn)}\nGROUP BY ${groupBy}\nORDER BY ${countAlias} DESC\nLIMIT 10;`,
      };
      break;
    }
    if (joined) break;
  }

  out.push({ id: "count", title: `Count ${first.name}`, description: "How many rows the table has.", sql: `SELECT COUNT(*) AS total_rows\nFROM ${tableRef(first)};` });
  if (joined) out.push(joined);
  else {
    const second = tables[1];
    if (second) out.push({ id: "preview-2", title: `Look at ${second.name}`, description: "The first 20 rows of the table.", sql: `SELECT *\nFROM ${tableRef(second)}\nLIMIT 20;` });
  }
  return out.slice(0, 3);
}
