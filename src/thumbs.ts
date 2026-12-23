// Grid view thumbnails. Images, and on macOS videos (a frame one second in, by AVFoundation), show
// a small thumbnail that the backend makes and caches (thumbs.rs: 16 MB in memory, a rolling cache
// on disk sized in Settings, `nxr://localhost/~thumb/…`); elsewhere videos show that frame live,
// through the same link the preview uses. Only tiles near the viewport exist (the grid is virtualized), so:
// - every load goes through one queue (`want`) with a few in flight per account: tiles on screen
//   first, nearest the middle first; tiles scrolled away and prefetches out of range are dropped
//   before they're sent. Before this, every tile ever drawn was sent at once and the backend
//   worked through them in order: after a few big folders a visible tile waited ~100 s;
// - loaded pictures are kept (`kept`, a small LRU of elements) and moved into the new tiles when
//   the grid redraws, so scrolling never blanks a picture that was already showing;
// - the thumbnails of the screens ahead (in the direction you scroll, and one behind) are requested
//   early (`prefetch`), so they're cached when they come into view;
// - a thumbnail that arrives at once (cached) shows without the fade, so a folder you've seen
//   reads as instant;
// - resting the pointer on a folder in the grid fetches its first screen (`warmFirstScreen`), and
//   when nothing else loads the rest of the folder on screen is made (`idleWarm`): only on this
//   computer and servers that don't charge per request (self-hosted S3, WebDAV, Nextcloud, SFTP),
//   and never while the window is hidden (ADR-057).

import { invoke } from "./ipc";
import { mark } from "./perf";
import { decodedUrl, docUrl, isOfficeDoc, localSrc, needsDecoder, thumbKind } from "./files";
import { app, SAMPLE_ID } from "./state";
import { guessProvider } from "./providers";
import type { Pane } from "./pane";
import type { Item } from "./types";

/** Remote videos bigger than this keep their icon off macOS (a live frame would stream too much).
 *  Big pictures get the preview their camera stored in them (thumbs.rs, design F12). */
const REMOTE_IMAGE_MAX = 25 * 1024 * 1024;
/** Presigned links are cached per object for a while, so scrolling doesn't re-sign everything. */
const LINK_TTL = 50 * 60 * 1000;
const links = new Map<string, { url: string; at: number }>();
/** Loaded elements kept for reuse. Decoded pictures cost memory: ~256 KB per thumbnail, and a
 * video frame is full size, hence the small video count. */
const KEEP = { image: 120, video: 8 };
/** Kept pictures cover this many screens of tiles (a big window shows more), up to the cap. */
const KEEP_SCREENS = 3;
const KEEP_IMAGE_CAP = 240;
/** A thumbnail loaded faster than this came from a cache: no fade. */
const INSTANT_MS = 80;
/** Screens of thumbnails requested ahead in the scroll direction (one behind). */
const AHEAD_SCREENS = 2;
/** Each pane's last scroll position: which way it's going. */
const lastTop = new WeakMap<Pane, { top: number; down: boolean }>();
const kept = { image: new Map<string, HTMLElement>(), video: new Map<string, HTMLElement>() };
const prefetched = new Set<string>();
/** Loads in flight per account (the backend downloads 8 remote originals at once) and locally. */
const LANES = { remote: 8, local: 6, video: 3 };
const NXR = navigator.userAgent.includes("Windows") ? "http://nxr.localhost" : "nxr://localhost";
/** The backend makes video thumbnails on macOS only (AVFoundation). */
const VIDEO_THUMBS = navigator.userAgent.includes("Mac OS X");

async function srcFor(p: Pane, key: string): Promise<string> {
  if (!p.isRemote) return localSrc(key);
  const id = `${p.account}|${p.bucket}|${key}`;
  const hit = links.get(id);
  if (hit && Date.now() - hit.at < LINK_TTL) return hit.url;
  const url = await invoke<string>("presign", { ...p.where(), key, secs: 3600, inline: true });
  links.set(id, { url, at: Date.now() });
  if (links.size > 2000) links.delete(links.keys().next().value!);
  return url;
}

