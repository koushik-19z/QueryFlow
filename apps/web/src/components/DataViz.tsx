import { useId, type ReactNode } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import { formatNumber } from "@/lib/format";
import { cn } from "./cn";

// ---- Sparkline -------------------------------------------------------------------------------

export interface SparklineProps {
  values: number[];
  /** Pixel height. Width always fills the parent. Default 56. */
  height?: number;
  /** "brand" (orange on light cards) or "light" (for the dark feature card). */
  tone?: "brand" | "light";
  /** Accessible description; when omitted the sparkline is decorative (aria-hidden). */
  ariaLabel?: string;
  className?: string;
}

/** Smooth path through the points (Catmull-Rom converted to cubic Bezier). */
function smoothPath(points: [number, number][]): string {
  if (points.length === 0) return "";
  if (points.length === 1) {
    const [x, y] = points[0] as [number, number];
    return `M${x},${y}`;
  }
  let d = `M${points[0]![0]},${points[0]![1]}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
  }
  return d;
}

/** Smooth orange line with a soft gradient fill. Pure SVG, no chart library. */
export function Sparkline({ values, height = 56, tone = "brand", ariaLabel, className }: SparklineProps) {
  const gradientId = `qf-spark-${useId().replace(/:/g, "")}`;
  const data = values.length === 1 ? [values[0] as number, values[0] as number] : values;
  const W = 100;
  const H = 40;
  const pad = 4;
  const max = Math.max(...data, 0);
  const min = Math.min(...data, 0);
  const span = max - min || 1;
  const points: [number, number][] = data.map((v, i) => [
    data.length === 1 ? W / 2 : (i / (data.length - 1)) * W,
    pad + (1 - (v - min) / span) * (H - pad * 2),
  ]);
  const line = smoothPath(points);
  const area = points.length > 1 ? `${line} L${W},${H} L0,${H} Z` : "";
  const stroke = tone === "light" ? "rgb(var(--qf-brand-hover))" : "rgb(var(--qf-brand))";

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className={cn("block w-full overflow-visible", className)}
      style={{ height }}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: stroke, stopOpacity: tone === "light" ? 0.45 : 0.22 }} />
          <stop offset="100%" style={{ stopColor: stroke, stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      {data.length === 0 ? null : (
        <>
          {area && <path d={area} style={{ fill: `url(#${gradientId})` }} />}
          <path d={line} fill="none" style={{ stroke }} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </>
      )}
    </svg>
  );
}

// ---- MiniBarChart ----------------------------------------------------------------------------

export interface MiniBarDatum {
  /** Short axis label ("Mon", "12"). */
  label: string;
  /** Orange part of the bar (for example succeeded runs). */
  value: number;
  /** Beige part stacked on top (for example failed + blocked runs). Optional. */
  secondary?: number;
  /** Full label for tooltips and screen readers ("Monday 1 December"). */
  title?: string;
}

export interface MiniBarChartProps {
  data: MiniBarDatum[];
  /** Plot height in px (labels are extra). Default 160. */
  height?: number;
  /** Names used in tooltips / the screen-reader table. */
  valueLabel?: string;
  secondaryLabel?: string;
  /** Accessible chart title (required: a data table with this caption is rendered for screen readers). */
  ariaLabel: string;
  /** Emphasize this bar's label (for example today). */
  highlightIndex?: number;
  className?: string;
}

