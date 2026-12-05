import { useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Database, FileUp, KeyRound, Link2, RefreshCw, Search, Table2 } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Page, PageHeader, SkeletonRows, Table, TBody, TD, TH, THead, TR, useToast } from "@/components";
import type { SchemaTable } from "@/lib/api/types";
import { formatNumber, formatRelativeTime, pluralize } from "@/lib/format";
import { useDocumentTitle, useRefreshSchema, useSchema } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";
import { tablePath } from "./shared";

function matches(table: SchemaTable, needle: string): boolean {
  if (!needle) return true;
  if (table.qualified_name.toLowerCase().includes(needle)) return true;
  if (table.comment?.toLowerCase().includes(needle)) return true;
  return table.columns.some((c) => c.name.toLowerCase().includes(needle));
}

function matchedColumns(table: SchemaTable, needle: string): string[] {
  if (!needle || table.qualified_name.toLowerCase().includes(needle)) return [];
  return table.columns.filter((c) => c.name.toLowerCase().includes(needle)).map((c) => c.name);
}

/** /data: every table of the active connection with row estimates, grouped by schema. */
export function TableList({ connectionId }: { connectionId: string }) {
  useDocumentTitle("Data");
  const navigate = useNavigate();
  const toast = useToast();
  const { connection, can } = useWorkspace();
  const schema = useSchema(connectionId);
  const refresh = useRefreshSchema();
  const [search, setSearch] = useState("");
  const searchId = useId();
  const needle = search.trim().toLowerCase();

  const groups = useMemo(
    () => (schema.data?.schemas ?? []).map((ns) => ({ name: ns.name, total: ns.tables.length, tables: ns.tables.filter((t) => matches(t, needle)) })),
    [schema.data, needle],
  );
  const totalTables = schema.data?.table_count ?? 0;
  const shown = groups.reduce((sum, g) => sum + g.tables.length, 0);

  return (
    <Page>
      <PageHeader
        title="Data"
        description={
          <>
            Browse the tables of <span className="font-medium text-fg">{connection?.display_name ?? "the active connection"}</span>. Rows are read with the
            read-only database role; changes go through preview and approval.
          </>
        }
        actions={
          <Button
            icon={<RefreshCw />}
            loading={refresh.isPending}
            onClick={() =>
              refresh.mutate(connectionId, {
                onSuccess: (result) => toast.success(result.changed ? `Schema updated to version ${result.snapshot.version}.` : "Schema is up to date; row estimates refreshed."),
                onError: (error) => toast.error(error),
              })
            }
          >
            Refresh schema
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <label htmlFor={searchId} className="sr-only">
            Search tables and columns
          </label>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
          <Input id={searchId} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tables and columns…" className="pl-8" />
        </div>
        {schema.data && (
          <p className="text-xs text-muted" aria-live="polite">
            {needle ? `${shown} of ${pluralize(totalTables, "table")}` : pluralize(totalTables, "table")} · schema version {schema.data.version} · captured{" "}
            {formatRelativeTime(schema.data.captured_at)}
          </p>
        )}
      </div>

      {schema.isPending ? (
        <Card>
          <SkeletonRows rows={6} />
        </Card>
      ) : schema.isError ? (
        <Card>
          <ErrorState error={schema.error} title="Could not load the schema" onRetry={() => void schema.refetch()} />
        </Card>
      ) : totalTables === 0 ? (
        <Card>
          <EmptyState icon={<Database />} title="No tables yet" description="The connected database has no tables in the public or sandbox schema." />
        </Card>
      ) : shown === 0 ? (
        <Card>
          <EmptyState icon={<Search />} title="No tables match" description={`Nothing matches "${search.trim()}".`} action={<Button onClick={() => setSearch("")}>Clear search</Button>} />
        </Card>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => {
            if (needle && group.tables.length === 0) return null;
            return (
              <Card
                key={group.name}
                title={
                  <span className="flex items-center gap-2">
                    <span className="font-mono">{group.name}</span>
                    <Badge>{pluralize(group.total, "table")}</Badge>
                  </span>
                }
                description={group.name === "sandbox" ? "Tables created by approved image proposals and file imports." : "Application tables."}
                bodyClassName="p-0"
              >
                {group.tables.length === 0 ? (
                  <EmptyState
                    icon={<FileUp />}
                    title={`No tables in ${group.name}`}
                    description={group.name === "sandbox" ? "Import a CSV or Excel file, or approve a schema proposal, to create one." : undefined}
                    action={
                      group.name === "sandbox" && can.edit ? (
                        <Button onClick={() => navigate("/import")} icon={<FileUp />}>
                          Import a file
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <Table>
                    <THead>
                      <tr>
                        <TH>Table</TH>
                        <TH className="text-right">Rows (estimate)</TH>
                        <TH className="text-right">Columns</TH>
                        <TH>Primary key</TH>
                        <TH>References</TH>
                      </tr>
                    </THead>
                    <TBody>
                      {group.tables.map((table) => {
                        const hits = matchedColumns(table, needle);
                        return (
                          <TR key={table.qualified_name} onActivate={() => navigate(tablePath(table.qualified_name))} aria-label={`Open ${table.qualified_name}`}>
                            <TD>
                              <span className="flex items-center gap-2">
                                <Table2 className="h-4 w-4 shrink-0 text-subtle" aria-hidden="true" />
                                <Link to={tablePath(table.qualified_name)} className="qf-link font-mono text-sm" onClick={(e) => e.stopPropagation()}>
                                  {table.name}
                                </Link>
                                {table.kind === "view" && <Badge>view</Badge>}
                              </span>
                              {table.comment && <p className="mt-0.5 pl-6 text-xs text-muted">{table.comment}</p>}
                              {hits.length > 0 && (
                                <p className="mt-0.5 pl-6 text-xs text-muted">
                                  Matching columns: <span className="font-mono">{hits.slice(0, 6).join(", ")}</span>
                                  {hits.length > 6 ? ` and ${hits.length - 6} more` : ""}
                                </p>
                              )}
                            </TD>
                            <TD className="text-right tabular-nums">{table.row_estimate === null ? <span className="text-subtle">-</span> : formatNumber(table.row_estimate)}</TD>
                            <TD className="text-right tabular-nums">{table.columns.length}</TD>
                            <TD>
                              {table.primary_key.length > 0 ? (
                                <span className="inline-flex items-center gap-1 font-mono text-xs">
                                  <KeyRound className="h-3 w-3 text-accent" aria-hidden="true" />
                                  {table.primary_key.join(", ")}
                                </span>
                              ) : (
                                <Badge tone="warning" title="Rows cannot be edited or deleted through the guided form without a primary key.">
                                  none
                                </Badge>
                              )}
                            </TD>
                            <TD>
                              {table.foreign_keys.length === 0 ? (
                                <span className="text-xs text-subtle">-</span>
                              ) : (
                                <span className="flex flex-wrap gap-1">
                                  {Array.from(new Set(table.foreign_keys.map((fk) => `${fk.ref_schema}.${fk.ref_table}`))).map((target) => (
                                    <Badge key={target} tone="info" icon={<Link2 />}>
                                      {target}
                                    </Badge>
                                  ))}
                                </span>
                              )}
                            </TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </Page>
  );
}
