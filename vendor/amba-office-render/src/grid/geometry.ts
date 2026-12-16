/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/geometry.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers, the layout type and unit helpers from `sheetLayout.ts`, and `fromLayout`'s
 * `headers` flag.
 */
/**
 * Geometry of the canvas grid (TASK-753): the whole sheet's rows and columns in CSS pixels,
 * the row and column headers, the frozen pane and the merges, and from them the paint
 * regions, hit-testing, cell boxes for the HTML overlay and scroll-into-view.
 *
 * Coordinates: sheet rows and columns are 0-based. "Content" pixels are offsets on the
 * axes (row 0 at 0). "View" pixels are relative to the top-left of the visible grid box,
 * headers included. Frozen rows and columns never scroll; the others move by the scroll
 * position of the native scroll container, whose spacer is `contentWidth × contentHeight`.
 */
import { colWidthPx, MAX_DIGIT_WIDTH_PX, rowHeightPx, type SheetLayoutJson } from "./sheetLayout.js";
import { Axis, type PxRun } from "./axis.js";

export interface Merge {
  firstRow: number;
  firstCol: number;
  lastRow: number;
  lastCol: number;
}

/** Inclusive sheet rectangle. */
export type CellRect = Merge;

/** The visible box and its scroll position, CSS pixels. */
export interface ViewState {
  width: number;
  height: number;
  scrollLeft: number;
  scrollTop: number;
}

export type RegionKey = "main" | "top" | "left" | "corner";

/** A paint region: a clip rectangle (view pixels) and the rows and columns it shows. */
export interface Region {
  key: RegionKey;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Inclusive; empty when `r1 < r0`. */
  r0: number;
  r1: number;
  c0: number;
  c1: number;
  /** Scroll offsets applied to this region's columns and rows. */
  sx: number;
  sy: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type Hit =
  | { area: "cell"; row: number; col: number }
  | { area: "rowHeader"; row: number }
  | { area: "colHeader"; col: number }
  | { area: "corner" };

export const HEADER_HEIGHT = 20;
const BUCKET = 32;

/** Blank rows and columns shown past the content, so the sheet does not end at its data. */
export const PAD_ROWS = 30;
export const PAD_COLS = 8;
const MIN_ROWS = 100;
const MIN_COLS = 26;
const MAX_ROWS = 1_048_576;
const MAX_COLS = 16_384;

/**
 * The sheet's default column in pixels: the crate computes it (`defaultColWidthPx`, Excel's
 * rule: 64 px for Calibri 11); the stored width is only converted for a layout without it.
 */
export function defaultColPx(l: Pick<SheetLayoutJson, "defaultColWidth" | "defaultColWidthPx" | "maxDigitWidth">): number {
  return l.defaultColWidthPx ?? colWidthPx(l.defaultColWidth, l.maxDigitWidth);
}

export class SheetGeometry {
  readonly rows: Axis;
  readonly cols: Axis;
  readonly frozenRows: number;
  readonly frozenCols: number;
  readonly headerW: number;
  readonly headerH: number;
  readonly merges: Merge[];
  readonly showGridLines: boolean;
  /** Last row and column holding content (-1 for an empty sheet). */
  readonly lastRow: number;
  readonly lastCol: number;
  /** A column's stored width in characters (from the layout); `undefined` when not known. */
  readonly colChars: (col: number) => number | undefined;
  /** Maximum digit width in pixels, the unit of column widths (X2P-F12). */
  readonly mdw: number;
  /**
   * Frozen rows and columns of the file that scroll with the content because they would
   * cover most of the view (TASK-872, `fitFrozen`); their edge is still drawn. 0 otherwise.
   */
  readonly looseRows: number;
  readonly looseCols: number;
  private readonly buckets = new Map<number, Merge[]>();

  constructor(o: {
    rows: Axis;
    cols: Axis;
    frozenRows?: number;
    frozenCols?: number;
    merges?: Merge[];
    showGridLines?: boolean;
    lastRow?: number;
    lastCol?: number;
    headerW?: number;
    headerH?: number;
    colChars?: (col: number) => number | undefined;
    mdw?: number;
    looseRows?: number;
    looseCols?: number;
  }) {
    this.looseRows = o.looseRows ?? 0;
    this.looseCols = o.looseCols ?? 0;
    this.colChars = o.colChars ?? (() => undefined);
    this.mdw = o.mdw ?? MAX_DIGIT_WIDTH_PX;
    this.rows = o.rows;
    this.cols = o.cols;
    this.frozenRows = Math.min(o.frozenRows ?? 0, o.rows.count);
    this.frozenCols = Math.min(o.frozenCols ?? 0, o.cols.count);
    this.merges = o.merges ?? [];
    this.showGridLines = o.showGridLines ?? true;
    this.lastRow = o.lastRow ?? -1;
    this.lastCol = o.lastCol ?? -1;
    this.headerH = o.headerH ?? HEADER_HEIGHT;
    // Row numbers are 7 px digits plus padding.
    this.headerW = o.headerW ?? Math.max(36, String(o.rows.count).length * 7 + 16);
    for (const m of this.merges) {
      if (m.firstRow === m.lastRow && m.firstCol === m.lastCol) continue;
      for (let b = Math.floor(m.firstRow / BUCKET); b <= Math.floor(m.lastRow / BUCKET); b++) {
        const list = this.buckets.get(b);
        if (list) list.push(m);
        else this.buckets.set(b, [m]);
      }
    }
  }

