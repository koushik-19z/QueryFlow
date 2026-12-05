import { useEffect, useId, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronsUpDown, Download, Filter, KeyRound, RefreshCw, Search, TerminalSquare, X } from "lucide-react";
import { Button, cn, CodeBlock, EmptyState, ErrorBanner, IconButton, Input, Pagination, Select, SkeletonRows, Spinner, useToast } from "@/components";
import { api } from "@/lib/api/client";
import { getTableRows } from "@/lib/api/endpoints";
import type { JsonValue, SchemaTable, TableFilter, TableRowsParams, TableRowsResponse } from "@/lib/api/types";
import { downloadBlob } from "@/lib/csv";
import { formatDuration, formatNumber, isNumericType } from "@/lib/format";
import { openInStudio } from "@/lib/handoff";
import { useDebouncedValue, useSettings } from "@/lib/hooks";
import { FilterBuilder, FilterChips, type FilterColumn } from "./FilterBuilder";
import { CellValue } from "./shared";
import { kindOfType, MAX_FILTERS, typeWord } from "./values";

const PAGE_SIZE_KEY = "qf.data-browser.pageSize";
const PAGE_SIZES = [25, 50, 100, 200];

function readPageSize(): number {
  try {
    const stored = Number(window.localStorage.getItem(PAGE_SIZE_KEY));
    if (PAGE_SIZES.includes(stored)) return stored;
  } catch {
    // storage unavailable
  }
  return 50;
}

export interface RowsTabProps {
  connectionId: string;
  /** Qualified table name ("public.students"). */
  table: string;
  /** Snapshot definition; used for column types before the first page arrives. */
  schemaTable?: SchemaTable;
  initialFilters?: TableFilter[];
  /** Key of the row shown in the drawer (see `rowKey`). */
  selectedRowKey?: string | null;
  onOpenRow(row: Record<string, JsonValue>, key: string): void;
}

/** Stable identity of a row on the current page: primary-key values, or the page position when there is no key. */
export function rowKey(data: Pick<TableRowsResponse, "columns" | "primary_key" | "page">, row: JsonValue[], index: number): string {
  if (data.primary_key.length === 0) return `#${data.page}:${index}`;
  return data.primary_key.map((name) => JSON.stringify(row[data.columns.findIndex((c) => c.name === name)] ?? null)).join("|");
}

