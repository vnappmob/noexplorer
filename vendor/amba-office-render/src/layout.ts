/**
 * Vertical page layout of {@link PageViewer}: pages stacked top to bottom with a gap before,
 * between and after them. Sizes are page points; positions are CSS px at the current zoom
 * (CSS px per point); the gap is CSS px and does not scale.
 */

export interface PageSize {
  width: number;
  height: number;
}

/** A point in the document that survives layout changes: a page and an offset into it, points. */
export interface Anchor {
  index: number;
  offset: number;
}

const SAME = 0.01;

export class PageLayout {
  private known: (PageSize | undefined)[];
  private tops: number[] = [];
  private dirty = true;

  constructor(
    private n: number,
    private fallback: PageSize,
    sizes: readonly (PageSize | null | undefined)[] = [],
    readonly gap = 16,
    public zoom = 1,
  ) {
    this.known = sizes.map((s) => (s && s.width > 0 && s.height > 0 ? { width: s.width, height: s.height } : undefined));
  }

  get count(): number {
    return this.n;
  }

  setCount(n: number): void {
    if (n === this.n) return;
    this.n = Math.max(0, n);
    this.dirty = true;
  }

  setZoom(zoom: number): void {
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    this.dirty = true;
  }

  /** The page's size in points: its real size once known, else the estimate. */
  size(i: number): PageSize {
    return this.known[i] ?? this.fallback;
  }

  /** Records a page's real size; true when the layout changed. */
  setSize(i: number, s: PageSize): boolean {
    const old = this.size(i);
    this.known[i] = { width: s.width, height: s.height };
    if (Math.abs(old.width - s.width) < SAME && Math.abs(old.height - s.height) < SAME) return false;
    this.dirty = true;
    return true;
  }

  /** Widest page in points (known sizes and the estimate). */
  maxWidth(): number {
    let w = this.n > 0 ? this.fallback.width : 0;
    for (let i = 0; i < Math.min(this.n, this.known.length); i++) w = Math.max(w, this.known[i]?.width ?? 0);
    return w;
  }

  private build(): number[] {
    if (this.dirty) {
      const tops = new Array<number>(this.n + 1);
      let y = this.gap;
      for (let i = 0; i < this.n; i++) {
        tops[i] = y;
        y += this.size(i).height * this.zoom + this.gap;
      }
      tops[this.n] = y;
      this.tops = tops;
      this.dirty = false;
    }
    return this.tops;
  }

  /** Top of page `i`, CSS px. */
  top(i: number): number {
    return this.build()[i];
  }

  /** Height of page `i`, CSS px. */
  height(i: number): number {
    return this.size(i).height * this.zoom;
  }

  /** Width of page `i`, CSS px. */
  width(i: number): number {
    return this.size(i).width * this.zoom;
  }

  /** Total scroll height, CSS px (the gap after the last page included). */
  total(): number {
    return this.n === 0 ? 0 : this.build()[this.n];
  }

  /** Total scroll width, CSS px. */
  totalWidth(): number {
    return this.maxWidth() * this.zoom + 2 * this.gap;
  }

  /** The page whose band (the page and the gap below it) holds `y`, clamped; -1 when empty. */
  pageAt(y: number): number {
    if (this.n === 0) return -1;
    const tops = this.build();
    let lo = 0;
    let hi = this.n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tops[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** First and last page meeting `[y0, y1)`, or null when empty. */
  range(y0: number, y1: number): [number, number] | null {
    if (this.n === 0) return null;
    return [this.pageAt(y0), Math.max(this.pageAt(y0), this.pageAt(Math.max(y0, y1 - 1)))];
  }

  /** The document point at scroll position `y`. */
  anchor(y: number): Anchor {
    if (this.n === 0) return { index: 0, offset: 0 };
    let index = this.pageAt(y);
    // In the gap below a page: anchor to the next page (a negative offset), whose top it hugs.
    if (index + 1 < this.n && y >= this.top(index) + this.height(index)) index++;
    return { index, offset: (y - this.top(index)) / this.zoom };
  }

  /** The scroll position that puts `a` back at the top of the viewport. */
  scrollFor(a: Anchor): number {
    if (this.n === 0) return 0;
    const i = Math.min(a.index, this.n - 1);
    return Math.max(0, this.top(i) + a.offset * this.zoom);
  }
}
