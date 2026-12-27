// The light Office viewer's chrome (design O5–O11, 2026-12-19): what a user of Excel, Word or
// PowerPoint expects around a document they only read. A toolbar (the file, zoom, Find, Print,
// Open in the default app), Excel's cell bar (name box, fx, the cell's formula), the status bar
// (sheet tabs + Average · Count · Sum + zoom slider; Page n of N + Fit width / Whole page; Slide n
// of N + Normal / Slide Sorter / Slide Show), a find bar, Go to, printing, and PowerPoint's
// thumbnail column, sorter and slide show. The document itself is officeview.ts.
// A PDF (design O18) wears the same chrome: its column has Pages and Outline.
// The preview (preview.ts) and a document window (docwin.ts) both show it. Its bars have the places of
// the viewer's frame (design X, frame.ts): the file and its tools above, zoom below, Edit at the far
// right that becomes Save in the same corner. Editing happens right here (X6): the frame stays, the
// tool row comes in under the bar.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { isFilterToggleKey, plainNumber, type FreezeAction } from "amba-office-render";
import { icon } from "./icons";
import { invoke } from "./ipc";
import { a1, OfficeView, type Bounds, type OpenDoc, type Stats, type ViewState, type Zoom } from "./officeview";
import { Move } from "./officemove";
import { FilterLayer } from "./officefilterui";
import { PageText, textBar } from "./officepages";
import { canEdit, Editing, editKey, type EditState, type Tab, type Where } from "./officeedit";
import { Cells } from "./officecells";
import { csvBar, formatBar, SheetTools } from "./officebar";
import type { Outline, Pdf } from "./pdfview";
import { FindAll } from "./officefindall";
import { followLink, NoteLayer } from "./officenotes";
import { isCsv } from "./files";
import { closeMenu, menuPoint, openMenu, type MenuItem } from "./popover";
import { clearPrint, pageRule, printBox, printNow } from "./printing";
import {
  alwaysHtml,
  barKey,
  cycleParts,
  editHtml,
  glow,
  hint,
  idHtml,
  navHtml,
  segHtml,
  setNav,
  setSeg,
  setZoom,
  toolHtml,
  zoomHtml,
} from "./frame";
import { infoOn, setInfoOn } from "./inforail";
import { openLabel } from "./viewcmds";
import { esc, fmtSize, IS_MAC, toast } from "./util";

export type ChromeOpts = {
  name: string;
  size: number;
  /** Its path when it's on this computer: "Open in Excel" names the app. */
  localPath?: string;
  /** In the preview: ‹ 3 of 12 › and the button for a window of its own. */
  preview?: { step: (d: number) => void };
  /** Share… is offered (macOS). */
  share?: boolean;
  /** ⋯ and the right-click menu: what can be done with the file (viewcmds.ts). */
  more: (anchor: HTMLElement) => void;
  /** The bars' other buttons that act on the file: "share", "window", "open". */
  command: (id: "share" | "window" | "open", anchor: HTMLElement) => void;
  /** The Info column for this file. */
  info: (close: () => void) => HTMLElement;
  /** Space pressed and let go without panning (officemove.ts): the preview closes, a window pages. */
  tapSpace: (shift: boolean) => void;
  /** Editing is switched on (Settings → Office files): which file, who hears about its state, and
   *  `done`: editing is over, read the file again. */
  edit?: { where: Where; changed: (s: EditState) => void; done: () => void };
  /** The document can't be shown at all. */
  onError: (why: string) => void;
};

/** Commands the menu bar and keys send (menubar.ts, docwin.ts). */
export type OfficeCommand =
  | "find"
  | "find-next"
  | "find-prev"
  | "goto"
  | "print"
  | "next-sheet"
  | "prev-sheet"
  | "show"
  | "show-here"
  | "zoom-in"
  | "zoom-out"
  | "zoom-100"
  | "filter"
  | "freeze-at"
  | "freeze-row"
  | "freeze-col"
  | "unfreeze"
  | "edit"
  | "save"
  | "save-copy"
  | "undo"
  | "redo";

const WHAT = { sheet: "sheet", word: "document", slides: "slides", pdf: "PDF" } as const;
const MOD = IS_MAC ? "⌘" : "Ctrl+";
/** The zoom menu's presets, Office's. */
const PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 4];
/** The status bar's figures, in Excel's order, and which show until the user picks (Excel's). */
type StatKey = "average" | "count" | "nums" | "min" | "max" | "sum";
const STAT_ORDER: StatKey[] = ["average", "count", "nums", "min", "max", "sum"];
const STAT_NAME: Record<StatKey, string> = {
  average: "Average",
  count: "Count",
  nums: "Numerical count",
  min: "Minimum",
  max: "Maximum",
  sum: "Sum",
};
const STATS_KEY = "office-stats";
const shownStats = (): StatKey[] => {
  try {
    const v = JSON.parse(localStorage.getItem(STATS_KEY) ?? "null") as StatKey[] | null;
    if (Array.isArray(v)) return STAT_ORDER.filter((k) => v.includes(k));
  } catch {
    /* the default */
  }
  return ["average", "count", "sum"];
};

/** The zoom slider: 10–100 % on its left half, 100–400 % on its right, as Office's. */
const toSlider = (z: number) => (z <= 1 ? ((z - 0.1) / 0.9) * 50 : 50 + ((z - 1) / 3) * 50);
const fromSlider = (p: number) => (p <= 50 ? 0.1 + (p / 50) * 0.9 : 1 + ((p - 50) / 50) * 3);

/** Typed letters keep Space from closing the viewer for this long: somebody is typing words. */
const TYPING_MS = 2000;

const GROUPS = [
  ["home", "Home"],
  ["insert", "Insert"],
  ["data", "Data"],
] as const;

const btn = (a: string, ico: string, title: string, extra = "") =>
  `<button type="button" class="ib" data-a="${a}" title="${esc(title)}" aria-label="${esc(title.replace(/ \(.*\)$/, ""))}"${extra}>${icon(ico)}</button>`;

export class OfficeChrome {
  readonly view: OfficeView;
  readonly el: HTMLDivElement;
  private st: ViewState | null = null;
  private q = (s: string) => this.el.querySelector<HTMLElement>(s)!;
  private kind: OpenDoc["kind"];
  private findOpts = { caseSensitive: false, whole: false };
  private findTimer = 0;
  private statTimer = 0;
  /** Bumped per selection: a slower answer for an older one is dropped. */
  private selTurn = 0;
  private tabNames: string[] = [];
  /** The tabs as the edited file has them: hidden, colored. */
  private sheets: Tab[] = [];
  private thumbs: HTMLButtonElement[] = [];
  private seen: IntersectionObserver | null = null;
  private show: SlideShow | null = null;
  private sorter = false;
  private gone = false;
  private move!: Move;
  /** The filter buttons over a sheet (O13). */
  private filter: FilterLayer | null = null;
  /** The notes' corners and cards, and Find in all sheets with its list (O14). */
  private notes: NoteLayer | null = null;
  private everywhere: FindAll | null = null;
  private allSheets = false;
  /** The edit session (O15); null where this document can't be edited. */
  private editing: Editing | null = null;
  /** Typing in cells, and the format bar with the tabs' tools (O16); there once editing is on. */
  private cells: Cells | null = null;
  private tools: SheetTools | null = null;
  /** Changing a document's paragraphs and slides on their pages (O17); there once editing is on. */
  private text: PageText | null = null;
  private rail: HTMLElement | null = null;
  /** F2: the selected cell opens for typing as soon as editing is on. */
  private typeNow = false;
  private typedAt = 0;
  private openName = "Open in default app";

  constructor(
    host: HTMLElement,
    readonly doc: OpenDoc,
    private opts: ChromeOpts,
  ) {
    this.kind = doc.kind;
    this.el = document.createElement("div");
    this.el.className = `ox ox-${doc.kind}`;
    this.el.innerHTML = this.markup();
    host.append(this.el);
    this.view = new OfficeView(this.q(".ox-doc"), doc, {
      onChange: (s) => this.render(s),
      onError: (why) => opts.onError(why),
      onFindCount: (total, current) => this.findQuery && !this.finding && this.showCount(total, current),
      onFindProgress: (n, total, matches) => this.findProgress(n, total, matches),
      onMove: () => {
        this.filter?.draw();
        this.notes?.draw();
        this.cells?.draw();
        this.text?.draw();
        if (this.filter?.shown) this.filter.close();
        if (this.notes?.shown) this.notes.close();
      },
    });
    if (opts.edit && this.canEdit) {
      const { where, changed } = opts.edit;
      this.editing = new Editing(doc.id, where, async (sheets, show, pages) => {
        if (this.gone) return;
        const s = this.editing!.state!;
        if (sheets && this.kind !== "sheet") await this.reloadPages(pages ?? null);
        else if (sheets) await this.reload(sheets, show);
        if (this.gone) return;
        this.renderEdit(s);
        changed(s);
      });
    }
    this.wire();
    this.drawInfo();
    void openLabel(opts.localPath, opts.name).then((n) => (this.openName = n));
  }

  private get canEdit() {
    return !!this.opts.edit && canEdit(this.opts.name);
  }

  /** A .csv or .tsv: text in cells and nothing else (ADR-091). */
  private get csv() {
    return isCsv(this.opts.name);
  }

