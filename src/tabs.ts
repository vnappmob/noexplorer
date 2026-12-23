// The tab row (v2 rework, V1–V5): two tabs under the top bar, the first for this computer, the last
// for the top remote view. Lower remote views carry their own tab on their top edge (W3, panes.ts);
// the middle of the row holds the transfer ring (jobs.ts).
//
// - Click: work in that pane. While one side is expanded, a click on the other (collapsed) tab shows
//   both side by side again (comment on V3, 2026-12-06).
// - Double-click: expand that side to the whole window; double-click it again: both side by side.
// - Right-click: Expand / Show both, Open (or Move) to new window, Places / Switch account, Copy path.
// - Drag a tab out of the row: it tears off into a window of its own (tearoff.ts).
// - ⌃⌘← / ⌃⌘→ / ⌃⌘↓ expand left / right / show both (keyboard.ts), and the same in ⌘K.
//
// An expanded side is a full file browser: a folder tree on its outer edge (left for this computer,
// right for the remote), toggled by the tree button in the pane's line. The layout is per window
// (`wkey`, ADR-060) and survives a restart.

import { closeMenu, openMenu, type MenuItem } from "./popover";
import { active, closeView, local, MAX_VIEWS, remotes, setActive, switchTo } from "./panes";
import { addAccount, splitView } from "./settings";
import type { Pane } from "./pane";
import { sideTree } from "./tree";
import { applyDetails } from "./gallery";
import { copyPath } from "./palette";
import { $, store, wkey } from "./util";
import { newWindow } from "./windows";
import { currentTab, tabItems } from "./localtabs";

export type Side = "" | "local" | "remote";

let expanded: Side = "";

export const expandedSide = () => expanded;

const treeKey = (p: Pane) => wkey(`tree.${p.kind}`);
const treeOn = (p: Pane) => store.get(treeKey(p)) !== "0";

/** Expands one side to the whole window, or ("") shows both side by side. */
export function expand(side: Side) {
  if (side === expanded) return;
  const was = expanded;
  const before = { local: box("local"), remote: box("remote") };
  expanded = side;
  store.set(wkey("expand"), side);
  apply();
  slide(was, side, before);
  // Keep working on the side that's on screen.
  if (side === "local" && active.onRight) switchTo(local);
  if (side === "remote" && !active.onRight) switchTo(remotes[0]);
  window.dispatchEvent(new Event("resize")); // the lists measure their new size
}

const sideEl = (s: Exclude<Side, "">) => $(s === "local" ? "pane-local" : "remotes");
const box = (s: Exclude<Side, "">) => sideEl(s).getBoundingClientRect();
const still = matchMedia("(prefers-reduced-motion: reduce)");

/** Q4 (v2 rework): a 150 ms slide so you see where the other side went. Expanding grows the side
    from its old edge (a clip that opens up); coming back to both slides the returning side in.
    Off with reduced motion. Only transform / clip-path / opacity animate: no layout per frame. */
