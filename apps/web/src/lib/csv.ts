// Client-side CSV export (RFC 4180 escaping) and download helpers.

type CsvColumn = string | { name: string };

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Escapes one CSV field: quotes when it contains a comma, quote, CR/LF or leading/trailing space,
 * and doubles embedded quotes. Text that a spreadsheet would treat as a formula (=, +, -, @, tab, CR
 * first) is prefixed with an apostrophe so exported data cannot execute in Excel/Sheets; plain
 * numbers such as "-3.5" are left alone.
 */
export function escapeCsvField(value: unknown): string {
  let text = cellText(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Builds CSV text (CRLF line endings, header row first). NULL becomes an empty field. */
export function toCsv(columns: CsvColumn[], rows: unknown[][]): string {
  const header = columns.map((c) => escapeCsvField(typeof c === "string" ? c : c.name)).join(",");
  const lines = rows.map((row) => columns.map((_, i) => escapeCsvField(row[i])).join(","));
  return [header, ...lines].join("\r\n") + "\r\n";
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Downloads text; CSV gets a UTF-8 BOM so Excel reads non-ASCII (for example Bangla) correctly. */
export function downloadText(filename: string, text: string, mime = "text/plain"): void {
  const isCsv = mime.startsWith("text/csv");
  const blob = new Blob(isCsv ? ["﻿", text] : [text], { type: `${mime};charset=utf-8` });
  downloadBlob(filename, blob);
}

/** Copies text to the clipboard; resolves false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
