// Ways to look at a folder (design ref K12): the List · Grid · Gallery switch in each pane's line, its
// right-click menu (the view and the grid's tile size), tile size from ⌘+ ⌘− and a trackpad pinch, and the
// gallery's stage: the chosen file big with its details above the folder's tiles, a strip that scrolls
// sideways (pane.ts draws it), pictures and videos only. The stage has two grips (the details column's
// width, the strip's size, both per side); the details column shows when a side is expanded and hides when
// the panes are side by side, each changeable (click the line on the picture, × in the column, I, the view menu). Folders:
// gallerynav.ts (K14). The big picture slides (K13): it sits on a track with the ones beside it; a
// swipe or a mouse drag moves the track with the fingers, letting go past a third (or flicking) carries
// it on to the next one on a spring, otherwise back; ← → and clicks on the strip move it the same way.
// Over the strip a swipe only scrolls, and in the gallery no swipe changes folders. QA for the gestures:
// scripts/qa-gallery-swipe.js.

import { invoke } from "./ipc";
import { openPreview } from "./preview";
import { fileIconHtml, kindOf, localMedia, localSrc } from "./files";
import { icon } from "./icons";
import { openMenu, type MenuItem } from "./popover";
import { emptyStage, lookAt, navKey, needLook, renderTile } from "./gallerynav";
import { STRIP, TILE_NAMES, type Pane, type ViewMode } from "./pane";
import type { Item } from "./types";
import { mediaInfo, mediaRows } from "./media";
import { esc, fail, fmtDate, fmtSize, keys, plural, store } from "./util";
import { app } from "./state";
import { bindSwipe } from "./swipe";
import { bindDrag, Track } from "./track";
import { coverUrl, fullId, fullUrl, fullUrls, loadPicture, posterUrl, postersLoaded } from "./thumbs";

export const VIEW_KEYS: Record<ViewMode, string> = { list: "⌥⌘1", grid: "⌥⌘2", gallery: "⌥⌘3" };

/** The switch's buttons, its right-click menu and pinch-to-resize on the tiles. */
export function bindViews(p: Pane) {
  for (const m of ["list", "grid", "gallery"] as const) {
    const b = p.q(`.view-${m}`);
    b.onclick = () => p.setMode(m);
    const name = m[0].toUpperCase() + m.slice(1);
    b.title = keys(`${name} view (${VIEW_KEYS[m]}) · right-click: tile size`);
  }
  const seg = p.q(".vseg");
  seg.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    openViewMenu(p, seg);
  });
  bindPinch(p);
  bindStrip(p);
  p.applyMode();
}

/** The strip scrolls sideways: a mouse wheel's up/down moves it too. */
function bindStrip(p: Pane) {
  p.list.addEventListener(
    "wheel",
    (ev) => {
      if (!p.isGallery || ev.ctrlKey || Math.abs(ev.deltaX) >= Math.abs(ev.deltaY)) return;
      ev.preventDefault();
      p.list.scrollLeft += ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
    },
    { passive: false },
  );
}

/* ---------- details: shown expanded, hidden side by side ---------- */

/** Kept per side and per layout: expanded ("x") or side by side ("s"). */
const detailsKey = (p: Pane) => `${p.kind}.details.${p.el.classList.contains("expanded") ? "x" : "s"}`;

export function detailsOn(p: Pane) {
  const v = store.get(detailsKey(p));
  return v === null || v === "" ? p.el.classList.contains("expanded") : v === "1";
}

/** The pane's class follows the setting (also after a side is expanded, tabs.ts). No button in the
 *  pane's line: one that came and went with the gallery made the view switch jump (maintainer,
 *  2026-12-15). The details open from the line on the picture and close with their own ×. */
export function applyDetails(p: Pane) {
  p.el.classList.toggle("no-details", p.isGallery && !detailsOn(p));
  if (p.isGallery) onSelection(p);
}

export function toggleDetails(p: Pane) {
  if (!p.isGallery) return;
  store.set(detailsKey(p), detailsOn(p) ? "0" : "1");
  applyDetails(p);
}

export { navKey };

/* ---------- the stage's grips ---------- */

/** The info column's width in px: its range and the key it's kept under (per side). */
const INFO = { min: 150, max: 360 };
const infoKey = (p: Pane) => `${p.kind}.galleryInfo`;

const grips = new WeakMap<Pane, HTMLElement[]>();

