/**
 * The drawings of `GridViewer` (package addition): fetched once per sheet through the host's
 * `fetchDrawings` when the sheet's layout is complete (anchors need the exact geometry, and
 * the crate's `sheet_drawings` reads the whole sheet anyway), decoded, their pictures loaded
 * off the UI thread, and kept per `sheetIndex` like the tiles, so switching back paints them
 * at once with no fetch.
 */
import { releaseDisplayListImages } from "../paint.js";
import { decodeCharts, loadChartImages, type GridChart, type SheetDrawingJson, type SheetDrawingsJson } from "./sheetDrawings.js";

export interface DrawingHooks {
  /** The host's `fetchDrawings`; none: no drawings. */
  fetch?: (signal: AbortSignal) => Promise<SheetDrawingsJson | string>;
  /** Something to repaint arrived. */
  changed(): void;
  /** A fetch failed, or a drawing did not decode (`drawing` set). */
  error(error: unknown, drawing?: SheetDrawingJson): void;
}

/** Key of a layout without `sheetIndex`. */
const NO_SHEET = -1;

export class DrawingStore {
  private readonly kept = new Map<number, GridChart[]>();
  private current: GridChart[] = [];
  private ctrl: AbortController | null = null;

  constructor(private readonly hooks: DrawingHooks) {}

  /** The drawings of the sheet shown (empty until they arrive). */
  get charts(): GridChart[] {
    return this.current;
  }

  /** A fetch is running. */
  get loading(): boolean {
    return this.ctrl !== null;
  }

  /**
   * Shows the drawings of `sheet`: the kept ones at once; else, once its layout is
   * `complete`, fetched (again with `refetch`). A fetch for another sheet is aborted.
   */
  show(sheet: number | undefined, complete: boolean, refetch = false): void {
    this.abort();
    const key = sheet ?? NO_SHEET;
    const kept = this.kept.get(key);
    this.current = kept ?? [];
    const fetch = this.hooks.fetch;
    if (!fetch || !complete || (kept && !refetch)) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    let pending: Promise<SheetDrawingsJson | string>;
    try {
      pending = fetch(ctrl.signal);
    } catch (e) {
      pending = Promise.reject(e);
    }
    pending.then(
      (answer) => {
        if (ctrl.signal.aborted) return;
        this.ctrl = null;
        let json: SheetDrawingsJson;
        try {
          json = typeof answer === "string" ? (JSON.parse(answer) as SheetDrawingsJson) : answer;
        } catch (e) {
          this.hooks.error(e);
          return;
        }
        const charts = decodeCharts(json?.drawings ?? [], (d, e) => this.hooks.error(e, d));
        const old = this.kept.get(key);
        if (old) releaseDisplayListImages(old.map((c) => c.list));
        this.kept.set(key, charts);
        this.current = charts;
        loadChartImages(charts, () => this.hooks.changed());
        this.hooks.changed();
      },
      (e) => {
        if (ctrl.signal.aborted) return;
        this.ctrl = null;
        this.hooks.error(e);
      },
    );
  }

  /** Aborts a fetch in flight. */
  abort(): void {
    this.ctrl?.abort();
    this.ctrl = null;
  }

  /** Drops every sheet's drawings and their decoded pictures. */
  clear(): void {
    this.abort();
    for (const charts of this.kept.values()) releaseDisplayListImages(charts.map((c) => c.list));
    this.kept.clear();
    this.current = [];
  }
}
