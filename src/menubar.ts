// The menu bar (design F13, Q22): one command list, File · Edit · View · Go · Window · Help, shown as
// the native menu on macOS (appmenu.rs) and as a row of menus in the top bar on Windows and Linux.
// The same labels and items everywhere; keys written the Mac way and shown the platform's way
// (`keys`). Items that can't run now are dimmed, toggles carry ✓, labels follow what's selected
// ("Undo Move to Trash", "Paste 2 items"). On Windows / Linux, menus that would reach the search box
// fold into ⋯ from the right; Alt or F10 opens the first one, ← → ↑ ↓ ↵ Esc move around them.

import {
  DELETE_NOW_KEY,
  DELETE_NOW_LABEL,
  deleteLocalNow,
  mkdir,
  paneAction,
  trashLocal,
  deleteRemote,
  TRASH_LABEL,
} from "./actions";
import { clipCount, copyItems, paste } from "./clipboard";
import { duplicateItems, redo, renameItem, undo, undoLabel } from "./fileops";
import { back, forward } from "./history";
import { openWithItems, showInfo } from "./info";
import { openTab, reopenTab } from "./localtabs";
import { copyPath, editPath, openPalette } from "./palette";
import { active, cyclePane, local, remote } from "./panes";
import { closeMenu, openMenu, popSubKey, type MenuItem } from "./popover";
import { openSettings, splitView } from "./settings";
import { app } from "./state";
import { startTour } from "./tour";
import { checkForUpdates } from "./updater";
import { invoke } from "./ipc";
import { $, IS_MAC, IS_WIN, keys, listenHere } from "./util";
import { openPreview, previewCopy, previewMenus, pv } from "./preview";
import { setupMenuRow } from "./menurow";
import { nativeMenus, runNative, type Entry, type Menu } from "./viewmenu";
import { exit } from "@tauri-apps/plugin-process";
import { editingPhoto } from "./photoedit";
import { printableHere, printHere } from "./printhere";
import { newWindow } from "./windows";
import { stepTile } from "./gallery";
import { openUrl } from "@tauri-apps/plugin-opener";

const sel = () => active.selectedItems().filter((e) => !e.ghost);
const one = () => (sel().length === 1 ? sel()[0] : null);
const inText = () => {
  const a = document.activeElement;
  return !!a && a.matches("input, textarea, select, [contenteditable]");
};
const DOCS = "https://noexplorer.vnappmob.com/docs/";

/** Open with ▸ for the file selected. */
function openWithHere() {
  const [p, e] = [active, one()];
  return e && !e.dir ? () => openWithItems(p, e, () => openPreview(p, e)) : undefined;
}

