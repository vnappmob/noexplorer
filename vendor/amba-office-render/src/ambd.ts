/*
 * Copy of the AMBA app file `src/components/office/display/ambd.ts` at commit 90d9f32cd.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers and the "newer than this renderer" version message.
 */
/**
 * Decoder of `AMBD` display lists (TASK-769), the binary format of `amba-office`'s
 * `display::codec` (`src-tauri/crates/amba-office/src/display/codec.rs` specifies it in its
 * module docs). Reads versions 1 to 3 (2 = version 1 plus hit regions after the items; 3 = version 2
 * plus the shadow opcode, with the regions section always present).
 *
 * The decoder is byte-for-byte faithful to the Rust `decode`: it refuses what Rust refuses
 * (bad magic or version, truncation, trailing bytes, unknown opcodes and enum values, invalid
 * UTF-8, out-of-range string, font and image indexes, non-finite numbers, unbalanced or too
 * deep push/pop, counts above the caps or larger than the remaining input could hold) and runs
 * `DisplayList::validate` afterwards. Every refusal is an {@link AmbdError}; no count is
 * trusted before it is checked against the bytes left, so hostile input can neither hang it
 * nor make it allocate more than the input size.
 *
 * Parity: `tests/fixtures/display_v{1,2,3}.json` are the Rust-decoded goldens in this module's
 * model shape (written by the crate test `display::tests::parity`); `ambd.spec.ts` compares.
 * The painter is `paint.ts`.
 */

export const AMBD_MAGIC = "AMBD";
export const AMBD_VERSION_1 = 1;
/** Newest version read. */
export const AMBD_VERSION = 3;
/** Most strings, fonts, images, items or regions in one list. */
export const MAX_COUNT = 1 << 22;
/** Most glyphs in one run, commands in one path, or entries in one dash pattern. */
export const MAX_RUN = 1 << 20;
/** Most states (clips, transforms, opacity groups) open at once. */
export const MAX_DEPTH = 256;

export type AmbdErrorKind = "badMagic" | "unsupportedVersion" | "malformed" | "invalid";

/** Every refusal of {@link decodeDisplayList}, mirroring the Rust `DisplayError` variants. */
export class AmbdError extends Error {
  constructor(
    readonly kind: AmbdErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "AmbdError";
  }
}

