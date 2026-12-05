import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, BarChart3, Check, Copy, Download, Table2 } from "lucide-react";
import type { ResultColumn, TruncationReason } from "@/lib/api/types";
import { copyText, downloadText, toCsv } from "@/lib/csv";
import { formatCell, formatDuration, formatNumber, isNumericType } from "@/lib/format";
import { Button } from "./Button";
import { EmptyState, ErrorBanner, Spinner } from "./Feedback";
import { cn } from "./cn";

export interface ResultGridProps {
  columns: ResultColumn[];
  rows: unknown[][];
  /** Row count reported by the server (defaults to rows.length). */
  rowCount?: number;
  truncated?: boolean;
  truncationReason?: TruncationReason | null;
  durationMs?: number;
  loading?: boolean;
  error?: unknown;
  /** Enables client-side CSV export of the rows shown ("students" -> students.csv). */
  exportFileName?: string;
  /** Table | Chart toggle (recharts) when there is a numeric column. Default true. */
  showChart?: boolean;
  onRowClick?(row: unknown[], index: number): void;
  emptyMessage?: string;
  /** Height cap of the whole grid. Default 440. Pass "100%" to fill a parent that has a height. */
  maxHeight?: number | string;
  className?: string;
}

const ResultChart = lazy(() => import("./ResultChart"));

const ROW_HEIGHT = 30;
const OVERSCAN = 12;
const INDEX_WIDTH = 52;
const MAX_CELL_CHARS = 300;

function compareValues(a: unknown, b: unknown): number {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1; // NULLs last
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return formatCell(a).localeCompare(formatCell(b), undefined, { numeric: true, sensitivity: "base" });
}

function isNumericColumn(column: ResultColumn, rows: unknown[][], index: number): boolean {
  if (isNumericType(column.type)) return true;
  let seen = 0;
  for (const row of rows.slice(0, 50)) {
    const value = row[index];
    if (value === null || value === undefined) continue;
    if (typeof value !== "number") return false;
    seen += 1;
  }
  return seen > 0;
}

function truncationText(reason: TruncationReason | null | undefined, shown: number): string {
  if (reason === "byte_limit") return `Showing the first ${formatNumber(shown)} rows. The result was cut at the server's size limit; more rows exist.`;
  return `Showing the first ${formatNumber(shown)} rows. The result was cut at the server's row limit; more rows exist. Add a tighter WHERE or LIMIT to see specific rows.`;
}

