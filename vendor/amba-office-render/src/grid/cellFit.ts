/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/cellFit.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: none.
 */
/**
 * Horizontal text fit of a grid cell, as ONLYOFFICE and Excel lay it out (TASK-788). Pure and
 * import-free, so `scripts/office-fidelity/grid-fit.mjs` runs the same rules in Node against
 * ONLYOFFICE's output.
 *
 * Measured against ONLYOFFICE (x2t, 96 dpi):
 * - Padding: `max(ceil(MDW / 4), 1)` px on each side plus the 1 px gridline, so a cell of
 *   W px holds W − 5 px of text with Excel's MDW of 7 px.
 * - Widths: every glyph advances by its width rounded to whole pixels at the rendered size
 *   (hinted, GDI-style layout). Seven Calibri 11 digits take 49 px, not the 52 px of the
 *   unhinted advances, and a number shows exactly when that width ≤ W − 5.
 */

/** Excel's maximum digit width of the default font (Calibri 11), CSS pixels. */
export const MDW_PX = 7;
/** Text inset on each side of a cell, CSS pixels. */
export const CELL_PAD = Math.max(1, Math.ceil(MDW_PX / 4));
/** The gridline at a cell's right edge, CSS pixels. */
export const GRIDLINE_PX = 1;

/** Room for text in a cell `cellW` px wide (gridline, padding and indent taken off). */
export function innerWidth(cellW: number, indent = 0): number {
  return Math.max(0, cellW - 2 * CELL_PAD - GRIDLINE_PX - indent);
}

/** Pixels a text needs to show without overflowing (`innerWidth` turned around). */
export function neededWidth(textW: number, indent = 0): number {
  return textW + 2 * CELL_PAD + GRIDLINE_PX + indent;
}

/** Layout clusters: a base character with the combining marks after it. */
export function clusters(text: string): string[] {
  return text.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];
}

/**
 * A glyph's advance on the device pixel grid, in CSS pixels: whole pixels at `dpr` 1 (x2t's
 * print), half pixels on a Retina screen (ONLYOFFICE Desktop at 2x, TASK-789).
 */
export function snap(advance: number, dpr = 1): number {
  return Math.round(advance * dpr) / dpr;
}

/** Width of `text` with each cluster's advance snapped to device pixels. */
export function snappedWidth(raw: (cluster: string) => number, text: string, dpr = 1): number {
  let w = 0;
  for (const c of clusters(text)) w += snap(raw(c), dpr);
  return w;
}

/**
 * The cell width text has to fit in. At `dpr` 1 the column's pixel width (Excel's rule,
 * which x2t prints). On a denser screen ONLYOFFICE keeps the stored width in characters at
 * device precision, `round(chars × MDW × dpr) / dpr`: its auto-fit widths of the Founder's
 * Times New Roman and Calibri columns hold their text exactly by this rule (TASK-789), while
 * Excel's truncated pixel width is up to half a pixel narrower and made such text overflow.
 */
export function fitCellWidth(cellPx: number, chars: number | undefined, dpr = 1, mdw = MDW_PX): number {
  if (dpr <= 1 || chars === undefined || !(chars > 0)) return cellPx;
  return Math.round(chars * mdw * dpr) / dpr;
}

/**
 * Pen x of a single text line in a cell whose pixels run from `x0` to `right` (the gridline
 * pixel, exclusive): left-aligned after the padding and indent, right-aligned against the
 * padding before the gridline, centred on the cell including its gridline and rounded to a
 * whole pixel (half up), as ONLYOFFICE places it.
 */
export function textLeft(align: "left" | "right" | "center", x0: number, right: number, w: number, indent = 0): number {
  if (align === "right") return right - CELL_PAD - indent - w;
  if (align === "center") return Math.round((x0 + right + GRIDLINE_PX - w) / 2);
  return x0 + CELL_PAD + indent;
}

/**
 * Runs of clusters that can be drawn with one `fillText` and still land within `tol` px of
 * their snapped positions: `[text, x offset from the line's start]`.
 *
 * `whole`, when given, measures a run as `fillText` draws it. A browser kerns pairs (`To`,
 * `Te`) and may form ligatures inside one `fillText`, so a cluster's pen in a run is
 * `whole(run + cluster) − raw(cluster)`, not the sum of single advances; without `whole` the
 * sum is trusted, and a run that kerns ends short of where the next run starts (a gap inside
 * a word).
 */
export function snappedRuns(
  raw: (cluster: string) => number,
  text: string,
  tol = 0.5,
  dpr = 1,
  whole?: (run: string) => number,
): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  let run = "";
  let runX = 0;
  let natural = 0;
  let snapped = 0;
  for (const c of clusters(text)) {
    const a = raw(c);
    if (run) {
      const pen = whole ? runX + whole(run + c) - a : natural;
      if (Math.abs(pen - snapped) > tol) {
        out.push([run, runX]);
        run = "";
        runX = snapped;
        natural = snapped;
      }
    }
    run += c;
    natural += a;
    snapped += snap(a, dpr);
  }
  if (run) out.push([run, runX]);
  return out;
}
