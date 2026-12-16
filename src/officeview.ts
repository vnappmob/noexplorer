// Office documents' pages (design O, ADR-078): the viewer the preview (Space) and document windows
// (docwin.ts) show a .docx / .pptx / .xlsx in. office.rs keeps the document open and draws a page
// when asked; this side lays out page boxes at the right size up front, asks for the pages near
// the screen (three at a time, dropping answers for pages scrolled away), zooms, and reports
// "Page n of N".
//
// Stand-in until amba-office-render lands (19/12): amba's PageViewer draws display lists on <canvas>
// and takes the same options (`fetchPage`, page count, default size, zoom). Here the pages arrive as
// JPEGs drawn by amba's render_page, decoded straight into a canvas (no URLs). Swapping keeps
// `openDoc` / `fetchFor` and the class's surface.

import { invoke } from "./ipc";

export type OpenDoc = {
  id: number;
  kind: "word" | "slides" | "sheet";
  /** Known without layout; null when it isn't (a workbook's printed pages). */
  pages: number | null;
  /** Counted, not as the file stored it. */
  exact: boolean;
  /** First page, in points. */
  width: number;
  height: number;
  simplified: boolean;
};

/** Opens a document for reading (office.rs `office_open`). `account` "~local" is this computer. */
export const openDoc = (account: string, container: string, key: string) =>
  invoke<OpenDoc>("office_open", { account, container, key });

export const closeDoc = (id: number) => void invoke("office_close", { id }).catch(() => {});

/** Page fetcher for an open document: the page's bytes, null when there's no such page. */
export const fetchFor =
  (id: number) =>
  async (i: number, px: number, signal: AbortSignal): Promise<ArrayBuffer | null> => {
    const b = await invoke<ArrayBuffer>("office_page", { id, index: i, px });
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    return b.byteLength ? b : null;
  };

export type ViewState = { page: number; count: number; exact: boolean; zoom: number; fit: boolean };

export type ViewerOptions = {
  fetchPage: (i: number, px: number, signal: AbortSignal) => Promise<ArrayBuffer | null>;
  /** Pages to lay out at first (a guess when not `exact`). */
  pageCount: number;
  exact: boolean;
  /** Page size in points. */
  defaultSize: { w: number; h: number };
  zoom?: number | "fit";
  onChange?: (s: ViewState) => void;
  /** A page that couldn't be drawn (the first one failing means the document can't be shown). */
  onError?: (why: string, page: number) => void;
};

/** CSS pixels per point at 100 %. */
const PT = 96 / 72;
const STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
/** Page sizes asked of the backend: a few steps, so zooming a little doesn't redraw every page. */
const PX = [600, 900, 1200, 1600, 2000, 2400];
const IN_FLIGHT = 3;
const GAP = 16;

type Page = {
  el: HTMLDivElement;
  /** Aspect (height / width) once known from the page itself. */
  aspect: number;
  /** Pixels of the drawn page's long side (0: not drawn). */
  drawn: number;
  ctl?: AbortController;
  failed?: boolean;
};

export class PageViewer {
  readonly root: HTMLDivElement;
  private col: HTMLDivElement;
  private pages: Page[] = [];
  private seen = new Set<number>();
  private exact: boolean;
  private zoom: number | "fit";
  private last = "";
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private gone = false;
  /** Reports wait until the constructor has returned (the caller's handler may name the viewer). */
  private ready = false;

  constructor(
    container: HTMLElement,
    private o: ViewerOptions,
  ) {
    this.exact = o.exact;
    this.zoom = o.zoom ?? "fit";
    this.root = document.createElement("div");
    this.root.className = "ov";
    this.root.tabIndex = -1;
    this.col = document.createElement("div");
    this.col.className = "ov-col";
    this.root.append(this.col);
    container.append(this.root);
    this.io = new IntersectionObserver((list) => this.onSeen(list), { root: this.root, rootMargin: "100% 0px" });
    this.ro = new ResizeObserver(() => this.zoom === "fit" && this.relayout());
    this.ro.observe(this.root);
    this.root.addEventListener("scroll", () => this.report(), { passive: true });
    for (let i = 0; i < Math.max(1, o.pageCount); i++) this.add();
    this.relayout();
    queueMicrotask(() => {
      this.ready = true;
      this.report();
    });
  }

