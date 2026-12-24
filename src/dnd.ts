// Drag & drop.
//
// 1. In-app drag between panes uses plain mouse events, NOT HTML5 drag & drop: on Windows,
//    Tauri's native file-drop handler (needed for #2) disables HTML5 DnD inside the webview.
//    See ADR-003.
// 2. Files dragged in from Finder / Explorer arrive via Tauri's `onDragDropEvent` with
//    absolute paths; dropping them on a remote view uploads them, on the left pane moves them.
// 3. Dragging out to other apps (a browser's upload box, Finder…): when an in-app drag leaves the
//    window with the button down, dragout.rs takes over with a native drag session (macOS and
//    Linux so far, ADR-053). Remote files are downloaded to a temp folder first. On Linux that drag
//    can come back over our own window, as a drop from the OS (2): `outside` knows it's ours.
//
// 4. Drags to another NoExplorer window (experimental "windows", windows.rs): the source window
//    keeps the mouse while the button is down. Past its edge it asks the backend which window is
//    under the pointer and relays "over" / "leave" / "drop" to it as "xdrag" events; that window
//    highlights its drop target and, on drop, copies (or, local to local, moves) like a drop
//    between panes. Over no window, the drag goes out to other apps as in 3.
//
// What a drop does (design F4, Q19): same disk = move, another disk = copy, between this computer and
// a remote (or two accounts) = copy. ⌥ forces a copy and ⇧ a move on every platform; the OS habits
// work too (Ctrl copies on Windows, ⌘ moves on macOS). The ghost says which. Into the folder the
// items are already in: nothing, or with ⌥ a duplicate. Holding over a folder row for 600 ms opens it.
//
// Drop targets: a folder row, a breadcrumb, or anywhere else in the pane (= its current folder).
// "…" in the path bar opens its list of folded levels after 600 ms; its rows are drop targets too.

import { invoke } from "./ipc";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { copyLocal, transfer } from "./actions";
import { copyWithin, duplicateItems, moveItems } from "./fileops";
import { closeFolded, folded, foldedOpen, openFolded, type Pane } from "./pane";
import { local, paneOf } from "./panes";
import { collapsedTab, expand, paneOfTab } from "./tabs";
import { ltabAt, selectTab } from "./localtabs";
import { treeDropAt, unfoldHeld } from "./tree";
import { activeProfile, profileOf } from "./state";
import type { Item } from "./types";
import { icon } from "./icons";
import { $, esc, fail, fmtSize, listenHere, plural, toast } from "./util";

type DropTarget = { pane: Pane; dir: string; el: Element | null };

function dropTargetAt(x: number, y: number): DropTarget | null {
  const el = document.elementFromPoint(x, y);
  // A row of the "…" menu (it lives outside the pane, in #popover).
  const mi = el?.closest<HTMLElement>("#popover .mi[data-i]");
  if (mi && folded.pane && foldedOpen()) {
    const dir = folded.paths[+mi.dataset.i!];
    return dir === undefined ? null : { pane: folded.pane, dir, el: mi };
  }
  // Another tab of this computer (W4): drops go into its folder.
  const lt = ltabAt(el);
  if (lt) return { pane: local, dir: lt.path, el: lt.el };
  // A tab (v2, V4): drops go into the folder its side shows.
  const tabPane = paneOfTab(el);
  if (tabPane) return { pane: tabPane, dir: tabPane.cwd, el: el!.closest(".tab-seg") ?? el!.closest(".side-tab") };
  const paneEl = el?.closest<HTMLElement>(".pane");
  if (!paneEl) return null;
  const pane = paneOf(paneEl);
  if (!pane) return null;
  // A folder in the side tree.
  const tr = treeDropAt(el, paneOf);
  if (tr) return tr;
  const row = el!.closest<HTMLElement>(".row[data-dir]");
  if (row) return { pane, dir: row.dataset.dir!, el: row };
  const crumb = el!.closest<HTMLElement>(".crumb[data-p]");
  if (crumb) return { pane, dir: crumb.dataset.p!, el: crumb };
  // "…": the deepest folded level (hovering opens the list, see highlight).
  const ell = el!.closest<HTMLElement>(".crumb.ell");
  if (ell) {
    const deepest = (JSON.parse(ell.dataset.levels || "[]") as [string, string][])[0];
    if (deepest) return { pane, dir: deepest[1], el: ell };
  }
  return { pane, dir: pane.cwd, el: null };
}

