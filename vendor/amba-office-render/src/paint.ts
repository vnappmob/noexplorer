/*
 * Copy of the AMBA app file `src/components/office/display/paintDisplayList.ts` at commit 90d9f32cd.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers and a local `rgbaToCss` (from the app's `tileCodec.ts`).
 */
/**
 * Canvas painter of `AMBD` display lists (TASK-769), for Word pages and slides. Replays the
 * items decoded by `ambd.ts` with the 2D canvas API, following the reference semantics of the
 * crate's raster output (`src-tauri/crates/amba-office/src/display/raster.rs`):
 *
 * - Push items map to `save()` + clip/transform and pop to `restore()`; clips intersect.
 * - An opacity group draws into an offscreen layer of the target's pixel size and is
 *   composited once with `globalAlpha` at its pop (clipped by the clip in force at its push).
 *   Like the raster output, at most {@link MAX_LAYERS} layers nest; deeper groups (or when no
 *   layer can be created) fall back to multiplying `globalAlpha` into each item.
 * - Images decode once per list ({@link loadDisplayListImages}, `createImageBitmap`); the crop
 *   is fractions of the image size. Rust rasterises PNG only; a canvas decodes any image type
 *   the WebView supports. A crop reaching outside the image is clipped by `drawImage` where
 *   Rust pads the edge pixels.
 * - Glyph runs draw their text with `fillText` (see `glyphRun.ts` for the limits).
 * - Underline and strike-through arrive as rectangles; hit regions draw nothing.
 * - A shadow fills its path far off the canvas with `shadowOffset` bringing only the shadow
 *   back to its place; offset and blur go through the current transform into device pixels
 *   (canvas shadows ignore the transform), `shadowBlur = blur` (Gaussian σ = blur / 2).
 * - A stroke width of 0 draws a one-device-pixel hairline, like tiny-skia (canvas would ignore
 *   `lineWidth = 0`). Rectangle fills and images with a negative size draw nothing, like
 *   tiny-skia (canvas would flip them).
 */
import { cssFont, type Affine, type DisplayList, type FontRecord, type Item, type PathCmd, type Rect, type Stroke } from "./ambd.js";
import { drawRunText } from "./glyphRun.js";

/**
 * `0xRRGGBBAA` as CSS: `#RRGGBB` when opaque, else `#RRGGBBAA` (copy of the app's
 * `tileCodec.rgbaToCss`).
 */
export function rgbaToCss(c: number): string {
  const v = c >>> 0;
  return (v & 0xff) === 0xff ? `#${(v >>> 8).toString(16).padStart(6, "0").toUpperCase()}` : `#${v.toString(16).padStart(8, "0").toUpperCase()}`;
}

/** Opacity groups nested deeper than this use per-item alpha (as `raster.rs`). */
export const MAX_LAYERS = 8;

export interface PaintOptions {
  /** CSS px per point (zoom). Default 1. */
  scale?: number;
  /** Device pixels per CSS px. Default 1. */
  dpr?: number;
  /** Where the page's top-left corner goes, CSS px. Default (0, 0). */
  origin?: { x: number; y: number };
  /** Visible part of the page, points: items whose bounds miss it are skipped. */
  viewport?: Rect | null;
  /** CSS font for a font record at a size in points. Default {@link cssFont}. */
  resolveFont?: (font: FontRecord, size: number) => string;
  /** An offscreen 2D context of the given pixel size for opacity groups. */
  createLayer?: (width: number, height: number) => CanvasRenderingContext2D | null;
}

export interface PaintStats {
  /** Drawing items painted. */
  drawn: number;
  /** Drawing items skipped by viewport culling. */
  culled: number;
  /** Image items skipped because their image is not decoded (yet, or at all). */
  imagesSkipped: number;
  /** Opacity groups composited through a layer. */
  layers: number;
  /** Opacity groups drawn with per-item alpha. */
  alphaGroups: number;
}

type M = [number, number, number, number, number, number];
const IDENTITY: M = [1, 0, 0, 1, 0, 0];

