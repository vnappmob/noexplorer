// The gallery's way between folders (design ref K12, 2026-12-08). The gallery shows pictures and
// videos only; folders are reached through the folder tree when a side is expanded, and through this
// folder bar when the panes are side by side: ‹ previous folder · this folder ▾ · next folder ›, then
// the folders inside as chips with a cover. The ▾ menu lists the folder above, the folders beside and
// inside, with covers and counts. ⌥← ⌥→ ⌥↑ ⌥↓ do the same from the keyboard. A folder with no
// pictures shows its subfolders as covers on the stage instead (gallery.ts).
//
// Counts and covers come from listings already known: on this computer a few folders are listed (it
// costs nothing), on a remote only kept listings are used (listcache.ts), except the parent, which
// the app prefetches anyway. A folder not listed yet shows a folder icon and no count.

import { isMedia } from "./files";
import { icon } from "./icons";
import { invoke } from "./ipc";
import { cachedOrDisk, prefetch } from "./listcache";
import type { Pane } from "./pane";
import { closeMenu, openMenu, type MenuItem } from "./popover";
import { app } from "./state";
import { coverUrl } from "./thumbs";
import type { Item, LocalListing } from "./types";
import { esc, plural } from "./util";

/** Folders beside or inside this one that are listed for covers and counts (local only). */
const LOCAL_LOOKS = 10;
/** Subfolder chips in the bar. */
const CHIPS = 8;
const LOCAL_FRESH = 60_000;

const localKept = new Map<string, { items: Item[]; at: number }>();

/** What the bar knows about a folder: how many pictures, and up to three covers. */
type Look = { n: number; covers: string[] };

type NavState = { cwd: string; sibs: Item[] | null; looks: Map<string, Look>; sig: string };
const states = new WeakMap<Pane, NavState>();

const byName = (a: Item, b: Item) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

function state(p: Pane): NavState {
  let s = states.get(p);
  if (!s || s.cwd !== p.cwd) states.set(p, (s = { cwd: p.cwd, sibs: null, looks: new Map(), sig: "" }));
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

function lookOf(p: Pane, items: Item[]): Look {
  const media = items.filter(isMedia);
  const covers = media
    .slice(0, 6)
    .map((e) => coverUrl(p, e))
    .filter((u): u is string => !!u)
    .slice(0, 3);
  return { n: media.length, covers };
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
    if (items) (s.looks.set(k, lookOf(p, items)), (changed = true));
  }
  if (changed) then();
}

export const lookAt = (p: Pane, key: string) => state(p).looks.get(key);

/** Folders inside this one, by name. */
const subs = (p: Pane) => p.entries.filter((e) => e.dir).sort(byName);

/** The nearest folder beside this one in direction `d` that may have pictures (unknown counts). */
function beside(p: Pane, d: -1 | 1): Item | null {
  const s = state(p);
  if (!s.sibs) return null;
  const here = s.sibs.findIndex((e) => e.key === p.cwd);
  if (here < 0) return null;
  for (let i = here + d; i >= 0 && i < s.sibs.length; i += d) if (s.looks.get(s.sibs[i].key)?.n !== 0) return s.sibs[i];
  return null;
}

/** ⌥← ⌥→ ⌥↑ ⌥↓ in the gallery: the folder before / after, up a level, the first folder inside. */
export function navKey(p: Pane, key: string) {
  if (key === "ArrowUp") return p.up();
  if (key === "ArrowDown") {
    const s = state(p);
    const first = subs(p).find((e) => s.looks.get(e.key)?.n !== 0);
    return first && p.go(first.key);
  }
  const to = beside(p, key === "ArrowLeft" ? -1 : 1);
  if (to) p.go(to.key);
}