  /** `headers: false` leaves out the row and column headers (both 0 px). */
  static fromLayout(l: SheetLayoutJson, headers = true): SheetGeometry {
    const lastRow = l.lastRow ?? -1;
    const lastCol = l.lastCol ?? -1;
    const rowCount = Math.min(MAX_ROWS, Math.max(MIN_ROWS, lastRow + 1 + PAD_ROWS));
    const colCount = Math.min(MAX_COLS, Math.max(MIN_COLS, lastCol + 1 + PAD_COLS));
    const rowRuns: PxRun[] = l.rows.map((r) => ({ first: r.first, last: r.last, size: r.hidden ? 0 : rowHeightPx(r.size) }));
    const colRuns: PxRun[] = l.cols.map((c) => ({ first: c.first, last: c.last, size: c.hidden ? 0 : colWidthPx(c.size, l.maxDigitWidth) }));
    return new SheetGeometry({
      rows: new Axis(rowCount, l.rowsHiddenByDefault ? 0 : rowHeightPx(l.defaultRowHeight), rowRuns),
      cols: new Axis(colCount, defaultColPx(l), colRuns),
      frozenRows: l.frozen?.rows ?? 0,
      frozenCols: l.frozen?.cols ?? 0,
      merges: l.merges,
      showGridLines: l.showGridLines,
      lastRow,
      lastCol,
      mdw: l.maxDigitWidth,
      headerW: headers ? undefined : 0,
      headerH: headers ? undefined : 0,
      colChars: (c) => {
        // Runs are ascending: binary search.
        let lo = 0;
        let hi = l.cols.length - 1;
        while (lo <= hi) {
          const m = (lo + hi) >> 1;
          const r = l.cols[m];
          if (c < r.first) hi = m - 1;
          else if (c > r.last) lo = m + 1;
          else return r.size;
        }
        return l.defaultColWidth;
      },
    });
  }

  /** The same sheet with `frozenRows` × `frozenCols` frozen and the rest of the file's freeze loose. */
  withFrozen(frozenRows: number, frozenCols: number, looseRows: number, looseCols: number): SheetGeometry {
    return new SheetGeometry({
      rows: this.rows,
      cols: this.cols,
      frozenRows,
      frozenCols,
      merges: this.merges,
      showGridLines: this.showGridLines,
      lastRow: this.lastRow,
      lastCol: this.lastCol,
      headerW: this.headerW,
      headerH: this.headerH,
      colChars: this.colChars,
      mdw: this.mdw,
      looseRows,
      looseCols,
    });
  }

  get frozenW(): number {
    return this.cols.offset(this.frozenCols);
  }

  get frozenH(): number {
    return this.rows.offset(this.frozenRows);
  }

  get contentWidth(): number {
    return this.headerW + this.cols.total;
  }

  get contentHeight(): number {
    return this.headerH + this.rows.total;
  }

  /** The merge holding (row, col), if any (single-cell merges are ignored). */
  mergeAt(row: number, col: number): Merge | null {
    const list = this.buckets.get(Math.floor(row / BUCKET));
    if (!list) return null;
    for (const m of list) {
      if (row >= m.firstRow && row <= m.lastRow && col >= m.firstCol && col <= m.lastCol) return m;
    }
    return null;
  }

  /** Merges intersecting the rectangle. */
  mergesIn(r0: number, r1: number, c0: number, c1: number): Merge[] {
    const seen = new Set<Merge>();
    for (let b = Math.floor(r0 / BUCKET); b <= Math.floor(r1 / BUCKET); b++) {
      for (const m of this.buckets.get(b) ?? []) {
        if (m.lastRow >= r0 && m.firstRow <= r1 && m.lastCol >= c0 && m.firstCol <= c1) seen.add(m);
      }
    }
    return [...seen];
  }