/** `outer` applied after `inner` (Rust `Affine::then_after`). */
function mul(o: M, i: M): M {
  return [
    o[0] * i[0] + o[2] * i[1],
    o[1] * i[0] + o[3] * i[1],
    o[0] * i[2] + o[2] * i[3],
    o[1] * i[2] + o[3] * i[3],
    o[0] * i[4] + o[2] * i[5] + o[4],
    o[1] * i[4] + o[3] * i[5] + o[5],
  ];
}

const affine = (t: Affine): M => [t.a, t.b, t.c, t.d, t.e, t.f];

// ─── Images ───

export type DecodedImage = CanvasImageSource & { width: number; height: number };
export type ImageDecoder = (data: Uint8Array, mime: string) => Promise<DecodedImage>;

const decoded = new WeakMap<DisplayList, Map<number, DecodedImage | null>>();
const loading = new WeakMap<DisplayList, Promise<void>>();

const defaultDecoder: ImageDecoder = (data, mime) => createImageBitmap(new Blob([data as BlobPart], { type: mime }));

/** Decoded images held for this list (memory readout, TASK-898); 0 until its images load. */
export function decodedImageCount(list: DisplayList): number {
  let n = 0;
  for (const img of decoded.get(list)?.values() ?? []) if (img) n++;
  return n;
}

/**
 * Frees the images decoded for these lists (their viewer closed): bitmaps are closed at once
 * instead of waiting for the garbage collector. A list painted again decodes them anew.
 */
export function releaseDisplayListImages(lists: Iterable<DisplayList>): void {
  for (const list of lists) {
    for (const img of decoded.get(list)?.values() ?? []) {
      const close = (img as { close?: () => void } | null)?.close;
      if (typeof close === "function") close.call(img);
    }
    decoded.delete(list);
    loading.delete(list);
  }
}

/**
 * Decodes the list's images once (cached per list object); images that fail to decode are
 * skipped by the painter, as in Rust. Paint after it resolves to include images.
 */
export function loadDisplayListImages(list: DisplayList, decode: ImageDecoder = defaultDecoder): Promise<void> {
  let p = loading.get(list);
  if (!p) {
    const out = new Map<number, DecodedImage | null>();
    p = Promise.all(
      list.images.map((img, i) =>
        decode(img.data, img.mime).then(
          (bmp) => void out.set(i, bmp),
          () => void out.set(i, null),
        ),
      ),
    ).then(() => {
      // Released while decoding (its viewer closed): close what arrived instead of keeping it.
      if (loading.get(list) === p) decoded.set(list, out);
      else for (const img of out.values()) (img as { close?: () => void } | null)?.close?.();
    });
    loading.set(list, p);
  }
  return p;
}

// ─── Bounds for culling ───

function strokePad(s: Stroke): number {
  const factor = Math.max(1, s.join === "miter" ? s.miterLimit : 1, s.cap === "square" ? Math.SQRT2 : 1);
  return (s.width / 2) * factor + 1;
}

type Box = [number, number, number, number]; // x0, y0, x1, y1

function rectBox(r: Rect, pad = 0): Box {
  return [Math.min(r.x, r.x + r.w) - pad, Math.min(r.y, r.y + r.h) - pad, Math.max(r.x, r.x + r.w) + pad, Math.max(r.y, r.y + r.h) + pad];
}

