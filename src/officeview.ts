// Office documents (design O, ADR-078): the viewer the preview (Space) and document windows
// (docwin.ts) show a .docx / .pptx / .xlsx in. office.rs keeps the document open; amba-office-render
// (vendor/, the painter amba's own app uses) draws it on canvases: a document or deck as pages
// from display lists (PageViewer, with select, copy and find), a workbook as a read-only grid of
// cell tiles (GridViewer) with a tab per visible sheet. This module adapts them to the preview's
// bar ("Page 3 of 12", zoom, Fit) and keys, and registers the faces each page or sheet asks for.

import { invoke } from "./ipc";
import {
  GridViewer,
  PageViewer,
  registerFonts,
  SheetTabs,
  splitFramedPage,
  type SheetLayoutJson,
} from "../vendor/amba-office-render/src/index";

export type OpenDoc = {
  id: number;
  kind: "word" | "slides" | "sheet";
  /** Known without layout; null when it isn't. */
  pages: number | null;
  /** Counted, not as the file stored it. */
  exact: boolean;
  /** Pages not in `sizes`, in points. */
  width: number;
  height: number;
  sizes: [number, number][];
  simplified: boolean;
};

/** Opens a document for reading (office.rs `office_open`). `account` "~local" is this computer. */
export const openDoc = (account: string, container: string, key: string) =>
  invoke<OpenDoc>("office_open", { account, container, key });

export const closeDoc = (id: number) => void invoke("office_close", { id }).catch(() => {});

/** What the bar shows: where you are, the zoom, whether it fits, and whether amba simplified it. */
export type ViewState = { pos: string; zoom: number; fit: boolean; simplified: boolean };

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
const STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const next = (now: number, d: number) =>
  (d > 0 ? STEPS.find((s) => s > now + 0.001) : [...STEPS].reverse().find((s) => s < now - 0.001)) ??
  (d > 0 ? STEPS[STEPS.length - 1] : STEPS[0]);

const NAV = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"]);

export type ViewerHooks = {
  onChange?: (s: ViewState) => void;
  /** The document can't be shown (its first page or sheet failed). */
  onError?: (why: string) => void;
};

/** One open document on screen: pages, or a workbook's grid with its sheet tabs. */
export class OfficeView {
  /** The element the viewer lives in. */
  readonly root: HTMLDivElement;
  private pages: PageViewer | null = null;
  private grid: GridViewer | null = null;
  private tabs: SheetTabs | null = null;
  private sheet = 0;
  private names: string[] = [];
  private simplified: boolean;
  private fitting = true;
  /** The page count is final (countchange). */
  private ended = false;
  /** Bumped per sheet shown: a whole-sheet read for one we left is dropped. */
  private turn = 0;
  /** The other sheets were asked to be read in the background (`prefetch`). */
  private prefetched = false;
  private gone = false;
  private last = "";

  constructor(
    host: HTMLElement,
    private doc: OpenDoc,
    private hooks: ViewerHooks = {},
  ) {
    this.simplified = doc.simplified;
    this.root = document.createElement("div");
    this.root.className = `ov ${doc.kind === "sheet" ? "ov-grid" : "ov-pages"}`;
    host.append(this.root);
    if (doc.kind === "sheet") void this.openSheet(0);
    else this.openPages();
  }

