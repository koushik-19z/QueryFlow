import { useEffect, useId, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import type { ResultColumn } from "@/lib/api/types";
import { formatCell, formatNumber, truncateText } from "@/lib/format";
import { cn } from "./cn";

interface ResultChartProps {
  columns: ResultColumn[];
  rows: unknown[][];
  numericColumns: boolean[];
}

const MAX_POINTS = 200;
// Categorical series colors (work on light and dark surfaces).
const SERIES = ["#6366f1", "#0ea5e9", "#f59e0b", "#10b981", "#ef4444", "#a855f7"];
const ID_LIKE = /(^id$|_id$)/i;

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** Quick chart of a query result: one label column on X, one or more numeric columns as bars or lines. */
export default function ResultChart({ columns, rows, numericColumns }: ResultChartProps) {
  const xId = useId();
  const numericIndexes = useMemo(() => columns.map((_, i) => i).filter((i) => numericColumns[i]), [columns, numericColumns]);

  const defaults = useMemo(() => {
    // X: first non-numeric column, else the first column. Y: numeric columns that are not X and not id-like.
    const firstLabel = columns.findIndex((_, i) => !numericColumns[i]);
    const x = firstLabel >= 0 ? firstLabel : 0;
    const candidates = numericIndexes.filter((i) => i !== x);
    const preferred = candidates.filter((i) => !ID_LIKE.test(columns[i]?.name ?? ""));
    const y = (preferred.length > 0 ? preferred : candidates).slice(0, 3);
    return { x, y: y.length > 0 ? y : numericIndexes.slice(0, 1) };
  }, [columns, numericColumns, numericIndexes]);

  const [xIndex, setXIndex] = useState(defaults.x);
  const [yIndexes, setYIndexes] = useState<number[]>(defaults.y);
  const [kind, setKind] = useState<"bar" | "line">("bar");

  useEffect(() => {
    setXIndex(defaults.x);
    setYIndexes(defaults.y);
  }, [defaults]);

  const data = useMemo(
    () =>
      rows.slice(0, MAX_POINTS).map((row) => {
        const point: Record<string, string | number | null> = { __x: truncateText(formatCell(row[xIndex]), 40) };
        for (const i of yIndexes) point[`y${i}`] = toNumber(row[i]);
        return point;
      }),
    [rows, xIndex, yIndexes],
  );

  function toggleY(index: number) {
    setYIndexes((prev) => (prev.includes(index) ? (prev.length > 1 ? prev.filter((i) => i !== index) : prev) : [...prev, index].slice(-6)));
  }

  const axisColor = "rgb(var(--qf-subtle))";
  const gridColor = "rgb(var(--qf-line))";
  const tooltipStyle = {
    backgroundColor: "rgb(var(--qf-raised))",
    border: "1px solid rgb(var(--qf-line-strong))",
    borderRadius: 8,
    fontSize: 12,
    color: "rgb(var(--qf-fg))",
  };

  const series = yIndexes.map((i, n) => ({ key: `y${i}`, name: columns[i]?.name ?? `column ${i + 1}`, color: SERIES[n % SERIES.length] as string }));
  const Chart = kind === "bar" ? BarChart : LineChart;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <label htmlFor={xId} className="flex items-center gap-1.5 text-muted">
          X axis
          <select id={xId} value={xIndex} onChange={(e) => setXIndex(Number(e.target.value))} className="qf-field h-7 w-auto py-0 text-xs">
            {columns.map((column, i) => (
              <option key={i} value={i}>
                {column.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="flex flex-wrap items-center gap-1.5">
          <legend className="float-left mr-1.5 text-muted">Values</legend>
          {numericIndexes.map((i) => {
            const active = yIndexes.includes(i);
            return (
              <button
                key={i}
                type="button"
                aria-pressed={active}
                onClick={() => toggleY(i)}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-2xs font-medium",
                  active ? "border-accent/40 bg-accent-soft text-accent" : "border-line-strong text-muted hover:bg-sunken",
                )}
              >
                {columns[i]?.name}
              </button>
            );
          })}
        </fieldset>
        <div className="ml-auto inline-flex overflow-hidden rounded-md border border-line-strong" role="group" aria-label="Chart type">
          {(["bar", "line"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={kind === option}
              onClick={() => setKind(option)}
              className={cn("h-7 px-2.5 text-xs capitalize first:border-r first:border-line-strong", kind === option ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-sunken")}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      <div className="h-72 w-full" role="img" aria-label={`${kind} chart of ${series.map((s) => s.name).join(", ")} by ${columns[xIndex]?.name ?? "row"}`}>
        <ResponsiveContainer width="100%" height="100%">
          <Chart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
            <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="__x" tick={{ fontSize: 11, fill: axisColor }} stroke={gridColor} interval="preserveStartEnd" minTickGap={12} />
            <YAxis tick={{ fontSize: 11, fill: axisColor }} stroke={gridColor} width={56} tickFormatter={(v: number) => formatNumber(v)} />
            <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: "rgb(var(--qf-line) / 0.4)" }} formatter={(value: number | string) => (typeof value === "number" ? formatNumber(value) : value)} />
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
            {series.map((s) =>
              kind === "bar" ? (
                <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[3, 3, 0, 0]} maxBarSize={48} isAnimationActive={false} />
              ) : (
                <Line key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2} dot={data.length <= 60} isAnimationActive={false} connectNulls />
              ),
            )}
          </Chart>
        </ResponsiveContainer>
      </div>
      {rows.length > MAX_POINTS && <p className="text-xs text-muted">Charting the first {MAX_POINTS} of {formatNumber(rows.length)} rows shown.</p>}
    </div>
  );
}