/** The menus as they are now (labels and what's available depend on the selection). */
function menus(): Menu[] {
  const list = paneMenus();
  const open = previewMenus();
  if (!open) return list;
  // A file is open: these are about it; the app's own menus and Window, Help stay.
  return [
    ...list.filter((m) => m.title === "NoExplorer"),
    ...open,
    ...list.filter((m) => /^(Window|Help)$/.test(m.title)),
  ];
}
function paneMenus(): Menu[] {
  const s = sel();
  const n = clipCount();
  const u = undoLabel();
  const r = undoLabel(true);
  const writable = !(!active.isRemote && active.atDrives);
  const del = active.isRemote ? "Delete" : IS_WIN ? "Delete" : TRASH_LABEL;
  const pictures = printableHere();
  const file: Entry[] = [
    { id: "new-window", label: "New window", key: "⌘N", accel: "CmdOrCtrl+N", run: () => newWindow() },
    { id: "new-tab", label: "New tab", run: () => openTab(local.placeOf(local.cwd)), enabled: !active.onRight },
    {
      id: "new-folder",
      label: "New folder",
      key: "⇧⌘N",
      accel: "CmdOrCtrl+Shift+N",
      run: () => mkdir(active),
      enabled: writable,
    },
    "-",
    { id: "open", label: "Open", key: "⌘↓", run: () => one() && active.activate(one()!), enabled: !!one() },
    {
      id: "open-with",
      label: one() && !one()!.dir ? "Open with" : "Open with…",
      run: () => paneAction(active, "open-with"),
      sub: openWithHere(),
      enabled: !!one() && !one()!.dir,
    },
    { id: "info", label: "Get info", key: "⌘I", accel: "CmdOrCtrl+I", run: () => showInfo(active) },
    "-",
    {
      id: "rename",
      label: "Rename",
      key: "F2",
      run: () => one() && renameItem(active, one()!),
      enabled: !!one() && writable,
    },
    {
      id: "duplicate",
      label: "Duplicate",
      key: "⌘D",
      accel: "CmdOrCtrl+D",
      run: () => duplicateItems(active, s),
      enabled: !!s.length && writable,
    },
    { id: "zip", label: "Compress", run: () => paneAction(active, "zip"), enabled: !!s.length && writable },
    {
      id: "delete",
      label: del,
      key: "⌘⌫",
      run: () => (active.isRemote ? deleteRemote(active) : trashLocal()),
      enabled: !!s.length && writable,
    },
    {
      id: "delete-now",
      label: DELETE_NOW_LABEL,
      key: DELETE_NOW_KEY,
      run: () => deleteLocalNow(),
      enabled: !!s.length && writable && !active.isRemote,
    },
    "-",
    {
      id: "print",
      label: "Print…",
      key: "⌘P",
      run: () => printHere(),
      enabled: pictures.length > 0,
    },
    "-",
    { id: "reopen-tab", label: "Reopen closed tab", key: "⇧⌘T", accel: "CmdOrCtrl+Shift+T", run: () => reopenTab() },
    { system: "close_window", label: "Close window" },
  ];
  if (!IS_MAC)
    file.push(
      "-",
      { id: "settings", label: "Settings", key: "⌘,", run: () => openSettings("general") },
      { id: "exit", label: "Exit", run: () => exit(0) },
    );
  const edit: Entry[] = [
    {
      id: "undo",
      label: u ? `Undo ${u}` : "Undo",
      key: "⌘Z",
      accel: "CmdOrCtrl+Z",
      run: () => (inText() ? document.execCommand("undo") : undo()),
      enabled: !!u || inText(),
    },
    {
      id: "redo",
      label: r ? `Redo ${r}` : "Redo",
      key: "⇧⌘Z",
      accel: "CmdOrCtrl+Shift+Z",
      run: () => (inText() ? document.execCommand("redo") : redo()),
      enabled: !!r || inText(),
    },
    "-",
    ...(IS_MAC
      ? ([
          { system: "cut", label: "Cut" },
          { system: "copy", label: "Copy" },
          { system: "paste", label: n ? `Paste ${n === 1 ? "1 item" : `${n} items`}` : "Paste" },
        ] as Entry[])
      : ([
          { id: "cut", label: "Cut", key: "⌘X", run: () => copyItems(active, true), enabled: !!s.length },
          {
            id: "copy",
            label: "Copy",
            key: "⌘C",
            run: () => copyItems(active, false),
            enabled: !!s.length,
          },
          {
            id: "paste",
            label: n ? `Paste ${n === 1 ? "1 item" : `${n} items`}` : "Paste",
            key: "⌘V",
            run: () => paste(active),
          },
        ] as Entry[])),
    {
      id: "paste-move",
      label: "Move here",
      key: "⌥⌘V",
      accel: "Alt+CmdOrCtrl+V",
      run: () => paste(active, true),
      enabled: !!n,
    },
    IS_MAC
      ? { system: "select_all", label: "Select all" }
      : {
          id: "select-all",
          label: "Select all",
          key: "⌘A",
          run: () => paneAction(active, "select-all"),
        },
    {
      id: "select-none",
      label: "Select none",
      key: "⌥⌘A",
      accel: "Alt+CmdOrCtrl+A",
      run: () => (active.selected.clear(), active.paint()),
    },
    "-",
    { id: "copy-path", label: "Copy path", key: "⌥⌘C", accel: "Alt+CmdOrCtrl+C", run: () => copyPath(active) },
    {
      id: "filter",
      label: "Filter",
      key: "⌘F",
      accel: "CmdOrCtrl+F",
      run: () => active.toggleFilter(true),
    },
  ];
  const view: Entry[] = [
    {
      id: "as-list",
      label: "As list",
      key: "⌥⌘1",
      accel: "Alt+CmdOrCtrl+1",
      run: () => active.setMode("list"),
      checked: active.mode === "list",
    },
    {
      id: "as-grid",
      label: "As grid",
      key: "⌥⌘2",
      accel: "Alt+CmdOrCtrl+2",
      run: () => active.setMode("grid"),
      checked: active.mode === "grid",
    },
    {
      id: "as-gallery",
      label: "As gallery",
      key: "⌥⌘3",
      accel: "Alt+CmdOrCtrl+3",
      run: () => active.setMode("gallery"),
      checked: active.mode === "gallery",
    },
    "-",
    {
      id: "bigger",
      label: "Bigger tiles",
      key: "⌘+",
      run: () => stepTile(active, 1),
      enabled: active.mode === "grid" && active.tile < 3,
    },
    {
      id: "smaller",
      label: "Smaller tiles",
      key: "⌘−",
      run: () => stepTile(active, -1),
      enabled: active.mode === "grid" && active.tile > 0,
    },
    "-",
    {
      id: "hidden",
      label: "Show hidden files",
      key: IS_MAC ? "⇧⌘." : "Ctrl+H",
      run: () => paneAction(local, "hidden"),
      checked: app.showHidden,
    },
    "-",
    { id: "refresh", label: "Refresh", key: "⌘R", accel: "CmdOrCtrl+R", run: () => active.load(true) },
    ...(IS_MAC ? (["-", { system: "fullscreen" }] as Entry[]) : []),
  ];
  const go: Entry[] = [
    { id: "back", label: "Back", key: "⌘[", accel: "CmdOrCtrl+[", run: () => back(active) },
    { id: "forward", label: "Forward", key: "⌘]", accel: "CmdOrCtrl+]", run: () => forward(active) },
    { id: "up", label: "Enclosing folder", key: "⌘↑", run: () => active.up() },
    "-",
    { id: "go-to", label: "Go to folder…", key: "⌘L", accel: "CmdOrCtrl+L", run: () => editPath(active) },
    { id: "palette", label: "Search and commands…", key: "⌘K", accel: "CmdOrCtrl+K", run: () => openPalette() },
  ];
  const win: Entry[] = [
    ...(IS_MAC ? ([{ system: "minimize" }, { system: "zoom" }, "-"] as Entry[]) : []),
    { id: "split", label: "Split remote view", key: "⌘\\", accel: "CmdOrCtrl+\\", run: () => splitView(remote) },
    { id: "next-pane", label: "Next pane", key: "Tab", run: () => cyclePane(false) },
  ];
  const help: Entry[] = [
    { id: "tour", label: "Take the tour", run: () => startTour() },
    { id: "shortcuts", label: "Keyboard shortcuts", run: () => openUrl(`${DOCS}shortcuts/`) },
    { id: "docs", label: "NoExplorer help", run: () => openUrl(DOCS) },
    { id: "issue", label: "Report a problem", run: () => openUrl("https://github.com/vnappmob/noexplorer/issues") },
  ];
  if (!IS_MAC)
    help.push(
      "-",
      { id: "updates", label: "Check for updates", run: () => checkForUpdates(true) },
      { id: "about", label: "About NoExplorer", run: () => openSettings("about") },
    );
  const list: Menu[] = [
    { title: "File", items: file },
    { title: "Edit", items: edit },
    { title: "View", items: view },
    { title: "Go", items: go },
    { title: "Window", items: win },
    { title: "Help", items: help },
  ];
  if (IS_MAC)
    list.unshift({
      title: "NoExplorer",
      items: [
        { id: "about", label: "About NoExplorer", run: () => openSettings("about") },
        { id: "updates", label: "Check for updates…", run: () => checkForUpdates(true) },
        "-",
        { id: "settings", label: "Settings…", key: "⌘,", accel: "CmdOrCtrl+,", run: () => openSettings("general") },
        "-",
        { system: "services" },
        "-",
        { system: "hide" },
        { system: "hide_others" },
        { system: "show_all" },
        "-",
        { system: "quit" },
      ],
    });
  return list;
}