type Op = "move" | "copy" | "dup";
const IS_WIN = navigator.userAgent.includes("Windows");
const IS_MAC_UA = navigator.userAgent.includes("Mac");
const tr = (p: string) => p.replace(/[\\/]+$/, "");

/** The disk a local path is on: the longest drive path above it ("" when unknown). */
function diskOf(path: string) {
  const p = tr(path).toLowerCase() + "/";
  let best = "";
  for (const d of local.drives) {
    const r = tr(d.path).toLowerCase() + "/";
    if (p.replace(/\\/g, "/").startsWith(r.replace(/\\/g, "/")) && r.length > best.length) best = r;
  }
  return best;
}

/** What dropping `items` from `from` on `t` does with these modifier keys; null = nothing. */
function dropOp(
  from: Pane,
  items: Item[],
  t: DropTarget,
  ev: { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
): Op | null {
  if (t.pane !== from) return "copy";
  const into = (e: Item) =>
    tr(t.dir) === tr(e.key) || tr(t.dir).startsWith(tr(e.key) + "/") || tr(t.dir).startsWith(tr(e.key) + "\\");
  if (items.some(into)) return null;
  const parent = (k: string) => (/[\\/]/.test(tr(k)) ? tr(k).replace(/[\\/][^\\/]*$/, "") : "");
  const here = items.every((e) => parent(e.key) === tr(t.dir) || (from.isRemote && parent(e.key) + "/" === t.dir));
  const copy = ev.altKey || (IS_WIN && ev.ctrlKey && !ev.shiftKey);
  const move = ev.shiftKey || (IS_MAC_UA && ev.metaKey);
  if (here) return copy ? "dup" : null;
  if (copy) return "copy";
  if (move || from.isRemote) return "move";
  return diskOf(items[0].key) === diskOf(t.dir) ? "move" : "copy";
}

const OP_LABEL: Record<Op, string> = { move: "Move", copy: "Copy", dup: "Duplicate" };

let highlighted: Element[] = [];
let rowTimer = 0;
let rowHeld: Element | null = null;
let ellTimer = 0;
let ellAt: Element | null = null;
let tabTimer = 0;
let tabAt: Element | null = null;
let ltabTimer = 0;
let ltabHeld: Element | null = null;
let treeTimer = 0;
let treeHeld: HTMLElement | null = null;
function highlight(t: DropTarget | null) {
  highlighted.forEach((e) => e.classList.remove("drop-target", "drop-pane"));
  highlighted = [];
  // Holding over "…" for 600 ms opens its list; leaving both closes it (unless it was clicked open).
  const onEll = t?.el?.classList.contains("ell") ? t.el : null;
  const inMenu = !!t?.el?.closest("#popover");
  if (onEll !== ellAt) {
    clearTimeout(ellTimer);
    ellAt = onEll;
    if (onEll) ellTimer = window.setTimeout(() => openFolded(t!.pane, onEll as HTMLElement, true), 600);
  }
  if (!onEll && !inMenu && folded.byDrag) closeFolded();
  // Holding over a collapsed tab for 600 ms (the same beat as "…") shows both sides, so the drop
  // can go into the right folder; they stay side by side after the drag (V4).
  const onTab = collapsedTab(t?.el ?? null);
  if (onTab !== tabAt) {
    clearTimeout(tabTimer);
    tabAt = onTab;
    if (onTab) tabTimer = window.setTimeout(() => expand(""), 600);
  }
  // Held over another tab of this computer for 600 ms: that tab opens, to drop inside one of its folders.
  const onLtab = t?.el?.closest<HTMLElement>(".ltab") ?? null;
  if (onLtab !== ltabHeld) {
    clearTimeout(ltabTimer);
    ltabHeld = onLtab;
    if (onLtab) ltabTimer = window.setTimeout(() => ((ltabHeld = null), selectTab(Number(onLtab.dataset.i))), 600);
  }
  // Held over a folded folder in the side tree for 600 ms: it unfolds, to drop deeper.
  const onTree = t?.el?.closest<HTMLElement>(".side-tree .tree-row") ?? null;
  if (onTree !== treeHeld) {
    clearTimeout(treeTimer);
    treeHeld = onTree;
    if (onTree) treeTimer = window.setTimeout(() => ((treeHeld = null), unfoldHeld(onTree, paneOf)), 600);
  }
  // Held over a folder row (or tile) for 600 ms: it opens, to drop deeper (spring-loaded folders).
  const onRow = t?.el?.closest<HTMLElement>(".list .row[data-dir]") ?? null;
  if (onRow !== rowHeld) {
    clearTimeout(rowTimer);
    rowHeld = onRow;
    if (onRow) {
      const p = t!.pane;
      const dir = onRow.dataset.dir!;
      rowTimer = window.setTimeout(() => ((rowHeld = null), p.go(dir)), 600);
    }
  }
  if (!t) return;
  t.pane.el.classList.add("drop-pane");
  highlighted.push(t.pane.el);
  if (t.el) {
    t.el.classList.add("drop-target");
    highlighted.push(t.el);
  }
}

// ---------- 1. in-app drag ----------

let drag: {
  from: Pane;
  items: Item[];
  x: number;
  y: number;
  /** Becomes true once the mouse moved past the threshold. */
  active: boolean;
  /** Row to single-select on a plain click (no drag) on an already-selected row; -1 = none. */
  collapseTo: number;
  target: DropTarget | null;
  /** Left the window: handed to a native drag-out (or preparing one). */
  out: boolean;
  /** Remote items being downloaded for a drag-out, started near the window edge. */
  prep?: Promise<string[]>;
  /** Label of the other NoExplorer window under the pointer (4). */
  over?: string;
  /** What letting go does here (design F4), the keys held, the ghost's text, the last place aimed at. */
  op?: Op | null;
  mods?: { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
  label?: string;
  lastT?: DropTarget | null;
} | null = null;

const DRAG_THRESHOLD = 5;

/** Called from the row mousedown handler (main.ts) to arm a potential drag. */
export function armDrag(from: Pane, x: number, y: number, collapseTo: number) {
  const items = from.selectedItems();
  outside = null;
  if (items.length) drag = { from, items, x, y, active: false, collapseTo, target: null, out: false };
}

// ---------- 3. drag out to other apps ----------

const CAN_DRAG_OUT = /Mac|Linux/.test(navigator.userAgent);
/** Remote files are downloaded before the drag can start; past this, downloading first is better.
 *  Same limit as `dragout.rs` `DRAG_OUT_MAX`, which also counts what's inside folders. */
const DRAG_OUT_MAX = 200 * 1024 * 1024;

/** Distance from the pointer to the nearest window edge (negative outside). */
const edgeDistance = (ev: MouseEvent) =>
  Math.min(ev.clientX, ev.clientY, window.innerWidth - 1 - ev.clientX, window.innerHeight - 1 - ev.clientY);

/** The last remote items downloaded for a drag-out: dragging the same ones again starts at once
 *  (the button came up while they were downloading). Temp copies, wiped at the next launch. */
let lastPrep: { sig: string; paths: Promise<string[]> } | null = null;

/** Starts downloading a remote drag's items in the background; errors wait for the drag-out. */
function prepare(d: NonNullable<typeof drag>) {
  if (d.prep || !d.from.isRemote) return;
  // Folder sizes are usually unknown here; the backend checks the real total after listing them.
  if (d.items.reduce((s, e) => s + (e.dir ? 0 : e.size), 0) > DRAG_OUT_MAX) return;
  const where = d.from.where();
  const keys = d.items.map((e) => e.key);
  const sig = JSON.stringify([where, keys]);
  if (lastPrep?.sig !== sig) {
    const paths = invoke<string[]>("drag_out_prepare", { ...where, keys });
    lastPrep = { sig, paths };
    paths.catch(() => lastPrep?.paths === paths && (lastPrep = null));
  }
  d.prep = lastPrep!.paths;
  d.prep.catch(() => {}); // reported by dragOut, if the drag gets there
}

const RELEASED = "Let go before the drag could start: drag again, holding the button until it's over the other app";

/** The drag the system has now, in case it comes back over this window (GTK offers it to us too; AppKit
 *  is told not to): it then drops what it carried from its own pane, not files from the OS. */
let outside: { from: Pane; items: Item[]; paths: string[] } | null = null;

async function startDragOut(d: { from: Pane; items: Item[] }, paths: string[], quiet = false) {
  outside = { from: d.from, items: d.items, paths };
  try {
    await invoke("drag_out", { paths });
  } catch (e) {
    outside = null;
    if (/no longer there/.test(String(e))) lastPrep = null;
    if (/released/i.test(String(e))) !quiet && toast(RELEASED, true);
    else fail(e);
  }
}

/** The in-app drag left the window: hand it to the system so other apps can take the files. */
async function dragOut(quiet = false) {
  const d = drag;
  if (!CAN_DRAG_OUT || !d?.active || d.out) return;
  d.out = true;
  d.target = null;
  highlight(null);
  if (!d.from.isRemote) {
    endDrag();
    return startDragOut(
      d,
      d.items.map((e) => e.key),
      quiet,
    );
  }
  prepare(d);
  if (!d.prep) {
    endDrag();
    return toast(`Over ${fmtSize(DRAG_OUT_MAX)}: download first, then drag from the left pane`, true);
  }
  $("ghost").textContent = `Preparing ${d.items.length === 1 ? d.items[0].name : plural(d.items.length, "item")}…`;
  try {
    const paths = await d.prep;
    // The button came up while downloading: nothing to drag now, but the files are ready next time.
    if (drag !== d) return toast("Downloaded: drag it out again, it starts at once now", true);
    endDrag();
    await startDragOut(d, paths, quiet);
  } catch (e) {
    if (drag === d) endDrag();
    fail(e);
  }
}

let foreignAsking = false;
let foreignNext: MouseEvent | null = null;

/** Is another app's window under the pointer? One question at a time; the latest move is asked next.
 *  Yes → hand the drag to the system right there, as if the pointer had left the window. */
function askForeign(ev: MouseEvent) {
  foreignNext = ev;
  if (foreignAsking) return;
  const d = drag!;
  foreignNext = null;
  foreignAsking = true;
  invoke<boolean>("drag_foreign", { x: ev.screenX, y: ev.screenY })
    .then((yes) => {
      if (yes && drag === d && d.active && !d.out) void dragOut();
    })
    .catch(() => {})
    .finally(() => {
      foreignAsking = false;
      const next = foreignNext;
      if (next && drag === d && d.active && !d.out) askForeign(next);
    });
}

/** Points the drag at `t` (or nothing) and shows on the ghost what letting go would do. */
function aim(d: NonNullable<typeof drag>, t: DropTarget | null) {
  d.lastT = t;
  const op = t && d.mods ? dropOp(d.from, d.items, t, d.mods) : null;
  // Over the pane the items came from, only a folder (or ⌥ for a duplicate) is a target.
  const ok = !!t && !!op && (t.pane !== d.from || !!t.el || op === "dup");
  d.target = ok ? t : null;
  d.op = ok ? op : null;
  highlight(d.target);
  const label = `${d.op ? `${OP_LABEL[d.op]} ` : ""}${labelOf(d.items)}`;
  if (label !== d.label) {
    d.label = label;
    setGhost(label, d.op === "copy" || d.op === "dup" ? "copy" : iconOf(d.items));
    $("ghost").classList.toggle("op-copy", d.op === "copy" || d.op === "dup");
  }
}

/** Does what a drop between or inside panes means (design F4). */
async function drop(from: Pane, items: Item[], t: DropTarget, op: Op) {
  if (t.pane !== from) return transfer(from, items, t.dir, t.pane);
  if (op === "dup") return duplicateItems(from, items);
  if (op === "move") return moveItems(from, items, t.dir);
  return from.isRemote ? copyWithin(from, items, t.dir) : copyLocal(items, t.dir, false);
}

function endDrag() {
  document.body.classList.remove("dragging");
  $("ghost").hidden = true;
  $("ghost").classList.remove("op-copy");
  highlight(null);
  drag = null;
}

function setupInternalDrag() {
  document.addEventListener("mousemove", (ev) => {
    if (!drag || drag.out) return;
    if (drag.active) {
      // Other windows first: past the edge, ask which window is there (4); none → drag-out (3).
      // Remote files aren't downloaded ahead: the drag may well end in another NoExplorer window.
      if (edgeDistance(ev) < 0) return crossMove(ev);
      if (drag.over) crossLeave(drag);
      // Still inside our frame, but another app's window may cover it there (a mail composer
      // over this window): the webview keeps getting these moves, so ask what's on top.
      if (CAN_DRAG_OUT) askForeign(ev);
    }
    if (!drag.active) {
      if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < DRAG_THRESHOLD) return;
      drag.active = true;
      document.body.classList.add("dragging");
      setGhost(labelOf(drag.items), iconOf(drag.items));
      $("ghost").hidden = false;
    }
    const g = $("ghost");
    g.style.left = `${ev.clientX + 14}px`;
    g.style.top = `${ev.clientY + 10}px`;
    const t = dropTargetAt(ev.clientX, ev.clientY);
    drag.mods = ev;
    aim(drag, t);
  });
  // ⌥ / ⇧ pressed or let go while holding still: the ghost follows.
  const onMod = (ev: KeyboardEvent) => {
    if (!drag?.active || drag.out || !["Alt", "Shift", "Control", "Meta"].includes(ev.key)) return;
    drag.mods = ev;
    aim(drag, drag.target ?? drag.lastT ?? null);
  };
  document.addEventListener("keydown", onMod);
  document.addEventListener("keyup", onMod);
  document.addEventListener("mouseup", () => {
    if (!drag) return;
    const d = drag;
    endDrag();
    if (d.active && d.over) return crossDrop(d);
    if (d.active && d.target && d.op) void drop(d.from, d.items, d.target, d.op);
    else if (!d.active && d.collapseTo >= 0) d.from.selectIndex(d.collapseTo);
  });
  // WebKit keeps sending moves past the window edge while the button is down; this covers it if not.
  // Losing focus mid-drag is usually ⌘Tab with the button still held (Finder-style: hold, switch to
  // the app to drop on): hand the files to the system instead of dropping the drag. `drag_out`
  // refuses if the button is already up, and then the drag simply ends.
  window.addEventListener("blur", () => {
    if (drag?.over) crossLeave(drag);
    if (drag?.active && !drag.out && CAN_DRAG_OUT) return void dragOut(true);
    if (!drag?.out) endDrag();
  });
}

// ---------- 4. drags between NoExplorer windows ----------

type Hit = { label: string; x: number; y: number };
/** Where the dragged items come from, as the other window needs it (a Pane can't cross windows). */
type Source = { remote: boolean; account: string; bucket: string; cwd: string };
type XDrag = {
  phase: "over" | "leave" | "drop" | "tab" | "tabover";
  x: number;
  y: number;
  payload: { src: Source; items: Item[]; label: string; icon?: string };
};

let asking = false;
let pending: MouseEvent | null = null;

const sourceOf = (p: Pane): Source => ({ remote: p.isRemote, account: p.account, bucket: p.bucket, cwd: p.cwd });
const labelOf = (items: Item[]) => (items.length === 1 ? items[0].name : plural(items.length, "item"));
const iconOf = (items: Item[]) =>
  items.length === 1 && !items[0].dir ? "doc" : items.length === 1 ? "folder" : "copy";
/** The drag ghost: the app's own icon (never emoji) and the name, escaped. */
function setGhost(label: string, ico = "copy") {
  $("ghost").innerHTML = `${icon(ico)}<span>${esc(label)}</span>`;
}

function relay(to: string, phase: XDrag["phase"], d: NonNullable<typeof drag>, x = 0, y = 0) {
  const items = phase === "drop" ? d.items.filter((e) => !e.ghost) : [];
  const ev: XDrag = {
    phase,
    x,
    y,
    payload: { src: sourceOf(d.from), items, label: labelOf(d.items), icon: iconOf(d.items) },
  };
  invoke("xdrag", { to, ev }).catch(() => {});
}

function crossLeave(d: NonNullable<typeof drag>) {
  if (d.over) relay(d.over, "leave", d);
  d.over = undefined;
  $("ghost").hidden = false;
}

/** Outside this window with the button down: which window is under the pointer? One question at a
 * time; the latest move is asked next. */
function crossMove(ev: MouseEvent) {
  pending = ev;
  if (asking) return;
  const d = drag!;
  const e = ev;
  pending = null;
  asking = true;
  d.target = null;
  highlight(null);
  invoke<Hit | null>("window_at", { x: e.screenX, y: e.screenY })
    .then((hit) => {
      if (drag !== d || d.out) return;
      if (hit) {
        if (d.over && d.over !== hit.label) relay(d.over, "leave", d);
        d.over = hit.label;
        $("ghost").hidden = true; // the other window draws its own
        relay(hit.label, "over", d, hit.x, hit.y);
      } else {
        if (d.over) crossLeave(d);
        if (CAN_DRAG_OUT) void dragOut();
      }
    })
    .catch(() => {})
    .finally(() => {
      asking = false;
      if (pending && drag === d && !d.out) crossMove(pending);
    });
}

function crossDrop(d: NonNullable<typeof drag>) {
  // The last position the other window heard is where it drops.
  invoke("xdrag", {
    to: d.over,
    ev: {
      phase: "drop",
      x: -1,
      y: -1,
      payload: { src: sourceOf(d.from), items: d.items.filter((e) => !e.ghost), label: "" },
    },
  }).catch(fail);
  // A move between two local panes empties this folder: show it once the other window is done.
  if (!d.from.isRemote) setTimeout(() => d.from.load(true), 1200);
}

/** The window under a drag from another window: highlight, ghost, and the drop itself. */
function setupCrossDrop() {
  let at: { x: number; y: number } | null = null;
  let t: DropTarget | null = null;
  const clear = () => {
    at = null;
    t = null;
    highlight(null);
    $("ghost").hidden = true;
  };
  listenHere<XDrag>("xdrag", ({ payload: ev }) => {
    if (ev.phase === "tab" || ev.phase === "tabover") return; // a torn-off tab (tearoff.ts), not files
    if (ev.phase === "leave") return clear();
    if (ev.phase === "over") {
      at = { x: ev.x, y: ev.y };
      const hit = dropTargetAt(ev.x, ev.y);
      const src = ev.payload.src;
      // Local → local moves; anything involving a remote needs a remote view with a bucket.
      t = hit && (!hit.pane.isRemote || (!!hit.pane.profile() && !!hit.pane.bucket)) ? hit : null;
      if (t && !src.remote && !t.pane.isRemote && trim(t.dir) === trim(src.cwd)) t = null;
      highlight(t);
      const g = $("ghost");
      setGhost(ev.payload.label, ev.payload.icon);
      g.style.left = `${ev.x + 14}px`;
      g.style.top = `${ev.y + 10}px`;
      g.hidden = false;
      return;
    }
    // drop
    const target = t;
    clear();
    const { src, items } = ev.payload;
    if (!target || !items.length) return void (at && toast("Drop on a folder or a pane to copy there"));
    if (!src.remote && !target.pane.isRemote) {
      const list = movable(
        items.map((e) => e.key),
        target.dir,
      );
      if (!list.length) return toast("Already in this folder");
      return void moveDropped(list, target.dir);
    }
    // The source pane lives in the other window: transfer() needs only these fields of it.
    const from = {
      isRemote: src.remote,
      account: src.account,
      bucket: src.bucket,
      cwd: src.cwd,
      profile: () => profileOf(src.account),
      where: () => ({ account: src.account || null, bucket: src.bucket }),
    } as unknown as Pane;
    transfer(from, items, target.dir, target.pane);
  });
}

// ---------- 2. drops from the OS ----------
//
// On a remote view: upload. The left pane first opens the folder the files came from (when they
// all share one) with them selected, so the beam starts at real rows and the user sees what left.
// On the left pane: move them into its folder (or the folder row / crumb under the pointer), the
// same never-overwrite, same-disk move as in-app moves (fileops.rs), undoable with ⌘Z.

const trim = (p: string) => p.replace(/[\\/]+$/, "");
const parentDir = (p: string) => {
  const t = trim(p);
  const i = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\"));
  return i <= 0 ? t.slice(0, i + 1) || "/" : t.slice(0, i);
};
const baseName = (p: string) => trim(p).split(/[\\/]/).pop() ?? p;
const sepOf = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
const joinPath = (dir: string, name: string) => `${trim(dir) || ""}${sepOf(dir)}${name}`;

/** The one folder all `paths` are in, or null when they come from several (Finder's Recents, search). */
function sharedParent(paths: string[]) {
  const dirs = new Set(paths.map(parentDir));
  return dirs.size === 1 ? [...dirs][0] : null;
}

/** Paths that would actually move into `dir` (not the folder itself, nor something already in it). */
const movable = (paths: string[], dir: string) =>
  paths.filter(
    (p) =>
      trim(parentDir(p)) !== trim(dir) &&
      trim(p) !== trim(dir) &&
      !trim(dir).startsWith(trim(p) + "/") &&
      !trim(dir).startsWith(trim(p) + "\\"),
  );

async function uploadDropped(paths: string[], t: DropTarget) {
  const from = sharedParent(paths);
  let items: Item[] = [];
  // This computer's pane shows an iPhone: it's the destination, so it stays where it is, and the files
  // go by path from a stand-in for their folder.
  if (local.isRemote) {
    const src = { isRemote: false, onRight: false, account: "", bucket: "", cwd: from ?? "", profile: () => null };
    const list = paths.map((p) => ({ key: p, name: baseName(p), size: 0, modified: null, dir: false }));
    return transfer(src as unknown as Pane, list, t.dir, t.pane);
  }
  if (from) {
    if (trim(local.cwd) !== trim(from) || local.search) await local.go(from);
    if (trim(local.cwd) === trim(from)) items = local.selectKeys(paths);
  }
  // Rows not found (hidden files, a folder the system didn't let us list): upload by path anyway.
  const found = new Set(items.map((e) => trim(e.key)));
  for (const p of paths)
    if (!found.has(trim(p))) items.push({ key: p, name: baseName(p), size: 0, modified: null, dir: false });
  transfer(local, items, t.dir, t.pane);
}

/** Files dropped from Finder / File Explorer on this computer's side (Q19): the system's rule, a
 * move on the same disk and a copy from another one. */
async function moveDropped(paths: string[], dir: string) {
  const list = movable(paths, dir);
  if (!list.length) return toast("Already in this folder");
  // Which are folders, from their own folder's listing (the conflict question needs it).
  const from = sharedParent(list);
  const dirs = new Set<string>();
  if (from)
    await invoke<{ entries: Item[] }>("list_local", { path: from, hidden: true })
      .then((l) => l.entries.forEach((e) => e.dir && dirs.add(trim(e.key))))
      .catch(() => {});
  const items = list.map((p): Item => ({ key: p, name: baseName(p), size: 0, modified: null, dir: dirs.has(trim(p)) }));
  const same = items.filter((e) => diskOf(e.key) === diskOf(dir));
  const other = items.filter((e) => diskOf(e.key) !== diskOf(dir));
  if (same.length) await moveItems(local, same, dir);
  if (other.length) await copyLocal(other, dir, false);
  if (trim(local.cwd) === trim(dir)) local.selectKeys(list.map((p) => joinPath(dir, baseName(p))));
}

/**
 * Tauri types drop positions as physical pixels, but only Windows sends those (wry's WebView2
 * handler, `ScreenToClient`). macOS (`draggingLocation`) and Linux (GTK) send logical points, which
 * already are CSS pixels: dividing them by the Retina ratio halved them, so every drop landed up
 * and to the left (on the left pane, on a folder row above the pointer).
 */
const DROP_SCALE = () => (navigator.userAgent.includes("Windows") ? window.devicePixelRatio || 1 : 1);

/** The system doesn't pass on the keys held during its drags. */
const NO_KEYS = { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false };

async function setupOsDrop() {
  // Paths come with "enter" only; "over" carries just the position.
  let paths: string[] = [];
  await getCurrentWebview().onDragDropEvent((ev) => {
    const p = ev.payload;
    const overlay = $("drop");
    if (p.type === "leave") {
      overlay.hidden = true;
      highlight(null);
      paths = [];
      return;
    }
    if (p.type === "enter" || p.type === "drop") paths = p.paths;
    const t = dropTargetAt(p.position.x / DROP_SCALE(), p.position.y / DROP_SCALE());
    const own = outside;
    if (own && own.paths.length === paths.length && own.paths.every((x) => paths.includes(x))) {
      const op = t && dropOp(own.from, own.items, t, NO_KEYS);
      const ok = !!op && (t!.pane !== own.from || !!t!.el);
      overlay.hidden = true;
      highlight(p.type !== "drop" && ok ? t : null);
      if (p.type !== "drop") return;
      paths = [];
      outside = null;
      if (ok) void drop(own.from, own.items, t!, op!);
      return;
    }
    const up = !!t?.pane.isRemote && !!t.pane.profile() && !!t.pane.bucket;
    const mv = !!t && t.pane === local && !!t.dir && movable(paths, t.dir).length > 0;
    if (p.type === "drop") {
      overlay.hidden = true;
      highlight(null);
      const dropped = paths;
      paths = [];
      if (up) uploadDropped(dropped, t!);
      else if (mv) moveDropped(dropped, t!.dir);
      else if (t?.pane === local) toast("Already in this folder");
      return;
    }
    // enter / over
    highlight(up || mv ? t : null);
    const what = paths.length === 1 ? `“${baseName(paths[0])}”` : plural(paths.length, "item");
    $("drop-text").textContent = up
      ? `Drop to upload ${what} to ${t!.pane.profile()!.name} · ${t!.pane.bucket}/${t!.dir}`
      : mv
        ? `Drop to move ${what} to ${baseName(t!.dir) || t!.dir}`
        : t?.pane === local
          ? "Already in this folder"
          : activeProfile()
            ? "Drop on a remote view to upload, or on the left pane to move here"
            : "Add a remote account first";
    overlay.hidden = false;
  });
}

export async function setupDnd() {
  setupInternalDrag();
  setupCrossDrop();
  await setupOsDrop();
}
