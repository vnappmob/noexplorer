/*
 * Part of a copy of the AMBA app file `src/components/spreadsheet/canvas/paintCells.ts` at
 * commit 71782aa38, split out to keep files short. Until the app adopts this package, a fix goes
 * to both files. Changes here: `.js` import specifiers.
 */
/** Cell borders of the canvas grid: solid, dashed and double edges, skipping merge interiors. */
import { rgbaToCss as toCss, type TileEdge } from "./tileCodec.js";
import type { CellRef } from "./cellSource.js";
import type { Merge } from "./geometry.js";
import type { Ctx2D, Palette } from "./paintCells.js";

const cssCache = new Map<number, string>();
export function cssColor(c: number): string {
  let s = cssCache.get(c);
  if (s === undefined) {
    s = toCss(c);
    if (cssCache.size > 4096) cssCache.clear();
    cssCache.set(c, s);
  }
  return s;
}

const DASH: Record<string, number[]> = {
  dashed: [3, 1],
  dotted: [1, 1],
  hair: [1, 1],
  mediumDashed: [6, 2],
  dashDot: [6, 2, 2, 2],
  mediumDashDot: [6, 2, 2, 2],
  dashDotDot: [6, 2, 2, 2, 2, 2],
  mediumDashDotDot: [6, 2, 2, 2, 2, 2],
  slantDashDot: [6, 2, 2, 2],
};

export function edgeWidth(style: TileEdge["style"]): number {
  switch (style) {
    case "none":
      return 0;
    case "medium":
    case "mediumDashed":
    case "mediumDashDot":
    case "mediumDashDotDot":
    case "slantDashDot":
      return 2;
    case "thick":
    case "double":
      return 3;
    default:
      return 1;
  }
}

export function paintBorders(
  ctx: Ctx2D,
  ref: CellRef,
  r: number,
  c: number,
  X: (c: number) => number,
  Y: (r: number) => number,
  m: Merge | null,
  palette: Palette,
) {
  const [top, right, bottom, left] = ref.style.borders;
  if (top.style === "none" && right.style === "none" && bottom.style === "none" && left.style === "none") return;
  const x0 = X(c);
  const x1 = X(c + 1);
  const y0 = Y(r);
  const y1 = Y(r + 1);
  if (x1 <= x0 || y1 <= y0) return;
  if (top.style !== "none" && (!m || r === m.firstRow)) hLine(ctx, x0, x1, y0, top, palette);
  if (bottom.style !== "none" && (!m || r === m.lastRow)) hLine(ctx, x0, x1, y1, bottom, palette);
  if (left.style !== "none" && (!m || c === m.firstCol)) vLine(ctx, x0, y0, y1, left, palette);
  if (right.style !== "none" && (!m || c === m.lastCol)) vLine(ctx, x1, y0, y1, right, palette);
}

/** A border on the boundary at `y` (the gridline pixel is `y - 1`). */
function hLine(ctx: Ctx2D, x0: number, x1: number, y: number, e: TileEdge, palette: Palette) {
  const w = edgeWidth(e.style);
  ctx.fillStyle = e.color ? cssColor(e.color) : palette.text;
  if (e.style === "double") {
    ctx.fillRect(x0 - 1, y - 2, x1 - x0 + 1, 1);
    ctx.fillRect(x0 - 1, y, x1 - x0 + 1, 1);
    ctx.fillStyle = palette.paper;
    ctx.fillRect(x0, y - 1, x1 - x0 - 1, 1);
    return;
  }
  const dash = DASH[e.style];
  if (!dash) {
    ctx.fillRect(x0 - 1, y - 1 - Math.floor((w - 1) / 2), x1 - x0 + 1, w);
    return;
  }
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = w;
  ctx.setLineDash(dash);
  ctx.beginPath();
  const cy = y - 1 - Math.floor((w - 1) / 2) + w / 2;
  ctx.moveTo(x0 - 1, cy);
  ctx.lineTo(x1, cy);
  ctx.stroke();
  ctx.setLineDash([]);
}

function vLine(ctx: Ctx2D, x: number, y0: number, y1: number, e: TileEdge, palette: Palette) {
  const w = edgeWidth(e.style);
  ctx.fillStyle = e.color ? cssColor(e.color) : palette.text;
  if (e.style === "double") {
    ctx.fillRect(x - 2, y0 - 1, 1, y1 - y0 + 1);
    ctx.fillRect(x, y0 - 1, 1, y1 - y0 + 1);
    ctx.fillStyle = palette.paper;
    ctx.fillRect(x - 1, y0, 1, y1 - y0 - 1);
    return;
  }
  const dash = DASH[e.style];
  if (!dash) {
    ctx.fillRect(x - 1 - Math.floor((w - 1) / 2), y0 - 1, w, y1 - y0 + 1);
    return;
  }
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = w;
  ctx.setLineDash(dash);
  ctx.beginPath();
  const cx = x - 1 - Math.floor((w - 1) / 2) + w / 2;
  ctx.moveTo(cx, y0 - 1);
  ctx.lineTo(cx, y1);
  ctx.stroke();
  ctx.setLineDash([]);
}
