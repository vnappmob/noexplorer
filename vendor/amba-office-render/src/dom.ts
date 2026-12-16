/** Small DOM helpers of {@link PageViewer} (no markup strings, no polling). */

export const ERROR_TEXT = "This page could not be shown.";

/** A page's error placeholder: text only, never markup. */
export function errorPlaceholder(): HTMLDivElement {
  const msg = document.createElement("div");
  msg.className = "amba-page-error";
  msg.textContent = ERROR_TEXT;
  Object.assign(msg.style, { position: "absolute", inset: "0", display: "flex", alignItems: "center", justifyContent: "center", padding: "8px", textAlign: "center" });
  return msg;
}

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function requestFrame(cb: () => void): number {
  return typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : (setTimeout(cb, 16) as unknown as number);
}

export function cancelFrame(id: number): void {
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
  else clearTimeout(id);
}
