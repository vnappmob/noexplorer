// The arithmetic of the picture editor (design O20, O21), no DOM: where a crop may lie in a turned and
// straightened picture, and what the sliders do to a pixel. The preview and the saved picture both go
// through `tone`, so what's on screen is what's saved.

export type Rect = { x: number; y: number; w: number; h: number };
export type Tones = {
  brightness: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  warmth: number;
  tint: number;
};
export type Look = "Original" | "Vivid" | "Warm" | "Cool" | "Mono" | "Fade";

/** Everything that's been done to the picture. Undo keeps these; the picture itself never changes. */
export type Edit = Tones & {
  look: Look;
  /** Quarter turns to the right, after the mirror. */
  turn: number;
  flip: boolean;
  /** Straightened by this many degrees, to the right. */
  angle: number;
  /** The part kept, in pixels of the turned picture; null = all of it. */
  crop: Rect | null;
  ratio: string;
  /** Width when saved; null = as many pixels as are left. */
  width: number | null;
};

export const TONES: (keyof Tones)[] = [
  "brightness",
  "contrast",
  "highlights",
  "shadows",
  "saturation",
  "warmth",
  "tint",
];
export const NO_TONES: Tones = {
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  warmth: 0,
  tint: 0,
};
export const UNTOUCHED: Edit = {
  ...NO_TONES,
  look: "Original",
  turn: 0,
  flip: false,
  angle: 0,
  crop: null,
  ratio: "Free",
  width: null,
};

/* ---------- geometry ---------- */

/** The picture's size once turned. */
export const turned = (e: Pick<Edit, "turn">, w: number, h: number): [number, number] => (e.turn % 2 ? [h, w] : [w, h]);

/** All four corners of `r` are on the picture, straightened by `angle` in its W × H frame. */
export function inside(r: Rect, W: number, H: number, angle: number) {
  const a = (-angle * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const e = 1e-6 * (W + H);
  for (const x of [r.x, r.x + r.w])
    for (const y of [r.y, r.y + r.h]) {
      const [dx, dy] = [x - W / 2, y - H / 2];
      if (Math.abs(dx * c - dy * s) > W / 2 + e || Math.abs(dx * s + dy * c) > H / 2 + e) return false;
    }
  return true;
}

const lerp = (a: Rect, b: Rect, t: number): Rect => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  w: a.w + (b.w - a.w) * t,
  h: a.h + (b.h - a.h) * t,
});

/** As far from `from` (allowed) towards `to` as is allowed. Allowed rectangles have no holes between
 *  them, so halving finds the edge. */
export function towards(from: Rect, to: Rect, ok: (r: Rect) => boolean): Rect {
  if (ok(to)) return to;
  let [a, b] = [0, 1];
  for (let i = 0; i < 24; i++) {
    const m = (a + b) / 2;
    if (ok(lerp(from, to, m))) a = m;
    else b = m;
  }
  return lerp(from, to, a);
}

/** `r` made to fit the straightened picture: smaller around its own middle, moved in only if it must. */
export function fitted(r: Rect, W: number, H: number, angle: number): Rect {
  const ok = (x: Rect) => inside(x, W, H, angle);
  if (ok(r)) return r;
  const dot = (x: number, y: number): Rect => ({ x, y, w: 0, h: 0 });
  const [mx, my] = [r.x + r.w / 2, r.y + r.h / 2];
  // At least a third of it stays: past that it moves towards the middle instead.
  const own = dot(mx, my);
  const got = ok(own) ? towards(own, r, ok) : own;
  if (got.w >= r.w / 3) return got;
  const k = 1 / 3;
  const third = { x: mx - (r.w * k) / 2, y: my - (r.h * k) / 2, w: r.w * k, h: r.h * k };
  const mid = { ...third, x: W / 2 - third.w / 2, y: H / 2 - third.h / 2 };
  return ok(mid) ? towards(mid, third, ok) : towards(dot(W / 2, H / 2), mid, ok);
}

/** The part of the picture that's kept, allowed by its straightening. */
export function kept(e: Edit, w: number, h: number): Rect {
  const [W, H] = turned(e, w, h);
  return fitted(e.crop ?? { x: 0, y: 0, w: W, h: H }, W, H, e.angle);
}

/** The size it's saved at: whole pixels, never more than there are. */
export function outSize(e: Edit, w: number, h: number): [number, number] {
  const r = kept(e, w, h);
  const W = Math.max(1, Math.round(r.w));
  const out = Math.max(1, Math.min(W, e.width ?? W));
  return [out, Math.max(1, Math.round((r.h * out) / r.w))];
}

/** The biggest rectangle of a shape (width / height) around the middle of `at`, on the picture. */
export function shaped(ratio: number, at: Rect, W: number, H: number, angle: number): Rect {
  const w = Math.min(W, H * ratio);
  const h = w / ratio;
  const x = Math.max(0, Math.min(W - w, at.x + at.w / 2 - w / 2));
  const y = Math.max(0, Math.min(H - h, at.y + at.h / 2 - h / 2));
  return fitted({ x, y, w, h }, W, H, angle);
}

