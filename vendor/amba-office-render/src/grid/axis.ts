/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/axis.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: none.
 */
/**
 * One axis (rows or columns) of the canvas grid (TASK-753): CSS pixel sizes with prefix sums.
 *
 * Sizes are a default plus sparse runs, so a 1,048,576-row axis costs only its runs:
 * `offset(i)` is `i × default` corrected by the runs before `i` (binary search), and
 * `indexAt(px)` searches `offset`. Hidden rows and columns have size 0.
 */
export interface PxRun {
  /** 0-based, inclusive. */
  first: number;
  last: number;
  /** CSS pixels; 0 = hidden. */
  size: number;
}

export class Axis {
  readonly count: number;
  readonly defaultSize: number;
  private readonly runs: PxRun[];
  /** Extra pixels (vs the default) of all runs before run `k`. */
  private readonly before: Float64Array;

  constructor(count: number, defaultSize: number, runs: PxRun[] = []) {
    this.count = Math.max(0, count);
    this.defaultSize = defaultSize;
    this.runs = runs
      .filter((r) => r.last >= r.first && r.first < this.count)
      .map((r) => ({ ...r, last: Math.min(r.last, this.count - 1) }))
      .sort((a, b) => a.first - b.first);
    this.before = new Float64Array(this.runs.length + 1);
    for (let k = 0; k < this.runs.length; k++) {
      const r = this.runs[k];
      this.before[k + 1] = this.before[k] + (r.last - r.first + 1) * (r.size - defaultSize);
    }
  }

  /** Index of the last run starting at or before `i`, or -1. */
  private runBefore(i: number): number {
    let lo = 0;
    let hi = this.runs.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.runs[mid].first <= i) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  size(i: number): number {
    if (i < 0 || i >= this.count) return 0;
    const k = this.runBefore(i);
    return k >= 0 && this.runs[k].last >= i ? this.runs[k].size : this.defaultSize;
  }

  hidden(i: number): boolean {
    return this.size(i) <= 0;
  }

  /** Pixel offset of the start of `i` (0 ≤ i ≤ count). */
  offset(i: number): number {
    const n = Math.max(0, Math.min(i, this.count));
    const k = this.runBefore(n - 1);
    if (k < 0) return n * this.defaultSize;
    const r = this.runs[k];
    const inside = Math.min(n, r.last + 1) - r.first;
    return n * this.defaultSize + this.before[k] + inside * (r.size - this.defaultSize);
  }

  get total(): number {
    return this.offset(this.count);
  }

  /** The visible index whose span holds `px` (clamped to the axis). */
  indexAt(px: number): number {
    if (this.count === 0) return 0;
    if (px <= 0) return this.nextVisible(0);
    if (px >= this.total) return this.prevVisible(this.count - 1);
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offset(mid) <= px) lo = mid;
      else hi = mid - 1;
    }
    // Zero-size indexes share their offset with the next visible one.
    return this.nextVisible(lo);
  }

  /** `i` or the next index with a size, else the previous one. */
  nextVisible(i: number): number {
    for (let j = Math.max(0, i); j < this.count; j++) if (this.size(j) > 0) return j;
    return this.prevVisible(Math.min(i, this.count - 1));
  }

  prevVisible(i: number): number {
    for (let j = Math.min(i, this.count - 1); j >= 0; j--) if (this.size(j) > 0) return j;
    return 0;
  }

  /** The visible index `steps` away from `i` (negative = backwards), clamped. */
  step(i: number, steps: number): number {
    let j = i;
    const dir = Math.sign(steps);
    for (let n = Math.abs(steps); n > 0; n--) {
      let k = j + dir;
      while (k >= 0 && k < this.count && this.size(k) <= 0) k += dir;
      if (k < 0 || k >= this.count) break;
      j = k;
    }
    return j;
  }
}
