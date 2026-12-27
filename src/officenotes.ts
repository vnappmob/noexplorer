// A sheet's notes and links over its cells (design O14): the red corner of a cell with a note (and
// the amber one, on the left, of a value that may be out of date), and a
// small card with the note's thread or the link's address, under the pointer or on the selected cell.
// A link is followed from its card or with ⌘-click; a web address asks first and shows itself whole.
// The notes come from office.rs `office_notes` through officeview.ts.

import { openUrl } from "@tauri-apps/plugin-opener";
import {
  commentAt,
  linkAt,
  linkTarget,
  type SpreadsheetCellComment,
  type SpreadsheetCellLink,
} from "amba-office-render";
import { icon } from "./icons";
import { a1, type OfficeView } from "./officeview";
import { esc, IS_MAC, toast } from "./util";

/** The pointer rests this long before a card shows, and may leave its cell this long to reach it. */
const SHOW = 250;
const HIDE = 300;

export class NoteLayer {
  readonly el = document.createElement("div");
  private card: HTMLElement | null = null;
  /** The cell the card is about, and the one the pointer is on. */
  private shownAt = "";
  private over = "";
  private timer = 0;
  private frame = 0;
  private off = new AbortController();

  constructor(
    private host: HTMLElement,
    private view: () => OfficeView,
  ) {
    this.el.className = "ox-marks";
    host.append(this.el);
    const signal = this.off.signal;
    host.addEventListener("mousemove", (ev) => this.hover(ev), { signal, passive: true });
    host.addEventListener("mouseleave", () => this.later(null), { signal });
    // Before the grid: ⌘-click follows the link and leaves the selection alone.
    host.addEventListener("mousedown", (ev) => this.press(ev), { signal, capture: true });
  }

  /** Puts the corners where their cells are now. */
  draw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const size = (h: number) => Math.max(4, Math.min(8, h / 3));
      const aged = this.view()
        .agedMarks()
        .map((m) => `<i class="aged" style="left:${m.left}px;top:${m.top}px;--s:${size(m.height)}px"></i>`);
      this.el.innerHTML = this.view()
        .noteMarks()
        .map(
          (m) =>
            `<i class="${m.done ? "done" : ""}" style="left:${m.left + m.width}px;top:${m.top}px;--s:${size(m.height)}px"></i>`,
        )
        .concat(aged)
        .join("");
    });
  }

  /** The selection moved to one cell: its note or link shows, as if pointed at. */
  selected(row: number, col: number) {
    if (`${row}:${col}` !== this.shownAt) this.later({ row, col });
  }

  close() {
    clearTimeout(this.timer);
    this.card?.remove();
    this.card = null;
    this.shownAt = this.over = "";
  }
  get shown() {
    return !!this.card;
  }

  destroy() {
    this.close();
    cancelAnimationFrame(this.frame);
    this.off.abort();
    this.el.remove();
  }

  private hover(ev: MouseEvent) {
    if (ev.buttons) return; // Selecting or panning.
    if (this.card?.contains(ev.target as Node)) {
      this.over = this.shownAt;
      return clearTimeout(this.timer);
    }
    const c = (ev.target as Element).closest("button, .ox-fpop, .ox-find, .ox-fall")
      ? null
      : this.view().cellAt(ev.clientX, ev.clientY);
    const k = c ? `${c.row}:${c.col}` : "";
    if (k === this.over) return;
    this.over = k;
    this.later(c);
  }

  /** Shows the card of `at` after a moment, or takes the one shown away. */
  private later(at: { row: number; col: number } | null) {
    clearTimeout(this.timer);
    const k = at ? `${at.row}:${at.col}` : "";
    if (k && k === this.shownAt) return;
    const { note, link } = at ? this.on(at.row, at.col) : { note: null, link: null };
    if (!note && !link) {
      if (this.card) this.timer = window.setTimeout(() => this.close(), HIDE);
      return;
    }
    this.timer = window.setTimeout(() => this.open(at!.row, at!.col, note, link), SHOW);
  }

  private on(row: number, col: number) {
    const n = this.view().notesNow();
    return { note: commentAt(n, row, col), link: linkAt(n, row, col) };
  }

  /** The link of a cell, for the right-click menu. */
  linkOf(row: number, col: number) {
    return this.on(row, col).link;
  }

  private press(ev: MouseEvent) {
    if (this.card && !this.card.contains(ev.target as Node)) this.close();
    if (ev.button !== 0 || !(IS_MAC ? ev.metaKey : ev.ctrlKey) || this.card?.contains(ev.target as Node)) return;
    const c = this.view().cellAt(ev.clientX, ev.clientY);
    const link = c && this.on(c.row, c.col).link;
    if (!link) return;
    ev.preventDefault();
    ev.stopPropagation();
    void followLink(this.view(), link);
  }

  private open(row: number, col: number, note: SpreadsheetCellComment | null, link: SpreadsheetCellLink | null) {
    const box = this.view().boxOf(row, col);
    this.close();
    if (!box) return;
    this.shownAt = `${row}:${col}`;
    const p = document.createElement("div");
    p.className = "ox-card";
    p.setAttribute("role", "note");
    p.setAttribute("aria-label", `${note ? "Note" : "Link"} on ${a1(row, col)}`);
    const said = (c: { author: string; text: string; at: string | null }) =>
      `<div class="ox-said"><b>${esc(c.author || "Note")}</b>${c.at ? `<small>${esc(when(c.at))}</small>` : ""}<p>${esc(c.text)}</p></div>`;
    p.innerHTML =
      (note
        ? `${note.done ? `<span class="ox-done">Resolved</span>` : ""}${[note, ...note.replies].map(said).join("")}`
        : "") +
      (link
        ? `<button type="button" class="ox-golink" title="${esc(address(link))}">${icon("link")}<span>${esc(link.tooltip || address(link))}</span></button>
           <small class="ox-hint">Click to ${linkTarget(link)?.kind === "place" ? "go there" : "open"}, or ${IS_MAC ? "⌘" : "Ctrl"}-click the cell</small>`
        : "");
    if (link) p.querySelector(".ox-golink")!.addEventListener("click", () => void followLink(this.view(), link));
    this.host.append(p);
    this.card = p;
    // Beside the cell; on its other side, or higher, when the window ends there.
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    let left = box.left + box.width + 6;
    if (left + p.offsetWidth > w - 6) left = Math.max(6, box.left - p.offsetWidth - 6);
    p.style.left = `${left}px`;
    p.style.top = `${Math.max(6, Math.min(box.top, h - p.offsetHeight - 6))}px`;
  }
}