// ---------- running a command ----------

/** The last command run and when: a key that reaches both the page and the native menu runs once. */
let last = { id: "", at: 0 };
/** File commands whose keys a text field may be using: the native menu catches keys before the
 *  page does, so while typing they do nothing rather than act on the selected files. */
const NOT_WHILE_TYPING = new Set(["duplicate", "info", "select-none", "paste-move", "copy-path", "new-folder"]);
export function runCommand(id: string) {
  if (inText() && NOT_WHILE_TYPING.has(id.split("/")[0])) return;
  const now = performance.now();
  if (last.id === id && now - last.at < 250) return;
  last = { id, at: now };
  const ed = editingPhoto();
  if (ed) return id === "undo" || id === "redo" ? ed.undo(id === "redo") : undefined;
  void runNative(menus(), id);
}

// ---------- macOS: the native menu ----------

let sent = "";
let sendTimer = 0;
let sends = 0;
/** Last wheel event: the menu waits until scrolling and swipes are over (rebuilding it is main-thread
 *  work in AppKit, and a pause mid-swipe made swipe.ts misread the momentum). */
let wheelAt = 0;
if (IS_MAC) window.addEventListener("wheel", () => (wheelAt = performance.now()), { passive: true, capture: true });
/** Sends the menu to appmenu.rs when it changed (after selection, focus, undo… settle). */
export function refreshMenu() {
  if (!IS_MAC) return;
  clearTimeout(sendTimer);
  const mine = ++sends;
  sendTimer = window.setTimeout(async () => {
    if (performance.now() - wheelAt < 400) return refreshMenu();
    const defs = await nativeMenus(menus());
    if (mine !== sends) return; // The apps for Open with came after something else was selected.
    const json = JSON.stringify(defs);
    if (json === sent || !document.hasFocus()) return;
    sent = json;
    invoke("set_app_menu", { menus: defs }).catch(() => (sent = ""));
  }, 120);
}

