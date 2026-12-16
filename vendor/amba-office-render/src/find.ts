/**
 * Find in page for {@link PageViewer}: text matching on page text models ({@link PageText}) and
 * the controller that searches a document page by page.
 *
 * - Matching folds each grapheme to NFC (and lower case unless `caseSensitive`) and the query
 *   the same way; matches do not overlap. `wholeWord` wants no letter, digit or "_" on either side.
 * - The controller searches from the current page on (wrapping; from page 0 when the count is
 *   unknown) with at most {@link FIND_IN_FLIGHT} pages loading at once. Each page's result
 *   arrives as it is searched (`progress`); the first match becomes current and is revealed.
 * - A page whose text came as a plain string (`fetchText`) has a match count but no boxes
 *   until its text model is known (`onPageText`).
 * - A new query or `clear` aborts the search in progress.
 */
import { decodeDisplayList } from "./ambd.js";
import { graphemes } from "./glyphRun.js";
import { buildPageText, type PageText } from "./text.js";

export interface FindOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

export interface FindResult {
  /** Matches found. */
  total: number;
  /** Index of the current match in document order; -1 when none. */
  current: number;
}

export interface FindProgressDetail {
  /** Pages searched. */
  searched: number;
  /** Pages to search (the pages laid out while the count is unknown). */
  total: number;
  /** Matches so far. */
  matches: number;
}

/** Cells `[start, end)` of one match. */
export type CellRange = [number, number];

export const FIND_IN_FLIGHT = 2;

const WORD_CHAR = /[\p{L}\p{N}\p{M}_]/u;

function wordCharBefore(text: string, at: number): boolean {
  if (at === 0) return false;
  const low = text.charCodeAt(at - 1);
  const ch = low >= 0xdc00 && low <= 0xdfff && at >= 2 ? text.slice(at - 2, at) : text[at - 1];
  return WORD_CHAR.test(ch);
}

function fold(s: string, caseSensitive: boolean): string {
  const n = s.normalize("NFC");
  return caseSensitive ? n : n.toLowerCase();
}

/** Matches of `query` in a sequence of cells (graphemes), as cell ranges. */
export function findInCells(cells: readonly string[], query: string, opts: FindOptions = {}): CellRange[] {
  const cs = opts.caseSensitive === true;
  const q = fold(query, cs);
  if (q === "") return [];
  const starts: number[] = [];
  let text = "";
  for (const c of cells) {
    starts.push(text.length);
    text += fold(c, cs);
  }
  // The cell holding folded offset `o`.
  const cellOf = (o: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= o) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const out: CellRange[] = [];
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
    if (opts.wholeWord) {
      if (wordCharBefore(text, at) || WORD_CHAR.test(String.fromCodePoint(text.codePointAt(at + q.length) ?? 32))) continue;
    }
    const a = cellOf(at);
    const b = cellOf(at + q.length - 1) + 1;
    if (out.length > 0 && a < out[out.length - 1][1]) continue;
    out.push([a, b]);
    at += q.length - 1;
  }
  return out;
}

/** Where the controller gets pages and reports to (the viewer). */
export interface FindHost {
  /** Pages to search; null when unknown (search until a page loads as null). */
  pageCount(): number | null;
  /** Pages laid out now. */
  laidOut(): number;
  /** Where to start searching. */
  startPage(): number;
  /** A page's text, null when there is no such page. */
  loadText(index: number, signal: AbortSignal): Promise<PageText | string | null>;
  /** Highlights changed. */
  changed(): void;
  progress(detail: FindProgressDetail): void;
  /** Show the current match (cells of `index`, or the page when only its count is known). */
  reveal(index: number, range: CellRange | null): void;
}

type Hits = CellRange[] | number;
const countOf = (h: Hits | undefined) => (h === undefined ? 0 : typeof h === "number" ? h : h.length);

export class FindController {
  private query = "";
  private opts: FindOptions = {};
  private readonly hits = new Map<number, Hits>();
  private cur: { page: number; nth: number } | null = null;
  private ctrl: AbortController | null = null;
  private searched = 0;

  constructor(private readonly host: FindHost) {}

  /** Starts a search; resolves when every page is searched. A replaced or cleared search resolves with no matches. */
  async find(query: string, opts: FindOptions = {}): Promise<FindResult> {
    this.reset();
    this.host.changed();
    if (query === "") return { total: 0, current: -1 };
    this.query = query;
    this.opts = { ...opts };
    const ctrl = (this.ctrl = new AbortController());
    const n = this.host.pageCount();
    if (n === 0) return { total: 0, current: -1 };
    const start = n === null ? 0 : Math.min(n - 1, Math.max(0, this.host.startPage()));
    let k = 0;
    let end = n ?? Infinity;
    const next = () => (k < end ? (n === null ? k++ : (start + k++) % n) : -1);
    // Settles at once on abort, even when the host's load ignores the signal.
    const aborted = new Promise<null>((r) => ctrl.signal.addEventListener("abort", () => r(null), { once: true }));
    const worker = async () => {
      for (let i = next(); i >= 0; i = next()) {
        let text: PageText | string | null;
        try {
          text = await Promise.race([this.host.loadText(i, ctrl.signal), aborted]);
        } catch {
          text = ""; // An unreadable page has no matches.
        }
        if (ctrl.signal.aborted) return;
        if (text === null && n === null) {
          end = Math.min(end, i);
          continue;
        }
        this.record(i, text ?? "", n);
      }
    };
    await Promise.all(Array.from({ length: FIND_IN_FLIGHT }, worker));
    return ctrl.signal.aborted ? { total: 0, current: -1 } : this.result();
  }

