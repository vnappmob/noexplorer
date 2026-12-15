// Folder tree: the side tree of an expanded side (tabs.ts) and the ↑ button's dropdown. Every listing
// records the folder's subfolders (folders only, in memory, per local disk or remote account +
// bucket), so the tree grows as you browse; a folder that hasn't been listed yet still shows a ▸,
// and opening it lists it right there (a spinner while it loads, no ▸ once it turns out empty).
//
// It behaves like the folder trees people know (Finder's column of folders, Explorer's navigation
// pane, WAI-ARIA's tree pattern): one Tab stop, ↑ ↓ Home End move, → opens or goes to the first
// subfolder, ← closes or goes to the parent, ↵ / Space open the folder, typing jumps by name.
// Clicking a name opens the folder (which unfolds it); clicking its chevron only folds or unfolds it. Files dragged
// onto a row drop into that folder, and holding there for 600 ms unfolds it (dnd.ts).
//
// What the tree knows (each root's folders, and the folders unfolded by hand) is also kept on disk
// (IndexedDB `trees`, one record per root, the newest `SAVE_MAX` listings), so after a launch the
// tree is as you left it, not just the way to the last folder. Removing an account forgets its trees.

import { invoke } from "./ipc";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { showFolderMenu } from "./menu";
import { app, isSample } from "./state";
import type { Drive, Item, LocalListing } from "./types";
import { DRIVES, esc, fmtSize, IS_WIN } from "./util";
import { driveIcon, placeOf } from "./files";

/** `h`: hidden by the system or a dot name (this computer only): left out unless hidden files are shown. */
export type Folder = { name: string; path: string; h?: true };

/** Folders recorded per root, at most this many listings (oldest forgotten first). */
const MAX = 5000;
const cache = new Map<string, Map<string, Folder[]>>();
/** Bumped whenever something the tree shows changes (a listing, a fold, a load), so it redraws. */
let ver = 0;

const trim = (s: string) => s.replace(/[\\/]+$/, "");
/** The cache a pane's folders live in: the local disk, or one remote account + bucket. */
export const rootOf = (p: Pane) => (p.isRemote ? `${p.account}|${p.bucket}` : "local");
/** A path as the pane navigates to it: remote prefixes end in "/" (the bucket root is ""). */
/** The path to open for a row: a remote prefix ends in "/"; locally "" is "/" and a Windows drive's
 *  top is "C:\\" ("C:" alone would be that drive's working folder). */
const target = (p: Pane, path: string, fs = false) =>
  p.isRemote && !fs
    ? path && `${trim(path)}/`
    : path === ""
      ? "/" // the chain's name for "/" (an empty path would list Home)
      : /^[A-Za-z]:$/.test(path)
        ? `${path}\\`
        : path;

/** Folder path (no trailing slash; a remote bucket's top is "") → its subfolders, for one root.
 * Shared with the Move to picker (movepick.ts), which also fills it. */
export function known(root: string) {
  let m = cache.get(root);
  if (!m) cache.set(root, (m = new Map()));
  return m;
}
const folders = (p: Pane) => {
  hydrate(p);
  return known(rootOf(p));
};
/** A view's folders, read from disk first if this session hasn't yet (jumpmenu.ts). */
export const foldersOf = folders;

/** Remember the subfolders of `path` from one listing of it. */
export function remember(
  root: string,
  path: string,
  entries: { key: string; name: string; dir: boolean; hidden?: boolean }[],
) {
  const m = known(root);
  const k = trim(path);
  m.delete(k);
  m.set(
    k,
    entries
      .filter((e) => e.dir)
      .map((e) => ({ name: e.name, path: trim(e.key), ...(e.hidden ? { h: true as const } : {}) })),
  );
  if (m.size > MAX) m.delete(m.keys().next().value!);
  ver++;
  dirty(root);
}

/** A local listing's entries, the hidden ones marked (`LocalListing.hidden`). */
export function withHidden(l: LocalListing): Item[] {
  const h = new Set(l.hidden);
  return h.size ? l.entries.map((e) => (h.has(e.key) ? { ...e, hidden: true } : e)) : l.entries;
}

/** After every listing: remember this folder's subfolders. */
export const record = (p: Pane) => remember(rootOf(p), p.cwd, p.entries);

// ---------- folding and loading (shared by both trees) ----------

/** Folders opened (▸) or closed (▾) by hand, per root; the path you're on starts open. */
const open = new Set<string>();
const closed = new Set<string>();
const loading = new Set<string>();
const failed = new Map<string, string>();
const id = (p: Pane, path: string) => `${rootOf(p)}\u0000${path}`;

function setOpen(p: Pane, path: string, on: boolean) {
  const k = id(p, path);
  if (on) (open.add(k), closed.delete(k));
  else (open.delete(k), closed.add(k));
  ver++;
  dirty(rootOf(p));
  if (on && !folders(p).has(path)) void load(p, path);
}

