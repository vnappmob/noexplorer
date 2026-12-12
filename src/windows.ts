// More windows (windows.rs, ADR-060). Every window is the whole UI with
// its own folders: the local folder, the remote views and the split are kept per window
// (`wkey` in util.ts). A new window starts from `window.__NX_INIT`, which the backend puts in
// before the page loads; after that (reloads, restarts) it restores what it showed last.
// Drags between windows live in dnd.ts; the tray lists the windows by the titles set here.

import { invoke } from "./ipc";
import type { Pane } from "./pane";
import { lastPlace, local, remote, viewStates, type ViewState } from "./panes";
import { fail, listenHere, store, WIN, wkey } from "./util";

export const isMain = WIN === "main";

type Init = { localPath?: string; views?: ViewState[]; split?: string; expand?: string };

/** Before anything reads the saved layout: a new window's starting folders (once per page). */
export function applyInit() {
  const init = (window as { __NX_INIT?: Init | null }).__NX_INIT;
  if (isMain || !init) return;
  try {
    if (sessionStorage.getItem("nx-init")) return; // a reload: keep what the window shows now
    sessionStorage.setItem("nx-init", "1");
  } catch {
    /* storage blocked: apply it again */
  }
  if (init.localPath) store.set(wkey("localPath"), init.localPath);
  store.set(wkey("localTabs"), ""); // one tab, on that folder (a label used before may have kept others)
  store.set(wkey("views"), JSON.stringify(init.views ?? []));
  if (init.split) store.set(wkey("split"), init.split);
  store.set(wkey("expand"), init.expand ?? "");
}

/** ⌘N, the palette, the right-click menu: another window, on this one's folders, or with `at`
 * (a folder) in its pane. `expand`: the side it opens expanded (a tab's Open in new window).
 * `pos`: a point on the screen to open it at (a tab torn off there, tearoff.ts). */
export async function newWindow(
  at?: { pane: Pane; dir: string },
  expand?: "local" | "remote",
  pos?: { x: number; y: number },
) {
  let views = viewStates();
  let localPath = local.place;
  if (at?.pane.onRight) views = [{ account: at.pane.account, bucket: at.pane.bucket, prefix: at.dir }];
  else if (at) localPath = at.pane.placeOf(at.dir);
  // A folder opened in a new window fills it: that pane expanded (design ref M1, 2026-12-06). ⌘N copies the layout.
  const init: Init = {
    localPath,
    views,
    split: store.get(wkey("split")) ?? undefined,
    expand: expand ?? at?.pane.kind,
  };
  try {
    await invoke("open_window", { init: JSON.stringify(init), x: pos?.x, y: pos?.y });
  } catch (e) {
    fail(e);
  }
}

/** The account menu's Open in new window: a window on account `id` (where it was last), both sides
 *  shown; this window keeps its own account. */
export async function accountWindow(id: string) {
  const last = lastPlace(id);
  const init: Init = {
    localPath: local.place,
    views: [{ account: id, bucket: last?.bucket ?? "", prefix: last?.prefix ?? "" }],
  };
  try {
    await invoke("open_window", { init: JSON.stringify(init) });
  } catch (e) {
    fail(e);
  }
}

const base = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;

let titleTimer = 0;
let lastTitle = "";
/** This window's title as last set (the Dock and tray menus head its rows with it, jumpmenu.ts). */
export const windowTitle = () => lastTitle;

/** The window's title, for the tray's window list and the Window menu: "Work ⇄ MinIO · media". */
function updateTitle() {
  clearTimeout(titleTimer);
  titleTimer = window.setTimeout(() => {
    const name = remote?.profile()?.name;
    const there = name ? `${name}${remote.bucket ? ` · ${remote.bucket}` : ""}` : "";
    const title =
      [local.onDevice ? local.drive.name : local.cwd && base(local.cwd), there].filter(Boolean).join(" ⇄ ") ||
      "NoExplorer";
    if (title === lastTitle) return;
    lastTitle = title;
    invoke("set_title", { title }).catch(() => {});
  }, 300);
}

export function setupWindows() {
  // The panes fire a bubbling "panechange" whenever they render.
  document.addEventListener("panechange", updateTitle);
  if (!isMain) return;
  listenHere("tray-new-window", () => newWindow());
}

/** At launch, in the main window: the windows that were open when the app quit. A start at login
 * stays in the tray: they come back with the main window, the first time it's shown. */
export async function restoreWindows() {
  if (!isMain) return;
  let done = false;
  const restore = () => {
    if (done) return;
    done = true;
    invoke("restore_windows").catch(() => {});
  };
  if (await invoke<boolean>("window_visible").catch(() => true)) return restore();
  const un = await listenHere<boolean>("window-visibility", (e) => e.payload && (un(), restore()));
}
