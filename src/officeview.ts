// Office documents (design O, ADR-078): the viewer the preview (Space) and document windows
// (docwin.ts) show a Word / PowerPoint / Excel file in. office.rs keeps the document open;
// amba-office-render (npm, the painter amba's own app uses; its version pairs with the crate's) draws
// it on canvases: a document or deck as pages from display lists (PageViewer, with select, copy and
// find), a workbook as a read-only grid of cell tiles (GridViewer). This module is the document
// half: zoom, find, go to, a cell's contents, a selection's stats and copy. The chrome around it
// (toolbar, cell bar, sheet tabs, status bar, slides) is officeui.ts.

import { invoke } from "./ipc";
import type { Act } from "./officeedit";
import type { Outline, Pdf, PdfPages } from "./pdfview";
import { toast } from "./util";
import {
  autofitColPx,
  cellA1,
  decodeDisplayList,
  decodeTile,
  fitFrozen,
  fontFor,
  freezeSplitOf,
  GridViewer,
  gridHtml,
  loadDisplayListImages,
  noteCorners,
  PageViewer,
  paintDisplayList,
  registerFonts,
  SheetGeometry,
  splitFramedPage,
  type CellRef,
  type DisplayList,
  type FreezeAction,
  type FrozenSplit,
  type SheetLayoutJson,
  type SpreadsheetSheetNotes,
  type Tile,
  type TileCell,
} from "amba-office-render";
import {
  applyRule,
  columnOf,
  endOf,
  fromFile,
  hideRows,
  runsOut,
  tableAround,
  toFile,
  valuesOf,
  type Column,
  type FileFilter,
  type Rule,
  type Run,
  type SheetFilter,
} from "./officefilter";

export type OpenDoc = {
  id: number;
  kind: "word" | "slides" | "sheet" | "pdf";
  /** Known without layout; null when it isn't. */
  pages: number | null;
  /** Counted, not as the file stored it. */
  exact: boolean;
  /** Pages not in `sizes`, in points. */
  width: number;
  height: number;
  sizes: [number, number][];
  simplified: boolean;
  /** A PDF: read by pdf.js in this window (pdfview.ts), not by office.rs. */
  pdf?: Pdf;
};

/** What this module asks of the pages' viewer: amba's, or a PDF's. */
type Pages = Pick<
  PageViewer,
  | "element"
  | "pageCount"
  | "currentPage"
  | "zoom"
  | "scrollToPage"
  | "find"
  | "findNext"
  | "findPrev"
  | "clearFind"
  | "getSelectionText"
  | "selectAll"
  | "reset"
  | "destroy"
> & { setZoom(z: number | "fit-width"): void };

/** Opens a document for reading (office.rs `office_open`). `account` "~local" is this computer. */
export const openDoc = (account: string, container: string, key: string, token?: string) =>
  invoke<OpenDoc>("office_open", { account, container, key, token: token ?? null });

export const closeDoc = (d: OpenDoc) =>
  d.pdf ? d.pdf.close() : void invoke("office_close", { id: d.id }).catch(() => {});

/** How the document is zoomed: a factor (1 = 100 %), or fitted to the view. */
export type Zoom = number | "fit-width" | "fit-page";

export type Bounds = { firstRow: number; firstCol: number; lastRow: number; lastCol: number };

/** What changes the file while it's edited (officeedit.ts): filters and freezes then go into it. */
export type FileEdits = {
  filters: (sheet: string) => Promise<FileFilter[]>;
  act: (a: Act) => Promise<unknown>;
  apply: (ops: unknown[]) => Promise<unknown>;
};

/** What the chrome shows (officeui.ts). */
export type ViewState = {
  /** Pages: the page shown (0-based) and how many (`~` while the count still grows). */
  page: number;
  pages: string;
  /** Percent, rounded. */
  zoom: number;
  mode: Zoom;
  /** Two pages side by side (a PDF). */
  two: boolean;
  simplified: boolean;
  /** A workbook: the sheet shown, its name, the selection (`B3:D8`) and its bounds. */
  sheet: number;
  sel: string;
  bounds: Bounds | null;
  /** The sheet's layout is still partial (its rows are being read). */
  reading: boolean;
  /** Rows a filter chosen here lets through, of the rows it covers; null when none filters. */
  filtered: { shown: number; total: number } | null;
  /** The sheet has filter buttons; its header is frozen; bumped when either changes. */
  filterOn: boolean;
  frozen: boolean;
  rev: number;
};

/** A selection's figures, Excel's status bar (Average, Count, Numerical count, Min, Max, Sum). */
export type Stats = {
  count: number;
  nums: number;
  sum: number;
  min: number | null;
  max: number | null;
  /** Some cells weren't read (too many, or the sheet is still being read). */
  approx: boolean;
};

/** A cell found by Find in all sheets, with the start of its text. */
export type FoundCell = { sheet: number; row: number; col: number; text: string };

type FontRef = {
  index: number;
  family: string;
  weight: number;
  italic: boolean;
  synthetic_bold: boolean;
  synthetic_italic: boolean;
};

/** Faces this window has registered (or is registering), by CSS identity: each goes across once. */
const faces = new Map<string, Promise<unknown>>();
function ensureFonts(doc: number, refs: FontRef[]) {
  return Promise.all(
    refs.map((f) => {
      const k = `${f.family}\n${f.weight}\n${f.italic}`;
      let p = faces.get(k);
      if (!p) {
        p = invoke<ArrayBuffer>("office_font", { id: doc, index: f.index })
          .then((data) => (data.byteLength ? registerFonts([{ ...f, data }]) : null))
          .catch(() => null);
        faces.set(k, p);
      }
      return p;
    }),
  );
}

const aborted = () => new DOMException("Aborted", "AbortError");
/** CSS pixels per point at 100 %. */
const PT = 96 / 72;
/** ⌘+ / ⌘− steps, Excel's and Word's. */
export const STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const next = (now: number, d: number) =>
  (d > 0 ? STEPS.find((s) => s > now + 0.001) : [...STEPS].reverse().find((s) => s < now - 0.001)) ??
  (d > 0 ? STEPS[STEPS.length - 1] : STEPS[0]);
/** Tile blocks (amba's TILE_ROWS × TILE_COLS). */
const TR = 64;
const TC = 32;
/** Cells a selection's stats and copy read at most (amba's TILE_STAT_CELLS). */
export const STAT_CELLS = 200_000;
/** Tiles read for a selection's stats while the sheet is still being read; past it they're "so far". */
const STAT_TILES = 48;

/** Rows looked at to fit a column's width. */
const FIT_ROWS = 4999;

/** Cells one page of Find in all sheets lists. */
const FOUND = 200;

/** Past the browser's size limit a scrolled pixel stands for several of the sheet's. */
const scale = (size: number, client: number, scroll: number) =>
  size > scroll + 1 && scroll > client ? (size - client) / (scroll - client) : 1;

const NAV = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"]);

export type ViewerHooks = {
  onChange?: (s: ViewState) => void;
  /** The document can't be shown (its first page or sheet failed). */
  onError?: (why: string) => void;
  /** A search's progress over pages (pages searched / to search, matches so far). */
  onFindProgress?: (searched: number, total: number, matches: number) => void;
  /** The sheet scrolled or its view was resized (what's drawn over it moves along). */
  onMove?: () => void;
  /** A PDF's search goes on after its first match: the count so far, and the match shown. */
  onFindCount?: (total: number, current: number) => void;
};

/** One open document on screen: pages, or a workbook's grid. */
/** The columns' runs with the widths of `own` in them. */
function sizeCols(cols: SheetLayoutJson["cols"], own: Map<number, number>) {
  const out: SheetLayoutJson["cols"] = [];
  const chosen = [...own].sort((a, b) => a[0] - b[0]);
  for (const r of cols) {
    let from = r.first;
    for (const [c] of chosen) {
      if (c < from || c > r.last) continue;
      if (c > from) out.push({ ...r, first: from, last: c - 1 });
      from = c + 1;
    }
    if (from <= r.last) out.push({ ...r, first: from });
  }
  for (const [c, size] of chosen) out.push({ first: c, last: c, size, hidden: false });
  return out.sort((a, b) => a.first - b.first);
}