/** Lists `path` without going there (only its folders are kept), then redraws. */
async function load(p: Pane, path: string) {
  const k = id(p, path);
  if (loading.has(k)) return;
  loading.add(k);
  failed.delete(k);
  ver++;
  redraw(p);
  const root = rootOf(p);
  try {
    const list = p.isRemote
      ? await invoke<Item[]>("list", { ...p.where(), prefix: target(p, path) })
      : withHidden(await invoke<LocalListing>("list_local", { path: target(p, path), hidden: app.showHidden }));
    remember(root, path, list);
  } catch (e) {
    failed.set(k, String(e));
  }
  loading.delete(k);
  ver++;
  if (rootOf(p) === root) redraw(p);
}

// ---------- kept on disk ----------

/** Listings kept per root on disk (the newest); a save waits this long for more changes. */
const SAVE_MAX = 2000;
const SAVE_MS = 1000;
type Saved = { folders: [string, Folder[]][]; open: string[] };
/** Roots read back from disk ("done") or being read ("reading"). */
const hydrated = new Map<string, "reading" | "done">();
const unsaved = new Set<string>();
let saveTimer = 0;
let db: Promise<IDBDatabase | null> | null = null;

const sampleRoot = (root: string) => root !== "local" && isSample(root.slice(0, root.indexOf("|")));

