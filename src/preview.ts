// Preview modal (Space). Remote media is streamed via a presigned URL (or, for video and audio from
// providers without one, the app's loopback stream, stream.rs); local media via the nxr:// scheme
// (`localSrc`, proxy.rs); text is read (first 512 KB) through a backend command.

import { invoke } from "./ipc";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openItem } from "./actions";
import { ext, fileIcon, isOfficeDoc, kindOf, localSrc } from "./files";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { active } from "./panes";
import type { Item } from "./types";
import { $, esc, fmtDate, fmtSize } from "./util";
import { coverUrl, fullId, fullUrl, fullUrls, loadPicture, posterUrl, postersLoaded } from "./thumbs";
import { Track } from "./track";
import { attachZoom, detachZoom, toggleActualZoom, zoomed } from "./zoom";

const TEXT_MAX = 512 * 1024;
const BAR_KEY = "pv-bar-off"; // per device: the toolbar stays hidden once you hide it

/** A picture is open: Z / ⋯ → Actual size apply. */
let canFit = false;

/** What's open in the preview, or null when closed. */
export let pv: { pane: Pane; key: string } | null = null;

/** Tells the backend whether the preview is open: the window's close button then closes it (windows.rs). */
export const notePreview = (open: boolean) => void invoke("preview_open", { open }).catch(() => {});

/** The files the preview steps through: the pane's files in its order, folders left out. */
const files = () => (pv ? pv.pane.view.filter((f) => !f.dir) : []);

/* The preview's track (track.ts, K13): the file shown and the ones beside it slide with the fingers, a
   mouse drag, ← → and the ‹ › buttons, as in the gallery. The slides beside it are light (the full
   picture if it was loaded, else the thumbnail, else the file's icon); the one chosen gets the real
   thing (`fill`): the full picture with zoom, the video playing, the PDF, the text. */
let track: Track | null = null;
let trackWhere = "";
const whereOf = (p: Pane) => `${p.kind}|${p.account}|${p.bucket}|${p.cwd}`;

/** The preview's track, for swipes (main.ts). None while a picture is zoomed: then a swipe pans. */
export const previewTrack = () => (pv && !zoomed() ? track : null);

function makeSlide(i: number) {
  const el = document.createElement("div");
  el.className = "pv-slide";
  const p = pv?.pane;
  const e = files()[i];
  if (!p || !e) return el;
  const k = kindOf(e.name);
  el.classList.toggle("media", k === "image" || k === "video" || k === "audio");
  const poster = posterUrl(p, e);
  const big = poster && postersLoaded.has(poster) ? poster : undefined;
  const pic = (k === "image" ? fullUrls.get(fullId(p, e)) : undefined) ?? big ?? coverUrl(p, e);
  el.innerHTML = pic
    ? `<img class="ph" src="${esc(pic)}" alt="" draggable="false" />`
    : `<div class="note"><span class="note-ico">${icon(fileIcon(e.name))}</span>${esc(e.name)}</div>`;
  // A video's big still in place of its small one once it's in (the tile's 256 px looked blurred).
  if (poster && !big)
    void loadPicture(poster).then((img) => {
      if (!img) return;
      postersLoaded.add(poster);
      const ph = el.querySelector("img.ph");
      if (ph) (img.classList.add("ph"), ph.replaceWith(img));
    });
  return el;
}

/** Where a video handed over from the gallery carries on: its time, and whether it was playing. */
export type HandOff = { at: number; play: boolean };

export async function openPreview(p: Pane, e: Item, hand?: HandOff) {
  if (!pv) notePreview(true);
  pv = { pane: p, key: e.key };
  $("preview").hidden = false;
  if (!track || trackWhere !== whereOf(p)) {
    track?.drop();
    trackWhere = whereOf(p);
    track = new Track({
      frame: () => $("pv-body"),
      count: () => files().length,
      key: (i) => files()[i]?.key,
      make: makeSlide,
      at: () => files().findIndex((f) => f.key === pv?.key),
      choose: (i) => {
        const f = files()[i];
        if (f && pv) select(pv.pane, f);
      },
    });
  }
  $("pv-title").textContent = e.name;
  const k = kindOf(e.name);
  const list = files();
  const at = list.findIndex((f) => f.key === e.key);
  $("pv-meta").textContent = [fmtSize(e.size), list.length > 1 ? `${at + 1} of ${list.length}` : ""]
    .filter(Boolean)
    .join("  ·  ");
  applyBar();
  void syncFull();
  canFit = k === "image";
  detachZoom();
  $("pv-prev").hidden = at <= 0;
  $("pv-next").hidden = at < 0 || at >= list.length - 1;
  $("pv-body").classList.toggle("media", k === "image" || k === "video" || k === "audio");
  track.sync();
  // Media in the slides beside it stops (a slide that leaves is removed, which stops it too).
  track.els.forEach(
    (el, key) => key !== e.key && el.querySelectorAll<HTMLMediaElement>("video, audio").forEach((m) => m.pause()),
  );
  const slide = track.els.get(e.key);
  if (slide) await fill(p, e, slide, hand);
  warmBeside(p, at);
}