/** The backend thumbnail of an image or video; null when there's none to ask for. Size and modified
 * time are in the URL: an edited file gets a new thumbnail. Videos have no size limit: only the
 * frame's part of the file is read. */
function thumbUrl(p: Pane, e: Item, kind: "image" | "video"): string | null {
  if (kind === "video" && !VIDEO_THUMBS) return null;
  if (p.isRemote && !p.account) return null;
  if (isOfficeDoc(e.name) && !officeWanted(p, e)) return null;
  const [acct, container] = p.isRemote ? [p.account, p.bucket] : ["~local", "f"];
  const q = encodeURIComponent;
  return `${NXR}/~thumb/${q(acct)}/${q(container)}/${q(e.key)}?${e.size}-${e.modified ?? 0}`;
}

/** Full-size picture links already loaded, by account + bucket + key: a picture shown again (or slid
 *  in) starts sharp instead of from its thumbnail. Shared by the gallery and the preview. */
export const fullUrls = new Map<string, string>();
export const fullId = (p: Pane, e: Item) => `${p.account}|${p.bucket}|${e.key}|${e.size}|${e.modified ?? ""}`;

export async function fullUrl(p: Pane, e: Item) {
  const id = fullId(p, e);
  const known = fullUrls.get(id);
  if (known) return known;
  const url = p.isRemote
    ? await invoke<string>("presign", { ...p.where(), key: e.key, secs: 3600, inline: true })
    : `${localSrc(e.key)}?${e.size}-${e.modified ?? 0}`; // a picture saved over isn't shown from memory
  if (fullUrls.size > 200) fullUrls.delete(fullUrls.keys().next().value!);
  fullUrls.set(id, url);
  return url;
}

/** A picture's link whose pixels the page may read (nxr:// answers with CORS; a presigned link usually
 *  doesn't): editing and printing draw it on a canvas. Load it with `crossOrigin`. */
export function pixelsUrl(p: Pane, e: Item): Promise<string> {
  if (p.isRemote && p.account === SAMPLE_ID) return fullUrl(p, e);
  const [account, container] = p.isRemote ? [p.account, p.bucket] : ["~local", "f"];
  const f = { account, container, ...e };
  return Promise.resolve(needsDecoder(e.name) ? decodedUrl(f) : docUrl(f));
}

/** A video's big still (thumbs.rs POSTER, 1920 px) for the gallery's stage and the preview: the
 *  tile's 256 px one scaled up looked blurred (maintainer, 2026-12-12). macOS only, like video tiles. */
export function posterUrl(p: Pane, e: Item): string | null {
  const t = thumbKind(e.name) === "video" ? thumbUrl(p, e, "video") : null;
  return t && `${t}~big`;
}

/** Big stills already loaded: shown at once next time instead of the small one first. */
export const postersLoaded = new Set<string>();

/** Loads `url` as a picture; resolves with it once decoded (null if it fails). */
export function loadPicture(url: string): Promise<HTMLImageElement | null> {
  const img = new Image();
  img.alt = "";
  img.draggable = false;
  img.src = url;
  return img.decode().then(
    () => img,
    () => null,
  );
}

/** A picture's or video's thumbnail URL for covers elsewhere (the strip, the preview's slides), or null. */
export function coverUrl(p: Pane, e: Item): string | null {
  const k = thumbKind(e.name);
  return k === "image" || k === "video" ? thumbUrl(p, e, k) : null;
}

const idOf = (p: Pane, e: Item) =>
  `${p.isRemote ? p.account : "~local"}|${p.bucket}|${e.key}|${e.size}|${e.modified ?? ""}`;

function keep(kind: "image" | "video", id: string, el: HTMLElement) {
  const m = kept[kind];
  m.delete(id);
  m.set(id, el);
  while (m.size > KEEP[kind]) m.delete(m.keys().next().value!);
}

