// Right-click / "⋯" menu. Items are action names handled by `paneAction` (actions.ts).

import { clipCount } from "./clipboard";
import { invoke } from "./ipc";
import {
  canShare,
  canShareLink,
  DELETE_NOW_LABEL,
  deleteLocalNow,
  deleteRemote,
  paneAction,
  remoteName,
  transferLabel,
  transfer,
  trashLocal,
  TRASH_LABEL,
} from "./actions";
import { openTab } from "./localtabs";
import { openWithItems } from "./info";
import { canDocWindow, openPreview } from "./preview";
import { hasSub, hoverSub, openSub, setSub, subKey } from "./submenu";
import { printable } from "./photoprint";
import { canEditText } from "./files";
import { canEditPhoto } from "./photosave";
import { newWindow } from "./windows";
import { canManagePolicy } from "./policy";
import { canSpeedTest } from "./speedtest";
import { canArchive, isArchive } from "./archives";
import { canShrink } from "./videosize";
import { backupHere } from "./iphonebackup";
import { syncMenu } from "./sync";
import { SYS } from "./frame";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { local, remote } from "./panes";
import { app } from "./state";
import type { Item as Entry } from "./types";
import { $, esc, fail, IS_MAC, toast } from "./util";

type Item = [action: string, label: string, iconName: string];

/** The pane the open menu belongs to (any of the remote views, or local). */
let menuPane: Pane = local;
/** A folder tree's row was right-clicked: the menu acts on that folder, not on the pane's selection. */
let folder: { item: Entry; done?: (act: string) => void } | null = null;

/** Opens the menu at (x, y); `above` = grow upward from y (used by the bottom selection bar). */
export function showMenu(p: Pane, x: number, y: number, above = false) {
  const sel = p.selectedItems();
  const one = sel.length === 1 ? sel[0] : null;
  const items: (Item | "-")[] = [];
  const sync = syncMenu(p, sel);
  // ☁ rows (only on the server) aren't on this disk: only the sync items apply to them.
  if (sel.some((e) => e.ghost)) {
    items.push(...sync);
    return draw(p, items, x, y, above);
  }
  // Two menus (DESIGN.md §9 F13): one for the selected items, one for the folder itself (a right-click on
  // empty space deselects). Each feature adds one row; the rest lives in ⌘K.
  if (sel.length) {
    // Open · share · copy, then the transfer right below Copy path (design ref M1, 2026-12-06).
    if (one?.dir) items.push(["open-dir", "Open folder", "folder"]);
    if (one?.dir && !p.onRight) items.push(["new-tab", "Open in new tab", "tabs"]);
    if (one?.dir && !p.search && (!p.isRemote || p.bucket)) items.push(["new-window", "Open in new window", "window"]);
    if (one && p.search) items.push(["show-in-folder", "Show in its folder", "folder"]);
    if (one && !one.dir) items.push(["preview", "Preview", "eye"], ["open-with", "Open with", "external"]);
    if (one && (canEditPhoto(one) || (canEditText(one) && !p.onDevice))) items.push(["edit-photo", "Edit", "pencil"]);
    if (!p.onDevice && sel.every(canShrink)) items.push(["shrink", "Reduce size…", "film"]);
    if (printable(sel).length === sel.length) items.push(["print", "Print…", "print"]);
    if (canDocWindow(one)) items.push(["doc-window", "Open in new window", "window"]);
    if (!p.isRemote && one) items.push(["reveal", SYS.reveal, "search"]);
    // Share… = the system share sheet, both sides (remote items come to temp first); Share link… = a link
    // that expires, one remote file.
    if (canShare()) items.push(["share", "Share…", "share"]);
    if (one && !one.dir && canShareLink(p)) items.push(["share-link", "Share link…", "link"]);
    if (one && !one.dir && canManagePolicy(p)) items.push(["public-link", "Copy public link", "link"]);
    items.push(["info", "Get info", "info"]);
    if (!p.search) items.push(["cut", "Cut", "copy"], ["copy", "Copy", "copy"]);
    if (one) items.push(["copy-path", "Copy path", "copy"]);
    items.push(["transfer", transferLabel(p), p.onRight ? "arrowLeft" : "arrowRight"]);
    // Search results come from many folders: folder-level actions belong to a folder view.
    if (!p.search) {
      items.push("-");
      if (one) items.push(["rename", "Rename", "pencil"]);
      items.push(["move", "Move to…", "folder"], ["duplicate", "Duplicate", "copy"]);
      if (canArchive(p)) {
        // .tar.gz is in ⌘K: one row per feature here.
        if (one && !one.dir && isArchive(one.name)) items.push(["extract", "Extract here", "archive"]);
        else items.push(["zip", "Compress to .zip", "archive"]);
      }
      if (sel.some((e) => e.dir)) items.push(["size", "Calculate folder size", "sigma"]);
    }
    if (sync.length) items.push("-", ...sync);
    items.push("-", ["delete", p.isRemote ? `Delete from ${remoteName(p)}` : TRASH_LABEL, "trash"]);
  } else if (p.search) {
    items.push(["end-search", "Back to the folder", "x"]);
  } else {
    items.push(["mkdir", "New folder", "folderPlus"]);
    if (clipCount()) items.push(["paste", `Paste ${clipCount() === 1 ? "1 item" : `${clipCount()} items`}`, "copy"]);
    items.push(["refresh", "Refresh", "refresh"], ["info", "Get info", "info"]);
    if (!p.isRemote) items.push(["reveal", SYS.reveal, "search"]);
    items.push(["copy-path", "Copy folder path", "copy"]);
    if (!p.onRight) items.push(["new-tab", "Open this folder in a new tab", "tabs"]);
    if (!p.isRemote || p.bucket) items.push(["new-window", "Open this folder in a new window", "window"]);
    items.push("-", ["size", "Total size, subfolders included", "sigma"]);
    if (remote.bucket)
      items.push(["compare", p.isRemote ? "Compare with this computer…" : "Compare with remote…", "compare"]);
    if (!p.isRemote) items.push(["hidden", app.showHidden ? "Hide hidden files" : "Show hidden files", "eye"]);
    if (sync.length) items.push("-", ...sync);
    if (canManagePolicy(p)) items.push("-", ["policy", "Access policy…", "key"]);
    // iPhone (experimental): every app's files come from a backup, shown in Backup/. Delete backup is in ⌘K.
    if (backupHere(p)) items.push("-", ["iphone-backup", "Back up iPhone to read app files…", "archive"]);
    if (p.isRemote) {
      // Split view / Close this view are on the remote tab's right-click menu (tabs.ts), not here.
      if (canSpeedTest() && p.bucket) items.push("-", ["speed-test", "Speed test from here…", "gauge"]);
    }
  }
  draw(p, items, x, y, above);
  const row = $("ctx").querySelector<HTMLElement>('[data-a="open-with"]');
  if (row && one)
    setSub(
      row,
      () => openWithItems(p, one, () => openPreview(p, one)),
      () => ($("ctx").hidden = true),
    );
}

