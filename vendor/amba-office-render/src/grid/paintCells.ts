/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/paintCells.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers; borders and text split out to `borders.ts` and `paintText.ts`; no formula view,
 * no AMBA-computed marks; selection colours in the palette.
 */
/**
 * Paints the cells of one region of the canvas grid (TASK-753): paper, loading
 * placeholders, gridlines, fills, merges, text and borders, in that order. All coordinates
 * are CSS pixels (the caller scales the context by `devicePixelRatio`).
 */
import { paintBorders } from "./borders.js";
import { hasValue, type CellSource } from "./cellSource.js";
import { fillCell, paintGraphic } from "./cellDecor.js";
import type { Region, SheetGeometry } from "./geometry.js";
import { paintText } from "./paintText.js";
import { OVERFLOW_LIMIT, type MeasureCache } from "./textLayout.js";

export { cellText, hAlignOf } from "./paintText.js";
export { edgeWidth } from "./borders.js";

/** The part of `CanvasRenderingContext2D` the grid uses (tests record it). */
export type Ctx2D = Pick<
  CanvasRenderingContext2D,
  | "save" | "restore" | "beginPath" | "rect" | "clip" | "fillRect" | "fillText" | "moveTo" | "lineTo" | "stroke"
  | "setLineDash" | "translate" | "rotate" | "setTransform" | "clearRect" | "measureText"
  | "font" | "fillStyle" | "strokeStyle" | "lineWidth" | "textAlign" | "textBaseline"
>;

export interface Palette {
  paper: string;
  grid: string;
  placeholder: string;
  text: string;
  headerBg: string;
  headerText: string;
  headerLine: string;
  headerActiveBg: string;
  headerActiveText: string;
  frozenLine: string;
  /** The selected range: translucent fill and outline. */
  selectionFill: string;
  selectionLine: string;
  /** Find matches (TASK-801): soft fill and outline; the current match stronger. */
  findFill: string;
  findLine: string;
  findCurrentFill: string;
  findCurrentLine: string;
}

export const LIGHT_PALETTE: Palette = {
  paper: "#FFFFFF",
  grid: "#D4D4D4",
  placeholder: "#F3F4F6",
  text: "#000000",
  headerBg: "#F3F4F6",
  headerText: "#4B5563",
  headerLine: "#D1D5DB",
  headerActiveBg: "#DBE7FB",
  headerActiveText: "#1D4ED8",
  frozenLine: "#6B7280",
  selectionFill: "rgba(26, 115, 232, 0.12)",
  selectionLine: "#1A73E8",
  // Find yellow, as ONLYOFFICE and Chrome mark matches (TASK-806): painted over the text, so
  // the fills are translucent (on white ≈ #FFF0B2 and #FFE066). The paper stays white in the
  // dark theme, so one set reads in both.
  findFill: "rgba(255, 204, 0, 0.30)",
  findLine: "rgba(217, 119, 6, 0.55)",
  findCurrentFill: "rgba(255, 204, 0, 0.60)",
  findCurrentLine: "#D97706",
};

/** Headers in the dark theme; the paper stays white, as in Excel. */
export const DARK_HEADERS: Partial<Palette> = {
  headerBg: "#2A2E35",
  headerText: "#C3C8D0",
  headerLine: "#41464F",
  headerActiveBg: "#1E3A5F",
  headerActiveText: "#9CC3FF",
};

export interface PaintOptions {
  geo: SheetGeometry;
  source: CellSource;
  measure: MeasureCache;
  palette: Palette;
  /** The context's current font (set only when it changes; reset by `save`/`restore`). */
  state: { font: string };
}

export interface PaintStats {
  cells: number;
  texts: number;
  placeholders: number;
  /** Drawings painted (one per region each crosses). */
  charts?: number;
}