function media(kind: "image" | "video", url: string): HTMLImageElement | HTMLVideoElement {
  const el =
    kind === "image" || url.includes("/~thumb/")
      ? // Not draggable: WebKit would start its own native drag of the picture, and a drag-out
        // started on top of it crashed the app (two drag sessions at once).
        Object.assign(document.createElement("img"), { decoding: "async", alt: "", draggable: false, src: url })
      : Object.assign(document.createElement("video"), {
          muted: true,
          preload: "metadata",
          // The frame one second in (a media fragment): no download beyond what's needed.
          src: `${url}${url.includes("#") ? "" : "#t=1"}`,
        });
  el.className = "thumb";
  return el;
}

type Task = {
  lane: string;
  pane: Pane;
  /** View index of the tile, for ranking. */
  i: number;
  /** A prefetch: starts only after every tile on screen. */
  ahead: boolean;
  /** Still wanted? (its tile still drawn, or its prefetch still in range) */
  alive: () => boolean;
  /** Starts the load; calls `done` when it ended (loaded or failed). */
  run: (done: () => void) => void;
};
const want: Task[] = [];
const busy = new Map<string, number>();
let pending = false;

/** One pump per turn of the event loop, however many loads ended or were queued in it. */
function schedule() {
  if (pending) return;
  pending = true;
  setTimeout(pump);
}

function enqueue(t: Task) {
  want.push(t);
  schedule();
}

/** Drops the loads no longer wanted and starts the best waiting ones while their lanes have room:
 * tiles on screen nearest the middle first, then the rest of the drawn tiles, then prefetches. No
 * layout is read here (`Pane.onScreen` is arithmetic), so a pump costs microseconds. */
function pump() {
  pending = false;
  let w = 0;
  for (const t of want) if (t.alive()) want[w++] = t;
  want.length = w;
  if (!w) {
    if (![...busy.values()].some((n) => n > 0)) armIdle();
    return;
  }
  const screens = new Map<Pane, ReturnType<Pane["onScreen"]>>();
  const rank = (t: Task) => {
    let v = screens.get(t.pane);
    if (!v) screens.set(t.pane, (v = t.pane.onScreen()));
    const d = Math.abs(t.i - v.mid);
    return t.ahead ? 2e6 + d : t.i >= v.first && t.i <= v.last ? d : 1e6 + d;
  };
  const ranked = want.map((t) => ({ t, r: rank(t) })).sort((a, b) => a.r - b.r);
  const started = new Set<Task>();
  for (const { t } of ranked) {
    const room = t.lane === "local" ? LANES.local : t.lane.startsWith("v:") ? LANES.video : LANES.remote;
    const n = busy.get(t.lane) ?? 0;
    if (n >= room) continue;
    busy.set(t.lane, n + 1);
    started.add(t);
    let ended = false;
    t.run(() => {
      if (ended) return;
      ended = true;
      busy.set(t.lane, (busy.get(t.lane) ?? 1) - 1);
      schedule();
    });
  }
  if (started.size) {
    w = 0;
    for (const t of want) if (!started.has(t)) want[w++] = t;
    want.length = w;
  }
}

/** Videos get their own lane: a frame takes ~1 s to grab and mustn't hold up the pictures. */
const laneOf = (p: Pane, kind: "image" | "video" = "image") =>
  kind === "video" ? `v:${p.isRemote ? p.account : "~local"}` : p.isRemote ? `r:${p.account}` : "local";

/** Office thumbnails follow their own switches (design O1): this computer's up to 100 MB; a
 *  remote's only when turned on, up to the chosen size, since each one downloads the whole file. */
function officeWanted(p: Pane, e: Item): boolean {
  const o = app.settings.general.office_thumbs;
  if (!o) return false;
  return p.isRemote ? o.remote && e.size <= o.remote_max_mb * 2 ** 20 : o.local && e.size <= 100 * 2 ** 20;
}

/** Remote Office files are made only for tiles on screen: never prefetched or warmed. */
const onScreenOnly = (p: Pane, e: Item) => p.isRemote && isOfficeDoc(e.name);

