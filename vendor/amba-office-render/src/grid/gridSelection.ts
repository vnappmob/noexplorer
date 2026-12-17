/**
 * Cell selection, keyboard moves and copy of {@link GridViewer}.
 *
 * - Click selects a cell (a merge selects its whole area), drag or shift-click extends a
 *   range from the anchor; a row or column header selects the row or column; the corner and
 *   Cmd/Ctrl+A select the used range.
 * - Arrows move the active cell (shift extends), PageUp/PageDown move by a screenful,
 *   Home goes to column A (Cmd/Ctrl+Home to A1), End to the last used column (Cmd/Ctrl+End to
 *   the last used cell). The active cell is scrolled into view.
 * - Cmd/Ctrl+C writes the range's shown text as TSV with `navigator.clipboard.writeText`
 *   where it exists, else through the `copy` event, as the page viewer does. Cells whose tile
 *   is not loaded copy as empty; the copied range stops at the used range.
 */
import type { CellSource } from "./cellSource.js";
import type { CellRect, Hit, SheetGeometry } from "./geometry.js";
import type { Cell, SelectionMarks } from "./paintMarks.js";

export interface GridSelectionHost {
  /** The element taking pointer input (the canvas). */
  readonly element: HTMLElement;
  /** The focusable element taking keys and `copy`. */
  readonly container: HTMLElement;
  geometry(): SheetGeometry;
  source(): CellSource;
  /** What is under a client point; null outside the grid. */
  hitAt(clientX: number, clientY: number): Hit | null;
  /** Rows of the scrolling pane shown at once. */
  pageRows(): number;
  /** Scrolls the cell into view. */
  reveal(row: number, col: number): void;
  /** The selection changed: repaint and fire `selectionchange`. */
  changed(): void;
}

const rectOf = (a: Cell, b: Cell): CellRect => ({
  firstRow: Math.min(a.row, b.row),
  lastRow: Math.max(a.row, b.row),
  firstCol: Math.min(a.col, b.col),
  lastCol: Math.max(a.col, b.col),
});

