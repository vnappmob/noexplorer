// Global keyboard shortcuts. The full table is in README.md — update both together.

import { deleteRemote, openItem, paneAction, transfer, trashLocal } from "./actions";
import { active, closeView, cyclePane, local, remote, remotes, switchTo } from "./panes";
import { closePreview, openPreview, previewStep, pv, pvItem, toggleActual, toggleBar } from "./preview";
import { openSettings, splitView } from "./settings";
import { copyPath, editPath, openPalette } from "./palette";
import { renameItem, undo } from "./fileops";
import { back, forward } from "./history";
import { zoomStep } from "./zoom";
import { navKey, stepTile, toggleDetails } from "./gallery";
import { $, IS_MAC } from "./util";
import { newWindow } from "./windows";
import { expand, type Side } from "./tabs";
import { closesTab, closeTab, cycleTab, nthTab, reopenTab, tabCount } from "./localtabs";

function onKey(ev: KeyboardEvent) {
  const mod = ev.metaKey || ev.ctrlKey;
  const inInput = ev.target instanceof Element && ev.target.matches("input, select, textarea");
  if (["settings", "ask", "palette", "compare"].some((id) => $<HTMLDialogElement>(id).open)) return;

  // Preview open: it owns the keyboard.
  if (pv) {
    const item = pvItem();
    if (ev.key === "Escape" || ev.key === " ") closePreview();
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
  switch (true) {
    case ev.key === "F5" || (mod && ev.key === "Enter"):
      transfer(p, sel);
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
    case ev.key === "Delete" || (ev.key === "Backspace" && (mod || IS_MAC)):
      if (p.isRemote) deleteRemote(p);
      else trashLocal();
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
      // Esc leaves search results (with nothing selected), else clears the selection.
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