/* The full pictures beside the one shown, loaded ahead (design F12): one each side, the element kept
   so the next slide shows it at once (nxr:// answers aren't cached by the webview). Dropped, and their
   downloads stopped, once they're no longer beside it. */
const warm = new Map<string, HTMLImageElement>();

function warmBeside(p: Pane, at: number) {
  const list = files();
  const want = [list[at + 1], list[at - 1]].filter((f): f is Item => !!f && kindOf(f.name) === "image");
  const keep = new Set(want.map((f) => f.key));
  for (const [k, img] of warm) if (!keep.has(k)) (img.removeAttribute("src"), warm.delete(k));
  for (const f of want) {
    if (warm.has(f.key) || track?.els.get(f.key)?.dataset.full) continue;
    const img = new Image();
    img.alt = "";
    img.draggable = false;
    warm.set(f.key, img);
    void fullUrl(p, f).then(
      (url) => {
        if (warm.get(f.key) === img) img.src = url;
      },
      () => warm.delete(f.key),
    );
  }
}

/** The chosen file's slide gets the real thing; until then it shows what it had (no "Loading…"). */
async function fill(p: Pane, e: Item, slide: HTMLElement, hand?: HandOff) {
  const k = kindOf(e.name);
  const same = () => pv?.key === e.key && slide.isConnected;
  if (slide.dataset.full) {
    const img = slide.querySelector("img");
    if (k === "image" && img) attachZoom(img);
    return;
  }
  slide.dataset.full = "1";
  try {
    if (k === "text" || (k === "other" && e.size < 64 * 1024 && !ext(e.name))) {
      const txt = p.isRemote
        ? await invoke<string>("read_text", { ...p.where(), key: e.key, max: TEXT_MAX })
        : await invoke<string>("read_local_text", { path: e.key, max: TEXT_MAX });
      if (!slide.isConnected) return;
      const pre = document.createElement("pre");
      pre.textContent =
        txt + (e.size > TEXT_MAX ? `\n\n… (showing the first ${fmtSize(TEXT_MAX)} of ${fmtSize(e.size)})` : "");
      slide.classList.add("text");
      slide.replaceChildren(pre);
      return;
    }
    if (k === "image") {
      // Loaded ahead while its neighbor was shown: that element, finished or still coming.
      let ahead = warm.get(e.key);
      warm.delete(e.key);
      if (ahead?.complete && !ahead.naturalWidth) ahead = undefined; // failed, or not started yet
      const img = ahead ?? new Image();
      img.alt = "";
      img.draggable = false;
      if (!(ahead?.complete && ahead.naturalWidth)) {
        const url = ahead?.src || (await fullUrl(p, e));
        await new Promise<void>((ok, no) => {
          img.onload = () => ok();
          img.onerror = () => no(new Error("This format can't be shown in the app."));
          if (img.src !== url) img.src = url;
        });
      }
      if (!slide.isConnected) return;
      slide.replaceChildren(img);
      if (same()) attachZoom(img);
      return;
    }
    if (k === "video" || k === "audio" || k === "pdf") {
      // Video and audio stream from the provider's own link, or the app's loopback stream where
      // there is none (stream.rs); PDFs come in whole anyway.
      const media = k !== "pdf";
      const presign = () => invoke<string>("presign", { ...p.where(), key: e.key, secs: 3600, inline: true });
      const url = !p.isRemote
        ? localSrc(e.key)
        : media
          ? await invoke<string>("media_url", { ...p.where(), key: e.key })
          : await presign();
      if (!slide.isConnected) return;
      const el = document.createElement(k === "pdf" ? "iframe" : k);
      if (el instanceof HTMLVideoElement) el.poster = posterUrl(p, e) ?? "";
      if (el instanceof HTMLMediaElement) {
        el.controls = true;
        el.autoplay = same() && (hand?.play ?? true);
        if (hand?.at) el.currentTime = hand.at;
      }
      el.src = url;
      slide.replaceChildren(el);
      let retried = false;
      el.addEventListener("error", async () => {
        if (!slide.isConnected || !(el instanceof HTMLMediaElement)) return;
        // If the webview won't play the loopback stream, fall back to nxr:// pieces.
        if (!retried && url.startsWith("http://127.0.0.1:")) {
          retried = true;
          const fallback = await presign().catch(() => "");
          if (fallback && slide.isConnected) {
            el.src = fallback;
            return;
          }
        }
        if (slide.isConnected) slide.innerHTML = noPreview(e, "This format can't be shown in the app.");
      });
      return;
    }
    if (isOfficeDoc(e.name)) {
      officeCard(p, e, slide);
      return;
    }
    slide.innerHTML = noPreview(e, "No quick preview for this file type.");
  } catch (err) {
    if (slide.isConnected) slide.innerHTML = noPreview(e, esc(String(err)));
  }
}