/** Fills the drawn tiles' thumbnails (called after every grid draw). */
export function fillThumbs(p: Pane) {
  gridPanes.add(p);
  for (const el of p.list.querySelectorAll<HTMLElement>(".cell[data-thumb]")) {
    const e = p.view[+el.dataset.i!];
    const tile = el.querySelector<HTMLElement>(".tile");
    if (!e || !tile) continue;
    const kind = el.dataset.thumb as "image" | "video";
    const id = idOf(p, e);
    // Video thumbnails made by the backend are small pictures: kept with the images.
    const slot = kind === "image" || VIDEO_THUMBS ? "image" : "video";
    const old = kept[slot].get(id);
    if (old) {
      // Already loaded: move it in, no fade (the picture was on screen a moment ago).
      keep(slot, id, old);
      tile.classList.add("has-thumb", "instant");
      tile.append(old);
      continue;
    }
    const alive = () =>
      el.isConnected && p.view[+el.dataset.i!]?.key === e.key && !tile.classList.contains("has-thumb");
    const queued = performance.now();
    const i = +el.dataset.i!;
    const show = (url: string) =>
      enqueue({
        lane: laneOf(p, kind),
        pane: p,
        i,
        ahead: false,
        alive,
        run: (done) => {
          if (!alive()) return done();
          const m = media(kind, url);
          const asked = performance.now();
          // Keep the icon if the file can't be shown (unsupported format, link refused…).
          m.addEventListener("error", () => (m.remove(), done()), { once: true });
          m.addEventListener(
            m instanceof HTMLImageElement ? "load" : "loadeddata",
            () => {
              done();
              const ms = performance.now() - asked;
              mark("thumb_ui", {
                ms,
                wait: asked - queued,
                media: kind,
                thumb: url.includes("/~thumb/"),
                account: p.isRemote ? p.account : "~local",
              });
              if (ms < INSTANT_MS) tile.classList.add("instant");
              tile.classList.add("has-thumb");
              keep(slot, id, m);
            },
            { once: true },
          );
          tile.append(m);
        },
      });
    const original = () =>
      srcFor(p, e.key).then(
        (url) => show(url),
        () => {},
      );
    // Only the backend's thumbnail: one it can't make keeps its icon. Loading the original instead
    // (a 12 MP HEIC decoded by the page for a 120 px tile) froze scrolling for seconds, and 23 live
    // video tiles made ~10,000 server reads. Off macOS, videos show their frame through the
    // preview's link.
    const thumb = thumbUrl(p, e, kind);
    if (thumb) show(thumb);
    else if (kind === "video" && !VIDEO_THUMBS && (!p.isRemote || e.size <= REMOTE_IMAGE_MAX) && alive())
      void original();
  }
  prefetch(p);
}

/** Each pane's prefetch range (view indexes): prefetches outside it are dropped from the queue. */
const band = new WeakMap<Pane, [number, number]>();

/** Queues the thumbnails of the screens around the drawn tiles, after every visible one: two
 * screens ahead in the direction of scrolling, one behind. */
function prefetch(p: Pane) {
  const cells = p.list.querySelectorAll<HTMLElement>(".cell");
  if (!cells.length) return;
  const n = cells.length;
  KEEP.image = Math.min(KEEP_IMAGE_CAP, Math.max(120, n * KEEP_SCREENS));
  const top = p.list.scrollTop;
  const prev = lastTop.get(p);
  const down = prev ? (top === prev.top ? prev.down : top > prev.top) : true;
  lastTop.set(p, { top, down });
  const first = +cells[0].dataset.i!;
  const last = +cells[n - 1].dataset.i!;
  const [before, after] = down ? [n, n * AHEAD_SCREENS] : [n * AHEAD_SCREENS, n];
  const lo = first - before;
  const hi = last + after;
  band.set(p, [lo, hi]);
  const view = p.view;
  for (let i = Math.max(0, lo); i <= hi && i < view.length; i++) {
    if (i >= first && i <= last) continue;
    const e = view[i];
    const kind = e.dir ? null : thumbKind(e.name);
    if ((kind !== "image" && kind !== "video") || onScreenOnly(p, e)) continue;
    const url = thumbUrl(p, e, kind);
    if (!url || prefetched.has(url)) continue;
    prefetched.add(url);
    if (prefetched.size > 3000) prefetched.delete(prefetched.values().next().value!);
    enqueue({
      lane: laneOf(p, kind),
      pane: p,
      i,
      ahead: true,
      alive: () => {
        const b = band.get(p);
        const ok = p.view === view && !!b && i >= b[0] && i <= b[1];
        if (!ok) prefetched.delete(url); // dropped: may be asked again later
        return ok;
      },
      run: (done) => {
        const img = Object.assign(new Image(), { decoding: "async", src: url });
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", () => (prefetched.delete(url), done()), { once: true });
      },
    });
  }
}

