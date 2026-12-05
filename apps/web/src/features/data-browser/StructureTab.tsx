import { Link } from "react-router-dom";
import { ArrowRight, Columns3, Gauge, KeyRound, Link2, ListChecks, Network } from "lucide-react";
import { Badge, CodeBlock, EmptyState, plainLanguage, SectionCard, Table, TBody, TD, TH, THead, TR } from "@/components";
import type { SchemaTable, TableMeta } from "@/lib/api/types";
import { tablePath } from "./shared";
import { kindOfType, typeWord } from "./values";

function Columns({ table, meta }: { table: SchemaTable; meta?: TableMeta }) {
  const fkTarget = new Map<string, { table: string; column: string }>();
  for (const fk of table.foreign_keys) {
    fk.columns.forEach((name, i) => fkTarget.set(name, { table: `${fk.ref_schema}.${fk.ref_table}`, column: fk.ref_columns[i] ?? "" }));
  }
  return (
    <SectionCard icon={<Columns3 />} title="Columns" subtitle={`The ${table.columns.length} fields every row has, in order.`} bodyClassName="px-0 pb-2 pt-2">
      <Table aria-label="Columns">
        <THead>
          <tr>
            <TH className="w-10 text-right">#</TH>
            <TH>Name</TH>
            <TH>Holds</TH>
            <TH>Required</TH>
            <TH className="hidden xl:table-cell">If left out</TH>
            <TH>Role</TH>
            <TH className="hidden lg:table-cell">Can edit here</TH>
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
                  <span className="font-mono text-sm font-semibold">{column.name}</span>
                  {column.comment && <p className="mt-0.5 text-xs text-muted">{plainLanguage(column.comment)}</p>}
                </TD>
                <TD>
                  <span className="text-sm text-fg">{typeWord(kindOfType(column.type))}</span>
                  <span className="block font-mono text-2xs text-muted">{column.type}</span>
                </TD>
                <TD>{column.nullable ? <Badge>Optional</Badge> : <Badge tone="accent" dot>Required</Badge>}</TD>
                <TD className="hidden max-w-[14rem] truncate font-mono text-xs text-muted xl:table-cell" title={column.default ?? undefined}>
                  {column.default ?? <span className="font-sans text-subtle">Stays empty</span>}
                </TD>
                <TD>
                  <div className="flex flex-wrap items-center gap-1">
                    {column.is_primary_key && (
                      <Badge tone="accent" icon={<KeyRound />} title="Picks out each row uniquely">
                        Row ID
                      </Badge>
                    )}
                    {target && (
                      <Link to={tablePath(target.table)} title={`Points at ${target.table}.${target.column}`} className="rounded-full">
                        <Badge icon={<Link2 />} className="bg-surface font-mono hover:border-brand/40">
                          {target.table.replace(/^public\./, "")}
                        </Badge>
                      </Link>
                    )}
                    {column.is_unique && !column.is_primary_key && <Badge title="No two rows can have the same value">Unique</Badge>}
                    {column.is_identity && <Badge title="Numbered automatically by the database">Auto number</Badge>}
                    {!column.is_primary_key && !target && !column.is_unique && !column.is_identity && <span className="text-xs text-subtle">-</span>}
                  </div>
                </TD>
                <TD className="hidden text-xs text-muted lg:table-cell">{rule ? (rule.editable ? "Yes" : column.is_primary_key ? "No, the row ID stays fixed" : plainLanguage(rule.reason ?? "No")) : "-"}</TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
    </SectionCard>
  );
}