function openDb(): Promise<IDBDatabase | null> {
  db ??= new Promise((resolve) => {
    try {
      const r = indexedDB.open("trees", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("roots");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return db;
}

/** Reads a root's kept tree once, merging it under what this session already listed. */
function hydrate(p: Pane) {
  const root = rootOf(p);
  if (hydrated.has(root) || sampleRoot(root)) return;
  hydrated.set(root, "reading");
  void (async () => {
    const d = await openDb();
    const saved = d
      ? await new Promise<Saved | null>((resolve) => {
          const r = d.transaction("roots").objectStore("roots").get(root);
          r.onsuccess = () => resolve((r.result as Saved | undefined) ?? null);
          r.onerror = () => resolve(null);
        })
      : null;
    hydrated.set(root, "done");
    if (!saved) return;
    const m = known(root);
    // Older first, so this session's listings stay the newest (and win).
    const merged = new Map(saved.folders.filter(([k]) => !m.has(k)));
    for (const [k, v] of m) merged.set(k, v);
    cache.set(root, merged);
    for (const path of saved.open) {
      const k = `${root}\u0000${path}`;
      if (!closed.has(k)) open.add(k);
    }
    ver++;
    if (rootOf(p) === root) redraw(p);
  })();
}

function dirty(root: string) {
  if (sampleRoot(root)) return;
  unsaved.add(root);
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, SAVE_MS);
}

async function save() {
  const d = await openDb();
  if (!d) return;
  for (const root of [...unsaved]) {
    // Not read back yet: writing now would drop what's on disk. Try again a bit later.
    if (hydrated.get(root) === "reading") {
      saveTimer = window.setTimeout(save, SAVE_MS);
      continue;
    }
    unsaved.delete(root);
    const pre = `${root}\u0000`;
    const rec: Saved = {
      folders: [...known(root)].slice(-SAVE_MAX),
      open: [...open].filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length)),
    };
    d.transaction("roots", "readwrite").objectStore("roots").put(rec, root);
  }
}

/** An account was removed: its trees go, in memory and on disk. */
export async function forgetTrees(account: string) {
  const pre = `${account}|`;
  for (const root of [...cache.keys()]) if (root.startsWith(pre)) (cache.delete(root), hydrated.delete(root));
  for (const k of [...open]) if (k.startsWith(pre)) open.delete(k);
  const d = await openDb();
  d?.transaction("roots", "readwrite")
    .objectStore("roots")
    .delete(IDBKeyRange.bound(pre, pre + "\uffff"));
}

/** The chain from the top of the path to the current folder: the pane's breadcrumbs. */
const chainOf = (p: Pane): Folder[] => {
  const chain = p.crumbs.map((c) => ({ name: c.name, path: trim(c.path) }));
  // A remote's top has no crumb of its own: the bucket (or the account) is the tree's root.
  if (p.isRemote && chain[0]?.path !== "") chain.unshift({ name: p.bucket || p.profile()?.name || "Home", path: "" });
  return chain;
};

/** Subfolders of `path` (undefined: not listed yet), with the next folder of the chain even when
 * the listing missed it. */
function children(p: Pane, path: string, chainNext?: Folder): Folder[] | undefined {
  const listed = folders(p).get(path);
  if (!listed && !chainNext) return undefined;
  // Hidden folders recorded while they were shown go when hidden files are hidden again.
  const kids = (listed ?? []).filter((k) => !k.h || app.showHidden);
  if (chainNext && !kids.some((k) => k.path === chainNext.path)) kids.push(chainNext);
  return kids.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

// ---------- drawing ----------

/** While drawing a side tree that lists buckets: the bucket's root row gets the bucket icon. */
let bucketTop = false;
/** While drawing this computer's side tree: the Place a row sits under ("" under Drives; null in
 *  other trees). A click there tells the tree which way the user came (`placeFrom`). */
let rowTop: string | null = null;
/** This computer's pane, opened from a Place (its row in the tree): its path. The
 *  way to the folder unfolds under that Place while the folder stays inside it; otherwise under its
 *  drive, as you walk down from the disk's top. */
const placeFrom = new WeakMap<Pane, string>();

/** While drawing this computer's side tree: the icons of the drive and place rows, by path. */
let topIcons = new Map<string, string>();
/** While drawing this computer's tree: the drives by path, for their ⏏ (and free space in the pop-up). */
let driveAt = new Map<string, Drive>();
/** Drawing the pop-up (wider, so drive rows also say how much is free). */
let inPop = false;
/** Drawing this computer's drives and places while the pane shows an iPhone: one row each, nothing
 *  unfolded and nothing "here", since the tree's folder cache and current path are the phone's. */
let flat = false;
/** Drawing the Drives group: only its rows carry free space and ⏏ (a favorite can be a drive's top). */
let inDrives = false;

function row(p: Pane, n: Folder, depth: number, kids: Folder[] | undefined, expanded: boolean) {
  const here = !flat && n.path === trim(p.cwd);
  const k = id(p, n.path);
  const err = failed.get(k);
  // Not listed yet: it may have subfolders, so it gets a ▸ (unless listing it failed).
  const expandable = kids ? kids.length > 0 : !err;
  const tog = loading.has(k)
    ? `<span class="tw tree-spin">${icon("refresh")}</span>`
    : expandable
      ? `<span class="tw" data-toggle="${esc(n.path)}">${icon(expanded ? "chevDown" : "chevRight")}</span>`
      : `<span class="tw"></span>`;
  const top = bucketTop && n.path === "";
  const name = n.name || n.path || "/";
  const aria = `role="treeitem" aria-level="${depth + 1}" aria-selected="${here}"${expandable ? ` aria-expanded="${expanded}"` : ""}`;
  const ico = topIcons.get(n.path);
  const d = depth === 0 && inDrives ? driveAt.get(n.path) : undefined;
  const tail = d
    ? (inPop && d.total > 0 ? `<span class="tree-free">${esc(fmtSize(d.available))} free</span>` : "") +
      (d.eject
        ? `<span class="tree-eject" role="button" data-eject="${esc(d.path)}" title="Eject ${esc(d.name)}">${icon("eject")}</span>`
        : "")
    : "";
  return `<button type="button" class="tree-row${here ? " here" : ""}${top ? " bucket open" : ""}" ${aria} tabindex="-1" data-go="${esc(n.path)}"${rowTop === null ? "" : ` data-top="${esc(rowTop)}"`} title="${esc(err ? `${name}: ${err}` : name)}" style="--d:${depth}">${tog}${top ? `<span class="bucket-ico">${icon("bucket")}</span>` : icon(ico ?? "folder")}<span class="tn">${esc(name)}</span>${tail}</button>`;
}

function drawTree(p: Pane): string {
  const chain = chainOf(p);
  if (!chain.length) return "";
  // The top of the chain, with its siblings when its parent was listed too.
  const top = chain[0];
  const parentPath = p.isRemote ? null : trim(top.path.slice(0, top.path.length - top.name.length)) || "/";
  const tops = (parentPath && folders(p).has(parentPath) && children(p, parentPath, top)) || [top];
  return walkFrom(p, tops, 0);
}

/** Rows for `tops` and what's unfolded below them: the way to the current folder (only under the
 *  tops `follow` picks, so it unfolds once), and folders unfolded by hand. `skip`: folders left out
 *  below a top (other disks' mount points, listed as drives of their own). */
function walkFrom(
  p: Pane,
  tops: Folder[],
  depth0: number,
  follow: boolean | ((t: Folder) => boolean) = true,
  skip?: Set<string>,
  place = false,
): string {
  const chain = chainOf(p);
  const onChain = new Map(chain.map((c, i) => [c.path, i]));
  const out: string[] = [];
  const walk = (n: Folder, depth: number, followChain: boolean) => {
    if (flat) return void out.push(row(p, n, depth, [], false));
    const i = followChain ? onChain.get(n.path) : undefined;
    const kids = children(p, n.path, i !== undefined ? chain[i + 1] : undefined)?.filter((c) => !skip?.has(c.path));
    const k = id(p, n.path);
    const want = !closed.has(k) && (i !== undefined || open.has(k));
    const expanded = want && (kids === undefined ? loading.has(k) : kids.length > 0);
    out.push(row(p, n, depth, kids, expanded));
    if (want && kids) for (const c of kids) walk(c, depth + 1, followChain);
  };
  for (const t of tops) {
    if (skip) rowTop = place ? t.path : "";
    walk(t, depth0, typeof follow === "function" ? follow(t) : follow);
  }
  rowTop = null;
  return out.join("");
}

const inside = (cwd: string, t: Folder) => {
  const at = trim(cwd);
  return t.path === "" || at === t.path || at.startsWith(`${t.path}/`) || at.startsWith(`${t.path}\\`);
};

/** Where the way to the folder unfolds: under the Place the user came from while the folder is inside
 *  it, else under the drive it's deepest inside. Walking down Macintosh HD → Users → you stays under
 *  Macintosh HD; picking Downloads in Places stays under Downloads. */
function ownerOf(p: Pane, disks: Folder[], places: Folder[]): Folder | undefined {
  const from = placeFrom.get(p);
  const place = from ? places.find((t) => t.path === from && inside(p.cwd, t)) : undefined;
  if (place) return place;
  if (from) placeFrom.delete(p); // left it: the next time is by a drive again
  return disks.filter((t) => inside(p.cwd, t)).sort((a, b) => b.path.length - a.path.length)[0];
}

/** This computer's side tree (design W5/W6), like a bucket remote's: the drives on top, the one
 *  holding the folder unfolded down to it, then Home and the common folders, then cloud folders.
 *  On Windows the group's heading reads This PC, as in Explorer, and opens the page of all drives; the
 *  drives sit under it at the same depth as on macOS (maintainer, 2026-12-15: a This PC row beside the
 *  drives read as one more drive). Network shares aren't listed. */
function driveRows(p: Pane): string {
  const drives = p.drives.filter((d) => d.kind !== "network");
  const places = p.roots.filter((r) => !/^💽/u.test(r.name));
  driveAt = new Map(drives.map((d) => [trim(d.path), d]));
  flat = p.onDevice;
  topIcons = new Map([
    ...drives.map((d) => [trim(d.path), driveIcon(d)] as [string, string]),
    ...places.map((r) => [trim(r.path), placeOf(r).icon] as [string, string]),
  ]);
  // Paths as the chain has them (trimmed: "/" is "", "C:\\" is "C:"), so the way to the folder unfolds.
  const asFolder = (name: string, path: string) => ({ name, path: trim(path) });
  const disks = drives.map((d) => asFolder(d.name, d.path));
  const head = (t: string, n?: number) =>
    `<div class="tree-head" aria-hidden="true">${esc(t)}${n !== undefined ? `<span>${n}</span>` : ""}</div>`;
  const folders = places.filter((r) => !placeOf(r).cloud).map((r) => asFolder(placeOf(r).label, r.path));
  const cloud = places.filter((r) => placeOf(r).cloud).map((r) => asFolder(placeOf(r).label, r.path));
  // Favorites (★ in the path bar) after Places, design F7; a folder reached from one unfolds under it.
  const favs = treeHooks.favorites().map((f) => asFolder(f.name, f.path));
  for (const f of favs) if (!topIcons.has(f.path)) topIcons.set(f.path, "star");
  const owner = ownerOf(p, disks, [...folders, ...favs, ...cloud]);
  const mine = (t: Folder) => t === owner;
  // A disk mounted inside another (/Volumes/Card) is its own drive row, never a folder of the startup disk.
  const mounts = new Set(disks.map((d) => d.path).filter(Boolean));
  let out = IS_WIN
    ? `<button type="button" class="tree-head pc${p.cwd === DRIVES ? " here" : ""}" tabindex="-1" data-go="${DRIVES}" title="All drives">This PC<span>${disks.length}</span></button>`
    : head("Drives", disks.length);
  inDrives = true;
  out += walkFrom(p, disks, 0, mine, mounts);
  inDrives = false;
  if (folders.length) out += head("Places") + walkFrom(p, folders, 0, mine, mounts, true);
  if (favs.length) out += head("Favorites") + walkFrom(p, favs, 0, mine, mounts, true);
  if (cloud.length) out += head("Cloud") + walkFrom(p, cloud, 0, mine, mounts, true);
  topIcons = new Map();
  driveAt = new Map();
  flat = false;
  return out;
}

function drawFound(p: Pane, q: string): string {
  const s = q.toLowerCase();
  const seen = new Map<string, Folder>();
  for (const kids of folders(p).values())
    for (const k of kids) if (k.name.toLowerCase().includes(s)) seen.set(k.path, k);
  const hits = [...seen.values()].sort((a, b) => a.path.length - b.path.length).slice(0, 100);
  if (!hits.length) return `<p class="tree-empty">No folder you've opened matches “${esc(q)}”.</p>`;
  return hits
    .map(
      (n) =>
        `<button type="button" class="tree-row found" role="treeitem" aria-level="1" tabindex="-1" data-go="${esc(n.path)}"><span class="tw"></span>${icon("folder")}<span class="tn">${esc(n.name)}<small>${esc(n.path)}</small></span></button>`,
    )
    .join("");
}

// ---------- keyboard (both trees) ----------

const rowsIn = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>(".tree-row:not(.add)")];
let typed = "";
let typedAt = 0;

/** One Tab stop: the focused row, else the current folder, else the first row. */
function rove(box: HTMLElement, focus?: HTMLElement | null) {
  const rows = rowsIn(box);
  const to = focus ?? rows.find((r) => r.classList.contains("here")) ?? rows[0];
  for (const r of rows) r.tabIndex = r === to ? 0 : -1;
  return to;
}
function focusRow(box: HTMLElement, r: HTMLElement | undefined) {
  if (!r) return;
  rove(box, r);
  r.focus({ preventScroll: true });
  r.scrollIntoView({ block: "nearest" });
}

/** The tree keys on a focused row. `act` opens a folder or a bucket; returns whether the key was used. */
function treeKey(ev: KeyboardEvent, box: HTMLElement, p: Pane, act: (r: HTMLElement) => void): boolean {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  const rows = rowsIn(box);
  const r = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".tree-row");
  const i = r ? rows.indexOf(r) : -1;
  if (i < 0) return false;
  const level = (x: HTMLElement) => Number(x.getAttribute("aria-level") || 1);
  const exp = r!.getAttribute("aria-expanded");
  switch (ev.key) {
    case "ArrowDown":
      focusRow(box, rows[i + 1]);
      return true;
    case "ArrowUp":
      focusRow(box, rows[i - 1]);
      return true;
    case "Home":
      focusRow(box, rows[0]);
      return true;
    case "End":
      focusRow(box, rows[rows.length - 1]);
      return true;
    case "ArrowRight":
      if (exp === "false") toggle(p, r!, true);
      else if (exp === "true" && rows[i + 1] && level(rows[i + 1]) > level(r!)) focusRow(box, rows[i + 1]);
      return true;
    case "ArrowLeft": {
      if (exp === "true") return (toggle(p, r!, false), true);
      const up = rows
        .slice(0, i)
        .reverse()
        .find((x) => level(x) < level(r!));
      focusRow(box, up);
      return true;
    }
    case "Enter":
    case " ":
      act(r!);
      return true;
    case "ContextMenu":
    case "F10": {
      if (ev.key === "F10" && !ev.shiftKey) return false;
      const b = r!.getBoundingClientRect();
      folderMenu(p, r!, b.left + 24, b.bottom);
      return true;
    }
  }
  // Type to jump: the next row whose name starts with what was typed (letters within 0.8 s add up).
  if (ev.key.length === 1 && ev.key !== " ") {
    const now = Date.now();
    typed = now - typedAt < 800 ? typed + ev.key.toLowerCase() : ev.key.toLowerCase();
    typedAt = now;
    const name = (x: HTMLElement) => (x.querySelector(".tn")?.textContent ?? "").toLowerCase();
    const order = [...rows.slice(i + (typed.length > 1 ? 0 : 1)), ...rows.slice(0, i)];
    focusRow(
      box,
      order.find((x) => name(x).startsWith(typed)),
    );
    return true;
  }
  return false;
}