function pathBox(path: PathCmd[], pad = 0): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const c of path) {
    if (c.op === "close") continue;
    if (c.op === "quadTo") add(c.x1, c.y1);
    if (c.op === "cubicTo") {
      add(c.x1, c.y1);
      add(c.x2, c.y2);
    }
    add(c.x, c.y);
  }
  return x0 > x1 ? null : [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

/** Bounds of a drawing item in its own coordinates; null for state items. */
function itemBox(item: Item): Box | null {
  switch (item.kind) {
    case "fillRect": return rectBox(item.rect, 1);
    case "strokeRect": return rectBox(item.rect, strokePad(item.stroke));
    case "fillPath": return pathBox(item.path, 1);
    case "shadow": {
      const b = pathBox(item.path, item.blur * 1.5 + 1);
      return b && [Math.min(b[0], b[0] + item.dx), Math.min(b[1], b[1] + item.dy), Math.max(b[2], b[2] + item.dx), Math.max(b[3], b[3] + item.dy)];
    }
    case "strokePath": return pathBox(item.path, strokePad(item.stroke));
    case "image": return rectBox(item.dest, 1);
    case "glyphs": {
      // Generous: glyph pens plus two ems right, ascenders/marks above and descenders below.
      const s = item.size;
      let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
      for (const g of item.glyphs) {
        x0 = Math.min(x0, g.x);
        x1 = Math.max(x1, g.x);
        y0 = Math.min(y0, g.y);
        y1 = Math.max(y1, g.y);
      }
      if (item.glyphs.length === 0) x1 = item.text.length * s;
      return [item.x + x0 - s, item.y + y0 - 1.5 * s, item.x + x1 + 2 * s, item.y + y1 + s];
    }
    default: return null;
  }
}

function transformBox(m: M, b: Box): Box {
  const pts = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// ─── Painter ───

type Frame =
  | { kind: "state"; page: M }
  | { kind: "layer"; parent: CanvasRenderingContext2D; opacity: number; page: M }
  | { kind: "alpha"; page: M };

function tracePath(ctx: CanvasRenderingContext2D, path: PathCmd[]): void {
  ctx.beginPath();
  for (const c of path) {
    switch (c.op) {
      case "moveTo": ctx.moveTo(c.x, c.y); break;
      case "lineTo": ctx.lineTo(c.x, c.y); break;
      case "quadTo": ctx.quadraticCurveTo(c.x1, c.y1, c.x, c.y); break;
      case "cubicTo": ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y); break;
      case "close": ctx.closePath(); break;
    }
  }
}

function defaultLayer(width: number, height: number): CanvasRenderingContext2D | null {
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      return new OffscreenCanvas(width, height).getContext("2d") as unknown as CanvasRenderingContext2D | null;
    }
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c.getContext("2d");
  } catch {
    return null;
  }
}

/**
 * Paints `list` onto `ctx`. The context's transform is replaced by `scale · dpr` and `origin`
 * for the duration of the call; the context state is restored afterwards. Images appear once
 * {@link loadDisplayListImages} has resolved for this list object.
 */