  /** CSS width of a page at the current zoom. */
  private width() {
    const w = this.o.defaultSize.w;
    if (this.zoom !== "fit") return w * PT * this.zoom;
    const room = Math.max(200, this.root.clientWidth - 48);
    return Math.min(room, w * PT * 2.5);
  }

  private scale() {
    return this.width() / (this.o.defaultSize.w * PT);
  }

  private add() {
    const el = document.createElement("div");
    el.className = "ov-pg wait";
    el.dataset.i = String(this.pages.length);
    this.col.append(el);
    this.pages.push({ el, aspect: this.o.defaultSize.h / this.o.defaultSize.w, drawn: 0 });
    this.io.observe(el);
  }

  /** Sizes every page box, keeping the page at the top of the screen in place. */
  private relayout() {
    const anchor = this.anchor();
    const w = this.width();
    for (const p of this.pages) {
      p.el.style.width = `${w}px`;
      p.el.style.height = `${w * p.aspect}px`;
    }
    this.restore(anchor);
    this.pump();
    this.report();
  }

  /** The page at the top of the screen and how far into it. */
  private anchor() {
    const top = this.root.scrollTop;
    const i = this.pageAt(top);
    const el = this.pages[i]?.el;
    return { i, f: el ? (top - el.offsetTop) / Math.max(1, el.offsetHeight) : 0 };
  }

  private restore(a: { i: number; f: number }) {
    const el = this.pages[a.i]?.el;
    if (el) this.root.scrollTop = el.offsetTop + a.f * el.offsetHeight;
  }

