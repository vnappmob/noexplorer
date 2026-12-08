// Two-finger swipes on a trackpad: the sideways wheel events a swipe sends, turned into one step
// back or forward, with a round arrow at that edge that fills as you swipe (as browsers show it).
// Used by the panes (up a level / back down) and the preview (previous / next file), each behind its
// own setting (General → Gestures, off by default). Never over a folder tree, nor over the gallery's
// strip, which scrolls sideways itself (design ref K12, 2026-12-08).
//
// One listener on the window, and the zone is picked by where the pointer is, not by the event's
// target: a step replaces what was under the pointer (the rows, the picture), and WebKit kept
// sending the next swipe to the removed element until the pointer moved. The zone is the innermost
// one that holds the topmost element there (the preview covers the panes). One step per swipe: the
// fingers' later movement and the momentum after them are ignored. A new swipe is told apart by a pause in
// the events (touching the pad stops the momentum) or by deltas growing again after the momentum
// had nearly died out. Something under the pointer that scrolls sideways itself (a wide table, a
// text line) takes the scroll first.

import { icon } from "./icons";

/** -1: back / previous (fingers move right), 1: forward / next. */
export type Dir = -1 | 1;

export type SwipeOpts = {
  /** The gesture applies now (its setting is on, nothing else owns the scroll). */
  on: () => boolean;
  /** There is somewhere to go that way. */
  can: (d: Dir) => boolean;
  go: (d: Dir) => void;
};

/** Sideways travel that makes a step, in CSS pixels of scroll. */
const STEP = 150;
/** No wheel event for this long ends the swipe (its momentum included). */
const QUIET = 160;
/** A gap this long between events, after a step, means new fingers on the pad. */
const PAUSE = 60;
/** After a step, deltas at or below this mean the momentum is nearly over… */
const FADED = 2;
/** …and growing back to this means a new swipe. */
const AGAIN = 6;

type Zone = { el: HTMLElement; o: SwipeOpts };
const zones: Zone[] = [];

/** Gesture state (one pointer, so one gesture at a time). */
let zone: Zone | null = null;
let acc = 0;
let done = false;
/** After a step: the smallest |dx| since, to tell a fresh swipe from fading momentum. */
let low = Infinity;
let quiet = 0;
let lastAt = 0;
let arrow: HTMLElement | null = null;

export function bindSwipe(el: HTMLElement, o: SwipeOpts) {
  zones.push({ el, o });
  if (zones.length === 1) window.addEventListener("wheel", onWheel, { passive: true, capture: true });
}

/** The innermost zone holding the topmost element under the point (a fresh hit test, not the event's
 *  target). Zones nest: a pane's list (off over the gallery's strip) and its folder tree (never on)
 *  inside the pane, so a swipe there does nothing even where the pane would take it. */
function zoneAt(x: number, y: number) {
  for (let n = document.elementFromPoint(x, y); n; n = n.parentElement) {
    const z = zones.find((z) => z.el === n);
    if (z) return z;
  }
  return null;
}

function reset() {
  zone = null;
  acc = 0;
  done = false;
  low = Infinity;
  draw(0, 1);
}

function onWheel(ev: WheelEvent) {
  if (ev.ctrlKey) return; // a pinch
  clearTimeout(quiet);
  quiet = window.setTimeout(reset, QUIET);
  const now = performance.now();
  const gap = now - lastAt;
  lastAt = now;
  const dx = ev.deltaMode === 1 ? ev.deltaX * 16 : ev.deltaX;
  const ax = Math.abs(dx);
  if (done) {
    if (gap > PAUSE || (low <= FADED && ax >= AGAIN)) reset();
    else {
      low = Math.min(low, ax);
      return;
    }
  }
  if (!zone) {
    // Mostly up/down: a scroll. Otherwise a swipe starts in the zone under the pointer.
    if (ax <= Math.abs(ev.deltaY) * 1.2) return;
    const z = zoneAt(ev.clientX, ev.clientY);
    if (!z || !z.o.on() || scrollsSideways(ev.target, z.el, dx)) return;
    zone = z;
  }
  acc += dx;
  const d: Dir = acc < 0 ? -1 : 1;
  if (!zone.o.can(d)) return draw(0, d);
  const t = Math.abs(acc) / STEP;
  draw(t, d);
  if (t >= 1) {
    done = true;
    low = ax;
    zone.o.go(d);
    window.setTimeout(() => done && draw(0, d), 160);
  }
}

/** The arrow at the edge the swipe heads for; `t` 0..1 is how far along it is. */
function draw(t: number, d: Dir) {
  if (t <= 0 || !zone) {
    arrow?.remove();
    arrow = null;
    return;
  }
  if (!arrow) {
    arrow = document.createElement("div");
    arrow.className = "swipe-arrow";
    document.body.append(arrow);
  }
  const r = zone.el.getBoundingClientRect();
  arrow.innerHTML = icon(d < 0 ? "chevLeft" : "chevRight");
  arrow.classList.toggle("ready", t >= 1);
  // Slides in from outside the edge: 44 px wide, 12 px in from the edge when the step is reached.
  const k = Math.min(1, t) * 56;
  arrow.style.left = `${d < 0 ? r.left - 44 + k : r.right - k}px`;
  arrow.style.top = `${r.top + r.height / 2 - 22}px`;
  arrow.style.opacity = String(Math.min(1, t * 1.4));
}

/** Whether an element between `target` and `root` can still scroll sideways in `dx`'s direction. */
function scrollsSideways(target: EventTarget | null, root: HTMLElement, dx: number) {
  if (!(target instanceof Element) || !root.contains(target)) return false;
  for (let n: Element | null = target; n && n !== root.parentElement; n = n.parentElement) {
    if (n.scrollWidth <= n.clientWidth + 1) continue;
    const ox = getComputedStyle(n).overflowX;
    if (ox !== "auto" && ox !== "scroll") continue;
    if (dx < 0 ? n.scrollLeft > 0 : n.scrollLeft + n.clientWidth < n.scrollWidth - 1) return true;
  }
  return false;
}