/** Folds or unfolds the row's folder (a bucket row: opens that bucket). */
function toggle(p: Pane, r: HTMLElement, on: boolean) {
  const bucket = r.dataset.bucket;
  if (bucket !== undefined) return void (on && treeHooks.selectBucket(p, bucket));
  const path = r.dataset.go;
  if (path === undefined) return;
  setOpen(p, path, on);
  redraw(p);
}

/** The tree is redrawn from scratch: which row had the focus (its folder or bucket), to focus it again. */
function focusedRow(box: HTMLElement) {
  const r = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".tree-row");
  if (!r || !box.contains(r)) return null;
  return r.dataset.go !== undefined
    ? `[data-go="${CSS.escape(r.dataset.go)}"]`
    : r.dataset.bucket !== undefined
      ? `[data-bucket="${CSS.escape(r.dataset.bucket)}"]`
      : null;
}
function restoreFocus(box: HTMLElement, sel: string | null) {
  const r = rove(box, sel ? box.querySelector<HTMLElement>(`.tree-row${sel}`) : null);
  if (sel) r?.focus({ preventScroll: true });
}

// ---------- right-click (both trees) ----------

const parentOf = (p: Pane, path: string) =>
  p.isRemote
    ? path.includes("/")
      ? path.slice(0, path.lastIndexOf("/"))
      : ""
    : trim(path.replace(/[\\/][^\\/]*$/, "")) || "/";