// ---------- Windows / Linux: a row of menus in the top bar ----------

let openAt = -1;

function drawBar() {
  const bar = $("menubar");
  const list = menus();
  bar.innerHTML =
    list
      .map((m, i) => `<button type="button" role="menuitem" aria-haspopup="menu" data-m="${i}">${m.title}</button>`)
      .join("") +
    `<button type="button" class="mb-more" role="menuitem" aria-haspopup="menu" aria-label="More menus" hidden>⋯</button>`;
  fit();
}

/** Menus that would reach the search box fold into ⋯, from the right (Q22). */
function fit() {
  const bar = $("menubar");
  const btns = [...bar.querySelectorAll<HTMLElement>("[data-m]")];
  const more = bar.querySelector<HTMLElement>(".mb-more")!;
  btns.forEach((b) => (b.hidden = false));
  more.hidden = true;
  // The search box keeps its minimum width (styles.css), so a row that doesn't fit overflows.
  const room = () => bar.scrollWidth <= bar.clientWidth + 1;
  for (let i = btns.length - 1; i >= 0 && !room(); i--) {
    btns[i].hidden = true;
    more.hidden = false;
  }
}

function itemsOf(m: Menu): MenuItem[] {
  const out: MenuItem[] = [];
  for (const e of m.items) {
    if (e === "-") out.push({ sep: true });
    else if ("system" in e) continue;
    else if (e.enabled === false)
      out.push({ label: e.label, badge: e.key && keys(e.key), run: () => {}, disabled: true });
    else
      out.push({
        label: e.label,
        badge: e.key && keys(e.key),
        checked: e.checked,
        run: () => runCommand(e.id),
        items: e.sub,
      });
  }
  return out;
}

