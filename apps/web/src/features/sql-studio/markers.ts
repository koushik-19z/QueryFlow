// Turns the server's policy violations into editor squiggles. This only locates where to draw a marker the
// server already reported; it never decides whether SQL is safe.
import type { SqlEditorMarker } from "@/components";
import type { PolicyResult, PolicyViolation } from "@/lib/api/types";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function locate(sql: string, name: string): { line: number; column: number; endColumn: number } | null {
  const bare = name.split(".").pop()?.replace(/"/g, "") ?? "";
  if (!bare) return null;
  const match = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(bare)}(?![A-Za-z0-9_$])`, "i").exec(sql);
  if (!match) return null;
  const before = sql.slice(0, match.index);
  const line = before.split("\n").length;
  const column = match.index - (before.lastIndexOf("\n") + 1) + 1;
  return { line, column, endColumn: column + bare.length };
}

function firstContentLine(sql: string): number {
  const lines = sql.split("\n");
  const index = lines.findIndex((l) => l.trim() !== "");
  return index < 0 ? 1 : index + 1;
}

function identifierOf(violation: PolicyViolation): string | null {
  const d = violation.detail ?? {};
  for (const key of ["column", "table", "function", "object", "schema"]) {
    const value = (d as Record<string, unknown>)[key];
    if (typeof value === "string" && value) return value;
  }
  return null;
}

export function policyMarkers(policy: PolicyResult | null, sql: string): SqlEditorMarker[] {
  if (!policy || policy.violations.length === 0) return [];
  const fallbackLine = firstContentLine(sql);
  return policy.violations.map((violation) => {
    const d = violation.detail ?? {};
    if (typeof d.line === "number") {
      return { line: d.line, column: typeof d.column === "number" ? d.column : 1, message: violation.message, severity: "error" as const };
    }
    const name = identifierOf(violation);
    const found = name ? locate(sql, name) : null;
    if (found) return { ...found, message: violation.message, severity: "error" as const };
    return { line: fallbackLine, column: 1, message: violation.message, severity: "error" as const };
  });
}
