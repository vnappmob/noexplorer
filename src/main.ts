// Entry point: wires DOM events to the modules and boots the app.
// Module map: see docs/ARCHITECTURE.md ("Frontend").

import { bindStar, favoritesMenuItems, renderStar } from "./favorites";
import { back, bindBack, canBack, canForward, forward, leaving, visited } from "./history";
import { bindSwipe } from "./swipe";
import { bindZoom, zoomed } from "./zoom";
import { bindTree, record, treeHooks } from "./tree";
import { setupSearch, startSearch } from "./search";
import { fillThumbs, warmFirstScreen } from "./thumbs";
import { setupSync, openGhost } from "./sync";
import { setupFileOps } from "./fileops";
import { setupExperimental } from "./experimental";
import { calcSize, canShare, canShareLink, mkdir, openItem, shareItems, shareLink } from "./actions";
import { applyAppearance, setupSplitter } from "./appearance";
import { setupDnd, armDrag } from "./dnd";
import { kindOf, placeOf } from "./files";
import { setupMarquee, armBand, onBlank } from "./marquee";
import { hydrateIcons } from "./icons";
import { checkInterrupted, setupJobs, watchView } from "./jobs";
import { setupKeyboard } from "./keyboard";
import { setupMenu, showMenu } from "./menu";
import { editPath, setupPalette } from "./palette";
import { openMenu, setupPopover, type MenuItem } from "./popover";
import { requestSizes, setupSizes } from "./sizes";
import { remoteListed } from "./remotesizes";
import { setupSpeedTest } from "./speedtest";
import { setupCompare } from "./compare";
import { openFolded, paneHooks, type Pane } from "./pane";
import { local, setActive } from "./panes";
import { bindTab, refreshTree, setupTabs } from "./tabs";
import { setupLocalTabs } from "./localtabs";
import {
  closePreview,
  openPreview,
  previewStep,
  pv,
  pvItem,
  canStep,
  fitState,
  notePreview,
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
import { app } from "./state";
import { maybeWelcome, setupTour } from "./tour";
import { setupUpdater } from "./updater";
import { applyInit, isMain, restoreWindows, setupWindows } from "./windows";
import type { SortBy } from "./types";
import { $, fail, listenHere, store, toast, wkey } from "./util";
import { invoke } from "./ipc";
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
paneHooks.openFile = (p, e) => {
  const kind = kindOf(e.name);
  const inApp = app.settings.general.open_in_app;
  if (inApp && kind in inApp) return inApp[kind as keyof typeof inApp] ? openPreview(p, e) : openItem(p, e);
  return p.isRemote ? openPreview(p, e) : openItem(p, e);
};
paneHooks.openGhost = (_p, e) => openGhost(e);
treeHooks.selectBucket = selectBucket;
treeHooks.newBucket = newBucket;
treeHooks.canNewBucket = canCreateBuckets;
paneHooks.listed = (p) => (p.isRemote ? remoteListed(p) : requestSizes());
paneHooks.drawn = fillThumbs;
paneHooks.visited = (p) => (renderStar(p), visited(p), record(p), refreshTree(p));
paneHooks.leaving = leaving;
// Each remote view (ADR-029): DOM events, its account/bucket chips, split/close buttons.
paneHooks.created = (p) => {
  bindPane(p);
  bindPickers(p);
  watchView(p);
  bindTab(p);
};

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
  p.list.addEventListener("dblclick", (ev) => {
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
  p.q(".back").title = `Up a level, as you left it (${upKey} or ⌘[)`;
  bindStar(p);
  bindBack(p);
  // Swipe right: up a level; left: back down where Back came from (General → Gestures).
  bindSwipe(p.el, {
    on: () => app.settings.general.swipe_folders,
    can: (d) => (d < 0 ? canBack(p) : canForward(p)),
    go: (d) => (d < 0 ? back(p) : forward(p)),
  });
  // List / Grid: a two-button switch in the line's tools (v2).
  p.q(".view-list").onclick = () => p.setMode("list");
  p.q(".view-grid").onclick = () => p.setMode("grid");
  p.applyMode();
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
  p.el.querySelectorAll<HTMLElement>(".cols [data-sort]").forEach((s) =>
    s.addEventListener("click", () => {
      const by = s.dataset.sort as SortBy;
      p.sortDir = by === p.sortBy ? -p.sortDir : 1;
      p.sortBy = by;
      store.set(`${p.kind}.sortBy`, p.sortBy);
      store.set(`${p.kind}.sortDir`, p.sortDir > 0 ? "asc" : "desc");
      p.render();
    }),
  );
  p.q(".count").onclick = () => calcSize(p);
}

/** "This computer ▾": Home, common folders, disks and volumes, then the Cloud group (cloud.rs). */
function openPlacesMenu() {
  // Online-only cloud folders (OneDrive, Google Drive, iCloud Drive…) get a group of their own.
  const all0 = local.roots.map((r) => ({
    ...placeOf(r),
    sub: r.path,
    checked: local.cwd === r.path,
    run: () => local.go(r.path),
  }));
  const cloud = all0.filter((m) => m.cloud);
  const items = all0.filter((m) => !m.cloud);
  const favs = favoritesMenuItems("local", (f) => local.go(f.path));
  const all: MenuItem[] = [
    ...(favs.length ? [{ header: "Favorites" }, ...favs, { sep: true as const }] : []),
    ...items,
    ...(cloud.length ? [{ sep: true as const }, { header: "Cloud" }, ...cloud] : []),
  ];
  openMenu($("tab-local"), all, { width: 280 });
}

function bindPreview() {
  $("pv-close").onclick = closePreview;
  bindZoom();
  // A sideways swipe steps through the files (General → Gestures); a zoomed picture pans instead.
  bindSwipe($("pv-stage"), {
    on: () => app.settings.general.swipe_files && !zoomed(),
    can: canStep,
    go: previewStep,
  });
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
  hydrateIcons();
  bindPane(local);
  $("places-chip").onclick = (ev) => (ev.stopPropagation(), openPlacesMenu());
  setupTabs(openPlacesMenu, (v) => openProfileMenu(v));
  setupLocalTabs();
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