/** Server-side paginated, sorted and filtered rows of one table (GET /tables/{table}/rows; reader role). */
export function RowsTab({ connectionId, table, schemaTable, initialFilters, selectedRowKey, onOpenRow }: RowsTabProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const settings = useSettings();
  const searchId = useId();
  const pageSizeId = useId();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(readPageSize);
  const [sort, setSort] = useState<string | null>(null);
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [filters, setFilters] = useState<TableFilter[]>(initialFilters ?? []);
  const [searchText, setSearchText] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const search = useDebouncedValue(searchText.trim(), 350);

  const maxPageSize = typeof settings.data?.limits.table_page_size_max === "number" ? settings.data.limits.table_page_size_max : 200;
  const pageSizes = useMemo(() => PAGE_SIZES.filter((n) => n <= maxPageSize), [maxPageSize]);
  const effectivePageSize = Math.min(pageSize, maxPageSize);

  // A new search starts on the first page.
  useEffect(() => {
    setPage(1);
  }, [search]);

  const params: TableRowsParams = useMemo(
    () => ({
      connection_id: connectionId,
      page,
      page_size: effectivePageSize,
      sort: sort ?? undefined,
      dir: sort ? dir : undefined,
      filters,
      search: search || undefined,
    }),
    [connectionId, page, effectivePageSize, sort, dir, filters, search],
  );

  const query = useQuery({
    queryKey: ["table-rows", connectionId, table, params],
    queryFn: ({ signal }) => getTableRows(table, params, signal),
    placeholderData: keepPreviousData,
  });
  const data = query.data;

  // After a delete the current page may no longer exist; step back to the last one.
  useEffect(() => {
    if (!data || query.isPlaceholderData) return;
    const lastPage = Math.max(1, Math.ceil(data.total_rows / data.page_size));
    if (data.page > lastPage) setPage(lastPage);
  }, [data, query.isPlaceholderData]);

  const filterColumns: FilterColumn[] = useMemo(() => {
    const source = data?.columns ?? schemaTable?.columns ?? [];
    return source.map((c) => ({ id: c.name, label: c.name, type: c.type }));
  }, [data?.columns, schemaTable?.columns]);

  const exportCsv = useMutation({
    mutationFn: () =>
      api.blobWithHeaders(`/tables/${encodeURIComponent(table)}/export`, {
        connection_id: connectionId,
        sort: sort ?? undefined,
        dir: sort ? dir : undefined,
        filters: filters.length > 0 ? JSON.stringify(filters) : undefined,
        search: search || undefined,
      }),
    onSuccess: ({ blob, headers }) => {
      downloadBlob(`${table}.csv`, blob);
      if (headers.get("X-QueryFlow-Truncated") === "true") {
        const cap = settings.data?.limits.export_max_rows;
        toast.info(`Downloaded the first ${typeof cap === "number" ? formatNumber(cap) : "allowed number of"} rows. Add filters to download the rest.`);
      } else {
        toast.success(`Downloaded ${table}.csv.`);
      }
    },
    onError: (error) => toast.error(error),
  });

  function toggleSort(column: string) {
    setPage(1);
    if (sort !== column) {
      setSort(column);
      setDir("asc");
    } else if (dir === "asc") {
      setDir("desc");
    } else {
      setSort(null);
      setDir("asc");
    }
  }

  function changePageSize(next: number) {
    setPageSize(next);
    setPage(1);
    try {
      window.localStorage.setItem(PAGE_SIZE_KEY, String(next));
    } catch {
      // ignore
    }
  }

  const hasCriteria = filters.length > 0 || search !== "";
  const refetching = query.isFetching && !query.isPending;
  const activeSort = data?.sort ?? sort;
  const activeDir = data?.dir ?? dir;

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[12rem] flex-1 sm:max-w-xs">
          <label htmlFor={searchId} className="sr-only">
            Search this table
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
            <Input
              id={searchId}
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search this table…"
              title="Looks for the text in every text column"
              className="rounded-full bg-surface pl-10"
            />
          </div>
        </div>
        <Button icon={<Filter />} aria-expanded={filterOpen} onClick={() => setFilterOpen((open) => !open)} className={filters.length > 0 ? "border-brand/40" : undefined}>
          Filters{filters.length > 0 ? ` · ${filters.length}` : ""}
        </Button>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {refetching && <Spinner size="sm" label="Updating…" />}
          <label htmlFor={pageSizeId} className="text-xs text-muted">
            Rows per page
          </label>
          <Select id={pageSizeId} wrapperClassName="w-20" className="rounded-full" value={effectivePageSize} onChange={(e) => changePageSize(Number(e.target.value))}>
            {pageSizes.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
          <IconButton label="Reload rows" variant="circle" onClick={() => void query.refetch()} disabled={query.isFetching}>
            <RefreshCw className={cn(query.isFetching && "animate-spin")} aria-hidden="true" />
          </IconButton>
          <Button icon={<Download />} loading={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
            Export
          </Button>
        </div>
      </div>

      {filterOpen && (
        <div className="qf-card p-4">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-fg">Add a filter</p>
              <p className="text-xs text-muted">Show only rows that match. When you add more than one, rows must match all of them.</p>
            </div>
            <IconButton size="sm" variant="circle" label="Close filters" onClick={() => setFilterOpen(false)}>
              <X aria-hidden="true" />
            </IconButton>
          </div>
          <FilterBuilder
            columns={filterColumns}
            disabled={filters.length >= MAX_FILTERS || filterColumns.length === 0}
            disabledReason={filters.length >= MAX_FILTERS ? `At most ${MAX_FILTERS} filters.` : undefined}
            onAdd={(draft) => {
              setFilters((current) => [...current, draft.value === undefined ? { column: draft.columnId, op: draft.op } : { column: draft.columnId, op: draft.op, value: draft.value }]);
              setPage(1);
            }}
          />
        </div>
      )}

      <FilterChips
        chips={filters.map((f, i) => ({ key: `${i}:${f.column}:${f.op}`, label: f.column, op: f.op, value: f.value }))}
        onRemove={(index) => {
          setFilters((current) => current.filter((_, i) => i !== index));
          setPage(1);
        }}
        onClear={() => {
          setFilters([]);
          setPage(1);
        }}
      />

      {/* Grid */}
      <div className="qf-card overflow-hidden">
        {query.isError && (
          <div className="p-4">
            <ErrorBanner error={query.error} title="Couldn't load the rows" onRetry={() => void query.refetch()} />
            {hasCriteria && <p className="mt-2 text-xs text-muted">If a filter is the cause, remove it above and the rows load again.</p>}
          </div>
        )}
        {query.isPending ? (
          <SkeletonRows rows={8} className="p-5" />
        ) : data && !query.isError ? (
          data.rows.length === 0 ? (
            <EmptyState
              icon={<Search />}
              title={hasCriteria ? "No rows match" : "This table is empty"}
              description={hasCriteria ? "Nothing matches your search and filters. Try removing one." : "There are no rows yet. Rows show up here as soon as the table has data."}
              action={
                hasCriteria ? (
                  <Button
                    icon={<X />}
                    onClick={() => {
                      setFilters([]);
                      setSearchText("");
                      setPage(1);
                    }}
                  >
                    Clear search and filters
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className={cn("max-h-[62vh] overflow-auto", refetching && "opacity-70 transition-opacity")} tabIndex={-1}>
              <table className="w-full border-collapse text-left text-sm" aria-label={`Rows of ${table}`} aria-rowcount={data.total_rows}>
                <thead className="sticky top-0 z-10 bg-surface text-xs text-muted shadow-[inset_0_-1px_0_rgb(var(--qf-line))]">
                  <tr>
                    {data.columns.map((column) => {
                      const sorted = activeSort === column.name;
                      return (
                        <th key={column.name} scope="col" aria-sort={sorted ? (activeDir === "asc" ? "ascending" : "descending") : "none"} className="whitespace-nowrap p-0 font-semibold first:pl-2">
                          <button
                            type="button"
                            onClick={() => toggleSort(column.name)}
                            title={`${column.name}: ${typeWord(kindOfType(column.type))}${column.nullable ? "" : ", always filled in"}. Select to sort.`}
                            className={cn("flex w-full items-center gap-1.5 px-3 py-3 text-left normal-case tracking-normal hover:bg-sunken hover:text-fg", sorted && "text-fg", isNumericType(column.type) && "justify-end")}
                          >
                            {column.is_primary_key && <KeyRound className="h-3 w-3 shrink-0 text-accent" aria-label="Row ID" />}
                            <span className="font-mono">{column.name}</span>
                            {sorted ? (
                              activeDir === "asc" ? (
                                <ArrowUp className="h-3 w-3 shrink-0" aria-hidden="true" />
                              ) : (
                                <ArrowDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                              )
                            ) : (
                              <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-40" aria-hidden="true" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {data.rows.map((row, index) => {
                    const key = rowKey(data, row, index);
                    const selected = selectedRowKey === key;
                    const open = () => {
                      const record: Record<string, JsonValue> = {};
                      data.columns.forEach((c, i) => {
                        record[c.name] = row[i] ?? null;
                      });
                      onOpenRow(record, key);
                    };
                    return (
                      <tr
                        key={key}
                        tabIndex={0}
                        aria-selected={selected || undefined}
                        aria-label={`Row ${(data.page - 1) * data.page_size + index + 1}; press Enter to see all of it`}
                        onClick={open}
                        onKeyDown={(event) => {
                          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                            event.preventDefault();
                            open();
                          }
                        }}
                        className={cn("cursor-pointer transition-colors hover:bg-sunken/80 focus-visible:bg-sunken/80", selected && "bg-accent-soft/70")}
                      >
                        {data.columns.map((column, i) => {
                          const numeric = isNumericType(column.type);
                          return (
                            <td key={column.name} className={cn("max-w-[20rem] truncate px-3 py-2.5 align-middle first:pl-5", numeric && "text-right", column.is_primary_key && "font-medium")}>
                              <CellValue value={row[i]} numeric={numeric} />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : null}
        {data && (
          <Pagination
            className="border-t border-line/70"
            page={data.page}
            pageSize={data.page_size}
            total={data.total_rows}
            noun={hasCriteria ? "matching rows" : "rows"}
            disabled={query.isFetching}
            onPageChange={setPage}
          >
            <span className="hidden sm:inline" title="How long the database took">
              {formatDuration(data.duration_ms)}
            </span>
          </Pagination>
        )}
      </div>

      {data && (
        <details className="qf-card px-5 py-3">
          <summary className="cursor-pointer select-none text-xs font-medium text-muted hover:text-fg">See the SQL behind this view (for people who know SQL)</summary>
          <div className="mt-3 space-y-2">
            <CodeBlock code={data.sql_preview} language="sql" maxHeight={180} />
            <Button size="sm" icon={<TerminalSquare />} onClick={() => openInStudio(navigate, { sql: data.sql_preview, title: table })}>
              Open in SQL Studio
            </Button>
          </div>
        </details>
      )}
    </div>
  );
}
