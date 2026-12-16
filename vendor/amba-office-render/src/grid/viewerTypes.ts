/** Options, event details and limits of {@link GridViewer} (`viewer.ts`). */
import type { Palette } from "./paintCells.js";
import type { SheetLayoutJson } from "./sheetLayout.js";

/** Rows `[start, end)` or columns `[start, end)`, 0-based, like the crate's `Range<u32>`. */
export type Span = [number, number];

export interface GridFindOptions {
  caseSensitive?: boolean;
  /** The whole shown text must equal the query, not just contain it. */
  wholeCell?: boolean;
}

export interface GridViewerOptions {
  /** The sheet's layout (`sheet_layout_json`). */
  layout: SheetLayoutJson;
  /** AMBT v1 tile bytes of rows × cols (`sheet_tile`). Abort when `signal` fires. */
  fetchTile(rows: Span, cols: Span, signal: AbortSignal): Promise<ArrayBuffer | Uint8Array>;
  /** Zoom, 1 = 100 %. Default: the zoom the sheet was saved with, else 1. */
  zoom?: number;
  /** Row numbers and column letters. Default true. */
  headers?: boolean;
  /** The grid's aria-label. Default "Sheet". */
  label?: string;
  /**
   * Cells matching a query, row-major (`sheet_find`). Without it `find` searches only the
   * tiles already loaded.
   */
  findCells?(query: string, opts: GridFindOptions, signal: AbortSignal): Promise<Array<[number, number]>>;
  /** Colours; missing entries keep the light palette. */
  palette?: Partial<Palette>;
}

export interface GridSelectionChangeDetail {
  /** `A1` or `A1:C5`; "" when nothing is selected. */
  range: string;
  /** 0-based inclusive bounds; null when nothing is selected. */
  bounds: { firstRow: number; firstCol: number; lastRow: number; lastCol: number } | null;
}

export interface GridFindResult {
  /** Matches found. */
  total: number;
  /** Index of the current match; -1 when none. */
  current: number;
  /** The search covered only the tiles already loaded (no `findCells`). */
  loadedOnly: boolean;
}

export interface GridZoomChangeDetail {
  zoom: number;
}

export interface GridTileErrorDetail {
  rows: Span;
  cols: Span;
  error: unknown;
}

/** Tile block size: rows and columns per fetched tile. */
export const TILE_ROWS = 64;
export const TILE_COLS = 32;
/** Tile fetches running at once. */
export const GRID_IN_FLIGHT = 3;
/** Decoded tiles kept (more while more are on screen). */
export const GRID_CACHE_SIZE = 48;
/** Excel's zoom range. */
export const GRID_MIN_ZOOM = 0.1;
export const GRID_MAX_ZOOM = 4;
/** Largest canvas backing store, device pixels; the ratio is lowered past it. */
export const GRID_MAX_CANVAS_PIXELS = 16_777_216;