/** The folder menu for a row (menu.ts), with the row marked while it's open. The folder you're in, the
 * ones above it and a disk's or bucket's top can't be deleted from the tree. */
function folderMenu(p: Pane, r: HTMLElement, x: number, y: number) {
  const path = r.dataset.go;
  if (path === undefined) return;
  const cwd = trim(p.cwd);
  const sep = p.isRemote ? "/" : cwd.includes("\\") ? "\\" : "/";
  const above = path === cwd || cwd.startsWith(path.endsWith(sep) ? path : path + sep);
  const top = path === "" || parentOf(p, path) === path || r.getAttribute("aria-level") === "1";
  const name = r.querySelector(".tn")?.textContent ?? path;
  const item: Item = { key: target(p, path), name, size: 0, modified: null, dir: true };
  showFolderMenu(p, item, x, y, above || top, (act) => {
    if (act === "delete" || act === "delete-now") void load(p, parentOf(p, path));
  });
  r.classList.add("ctx");
  const m = document.getElementById("ctx")!;
  const watch = new MutationObserver(() => {
    if (m.hidden) (r.classList.remove("ctx"), watch.disconnect());
  });
  watch.observe(m, { attributes: true, attributeFilter: ["hidden"] });
}

function onContext(ev: MouseEvent, p: Pane, box: HTMLElement) {
  const r = (ev.target as HTMLElement).closest<HTMLElement>(".tree-row[data-go]");
  if (!r) return;
  ev.preventDefault();
  ev.stopPropagation(); // not the pane's own menu
  focusRow(box, r);
  folderMenu(p, r, ev.clientX, ev.clientY);
}