/** Draws the folder bar (only shown side by side, styles.css) and fills what it learns later. */
export function renderBar(p: Pane, bar: HTMLElement, detailsOn: boolean) {
  const s = state(p);
  const dirs = subs(p);
  const sig = `${p.cwd}|${p.entries.length}|${p.view.length}|${detailsOn}|${s.sibs?.length ?? -1}|${s.looks.size}`;
  if (s.sig === sig && bar.childElementCount) return;
  s.sig = sig;
  const prev = beside(p, -1);
  const next = beside(p, 1);
  const cover = (k: string) => {
    const c = s.looks.get(k)?.covers[0];
    return c ? `<img src="${esc(c)}" alt="" draggable="false" />` : icon("folder");
  };
  const count = (k: string) => {
    const n = s.looks.get(k)?.n;
    return n === undefined ? "" : `<small>${n.toLocaleString()}</small>`;
  };
  const side = (e: Item | null, d: string) =>
    e
      ? `<button type="button" class="gn-side" data-go="${esc(e.key)}" title="${d === "prev" ? "Previous folder (⌥←)" : "Next folder (⌥→)"}">${d === "prev" ? icon("chevLeft") : ""}<span>${esc(e.name)}</span>${d === "next" ? icon("chevRight") : ""}</button>`
      : "";
  const chips = dirs
    .slice(0, CHIPS)
    .map(
      (e) =>
        `<button type="button" class="gn-chip" data-go="${esc(e.key)}" title="${esc(e.name)}"><span class="gn-cov">${cover(e.key)}</span>${esc(e.name)}${count(e.key)}</button>`,
    )
    .join("");
  const more = dirs.length > CHIPS ? `<button type="button" class="gn-more">+${dirs.length - CHIPS}</button>` : "";
  bar.innerHTML = `${side(prev, "prev")}<button type="button" class="gn-here" title="Folders beside and inside (⌥↑ ⌥↓)" aria-haspopup="menu">${icon("folder")}<span>${esc(nameOf(p, p.cwd) || "Top")}</span><small>${esc(plural(p.view.length, "picture"))}</small>${icon("chevDown")}</button>${side(next, "next")}
    ${dirs.length ? `<span class="gn-subs">${chips}${more}</span>` : `<span class="gn-subs"></span>`}
    <button type="button" class="gn-info${detailsOn ? " on" : ""}" title="Show details (I)" aria-pressed="${detailsOn}">${icon("info")}</button>`;
  // What comes later: the folders beside (the parent's listing), then counts and covers.
  const redraw = () => ((s.sig = ""), renderBar(p, bar, detailsOn));
  const parent = parentOf(p);
  if (!s.sibs && parent !== null)
    void listing(p, parent, true).then((items) => {
      if (state(p) !== s || !items) return;
      s.sibs = items.filter((e) => e.dir).sort(byName);
      const i = s.sibs.findIndex((e) => e.key === p.cwd);
      const near = s.sibs.slice(Math.max(0, i - 3), i + 4).map((e) => e.key);
      void look(p, near, redraw);
      redraw();
    });
  void look(
    p,
    dirs.slice(0, CHIPS).map((e) => e.key),
    redraw,
  );
}

/** The ▾ menu: up a level, the folders beside, the folders inside, with covers and counts. */
export function openFolderMenu(p: Pane, anchor: HTMLElement) {
  const s = state(p);
  const parent = parentOf(p);
  const row = (e: Item, here = false): MenuItem => {
    const l = s.looks.get(e.key);
    return {
      label: e.name,
      img: l?.covers[0],
      icon: "folder",
      sub: l ? plural(l.n, "picture") : undefined,
      checked: here,
      run: () => (here ? undefined : p.go(e.key)),
    };
  };
  const items: MenuItem[] = [];
  if (parent !== null)
    items.push({
      label: nameOf(p, parent) || "Top",
      sub: "Up a level",
      icon: "arrowUp",
      badge: "⌥↑",
      run: () => p.up(),
    });
  if (s.sibs?.length) {
    items.push({ sep: true }, { header: `In ${nameOf(p, parent) || "Top"}` });
    for (const e of s.sibs.slice(0, 60)) items.push(row(e, e.key === p.cwd));
  }
  const dirs = subs(p);
  if (dirs.length) {
    items.push({ sep: true }, { header: `Inside ${nameOf(p, p.cwd) || "Top"}` });
    for (const e of dirs.slice(0, 60)) items.push(row(e));
  }
  if (items[0] && "sep" in items[0]) items.shift();
  closeMenu();
  openMenu(anchor, items, { width: 280 });
  // Covers of the folders listed in the menu, for the next time it opens.
  void look(
    p,
    [...(s.sibs ?? []), ...dirs].slice(0, 40).map((e) => e.key),
    () => {},
  );
}

/** A folder with no pictures of its own: its folders as covers on the stage (`fill` adds covers later). */
export function folderCards(p: Pane, stage: HTMLElement) {
  const s = state(p);
  const dirs = subs(p).slice(0, 24);
  const others = p.entries.filter((e) => !e.dir && !isMedia(e)).length;
  const card = (e: Item) => {
    const l = s.looks.get(e.key);
    const cov = l?.covers.length
      ? l.covers.map((c) => `<img src="${esc(c)}" alt="" draggable="false" />`).join("")
      : `<span class="gc-ico">${icon("folder")}</span>`;
    return `<button type="button" class="gcard" data-go="${esc(e.key)}" title="${esc(e.name)}"><span class="gc-cov n${l?.covers.length ?? 0}">${cov}</span><b>${esc(e.name)}</b><small>${l ? esc(plural(l.n, "picture")) : "&nbsp;"}</small></button>`;
  };
  const note = others
    ? `<span class="hint">${esc(plural(others, "other file"))} here · <button type="button" class="linkish" data-list>View as List</button></span>`
    : "";
  stage.innerHTML = dirs.length
    ? `<div class="gcards"><p class="hint">No pictures or videos in this folder. Open one inside:</p>${dirs.map(card).join("")}${note ? `<p>${note}</p>` : ""}</div>`
    : `<div class="gcards empty"><p><b>No pictures or videos here</b></p>${note ? `<p>${note}</p>` : ""}</div>`;
  const id = stage.dataset.id;
  void look(
    p,
    dirs.map((e) => e.key),
    () => stage.dataset.id === id && folderCards(p, stage),
  );
}
