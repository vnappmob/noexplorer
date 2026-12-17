/**
 * `GridViewer`: a read-only spreadsheet grid. The host passes the sheet's layout
 * (`sheet_layout_json`) and fetches tiles through its own IPC (`fetchTile`, the crate's
 * `sheet_tile`); the viewer paints them with the AMBA app's grid painter (`paintGrid.ts`).
 *
 * - One scroll element with a spacer the size of the sheet (zoomed): its extent is the used
 *   range plus a margin (`PAD_ROWS`, `PAD_COLS`), capped at Excel's limits. One canvas, sized
 *   to the viewport and scaled by the device pixel ratio, sticks to the viewport; each frame
 *   paints only the visible cells. Frozen rows and columns stay put (a freeze wider than most
 *   of the view scrolls, as in the app: `fitFrozen`).
 * - Tiles of `TILE_ROWS` × `TILE_COLS` (`tiles.ts`): at most 3 fetches at once, aborted when
 *   their block leaves the view, decoded tiles in an LRU shared by the sheets shown.
 * - Sheet switches (`reset` with the layout's `sheetIndex`) keep each sheet's tiles, scroll,
 *   zoom and selection: switching back repaints from the cache at once, with no fetch. A
 *   sheet with no tile kept keeps the old frame up until its first tile arrives (at most
 *   `GRID_SWITCH_HOLD_MS`), so a switch never flashes an empty grid.
 * - Nothing runs while idle: at most one animation frame per scroll, resize, tile arrival,
 *   selection, find or zoom change. No innerHTML, no style tags, no data or blob URLs.
 * - Charts, pictures and shapes (`fetchDrawings`, the crate's `sheet_drawings_json`) paint
 *   above the cells, scroll with them, stay clipped to their frozen pane and follow the zoom;
 *   fetched once per sheet when its layout is complete and kept per sheet (`drawingStore.ts`).
 *   Read-only: no drawing selection or move.
 * - Selection, keys and copy: `gridSelection.ts`; find: `gridFind.ts`.
 */
import { cancelFrame, reducedMotion, requestFrame } from "../dom.js";
import { releaseCanvas } from "../releaseCanvas.js";
import { DrawingStore } from "./drawingStore.js";
import { fitFrozen, SheetGeometry, type Hit, type ViewState } from "./geometry.js";
import { GridFind } from "./gridFind.js";
import { GridSelection, type SelectionSnapshot } from "./gridSelection.js";
import { LIGHT_PALETTE, type Ctx2D, type Palette, type PaintStats } from "./paintCells.js";
import { paintFrame } from "./paintGrid.js";
import { rangeA1, type SheetLayoutJson } from "./sheetLayout.js";
import { MeasureCache } from "./textLayout.js";
import { TileStore } from "./tiles.js";
import {
  GRID_MAX_CANVAS_PIXELS,
  GRID_MAX_ZOOM,
  GRID_MIN_ZOOM,
  GRID_SWITCH_HOLD_MS,
  type GridDrawingErrorDetail,
  type GridFindOptions,
  type GridFindResult,
  type GridSelectionChangeDetail,
  type GridTileErrorDetail,
  type GridViewerOptions,
  type GridZoomChangeDetail,
} from "./viewerTypes.js";

export * from "./viewerTypes.js";

const clampZoom = (z: number) => (Number.isFinite(z) && z > 0 ? Math.min(GRID_MAX_ZOOM, Math.max(GRID_MIN_ZOOM, z)) : 1);
const layoutZoom = (l: SheetLayoutJson) => (l.zoom ? clampZoom(l.zoom / 100) : 1);
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** What `reset` keeps of a sheet while another is shown. */
interface SheetState {
  /** Scroll position in view pixels (zoom 1). */
  left: number;
  top: number;
  zoom: number;
  selection: SelectionSnapshot | null;
  /** The layout the tiles were fetched with was complete. */
  complete: boolean;
}

