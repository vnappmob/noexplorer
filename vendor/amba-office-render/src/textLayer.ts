/**
 * The text side of {@link PageViewer}: page text models (an LRU of {@link TEXT_CACHE_SIZE}),
 * selection (`selection.ts`), find (`find.ts`) and the highlight overlay of each page. The
 * viewer owns pages, fetching and painting; this owns everything built on the pages' text.
 */
import type { DisplayList } from "./ambd.js";
import { reducedMotion } from "./dom.js";
import { FindController, loadPageText, type CellRange, type FindProgressDetail } from "./find.js";
import type { PageLayout } from "./layout.js";
import { CURRENT_MATCH_COLOR, MATCH_COLOR, paintOverlay, SELECTION_COLOR, SelectionController, type Highlight, type SelectionChangeDetail } from "./selection.js";
import { buildPageText, TextCache, type PageText } from "./text.js";
import { TEXT_CACHE_SIZE, type PageViewerOptions } from "./viewerTypes.js";

/** What the text layer needs from the viewer. */
export interface TextLayerHost {
  readonly element: HTMLDivElement;
  readonly container: HTMLElement;
  readonly opts: PageViewerOptions;
  readonly gap: number;
  layout(): PageLayout;
  countKnown(): boolean;
  currentPage(): number;
  /** A decoded list the viewer holds, if any. */
  list(index: number): DisplayList | undefined;
  /** Repaint highlights in the next frame. */
  schedule(): void;
  emit<T>(type: string, detail: T): void;
}

export class TextLayer {
  readonly selection: SelectionController | null = null;
  readonly finder: FindController;
  private readonly texts = new TextCache(TEXT_CACHE_SIZE);
  private dirty = false;

  constructor(private readonly host: TextLayerHost) {
    if (host.opts.selectable !== false) {
      this.selection = new SelectionController({
        element: host.element,
        container: host.container,
        pagePoint: (x, y) => this.pagePoint(x, y),
        pageText: (i) => this.pageText(i),
        pageCount: () => host.layout().count,
        changed: () => {
          this.changed();
          host.emit<SelectionChangeDetail>("selectionchange", { empty: this.selection?.isEmpty() ?? true });
        },
      });
    }
    this.finder = new FindController({
      pageCount: () => (host.countKnown() ? host.layout().count : null),
      laidOut: () => host.layout().count,
      startPage: () => host.currentPage(),
      loadText: (i, signal) =>
        loadPageText({ ...host.opts, known: (k) => this.pageText(k), store: (k, t) => this.texts.set(k, t) }, i, signal),
      changed: () => this.changed(),
      progress: (d) => host.emit<FindProgressDetail>("findprogress", d),
      reveal: (i, r) => this.reveal(i, r),
    });
  }

  /** A page's list arrived. */
  accept(i: number, list: DisplayList): void {
    const text = buildPageText(list);
    this.texts.set(i, text);
    this.finder.onPageText(i, text);
  }

  pageText(i: number): PageText | undefined {
    const known = this.texts.get(i);
    if (known) return known;
    const list = this.host.list(i);
    if (!list) return undefined;
    const text = buildPageText(list);
    this.texts.set(i, text);
    return text;
  }

  /** True once, after selection or find changed: the viewer repaints every overlay. */
  takeDirty(): boolean {
    const d = this.dirty;
    this.dirty = false;
    return d;
  }

  /** Paints a page's selection and find highlights on its overlay. */
  paint(index: number, overlay: HTMLDivElement): void {
    const marks: Highlight[] = [];
    const sel = this.selection?.range(index);
    if (sel) marks.push({ range: sel, className: "amba-selection", color: SELECTION_COLOR });
    const found = this.finder.ranges(index);
    for (const r of found.all) if (r !== found.current) marks.push({ range: r, className: "amba-find-match", color: MATCH_COLOR });
    if (found.current) marks.push({ range: found.current, className: "amba-find-current", color: CURRENT_MATCH_COLOR });
    if (marks.length > 0 || overlay.firstChild) paintOverlay(overlay, this.pageText(index), marks);
  }

  /** Another page sequence: drops selection, find and text models. */
  reset(): void {
    this.selection?.clear();
    this.finder.clear();
    this.texts.clear();
  }

  destroy(): void {
    this.reset();
    this.selection?.detach();
  }

  private changed(): void {
    this.dirty = true;
    this.host.schedule();
  }

  /** The page under a client point (by layout, gaps included) and the point in its page points. */
  private pagePoint(clientX: number, clientY: number): { page: number; x: number; y: number } | null {
    const layout = this.host.layout();
    if (layout.count === 0) return null;
    const el = this.host.element;
    const r = el.getBoundingClientRect();
    const y = clientY - r.top + el.scrollTop;
    const page = layout.pageAt(y);
    // Pages are centred in the spacer, which is at least as wide as the viewport.
    const left = Math.max(layout.totalWidth(), el.clientWidth) / 2 - layout.width(page) / 2;
    return { page, x: (clientX - r.left + el.scrollLeft - left) / layout.zoom, y: (y - layout.top(page)) / layout.zoom };
  }

  /** Scrolls a find match (or its page) into view, instantly under reduced motion. */
  private reveal(i: number, range: CellRange | null): void {
    const layout = this.host.layout();
    if (i >= layout.count) return;
    const el = this.host.element;
    const b = range ? this.pageText(i)?.cells.slice(range[0], range[1]).find((c) => c.box)?.box : undefined;
    const top = layout.top(i) + (b ? b.y0 * layout.zoom : 0);
    const bottom = layout.top(i) + (b ? b.y1 * layout.zoom : 0);
    if (b && top >= el.scrollTop && bottom <= el.scrollTop + el.clientHeight) return;
    const target = Math.max(0, b ? top - el.clientHeight / 3 : top - this.host.gap);
    if (!reducedMotion() && typeof el.scrollTo === "function") el.scrollTo({ top: target, behavior: "smooth" });
    else el.scrollTop = target;
    this.host.schedule();
  }
}
