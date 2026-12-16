// Global keyboard shortcuts. The full table is in README.md — update both together.

import { deleteLocalNow, deleteRemote, openItem, paneAction, transfer, trashLocal } from "./actions";
import { active, closeView, cyclePane, local, remote, remotes, switchTo } from "./panes";
import {
  canDocWindow,
  closePreview,
  officeScroll,
  openDocWindow,
  officeZoom,
  openPreview,
  previewStep,
  pv,
  pvItem,
  toggleActual,
  toggleBar,
} from "./preview";
import { openSettings, splitView } from "./settings";
import { copyPath, editPath, openPalette } from "./palette";
import { duplicateItems, redo, renameItem, undo } from "./fileops";
import { cancelCut, copyItems, paste } from "./clipboard";
import { showInfo } from "./info";
import { back, forward } from "./history";
import { zoomStep } from "./zoom";
import { navKey, stepTile, toggleDetails } from "./gallery";
import { $, IS_MAC } from "./util";
import type { Pane } from "./pane";

/** Letters typed in a list jump to the first name that starts with them (design F6). The typed text
 * resets after a second without keys; accents and case don't count ("anh" finds "Ảnh"). */
const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
let typed = "";
let typedAt = 0;
let typedTimer = 0;
function typeToSelect(p: Pane, ch: string) {
  const now = performance.now();
  typed = now - typedAt > 1000 ? ch : typed + ch;
  typedAt = now;
  const q = fold(typed);
  const i = p.view.findIndex((e) => fold(e.name).startsWith(q));
  let bubble = p.el.querySelector<HTMLElement>(".typesel");
  if (!bubble) {
    bubble = document.createElement("div");
    bubble.className = "typesel";
    bubble.setAttribute("aria-hidden", "true");
    p.el.append(bubble);
  }
  bubble.textContent = typed;
  bubble.classList.toggle("miss", i < 0);
  bubble.hidden = false;
  clearTimeout(typedTimer);
  typedTimer = window.setTimeout(() => (bubble.hidden = true), 1000);
  if (i >= 0) p.selectIndex(i);
}
const typing = () => performance.now() - typedAt < 1000 && typed !== "";
/** Backspace while typing a name: drop the last letter and select by what's left. */
function untype(p: Pane) {
  const rest = typed.slice(0, -1);
  typed = "";
  if (rest) return typeToSelect(p, rest);
  typedAt = 0;
  const bubble = p.el.querySelector<HTMLElement>(".typesel");
  if (bubble) bubble.hidden = true;
}
import { newWindow } from "./windows";
import { expand, type Side } from "./tabs";
import { closesTab, closeTab, cycleTab, nthTab, reopenTab, tabCount } from "./localtabs";