export class GridViewer extends EventTarget {
  /** The scroll element the viewer adds to the container. */
  readonly element: HTMLDivElement;
  /** The canvas (role `grid`). */
  readonly canvas: HTMLCanvasElement;
  private readonly spacer: HTMLDivElement;
  private readonly opts: GridViewerOptions;
  private readonly headers: boolean;
  private readonly palette: Palette;
  private base: SheetGeometry;
  private geo: SheetGeometry;
  private view: ViewState = { width: 0, height: 0, scrollLeft: 0, scrollTop: 0 };
  private z: number;
  private zoomChosen: boolean;
  private readonly tiles: TileStore;
  private readonly selection: GridSelection;
  private readonly finder: GridFind;
  private readonly drawings: DrawingStore;
  private ctx: Ctx2D | null = null;
  private measure: MeasureCache | null = null;
  private frame: number | null = null;
  private destroyed = false;
  private dpr = 1;
  private dprQuery: MediaQueryList | null = null;
  private readonly resize: ResizeObserver | null = null;
  /** The `sheetIndex` of the layout shown (undefined: none given) and whether it is complete. */
  private sheet: number | undefined;
  private complete: boolean;
  private readonly sheets = new Map<number, SheetState>();
  /** While set, frames keep the old sheet's pixels until a tile of the new one arrives. */
  private holdUntil = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the last frame painted (tests, perf). */
  lastStats: PaintStats | null = null;