/** At most this many rows (separators don't count); anything past it is in ⌘K. */
const MAX_ROWS = 16;

/** Right-click on a folder in a folder tree (tree.ts): what you can do with it without opening it first.
 * `keep`: the folder you're in or one above it (or a disk / bucket top), so it can't be deleted from here.
 * `done` runs after an action (the tree re-lists the parent after a delete). */
export function showFolderMenu(
  p: Pane,
  item: Entry,
  x: number,
  y: number,
  keep: boolean,
  done?: (act: string) => void,
) {
  const items: (Item | "-")[] = [["open-dir", "Open folder", "folder"]];
  if (!p.onRight) items.push(["new-tab", "Open in new tab", "tabs"]);
  if (!p.isRemote || p.bucket) items.push(["new-window", "Open in new window", "window"]);
  if (!p.isRemote) items.push(["reveal", SYS.reveal, "search"]);
  items.push(["copy-path", "Copy path", "copy"]);
  items.push(["transfer", transferLabel(p), p.onRight ? "arrowLeft" : "arrowRight"]);
  if (!keep) items.push("-", ["delete", p.isRemote ? `Delete from ${remoteName(p)}` : TRASH_LABEL, "trash"]);
  draw(p, items, x, y, false);
  folder = { item, done };
}

async function folderAction(p: Pane, f: NonNullable<typeof folder>, act: string) {
  const key = f.item.key;
  const run: Record<string, () => unknown> = {
    "open-dir": () => p.go(key),
    "new-tab": () => openTab(key),
    "new-window": () => newWindow({ pane: p, dir: key }),
    reveal: () => invoke("reveal", { path: key }).catch(fail),
    "copy-path": () =>
      navigator.clipboard.writeText(p.isRemote ? `${p.bucket}/${key}` : key).then(() => toast("Copied")),
    transfer: () => transfer(p, [f.item]),
    delete: () => (p.isRemote ? deleteRemote(p, [f.item]) : trashLocal([f.item])),
    "delete-now": () => (p.isRemote ? deleteRemote(p, [f.item]) : deleteLocalNow([f.item])),
  };
  await run[act]?.();
  f.done?.(act);
}