/** Page points, y down. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Canvas `transform(a, b, c, d, e, f)` order. */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export type PathCmd =
  | { op: "moveTo"; x: number; y: number }
  | { op: "lineTo"; x: number; y: number }
  | { op: "quadTo"; x1: number; y1: number; x: number; y: number }
  | { op: "cubicTo"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { op: "close" };

export type FillRule = "nonzero" | "evenodd";

export interface Stroke {
  width: number;
  cap: "butt" | "round" | "square";
  join: "miter" | "round" | "bevel";
  miterLimit: number;
  dashOffset: number;
  /** Alternating on/off lengths; empty for solid. */
  dash: number[];
}

/** A font record (`text::ResolvedFont`). */
export interface FontRecord {
  /** CSS family name. */
  family: string;
  /** CSS `font-weight`. */
  weight: number;
  italic: boolean;
  syntheticBold: boolean;
  syntheticItalic: boolean;
  /** Face index in the producer's font library (raster output only). */
  face: number;
  /** `wght` axis value, or null when unset. */
  wght: number | null;
}

export interface ImageResource {
  mime: string;
  data: Uint8Array;
}

export interface RunGlyph {
  id: number;
  /** Pen position relative to the run origin. */
  x: number;
  /** Offset from the baseline, y down. */
  y: number;
}

export interface GlyphRunItem {
  kind: "glyphs";
  font: number;
  /** Points. */
  size: number;
  color: number;
  /** Pen start. */
  x: number;
  /** Baseline. */
  y: number;
  letterSpacing: number;
  text: string;
  glyphs: RunGlyph[];
}

/** One item; colours are `0xRRGGBBAA`. */
export type Item =
  | { kind: "fillRect"; rect: Rect; color: number }
  | { kind: "strokeRect"; rect: Rect; color: number; stroke: Stroke }
  | { kind: "fillPath"; color: number; rule: FillRule; path: PathCmd[] }
  | { kind: "strokePath"; color: number; stroke: Stroke; path: PathCmd[] }
  | GlyphRunItem
  | { kind: "image"; image: number; dest: Rect; crop: Rect | null }
  | { kind: "pushClipRect"; rect: Rect }
  | { kind: "pushClipPath"; rule: FillRule; path: PathCmd[] }
  | { kind: "pushTransform"; transform: Affine }
  | { kind: "pushOpacity"; opacity: number }
  | { kind: "pop" }
  /** A soft shadow of a filled path (version 3): offset and blur in current coordinates. */
  | { kind: "shadow"; color: number; rule: FillRule; dx: number; dy: number; blur: number; path: PathCmd[] };

/** A place in a document (`location::Location`, its serde JSON shape). */
export type Location =
  | { kind: "cells"; sheet: string; range: string }
  | { kind: "page"; index: number }
  | { kind: "textSpan"; paragraph: number; start: number; end: number }
  | { kind: "slide"; index: number; shape?: string };

export interface HitRegion {
  /** Page points; transforms of the item stream do not apply. */
  rect: Rect;
  location: Location;
}

export interface DisplayList {
  version: number;
  width: number;
  height: number;
  fonts: FontRecord[];
  images: ImageResource[];
  items: Item[];
  regions: HitRegion[];
}

const OPS = [
  undefined, "fillRect", "strokeRect", "fillPath", "strokePath", "glyphs", "image",
  "pushClipRect", "pushClipPath", "pushTransform", "pushOpacity", "pop",
  "shadow",
] as const;
const CAPS = ["butt", "round", "square"] as const;
const JOINS = ["miter", "round", "bevel"] as const;
const RULES = ["nonzero", "evenodd"] as const;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Decodes `AMBD` bytes; throws {@link AmbdError} on anything the Rust decoder refuses. */
export function decodeDisplayList(input: ArrayBuffer | Uint8Array): DisplayList {
  try {
    return decode(input);
  } catch (e) {
    if (e instanceof AmbdError) throw e;
    // Defensive: nothing else should escape, but a hostile input must only ever yield the typed error.
    throw new AmbdError("malformed", String(e));
  }
}

function decode(input: ArrayBuffer | Uint8Array): DisplayList {
  // `isView`, not `instanceof`: buffers may come from another realm (tests, workers).
  const bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  const len = bytes.byteLength;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, len);
  let at = 0;
  const malformed = (what: string) => new AmbdError("malformed", `${what} at byte ${at}`);
  const take = (n: number) => {
    if (at + n > len) throw malformed("truncated");
    at += n;
    return at - n;
  };
  const u8 = () => dv.getUint8(take(1));
  const u16 = () => dv.getUint16(take(2), true);
  const u32 = () => dv.getUint32(take(4), true);
  const f32 = () => {
    const v = dv.getFloat32(take(4), true);
    if (!Number.isFinite(v)) {
      throw malformed("non-finite number");
    }
    return v;
  };
  /** A count ≤ `cap` whose records (≥ `minSize` bytes each) fit in what is left. */
  const count = (cap: number, minSize: number) => {
    const n = u32();
    if (n > cap || n * minSize > len - at) throw malformed(`count ${n} too large`);
    return n;
  };
  const rect = (): Rect => ({ x: f32(), y: f32(), w: f32(), h: f32() });
  const enumOf = <T>(table: readonly T[], what: string): T => {
    const v = u8();
    const out = table[v];
    if (out === undefined) throw malformed(`bad ${what} ${v}`);
    return out;
  };
  const stroke = (): Stroke => {
    const width = f32();
    const cap = enumOf(CAPS, "line cap");
    const join = enumOf(JOINS, "line join");
    const miterLimit = f32();
    const dashOffset = f32();
    const n = count(MAX_RUN, 4);
    const dash = new Array<number>(n);
    for (let i = 0; i < n; i++) dash[i] = f32();
    return { width, cap, join, miterLimit, dashOffset, dash };
  };
  const path = (): PathCmd[] => {
    const n = count(MAX_RUN, 1);
    const cmds = new Array<PathCmd>(n);
    for (let i = 0; i < n; i++) {
      const verb = u8();
      switch (verb) {
        case 0: cmds[i] = { op: "moveTo", x: f32(), y: f32() }; break;
        case 1: cmds[i] = { op: "lineTo", x: f32(), y: f32() }; break;
        case 2: cmds[i] = { op: "quadTo", x1: f32(), y1: f32(), x: f32(), y: f32() }; break;
        case 3: cmds[i] = { op: "cubicTo", x1: f32(), y1: f32(), x2: f32(), y2: f32(), x: f32(), y: f32() }; break;
        case 4: cmds[i] = { op: "close" }; break;
        default: throw malformed(`bad path verb ${verb}`);
      }
    }
    return cmds;
  };

  if (len < 4) throw new AmbdError("badMagic", "not a display list (bad magic)");
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== AMBD_MAGIC) {
    throw new AmbdError("badMagic", "not a display list (bad magic)");
  }
  at = 4;
  const version = u16();
  if (version > AMBD_VERSION) {
    throw new AmbdError("unsupportedVersion", `AMBD version ${version} is newer than this renderer (max ${AMBD_VERSION}); update amba-office-render`);
  }
  if (version < AMBD_VERSION_1) {
    throw new AmbdError("unsupportedVersion", `unsupported display list version ${version}`);
  }
  u16(); // flags (reserved)
  const width = f32();
  const height = f32();

  const nStrings = count(MAX_COUNT, 4);
  const strings = new Array<string>(nStrings);
  for (let i = 0; i < nStrings; i++) {
    const n = count(0xffffffff, 1);
    const start = at;
    take(n);
    try {
      strings[i] = utf8.decode(bytes.subarray(start, start + n));
    } catch {
      throw new AmbdError("malformed", `string is not UTF-8 at byte ${start}`);
    }
  }
  const str = () => {
    const i = u32();
    if (i >= nStrings) throw malformed(`bad string index ${i}`);
    return strings[i];
  };

  const nFonts = count(MAX_COUNT, 16);
  const fonts = new Array<FontRecord>(nFonts);
  for (let i = 0; i < nFonts; i++) {
    const family = str();
    const weight = u16();
    const flags = u8();
    u8();
    const face = u32();
    const wght = f32();
    fonts[i] = {
      family,
      weight,
      italic: (flags & 1) !== 0,
      syntheticBold: (flags & 2) !== 0,
      syntheticItalic: (flags & 4) !== 0,
      face,
      wght: flags & 8 ? wght : null,
    };
  }

  const nImages = count(MAX_COUNT, 8);
  const images = new Array<ImageResource>(nImages);
  for (let i = 0; i < nImages; i++) {
    const mime = str();
    const n = count(0xffffffff, 1);
    const start = take(n);
    images[i] = { mime, data: bytes.slice(start, start + n) };
  }

  const nItems = count(MAX_COUNT, 1);
  const items = new Array<Item>(nItems);
  for (let i = 0; i < nItems; i++) {
    const op = u8();
    const kind = OPS[op];
    switch (kind) {
      case "fillRect": items[i] = { kind, rect: rect(), color: u32() }; break;
      case "strokeRect": {
        const r = rect();
        const color = u32();
        items[i] = { kind, rect: r, color, stroke: stroke() };
        break;
      }
      case "fillPath": {
        const color = u32();
        const rule = enumOf(RULES, "fill rule");
        items[i] = { kind, color, rule, path: path() };
        break;
      }
      case "strokePath": {
        const color = u32();
        const s = stroke();
        items[i] = { kind, color, stroke: s, path: path() };
        break;
      }
      case "glyphs": {
        const font = u32();
        const size = f32();
        const color = u32();
        const x = f32();
        const y = f32();
        const letterSpacing = f32();
        const text = str();
        const n = count(MAX_RUN, 10);
        const glyphs = new Array<RunGlyph>(n);
        for (let g = 0; g < n; g++) glyphs[g] = { id: u16(), x: f32(), y: f32() };
        items[i] = { kind, font, size, color, x, y, letterSpacing, text, glyphs };
        break;
      }
      case "image": {
        const image = u32();
        const dest = rect();
        const has = u8();
        if (has > 1) throw malformed(`bad crop flag ${has}`);
        items[i] = { kind, image, dest, crop: has ? rect() : null };
        break;
      }
      case "pushClipRect": items[i] = { kind, rect: rect() }; break;
      case "pushClipPath": {
        const rule = enumOf(RULES, "fill rule");
        items[i] = { kind, rule, path: path() };
        break;
      }
      case "pushTransform":
        items[i] = { kind, transform: { a: f32(), b: f32(), c: f32(), d: f32(), e: f32(), f: f32() } };
        break;
      case "pushOpacity": items[i] = { kind, opacity: f32() }; break;
      case "pop": items[i] = { kind }; break;
      case "shadow": {
        if (version < 3) throw malformed(`unknown opcode ${op}`);
        const color = u32();
        const rule = enumOf(RULES, "fill rule");
        const dx = f32();
        const dy = f32();
        const blur = f32();
        items[i] = { kind, color, rule, dx, dy, blur, path: path() };
        break;
      }
      default: throw malformed(`unknown opcode ${op}`);
    }
  }

  let regions: HitRegion[] = [];
  if (version >= 2) {
    const n = count(MAX_COUNT, 21);
    regions = new Array<HitRegion>(n);
    for (let i = 0; i < n; i++) {
      const r = rect();
      const k = u8();
      let location: Location;
      switch (k) {
        case 0: {
          const sheet = str();
          location = { kind: "cells", sheet, range: str() };
          break;
        }
        case 1: location = { kind: "page", index: u32() }; break;
        case 2: location = { kind: "textSpan", paragraph: u32(), start: u32(), end: u32() }; break;
        case 3: {
          const index = u32();
          const has = u8();
          if (has > 1) throw malformed(`bad shape flag ${has}`);
          location = has ? { kind: "slide", index, shape: str() } : { kind: "slide", index };
          break;
        }
        default: throw malformed(`unknown location kind ${k}`);
      }
      regions[i] = { rect: r, location };
    }
  }
  if (at !== len) throw new AmbdError("malformed", `${len - at} trailing bytes`);
  const list: DisplayList = { version, width, height, fonts, images, items, regions };
  validate(list);
  return list;
}

