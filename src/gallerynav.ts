// The gallery's way between folders (design ref K14, 2026-12-12). The gallery shows pictures and videos
// only. A folder with subfolders gets a folder tile pinned at the start of the strip: with one inside,
// its name, and a click opens it; with more, a stack of folders, and hovering it for 300 ms or clicking
// it opens the subfolders in a grid of cards that pops up above it, with counts. ⌥↓ opens the list, ⌥↑ goes up, ⌥← ⌥→ go to the folders beside. A
// folder with no pictures shows its subfolders in the strip instead, as folder icons with their names
// (pane.ts `galleryFolders`), one click opening one; the stage then shows no preview and nothing
// slides, it only says there are no pictures (gallery.ts). Folders never show their
// pictures as covers (maintainer, 2026-12-12: it made the UI busy).
//
// Counts come from listings already known: on this computer a few folders are listed (it
// costs nothing), on a remote only kept listings are used (listcache.ts), except the parent, which
// the app prefetches anyway. A folder not listed yet shows a folder icon and no count.

import { isMedia } from "./files";
import { icon } from "./icons";
import { invoke } from "./ipc";
import { cachedOrDisk, prefetch } from "./listcache";
import type { Pane } from "./pane";
import { closeMenu, isMenuOpenFor, openMenu, type MenuItem } from "./popover";
import { app } from "./state";
import type { Item, LocalListing } from "./types";
import { $, esc, plural } from "./util";

/** Folders listed for counts in one go (local only). */
const LOCAL_LOOKS = 10;
/** Rows in the subfolder list (more scroll). */
const LIST_MAX = 60;
const LOCAL_FRESH = 60_000;
/** Hovering the folder tile this long opens the list; leaving it and the list this long closes it. */
const HOVER = 300;

const localKept = new Map<string, { items: Item[]; at: number }>();

/** What's known about a folder: how many pictures and folders. */
export type Look = { n: number; dirs: number };

type NavState = { cwd: string; sibs: Item[] | null; looks: Map<string, Look> };
const states = new WeakMap<Pane, NavState>();

const byName = (a: Item, b: Item) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

function state(p: Pane): NavState {
  let s = states.get(p);
  if (!s || s.cwd !== p.cwd) states.set(p, (s = { cwd: p.cwd, sibs: null, looks: new Map() }));
  return s;
}

/** The folder above, or null at the top. */
function parentOf(p: Pane): string | null {
  if (!p.isRemote) return p.parent;
  if (!p.cwd) return null;
  const parts = p.cwd.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? parts.join("/") + "/" : "";
}

const nameOf = (p: Pane, key: string | null) => {
  if (key === null) return "";
  const n = key
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop();
  return n || (p.isRemote ? p.bucket : key) || key;
};

/** A folder's listing if it's known; `ask` lists a local folder, or a remote one in the background. */
async function listing(p: Pane, key: string, ask: boolean): Promise<Item[] | null> {
  if (!p.isRemote) {
    const hit = localKept.get(key);
    if (hit && (Date.now() - hit.at < LOCAL_FRESH || !ask)) return hit.items;
    if (!ask) return null;
    try {
      const l = await invoke<LocalListing>("list_local", { path: key, hidden: app.showHidden });
      localKept.set(key, { items: l.entries, at: Date.now() });
      while (localKept.size > 200) localKept.delete(localKept.keys().next().value!);
      return l.entries;
    } catch {
      return null;
    }
  }
  const w = { ...p.where(), prefix: key };
  const hit = await cachedOrDisk(w);
  if (hit || !ask) return hit?.items ?? null;
  return new Promise((done) => {
    const t = setTimeout(() => done(null), 8000);
    prefetch(w, (items) => (clearTimeout(t), done(items)));
  });
}

function lookOf(items: Item[]): Look {
  return { n: items.filter(isMedia).length, dirs: items.filter((e) => e.dir).length };
}

/** Fills in the looks of `keys` (those not known yet), then calls `then` if anything changed. */
async function look(p: Pane, keys: string[], then: () => void) {
  const s = state(p);
  let changed = false;
  let asked = 0;
  for (const k of keys) {
    if (s.looks.has(k)) continue;
    const items = await listing(p, k, !p.isRemote && asked++ < LOCAL_LOOKS);
    if (state(p) !== s) return; // the pane moved on
    if (items) (s.looks.set(k, lookOf(items)), (changed = true));
  }
  if (changed) then();
}

export const lookAt = (p: Pane, key: string) => state(p).looks.get(key);

/** Learns `key`'s look if it isn't known, then calls `then` (the stage's caption, gallery.ts). */
export function needLook(p: Pane, key: string, then: () => void) {
  if (!state(p).looks.has(key)) void look(p, [key], then);
}

/** Folders inside this one, by name. */
export const subs = (p: Pane) => p.entries.filter((e) => e.dir).sort(byName);

/** The folders beside this one (the parent's folders), listed once per folder. */
async function siblings(p: Pane): Promise<Item[]> {
  const s = state(p);
  if (s.sibs) return s.sibs;
  const parent = parentOf(p);
  const items = parent === null ? null : await listing(p, parent, true);
  if (state(p) !== s) return [];
  return (s.sibs = (items ?? []).filter((e) => e.dir).sort(byName));
}

/** ⌥← ⌥→ ⌥↑ ⌥↓ in the gallery: the folder before / after, up a level, the list of folders inside. */
export async function navKey(p: Pane, key: string) {
  if (key === "ArrowUp") return p.up();
  if (key === "ArrowDown") return openFolderMenu(p);
  const sibs = await siblings(p);
  const here = sibs.findIndex((e) => e.key === p.cwd);
  const to = here < 0 ? null : sibs[here + (key === "ArrowLeft" ? -1 : 1)];
  if (to) p.go(to.key);
}

