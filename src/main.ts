// Entry point: wires DOM events to the modules and boots the app.
// Module map: see docs/ARCHITECTURE.md ("Frontend").

import { bindStar, renderStar } from "./favorites";
import { back, bindBack, canBack, canForward, forward, leaving, visited } from "./history";
import { bindSwipe, type SwipeOpts } from "./swipe";
import { bindDrag } from "./track";
import { setupTearOff } from "./tearoff";
import { noteVisit, setupJumpMenu } from "./jumpmenu";
import { bindZoom, zoomed } from "./zoom";
import { bindTree, openTree, record, treeHooks } from "./tree";
import { setupSearch, startSearch } from "./search";
import { fillThumbs, warmFirstScreen } from "./thumbs";
import { bindViews, onSelection } from "./gallery";
import { setupSync, openGhost } from "./sync";
import { renameItem, setupFileOps } from "./fileops";
import { bindColumns, setPaneSource } from "./columns";
import { setupExperimental } from "./experimental";
import { calcSize, canShare, canShareLink, mkdir, openItem, shareItems, shareLink } from "./actions";
import { applyAppearance, setupSplitter } from "./appearance";
import { setupDnd, armDrag } from "./dnd";
import { isOfficeDoc, kindOf } from "./files";
import { setupMarquee, armBand, onBlank } from "./marquee";
import { hydrateIcons } from "./icons";
import { checkInterrupted, setupJobs, watchView } from "./jobs";
import { setupKeyboard } from "./keyboard";
import { setupMenubar } from "./menubar";
import { setupMenu, showMenu } from "./menu";
import { editPath, setupPalette } from "./palette";
import { openMenu, setupPopover, type MenuItem } from "./popover";
import { requestSizes, setupSizes } from "./sizes";
import { deviceListed } from "./deviceinfo";
import { remoteListed } from "./remotesizes";
import { setupSpeedTest } from "./speedtest";
import { setupCompare } from "./compare";
import { openFolded, paneHooks, type Pane } from "./pane";
import { local, remotes, setActive } from "./panes";
import { bindTab, refreshTree, setupTabs } from "./tabs";
import { setupLocalTabs } from "./localtabs";
import {
  closePreview,
  openPreview,
  previewStep,
  previewTrack,
  pv,
  pvItem,
  canStep,
  fitState,
  notePreview,
  officeZoom,
  canDocWindow,
  openDocWindow,
  syncFull,
  toggleActual,
  toggleBar,
} from "./preview";
import {
  bindPickers,
  canCreateBuckets,
  initSettings,
  newBucket,
  openProfileMenu,
  selectBucket,
  setupSettings,
} from "./settings";
import { app, exp } from "./state";
import { maybeWelcome, setupTour } from "./tour";
import { setupUpdater } from "./updater";
import { applyInit, isMain, restoreWindows, setupWindows } from "./windows";
import type { SortBy } from "./types";
import { $, fail, keys, listenHere, localizeKeys, store, toast, wkey } from "./util";
import { invoke } from "./ipc";
import "./drives"; // the folder tree's ⏏, devices and Add a NAS (treeHooks)
import { prefetch } from "./listcache";
import { mark } from "./perf";

/** How long the pointer rests on a remote folder before it's listed ahead. */
const HOVER_PREFETCH_MS = 150;

// Hidden to the tray (or the page otherwise not visible): `data-asleep` stops every CSS animation
// so WebKit's display link stops too (ADR-057). The backend holds size events meanwhile.
async function setupSleep() {
  let shown = true;
  const apply = () => {
    const root = document.documentElement;
    if (!shown || document.hidden) root.dataset.asleep = "";
    else delete root.dataset.asleep;
  };
  document.addEventListener("visibilitychange", apply);
  // WebKit keeps :hover on the row under the pointer when it leaves the window fast or another app
  // (or window) comes in front: the row stayed gray. Off until the pointer moves here again.
  const noHover = () => (document.documentElement.dataset.nohover = "");
  document.documentElement.addEventListener("mouseleave", noHover);
  window.addEventListener("blur", noHover);
  document.addEventListener("mousemove", () => delete document.documentElement.dataset.nohover, { passive: true });
  // Sent to each window with its own state (tray.rs): the main one may hide while others stay.
  await listenHere<boolean>("window-visibility", (e) => {
    shown = e.payload;
    apply();
  });
  shown = await invoke<boolean>("window_visible").catch(() => true);
  apply();
}