function Constraints({ table }: { table: SchemaTable }) {
  const empty = table.primary_key.length === 0 && table.foreign_keys.length === 0 && table.unique_constraints.length === 0 && table.check_constraints.length === 0;
  return (
    <SectionCard icon={<ListChecks />} title="Rules" subtitle="Checks the database makes on every row, so bad data can't get in." bodyClassName={empty ? undefined : "px-0 pb-2 pt-2"}>
      {empty ? (
        <EmptyState title="No rules on this table" description="The database accepts any row here, as long as each value has the right type." className="py-6" />
      ) : (
        <Table aria-label="Rules">
          <THead>
            <tr>
              <TH>Kind</TH>
              <TH>What it means</TH>
              <TH className="hidden lg:table-cell">Name</TH>
            </tr>
          </THead>
          <TBody>
            {table.primary_key.length > 0 && (
              <TR>
                <TD>
                  <Badge tone="accent" icon={<KeyRound />}>
                    Row ID
                  </Badge>
                </TD>
                <TD className="text-sm">
                  Every row has a different <span className="font-mono text-xs">{table.primary_key.join(" + ")}</span>.
                </TD>
                <TD className="hidden font-mono text-xs text-muted lg:table-cell">{table.indexes.find((i) => i.primary)?.name ?? "-"}</TD>
              </TR>
            )}
            {table.foreign_keys.map((fk) => (
              <TR key={fk.name}>
                <TD>
                  <Badge icon={<Link2 />}>Link</Badge>
                </TD>
                <TD className="text-sm">
                  <span className="font-mono text-xs">{fk.columns.join(", ")}</span> must match a row in{" "}
                  <Link to={tablePath(`${fk.ref_schema}.${fk.ref_table}`)} className="qf-link font-mono text-xs">
                    {fk.ref_schema === table.schema ? fk.ref_table : `${fk.ref_schema}.${fk.ref_table}`}
                  </Link>{" "}
                  <span className="font-mono text-xs text-muted">({fk.ref_columns.join(", ")})</span>
                  <span className="block text-xs text-muted">
                    When that row is deleted: {fk.on_delete.toLowerCase()}. When it changes: {fk.on_update.toLowerCase()}.
                  </span>
                </TD>
                <TD className="hidden font-mono text-xs text-muted lg:table-cell">{fk.name}</TD>
              </TR>
            ))}
            {table.unique_constraints.map((uc) => (
              <TR key={uc.name}>
                <TD>
                  <Badge>Unique</Badge>
                </TD>
                <TD className="text-sm">
                  No two rows can share the same <span className="font-mono text-xs">{uc.columns.join(" + ")}</span>.
                </TD>
                <TD className="hidden font-mono text-xs text-muted lg:table-cell">{uc.name}</TD>
              </TR>
            ))}
            {table.check_constraints.map((cc) => (
              <TR key={cc.name}>
                <TD>
                  <Badge tone="warning">Check</Badge>
                </TD>
                <TD className="text-sm">
                  Every row must pass <span className="break-words font-mono text-xs">{cc.definition}</span>
                </TD>
                <TD className="hidden font-mono text-xs text-muted lg:table-cell">{cc.name}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </SectionCard>
  );
}

function Indexes({ table }: { table: SchemaTable }) {
  return (
    <SectionCard icon={<Gauge />} title="Speed-ups (indexes)" subtitle="Help the database find rows quickly. You don't need to do anything with these." bodyClassName={table.indexes.length === 0 ? undefined : "space-y-3 px-5 pb-5 pt-4"}>
      {table.indexes.length === 0 ? (
        <EmptyState title="No speed-ups" description="Searches on this table look at every row. That's fine for small tables." className="py-6" />
      ) : (
        table.indexes.map((index) => (
          <div key={index.name} className="rounded-xl bg-sunken/70 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-semibold">{index.name}</span>
              <span className="font-mono text-xs text-muted">on {index.columns.join(", ")}</span>
              {index.primary && <Badge tone="accent">Row ID</Badge>}
              {index.unique && !index.primary && <Badge>Unique</Badge>}
            </div>
            <CodeBlock code={index.definition} language="sql" maxHeight={90} />
          </div>
        ))
      )}
    </SectionCard>
  );
}

function ReferencedBy({ meta }: { meta: TableMeta }) {
  return (
    <SectionCard icon={<Network />} title="Tables that point here" subtitle="Other tables with a link to rows in this one." bodyClassName={meta.referenced_by.length === 0 ? undefined : "px-5 pb-5 pt-4"}>
      {meta.referenced_by.length === 0 ? (
        <EmptyState title="Nothing points here" description="No other table links to this one." className="py-6" />
      ) : (
        <ul className="space-y-2">
          {meta.referenced_by.map((ref) => (
            <li key={ref.constraint}>
              <Link
                to={tablePath(`${ref.schema}.${ref.table}`)}
                className="group flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-sunken/70 px-3.5 py-2.5 transition-colors hover:bg-accent-soft"
              >
                <span className="font-mono text-sm font-semibold text-fg">{ref.schema === "public" ? ref.table : `${ref.schema}.${ref.table}`}</span>
                <span className="text-xs text-muted">
                  links <span className="font-mono">{ref.columns.join(", ")}</span> to <span className="font-mono">{ref.ref_columns.join(", ")}</span> here
                </span>
                <ArrowRight className="ml-auto h-4 w-4 text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/** Column metadata, rules, indexes and relationships of one table (from the schema snapshot). */
export function StructureTab({ table, meta }: { table: SchemaTable; meta?: TableMeta }) {
  return (
    <div className="space-y-5">
      <Columns table={table} meta={meta} />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Constraints table={table} />
        {meta ? <ReferencedBy meta={meta} /> : <Indexes table={table} />}
      </div>
      {meta && <Indexes table={table} />}
    </div>
  );
}
