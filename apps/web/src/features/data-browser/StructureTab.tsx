import { Link } from "react-router-dom";
import { ArrowRight, KeyRound, Link2 } from "lucide-react";
import { Badge, Card, CodeBlock, EmptyState, Table, TBody, TD, TH, THead, TR } from "@/components";
import type { SchemaTable, TableMeta } from "@/lib/api/types";
import { tablePath } from "./shared";

function Columns({ table, meta }: { table: SchemaTable; meta?: TableMeta }) {
  const fkTarget = new Map<string, { table: string; column: string }>();
  for (const fk of table.foreign_keys) {
    fk.columns.forEach((name, i) => fkTarget.set(name, { table: `${fk.ref_schema}.${fk.ref_table}`, column: fk.ref_columns[i] ?? "" }));
  }
  return (
    <Card title="Columns" description={`${table.columns.length} columns, in table order`} bodyClassName="p-0">
      <Table>
        <THead>
          <tr>
            <TH className="w-10 text-right">#</TH>
            <TH>Name</TH>
            <TH>Type</TH>
            <TH>Nullable</TH>
            <TH>Default</TH>
            <TH>Keys</TH>
            <TH>Guided edit</TH>
          </tr>
        </THead>
        <TBody>
          {table.columns.map((column) => {
            const target = fkTarget.get(column.name);
            const rule = meta?.column_rules.find((r) => r.column === column.name);
            return (
              <TR key={column.name}>
                <TD className="text-right text-xs tabular-nums text-subtle">{column.ordinal}</TD>
                <TD>
                  <span className="font-mono text-xs font-medium">{column.name}</span>
                  {column.comment && <p className="mt-0.5 text-xs text-muted">{column.comment}</p>}
                </TD>
                <TD className="font-mono text-xs text-muted">{column.type}</TD>
                <TD className="text-xs">{column.nullable ? <span className="text-muted">nullable</span> : <span className="font-medium">not null</span>}</TD>
                <TD className="max-w-[14rem] truncate font-mono text-xs text-muted" title={column.default ?? undefined}>
                  {column.default ?? "-"}
                </TD>
                <TD>
                  <div className="flex flex-wrap items-center gap-1">
                    {column.is_primary_key && (
                      <Badge tone="accent" icon={<KeyRound />}>
                        Primary key
                      </Badge>
                    )}
                    {target && (
                      <Link to={tablePath(target.table)} title={`References ${target.table}.${target.column}`}>
                        <Badge tone="info" icon={<Link2 />}>
                          {target.table}.{target.column}
                        </Badge>
                      </Link>
                    )}
                    {column.is_unique && !column.is_primary_key && <Badge>Unique</Badge>}
                    {column.is_identity && <Badge>Identity</Badge>}
                    {!column.is_primary_key && !target && !column.is_unique && !column.is_identity && <span className="text-xs text-subtle">-</span>}
                  </div>
                </TD>
                <TD className="text-xs text-muted">{rule ? (rule.editable ? "Editable" : (rule.reason ?? "Locked")) : "-"}</TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
    </Card>
  );
}

function Constraints({ table }: { table: SchemaTable }) {
  const empty = table.primary_key.length === 0 && table.foreign_keys.length === 0 && table.unique_constraints.length === 0 && table.check_constraints.length === 0;
  return (
    <Card title="Constraints" bodyClassName="p-0">
      {empty ? (
        <EmptyState title="No constraints" description="This table has no primary key, foreign keys, unique or check constraints." />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>Kind</TH>
              <TH>Name</TH>
              <TH>Definition</TH>
            </tr>
          </THead>
          <TBody>
            {table.primary_key.length > 0 && (
              <TR>
                <TD>
                  <Badge tone="accent">Primary key</Badge>
                </TD>
                <TD className="font-mono text-xs text-muted">{table.indexes.find((i) => i.primary)?.name ?? "-"}</TD>
                <TD className="font-mono text-xs">({table.primary_key.join(", ")})</TD>
              </TR>
            )}
            {table.foreign_keys.map((fk) => (
              <TR key={fk.name}>
                <TD>
                  <Badge tone="info">Foreign key</Badge>
                </TD>
                <TD className="font-mono text-xs text-muted">{fk.name}</TD>
                <TD className="text-xs">
                  <span className="font-mono">({fk.columns.join(", ")})</span> references{" "}
                  <Link to={tablePath(`${fk.ref_schema}.${fk.ref_table}`)} className="qf-link font-mono">
                    {fk.ref_schema}.{fk.ref_table}
                  </Link>{" "}
                  <span className="font-mono">({fk.ref_columns.join(", ")})</span>
                  <span className="ml-2 text-muted">
                    on update {fk.on_update.toLowerCase()}, on delete {fk.on_delete.toLowerCase()}
                  </span>
                </TD>
              </TR>
            ))}
            {table.unique_constraints.map((uc) => (
              <TR key={uc.name}>
                <TD>
                  <Badge>Unique</Badge>
                </TD>
                <TD className="font-mono text-xs text-muted">{uc.name}</TD>
                <TD className="font-mono text-xs">({uc.columns.join(", ")})</TD>
              </TR>
            ))}
            {table.check_constraints.map((cc) => (
              <TR key={cc.name}>
                <TD>
                  <Badge tone="warning">Check</Badge>
                </TD>
                <TD className="font-mono text-xs text-muted">{cc.name}</TD>
                <TD className="break-words font-mono text-xs">{cc.definition}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}

function Indexes({ table }: { table: SchemaTable }) {
  return (
    <Card title="Indexes" bodyClassName={table.indexes.length === 0 ? "p-0" : "space-y-3"}>
      {table.indexes.length === 0 ? (
        <EmptyState title="No indexes" description="Every query on this table reads it sequentially." />
      ) : (
        table.indexes.map((index) => (
          <div key={index.name}>
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-medium">{index.name}</span>
              <span className="font-mono text-xs text-muted">({index.columns.join(", ")})</span>
              {index.primary && <Badge tone="accent">Primary</Badge>}
              {index.unique && !index.primary && <Badge>Unique</Badge>}
            </div>
            <CodeBlock code={index.definition} language="sql" maxHeight={90} />
          </div>
        ))
      )}
    </Card>
  );
}

function ReferencedBy({ meta }: { meta: TableMeta }) {
  return (
    <Card title="Referenced by" description="Tables with a foreign key pointing at this table" bodyClassName={meta.referenced_by.length === 0 ? "p-0" : undefined}>
      {meta.referenced_by.length === 0 ? (
        <EmptyState title="No incoming references" description="No other table has a foreign key to this one." />
      ) : (
        <ul className="space-y-1.5 text-sm">
          {meta.referenced_by.map((ref) => (
            <li key={ref.constraint} className="flex flex-wrap items-center gap-2">
              <Link to={tablePath(`${ref.schema}.${ref.table}`)} className="qf-link inline-flex items-center gap-1 font-mono text-xs">
                {ref.schema}.{ref.table} <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
              <span className="font-mono text-xs text-muted">
                ({ref.columns.join(", ")}) → ({ref.ref_columns.join(", ")})
              </span>
              <span className="text-xs text-subtle">{ref.constraint}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Column metadata, constraints, indexes and relationships of one table (from the schema snapshot). */
export function StructureTab({ table, meta }: { table: SchemaTable; meta?: TableMeta }) {
  return (
    <div className="space-y-4">
      <Columns table={table} meta={meta} />
      <Constraints table={table} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Indexes table={table} />
        {meta && <ReferencedBy meta={meta} />}
      </div>
    </div>
  );
}
