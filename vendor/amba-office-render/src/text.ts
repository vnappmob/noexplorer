/**
 * Page text model: the text of a decoded {@link DisplayList} as a sequence of cells, one per
 * grapheme of its glyph runs (in paint order) plus the separators the model adds, each with its
 * box in page points. Selection, copy and find work on cell indexes.
 *
 * - Pen positions are the painter's (`glyphRun.ts`): the run origin plus each glyph's `x`
 *   (letter spacing included), through the transforms in force (`pushTransform`, as in
 *   `paint.ts`). A run whose graphemes do not map one to one onto its glyphs (ligatures,
 *   complex scripts) spreads its graphemes evenly over its glyphs' extent. The last
 *   grapheme's advance is estimated (the run's mean advance; the format has no advances).
 * - Clips do not move text; a grapheme whose box centre lies outside the bounding box of the
 *   clips in force is left out (cell overflow in sheets, cropped text boxes).
 * - A run starting on a new baseline (it differs by more than half the larger font size)
 *   starts a new line ("\n" cell). On one line a " " cell separates two runs, unless either
 *   side already has white space, when a clip starts or ends between them (a printed cell
 *   that clips its text), or when the gap between them is above
 *   {@link CELL_GAP} em (neighbouring cells: a number ends 1.5 pt before its cell's edge and
 *   the next cell starts 1.5 pt after it). Between a letter and a letter or digit the gap must
 *   be above {@link SPACE_GAP} em: the last grapheme's advance is estimated, and a word split
 *   into runs by a font change must stay whole.
 *
 * Pure functions; no DOM.
 */
import type { DisplayList, GlyphRunItem, PathCmd } from "./ambd.js";
import { graphemes } from "./glyphRun.js";

/** Page points, y down; `x0 <= x1`, `y0 <= y1`. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TextCell {
  /** A grapheme, or a separator the model added (" " or "\n"). */
  text: string;
  /** Page points; null for added separators. */
  box: Box | null;
  /** Index into {@link PageText.lines}. */
  line: number;
}

export interface TextLine {
  /** First cell. */
  start: number;
  /** One past the last cell, the "\n" excluded. */
  end: number;
  /** Union of the line's cell boxes, page points. */
  box: Box;
}

export interface PageText {
  /** Page size, points. */
  width: number;
  height: number;
  cells: TextCell[];
  lines: TextLine[];
}

/** Gap between runs on one line, in em, above which a space is added inside letters (a word split by a font change stays whole). */
export const SPACE_GAP = 0.25;
/** Gap between runs on one line, in em, above which a space is added (cells of a printed row). */
export const CELL_GAP = 0.1;
/** Letters, marks and digits: a run boundary between two of them, one a letter, may be inside a word. */
const LETTER = /[\p{L}\p{M}]/u;
const ALNUM = /[\p{L}\p{M}\p{N}]/u;

/** The gap in em above which runs ending in `last` and starting with `next` are separated. */
function gapLimit(last: string, next: string): number {
  const a = [...last].pop() ?? "";
  const b = [...next][0] ?? "";
  const inWord = ALNUM.test(a) && ALNUM.test(b) && (LETTER.test(a) || LETTER.test(b));
  return inWord ? SPACE_GAP : CELL_GAP;
}
/** Box above and below the baseline, in em. */
const ASCENT = 0.8;
const DESCENT = 0.2;

type M = [number, number, number, number, number, number];
const IDENTITY: M = [1, 0, 0, 1, 0, 0];

const mul = (o: M, i: M): M => [
  o[0] * i[0] + o[2] * i[1],
  o[1] * i[0] + o[3] * i[1],
  o[0] * i[2] + o[2] * i[3],
  o[1] * i[2] + o[3] * i[3],
  o[0] * i[4] + o[2] * i[5] + o[4],
  o[1] * i[4] + o[3] * i[5] + o[5],
];