/** `DisplayList::validate` for what the decoder cannot already guarantee (numbers are finite). */
function validate(list: DisplayList): void {
  const bad = (i: number, what: string) => new AmbdError("invalid", `item ${i}: ${what}`);
  if (list.width < 0 || list.height < 0) throw new AmbdError("invalid", "bad page size");
  const strokeOk = (s: Stroke) => s.width >= 0 && s.dash.every((d) => d >= 0);
  let depth = 0;
  list.items.forEach((item, i) => {
    switch (item.kind) {
      case "strokeRect":
        if (!strokeOk(item.stroke)) throw bad(i, "bad stroke rect");
        break;
      case "strokePath":
        if (!strokeOk(item.stroke)) throw bad(i, "bad stroked path");
        break;
      case "glyphs":
        if (item.font >= list.fonts.length) throw bad(i, "font id out of range");
        if (item.size < 0) throw bad(i, "bad glyph run");
        break;
      case "image":
        if (item.image >= list.images.length) throw bad(i, "image id out of range");
        break;
      case "pushOpacity":
        if (!(item.opacity >= 0 && item.opacity <= 1)) throw bad(i, "opacity outside 0..=1");
        break;
      case "shadow":
        if (item.blur < 0) throw bad(i, "bad shadow");
        break;
    }
    if (item.kind === "pushClipRect" || item.kind === "pushClipPath" || item.kind === "pushTransform" || item.kind === "pushOpacity") {
      if (++depth > MAX_DEPTH) throw bad(i, "states nested too deep");
    } else if (item.kind === "pop") {
      if (depth === 0) throw bad(i, "pop without a push");
      depth--;
    }
  });
  if (depth !== 0) throw new AmbdError("invalid", `${depth} push(es) never popped`);
  list.regions.forEach((r, i) => {
    if (r.rect.w < 0 || r.rect.h < 0) throw new AmbdError("invalid", `region ${i}: bad rect`);
  });
}