function slide(was: Side, now: Side, before: Record<Exclude<Side, "">, DOMRect>) {
  if (still.matches) return;
  const t = { duration: 150, easing: "cubic-bezier(.2,.7,.3,1)" };
  if (now) {
    const el = sideEl(now);
    const a = before[now];
    const b = el.getBoundingClientRect();
    // From the other side expanded straight to this one: it had no box, so it slides in instead.
    if (!a.width) {
      el.animate(
        [
          { transform: `translateX(${now === "local" ? -24 : 24}px)`, opacity: 0.4 },
          { transform: "none", opacity: 1 },
        ],
        t,
      );
      return;
    }
    const right = now === "local" ? Math.max(0, b.right - a.right) : 0;
    const left = now === "remote" ? Math.max(0, a.left - b.left) : 0;
    el.animate([{ clipPath: `inset(0 ${right}px 0 ${left}px)` }, { clipPath: "inset(0 0 0 0)" }], t);
  } else if (was) {
    const back: Exclude<Side, ""> = was === "local" ? "remote" : "local";
    sideEl(back).animate(
      [
        { transform: `translateX(${back === "local" ? -24 : 24}px)`, opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      t,
    );
  }
}

/** Double-click on a tab: that side alone, or back to both. */
export const toggleExpand = (side: Exclude<Side, "">) => expand(expanded ? "" : side);

function apply() {
  document.body.dataset.expand = expanded;
  $("tab-local").classList.toggle("collapsed", expanded === "remote");
  $("tab-remote").classList.toggle("collapsed", expanded === "local");
  for (const p of [local, ...remotes]) applyTree(p);
}

/** The side tree of `p`: shown when its side is expanded and the tree is on. */
function applyTree(p: Pane) {
  const mine = expanded === p.kind;
  const on = mine && treeOn(p);
  p.el.classList.toggle("expanded", mine);
  p.el.classList.toggle("with-tree", on);
  const btn = p.q<HTMLButtonElement>(".tree-btn");
  btn.classList.toggle("on", on);
  btn.setAttribute("aria-pressed", String(on));
  btn.title = on ? "Hide folder tree" : "Show folder tree";
  const aside = p.q<HTMLElement>(".side-tree");
  aside.hidden = !on;
  grip(p).hidden = !on;
  if (on) sideTree(p, aside);
  p.fitCrumbs();
  applyDetails(p); // the gallery's details: shown expanded, hidden side by side (gallery.ts)
}

// The tree's width: drag the grip on its inner edge (180–400 px), double-click for the default.
// Per window and side, like the rest of the layout.
const TREE_W = 236;
const widthKey = (p: Pane) => wkey(`treeW.${p.kind}`);

function setTreeWidth(p: Pane, w: number) {
  const px = Math.round(Math.max(180, Math.min(400, w)));
  p.el.style.setProperty("--tree-w", `${px}px`);
  return px;
}

/** The grip of `p`'s side tree, made once. */
function grip(p: Pane) {
  let g = p.el.querySelector<HTMLElement>(":scope > .tree-grip");
  if (g) return g;
  g = document.createElement("div");
  g.className = "tree-grip";
  g.title = "Drag to resize · double-click to reset";
  g.innerHTML = "<i></i>";
  p.el.append(g);
  const saved = Number(store.get(widthKey(p)));
  if (saved) setTreeWidth(p, saved);
  g.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    const aside = p.q<HTMLElement>(".side-tree");
    const w0 = aside.getBoundingClientRect().width;
    const x0 = ev.clientX;
    const dir = p.onRight ? -1 : 1; // the remote's tree is on the right: dragging left widens it
    let w = w0;
    document.body.classList.add("resizing-tree");
    const move = (e: MouseEvent) => (w = setTreeWidth(p, w0 + dir * (e.clientX - x0)));
    const up = () => {
      document.body.classList.remove("resizing-tree");
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      store.set(widthKey(p), String(w));
      p.fitCrumbs();
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
  g.addEventListener("dblclick", () => {
    store.set(widthKey(p), String(setTreeWidth(p, TREE_W)));
    p.fitCrumbs();
  });
  return g;
}

function toggleTree(p: Pane) {
  store.set(treeKey(p), treeOn(p) ? "0" : "1");
  applyTree(p);
}

/** A collapsed tab under the pointer (dnd.ts): holding a drag there opens both sides. */
export const collapsedTab = (el: Element | null) => el?.closest<HTMLElement>("#tabs .side-tab.collapsed") ?? null;

/** The pane a tab (or a segment of the remote tab) stands for. */
export function paneOfTab(el: Element | null): Pane | null {
  const seg = el?.closest<HTMLElement>(".tab-seg");
  if (seg) return remotes.find((v) => v.tab === seg) ?? null;
  const tab = el?.closest<HTMLElement>("#tabs .side-tab");
  return !tab ? null : tab.id === "tab-local" ? local : (remotes[0] ?? null);
}

function onClick(ev: MouseEvent) {
  const p = paneOfTab(ev.target as Element);
  if (!p) return;
  if (expanded && expanded !== p.kind) expand("");
  switchTo(p);
  // A remote view with no account yet is the "Add account" tab: it opens Settings → Accounts at the
  // provider step (design ref Q7). Its ▾ still opens the account menu, × still closes it.
  if (p.onRight && !p.profile() && !(ev.target as Element).closest(".tab-chev, .tab-x")) addAccount();
}

function onDblClick(ev: MouseEvent) {
  if ((ev.target as Element).closest(".tab-chev, .tab-x")) return;
  const p = paneOfTab(ev.target as Element);
  if (!p) return;
  // On a collapsed tab the first click already brought both sides back; the double-click expands it.
  expand(expanded === p.kind ? "" : p.kind);
}

function onContext(ev: MouseEvent, openPlaces: () => void, openAccounts: (v: Pane) => void) {
  const p = paneOfTab(ev.target as Element);
  if (!p) return;
  ev.preventDefault();
  setActive(p);
  const anchor = (p.onRight ? p.tab : $("tab-local")) ?? $("tab-remote");
  const items: MenuItem[] = [
    expanded === p.kind
      ? { label: "Show both side by side", icon: "split", badge: "⌃⌘↓", run: () => expand("") }
      : {
          label: p.onRight ? `Expand ${p.profile()?.name ?? "remote"}` : "Expand This computer",
          icon: "window",
          badge: p.onRight ? "⌃⌘→" : "⌃⌘←",
          run: () => expand(p.kind),
        },
  ];
  // Hide this pane = the other side fills the window (design ref V3, 2026-12-06). Not on a side that's already a pill.
  const other = p.onRight ? "local" : "remote";
  if (expanded !== other) items.push({ label: "Hide this pane", icon: "eyeOff", run: () => expand(other) });
  // This computer's tab (W4): Duplicate, Open in new window (the tab moves there), Close / Close others.
  if (!p.onRight) items.push(...tabItems(currentTab()));
  else if (p.bucket && remotes.length > 1)
    // One of several views: it moves there and leaves this window (also by dragging its tab out, tearoff.ts).
    items.push({
      label: "Move to new window",
      icon: "windowPlus",
      run: () => void newWindow({ pane: p, dir: p.cwd }, p.kind).then(() => closeView(p)),
    });
  else if (p.bucket)
    items.push({
      label: "Open in new window",
      icon: "windowPlus",
      run: () => newWindow({ pane: p, dir: p.cwd }, p.kind),
    });
  items.push({ sep: true });
  items.push(
    p.onRight
      ? { label: "Switch account…", icon: "cloud", run: () => openAccounts(p) }
      : { label: "Folder tree…", icon: "tree", run: openPlaces },
    { label: "Copy path", icon: "copy", badge: "⌥⌘C", run: () => copyPath(p) },
  );
  // Split / Close live on the remote tab only, not in the pane's own menus (design ref V3, 2026-12-06).
  if (p.onRight && (remotes.length < MAX_VIEWS || remotes.length > 1)) items.push({ sep: true });
  if (p.onRight && remotes.length < MAX_VIEWS)
    items.push({ label: "Split view: another account below", icon: "split", badge: "⌘\\", run: () => splitView(p) });
  if (p.onRight && remotes.length > 1)
    items.push({ label: "Close this view", icon: "x", badge: "⌘W", run: () => closeView(p) });
  closeMenu();
  openMenu(anchor, items, { width: 260 });
}

/** Redraws `p`'s side tree if it shows one (after a listing, a folder change). */
export function refreshTree(p: Pane) {
  if (p.el.classList.contains("with-tree")) sideTree(p, p.q(".side-tree"));
}

/** Wires a remote view's tab segment and tree button (paneHooks.created). */
export function bindTab(p: Pane) {
  p.q(".tree-btn").onclick = () => toggleTree(p);
  applyTree(p);
}

export function setupTabs(openPlaces: () => void, openAccounts: (v: Pane) => void) {
  const saved = store.get(wkey("expand"));
  expanded = saved === "local" || saved === "remote" ? saved : "";
  // The tab row, and the lower views' own tabs on their top edges (W3, panes.ts).
  for (const el of [$("tabs"), $("remotes")]) {
    el.addEventListener("click", onClick);
    el.addEventListener("dblclick", onDblClick);
    el.addEventListener("contextmenu", (ev) => onContext(ev, openPlaces, openAccounts));
  }
  local.q(".tree-btn").onclick = () => toggleTree(local);
  // The side tree follows the folder; refreshTree adds what each listing found.
  document.addEventListener("panechange", (ev) => {
    const p = [local, ...remotes].find((x) => x.el === ev.target);
    if (p) refreshTree(p);
  });
  apply();
}