// Double-click / Enter on a file: images, videos and PDFs open in the app's preview unless Settings →
// General → Opening files hands that kind to the default app. Other kinds keep their old way: remote
// files preview (no download first), local files open in their default app. ⌘O always opens the app.
// Word, PowerPoint and Excel files open in the preview while Office previews are on (ADR-078).
paneHooks.openFile = (p, e) => {
  if (isOfficeDoc(e.name) && exp("office")) return openPreview(p, e);
  const kind = kindOf(e.name);
  const inApp = app.settings.general.open_in_app;
  if (inApp && kind in inApp) return inApp[kind as keyof typeof inApp] ? openPreview(p, e) : openItem(p, e);
  return p.isRemote ? openPreview(p, e) : openItem(p, e);
};
paneHooks.openGhost = (_p, e) => openGhost(e);
treeHooks.selectBucket = selectBucket;
treeHooks.newBucket = newBucket;
treeHooks.canNewBucket = canCreateBuckets;
paneHooks.listed = (p) => {
  if (p === local) deviceListed();
  return p.isRemote ? remoteListed(p) : requestSizes();
};
paneHooks.drawn = fillThumbs;
paneHooks.selection = onSelection;
paneHooks.visited = (p) => (renderStar(p), visited(p), record(p), refreshTree(p), noteVisit(p));
paneHooks.leaving = leaving;
// Each remote view (ADR-029): DOM events, its account/bucket chips, split/close buttons.
paneHooks.created = (p) => {
  bindPane(p);
  bindPickers(p);
  watchView(p);
  bindTab(p);
};

// Column settings are per pane kind: a change redraws every pane of that kind (columns.ts).
setPaneSource((kind) => (kind === "local" ? [local] : remotes));

/** Click-to-rename (design F5): armed by a press on the selected item's name, fired 600 ms after the
 * click unless a double-click (open) or a drag came first. */
let renameArm: { key: string; x: number; y: number } | null = null;
let renameTimer = 0;

