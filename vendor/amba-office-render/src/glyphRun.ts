/*
 * Copy of the AMBA app file `src/components/office/display/glyphRun.ts` at commit 90d9f32cd.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers.
 */
/**
 * Glyph runs on a canvas (TASK-769).
 *
 * A canvas cannot draw glyph ids, so a run's source `text` is drawn with `fillText` in the CSS
 * font of its font record (`cssFont`: points written as px, so one CSS px per point) at the run
 * origin `(x, y)` (pen start, baseline), with `ctx.letterSpacing` for the run's letter spacing.
 * This is the contract of the Rust text engine (`text::GlyphSpan`): a span never holds a
 * justified (stretched) space, a tab or a font change in its middle, so the origin of every
 * span is exact and only the pen inside a span is the browser's.
 *
 * Limits: the browser shapes the text again with its own copy of the font. Inside a run the
 * pen can drift from the engine's glyph positions by the sum of the advance differences of the
 * graphemes before it (zero when the browser draws the same font file, e.g. bundled Noto Sans,
 * with the same features; a fallback font or different kerning accumulates). Glyph ids,
 * per-glyph y offsets, the face index, `wght` axis values and the synthetic bold/italic flags
 * are not used: the browser picks the face by family/weight/style and synthesises bold or
 * italic itself. {@link glyphRunDrift} measures the drift for a run with any measurer.
 */
import type { GlyphRunItem } from "./ambd.js";

interface SegmenterLike {
  segment(text: string): Iterable<{ segment: string }>;
}

let segmenter: SegmenterLike | null | undefined;

/** Extended grapheme clusters (`Intl.Segmenter`, or code points with combining marks attached). */
export function graphemes(text: string): string[] {
  if (segmenter === undefined) {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => SegmenterLike }).Segmenter;
    segmenter = Seg ? new Seg(undefined, { granularity: "grapheme" }) : null;
  }
  if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment);
  const out: string[] = [];
  for (const ch of text) {
    if (out.length > 0 && /^[\p{M}‍️]/u.test(ch)) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

/**
 * Where a canvas puts each grapheme's pen compared with the engine's glyph positions, for a run
 * whose graphemes map one to one onto its glyphs (null otherwise: ligatures, decomposed marks
 * or complex scripts have no such mapping in the format). `measure` is the canvas text width of
 * a string in the run's font without letter spacing; the canvas pen of grapheme `i` is
 * `measure(prefix) + i · letterSpacing`, the engine's is `glyphs[i].x` (which already includes
 * letter spacing). Returns `canvas − engine` per grapheme, points.
 */
export function glyphRunDrift(run: Pick<GlyphRunItem, "text" | "glyphs" | "letterSpacing">, measure: (text: string) => number): number[] | null {
  const parts = graphemes(run.text);
  if (parts.length !== run.glyphs.length) return null;
  let prefix = "";
  return parts.map((g, i) => {
    const pen = (i === 0 ? 0 : measure(prefix)) + i * run.letterSpacing;
    prefix += g;
    return pen - run.glyphs[i].x;
  });
}

export interface TextCtx {
  font: string;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
}

/**
 * Draws a run's text at its origin. With letter spacing, sets `ctx.letterSpacing` where the
 * context supports it; otherwise places each grapheme at `measure(prefix) + i · spacing`.
 */
export function drawRunText(ctx: TextCtx, run: GlyphRunItem): void {
  const ls = run.letterSpacing;
  if (ls === 0) {
    ctx.fillText(run.text, run.x, run.y);
    return;
  }
  const spaced = ctx as TextCtx & { letterSpacing?: string };
  if (typeof spaced.letterSpacing === "string") {
    const prev = spaced.letterSpacing;
    spaced.letterSpacing = `${ls}px`;
    ctx.fillText(run.text, run.x, run.y);
    spaced.letterSpacing = prev;
    return;
  }
  let prefix = "";
  graphemes(run.text).forEach((g, i) => {
    const pen = (i === 0 ? 0 : ctx.measureText(prefix).width) + i * ls;
    ctx.fillText(g, run.x + pen, run.y);
    prefix += g;
  });
}