/** A quarter turn (to the right, or `left`), the crop going along. */
export function quarter(e: Edit, w: number, h: number, left: boolean): Edit {
  const [W, H] = turned(e, w, h);
  const c = e.crop;
  const crop =
    c && (left ? { x: c.y, y: W - c.x - c.w, w: c.h, h: c.w } : { x: H - c.y - c.h, y: c.x, w: c.h, h: c.w });
  const width = e.width === null ? null : outSize(e, w, h)[1];
  return { ...e, turn: (e.turn + (left ? 3 : 1)) % 4, crop, width };
}

/** Mirrored left to right as it's seen. */
export function mirrored(e: Edit, w: number, h: number): Edit {
  const [W] = turned(e, w, h);
  const c = e.crop;
  return { ...e, turn: (4 - e.turn) % 4, flip: !e.flip, angle: -e.angle || 0, crop: c && { ...c, x: W - c.x - c.w } };
}

/** A canvas matrix that draws the picture (its middle at 0,0) with `r` filling `out` px across. */
export function matrix(
  e: Edit,
  w: number,
  h: number,
  r: Rect,
  out: number,
): [number, number, number, number, number, number] {
  const [W, H] = turned(e, w, h);
  const k = out / r.w;
  const a = ((e.angle + e.turn * 90) * Math.PI) / 180;
  const [c, s] = [Math.cos(a) * k, Math.sin(a) * k];
  const f = e.flip ? -1 : 1;
  return [c * f, s * f, -s, c, (W / 2 - r.x) * k, (H / 2 - r.y) * k];
}

/* ---------- color ---------- */

/** What a look adds to the sliders; `fade` lifts the blacks. */
const LOOKS: Record<Look, Partial<Tones> & { fade?: number }> = {
  Original: {},
  Vivid: { saturation: 38, contrast: 18 },
  Warm: { warmth: 45, saturation: 8 },
  Cool: { warmth: -45, saturation: -5 },
  Mono: { saturation: -100, contrast: 12 },
  Fade: { saturation: -18, contrast: -12, fade: 0.55 },
};
export const LOOK_NAMES = Object.keys(LOOKS) as Look[];

export const untoned = (e: Edit) => e.look === "Original" && TONES.every((t) => !e[t]);

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Changes `px` (RGBA bytes) in place. */
export function toner(e: Tones & { look: Look }): (px: Uint8ClampedArray) => void {
  const l = LOOKS[e.look];
  const v = (t: keyof Tones) => Math.max(-1.4, Math.min(1.4, (e[t] + (l[t] ?? 0)) / 100));
  const [b, c, hi, sh] = [v("brightness"), v("contrast"), v("highlights"), v("shadows")];
  const sat = Math.max(0, 1 + v("saturation"));
  const [warm, tint, fade] = [v("warmth"), v("tint"), l.fade ?? 0];
  const gamma = 2 ** (-b * 0.9);
  const curve = (x: number) => {
    x = clamp(x) ** gamma;
    x += 0.9 * Math.max(-1, Math.min(1, hi)) * x * x * (1 - x);
    x += 0.9 * Math.max(-1, Math.min(1, sh)) * x * (1 - x) * (1 - x);
    // More contrast: an S through the middle; less: towards the middle.
    if (c > 0) x += c * 1.1 * x * (1 - x) * (2 * x - 1) * 1.6;
    else x += -c * 0.5 * (0.5 - x);
    return clamp(x * (1 - 0.16 * fade) + 0.12 * fade);
  };
  const table = (gain: number) => Float32Array.from({ length: 256 }, (_, i) => curve((i / 255) * gain) * 255);
  const R = table(1 + 0.2 * warm + 0.06 * tint);
  const G = table(1 + 0.02 * warm - 0.12 * tint);
  const B = table(1 - 0.24 * warm + 0.06 * tint);
  return (px) => {
    for (let i = 0; i < px.length; i += 4) {
      const r = R[px[i]];
      const g = G[px[i + 1]];
      const bl = B[px[i + 2]];
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      // The array rounds and keeps to 0–255.
      px[i] = y + (r - y) * sat;
      px[i + 1] = y + (g - y) * sat;
      px[i + 2] = y + (bl - y) * sat;
    }
  };
}

/** Sliders for a picture that's too dark, too light or flat, from its own pixels. */
export function auto(px: Uint8ClampedArray): Tones {
  const n = new Uint32Array(256);
  let sum = 0;
  let all = 0;
  let color = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const y = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    n[Math.round(y)]++;
    sum += y;
    color += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
    all++;
  }
  if (!all) return NO_TONES;
  const at = (part: number) => {
    let seen = 0;
    for (let i = 0; i < 256; i++) if ((seen += n[i]) >= all * part) return i / 255;
    return 1;
  };
  const mean = Math.max(0.02, Math.min(0.98, sum / all / 255));
  const span = at(0.99) - at(0.01);
  const to = (v: number, max: number) => Math.round(Math.max(-max, Math.min(max, v)));
  // Half the way to an even middle: the picture's own mood stays. `|| 0`: never −0.
  const lift = (-Math.log2(Math.log(0.47) / Math.log(mean)) / 0.9) * 50;
  return {
    ...NO_TONES,
    brightness: to(lift, 45) || 0,
    contrast: to(Math.max(0, 0.92 - span) * 110, 45) || 0,
    highlights: at(0.95) > 0.97 ? -20 : 0,
    shadows: at(0.1) < 0.05 && mean < 0.4 ? 20 : 0,
    // A gray picture is meant to be gray.
    saturation: color / all > 8 && color / all < 90 ? 10 : 0,
  };
}
