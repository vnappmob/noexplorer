/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/paintFind.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers, a local `Cell` type, and `paintSelection` (the app draws its selection in HTML).
 */
/**
 * Find highlights in the canvas grid (TASK-801): every visible match gets a soft fill and a
 * thin outline, the current match a stronger fill and a 2 px outline, as ONLYOFFICE marks
 * search results. Matches are row-major (`findMatches`), so each paint region binary-searches
 * its first row and stops past its last: the cost follows the visible matches, not all of them.
 */
import type { CellRect, Region, SheetGeometry } from "./geometry.js";
import type { Ctx2D, Palette } from "./paintCells.js";

/** A sheet cell, 0-based. */
export interface Cell {
  row: number;
  col: number;
}

export interface FindMarks {
  /** Sheet cells, row-major. */
  matches: readonly Cell[];
  /** Index of the current match in `matches`, -1 for none. */
  current: number;
}

/** First index whose row is at least `row`. */
function firstAtRow(list: readonly Cell[], row: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].row < row) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function outline(ctx: Ctx2D, x: number, y: number, w: number, h: number, t: number) {
  ctx.fillRect(x, y, w, t);
  ctx.fillRect(x, y + h - t, w, t);
  ctx.fillRect(x, y + t, t, h - 2 * t);
  ctx.fillRect(x + w - t, y + t, t, h - 2 * t);
}

/** Paints the marks of the matches inside `regions`; returns how many cells it marked. */
export function paintFindMarks(ctx: Ctx2D, geo: SheetGeometry, regions: Region[], marks: FindMarks, palette: Palette): number {
  const list = marks.matches;
  if (!list.length) return 0;
  let painted = 0;
  for (const reg of regions) {
    let currentBox: [number, number, number, number] | null = null;
    ctx.save();
    ctx.beginPath();
    ctx.rect(reg.x, reg.y, reg.w, reg.h);
    ctx.clip();
    for (let i = firstAtRow(list, reg.r0); i < list.length && list[i].row <= reg.r1; i++) {
      const { row, col } = list[i];
      if (col < reg.c0 || col > reg.c1) continue;
      const m = geo.mergeAt(row, col);
      const r0 = m ? m.firstRow : row;
      const c0 = m ? m.firstCol : col;
      const x = geo.headerW + geo.cols.offset(c0) - reg.sx;
      const y = geo.headerH + geo.rows.offset(r0) - reg.sy;
      const w = geo.cols.offset((m ? m.lastCol : col) + 1) - geo.cols.offset(c0);
      const h = geo.rows.offset((m ? m.lastRow : row) + 1) - geo.rows.offset(r0);
      if (w <= 0 || h <= 0) continue;
      painted++;
      if (i === marks.current) {
        currentBox = [x, y, w, h];
        continue;
      }
      ctx.fillStyle = palette.findFill;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = palette.findLine;
      outline(ctx, x, y, w, h, 1);
    }
    // The current match last, so its outline sits above its neighbours'.
    if (currentBox) {
      const [x, y, w, h] = currentBox;
      ctx.fillStyle = palette.findCurrentFill;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = palette.findCurrentLine;
      outline(ctx, x, y, w, h, 2);
    }
    ctx.restore();
  }
  return painted;
}

/** The selection (package addition): the range filled and outlined, the active cell framed. */
export interface SelectionMarks {
  range: CellRect;
  active: Cell;
}

/** Paints the selection inside `regions`, clipped per region; draws nothing off screen. */
export function paintSelection(ctx: Ctx2D, geo: SheetGeometry, regions: Region[], sel: SelectionMarks, palette: Palette): void {
  const r = geo.expand(sel.range);
  const single = r.firstRow === r.lastRow && r.firstCol === r.lastCol;
  const m = geo.mergeAt(sel.active.row, sel.active.col);
  const a = m ?? { firstRow: sel.active.row, lastRow: sel.active.row, firstCol: sel.active.col, lastCol: sel.active.col };
  const activeIsRange = a.firstRow === r.firstRow && a.lastRow === r.lastRow && a.firstCol === r.firstCol && a.lastCol === r.lastCol;
  for (const reg of regions) {
    if (r.lastRow < reg.r0 || r.firstRow > reg.r1 || r.lastCol < reg.c0 || r.firstCol > reg.c1) {
      // A merge may start outside the region's rows; `expand` already covers it.
      continue;
    }
    const box = (q: CellRect) => {
      const x = geo.headerW + geo.cols.offset(q.firstCol) - reg.sx;
      const y = geo.headerH + geo.rows.offset(q.firstRow) - reg.sy;
      return [x, y, geo.cols.offset(q.lastCol + 1) - geo.cols.offset(q.firstCol), geo.rows.offset(q.lastRow + 1) - geo.rows.offset(q.firstRow)] as const;
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(reg.x, reg.y, reg.w, reg.h);
    ctx.clip();
    const [x, y, w, h] = box(r);
    if (w > 0 && h > 0) {
      if (!single && !activeIsRange) {
        // The range is tinted around the active cell, which stays clear, as in Excel.
        const [ax, ay, aw, ah] = box(a);
        ctx.fillStyle = palette.selectionFill;
        const top = Math.max(0, ay - y);
        const bottom = Math.max(0, y + h - (ay + ah));
        if (top > 0) ctx.fillRect(x, y, w, top);
        if (bottom > 0) ctx.fillRect(x, ay + ah, w, bottom);
        if (ax > x) ctx.fillRect(x, ay, ax - x, ah);
        if (x + w > ax + aw) ctx.fillRect(ax + aw, ay, x + w - (ax + aw), ah);
      }
      ctx.fillStyle = palette.selectionLine;
      outline(ctx, x - 1, y - 1, w + 1, h + 1, 2);
    }
    ctx.restore();
  }
}