  private markup() {
    const k = this.kind;
    const o = this.opts;
    const tools =
      k === "sheet"
        ? toolHtml({
            id: "filter",
            icon: "filter",
            label: "Filter",
            key: IS_MAC ? "⇧⌘L" : "Ctrl+Shift+L",
            on: false,
          }) + toolHtml({ id: "freeze", icon: "freeze", label: "Freeze rows and columns", menu: true })
        : k === "slides"
          ? toolHtml({
              id: "show",
              icon: "play",
              text: "Slide Show",
              label: "Slide Show from the start",
              key: IS_MAC ? "⇧⌘↵" : "F5",
            })
          : "";
    const top = `<div class="vf-top ox-top" data-tauri-drag-region data-bar role="toolbar" aria-label="File">
      ${o.preview ? navHtml() : ""}${idHtml(o.name, o.size)}
      <span class="vf-chip ox-simple" title="Drawn by NoExplorer, not by Office: fonts and layout can differ" hidden>Simplified</span>
      ${this.canEdit ? `<span class="ox-stale" hidden>${icon("alert")}<span></span></span>` : ""}
      ${
        this.canEdit && k === "sheet" && !this.csv
          ? `<div class="ox-groups" hidden>${segHtml(
              "Tools",
              GROUPS.map(([id, text]) => ({ id: `g-${id}`, text })),
              "g-home",
            )}<button type="button" class="vf-pct" data-a="gmenu" aria-haspopup="menu"><span>Home</span>${icon("chevDown")}</button></div>`
          : ""
      }
      <div class="vf-tools">${toolHtml({ id: "find", icon: "search", label: "Find", key: "⌘F" })}${tools}</div>
      <div class="vf-always">${alwaysHtml({ print: true, share: o.share, window: !!o.preview })}</div>
      ${
        this.canEdit
          ? `<div class="ox-editing" hidden><i class="vf-sep"></i>${toolHtml({ id: "undo", icon: "undo", label: "Undo", key: "⌘Z" })}${toolHtml({ id: "redo", icon: "redo", label: "Redo", key: IS_MAC ? "⇧⌘Z" : "Ctrl+Y" })}<button type="button" class="ox-cancel" data-a="done">Cancel</button></div>${editHtml(k === "sheet" ? "F2" : "")}<button type="button" class="vf-edit ox-save" data-a="save" title="Save (${MOD}S)" hidden disabled>${icon("save")}<span>Save</span></button>`
          : ""
      }
    </div>`;
    const cellbar =
      k === "sheet"
        ? `<div class="ox-cellbar">
        <input class="ox-namebox" spellcheck="false" autocomplete="off" aria-label="Name box: type a cell to go to it" title="Go to a cell (⌃G)" value="A1" />
        <span class="ox-fx" aria-hidden="true">fx</span>
        <div class="ox-formula" aria-label="Cell contents"></div>
        ${this.canEdit ? `<textarea class="ox-fedit" rows="1" spellcheck="false" autocomplete="off" aria-label="Cell contents: type to change the cell" hidden></textarea>` : ""}
        <span class="ox-calc" title="The file stored no value for this formula: NoExplorer worked it out" hidden>Calculated</span>
      </div>`
        : "";
    const outline = this.doc.pdf?.outline.length ?? 0;
    const thumbs =
      k === "slides"
        ? `<aside class="ox-thumbs" aria-label="Slides" tabindex="-1"></aside>`
        : k === "pdf" && (this.pageTotal > 1 || outline)
          ? `<div class="ox-side">${
              outline
                ? `<div class="ox-side-tabs" role="tablist"><button type="button" role="tab" data-a="side-pages" aria-selected="true">Pages</button><button type="button" role="tab" data-a="side-outline" aria-selected="false">Outline</button></div>`
                : ""
            }<aside class="ox-thumbs" aria-label="Pages" tabindex="-1"></aside><nav class="ox-outline" aria-label="Outline" hidden></nav></div>`
          : "";
    const sorter =
      k === "slides" ? `<div class="ox-sorter" role="listbox" aria-label="Slide sorter" hidden></div>` : "";
    const find = `<div class="ox-find" role="search" hidden>
      ${icon("search")}<input type="search" placeholder="Find in ${WHAT[k]}" aria-label="Find" spellcheck="false" />
      <span class="ox-fcount" aria-live="polite"></span>
      ${btn("fprev", "chevUp", "Previous (⇧↵)")}${btn("fnext", "chevDown", "Next (↵)")}
      <button type="button" class="ox-tog" data-a="fcase" title="Match case" aria-pressed="false">Aa</button>
      ${k === "sheet" ? `<button type="button" class="ox-tog" data-a="fwhole" title="Match the whole cell" aria-pressed="false">Whole cell</button><button type="button" class="ox-tog" data-a="fall" title="Find in every sheet of the workbook" aria-pressed="false" hidden>All sheets</button>` : ""}
      ${btn("fclose", "x", "Close (Esc)")}
      ${
        this.canEdit
          ? `<span class="ox-rep" hidden>${icon("swap")}<input type="text" placeholder="Replace with" aria-label="Replace with" spellcheck="false" autocomplete="off" />
      ${k === "sheet" ? `<button type="button" class="ox-tog" data-a="rep1" title="Replace this one and go to the next">Replace</button>` : ""}<button type="button" class="ox-tog" data-a="repall">Replace all</button></span>`
          : ""
      }
      <i class="ox-fprog" hidden></i>
    </div>`;
    let foot = "";
    if (k === "sheet")
      foot = `<div class="ox-sheetnav">
          ${btn("sprev", "chevLeft", IS_MAC ? "Previous sheet (⌥⌘←)" : "Previous sheet (Ctrl+PgUp)")}
          ${btn("snext", "chevRight", IS_MAC ? "Next sheet (⌥⌘→)" : "Next sheet (Ctrl+PgDn)")}
          ${btn("slist", "menu", "All sheets", ' aria-haspopup="menu"')}
        </div>
        <div class="ox-tabs" role="tablist" aria-label="Sheets"></div>
        ${this.canEdit ? btn("addsheet", "plus", "New sheet", " hidden") : ""}
        <span class="ox-reading" hidden>Reading the sheet…</span>
        <span class="ox-filtered" hidden><span></span><button type="button" data-a="fclear" title="Show every row again">Clear</button></span>
        <span class="ox-fill"></span>
        <div class="ox-stats"></div>
        ${btn("smenu", "chevDown", "Choose the figures", ' aria-haspopup="menu" hidden')}`;
    else if (k === "word" || k === "pdf")
      foot = `<button type="button" class="ox-pos" data-a="goto" title="Go to a page (⌃G)"></button>
        <span class="ox-fill"></span>
        <div class="vf-seg" role="group" aria-label="View"><button type="button" data-a="fitw" aria-pressed="false">Fit width</button><button type="button" data-a="fitp" aria-pressed="false">Whole page</button>${
          k === "pdf" && this.pageTotal > 1
            ? `<button type="button" data-a="two" aria-pressed="false">Two pages</button>`
            : ""
        }</div>`;
    else
      foot = `<button type="button" class="ox-pos" data-a="goto" title="Go to a slide (⌃G)"></button>
        <span class="ox-fill"></span>
        <button type="button" class="ox-tog" data-a="normal" aria-pressed="true" title="Normal">${icon("normal")}</button>
        <button type="button" class="ox-tog" data-a="sorter" aria-pressed="false" title="Slide Sorter">${icon("sorter")}</button>`;
    const notes =
      k === "slides" && this.canEdit
        ? `<div class="ox-notes" hidden><textarea rows="2" placeholder="Click to add speaker notes" aria-label="Speaker notes"></textarea></div>`
        : "";
    return `${top}${this.canEdit ? (k === "sheet" ? (this.csv ? csvBar() : formatBar()) : textBar(k === "slides" ? "slides" : "word")) : ""}${cellbar}<div class="ox-main">${thumbs}<div class="ox-doc"></div>${sorter}${find}</div>${notes}
      <div class="vf-foot ox-foot" data-bar role="toolbar" aria-label="View"><span class="ox-saved" role="status" hidden></span>${foot}${zoomHtml()}</div>`;
  }

  /** Where the file stands among its folder's files (preview): ‹ 3 of 12 ›. */
  setPlace(at: number, n: number) {
    setNav(this.el, at, n);
  }

  private drawInfo() {
    this.rail?.remove();
    this.rail = null;
    const on = infoOn() && !this.isEditing;
    const b = this.el.querySelector<HTMLElement>('.vf-always [data-a="info"]');
    b?.classList.toggle("on", on);
    b?.setAttribute("aria-pressed", String(on));
    if (!on) return;
    this.rail = this.opts.info(() => this.toggleInfo());
    this.q(".ox-main").append(this.rail);
  }
  toggleInfo() {
    setInfoOn(!infoOn());
    this.drawInfo();
  }