function mapBox(m: M, x0: number, y0: number, x1: number, y1: number): Box {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function pathBounds(path: PathCmd[]): [number, number, number, number] | null {
  let b: [number, number, number, number] | null = null;
  const add = (x: number, y: number) => {
    b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
  };
  for (const c of path) {
    if (c.op === "close") continue;
    if (c.op === "quadTo" || c.op === "cubicTo") add(c.x1, c.y1);
    if (c.op === "cubicTo") add(c.x2, c.y2);
    add(c.x, c.y);
  }
  return b;
}

function intersect(a: Box | null, b: Box): Box {
  if (!a) return b;
  return { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
}

/** Pen offsets of a run's `n` graphemes from its origin, plus the end of the last (n + 1 values). */
export function graphemePens(run: Pick<GlyphRunItem, "glyphs" | "size" | "letterSpacing">, n: number): number[] {
  const g = run.glyphs;
  const minAdv = 0.2 * run.size;
  const out = new Array<number>(n + 1);
  if (g.length === n && n > 0) {
    for (let i = 0; i < n; i++) out[i] = g[i].x;
    const mean = n > 1 ? (g[n - 1].x - g[0].x) / (n - 1) : 0.5 * run.size + run.letterSpacing;
    out[n] = g[n - 1].x + Math.max(minAdv, mean);
    return out;
  }
  const mean = g.length > 1 ? (g[g.length - 1].x - g[0].x) / (g.length - 1) : 0.5 * run.size + run.letterSpacing;
  const start = g.length > 0 ? g[0].x : 0;
  const end = g.length > 0 ? g[g.length - 1].x + Math.max(minAdv, mean) : n * Math.max(minAdv, mean);
  for (let i = 0; i <= n; i++) out[i] = start + ((end - start) * i) / n;
  return out;
}

/** Builds the text model of a page. */
export function buildPageText(list: DisplayList): PageText {
  const cells: TextCell[] = [];
  const lines: TextLine[] = [];
  const stack: { m: M; clip: Box | null; clipped: boolean }[] = [];
  let m = IDENTITY;
  let clip: Box | null = null;
  // Changes whenever a clip starts or ends.
  let clips = 0;
  let prev: { baseline: number; end: number; size: number; last: string; clips: number } | null = null;

  const closeLine = () => {
    const line = lines[lines.length - 1];
    if (line) line.end = cells.length;
  };
  const addRun = (run: GlyphRunItem) => {
    const gs = graphemes(run.text);
    if (gs.length === 0) return;
    const pens = graphemePens(run, gs.length);
    const s = run.size;
    const kept: { g: string; box: Box }[] = [];
    gs.forEach((g, i) => {
      const box = mapBox(m, run.x + pens[i], run.y - ASCENT * s, run.x + pens[i + 1], run.y + DESCENT * s);
      const cx = (box.x0 + box.x1) / 2;
      const cy = (box.y0 + box.y1) / 2;
      if (clip && (cx < clip.x0 || cx > clip.x1 || cy < clip.y0 || cy > clip.y1)) return;
      kept.push({ g, box });
    });
    if (kept.length === 0) return;
    const size = s * (Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1);
    const baseline = m[1] * run.x + m[3] * run.y + m[5];
    if (prev) {
      const em = Math.max(size, prev.size);
      if (Math.abs(baseline - prev.baseline) > 0.5 * em) {
        closeLine();
        cells.push({ text: "\n", box: null, line: lines.length - 1 });
        lines.push({ start: cells.length, end: cells.length, box: { ...kept[0].box } });
      } else {
        const gap = kept[0].box.x0 - prev.end;
        const apart = prev.clips !== clips || gap > gapLimit(prev.last, kept[0].g) * em;
        if (apart && !/\s$/u.test(prev.last) && !/^\s/u.test(kept[0].g)) cells.push({ text: " ", box: null, line: lines.length - 1 });
      }
    } else {
      lines.push({ start: 0, end: 0, box: { ...kept[0].box } });
    }
    const line = lines[lines.length - 1];
    for (const k of kept) {
      cells.push({ text: k.g, box: k.box, line: lines.length - 1 });
      line.box = { x0: Math.min(line.box.x0, k.box.x0), y0: Math.min(line.box.y0, k.box.y0), x1: Math.max(line.box.x1, k.box.x1), y1: Math.max(line.box.y1, k.box.y1) };
    }
    prev = { baseline, end: kept[kept.length - 1].box.x1, size, last: kept[kept.length - 1].g, clips };
  };

  for (const item of list.items) {
    switch (item.kind) {
      case "pushTransform": {
        stack.push({ m, clip, clipped: false });
        const t = item.transform;
        m = mul(m, [t.a, t.b, t.c, t.d, t.e, t.f]);
        break;
      }
      case "pushClipRect": {
        stack.push({ m, clip, clipped: true });
        clips++;
        const r = item.rect;
        clip = intersect(clip, mapBox(m, r.x, r.y, r.x + r.w, r.y + r.h));
        break;
      }
      case "pushClipPath": {
        stack.push({ m, clip, clipped: true });
        clips++;
        const b = pathBounds(item.path);
        clip = intersect(clip, b ? mapBox(m, ...b) : { x0: 0, y0: 0, x1: 0, y1: 0 });
        break;
      }
      case "pushOpacity":
        stack.push({ m, clip, clipped: false });
        break;
      case "pop": {
        const top = stack.pop() ?? { m: IDENTITY, clip: null, clipped: false };
        ({ m, clip } = top);
        if (top.clipped) clips++;
        break;
      }
      case "glyphs":
        addRun(item);
        break;
    }
  }
  closeLine();
  return { width: list.width, height: list.height, cells, lines };
}

/** The text of cells `[start, end)`. */
export function cellText(t: PageText, start = 0, end = t.cells.length): string {
  let s = "";
  for (let i = Math.max(0, start); i < Math.min(end, t.cells.length); i++) s += t.cells[i].text;
  return s;
}

const distance = (lo: number, hi: number, v: number) => (v < lo ? lo - v : v > hi ? v - hi : 0);

/** The line nearest to a page point (vertically, then horizontally); -1 without text. */
export function lineAt(t: PageText, x: number, y: number): number {
  let best = -1;
  let bestDy = Infinity;
  let bestDx = Infinity;
  t.lines.forEach((l, i) => {
    const dy = distance(l.box.y0, l.box.y1, y);
    const dx = distance(l.box.x0, l.box.x1, x);
    if (dy < bestDy || (dy === bestDy && dx < bestDx)) {
      best = i;
      bestDy = dy;
      bestDx = dx;
    }
  });
  return best;
}

/** The caret (0 to cells.length) nearest to a page point: before or after the nearest cell of the nearest line. */
export function caretAt(t: PageText, x: number, y: number): number {
  if (t.lines.length === 0) return 0;
  // Above all text: the page start; below all text: the page end.
  if (t.lines.every((l) => y < l.box.y0)) return 0;
  if (t.lines.every((l) => y > l.box.y1)) return t.cells.length;
  const l = t.lines[lineAt(t, x, y)];
  for (let i = l.start; i < l.end; i++) {
    const b = t.cells[i].box;
    if (b && x < (b.x0 + b.x1) / 2) return i;
  }
  return l.end;
}

/** The cell whose box holds a page point, or -1. */
export function cellAt(t: PageText, x: number, y: number): number {
  for (let i = 0; i < t.cells.length; i++) {
    const b = t.cells[i].box;
    if (b && x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return i;
  }
  return -1;
}

/** The cell at a page point, else the nearest cell of the nearest line; -1 without text. */
export function nearestCell(t: PageText, x: number, y: number): number {
  const hit = cellAt(t, x, y);
  if (hit >= 0 || t.lines.length === 0) return hit;
  const l = t.lines[lineAt(t, x, y)];
  let best = -1;
  let bestD = Infinity;
  for (let i = l.start; i < l.end; i++) {
    const b = t.cells[i].box;
    const d = b ? distance(b.x0, b.x1, x) : Infinity;
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

/** Cells `[start, end)` of the line holding cell `i`. */
export function lineRange(t: PageText, i: number): [number, number] {
  const l = t.lines[t.cells[i]?.line ?? -1];
  return l ? [l.start, l.end] : [i, i + 1];
}

interface WordSegmenter {
  segment(text: string): Iterable<{ segment: string; index: number }>;
}
let words: WordSegmenter | null | undefined;
const WORD = /[\p{L}\p{N}\p{M}_'’]/u;

/** Cells `[start, end)` of the word holding cell `i` (`Intl.Segmenter`, else letters and digits). */
export function wordRange(t: PageText, i: number): [number, number] {
  const [ls, le] = lineRange(t, i);
  if (words === undefined) {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => WordSegmenter }).Segmenter;
    words = Seg ? new Seg(undefined, { granularity: "word" }) : null;
  }
  if (words) {
    const starts: number[] = [];
    let text = "";
    for (let k = ls; k < le; k++) {
      starts.push(text.length);
      text += t.cells[k].text;
    }
    const at = starts[i - ls] ?? 0;
    for (const s of words.segment(text)) {
      if (at < s.index || at >= s.index + s.segment.length) continue;
      let a = i;
      let b = i + 1;
      while (a > ls && starts[a - 1 - ls] >= s.index) a--;
      while (b < le && starts[b - ls] < s.index + s.segment.length) b++;
      return [a, b];
    }
    return [i, i + 1];
  }
  if (!WORD.test(t.cells[i]?.text ?? "")) return [i, i + 1];
  let a = i;
  let b = i + 1;
  while (a > ls && WORD.test(t.cells[a - 1].text)) a--;
  while (b < le && WORD.test(t.cells[b].text)) b++;
  return [a, b];
}

/** An LRU of page text models (find keeps about 200 pages). */
export class TextCache {
  private readonly map = new Map<number, PageText>();
  constructor(readonly max = 200) {}

  get(i: number): PageText | undefined {
    const t = this.map.get(i);
    if (t) {
      this.map.delete(i);
      this.map.set(i, t);
    }
    return t;
  }

  set(i: number, t: PageText): void {
    this.map.delete(i);
    this.map.set(i, t);
    for (const k of this.map.keys()) {
      if (this.map.size <= this.max) break;
      this.map.delete(k);
    }
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}
