import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { listHistory } from "@/lib/api/endpoints";
import type { RunSource, RunSummary } from "@/lib/api/types";
import { toCsv } from "@/lib/csv";

/** GET /overview (docs/API.md 3.15). Counts of the caller's own activity in one workspace. */
export interface RunTotals {
  total: number;
  succeeded: number;
  failed: number;
  denied: number;
  other: number;
  rows_returned: number;
  avg_duration_ms: number | null;
}

export interface OverviewDay {
  date: string; // YYYY-MM-DD in the caller's time zone
  total: number;
  succeeded: number;
  failed: number;
  denied: number;
  other: number;
}

export interface Overview {
  workspace_id: string;
  days: number;
  tz_offset_minutes: number;
  from: string;
  to: string;
  runs: RunTotals;
  previous_runs: RunTotals;
  by_day: OverviewDay[];
  by_source: Partial<Record<RunSource, number>>;
  tables_browsed: number;
  previous_tables_browsed: number;
  getting_started: {
    asked_question: boolean;
    analyzed_image: boolean;
    browsed_table: boolean;
    ran_studio_query: boolean;
  };
}

export type Period = 7 | 30;

/** Minutes east of UTC for the browser's zone (UTC+6 -> 360). */
export function browserOffsetMinutes(): number {
  return -new Date().getTimezoneOffset();
}

export function useOverview(workspaceId: string, days: Period) {
  return useQuery({
    queryKey: ["overview", workspaceId, days],
    queryFn: () => api.get<Overview>("/overview", { workspace_id: workspaceId, days, tz_offset_minutes: browserOffsetMinutes() }),
    staleTime: 30_000,
  });
}

export const SOURCE_LABELS: Record<RunSource, string> = {
  studio: "SQL Studio",
  ask: "Ask QueryFlow",
  builder: "Query Builder",
  history_replay: "Run again from history",
  saved_query: "Saved query",
  image: "Diagram to tables",
  data_browser: "Table change",
  import: "File import",
};

const EXPORT_PAGE_SIZE = 100;
const EXPORT_MAX_PAGES = 20;

/** Every run of the period (newest first, up to 2,000) as CSV text. */
export async function historyCsv(workspaceId: string, from: string): Promise<{ csv: string; count: number; capped: boolean }> {
  const runs: RunSummary[] = [];
  let total = 0;
  for (let page = 1; page <= EXPORT_MAX_PAGES; page += 1) {
    const result = await listHistory({ workspace_id: workspaceId, from, page, page_size: EXPORT_PAGE_SIZE });
    total = result.total;
    runs.push(...result.items);
    if (runs.length >= total || result.items.length === 0) break;
  }
  const columns = ["when", "status", "where", "type", "rows", "duration_ms", "sql", "id"];
  const rows = runs.map((r) => [r.created_at, r.status, SOURCE_LABELS[r.source] ?? r.source, r.run_type, r.row_count, r.duration_ms, r.sql_preview, r.id]);
  return { csv: toCsv(columns, rows), count: runs.length, capped: runs.length < total };
}

/** Local-date helpers for chart labels ("2026-12-05" is a local calendar date, not an instant). */
export function parseLocalDate(isoDate: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}
