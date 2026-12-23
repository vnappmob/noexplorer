// Tabs on this computer's side (W4, ADR-061 update): several folders of this computer in one window,
// like browser tabs; the remote side splits into views instead (W3), so the two sides never look alike.
//
// There is still one local Pane. A tab is a folder plus how it was left (selection, scroll); opening
// a tab lists its folder in that pane. Only the open tab lists, scans sizes and watches (ADR-057).
//
// - The open tab is the big `#tab-local` (its name turns into the folder's once there are two tabs,
//   with ×); the others are `.ltab`s beside it, same height and baseline, × on hover.
// - No + button (comment on W4, 2026-12-06): tabs open from the right-click menu (Open in new tab,
//   Open this folder in a new tab) and ⌘K.
// - Click / ⌃Tab / ⌃⇧Tab / ⌘1…⌘9 switch; ×, middle-click, ⌘W close (never the last); ⌘⇧T reopens.
// - A drag held over a tab for 600 ms opens it; a drop on it goes into its folder (dnd.ts).
// - Dragging a tab out of the tab row tears it off into a window of its own (tearoff.ts).
//
// The list is per window (`wkey("localTabs")`) and comes back after a restart; `localPath` stays the
// open tab's folder, as before.

import { closeMenu, openMenu, type MenuItem } from "./popover";
import { active, local, setActive } from "./panes";
import { expand, expandedSide } from "./tabs";
import { icon } from "./icons";
import { newWindow } from "./windows";
import { $, DRIVES, esc, store, toast, wkey } from "./util";
import { parseDevicePlace, profileOf } from "./state";

type Tab = { path: string; name: string; sel: string[]; scroll: number };

let tabs: Tab[] = [];
let cur = 0;
/** Closed tabs, newest last (⌘⇧T). */
const closed: Tab[] = [];
const MAX_CLOSED = 20;

const KEY = () => wkey("localTabs");
const base = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;
const plain = (s: string) => s.replace(/^\p{Extended_Pictographic}\s*/u, "");
/** The open folder's name as the path bar shows it ("Macintosh HD" for /). */
const nameHere = () => plain(local.crumbs.at(-1)?.name ?? "") || base(local.cwd);

/** A tab's place as people read it: an iPhone's is its name and folder, not `::device/…`. */
function readable(path: string) {
  const d = parseDevicePlace(path);
  return d ? `${profileOf(d.account)?.name ?? "iPhone"}${d.prefix ? ` › ${d.prefix.replace(/\/$/, "")}` : ""}` : path;
}

export const tabCount = () => tabs.length;
export const currentTab = () => cur;
export const tabList = () => tabs.map((t, i) => ({ i, name: t.name, path: t.path }));
export const tabPath = (i: number) => tabs[i]?.path;
export const canReopen = () => closed.length > 0;

function save() {
  store.set(KEY(), JSON.stringify({ tabs: tabs.map((t) => ({ path: t.path, name: t.name })), cur }));
}

/** The open tab as it is now: folder, selection, scroll. */
function keep() {
  const t = tabs[cur];
  if (!t || !local.place) return;
  Object.assign(t, { path: local.place, name: nameHere(), sel: [...local.selected], scroll: local.list.scrollTop });
}

/** The drive name the tab shows, to redraw when it changes. */
let shown = "";