/** A Word / PowerPoint / Excel file: its first page (the grid's thumbnail, when Office previews are
 *  on) and a button to open it in its own app, until amba-office's page viewer comes (ADR-078). */
function officeCard(p: Pane, e: Item, slide: HTMLElement) {
  const pic = coverUrl(p, e);
  slide.classList.remove("media");
  slide.innerHTML = `<div class="note office">
    ${pic ? `<img class="office-page" src="${esc(pic)}" alt="" draggable="false" />` : `<span class="note-ico">${icon(fileIcon(e.name))}</span>`}
    <div>${esc(e.name)}</div>
    <small>${fmtSize(e.size)} · ${fmtDate(e.modified)}</small>
    <button class="primary">${icon("external")}Open with default app</button></div>`;
  const img = slide.querySelector<HTMLImageElement>("img.office-page");
  if (img)
    img.onerror = () =>
      img.replaceWith(
        Object.assign(document.createElement("span"), { className: "note-ico", innerHTML: icon(fileIcon(e.name)) }),
      );
  slide.querySelector("button")!.onclick = () => void openItem(p, e);
}

function noPreview(e: Item, why: string) {
  return `<div class="note"><span class="note-ico">${icon(fileIcon(e.name))}</span>${why}<br/>
    Choose ⋯ → <b>Open with default app</b> in the toolbar.<br/>
    <small>${esc(e.name)} · ${fmtSize(e.size)} · ${fmtDate(e.modified)}</small></div>`;
}

export function closePreview() {
  if (pv) notePreview(false);
  // A video watched here: the gallery's stage, if it has it, waits at the same moment (paused).
  const watched = pv && track?.els.get(pv.key)?.querySelector("video");
  const there = pv?.pane.stage?.querySelector<HTMLVideoElement>(`.stage-pic[data-key="${CSS.escape(pv.key)}"] video`);
  if (watched && there) there.currentTime = watched.currentTime;
  pv = null;
  for (const img of warm.values()) img.removeAttribute("src");
  warm.clear();
  $("preview").hidden = true;
  detachZoom();
  track?.drop(); // stops media playback
  track = null;
  trackWhere = "";
  $("pv-body").innerHTML = "";
  $("pv-body").classList.remove("media");
  active.list.focus();
}

/** The item currently previewed. */
export const pvItem = () => (pv ? pv.pane.view.find((e) => e.key === pv!.key) : undefined);

/** The file `d` steps from the one shown, in the pane's order. */
function stepTo(d: number) {
  if (!pv) return undefined;
  const files = pv.pane.view.filter((e) => !e.dir);
  return files[files.findIndex((e) => e.key === pv!.key) + d];
}

/** There's a file that way (a swipe shows its arrow only then). */
export const canStep = (d: number) => !!stepTo(d);

/** Previous / next file in the same pane (←/→ in the preview, or a swipe). */
export function previewStep(d: number) {
  const next = stepTo(d);
  if (pv && next) select(pv.pane, next);
}

/** Chooses `e` in its pane too, and shows it (the track slides there when it's one step). */
function select(p: Pane, e: Item) {
  p.selected = new Set([e.key]);
  p.anchor = p.view.indexOf(e);
  p.paint();
  void openPreview(p, e);
}

/** Show or hide the floating toolbar (F, or H as before); remembered per device. */
export function toggleBar() {
  try {
    if (localStorage.getItem(BAR_KEY)) localStorage.removeItem(BAR_KEY);
    else localStorage.setItem(BAR_KEY, "1");
  } catch {
    /* private storage: the toggle still works for this preview */
    $("preview").querySelector(".preview-box")!.classList.toggle("bar-off");
    return syncBar();
  }
  applyBar();
  (barOff() ? $("pv-show") : $("pv-hide")).focus();
}

function barOff() {
  try {
    return !!localStorage.getItem(BAR_KEY);
  } catch {
    return $("preview").querySelector(".preview-box")!.classList.contains("bar-off");
  }
}

function applyBar() {
  $("preview").querySelector(".preview-box")!.classList.toggle("bar-off", barOff());
  syncBar();
}

function syncBar() {
  $("pv-show").hidden = !$("preview").querySelector(".preview-box")!.classList.contains("bar-off");
}

/** The window's own full screen (green button, ⌃⌘F): the preview only follows it for its layout. */
export async function syncFull() {
  if (!pv) return;
  const on = await getCurrentWindow()
    .isFullscreen()
    .catch(() => false);
  $("preview").querySelector(".preview-box")!.classList.toggle("full", on);
}

/** Pictures: fit the window, or actual size (Z); pinch and double-click zoom too (zoom.ts). */
export function toggleActual() {
  if (canFit) toggleActualZoom();
}

/** For the ⋯ menu: whether Actual size applies, and whether the picture is zoomed in. */
export const fitState = () => ({ canFit, actual: zoomed() });
