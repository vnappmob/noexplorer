// The keyboard while a file is open (design X9), the same in the preview (keyboard.ts) and in windows of
// their own (docwin.ts). First whoever is being typed in, then the document or the viewer, then what the
// key does to the file itself (viewcmds.ts), then leaving or going to the next file. While a file is
// open no key reaches the file list behind it.

import { toggleBars, toggleFull } from "./frame";
import type { OfficeChrome } from "./officeui";
import { IS_MAC } from "./util";
import { keyCommand, type FileActs } from "./viewcmds";
import type { Viewer } from "./viewer";

export type KeyHost = {
  viewer: Viewer;
  chrome: () => OfficeChrome | null;
  acts: () => FileActs | null;
  /** A window with only this file: Space plays or pages, Esc doesn't close it. */
  own: boolean;
  /** ⌘W, Esc, Space: back to the files, or the window closes (asking when something's unsaved). */
  leave: () => void;
  step?: (d: number) => void;
  undo?: () => void;
  palette?: () => void;
};

export function viewerKey(ev: KeyboardEvent, h: KeyHost) {
  const t = ev.target as Element;
  const mod = ev.metaKey || ev.ctrlKey;
  const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
  const take = () => ev.preventDefault();
  const plain = !mod && !ev.altKey && !ev.shiftKey;
  const c = h.chrome();
  if (c?.key(ev) || ev.defaultPrevented) return;
  if (mod && !ev.altKey && !ev.shiftKey && k === "w") return (take(), h.leave());
  if (mod && !ev.altKey && !ev.shiftKey && k === "k") return (take(), h.palette?.());
  if (k === "F11" && !IS_MAC) return (take(), toggleFull());
  // A text being edited: its letters are its own, and nothing but Cancel, Done or leaving ends it.
  const typing = !c && !!h.viewer.content.text?.isEditing;
  const field = !!t.matches?.("input:not([type=range]), textarea, [contenteditable]");
  if (typing && (field || !t.closest?.("[data-bar]")) && h.viewer.typingKey(ev)) return take();
  // A field has its letters. Esc is its own code's too, but a password's (pdf.ts) goes back to the files.
  if (k === "Escape" && t.closest?.(".pdf-lock") && !h.own) return (take(), h.leave());
  if (field && !t.closest(".ox-ced.idle")) return;
  if (!c && h.viewer.key(ev)) return void (t.matches?.("input[type=range]") || take());
  // A focused button is pressed by ↵ and Space.
  if ((k === " " || k === "Enter") && t.closest?.("button, [role=menu]")) return;

  const acts = h.acts();
  const editing = !!c?.isEditing || typing;
  const cmd = acts && keyCommand(ev, acts.family, editing);
  if (cmd === "none") return take();
  if (cmd) {
    take();
    if (!ev.repeat) void acts!.run[cmd]?.(document.body);
    return;
  }

  if (typing) return;
  const side = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0;
  if (side && ev.altKey && !mod && !ev.shiftKey && !editing) return (take(), h.step?.(side));
  if (c) {
    const pdf = !!c.doc.pdf;
    if (k === "Escape") return editing || h.own ? undefined : (take(), h.leave());
    if (mod || pdf) {
      if (k === "+" || k === "=") return (take(), c.command("zoom-in"));
      if (k === "-") return (take(), c.command("zoom-out"));
      if (k === "0") return (take(), c.command("zoom-100"));
    }
    if (pdf && plain && k === "f") return (take(), toggleBars());
    if (pdf && plain && k === "z") return (take(), c.view.setZoom("fit-page"));
    if (mod && k === "c" && !IS_MAC) return void (c.view.copy() && take());
    if (mod && !ev.shiftKey && !ev.altKey && k === "a") return (take(), c.view.selectAll());
    if (!mod && (c.view.scrollKey(ev) || k.startsWith("Arrow"))) take();
    return;
  }

  const { text, zip, book } = h.viewer.content;
  if (k === "Escape") return h.own ? undefined : (take(), h.leave());
  if (k === " " && !mod) {
    if (!h.own) return (take(), h.leave());
    return void (h.viewer.playPause() && take());
  }
  if (plain && k === "f") return (take(), toggleBars());
  if (mod && !ev.altKey && !ev.shiftKey && k === "z" && h.undo) return (take(), h.undo());
  if (mod && !ev.altKey && !ev.shiftKey && k === "c") {
    // Selected words are copied by the webview; nothing selected: the file.
    if (!getSelection()?.isCollapsed) return;
    if (text?.copyWords()) return take();
    return (take(), void acts?.run.copy?.(document.body));
  }
  // Text and lists scroll with the arrows; elsewhere they go to the file beside this one.
  if (plain && !text && !zip && !book) {
    if (side) return (take(), h.step?.(side));
    if (k === "ArrowDown" || k === "ArrowUp") return (take(), h.step?.(k === "ArrowDown" ? 1 : -1));
  }
}