function bindPane(p: Pane) {
  p.el.addEventListener("mousedown", () => setActive(p));
  p.list.addEventListener("focus", () => setActive(p));

  // Selection: click, ⌘/Ctrl-click toggle, Shift-click range. Also arms a drag.
  // A press on empty space (blank part of a row, below the rows) draws a selection box instead (marquee.ts).
  p.list.addEventListener("mousedown", (ev) => {
    const t = ev.target as HTMLElement;
    const row = t.closest<HTMLElement>(".row");
    const blank = ev.button === 0 && onBlank(p, t);
    const before = new Set(p.selected);
    if (!row) {
      // A right-click below the rows deselects too: it opens the folder's menu, not the items'.
      if ((ev.button === 0 || ev.button === 2) && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey) {
        p.selected.clear();
        p.paint();
      }
      if (blank) armBand(p, ev, before);
      return;
    }
    const i = +row.dataset.i!;
    const key = p.view[i].key;
    // A second, slower click on the name of the one selected item renames it (Finder, Explorer).
    clearTimeout(renameTimer);
    const onName = !!t.closest(".name > span:not(.ico), .cname") && !t.closest(".ico, .where, .cloud-tag");
    renameArm =
      ev.button === 0 &&
      onName &&
      !ev.metaKey &&
      !ev.ctrlKey &&
      !ev.shiftKey &&
      !ev.altKey &&
      p.selected.size === 1 &&
      p.selected.has(key) &&
      !p.view[i].ghost &&
      !p.atDrives
        ? { key, x: ev.clientX, y: ev.clientY }
        : null;
    if (ev.button === 2) {
      if (!p.selected.has(key)) p.selectIndex(i);
      return;
    }
    let collapseTo = -1;
    if (ev.metaKey || ev.ctrlKey) {
      p.selected.has(key) ? p.selected.delete(key) : p.selected.add(key);
      p.anchor = i;
      p.paint();
    } else if (ev.shiftKey) {
      p.selectIndex(i, true);
    } else if (p.selected.has(key) && !blank) {
      collapseTo = i; // keep the multi-selection so it can be dragged
    } else {
      p.selectIndex(i);
    }
    if (blank) armBand(p, ev, before);
    else armDrag(p, ev.clientX, ev.clientY, collapseTo);
  });
  // A remote folder the pointer rests on is listed ahead, so opening it shows at once (listcache.ts).
  let hoverTimer = 0;
  p.list.addEventListener("mouseover", (ev) => {
    if (!p.isRemote) return;
    clearTimeout(hoverTimer);
    const dir = (ev.target as HTMLElement).closest<HTMLElement>(".row[data-dir]")?.dataset.dir;
    // In the grid, the thumbnails of its first screen are fetched too.
    if (dir)
      hoverTimer = window.setTimeout(
        () => prefetch({ ...p.where(), prefix: dir }, (items) => p.isGrid && warmFirstScreen(p, items)),
        HOVER_PREFETCH_MS,
      );
  });
  p.list.addEventListener("mouseleave", () => clearTimeout(hoverTimer));
  p.list.addEventListener("click", (ev) => {
    const arm = renameArm;
    renameArm = null;
    if (!arm || ev.detail > 1 || Math.hypot(ev.clientX - arm.x, ev.clientY - arm.y) > 4) return;
    renameTimer = window.setTimeout(() => {
      const e = p.view.find((x) => x.key === arm.key);
      if (e && p.selected.size === 1 && p.selected.has(e.key) && !p.isEditing) void renameItem(p, e);
    }, 600);
  });
  p.list.addEventListener("dblclick", (ev) => {
    clearTimeout(renameTimer);
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".row");
    if (row) p.activate(p.view[+row.dataset.i!]);
  });
  p.list.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    setActive(p);
    showMenu(p, ev.clientX, ev.clientY);
  });

  // Path bar: a crumb goes there; empty space switches to typing a path.
  p.q(".crumbs").addEventListener("click", (ev) => {
    const c = (ev.target as HTMLElement).closest<HTMLElement>(".crumb");
    if (c?.classList.contains("ell")) openFolded(p, c);
    else if (c) p.go(c.dataset.p!);
    else editPath(p);
  });
  bindTree(p); // ↑: the folder tree; ← goes up
  p.q(".mkdir-btn").onclick = () => mkdir(p);
  const upKey = navigator.userAgent.includes("Mac") ? "⌘↑" : "Backspace";
  p.q(".back").title = keys(`Up a level, as you left it (${upKey} or ⌘[)`);
  bindStar(p);
  bindBack(p);
  // Swipe right: up a level; left: back down where Back came from (General → Gestures). Never over the
  // folder tree. In the gallery a swipe never changes folders (design ref K12, 2026-12-12): over the big
  // picture it shows the previous / next one, over the strip it only scrolls the strip.
  const folders: SwipeOpts = {
    on: () => app.settings.general.swipe_folders && !p.isGallery,
    can: (d) => (d < 0 ? canBack(p) : canForward(p)),
    go: (d) => (d < 0 ? back(p) : forward(p)),
  };
  bindSwipe(p.el, folders);
  bindSwipe(p.list, folders);
  // The gallery's big picture has its own zone: previous / next picture (gallery.ts setupStage).
  bindSwipe(p.q(".side-tree"), { on: () => false, can: () => false, go: () => {} });
  // List · Grid · Gallery: a three-button switch in the line's tools; right-click for the tile size (K12).
  bindViews(p);
  const filter = p.q<HTMLInputElement>(".filter");
  filter.addEventListener("input", () => {
    p.selected.clear();
    p.render();
  });
  filter.addEventListener("blur", () => {
    if (!filter.value && !p.search) p.toggleFilter(false);
  });
  // Enter searches every subfolder (search.ts); typing alone filters this folder.
  filter.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") (ev.preventDefault(), startSearch(p, filter.value));
    if (ev.key === "Escape" && p.search) (ev.preventDefault(), p.load());
  });
  p.q(".filter-btn").onclick = () => p.toggleFilter(filter.hidden !== false);
  // "⋯" in the header and in the selection bar open the same menu as a right-click.
  p.q(".more-btn").onclick = (ev) => {
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    setActive(p);
    showMenu(p, r.left, r.bottom + 6);
  };
  bindColumns(p, (s, dir) => {
    const by = s as SortBy;
    p.sortDir = dir ?? (by === p.sortBy ? -p.sortDir : 1);
    p.sortBy = by;
    store.set(`${p.kind}.sortBy`, p.sortBy);
    store.set(`${p.kind}.sortDir`, p.sortDir > 0 ? "asc" : "desc");
    p.render();
  });
  p.q(".count").onclick = () => calcSize(p);
}