  private wire() {
    const el = this.el;
    el.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("[data-a]");
      if (!b || !el.contains(b)) return;
      ev.stopPropagation();
      this.act(b.dataset.a!, b);
      // Pressed with ↵ or Space: back to the document, unless it opened something of its own.
      if (!ev.detail && b.closest("[data-bar]") && b.getAttribute("aria-haspopup") !== "menu")
        if (b === document.activeElement && !b.dataset.a!.startsWith("g-")) this.view.focus();
    });
    // A click on a button leaves the focus in the document.
    for (const bar of el.querySelectorAll<HTMLElement>("[data-bar]"))
      bar.addEventListener("mousedown", (ev) => (ev.target as Element).closest("button") && ev.preventDefault());
    const range = this.q(".vf-range") as HTMLInputElement;
    range.addEventListener("input", () => {
      // Snap to 100 % near the middle, as Office's slider does.
      const p = Number(range.value);
      this.view.setZoom(Math.abs(p - 50) < 1.5 ? 1 : Math.round(fromSlider(p) * 100) / 100);
    });
    if (this.kind === "sheet") {
      this.filter = new FilterLayer(this.q(".ox-doc"), () => this.view);
      this.notes = new NoteLayer(this.q(".ox-doc"), () => this.view);
      this.everywhere = new FindAll(
        this.q(".ox-main"),
        () => this.view,
        (text, none) => {
          const c = this.q(".ox-fcount");
          c.textContent = text;
          c.classList.toggle("none", none);
        },
      );
      this.q(".ox-doc").addEventListener("contextmenu", (ev) => this.cellMenu(ev));
    } else
      this.q(".ox-doc").addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        if (!this.isEditing) menuPoint(ev.clientX, ev.clientY, (at) => this.opts.more(at));
      });
    this.move = new Move(this.q(".ox-doc"), () => this.view, this.opts.tapSpace);
    const input = this.q(".ox-find input") as HTMLInputElement;
    input.addEventListener("input", () => {
      clearTimeout(this.findTimer);
      this.findTimer = window.setTimeout(() => void this.runFind(), 220);
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        clearTimeout(this.findTimer);
        if (this.findQuery !== input.value) void this.runFind();
        else this.findStep(ev.shiftKey ? -1 : 1);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.closeFind();
      }
    });
    if (this.kind === "sheet") {
      const nb = this.q(".ox-namebox") as HTMLInputElement;
      nb.addEventListener("focus", () => nb.select());
      nb.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          void this.view.goTo(nb.value).then((ok) => {
            if (!ok) return toast(`“${nb.value}” isn't a cell or a range`, true);
            closeGoto();
            this.view.focus();
          });
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          closeGoto();
          this.render(this.st);
          this.view.focus();
        }
      });
      nb.addEventListener("blur", () =>
        setTimeout(() => !this.el.contains(document.activeElement) || closeGoto(), 150),
      );
    }
    if (this.doc.pdf) this.outline(this.doc.pdf.outline);
    const t = this.el.querySelector<HTMLElement>(".ox-thumbs");
    if (t) {
      t.addEventListener("keydown", (ev) => {
        const d = { ArrowDown: 1, ArrowUp: -1, PageDown: 1, PageUp: -1 }[ev.key];
        if (!d || !this.st) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.view.goToPage(this.st.page + d);
      });
      this.seen = new IntersectionObserver(
        (es) => {
          for (const e of es) if (e.isIntersecting) this.paintThumb(e.target as HTMLButtonElement);
        },
        { root: t, rootMargin: "300px" },
      );
    }
  }

  /* ---------- editing (O15) ---------- */

  /** A document or a deck changed: its pages are drawn again where they were. */
  private async reloadPages(pages: OpenDoc | null) {
    const v = this.view;
    // Converted from an old format, or one step further: the search's marks are about other words.
    this.findQuery = "";
    await v.reloadPages(pages);
    for (const b of this.el.querySelectorAll<HTMLElement>(".ox-th, .ox-so")) delete b.dataset.painted;
    // The ones on screen are painted now, the others when they come into view.
    for (const b of this.thumbs) (this.seen?.unobserve(b), this.seen?.observe(b));
    if (this.sorter) (this.q(".ox-sorter").replaceChildren(), this.renderSorter());
    if (this.text) return this.text.changed();
    this.el.classList.add("editing");
    this.text = new PageText(
      this.el,
      () => this.view,
      this.editing!,
      () => this.st?.page ?? 0,
    );
  }

  /** The document changed: reads it again, on the sheet it was on (`show`: on that one). */
  private async reload(sheets: Tab[], show?: string) {
    const v = this.view;
    const names = sheets.map((t) => t.name);
    const cur = v.names[v.sheetIndex()];
    const renamed = !names.includes(cur) && names.length === v.names.length;
    let to = show ?? cur;
    if (!renamed || show) {
      // Gone or hidden now: the nearest one that shows.
      const at = names.includes(to) ? names.indexOf(to) : Math.min(v.sheetIndex(), names.length - 1);
      const near = sheets
        .map((t, i) => ({ t, d: Math.abs(i - at) }))
        .filter((x) => !x.t.hidden)
        .sort((a, b) => a.d - b.d)[0];
      to = near?.t.name ?? names[at];
    }
    this.sheets = sheets;
    if (!this.cells && this.csv) {
      // A text file keeps neither. The freeze can stay in this window; rows out of sight can't, or an
      // edit could change what nobody sees.
      if (this.st?.filterOn) toast("The filter is off while you edit: every row shows");
    } else if (!this.cells) {
      // Editing just began: filters and freezes go into the file from here on.
      const own = v.editFile({
        filters: (sheet) => invoke("office_edit_filters", { id: this.doc.id, sheet }),
        act: (a) => this.editing!.act(a),
        apply: (ops) => this.editing!.apply(ops),
      });
      if (own) toast("The filter and freeze of the reading view are off: from now on they're saved in the file");
    }
    await v.reload(names, to);
    if (this.gone) return;
    this.tabNames = [];
    this.openTools();
    this.cells?.changed();
    if (!this.st) return;
    this.renderSheet(this.st, this.st);
    const turn = ++this.selTurn;
    void this.cellBar(this.st.bounds, turn);
    void this.stats(this.st.bounds, turn);
    if (this.findQuery) void this.runFind();
  }

  /** Editing is on and the grid is there: the cells take typing, the format bar shows. */
  private openTools() {
    if (this.cells || !this.editing?.on || !this.view.grid) return;
    const nb = this.q(".ox-namebox") as HTMLInputElement;
    this.cells = new Cells(
      this.q(".ox-doc"),
      this.q(".ox-fedit") as HTMLTextAreaElement,
      () => this.view,
      this.editing,
      (i, typing) => {
        const a = this.view.active();
        if (a && !typing && document.activeElement !== nb) nb.value = a1(a.row, a.col);
        this.tools?.show(i?.format ?? null);
      },
      this.csv,
    );
    this.tools = new SheetTools(
      this.el,
      () => this.view,
      this.editing,
      this.cells,
      () => this.sheets,
      this.csv,
    );
    const tools = this.tools;
    this.cells.line = (what) => tools.line(what);
    this.el.classList.add("editing");
    if (!this.view.active()) this.view.grid.select(0, 0);
    this.view.focus();
    void this.cells.load();
    if (this.typeNow) ((this.typeNow = false), this.cells.start());
  }

  private commit(): Promise<unknown> {
    return (this.cells ?? this.text)?.commit() ?? Promise.resolve();
  }

  private async replace(all: boolean) {
    const [f, w] = [...this.q(".ox-find").querySelectorAll("input")];
    if (!f.value || !this.editing?.on) return;
    if (this.text) {
      await this.text.replace(f.value, w.value, this.findOpts.caseSensitive);
      return void this.runFind();
    }
    await this.commit();
    // The words may have just been typed: the match has to be theirs.
    clearTimeout(this.findTimer);
    if (this.findQuery !== f.value) await this.runFind();
    // In all sheets, going to a hit selects its cell.
    const at = (this.allSheets ? null : this.view.foundCell()) ?? this.view.active();
    if (!at) return;
    if (!all) this.view.selectIn({ firstRow: at.row, lastRow: at.row, firstCol: at.col, lastCol: at.col }, at);
    const r = await this.editing.act({
      do: "replace",
      sheet: this.view.names[this.view.sheetIndex()],
      find: f.value,
      with: w.value,
      case: this.findOpts.caseSensitive,
      whole: this.findOpts.whole,
      allSheets: all && this.allSheets,
      at: all ? undefined : [at.row, at.col],
    });
    if (!r) return;
    if (all)
      toast(r.count ? `Replaced in ${r.count.toLocaleString()} cell${r.count > 1 ? "s" : ""}` : "Nothing to replace");
    else {
      // The search starts again from that cell; it may still match ("USD" → "USD 2").
      await this.runFind();
      const now = this.allSheets ? at : this.view.foundCell();
      if (now?.row === at.row && now.col === at.col) this.findStep(1);
    }
  }

  private renderEdit(s: EditState) {
    this.opts.name = s.name;
    this.q(".vf-name").textContent = s.name;
    this.q(".vf-size").textContent = fmtSize(s.size);
    const saved = this.editing!.saved;
    const chip = this.q(".vf-id .vf-chip");
    chip.hidden = false;
    chip.textContent = s.dirty ? "Edited" : saved ? "Saved" : "Editing";
    chip.classList.toggle("dirty", s.dirty);
    chip.title = s.dirty
      ? s.recovery
        ? "Not saved yet. A copy is kept on this computer in case NoExplorer closes"
        : "Not saved yet, and it couldn't be backed up on this computer"
      : "Every change is saved";
    // The same corner: Edit is gone, Save is there, dim until there's something to save.
    const first = this.q(".ox-editing").hidden;
    this.q('.vf-edit[data-a="edit"]').hidden = true;
    this.q(".ox-save").hidden = false;
    this.q(".ox-editing").hidden = false;
    this.q(".ox-cancel").textContent = saved && !s.dirty ? "Done" : "Cancel";
    this.el.classList.add("on-edit");
    if (first) {
      document.querySelector(".vf-hint")?.remove();
      this.drawInfo();
      if (this.kind === "sheet" && !this.csv) this.q(".ox-groups").hidden = false;
      const f = this.q('.vf-tools [data-a="find"]');
      f.title = `Find and replace (${MOD}F)`;
      f.setAttribute("aria-label", "Find and replace");
    }
    const line = this.q(".ox-saved");
    line.hidden = !saved || s.dirty;
    if (saved) line.textContent = `✓ Saved ${saved.at}${saved.note ? `, ${saved.note}` : ""}`;
    const st = this.q(".ox-stale");
    st.hidden = !s.dirty || s.stale === 0;
    st.lastElementChild!.textContent = s.stale
      ? `${s.stale.toLocaleString()} not recalculated`
      : "May need recalculating";
    st.title =
      "NoExplorer can't calculate some of this file's formulas (named ranges, some functions): they show their last value here. Excel calculates them again when it opens the file.";
    const tool = (a: string, on: boolean) => ((this.q(`[data-a="${a}"]`) as HTMLButtonElement).disabled = !on);
    tool("undo", s.undo !== null);
    tool("redo", s.redo !== null);
    tool("save", s.dirty || s.fresh);
    this.q(".ox-rep").hidden = false;
    if (this.kind !== "sheet") return;
    this.q(".ox-formula").hidden = true;
    this.q(".ox-fedit").hidden = false;
    this.q('[data-a="addsheet"]').hidden = this.csv;
  }

  /** Edit can be pressed. */
  get editable() {
    return !!this.editing && !this.isEditing;
  }
  get isEditing() {
    return !!this.editing?.on;
  }
  /** Something would be lost if the window closed now (typing in the formula bar included). */
  get unsaved() {
    return !!this.editing && (this.editing.dirty || this.editing.busy || !!this.cells?.unsaved || !!this.text?.unsaved);
  }

  /** True when the window may close: nothing unsaved, or the user said what to do with it. */
  async mayClose() {
    if (!this.editing?.on) return true;
    await this.commit();
    // Refused: the user sees why, and the text is still there to copy.
    if (this.text?.unsaved) return false;
    return this.editing.mayClose();
  }

  /** Cancel, Done, Esc's last step: back to only looking, once what's unsaved has an answer. */
  async stopEditing() {
    if (this.isEditing && (await this.mayClose()) && !this.gone) this.opts.edit?.done();
  }

  private group(g: string) {
    const bar = this.q(".ox-fmt");
    const same = bar.dataset.g === g;
    bar.dataset.g = g;
    for (const x of bar.querySelectorAll<HTMLElement>("[data-group]")) x.hidden = x.dataset.group !== g;
    // In a low window the row only shows while a group is open.
    bar.classList.toggle("open", !(same && bar.classList.contains("open")));
    setSeg(this.q(".ox-groups"), `g-${g}`);
    this.q('[data-a="gmenu"] span').textContent = GROUPS.find(([id]) => id === g)![1];
  }

  /* ---------- actions ---------- */

  private act(a: string, b: HTMLElement) {
    const v = this.view;
    switch (a) {
      case "zin":
        return v.zoomStep(1);
      case "zout":
        return v.zoomStep(-1);
      case "zmenu":
        return this.zoomMenu(b);
      case "find":
        return this.openFind();
      case "fnext":
        return this.findStep(1);
      case "fprev":
        return this.findStep(-1);
      case "done":
        return void this.stopEditing();
      case "g-home":
      case "g-insert":
      case "g-data":
        return this.group(a.slice(2));
      case "gmenu":
        return openMenu(
          b,
          GROUPS.map(([id, label]) => ({
            label,
            checked: (this.q(".ox-fmt").dataset.g ?? "home") === id,
            run: () => this.group(id),
          })),
        );
      case "info":
        return this.toggleInfo();
      case "edit":
      case "undo":
      case "redo":
      case "save":
        return this.command(a);
      case "addsheet":
        return this.tools?.addSheet();
      case "rep1":
      case "repall":
        return void this.replace(a === "repall");
      case "filter":
        return this.command("filter");
      case "freeze":
        return void openMenu(b, this.freezeItems());
      case "fclear":
        return v.clearFilters();
      case "fclose":
        return this.closeFind();
      case "fcase":
      case "fwhole": {
        const k = a === "fcase" ? "caseSensitive" : "whole";
        this.findOpts[k] = !this.findOpts[k];
        b.setAttribute("aria-pressed", String(this.findOpts[k]));
        b.classList.toggle("on", this.findOpts[k]);
        return void this.runFind();
      }
      case "fall":
        this.allSheets = !this.allSheets;
        b.setAttribute("aria-pressed", String(this.allSheets));
        b.classList.toggle("on", this.allSheets);
        return void this.runFind();
      case "print":
        return void this.print();
      case "more":
        return this.opts.more(b);
      case "share":
      case "window":
        return this.opts.command(a, b);
      case "prev":
        return this.opts.preview?.step(-1);
      case "next":
        return this.opts.preview?.step(1);
      case "goto":
        return this.goto();
      case "sprev":
        return this.command("prev-sheet");
      case "snext":
        return this.command("next-sheet");
      case "slist":
        return this.sheetMenu(b);
      case "smenu":
        return this.statsMenu(b);
      case "tab":
        return void v.showSheet(Number(b.dataset.i));
      case "stat":
        return void navigator.clipboard.writeText(b.dataset.v ?? "").then(() => toast(`Copied ${b.dataset.v}`));
      case "fitw":
        return v.setZoom("fit-width");
      case "fitp":
        return v.setZoom("fit-page");
      case "two":
        return v.setTwo(!this.st?.two);
      case "side-pages":
      case "side-outline": {
        const pages = a === "side-pages";
        this.q(".ox-thumbs").hidden = !pages;
        this.q(".ox-outline").hidden = pages;
        this.el
          .querySelectorAll(".ox-side-tabs button")
          .forEach((x) => x.setAttribute("aria-selected", String(x === b)));
        return;
      }
      case "normal":
        return this.setSorter(false);
      case "sorter":
        return this.setSorter(!this.sorter);
      case "show":
        return this.startShow(0);
      case "thumb":
        if (this.sorter) this.setSorter(false);
        return v.goToPage(Number(b.dataset.i));
    }
  }

  /** The menu bar's and keys' commands. */
  command(c: OfficeCommand) {
    const v = this.view;
    const names = v.names;
    switch (c) {
      case "find":
        return this.openFind();
      case "find-next":
        return this.findQuery ? this.findStep(1) : this.openFind();
      case "find-prev":
        return this.findQuery ? this.findStep(-1) : this.openFind();
      case "goto":
        return this.goto();
      case "print":
        return void this.print();
      case "next-sheet":
      case "prev-sheet": {
        if (names.length < 2) return;
        const d = c === "next-sheet" ? 1 : -1;
        let i = v.sheetIndex();
        do i = (i + d + names.length) % names.length;
        while (this.sheets.find((t) => t.name === names[i])?.hidden && i !== v.sheetIndex());
        return void v.showSheet(i);
      }
      case "show":
        return this.startShow(0);
      case "show-here":
        return this.startShow(this.st?.page ?? 0);
      case "zoom-in":
        return v.zoomStep(1);
      case "zoom-out":
        return v.zoomStep(-1);
      case "zoom-100":
        return v.zoomStep(0);
      case "filter":
        if (this.kind !== "sheet") return;
        if (this.csv && this.isEditing)
          return toast("Filters work while you're only viewing a .csv or .tsv file", true);
        this.filter?.close();
        return void v.toggleFilter().then(
          (why) => why && toast(why, true),
          (e) => toast(`Can't filter: ${String(e).replace(/^Error: /, "")}`, true),
        );
      case "freeze-at":
      case "freeze-row":
      case "freeze-col":
      case "unfreeze": {
        if (this.kind !== "sheet") return;
        const a = { "freeze-at": "at", "freeze-row": "row", "freeze-col": "col", unfreeze: "none" }[c] as FreezeAction;
        const why = v.freeze(a);
        if (why) toast(why, true);
        return;
      }
      case "edit": {
        if (!this.editing || this.isEditing) return;
        const b = this.q('.vf-edit[data-a="edit"]') as HTMLButtonElement;
        b.disabled = true;
        return void this.editing.start(this.opts.name).then((on) => {
          b.disabled = false;
          if (on && !this.gone) this.view.focus();
          else this.typeNow = false;
        });
      }
      case "save":
      case "save-copy":
      case "undo":
      case "redo": {
        const e = this.editing;
        if (!e?.on) return;
        // What's still in the formula bar goes first.
        return void this.commit().then((): Promise<unknown> | void =>
          // It was refused: the text is still in its field, not in the file.
          this.text?.unsaved
            ? undefined
            : c === "save"
              ? e.save()
              : c === "save-copy"
                ? e.saveCopy()
                : e.undo(c === "redo"),
        );
      }
    }
  }

  /** The keys of an Office user (Find, Go to, Print, sheets, Slide Show). True when the chrome
   *  took the event: the caller then leaves it alone (typing in the find box or the name box
   *  included, so Space doesn't close the preview). */
  key(ev: KeyboardEvent): boolean {
    if (this.show) return true; // The slide show listens on its own.
    if (ev.key === "F6") {
      ev.preventDefault();
      const row = this.isEditing ? this.q(".ox-fmt") : null;
      cycleParts([this.q(".ox-top"), row, this.rail, this.q(".ox-foot")], () => this.view.focus(), ev.shiftKey);
      return true;
    }
    if (barKey(ev, () => this.view.focus())) return (ev.preventDefault(), true);
    const mod = IS_MAC ? ev.metaKey : ev.ctrlKey;
    const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    const go = (c: OfficeCommand) => (ev.preventDefault(), this.command(c), true);
    const ek = this.editing?.on ? editKey(ev) : null;
    // In a field ⌘Z takes back the typing, not the last edit.
    const field =
      (ev.target as Element).matches?.("input, textarea, [contenteditable]") &&
      !(ev.target as Element).closest(".ox-ced.idle");
    if (ek && (ek.startsWith("save") || !field)) return go(ek);
    if (this.cells && ev.key === "F2" && !field) return (ev.preventDefault(), this.cells.start(), true);
    if (ev.key === "F2" && !field && this.kind !== "pdf") {
      if (this.kind === "sheet" && this.editing) ((this.typeNow = true), this.command("edit"));
      return (ev.preventDefault(), true);
    }
    if (ev.key === "F5" && !mod && this.kind !== "pdf")
      return go(this.kind !== "slides" ? "goto" : ev.shiftKey ? "show-here" : "show");
    if (mod && !ev.altKey && k === "f") return go("find");
    if (mod && !ev.altKey && k === "p") return go("print");
    if ((IS_MAC && mod && k === "g") || ev.key === "F3") return go(ev.shiftKey ? "find-prev" : "find-next");
    // Go to: ⌃G (Excel and Word on the Mac), Ctrl+G elsewhere.
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && k === "g") return go("goto");
    if (this.kind === "sheet") {
      if (isFilterToggleKey(ev)) return go("filter");
      // ⌥↓ on a header cell opens its list, as in Excel.
      const b = this.st?.bounds;
      if (ev.altKey && !mod && k === "ArrowDown" && b && this.filter?.openAt(b.firstRow, b.firstCol))
        return (ev.preventDefault(), true);
      if (
        IS_MAC &&
        ev.altKey &&
        !ev.ctrlKey &&
        !ev.shiftKey &&
        !field &&
        this.view.names.length > 1 &&
        (k === "ArrowRight" || k === "ArrowLeft")
      )
        return go(k === "ArrowRight" ? "next-sheet" : "prev-sheet");
      if (!IS_MAC && ev.ctrlKey && (k === "PageDown" || k === "PageUp"))
        return go(k === "PageDown" ? "next-sheet" : "prev-sheet");
    }
    // PowerPoint's own on the Mac: ⌘↵ from this slide, ⇧⌘↵ from the start (F5 / ⇧F5 are above).
    if (IS_MAC && this.kind === "slides" && mod && k === "Enter" && !this.isEditing)
      return go(ev.shiftKey ? "show" : "show-here");
    // Typing in the chrome's own fields: theirs.
    const t = ev.target as Element | null;
    if (t && this.el.contains(t) && field) return true;
    if (!this.isEditing && this.kind !== "pdf" && this.viewingKey(ev, mod)) return (ev.preventDefault(), true);
    // Space held is the hand that pans; its tap comes when it's let go.
    if (ev.key === " " && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !t?.closest("button, [role=menu]"))
      return (this.move.spaceDown(ev), true);
    if (ev.key === "Escape") {
      if (this.filter?.shown) return (ev.preventDefault(), this.filter.close(), true);
      if (this.notes?.shown) return (ev.preventDefault(), this.notes.close(), true);
      if (!this.q(".ox-find").hidden) return (ev.preventDefault(), this.closeFind(), true);
      if (this.sorter) return (ev.preventDefault(), this.setSorter(false), true);
    }
    return false;
  }

  /** Keys Office would change the file with: here they say where changing it starts (X4). */
  private viewingKey(ev: KeyboardEvent, mod: boolean) {
    if (ev.altKey || (ev.ctrlKey && IS_MAC)) return false;
    const say = () => {
      this.typedAt = performance.now();
      const main = this.q(".ox-main");
      if (this.editing) {
        hint(main, "Press Edit to make changes", { key: this.kind === "sheet" ? "F2" : undefined });
        glow(this.el);
      } else
        hint(main, "This file is open for viewing only", {
          button: this.openName,
          run: () => this.opts.command("open", main),
        });
      return true;
    };
    if (mod) return !ev.shiftKey && ["b", "u", "x", "v"].includes(ev.key.toLowerCase()) && say();
    if (ev.key === " ") {
      if (this.kind === "sheet" && ev.shiftKey) {
        const at = this.view.active();
        if (at) this.view.selectIn({ firstRow: at.row, lastRow: at.row, firstCol: 0, lastCol: 16383 }, at);
        return true;
      }
      return performance.now() - this.typedAt < TYPING_MS && say();
    }
    if (ev.key === "Enter") {
      if (this.kind !== "sheet") return say();
      return this.view.scrollKey({ key: ev.shiftKey ? "ArrowUp" : "ArrowDown" });
    }
    return (ev.key.length === 1 || ev.key === "Delete" || ev.key === "Backspace") && say();
  }

  /* ---------- state ---------- */

  private render(s: ViewState | null) {
    if (!s || this.gone) return;
    const old = this.st;
    this.st = s;
    const at = toSlider(s.zoom / 100) / 100;
    if (document.activeElement !== this.q(".vf-range")) setZoom(this.el, { pct: s.zoom, at, to: () => {} });
    else this.q(".vf-pct span").textContent = `${s.zoom}%`;
    this.q(".ox-simple").hidden = !s.simplified;
    if (this.kind === "sheet") return this.renderSheet(s, old);
    if (old?.page !== s.page) this.text?.shown(s.page);
    const what = this.kind === "slides" ? "Slide" : "Page";
    this.q(".ox-pos").textContent = `${what} ${s.page + 1} of ${s.pages}`;
    if (this.kind === "word" || this.kind === "pdf") {
      this.tog("fitw", s.mode === "fit-width");
      this.tog("fitp", s.mode === "fit-page");
      this.tog("two", s.two);
    }
    if (this.thumbHost) this.renderThumbs(s);
  }

  private tog(a: string, on: boolean) {
    const b = this.el.querySelector(`.ox-foot [data-a="${a}"]`);
    b?.setAttribute("aria-pressed", String(on));
    b?.classList.toggle("on", on);
  }

  private renderSheet(s: ViewState, old: ViewState | null) {
    this.openTools();
    const names = this.view.names;
    if (names.join("\n") !== this.tabNames.join("\n")) {
      this.tabNames = [...names];
      this.q(".ox-tabs").innerHTML = names
        .map((n, i) => {
          const t = this.sheets.find((x) => x.name === n);
          if (t?.hidden) return "";
          const c = t?.color && /^[0-9a-f]{6}$/i.test(t.color) ? ` style="--tab:#${t.color}"` : "";
          return `<button type="button" role="tab" class="ox-tab${c ? " tinted" : ""}"${c} data-a="tab" data-i="${i}" aria-selected="false">${esc(n)}</button>`;
        })
        .join("");
      this.q(".ox-sheetnav").hidden = names.length < 2;
      this.q('.ox-find [data-a="fall"]').hidden = names.length < 2;
    }
    this.el.querySelectorAll<HTMLElement>(".ox-tab").forEach((t) => {
      const on = Number(t.dataset.i) === s.sheet;
      t.setAttribute("aria-selected", String(on));
      if (on && old?.sheet !== s.sheet) reveal(t);
    });
    this.q(".ox-reading").hidden = !s.reading;
    const f = s.filtered;
    this.q(".ox-filtered").hidden = !f;
    if (f)
      this.q(".ox-filtered span").textContent =
        `Filtered: ${f.shown.toLocaleString()} of ${f.total.toLocaleString()} rows`;
    for (const [a, on] of [
      ["filter", s.filterOn],
      ["freeze", s.frozen],
    ] as const)
      this.el.querySelectorAll(`[data-a="${a}"]`).forEach((x) => {
        x.classList.toggle("on", on);
        if (a === "filter") x.setAttribute("aria-pressed", String(on));
      });
    this.filter?.draw();
    this.notes?.draw();
    if (old && old.sheet !== s.sheet) (this.filter?.close(), this.notes?.close(), this.cells?.sheetShown());
    this.cells?.draw();
    // Other rows show: what was found and summed may be gone.
    if (old && old.sheet === s.sheet && old.rev !== s.rev && this.findQuery) void this.runFind();
    if (old && old.sel === s.sel && old.sheet === s.sheet && old.reading === s.reading && old.rev === s.rev) return;
    const turn = ++this.selTurn;
    const b = s.bounds;
    // Not for the cell the sheet opens on: nobody picked it yet.
    if (old && old.sel !== s.sel && b && b.firstRow === b.lastRow && b.firstCol === b.lastCol)
      this.notes?.selected(b.firstRow, b.firstCol);
    void this.cellBar(s.bounds, turn);
    clearTimeout(this.statTimer);
    this.statTimer = window.setTimeout(() => void this.stats(s.bounds, turn), 120);
  }

  /** The name box and the formula bar: the selection's first cell, as Excel shows its active cell. */
  private async cellBar(b: Bounds | null, turn: number) {
    const nb = this.q(".ox-namebox") as HTMLInputElement;
    const f = this.q(".ox-formula");
    const calc = this.q(".ox-calc");
    const at = (b && this.view.active()) ?? (b && { row: b.firstRow, col: b.firstCol });
    if (document.activeElement !== nb) nb.value = at ? a1(at.row, at.col) : "";
    if (this.cells) return ((calc.hidden = true), void this.cells.load());
    if (!at) {
      f.textContent = "";
      calc.hidden = true;
      return;
    }
    const ref = await this.view.cell(at.row, at.col);
    if (turn !== this.selTurn || this.gone) return;
    const c = ref?.cell;
    let text = "";
    if (c?.formula) text = c.formula.startsWith("=") ? c.formula : `=${c.formula}`;
    else if (c) {
      const v = c.value;
      text =
        c.edit ??
        (v.kind === "number" ? String(v.value) : v.kind === "bool" ? (v.value ? "TRUE" : "FALSE") : (c.text ?? ""));
      if (v.kind === "text") text = v.value;
      // A text file has no other value than what it says.
      if (this.csv) text = c.text ?? "";
    }
    f.textContent = text;
    f.title = text;
    const a = c?.amba;
    calc.hidden = !a;
    calc.classList.toggle("unsure", !!(a?.outdated || a?.note));
    calc.textContent = a?.outdated ? "May be out of date" : a?.note ? "Not calculated" : "Calculated";
    calc.title = a?.outdated
      ? "This is the value saved in the file, or rests on one: NoExplorer can't work this formula out again. Excel does when it opens the file."
      : a?.note
        ? `NoExplorer couldn't work this out: ${a.note}`
        : "The file stored no value for this formula: NoExplorer worked it out";
  }

  /** Average · Count · Sum (and what the user added) for a selection of two or more cells. */
  private async stats(b: Bounds | null, turn: number) {
    const box = this.q(".ox-stats");
    const menu = this.el.querySelector<HTMLElement>('[data-a="smenu"]')!;
    const many = !!b && (b.lastRow > b.firstRow || b.lastCol > b.firstCol);
    menu.hidden = !many;
    if (!b || !many) return void (box.innerHTML = "");
    let s: Stats;
    try {
      s = await this.view.stats(b);
    } catch {
      return;
    }
    if (turn !== this.selTurn || this.gone) return;
    const loc = navigator.language;
    const fmt = (n: number) => plainNumber(n, loc);
    const vals: Record<StatKey, number | null> = {
      average: s.nums ? s.sum / s.nums : null,
      count: s.count,
      nums: s.nums,
      min: s.min,
      max: s.max,
      sum: s.nums ? s.sum : null,
    };
    const pre = s.approx ? "≈ " : "";
    box.innerHTML = shownStats()
      .filter((k) => vals[k] !== null && (k !== "count" || s.count > 0))
      .map((k) => {
        const v = fmt(vals[k]!);
        return `<button type="button" class="ox-stat" data-a="stat" data-v="${esc(v)}" title="Copy ${esc(v)}">${STAT_NAME[k]}: <b>${pre}${esc(v)}</b></button>`;
      })
      .join("");
    if (s.approx) box.title = "The sheet is still being read: these are the figures so far";
    else box.removeAttribute("title");
  }

  private statsMenu(anchor: HTMLElement) {
    const on = shownStats();
    const items: MenuItem[] = STAT_ORDER.map((k) => ({
      label: STAT_NAME[k],
      checked: on.includes(k),
      run: () => {
        const now = shownStats();
        const next = now.includes(k) ? now.filter((x) => x !== k) : [...now, k];
        localStorage.setItem(STATS_KEY, JSON.stringify(next));
        if (this.st) void this.stats(this.st.bounds, this.selTurn);
      },
    }));
    openMenu(anchor, items, { toggles: true });
  }

  private sheetMenu(anchor: HTMLElement) {
    const cur = this.view.sheetIndex();
    const hidden = new Set(this.sheets.filter((t) => t.hidden).map((t) => t.name));
    openMenu(
      anchor,
      [
        { header: "Sheets" },
        ...this.view.names
          .map((n, i) => ({ label: n, checked: i === cur, run: () => void this.view.showSheet(i) }))
          .filter((x) => !hidden.has(x.label)),
      ],
      { search: this.view.names.length > 12 ? "Find a sheet" : undefined },
    );
  }

  private freezeItems(): MenuItem[] {
    const b = this.st?.bounds;
    const at = b && (b.firstRow || b.firstCol) ? a1(b.firstRow, b.firstCol) : null;
    return [
      ...(this.isEditing ? [] : [{ header: "Only in this view: the file doesn't change" }]),
      {
        label: at ? `Freeze above and left of ${at}` : "Freeze at the selected cell",
        disabled: !at,
        run: () => this.command("freeze-at"),
      },
      { label: "Freeze top row", run: () => this.command("freeze-row") },
      { label: "Freeze first column", run: () => this.command("freeze-col") },
      { label: "Unfreeze", disabled: !this.st?.frozen, run: () => this.command("unfreeze") },
    ];
  }

  /** A right-click on the cells. */
  private cellMenu(ev: MouseEvent) {
    ev.preventDefault();
    if ((ev.target as Element).closest(".ox-fpop")) return;
    const v = this.view;
    const c = v.cellAt(ev.clientX, ev.clientY);
    const b = this.st?.bounds;
    const w = this.cells && v.where();
    const h = w && w.geo.hit((ev.clientX - w.box.left) / w.z, (ev.clientY - w.box.top) / w.z, w.v);
    if (h?.area === "rowHeader" && !(b && b.lastCol >= 16_383 && h.row >= b.firstRow && h.row <= b.lastRow))
      v.selectIn({ firstRow: h.row, lastRow: h.row, firstCol: 0, lastCol: 16_383 }, { row: h.row, col: 0 });
    if (h?.area === "colHeader" && !(b && b.lastRow >= 1_048_575 && h.col >= b.firstCol && h.col <= b.lastCol))
      v.selectIn({ firstRow: 0, lastRow: 1_048_575, firstCol: h.col, lastCol: h.col }, { row: 0, col: h.col });
    // Outside the selection it picks the cell under the pointer first, as Excel does.
    if (c && !(b && c.row >= b.firstRow && c.row <= b.lastRow && c.col >= b.firstCol && c.col <= b.lastCol))
      v.grid?.select(c.row, c.col);
    const at = document.createElement("span");
    at.style.cssText = `position:fixed;left:${ev.clientX}px;top:${ev.clientY - 4}px;width:0;height:0`;
    this.el.append(at);
    const sel = this.st?.bounds;
    const link = c ? this.notes?.linkOf(c.row, c.col) : sel ? this.notes?.linkOf(sel.firstRow, sel.firstCol) : null;
    const filterKey = IS_MAC ? "⇧⌘L" : "Ctrl+Shift+L";
    if (this.tools) {
      const where = h?.area === "rowHeader" ? "row" : h?.area === "colHeader" ? "col" : "cell";
      openMenu(at, [
        ...this.tools.menu(where),
        ...(link ? [{ label: "Open link", icon: "link", run: () => void followLink(v, link) }] : []),
      ]);
      return void setTimeout(() => at.remove());
    }
    openMenu(at, [
      {
        label: "Copy",
        icon: "copy",
        badge: `${MOD}C`,
        run: () => {
          const t = v.selection();
          if (t) void navigator.clipboard.writeText(t).then(() => toast("Copied"));
        },
      },
      ...(link ? [{ label: "Open link", icon: "link", run: () => void followLink(v, link) }] : []),
      { sep: true },
      {
        label: "Filter",
        icon: "filter",
        badge: filterKey,
        checked: this.st?.filterOn,
        run: () => this.command("filter"),
      },
      ...(this.st?.filtered ? [{ label: "Show all rows", run: () => v.clearFilters() }] : []),
      { sep: true },
      ...this.freezeItems(),
    ]);
    // It only marks the place: the menu has it by now.
    setTimeout(() => at.remove());
  }

  private zoomMenu(anchor: HTMLElement) {
    const s = this.st;
    const z = s ? s.zoom / 100 : 1;
    const items: MenuItem[] = PRESETS.map((p) => ({
      label: `${Math.round(p * 100)}%`,
      checked: typeof s?.mode === "number" && Math.abs(p - z) < 0.005,
      run: () => this.view.setZoom(p),
    }));
    items.push({ sep: true });
    const fit = (label: string, m: Zoom) =>
      items.push({ label, checked: s?.mode === m, run: () => this.view.setZoom(m) });
    if (this.kind === "sheet") {
      items.push({ label: "Zoom to selection", run: () => this.view.zoomToFit("selection") });
      items.push({ label: "Fit all columns", run: () => this.view.zoomToFit("columns") });
    } else if (this.kind === "word" || this.kind === "pdf") {
      fit("Fit width", "fit-width");
      fit("Whole page", "fit-page");
    } else {
      fit("Fit slide", "fit-page");
      fit("Fit width", "fit-width");
    }
    openMenu(anchor, items);
  }

  /* ---------- find ---------- */

  private findQuery = "";
  /** A search is looking for its first match (its turn). */
  private finding = 0;

  openFind() {
    const bar = this.q(".ox-find");
    const input = bar.querySelector("input")!;
    bar.hidden = false;
    // What's selected on a page is what you look for (Word does this).
    const sel = this.kind !== "sheet" ? this.view.selection().trim() : "";
    if (sel && !sel.includes("\n") && sel.length < 80) input.value = sel;
    input.focus();
    input.select();
    if (input.value && input.value !== this.findQuery) void this.runFind();
  }

  private async runFind() {
    const input = this.q(".ox-find input") as HTMLInputElement;
    const q = input.value;
    this.findQuery = q;
    const count = this.q(".ox-fcount");
    count.classList.remove("none");
    if (this.allSheets && this.everywhere) {
      this.view.clearFind();
      return this.everywhere.run(q, this.findOpts);
    }
    this.everywhere?.clear();
    if (!q) {
      this.view.clearFind();
      count.textContent = "";
      this.q(".ox-fprog").hidden = true;
      return;
    }
    count.textContent = "…";
    const turn = ++this.finding;
    const r = await this.view.find(q, this.findOpts);
    if (turn !== this.finding) return;
    this.finding = 0;
    if (q !== this.findQuery || this.gone) return;
    if (!r.total && (await this.view.noText())) {
      if (q !== this.findQuery || this.gone) return;
      count.classList.add("none");
      count.textContent = "This PDF has no text to search";
      return;
    }
    this.q(".ox-fprog").hidden = true;
    this.showCount(r.total, r.current);
  }

  private showCount(total: number, current: number) {
    const count = this.q(".ox-fcount");
    count.classList.toggle("none", total === 0);
    count.textContent = total ? `${Math.max(0, current) + 1} of ${total.toLocaleString()}` : "No results";
  }

  private findProgress(searched: number, total: number, matches: number) {
    const bar = this.q(".ox-fprog");
    bar.hidden = searched >= total;
    bar.style.setProperty("--p", `${total ? (searched / total) * 100 : 0}%`);
    if (matches) this.q(".ox-fcount").textContent = `${matches.toLocaleString()} so far`;
  }

  private findStep(d: 1 | -1) {
    if (!this.findQuery) return this.openFind();
    if (this.allSheets && this.everywhere) return void this.everywhere.step(d);
    const r = this.view.findStep(d);
    this.showCount(r.total, r.current);
  }

  closeFind() {
    this.q(".ox-find").hidden = true;
    this.findQuery = "";
    this.everywhere?.clear();
    this.view.clearFind();
    this.view.focus();
  }

  /* ---------- go to ---------- */

  /** ⌃G: the name box (a sheet), or the page / slide number turned into a field. */
  goto() {
    if (this.kind === "sheet") {
      const nb = this.q(".ox-namebox") as HTMLInputElement;
      nb.focus();
      nb.select();
      return this.gotoList(nb);
    }
    const pos = this.q(".ox-pos");
    if (pos.querySelector("input")) return;
    const n = this.view.pageCount();
    const what = this.kind === "slides" ? "Slide" : "Page";
    pos.innerHTML = `${what} <input type="number" min="1" max="${n}" value="${(this.st?.page ?? 0) + 1}" aria-label="${what} number" /> of ${esc(this.st?.pages ?? String(n))}`;
    const input = pos.querySelector("input")!;
    input.focus();
    input.select();
    const done = (go: boolean) => {
      if (!input.isConnected) return;
      if (go && input.value) this.view.goToPage(Number(input.value) - 1);
      const s = this.st;
      this.st = null;
      this.render(s);
      if (go) this.view.focus();
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") (ev.preventDefault(), done(true));
      else if (ev.key === "Escape") (ev.preventDefault(), done(false));
    });
    input.addEventListener("blur", () => done(false));
  }

  /** Under the name box: the workbook's sheets, to jump to one (Excel's Go To lists names too). */
  private gotoList(nb: HTMLInputElement) {
    closeGoto();
    const names = this.view.names;
    if (names.length < 2) return;
    const box = document.createElement("div");
    box.className = "ox-goto";
    box.setAttribute("role", "listbox");
    box.innerHTML = `<small>Type a cell (B12), a range (A1:C9) or Sheet!A1 · or pick a sheet</small>${names
      .map((n, i) => `<button type="button" role="option" data-i="${i}">${esc(n)}</button>`)
      .join("")}`;
    box.addEventListener("mousedown", (ev) => ev.preventDefault());
    box.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("button[data-i]");
      if (!b) return;
      closeGoto();
      void this.view.showSheet(Number(b.dataset.i)).then(() => this.view.focus());
    });
    const r = nb.getBoundingClientRect();
    const host = this.el.getBoundingClientRect();
    box.style.left = `${r.left - host.left}px`;
    box.style.top = `${r.bottom - host.top + 4}px`;
    this.el.append(box);
  }

  /* ---------- PowerPoint ---------- */

  private renderThumbs(s: ViewState) {
    const host = this.thumbHost!;
    const what = this.kind === "slides" ? "Slide" : "Page";
    const n = this.view.pageCount();
    while (this.thumbs.length < n) {
      const i = this.thumbs.length;
      const [w, h] = this.doc.sizes[i] ?? [this.doc.width, this.doc.height];
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ox-th";
      b.dataset.a = "thumb";
      b.dataset.i = String(i);
      b.setAttribute("aria-label", `${what} ${i + 1}`);
      b.innerHTML = `<span class="ox-th-n">${i + 1}</span><span class="ox-th-pic" style="aspect-ratio:${w}/${h}"></span>`;
      host.append(b);
      this.thumbs.push(b);
      this.seen?.observe(b);
    }
    while (this.thumbs.length > n) this.thumbs.pop()!.remove();
    this.thumbs.forEach((b, i) => {
      const on = i === s.page;
      if (on === (b.getAttribute("aria-current") === "true")) return;
      b.setAttribute("aria-current", String(on));
      if (on) reveal(b);
    });
    if (this.sorter) this.renderSorter();
  }

  private get thumbHost() {
    return this.el.querySelector<HTMLElement>(".ox-thumbs");
  }
  private get pageTotal() {
    return this.doc.pages ?? 1;
  }

  /** A PDF's own table of contents: folds below its first level. */
  private outline(list: Outline[]) {
    const host = this.el.querySelector<HTMLElement>(".ox-outline");
    if (!host) return;
    const go = (o: Outline) => this.view.goToOutline(o);
    const add = (into: HTMLElement, items: Outline[], deep: number) => {
      for (const o of items) {
        const row = document.createElement("div");
        row.className = "ox-ol";
        row.style.paddingLeft = `${deep * 12}px`;
        const kids = o.items.length ? document.createElement("div") : null;
        const fold = document.createElement(kids ? "button" : "span");
        fold.className = "ox-ol-f";
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = b.title = o.title.trim() || "Untitled";
        b.onclick = () => go(o);
        row.append(fold, b);
        into.append(row);
        if (!kids) continue;
        kids.hidden = true;
        fold.innerHTML = icon("chevRight");
        fold.setAttribute("aria-label", "Show what's under it");
        fold.setAttribute("aria-expanded", "false");
        // Filled in when it's opened: a manual's outline can have thousands of lines.
        fold.onclick = () => {
          if (!kids.childElementCount) add(kids, o.items, deep + 1);
          kids.hidden = !kids.hidden;
          fold.setAttribute("aria-expanded", String(!kids.hidden));
        };
        into.append(kids);
      }
    };
    add(host, list, 0);
  }

  private paintThumb(b: HTMLButtonElement) {
    if (b.dataset.painted) return;
    b.dataset.painted = "1";
    const pic = b.querySelector<HTMLElement>(".ox-th-pic, .ox-so-pic")!;
    const c = document.createElement("canvas");
    void this.view.paintPage(Number(b.dataset.i), c, pic.clientWidth || 140).then((ok) => {
      if (ok && !this.gone) {
        // A PDF's pages may each have a size of their own.
        if (this.kind === "pdf") pic.style.aspectRatio = `${c.width}/${c.height}`;
        pic.replaceChildren(c);
      } else delete b.dataset.painted;
    });
  }

  private setSorter(on: boolean) {
    this.sorter = on;
    this.el.classList.toggle("sorting", on);
    this.q(".ox-sorter").hidden = !on;
    this.tog("normal", !on);
    this.tog("sorter", on);
    if (on) this.renderSorter();
    else this.view.focus();
  }

  private renderSorter() {
    const host = this.q(".ox-sorter");
    const n = this.view.pageCount();
    const cur = this.st?.page ?? 0;
    if (host.childElementCount !== n) {
      host.innerHTML = "";
      for (let i = 0; i < n; i++) {
        const [w, h] = this.doc.sizes[i] ?? [this.doc.width, this.doc.height];
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ox-so";
        b.dataset.a = "thumb";
        b.dataset.i = String(i);
        b.setAttribute("role", "option");
        b.innerHTML = `<span class="ox-so-pic" style="aspect-ratio:${w}/${h}"></span><span class="ox-th-n">${i + 1}</span>`;
        host.append(b);
      }
      const io = new IntersectionObserver(
        (es) => es.forEach((e) => e.isIntersecting && this.paintThumb(e.target as HTMLButtonElement)),
        { root: host, rootMargin: "300px" },
      );
      host.querySelectorAll<HTMLButtonElement>(".ox-so").forEach((b) => io.observe(b));
    }
    host.querySelectorAll(".ox-so").forEach((b, i) => b.setAttribute("aria-selected", String(i === cur)));
  }

  private startShow(from: number) {
    if (this.kind !== "slides" || this.show) return;
    closeMenu();
    this.show = new SlideShow(this.view, from, (at) => {
      this.show = null;
      this.view.goToPage(at);
      this.view.focus();
    });
  }

  /* ---------- printing ---------- */

  async print() {
    closeMenu();
    try {
      await this.printAs();
    } catch (e) {
      clearPrint();
      if (!this.gone) toast(`Can't print: ${String(e).replace(/^Error: /, "")}`, true);
    }
  }

  private async printAs() {
    if (this.doc.pdf) return printPdf(this.doc.pdf, this.view.pageCount());
    if (this.kind === "word") return printPages(this.view, "full");
    if (this.kind === "slides") {
      const how = await printDialog(this.kind, this.st?.bounds ?? null);
      if (how) return printPages(this.view, how.layout);
      return;
    }
    const how = await printDialog("sheet", this.st?.bounds ?? null, {
      csv: this.csv,
      filtered: !!this.st?.filtered,
    });
    if (how?.asFile) return printFilePages(this.view, how.what === "workbook");
    if (how) await printSheets(this.view, how);
  }

  destroy() {
    this.gone = true;
    this.move.destroy();
    this.tools?.destroy();
    this.cells?.destroy();
    this.text?.destroy();
    this.filter?.destroy();
    this.notes?.destroy();
    clearTimeout(this.findTimer);
    clearTimeout(this.statTimer);
    this.seen?.disconnect();
    this.show?.end();
    closeGoto();
    closeMenu();
    this.view.destroy();
    this.el.remove();
    clearPrint();
  }
}

