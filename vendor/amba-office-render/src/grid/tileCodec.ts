/*
 * Copy of the AMBA app file `src/components/spreadsheet/tileCodec.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: none.
 */
/**
 * Decoder of the binary spreadsheet tile (TASK-752, ADR-092). The format is specified in
 * `src-tauri/crates/amba-office/src/xlsx/tile_codec.rs`; this mirrors its version 1.
 * Little-endian, no alignment; colours are `0xRRGGBBAA` with 0 = automatic / none.
 */

export const TILE_MAGIC = "AMBT";
export const TILE_VERSION = 1;

export const TILE_FLAG_DATE1904 = 1;
export const TILE_FLAG_GRIDLINES = 2;
export const TILE_FLAG_FROZEN = 4;

export const CELL_ALIGN_MASK = 0b11;
export const CELL_FORMULA = 1 << 2;
export const CELL_CF = 1 << 3;
export const CELL_COLOR = 1 << 4;
export const CELL_TRUE = 1 << 5;
/** A `*x` fill of the number format (TASK-753). */
export const CELL_FILL = 1 << 6;
/** The editor text of a number follows (TASK-795). */
export const CELL_EDIT = 1 << 7;

export const H_ALIGN = ["general", "left", "center", "right", "fill", "justify", "centerContinuous", "distributed"] as const;
export const V_ALIGN = ["top", "center", "bottom", "justify", "distributed"] as const;
export const BORDER_STYLES = [
  "none", "thin", "medium", "dashed", "dotted", "thick", "double", "hair",
  "mediumDashed", "dashDot", "mediumDashDot", "dashDotDot", "mediumDashDotDot", "slantDashDot",
] as const;
export const UNDERLINES = ["none", "single", "double", "singleAccounting", "doubleAccounting"] as const;

/** Pattern names by tile code (section 8; 0 none and 1 solid never travel). */
export const PATTERNS = [
  "none", "solid", "mediumGray", "darkGray", "lightGray", "darkHorizontal", "darkVertical", "darkDown",
  "darkUp", "darkGrid", "darkTrellis", "lightHorizontal", "lightVertical", "lightDown", "lightUp",
  "lightGrid", "lightTrellis", "gray125", "gray0625",
] as const;

/** A pattern fill: `fg` dots or lines over `bg` (X2P-F3, tile section 8). */
export interface TilePattern {
  name: (typeof PATTERNS)[number];
  fg: number;
  bg: number;
}

/** A conditional-format graphic drawn in a cell (X2P-F3, tile section 9). */
export type TileGraphic =
  | { kind: "dataBar"; start: number; end: number; color: number }
  | { kind: "icon"; set: number; index: number };

export interface TileEdge {
  style: (typeof BORDER_STYLES)[number];
  /** `0xRRGGBBAA`, or null for automatic. */
  color: number | null;
}

export interface TileStyle {
  fontName: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  underline: (typeof UNDERLINES)[number];
  vertAlign: "baseline" | "superscript" | "subscript";
  hAlign: (typeof H_ALIGN)[number];
  vAlign: (typeof V_ALIGN)[number];
  wrap: boolean;
  shrink: boolean;
  indent: number;
  /** The number format is `General`: numbers are shortened to the cell width (X2P-F12). */
  general: boolean;
  rotation: number;
  fontColor: number | null;
  fill: number | null;
  /** A pattern fill; `fill` is then its one-colour approximation. */
  pattern?: TilePattern | null;
  /** Top, right, bottom, left. */
  borders: [TileEdge, TileEdge, TileEdge, TileEdge];
}

export type TileValue =
  | { kind: "empty" }
  | { kind: "number"; value: number }
  | { kind: "text"; value: string }
  | { kind: "bool"; value: boolean }
  | { kind: "error"; value: string };

export interface TileCell {
  /** Sheet coordinates, 0-based. */
  row: number;
  col: number;
  flags: number;
  style: number;
  value: TileValue;
  /** Display text (number format applied); null for empty cells. */
  text: string | null;
  formula: string | null;
  color: number | null;
  /** Alignment under `general`. */
  align: "left" | "right" | "center";
  /** `*x` fill: the character repeated at `at` (UTF-16 index into `text`) to fill the cell. */
  fill: { at: number; ch: string } | null;
  /**
   * What the editor shows for a number instead of the raw value: a date in the locale's short
   * date, `12.5%` (TASK-795). Absent or null: the raw number.
   */
  edit?: string | null;
  /**
   * The file stored no value for this formula; AMBA computed what is shown (TASK-879, tile
   * section 7). `note` is null when it was computed, else why it could not be (`#AMBA?`).
   */
  amba?: { note: string | null };
  /** A data bar or icon of a conditional format (tile section 9). */
  graphic?: TileGraphic;
}

