import { useMemo } from "react";
import { useTheme } from "@/lib/theme";

export interface ChartColors {
  /** Orange: the main series / "succeeded". */
  primary: string;
  /** Beige: secondary series / "other". */
  secondary: string;
  /** Deep brown, then peach: extra series. */
  tertiary: string;
  quaternary: string;
  /** Categorical order for multi-series charts. */
  series: string[];
  axis: string;
  grid: string;
  fg: string;
  surface: string;
  line: string;
}

function token(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value ? `rgb(${value.split(/\s+/).join(", ")})` : fallback;
}

/**
 * Resolved chart colors for the current theme. SVG presentation attributes cannot read CSS
 * variables reliably, so charts take concrete rgb() strings from the design tokens.
 */
export function useChartColors(): ChartColors {
  const { theme } = useTheme();
  return useMemo(() => {
    const primary = token("--qf-chart-1", "rgb(242, 97, 13)");
    const secondary = token("--qf-chart-2", "rgb(232, 225, 215)");
    const tertiary = token("--qf-chart-3", "rgb(58, 36, 24)");
    const quaternary = token("--qf-chart-4", "rgb(251, 176, 120)");
    return {
      primary,
      secondary,
      tertiary,
      quaternary,
      series: [primary, tertiary, quaternary, secondary, token("--qf-info", "rgb(3, 105, 161)"), token("--qf-success", "rgb(21, 128, 61)")],
      axis: token("--qf-subtle", "rgb(116, 116, 111)"),
      grid: token("--qf-line", "rgb(236, 236, 233)"),
      fg: token("--qf-fg", "rgb(17, 17, 17)"),
      surface: token("--qf-raised", "rgb(255, 255, 255)"),
      line: token("--qf-line-strong", "rgb(221, 220, 215)"),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed when the theme class flips
  }, [theme]);
}