export function paintDisplayList(target: CanvasRenderingContext2D, list: DisplayList, opts: PaintOptions = {}): PaintStats {
  const k = (opts.scale ?? 1) * (opts.dpr ?? 1);
  const dpr = opts.dpr ?? 1;
  const base: M = [k, 0, 0, k, (opts.origin?.x ?? 0) * dpr, (opts.origin?.y ?? 0) * dpr];
  const resolveFont = opts.resolveFont ?? cssFont;
  const createLayer = opts.createLayer ?? defaultLayer;
  const view = opts.viewport ?? null;
  const images = decoded.get(list);
  const stats: PaintStats = { drawn: 0, culled: 0, imagesSkipped: 0, layers: 0, alphaGroups: 0 };
  const stack: Frame[] = [];
  let ctx = target;
  let page: M = IDENTITY;
  let layerDepth = 0;

  const visible = (item: Item) => {
    if (!view) return true;
    const b = itemBox(item);
    if (!b) return true;
    const [x0, y0, x1, y1] = transformBox(page, b);
    return x1 >= view.x && x0 <= view.x + view.w && y1 >= view.y && y0 <= view.y + view.h;
  };
  const stroke = (s: Stroke, color: number) => {
    ctx.strokeStyle = rgbaToCss(color);
    // tiny-skia draws width 0 as a hairline; canvas ignores lineWidth = 0.
    const det = Math.sqrt(Math.abs(page[0] * page[3] - page[1] * page[2])) || 1;
    ctx.lineWidth = s.width > 0 ? s.width : 1 / (k * det);
    ctx.lineCap = s.cap;
    ctx.lineJoin = s.join;
    ctx.miterLimit = s.miterLimit;
    ctx.setLineDash(s.dash);
    ctx.lineDashOffset = s.dashOffset;
  };
  const pop = () => {
    const f = stack.pop();
    if (!f) return;
    if (f.kind === "layer") {
      const layer = ctx;
      ctx = f.parent;
      layerDepth--;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha *= f.opacity;
      ctx.drawImage(layer.canvas, 0, 0);
      ctx.restore();
    } else {
      ctx.restore();
    }
    page = f.page;
  };

  target.save();
  target.setTransform(...base);
  target.globalAlpha = 1;
  target.textAlign = "left";
  target.textBaseline = "alphabetic";

  for (const item of list.items) {
    switch (item.kind) {
      case "pushClipRect":
        stack.push({ kind: "state", page });
        ctx.save();
        ctx.beginPath();
        ctx.rect(item.rect.x, item.rect.y, item.rect.w, item.rect.h);
        ctx.clip();
        continue;
      case "pushClipPath":
        stack.push({ kind: "state", page });
        ctx.save();
        tracePath(ctx, item.path);
        ctx.clip(item.rule);
        continue;
      case "pushTransform":
        stack.push({ kind: "state", page });
        ctx.save();
        ctx.transform(...affine(item.transform));
        page = mul(page, affine(item.transform));
        continue;
      case "pushOpacity": {
        const layer = layerDepth < MAX_LAYERS ? createLayer(target.canvas.width, target.canvas.height) : null;
        if (layer) {
          stack.push({ kind: "layer", parent: ctx, opacity: item.opacity, page });
          layerDepth++;
          stats.layers++;
          ctx = layer;
          ctx.setTransform(...mul(base, page));
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
        } else {
          stack.push({ kind: "alpha", page });
          stats.alphaGroups++;
          ctx.save();
          ctx.globalAlpha *= item.opacity;
        }
        continue;
      }
      case "pop":
        pop();
        continue;
    }
    if (!visible(item)) {
      stats.culled++;
      continue;
    }
    switch (item.kind) {
      case "fillRect": {
        const r = item.rect;
        if (r.w < 0 || r.h < 0) continue;
        ctx.fillStyle = rgbaToCss(item.color);
        ctx.fillRect(r.x, r.y, r.w, r.h);
        break;
      }
      case "strokeRect":
        stroke(item.stroke, item.color);
        ctx.strokeRect(item.rect.x, item.rect.y, item.rect.w, item.rect.h);
        break;
      case "fillPath":
        ctx.fillStyle = rgbaToCss(item.color);
        tracePath(ctx, item.path);
        ctx.fill(item.rule);
        break;
      case "strokePath":
        stroke(item.stroke, item.color);
        tracePath(ctx, item.path);
        ctx.stroke();
        break;
      case "shadow": {
        const m = mul(base, page);
        const ox = m[0] * item.dx + m[2] * item.dy;
        const oy = m[1] * item.dx + m[3] * item.dy;
        const blur = item.blur * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
        // Draw the path one far-away shift to the left (device px); the shadow comes back.
        const far = ctx.canvas.width + 4 * blur + 1000;
        ctx.save();
        ctx.setTransform(m[0], m[1], m[2], m[3], m[4] - far, m[5]);
        ctx.shadowColor = rgbaToCss(item.color);
        ctx.shadowBlur = blur;
        ctx.shadowOffsetX = ox + far;
        ctx.shadowOffsetY = oy;
        ctx.fillStyle = "#000";
        tracePath(ctx, item.path);
        ctx.fill(item.rule);
        ctx.restore();
        break;
      }
      case "glyphs":
        if (item.text === "") continue;
        ctx.font = resolveFont(list.fonts[item.font], item.size);
        ctx.fillStyle = rgbaToCss(item.color);
        drawRunText(ctx, item);
        break;
      case "image": {
        const img = images?.get(item.image);
        const d = item.dest;
        if (!img) {
          stats.imagesSkipped++;
          continue;
        }
        if (d.w < 0 || d.h < 0) continue;
        const c = item.crop ?? { x: 0, y: 0, w: 1, h: 1 };
        const cw = c.w * img.width;
        const ch = c.h * img.height;
        if (cw <= 0 || ch <= 0) continue;
        ctx.drawImage(img, c.x * img.width, c.y * img.height, cw, ch, d.x, d.y, d.w, d.h);
        break;
      }
    }
    stats.drawn++;
  }
  while (stack.length > 0) pop();
  target.restore();
  return stats;
}