export function paintRegion(ctx: Ctx2D, reg: Region, o: PaintOptions, stats: PaintStats) {
  const { geo, source, palette } = o;
  const X = (c: number) => geo.headerW + geo.cols.offset(c) - reg.sx;
  const Y = (r: number) => geo.headerH + geo.rows.offset(r) - reg.sy;

  ctx.save();
  ctx.beginPath();
  ctx.rect(reg.x, reg.y, reg.w, reg.h);
  ctx.clip();
  ctx.fillStyle = palette.paper;
  ctx.fillRect(reg.x, reg.y, reg.w, reg.h);

  // Rows shown (hidden ones have no height).
  const rows: number[] = [];
  for (let r = reg.r0; r <= reg.r1; r++) if (geo.rows.size(r) > 0) rows.push(r);
  const cols: number[] = [];
  for (let c = reg.c0; c <= reg.c1; c++) if (geo.cols.size(c) > 0) cols.push(c);

  // Loading placeholders: whole cells whose tile is not there yet.
  ctx.fillStyle = palette.placeholder;
  for (const r of rows) {
    for (const c of cols) {
      if (!source.loaded(r, c)) {
        ctx.fillRect(X(c), Y(r), geo.cols.size(c), geo.rows.size(r));
        stats.placeholders++;
      }
    }
  }

  // Gridlines on the right and bottom pixel of each cell.
  if (geo.showGridLines) {
    ctx.fillStyle = palette.grid;
    for (const c of cols) ctx.fillRect(X(c + 1) - 1, reg.y, 1, reg.h);
    for (const r of rows) ctx.fillRect(reg.x, Y(r + 1) - 1, reg.w, 1);
  }

  const merges = geo.mergesIn(reg.r0, reg.r1, reg.c0, reg.c1);
  const inMerge = (r: number, c: number) => geo.mergeAt(r, c) !== null;

  // Fills (a filled cell hides its gridlines, as in Excel).
  for (const r of rows) {
    source.forRow(r, reg.c0, reg.c1, (ref) => {
      stats.cells++;
      const fill = ref.style.fill;
      if (fill === null || geo.mergeAt(r, ref.cell.col)) return;
      fillCell(ctx, fill, ref.style.pattern, X(ref.cell.col) - 1, Y(r) - 1, geo.cols.size(ref.cell.col) + 1, geo.rows.size(r) + 1);
    });
  }
  // Merges: one area with the top-left cell's fill, no inner gridlines.
  for (const m of merges) {
    const ref = source.cellAt(m.firstRow, m.firstCol);
    const loaded = source.loaded(m.firstRow, m.firstCol);
    const x0 = X(m.firstCol);
    const y0 = Y(m.firstRow);
    const fill = loaded && ref?.style.fill != null;
    const box = [x0 - (fill ? 1 : 0), y0 - (fill ? 1 : 0), X(m.lastCol + 1) - x0 - (fill ? 0 : 1), Y(m.lastRow + 1) - y0 - (fill ? 0 : 1)] as const;
    if (fill) fillCell(ctx, ref!.style.fill!, ref!.style.pattern, ...box);
    else {
      ctx.fillStyle = !loaded ? palette.placeholder : palette.paper;
      ctx.fillRect(...box);
    }
  }
  // Data bars and icons of conditional formats, under the text.
  for (const r of rows) {
    source.forRow(r, reg.c0, reg.c1, (ref) => {
      const g = ref.cell.graphic;
      if (!g) return;
      const m = geo.mergeAt(r, ref.cell.col);
      const x0 = X(m ? m.firstCol : ref.cell.col);
      const y0 = Y(m ? m.firstRow : r);
      const w = (m ? X(m.lastCol + 1) : X(ref.cell.col + 1)) - x0;
      const h = (m ? Y(m.lastRow + 1) : Y(r + 1)) - y0;
      paintGraphic(ctx, g, x0, y0, w, h);
    });
  }

  // Text. Cells left and right of the region are scanned too: their text may overflow in.
  const scan0 = Math.max(0, reg.c0 - OVERFLOW_LIMIT);
  const scan1 = Math.min(geo.cols.count - 1, reg.c1 + OVERFLOW_LIMIT);
  for (const r of rows) {
    source.forRow(r, scan0, scan1, (ref) => {
      if (!hasValue(ref) || inMerge(r, ref.cell.col)) return;
      paintText(ctx, ref, { row: r, col: ref.cell.col, lastRow: r, lastCol: ref.cell.col }, X, Y, o, inMerge, reg, stats);
    });
  }
  for (const m of merges) {
    const ref = source.cellAt(m.firstRow, m.firstCol);
    if (hasValue(ref)) paintText(ctx, ref!, { row: m.firstRow, col: m.firstCol, lastRow: m.lastRow, lastCol: m.lastCol }, X, Y, o, inMerge, reg, stats);
  }

  // Borders, skipping the edges inside a merge.
  for (const r of rows) {
    source.forRow(r, reg.c0, reg.c1, (ref) => paintBorders(ctx, ref, r, ref.cell.col, X, Y, geo.mergeAt(r, ref.cell.col), palette));
  }
  for (const m of merges) {
    // A merge's edges come from its edge cells, which may sit outside the region's rows.
    for (let r = m.firstRow; r <= m.lastRow; r++) {
      if (r >= reg.r0 && r <= reg.r1) continue;
      source.forRow(r, Math.max(m.firstCol, reg.c0), Math.min(m.lastCol, reg.c1), (ref) => paintBorders(ctx, ref, r, ref.cell.col, X, Y, m, palette));
    }
  }

  ctx.restore();
  o.state.font = "";
}