/** Sets the info column's width (`undefined`: back to the default). */
function setInfo(p: Pane, w: number | undefined) {
  if (w === undefined) return p.el.style.removeProperty("--info-w");
  p.el.style.setProperty("--info-w", `${Math.round(Math.max(INFO.min, Math.min(INFO.max, w)))}px`);
}

/** Once per pane, when its stage is first shown: the grips and the saved width. */
function setupStage(p: Pane) {
  if (grips.has(p)) return;
  const saved = Number(store.get(infoKey(p)));
  if (saved) setInfo(p, saved);
  const make = (cls: string, title: string) => {
    const g = document.createElement("div");
    g.className = `stage-grip ${cls}`;
    g.title = title;
    g.innerHTML = "<i></i>";
    return g;
  };
  // A sideways swipe over the picture: it follows the fingers to the previous / next one (as in the
  // preview, the files setting).
  bindSwipe(p.stage!, {
    on: () => app.settings.general.swipe_media && p.isGallery && !p.galleryFolders && !!p.view.length,
    can: (d) => at(p) + d >= 0 && at(p) + d < p.view.length,
    go: (d) => p.selectIndex(at(p) + d),
    follow: {
      width: () => mediaOf(p)?.clientWidth || p.stage!.clientWidth,
      move: (x) => trackOf(p).follow(x),
      release: () => tracks.get(p)?.t.letGo(0),
      commit: (d, v) => tracks.get(p)?.t.letGo(d, v),
    },
  });
  bindDrag(
    p.stage!,
    () => (p.isGallery && !p.galleryFolders && p.view.length ? trackOf(p) : null),
    (t) => !!t.closest(".stage-media"),
  );
  p.stage!.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.closest("[data-list]")) p.setMode("list");
    const play = t.closest<HTMLElement>(".stage-play");
    if (play) playHere(p, play.closest<HTMLElement>(".stage-pic"));
  });
  const gx = make("gx", "Drag to resize the details · double-click to reset");
  const gy = make("gy", "Drag to resize the strip · double-click to reset");
  grips.set(p, [gx, gy]);
  drag(
    gx,
    "cols-resize",
    () => {
      const w0 = p.stage!.querySelector<HTMLElement>(".stage-info")?.getBoundingClientRect().width ?? 190;
      return (dx) => setInfo(p, w0 - dx);
    },
    () => {
      const w = parseFloat(p.el.style.getPropertyValue("--info-w"));
      if (w) store.set(infoKey(p), String(w));
    },
  );
  gx.addEventListener("dblclick", () => (setInfo(p, undefined), store.set(infoKey(p), "")));
  drag(
    gy,
    "rows-resize",
    () => {
      const h0 = p.stripPx;
      return (_, dy) => p.setStrip(h0 - dy, false);
    },
    () => p.setStrip(p.stripPx),
  );
  gy.addEventListener("dblclick", () => p.setStrip(STRIP.def));
}

