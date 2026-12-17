/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/paintGrid.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers, a local `colLetters`; no drawing selection or formula view; the selection painted
 * on the canvas (`marks`); no headers when the geometry has none.
 */
/**
 * One frame of the canvas grid (TASK-753): the four cell regions (main, frozen top, frozen
 * left, frozen corner), find marks and the selection over them, the frozen-pane lines, then the row and column headers, which stay
 * put while the cells scroll. The context is scaled to `devicePixelRatio` here, so callers
 * and the region painter work in CSS pixels. Where columns (rows) are hidden, the header shows
 * Excel's double divider (TASK-800), the place to drag or double-click to show them again.
 */
import { colLetters } from "./sheetLayout.js";
import type { CellRect, SheetGeometry, ViewState } from "./geometry.js";
import { paintRegion, type Ctx2D, type Palette, type PaintStats } from "./paintCells.js";
import type { CellSource } from "./cellSource.js";
import { paintFindMarks, paintSelection, type FindMarks, type SelectionMarks } from "./paintMarks.js";
import type { MeasureCache } from "./textLayout.js";
import { paintCharts, type GridChart } from "./sheetDrawings.js";

export interface FrameInput {
  geo: SheetGeometry;
  view: ViewState;
  dpr: number;
  source: CellSource;
  measure: MeasureCache;
  palette: Palette;
  /** Rows and columns highlighted in the headers (the selection). */
  selection?: CellRect | null;
  /** The selection painted over the cells (package addition). */
  marks?: SelectionMarks | null;
  /** Find matches to mark (TASK-801). */
  find?: FindMarks | null;
  /** Charts, pictures and shapes anchored on the sheet, painted over the cells. */
  charts?: GridChart[];
}

const HEADER_FONT = `12px system-ui, -apple-system, "Segoe UI", "Noto Sans", sans-serif`;
/** The second line of a hidden boundary's double divider, this far before the boundary. */
export const HIDDEN_MARK_GAP = 3;

/** The first index to paint from `c0`: hidden ones right before it get their marker too. */
function withHiddenBefore(size: (i: number) => number, c0: number): number {
  let i = c0;
  while (i > 0 && size(i - 1) <= 0) i--;
  return i;
}

/**
 * Excel's double divider where hidden columns (rows) start at view pixel `at`: the usual line
 * just before it plus one `HIDDEN_MARK_GAP` before, or after it at the header's first edge.
 */
function hiddenMark(ctx: Ctx2D, at: number, first: boolean, across: number, len: number, vertical: boolean) {
  const lines = first ? [at, at + 2] : [at - 1, at - HIDDEN_MARK_GAP];
  for (const p of lines) {
    if (vertical) ctx.fillRect(p, across, 1, len);
    else ctx.fillRect(across, p, len, 1);
  }
}

export function paintFrame(ctx: Ctx2D, f: FrameInput): PaintStats {
  const { geo, view, palette } = f;
  ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
  ctx.fillStyle = palette.paper;
  ctx.fillRect(0, 0, view.width, view.height);
  const stats: PaintStats = { cells: 0, texts: 0, placeholders: 0 };
  const opts = { geo, source: f.source, measure: f.measure, palette, state: { font: "" } };
  const regions = geo.regions(view);
  for (const reg of regions) paintRegion(ctx, reg, opts, stats);
  if (f.find) paintFindMarks(ctx, geo, regions, f.find, palette);
  if (f.charts?.length) stats.charts = paintCharts(ctx, geo, regions, f.charts, f.dpr);
  if (f.marks) paintSelection(ctx, geo, regions, f.marks, palette);

  // Frozen pane edges.
  ctx.fillStyle = palette.frozenLine;
  if (geo.frozenRows > 0) ctx.fillRect(geo.headerW, geo.headerH + geo.frozenH - 1, view.width - geo.headerW, 1);
  if (geo.frozenCols > 0) ctx.fillRect(geo.headerW + geo.frozenW - 1, geo.headerH, 1, view.height - geo.headerH);
  // A freeze wider (taller) than the view scrolls with the cells; its line moves with them (TASK-872).
  if (geo.looseRows > 0) {
    const y = geo.rowY(geo.looseRows, view) - 1;
    if (y >= geo.headerH + geo.frozenH && y < view.height) ctx.fillRect(geo.headerW, y, view.width - geo.headerW, 1);
  }
  if (geo.looseCols > 0) {
    const x = geo.colX(geo.looseCols, view) - 1;
    if (x >= geo.headerW + geo.frozenW && x < view.width) ctx.fillRect(x, geo.headerH, 1, view.height - geo.headerH);
  }

  if (geo.headerW > 0 || geo.headerH > 0) paintHeaders(ctx, f);
  return stats;
}