/** Virtualized result table: column types, NULL styling, truncation notice, copy cell, CSV export, quick chart. */
export function ResultGrid({
  columns,
  rows,
  rowCount,
  truncated = false,
  truncationReason,
  durationMs,
  loading = false,
  error,
  exportFileName,
  showChart = true,
  onRowClick,
  emptyMessage = "The query returned no rows.",
  maxHeight = 440,
  className,
}: ResultGridProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(400);
  const [view, setView] = useState<"table" | "chart">("table");
  const [sort, setSort] = useState<{ column: number; dir: "asc" | "desc" } | null>(null);
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  const [copied, setCopied] = useState(false);

  // Reset view state when a different result arrives.
  const signature = `${columns.map((c) => c.name).join("|")}#${rows.length}`;
  useEffect(() => {
    setSort(null);
    setSelected(null);
    setScrollTop(0);
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [signature]);

  const numericColumns = useMemo(() => columns.map((column, i) => isNumericColumn(column, rows, i)), [columns, rows]);
  const chartable = showChart && rows.length > 0 && columns.length >= 1 && numericColumns.some(Boolean);
  const activeView = chartable ? view : "table";

  // The scroller only exists in the table view; re-measure whenever it (re)mounts.
  const gridVisible = !error && !(loading && rows.length === 0) && (columns.length > 0 || rows.length > 0) && activeView === "table";
  useEffect(() => {
    const element = scrollerRef.current;
    if (!gridVisible || !element) return;
    const update = () => setViewportHeight(element.clientHeight || 400);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [gridVisible]);

  // Order of original row indexes after client-side sorting (sorting never re-queries the database).
  const order = useMemo(() => {
    const indexes = rows.map((_, i) => i);
    if (!sort) return indexes;
    const factor = sort.dir === "asc" ? 1 : -1;
    return indexes.sort((a, b) => {
      const left = rows[a]?.[sort.column];
      const right = rows[b]?.[sort.column];
      const leftNull = left === null || left === undefined;
      const rightNull = right === null || right === undefined;
      if (leftNull || rightNull) return compareValues(left, right); // NULLs stay last in both directions
      return factor * compareValues(left, right) || a - b;
    });
  }, [rows, sort]);

  const widths = useMemo(() => {
    const sample = rows.slice(0, 100);
    return columns.map((column, i) => {
      let chars = Math.max(column.name.length + 3, column.type.length);
      for (const row of sample) {
        const length = formatCell(row[i]).length;
        if (length > chars) chars = length;
      }
      return Math.round(Math.min(Math.max(chars * 7.4 + 26, 90), 360));
    });
  }, [columns, rows]);
  const totalWidth = INDEX_WIDTH + widths.reduce((sum, w) => sum + w, 0);

  const total = order.length;
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(total, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const visible = order.slice(start, end);

  const selectedValue = selected ? rows[selected.row]?.[selected.column] : undefined;
  const selectedColumn = selected ? columns[selected.column] : undefined;

  async function copySelected() {
    if (!selected) return;
    const value = rows[selected.row]?.[selected.column];
    const ok = await copyText(value === null || value === undefined ? "" : formatCell(value));
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!selected) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      if (window.getSelection()?.toString()) return; // let a native text selection copy normally
      event.preventDefault();
      void copySelected();
      return;
    }
    const position = order.indexOf(selected.row);
    let nextPosition = position;
    let nextColumn = selected.column;
    if (event.key === "ArrowDown") nextPosition = Math.min(total - 1, position + 1);
    else if (event.key === "ArrowUp") nextPosition = Math.max(0, position - 1);
    else if (event.key === "ArrowRight") nextColumn = Math.min(columns.length - 1, selected.column + 1);
    else if (event.key === "ArrowLeft") nextColumn = Math.max(0, selected.column - 1);
    else if (event.key === "Escape") {
      setSelected(null);
      return;
    } else return;
    event.preventDefault();
    const nextRow = order[nextPosition];
    if (nextRow === undefined) return;
    setSelected({ row: nextRow, column: nextColumn });
    const scroller = scrollerRef.current;
    if (scroller) {
      const top = nextPosition * ROW_HEIGHT;
      if (top < scroller.scrollTop) scroller.scrollTop = top;
      else if (top + ROW_HEIGHT * 2 > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + ROW_HEIGHT * 2 - scroller.clientHeight;
    }
  }

  function exportCsv() {
    if (!exportFileName) return;
    const name = exportFileName.toLowerCase().endsWith(".csv") ? exportFileName : `${exportFileName}.csv`;
    downloadText(
      name,
      toCsv(
        columns,
        order.map((i) => rows[i] ?? []),
      ),
      "text/csv",
    );
  }

  function toggleSort(column: number) {
    setSort((prev) => {
      if (!prev || prev.column !== column) return { column, dir: "asc" };
      if (prev.dir === "asc") return { column, dir: "desc" };
      return null;
    });
  }

  const shown = rows.length;
  const hasColumns = columns.length > 0;

  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden rounded-md border border-line bg-surface", className)} style={{ maxHeight }}>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3 py-1.5 text-xs text-muted">
        {loading ? (
          <Spinner size="sm" label="Running…" />
        ) : (
          <span className="font-medium text-fg" aria-live="polite">
            {formatNumber(rowCount ?? shown)} {(rowCount ?? shown) === 1 ? "row" : "rows"}
          </span>
        )}
        {hasColumns && <span>{columns.length} {columns.length === 1 ? "column" : "columns"}</span>}
        {durationMs !== undefined && <span>{formatDuration(durationMs)}</span>}
        {truncated && (
          <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-soft px-2 py-0.5 text-2xs font-medium text-warning">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            Truncated
          </span>
        )}
        {sort && <span>Sorted in the browser (rows shown only)</span>}
        <div className="ml-auto flex items-center gap-1.5">
          {chartable && (
            <div className="inline-flex overflow-hidden rounded-md border border-line-strong" role="group" aria-label="Result view">
              <button
                type="button"
                aria-pressed={activeView === "table"}
                onClick={() => setView("table")}
                className={cn("inline-flex h-7 items-center gap-1 px-2 text-xs", activeView === "table" ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-sunken")}
              >
                <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                Table
              </button>
              <button
                type="button"
                aria-pressed={activeView === "chart"}
                onClick={() => setView("chart")}
                className={cn("inline-flex h-7 items-center gap-1 border-l border-line-strong px-2 text-xs", activeView === "chart" ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-sunken")}
              >
                <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                Chart
              </button>
            </div>
          )}
          {exportFileName && (
            <Button size="sm" icon={<Download />} disabled={shown === 0 || loading} onClick={exportCsv} title="Download the rows shown as CSV">
              Export CSV
            </Button>
          )}
        </div>
      </div>

      {truncated && !error && (
        <div role="status" className="flex items-start gap-2 border-b border-warning/30 bg-warning-soft px-3 py-1.5 text-xs text-fg">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span>{truncationText(truncationReason, shown)}</span>
        </div>
      )}

      {error ? (
        <ErrorBanner error={error} className="m-3" />
      ) : loading && shown === 0 ? (
        <div className="flex min-h-[140px] items-center justify-center">
          <Spinner label="Running query…" />
        </div>
      ) : !hasColumns && shown === 0 ? (
        <EmptyState icon={<Table2 />} title="No results" description={emptyMessage} />
      ) : activeView === "chart" ? (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <Suspense fallback={<div className="flex h-64 items-center justify-center"><Spinner label="Loading chart…" /></div>}>
            <ResultChart columns={columns} rows={rows} numericColumns={numericColumns} />
          </Suspense>
        </div>
      ) : (
        <>
          <div
            ref={scrollerRef}
            role="grid"
            aria-rowcount={total + 1}
            aria-colcount={columns.length + 1}
            aria-busy={loading}
            tabIndex={0}
            onKeyDown={onGridKeyDown}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            className={cn("relative min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40", loading && "opacity-60")}
          >
            <table className="border-separate border-spacing-0 text-xs" style={{ width: totalWidth, tableLayout: "fixed" }}>
              <colgroup>
                <col style={{ width: INDEX_WIDTH }} />
                {widths.map((width, i) => (
                  <col key={i} style={{ width }} />
                ))}
              </colgroup>
              <thead>
                <tr role="row">
                  <th scope="col" className="sticky left-0 top-0 z-20 border-b border-r border-line bg-sunken px-2 py-1.5 text-right font-normal text-subtle">
                    #
                  </th>
                  {columns.map((column, i) => {
                    const sorted = sort?.column === i ? sort.dir : null;
                    return (
                      <th
                        key={`${column.name}-${i}`}
                        scope="col"
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"}
                        className="sticky top-0 z-10 border-b border-r border-line bg-sunken p-0 text-left font-medium"
                      >
                        <button
                          type="button"
                          onClick={() => toggleSort(i)}
                          title={`${column.name} (${column.type}) - click to sort the rows shown`}
                          className="flex w-full items-center gap-1 px-2 py-1 text-left hover:bg-line/50"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-fg">{column.name}</span>
                            <span className="block truncate font-mono text-2xs font-normal text-subtle">{column.type}</span>
                          </span>
                          {sorted === "asc" && <ArrowUp className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />}
                          {sorted === "desc" && <ArrowDown className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {start > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={columns.length + 1} style={{ height: start * ROW_HEIGHT, padding: 0 }} />
                  </tr>
                )}
                {visible.map((rowIndex, offset) => {
                  const row = rows[rowIndex] ?? [];
                  const position = start + offset;
                  return (
                    <tr
                      key={rowIndex}
                      role="row"
                      aria-rowindex={position + 2}
                      onClick={onRowClick ? () => onRowClick(row, rowIndex) : undefined}
                      className={cn("group", onRowClick && "cursor-pointer")}
                      style={{ height: ROW_HEIGHT }}
                    >
                      <td className="sticky left-0 z-[5] border-b border-r border-line bg-sunken px-2 text-right font-mono text-2xs text-subtle">{position + 1}</td>
                      {columns.map((column, columnIndex) => {
                        const value = row[columnIndex];
                        const isNull = value === null || value === undefined;
                        const isSelected = selected?.row === rowIndex && selected.column === columnIndex;
                        const text = isNull ? "NULL" : formatCell(value);
                        return (
                          <td
                            key={columnIndex}
                            role="gridcell"
                            aria-selected={isSelected}
                            onClick={() => setSelected({ row: rowIndex, column: columnIndex })}
                            onDoubleClick={() => {
                              setSelected({ row: rowIndex, column: columnIndex });
                              void copyText(isNull ? "" : text).then((ok) => {
                                if (ok) {
                                  setCopied(true);
                                  window.setTimeout(() => setCopied(false), 1500);
                                }
                              });
                            }}
                            title={text.length > 40 ? text.slice(0, 600) : undefined}
                            className={cn(
                              "overflow-hidden text-ellipsis whitespace-nowrap border-b border-r border-line px-2 group-hover:bg-sunken/60",
                              numericColumns[columnIndex] && !isNull && "text-right font-mono tabular-nums",
                              isNull && "italic text-subtle",
                              typeof value === "boolean" && "font-mono",
                              isSelected && "bg-accent-soft outline outline-2 -outline-offset-2 outline-accent group-hover:bg-accent-soft",
                            )}
                          >
                            {text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text}
                            <span className="sr-only">{column.name}</span>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {end < total && (
                  <tr aria-hidden="true">
                    <td colSpan={columns.length + 1} style={{ height: (total - end) * ROW_HEIGHT, padding: 0 }} />
                  </tr>
                )}
              </tbody>
            </table>
            {shown === 0 && <p className="px-3 py-6 text-center text-sm text-muted">{emptyMessage}</p>}
          </div>

          {/* Selected cell detail: full value + copy */}
          {selected && selectedColumn && (
            <div className="flex items-start gap-2 border-t border-line bg-sunken/60 px-3 py-1.5 text-xs">
              <span className="shrink-0 font-medium text-muted">
                {selectedColumn.name}
                <span className="ml-1 font-mono text-2xs font-normal text-subtle">{selectedColumn.type}</span>
              </span>
              <span
                className={cn(
                  "max-h-16 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words font-mono",
                  selectedValue === null || selectedValue === undefined ? "italic text-subtle" : "text-fg",
                )}
              >
                {formatCell(selectedValue)}
              </span>
              <Button size="sm" variant="ghost" icon={copied ? <Check /> : <Copy />} onClick={() => void copySelected()}>
                {copied ? "Copied" : "Copy cell"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