/* ---------- the folder tile pinned at the start of the strip ---------- */

const tiles = new WeakMap<Pane, HTMLElement>();
let hoverTimer = 0;
let leaveTimer = 0;
/** The list was opened by hovering: it closes again when the pointer leaves it and the tile. */
let byHover = false;

/** Once per pane: the tile, before the strip (styles.css lays it beside it). */
export function setupTile(p: Pane) {
  if (tiles.has(p)) return;
  const t = document.createElement("button");
  t.type = "button";
  t.className = "gtile";
  t.setAttribute("aria-haspopup", "menu");
  p.list.before(t);
  tiles.set(p, t);
  t.addEventListener("click", () => {
    clearTimeout(hoverTimer);
    // A click on a list the hover opened keeps it open (and makes it stay).
    if (byHover && isMenuOpenFor(t)) return void (byHover = false);
    byHover = false;
    openFolderMenu(p);
  });
  t.addEventListener("mouseenter", () => {
    clearTimeout(leaveTimer);
    if (isMenuOpenFor(t) || onlyOne(p)) return;
    hoverTimer = window.setTimeout(() => {
      byHover = true;
      openFolderMenu(p);
    }, HOVER);
  });
  t.addEventListener("mouseleave", () => (clearTimeout(hoverTimer), closeLater(t)));
  if (!popWatched) {
    popWatched = true;
    const pop = $("popover");
    pop.addEventListener("mouseenter", () => clearTimeout(leaveTimer));
    pop.addEventListener("mouseleave", () => hoverTile && closeLater(hoverTile));
  }
}

let popWatched = false;
/** The tile whose list the hover opened. */
let hoverTile: HTMLElement | null = null;

function closeLater(t: HTMLElement) {
  clearTimeout(leaveTimer);
  if (!byHover) return;
  hoverTile = t;
  leaveTimer = window.setTimeout(() => {
    if (byHover && isMenuOpenFor(t)) closeMenu();
    byHover = false;
  }, HOVER);
}

/** The tile's count and title follow the folder; the pane's `has-subs` shows it (styles.css). */
export function renderTile(p: Pane) {
  setupTile(p);
  const dirs = subs(p);
  const n = dirs.length;
  p.el.classList.toggle("has-subs", n > 0 && !p.galleryFolders);
  const t = tiles.get(p)!;
  // One folder inside: its name, and a click opens it (no list of one). More: a stack of folders,
  // the count in the tooltip (maintainer, 2026-12-12: no number on the tile).
  const one = n === 1 ? dirs[0] : undefined;
  const text = one ? `Open ${one.name} (⌥↓)` : `${n.toLocaleString()} folders inside (⌥↓)`;
  t.classList.toggle("one", !!one);
  if (one) t.removeAttribute("aria-haspopup");
  else t.setAttribute("aria-haspopup", "menu");
  if (t.title === text) return;
  t.title = text;
  t.setAttribute("aria-label", text);
  t.innerHTML = one ? `${icon("folder")}<small>${esc(one.name)}</small>` : icon("folders");
}

/** The tile's one folder, when there's only one (it opens instead of listing). */
const onlyOne = (p: Pane) => {
  const dirs = subs(p);
  return dirs.length === 1 ? dirs[0] : undefined;
};

/** The subfolders, with counts: a grid of cards that pops up above the tile. */
export function openFolderMenu(p: Pane) {
  const t = tiles.get(p);
  const dirs = subs(p);
  if (!t || !dirs.length || p.galleryFolders) return;
  const one = onlyOne(p);
  if (one) return void p.go(one.key);
  const s = state(p);
  const items: MenuItem[] = [{ header: `In ${nameOf(p, p.cwd) || "Top"} · ${plural(dirs.length, "folder")}` }];
  for (const e of dirs.slice(0, LIST_MAX)) {
    const l = s.looks.get(e.key);
    const what = l ? [l.n ? plural(l.n, "picture") : "", l.dirs ? plural(l.dirs, "folder") : ""].filter(Boolean) : [];
    items.push({
      label: e.name,
      icon: "folder",
      sub: l ? what.join(" · ") || "Empty" : undefined,
      run: () => p.go(e.key),
    });
  }
  if (isMenuOpenFor(t)) closeMenu();
  // A grid of cards, three across from five folders on (maintainer, 2026-12-12); up a level is ⌥↑ or Back.
  const cols = dirs.length >= 5 ? 3 : 2;
  openMenu(t, items, { width: cols * 112, grid: cols });
  // Counts it didn't know yet: the list again once they're in, if it's still open.
  void look(
    p,
    dirs.slice(0, LIST_MAX).map((e) => e.key),
    () => {
      if (!isMenuOpenFor(t)) return;
      const hover = byHover;
      closeMenu();
      openFolderMenu(p);
      byHover = hover;
    },
  );
}

/** A folder with nothing to show: say so, and offer the list (its other files). */
export function emptyStage(p: Pane, stage: HTMLElement, folders = 0) {
  const others = p.entries.filter((e) => !e.dir && !isMedia(e)).length;
  const note = others
    ? `<p class="hint">${esc(plural(others, "other file"))} here · <button type="button" class="linkish" data-list>View as List</button></p>`
    : "";
  const sub = folders ? `<p class="hint">${esc(plural(folders, "folder"))} below · click one to open it</p>` : "";
  stage.innerHTML = `<div class="gcards empty">${folders ? icon("folder") : ""}<p><b>No pictures or videos here</b></p>${sub}${note}</div>`;
}