function bindPreview() {
  $("pv-close").onclick = closePreview;
  bindZoom();
  // A sideways swipe slides through the files with the fingers, as in the gallery (General →
  // Gestures; track.ts); a mouse drag does too. A zoomed picture pans instead.
  bindSwipe($("pv-stage"), {
    on: () => app.settings.general.swipe_files && !zoomed(),
    can: canStep,
    go: previewStep,
    follow: {
      width: () => $("pv-body").clientWidth,
      move: (x) => previewTrack()?.follow(x),
      release: () => previewTrack()?.letGo(0),
      commit: (d, v) => previewTrack()?.letGo(d, v),
    },
  });
  // Not on an Office document's pages: a drag there is for the pages (selecting text, from amba 0.6).
  bindDrag($("pv-stage"), previewTrack, (t) => !!t.closest("#pv-body") && !t.closest(".ov"));
  // ⋯: the tools that don't need a button of their own (design ref M4, 2026-12-06).
  // ⋯: the file's own right-click items that make sense while looking at it (design ref M4, 2026-12-06).
  $("pv-more").onclick = (ev) => {
    ev.stopPropagation();
    const p = pv?.pane;
    const e = pvItem();
    if (!p || !e) return;
    const { canFit, actual } = fitState();
    const items: MenuItem[] = [];
    if (canFit)
      items.push({
        label: actual ? "Fit to window" : "Actual size",
        sub: "Z",
        icon: actual ? "zoomOut" : "zoomIn",
        run: toggleActual,
      });
    if (canDocWindow(e))
      items.push({ label: "Open in new window", sub: "⇧↵", icon: "window", run: () => openDocWindow(p, e) });
    items.push({ label: "Open with default app", icon: "external", run: () => openItem(p, e) });
    if (!p.isRemote)
      items.push({
        label: "Show in Finder / Explorer",
        icon: "search",
        run: () => invoke("reveal", { path: e.key }).catch(fail),
      });
    items.push({ sep: true });
    if (canShare()) items.push({ label: "Share…", icon: "share", run: () => shareItems(p, [e]) });
    if (canShareLink(p)) items.push({ label: "Share link…", icon: "link", run: () => shareLink(p, e) });
    items.push({
      label: "Copy path",
      icon: "copy",
      run: () => navigator.clipboard.writeText(p.isRemote ? `${p.bucket}/${e.key}` : e.key).then(() => toast("Copied")),
    });
    openMenu($("pv-more"), items);
  };
  $("pv-zin").onclick = () => officeZoom(1);
  $("pv-zout").onclick = () => officeZoom(-1);
  $("pv-fit").onclick = () => officeZoom(0);
  $("pv-prev").onclick = () => previewStep(-1);
  $("pv-next").onclick = () => previewStep(1);
  // The window's close button closes the preview while it's open (lib.rs). A reload starts with none open.
  void listenHere("close-preview", () => pv && closePreview());
  notePreview(false);
  $("pv-hide").onclick = $("pv-show").onclick = toggleBar;
  window.addEventListener("resize", () => void syncFull());
}

/** The first listings are done: from now on focusing the window re-lists the local folder. */
let booted = false;

async function main() {
  applyInit(); // a new window's folders, before anything reads the saved layout
  // The last folder, before anything can list: the window's focus event at launch used to list Home
  // first (cwd still empty) and save it over the remembered folder.
  local.cwd = store.get(wkey("localPath")) ?? "";
  applyAppearance();
  setupSplitter();
  if (/Mac/.test(navigator.userAgent)) document.body.classList.add("mac"); // room for the traffic lights
  localizeKeys(); // ⌘ → Ctrl in the markup's tooltips and help text, off the Mac
  hydrateIcons();
  bindPane(local);
  // This computer's tab: the whole folder tree (design W7), as a remote tab's ▾ lists accounts.
  const openLocalTree = () => openTree(local, $("places-chip"));
  $("places-chip").onclick = (ev) => (ev.stopPropagation(), openLocalTree());
  setupTabs(openLocalTree, (v) => openProfileMenu(v));
  setupLocalTabs();
  setupTearOff(); // drag a tab out of the row: a window of its own
  setupJumpMenu(); // the Dock and tray menus' folders
  bindPreview();
  setupPopover();
  setupPalette();
  setupSizes();
  setupCompare();
  setupMenu();
  setupSettings();
  setupExperimental();
  setupSearch();
  setupSpeedTest();
  void setupTour();
  setupFileOps();
  setupSync();
  setupKeyboard();
  setupMenubar();
  setupWindows();
  // Pick up changes made outside the app; not before the first listing (that one restores the folder).
  window.addEventListener("focus", () => booted && local.load(true));
  setActive(local);

  await setupSleep();
  await setupJobs();
  setupMarquee();
  await setupDnd();

  const localLoad = local.load();
  await initSettings();
  await localLoad;
  booted = true;
  // One window looks for updates and offers to resume; the others just browse.
  if (isMain) {
    setupUpdater();
    checkInterrupted();
  }
  local.list.focus();
  mark("boot", { ms: performance.now() });
  if (isMain) maybeWelcome(); // first run: the tour; after an upgrade: what's new
  await restoreWindows();
}

main().catch(fail);