/** Scrolls `el` into view inside its own list only. `scrollIntoView` scrolls every box around it too:
 *  in a document still sliding in, that moved the preview itself and left every file off to the side. */
function reveal(el: HTMLElement) {
  let box = el.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflow)) box = box.parentElement;
  if (!box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const by = (from: number, to: number, a: number, z: number) => (from < a ? from - a : to > z ? to - z : 0);
  box.scrollBy({ left: by(r.left, r.right, b.left, b.right), top: by(r.top, r.bottom, b.top, b.bottom) });
}

const closeGoto = () => document.querySelectorAll(".ox-goto").forEach((e) => e.remove());

/* ---------- the slide show ---------- */

/** PowerPoint's Slide Show: the slides one by one on black, the window full screen.
 *  → ↓ Space ↵ PgDn or a click forward, ← ↑ PgUp ⌫ back, Home End, Esc ends it. */
class SlideShow {
  private el = document.createElement("div");
  private canvas = document.createElement("canvas");
  private at: number;
  private wasFull = false;
  private idle = 0;
  private turn = 0;

  constructor(
    private view: OfficeView,
    from: number,
    private done: (at: number) => void,
  ) {
    this.at = from;
    this.el.className = "ox-showing";
    this.el.tabIndex = -1;
    this.el.innerHTML = `<p class="ox-end" hidden>End of slide show. Click to exit.</p>`;
    this.el.prepend(this.canvas);
    document.body.append(this.el);
    this.el.focus();
    window.addEventListener("keydown", this.onKey, true);
    window.addEventListener("resize", this.onResize);
    this.el.addEventListener("click", (ev) => (ev.button === 0 ? this.go(this.at + 1) : undefined));
    this.el.addEventListener("contextmenu", (ev) => (ev.preventDefault(), this.go(this.at - 1)));
    this.el.addEventListener("mousemove", this.wake);
    this.wake();
    const w = getCurrentWindow();
    void w
      .isFullscreen()
      .then((f) => {
        this.wasFull = f;
        return f ? undefined : w.setFullscreen(true);
      })
      .catch(() => {});
    void this.paint();
  }