// ---------- the dropdown (↑) ----------

let pane: Pane | null = null;
let anchor: HTMLElement | null = null;

function pop() {
  let el = document.getElementById("tree-pop");
  if (!el) {
    el = document.createElement("div");
    el.id = "tree-pop";
    el.className = "tree-pop";
    el.hidden = true;
    el.innerHTML = `<label class="menu-search">${icon("search")}<input id="tree-q" placeholder="Find a folder you've opened…" spellcheck="false" autocomplete="off" /></label><div id="tree-rows" role="tree" aria-label="Folders"></div>`;
    document.body.append(el);
    el.querySelector("#tree-q")!.addEventListener("input", draw);
    el.addEventListener("click", onPopClick);
    el.addEventListener("contextmenu", (ev) => pane && onContext(ev, pane, document.getElementById("tree-rows")!));
    el.addEventListener("keydown", onPopKey);
  }
  return el;
}

function draw() {
  if (!pane) return;
  const box = document.getElementById("tree-rows")!;
  const had = focusedRow(box);
  const q = (document.getElementById("tree-q") as HTMLInputElement).value.trim();
  box.innerHTML = q ? drawFound(pane, q) : fullLocal(pane) ? popLocal(pane) : drawTree(pane);
  restoreFocus(box, had);
}

/** This computer's side (design W7): the pop-up is the whole tree, as on an expanded side: drives,
 *  places, cloud, then devices and a way to add a NAS on the remote side. */
const fullLocal = (p: Pane) => !p.onRight && p.drives.length > 0;

function popLocal(p: Pane): string {
  inPop = true;
  let out = driveRows(p);
  inPop = false;
  const devs = treeHooks.devices();
  if (devs.length)
    out +=
      `<div class="tree-head" aria-hidden="true">Devices</div>` +
      devs
        .map(
          (d) =>
            `<button type="button" class="tree-row${d.here ? " here" : ""}${d.off ? " off" : ""}" role="treeitem" aria-level="1" aria-selected="${d.here}" tabindex="-1" data-place="${esc(d.place)}" title="${esc(d.sub)}" style="--d:0"><span class="tw"></span>${icon("phone")}<span class="tn">${esc(d.label)}</span></button>`,
        )
        .join("");
  return (
    out +
    `<button type="button" class="tree-row tree-add" tabindex="-1" data-act="add-nas"><span class="tw"></span>${icon("plus")}<span class="tn">Add a NAS or server as remote…</span></button>`
  );
}

export function closeTree() {
  const el = document.getElementById("tree-pop");
  if (el) el.hidden = true;
  anchor?.setAttribute("aria-expanded", "false");
  pane = anchor = null;
}