/** A view index past every real one: warm loads rank after all tiles and prefetches. */
const LAST = 1e9;
/** Warm loads (hover, idle) are dropped after this long. */
const WARM_TTL = 20_000;
/** Nothing loading for this long counts as idle. */
const IDLE_MS = 1500;
/** Tiles warmed per idle round (the next round starts when they're done), and per folder. */
const IDLE_BATCH = 120;
const IDLE_FOLDER_MAX = 2000;
const gridPanes = new Set<Pane>();
let idleTimer = 0;

/** Queues thumbnails of `items` (in that order) behind everything else, while `alive()`. */
function warm(p: Pane, items: Item[], alive: () => boolean, limit: number): number {
  let n = 0;
  for (const e of items) {
    if (n >= limit) break;
    const kind = e.dir ? null : thumbKind(e.name);
    if ((kind !== "image" && kind !== "video") || onScreenOnly(p, e)) continue;
    const url = thumbUrl(p, e, kind);
    if (!url || prefetched.has(url)) continue;
    prefetched.add(url);
    if (prefetched.size > 3000) prefetched.delete(prefetched.values().next().value!);
    n++;
    enqueue({
      lane: laneOf(p, kind),
      pane: p,
      i: LAST,
      ahead: true,
      alive: () => {
        const ok = alive();
        if (!ok) prefetched.delete(url);
        return ok;
      },
      run: (done) => {
        const img = Object.assign(new Image(), { decoding: "async", src: url });
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", () => (prefetched.delete(url), done()), { once: true });
      },
    });
  }
  return n;
}

/** The pointer rests on a folder in the grid: its first screen's thumbnails, so it opens filled. */
export function warmFirstScreen(p: Pane, items: Item[]) {
  const { first, last } = p.onScreen();
  const until = Date.now() + WARM_TTL;
  const at = `${p.account}|${p.bucket}`;
  const files = p.order(items.filter((e) => !e.dir));
  warm(p, files, () => Date.now() < until && `${p.account}|${p.bucket}` === at, last - first + 1);
}

/** Whether warming may load thumbnails nobody asked for yet: no per-request charges. */
function cheap(p: Pane): boolean {
  if (!p.isRemote) return true;
  const prof = p.profile();
  if (!prof) return false;
  const id = guessProvider(prof);
  return id === "custom" || id === "webdav" || id === "nextcloud" || id === "sftp";
}

function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(idleWarm, IDLE_MS);
}

/** Idle: the thumbnails of the rest of the folder on screen, outward from the screen. */
function idleWarm() {
  if (document.visibilityState !== "visible" || want.length) return;
  for (const p of gridPanes) {
    if (!p.isGrid || !p.list.isConnected || !cheap(p)) continue;
    const view = p.view;
    const { mid } = p.onScreen();
    const order = view
      .slice(0, IDLE_FOLDER_MAX)
      .map((e, i) => ({ e, d: Math.abs(i - mid) }))
      .sort((a, b) => a.d - b.d)
      .map((x) => x.e);
    const alive = () => p.view === view && p.isGrid && document.visibilityState === "visible";
    if (warm(p, order, alive, IDLE_BATCH)) return;
  }
}