function draw() {
  shown = local.drive.name;
  const host = $("ltabs");
  host.querySelectorAll(".ltab").forEach((e) => e.remove());
  const big = $("tab-local");
  const many = tabs.length > 1;
  big.classList.toggle("multi", many);
  // One tab: named after the drive it's on, like a remote tab after its account. Several: each its folder.
  const d = local.drive;
  $("ltab-name").textContent = many ? tabs[cur].name : d.name;
  big.title = `${many ? readable(tabs[cur].path) : `${d.name} · ${local.cwd === DRIVES ? "all drives" : local.onDevice ? "by cable" : local.cwd}`} · double-click to expand`;
  const ico = big.querySelector<HTMLElement>(".tab-ico")!;
  const want = many ? "folder" : d.icon;
  if (ico.dataset.icon !== want) ((ico.dataset.icon = want), (ico.innerHTML = icon(want)));
  $("ltab-x").hidden = !many;
  local.el.classList.toggle("tab-inset", cur > 0);
  tabs.forEach((t, i) => {
    if (i === cur) return;
    const el = document.createElement("div");
    el.className = "ltab";
    el.dataset.i = String(i);
    el.title = readable(t.path);
    el.setAttribute("role", "tab");
    el.innerHTML = `<span class="tab-ico">${icon("folder")}</span><span class="tab-name">${esc(t.name)}</span><button class="tab-x" aria-label="Close tab" title="Close tab">${icon("x")}</button>`;
    if (i < cur) big.before(el);
    else host.append(el);
  });
}

/** Opens tab `i` without saving the one that was open (it was just saved or closed). */
async function show(i: number) {
  cur = i;
  const t = tabs[i];
  draw();
  save();
  setActive(local);
  local.list.focus();
  await local.go(t.path);
  if (tabs[cur] !== t) return; // another switch came in meanwhile
  if (t.sel.length) local.selectKeys(t.sel);
  local.list.scrollTop = t.scroll;
}

/** Click on a tab, ⌘1…⌘9, ⌃Tab: work in tab `i`. */
export function selectTab(i: number) {
  if (i < 0 || i >= tabs.length) return;
  if (expandedSide() === "remote") expand(""); // a click on the collapsed side shows both (V3)
  if (i === cur) {
    setActive(local);
    local.list.focus();
    return;
  }
  keep();
  void show(i);
}

/** Opens `path` in a new tab right after the open one, and switches to it (as Finder does). */
export function openTab(path: string) {
  if (!path) return;
  keep();
  tabs.splice(cur + 1, 0, { path, name: base(path), sel: [], scroll: 0 });
  if (expandedSide() === "remote") expand("");
  void show(cur + 1);
}

export function closeTab(i = cur) {
  if (tabs.length < 2 || !tabs[i]) return;
  keep();
  const [t] = tabs.splice(i, 1);
  closed.push(t);
  if (closed.length > MAX_CLOSED) closed.shift();
  if (i === cur) return void show(Math.min(i, tabs.length - 1));
  if (i < cur) cur--;
  draw();
  save();
}

export function closeOtherTabs(i = cur) {
  if (tabs.length < 2 || !tabs[i]) return;
  keep();
  closed.push(...tabs.filter((_, j) => j !== i));
  closed.splice(0, Math.max(0, closed.length - MAX_CLOSED));
  const wasOpen = i === cur;
  tabs = [tabs[i]];
  if (!wasOpen) return void show(0);
  cur = 0;
  draw();
  save();
}

export function reopenTab() {
  const t = closed.pop();
  if (!t) return;
  keep();
  tabs.splice(cur + 1, 0, t);
  void show(cur + 1);
}

/** ⌃Tab / ⌃⇧Tab. */
export const cycleTab = (d: 1 | -1) => tabs.length > 1 && selectTab((cur + d + tabs.length) % tabs.length);

/** ⌘1…⌘8 = that tab, ⌘9 = the last. */
export const nthTab = (n: number) => selectTab(n === 9 ? tabs.length - 1 : n - 1);

/** A tab's Move to new window, or the tab torn off at `pos` (tearoff.ts): it becomes the new window
 *  (this computer expanded) and leaves this one. */
export function toWindow(i: number, pos?: { x: number; y: number }) {
  keep();
  const t = tabs[i];
  if (!t) return;
  void newWindow({ pane: local, dir: t.path }, "local", pos);
  if (tabs.length > 1) closeTab(i);
}

/** A tab torn off another window and let go over this one: it opens here (tearoff.ts). */
export const takeTab = (path: string) => openTab(path);

/** Tab `i`'s folder name, for the tear-off ghost. */
export const tabName = (i: number) => tabs[i]?.name ?? "";