  private wake = () => {
    this.el.classList.remove("idle");
    clearTimeout(this.idle);
    this.idle = window.setTimeout(() => this.el.classList.add("idle"), 2000);
  };

  private onResize = () => void this.paint();

  private onKey = (ev: KeyboardEvent) => {
    ev.stopImmediatePropagation();
    ev.preventDefault();
    const k = ev.key;
    if (k === "Escape") return this.end();
    if (["ArrowRight", "ArrowDown", " ", "Enter", "PageDown", "n", "N"].includes(k)) return this.go(this.at + 1);
    if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p", "P"].includes(k)) return this.go(this.at - 1);
    if (k === "Home") return this.go(0);
    if (k === "End") return this.go(this.view.pageCount() - 1);
  };

  private go(i: number) {
    const n = this.view.pageCount();
    if (this.at >= n && i > this.at) return this.end(); // A click on the black end screen.
    this.at = Math.max(0, Math.min(n, i));
    void this.paint();
  }

  private async paint() {
    const turn = ++this.turn;
    const n = this.view.pageCount();
    const end = this.el.querySelector<HTMLElement>(".ox-end")!;
    end.hidden = this.at < n;
    this.canvas.hidden = this.at >= n;
    if (this.at >= n) return;
    const list = await this.view.pageList(this.at);
    if (!list || turn !== this.turn) return;
    const w = Math.min(innerWidth, (innerHeight * list.width) / list.height);
    const c = document.createElement("canvas");
    await this.view.paintPage(this.at, c, w);
    if (turn !== this.turn) return;
    c.className = this.canvas.className;
    this.canvas.replaceWith(c);
    this.canvas = c;
  }