/** Rounded pill bars, orange stacked under beige, like the reference "Summary" card. */
export function MiniBarChart({ data, height = 160, valueLabel = "Value", secondaryLabel = "Other", ariaLabel, highlightIndex, className }: MiniBarChartProps) {
  const max = Math.max(1, ...data.map((d) => d.value + (d.secondary ?? 0)));
  return (
    <div className={cn("w-full", className)}>
      <div className="flex items-end gap-1.5 sm:gap-2.5" style={{ height }} aria-hidden="true">
        {data.map((d, i) => {
          const total = d.value + (d.secondary ?? 0);
          const pct = total === 0 ? 0 : Math.max(8, (total / max) * 100);
          const valueShare = total === 0 ? 0 : (d.value / total) * 100;
          const tip = `${d.title ?? d.label}: ${formatNumber(d.value)} ${valueLabel.toLowerCase()}${d.secondary !== undefined ? `, ${formatNumber(d.secondary)} ${secondaryLabel.toLowerCase()}` : ""}`;
          return (
            <div key={`${d.label}-${i}`} className="group relative flex h-full min-w-0 flex-1 flex-col justify-end" title={tip}>
              {total === 0 ? (
                <div className="mx-auto h-2 w-full max-w-[44px] rounded-full bg-chart-2/70" />
              ) : (
                <div
                  className="mx-auto flex w-full max-w-[44px] flex-col-reverse overflow-hidden rounded-full transition-[filter] group-hover:brightness-95"
                  style={{ height: `${pct}%` }}
                >
                  <div className="w-full bg-chart-1" style={{ height: `${valueShare}%` }} />
                  <div className="w-full flex-1 bg-chart-2" />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex gap-1.5 sm:gap-2.5" aria-hidden="true">
        {data.map((d, i) => (
          <span key={`${d.label}-${i}`} className={cn("min-w-0 flex-1 truncate text-center text-2xs", i === highlightIndex ? "font-semibold text-fg" : "text-subtle")}>
            {d.label}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>{ariaLabel}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">{valueLabel}</th>
            {data.some((d) => d.secondary !== undefined) && <th scope="col">{secondaryLabel}</th>}
          </tr>
        </thead>
        <tbody>
          {data.map((d, i) => (
            <tr key={`${d.label}-${i}`}>
              <th scope="row">{d.title ?? d.label}</th>
              <td>{d.value}</td>
              {d.secondary !== undefined && <td>{d.secondary}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- TrendChip -------------------------------------------------------------------------------

export interface TrendChipProps {
  /** Percent change (11.5 = +11.5%). null = no comparison available ("New" / hidden). */
  value: number | null;
  /** Text after the number ("vs last week"). */
  suffix?: string;
  /** Which direction is good news. Default "up". Only affects the screen-reader wording. */
  goodWhen?: "up" | "down";
  /** "light" for use on the dark feature card. */
  tone?: "default" | "light";
  className?: string;
}

/** "↗ +11.5%" change indicator. */
export function TrendChip({ value, suffix, goodWhen = "up", tone = "default", className }: TrendChipProps) {
  if (value === null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 10) / 10;
  const dir = rounded > 0 ? "up" : rounded < 0 ? "down" : "flat";
  const Icon = dir === "up" ? ArrowUpRight : dir === "down" ? ArrowDownRight : ArrowRight;
  const text = `${rounded > 0 ? "+" : ""}${rounded.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
  const good = dir === "flat" ? null : dir === goodWhen;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", tone === "light" ? "text-feature-muted" : "text-muted", className)}>
      <Icon className={cn("h-3.5 w-3.5", tone === "light" ? "text-brand-hover" : "text-brand")} aria-hidden="true" />
      <span>
        {text}
        {suffix && <span className="font-normal"> {suffix}</span>}
      </span>
      {good !== null && <span className="sr-only">{good ? "(better)" : "(worse)"}</span>}
    </span>
  );
}

/** Percent change helper for TrendChip: null when there is no baseline. */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}

// ---- StatCard --------------------------------------------------------------------------------

export interface StatCardProps {
  /** Icon shown in a small circle before the label. */
  icon?: ReactNode;
  label: ReactNode;
  /** The big number (already formatted) or any node. */
  value: ReactNode;
  /** Percent change vs the previous period (see TrendChip). */
  trend?: number | null;
  trendSuffix?: string;
  trendGoodWhen?: "up" | "down";
  /** Small muted line under the value ("of 12 tables"). */
  hint?: ReactNode;
  /** Values for a sparkline at the bottom of the card. */
  sparkline?: number[];
  sparklineLabel?: string;
  /** "feature" = the warm dark-brown card (use once per dashboard). */
  variant?: "default" | "feature";
  /** Shows skeletons instead of the value. */
  loading?: boolean;
  /** Extra content at the bottom (a link, a button). */
  footer?: ReactNode;
  className?: string;
}

/** Stat tile: icon circle, label, trend chip, big tabular number, optional sparkline. */
export function StatCard({
  icon,
  label,
  value,
  trend,
  trendSuffix,
  trendGoodWhen,
  hint,
  sparkline,
  sparklineLabel,
  variant = "default",
  loading = false,
  footer,
  className,
}: StatCardProps) {
  const feature = variant === "feature";
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col rounded-2xl p-4 sm:p-5",
        feature ? "qf-feature shadow-card ring-1 ring-black/5" : "qf-card",
        className,
      )}
    >
      <div className="flex items-center gap-2.5">
        {icon !== undefined && (
          <span
            className={cn(
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-full [&>svg]:h-4 [&>svg]:w-4",
              feature ? "bg-white/10 text-feature-fg" : "bg-sunken text-fg ring-1 ring-line",
            )}
            aria-hidden="true"
          >
            {icon}
          </span>
        )}
        <span className={cn("line-clamp-2 min-w-0 text-sm font-medium leading-tight", feature ? "text-feature-fg" : "text-fg")}>{label}</span>
      </div>
      {loading ? (
        <div className="mt-4 space-y-2" aria-hidden="true">
          <div className={cn("h-3 w-14 animate-pulse rounded-full", feature ? "bg-white/15" : "bg-line")} />
          <div className={cn("h-7 w-24 animate-pulse rounded-lg", feature ? "bg-white/15" : "bg-line")} />
        </div>
      ) : (
        <>
          {trend !== undefined && (
            <TrendChip value={trend} suffix={trendSuffix} goodWhen={trendGoodWhen} tone={feature ? "light" : "default"} className="mt-4" />
          )}
          <p className={cn("text-[26px] font-semibold leading-tight tabular-nums tracking-tight", trend !== undefined ? "mt-1" : "mt-4", feature ? "text-feature-fg" : "text-fg")}>
            {value}
          </p>
          {hint !== undefined && <p className={cn("mt-0.5 text-xs", feature ? "text-feature-muted" : "text-muted")}>{hint}</p>}
        </>
      )}
      {sparkline && sparkline.length > 0 && (
        <div className="mt-auto pt-4">
          <Sparkline values={sparkline} tone={feature ? "light" : "brand"} ariaLabel={sparklineLabel} height={48} />
        </div>
      )}
      {footer !== undefined && <div className={cn("pt-3 text-xs", feature ? "text-feature-muted" : "text-muted")}>{footer}</div>}
    </div>
  );
}
