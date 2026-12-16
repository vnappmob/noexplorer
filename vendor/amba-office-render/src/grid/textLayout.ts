/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/textLayout.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers; a local `familyPrefix` (from the app's `bundledFonts.ts`); no `requestFonts`
 * (the host registers faces with `registerFonts`).
 */
/**
 * Text layout of the canvas grid (TASK-753): CSS fonts with a Vietnamese-capable fallback
 * chain, a measurement cache, word wrap, `*x` fills, `####` for numbers that do not fit and
 * Excel's overflow rule. Padding and pixel-snapped glyph advances: `cellFit.ts` (TASK-788).
 */
import type { TileStyle } from "./tileCodec.js";
import type { Axis } from "./axis.js";
import { snappedRuns, snappedWidth } from "./cellFit.js";
import { hasValue, type CellSource } from "./cellSource.js";

export { CELL_PAD } from "./cellFit.js";
/** One indent level, CSS pixels (3 spaces of the default font, as the DOM grid draws it). */
export const INDENT_PX = 9;
/** Line height as a multiple of the font size (matches the DOM grid). */
export const LINE_HEIGHT = 1.25;
/** Columns a text may overflow into, and columns scanned beside the visible ones. */
export const OVERFLOW_LIMIT = 24;

// Noto Sans, Segoe UI, Helvetica Neue and Arial all carry Vietnamese.
const FALLBACK = `"Noto Sans", "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
const fontCache = new Map<string, string>();

/** Office families (lower case) and their metric-compatible stand-ins. */
const TWINS = new Map<string, string>([
  ["calibri", "Carlito"],
  ["calibri light", "Carlito"],
  ["cambria", "Caladea"],
  ["arial", "Liberation Sans"],
  ["helvetica", "Liberation Sans"],
  ["times new roman", "Liberation Serif"],
  ["times", "Liberation Serif"],
  ["courier new", "Liberation Mono"],
  ["courier", "Liberation Mono"],
]);

/** `"Family", "Twin", ` for a CSS font-family list (the twin only for an Office family). */
export function familyPrefix(family: string): string {
  const twin = TWINS.get(family.trim().toLowerCase());
  return `"${family}", ${twin ? `"${twin}", ` : ""}`;
}
const styleFonts = new WeakMap<object, string>();

export function fontPx(pt: number): number {
  return (pt * 96) / 72;
}

/**
 * CSS font of a style. Office families are followed by their metric-compatible stand-ins
 * (Carlito, Caladea, Liberation), so their text has Excel's widths when the host registered
 * the stand-in (`registerFonts`) and the Office font is not installed. The viewer drops its
 * measurements and repaints when the document's fonts finish loading.
 */
export function fontFor(s: Pick<TileStyle, "fontName" | "fontSize" | "bold" | "italic">): string {
  const known = styleFonts.get(s);
  if (known) return known;
  const key = `${s.fontName}|${s.fontSize}|${s.bold ? 1 : 0}${s.italic ? 1 : 0}`;
  let f = fontCache.get(key);
  if (!f) {
    const name = s.fontName.replace(/["\\;{}<>]/g, "").trim();
    const fam = name ? `${familyPrefix(name)}${FALLBACK}` : FALLBACK;
    f = `${s.italic ? "italic " : ""}${s.bold ? "bold " : ""}${+fontPx(s.fontSize || 11).toFixed(2)}px ${fam}`;
    fontCache.set(key, f);
  }
  styleFonts.set(s, f);
  return f;
}

export interface Measurer {
  width(font: string, text: string): number;
  /** Device pixels per CSS pixel the widths are snapped to (the grid's measurer). */
  readonly dpr?: number;
}

/**
 * Caches `measureText` widths per font and text (cleared when it grows past `limit`). With
 * `snap` (the grid), a text's width is the sum of its glyphs' advances rounded to whole
 * pixels, as ONLYOFFICE and Excel lay cell text out, and `runs` places the glyphs on those
 * positions; without it (the cell editor) widths are the browser's.
 */
export class MeasureCache implements Measurer {
  private readonly raws = new Map<string, Map<string, number>>();
  private readonly snapped = new Map<string, Map<string, number>>();
  private readonly runCache = new Map<string, Map<string, Array<[string, number]>>>();
  private count = 0;
  hits = 0;
  misses = 0;
  private step = 1;
  constructor(
    private readonly ctx: { font: string; measureText(t: string): { width: number } },
    private readonly limit = 50_000,
    private readonly snap = false,
  ) {}

  private lookup<T>(maps: Map<string, Map<string, T>>, font: string, text: string, make: () => T): T {
    const known = maps.get(font)?.get(text);
    if (known !== undefined) {
      this.hits++;
      return known;
    }
    this.misses++;
    const v = make();
    if (this.count >= this.limit) this.drop();
    let map = maps.get(font);
    if (!map) {
      map = new Map();
      maps.set(font, map);
    }
    map.set(text, v);
    this.count++;
    return v;
  }

  /** The browser's advance width of `text`. */
  private raw(font: string, text: string): number {
    return this.lookup(this.raws, font, text, () => this.measureNow(font, text));
  }

  /**
   * Measures `text` in `font` on the context, uncached. The font is set on every call and the
   * context's own font put back: the painter sets `ctx.font` too and `save`/`restore` reset
   * it, so a font remembered from an earlier call may no longer be the context's, and a width
   * measured in another font (the headers', a previous cell's) would place the glyphs of a
   * run apart from where the browser draws them.
   */
  private measureNow(font: string, text: string): number {
    const prev = this.ctx.font;
    this.ctx.font = font;
    const w = this.ctx.measureText(text).width;
    this.ctx.font = prev;
    return w;
  }

  /** Device pixels per CSS pixel widths snap to (1 without `snap`). */
  get dpr(): number {
    return this.snap ? this.step : 1;
  }

  /** Snaps to `dpr` device pixels from now on (the grid's canvas ratio, TASK-789). */
  setDpr(dpr: number): void {
    const d = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
    if (d === this.step) return;
    this.step = d;
    this.snapped.clear();
    this.runCache.clear();
  }

  width(font: string, text: string): number {
    if (!this.snap) return this.raw(font, text);
    return this.lookup(this.snapped, font, text, () => snappedWidth((c) => this.raw(font, c), text, this.step));
  }

  /** Width of `text` with each glyph's advance snapped to whole CSS pixels at any screen
   * density: Excel's GDI layout, which its column AutoFit measures (TASK-793). */
  excelWidth(font: string, text: string): number {
    return snappedWidth((c) => this.raw(font, c), text, 1);
  }

  /** Pieces of `text` to draw with one `fillText` each and their x offsets, so that every
   * glyph lands within half a device pixel of its snapped position. A piece's pens are measured
   * as the browser draws it (kerning and ligatures included), not summed from single glyphs. */
  runs(font: string, text: string): Array<[string, number]> {
    if (!this.snap) return [[text, 0]];
    return this.lookup(this.runCache, font, text, () =>
      snappedRuns((c) => this.raw(font, c), text, 0.5 / this.step, this.step, (run) => this.measureNow(font, run)),
    );
  }

  get size(): number {
    return this.count;
  }

  private drop(): void {
    this.raws.clear();
    this.snapped.clear();
    this.runCache.clear();
    this.count = 0;
  }

  /** Drops every cached width (a web font arrived, so widths changed). */
  clear(): void {
    this.drop();
  }
}

/** Word wrap within `max` pixels: explicit newlines first, then spaces, then characters for
 * a word longer than a line. */
export function wrapLines(m: Measurer, font: string, text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    if (para === "") {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(/(?<= )/)) {
      const next = line + word;
      if (m.width(font, next.trimEnd()) <= max || line === "") {
        if (line === "" && m.width(font, word.trimEnd()) > max) {
          // A word wider than the cell breaks between characters.
          let part = "";
          for (const ch of word) {
            if (part && m.width(font, part + ch) > max) {
              out.push(part);
              part = "";
            }
            part += ch;
          }
          line = part;
        } else line = next;
      } else {
        out.push(line.trimEnd());
        line = word;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** `########` as wide as fits (at least one `#`). */
export function hashes(m: Measurer, font: string, max: number): string {
  const w = m.width(font, "#") || 1;
  return "#".repeat(Math.max(1, Math.floor(max / w)));
}

/** A `*x` fill: `ch` repeated at `at` until the text is `max` wide. */
export function expandFill(m: Measurer, font: string, text: string, fill: { at: number; ch: string }, max: number): string {
  const before = text.slice(0, fill.at);
  const after = text.slice(fill.at);
  const w = m.width(font, fill.ch) || 1;
  const n = Math.max(0, Math.floor((max - m.width(font, before + after)) / w));
  return before + fill.ch.repeat(n) + after;
}

/**
 * Excel's overflow rule: text that does not fit spills into empty neighbours (no value, not
 * merged, tile loaded) — to the right when left-aligned, to the left when right-aligned, both
 * ways when centred — and stops at the first non-empty one. Returns the first and last
 * column of the span and its left and right pixel edges (content pixels).
 */
export function overflowSpan(o: {
  row: number;
  col: number;
  need: number;
  align: "left" | "right" | "center";
  cols: Axis;
  source: CellSource;
  isMerged: (row: number, col: number) => boolean;
}): { c0: number; c1: number; left: number; right: number } {
  const { row, col, cols, source } = o;
  let c0 = col;
  let c1 = col;
  let left = cols.offset(col);
  let right = cols.offset(col + 1);
  const free = (c: number) => c >= 0 && c < cols.count && source.loaded(row, c) && !hasValue(source.cellAt(row, c)) && !o.isMerged(row, c);
  const width = () => right - left;
  if (width() >= o.need) return { c0, c1, left, right };
  if (o.align === "left") {
    while (width() < o.need && c1 - col < OVERFLOW_LIMIT && free(c1 + 1)) right = cols.offset(++c1 + 1);
  } else if (o.align === "right") {
    while (width() < o.need && col - c0 < OVERFLOW_LIMIT && free(c0 - 1)) left = cols.offset(--c0);
  } else {
    const centre = (cols.offset(col) + cols.offset(col + 1)) / 2;
    const half = o.need / 2;
    while (centre + half > right && c1 - col < OVERFLOW_LIMIT && free(c1 + 1)) right = cols.offset(++c1 + 1);
    while (centre - half < left && col - c0 < OVERFLOW_LIMIT && free(c0 - 1)) left = cols.offset(--c0);
  }
  return { c0, c1, left, right };
}