/** One TSV field: quoted when it holds a tab, a line break or a quote, as Excel writes it. */
export function tsvField(s: string): string {
  return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A selection kept while another sheet is shown. */
export interface SelectionSnapshot {
  anchor: Cell;
  focus: Cell;
  wide: "rows" | "cols" | null;
}

export class GridSelection {
  private anchor: Cell | null = null;
  private focus: Cell | null = null;
  /** Whole rows or columns picked from a header. */
  private wide: "rows" | "cols" | null = null;
  private dragging = false;

  constructor(private readonly host: GridSelectionHost) {
    host.element.addEventListener("mousedown", this.onDown);
    host.container.addEventListener("keydown", this.onKey);
    host.container.addEventListener("copy", this.onCopy);
  }

  detach(): void {
    this.endDrag();
    this.host.element.removeEventListener("mousedown", this.onDown);
    this.host.container.removeEventListener("keydown", this.onKey);
    this.host.container.removeEventListener("copy", this.onCopy);
  }

  /** The selected range (merges included); null when nothing is selected. */
  range(): CellRect | null {
    if (!this.anchor || !this.focus) return null;
    const geo = this.host.geometry();
    const r = rectOf(this.anchor, this.focus);
    if (this.wide === "rows") return { ...r, firstCol: 0, lastCol: geo.cols.count - 1 };
    if (this.wide === "cols") return { ...r, firstRow: 0, lastRow: geo.rows.count - 1 };
    return geo.expand(r);
  }

  marks(): SelectionMarks | null {
    const range = this.range();
    return range && this.anchor ? { range, active: this.anchor } : null;
  }

  /** The selection to put back later with `restore` (another sheet shown meanwhile). */
  save(): SelectionSnapshot | null {
    return this.anchor && this.focus ? { anchor: { ...this.anchor }, focus: { ...this.focus }, wide: this.wide } : null;
  }

  restore(s: SelectionSnapshot): void {
    this.select(s.anchor, s.focus, s.wide);
  }

  /** Selects `a` to `b` (one cell when `b` is left out); `a` becomes the active cell. */
  select(a: Cell, b: Cell = a, wide: "rows" | "cols" | null = null): void {
    const geo = this.host.geometry();
    const clamp = (c: Cell): Cell => ({ row: Math.max(0, Math.min(geo.rows.count - 1, c.row)), col: Math.max(0, Math.min(geo.cols.count - 1, c.col)) });
    const na = clamp(a);
    const nb = clamp(b);
    const same = (x: Cell | null, y: Cell) => !!x && x.row === y.row && x.col === y.col;
    if (same(this.anchor, na) && same(this.focus, nb) && this.wide === wide) return;
    this.anchor = na;
    this.focus = nb;
    this.wide = wide;
    this.host.changed();
  }

  /** The used range, or A1 on an empty sheet. */
  selectAll(): void {
    const geo = this.host.geometry();
    this.select({ row: 0, col: 0 }, { row: Math.max(0, geo.lastRow), col: Math.max(0, geo.lastCol) });
  }

  clear(): void {
    this.endDrag();
    if (!this.anchor) return;
    this.anchor = null;
    this.focus = null;
    this.wide = null;
    this.host.changed();
  }

  /** The selection's shown text as TSV (rows joined with "\n"), within the used range. */
  text(): string {
    const r = this.range();
    if (!r) return "";
    const geo = this.host.geometry();
    const lastRow = Math.min(r.lastRow, geo.lastRow);
    const lastCol = Math.min(r.lastCol, geo.lastCol);
    if (lastRow < r.firstRow || lastCol < r.firstCol) return "";
    const src = this.host.source();
    const lines: string[] = [];
    for (let row = r.firstRow; row <= lastRow; row++) {
      if (geo.rows.size(row) <= 0) continue;
      const fields: string[] = [];
      for (let col = r.firstCol; col <= lastCol; col++) {
        if (geo.cols.size(col) <= 0) continue;
        fields.push(tsvField(src.cellAt(row, col)?.cell.text ?? ""));
      }
      lines.push(fields.join("\t"));
    }
    return lines.join("\n");
  }

  private readonly onDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const hit = this.host.hitAt(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    this.host.container.focus({ preventScroll: true });
    const extend = e.shiftKey && !!this.anchor;
    const geo = this.host.geometry();
    let wide: "rows" | "cols" | null = null;
    let cell: Cell;
    if (hit.area === "corner") {
      this.selectAll();
      return;
    } else if (hit.area === "rowHeader") {
      cell = { row: hit.row, col: 0 };
      wide = "rows";
    } else if (hit.area === "colHeader") {
      cell = { row: 0, col: hit.col };
      wide = "cols";
    } else cell = { row: hit.row, col: hit.col };
    if (extend) this.select(this.anchor!, wide === "rows" ? { row: cell.row, col: geo.cols.count - 1 } : wide === "cols" ? { row: geo.rows.count - 1, col: cell.col } : cell, wide ?? this.wide);
    else this.select(cell, cell, wide);
    this.dragging = true;
    const doc = this.host.element.ownerDocument;
    doc.addEventListener("mousemove", this.onDrag);
    doc.addEventListener("mouseup", this.endDrag);
  };

  private readonly onDrag = (e: MouseEvent) => {
    if (!this.dragging || !this.anchor) return;
    const hit = this.host.hitAt(e.clientX, e.clientY);
    if (!hit || hit.area === "corner") return;
    const f = this.focus!;
    const row = hit.area === "colHeader" ? f.row : hit.row;
    const col = hit.area === "rowHeader" ? f.col : hit.col;
    this.select(this.anchor, { row, col }, this.wide);
  };

  private readonly endDrag = () => {
    this.dragging = false;
    const doc = this.host.element.ownerDocument;
    doc.removeEventListener("mousemove", this.onDrag);
    doc.removeEventListener("mouseup", this.endDrag);
  };

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key;
    if (mod && key.toLowerCase() === "a") {
      e.preventDefault();
      this.selectAll();
      return;
    }
    if (mod && key.toLowerCase() === "c") {
      if (!this.anchor) return;
      const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (clip && typeof clip.writeText === "function") {
        e.preventDefault();
        clip.writeText(this.text()).catch(() => {});
      }
      // Else the browser fires `copy`, handled below.
      return;
    }
    const next = this.moveTarget(key, mod, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    if (e.shiftKey && this.anchor) this.select(this.anchor, next, this.wide);
    else this.select(next);
    this.host.reveal(next.row, next.col);
  };

  /** Where a navigation key moves the active cell (or the range's far end with shift). */
  private moveTarget(key: string, mod: boolean, extend: boolean): Cell | null {
    const geo = this.host.geometry();
    // Shift moves the range's far end; a plain move starts from the active cell.
    const from = (extend ? this.focus : this.anchor) ?? { row: 0, col: 0 };
    const at = this.anchor ? from : null;
    // Out of a merge from its far edge.
    const m = at ? geo.mergeAt(at.row, at.col) : null;
    const lastRow = Math.max(0, geo.lastRow);
    const lastCol = Math.max(0, geo.lastCol);
    switch (key) {
      case "ArrowDown":
        return at ? { row: mod ? lastRow : geo.rows.step(m ? m.lastRow : at.row, 1), col: at.col } : { row: 0, col: 0 };
      case "ArrowUp":
        return at ? { row: mod ? 0 : geo.rows.step(m ? m.firstRow : at.row, -1), col: at.col } : { row: 0, col: 0 };
      case "ArrowRight":
        return at ? { row: at.row, col: mod ? lastCol : geo.cols.step(m ? m.lastCol : at.col, 1) } : { row: 0, col: 0 };
      case "ArrowLeft":
        return at ? { row: at.row, col: mod ? 0 : geo.cols.step(m ? m.firstCol : at.col, -1) } : { row: 0, col: 0 };
      case "PageDown":
        return { row: geo.rows.step(from.row, this.host.pageRows()), col: from.col };
      case "PageUp":
        return { row: geo.rows.step(from.row, -this.host.pageRows()), col: from.col };
      case "Home":
        return mod ? { row: 0, col: 0 } : { row: from.row, col: 0 };
      case "End":
        return mod ? { row: lastRow, col: lastCol } : { row: from.row, col: lastCol };
      default:
        return null;
    }
  }

  private readonly onCopy = (e: ClipboardEvent) => {
    if (!this.anchor || !e.clipboardData) return;
    e.clipboardData.setData("text/plain", this.text());
    e.preventDefault();
  };
}
