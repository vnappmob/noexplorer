/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/cellSource.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import specifiers.
 */
/**
 * Cell lookup over decoded tiles for the canvas grid (TASK-753). A tile's cells are
 * row-major; a per-tile row index gives a cell or a row segment by binary search.
 */
import type { Tile, TileCell, TileStyle } from "./tileCodec.js";

export interface CellRef {
  cell: TileCell;
  style: TileStyle;
}

export interface CellSource {
  /** Whether the tile holding (row, col) is loaded. */
  loaded(row: number, col: number): boolean;
  /** The cell, null when the file has none there (or its tile is not loaded). */
  cellAt(row: number, col: number): CellRef | null;
  /** Cells of one row with c0 ≤ col ≤ c1, ascending, from loaded tiles. */
  forRow(row: number, c0: number, c1: number, fn: (ref: CellRef) => void): void;
}

export const DEFAULT_STYLE: TileStyle = {
  fontName: "Calibri",
  fontSize: 11,
  bold: false,
  italic: false,
  strike: false,
  underline: "none",
  vertAlign: "baseline",
  hAlign: "general",
  vAlign: "bottom",
  wrap: false,
  shrink: false,
  indent: 0,
  general: false,
  rotation: 0,
  fontColor: null,
  fill: null,
  borders: [
    { style: "none", color: null },
    { style: "none", color: null },
    { style: "none", color: null },
    { style: "none", color: null },
  ],
};

class TileIndex {
  /** Index in `tile.cells` of the first cell of each tile row (`rowCount + 1` entries). */
  private readonly rowStart: Int32Array;
  constructor(readonly tile: Tile) {
    const n = tile.rowCount;
    this.rowStart = new Int32Array(n + 1);
    let i = 0;
    for (let r = 0; r <= n; r++) {
      while (i < tile.cells.length && tile.cells[i].row - tile.row0 < r) i++;
      this.rowStart[r] = i;
    }
  }

  private ref(c: TileCell): CellRef {
    return { cell: c, style: this.tile.styles[c.style] ?? DEFAULT_STYLE };
  }

  /** First index in the row segment with col ≥ `col`. */
  private lower(r: number, col: number): number {
    let lo = this.rowStart[r];
    let hi = this.rowStart[r + 1];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.tile.cells[mid].col < col) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  cellAt(row: number, col: number): CellRef | null {
    const r = row - this.tile.row0;
    if (r < 0 || r >= this.tile.rowCount) return null;
    const i = this.lower(r, col);
    const c = this.tile.cells[i];
    return i < this.rowStart[r + 1] && c.col === col ? this.ref(c) : null;
  }

  forRow(row: number, c0: number, c1: number, fn: (ref: CellRef) => void) {
    const r = row - this.tile.row0;
    if (r < 0 || r >= this.tile.rowCount) return;
    const end = this.rowStart[r + 1];
    for (let i = this.lower(r, c0); i < end; i++) {
      const c = this.tile.cells[i];
      if (c.col > c1) break;
      fn(this.ref(c));
    }
  }
}

const indexes = new WeakMap<Tile, TileIndex>();
function indexOf(t: Tile): TileIndex {
  let ix = indexes.get(t);
  if (!ix) {
    ix = new TileIndex(t);
    indexes.set(t, ix);
  }
  return ix;
}

/** A cell source over `tileAt` (the tile client's cache), with tiles `tileCols` wide. */
export function tileCellSource(tileAt: (row: number, col: number) => Tile | undefined, tileCols: number): CellSource {
  return {
    loaded: (row, col) => tileAt(row, col) !== undefined,
    cellAt(row, col) {
      const t = tileAt(row, col);
      return t ? indexOf(t).cellAt(row, col) : null;
    },
    forRow(row, c0, c1, fn) {
      const from = Math.max(0, c0);
      for (let tc = Math.floor(from / tileCols); tc * tileCols <= c1; tc++) {
        const start = Math.max(from, tc * tileCols);
        const t = tileAt(row, start);
        if (t) indexOf(t).forRow(row, start, Math.min(c1, (tc + 1) * tileCols - 1), fn);
      }
    },
  };
}

export function hasValue(ref: CellRef | null): boolean {
  return !!ref && ref.cell.value.kind !== "empty";
}
