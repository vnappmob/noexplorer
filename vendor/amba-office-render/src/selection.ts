/**
 * Text selection and copy for {@link PageViewer}, and the highlight overlay of each page.
 *
 * - A selection runs from an anchor caret to a focus caret (page, cell index), in reading
 *   (paint) order across pages. Mouse drag extends it (shift-click too), a double click selects
 *   a word, a triple click a line; Cmd/Ctrl+A selects the document.
 * - Cmd/Ctrl+C on the focused viewer writes plain text with `navigator.clipboard.writeText`
 *   where it exists; otherwise the `copy` event's `clipboardData` gets it. Pages between the
 *   ends whose text is not loaded are left out of the copied text.
 * - Highlights are absolutely positioned divs in an overlay above the page canvas, placed in
 *   percent of the page size (no repaint on zoom), with style properties only; the page
 *   canvas is never touched. The pointer is `text` over glyph runs.
 */
import { caretAt, cellAt, cellText, lineRange, nearestCell, wordRange, type Box, type PageText } from "./text.js";
import type { CellRange } from "./find.js";

export interface Caret {
  page: number;
  /** Caret before cell `idx` (0 to the page's cell count). */
  idx: number;
}

export interface SelectionChangeDetail {
  /** True when nothing is selected. */
  empty: boolean;
}

/** What the selection needs from the viewer. */
export interface SelectionHost {
  readonly element: HTMLElement;
  readonly container: HTMLElement;
  /** The page under a client point and the point in its page points; null when there are no pages. */
  pagePoint(clientX: number, clientY: number): { page: number; x: number; y: number } | null;
  pageText(index: number): PageText | undefined;
  pageCount(): number;
  /** The selection changed: repaint highlights and fire `selectionchange`. */
  changed(): void;
}

const END = Number.MAX_SAFE_INTEGER;
const before = (a: Caret, b: Caret) => a.page < b.page || (a.page === b.page && a.idx < b.idx);

export class SelectionController {
  private anchor: Caret | null = null;
  private focus: Caret | null = null;
  private dragging = false;

  constructor(private readonly host: SelectionHost) {
    host.element.addEventListener("mousedown", this.onDown);
    host.element.addEventListener("mousemove", this.onHover);
    host.container.addEventListener("keydown", this.onKey);
    host.container.addEventListener("copy", this.onCopy);
  }

  detach(): void {
    this.endDrag();
    this.host.element.removeEventListener("mousedown", this.onDown);
    this.host.element.removeEventListener("mousemove", this.onHover);
    this.host.container.removeEventListener("keydown", this.onKey);
    this.host.container.removeEventListener("copy", this.onCopy);
  }

  isEmpty(): boolean {
    return !this.anchor || !this.focus || (this.anchor.page === this.focus.page && this.anchor.idx === this.focus.idx);
  }

  /** Ordered ends, or null when empty. */
  private ends(): [Caret, Caret] | null {
    if (this.isEmpty()) return null;
    const a = this.anchor!;
    const f = this.focus!;
    return before(f, a) ? [f, a] : [a, f];
  }

  /** Selected cells of a page. */
  range(page: number): CellRange | null {
    const e = this.ends();
    if (!e || page < e[0].page || page > e[1].page) return null;
    const len = this.host.pageText(page)?.cells.length ?? 0;
    const a = page === e[0].page ? Math.min(e[0].idx, len) : 0;
    const b = page === e[1].page ? Math.min(e[1].idx, len) : len;
    return a < b ? [a, b] : null;
  }

  /** The selected text; pages are joined with "\n". */
  text(): string {
    const e = this.ends();
    if (!e) return "";
    const parts: string[] = [];
    for (let p = e[0].page; p <= e[1].page; p++) {
      const t = this.host.pageText(p);
      const r = this.range(p);
      if (t && r) parts.push(cellText(t, r[0], r[1]));
    }
    return parts.join("\n");
  }

  set(anchor: Caret | null, focus: Caret | null): void {
    const same = (x: Caret | null, y: Caret | null) => x === y || (!!x && !!y && x.page === y.page && x.idx === y.idx);
    if (same(anchor, this.anchor) && same(focus, this.focus)) return;
    const wasEmpty = this.isEmpty();
    this.anchor = anchor;
    this.focus = focus;
    if (!(wasEmpty && this.isEmpty())) this.host.changed();
  }

  selectAll(): void {
    const n = this.host.pageCount();
    if (n > 0) this.set({ page: 0, idx: 0 }, { page: n - 1, idx: END });
  }

  clear(): void {
    this.endDrag();
    this.set(null, null);
  }

  private caret(clientX: number, clientY: number): Caret | null {
    const p = this.host.pagePoint(clientX, clientY);
    if (!p) return null;
    const t = this.host.pageText(p.page);
    return { page: p.page, idx: t ? caretAt(t, p.x, p.y) : 0 };
  }

