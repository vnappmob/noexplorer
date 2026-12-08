// Ways to look at a folder (design ref K12): the List · Grid · Gallery switch in each pane's line, its
// right-click menu (the view and the grid's tile size), tile size from ⌘+ ⌘− and a trackpad pinch, and the
// gallery's stage: the chosen file big with its details above the folder's tiles (pane.ts draws those).

import { invoke } from "./ipc";
import { openPreview } from "./preview";
import { KIND_ICON, kindOf, localSrc } from "./files";
import { icon } from "./icons";
import { openMenu, type MenuItem } from "./popover";
import { TILE_NAMES, type Pane, type ViewMode } from "./pane";
import type { Item } from "./types";
import { esc, fmtDate, fmtSize, keys } from "./util";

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
  p.applyMode();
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
  clearTimeout(timers.get(p));
  timers.set(
    p,
    window.setTimeout(() => void draw(p), p.isRemote ? 120 : 40),
  );
}

/** The chosen file, or the folder's first file before anything is chosen. */
function chosen(p: Pane): Item | undefined {
  const i = p.cursor();
  return i >= 0 ? p.view[i] : (p.view.find((e) => !e.dir) ?? p.view[0]);
}

async function draw(p: Pane) {
  const stage = p.stage!;
  const e = chosen(p);
  const id = e ? `${p.account}|${p.bucket}|${e.key}` : "";
  if (stage.dataset.id === id && stage.childElementCount) return;
  stage.dataset.id = id;
  if (!e) {
    stage.innerHTML = `<div class="stage-media"><span class="stage-ico">${icon("folder")}</span></div><div class="stage-info"><span class="hint">This folder is empty</span></div>`;
    return;
  }
  const k = e.dir ? "dir" : kindOf(e.name);
  const i = p.view.indexOf(e);
  // The tile's thumbnail shows at once; a picture's full size replaces it when it arrives.
  const thumb = p.list.querySelector<HTMLImageElement>(`.cell[data-i="${i}"] .thumb`)?.src;
  const ic = e.dir ? (p.dirIcon(e.key) ?? "folder") : KIND_ICON[k as keyof typeof KIND_ICON] || "doc";
  const media = thumb
    ? `<img src="${esc(thumb)}" alt="" />${k === "video" ? `<span class="stage-play">${icon("play")}</span>` : ""}`
    : `<span class="stage-ico">${icon(ic)}</span>`;
  const ext = e.dir
    ? "Folder"
    : (e.name.includes(".") ? e.name.split(".").pop()!.toUpperCase() + " " : "") + kindWord(k);
  const rows: [string, string][] = [
    ["Kind", ext],
    ...(e.dir
      ? e.calc
        ? [["Size", fmtSize(e.size)] as [string, string]]
        : []
      : [["Size", fmtSize(e.size)] as [string, string]]),
    ...(e.modified ? [["Modified", fmtDate(e.modified)] as [string, string]] : []),
  ];
  stage.innerHTML = `<div class="stage-media" title="${e.dir ? "Double-click to open" : "Double-click or Space to preview"}">${media}</div>
    <div class="stage-info"><b>${esc(e.name)}</b><dl>${rows.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join("")}</dl>
    <span class="hint">${e.dir ? "Enter opens it" : "Space: preview · Enter: open"}</span></div>`;
  stage.querySelector<HTMLElement>(".stage-media")!.ondblclick = () => (e.dir ? p.activate(e) : openPreview(p, e));
  if (k !== "image") return;
  try {
    const url = p.isRemote
      ? await invoke<string>("presign", { ...p.where(), key: e.key, secs: 3600, inline: true })
      : localSrc(e.key);
    if (stage.dataset.id !== id) return;
    const img = new Image();
    img.alt = "";
    img.onload = () => {
      if (stage.dataset.id !== id) return;
      const box = stage.querySelector(".stage-media");
      box?.replaceChildren(img);
      stage
        .querySelector("dl")
        ?.insertAdjacentHTML("beforeend", `<dt>Dimensions</dt><dd>${img.naturalWidth} × ${img.naturalHeight}</dd>`);
    };
    img.src = url;
  } catch {
    // No full-size link (or the sample account): the thumbnail stays.
  }
}

const kindWord = (k: string) =>
  ({ image: "image", video: "video", audio: "audio", pdf: "document", text: "text", archive: "archive" })[k] ?? "file";