/**
 * The location of the topmost hit region holding the page point `(x, y)`, as Rust
 * `DisplayList::hit`: later regions lie on top; a region holds its left and top edges, not its
 * right and bottom ones; transforms do not apply (regions are in page points). Compared in
 * `f32` like Rust, so edge cases land on the same side.
 */
export function hitTest(list: Pick<DisplayList, "regions">, x: number, y: number): Location | null {
  const fx = Math.fround(x);
  const fy = Math.fround(y);
  for (let i = list.regions.length - 1; i >= 0; i--) {
    const r = list.regions[i].rect;
    if (fx >= r.x && fx < Math.fround(r.x + r.w) && fy >= r.y && fy < Math.fround(r.y + r.h)) return list.regions[i].location;
  }
  return null;
}

/**
 * The CSS `font` shorthand for drawing `font` at `size` points on a canvas, one CSS px per
 * point (Rust `display::css_font`): `[italic ]<weight> <size>px "<family>"`, size with at most 3
 * decimals.
 */
export function cssFont(font: FontRecord, size: number): string {
  const style = font.italic ? "italic " : "";
  const family = font.family.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  // Rust's `{:.3}` rounds the exact value, ties to even; `toFixed` rounds ties up. An f32 size
  // times 2000 is exact in f64, so an exact tie is detectable.
  const k = size * 1000;
  const fixed = Number.isInteger(size * 2000) && !Number.isInteger(k) ? (2 * Math.round(Math.floor(k) / 2 + 0.25)) / 1000 : size;
  const s = fixed.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return `${style}${font.weight} ${s}px "${family}"`;
}