/** A grip's drag: `start` returns what to do with the pointer's travel; `end` keeps the result. */
function drag(g: HTMLElement, cls: string, start: () => (dx: number, dy: number) => void, end: () => void) {
  g.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const to = start();
    document.body.classList.add("resizing-stage", cls);
    const move = (e: MouseEvent) => to(e.clientX - x0, e.clientY - y0);
    const up = () => {
      document.body.classList.remove("resizing-stage", cls);
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      end();
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
}

/** View · Tile size, under the switch. */
export function openViewMenu(p: Pane, anchor: HTMLElement) {
  const row = (m: ViewMode, label: string, ic: string): MenuItem => ({
    label,
    icon: ic,
    badge: VIEW_KEYS[m],
    checked: p.mode === m,
    run: () => p.setMode(m),
  });
  openMenu(
    anchor,
    [
      { header: "View" },
      row("list", "List", "list"),
      row("grid", "Grid", "grid"),
      row("gallery", "Gallery", "gallery"),
      ...(p.isGallery
        ? [
            { sep: true } as MenuItem,
            { label: "Show details", icon: "info", badge: "I", checked: detailsOn(p), run: () => toggleDetails(p) },
          ]
        : []),
      { sep: true },
      {
        slider: {
          label: "Tile size",
          value: p.tile,
          max: 3,
          names: TILE_NAMES,
          ends: ["tileS", "tileL"],
          hint: "⌘+ ⌘− · pinch",
          set: (v) => p.setTile(v),
        },
      },
    ],
    { width: 230 },
  );
}

/** ⌘+ / ⌘−: one tile size up or down (grid only). */
export function stepTile(p: Pane, d: number) {
  if (p.mode === "grid") p.setTile(p.tile + d);
}

/** A pinch over the grid changes the tile size, one step per clear pinch. WebKit (macOS, Linux) sends
 *  gesture events; Chromium-style engines (Windows) send ⌃-wheel events. */
function bindPinch(p: Pane) {
  let acc = 0;
  let base = 1;
  p.list.addEventListener(
    "wheel",
    (ev) => {
      if (!ev.ctrlKey || p.mode !== "grid") return;
      ev.preventDefault();
      acc -= ev.deltaY;
      if (Math.abs(acc) >= 40) {
        stepTile(p, Math.sign(acc));
        acc = 0;
      }
    },
    { passive: false },
  );
  const scale = (ev: Event) => (ev as Event & { scale: number }).scale;
  p.list.addEventListener("gesturestart", (ev) => {
    if (p.mode !== "grid") return;
    ev.preventDefault();
    base = 1;
  });
  p.list.addEventListener("gesturechange", (ev) => {
    if (p.mode !== "grid") return;
    ev.preventDefault();
    const s = scale(ev) / base;
    if (s > 1.3 || s < 1 / 1.3) {
      stepTile(p, s > 1 ? 1 : -1);
      base = scale(ev);
    }
  });
}

/* ---------- gallery stage ---------- */

const timers = new WeakMap<Pane, number>();

/** The selection or the listing changed: show the chosen file (a short wait while arrows repeat). */
export function onSelection(p: Pane) {
  if (!p.isGallery || !p.stage) return;
  setupStage(p);
  p.el.classList.toggle("no-details", !detailsOn(p));
  renderTile(p);
  clearTimeout(timers.get(p));
  // The picture moves at once (← →, a click on the strip); the words follow after a short wait.
  if (mediaOf(p) && !p.galleryFolders) (trackOf(p).sync(), pauseOthers(p));
  timers.set(
    p,
    window.setTimeout(() => void draw(p), p.isRemote ? 120 : 40),
  );
}

/** Where the stage is: the chosen file's index, or the first file's before anything is chosen (a
 *  swipe from there goes to the second, not to the first). */
const at = (p: Pane) => {
  const e = chosen(p);
  return e ? p.view.indexOf(e) : -1;
};

/** The chosen file, or the folder's first file before anything is chosen. */
function chosen(p: Pane): Item | undefined {
  const i = p.cursor();
  return i >= 0 ? p.view[i] : (p.view.find((e) => !e.dir) ?? p.view[0]);
}

const mediaOf = (p: Pane) => p.stage?.querySelector<HTMLElement>(".stage-media") ?? null;

/** Swaps the thumbnail in `pic` for the full picture once it has loaded (a picture sliding in); a
 *  video's for its big still. */
function sharpen(p: Pane, e: Item, pic: HTMLElement) {
  const poster = posterUrl(p, e);
  if (poster) {
    if (postersLoaded.has(poster)) return;
    void loadPicture(poster).then((img) => {
      if (!img) return;
      postersLoaded.add(poster);
      if (pic.isConnected) pic.querySelector("img")?.replaceWith(img);
    });
    return;
  }
  if (kindOf(e.name) !== "image") return;
  fullUrl(p, e).then(
    (url) => {
      const img = new Image();
      img.alt = "";
      img.draggable = false;
      img.onload = () => pic.isConnected && pic.querySelector("img")?.replaceWith(img);
      img.src = url;
    },
    () => {},
  );
}

/** What the stage shows for view item `i`, as the inside of a `.stage-pic`: the full picture if it was
 *  loaded before, else the tile's thumbnail (or its cover) scaled up to the frame, or an icon (a
 *  folder's is its icon: no covers). */
function picHtml(p: Pane, i: number) {
  const e = p.view[i];
  if (!e) return "";
  if (e.dir) {
    return `<span class="stage-ico">${icon(p.dirIcon(e.key) ?? "folder")}</span>`;
  }
  const k = kindOf(e.name);
  const poster = posterUrl(p, e);
  const thumb =
    (k === "image" ? fullUrls.get(fullId(p, e)) : undefined) ??
    (poster && postersLoaded.has(poster) ? poster : undefined) ??
    p.list.querySelector<HTMLImageElement>(`.cell[data-i="${i}"] .thumb`)?.src ??
    coverUrl(p, e) ??
    undefined;
  return thumb
    ? `<img src="${esc(thumb)}" alt="" draggable="false" />${k === "video" ? `<button type="button" class="stage-play" title="Play" aria-label="Play">${icon("play")}</button>` : ""}`
    : `<span class="stage-ico">${fileIconHtml(e.name)}</span>`;
}

/** ▶ on a video in the stage: it plays right there, in its slide (it used to need the preview). A
 *  slide that leaves the stage is removed, which stops it; one that's no longer chosen pauses. */
async function playHere(p: Pane, pic: HTMLElement | null) {
  const key = pic?.dataset.key;
  const e = key ? p.view.find((f) => f.key === key) : undefined;
  if (!pic || !e) return;
  try {
    const url = p.isRemote
      ? await invoke<string>("media_url", { ...p.where(), key: e.key, size: e.size })
      : await localMedia(e.key);
    if (!pic.isConnected) return;
    const v = document.createElement("video");
    v.src = url;
    v.controls = true;
    v.autoplay = true;
    v.playsInline = true;
    v.poster = posterUrl(p, e) ?? "";
    pic.replaceChildren(v);
  } catch (err) {
    fail(err);
  }
}

/** Videos in slides that aren't the chosen one stop. */
function pauseOthers(p: Pane) {
  const key = chosen(p)?.key;
  tracks.get(p)?.t.els.forEach((el, k) => k !== key && el.querySelector("video")?.pause());
}

/* ---------- the track (K13, track.ts) ---------- */

const tracks = new WeakMap<Pane, { where: string; t: Track }>();
const whereOf = (p: Pane) => `${p.account}|${p.bucket}|${p.cwd}`;

/** This pane's track, made again when the pane shows another folder. */
function trackOf(p: Pane): Track {
  const had = tracks.get(p);
  if (had && had.where === whereOf(p)) return had.t;
  had?.t.drop();
  const t = new Track({
    frame: () => mediaOf(p),
    count: () => p.view.length,
    key: (i) => p.view[i]?.key,
    make: (i) => {
      const el = document.createElement("div");
      el.className = "stage-pic";
      el.innerHTML = picHtml(p, i);
      const e = p.view[i];
      if (e && !fullUrls.has(fullId(p, e))) sharpen(p, e, el);
      return el;
    },
    at: () => at(p),
    choose: (i) => p.selectIndex(i),
  });
  tracks.set(p, { where: whereOf(p), t });
  return t;
}

function dropTrack(p: Pane) {
  tracks.get(p)?.t.drop();
  tracks.delete(p);
}

/** A picture was saved over: the big picture is read again. */
export function dropStage(p: Pane) {
  dropTrack(p);
  if (p.isGallery) void draw(p);
}

async function draw(p: Pane) {
  const stage = p.stage!;
  // A folder with no pictures: no preview of the chosen folder and nothing slides (maintainer,
  // 2026-12-12); the stage only says so, and a click in the strip opens a folder.
  if (p.galleryFolders) {
    const id = `#${p.account}|${p.bucket}|${p.cwd}|${p.view.length}`;
    if (stage.dataset.id === id && stage.childElementCount) return;
    stage.dataset.id = id;
    stage.classList.add("folders");
    dropTrack(p);
    return emptyStage(p, stage, p.view.length);
  }
  const e = chosen(p);
  const id = e ? `${p.account}|${p.bucket}|${e.key}` : `~${p.account}|${p.bucket}|${p.cwd}|${p.entries.length}`;
  if (stage.dataset.id === id && stage.childElementCount) return;
  stage.dataset.id = id;
  stage.classList.toggle("folders", !e);
  // Nothing to show here (no pictures, no folders): say so (gallerynav.ts).
  if (!e) return (dropTrack(p), emptyStage(p, stage));
  const k = e.dir ? "dir" : kindOf(e.name);
  const ext = e.dir
    ? "Folder"
    : (e.name.includes(".") ? e.name.split(".").pop()!.toUpperCase() + " " : "") + kindWord(k);
  const look = e.dir ? lookAt(p, e.key) : undefined;
  const rows: [string, string][] = [
    ["Kind", ext],
    ...(e.dir
      ? [
          ...(look ? [["Pictures", look.n.toLocaleString()] as [string, string]] : []),
          ...(look?.dirs ? [["Folders", look.dirs.toLocaleString()] as [string, string]] : []),
          ...(e.calc ? [["Size", fmtSize(e.size)] as [string, string]] : []),
        ]
      : [["Size", fmtSize(e.size)] as [string, string]]),
    ...(e.modified ? [["Modified", fmtDate(e.modified)] as [string, string]] : []),
  ];
  // With the details hidden (side by side), one line on the picture says what it is.
  const what = e.dir
    ? [look ? plural(look.n, "picture") : "", look?.dirs ? plural(look.dirs, "folder") : ""].filter(Boolean).join(" · ")
    : esc(fmtSize(e.size));
  const cap = `<button type="button" class="stage-cap" title="${esc(keys("Show details (I)"))}">${e.dir ? icon("folder") : ""}${esc(e.name)} · ${what}<span class="dim"></span>${icon("info")}</button>`;
  const shut = `<button type="button" class="ib stage-x" title="${esc(keys("Hide details (I)"))}" aria-label="Hide details">${icon("x")}</button>`;
  const info = `<div class="stage-info">${shut}<b>${esc(e.name)}</b><dl>${rows.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join("")}</dl></div>`;
  // The frame stays (the track's pictures live in it, maybe moving now); only the words change.
  let media = mediaOf(p);
  if (!media || stage.classList.contains("folders")) {
    stage.innerHTML = `<div class="stage-media"></div>`;
    media = mediaOf(p)!;
  }
  media.querySelector(".stage-cap")?.remove();
  media.insertAdjacentHTML("beforeend", cap);
  stage.querySelector(".stage-info")?.remove();
  media.insertAdjacentHTML("afterend", info);
  stage.append(...(grips.get(p) ?? []));
  media.querySelector<HTMLElement>(".stage-cap")!.onclick = () => toggleDetails(p);
  stage.querySelector<HTMLElement>(".stage-x")!.onclick = () => toggleDetails(p);
  media.ondblclick = (ev) => {
    const t = ev.target as HTMLElement;
    if (t.closest("button")) return;
    // A video playing here: the preview carries on from the same moment, playing if it was (as the
    // Photos app does). Not on its control bar, where a double-click is two clicks on a control.
    if (t instanceof HTMLVideoElement) {
      const r = t.getBoundingClientRect();
      if (ev.clientY > r.bottom - 56) return;
      const hand = { at: t.currentTime, play: !t.paused };
      t.pause();
      return void openPreview(p, e, hand);
    }
    if (e.dir) p.activate(e);
    else openPreview(p, e);
  };
  trackOf(p).sync();
  pauseOthers(p);
  if (e.dir) {
    // Its covers and counts, if they aren't known yet: drawn again once they are.
    return needLook(p, e.key, () => {
      if (stage.dataset.id === id) ((stage.dataset.id = ""), void draw(p));
    });
  }
  if (k === "image" || k === "video") void addMedia(p, e, stage, id);
  if (k !== "image") return;
  try {
    const url = p.isRemote
      ? await invoke<string>("presign", { ...p.where(), key: e.key, secs: 3600, inline: true })
      : localSrc(e.key);
    fullUrls.set(fullId(p, e), url);
    if (stage.dataset.id !== id) return;
    const img = new Image();
    img.alt = "";
    img.draggable = false;
    img.onload = () => {
      if (stage.dataset.id !== id) return;
      tracks.get(p)?.t.els.get(e.key)?.querySelector("img, .stage-ico")?.replaceWith(img);
      const dim = `${img.naturalWidth} × ${img.naturalHeight}`;
      const dl = stage.querySelector("dl");
      if (dl && !dl.querySelector("[data-dim]"))
        dl.insertAdjacentHTML("beforeend", `<dt data-dim>Dimensions</dt><dd>${dim}</dd>`);
      const d = stage.querySelector(".stage-cap .dim");
      if (d) d.textContent = ` · ${dim}`;
    };
    img.src = url;
  } catch {
    // No full-size link (or the sample account): the thumbnail stays.
  }
}

/** The short EXIF / video rows under the details (design F12), when the file has them. */
async function addMedia(p: Pane, e: Item, stage: HTMLElement, id: string) {
  const m = await mediaInfo(p, e);
  if (!m || stage.dataset.id !== id) return;
  const dl = stage.querySelector("dl");
  if (!dl) return;
  for (const [a, b] of mediaRows(m, true)) {
    if (a === "Dimensions") {
      if (dl.querySelector("[data-dim]")) continue;
      dl.insertAdjacentHTML("beforeend", `<dt data-dim>${a}</dt><dd>${esc(b)}</dd>`);
    } else dl.insertAdjacentHTML("beforeend", `<dt>${a}</dt><dd>${esc(b)}</dd>`);
  }
}

const kindWord = (k: string) =>
  ({ image: "image", video: "video", audio: "audio", pdf: "document", text: "text", archive: "archive" })[k] ?? "file";
