// Rubber-band selection: a press on a pane's empty space (a row's blank part, the size and date
// columns, below the rows, around a tile's icon) and a drag draws a box that selects what it
// touches, as in Finder. Pressing on a name or icon still drags the files (dnd.ts). ⌘/Ctrl
// toggles what the box touches, Shift adds it. Hits come from `Pane.hitBox` (geometry), so rows
// scrolled out of the DOM count too (ADR-021); near the top or bottom edge the list scrolls.

import type { Pane } from "./pane";

/** Pixels the pointer moves before a press becomes a box (a plain click stays a click). */
const START = 4;
/** Auto-scroll zone at the list's top and bottom edges, and the fastest step per tick. */
const EDGE = 32;
const MAX_STEP = 24;

type Mode = "replace" | "add" | "toggle";

let band: {
  pane: Pane;
  mode: Mode;
  base: Set<string>;
  /** Press point in the list's scroll coordinates. */
  x: number;
  y: number;
  /** Last pointer position (client coordinates), for auto-scroll ticks. */
  cx: number;
  cy: number;
  el: HTMLElement | null;
  sig: string;
  timer: number;
} | null = null;

/** The press is on empty space (not a name, icon or thumbnail), so dragging draws a box. */
export function onBlank(p: Pane, t: HTMLElement) {
  if (!t.closest(".row")) return !t.closest("button, a, input, [data-notice]");
  return !t.closest(p.isGrid ? ".tile.has-thumb, .ico, .cname" : ".ico, .name > span");
}

/** Client → the list's scroll coordinates (what `.rows` offsets and the box use). */
function toList(p: Pane, cx: number, cy: number) {
  const r = p.list.getBoundingClientRect();
  return [cx - r.left - p.list.clientLeft + p.list.scrollLeft, cy - r.top - p.list.clientTop + p.list.scrollTop];
}

/** Called from the pane's mousedown (main.ts) after the click's own selection is applied. */
export function armBand(p: Pane, ev: MouseEvent, before: Set<string>) {
  const mode: Mode = ev.metaKey || ev.ctrlKey ? "toggle" : ev.shiftKey ? "add" : "replace";
  const [x, y] = toList(p, ev.clientX, ev.clientY);
  band = {
    pane: p,
    mode,
    base: mode === "replace" ? new Set() : before,
    x,
    y,
    cx: ev.clientX,
    cy: ev.clientY,
    el: null,
    sig: "",
    timer: 0,
  };
}

function update() {
  const b = band!;
  const p = b.pane;
  const [x, y] = toList(p, b.cx, b.cy);
  const [x0, x1] = [Math.min(b.x, x), Math.max(b.x, x)];
  const [y0, y1] = [Math.min(b.y, y), Math.max(b.y, y)];
  // The list re-renders its rows on reload; put the box back if it went with them.
  if (!b.el?.isConnected) {
    b.el = document.createElement("div");
    b.el.className = "band";
    p.list.append(b.el);
  }
  // Kept inside the scrolled content, so it never pokes past the list's edges.
  const top = Math.max(0, y0);
  const bottom = Math.min(p.list.scrollHeight, y1);
  Object.assign(b.el.style, {
    left: `${Math.max(0, x0)}px`,
    top: `${top}px`,
    width: `${Math.min(p.list.scrollWidth, x1) - Math.max(0, x0)}px`,
    height: `${Math.max(0, bottom - top)}px`,
  });
  const hits = p.hitBox(x0, y0, x1, y1);
  // Hits are a range (list) or a rectangle of tiles (grid): count + ends identify them.
  const sig = `${hits.length}:${hits[0]}:${hits[hits.length - 1]}`;
  if (sig === b.sig) return;
  b.sig = sig;
  const keys = hits.map((i) => p.view[i].key);
  if (b.mode === "toggle") {
    const s = new Set(b.base);
    for (const k of keys) s.has(k) ? s.delete(k) : s.add(k);
    p.selected = s;
  } else p.selected = new Set([...b.base, ...keys]);
  if (hits.length) p.anchor = hits[0];
  p.paint();
}

/** While the pointer is near or past the list's top or bottom, scroll and grow the box. */
function autoScroll() {
  const b = band;
  if (!b?.el) return;
  const r = b.pane.list.getBoundingClientRect();
  const d = b.cy < r.top + EDGE ? b.cy - (r.top + EDGE) : b.cy > r.bottom - EDGE ? b.cy - (r.bottom - EDGE) : 0;
  b.timer = 0;
  if (!d) return;
  const before = b.pane.list.scrollTop;
  b.pane.list.scrollTop += Math.max(-MAX_STEP, Math.min(MAX_STEP, Math.round(d / 2) || Math.sign(d)));
  if (b.pane.list.scrollTop !== before) update();
  // setTimeout, not rAF: rAF pauses in covered windows (AGENTS.md gotchas).
  b.timer = window.setTimeout(autoScroll, 16);
}

function end() {
  if (!band) return;
  clearTimeout(band.timer);
  band.el?.remove();
  document.body.classList.remove("banding");
  band = null;
}

export function setupMarquee() {
  document.addEventListener("mousemove", (ev) => {
    const b = band;
    if (!b) return;
    if (!(ev.buttons & 1)) return end(); // released outside the window
    b.cx = ev.clientX;
    b.cy = ev.clientY;
    if (!b.el) {
      const [x, y] = toList(b.pane, ev.clientX, ev.clientY);
      if (Math.hypot(x - b.x, y - b.y) < START) return;
      document.body.classList.add("banding");
    }
    update();
    if (!b.timer) autoScroll();
  });
  document.addEventListener("mouseup", end);
  window.addEventListener("blur", end);
}
