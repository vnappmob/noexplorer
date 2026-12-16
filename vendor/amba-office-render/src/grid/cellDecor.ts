/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/cellDecor.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import specifiers.
 */
/**
 * Pattern fills and conditional-format graphics of a cell (X2P-F3, tile sections 8 and 9).
 * Patterns are Excel's 8 × 8 bitmaps; data bars and icons are drawn shapes.
 */
import { rgbaToCss, type TileGraphic, type TilePattern } from "./tileCodec.js";
import type { Ctx2D } from "./paintCells.js";

/** Eight rows of eight pixels each, most significant bit on the left; a set bit is `fg`. */
const MASKS: Record<TilePattern["name"], number[]> = {
  none: [0, 0, 0, 0, 0, 0, 0, 0],
  solid: [255, 255, 255, 255, 255, 255, 255, 255],
  mediumGray: [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55],
  darkGray: [0x77, 0xdd, 0x77, 0xdd, 0x77, 0xdd, 0x77, 0xdd],
  lightGray: [0x88, 0x22, 0x88, 0x22, 0x88, 0x22, 0x88, 0x22],
  darkHorizontal: [0xff, 0xff, 0, 0, 0xff, 0xff, 0, 0],
  darkVertical: [0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc, 0xcc],
  darkDown: [0xcc, 0x66, 0x33, 0x99, 0xcc, 0x66, 0x33, 0x99],
  darkUp: [0x33, 0x66, 0xcc, 0x99, 0x33, 0x66, 0xcc, 0x99],
  darkGrid: [0xff, 0xff, 0xcc, 0xcc, 0xff, 0xff, 0xcc, 0xcc],
  darkTrellis: [0xff, 0x66, 0xff, 0x99, 0xff, 0x66, 0xff, 0x99],
  lightHorizontal: [0xff, 0, 0, 0, 0xff, 0, 0, 0],
  lightVertical: [0x88, 0x88, 0x88, 0x88, 0x88, 0x88, 0x88, 0x88],
  lightDown: [0x88, 0x44, 0x22, 0x11, 0x88, 0x44, 0x22, 0x11],
  lightUp: [0x11, 0x22, 0x44, 0x88, 0x11, 0x22, 0x44, 0x88],
  lightGrid: [0xff, 0x88, 0x88, 0x88, 0xff, 0x88, 0x88, 0x88],
  lightTrellis: [0x99, 0x66, 0x66, 0x99, 0x99, 0x66, 0x66, 0x99],
  gray125: [0x88, 0, 0x22, 0, 0x88, 0, 0x22, 0],
  gray0625: [0x80, 0, 0x08, 0, 0x80, 0, 0x08, 0],
};

/** Whether pixel (`x`, `y`) of the pattern's 8 × 8 tile is drawn in the pattern colour. */
export function patternBit(name: TilePattern["name"], x: number, y: number): boolean {
  return ((MASKS[name][y & 7] >> (7 - (x & 7))) & 1) === 1;
}

type PatternCtx = Ctx2D & Partial<Pick<CanvasRenderingContext2D, "createPattern">>;
const tiles = new Map<string, CanvasPattern | null>();

function makeTile(ctx: PatternCtx, p: TilePattern): CanvasPattern | null {
  const key = `${p.name}:${p.fg}:${p.bg}`;
  const hit = tiles.get(key);
  if (hit !== undefined) return hit;
  let made: CanvasPattern | null = null;
  try {
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(8, 8) : document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const c = canvas.getContext("2d") as CanvasRenderingContext2D | null;
    if (c && ctx.createPattern) {
      c.fillStyle = rgbaToCss(p.bg);
      c.fillRect(0, 0, 8, 8);
      c.fillStyle = rgbaToCss(p.fg);
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (patternBit(p.name, x, y)) c.fillRect(x, y, 1, 1);
      made = ctx.createPattern(canvas as CanvasImageSource, "repeat");
    }
  } catch {
    made = null;
  }
  tiles.set(key, made);
  return made;
}

/**
 * Fills a cell rectangle: with the pattern when the context can draw one, else with the
 * one-colour approximation `fill`.
 */
export function fillCell(ctx: Ctx2D, fill: number, pattern: TilePattern | null | undefined, x: number, y: number, w: number, h: number): void {
  const tile = pattern ? makeTile(ctx as PatternCtx, pattern) : null;
  ctx.fillStyle = tile ?? rgbaToCss(fill);
  ctx.fillRect(x, y, w, h);
}

/** Icon colours by band, lowest first: red, amber, green (and grey for four or five). */
const BANDS = ["#E0393E", "#F5B000", "#63BE7B"];

/** Icon set names in tile code order (`ICON_SETS` of `cf_graphics.rs`), with their icon count. */
export const ICON_SETS: [string, number][] = [
  ["3Arrows", 3], ["3ArrowsGray", 3], ["3Flags", 3], ["3TrafficLights1", 3], ["3TrafficLights2", 3],
  ["3Signs", 3], ["3Symbols", 3], ["3Symbols2", 3], ["4Arrows", 4], ["4ArrowsGray", 4], ["4RedToBlack", 4],
  ["4Rating", 4], ["4TrafficLights", 4], ["5Arrows", 5], ["5ArrowsGray", 5], ["5Rating", 5], ["5Quarters", 5],
];

function bandColor(set: number, index: number): string {
  const [name, n] = ICON_SETS[set] ?? ICON_SETS[0];
  if (name.includes("Gray")) return "#808080";
  const t = n <= 1 ? 1 : index / (n - 1);
  return BANDS[Math.round(t * (BANDS.length - 1))];
}

/**
 * Draws a data bar (inside the cell, 2 px from its edges) or an icon (12 px, at the left)
 * in the cell rectangle `x, y, w, h`.
 */
export function paintGraphic(ctx: Ctx2D, g: TileGraphic, x: number, y: number, w: number, h: number): void {
  if (g.kind === "dataBar") {
    const inner = Math.max(0, w - 4);
    const x0 = x + 2 + inner * Math.min(g.start, g.end);
    const bw = inner * Math.abs(g.end - g.start);
    if (bw <= 0) return;
    ctx.fillStyle = rgbaToCss(g.color);
    ctx.fillRect(x0, y + 2, bw, Math.max(1, h - 5));
    return;
  }
  const size = Math.min(12, h - 4);
  if (size <= 2) return;
  const cx = x + 3 + size / 2;
  const cy = y + h / 2;
  const name = (ICON_SETS[g.set] ?? ICON_SETS[0])[0];
  ctx.fillStyle = bandColor(g.set, g.index);
  const n = (ICON_SETS[g.set] ?? ICON_SETS[0])[1];
  const left = cx - size / 2;
  const top = cy - size / 2;
  if (!name.includes("Arrows") || (g.index > 0 && g.index < n - 1)) {
    // A disc for lights, flags and ratings; a sideways bar for a middle arrow.
    const middleArrow = name.includes("Arrows");
    for (let i = 0; i < size; i++) {
      const d = Math.abs(i + 0.5 - size / 2) / (size / 2);
      const half = middleArrow ? size / 2 : (size / 2) * Math.sqrt(Math.max(0, 1 - d * d));
      if (middleArrow && (i < size / 3 || i >= (2 * size) / 3)) continue;
      ctx.fillRect(cx - half, top + i, half * 2, 1);
    }
    return;
  }
  // A triangle pointing up for the top band, down for the lowest.
  const up = g.index === n - 1;
  for (let i = 0; i < size; i++) {
    const half = ((up ? i + 1 : size - i) / size) * (size / 2);
    ctx.fillRect(left + size / 2 - half, top + i, half * 2, 1);
  }
}
