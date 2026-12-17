/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/sheetCharts.ts` at commit f488b8a74.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers, the package's AMBD decoder and painter, the crate's `sheet_drawings_json` shape
 * (`ambd` as base64 or bytes, a `fonts` list) instead of the app command's (`list`), no
 * anchor index (no drawing edits), no bundled-font request (the host registers the fonts).
 */
/**
 * Charts, pictures and shapes over the canvas grid: the crate draws each drawing anchored on
 * the sheet into an AMBD display list (`sheet_drawings_json`); the grid paints them above the
 * cells, region by region (frozen panes included), so they scroll with the sheet like the
 * cells under them.
 */
import { cssFont, decodeDisplayList, type DisplayList, type FontRecord } from "../ambd.js";
import { loadDisplayListImages, paintDisplayList, type PaintOptions } from "../paint.js";
import type { Region, SheetGeometry } from "./geometry.js";
import type { Ctx2D } from "./paintCells.js";

/** A cell corner plus an offset into the cell, CSS px (the crate's `CellPoint`). */
export interface SheetCellPoint {
  row: number;
  col: number;
  dx: number;
  dy: number;
}

/** One drawing as `sheet_drawings_json` writes it. */
export interface SheetDrawingJson {
  id: number;
  name: string;
  kind: "chart" | "picture" | "shape";
  from: SheetCellPoint;
  /** Bottom-right corner of a two-cell anchor. */
  to?: SheetCellPoint | null;
  /** Size in CSS px at zoom 1. */
  width: number;
  height: number;
  /** False for a stand-in box of something the crate does not draw. */
  native: boolean;
  /** AMBD bytes: base64 (the JSON) or the bytes themselves. */
  ambd: string | ArrayBuffer | Uint8Array;
}

/** A font the drawings use (the crate's `FontUse`): register it before or after painting. */
export interface SheetDrawingFont {
  family: string;
  weight: number;
  italic: boolean;
  syntheticBold?: boolean;
  syntheticItalic?: boolean;
}

/** What `sheet_drawings_json` returns (parsed). */
export interface SheetDrawingsJson {
  sheetIndex?: number;
  drawings: SheetDrawingJson[];
  fonts?: SheetDrawingFont[];
}

/** A drawing ready to paint: its anchor, size in CSS px and decoded drawing (points). */
export interface GridChart {
  id: number;
  name: string;
  /** `chart`, `picture` or `shape` (text box, line, group…). */
  kind: SheetDrawingJson["kind"];
  from: SheetCellPoint;
  width: number;
  height: number;
  native: boolean;
  list: DisplayList;
}

function bytesOf(b: SheetDrawingJson["ambd"]): Uint8Array {
  if (b instanceof Uint8Array) return b;
  if (b instanceof ArrayBuffer) return new Uint8Array(b);
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decodes the drawings; one whose list does not decode is left out (and reported). */
export function decodeCharts(drawings: SheetDrawingJson[], onError?: (d: SheetDrawingJson, e: unknown) => void): GridChart[] {
  const out: GridChart[] = [];
  for (const c of drawings) {
    try {
      const list = decodeDisplayList(bytesOf(c.ambd));
      out.push({ id: c.id, name: c.name, kind: c.kind ?? "chart", from: c.from, width: c.width, height: c.height, native: c.native, list });
    } catch (e) {
      onError?.(c, e);
    }
  }
  return out;
}

/**
 * Decodes the pictures of `charts` off the UI thread (`createImageBitmap`), once per list;
 * `ready` repaints when they have arrived. Decoded images live as long as their list.
 */
export function loadChartImages(charts: GridChart[], ready: () => void): void {
  // A WebView without createImageBitmap (or a list that fails) leaves its pictures out.
  const load = (c: GridChart) => {
    try {
      return loadDisplayListImages(c.list).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };
  const lists = charts.filter((c) => c.list.images.length).map(load);
  if (lists.length) void Promise.all(lists).then(ready);
}

export function resolveChartFont(font: FontRecord, size: number): string {
  return `${cssFont(font, size)}, "Noto Sans", sans-serif`;
}

/** The chart's top-left corner in view pixels inside `reg`. */
export function chartOrigin(geo: SheetGeometry, reg: Region, c: GridChart): { x: number; y: number } {
  return {
    x: geo.headerW + geo.cols.offset(c.from.col) + c.from.dx - reg.sx,
    y: geo.headerH + geo.rows.offset(c.from.row) + c.from.dy - reg.sy,
  };
}

export type ListPainter = (ctx: CanvasRenderingContext2D, list: DisplayList, opts: PaintOptions) => unknown;

/** Paints `charts` into every region they cross, clipped to it; returns how many were drawn. */
export function paintCharts(ctx: Ctx2D, geo: SheetGeometry, regions: Region[], charts: GridChart[], dpr: number, paint: ListPainter = paintDisplayList): number {
  let drawn = 0;
  for (const reg of regions) {
    for (const c of charts) {
      const o = chartOrigin(geo, reg, c);
      if (o.x >= reg.x + reg.w || o.y >= reg.y + reg.h || o.x + c.width <= reg.x || o.y + c.height <= reg.y) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(reg.x, reg.y, reg.w, reg.h);
      ctx.clip();
      const scale = c.list.width > 0 ? c.width / c.list.width : 1;
      paint(ctx as CanvasRenderingContext2D, c.list, { scale, dpr, origin: o, resolveFont: resolveChartFont });
      ctx.restore();
      drawn++;
    }
  }
  return drawn;
}