  end() {
    window.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("resize", this.onResize);
    clearTimeout(this.idle);
    this.el.remove();
    if (!this.wasFull)
      void getCurrentWindow()
        .setFullscreen(false)
        .catch(() => {});
    this.done(Math.min(this.at, this.view.pageCount() - 1));
  }
}

/* ---------- printing ---------- */

type PrintHow = {
  what: "sheet" | "selection" | "workbook";
  /** The pages the file sets up, charts and all, instead of a plain table of the cells. */
  asFile: boolean;
  layout: "full" | "h2" | "h3" | "h6";
  landscape: boolean;
  fit: boolean;
  gridlines: boolean;
};

/** The print options Office shows before the system's dialog: a sheet's range, scale and
 *  orientation; slides as full pages or handouts. Word goes straight to the system's. */
function printDialog(
  kind: "sheet" | "slides",
  sel: Bounds | null,
  sheet = { csv: false, filtered: false },
): Promise<PrintHow | null> {
  const d = document.createElement("dialog");
  d.className = "ox-print-dlg";
  const many = !!sel && (sel.lastRow > sel.firstRow || sel.lastCol > sel.firstCol);
  const radio = (name: string, value: string, label: string, on = false, dis = false) =>
    `<label><input type="radio" name="${name}" value="${value}"${on ? " checked" : ""}${dis ? " disabled" : ""} /> ${label}</label>`;
  const body =
    kind === "sheet"
      ? `<fieldset><legend>Print</legend>${radio("what", "sheet", "This sheet", true)}${radio("what", "selection", "Selection", false, !many)}${radio("what", "workbook", "Whole workbook")}</fieldset>
       ${
         sheet.csv
           ? ""
           : `<fieldset><legend>Layout</legend>${radio("as", "file", "The file's own pages, with charts and pictures", !sheet.filtered)}${radio("as", "table", "A plain table of the cells", sheet.filtered)}</fieldset>
       <p class="ox-note" data-for="file">Margins, breaks and scaling as saved in the file.${sheet.filtered ? " Rows filtered out in this view are printed too." : ""}</p>`
       }
       <div data-for="table"><fieldset><legend>Scale</legend>${radio("fit", "1", "Fit all columns on one page", true)}${radio("fit", "0", "Actual size (100 %)")}</fieldset>
       <fieldset><legend>Orientation</legend>${radio("orient", "p", "Portrait", true)}${radio("orient", "l", "Landscape")}</fieldset>
       <label class="ox-check"><input type="checkbox" name="grid" checked /> Gridlines</label>
       ${sheet.csv ? "" : `<p class="ox-note">Charts and pictures over the cells are left out.</p>`}</div>`
      : `<fieldset><legend>Layout</legend>${radio("layout", "full", "Full page slides", true)}${radio("layout", "h2", "Handouts, 2 slides a page")}${radio("layout", "h3", "Handouts, 3 slides a page")}${radio("layout", "h6", "Handouts, 6 slides a page")}</fieldset>`;
  d.innerHTML = `<form method="dialog"><h3>${icon("print")}Print</h3>${body}
    <div class="ox-dlg-btns"><button value="cancel" type="submit">Cancel</button><button value="ok" type="submit" class="primary">Print…</button></div></form>`;
  document.body.append(d);
  // Only the options of the layout picked; a selection has no pages of its own in the file.
  const fit = () => {
    const f = new FormData(d.querySelector("form")!);
    const table = kind === "sheet" && (sheet.csv || f.get("what") === "selection" || f.get("as") === "table");
    const file = d.querySelector<HTMLInputElement>("[name=as][value=file]");
    if (file) file.disabled = f.get("what") === "selection";
    d.querySelectorAll<HTMLElement>("[data-for]").forEach((e) => (e.hidden = (e.dataset.for === "table") !== table));
  };
  d.addEventListener("change", fit);
  fit();
  d.showModal();
  return new Promise((done) => {
    d.addEventListener("close", () => {
      const f = new FormData(d.querySelector("form")!);
      const ok = d.returnValue === "ok";
      d.remove();
      if (!ok) return done(null);
      done({
        what: (f.get("what") as PrintHow["what"]) ?? "sheet",
        asFile: kind === "sheet" && !sheet.csv && f.get("what") !== "selection" && f.get("as") === "file",
        layout: (f.get("layout") as PrintHow["layout"]) ?? "full",
        landscape: f.get("orient") === "l",
        fit: f.get("fit") !== "0",
        gridlines: f.get("grid") === "on",
      });
    });
  });
}