  constructor(
    private readonly container: HTMLElement,
    opts: GridViewerOptions,
  ) {
    super();
    this.opts = opts;
    this.headers = opts.headers !== false;
    this.palette = { ...LIGHT_PALETTE, ...opts.palette };
    this.zoomChosen = opts.zoom !== undefined;
    this.z = this.zoomChosen ? clampZoom(opts.zoom!) : layoutZoom(opts.layout);
    this.base = SheetGeometry.fromLayout(opts.layout, this.headers);
    this.geo = this.base;
    this.sheet = opts.layout.sheetIndex;
    this.complete = opts.layout.complete !== false;

    const el = document.createElement("div");
    el.className = "amba-grid-viewer";
    Object.assign(el.style, { position: "relative", overflow: "auto", width: "100%", height: "100%" });
    const spacer = document.createElement("div");
    spacer.className = "amba-grid-viewer-spacer";
    Object.assign(spacer.style, { position: "relative" });
    const canvas = document.createElement("canvas");
    canvas.className = "amba-grid-viewer-canvas";
    Object.assign(canvas.style, { position: "sticky", top: "0", left: "0", display: "block", cursor: "cell" });
    canvas.setAttribute("role", "grid");
    canvas.setAttribute("aria-readonly", "true");
    canvas.setAttribute("aria-label", opts.label ?? "Sheet");
    spacer.appendChild(canvas);
    el.appendChild(spacer);
    container.appendChild(el);
    this.element = el;
    this.spacer = spacer;
    this.canvas = canvas;
    if (!container.hasAttribute("tabindex")) container.tabIndex = 0;

    this.tiles = new TileStore(
      {
        fetchTile: (r, c, s) => this.opts.fetchTile(r, c, s),
        changed: () => this.schedule(),
        error: (rows, cols, error) => this.emit<GridTileErrorDetail>("tileerror", { rows, cols, error }),
      },
      this.base.rows.count,
      this.base.cols.count,
    );
    this.selection = new GridSelection({
      element: canvas,
      container,
      geometry: () => this.geo,
      source: () => this.tiles.source,
      hitAt: (x, y) => this.hitAt(x, y),
      pageRows: () => this.geo.pageRows(this.view),
      reveal: (r, c) => this.reveal(r, c, false),
      changed: () => this.selectionChanged(),
    });
    this.finder = new GridFind({
      findCells: opts.findCells ? (q, o, s) => opts.findCells!(q, o, s) : undefined,
      loadedTiles: () => this.tiles.loaded(),
      activeCell: () => this.selection.marks()?.active ?? null,
      reveal: (r, c) => this.reveal(r, c, true),
      changed: () => this.schedule(),
    });

    this.drawings = new DrawingStore({
      fetch: opts.fetchDrawings ? (s) => opts.fetchDrawings!(s) : undefined,
      changed: () => this.schedule(),
      error: (error, drawing) => this.emit<GridDrawingErrorDetail>("drawingerror", drawing ? { error, drawing } : { error }),
    });
    this.drawings.show(this.sheet, this.complete);

    el.addEventListener("scroll", this.onScroll, { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      this.resize = new ResizeObserver(this.onScroll);
      this.resize.observe(el);
    }
    this.fontSet()?.addEventListener("loadingdone", this.onFonts);
    this.watchDpr();
    this.sizeSpacer();
    this.schedule();
  }

  // ─── Public API ───

  /** Sets the zoom (1 = 100 %, clamped to 10–400 %), keeping the top-left cell in place. */
  setZoom(zoom: number): void {
    if (this.destroyed) return;
    this.zoomChosen = true;
    this.applyZoom(clampZoom(zoom));
  }

  zoom(): number {
    return this.z;
  }

  /** Scrolls the cell (or its merge) into view, instantly. */
  scrollToCell(row: number, col: number): void {
    if (this.destroyed) return;
    this.reveal(row, col, false);
  }

  /**
   * Shows another sheet (or the same one again). Fetches in flight and the find are dropped.
   * With the layout's `sheetIndex`, the sheet shown keeps its tiles (in the shared LRU),
   * scroll position, zoom and selection, and a sheet shown before gets its own back: it
   * repaints from the kept tiles at once, with no fetch (tiles of a layout that was partial
   * then are fetched again when this one is complete, the old ones painted meanwhile). A
   * sheet with no tile kept starts at the top-left with the saved zoom of its layout, and the
   * old frame stays up until its first tile arrives. Without `sheetIndex` every tile and the
   * selection are dropped and the view scrolls to the top.
   */
  reset(layout: SheetLayoutJson): void {
    if (this.destroyed) return;
    const next = layout.sheetIndex;
    if (this.sheet !== undefined) {
      const el = this.element;
      this.sheets.set(this.sheet, { left: el.scrollLeft / this.z, top: el.scrollTop / this.z, zoom: this.z, selection: this.selection.save(), complete: this.complete });
    }
    const saved = next === undefined ? undefined : this.sheets.get(next);
    this.finder.clear();
    this.selection.clear();
    this.base = SheetGeometry.fromLayout(layout, this.headers);
    this.geo = this.base;
    const complete = layout.complete !== false;
    let painted = false;
    if (next === undefined || this.sheet === undefined) {
      this.tiles.clear(this.base.rows.count, this.base.cols.count);
      this.drawings.clear();
    }
    if (next !== undefined) painted = this.tiles.switchTo(next, this.base.rows.count, this.base.cols.count, saved?.complete === false && complete);
    this.sheet = next;
    this.complete = complete;
    this.drawings.show(next, complete);
    if (saved) this.applyZoom(saved.zoom);
    else if (!this.zoomChosen) this.applyZoom(layoutZoom(layout));
    this.sizeSpacer();
    this.element.scrollLeft = saved ? saved.left * this.z : 0;
    this.element.scrollTop = saved ? saved.top * this.z : 0;
    if (saved?.selection) this.selection.restore(saved.selection);
    this.hold(!painted);
    this.schedule();
  }

  /** Keeps the old frame up (`on`) until the new sheet's first tile or the hold time. */
  private hold(on: boolean): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    this.holdUntil = 0;
    if (!on || !this.ctx) return;
    this.holdUntil = now() + GRID_SWITCH_HOLD_MS;
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      this.schedule();
    }, GRID_SWITCH_HOLD_MS);
  }

  /** Whether this frame keeps the old pixels: a hold is on and nothing of the new sheet came. */
  private holding(): boolean {
    if (!this.holdUntil) return false;
    if (this.tiles.wantedLoaded() || this.tiles.inFlight === 0 || now() >= this.holdUntil) {
      this.hold(false);
      return false;
    }
    return true;
  }

  /**
   * Takes a new layout of the same sheet: a partial one that grew (`complete: false`, more
   * rows read) or the exact one after `sheet_complete`. Keeps the scroll position, zoom,
   * selection and find; the geometry and the scroll extent follow the new layout. Tiles the
   * old extent cut short are fetched again. With `refetch` (default: when the new layout is
   * complete, since tiles of a partial read miss merges and conditional formats) every tile is
   * fetched again, the old ones painted until the new ones arrive.
   */
  updateLayout(layout: SheetLayoutJson, opts: { refetch?: boolean } = {}): void {
    if (this.destroyed) return;
    this.base = SheetGeometry.fromLayout(layout, this.headers);
    this.geo = this.base;
    const was = this.complete;
    this.complete = layout.complete !== false;
    this.tiles.resize(this.base.rows.count, this.base.cols.count, opts.refetch ?? this.complete);
    // Drawings come with the first complete layout, and again on an explicit refetch.
    if (this.complete && (!was || opts.refetch === true || !this.drawings.loading)) this.drawings.show(this.sheet, true, opts.refetch === true);
    this.sizeSpacer();
    this.schedule();
  }

  /** The selection's shown text as TSV ("" when nothing is selected). */
  getSelectionText(): string {
    return this.selection.text();
  }

  /** The selection as `A1:C5`, "" when nothing is selected. */
  getSelection(): GridSelectionChangeDetail {
    const r = this.selection.range();
    return { range: r ? rangeA1(r) : "", bounds: r };
  }

  /** Selects a 0-based inclusive range; its first cell becomes active. */
  select(firstRow: number, firstCol: number, lastRow = firstRow, lastCol = firstCol): void {
    this.selection.select({ row: firstRow, col: firstCol }, { row: lastRow, col: lastCol });
  }

  /** Selects the used range. */
  selectAll(): void {
    this.selection.selectAll();
  }

  clearSelection(): void {
    this.selection.clear();
  }

  /**
   * Finds cells whose shown text matches, through `findCells` when the host gave it, else in
   * the tiles already loaded (`loadedOnly`). The first match at or after the active cell is
   * revealed. A replaced or cleared search resolves empty.
   */
  find(query: string, opts: GridFindOptions = {}): Promise<GridFindResult> {
    return this.destroyed ? Promise.resolve({ total: 0, current: -1, loadedOnly: false }) : this.finder.find(query, opts);
  }

  findNext(): GridFindResult {
    return this.finder.step(1);
  }

  findPrev(): GridFindResult {
    return this.finder.step(-1);
  }

  clearFind(): void {
    this.finder.clear();
  }

  /** Drops measured text widths and repaints (after registering fonts late). */
  refresh(): void {
    this.measure?.clear();
    this.schedule();
  }

  /** Aborts every fetch, frees the canvas and removes the viewer's elements. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.hold(false);
    this.finder.clear();
    this.drawings.clear();
    this.selection.detach();
    this.tiles.clear(0, 0);
    if (this.frame !== null) cancelFrame(this.frame);
    this.frame = null;
    this.resize?.disconnect();
    this.dprQuery?.removeEventListener("change", this.onDpr);
    this.fontSet()?.removeEventListener("loadingdone", this.onFonts);
    this.element.removeEventListener("scroll", this.onScroll);
    releaseCanvas(this.canvas);
    this.ctx = null;
    this.element.remove();
  }

  // ─── Events in ───

  private readonly onScroll = () => this.schedule();

  private readonly onFonts = () => this.refresh();

  private readonly onDpr = () => {
    this.watchDpr();
    this.schedule();
  };

  private selectionChanged(): void {
    this.schedule();
    this.emit<GridSelectionChangeDetail>("selectionchange", this.getSelection());
  }

  // ─── Geometry ───

  private hitAt(clientX: number, clientY: number): Hit | null {
    const r = this.canvas.getBoundingClientRect();
    const x = (clientX - r.left) / this.z;
    const y = (clientY - r.top) / this.z;
    if (x < 0 || y < 0 || x > this.view.width || y > this.view.height) return null;
    return this.geo.hit(x, y, this.view);
  }

  private reveal(row: number, col: number, smooth: boolean): void {
    this.readView();
    const geo = fitFrozen(this.base, this.view);
    const to = geo.reveal(Math.max(0, row), Math.max(0, col), this.view);
    const left = to.scrollLeft * this.z;
    const top = to.scrollTop * this.z;
    const el = this.element;
    if (Math.abs(left - el.scrollLeft) < 0.5 && Math.abs(top - el.scrollTop) < 0.5) return;
    if (smooth && !reducedMotion() && typeof el.scrollTo === "function") el.scrollTo({ left, top, behavior: "smooth" });
    else {
      el.scrollLeft = left;
      el.scrollTop = top;
    }
    this.schedule();
  }

  private applyZoom(z: number): void {
    if (z === this.z) return;
    const el = this.element;
    const left = el.scrollLeft / this.z;
    const top = el.scrollTop / this.z;
    this.z = z;
    this.sizeSpacer();
    el.scrollLeft = left * z;
    el.scrollTop = top * z;
    this.measure?.clear();
    this.emit<GridZoomChangeDetail>("zoomchange", { zoom: z });
    this.schedule();
  }

  private sizeSpacer(): void {
    const { clientWidth, clientHeight } = this.element;
    // At least the viewport, so a small sheet does not scroll by the canvas's own size.
    this.spacer.style.width = `${Math.max(this.base.contentWidth * this.z, clientWidth)}px`;
    this.spacer.style.height = `${Math.max(this.base.contentHeight * this.z, clientHeight)}px`;
    this.canvas.setAttribute("aria-rowcount", String(Math.max(0, this.base.lastRow + 1)));
    this.canvas.setAttribute("aria-colcount", String(Math.max(0, this.base.lastCol + 1)));
  }

  private readView(): void {
    const el = this.element;
    const z = this.z;
    this.view = { width: el.clientWidth / z, height: el.clientHeight / z, scrollLeft: el.scrollLeft / z, scrollTop: el.scrollTop / z };
  }

  // ─── Frame ───

  private schedule(): void {
    if (this.destroyed || this.frame !== null) return;
    this.frame = requestFrame(() => {
      this.frame = null;
      this.update();
    });
  }

  private update(): void {
    if (this.destroyed) return;
    this.readView();
    const v = this.view;
    this.sizeSpacer();
    if (!(v.width > 0 && v.height > 0)) return;
    this.geo = fitFrozen(this.base, v);
    const geo = this.geo;
    const cssW = v.width * this.z;
    const cssH = v.height * this.z;
    // Device pixels per view pixel: the screen's ratio times the zoom, lowered past the cap.
    let ratio = this.dpr;
    if (cssW * cssH * ratio * ratio > GRID_MAX_CANVAS_PIXELS) ratio = Math.sqrt(GRID_MAX_CANVAS_PIXELS / (cssW * cssH));
    const w = Math.round(cssW * ratio);
    const h = Math.round(cssH * ratio);
    const c = this.canvas;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
      c.style.width = `${cssW}px`;
      c.style.height = `${cssH}px`;
    }
    const ctx = this.context();
    const regions = geo.regions(v);
    // Tiles of the four panes and of merges whose top-left cell is outside them.
    const rects = regions.map((r) => ({ r0: r.r0, r1: r.r1, c0: r.c0, c1: r.c1 }));
    for (const reg of regions) {
      for (const m of geo.mergesIn(reg.r0, reg.r1, reg.c0, reg.c1)) {
        if (m.firstRow < reg.r0 || m.firstCol < reg.c0) rects.push({ r0: m.firstRow, r1: m.firstRow, c0: m.firstCol, c1: m.firstCol });
      }
    }
    this.tiles.want(rects);
    if (ctx && this.measure && !this.holding()) {
      const dpr = ratio * this.z;
      this.measure.setDpr(dpr);
      const sel = this.selection.marks();
      this.lastStats = paintFrame(ctx, {
        geo,
        view: v,
        dpr,
        source: this.tiles.source,
        measure: this.measure,
        palette: this.palette,
        selection: sel?.range ?? null,
        marks: sel,
        find: this.finder.marks(),
        charts: this.drawings.charts,
      });
    }
  }

  private context(): Ctx2D | null {
    if (!this.ctx) {
      const ctx = this.canvas.getContext("2d");
      if (!ctx) return null;
      this.ctx = ctx;
      this.measure = new MeasureCache(ctx, 50_000, true);
    }
    return this.ctx;
  }

  private watchDpr(): void {
    this.dprQuery?.removeEventListener("change", this.onDpr);
    this.dpr = (typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1) || 1;
    this.dprQuery = typeof matchMedia === "function" ? matchMedia(`(resolution: ${this.dpr}dppx)`) : null;
    this.dprQuery?.addEventListener("change", this.onDpr);
  }

  private fontSet(): (EventTarget & Partial<FontFaceSet>) | null {
    const doc = this.container.ownerDocument;
    const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
    return fonts && typeof fonts.addEventListener === "function" ? fonts : null;
  }

  private emit<T>(type: string, detail: T): void {
    this.dispatchEvent(new CustomEvent<T>(type, { detail }));
  }
}
