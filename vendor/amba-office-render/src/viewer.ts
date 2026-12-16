/**
 * `PageViewer`: a virtual-scrolling page viewer for AMBD display lists. The host fetches each
 * page's bytes through its own IPC (`fetchPage`); the viewer decodes, lays out and paints them.
 *
 * - One scroll element with a spacer the height of all pages; only the pages in view plus
 *   `overscan` above and below have an element and a canvas. Canvases leaving the window are
 *   emptied with `releaseCanvas` and reused.
 * - A page drawn at its estimate (`sizes[i]` or `defaultSize`) is re-laid out when its list
 *   arrives with another size; the point at the top of the viewport stays put.
 * - With `pageCount: null` the count grows one page past the last page that arrived, until
 *   `fetchPage` returns null; a null always truncates the document there. `countchange`
 *   (`{ count, exact }`) fires after the count grows, shrinks or becomes exact, and on `reset`;
 *   `pageCount()` already returns the new count when it fires.
 * - At most 3 fetches run at once, nearest to the viewport first; each has its own
 *   `AbortController`, aborted when its page leaves the window, on `reset` and on `destroy`.
 * - Decoded lists stay in an LRU of 12 (more while more pages are in the window); an evicted
 *   list's images are closed (`releaseDisplayListImages`).
 * - Nothing runs while idle: work happens in at most one animation frame per scroll, resize,
 *   arrival or zoom. No innerHTML, no style tags (element style properties only), no data or
 *   blob URLs, no eval: a strict CSP is enough.
 * - Selection, copy and find: `textLayer.ts`; highlights go to an overlay above each canvas.
 */
import { decodeDisplayList, type DisplayList } from "./ambd.js";
import { cancelFrame, ERROR_TEXT, errorPlaceholder, reducedMotion, requestFrame } from "./dom.js";
import type { FindOptions, FindResult } from "./find.js";
import { PageLayout, type PageSize } from "./layout.js";
import { loadDisplayListImages, paintDisplayList, releaseDisplayListImages } from "./paint.js";
import { releaseCanvas } from "./releaseCanvas.js";
import { createOverlay } from "./selection.js";
import { TextLayer } from "./textLayer.js";
import { CACHE_SIZE, MAX_CANVAS_PIXELS, MAX_IN_FLIGHT, MAX_ZOOM, MIN_ZOOM, type CountChangeDetail, type PageChangeDetail, type PageErrorDetail, type PageViewerOptions, type Zoom, type ZoomChangeDetail } from "./viewerTypes.js";

export * from "./viewerTypes.js";
export { ERROR_TEXT };

