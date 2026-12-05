// Draws the diagram as a standalone SVG (and rasterises it to PNG) from the model and the current node positions.
// Nothing leaves the browser.
import { tokenColor } from "./Diagram";
import { HEADER_HEIGHT, nodeHeight, NODE_WIDTH, ROW_HEIGHT, type DiagramLink, type DiagramTable, type Point } from "./model";

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

export function buildDiagramSvg(tables: DiagramTable[], links: DiagramLink[], positions: Record<string, Point>): { svg: string; width: number; height: number } {
  const colors = {
    canvas: tokenColor("--qf-canvas"),
    surface: tokenColor("--qf-surface"),
    sunken: tokenColor("--qf-sunken"),
    line: tokenColor("--qf-line-strong"),
    hairline: tokenColor("--qf-line"),
    fg: tokenColor("--qf-fg"),
    muted: tokenColor("--qf-muted"),
    subtle: tokenColor("--qf-subtle"),
    pk: tokenColor("--qf-brand"),
    pkRow: tokenColor("--qf-accent-soft"),
    fk: tokenColor("--qf-muted"),
  };
  const margin = 32;
  const placed = tables.map((table) => ({ table, pos: positions[table.id] ?? { x: 0, y: 0 }, height: nodeHeight(table) }));
  if (placed.length === 0) return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"/>`, width: 200, height: 80 };
  const minX = Math.min(...placed.map((p) => p.pos.x)) - margin;
  const minY = Math.min(...placed.map((p) => p.pos.y)) - margin;
  const maxX = Math.max(...placed.map((p) => p.pos.x + NODE_WIDTH)) + margin;
  const maxY = Math.max(...placed.map((p) => p.pos.y + p.height)) + margin;
  const width = Math.ceil(maxX - minX);
  const height = Math.ceil(maxY - minY);
  const byId = new Map(placed.map((p) => [p.table.id, p]));

  function anchorY(entry: (typeof placed)[number], column: string | null): number {
    const index = column ? entry.table.columns.findIndex((c) => c.name === column) : -1;
    return index >= 0 ? entry.pos.y + HEADER_HEIGHT + index * ROW_HEIGHT + ROW_HEIGHT / 2 : entry.pos.y + HEADER_HEIGHT / 2;
  }

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${minX} ${minY} ${width} ${height}" font-family="ui-monospace, Consolas, Menlo, monospace" font-size="11">`,
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${colors.subtle}"/></marker></defs>`,
    `<rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="${colors.canvas}"/>`,
  );

  for (const link of links) {
    const from = byId.get(link.from);
    const to = byId.get(link.to);
    if (!from || !to || link.from === link.to) continue;
    const x1 = from.pos.x + NODE_WIDTH;
    const y1 = anchorY(from, link.fromColumn);
    const x2 = to.pos.x;
    const y2 = anchorY(to, link.toColumn);
    const bend = Math.max(40, Math.abs(x2 - x1) / 2);
    parts.push(
      `<path d="M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}" fill="none" stroke="${colors.subtle}" stroke-width="1.5"${link.low ? ' stroke-dasharray="5 4"' : ""} marker-end="url(#arrow)"/>`,
    );
    const lx = (x1 + x2) / 2;
    const ly = (y1 + y2) / 2;
    const labelWidth = link.label.length * 6 + 10;
    parts.push(
      `<rect x="${lx - labelWidth / 2}" y="${ly - 8}" width="${labelWidth}" height="16" rx="8" fill="${colors.surface}" stroke="${colors.line}"/>`,
      `<text x="${lx}" y="${ly + 3.5}" text-anchor="middle" font-size="10" font-weight="600" fill="${colors.muted}">${esc(link.label)}</text>`,
    );
  }

  placed.forEach(({ table, pos, height: h }, tableIndex) => {
    const clipId = `c${tableIndex}`;
    parts.push(
      `<clipPath id="${clipId}"><rect x="${pos.x}" y="${pos.y}" width="${NODE_WIDTH}" height="${h}" rx="16"/></clipPath>`,
      `<g clip-path="url(#${clipId})">`,
      `<rect x="${pos.x}" y="${pos.y}" width="${NODE_WIDTH}" height="${h}" fill="${colors.surface}"/>`,
      `<line x1="${pos.x}" y1="${pos.y + HEADER_HEIGHT}" x2="${pos.x + NODE_WIDTH}" y2="${pos.y + HEADER_HEIGHT}" stroke="${colors.hairline}"/>`,
      `<text x="${pos.x + 12}" y="${pos.y + HEADER_HEIGHT / 2 + 4}" font-size="12" font-weight="700" fill="${colors.fg}">${
        table.schema ? `<tspan font-weight="400" fill="${colors.subtle}">${esc(table.schema)}.</tspan>` : ""
      }${esc(clip(table.title, 26 - (table.schema?.length ?? 0)))}</text>`,
    );
    table.columns.forEach((column, index) => {
      const y = pos.y + HEADER_HEIGHT + index * ROW_HEIGHT + ROW_HEIGHT / 2 + 4;
      if (column.pk) parts.push(`<rect x="${pos.x}" y="${pos.y + HEADER_HEIGHT + index * ROW_HEIGHT}" width="${NODE_WIDTH}" height="${ROW_HEIGHT}" fill="${colors.pkRow}"/>`);
      const marker = column.pk ? "PK" : column.fk ? "FK" : "";
      if (marker) parts.push(`<text x="${pos.x + 8}" y="${y}" font-size="8.5" font-weight="700" fill="${column.pk ? colors.pk : colors.fk}">${marker}</text>`);
      parts.push(
        `<text x="${pos.x + 26}" y="${y}"${column.pk ? ' font-weight="700"' : ""} fill="${colors.fg}">${esc(clip(column.name, 20))}</text>`,
        `<text x="${pos.x + NODE_WIDTH - 8}" y="${y}" text-anchor="end" fill="${colors.subtle}">${esc(clip(column.type, 14))}${!column.nullable && !column.pk ? " *" : ""}</text>`,
      );
    });
    parts.push(`</g>`, `<rect x="${pos.x}" y="${pos.y}" width="${NODE_WIDTH}" height="${h}" rx="16" fill="none" stroke="${colors.line}"/>`);
  });

  parts.push(`</svg>`);
  return { svg: parts.join(""), width, height };
}

/** Rasterises an SVG string to a PNG blob at 2x (capped so very large diagrams stay within canvas limits). */
export async function svgToPng(svg: string, width: number, height: number): Promise<Blob> {
  const scale = Math.min(2, 8000 / Math.max(width, height));
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("The diagram could not be rendered as an image."));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is not available in this browser.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed."))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
