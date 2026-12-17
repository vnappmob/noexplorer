/**
 * The sheet layout a host passes to {@link GridViewer}: the crate's `xlsx::view::SheetLayout`
 * as camelCase JSON (`sheet_layout_json`). The AMBA app types the same shape as
 * `SpreadsheetSheetLayout` (`src/services/api/projects.ts`) with a few app-only fields more.
 *
 * Also the small unit helpers the copied grid files took from the app (`sheetStyles.ts`,
 * `utils/refGrammar.ts`): Excel's column and row pixel rules and A1 references.
 */

/** Consecutive rows (or columns) `first..=last`, 0-based, sharing one size and visibility. */
export interface SheetAxisRun {
  first: number;
  last: number;
  /** Points for rows, characters for columns. */
  size: number;
  hidden: boolean;
}

export interface SheetMerge {
  firstRow: number;
  firstCol: number;
  lastRow: number;
  lastCol: number;
}

export interface SheetLayoutJson {
  /** Last row and column with content, a merge or a frozen edge (0-based); null when empty. */
  lastRow: number | null;
  lastCol: number | null;
  /** Points. */
  defaultRowHeight: number;
  /** Stored width in characters (cell padding included). */
  defaultColWidth: number;
  /** The default column in pixels, from the crate's column rule. */
  defaultColWidthPx?: number;
  /** Maximum digit width of the Normal font in pixels, the unit of column widths; absent: 7. */
  maxDigitWidth?: number;
  rowsHiddenByDefault: boolean;
  rows: SheetAxisRun[];
  cols: SheetAxisRun[];
  frozen: { rows: number; cols: number; topLeft?: [number, number] | null } | null;
  showGridLines: boolean;
  /** The zoom the sheet was saved with, percent; null or absent: 100 %. */
  zoom?: number | null;
  merges: SheetMerge[];
  /**
   * The whole sheet was read. False: the layout covers the first `rowsRead` rows only
   * (`lastRow` is a lower bound); `GridViewer.updateLayout` takes the next one. Absent: true.
   */
  complete?: boolean;
  /** Rows read of a partial layout; null or absent when complete. */
  rowsRead?: number | null;
  /**
   * The visible sheet this layout is of (`sheet_layout_json`'s `sheetIndex`). `GridViewer.reset`
   * keeps tiles, scroll, zoom and selection per index; absent: nothing is kept across resets.
   */
  sheetIndex?: number;
  /** The workbook's visible sheet names (`sheet_layout_json`). */
  sheetNames?: string[];
}

/** Excel's maximum digit width of Calibri 11, CSS pixels. */
export const MAX_DIGIT_WIDTH_PX = 7;

/** A stored column width (characters) in pixels, Excel's rule. */
export function colWidthPx(chars: number, mdw = MAX_DIGIT_WIDTH_PX): number {
  return Math.max(0, Math.trunc(((256 * chars + Math.trunc(128 / mdw)) / 256) * mdw));
}

/** A row height in points as CSS pixels at 96 dpi. */
export function rowHeightPx(pt: number): number {
  return Math.max(0, Math.round((pt * 96) / 72));
}

/** Column letters of a 1-based column: 1 → `A`, 27 → `AA`. */
export function colLetters(col: number): string {
  let out = "";
  let c = col;
  while (c > 0) {
    const rem = (c - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    c = Math.floor((c - 1) / 26);
  }
  return out;
}

/** `A1` of a 0-based cell. */
export function cellA1(row: number, col: number): string {
  return `${colLetters(col + 1)}${row + 1}`;
}

/** `A1:C5` of a 0-based inclusive range (`A1` for one cell). */
export function rangeA1(r: SheetMerge): string {
  const a = cellA1(r.firstRow, r.firstCol);
  return r.firstRow === r.lastRow && r.firstCol === r.lastCol ? a : `${a}:${cellA1(r.lastRow, r.lastCol)}`;
}
