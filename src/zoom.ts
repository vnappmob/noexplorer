// Pan and zoom for the picture in the preview. Pinch on a trackpad (WebKit's gesture events, or
// the ⌃-wheel events Chromium-style engines send for it), double-click to zoom in at that spot and
// back, + − on the keyboard, 0 for actual size, Z to fit, and the slider in the bar below. While zoomed, two-finger scrolling and dragging
// pan it, and it never leaves a gap at an edge it could fill. The picture keeps its fitted layout;
// only a transform changes (transform-origin 0 0), so nothing is laid out again per frame.

import { $ } from "./util";

let img: HTMLImageElement | null = null;
let s = 1;
let x = 0;
let y = 0;
/** The frame's slider and percentage follow (viewer.ts). */
let onChange: () => void = () => {};
export const onZoom = (f: () => void) => void (onChange = f);
/** Scale when a WebKit pinch started (its `scale` is relative to that). */
let pinchFrom = 0;

/** As close as zooming in gets, relative to the picture's own pixels (or 8× its fitted size). */
const MAX_OVER_ACTUAL = 4;

const body = () => $("pv-body");

/** Takes over the preview's new picture. */
export function attachZoom(el: HTMLImageElement) {
  img = el;
  img.draggable = false;
  s = 1;
  x = y = 0;
  paint(false);
}

export function detachZoom() {
  img = null;
  s = 1;
  x = y = 0;
  body().classList.remove("zoomed", "panning");
}

export const zoomed = () => !!img && s > 1.001;

/** The picture's own pixels over its fitted size: Z's "actual size". */
const actualScale = () => (img && img.offsetWidth ? img.naturalWidth / img.offsetWidth : 1);
const maxScale = () => Math.max(8, actualScale() * MAX_OVER_ACTUAL);

/** The picture's box without the transform (its fitted layout), in window coordinates. */
function base() {
  // From the layout, not getBoundingClientRect: mid-animation that gives an in-between transform.
  const o = (img!.offsetParent ?? document.body).getBoundingClientRect();
  return { left: o.left + img!.offsetLeft, top: o.top + img!.offsetTop };
}

/** Zooms to `to` keeping the point (cx, cy) on screen where it is. */
function zoomTo(to: number, cx: number, cy: number, smooth = false) {
  if (!img) return;
  const n = Math.min(maxScale(), Math.max(1, to));
  const { left, top } = base();
  const u = (cx - left - x) / s;
  const v = (cy - top - y) / s;
  s = n;
  x = cx - left - s * u;
  y = cy - top - s * v;
  paint(smooth);
}

const center = () => {
  const r = body().getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2] as const;
};

/** + / − on the keyboard and the bar below; 0 is the picture's own size (100 %). */
export function zoomStep(d: 1 | -1 | 0) {
  if (!img) return;
  const [cx, cy] = center();
  zoomTo(d === 0 ? actualScale() : s * (d > 0 ? 1.5 : 1 / 1.5), cx, cy, true);
}

/** For the bar below: percent of the picture's own pixels, and where between "fit" and the closest. */
export const zoomState = () =>
  img ? { pct: (s / actualScale()) * 100, at: Math.log(s) / Math.log(maxScale()), fit: s <= 1.001 } : null;
/** The slider: 0 is "fit", 1 the closest. */
export function zoomAt(at: number) {
  const [cx, cy] = center();
  zoomTo(maxScale() ** at, cx, cy);
}
/** Percent of its own pixels (the % menu); never smaller than "fit". */
export function zoomPct(pct: number) {
  const [cx, cy] = center();
  zoomTo((pct / 100) * actualScale(), cx, cy, true);
}
export function zoomFit() {
  const [cx, cy] = center();
  zoomTo(1, cx, cy, true);
}

/** Keeps the picture over the stage: centred on an axis where it's smaller, no gaps where it's bigger. */
function clamp() {
  if (!img) return;
  const w = img.offsetWidth;
  const h = img.offsetHeight;
  const view = body().getBoundingClientRect();
  const { left, top } = base();
  x = w * s <= view.width ? (w - w * s) / 2 : Math.min(view.left - left, Math.max(view.right - left - w * s, x));
  y = h * s <= view.height ? (h - h * s) / 2 : Math.min(view.top - top, Math.max(view.bottom - top - h * s, y));
}

function paint(smooth: boolean) {
  if (!img) return;
  if (s <= 1.001) {
    s = 1;
    x = y = 0;
  } else clamp();
  img.classList.toggle("zoom-anim", smooth);
  img.style.transform = s === 1 ? "" : `translate(${x}px, ${y}px) scale(${s})`;
  body().classList.toggle("zoomed", s > 1);
  onChange();
}

/** Wires the stage once (main.ts). */
export function bindZoom() {
  const b = body();
  b.addEventListener(
    "wheel",
    (ev) => {
      if (!img) return;
      if (ev.ctrlKey) {
        ev.preventDefault();
        if (!pinchFrom) zoomTo(s * Math.exp(-ev.deltaY * 0.01), ev.clientX, ev.clientY);
      } else if (zoomed()) {
        ev.preventDefault();
        x -= ev.deltaX;
        y -= ev.deltaY;
        paint(false);
      }
    },
    { passive: false },
  );
  // WebKit (the macOS and Linux webviews) reports a pinch as gesture events, with a scale that
  // counts from the start of the pinch; without preventDefault it would zoom the whole page.
  const gesture = (ev: Event) => ev as Event & { scale: number; clientX: number; clientY: number };
  b.addEventListener("gesturestart", (ev) => {
    ev.preventDefault();
    pinchFrom = s;
  });
  b.addEventListener("gesturechange", (ev) => {
    ev.preventDefault();
    const g = gesture(ev);
    if (img && pinchFrom) zoomTo(pinchFrom * g.scale, g.clientX, g.clientY);
  });
  b.addEventListener("gestureend", (ev) => {
    ev.preventDefault();
    pinchFrom = 0;
  });
  b.addEventListener("dblclick", (ev) => {
    if (!img || ev.target !== img) return;
    zoomTo(zoomed() ? 1 : Math.max(2.5, actualScale()), ev.clientX, ev.clientY, true);
  });
  // Drag to pan while zoomed.
  b.addEventListener("pointerdown", (ev) => {
    if (!zoomed() || ev.button !== 0) return;
    ev.preventDefault();
    const start = { px: ev.clientX, py: ev.clientY, x, y };
    b.setPointerCapture(ev.pointerId);
    b.classList.add("panning");
    const move = (m: PointerEvent) => {
      x = start.x + m.clientX - start.px;
      y = start.y + m.clientY - start.py;
      paint(false);
    };
    const up = () => {
      b.classList.remove("panning");
      b.removeEventListener("pointermove", move);
      b.removeEventListener("pointerup", up);
      b.removeEventListener("pointercancel", up);
    };
    b.addEventListener("pointermove", move);
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
  });
  window.addEventListener("resize", () => paint(false));
}
