import { useEffect, useId, useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import type { ResultColumn } from "@/lib/api/types";
import { formatCell, formatNumber, truncateText } from "@/lib/format";
import { useChartColors } from "./chartTheme";
import { SegmentedControl } from "./Tabs";
import { cn } from "./cn";

interface ResultChartProps {
  columns: ResultColumn[];
  rows: unknown[][];
  numericColumns: boolean[];
}

const MAX_POINTS = 200;
const ID_LIKE = /(^id$|_id$)/i;

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** Quick chart of a query result: one label column on X, one or more numeric columns as rounded bars or a smooth line. */
export default function ResultChart({ columns, rows, numericColumns }: ResultChartProps) {
  const xId = useId();
  const gradientId = useId().replace(/:/g, "");
  const colors = useChartColors();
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

  const tooltipStyle = {
    backgroundColor: colors.surface,
    border: `1px solid ${colors.line}`,
    borderRadius: 14,
    fontSize: 12,
    color: colors.fg,
    boxShadow: "0 12px 30px -12px rgba(17,17,17,0.25)",
  };

  const series = yIndexes.map((i, n) => ({ key: `y${i}`, name: columns[i]?.name ?? `column ${i + 1}`, color: colors.series[n % colors.series.length] as string }));
  const barRadius = data.length > 40 ? 4 : 10;
  const axis = { fontSize: 11, fill: colors.axis };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <label htmlFor={xId} className="flex items-center gap-1.5 text-muted">
          Label (X axis)
          <select id={xId} value={xIndex} onChange={(e) => setXIndex(Number(e.target.value))} className="qf-field h-8 w-auto rounded-full py-0 pr-7 text-xs">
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
                  "rounded-full border px-2.5 py-1 text-2xs font-medium transition-colors",
                  active ? "border-accent/30 bg-accent-soft text-accent" : "border-line-strong text-muted hover:bg-sunken",
                )}
              >
                {columns[i]?.name}
              </button>
            );
          })}
        </fieldset>
        <SegmentedControl<"bar" | "line">
          className="ml-auto"
          size="sm"
          label="Chart type"
          value={kind}
          onChange={setKind}
          options={[
            { value: "bar", label: "Bars" },
            { value: "line", label: "Line" },
          ]}
        />
      </div>

      <div className="h-72 w-full" role="img" aria-label={`${kind === "bar" ? "Bar" : "Line"} chart of ${series.map((s) => s.name).join(", ")} by ${columns[xIndex]?.name ?? "row"}`}>
        <ResponsiveContainer width="100%" height="100%">
          {kind === "bar" ? (
            <BarChart data={data} margin={{ top: 8, right: 8, bottom: 4, left: 0 }} barCategoryGap="22%">
              <CartesianGrid stroke={colors.grid} strokeDasharray="4 4" vertical={false} />
              <XAxis dataKey="__x" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
              <YAxis tick={axis} axisLine={false} tickLine={false} width={52} tickFormatter={(v: number) => formatNumber(v)} />
              <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: colors.grid, opacity: 0.6, radius: 10 } as never} formatter={(value: number | string) => (typeof value === "number" ? formatNumber(value) : value)} />
              {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" />}
              {series.map((s) => (
                <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[barRadius, barRadius, barRadius, barRadius]} maxBarSize={44} isAnimationActive={false} />
              ))}
            </BarChart>
          ) : (
            <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
              <defs>
                {series.map((s) => (
                  <linearGradient key={s.key} id={`${gradientId}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke={colors.grid} strokeDasharray="4 4" vertical={false} />
              <XAxis dataKey="__x" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
              <YAxis tick={axis} axisLine={false} tickLine={false} width={52} tickFormatter={(v: number) => formatNumber(v)} />
              <ChartTooltip contentStyle={tooltipStyle} formatter={(value: number | string) => (typeof value === "number" ? formatNumber(value) : value)} />
              {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" />}
              {series.map((s) => (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.name}
                  stroke={s.color}
                  strokeWidth={2.5}
                  fill={`url(#${gradientId}-${s.key})`}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: colors.surface }}
                  isAnimationActive={false}
                  connectNulls
                />
              ))}
            </AreaChart>
          )}
        </ResponsiveContainer>
      </div>
      {rows.length > MAX_POINTS && <p className="text-xs text-muted">Charting the first {MAX_POINTS} of {formatNumber(rows.length)} rows shown.</p>}
    </div>
  );
}
