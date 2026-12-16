/*
 * Part of a copy of the AMBA app file `src/components/spreadsheet/canvas/paintCells.ts` at
 * commit 71782aa38, split out to keep files short. Until the app adopts this package, a fix goes
 * to both files. Changes here: `.js` import specifiers; no formula view and no AMBA-computed marks.
 */
/** Cell text of the canvas grid: alignment, wrap, overflow, shrink, `####`, rotation and decoration. */
import type { TileStyle } from "./tileCodec.js";
import { cssColor } from "./borders.js";
import type { CellRef } from "./cellSource.js";
import { fitCellWidth, innerWidth, neededWidth, textLeft } from "./cellFit.js";
import { decimalOf, generalFit } from "./generalFit.js";
import type { Region } from "./geometry.js";
import type { Ctx2D, PaintOptions, PaintStats } from "./paintCells.js";
import { CELL_PAD, expandFill, fontFor, fontPx, hashes, INDENT_PX, LINE_HEIGHT, overflowSpan, wrapLines, type MeasureCache } from "./textLayout.js";

/** Text of a cell as painted: its display text. */
export function cellText(ref: CellRef): string {
  return ref.cell.text ?? "";
}

/** Effective horizontal alignment of a cell's text. */
export function hAlignOf(ref: CellRef): "left" | "right" | "center" | "fill" | "justify" {
  const h = ref.style.hAlign;
  if (h === "general") return ref.cell.align;
  if (h === "centerContinuous") return "center";
  if (h === "distributed") return "justify";
  return h;
}

function wraps(s: TileStyle): boolean {
  return s.wrap || s.hAlign === "justify" || s.hAlign === "distributed" || s.vAlign === "justify" || s.vAlign === "distributed";
}

export interface Span {
  row: number;
  col: number;
  lastRow: number;
  lastCol: number;
}

export function paintText(
  ctx: Ctx2D,
  ref: CellRef,
  span: Span,
  X: (c: number) => number,
  Y: (r: number) => number,
  o: PaintOptions,
  inMerge: (r: number, c: number) => boolean,
  reg: Region,
  stats: PaintStats,
) {
  const { geo, measure, palette } = o;
  const s = ref.style;
  let text = cellText(ref);
  if (!text) return;
  let font = fontFor(s);
  let size = fontPx(s.fontSize || 11);
  let lineH = size * LINE_HEIGHT;
  const x0 = X(span.col);
  const x1 = X(span.lastCol + 1);
  const y0 = Y(span.row);
  const y1 = Y(span.lastRow + 1);
  const cellW = x1 - x0;
  const cellH = y1 - y0;
  if (cellW <= 1 || cellH <= 1) return;
  const color = ref.cell.color ?? s.fontColor;
  const fillStyle = color ? cssColor(color) : palette.text;
  const isNumber = ref.cell.value.kind === "number";
  let h = hAlignOf(ref);
  const indent = s.indent * INDENT_PX;
  // The width text must fit in: a single column's stored width at the screen's precision.
  const fitW = span.col === span.lastCol ? fitCellWidth(cellW, geo.colChars(span.col), measure.dpr, geo.mdw) : cellW;
  const inner = innerWidth(fitW, indent);
  // A cell beside the region shows in it only through overflow: text that is too wide and
  // aligned towards the region, reaching its edge.
  if (span.lastCol < reg.c0 || span.col > reg.c1) {
    if (ref.cell.value.kind !== "text" || wraps(s) || s.shrink || s.rotation !== 0 || h === "fill") return;
    const need = neededWidth(measure.width(font, text), indent);
    const left = span.lastCol < reg.c0;
    if (left ? h === "right" : h === "left" || h === "justify") return;
    const reach = h === "center" ? (need - fitW) / 2 : need - fitW;
    if (reach <= 0) return;
    if (left ? x1 + reach < reg.x : x0 - reach > reg.x + reg.w) return;
  }

  if (s.rotation !== 0) {
    paintRotated(ctx, text, s, font, size, fillStyle, x0, y0, cellW, cellH, h, measure);
    o.state.font = "";
    stats.texts++;
    return;
  }

  let lines: string[];
  let clipL = x0;
  let clipR = x1 - 1;
  if (wraps(s) && !isNumber) {
    lines = wrapLines(measure, font, text, inner);
    if (h === "fill" || h === "justify") h = "left";
  } else {
    // A `General` number takes as many digits as the cell shows, as in Excel (X2P-F12).
    if (isNumber && s.general && ref.cell.value.kind === "number") {
      text = generalFit(ref.cell.value.value, decimalOf(text), (t) => measure.width(font, t) <= inner) ?? text;
    }
    if (ref.cell.fill) {
      text = expandFill(measure, font, text, ref.cell.fill, inner);
    } else if (h === "fill") {
      const w = measure.width(font, text) || 1;
      text = text.repeat(Math.max(1, Math.floor(inner / w)));
      h = "left";
    }
    let w = measure.width(font, text);
    // Shrink to fit: a smaller font instead of overflow or ####, as Excel draws it.
    if (s.shrink && w > inner && inner > 0) {
      const shrunk = shrinkFont(s, inner / w);
      font = shrunk.font;
      size = shrunk.size;
      lineH = size * LINE_HEIGHT;
      w = measure.width(font, text);
    }
    if (w > inner && isNumber && !s.shrink) {
      text = hashes(measure, font, inner);
    } else if (w > inner && !s.shrink && span.row === span.lastRow && span.col === span.lastCol && ref.cell.value.kind === "text") {
      const align = h === "right" ? "right" : h === "center" ? "center" : "left";
      const sp = overflowSpan({ row: span.row, col: span.col, need: neededWidth(w, indent), align, cols: geo.cols, source: o.source, isMerged: inMerge });
      if (sp.c0 !== span.col || sp.c1 !== span.col) {
        clipL = geo.headerW + sp.left - reg.sx;
        clipR = geo.headerW + sp.right - reg.sx - 1;
        // The gridlines under the overflowing text disappear, as in Excel.
        if (geo.showGridLines) {
          ctx.fillStyle = palette.paper;
          for (let c = sp.c0; c < sp.c1; c++) {
            const a = o.source.cellAt(span.row, c)?.style.fill;
            const b = o.source.cellAt(span.row, c + 1)?.style.fill;
            if (a == null && b == null) ctx.fillRect(X(c + 1) - 1, y0, 1, cellH - 1);
          }
        }
      }
    }
    if (h === "justify") h = "left";
    lines = [text];
  }

  // Vertical placement of the block of lines.
  const ascent = size * 0.78;
  const descent = size * 0.22;
  const blockH = lines.length * lineH;
  const v = s.vAlign;
  let top: number;
  if (v === "top") top = y0 + 1;
  else if (v === "center" || v === "justify" || v === "distributed") top = y0 + (cellH - 1 - blockH) / 2;
  else top = y1 - 1 - blockH - 1;
  if (lines.length > 1 && top < y0 + 1 && v !== "bottom") top = y0 + 1;

  const textW = (lines.length === 1 ? measure.width(font, lines[0]) : 0);
  const needsClip = lines.length > 1 || textW > clipR - clipL - 2 * CELL_PAD || blockH > cellH;
  // Set before `save` so a `restore` keeps it.
  if (o.state.font !== font) {
    ctx.font = font;
    o.state.font = font;
  }
  if (needsClip) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(clipL, y0, clipR - clipL, cellH - 1);
    ctx.clip();
  }
  ctx.fillStyle = fillStyle;
  ctx.textBaseline = "alphabetic";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lw = lines.length === 1 ? textW : measure.width(font, line);
    const x = h === "right" ? textLeft("right", x0, clipR, lw, indent) : h === "center" ? textLeft("center", x0, x1 - 1, lw) : textLeft("left", x0, clipR, lw, indent);
    const baseline = top + i * lineH + (lineH - (ascent + descent)) / 2 + ascent;
    ctx.textAlign = "left";
    for (const [run, dx] of measure.runs(font, line)) ctx.fillText(run, x + dx, baseline);
    decorate(ctx, s, x, baseline, lw, size, x0 + CELL_PAD, x1 - 1 - CELL_PAD);
    stats.texts++;
  }
  if (needsClip) ctx.restore();
}