export class OfficeView {
  /** The element the viewer lives in. */
  readonly root: HTMLDivElement;
  pages: Pages | null = null;
  private pdf: PdfPages | null = null;
  grid: GridViewer | null = null;
  private sheet = 0;
  names: string[] = [];
  private layout: SheetLayoutJson | null = null;
  private geo: SheetGeometry | null = null;
  /** `geo` with the row and column headers, as the grid lays it out. */
  private head: SheetGeometry | null = null;
  /** Filters and freezes chosen here, per sheet: only the view changes, never the file (O13). */
  private filterSets = new Map<number, SheetFilter[]>();
  private cuts = new Map<number, { runs: Run[]; shown: number; total: number }>();
  private freezes = new Map<number, FrozenSplit>();
  /** Column widths (characters) chosen here for a text file, which can't keep them (ADR-091). */
  private widths = new Map<number, number>();
  private columns = new Map<string, Promise<Column>>();
  private file: FileEdits | null = null;
  private rev = 0;
  private simplified: boolean;
  private mode: Zoom;
  /** The page count is final (countchange). */
  private ended = false;
  /** Bumped per sheet shown: a whole-sheet read for one we left is dropped. */
  private turn = 0;
  /** The other sheets were asked to be read in the background (`prefetch`). */
  private prefetched = false;
  private gone = false;
  private last = "";
  /** Decoded tiles for the cell bar, stats and copy, by sheet:rowBlock:colBlock (a few screens). */
  private tiles = new Map<string, Promise<Tile | null>>();
  private sized: ResizeObserver | null = null;

  constructor(
    host: HTMLElement,
    readonly doc: OpenDoc,
    private hooks: ViewerHooks = {},
  ) {
    this.simplified = doc.simplified;
    this.mode = doc.kind === "slides" ? "fit-page" : 1;
    this.root = document.createElement("div");
    this.root.className = `ov ${doc.kind === "sheet" ? "ov-grid" : "ov-pages"}`;
    host.append(this.root);
    if (doc.kind === "sheet") void this.openSheet(0);
    else if (doc.pdf) this.openPdf(doc.pdf);
    else this.openPages();
  }

  get kind() {
    return this.doc.kind;
  }

  /** The document changed (officeedit.ts, O17): the pages are drawn again, the place stays. What was
   *  on screen covers them until they are, so an edit doesn't blink. `d`: its pages now. */
  async reloadPages(d: OpenDoc | null) {
    const v = this.pages;
    if (!v) return;
    if (d) Object.assign(this.doc, { ...d, id: this.doc.id });
    const n = v.pageCount();
    this.resetPages(this.doc.exact && this.doc.pages !== null ? this.doc.pages : this.ended ? n : null, n);
  }
  /** The pages were counted (a Word file stores a guess). */
  countPages(n: number) {
    const v = this.pages;
    if (!v) return;
    Object.assign(this.doc, { pages: n, exact: true });
    if (v.pageCount() !== n) this.resetPages(n, n);
    this.report();
  }
  private resetPages(count: number | null, tall: number) {
    const v = this.pages!;
    const el = v.element;
    const [left, top] = [el.scrollLeft, el.scrollTop];
    this.cover();
    v.reset({
      // Still growing: enough of them now to stay where we were.
      pageCount: count ?? tall,
      defaultSize: { width: this.doc.width, height: this.doc.height },
      sizes: this.doc.sizes.map(([width, height]) => ({ width, height })),
    });
    el.scrollLeft = left;
    el.scrollTop = top;
    this.report();
  }
  /** Once the pages on screen are the document as it is now (they're read again after an edit). */
  async settled() {
    for (let i = 0; i < 300 && this.covered && !this.gone; i++) await new Promise((r) => setTimeout(r, 15));
  }
  get covered() {
    return !!this.root.querySelector(".ov-cover");
  }
  /** A picture of the pages on screen over them, until the visible ones were read again. */
  private cover() {
    const v = this.pages!;
    const box = this.root.getBoundingClientRect();
    const old = this.root.querySelector<HTMLElement>(".ov-cover");
    const c = document.createElement("div");
    c.className = "ov-cover";
    const wait = new Set<number>();
    for (const p of v.element.querySelectorAll<HTMLElement>(".amba-page")) {
      const r = p.getBoundingClientRect();
      const from = p.querySelector("canvas");
      if (r.bottom < box.top || r.top > box.bottom || !from?.width) continue;
      const to = document.createElement("canvas");
      to.width = from.width;
      to.height = from.height;
      to.getContext("2d")?.drawImage(from, 0, 0);
      to.style.cssText = `left:${r.left - box.left}px;top:${r.top - box.top}px;width:${r.width}px;height:${r.height}px`;
      c.append(to);
      wait.add(Number(p.dataset.page));
    }
    // Two edits in a row: the pages under the first cover may still be blank.
    if (old) c.prepend(...old.childNodes);
    old?.remove();
    if (!wait.size) return;
    this.root.append(c);
    const off = new AbortController();
    const done = () => (c.remove(), off.abort(), clearTimeout(late));
    const late = window.setTimeout(done, 4000);
    // Its pictures are of this place only: going anywhere else shows the pages themselves.
    this.kept = [v.element.scrollLeft, v.element.scrollTop];
    const moved = () =>
      Math.hypot(v.element.scrollLeft - this.kept[0], v.element.scrollTop - this.kept[1]) > 2 && done();
    v.element.addEventListener("scroll", moved, { passive: true, signal: off.signal });
    (v as PageViewer).addEventListener("zoomchange", done, { signal: off.signal });
    this.waiting = (i) => {
      wait.delete(i);
      if (wait.size) return;
      this.waiting = null;
      // Read, then painted on the next frame.
      setTimeout(() => requestAnimationFrame(done), 30);
    };
  }
  /** Where the pages were scrolled when they were covered. */
  private kept: [number, number] = [0, 0];
  private waiting: ((page: number) => void) | null = null;

  private openPages() {
    const d = this.doc;
    const v = new PageViewer(this.root, {
      // A count as the file stored it may be wrong both ways: grow as pages answer instead.
      pageCount: d.exact ? d.pages : null,
      defaultSize: { width: d.width, height: d.height },
      sizes: d.sizes.map(([width, height]) => ({ width, height })),
      zoom: this.mode === "fit-page" ? "fit-width" : PT,
      label: (i) => `${d.kind === "slides" ? "Slide" : "Page"} ${i + 1}`,
      fetchPage: async (i, signal) => {
        const b = await this.pageBytes(i).finally(() => signal.aborted || this.waiting?.(i));
        if (signal.aborted) throw aborted();
        return b;
      },
      fetchText: (i) => invoke<string | null>("office_text", { id: d.id, index: i }),
      onPageError: (i, e) => {
        if (i === 0 && !this.gone) this.hooks.onError?.(String(e));
      },
    });
    v.addEventListener("countchange", (e) => {
      this.ended = (e as CustomEvent<{ exact: boolean }>).detail.exact;
      this.report();
    });
    v.addEventListener("findprogress", (e) => {
      const p = (e as CustomEvent<{ searched: number; total: number; matches: number }>).detail;
      this.hooks.onFindProgress?.(p.searched, p.total, p.matches);
    });
    this.watch(v, v);
  }

  /** A PDF's pages (design O18): pdf.js's viewer behind the same methods. */
  private openPdf(d: Pdf) {
    const v = (this.pdf = d.viewer(this.root, (why) => !this.gone && this.hooks.onError?.(why)));
    v.addEventListener("findcount", (e) => {
      const c = (e as CustomEvent<{ total: number; current: number }>).detail;
      this.hooks.onFindCount?.(c.total, c.current);
    });
    this.watch(v, v);
  }