export interface TileMerge {
  firstRow: number;
  firstCol: number;
  lastRow: number;
  lastCol: number;
}

export interface Tile {
  version: number;
  flags: number;
  sheet: number;
  row0: number;
  col0: number;
  rowCount: number;
  colCount: number;
  frozenRows: number;
  frozenCols: number;
  defaultRowHeight: number;
  defaultColWidth: number;
  styles: TileStyle[];
  cells: TileCell[];
  merges: TileMerge[];
  /** Points, per row of the tile. */
  rowHeights: Float32Array;
  hiddenRows: boolean[];
  /** Characters, per column of the tile. */
  colWidths: Float32Array;
  hiddenCols: boolean[];
}

const ALIGN = ["left", "right", "center", "left"] as const;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** `0xRRGGBBAA` → `#RRGGBB` (or `#RRGGBBAA` when not opaque). */
export function rgbaToCss(c: number): string {
  const v = c >>> 0;
  return (v & 0xff) === 0xff ? `#${(v >>> 8).toString(16).padStart(6, "0").toUpperCase()}` : `#${v.toString(16).padStart(8, "0").toUpperCase()}`;
}

export function decodeTile(input: ArrayBuffer | Uint8Array): Tile {
  // `isView`, not `instanceof`: buffers may come from another realm (tests, workers).
  const bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = (n: number) => {
    if (at + n > bytes.byteLength) throw new Error(`tile truncated at byte ${at}`);
  };
  const u8 = () => (need(1), dv.getUint8(at++));
  const u16 = () => (need(2), (at += 2), dv.getUint16(at - 2, true));
  const u32 = () => (need(4), (at += 4), dv.getUint32(at - 4, true));
  const f32 = () => (need(4), (at += 4), dv.getFloat32(at - 4, true));
  const f64 = () => (need(8), (at += 8), dv.getFloat64(at - 8, true));
  const color = () => {
    const v = u32();
    return v === 0 ? null : v;
  };

  need(4);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  at = 4;
  if (magic !== TILE_MAGIC) throw new Error("not a tile (bad magic)");
  const version = u16();
  if (version !== TILE_VERSION) throw new Error(`unsupported tile version ${version}`);
  const flags = u16();
  const sheet = u32();
  const row0 = u32();
  const col0 = u32();
  const rowCount = u32();
  const colCount = u32();
  const frozenRows = u32();
  const frozenCols = u32();
  const defaultRowHeight = f32();
  const defaultColWidth = f32();

  const nStrings = u32();
  const strings: string[] = new Array(nStrings);
  for (let i = 0; i < nStrings; i++) {
    const len = u32();
    need(len);
    strings[i] = utf8.decode(bytes.subarray(at, at + len));
    at += len;
  }
  const str = (i: number) => {
    const s = strings[i];
    if (s === undefined) throw new Error(`bad string index ${i}`);
    return s;
  };

  const nStyles = u32();
  const styles: TileStyle[] = new Array(nStyles);
  for (let i = 0; i < nStyles; i++) {
    const fontName = str(u32());
    const fontSize = f32();
    const ff = u8();
    const h = u8();
    const v = u8();
    const af = u8();
    const indent = u8();
    const numFlags = u8();
    const rotation = u16();
    const fontColor = color();
    const fill = color();
    const borders = [0, 1, 2, 3].map(() => {
      const code = u8();
      const style = BORDER_STYLES[code];
      if (!style) throw new Error(`bad border style ${code}`);
      return { style, color: color() };
    }) as TileStyle["borders"];
    styles[i] = {
      fontName,
      fontSize,
      bold: (ff & 1) !== 0,
      italic: (ff & 2) !== 0,
      strike: (ff & 4) !== 0,
      underline: UNDERLINES[(ff >> 3) & 7] ?? "none",
      vertAlign: (["baseline", "superscript", "subscript"] as const)[(ff >> 6) & 3] ?? "baseline",
      hAlign: H_ALIGN[h] ?? "general",
      vAlign: V_ALIGN[v] ?? "bottom",
      wrap: (af & 1) !== 0,
      shrink: (af & 2) !== 0,
      indent,
      general: (numFlags & 1) !== 0,
      rotation,
      fontColor,
      fill,
      borders,
    };
  }

  const nCells = u32();
  const cells: TileCell[] = new Array(nCells);
  let row = row0;
  for (let i = 0; i < nCells; i++) {
    row += u16();
    const col = col0 + u16();
    const kind = u8();
    const cf = u8();
    const style = u16();
    let value: TileValue;
    switch (kind) {
      case 0: value = { kind: "empty" }; break;
      case 1: value = { kind: "number", value: f64() }; break;
      case 2: value = { kind: "text", value: str(u32()) }; break;
      case 3: value = { kind: "bool", value: (cf & CELL_TRUE) !== 0 }; break;
      case 4: value = { kind: "error", value: str(u32()) }; break;
      default: throw new Error(`bad cell kind ${kind}`);
    }
    const text = kind === 0 ? null : str(u32());
    const formula = cf & CELL_FORMULA ? str(u32()) : null;
    const c = cf & CELL_COLOR ? color() : null;
    const fill = cf & CELL_FILL ? { at: u32(), ch: String.fromCodePoint(u32()) } : null;
    const edit = cf & CELL_EDIT ? str(u32()) : null;
    cells[i] = { row, col, flags: cf, style, value, text, formula, color: c, align: ALIGN[cf & CELL_ALIGN_MASK], fill, edit };
  }

  const nMerges = u32();
  const merges: TileMerge[] = new Array(nMerges);
  for (let i = 0; i < nMerges; i++) {
    merges[i] = { firstRow: u32(), firstCol: u32(), lastRow: u32(), lastCol: u32() };
  }
  const rowHeights = new Float32Array(rowCount);
  for (let i = 0; i < rowCount; i++) rowHeights[i] = f32();
  const bits = (n: number) => {
    const len = Math.ceil(n / 8);
    need(len);
    const out = new Array<boolean>(n);
    for (let i = 0; i < n; i++) out[i] = (bytes[at + (i >> 3)] & (1 << (i & 7))) !== 0;
    at += len;
    return out;
  };
  const hiddenRows = bits(rowCount);
  const colWidths = new Float32Array(colCount);
  for (let i = 0; i < colCount; i++) colWidths[i] = f32();
  const hiddenCols = bits(colCount);
  // Section 7 (TASK-879, optional): formula cells whose value AMBA computed.
  const byPos = new Map<number, TileCell>();
  if (at < bytes.byteLength) {
    for (const c of cells) byPos.set((c.row - row0) * colCount + (c.col - col0), c);
    const n = u32();
    for (let i = 0; i < n; i++) {
      const r = u32();
      const c = u32();
      const note = str(u32());
      const cell = byPos.get((r - row0) * colCount + (c - col0));
      if (cell) cell.amba = { note: note || null };
    }
  }
  // Sections 8 and 9 (X2P-F3, optional): pattern fills by style, cell graphics.
  if (at < bytes.byteLength) {
    const nPatterns = u32();
    for (let i = 0; i < nPatterns; i++) {
      const style = u16();
      const code = u8();
      const name = PATTERNS[code];
      if (!name) throw new Error(`bad pattern ${code}`);
      const fg = u32();
      const bg = u32();
      if (styles[style]) styles[style].pattern = { name, fg, bg };
    }
    const nGraphics = u32();
    for (let i = 0; i < nGraphics; i++) {
      const r = u32();
      const c = u32();
      const kind = u8();
      let graphic: TileGraphic;
      if (kind === 1) graphic = { kind: "dataBar", start: f32(), end: f32(), color: u32() };
      else if (kind === 2) {
        graphic = { kind: "icon", set: u32(), index: u32() };
        u32();
      } else throw new Error(`bad cell graphic kind ${kind}`);
      const cell = byPos.get((r - row0) * colCount + (c - col0));
      if (cell) cell.graphic = graphic;
    }
  }
  if (at !== bytes.byteLength) throw new Error(`${bytes.byteLength - at} trailing bytes`);

  return {
    version, flags, sheet, row0, col0, rowCount, colCount, frozenRows, frozenCols,
    defaultRowHeight, defaultColWidth, styles, cells, merges, rowHeights, hiddenRows, colWidths, hiddenCols,
  };
}