export function openTree(p: Pane, button: HTMLElement) {
  if (pane === p && !pop().hidden) return closeTree();
  pane = p;
  anchor = button;
  for (const c of chainOf(p)) closed.delete(id(p, c.path)); // where you are is always shown on opening
  const el = pop();
  (el.querySelector("#tree-q") as HTMLInputElement).value = "";
  draw();
  el.hidden = false;
  button.setAttribute("aria-expanded", "true");
  const r = button.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`;
  el.style.top = `${r.bottom + 6}px`;
  el.style.maxHeight = `${Math.max(160, innerHeight - r.bottom - 24)}px`;
  // The current folder in the middle; typing goes straight to the filter (↓ moves into the tree).
  const here = el.querySelector<HTMLElement>(".tree-row.here");
  if (here) el.scrollTop = here.offsetTop - el.clientHeight / 2;
  (el.querySelector("#tree-q") as HTMLElement).focus({ preventScroll: true });
}

/** `fs`: a row of this computer's drives / places tree, a path on the disk even while the pane shows
 *  an iPhone (whose own paths would otherwise take "/" as the phone's top). */
function goTo(p: Pane, path: string, fs = false) {
  if (fs && p.onDevice) return void p.go(target(p, path, true));
  if (path !== trim(p.cwd)) p.go(target(p, path, fs));
}

function onPopClick(ev: MouseEvent) {
  if (!pane) return;
  const t = ev.target as HTMLElement;
  const p = pane;
  const ej = t.closest<HTMLElement>("[data-eject]");
  if (ej) return (closeTree(), void treeHooks.eject(ej.dataset.eject!));
  const pc = t.closest<HTMLElement>(".tree-head[data-go]");
  if (pc) return (closeTree(), goTo(p, pc.dataset.go!, true));
  const r = t.closest<HTMLElement>(".tree-row");
  if (!r) return;
  if (t.closest("[data-toggle]")) return toggle(p, r, r.getAttribute("aria-expanded") !== "true");
  if (r.dataset.act === "add-nas") return (closeTree(), void treeHooks.addNas());
  if (r.dataset.place !== undefined) return (closeTree(), void p.go(r.dataset.place));
  const go = r.dataset.go;
  if (go === undefined) return;
  cameBy(p, r);
  closeTree();
  goTo(p, go, r.dataset.top !== undefined);
}

/** Which way the user came: a row under a Place keeps the tree there, one under a drive there. */
function cameBy(p: Pane, r: HTMLElement) {
  if (r.dataset.top === undefined) return;
  if (r.dataset.top) placeFrom.set(p, r.dataset.top);
  else placeFrom.delete(p);
}

function onPopKey(ev: KeyboardEvent) {
  if (!pane) return;
  const box = document.getElementById("tree-rows")!;
  const rows = rowsIn(box);
  if (ev.key === "Escape") return (ev.preventDefault(), anchor?.focus(), closeTree());
  // From the filter box: ↓ goes to the current folder (or the first match), ↵ opens the first match.
  // The panes' own keys (arrows, type-to-select) stay out of the dropdown.
  const used = () => (ev.preventDefault(), ev.stopPropagation());
  if (!box.contains(document.activeElement)) {
    if (ev.key === "Enter") return (used(), rows[0]?.click());
    if (ev.key === "ArrowDown") {
      used();
      focusRow(box, rows.find((r) => r.classList.contains("here")) ?? rows[0]);
    }
    return;
  }
  const p = pane;
  if (treeKey(ev, box, p, (r) => r.click())) used();
}

// ---------- the side tree (an expanded side, tabs.ts) ----------
//
// On a remote with buckets the tree's top level is the buckets (v2, comments 2026-12-06): the open
// bucket unfolds in place, the others stay folded; picking another bucket folds the one before.

const sideSig = new WeakMap<HTMLElement, string>();
const sideEl = new WeakMap<Pane, HTMLElement>();

/** What the side tree asks of the bucket picker (settings.ts fills these in, main.ts). */
export const treeHooks = {
  selectBucket: (_p: Pane, _name: string): unknown => undefined,
  newBucket: (_p: Pane): unknown => undefined,
  canNewBucket: (_p: Pane): boolean => false,
  /** This computer's side (drives.ts): eject a drive, add a NAS as a remote, iPhones / iPads by cable. */
  eject: (_path: string): unknown => undefined,
  addNas: (): unknown => undefined,
  devices: (): { label: string; sub: string; place: string; here: boolean; off: boolean }[] => [],
  /** This computer's favorites (favorites.ts), for the group after Places. */
  favorites: (): { name: string; path: string }[] => [],
};

// A star added or removed: the trees show the Favorites group again.
addEventListener("favorites-changed", (ev) => {
  ver++;
  const p = (ev as CustomEvent<Pane>).detail;
  if (p) redraw(p);
});

/** The view's account has buckets (the bucket box shows): the side tree lists them on top. */
const listsBuckets = (p: Pane) => p.isRemote && p.el.classList.contains("has-buckets");

function bucketRows(p: Pane): string {
  const azure = p.profile()?.kind === "azure";
  const head = `<div class="tree-head" aria-hidden="true">${azure ? "Containers" : "Buckets"}<span>${p.buckets.length}</span></div>`;
  bucketTop = true;
  const rows = p.buckets
    .map((b) =>
      b.name === p.bucket
        ? drawTree(p)
        : `<button type="button" class="tree-row bucket" role="treeitem" aria-level="1" aria-selected="false" aria-expanded="false" tabindex="-1" data-bucket="${esc(b.name)}" title="${esc(b.name)}" style="--d:0"><span class="tw" data-toggle>${icon("chevRight")}</span><span class="bucket-ico">${icon("bucket")}</span><span class="tn">${esc(b.name)}</span></button>`,
    )
    .join("");
  bucketTop = false;
  const add = treeHooks.canNewBucket(p)
    ? `<button type="button" class="tree-row add" data-new-bucket="1" tabindex="-1" style="--d:0"><span class="tw"></span>${icon("plus")}<span class="tn">${azure ? "New container…" : "New bucket…"}</span></button>`
    : "";
  return head + rows + add;
}

/** Redraws whichever trees show `p`'s folders (after a load or a fold). */
function redraw(p: Pane) {
  const el = sideEl.get(p);
  if (el?.isConnected && p.el.classList.contains("with-tree")) sideTree(p, el);
  if (pane === p) draw();
}

function bindSide(p: Pane, el: HTMLElement) {
  el.setAttribute("role", "tree");
  el.setAttribute("aria-label", p.isRemote ? "Folders on this account" : "Folders on this computer");
  const act = (r: HTMLElement) => {
    const bucket = r.dataset.bucket;
    if (bucket !== undefined) return void treeHooks.selectBucket(p, bucket);
    if (r.dataset.newBucket) return void treeHooks.newBucket(p);
    cameBy(p, r);
    if (r.dataset.go !== undefined) goTo(p, r.dataset.go, r.dataset.top !== undefined);
  };
  el.addEventListener("contextmenu", (ev) => onContext(ev, p, el));
  el.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const pc = t.closest<HTMLElement>(".tree-head[data-go]");
    if (pc) return goTo(p, pc.dataset.go!, true);
    const ej = t.closest<HTMLElement>("[data-eject]");
    if (ej) return void treeHooks.eject(ej.dataset.eject!);
    const r = t.closest<HTMLElement>(".tree-row");
    if (!r) return;
    // WebKit doesn't focus a clicked button: do it, so the arrow keys work in the tree from here.
    focusRow(el, r);
    if (t.closest("[data-toggle]")) return toggle(p, r, r.getAttribute("aria-expanded") !== "true");
    act(r);
  });
  el.addEventListener("keydown", (ev) => {
    if (treeKey(ev, el, p, act)) {
      ev.preventDefault();
      ev.stopPropagation(); // the panes' own arrows and type-to-select stay out of it
    }
  });
}

/** Draws `p`'s folder tree into `el` (the pane's aside), when something it shows changed. */
export function sideTree(p: Pane, el: HTMLElement) {
  const withBuckets = listsBuckets(p);
  const sig = `${rootOf(p)}|${p.cwd}|${ver}|${withBuckets ? p.buckets.map((b) => b.name).join("/") : ""}|${p.isRemote ? "" : p.drives.map((d) => d.path).join("/")}`;
  if (sideSig.get(el) === sig) return;
  sideSig.set(el, sig);
  if (!el.dataset.bound) {
    el.dataset.bound = "1";
    sideEl.set(p, el);
    bindSide(p, el);
  }
  const had = focusedRow(el);
  const where = `${rootOf(p)}|${p.cwd}`;
  const moved = el.dataset.cwd !== where;
  el.dataset.cwd = where;
  // Going somewhere unfolds the way there; folding a folder on the way stays folded until then.
  if (moved) for (const c of chainOf(p)) closed.delete(id(p, c.path));
  el.innerHTML = withBuckets
    ? bucketRows(p)
    : !p.isRemote && p.drives.length
      ? driveRows(p)
      : drawTree(p) || `<p class="tree-empty">Folders you open show here.</p>`;
  restoreFocus(el, had);
  if (moved) el.querySelector<HTMLElement>(".tree-row.here")?.scrollIntoView({ block: "nearest" });
}

// ---------- drops (dnd.ts) ----------

/** The folder a side-tree row stands for, as a drop target: its pane and the path to drop into. */
export function treeDropAt(el: Element | null, paneOf: (el: Element | null) => Pane | null) {
  const r = el?.closest<HTMLElement>(".side-tree .tree-row[data-go]");
  const p = r && paneOf(r.closest(".pane"));
  return r && p ? { pane: p, dir: target(p, r.dataset.go!), el: r } : null;
}

/** Holding a drag over a folded row unfolds it (the same 600 ms as the path bar's "…"). */
export function unfoldHeld(r: HTMLElement, paneOf: (el: Element | null) => Pane | null) {
  const p = paneOf(r.closest(".pane"));
  if (p && r.getAttribute("aria-expanded") === "false") toggle(p, r, true);
}

/** ↑ opens the tree (⌘↑, Backspace and the ← button go up). */
export function bindTree(p: Pane) {
  const up = p.q<HTMLButtonElement>(".up"); // markup: tree icon, "Folder tree" (index.html)
  up.onclick = () => openTree(p, up);
}

document.addEventListener("mousedown", (ev) => {
  const el = document.getElementById("tree-pop");
  if (!el || el.hidden) return;
  const t = ev.target as globalThis.Node;
  if (!el.contains(t) && !anchor?.contains(t)) closeTree();
});