function openBar(i: number) {
  const bar = $("menubar");
  const list = menus();
  const btn = bar.querySelector<HTMLElement>(`[data-m="${i}"]`);
  if (!btn) return;
  openAt = i;
  // A folded menu opens from ⋯ with the folded ones as headers.
  if (btn.hidden) {
    const more = bar.querySelector<HTMLElement>(".mb-more")!;
    const folded = list
      .map((m, j) => ({ m, j }))
      .filter(({ j }) => bar.querySelector<HTMLElement>(`[data-m="${j}"]`)!.hidden);
    const items: MenuItem[] = [];
    for (const { m } of folded) items.push({ header: m.title }, ...itemsOf(m));
    return openMenu(more, items, { width: 280 });
  }
  openMenu(btn, itemsOf(list[i]), { width: 280 });
}

function setupBar() {
  const bar = $("menubar");
  bar.hidden = false;
  document.body.classList.add("has-menubar");
  drawBar();
  new ResizeObserver(fit).observe($("topbar"));
  bar.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    drawBar();
    if (b.classList.contains("mb-more")) {
      const first = [...bar.querySelectorAll<HTMLElement>("[data-m]")].findIndex((x) => x.hidden);
      return openBar(first);
    }
    openBar(Number(b.dataset.m));
  });
  // Alt alone or F10: the first menu (the Windows habit); ← → move between menus while one is open.
  let altAlone = false;
  document.addEventListener(
    "keydown",
    (ev) => {
      if (pv) return void (altAlone = false); // The row over the viewer's bar (menurow.ts).
      altAlone = ev.key === "Alt" && !ev.ctrlKey && !ev.shiftKey && !ev.metaKey;
      if (ev.key === "F10" && !ev.shiftKey) {
        ev.preventDefault();
        drawBar();
        openBar(0);
      } else if (openAt >= 0 && !$("popover").hidden && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
        if (popSubKey(ev)) return;
        ev.preventDefault();
        ev.stopPropagation();
        const n = menus().length;
        closeMenu();
        openBar((openAt + (ev.key === "ArrowLeft" ? n - 1 : 1)) % n);
      }
    },
    true,
  );
  document.addEventListener("keyup", (ev) => {
    if (ev.key === "Alt" && altAlone && !inText()) {
      drawBar();
      openBar(0);
    }
    altAlone = false;
  });
}

// ---------- setup ----------

export function setupMenubar() {
  if (IS_MAC) {
    // Clicks on the native menu (appmenu.rs).
    void listenHere<string>("menu", (ev) => runCommand(ev.payload));
    for (const t of ["panechange", "focus", "click", "keyup"]) window.addEventListener(t, refreshMenu, true);
    window.addEventListener("focus", () => ((sent = ""), refreshMenu()));
    refreshMenu();
  } else {
    setupMenuRow(() => (pv && !editingPhoto() ? menus() : null));
    setupBar();
  }
  // The system's Cut / Copy / Paste (the native menu, or the keys where the page didn't take them):
  // text fields keep them, otherwise they act on files.
  const files = () => !inText() && !document.querySelector("dialog[open]");
  document.addEventListener("copy", (ev) => {
    if (!files()) return;
    // A file is open: selected words copy as they are, else it's the document's cells or the file.
    if (pv && !getSelection()?.isCollapsed) return;
    ev.preventDefault();
    if (pv) previewCopy();
    else void copyItems(active, false);
  });
  document.addEventListener("cut", (ev) => files() && (ev.preventDefault(), pv || void copyItems(active, true)));
  document.addEventListener("paste", (ev) => files() && (ev.preventDefault(), pv || void paste(active)));
}
