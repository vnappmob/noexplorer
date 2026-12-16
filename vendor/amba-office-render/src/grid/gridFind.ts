/**
 * Find in a sheet for {@link GridViewer}.
 *
 * - With the host's `findCells` (the crate's `sheet_find`) the whole sheet is searched.
 * - Without it only the tiles already loaded are searched (`loadedOnly` in the result): cells
 *   whose shown text contains the query (or equals it with `wholeCell`), NFC-folded and, unless
 *   `caseSensitive`, lower-cased.
 * - Matches are row-major; the first one at or after the active cell becomes current and is
 *   revealed. `step` moves through them (wrapping). A new query or `clear` aborts a search in
 *   progress, which then resolves empty.
 */
import type { Tile } from "./tileCodec.js";
import type { Cell, FindMarks } from "./paintMarks.js";
import type { GridFindOptions, GridFindResult } from "./viewerTypes.js";

export interface GridFindHost {
  findCells?(query: string, opts: GridFindOptions, signal: AbortSignal): Promise<Array<[number, number]>>;
  loadedTiles(): Iterable<Tile>;
  /** The active cell, where the search starts; null when nothing is selected. */
  activeCell(): Cell | null;
  reveal(row: number, col: number): void;
  changed(): void;
}

const fold = (s: string, cs: boolean) => (cs ? s.normalize("NFC") : s.normalize("NFC").toLowerCase());

/** Whether a cell's shown text matches. */
export function cellMatches(text: string, query: string, opts: GridFindOptions = {}): boolean {
  const cs = opts.caseSensitive === true;
  const q = fold(query, cs);
  if (q === "") return false;
  const t = fold(text, cs);
  return opts.wholeCell ? t === q : t.includes(q);
}

/** Matches in decoded tiles, row-major, without duplicates. */
export function findInTiles(tiles: Iterable<Tile>, query: string, opts: GridFindOptions = {}): Cell[] {
  const out: Cell[] = [];
  for (const t of tiles) {
    for (const c of t.cells) if (c.text && cellMatches(c.text, query, opts)) out.push({ row: c.row, col: c.col });
  }
  out.sort((a, b) => a.row - b.row || a.col - b.col);
  return out.filter((c, i) => i === 0 || c.row !== out[i - 1].row || c.col !== out[i - 1].col);
}

export class GridFind {
  private matches: Cell[] = [];
  private current = -1;
  private loadedOnly = false;
  private ctrl: AbortController | null = null;

  constructor(private readonly host: GridFindHost) {}

  marks(): FindMarks | null {
    return this.matches.length ? { matches: this.matches, current: this.current } : null;
  }

  result(): GridFindResult {
    return { total: this.matches.length, current: this.current, loadedOnly: this.loadedOnly };
  }

  async find(query: string, opts: GridFindOptions = {}): Promise<GridFindResult> {
    this.abort();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    let found: Cell[];
    let loadedOnly = false;
    if (query === "") found = [];
    else if (this.host.findCells) {
      try {
        const cells = await this.host.findCells(query, opts, ctrl.signal);
        if (ctrl.signal.aborted) return { total: 0, current: -1, loadedOnly: false };
        found = cells.map(([row, col]) => ({ row, col })).sort((a, b) => a.row - b.row || a.col - b.col);
      } catch (e) {
        if (ctrl.signal.aborted) return { total: 0, current: -1, loadedOnly: false };
        throw e;
      }
    } else {
      found = findInTiles(this.host.loadedTiles(), query, opts);
      loadedOnly = true;
    }
    if (this.ctrl === ctrl) this.ctrl = null;
    this.matches = found;
    this.loadedOnly = loadedOnly;
    const a = this.host.activeCell();
    const at = a ? found.findIndex((c) => c.row > a.row || (c.row === a.row && c.col >= a.col)) : 0;
    this.current = found.length ? Math.max(0, at) : -1;
    this.reveal();
    this.host.changed();
    return this.result();
  }

  /** Moves to the next (`dir` 1) or previous (-1) match, wrapping, and reveals it. */
  step(dir: 1 | -1): GridFindResult {
    const n = this.matches.length;
    if (n > 0) {
      this.current = (((this.current + dir) % n) + n) % n;
      this.reveal();
      this.host.changed();
    }
    return this.result();
  }

  clear(): void {
    this.abort();
    const had = this.matches.length > 0;
    this.matches = [];
    this.current = -1;
    this.loadedOnly = false;
    if (had) this.host.changed();
  }

  private abort(): void {
    this.ctrl?.abort();
    this.ctrl = null;
  }

  private reveal(): void {
    const m = this.matches[this.current];
    if (m) this.host.reveal(m.row, m.col);
  }
}