/** The tab menu's own rows (also on the open tab's menu, tabs.ts). */
export function tabItems(i: number): MenuItem[] {
  const many = tabs.length > 1;
  const items: MenuItem[] = [
    { label: "Duplicate tab", icon: "copy", run: () => openTab(tabs[i].path) },
    { label: many ? "Move to new window" : "Open in new window", icon: "windowPlus", run: () => toWindow(i) },
  ];
  if (many)
    items.push(
      { sep: true },
      { label: "Close tab", icon: "x", badge: i === cur ? "⌘W" : undefined, run: () => closeTab(i) },
      { label: "Close other tabs", icon: "x", run: () => closeOtherTabs(i) },
    );
  return items;
}

function tabMenu(el: HTMLElement, i: number) {
  const items = tabItems(i);
  items.push(
    { sep: true },
    {
      label: "Copy path",
      icon: "copy",
      run: () => void navigator.clipboard.writeText(readable(tabs[i].path)).then(() => toast("Copied")),
    },
  );
  closeMenu();
  openMenu(el, items, { width: 240 });
}

const tabIndex = (el: Element | null) => {
  const t = el?.closest<HTMLElement>("#ltabs .ltab");
  return t ? Number(t.dataset.i) : -1;
};

/** The `.ltab` under the pointer (dnd.ts): its index, path and element. */
export function ltabAt(el: Element | null) {
  const i = tabIndex(el);
  return i < 0 || !tabs[i] ? null : { i, path: tabs[i].path, el: el!.closest<HTMLElement>(".ltab")! };
}

export function setupLocalTabs() {
  try {
    const s = JSON.parse(store.get(KEY()) || "null") as { tabs?: { path: string; name?: string }[]; cur?: number };
    tabs = (s?.tabs ?? [])
      .filter((t) => typeof t?.path === "string" && t.path)
      .map((t) => ({ path: t.path, name: t.name || base(t.path), sel: [], scroll: 0 }));
    cur = Math.max(0, Math.min(tabs.length - 1, Number(s?.cur) || 0));
  } catch {
    tabs = [];
  }
  // `localPath` is the open tab's folder (a new window's starting folder, too).
  if (!tabs.length) tabs = [{ path: local.cwd, name: base(local.cwd), sel: [], scroll: 0 }];
  else if (local.cwd)
    tabs[cur].path = local.cwd; // still the saved place: the pane hasn't listed yet
  else local.cwd = tabs[cur].path;
  draw();

  // The open tab follows the pane's folder.
  local.el.addEventListener("panechange", () => {
    const t = tabs[cur];
    if (!local.place || (t.path === local.place && t.name === nameHere() && shown === local.drive.name)) return;
    t.path = local.place;
    t.name = nameHere();
    draw();
    save();
  });

  const host = $("ltabs");
  host.addEventListener("click", (ev) => {
    const target = ev.target as Element;
    if (target.closest("#ltab-x")) return (ev.stopPropagation(), closeTab(cur));
    const i = tabIndex(target);
    if (i < 0) return;
    if (target.closest(".tab-x")) closeTab(i);
    else selectTab(i);
  });
  // Middle-click closes, as in browsers.
  host.addEventListener("mousedown", (ev) => ev.button === 1 && ev.preventDefault());
  host.addEventListener("auxclick", (ev) => {
    if (ev.button !== 1) return;
    const i = tabIndex(ev.target as Element);
    if (i >= 0) closeTab(i);
    else if ((ev.target as Element).closest("#tab-local")) closeTab(cur);
  });
  host.addEventListener("contextmenu", (ev) => {
    const i = tabIndex(ev.target as Element);
    if (i < 0) return; // the open tab: tabs.ts
    ev.preventDefault();
    ev.stopPropagation();
    tabMenu(ltabAt(ev.target as Element)!.el, i);
  });
}

/** ⌘W on this computer's side closes its tab when there are several. */
export const closesTab = () => active === local && tabs.length > 1;