  private openPages() {
    const d = this.doc;
    const v = new PageViewer(this.root, {
      // A count as the file stored it may be wrong both ways: grow as pages answer instead.
      pageCount: d.exact ? d.pages : null,
      defaultSize: { width: d.width, height: d.height },
      sizes: d.sizes.map(([width, height]) => ({ width, height })),
      zoom: "fit-width",
      label: (i) => `${d.kind === "slides" ? "Slide" : "Page"} ${i + 1}`,
      fetchPage: async (i, signal) => {
        const b = await invoke<ArrayBuffer>("office_page", { id: d.id, index: i });
        if (signal.aborted) throw aborted();
        if (!b.byteLength) return null; // No such page: the viewer cuts the count.
        // A JSON header (size, simplified, the faces it's drawn with), then the display list.
        const { meta, ambd } = splitFramedPage<{ simplified: boolean; fonts: FontRef[] }>(b);
        await ensureFonts(d.id, meta.fonts);
        if (signal.aborted) throw aborted();
        if (meta.simplified) this.simplified = true;
        queueMicrotask(() => this.report());
        return ambd;
      },
      fetchText: (i) => invoke<string | null>("office_text", { id: d.id, index: i }),
      onPageError: (i, e) => {
        if (i === 0 && !this.gone) this.hooks.onError?.(String(e));
      },
    });
    v.addEventListener("pagechange", () => this.report());
    v.addEventListener("countchange", (e) => {
      this.ended = (e as CustomEvent<{ exact: boolean }>).detail.exact;
      this.report();
    });
    v.addEventListener("zoomchange", () => this.report());
    this.pages = v;
    // Not during the constructor: the caller's hooks may refer to the view being built.
    queueMicrotask(() => this.report());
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
    const layout = JSON.parse(s.layout) as SheetLayoutJson & { sheetNames?: string[] };
    await ensureFonts(d.id, s.fonts);
    if (this.gone) return;
    this.sheet = i;
    this.names = layout.sheetNames ?? [];
    const turn = ++this.turn;
    if (this.grid) {
      this.grid.reset(layout);
      this.grid.refresh();
      this.whole(i, turn, layout);
      return this.report();
    }
    const area = document.createElement("div");
    area.className = "ov-sheet";
    this.root.append(area);
    const g = new GridViewer(area, {
      layout,
      label: this.names[i],
      fetchTile: (rows, cols, signal) => {
        if (signal.aborted) return Promise.reject(aborted());
        return invoke<ArrayBuffer>("office_tile", { id: d.id, sheet: this.sheet, rows, cols });
      },
      findCells: (query, o) =>
        invoke<[number, number][]>("office_find", {
          id: d.id,
          sheet: this.sheet,
          query,
          caseSensitive: !!o.caseSensitive,
          wholeCell: !!o.wholeCell,
        }),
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
    this.grid = g;
    if (this.names.length > 1) {
      const bar = document.createElement("div");
      bar.className = "ov-tabs";
      this.root.append(bar);
      this.tabs = new SheetTabs(bar, { names: this.names, onChange: (n) => void this.openSheet(n) });
    }
    this.whole(i, turn, layout);
    this.report();
  }

  /** The first screen came from the sheet's head: read the rest behind it, then take the exact
   * layout (merges, conditional formats and the real extent come with it). */
  private whole(i: number, turn: number, layout: SheetLayoutJson) {
    if (layout.complete !== false) return this.prefetch();
    invoke<{ layout: string; fonts: FontRef[] }>("office_sheet_full", { id: this.doc.id, sheet: i })
      .then(async (s) => {
        await ensureFonts(this.doc.id, s.fonts);
        if (this.gone || turn !== this.turn || !this.grid) return;
        this.grid.updateLayout(JSON.parse(s.layout) as SheetLayoutJson);
        this.report();
      })
      .catch(() => {}) // The head stays: what's on screen is still right.
      .finally(() => this.prefetch());
  }

  /** Once, after the first sheet is read: the other sheets are read behind it, so switching
   * tabs paints from what's kept instead of reading the file again. */
  private prefetch() {
    if (this.prefetched || this.gone || this.names.length < 2) return;
    this.prefetched = true;
    invoke<number>("office_prefetch", { id: this.doc.id }).catch(() => {}); // A tab then reads on its own.
  }

  private state(): ViewState {
    if (this.grid) {
      const sel = this.grid.getSelection().range;
      const name = this.names[this.sheet] ?? "Sheet";
      const zoom = Math.round(this.grid.zoom() * 100);
      return { pos: sel ? `${name} · ${sel}` : name, zoom, fit: zoom === 100, simplified: false };
    }
    const v = this.pages;
    if (!v) return { pos: "", zoom: 100, fit: true, simplified: this.simplified };
    const d = this.doc;
    const what = d.kind === "slides" ? "Slide" : "Page";
    const count = v.pageCount();
    // While the count still grows, the stored one (if bigger) is the better guess.
    const total = d.exact || this.ended ? `${count}` : `~${Math.max(count, d.pages ?? 0)}`;
    return {
      pos: `${what} ${Math.max(0, v.currentPage()) + 1} of ${total}`,
      zoom: Math.round((v.zoom() / PT) * 100),
      fit: this.fitting,
      simplified: this.simplified,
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

  /** + − one step; 0 fits the width (pages) or goes back to 100 % (a sheet). */
  zoomStep(d: number) {
    if (this.grid) this.grid.setZoom(d === 0 ? 1 : next(this.grid.zoom(), d));
    else if (this.pages) {
      this.fitting = d === 0;
      this.pages.setZoom(d === 0 ? "fit-width" : next(this.pages.zoom() / PT, d) * PT);
    }
    this.report();
  }

  /** ↑ ↓ PgUp PgDn Home End scroll the pages, unless the viewer already took the key (it does
   *  PgUp PgDn Home End while focused). A sheet keeps every key: arrows move its selected cell. */
  scrollKey(key: string, taken: boolean) {
    if (taken) return true;
    const el = this.pages?.element;
    // A focused grid already moved its cell; the keys must not step to the next file too.
    if (!el) return !!this.grid && NAV.has(key) && this.root.contains(document.activeElement);
    const h = el.clientHeight;
    const by: Record<string, number> = { ArrowDown: 60, ArrowUp: -60, PageDown: h * 0.9, PageUp: -h * 0.9 };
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
  selectAll() {
    (this.pages ?? this.grid)?.selectAll();
  }
  focus() {
    (this.root.querySelector<HTMLElement>(".ov-sheet") ?? this.root).focus({ preventScroll: true });
  }

  destroy() {
    this.gone = true;
    this.pages?.destroy();
    this.grid?.destroy();
    this.tabs?.destroy();
    this.root.remove();
  }
}