  /** Grows a rectangle until no merge sticks out of it. */
  expand(rect: CellRect): CellRect {
    const r = { ...rect };
    for (let guard = 0; guard < 16; guard++) {
      let grew = false;
      for (const m of this.mergesIn(r.firstRow, r.lastRow, r.firstCol, r.lastCol)) {
        if (m.firstRow < r.firstRow) (r.firstRow = m.firstRow), (grew = true);
        if (m.lastRow > r.lastRow) (r.lastRow = m.lastRow), (grew = true);
        if (m.firstCol < r.firstCol) (r.firstCol = m.firstCol), (grew = true);
        if (m.lastCol > r.lastCol) (r.lastCol = m.lastCol), (grew = true);
      }
      if (!grew) break;
    }
    return r;
  }

  colX(col: number, v: ViewState): number {
    return this.headerW + this.cols.offset(col) - (col < this.frozenCols ? 0 : v.scrollLeft);
  }

  rowY(row: number, v: ViewState): number {
    return this.headerH + this.rows.offset(row) - (row < this.frozenRows ? 0 : v.scrollTop);
  }

  /** The four paint regions (main, frozen top, frozen left, frozen corner); empty ones are left out. */
  regions(v: ViewState): Region[] {
    const fw = this.frozenW;
    const fh = this.frozenH;
    const mx = this.headerW + fw;
    const my = this.headerH + fh;
    const mainW = Math.max(0, v.width - mx);
    const mainH = Math.max(0, v.height - my);
    const rowsMain: [number, number] = [
      Math.max(this.frozenRows, this.rows.indexAt(v.scrollTop + fh)),
      this.rows.indexAt(v.scrollTop + v.height - this.headerH),
    ];
    const colsMain: [number, number] = [
      Math.max(this.frozenCols, this.cols.indexAt(v.scrollLeft + fw)),
      this.cols.indexAt(v.scrollLeft + v.width - this.headerW),
    ];
    const out: Region[] = [];
    const add = (key: RegionKey, x: number, y: number, w: number, h: number, rr: [number, number], cc: [number, number], sx: number, sy: number) => {
      if (w > 0 && h > 0 && rr[1] >= rr[0] && cc[1] >= cc[0]) out.push({ key, x, y, w, h, r0: rr[0], r1: rr[1], c0: cc[0], c1: cc[1], sx, sy });
    };
    add("main", mx, my, mainW, mainH, rowsMain, colsMain, v.scrollLeft, v.scrollTop);
    if (this.frozenRows > 0) add("top", mx, this.headerH, mainW, Math.min(fh, v.height - this.headerH), [0, this.frozenRows - 1], colsMain, v.scrollLeft, 0);
    if (this.frozenCols > 0) add("left", this.headerW, my, Math.min(fw, v.width - this.headerW), mainH, rowsMain, [0, this.frozenCols - 1], 0, v.scrollTop);
    if (this.frozenRows > 0 && this.frozenCols > 0) {
      add("corner", this.headerW, this.headerH, Math.min(fw, v.width - this.headerW), Math.min(fh, v.height - this.headerH), [0, this.frozenRows - 1], [0, this.frozenCols - 1], 0, 0);
    }
    return out;
  }

  /** What is under a view point. Points in a merge hit its top-left cell. */
  hit(x: number, y: number, v: ViewState): Hit {
    const inHeaderCol = x < this.headerW;
    const inHeaderRow = y < this.headerH;
    if (inHeaderCol && inHeaderRow) return { area: "corner" };
    const cx = x - this.headerW;
    const cy = y - this.headerH;
    const col = this.cols.indexAt(cx < this.frozenW ? cx : cx + v.scrollLeft);
    const row = this.rows.indexAt(cy < this.frozenH ? cy : cy + v.scrollTop);
    if (inHeaderCol) return { area: "rowHeader", row };
    if (inHeaderRow) return { area: "colHeader", col };
    const m = this.mergeAt(row, col);
    return m ? { area: "cell", row: m.firstRow, col: m.firstCol } : { area: "cell", row, col };
  }

