/*
 * Copy of the AMBA app file `src/components/office/display/releaseCanvas.ts` at commit 90d9f32cd.
 * Until the app adopts this package, a fix goes to both files. Changes here: `.js` import
 * specifiers.
 */
/**
 * Frees a canvas's backing store at once (its viewer unmounted). WebKit keeps a removed
 * canvas's pixels (Graphics memory in the WebContent process) until the element itself is
 * collected, and anything still holding the element or a node of its detached tree delays that.
 * A 0 × 0 canvas has no backing store, so a page or slide that is gone costs nothing even then.
 */
export function releaseCanvas(canvas: { width: number; height: number } | null | undefined): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // A canvas handed to an OffscreenCanvas cannot be resized; the transfer owns it.
  }
}