  private readonly onDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const el = this.host.element;
    const r = el.getBoundingClientRect();
    // Not on the scroll bars.
    if (e.clientX - r.left >= el.clientWidth || e.clientY - r.top >= el.clientHeight) return;
    const p = this.host.pagePoint(e.clientX, e.clientY);
    if (!p) return;
    e.preventDefault();
    this.host.container.focus({ preventScroll: true });
    const t = this.host.pageText(p.page);
    if (e.detail >= 2) {
      const c = t ? nearestCell(t, p.x, p.y) : -1;
      if (t && c >= 0) {
        const [a, b] = e.detail === 2 ? wordRange(t, c) : lineRange(t, c);
        this.set({ page: p.page, idx: a }, { page: p.page, idx: b });
      }
      return;
    }
    const c = { page: p.page, idx: t ? caretAt(t, p.x, p.y) : 0 };
    this.set(e.shiftKey && this.anchor ? this.anchor : c, c);
    this.dragging = true;
    const doc = el.ownerDocument;
    doc.addEventListener("mousemove", this.onDrag);
    doc.addEventListener("mouseup", this.endDrag);
  };

  private readonly onDrag = (e: MouseEvent) => {
    if (!this.dragging) return;
    const c = this.caret(e.clientX, e.clientY);
    if (c) this.set(this.anchor, c);
  };

  private readonly endDrag = () => {
    this.dragging = false;
    const doc = this.host.element.ownerDocument;
    doc.removeEventListener("mousemove", this.onDrag);
    doc.removeEventListener("mouseup", this.endDrag);
  };

  private readonly onHover = (e: MouseEvent) => {
    if (this.dragging) return;
    const p = this.host.pagePoint(e.clientX, e.clientY);
    const t = p ? this.host.pageText(p.page) : undefined;
    const cursor = p && t && cellAt(t, p.x, p.y) >= 0 ? "text" : "";
    if (this.host.element.style.cursor !== cursor) this.host.element.style.cursor = cursor;
  };

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || !(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === "a") {
      e.preventDefault();
      this.selectAll();
    } else if (key === "c" && !this.isEmpty()) {
      const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (clip && typeof clip.writeText === "function") {
        e.preventDefault();
        clip.writeText(this.text()).catch(() => {});
      }
      // Else the browser fires `copy`, handled below.
    }
  };

  private readonly onCopy = (e: ClipboardEvent) => {
    if (this.isEmpty() || !e.clipboardData) return;
    e.clipboardData.setData("text/plain", this.text());
    e.preventDefault();
  };
}

// ─── Overlay ───

export const SELECTION_COLOR = "rgba(0, 120, 215, 0.35)";
export const MATCH_COLOR = "rgba(255, 200, 0, 0.45)";
export const CURRENT_MATCH_COLOR = "rgba(255, 120, 0, 0.65)";

/** A page's highlight layer: above the canvas, ignoring the pointer. */
export function createOverlay(): HTMLDivElement {
  const o = document.createElement("div");
  o.className = "amba-page-overlay";
  Object.assign(o.style, { position: "absolute", inset: "0", pointerEvents: "none" });
  return o;
}

export interface Highlight {
  range: CellRange;
  className: string;
  color: string;
}

/** One box per line of a cell range (consecutive boxed cells of one line merged). */
export function rangeBoxes(t: PageText, [a, b]: CellRange): Box[] {
  const out: Box[] = [];
  let line = -1;
  for (let i = a; i < Math.min(b, t.cells.length); i++) {
    const c = t.cells[i];
    if (!c.box) continue;
    const last = out[out.length - 1];
    if (last && c.line === line) {
      last.x0 = Math.min(last.x0, c.box.x0);
      last.y0 = Math.min(last.y0, c.box.y0);
      last.x1 = Math.max(last.x1, c.box.x1);
      last.y1 = Math.max(last.y1, c.box.y1);
    } else out.push({ ...c.box });
    line = c.line;
  }
  return out;
}

/** Replaces an overlay's highlights. */
export function paintOverlay(overlay: HTMLDivElement, t: PageText | undefined, highlights: readonly Highlight[]): void {
  const divs: HTMLDivElement[] = [];
  if (t && t.width > 0 && t.height > 0) {
    const pct = (v: number, of: number) => `${(v / of) * 100}%`;
    for (const h of highlights) {
      for (const b of rangeBoxes(t, h.range)) {
        const d = document.createElement("div");
        d.className = h.className;
        Object.assign(d.style, {
          position: "absolute",
          left: pct(b.x0, t.width),
          top: pct(b.y0, t.height),
          width: pct(b.x1 - b.x0, t.width),
          height: pct(b.y1 - b.y0, t.height),
          background: h.color,
          mixBlendMode: "multiply",
        });
        divs.push(d);
      }
    }
  }
  overlay.replaceChildren(...divs);
}