interface Slot {
  index: number;
  el: HTMLDivElement;
  canvas: HTMLCanvasElement;
  /** Zoom and DPR of the last paint; "" when not painted. */
  painted: string;
  error: HTMLDivElement | null;
  overlay: HTMLDivElement;
}

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export class PageViewer extends EventTarget {
  /** The scroll element the viewer adds to the container. */
  readonly element: HTMLDivElement;
  private readonly spacer: HTMLDivElement;
  private readonly opts: PageViewerOptions;
  private readonly overscan: number;
  private readonly gap: number;
  private layout: PageLayout;
  private mode: Zoom;
  private countKnown: boolean;
  private readonly slots = new Map<number, Slot>();
  private readonly cache = new Map<number, DisplayList>();
  private readonly inflight = new Map<number, AbortController>();
  private readonly failed = new Set<number>();
  private readonly pool: HTMLCanvasElement[] = [];
  private win: [number, number] = [0, -1];
  private current = -1;
  private gen = 0;
  private frame: number | null = null;
  private destroyed = false;
  private dpr = 1;
  private dprQuery: MediaQueryList | null = null;
  private readonly resize: ResizeObserver | null = null;
  private readonly text: TextLayer;

  constructor(
    private readonly container: HTMLElement,
    opts: PageViewerOptions,
  ) {
    super();
    this.opts = opts;
    this.overscan = Math.max(0, Math.floor(opts.overscan ?? 2));
    this.gap = Math.max(0, opts.gap ?? 16);
    this.mode = opts.zoom ?? "fit-width";
    this.countKnown = opts.pageCount !== null;
    this.layout = new PageLayout(opts.pageCount ?? 1, opts.defaultSize, opts.sizes, this.gap);

    const el = document.createElement("div");
    el.className = "amba-page-viewer";
    Object.assign(el.style, { position: "relative", overflow: "auto", width: "100%", height: "100%" });
    const spacer = document.createElement("div");
    spacer.className = "amba-page-viewer-spacer";
    Object.assign(spacer.style, { position: "relative", minWidth: "100%" });
    el.appendChild(spacer);
    container.appendChild(el);
    this.element = el;
    this.spacer = spacer;
    if (!container.hasAttribute("tabindex")) container.tabIndex = 0;

    el.addEventListener("scroll", this.onScroll, { passive: true });
    container.addEventListener("keydown", this.onKey);
    if (typeof ResizeObserver !== "undefined") {
      this.resize = new ResizeObserver(this.onResize);
      this.resize.observe(el);
    }
    this.watchDpr();
    this.text = new TextLayer({
      element: el, container, opts, gap: this.gap,
      layout: () => this.layout, countKnown: () => this.countKnown, currentPage: () => this.currentPage(),
      list: (i) => this.cache.get(i), schedule: () => this.schedule(), emit: (type, detail) => this.emit(type, detail),
    });
    this.layout.setZoom(this.resolveZoom(this.mode));
    this.relayout();
    this.schedule();
  }

  // ─── Public API ───

  /** Sets the zoom (CSS px per point) or fits the widest page to the width. */
  setZoom(zoom: Zoom): void {
    if (this.destroyed) return;
    this.mode = typeof zoom === "number" ? clampZoom(zoom) : zoom;
    this.keepAnchor(() => this.layout.setZoom(this.resolveZoom(this.mode)));
    this.emit<ZoomChangeDetail>("zoomchange", { zoom: this.layout.zoom, mode: this.mode });
    this.schedule();
  }

  /** CSS px per point in use. */
  zoom(): number {
    return this.layout.zoom;
  }

  /** Pages laid out now (grows while the count is unknown). */
  pageCount(): number {
    return this.layout.count;
  }

  /** Scrolls page `index` to the top of the viewport (instantly). */
  scrollToPage(index: number): void {
    if (this.destroyed || this.layout.count === 0) return;
    const i = Math.max(0, Math.min(this.layout.count - 1, Math.floor(index)));
    this.element.scrollTop = Math.max(0, this.layout.top(i) - this.gap);
    this.schedule();
  }

  /** The page at the middle of the viewport (the last page when scrolled to the end); -1 when empty. */
  currentPage(): number {
    const n = this.layout.count;
    if (n === 0) return -1;
    const { scrollTop, clientHeight } = this.element;
    if (scrollTop > 0 && scrollTop + clientHeight >= this.layout.total() - 1) return n - 1;
    return this.layout.pageAt(scrollTop + clientHeight / 2);
  }

  /** The selected text (pages joined with "\n"; pages whose text is not loaded are left out). */
  getSelectionText(): string {
    return this.text.selection?.text() ?? "";
  }

  /** Selects every page (when `selectable`). */
  selectAll(): void {
    this.text.selection?.selectAll();
  }
  clearSelection(): void {
    this.text.selection?.clear();
  }

  /**
   * Searches every page; highlights arrive page by page (`findprogress`) and the first match
   * is revealed. Resolves when the search ends; a replaced or cleared search resolves empty.
   */
  find(query: string, opts: FindOptions = {}): Promise<FindResult> {
    return this.destroyed ? Promise.resolve({ total: 0, current: -1 }) : this.text.finder.find(query, opts);
  }

  /** Moves to the next match (wrapping) and reveals it. */
  findNext(): FindResult {
    return this.text.finder.step(1);
  }
  findPrev(): FindResult {
    return this.text.finder.step(-1);
  }
  clearFind(): void {
    this.text.finder.clear();
  }

  /** Shows another page sequence (another sheet): drops every page, fetch and cached list. */
  reset(next: { pageCount: number | null; defaultSize: PageSize; sizes?: readonly (PageSize | null | undefined)[] }): void {
    if (this.destroyed) return;
    this.clear();
    this.text.reset();
    this.countKnown = next.pageCount !== null;
    this.layout = new PageLayout(next.pageCount ?? 1, next.defaultSize, next.sizes, this.gap, this.layout.zoom);
    this.layout.setZoom(this.resolveZoom(this.mode));
    this.current = -1;
    this.relayout();
    this.element.scrollTop = 0;
    this.emitCount();
    this.schedule();
  }

  /** Aborts every fetch, frees canvases and images, and removes the viewer's elements. */
  destroy(): void {
    if (this.destroyed) return;
    this.clear();
    this.destroyed = true;
    this.text.destroy();
    for (const c of this.pool.splice(0)) releaseCanvas(c);
    if (this.frame !== null) cancelFrame(this.frame);
    this.frame = null;
    this.resize?.disconnect();
    this.dprQuery?.removeEventListener("change", this.onDpr);
    this.element.removeEventListener("scroll", this.onScroll);
    this.container.removeEventListener("keydown", this.onKey);
    this.element.remove();
  }

  // ─── Events in ───

  private readonly onScroll = () => this.schedule();

  private readonly onResize = () => {
    if (this.mode === "fit-width") {
      const z = this.resolveZoom("fit-width");
      if (Math.abs(z - this.layout.zoom) > 1e-3) {
        this.keepAnchor(() => this.layout.setZoom(z));
        this.emit<ZoomChangeDetail>("zoomchange", { zoom: z, mode: this.mode });
      }
    }
    this.schedule();
  };

  private readonly onDpr = () => {
    this.watchDpr();
    for (const s of this.slots.values()) s.painted = "";
    this.schedule();
  };

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target !== this.container && e.target !== this.element) return;
    const el = this.element;
    let top: number;
    switch (e.key) {
      case "PageDown": top = el.scrollTop + el.clientHeight * 0.9; break;
      case "PageUp": top = el.scrollTop - el.clientHeight * 0.9; break;
      case "Home": top = 0; break;
      case "End": top = Math.max(0, this.layout.total() - el.clientHeight); break;
      default: return;
    }
    e.preventDefault();
    top = Math.max(0, top);
    if (!reducedMotion() && typeof el.scrollTo === "function") el.scrollTo({ top, behavior: "smooth" });
    else el.scrollTop = top;
    this.schedule();
  };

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
    const { scrollTop, clientHeight } = this.element;
    const range = this.layout.range(scrollTop, scrollTop + clientHeight);
    const lo = range ? Math.max(0, range[0] - this.overscan) : 0;
    const hi = range ? Math.min(this.layout.count - 1, range[1] + this.overscan) : -1;
    this.win = [lo, hi];
    for (const s of [...this.slots.values()]) if (s.index < lo || s.index > hi) this.dropSlot(s);
    for (const [i, ctrl] of [...this.inflight]) {
      if (i < lo || i > hi) {
        ctrl.abort();
        this.inflight.delete(i);
      }
    }
    for (let i = lo; i <= hi; i++) {
      const slot = this.slots.get(i) ?? this.addSlot(i);
      const list = this.cacheGet(i);
      if (list) this.paint(slot, list);
    }
    if (this.text.takeDirty()) for (const s of this.slots.values()) this.text.paint(s.index, s.overlay);
    this.pump(range);
    const cur = this.currentPage();
    if (cur !== this.current) {
      this.current = cur;
      if (cur >= 0) this.emit<PageChangeDetail>("pagechange", { index: cur });
    }
  }

  // ─── Fetching ───

  private pump(visible: [number, number] | null): void {
    if (!visible || this.inflight.size >= MAX_IN_FLIGHT) return;
    const [lo, hi] = this.win;
    const dist = (i: number) => (i < visible[0] ? visible[0] - i : i > visible[1] ? i - visible[1] : 0);
    const want: number[] = [];
    for (let i = lo; i <= hi; i++) if (!this.cache.has(i) && !this.inflight.has(i) && !this.failed.has(i)) want.push(i);
    want.sort((a, b) => dist(a) - dist(b) || a - b);
    for (const i of want.slice(0, MAX_IN_FLIGHT - this.inflight.size)) void this.fetch(i);
  }

  private async fetch(i: number): Promise<void> {
    const ctrl = new AbortController();
    const gen = this.gen;
    this.inflight.set(i, ctrl);
    const stale = () => gen !== this.gen || ctrl.signal.aborted || this.destroyed;
    try {
      const bytes = await this.opts.fetchPage(i, ctrl.signal);
      if (stale()) return;
      if (bytes === null) {
        this.truncate(i);
        return;
      }
      const list = decodeDisplayList(bytes);
      await loadDisplayListImages(list, this.opts.decodeImage);
      if (stale()) {
        releaseDisplayListImages([list]);
        return;
      }
      this.accept(i, list);
    } catch (e) {
      if (!stale()) this.fail(i, e);
    } finally {
      if (this.inflight.get(i) === ctrl) this.inflight.delete(i);
      this.schedule();
    }
  }

  private accept(i: number, list: DisplayList): void {
    this.cache.set(i, list);
    this.text.accept(i, list);
    this.evict();
    const grow = !this.countKnown && i + 2 > this.layout.count;
    this.keepAnchor(() => {
      const resized = this.layout.setSize(i, { width: list.width, height: list.height });
      if (grow) this.layout.setCount(i + 2);
      if (resized && this.mode === "fit-width") this.layout.setZoom(this.resolveZoom("fit-width"));
    });
    if (grow) this.emitCount();
    const slot = this.slots.get(i);
    if (slot) {
      this.paint(slot, list);
      this.text.paint(i, slot.overlay);
    }
  }

  private truncate(i: number): void {
    const wasExact = this.countKnown;
    this.countKnown = true;
    if (i >= this.layout.count) {
      if (!wasExact) this.emitCount();
      return;
    }
    this.keepAnchor(() => this.layout.setCount(i));
    for (const s of [...this.slots.values()]) if (s.index >= i) this.dropSlot(s);
    for (const [k, ctrl] of [...this.inflight]) {
      if (k >= i) {
        ctrl.abort();
        this.inflight.delete(k);
      }
    }
    this.emitCount();
  }

  /** `countchange` with the count `pageCount()` returns now. */
  private emitCount(): void {
    this.emit<CountChangeDetail>("countchange", { count: this.layout.count, exact: this.countKnown });
  }

  private fail(i: number, error: unknown): void {
    this.failed.add(i);
    const slot = this.slots.get(i);
    if (slot) this.showError(slot);
    this.opts.onPageError?.(i, error);
    this.emit<PageErrorDetail>("error", { index: i, error });
  }

  // ─── Cache ───

  private cacheGet(i: number): DisplayList | undefined {
    const list = this.cache.get(i);
    if (list) {
      this.cache.delete(i);
      this.cache.set(i, list);
    }
    return list;
  }

  /** Drops the least recently used lists outside the window past the cap, closing their images. */
  private evict(): void {
    const [lo, hi] = this.win;
    const cap = Math.max(CACHE_SIZE, hi - lo + 1);
    for (const [i, list] of this.cache) {
      if (this.cache.size <= cap) break;
      if (i >= lo && i <= hi) continue;
      this.cache.delete(i);
      releaseDisplayListImages([list]);
    }
  }

  // ─── Layout and paint ───

  private resolveZoom(mode: Zoom): number {
    if (typeof mode === "number") return clampZoom(mode);
    const avail = this.element.clientWidth - 2 * this.gap;
    const w = this.layout.maxWidth();
    return avail > 0 && w > 0 ? clampZoom(avail / w) : this.layout.zoom;
  }

  /** Runs a layout change, then scrolls so the document point at the viewport top stays there. */
  private keepAnchor(change: () => void): void {
    const anchor = this.layout.anchor(this.element.scrollTop);
    change();
    this.relayout();
    const top = this.layout.scrollFor(anchor);
    if (Math.abs(top - this.element.scrollTop) > 0.5) this.element.scrollTop = top;
  }

  private relayout(): void {
    this.spacer.style.height = `${this.layout.total()}px`;
    this.spacer.style.width = `${this.layout.totalWidth()}px`;
    for (const s of this.slots.values()) this.place(s);
  }

  private place(s: Slot): void {
    const w = this.layout.width(s.index);
    const h = this.layout.height(s.index);
    Object.assign(s.el.style, { top: `${this.layout.top(s.index)}px`, width: `${w}px`, height: `${h}px`, marginLeft: `${-w / 2}px` });
    s.canvas.style.width = `${w}px`;
    s.canvas.style.height = `${h}px`;
  }

  private addSlot(index: number): Slot {
    const el = document.createElement("div");
    el.className = "amba-page";
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", this.opts.label?.(index) ?? `Page ${index + 1}`);
    el.dataset.page = String(index);
    Object.assign(el.style, { position: "absolute", left: "50%", background: "#fff", overflow: "hidden" });
    const canvas = this.pool.pop() ?? document.createElement("canvas");
    canvas.style.display = "block";
    const overlay = createOverlay();
    el.append(canvas, overlay);
    const slot: Slot = { index, el, canvas, painted: "", error: null, overlay };
    this.text.paint(index, slot.overlay);
    this.place(slot);
    this.spacer.appendChild(el);
    this.slots.set(index, slot);
    if (this.failed.has(index)) this.showError(slot);
    return slot;
  }

  private showError(s: Slot): void {
    if (s.error) return;
    s.error = errorPlaceholder();
    s.el.appendChild(s.error);
  }

  private dropSlot(s: Slot): void {
    releaseCanvas(s.canvas);
    s.canvas.remove();
    if (this.pool.length < 8) this.pool.push(s.canvas);
    s.el.remove();
    this.slots.delete(s.index);
  }

  private paint(s: Slot, list: DisplayList): void {
    const zoom = this.layout.zoom;
    const cssW = list.width * zoom;
    const cssH = list.height * zoom;
    let dpr = this.dpr;
    const px = cssW * cssH * dpr * dpr;
    if (px > MAX_CANVAS_PIXELS) dpr *= Math.sqrt(MAX_CANVAS_PIXELS / px);
    const key = `${zoom}|${dpr}`;
    if (s.painted === key) return;
    s.painted = key;
    const c = s.canvas;
    c.width = Math.max(1, Math.floor(cssW * dpr));
    c.height = Math.max(1, Math.floor(cssH * dpr));
    const ctx = c.getContext("2d");
    if (!ctx) return;
    try {
      paintDisplayList(ctx, list, { scale: zoom, dpr });
    } catch (e) {
      this.fail(s.index, e);
    }
  }

  private watchDpr(): void {
    this.dprQuery?.removeEventListener("change", this.onDpr);
    this.dpr = (typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1) || 1;
    this.dprQuery = typeof matchMedia === "function" ? matchMedia(`(resolution: ${this.dpr}dppx)`) : null;
    this.dprQuery?.addEventListener("change", this.onDpr);
  }

  /** Aborts fetches and drops pages and lists (reset, destroy). */
  private clear(): void {
    this.gen++;
    for (const ctrl of this.inflight.values()) ctrl.abort();
    this.inflight.clear();
    this.failed.clear();
    for (const s of [...this.slots.values()]) this.dropSlot(s);
    releaseDisplayListImages(this.cache.values());
    this.cache.clear();
  }

  private emit<T>(type: string, detail: T): void {
    this.dispatchEvent(new CustomEvent<T>(type, { detail }));
  }
}