function draw(p: Pane, all: (Item | "-")[], x: number, y: number, above: boolean) {
  const m = $("ctx");
  folder = null;
  // Too many rows: drop from the end (the least used: sync, folder tools) but keep Delete. Dropping from
  // the top used to cut Share… and the links on panes with sync items.
  let extra = all.filter((it) => it !== "-").length - MAX_ROWS;
  const items = [...all];
  for (let i = items.length - 1; i >= 0 && extra > 0; i--) {
    const it = items[i];
    if (it === "-" || it[0] === "delete") continue;
    items.splice(i, 1);
    extra--;
  }
  while (items[0] === "-") items.shift();
  while (items.at(-1) === "-") items.pop();
  for (let i = items.length - 1; i > 0; i--) if (items[i] === "-" && items[i - 1] === "-") items.splice(i, 1);
  hl = -1;
  m.innerHTML = items
    .map((it) =>
      it === "-"
        ? "<hr/>"
        : it[0] === "delete" && !p.isRemote
          ? `<div data-a="delete" class="danger" data-l0="${esc(it[1])}">${icon(it[2])}<span>${esc(it[1])}</span></div>`
          : `<div data-a="${it[0]}"${it[0] === "delete" ? ' class="danger"' : ""}>${icon(it[2])}<span>${esc(it[1])}</span></div>`,
    )
    .join("");
  menuPane = p;
  swapDelete();
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  const top = above ? y - r.height : y;
  m.style.top = `${Math.max(4, Math.min(top, innerHeight - r.height - 4))}px`;
}

/** ⌥ (macOS) / ⇧ (Windows, Linux) held: this computer's Delete row becomes Delete Immediately
 *  (ADR-076), as Finder's menus do with ⌥; it swaps back when the key is let go. */
let modHeld = false;
const modOf = (ev: KeyboardEvent | MouseEvent) => (IS_MAC ? ev.altKey : ev.shiftKey);
function swapDelete() {
  const row = $("ctx").querySelector<HTMLElement>("[data-l0]");
  if (!row) return;
  row.dataset.a = modHeld ? "delete-now" : "delete";
  row.querySelector("span")!.textContent = modHeld ? DELETE_NOW_LABEL : row.dataset.l0!;
}

/** The keyboard highlight (↑↓), shared with the pointer so there's one gray row, as in popover.ts. */
let hl = -1;
const rowsOf = () => [...$("ctx").querySelectorAll<HTMLElement>("[data-a]")];
function paintHl() {
  rowsOf().forEach((r, i) => r.classList.toggle("hl", i === hl));
  rowsOf()[hl]?.scrollIntoView({ block: "nearest" });
}
function choose(row: HTMLElement | undefined) {
  $("ctx").hidden = true;
  const act = row?.dataset.a;
  if (!act) return;
  if (folder) void folderAction(menuPane, folder, act);
  else paneAction(menuPane, act);
}

export function setupMenu() {
  // No browser menu, except where a text is typed in: Cut, Copy, Paste and spelling are the system's there.
  document.addEventListener("contextmenu", (ev) => {
    if (!(ev.target as Element).closest?.(".vf-edit-text, .vf-repl input")) ev.preventDefault();
  });
  window.addEventListener("contextmenu", (ev) => (modHeld = modOf(ev)), true);
  for (const t of ["keydown", "keyup"] as const)
    window.addEventListener(t, (ev) => {
      if (ev.key !== (IS_MAC ? "Alt" : "Shift")) return;
      modHeld = modOf(ev);
      if ($("ctx").hidden === false) swapDelete();
    });
  document.addEventListener("mousedown", (ev) => {
    if (!(ev.target as HTMLElement).closest("#ctx")) $("ctx").hidden = true;
  });
  $("ctx").addEventListener("click", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>("[data-a]") ?? undefined;
    if (row && hasSub(row)) void openSub(row);
    else choose(row);
  });
  $("ctx").addEventListener("mousemove", (ev) => {
    const i = rowsOf().indexOf((ev.target as HTMLElement).closest<HTMLElement>("[data-a]")!);
    if (i === hl) return;
    hl = i;
    paintHl();
    if (i >= 0) hoverSub(rowsOf()[i]);
  });
  $("ctx").addEventListener("mouseleave", () => hl >= 0 && ((hl = -1), paintHl()));
  // Capture phase: the open menu gets ↑↓ ↵ Esc before the panes' shortcuts (keyboard.ts).
  document.addEventListener(
    "keydown",
    (ev) => {
      if ($("ctx").hidden !== false || subKey(ev, rowsOf()[hl])) return;
      const n = rowsOf().length;
      if (ev.key === "Escape") $("ctx").hidden = true;
      else if (ev.key === "ArrowDown") hl = n ? (hl + 1) % n : -1;
      else if (ev.key === "ArrowUp") hl = n ? (hl < 0 ? n - 1 : (hl - 1 + n) % n) : -1;
      else if (ev.key === "Enter" && hl >= 0) choose(rowsOf()[hl]);
      else if (ev.key === "Tab") $("ctx").hidden = true;
      else return;
      ev.preventDefault();
      ev.stopPropagation();
      paintHl();
    },
    true,
  );
  window.addEventListener("blur", () => ($("ctx").hidden = true));
}
