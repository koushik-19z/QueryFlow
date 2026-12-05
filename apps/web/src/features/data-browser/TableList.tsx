import { useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Database, FileUp, KeyRound, Link2, Network, RefreshCw, Rows3, Search, Table2, X } from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  Page,
  PageHeader,
  SectionCard,
  SegmentedControl,
  SkeletonRows,
  StatCard,
  Table,
  TBody,
  TD,
  TH,
  THead,
  Tooltip,
  TR,
  useToast,
} from "@/components";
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

/** Friendly heading for a database schema (the raw name is still shown next to it). */
function groupTitle(name: string): string {
  if (name === "public") return "Main tables";
  if (name === "sandbox") return "Imported tables";
  return name;
}

function groupSubtitle(name: string): string {
  if (name === "public") return "The tables your app uses every day.";
  if (name === "sandbox") return "Tables created from imported files and approved diagrams. Your main tables are never touched.";
  return "Tables in this part of the database.";
}

/** "1.2k rows" style pill for a row estimate. */
function RowPill({ count }: { count: number | null }) {
  if (count === null) {
    return (
      <span className="inline-flex items-center rounded-full bg-sunken px-2.5 py-1 text-xs text-muted ring-1 ring-line/70" title="Not counted yet. Refresh to count.">
        Not counted
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-accent-soft px-2.5 py-1 text-xs font-semibold tabular-nums text-accent">
      {formatNumber(count)} <span className="font-medium">{count === 1 ? "row" : "rows"}</span>
    </span>
  );
}

type GroupFilter = "all" | string;

/** /data: every table of the active connection with row counts and relationships, grouped by schema. */
export function TableList({ connectionId }: { connectionId: string }) {
  useDocumentTitle("Tables");
  const navigate = useNavigate();
  const toast = useToast();
  const { connection, can } = useWorkspace();
  const schema = useSchema(connectionId);
  const refresh = useRefreshSchema();
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState<GroupFilter>("all");
  const searchId = useId();
  const needle = search.trim().toLowerCase();

  const allGroups = schema.data?.schemas ?? [];
  const groups = useMemo(
    () =>
      allGroups
        .filter((ns) => groupFilter === "all" || ns.name === groupFilter)
        .map((ns) => ({ name: ns.name, total: ns.tables.length, tables: ns.tables.filter((t) => matches(t, needle)) })),
    [allGroups, needle, groupFilter],
  );
  const totalTables = schema.data?.table_count ?? 0;
  const shown = groups.reduce((sum, g) => sum + g.tables.length, 0);

  const totals = useMemo(() => {
    let rows = 0;
    let counted = 0;
    let links = 0;
    for (const ns of allGroups) {
      for (const t of ns.tables) {
        if (t.row_estimate !== null) {
          rows += t.row_estimate;
          counted += 1;
        }
        links += t.foreign_keys.length;
      }
    }
    return { rows, counted, links };
  }, [allGroups]);

  const dbName = connection?.display_name ?? "this database";

  function doRefresh() {
    refresh.mutate(connectionId, {
      onSuccess: (result) => toast.success(result.changed ? "Table list updated with the latest changes." : "Everything is up to date. Row counts refreshed."),
      onError: (error) => toast.error(error),
    });
  }

  return (
    <Page>
      <PageHeader
        title="Tables"
        description={
          <>
            Look through the data in <span className="font-medium text-fg">{dbName}</span>. Browsing never changes anything; edits are reviewed before they happen.
          </>
        }
        actions={
          <>
            <Button icon={<RefreshCw />} loading={refresh.isPending} onClick={doRefresh} title="Check the database for new tables and update row counts">
              Refresh
            </Button>
            {can.edit && (
              <Button variant="primary" icon={<FileUp />} onClick={() => navigate("/import")}>
                Import a file
              </Button>
            )}
          </>
        }
      />

      <SectionCard tone="muted" title="At a glance" subtitle={schema.data ? `Checked ${formatRelativeTime(schema.data.captured_at)}.` : "Counting your tables…"} className="mb-5">
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard icon={<Table2 />} label="Tables" loading={schema.isPending} value={formatNumber(totalTables)} hint={schema.data ? `${formatNumber(schema.data.column_count)} columns in total` : undefined} />
          <StatCard
            icon={<Rows3 />}
            label="Rows (approximate)"
            loading={schema.isPending}
            value={formatNumber(totals.rows)}
            hint={totals.counted < totalTables ? `${totalTables - totals.counted} not counted yet` : "Across every table"}
          />
          <StatCard
            variant="feature"
            icon={<Network />}
            label="Links between tables"
            loading={schema.isPending}
            value={formatNumber(totals.links)}
            hint="A link means one table points at rows in another"
            footer={
              <Link to="/erd" className="inline-flex items-center gap-1 font-medium text-feature-fg underline-offset-2 hover:underline">
                See the diagram <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            }
          />
        </div>
      </SectionCard>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <label htmlFor={searchId} className="sr-only">
            Search tables and columns
          </label>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
          <Input
            id={searchId}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tables or columns, e.g. cgpa"
            className="rounded-full bg-surface pl-10"
          />
        </div>
        {allGroups.length > 1 && (
          <SegmentedControl<GroupFilter>
            label="Which tables to show"
            size="sm"
            value={groupFilter}
            onChange={setGroupFilter}
            options={[{ value: "all", label: "All" }, ...allGroups.map((ns) => ({ value: ns.name, label: groupTitle(ns.name) }))]}
          />
        )}
        {schema.data && needle && (
          <p className="ml-auto text-xs text-muted" aria-live="polite">
            {shown} of {pluralize(totalTables, "table")} match
          </p>
        )}
      </div>

      {schema.isPending ? (
        <SectionCard>
          <SkeletonRows rows={6} />
        </SectionCard>
      ) : schema.isError ? (
        <SectionCard>
          <ErrorState error={schema.error} title="Couldn't load the tables" onRetry={() => void schema.refetch()} />
        </SectionCard>
      ) : totalTables === 0 ? (
        <SectionCard>
          <EmptyState
            icon={<Database />}
            title="No tables yet"
            description="This database has no tables we can show. Import a spreadsheet to create your first one."
            action={
              can.edit ? (
                <Button variant="primary" icon={<FileUp />} onClick={() => navigate("/import")}>
                  Import a file
                </Button>
              ) : (
                <Button onClick={doRefresh} loading={refresh.isPending} icon={<RefreshCw />}>
                  Check again
                </Button>
              )
            }
          />
        </SectionCard>
      ) : shown === 0 && needle ? (
        <SectionCard>
          <EmptyState
            icon={<Search />}
            title="No tables match your search"
            description={`Nothing is called "${search.trim()}" and no column has that name.`}
            action={
              <Button icon={<X />} onClick={() => setSearch("")}>
                Clear search
              </Button>
            }
          />
        </SectionCard>
      ) : (
        <div className="space-y-5">
          {groups.map((group) => {
            if (needle && group.tables.length === 0) return null;
            return (
              <SectionCard
                key={group.name}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    {groupTitle(group.name)}
                    <Badge size="md">{pluralize(group.total, "table")}</Badge>
                    {group.name !== groupTitle(group.name) && <span className="font-mono text-xs font-normal text-subtle">{group.name}</span>}
                  </span>
                }
                subtitle={groupSubtitle(group.name)}
                bodyClassName="px-0 pb-2 pt-2"
              >
                {group.tables.length === 0 ? (
                  <EmptyState
                    icon={<FileUp />}
                    title="Nothing here yet"
                    description={group.name === "sandbox" ? "Import a CSV or Excel file and it shows up here as a new table." : undefined}
                    action={
                      group.name === "sandbox" && can.edit ? (
                        <Button variant="primary" onClick={() => navigate("/import")} icon={<FileUp />}>
                          Import a file
                        </Button>
                      ) : undefined
                    }
                    className="py-8"
                  />
                ) : (
                  <Table aria-label={`${groupTitle(group.name)}`}>
                    <THead>
                      <tr>
                        <TH>Table</TH>
                        <TH>Size</TH>
                        <TH className="hidden text-right xl:table-cell">Columns</TH>
                        <TH className="hidden xl:table-cell">Row ID</TH>
                        <TH>Linked to</TH>
                        <TH className="w-10">
                          <span className="sr-only">Open</span>
                        </TH>
                      </tr>
                    </THead>
                    <TBody>
                      {group.tables.map((table) => {
                        const hits = matchedColumns(table, needle);
                        const targets = Array.from(new Set(table.foreign_keys.map((fk) => (fk.ref_schema === table.schema ? fk.ref_table : `${fk.ref_schema}.${fk.ref_table}`))));
                        return (
                          <TR key={table.qualified_name} onActivate={() => navigate(tablePath(table.qualified_name))} aria-label={`Open table ${table.name}`}>
                            <TD className="min-w-[11rem] max-w-[22rem]">
                              <span className="flex min-w-0 items-center gap-3">
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line" aria-hidden="true">
                                  <Table2 className="h-4 w-4" />
                                </span>
                                <span className="min-w-0">
                                  <span className="flex items-center gap-2">
                                    <Link to={tablePath(table.qualified_name)} className="truncate font-mono text-sm font-semibold text-fg hover:text-accent" onClick={(e) => e.stopPropagation()}>
                                      {table.name}
                                    </Link>
                                    {table.kind === "view" && <Badge title="A saved view: you can read it, but not change rows in it.">view</Badge>}
                                  </span>
                                  {table.comment && <span className="block truncate text-xs text-muted">{table.comment}</span>}
                                  {hits.length > 0 && (
                                    <span className="block truncate text-xs text-muted">
                                      Has column <span className="font-mono text-fg">{hits.slice(0, 4).join(", ")}</span>
                                      {hits.length > 4 ? ` and ${hits.length - 4} more` : ""}
                                    </span>
                                  )}
                                </span>
                              </span>
                            </TD>
                            <TD>
                              <RowPill count={table.row_estimate} />
                            </TD>
                            <TD className="hidden text-right tabular-nums text-muted xl:table-cell">{table.columns.length}</TD>
                            <TD className="hidden xl:table-cell">
                              {table.primary_key.length > 0 ? (
                                <span className="inline-flex items-center gap-1.5 font-mono text-xs text-fg">
                                  <KeyRound className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                  {table.primary_key.join(", ")}
                                </span>
                              ) : (
                                <Tooltip content="Without a row ID, rows can be read but not edited from here.">
                                  <span>
                                    <Badge tone="warning" dot>
                                      None
                                    </Badge>
                                  </span>
                                </Tooltip>
                              )}
                            </TD>
                            <TD>
                              {targets.length === 0 ? (
                                <span className="text-xs text-subtle">No links</span>
                              ) : (
                                <span className="flex flex-wrap gap-1">
                                  {targets.slice(0, 3).map((target) => (
                                    <Badge key={target} icon={<Link2 />} className="bg-surface font-mono">
                                      {target}
                                    </Badge>
                                  ))}
                                  {targets.length > 3 && <Badge>+{targets.length - 3}</Badge>}
                                </span>
                              )}
                            </TD>
                            <TD className="text-right">
                              <IconButton
                                label={`Open ${table.name}`}
                                variant="circle"
                                size="sm"
                                tabIndex={-1}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate(tablePath(table.qualified_name));
                                }}
                              >
                                <ArrowRight />
                              </IconButton>
                            </TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                )}
              </SectionCard>
            );
          })}
        </div>
      )}
    </Page>
  );
}