  private watch(v: Pages, events: EventTarget) {
    events.addEventListener("pagechange", () => this.report());
    events.addEventListener("zoomchange", () => (this.report(), this.hooks.onMove?.()));
    v.element.addEventListener("scroll", () => this.hooks.onMove?.(), { passive: true });
    this.pages = v;
    // A fitted page follows the window's size.
    this.sized = new ResizeObserver(() => {
      if (typeof this.mode === "string") this.applyZoom();
      this.hooks.onMove?.();
    });
    this.sized.observe(this.root);
    // Not during the constructor: the caller's hooks may refer to the view being built.
    queueMicrotask(() => (this.applyZoom(), this.report()));
  }

  /** A page's display list bytes (fonts registered first); null when there is no such page. `sheet`:
   *  that worksheet's page, as the file prints it. */
  private async pageBytes(i: number, sheet?: number) {
    const b = await invoke<ArrayBuffer>("office_page", { id: this.doc.id, index: i, sheet });
    if (!b.byteLength) return null; // No such page: the viewer cuts the count.
    // A JSON header (size, simplified, the faces it's drawn with), then the display list.
    const { meta, ambd } = splitFramedPage<{ simplified: boolean; fonts: FontRef[] }>(b);
    await ensureFonts(this.doc.id, meta.fonts);
    if (meta.simplified && !this.simplified) {
      this.simplified = true;
      queueMicrotask(() => this.report());
    }
    return ambd;
  }

  /** Page `i` as a display list, for thumbnails, the slide show and printing (images loaded). */
  async pageList(i: number, sheet?: number): Promise<DisplayList | null> {
    const b = await this.pageBytes(i, sheet);
    if (!b) return null;
    const list = decodeDisplayList(b);
    await loadDisplayListImages(list);
    return list;
  }