  /** Moves to the next (1) or previous (-1) match, wrapping, and reveals it. */
  step(dir: 1 | -1): FindResult {
    const pages = [...this.hits].filter(([, h]) => countOf(h) > 0).map(([p]) => p).sort((a, b) => a - b);
    if (pages.length === 0) return this.result();
    let { page, nth } = this.cur ?? { page: pages[0], nth: dir > 0 ? -1 : 0 };
    nth += dir;
    if (nth < 0 || nth >= countOf(this.hits.get(page))) {
      const later = dir > 0 ? pages.find((p) => p > page) : [...pages].reverse().find((p) => p < page);
      page = later ?? (dir > 0 ? pages[0] : pages[pages.length - 1]);
      nth = dir > 0 ? 0 : countOf(this.hits.get(page)) - 1;
    }
    this.cur = { page, nth };
    this.reveal();
    this.host.changed();
    return this.result();
  }

  /** Aborts the search and drops its matches. */
  clear(): void {
    this.reset();
    this.host.changed();
  }

  active(): boolean {
    return this.query !== "";
  }

  /** The page's matches (cell ranges) and which of them is current. */
  ranges(page: number): { all: CellRange[]; current: CellRange | null } {
    const h = this.hits.get(page);
    const all = Array.isArray(h) ? h : [];
    return { all, current: this.cur?.page === page ? (all[this.cur.nth] ?? null) : null };
  }

  /** A page's text model arrived: a page counted from plain text gets boxes (and a recount). */
  onPageText(page: number, text: PageText): void {
    if (!this.active() || typeof this.hits.get(page) !== "number") return;
    const ranges = findInCells(text.cells.map((c) => c.text), this.query, this.opts);
    this.hits.set(page, ranges);
    if (this.cur?.page === page) this.cur.nth = Math.min(this.cur.nth, Math.max(0, ranges.length - 1));
    this.host.changed();
  }

  result(): FindResult {
    let total = 0;
    let before = 0;
    for (const [p, h] of this.hits) {
      total += countOf(h);
      if (this.cur && p < this.cur.page) before += countOf(h);
    }
    return { total, current: this.cur && total > 0 ? before + this.cur.nth : -1 };
  }

  private record(page: number, text: PageText | string, n: number | null): void {
    const hits: Hits =
      typeof text === "string"
        ? findInCells(graphemes(text), this.query, this.opts).length
        : findInCells(text.cells.map((c) => c.text), this.query, this.opts);
    this.hits.set(page, hits);
    this.searched++;
    if (countOf(hits) > 0) {
      if (!this.cur) {
        this.cur = { page, nth: 0 };
        this.reveal();
      }
      this.host.changed();
    }
    const total = n ?? Math.max(this.searched, this.host.laidOut());
    this.host.progress({ searched: this.searched, total, matches: this.result().total });
  }

  private reveal(): void {
    if (!this.cur) return;
    const h = this.hits.get(this.cur.page);
    this.host.reveal(this.cur.page, Array.isArray(h) ? (h[this.cur.nth] ?? null) : null);
  }

  private reset(): void {
    this.ctrl?.abort();
    this.ctrl = null;
    this.query = "";
    this.hits.clear();
    this.cur = null;
    this.searched = 0;
  }
}

/** Sources of a page's text for find, cheapest first. */
export interface TextSource {
  known(index: number): PageText | undefined;
  store(index: number, text: PageText): void;
  fetchText?(index: number, signal: AbortSignal): Promise<string | null>;
  fetchPage(index: number, signal: AbortSignal): Promise<ArrayBuffer | null>;
}

/**
 * A page's text: the model when known; else the host's `fetchText` (null falls through);
 * else the page's AMBD, decoded for its text model only (the list itself is dropped).
 */
export async function loadPageText(src: TextSource, i: number, signal: AbortSignal): Promise<PageText | string | null> {
  const known = src.known(i);
  if (known) return known;
  if (src.fetchText) {
    const s = await src.fetchText(i, signal);
    if (s !== null) return s;
  }
  const bytes = await src.fetchPage(i, signal);
  signal.throwIfAborted();
  if (bytes === null || bytes.byteLength === 0) return null;
  const text = buildPageText(decodeDisplayList(bytes));
  src.store(i, text);
  return text;
}