/** Pages of a workbook printed at once at most: each is a picture held in memory. */
const SHEET_PAGES = 500;

/** Worksheets on the pages their file sets up (paper, margins, breaks, scaling, charts). */
async function printFilePages(view: OfficeView, all: boolean) {
  const at: { index: number; sheet: number }[] = [];
  toast("Preparing to print…");
  for (const sheet of all ? view.names.map((_, i) => i) : [view.sheetIndex()]) {
    let n = 0;
    try {
      n = await view.sheetPages(sheet);
    } catch (e) {
      toast(`Can't lay out ${view.names[sheet]}: ${String(e).replace(/^Error: /, "")}`, true);
      if (!all) return;
    }
    for (let index = 0; index < n && at.length <= SHEET_PAGES; index++) at.push({ index, sheet });
  }
  if (at.length > SHEET_PAGES)
    return toast(`That's over ${SHEET_PAGES} pages: print a sheet or a selection at a time`, true);
  await printPages(view, "full", at);
}

/** A picture turned a quarter to the left, its top on the left edge. */
function onItsSide(c: HTMLCanvasElement) {
  const t = document.createElement("canvas");
  t.width = c.height;
  t.height = c.width;
  const ctx = t.getContext("2d")!;
  ctx.translate(0, t.height);
  ctx.rotate(-Math.PI / 2);
  ctx.drawImage(c, 0, 0);
  c.width = c.height = 0;
  return t;
}

