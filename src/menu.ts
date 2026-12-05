// Right-click / "⋯" menu. Items are action names handled by `paneAction` (actions.ts).

import { paneAction, remoteName, TRASH_LABEL } from "./actions";
import { canManagePolicy } from "./policy";
import { canSpeedTest } from "./speedtest";
import { canArchive, isArchive } from "./archives";
import { backupHere } from "./iphonebackup";
import { syncMenu } from "./sync";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { local, MAX_VIEWS, remote, remotes } from "./panes";
import { app, exp } from "./state";
import { $, esc } from "./util";

type Item = [action: string, label: string, iconName: string];

/** The pane the open menu belongs to (any of the remote views, or local). */
let menuPane: Pane = local;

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
    items.push([
      "transfer",
      p.isRemote ? "Download to this computer" : `Upload to ${remoteName()}`,
      p.isRemote ? "arrowLeft" : "arrowRight",
    ]);
    if (one?.dir) items.push(["open-dir", "Open folder", "folder"]);
    if (one?.dir && exp("windows") && !p.search && (!p.isRemote || p.bucket))
      items.push(["new-window", "Open in new window", "window"]);
    if (one && p.search) items.push(["show-in-folder", "Show in its folder", "folder"]);
    if (one && !one.dir) items.push(["preview", "Quick look", "eye"], ["open", "Open with default app", "external"]);
    if (!p.isRemote && one) items.push(["reveal", "Show in Finder / Explorer", "search"]);
    if (one && p.isRemote && !one.dir) items.push(["link", "Copy 7-day link", "link"]);
    if (one && !one.dir && canManagePolicy(p)) items.push(["public-link", "Copy public link", "link"]);
    if (one) items.push(["copy-path", "Copy path", "copy"]);
    // Search results come from many folders: folder-level actions belong to a folder view.
    if (!p.search) {
      items.push("-");
      if (one) items.push(["rename", "Rename…", "pencil"]);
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
    items.push(["mkdir", "New folder", "folderPlus"], ["refresh", "Refresh", "refresh"]);
    if (!p.isRemote) items.push(["reveal", "Show in Finder / Explorer", "search"]);
    items.push(["copy-path", "Copy folder path", "copy"]);
    if (exp("windows") && (!p.isRemote || p.bucket))
      items.push(["new-window", "Open this folder in a new window", "window"]);
    items.push("-", ["size", "Total size, subfolders included", "sigma"]);
    if (remote.bucket)
      items.push(["compare", p.isRemote ? "Compare with this computer…" : "Compare with remote…", "compare"]);
    if (!p.isRemote) items.push(["hidden", app.showHidden ? "Hide hidden files" : "Show hidden files", "eye"]);
    if (sync.length) items.push("-", ...sync);
    if (canManagePolicy(p)) items.push("-", ["policy", "Access policy…", "key"]);
    // iPhone (experimental): every app's files come from a backup, shown in Backup/. Delete backup is in ⌘K.
    if (backupHere(p)) items.push("-", ["iphone-backup", "Back up iPhone to read app files…", "archive"]);
    if (p.isRemote) {
      items.push("-");
      if (remotes.length < MAX_VIEWS) items.push(["split", "Split view: another account below", "split"]);
      if (remotes.length > 1) items.push(["close-view", "Close this view", "x"]);
      if (canSpeedTest() && p.bucket) items.push(["speed-test", "Speed test…", "gauge"]);
    }
  }
  draw(p, items, x, y, above);
}

/** At most this many rows (separators don't count); anything past it is in ⌘K. */
const MAX_ROWS = 16;

function draw(p: Pane, all: (Item | "-")[], x: number, y: number, above: boolean) {
  const m = $("ctx");
  // Keep Delete (the last row) and drop from the middle-to-end otherwise; then tidy separators.
  let rows = all.filter((it) => it !== "-").length;
  const items = all.filter((it, i) => {
    if (it === "-" || rows <= MAX_ROWS || it[0] === "delete" || i < 2) return true;
    rows--;
    return false;
  });
  while (items[0] === "-") items.shift();
  while (items.at(-1) === "-") items.pop();
  for (let i = items.length - 1; i > 0; i--) if (items[i] === "-" && items[i - 1] === "-") items.splice(i, 1);
  hl = -1;
  m.innerHTML = items
    .map((it) =>
      it === "-"
        ? "<hr/>"
        : `<div data-a="${it[0]}"${it[0] === "delete" ? ' class="danger"' : ""}>${icon(it[2])}<span>${esc(it[1])}</span></div>`,
    )
    .join("");
  menuPane = p;
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  const top = above ? y - r.height : y;
  m.style.top = `${Math.max(4, Math.min(top, innerHeight - r.height - 4))}px`;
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
  if (row?.dataset.a) paneAction(menuPane, row.dataset.a);
}

export function setupMenu() {
  document.addEventListener("contextmenu", (ev) => ev.preventDefault()); // no browser menu
  document.addEventListener("mousedown", (ev) => {
    if (!(ev.target as HTMLElement).closest("#ctx")) $("ctx").hidden = true;
  });
  $("ctx").addEventListener("click", (ev) =>
    choose((ev.target as HTMLElement).closest<HTMLElement>("[data-a]") ?? undefined),
  );
  $("ctx").addEventListener("mousemove", (ev) => {
    const i = rowsOf().indexOf((ev.target as HTMLElement).closest<HTMLElement>("[data-a]")!);
    if (i !== hl) ((hl = i), paintHl());
  });
  $("ctx").addEventListener("mouseleave", () => hl >= 0 && ((hl = -1), paintHl()));
  // Capture phase: the open menu gets ↑↓ ↵ Esc before the panes' shortcuts (keyboard.ts).
  document.addEventListener(
    "keydown",
    (ev) => {
      if ($("ctx").hidden !== false) return;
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