/** A thread's time stamp in this computer's own form. */
function when(at: string) {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** Where a link goes, as text: Excel keeps the part after # apart. */
const address = (l: SpreadsheetCellLink) =>
  l.url ? (l.location && !l.url.includes("#") ? `${l.url}#${l.location}` : l.url) : (l.location ?? "");

/** Follows a link: a place in the workbook at once, a web or mail address after asking. The file may
 *  come from anyone, so no other kind of address (a program, a file, a share) is opened. */
export async function followLink(view: OfficeView, l: SpreadsheetCellLink) {
  const to = linkTarget(l);
  if (!to) return toast(`NoExplorer can't find “${address(l)}” in this workbook`, true);
  if (to.kind === "place") {
    const i = to.sheet === null ? view.sheetIndex() : view.sheetNamed(to.sheet);
    if (i < 0) return toast(`The sheet “${to.sheet}” is hidden or missing`, true);
    return view.goToCell(i, to.row, to.col);
  }
  return openAddress(address(l));
}

/** Opens a web or mail address found in a document, after asking; says so when it's anything else. */
export async function openAddress(text: string) {
  let url: URL | null = null;
  try {
    url = new URL(text);
  } catch {
    /* A path beside the workbook: not opened either. */
  }
  if (!url || !["http:", "https:", "mailto:"].includes(url.protocol))
    return toast(`NoExplorer only opens web and mail links. This one goes to ${text}`, true);
  if (await askOpen(url)) await openUrl(url.href).catch((e) => toast(String(e), true));
}

/** Its own dialog: a document window doesn't have the app's #ask. */
function askOpen(url: URL): Promise<boolean> {
  const mail = url.protocol === "mailto:";
  const d = document.createElement("dialog");
  d.className = "ox-print-dlg ox-link-dlg";
  // The parsed address, so a name in look-alike letters shows as what it is (xn--…).
  d.innerHTML = `<form method="dialog"><h3>${icon("link")}${mail ? "Write an email?" : `Open ${esc(url.host)}?`}</h3>
    <p class="ox-addr">${esc(url.href)}</p>
    <p class="ox-note">This link comes from the document, not from NoExplorer.</p>
    <div class="ox-dlg-btns"><button value="cancel" type="submit">Cancel</button><button value="ok" type="submit" class="primary">${mail ? "Open mail app" : "Open in browser"}</button></div></form>`;
  document.body.append(d);
  d.showModal();
  d.querySelector<HTMLButtonElement>("button[value=ok]")!.focus();
  return new Promise((done) =>
    d.addEventListener("close", () => {
      d.remove();
      done(d.returnValue === "ok");
    }),
  );
}