  private pageAt(y: number) {
    let lo = 0;
    let hi = this.pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.pages[mid].el.offsetTop - GAP / 2 <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private onSeen(list: IntersectionObserverEntry[]) {
    for (const e of list) {
      const i = Number((e.target as HTMLElement).dataset.i);
      if (e.isIntersecting) this.seen.add(i);
      else {
        this.seen.delete(i);
        // Scrolled far away before it came: drop the request (stale answers are ignored).
        const p = this.pages[i];
        if (p?.ctl) (p.ctl.abort(), (p.ctl = undefined));
      }
    }
    this.pump();
  }

  /** Pixels wanted for page `p`'s long side at this zoom. */
  private want(p: Page) {
    const w = this.width();
    const long = Math.max(w, w * p.aspect) * (window.devicePixelRatio || 1);
    return PX.find((n) => n >= long) ?? PX[PX.length - 1];
  }

  /** Asks for the pages near the screen that need drawing, nearest first, a few at a time. */
  private pump() {
    if (this.gone) return;
    let busy = this.pages.filter((p) => p.ctl).length;
    const mid = this.root.scrollTop + this.root.clientHeight / 2;
    const order = [...this.seen]
      .filter((i) => i < this.pages.length)
      .sort((a, b) => Math.abs(this.center(a) - mid) - Math.abs(this.center(b) - mid));
    for (const i of order) {
      if (busy >= IN_FLIGHT) break;
      const p = this.pages[i];
      if (p.ctl || p.failed || p.drawn >= this.want(p)) continue;
      busy++;
      void this.load(i, p);
    }
  }

  private center(i: number) {
    const el = this.pages[i].el;
    return el.offsetTop + el.offsetHeight / 2;
  }

  private async load(i: number, p: Page) {
    const ctl = new AbortController();
    p.ctl = ctl;
    const px = this.want(p);
    try {
      const buf = await this.o.fetchPage(i, px, ctl.signal);
      if (ctl.signal.aborted || this.gone) return;
      if (!buf) return this.end(i);
      const bmp = await createImageBitmap(new Blob([buf], { type: "image/jpeg" }));
      if (ctl.signal.aborted || this.gone) return bmp.close();
      let canvas = p.el.querySelector("canvas");
      if (!canvas) {
        canvas = document.createElement("canvas");
        p.el.append(canvas);
      }
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.getContext("2d")?.drawImage(bmp, 0, 0);
      bmp.close();
      p.drawn = px;
      p.el.classList.remove("wait");
      // The page's own shape (a landscape section, a sheet page in another orientation).
      const aspect = canvas.height / canvas.width;
      if (Math.abs(aspect - p.aspect) > 0.01) {
        const a = this.anchor();
        p.aspect = aspect;
        p.el.style.height = `${this.width() * aspect}px`;
        this.restore(a);
      }
      // A count that was a guess: the page after the last drawn one may exist too.
      if (!this.exact && i === this.pages.length - 1) this.add();
    } catch (e) {
      if (ctl.signal.aborted || this.gone || (e instanceof DOMException && e.name === "AbortError")) return;
      p.failed = true;
      p.el.classList.remove("wait");
      p.el.classList.add("bad");
      this.o.onError?.(String(e), i);
    } finally {
      if (p.ctl === ctl) p.ctl = undefined;
      this.pump();
      this.report();
    }
  }

  /** Page `i` doesn't exist: the document has `i` pages. */
  private end(i: number) {
    if (i === 0) return this.o.onError?.("This document has no pages to show.", 0);
    for (const p of this.pages.splice(i)) {
      this.io.unobserve(p.el);
      p.ctl?.abort();
      p.el.remove();
    }
    for (const n of [...this.seen]) if (n >= i) this.seen.delete(n);
    this.exact = true;
  }

  private report() {
    if (this.gone || !this.ready) return;
    const s = this.state();
    const k = JSON.stringify(s);
    if (k !== this.last) ((this.last = k), this.o.onChange?.(s));
  }

  state(): ViewState {
    const y = this.root.scrollTop + this.root.clientHeight / 3;
    const bottom = this.root.scrollTop + this.root.clientHeight >= this.root.scrollHeight - 2;
    return {
      page: bottom ? this.pages.length : this.pageAt(y) + 1,
      count: this.pages.length,
      exact: this.exact,
      zoom: Math.round(this.scale() * 100),
      fit: this.zoom === "fit",
    };
  }

  /** +1 / −1 a zoom step, 0 fit the width. */
  zoomStep(d: number) {
    if (d === 0) this.zoom = "fit";
    else {
      const now = this.scale();
      const next = d > 0 ? STEPS.find((s) => s > now + 0.001) : [...STEPS].reverse().find((s) => s < now - 0.001);
      this.zoom = next ?? (d > 0 ? STEPS[STEPS.length - 1] : STEPS[0]);
    }
    this.relayout();
  }

  /** ↑ ↓ PgUp PgDn Home End. */
  scrollKey(key: string) {
    const h = this.root.clientHeight;
    const by: Record<string, number> = { ArrowDown: 60, ArrowUp: -60, PageDown: h * 0.9, PageUp: -h * 0.9 };
    if (key === "Home") this.root.scrollTop = 0;
    else if (key === "End") this.root.scrollTop = this.root.scrollHeight;
    else if (key in by) this.root.scrollBy({ top: by[key] });
    else return false;
    return true;
  }

  destroy() {
    this.gone = true;
    this.io.disconnect();
    this.ro.disconnect();
    for (const p of this.pages) p.ctl?.abort();
    this.root.remove();
  }
}

/** "Page 3 of 12", "Slide 4 of 30", "Page 2 of ~40". */
export function where(kind: OpenDoc["kind"], s: ViewState) {
  const what = kind === "slides" ? "Slide" : "Page";
  return `${what} ${s.page} of ${s.exact ? "" : "~"}${s.count}`;
}