/** The font of `s` scaled by `k` (< 1), at least 1 pt. */
function shrinkFont(s: TileStyle, k: number): { font: string; size: number } {
  const pt = Math.max(1, Math.floor((s.fontSize || 11) * k * 4) / 4);
  return { font: fontFor({ fontName: s.fontName, fontSize: pt, bold: s.bold, italic: s.italic }), size: fontPx(pt) };
}

function decorate(ctx: Ctx2D, s: TileStyle, x: number, baseline: number, w: number, size: number, cellL: number, cellR: number) {
  const t = Math.max(1, Math.round(size / 14));
  if (s.underline !== "none") {
    const accounting = s.underline === "singleAccounting" || s.underline === "doubleAccounting";
    const ux = accounting ? cellL : x;
    const uw = accounting ? cellR - cellL : w;
    ctx.fillRect(ux, baseline + 1.5, uw, t);
    if (s.underline === "double" || s.underline === "doubleAccounting") ctx.fillRect(ux, baseline + 1.5 + 2 * t, uw, t);
  }
  if (s.strike) ctx.fillRect(x, baseline - size * 0.3, w, t);
}

/** Rotated text, basic: angles 1–90 counter-clockwise, 91–180 clockwise (`rotation - 90`),
 * 255 stacked letters; the rotated box is aligned like the cell's text. */
function paintRotated(
  ctx: Ctx2D,
  text: string,
  s: TileStyle,
  font: string,
  size: number,
  fill: string,
  x0: number,
  y0: number,
  w: number,
  h: number,
  hAlign: string,
  measure: MeasureCache,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, w - 1, h - 1);
  ctx.clip();
  ctx.font = font;
  ctx.fillStyle = fill;
  ctx.textBaseline = "middle";
  const lineH = size * LINE_HEIGHT;
  if (s.rotation === 255) {
    const chars = [...text.replace(/\s+/g, " ")];
    const blockH = chars.length * lineH;
    let top = s.vAlign === "top" ? y0 + 2 : s.vAlign === "center" ? y0 + (h - blockH) / 2 : y0 + h - 2 - blockH;
    ctx.textAlign = "center";
    for (const ch of chars) {
      ctx.fillText(ch, x0 + w / 2, top + lineH / 2);
      top += lineH;
    }
    ctx.restore();
    return;
  }
  const deg = s.rotation <= 90 ? s.rotation : -(s.rotation - 90);
  const a = (deg * Math.PI) / 180;
  const tw = measure.width(font, text);
  const bw = Math.abs(tw * Math.cos(a)) + Math.abs(lineH * Math.sin(a));
  const bh = Math.abs(tw * Math.sin(a)) + Math.abs(lineH * Math.cos(a));
  const cx = hAlign === "right" ? x0 + w - CELL_PAD - bw / 2 : hAlign === "center" ? x0 + w / 2 : x0 + CELL_PAD + bw / 2;
  const cy = s.vAlign === "top" ? y0 + 2 + bh / 2 : s.vAlign === "center" ? y0 + h / 2 : y0 + h - 2 - bh / 2;
  ctx.translate(cx, cy);
  ctx.rotate(-a);
  ctx.textAlign = "center";
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