/** Pages and slides drawn as pictures at print resolution, then the system's dialog. */
async function printPages(view: OfficeView, layout: PrintHow["layout"], at?: { index: number; sheet: number }[]) {
  const n = at?.length ?? view.pageCount();
  if (!n) return;
  const page = (i: number) => (at ? view.pageList(at[i].index, at[i].sheet) : view.pageList(i));
  const box = printBox();
  const per = { full: 1, h2: 2, h3: 3, h6: 6 }[layout];
  // Fewer dots for long documents: a picture per page has to fit in memory.
  const dpi = n > 60 ? 150 : 200;
  const first = await page(0);
  if (!first) return;
  const handout = per > 1;
  // A handout is a portrait letter page; a full page keeps the document's own size.
  pageRule(handout ? "size: portrait; margin: 12mm" : `size: ${first.width}pt ${first.height}pt; margin: 0`);
  let sheet: HTMLElement | null = null;
  for (let i = 0; i < n; i++) {
    if (i % 4 === 0) toast(`Preparing to print… ${i + 1} of ${n}`);
    const list = i ? await page(i) : first;
    if (!list) break;
    // A sheet with nothing to print has one blank page.
    if (at && !list.items.length) continue;
    let c = document.createElement("canvas");
    view.paintList(list, c, (list.width * dpi) / 72, 1);
    // The system prints one paper size: a landscape sheet among portrait ones lies on its side.
    const turn = !handout && list.width > list.height !== first.width > first.height;
    if (turn) c = onItsSide(c);
    const [w, h] = turn ? [list.height, list.width] : [list.width, list.height];
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
    c.width = c.height = 0;
    if (!blob) continue;
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    img.alt = "";
    await img.decode().catch(() => {});
    if (!handout) {
      img.className = "ox-pp";
      // A page of a bigger paper shrinks to fit.
      const k = Math.min(1, first.width / w, first.height / h);
      img.style.width = `${w * k}pt`;
      img.style.height = `${h * k}pt`;
      box.append(img);
      continue;
    }
    if (i % per === 0) {
      sheet = document.createElement("div");
      sheet.className = `ox-ho ox-ho${per}`;
      box.append(sheet);
    }
    const cell = document.createElement("div");
    cell.className = "ox-ho-cell";
    cell.append(img);
    if (per === 3) cell.insertAdjacentHTML("beforeend", `<div class="ox-ho-lines"></div>`);
    sheet!.append(cell);
  }
  if (!box.childElementCount) return toast("There's nothing to print", true);
  await printNow();
}

/** Pages printed at once at most, and the dots an inch their number leaves room for in memory. */
const PDF_PAGES = 500;
const pdfDpi = (n: number) => (n <= 30 ? 300 : n <= 100 ? 200 : 150);

/** A PDF's pages as pictures, straight to the system's dialog. */
async function printPdf(pdf: Pdf, n: number) {
  if (n > PDF_PAGES) return toast(`That's over ${PDF_PAGES} pages: use Open to print it from the default app`, true);
  const box = printBox();
  const dpi = pdfDpi(n);
  const first = await pdf.size(0);
  pageRule(`size: ${first.width}pt ${first.height}pt; margin: 0`);
  for (let i = 0; i < n; i++) {
    if (i % 4 === 0) toast(`Preparing to print… ${i + 1} of ${n}`);
    const size = await pdf.size(i);
    let c = document.createElement("canvas");
    await pdf.paint(i, c, (size.width * dpi) / 72, 1, true);
    // One paper size for all: a page the other way round lies on its side.
    const turn = size.width > size.height !== first.width > first.height;
    if (turn) c = onItsSide(c);
    const [w, h] = turn ? [size.height, size.width] : [size.width, size.height];
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.93));
    c.width = c.height = 0;
    if (!blob) throw new Error(`page ${i + 1} is too big`);
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    img.alt = "";
    await img.decode();
    img.className = "ox-pp";
    const k = Math.min(1, first.width / w, first.height / h);
    img.style.width = `${w * k}pt`;
    img.style.height = `${h * k}pt`;
    // The document was closed meanwhile.
    if (!box.isConnected) return;
    box.append(img);
  }
  await printNow();
}

/** A sheet, the selection or every sheet as tables (amba's clipboard HTML keeps the cells'
 *  look), paginated by the system's print. */
async function printSheets(view: OfficeView, how: PrintHow) {
  const box = printBox();
  pageRule(`size: ${how.landscape ? "landscape" : "portrait"}; margin: 12mm`);
  // Printable width in CSS px: A4 / Letter less the margins, near enough for both.
  const width = ((how.landscape ? 11 : 8.27) - 0.95) * 96;
  const back = view.sheetIndex();
  const sheets = how.what === "workbook" ? view.names.map((_, i) => i) : [back];
  for (const i of sheets) {
    if (sheets.length > 1) {
      toast(`Preparing to print… ${view.names[i]}`);
      await view.showSheet(i);
    }
    const b = how.what === "selection" ? view.state().bounds : view.usedBounds();
    if (!b) continue;
    const block = await view.copyBlock(b);
    if (!block) {
      toast(`${view.names[i] ?? "The sheet"} is too big to print here: select a part of it`, true);
      continue;
    }
    const part = document.createElement("section");
    part.className = `ox-ps${how.gridlines ? " grid" : ""}`;
    if (sheets.length > 1) part.insertAdjacentHTML("afterbegin", `<h4>${esc(view.names[i])}</h4>`);
    // gridHtml's own markup, built from the file's cells by amba (text escaped there).
    part.insertAdjacentHTML("beforeend", block.html);
    const w = view.widthOf(b);
    if (how.fit && w > width) part.style.setProperty("zoom", String(width / w));
    box.append(part);
  }
  if (sheets.length > 1 && view.sheetIndex() !== back) await view.showSheet(back);
  if (box.childElementCount) await printNow();
}