function onKey(ev: KeyboardEvent) {
  const mod = ev.metaKey || ev.ctrlKey;
  const inInput = ev.target instanceof Element && ev.target.matches("input, select, textarea");
  if (["settings", "ask", "palette", "compare"].some((id) => $<HTMLDialogElement>(id).open)) return;
  if (document.querySelector("#conflict[open]")) return;

  // Preview open: it owns the keyboard.
  if (pv) {
    const item = pvItem();
    if (ev.key === "Escape" || ev.key === " ") closePreview();
    // An Office document: ↑ ↓ PgUp PgDn Home End scroll its pages, + − 0 zoom them (officeview.ts).
    else if (ev.key === "Enter" && ev.shiftKey && !mod && canDocWindow(item))
      return void (ev.preventDefault(), openDocWindow(pv.pane, item));
    else if (!mod && officeScroll(ev.key, ev.defaultPrevented)) return void ev.preventDefault();
    else if ((ev.key === "+" || ev.key === "=") && officeZoom(1)) return void ev.preventDefault();
    else if (ev.key === "-" && officeZoom(-1)) return void ev.preventDefault();
    else if (ev.key === "0" && officeZoom(0)) return void ev.preventDefault();
    else if (ev.key === "ArrowRight" || ev.key === "ArrowDown") previewStep(1);
    else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") previewStep(-1);
    else if (ev.key === "F5" || (mod && ev.key === "Enter")) item && transfer(pv.pane, [item]);
    // F hides the toolbar (H still does); real full screen is the window's green button / ⌃⌘F.
    else if (!mod && /^[fhFH]$/.test(ev.key)) toggleBar();
    else if (!mod && (ev.key === "z" || ev.key === "Z")) toggleActual();
    // Zoom the picture: + − (⌘ or not), 0 back to fit (zoom.ts).
    else if (ev.key === "+" || ev.key === "=") zoomStep(1);
    else if (ev.key === "-") zoomStep(-1);
    else if (ev.key === "0") zoomStep(0);
    else return;
    ev.preventDefault();
    return;
  }

  // ⌃⌘← / ⌃⌘→ expand this computer / the remote, ⌃⌘↓ both side by side (tabs.ts). Ctrl+Alt elsewhere:
  // Windows keeps Win+Ctrl+arrows for its virtual desktops.
  if (ev.ctrlKey && (IS_MAC ? ev.metaKey : ev.altKey) && !inInput) {
    const to = { ArrowLeft: "local", ArrowRight: "remote", ArrowDown: "" }[ev.key] as Side | undefined;
    if (to !== undefined) return (ev.preventDefault(), expand(to));
  }
  // Show / hide hidden files on this computer, as Finder (⌘⇧.) and Linux file managers (Ctrl+H) do.
  if (
    !inInput &&
    (IS_MAC
      ? ev.metaKey && ev.shiftKey && ev.code === "Period"
      : ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.code === "KeyH")
  )
    return (ev.preventDefault(), paneAction(local, "hidden"));
  if (mod && ev.key === ",") return (ev.preventDefault(), openSettings());
  if (mod && ev.key === "r") return (ev.preventDefault(), active.load(true));
  if (mod && ev.key === "k") return (ev.preventDefault(), openPalette());
  if (mod && ev.key.toLowerCase() === "n" && !ev.shiftKey) return (ev.preventDefault(), newWindow());
  if (mod && ev.key === "l") return (ev.preventDefault(), editPath(active));
  // ⌥⌘C copies the folder's path (the path bar has no copy button, DESIGN.md §4.2).
  if (mod && ev.altKey && ev.code === "KeyC" && !inInput) return (ev.preventDefault(), copyPath(active));
  if (mod && ev.key === "f") return (ev.preventDefault(), active.toggleFilter(true));
  // File ops: F2 renames, ⌘Z undoes the last rename / move / duplicate.
  if (!inInput) {
    if (ev.key === "F2" && active.selectedItems().length === 1)
      return (ev.preventDefault(), renameItem(active, active.selectedItems()[0]));
    if (mod && ev.key.toLowerCase() === "z" && !ev.shiftKey) return (ev.preventDefault(), undo());
    // Redo: ⇧⌘Z everywhere, Ctrl+Y too (the Windows habit; design F0 "also accepted").
    if (
      (mod && ev.key.toLowerCase() === "z" && ev.shiftKey) ||
      (ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === "y")
    )
      return (ev.preventDefault(), redo());
    if (mod && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "d" && active.selectedItems().length)
      return (ev.preventDefault(), duplicateItems(active, active.selectedItems()));
    // Copy, cut, paste files (design F1); ⌥⌘V pastes as a move. ⌥⌘C stays "copy path" (above).
    if (mod && !ev.altKey && !ev.shiftKey && (ev.code === "KeyC" || ev.code === "KeyX"))
      return (ev.preventDefault(), copyItems(active, ev.code === "KeyX"));
    if (mod && !ev.shiftKey && ev.code === "KeyV") return (ev.preventDefault(), paste(active, ev.altKey));
    // Get info (design F9): ⌘I, Alt+↵ (the Windows habit).
    if ((mod && !ev.altKey && !ev.shiftKey && ev.code === "KeyI") || (ev.altKey && !mod && ev.key === "Enter"))
      return (ev.preventDefault(), showInfo(active));
    // ⌥⌘A selects nothing (Finder).
    if (mod && ev.altKey && ev.code === "KeyA") return (ev.preventDefault(), (active.selected.clear(), active.paint()));
  }
  // Back up a level: ⌘[ goes up and restores the folder as it was left (history.ts).
  if (mod && ev.key === "[") return (ev.preventDefault(), back(active));
  if (mod && ev.key === "]") return (ev.preventDefault(), forward(active));
  // This computer's tabs (W4): ⌃Tab / ⌃⇧Tab, ⌘1…⌘9, ⌘⇧T reopens the last closed one.
  if (ev.key === "Tab" && ev.ctrlKey && tabCount() > 1) return (ev.preventDefault(), cycleTab(ev.shiftKey ? -1 : 1));
  if (mod && !ev.altKey && !ev.shiftKey && /^[1-9]$/.test(ev.key) && tabCount() > 1)
    return (ev.preventDefault(), nthTab(Number(ev.key)));
  if (mod && ev.shiftKey && ev.key.toLowerCase() === "t") return (ev.preventDefault(), reopenTab());
  // ⌥⌘1 / 2 / 3: List, Grid, Gallery (K12; ⌘1–9 are the tabs). ⌘+ / ⌘− change the grid's tile size.
  if (mod && ev.altKey && !inInput && /^Digit[123]$/.test(ev.code))
    return (ev.preventDefault(), active.setMode((["list", "grid", "gallery"] as const)[+ev.code.slice(5) - 1]));
  // Gallery: ⌥← ⌥→ the folder before / after, ⌥↑ up, ⌥↓ the first folder inside; I shows the details.
  if (active.isGallery && ev.altKey && !mod && !ev.shiftKey && !inInput && ev.key.startsWith("Arrow"))
    return (ev.preventDefault(), navKey(active, ev.key));
  if (active.isGallery && !mod && !ev.altKey && !inInput && ev.code === "KeyI")
    return (ev.preventDefault(), toggleDetails(active));
  if (mod && !inInput && active.mode === "grid" && (ev.key === "=" || ev.key === "+" || ev.key === "-"))
    return (ev.preventDefault(), stepTile(active, ev.key === "-" ? -1 : 1));
  if (ev.key === "Tab" && !inInput) return (ev.preventDefault(), cyclePane(ev.shiftKey));
  // Remote views (ADR-029): ⌘\ splits the focused view, ⌘W closes it (never the last one). On this
  // computer's side ⌘W closes the tab instead (W4).
  if (mod && ev.key === "\\") return (ev.preventDefault(), splitView(remote));
  if (mod && ev.key.toLowerCase() === "w" && closesTab()) return (ev.preventDefault(), closeTab());
  if (mod && ev.key.toLowerCase() === "w" && remotes.length > 1) return (ev.preventDefault(), closeView(remote));
  if (inInput) {
    if (ev.key === "Escape" || ev.key === "ArrowDown") {
      (ev.target as HTMLElement).blur();
      active.list.focus();
      if (ev.key === "ArrowDown") active.selectIndex(0);
    }
    return;
  }

  const p = active;
  const sel = p.selectedItems();
  const i = p.cursor();
  // Type to select: a letter (or a space while a name is being typed) without ⌘ / Ctrl / ⌥.
  if (!mod && !ev.altKey && ev.key.length === 1 && (ev.key !== " " || typing()) && !p.isEditing)
    return (ev.preventDefault(), typeToSelect(p, ev.key));
  // While a name is being typed, Backspace takes back a letter: it never deletes or goes up.
  if (ev.key === "Backspace" && !mod && typing() && !p.isEditing) return (ev.preventDefault(), untype(p));
  // Home / End / PgUp / PgDn on every platform (Mac keyboards: Fn + arrows); ⌥↑ ⌥↓ too, outside the
  // gallery (which uses them for folders). ⇧ selects the range.
  const last = p.view.length - 1;
  const jump =
    ev.key === "Home" || (ev.altKey && !mod && ev.key === "ArrowUp")
      ? 0
      : ev.key === "End" || (ev.altKey && !mod && ev.key === "ArrowDown")
        ? last
        : ev.key === "PageUp"
          ? Math.max(0, i - p.pageSize())
          : ev.key === "PageDown"
            ? Math.min(last, (i < 0 ? 0 : i) + p.pageSize())
            : -1;
  if (jump >= 0 && last >= 0) return (ev.preventDefault(), p.selectIndex(jump, ev.shiftKey));
  switch (true) {
    case ev.key === "F5" || (mod && ev.key === "Enter"):
      transfer(p, sel);
      break;
    // ⇧↵: an Office file in a window of its own (design O).
    case ev.key === "Enter" && ev.shiftKey && !mod && canDocWindow(sel[0]) && sel.length === 1:
      void openDocWindow(p, sel[0]);
      break;
    case ev.key === "Enter" || (ev.key === "ArrowDown" && mod):
      if (sel.length === 1) p.activate(sel[0]);
      break;
    // Grid view: arrows move around the grid; Tab still switches panes.
    case p.isGrid && !mod && (ev.key === "ArrowLeft" || ev.key === "ArrowRight"):
      p.selectIndex(
        i < 0 ? 0 : Math.max(0, Math.min(p.view.length - 1, i + (ev.key === "ArrowLeft" ? -1 : 1))),
        ev.shiftKey,
      );
      break;
    case p.isGrid && !mod && (ev.key === "ArrowDown" || ev.key === "ArrowUp"):
      p.selectIndex(
        i < 0 ? 0 : Math.max(0, Math.min(p.view.length - 1, i + (ev.key === "ArrowUp" ? -p.cols : p.cols))),
        ev.shiftKey,
      );
      break;
    case ev.key === "ArrowDown": {
      const from = ev.shiftKey ? p.view.findLastIndex((e) => p.selected.has(e.key)) : i;
      p.selectIndex(i < 0 ? 0 : from + 1, ev.shiftKey);
      break;
    }
    case ev.key === "ArrowUp" && mod:
      p.up();
      break;
    case ev.key === "ArrowUp":
      p.selectIndex(i < 0 ? 0 : i - 1, ev.shiftKey);
      break;
    case ev.key === "ArrowLeft" && !mod:
      switchTo(local);
      break;
    case ev.key === "ArrowRight" && !mod:
      switchTo(remote);
      break;
    case ev.key === " ":
      if (sel.length === 1 && !sel[0].dir) openPreview(p, sel[0]);
      break;
    // The Mac "delete" key is Backspace: it deletes there (⌘↑ goes up). Elsewhere Backspace goes up,
    // like Explorer, and Delete deletes.
    // Delete Immediately (ADR-076): ⌥⌘⌫ as in Finder, ⇧Del as in File Explorer. Always asks.
    case (ev.key === "Backspace" && mod && ev.altKey) || (ev.key === "Delete" && ev.shiftKey):
      if (p.isRemote) deleteRemote(p);
      else deleteLocalNow();
      break;
    case ev.key === "Delete" || (ev.key === "Backspace" && (mod || IS_MAC)):
      if (p.isRemote) deleteRemote(p);
      else trashLocal(undefined, true);
      break;
    case ev.key === "Backspace":
      p.up();
      break;
    case mod && ev.key === "a":
      p.selected = new Set(p.view.map((e) => e.key));
      p.paint();
      break;
    case mod && ev.key === "o":
      if (sel.length === 1 && !sel[0].dir) openItem(p, sel[0]);
      break;
    case ev.key === "Escape":
      // Esc cancels a cut first (design F1), then leaves search results (with nothing selected),
      // else clears the selection.
      if (cancelCut()) break;
      if (p.search && !p.selected.size) p.load();
      p.selected.clear();
      p.paint();
      break;
    default:
      return;
  }
  ev.preventDefault();
}

export function setupKeyboard() {
  document.addEventListener("keydown", onKey);
}