  /** View boxes of a sheet rectangle (merges included), one per pane it crosses, clipped to
   * the pane. Empty when it is scrolled out of view. */
  boxes(rect: CellRect, v: ViewState): Box[] {
    const r = this.expand(rect);
    const out: Box[] = [];
    for (const reg of this.regions(v)) {
      const frozenRow = reg.key === "top" || reg.key === "corner";
      const frozenCol = reg.key === "left" || reg.key === "corner";
      const r0 = Math.max(r.firstRow, frozenRow ? 0 : this.frozenRows);
      const r1 = Math.min(r.lastRow, frozenRow ? this.frozenRows - 1 : this.rows.count - 1);
      const c0 = Math.max(r.firstCol, frozenCol ? 0 : this.frozenCols);
      const c1 = Math.min(r.lastCol, frozenCol ? this.frozenCols - 1 : this.cols.count - 1);
      if (r1 < r0 || c1 < c0) continue;
      const x0 = this.headerW + this.cols.offset(c0) - reg.sx;
      const x1 = this.headerW + this.cols.offset(c1 + 1) - reg.sx;
      const y0 = this.headerH + this.rows.offset(r0) - reg.sy;
      const y1 = this.headerH + this.rows.offset(r1 + 1) - reg.sy;
      const left = Math.max(x0, reg.x);
      const top = Math.max(y0, reg.y);
      const right = Math.min(x1, reg.x + reg.w);
      const bottom = Math.min(y1, reg.y + reg.h);
      if (right > left && bottom > top) out.push({ left, top, width: right - left, height: bottom - top });
    }
    return out;
  }

  /** Scroll position that shows the cell (or merge) fully, changing as little as possible. */
  reveal(row: number, col: number, v: ViewState): { scrollLeft: number; scrollTop: number } {
    const m = this.mergeAt(row, col) ?? { firstRow: row, lastRow: row, firstCol: col, lastCol: col };
    let { scrollLeft, scrollTop } = v;
    if (m.firstRow >= this.frozenRows) {
      const top = this.rows.offset(m.firstRow);
      const bottom = this.rows.offset(m.lastRow + 1);
      const viewTop = scrollTop + this.frozenH;
      const viewBottom = scrollTop + v.height - this.headerH;
      if (top < viewTop) scrollTop = top - this.frozenH;
      else if (bottom > viewBottom) scrollTop = Math.min(top - this.frozenH, bottom - (v.height - this.headerH));
    }
    if (m.firstCol >= this.frozenCols) {
      const left = this.cols.offset(m.firstCol);
      const right = this.cols.offset(m.lastCol + 1);
      const viewLeft = scrollLeft + this.frozenW;
      const viewRight = scrollLeft + v.width - this.headerW;
      if (left < viewLeft) scrollLeft = left - this.frozenW;
      else if (right > viewRight) scrollLeft = Math.min(left - this.frozenW, right - (v.width - this.headerW));
    }
    return { scrollLeft: Math.max(0, scrollLeft), scrollTop: Math.max(0, scrollTop) };
  }

  /** Visible rows of the scrolling pane, for paging. */
  pageRows(v: ViewState): number {
    const regions = this.regions(v);
    const main = regions.find((r) => r.key === "main");
    return main ? Math.max(1, main.r1 - main.r0) : 1;
  }
}

/** Frozen panes wider (taller) than this share of the view scroll with the content. */
export const FROZEN_MAX_SHARE = 0.6;

/**
 * The geometry to show in a view of `v` (TASK-872): frozen columns that would take more than
 * `FROZEN_MAX_SHARE` of the view's width (rows: height) scroll with the content instead, like
 * Google Sheets, so the other columns can always be reached; the freeze line stays drawn at
 * its column and comes back when the view is wide enough. Returns `geo` itself when nothing
 * needs loosening (and the loose copy is cached per geometry).
 */
export function fitFrozen(geo: SheetGeometry, v: Pick<ViewState, "width" | "height">): SheetGeometry {
  const rows = geo.frozenRows + geo.looseRows;
  const cols = geo.frozenCols + geo.looseCols;
  const base = geo.looseRows || geo.looseCols ? (looseBase.get(geo) ?? geo) : geo;
  if (!(v.width > 0 && v.height > 0)) return base;
  const wideCols = cols > 0 && base.cols.offset(cols) > FROZEN_MAX_SHARE * (v.width - base.headerW);
  const tallRows = rows > 0 && base.rows.offset(rows) > FROZEN_MAX_SHARE * (v.height - base.headerH);
  if (!wideCols && !tallRows) return base;
  const key = `${tallRows ? 1 : 0}${wideCols ? 1 : 0}`;
  let cached = looseCache.get(base);
  if (!cached || cached.key !== key) {
    const g = base.withFrozen(tallRows ? 0 : rows, wideCols ? 0 : cols, tallRows ? rows : 0, wideCols ? cols : 0);
    looseBase.set(g, base);
    cached = { key, geo: g };
    looseCache.set(base, cached);
  }
  return cached.geo;
}

const looseCache = new WeakMap<SheetGeometry, { key: string; geo: SheetGeometry }>();
const looseBase = new WeakMap<SheetGeometry, SheetGeometry>();