function paintHeaders(ctx: Ctx2D, f: FrameInput) {
  const { geo, view, palette } = f;
  const sel = f.selection ? geo.expand(f.selection) : null;
  ctx.font = HEADER_FONT;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";

  // Column headers: frozen columns, then the scrolling ones.
  ctx.fillStyle = palette.headerBg;
  ctx.fillRect(geo.headerW, 0, view.width - geo.headerW, geo.headerH);
  const colPanes: Array<[number, number, number, number, number]> = [];
  const mainC0 = Math.max(geo.frozenCols, geo.cols.indexAt(view.scrollLeft + geo.frozenW));
  const mainC1 = geo.cols.indexAt(view.scrollLeft + view.width - geo.headerW);
  colPanes.push([mainC0, mainC1, view.scrollLeft, geo.headerW + geo.frozenW, view.width]);
  if (geo.frozenCols > 0) colPanes.push([0, geo.frozenCols - 1, 0, geo.headerW, geo.headerW + geo.frozenW]);
  for (const [c0, c1, sx, clipL, clipR] of colPanes) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(clipL, 0, clipR - clipL, geo.headerH);
    ctx.clip();
    for (let c = withHiddenBefore((i) => geo.cols.size(i), c0); c <= c1; c++) {
      const w = geo.cols.size(c);
      const x = geo.headerW + geo.cols.offset(c) - sx;
      if (w <= 0) {
        // First of a hidden run: the double divider.
        if (c === 0 || geo.cols.size(c - 1) > 0) {
          ctx.fillStyle = palette.headerText;
          hiddenMark(ctx, x, c === 0, 0, geo.headerH, true);
        }
        continue;
      }
      const active = !!sel && c >= sel.firstCol && c <= sel.lastCol;
      if (active) {
        ctx.fillStyle = palette.headerActiveBg;
        ctx.fillRect(x, 0, w, geo.headerH);
      }
      ctx.fillStyle = palette.headerLine;
      ctx.fillRect(x + w - 1, 0, 1, geo.headerH);
      ctx.fillStyle = active ? palette.headerActiveText : palette.headerText;
      if (w > 10) ctx.fillText(colLetters(c + 1), x + w / 2, geo.headerH / 2);
    }
    ctx.restore();
  }
  ctx.fillStyle = palette.headerLine;
  ctx.fillRect(0, geo.headerH - 1, view.width, 1);

  // Row headers.
  ctx.fillStyle = palette.headerBg;
  ctx.fillRect(0, geo.headerH, geo.headerW, view.height - geo.headerH);
  const rowPanes: Array<[number, number, number, number, number]> = [];
  const mainR0 = Math.max(geo.frozenRows, geo.rows.indexAt(view.scrollTop + geo.frozenH));
  const mainR1 = geo.rows.indexAt(view.scrollTop + view.height - geo.headerH);
  rowPanes.push([mainR0, mainR1, view.scrollTop, geo.headerH + geo.frozenH, view.height]);
  if (geo.frozenRows > 0) rowPanes.push([0, geo.frozenRows - 1, 0, geo.headerH, geo.headerH + geo.frozenH]);
  for (const [r0, r1, sy, clipT, clipB] of rowPanes) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, clipT, geo.headerW, clipB - clipT);
    ctx.clip();
    for (let r = withHiddenBefore((i) => geo.rows.size(i), r0); r <= r1; r++) {
      const h = geo.rows.size(r);
      const y = geo.headerH + geo.rows.offset(r) - sy;
      if (h <= 0) {
        if (r === 0 || geo.rows.size(r - 1) > 0) {
          ctx.fillStyle = palette.headerText;
          hiddenMark(ctx, y, r === 0, 0, geo.headerW, false);
        }
        continue;
      }
      const active = !!sel && r >= sel.firstRow && r <= sel.lastRow;
      if (active) {
        ctx.fillStyle = palette.headerActiveBg;
        ctx.fillRect(0, y, geo.headerW, h);
      }
      ctx.fillStyle = palette.headerLine;
      ctx.fillRect(0, y + h - 1, geo.headerW, 1);
      ctx.fillStyle = active ? palette.headerActiveText : palette.headerText;
      if (h > 8) ctx.fillText(String(r + 1), geo.headerW / 2, y + h / 2);
    }
    ctx.restore();
  }
  ctx.fillStyle = palette.headerLine;
  ctx.fillRect(geo.headerW - 1, 0, 1, view.height);

  // Corner.
  ctx.fillStyle = palette.headerBg;
  ctx.fillRect(0, 0, geo.headerW - 1, geo.headerH - 1);
}
