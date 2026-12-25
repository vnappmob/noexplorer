// How big a video comes out when it's made smaller (design X14, ADR-094), no DOM: the bit rate each picture
// size gets, what the copy then weighs, and which size fits in so many MB. video.rs only follows it.

import { ext } from "./files";
import type { Item, MediaInfo } from "./types";
import { IS_MAC } from "./util";

/** Videos the encoder reads. Windows and Linux come later. */
export const canShrink = (e: Item) =>
  IS_MAC && !e.dir && !e.ghost && ["mp4", "m4v", "mov", "3gp"].includes(ext(e.name));

export type Facts = {
  name: string;
  size: number;
  w: number;
  h: number;
  duration: number;
  fps: number;
  codec: string;
  hdr: boolean;
  place: boolean;
  sound: boolean;
};

export function factsOf(name: string, size: number, m: MediaInfo | null): Facts | null {
  if (!m?.width || !m.height || !m.duration || !size) return null;
  return {
    name,
    size,
    w: m.width,
    h: m.height,
    duration: m.duration,
    fps: m.fps || 30,
    codec: m.codec ?? "",
    hdr: m.hdr,
    place: m.lat !== null,
    sound: !!m.audio,
  };
}

/** What video.rs is asked for (`video::Smaller`), and what it should weigh. */
export type Plan = {
  short: number;
  rate: number;
  sound: number;
  tag: string;
  limit: number | null;
  bytes: number;
};

/** Megapixels → Mbit/s for H.264 at 30 frames a second that looks as good as most people ask for. */
const RATES = [
  [0.1, 0.45],
  [0.23, 0.9],
  [0.41, 1.7],
  [0.92, 3.6],
  [2.07, 8],
  [3.69, 13],
  [8.29, 20],
  [33.2, 55],
];
function table(mp: number) {
  const i = Math.max(
    1,
    RATES.findIndex(([m]) => m >= mp),
  );
  const [[a, ra], [b, rb]] = mp > RATES.at(-1)![0] ? RATES.slice(-2) : [RATES[i - 1], RATES[i]];
  return ra * (rb / ra) ** (Math.log(mp / a) / Math.log(b / a)) * 1e6;
}
/** HEVC needs about this much of H.264's bits. */
const HEVC = 0.62;
const SOUND = 160_000;
/** The copy has to save at least a tenth, or it isn't worth the loss. */
const WORTH = 0.9;

export const shortOf = (f: Facts) => Math.min(f.w, f.h);
export const sizeName = (short: number) => (short >= 2100 && short <= 2200 ? "4K" : `${short}p`);

/** Bits a second for the picture at this short side: never more than the original's own are worth. */
function rateFor(f: Facts, short: number, hevc: boolean) {
  const k = Math.min(1, short / shortOf(f));
  const mp = (f.w * f.h * k * k) / 1e6;
  const good = table(mp) * Math.min(2, Math.max(0.8, (f.fps / 30) ** 0.6)) * (hevc ? HEVC : 1);
  const own = Math.max(1, (f.size * 8) / f.duration - (f.sound ? SOUND : 0));
  const wasSmall = /HEVC|AV1|VP9/.test(f.codec);
  const change = wasSmall === hevc ? 1 : hevc ? HEVC : 1 / HEVC;
  return Math.min(good, own * change * k ** 1.4);
}
const weigh = (f: Facts, rate: number, sound = SOUND) => ((rate + (f.sound ? sound : 0)) * f.duration) / 8;

/** `short` 0 keeps the picture's size, as does one bigger than it. Null: nothing to gain. */
export function plan(f: Facts, short: number, hevc: boolean): Plan | null {
  const own = shortOf(f);
  const to = short && short < own ? short : own;
  const rate = Math.round(rateFor(f, to, hevc));
  const bytes = weigh(f, rate);
  if (bytes > f.size * WORTH) return null;
  return { short: to === own ? 0 : to, rate, sound: 256_000, tag: sizeName(to), limit: null, bytes };
}

/** The biggest picture that still looks fair in `mb` megabytes; null when even a small one doesn't. */
export function fitIn(f: Facts, mb: number, hevc: boolean): Plan | null {
  const limit = Math.round(mb * 1e6);
  if (!(limit > 0) || limit >= f.size) return null;
  const sound = 128_000;
  const room = (limit * 8 * 0.95) / f.duration - (f.sound ? sound : 0);
  const own = shortOf(f);
  for (const short of [own, 1080, 720, 480, 360, 240]) {
    if (short > own) continue;
    const good = rateFor(f, short, hevc);
    if (room < good * (short === 240 ? 0.4 : 0.6)) continue;
    const rate = Math.round(Math.min(room, good));
    return { short: short === own ? 0 : short, rate, sound, tag: sizeName(short), limit, bytes: weigh(f, rate, sound) };
  }
  return null;
}

/** The sizes offered: two under the picture's own, then its own. */
export function sizesFor(f: Facts): number[] {
  const under = [1080, 720, 480, 360].filter((s) => s < shortOf(f) * 0.95);
  return [...under.slice(0, 2), 0];
}
