// Preview modal (Space). Remote media is streamed via a presigned URL (or, for video and audio from
// providers without one, the app's loopback stream, stream.rs); local media via the nxr:// scheme
// (`localSrc`, proxy.rs); text is read (first 512 KB) through a backend command.

import { invoke } from "./ipc";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ext, KIND_ICON, kindOf, localSrc } from "./files";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { active } from "./panes";
import type { Item } from "./types";
import { $, esc, fmtDate, fmtSize } from "./util";
import { attachZoom, detachZoom, toggleActualZoom, zoomed } from "./zoom";

const TEXT_MAX = 512 * 1024;
const BAR_KEY = "pv-bar-off"; // per device: the toolbar stays hidden once you hide it

/** A picture is open: Z / ⋯ → Actual size apply. */
let canFit = false;

/** What's open in the preview, or null when closed. */
export let pv: { pane: Pane; key: string } | null = null;

/** Tells the backend whether the preview is open: the window's close button then closes it (windows.rs). */
export const notePreview = (open: boolean) => void invoke("preview_open", { open }).catch(() => {});

export async function openPreview(p: Pane, e: Item) {
  if (!pv) notePreview(true);
  pv = { pane: p, key: e.key };
  const same = () => pv?.key === e.key; // a newer preview may have replaced this one
  $("preview").hidden = false;
  $("pv-title").textContent = e.name;
  const k = kindOf(e.name);
  const files = p.view.filter((f) => !f.dir);
  const at = files.findIndex((f) => f.key === e.key);
  $("pv-meta").textContent = [fmtSize(e.size), files.length > 1 ? `${at + 1} of ${files.length}` : ""]
    .filter(Boolean)
    .join("  ·  ");
  applyBar();
  void syncFull();
  canFit = k === "image";
  detachZoom();
  $("pv-prev").hidden = at <= 0;
  $("pv-next").hidden = at < 0 || at >= files.length - 1;
  const body = $("pv-body");
  body.classList.toggle("media", k === "image" || k === "video" || k === "audio");
  body.innerHTML = `<div class="note">Loading…</div>`;
  try {
    if (k === "text" || (k === "other" && e.size < 64 * 1024 && !ext(e.name))) {
      const txt = p.isRemote
        ? await invoke<string>("read_text", { ...p.where(), key: e.key, max: TEXT_MAX })
        : await invoke<string>("read_local_text", { path: e.key, max: TEXT_MAX });
      if (!same()) return;
      body.innerHTML = `<pre></pre>`;
      body.querySelector("pre")!.textContent =
        txt + (e.size > TEXT_MAX ? `\n\n… (showing the first ${fmtSize(TEXT_MAX)} of ${fmtSize(e.size)})` : "");
      return;
    }
    if (k === "image" || k === "video" || k === "audio" || k === "pdf") {
      // Video and audio stream from the provider's own link, or the app's loopback stream where
      // there is none (stream.rs); images and PDFs come in whole anyway.
      const media = k === "video" || k === "audio";
      const presign = () => invoke<string>("presign", { ...p.where(), key: e.key, secs: 3600, inline: true });
      const url = !p.isRemote
        ? localSrc(e.key)
        : media
          ? await invoke<string>("media_url", { ...p.where(), key: e.key })
          : await presign();
      if (!same()) return;
      const u = esc(url);
      body.innerHTML =
        k === "image"
          ? `<img src="${u}" alt="" />`
          : k === "video"
            ? `<video src="${u}" controls autoplay></video>`
            : k === "audio"
              ? `<audio src="${u}" controls autoplay></audio>`
              : `<iframe src="${u}"></iframe>`;
      const el = body.querySelector<HTMLMediaElement | HTMLImageElement>("img,video,audio");
      if (el instanceof HTMLImageElement) attachZoom(el);
      let retried = false;
      el?.addEventListener("error", async () => {
        if (!same()) return;
        // If the webview won't play the loopback stream, fall back to nxr:// pieces.
        if (media && !retried && url.startsWith("http://127.0.0.1:")) {
          retried = true;
          const fallback = await presign().catch(() => "");
          if (fallback && same()) {
            el.src = fallback;
            return;
          }
        }
        if (same()) body.innerHTML = noPreview(e, "This format can't be shown in the app.");
      });
      return;
    }
    body.innerHTML = noPreview(e, "No quick preview for this file type.");
  } catch (err) {
    if (same()) body.innerHTML = noPreview(e, esc(String(err)));
  }
}

function noPreview(e: Item, why: string) {
  return `<div class="note"><span class="note-ico">${icon(KIND_ICON[kindOf(e.name)])}</span>${why}<br/>
    Choose ⋯ → <b>Open with default app</b> in the toolbar.<br/>
    <small>${esc(e.name)} · ${fmtSize(e.size)} · ${fmtDate(e.modified)}</small></div>`;
}

export function closePreview() {
  if (pv) notePreview(false);
  pv = null;
  $("preview").hidden = true;
  detachZoom();
  $("pv-body").innerHTML = ""; // stops media playback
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
  if (!pv) return;
  const p = pv.pane;
  const next = stepTo(d);
  if (!next) return;
  p.selected = new Set([next.key]);
  p.anchor = p.view.indexOf(next);
  p.paint();
  openPreview(p, next);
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