  /** Paints page `i` into `canvas`, `w` CSS px wide (thumbnails, the slide show, printing). */
  async paintPage(i: number, canvas: HTMLCanvasElement, w: number, dpr = devicePixelRatio || 1) {
    if (this.doc.pdf) return this.doc.pdf.paint(i, canvas, w, dpr).catch(() => false);
    const list = await this.pageList(i);
    return !!list && !this.gone && this.paintList(list, canvas, w, dpr);
  }
  paintList(list: DisplayList, canvas: HTMLCanvasElement, w: number, dpr = devicePixelRatio || 1) {
    const scale = w / list.width;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(list.height * scale * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${list.height * scale}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    paintDisplayList(ctx, list, { scale, dpr });
    return true;
  }

  /** How many pages worksheet `i` prints on, laid out as the file asks. */
  sheetPages(i: number) {
    return invoke<number>("office_sheet_pages", { id: this.doc.id, sheet: i });
  }

  private async openSheet(i: number) {
    const d = this.doc;
    let s: { layout: string; fonts: FontRef[] };
    try {
      s = await invoke<{ layout: string; fonts: FontRef[] }>("office_sheet", { id: d.id, sheet: i });
    } catch (e) {
      if (!this.gone && !this.grid) this.hooks.onError?.(String(e));
      return;
    }
    if (this.gone) return;
    const layout = JSON.parse(s.layout) as SheetLayoutJson;
    await ensureFonts(d.id, s.fonts);
    if (this.gone) return;
    this.sheet = i;
    this.names = layout.sheetNames ?? this.names;
    this.setLayout(layout);
    const turn = ++this.turn;
    if (this.file) void this.fileFilters(turn);
    if (this.grid) {
      this.grid.reset(this.shownLayout(layout));
      this.grid.refresh();
      this.whole(i, turn, layout);
      return this.report();
    }
    const area = document.createElement("div");
    area.className = "ov-sheet";
    this.root.append(area);
    const g = new GridViewer(area, {
      layout: this.shownLayout(layout),
      label: this.names[i],
      fetchTile: (rows, cols, signal) => {
        if (signal.aborted) return Promise.reject(aborted());
        const sheet = this.sheet;
        const turn = this.turn;
        return invoke<ArrayBuffer>("office_tile", { id: d.id, sheet, rows, cols }).then((b) => {
          // Now: the grid hands the bytes over to its worker.
          if (turn === this.turn) this.noteAged(b, `${sheet}:${rows}:${cols}`);
          return b;
        });
      },
      findCells: async (query, o) => {
        const hits = await invoke<[number, number][]>("office_find", {
          id: d.id,
          sheet: this.sheet,
          query,
          caseSensitive: !!o.caseSensitive,
          wholeCell: !!o.wholeCell,
        });
        // Hidden and filtered rows aren't searched, as in Excel: there'd be nothing to show.
        const geo = this.geo;
        return geo ? hits.filter(([r, c]) => !geo.rows.hidden(r) && !geo.cols.hidden(c)) : hits;
      },
      // Charts, pictures and shapes over the cells, asked once a sheet's layout is complete.
      fetchDrawings: async (signal) => {
        const r = await invoke<{ json: string; fonts: FontRef[] }>("office_drawings", { id: d.id, sheet: this.sheet });
        if (signal.aborted) throw aborted();
        await ensureFonts(d.id, r.fonts);
        if (signal.aborted) throw aborted();
        return r.json;
      },
    });
    g.addEventListener("zoomchange", () => this.report());
    g.addEventListener("selectionchange", () => this.report());
    g.element.addEventListener("scroll", () => this.hooks.onMove?.(), { passive: true });
    this.sized = new ResizeObserver(() => this.hooks.onMove?.());
    this.sized.observe(g.element);
    this.grid = g;
    // The sheet opens at the zoom it was saved with, as Excel does.
    this.mode = g.zoom();
    this.whole(i, turn, layout);
    this.report();
  }

  private setLayout(l: SheetLayoutJson) {
    this.layout = l;
    this.tableFilters(l);
    this.measure();
  }

  /** The file's layout with the freeze and the filters chosen here on top. */
  private shownLayout(l: SheetLayoutJson): SheetLayoutJson {
    const frozen = this.freezes.get(this.sheet);
    const runs = this.cuts.get(this.sheet)?.runs;
    return {
      ...l,
      frozen: frozen ? (frozen.rows || frozen.cols ? { ...frozen } : null) : l.frozen,
      rows: runs?.length ? hideRows(l.rows, runs) : l.rows,
      cols: this.widths.size ? sizeCols(l.cols, this.widths) : l.cols,
    };
  }
  private measure() {
    const l = this.shownLayout(this.layout!);
    this.geo = SheetGeometry.fromLayout(l, false);
    this.head = SheetGeometry.fromLayout(l);
    this.rev++;
    return l;
  }
  /** The filters or the freeze changed: the grid takes the new layout, its cells stay. */
  private relayout() {
    if (!this.layout || !this.grid) return;
    this.grid.updateLayout(this.measure(), { refetch: false });
    this.report();
  }

  /** A text file's columns, in this view only; null: every one back to its own width. */
  setWidths(cols: Map<number, number> | null) {
    if (cols) for (const [c, w] of cols) this.widths.set(c, w);
    else this.widths.clear();
    this.relayout();
  }

  /** Shows sheet `i` (a tab, ⌥⌘← / ⌥⌘→, Go to `Sheet!A1`). */
  showSheet(i: number) {
    if (i === this.sheet || i < 0 || i >= this.names.length) return Promise.resolve();
    return this.openSheet(i);
  }
  sheetIndex() {
    return this.sheet;
  }

  /** The first screen came from the sheet's head: read the rest behind it, then take the exact
   * layout (merges, conditional formats and the real extent come with it). */
  private whole(i: number, turn: number, layout: SheetLayoutJson) {
    if (layout.complete !== false) return this.prefetch();
    invoke<{ layout: string; fonts: FontRef[] }>("office_sheet_full", { id: this.doc.id, sheet: i })
      .then(async (s) => {
        await ensureFonts(this.doc.id, s.fonts);
        if (this.gone || turn !== this.turn || !this.grid) return;
        const l = JSON.parse(s.layout) as SheetLayoutJson;
        this.setLayout(l);
        // Tiles read from the head may have missed merges and conditional formats.
        for (const k of [...this.tiles.keys()]) if (k.startsWith(`${i}:`)) this.tiles.delete(k);
        this.grid.updateLayout(this.shownLayout(l));
        this.report();
      })
      .catch(() => {}) // The head stays: what's on screen is still right.
      .finally(() => this.prefetch());
  }

  /** Editing began: filters and freezes are the file's from now on. True when some chosen here, in
   *  this view only, are gone with it. */
  editFile(file: FileEdits) {
    const own = this.cuts.size > 0 || this.freezes.size > 0;
    this.file = file;
    this.filterSets.clear();
    this.cuts.clear();
    this.freezes.clear();
    return own;
  }

  /** The document changed (officeedit.ts): what was read from the old one is asked again. The place
   *  and the selection stay. `names`: its sheets now; `show`: the one to show, when it's another. */
  async reload(names = this.names, show = this.names[this.sheet]) {
    if (!this.grid) return;
    const old = this.names[this.sheet];
    let i = names.indexOf(show);
    if (i < 0) i = Math.min(this.sheet, names.length - 1);
    // A new name for the same sheet isn't another sheet.
    const same = names[i] === old || (names.length === this.names.length && !names.includes(old) && i === this.sheet);
    const turn = ++this.turn;
    this.tiles.clear();
    this.columns.clear();
    this.noteSets.clear();
    this.aged.clear();
    this.filterSets.clear();
    this.cuts.clear();
    const [s, filters] = await Promise.all([
      invoke<{ layout: string; fonts: FontRef[] }>("office_sheet_full", { id: this.doc.id, sheet: i }),
      this.file ? this.file.filters(names[i]).catch(() => []) : null,
    ]);
    await ensureFonts(this.doc.id, s.fonts);
    if (this.gone || turn !== this.turn || !this.grid) return;
    const l = JSON.parse(s.layout) as SheetLayoutJson;
    this.sheet = i;
    this.names = l.sheetNames ?? names;
    this.setLayout(l);
    if (filters) this.takeFilters(filters);
    if (same) this.grid.updateLayout(this.shownLayout(l), { refetch: true });
    else {
      this.grid.reset(this.shownLayout(l));
      this.grid.refresh();
    }
    this.report();
  }

  private async fileFilters(turn: number) {
    const got = await this.file!.filters(this.names[this.sheet]).catch(() => null);
    if (!got || this.gone || turn !== this.turn) return;
    this.takeFilters(got);
    this.rev++;
    this.report();
    this.hooks.onMove?.();
  }
  /** The filters the file has: their rows are hidden in it already, here they're only counted. */
  private takeFilters(got: FileFilter[]) {
    const list = got.map((f): SheetFilter => ({
      table: f.table ?? undefined,
      range: f.range,
      rules: new Map(f.columns.map((c) => [c.col, fromFile(c)])),
    }));
    this.filterSets.set(this.sheet, list);
    const runs: Run[] = [];
    let shown = 0;
    let total = 0;
    for (const f of list.filter((f) => f.rules.size)) {
      const pass = this.inPlay(f, true);
      runs.push(...runsOut(pass, f.range.firstRow + 1));
      total += pass.length;
      shown += pass.reduce((n, x) => n + x, 0);
    }
    if (total) this.cuts.set(this.sheet, { runs, shown, total });
    else this.cuts.delete(this.sheet);
  }

  /** Once, after the first sheet is read: the other sheets are read behind it, so switching
   * tabs paints from what's kept instead of reading the file again. */
  private prefetch() {
    if (this.prefetched || this.gone || this.names.length < 2) return;
    this.prefetched = true;
    invoke<number>("office_prefetch", { id: this.doc.id }).catch(() => {}); // A tab then reads on its own.
  }

  state(): ViewState {
    const cut = this.cuts.get(this.sheet);
    const base = {
      simplified: this.simplified,
      mode: this.mode,
      two: !!this.pdf?.spread,
      sheet: this.sheet,
      reading: false,
      filtered: cut ? { shown: cut.shown, total: cut.total } : null,
      filterOn: this.filters().length > 0,
      frozen: !!this.frozenNow(),
      rev: this.rev,
    };
    if (this.grid) {
      const s = this.grid.getSelection();
      return {
        ...base,
        page: 0,
        pages: "",
        zoom: Math.round(this.grid.zoom() * 100),
        sel: s.range,
        bounds: s.bounds,
        reading: this.layout?.complete === false,
      };
    }
    const v = this.pages;
    const d = this.doc;
    if (!v) return { ...base, page: 0, pages: "", zoom: 100, sel: "", bounds: null };
    const count = v.pageCount();
    // While the count still grows, the stored one (if bigger) is the better guess.
    const pages = d.exact || this.ended ? `${count}` : `~${Math.max(count, d.pages ?? 0)}`;
    return {
      ...base,
      page: Math.max(0, v.currentPage()),
      pages,
      zoom: Math.round((v.zoom() / PT) * 100),
      sel: "",
      bounds: null,
    };
  }

  private report() {
    if (this.gone) return;
    const s = this.state();
    const k = JSON.stringify(s);
    if (k === this.last) return;
    this.last = k;
    this.hooks.onChange?.(s);
  }

  /* ---------- zoom ---------- */

  /** + − one step; 0 back to 100 %. */
  zoomStep(d: number) {
    this.setZoom(d === 0 ? 1 : next(this.zoomNow(), d));
  }

  /** A factor (1 = 100 %), or fitted: the width (pages), the whole page (slides, Whole page). */
  setZoom(z: Zoom) {
    this.mode = z;
    this.applyZoom();
    this.report();
  }

  /** Two pages side by side, fitted (a PDF); off again keeps the zoom. */
  setTwo(on: boolean) {
    if (!this.pdf) return;
    if (on) this.mode = "fit-page";
    this.pdf.setSpread(on);
    this.applyZoom();
    this.report();
  }

  /** The zoom in use, fitted or chosen (1 = 100 %). */
  zoomNow() {
    return this.grid ? this.grid.zoom() : (this.pages?.zoom() ?? PT) / PT;
  }

  /** Remembers the point of the document at (x, y) on screen; the function returned zooms with that
   *  point kept there (officemove.ts). The viewers themselves keep the top left corner. */
  zoomAround(x: number, y: number): (z: number) => void {
    const g = this.grid;
    const geo = this.head;
    if (g && geo) {
      const el = g.element;
      const box = el.getBoundingClientRect();
      const px = x - box.left;
      const py = y - box.top;
      const z0 = g.zoom();
      const fx = () => scale(geo.contentWidth * g.zoom(), el.clientWidth, el.scrollWidth);
      const fy = () => scale(geo.contentHeight * g.zoom(), el.clientHeight, el.scrollHeight);
      const left = (el.scrollLeft * fx()) / z0;
      const top = (el.scrollTop * fy()) / z0;
      // Headers and frozen cells don't scroll: over them that axis keeps its first column / row.
      const fit = fitFrozen(geo, { width: el.clientWidth / z0, height: el.clientHeight / z0 });
      const ax = px / z0 > fit.headerW + fit.frozenW ? px : 0;
      const ay = py / z0 > fit.headerH + fit.frozenH ? py : 0;
      return (z) => {
        this.setZoom(z);
        const now = g.zoom();
        el.scrollLeft = ((left + ax / z0 - ax / now) * now) / fx();
        el.scrollTop = ((top + ay / z0 - ay / now) * now) / fy();
      };
    }
    const v = this.pages;
    if (!v) return (z) => this.setZoom(z);
    // The page under the pointer, or the nearest one above or below it.
    let page: HTMLElement | null = null;
    let best = Infinity;
    for (const p of v.element.querySelectorAll<HTMLElement>(".amba-page")) {
      const r = p.getBoundingClientRect();
      const d = Math.max(0, r.top - y, y - r.bottom);
      if (d < best) [best, page] = [d, p];
    }
    if (!page) return (z) => this.setZoom(z);
    const i = page.dataset.page;
    const r = page.getBoundingClientRect();
    const u = (x - r.left) / r.width;
    const w = (y - r.top) / r.height;
    return (z) => {
      this.setZoom(z);
      const now = v.element.querySelector<HTMLElement>(`.amba-page[data-page="${i}"]`)?.getBoundingClientRect();
      if (!now) return;
      v.element.scrollLeft += now.left + u * now.width - x;
      v.element.scrollTop += now.top + w * now.height - y;
    };
  }

  private applyZoom() {
    const z = this.mode;
    if (this.grid) return this.grid.setZoom(typeof z === "number" ? z : 1);
    const v = this.pages;
    if (!v) return;
    if (this.pdf) return this.pdf.setZoom(typeof z === "number" ? z * PT : z);
    if (z === "fit-width") return v.setZoom("fit-width");
    if (typeof z === "number") return v.setZoom(z * PT);
    // The whole page in view: the smaller of width and height fits (the viewer's gap around it).
    const el = v.element;
    const d = this.doc;
    const [w, h] = d.sizes[Math.max(0, v.currentPage())] ?? [d.width, d.height];
    const gap = 32;
    const k = Math.min((el.clientWidth - gap) / w, (el.clientHeight - gap) / h);
    if (k > 0) v.setZoom(k);
  }

  /** The zoom that shows the selection (Zoom to selection) or every used column (Fit all columns). */
  zoomToFit(what: "selection" | "columns") {
    const g = this.grid;
    const geo = this.geo;
    if (!g || !geo) return;
    const el = g.element;
    const b = what === "selection" ? g.getSelection().bounds : null;
    const c0 = b?.firstCol ?? 0;
    const c1 = b?.lastCol ?? Math.max(0, geo.lastCol);
    const w = geo.cols.offset(c1 + 1) - geo.cols.offset(c0) + 48; // the row headers
    let z = (el.clientWidth - 8) / w;
    if (b) {
      const h = geo.rows.offset(b.lastRow + 1) - geo.rows.offset(b.firstRow) + 24;
      z = Math.min(z, (el.clientHeight - 8) / h);
    }
    this.setZoom(Math.max(0.1, Math.min(4, Math.round(z * 100) / 100)));
    if (b) g.scrollToCell(b.firstRow, b.firstCol);
  }

  /* ---------- find ---------- */

  find(query: string, o: { caseSensitive?: boolean; whole?: boolean }) {
    if (this.grid) return this.grid.find(query, { caseSensitive: o.caseSensitive, wholeCell: o.whole });
    if (this.pages) return this.pages.find(query, { caseSensitive: o.caseSensitive, wholeWord: o.whole });
    return Promise.resolve({ total: 0, current: -1 });
  }
  findStep(d: 1 | -1) {
    const v = this.grid ?? this.pages;
    if (!v) return { total: 0, current: -1 };
    return d > 0 ? v.findNext() : v.findPrev();
  }
  /** Every sheet's cells that match, a page at a time from `from`. Rows a filter hides in this view
   *  are left out, as are the file's own hidden ones (office.rs). */
  async findAll(query: string, o: { caseSensitive: boolean; whole: boolean }, from: [number, number, number]) {
    const r = await invoke<{ hits: FoundCell[]; next: [number, number, number] | null }>("office_find_all", {
      id: this.doc.id,
      query,
      caseSensitive: o.caseSensitive,
      wholeCell: o.whole,
      from,
      limit: FOUND,
    });
    const out = (h: FoundCell) => this.cuts.get(h.sheet)?.runs.some((c) => h.row >= c.first && h.row <= c.last);
    return { hits: r.hits.filter((h) => !out(h)), next: r.next };
  }
  /** The match a find in this sheet stands on. */
  foundCell(): { row: number; col: number } | null {
    const m = this.grid?.["finder"].marks();
    return m?.matches[m.current] ?? null;
  }

  /** A PDF of scanned pages: there's no text to look in. */
  async noText() {
    return !!this.doc.pdf && !(await this.doc.pdf.hasText());
  }

  clearFind() {
    (this.grid ?? this.pages)?.clearFind();
  }

  /* ---------- go to ---------- */

  pageCount() {
    return this.pages?.pageCount() ?? 0;
  }
  /** A line of a PDF's outline. */
  goToOutline(o: Outline) {
    this.pdf?.goTo(o);
  }
  goToPage(i: number) {
    this.pages?.scrollToPage(Math.max(0, Math.min(this.pageCount() - 1, i)));
  }

  /** `B12`, `A1:C9`, `Sheet!A1` or `'My sheet'!A1:B2`: selects and shows it; false when it isn't one. */
  async goTo(text: string) {
    const m =
      /^\s*(?:(?:'((?:[^']|'')+)'|([^!]+))!)?\$?([A-Za-z]{1,3})\$?(\d{1,7})(?::\$?([A-Za-z]{1,3})\$?(\d{1,7}))?\s*$/.exec(
        text,
      );
    if (!m || !this.grid) return false;
    const name = (m[1]?.replace(/''/g, "'") ?? m[2])?.trim();
    if (name) {
      const i = this.sheetNamed(name);
      if (i < 0) return false;
      await this.showSheet(i);
    }
    const col = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const r0 = Number(m[4]) - 1;
    const c0 = col(m[3]);
    const r1 = m[6] ? Number(m[6]) - 1 : r0;
    const c1 = m[5] ? col(m[5]) : c0;
    const g = this.grid;
    g.select(Math.min(r0, r1), Math.min(c0, c1), Math.max(r0, r1), Math.max(c0, c1));
    g.scrollToCell(Math.min(r0, r1), Math.min(c0, c1));
    return true;
  }

  sheetNamed(name: string) {
    return this.names.findIndex((n) => n.toLowerCase() === name.toLowerCase());
  }
  /** Selects a cell of any sheet and brings it into view. */
  async goToCell(sheet: number, row: number, col: number) {
    await this.showSheet(sheet);
    if (this.sheet !== sheet || !this.grid) return;
    this.grid.select(row, col);
    this.grid.scrollToCell(row, col);
  }

  /* ---------- cells: the cell bar, stats, copy ---------- */

  private tile(sheet: number, row: number, col: number): Promise<Tile | null> {
    const rb = Math.floor(row / TR);
    const cb = Math.floor(col / TC);
    const k = `${sheet}:${rb}:${cb}`;
    let p = this.tiles.get(k);
    if (!p) {
      p = invoke<ArrayBuffer>("office_tile", {
        id: this.doc.id,
        sheet,
        rows: [rb * TR, rb * TR + TR],
        cols: [cb * TC, cb * TC + TC],
      })
        .then((b) => decodeTile(b))
        .catch(() => null);
      this.tiles.set(k, p);
      // A few screens' worth: the oldest go first.
      if (this.tiles.size > 96) this.tiles.delete(this.tiles.keys().next().value as string);
    }
    return p;
  }

  /** The cell at (row, col) of the sheet shown and its style, null when the file has none. */
  async cell(row: number, col: number): Promise<CellRef | null> {
    const t = await this.tile(this.sheet, row, col);
    const c = t?.cells.find((x) => x.row === row && x.col === col);
    return t && c ? { cell: c, style: t.styles[c.style] } : null;
  }

  /** The tiles of a range, read in turn; `max` caps how many (null when it needs more). */
  private async tilesOf(b: Bounds, max: number) {
    const rb0 = Math.floor(b.firstRow / TR);
    const rb1 = Math.floor(b.lastRow / TR);
    const cb0 = Math.floor(b.firstCol / TC);
    const cb1 = Math.floor(b.lastCol / TC);
    const n = (rb1 - rb0 + 1) * (cb1 - cb0 + 1);
    const want: [number, number][] = [];
    for (let r = rb0; r <= rb1 && want.length < max; r++)
      for (let c = cb0; c <= cb1 && want.length < max; c++) want.push([r, c]);
    const sheet = this.sheet;
    const got = await Promise.all(want.map(([r, c]) => this.tile(sheet, r * TR, c * TC)));
    return { tiles: got.filter((t): t is Tile => !!t), all: n <= max };
  }

  /** Bounds clipped to the sheet's data (a whole column is a million rows, most of them empty). */
  clip(b: Bounds): Bounds | null {
    const geo = this.geo;
    if (!geo || geo.lastRow < 0) return null;
    const r = { ...b, lastRow: Math.min(b.lastRow, geo.lastRow), lastCol: Math.min(b.lastCol, geo.lastCol) };
    return r.firstRow > r.lastRow || r.firstCol > r.lastCol ? null : r;
  }

  /** The rows of a range no filter of this view hides, as inclusive runs. */
  private rowsShown(b: Bounds): [number, number][] {
    const out: [number, number][] = [];
    let from = b.firstRow;
    const cuts = [...(this.cuts.get(this.sheet)?.runs ?? [])].sort((x, y) => x.first - y.first);
    for (const c of cuts) {
      if (c.last < from) continue;
      if (c.first > b.lastRow) break;
      if (c.first > from) out.push([from, c.first - 1]);
      from = c.last + 1;
    }
    if (from <= b.lastRow) out.push([from, b.lastRow]);
    return out;
  }

  /** Average, Count, Sum and the rest of a selection of any size (hidden rows and columns out).
   *  amba adds them up; while the sheet is still being read, the tiles on hand give a first figure. */
  async stats(b: Bounds): Promise<Stats> {
    const out: Stats = { count: 0, nums: 0, sum: 0, min: null, max: null, approx: this.layout?.complete === false };
    const r = this.clip(b);
    const geo = this.geo;
    if (!r || !geo) return out;
    if (!out.approx) {
      const s = await invoke<{
        count: number;
        numericCount: number;
        sum: number;
        min: number | null;
        max: number | null;
      }>("office_stats", {
        id: this.doc.id,
        sheet: this.sheet,
        rows: this.rowsShown(r),
        cols: [r.firstCol, r.lastCol],
      });
      return { count: s.count, nums: s.numericCount, sum: s.sum, min: s.min, max: s.max, approx: false };
    }
    const { tiles, all } = await this.tilesOf(r, STAT_TILES);
    if (!all) out.approx = true;
    for (const t of tiles)
      for (const c of t.cells) {
        if (c.row < r.firstRow || c.row > r.lastRow || c.col < r.firstCol || c.col > r.lastCol) continue;
        if (geo.rows.hidden(c.row) || geo.cols.hidden(c.col)) continue;
        if (c.value.kind === "empty") continue;
        out.count++;
        if (c.value.kind !== "number") continue;
        const v = c.value.value;
        out.nums++;
        out.sum += v;
        out.min = out.min === null ? v : Math.min(out.min, v);
        out.max = out.max === null ? v : Math.max(out.max, v);
      }
    return out;
  }

  /** The selection as Excel puts it on the clipboard: tab-separated text and an HTML table with
   * the cells' formats (amba's gridHtml), so a paste into Excel or Numbers keeps them. */
  async copyBlock(b: Bounds): Promise<{ tsv: string; html: string } | null> {
    const r = this.clip(b);
    const geo = this.geo;
    if (!r || !geo) return null;
    if ((r.lastRow - r.firstRow + 1) * (r.lastCol - r.firstCol + 1) > STAT_CELLS) return null;
    const { tiles, all } = await this.tilesOf(r, 256);
    if (!all) return null;
    const at = new Map<string, CellRef>();
    for (const t of tiles) for (const c of t.cells) at.set(`${c.row}:${c.col}`, { cell: c, style: t.styles[c.style] });
    const rows: number[] = [];
    for (let i = r.firstRow; i <= r.lastRow; i++) if (!geo.rows.hidden(i)) rows.push(i);
    const refs = rows.map((row) => {
      const line: (CellRef | null)[] = [];
      for (let c = r.firstCol; c <= r.lastCol; c++) line.push(at.get(`${row}:${c}`) ?? null);
      return line;
    });
    const texts = refs.map((line) => line.map((x) => x?.cell.text ?? ""));
    const tsv = texts
      .map((l) => l.map((t) => (/[\t\n"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t)).join("\t"))
      .join("\n");
    const html = gridHtml({
      rows,
      firstCol: r.firstCol,
      lastCol: r.lastCol,
      refs,
      texts,
      merges: geo.mergesIn(r.firstRow, r.lastRow, r.firstCol, r.lastCol),
      colPx: (c) => geo.cols.size(c),
    });
    return { tsv, html };
  }

  /** The rows of a range that show, one by one (what a copy takes); null when that's all of them. */
  shownRows(b: Bounds): number[] | null {
    const r = this.clip(b);
    const geo = this.geo;
    if (!r || !geo || !this.cuts.has(this.sheet)) return null;
    const out: number[] = [];
    for (let i = r.firstRow; i <= r.lastRow; i++) if (!geo.rows.hidden(i)) out.push(i);
    return out.length === r.lastRow - r.firstRow + 1 ? null : out;
  }

  /** The widths (px at 100 %) that fit what columns hold, as a double-click on their edge gives. */
  async fitCols(cols: number[]): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    const geo = this.geo;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!geo || !ctx || geo.lastRow < 0) return out;
    const lastRow = Math.min(geo.lastRow, FIT_ROWS);
    for (const col of cols) {
      const b = { firstRow: 0, lastRow, firstCol: col, lastCol: col };
      const { tiles } = await this.tilesOf(b, Infinity);
      const at = new Map<number, CellRef>();
      for (const t of tiles)
        for (const c of t.cells) if (c.col === col) at.set(c.row, { cell: c, style: t.styles[c.style] });
      const px = autofitColPx({
        col,
        r0: 0,
        r1: lastRow,
        source: { cellAt: (r) => at.get(r) ?? null },
        geo,
        showFormulas: false,
        textWidth: (style, text) => ((ctx.font = fontFor(style)), ctx.measureText(text).width),
      });
      if (px) out.set(col, px);
    }
    return out;
  }

  /** The sheet's used range, for printing a whole sheet. */
  usedBounds(): Bounds | null {
    const geo = this.geo;
    return geo && geo.lastRow >= 0 ? { firstRow: 0, firstCol: 0, lastRow: geo.lastRow, lastCol: geo.lastCol } : null;
  }

  /** Width in px of a range's columns at 100 % (printing's Fit all columns). */
  widthOf(b: Bounds) {
    const geo = this.geo;
    return geo ? geo.cols.offset(b.lastCol + 1) - geo.cols.offset(b.firstCol) : 0;
  }

  /* ---------- notes and links (O14) ---------- */

  private noteSets = new Map<number, SpreadsheetSheetNotes | null>();
  /** The notes and links of the sheet shown; null until they're read (asked once the sheet is whole). */
  notesNow(): SpreadsheetSheetNotes | null {
    const i = this.sheet;
    if (!this.noteSets.has(i) && this.grid && this.layout?.complete !== false) {
      this.noteSets.set(i, null);
      invoke<string>("office_notes", { id: this.doc.id, sheet: i })
        .then((s) => {
          if (this.gone) return;
          this.noteSets.set(i, JSON.parse(s) as SpreadsheetSheetNotes);
          if (i === this.sheet) this.hooks.onMove?.();
        })
        .catch(() => {}); // The sheet reads fine without them.
    }
    return this.noteSets.get(i) ?? null;
  }

  /** The cells on screen with a note, in px from the grid's corner. */
  noteMarks() {
    const notes = this.notesNow();
    const w = this.where();
    if (!w || !notes?.comments.length) return [];
    const z = w.z;
    return noteCorners(w.geo, w.v, notes)
      .filter((m) => m.width * z > 8 && m.height * z > 6)
      .map((m) => ({ left: m.left * z, top: m.top * z, width: m.width * z, height: m.height * z, done: m.done }));
  }

  /** Cells whose value may be out of date, by the tile they came in (`<sheet>:<rows>:<cols>`). */
  private aged = new Map<string, [number, number][]>();
  private noteAged(b: ArrayBuffer, k: string) {
    let at: [number, number][] = [];
    try {
      at = decodeTile(b)
        .cells.filter((c) => c.amba?.outdated)
        .map((c) => [c.row, c.col]);
    } catch {
      return; // The grid says what's wrong with it.
    }
    if (!at.length && !this.aged.get(k)?.length) return;
    this.aged.set(k, at);
    this.hooks.onMove?.();
  }

  /** The cells on screen whose value may be out of date, in px from the grid's corner. */
  agedMarks() {
    const w = this.where();
    if (!w || !this.aged.size) return [];
    const z = w.z;
    const out: { left: number; top: number; height: number }[] = [];
    for (const [k, cells] of this.aged) {
      if (!k.startsWith(`${this.sheet}:`)) continue;
      for (const [row, col] of cells) {
        const b = w.geo.boxes({ firstRow: row, lastRow: row, firstCol: col, lastCol: col }, w.v)[0];
        if (b && b.width * z > 8 && b.height * z > 6)
          out.push({ left: b.left * z, top: b.top * z, height: b.height * z });
      }
    }
    return out;
  }

  /** Where a cell (with its merge) is on screen, in px from the grid's corner; null when it isn't. */
  boxOf(row: number, col: number) {
    const w = this.where();
    if (!w) return null;
    const one = { firstRow: row, lastRow: row, firstCol: col, lastCol: col };
    const b = w.geo.boxes(w.geo.mergeAt(row, col) ?? one, w.v)[0];
    return b ? { left: b.left * w.z, top: b.top * w.z, width: b.width * w.z, height: b.height * w.z } : null;
  }

  /* ---------- filter and freeze, in this view only (O13) ---------- */

  /** What of the sheet is on screen, in its own pixels: the grid's own sums (`z`: px per pixel). */
  where() {
    const g = this.grid;
    const head = this.head;
    if (!g || !head) return null;
    const el = g.element;
    const z = g.zoom();
    const v = {
      width: el.clientWidth / z,
      height: el.clientHeight / z,
      scrollLeft: (el.scrollLeft * scale(head.contentWidth * z, el.clientWidth, el.scrollWidth)) / z,
      scrollTop: (el.scrollTop * scale(head.contentHeight * z, el.clientHeight, el.scrollHeight)) / z,
    };
    return v.width > 0 && v.height > 0 ? { v, z, geo: fitFrozen(head, v), box: el.getBoundingClientRect() } : null;
  }

  /** The active cell: where the selection began, which typing goes to. */
  active(): { row: number; col: number } | null {
    return (this.grid?.["selection"].marks()?.active as { row: number; col: number } | undefined) ?? null;
  }
  /** Selects `rect` with `at` as its active cell. */
  selectIn(rect: Bounds, at: { row: number; col: number }) {
    this.grid?.["selection"].restore({ anchor: at, focus: at, wide: null, rect });
  }

  /** The cell at (x, y) on screen; null over a header or outside the sheet. */
  cellAt(x: number, y: number): { row: number; col: number } | null {
    const w = this.where();
    if (!w) return null;
    const h = w.geo.hit((x - w.box.left) / w.z, (y - w.box.top) / w.z, w.v);
    return h.area === "cell" ? { row: h.row, col: h.col } : null;
  }

  filters(): SheetFilter[] {
    return this.filterSets.get(this.sheet) ?? [];
  }

  /** The file's tables come with their filter buttons, as Excel shows them. */
  private tableFilters(l: SheetLayoutJson) {
    if (this.file) return;
    const have = this.filterSets.get(this.sheet);
    const list = have ?? [];
    for (const t of l.tables ?? []) {
      if (!t.headerRows) continue;
      const range = { ...t.range, lastRow: t.range.lastRow - t.totalsRows };
      const old = list.find((f) => f.table === t.name);
      if (old) old.range = range;
      else if (!have && t.autoFilter) list.push({ table: t.name, range, rules: new Map() });
    }
    // A partial layout may not have the tables yet: only the whole one settles what the file shows.
    if (list.length || l.complete !== false) this.filterSets.set(this.sheet, list);
  }

  /** The header cells on screen with a filter button, in px from the grid's corner. */
  filterBoxes() {
    const w = this.where();
    const out: { f: number; col: number; on: boolean; left: number; top: number; width: number; height: number }[] = [];
    if (!w) return out;
    const { geo, v, z } = w;
    const regions = geo.regions(v);
    this.filters().forEach((f, i) => {
      const seen = new Set<number>();
      for (const r of regions) {
        const row = f.range.firstRow;
        if (row < r.r0 || row > r.r1) continue;
        for (let col = Math.max(r.c0, f.range.firstCol); col <= Math.min(r.c1, f.range.lastCol); col++) {
          if (seen.has(col) || geo.cols.hidden(col)) continue;
          seen.add(col);
          const b = geo.boxes({ firstRow: row, lastRow: row, firstCol: col, lastCol: col }, v).pop();
          if (!b || b.width * z < 14 || b.height * z < 9) continue;
          const px = { left: b.left * z, top: b.top * z, width: b.width * z, height: b.height * z };
          out.push({ f: i, col, on: f.rules.has(col), ...px });
        }
      }
    });
    return out;
  }

  private read = (rows: [number, number], cols: [number, number]) =>
    invoke<ArrayBuffer>("office_tile", { id: this.doc.id, sheet: this.sheet, rows, cols }).then((b) => decodeTile(b));

  /** A filter's column, read whole. */
  private column(f: SheetFilter, col: number): Promise<Column> {
    const first = f.range.firstRow + 1;
    const last = f.range.lastRow;
    const k = `${this.sheet}:${col}:${first}:${last}`;
    let p = this.columns.get(k);
    if (!p) {
      const read = this.read;
      p = (async () => {
        const tiles: Tile[] = [];
        for (let a = first; a <= last; a += 65_000)
          tiles.push(await read([a, Math.min(last + 1, a + 65_000)], [col, col + 1]));
        return columnOf(tiles, col, first, last);
      })();
      p.catch(() => this.columns.delete(k));
      this.columns.set(k, p);
      if (this.columns.size > 12) this.columns.delete(this.columns.keys().next().value as string);
    }
    return p;
  }

  /** The filter's rows the file itself shows: 1 for each, from the row under the header. */
  private inPlay(f: SheetFilter, asSaved = false) {
    const n = Math.max(0, f.range.lastRow - f.range.firstRow);
    // Saved in the file, the rows a filter hides can't be told from others: all may come back.
    if (this.file && !asSaved && f.rules.size) return new Uint8Array(n).fill(1);
    const pass = new Uint8Array(n).fill(this.layout?.rowsHiddenByDefault ? 0 : 1);
    const first = f.range.firstRow + 1;
    for (const r of this.layout?.rows ?? [])
      pass.fill(r.hidden ? 0 : 1, Math.max(0, r.first - first), Math.max(0, r.last - first + 1));
    return pass;
  }

  private whenRead() {
    if (this.layout?.complete === false) throw new Error("the sheet is still being read, try again in a moment");
  }

  /** A filter column and its values among the rows the other columns let through. */
  async filterColumn(f: SheetFilter, col: number) {
    this.whenRead();
    const head = this.cell(f.range.firstRow, col);
    const column = await this.column(f, col);
    const base = this.inPlay(f);
    const pass = base.slice();
    for (const [c, r] of f.rules) if (c !== col) applyRule(r, await this.column(f, c), base, pass);
    const name = (await head)?.cell.text?.trim() || `Column ${cellA1(0, col).replace(/\d+$/, "")}`;
    return { column, name, ...valuesOf(column, pass) };
  }

  /** Filters a column by `rule`; null lets every row through again. */
  async setRule(f: SheetFilter, col: number, rule: Rule | null) {
    this.whenRead();
    if (this.file) {
      const name = this.names[this.sheet];
      return void (await this.file.act({
        do: "rule",
        sheet: name,
        table: f.table,
        col,
        rule: rule && toFile(col, rule),
      }));
    }
    const sheet = this.sheet;
    const rules = new Map(f.rules);
    if (rule) rules.set(col, rule);
    else rules.delete(col);
    const cols = new Map<number, Column>();
    for (const c of rules.keys()) cols.set(c, await this.column(f, c));
    if (this.gone || sheet !== this.sheet || !this.filters().includes(f)) return;
    f.rules = rules;
    this.cut(cols);
    this.relayout();
    // What passed starts right under the header, wherever the sheet was scrolled.
    const geo = this.geo!;
    let row = f.range.firstRow + 1;
    while (row <= f.range.lastRow && geo.rows.hidden(row)) row++;
    if (row <= f.range.lastRow) this.grid?.scrollToCell(row, col);
  }

  private filterCuts = new WeakMap<SheetFilter, { runs: Run[]; shown: number; total: number }>();
  /** Works out the rows the sheet's filters hide. `cols`: the columns of the filter that changed. */
  private cut(cols?: Map<number, Column>) {
    const runs: Run[] = [];
    let shown = 0;
    let total = 0;
    for (const f of this.filters()) {
      if (!f.rules.size) continue;
      if (cols && [...f.rules.keys()].every((c) => cols.has(c)) && f.rules.size === cols.size) {
        const base = this.inPlay(f);
        const pass = base.slice();
        for (const [c, r] of f.rules) applyRule(r, cols.get(c)!, base, pass);
        // Rows the file hides stay its own: only what the filter hides is ours.
        const ours = pass.map((p, i) => (p || !base[i] ? 1 : 0));
        const sum = (a: Uint8Array) => a.reduce((n, x) => n + x, 0);
        this.filterCuts.set(f, { runs: runsOut(ours, f.range.firstRow + 1), shown: sum(pass), total: sum(base) });
      }
      const c = this.filterCuts.get(f);
      if (!c) continue;
      runs.push(...c.runs);
      shown += c.shown;
      total += c.total;
    }
    if (total) this.cuts.set(this.sheet, { runs, shown, total });
    else this.cuts.delete(this.sheet);
  }

  /** Every row shows again; the buttons stay. */
  clearFilters() {
    if (this.file) return void this.file.act({ do: "showAll", sheet: this.names[this.sheet] });
    for (const f of this.filters()) f.rules = new Map();
    this.cut();
    this.relayout();
  }

  /** ⇧⌘L: filter buttons on the table around the selected cell (or the selected header row), or off.
   *  Answers what's wrong when there's no table. */
  async toggleFilter(): Promise<string | null> {
    const list = this.filters();
    const sel = this.grid?.getSelection().bounds;
    const at = { row: sel?.firstRow ?? 0, col: sel?.firstCol ?? 0 };
    const inside = (r: Bounds) =>
      at.row >= r.firstRow && at.row <= r.lastRow && at.col >= r.firstCol && at.col <= r.lastCol;
    const table = this.layout?.tables?.find((t) => t.headerRows && inside(t.range));
    // One filter besides the tables', as in Excel: turning it off works from any cell.
    const on = table ? list.find((f) => f.table === table.name) : list.find((f) => !f.table);
    if (on && this.file) {
      await this.file.act({ do: "filter", sheet: this.names[this.sheet], table: on.table });
      return null;
    }
    if (on) {
      this.filterSets.set(
        this.sheet,
        list.filter((f) => f !== on),
      );
      this.cut();
      this.relayout();
      return null;
    }
    const geo = this.geo;
    if (!this.layout || !geo) return null;
    this.whenRead();
    const sheet = this.sheet;
    let range: Bounds | null;
    if (table) range = { ...table.range, lastRow: table.range.lastRow - table.totalsRows };
    else if (geo.lastRow < 0) range = null;
    else if (sel && sel.lastCol > sel.firstCol) {
      // A header row picked by hand: its columns, down to the first blank row.
      const r = this.clip(sel);
      range = r && { ...r, lastRow: await endOf(this.read, r, Math.max(r.firstRow, r.lastRow), geo.lastRow) };
    } else range = await tableAround(this.read, at, geo.lastRow, geo.lastCol);
    if (this.gone || sheet !== this.sheet) return null;
    if (!range || range.lastRow <= range.firstRow) return "Select a cell of the table to filter first";
    if (this.file) {
      await this.file.act({ do: "filter", sheet: this.names[sheet], table: table?.name, area: range });
      return null;
    }
    this.filterSets.set(sheet, [...list, { table: table?.name, range, rules: new Map() }]);
    this.relayout();
    return null;
  }

  /** The freeze shown: the one chosen here, else the file's. */
  frozenNow(): FrozenSplit | null {
    const f = this.freezes.get(this.sheet) ?? this.layout?.frozen;
    return f && (f.rows || f.cols) ? { rows: f.rows, cols: f.cols } : null;
  }

  /** Freezes above and left of the selected cell, the top row, the first column, or nothing.
   *  Answers why it shows no effect, when it doesn't. */
  freeze(a: FreezeAction): string | null {
    const b = this.grid?.getSelection().bounds;
    const split = freezeSplitOf(a, { row: b?.firstRow ?? 0, col: b?.firstCol ?? 0 });
    if (a === "at" && !split.rows && !split.cols) return "Select the cell below and right of what should stay in view";
    if (this.file) {
      void this.file.apply([{ op: "set_freeze", sheet: this.names[this.sheet], rows: split.rows, cols: split.cols }]);
      return null;
    }
    this.freezes.set(this.sheet, split);
    this.relayout();
    const w = this.where();
    return w && (w.geo.looseRows || w.geo.looseCols)
      ? "That's too much to keep in view: it stays frozen once the window is bigger or zoomed out"
      : null;
  }

  /* ---------- keys, selection ---------- */

  /** ↑ ↓ PgUp PgDn Home End scroll the pages, unless the viewer already took the key (it does
   *  PgUp PgDn Home End while focused). A sheet keeps every key: arrows move its selected cell. */
  scrollKey(ev: Pick<KeyboardEvent, "key"> & Partial<KeyboardEvent>) {
    const key = ev.key;
    if (ev.defaultPrevented) return true;
    const el = this.pages?.element;
    if (!el) {
      if (!this.grid || !NAV.has(key)) return false;
      // A focused grid already moved its cell. After a click on the toolbar the arrows are still the
      // sheet's: give it the focus back and the key with it.
      if (this.root.contains(document.activeElement)) return true;
      this.focus();
      const at = document.activeElement;
      if (at && this.root.contains(at))
        at.dispatchEvent(
          new KeyboardEvent("keydown", { key, code: ev.code, shiftKey: ev.shiftKey, bubbles: true, cancelable: true }),
        );
      return true;
    }
    const h = el.clientHeight;
    const by: Record<string, number> = { ArrowDown: 60, ArrowUp: -60, PageDown: h * 0.9, PageUp: -h * 0.9 };
    // Sideways when zoomed wider than the window.
    if (key === "ArrowLeft" || key === "ArrowRight")
      return (el.scrollBy({ left: key === "ArrowLeft" ? -60 : 60 }), true);
    if (key === "Home") el.scrollTop = 0;
    else if (key === "End") el.scrollTop = el.scrollHeight;
    else if (key in by) el.scrollBy({ top: by[key] });
    else return false;
    return true;
  }

  /** The selected text (pages), or the selected cells as tab-separated text (a sheet). */
  selection() {
    return (this.pages ?? this.grid)?.getSelectionText() ?? "";
  }
  /** Copies the selection; false when there's none. */
  copy() {
    if (this.pdf?.copyAll()) return true;
    const t = this.selection();
    if (t) void navigator.clipboard.writeText(t).then(() => toast("Copied"));
    return !!t;
  }
  selectAll() {
    (this.pages ?? this.grid)?.selectAll();
  }
  /** Where the keys go while a sheet is edited (officecells.ts). */
  keys: HTMLElement | null = null;
  focus() {
    (this.keys ?? this.root.querySelector<HTMLElement>(".ov-sheet canvas, .ov-sheet") ?? this.root).focus({
      preventScroll: true,
    });
  }

  destroy() {
    this.gone = true;
    this.sized?.disconnect();
    this.pages?.destroy();
    this.grid?.destroy();
    this.root.remove();
  }
}

/** `A1` of a cell, re-exported for the chrome. */
export const a1 = (row: number, col: number) => cellA1(row, col);
export type { TileCell };
