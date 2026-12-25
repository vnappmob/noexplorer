// Two-finger swipes on a trackpad (the gallery's mouse drag is gallery.ts `bindDrag`): the sideways wheel events a swipe sends, turned into one step
// back or forward, with a round arrow at that edge that fills as you swipe (as browsers show it).
// Used by the panes (up a level / back down), the gallery's big picture and the preview (previous / next
// file), each behind its own setting (Browsing → Gestures, on by default). Never over a folder tree, nor
// over the gallery's strip, which scrolls sideways itself, and never folders in the gallery (K12).
//
// One listener on the window, and the zone is picked by where the pointer is, not by the event's
// target: a step replaces what was under the pointer (the rows, the picture), and WebKit kept
// sending the next swipe to the removed element until the pointer moved. The zone is the innermost
// one that holds the topmost element there (the preview covers the panes). One step per swipe: the
// fingers' later movement and the momentum after them are ignored. A new swipe is told apart by a pause in
// the events (touching the pad stops the momentum; on Linux a longer one, `REST`) or, except on Linux, by
// deltas growing again after the momentum had nearly died out. Something under the pointer that scrolls sideways itself (a wide table, a
// text line) takes the scroll first.
//
// A zone with `follow` (the gallery's big picture, K13) moves with the fingers instead of showing the
// arrow: `move` gets the travel so far, never more than the width. Nothing is decided while the
// fingers are down. On macOS such a zone doesn't read wheel events at all but the trackpad's own
// stream (scrollphase.rs, "scroll-phase"), as the Photos app does: fingers touching the pad catch the
// picture where it is (even mid-slide), the deltas move it, and when the fingers leave it steps if
// it's past 30 % of the width or they were still moving that way (a flick). Momentum never moves it.
// Wheel events and the IPC stream came apart in time: momentum from the last swipe mixed into the next
// one, and swiping during a slide caught it wrong (maintainer, 2026-12-12). Elsewhere (Windows,
// Linux) nothing says when the fingers leave: the end is a pause in the wheel events, or their momentum
// nearly gone; the momentum counts as travel, and it steps past the same travel as the arrow (`STEP`). It follows with
// reduced motion too: the fingers move the picture, it isn't an animation (track.ts `letGo`).

import { icon } from "./icons";
import { listenHere } from "./util";

/** -1: back / previous (fingers move right), 1: forward / next. */
export type Dir = -1 | 1;

export type SwipeOpts = {
  /** The gesture applies now (its setting is on, nothing else owns the scroll). */
  on: () => boolean;
  /** There is somewhere to go that way. */
  can: (d: Dir) => boolean;
  go: (d: Dir) => void;
  /** Move with the fingers (instead of the arrow) and take the step in `commit`. */
  follow?: {
    width: () => number;
    /** `x`: how far the content moved (+ right, the fingers' way); `can`: there is a step that way. */
    move: (x: number, can: boolean) => void;
    /** The swipe ended short of a step: back to where it was. */
    release: () => void;
    /** `v`: how fast it was moving when let go, in px per ms (0 if unknown): the slide matches it. */
    commit: (d: Dir, v: number) => void;
  };
};

/** A following swipe that ends past this share of the width steps. */
const FOLLOW_SHARE = 0.3;
/** No wheel event for this long ends a following swipe (no trackpad stream): fingers resting a
 *  moment don't let go of it. */
const QUIET_FOLLOW = 380;
/** Let go still moving this fast (px per ms) the same way: a flick, it steps whatever the distance. */
const FLICK_V = 0.3;

/** Sideways travel that makes a step, in CSS pixels of scroll. */
const STEP = 150;
/** No wheel event for this long ends the swipe (its momentum included). */
const QUIET = 160;
/** A gap this long between events, after a step, means new fingers on the pad. */
const PAUSE = 60;
/** On Linux only a real rest counts as new fingers: scrolling comes in uneven notches there, with empty
 *  events between them and momentum thinning out into single ones (a virtual machine passes the host's on),
 *  so neither a short gap nor growing deltas mean anything. One swipe went up several folders (2026-12-24). */
const LINUX = /Linux/.test(navigator.userAgent);
const REST = LINUX ? 300 : PAUSE;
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
/** When the last wheel event was made (its own time stamp): a page busy with the new folder's listing
 *  handles events late, and by the clock that delay looked like a pause. */
let lastStamp = 0;
let arrow: HTMLElement | null = null;
/** The current swipe moves its zone's content (`follow`). */
let following = false;
/** Recent deltas of a following swipe, for its speed when let go. */
let trail: { t: number; dx: number }[] = [];
/** …and its biggest delta: small ones after it are momentum running out, not a slow start. */
let peak = 0;

/* ---------- macOS: the trackpad's own stream (scrollphase.rs) ---------- */

type Scroll = { p: "maybegin" | "began" | "changed" | "ended" | "cancelled"; dx: number; dy: number; t: number };

/** Follow zones read the native stream, not wheel events (macOS, the app). */
let native = /Mac/.test(navigator.userAgent) && "__TAURI_INTERNALS__" in window;
/** Where the pointer is: the native stream has no position. */
let px = -1;
let py = -1;
for (const type of ["pointermove", "mousemove", "wheel"] as const)
  window.addEventListener(
    type,
    (e) => {
      px = (e as MouseEvent).clientX;
      py = (e as MouseEvent).clientY;
    },
    { passive: true, capture: true },
  );

/** The native gesture: its zone, whether it's ours yet (`deciding` until it's clearly sideways). */
let nz: Zone | null = null;
let nstate: "idle" | "deciding" | "follow" | "no" = "idle";
let nacc = 0;
let nsum = { x: 0, y: 0 };
let ntrail: { t: number; dx: number }[] = [];
/** Fingers put on the pad so far (native stream). A swipe that stepped stays spent until this
 *  changes: its momentum, however late the wheel events arrive, is never a new swipe. Guessing that
 *  from a pause failed when the page was busy after a step (the native menu rebuilt, a big listing):
 *  the delayed momentum looked like new fingers and Back ran again and again, up to the top. */
let touches = 0;
/** `touches` when the last arrow swipe stepped (-1: none spent). */
let spent = -1;

/** Times fingers came down on the pad, each once (macOS): what tells a new swipe from the last one's
 *  momentum for a page that turns by wheel events itself (epubpage.ts). */
let hands = 0;
let resting = false;
export const handsDown = () => hands;

function onScroll(e: Scroll) {
  if (e.p === "maybegin" || (e.p === "began" && !resting)) hands++;
  resting = e.p === "maybegin";
  if (e.p === "maybegin" || e.p === "began") touches++;
  if (e.p === "maybegin" || (e.p === "began" && nstate !== "deciding")) {
    // Fingers on the pad: over a follow zone they catch the picture where it is, sliding or not.
    nacc = 0;
    nsum = { x: 0, y: 0 };
    ntrail = [];
    // A window just opened, the pointer not moved in it yet: its middle, where the file is.
    if (px < 0) [px, py] = [innerWidth / 2, innerHeight / 2];
    const z = zoneAt(px, py);
    // Over something that scrolls sideways (a document zoomed wider than the window): the fingers pan it.
    const under = document.elementFromPoint(px, py);
    if (!z?.o.follow || !z.o.on() || (under && pansSideways(under, z.el))) return ((nz = null), (nstate = "no"));
    nz = z;
    nstate = "deciding";
    z.o.follow.move(0, true);
    return;
  }
  if (e.p === "began") return;
  const z = nz;
  const f = z?.o.follow;
  if (!z || !f) return;
  if (e.p === "changed") {
    nacc += e.dx;
    ntrail.push({ t: e.t, dx: e.dx });
    if (ntrail.length > 12) ntrail.shift();
    if (nstate === "deciding") {
      nsum.x += Math.abs(e.dx);
      nsum.y += Math.abs(e.dy);
      if (nsum.x + nsum.y < 6) return;
      // Mostly up / down: a scroll, not ours. The picture goes on where it was going.
      if (nsum.x <= nsum.y * 1.2) return ((nstate = "no"), f.release());
      nstate = "follow";
    }
    if (nstate !== "follow") return;
    const w = f.width();
    nacc = Math.max(-w, Math.min(w, nacc));
    f.move(-nacc, z.o.can(nacc < 0 ? -1 : 1));
    return;
  }
  // "ended" / "cancelled": the fingers left the pad.
  const was = nstate;
  nstate = "idle";
  nz = null;
  if (was === "deciding") return f.release();
  if (was !== "follow") return;
  const d: Dir = nacc < 0 ? -1 : 1;
  const recent = ntrail.filter((s) => e.t - s.t < 60);
  const span = Math.max(16, e.t - (recent[0]?.t ?? e.t));
  const v = recent.length >= 2 ? -recent.reduce((a, s) => a + s.dx, 0) / span : 0;
  const flick = Math.abs(v) > FLICK_V && Math.sign(v) === -d && Math.abs(nacc) > 12;
  if (e.p === "ended" && z.o.can(d) && (Math.abs(nacc) >= f.width() * FOLLOW_SHARE || flick)) f.commit(d, Math.abs(v));
  else f.release();
}
listenHere<Scroll>("scroll-phase", ({ payload }) => {
  native = true;
  onScroll(payload);
}).catch(() => {});
// The gesture QA (scripts/qa-gallery-swipe.js) plays the stream in the dev app and the browser mock,
// where only real fingers make "scroll-phase"; `native(false)` tests the wheel-event path instead.
if ((import.meta as unknown as { env: { DEV: boolean } }).env.DEV)
  Object.assign(window, {
    __nxScroll: (e: Scroll) => ((native = true), onScroll(e)),
    __nxScrollNative: (on: boolean) => (native = on),
  });

/** Speed of the content (+ right) over the last 60 ms of a following swipe, px per ms. */
function speed() {
  const now = performance.now();
  const recent = trail.filter((s) => now - s.t < 60);
  if (recent.length < 2) return 0;
  const span = Math.max(16, now - recent[0].t);
  return -recent.reduce((a, s) => a + s.dx, 0) / span;
}

/** A following swipe is over: step or go back, then forget it. */
function settle() {
  const z = zone!;
  const f = z.o.follow!;
  const d: Dir = acc < 0 ? -1 : 1;
  const v = speed();
  // Turned back at the end: it isn't wanted any more.
  const back = trail.length > 0 && Math.sign(trail[trail.length - 1].dx) === -d;
  // No faster than the slide can stop: close to its place, more speed carried it past and back.
  const w = f.width();
  const most = (w - Math.abs(acc)) * 0.016;
  if (!back && z.o.can(d) && Math.abs(acc) >= farEnough(w)) f.commit(d, Math.min(Math.abs(v), most));
  else f.release();
  done = true;
}

/** Travel that steps, by wheel events: a third of a small picture, never more than an arrow swipe needs. */
const farEnough = (w: number) => Math.min(w * FOLLOW_SHARE, STEP);

let listening = false;
/** Returns what takes the zone away again. */
export function bindSwipe(el: HTMLElement, o: SwipeOpts) {
  const z: Zone = { el, o };
  zones.push(z);
  if (!listening) window.addEventListener("wheel", onWheel, { passive: true, capture: true });
  listening = true;
  return () => {
    const i = zones.indexOf(z);
    if (i >= 0) zones.splice(i, 1);
    if (zone === z) reset();
    if (nz === z) ((nz = null), (nstate = "no"));
  };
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

/** No events for a while: the swipe is over. One that stepped stays spent until the next event's time
 *  stamp shows a real pause; after a busy spell this timer runs before the events that waited. */
function rest() {
  if (zone && !done && following) settle();
  if (done) return draw(0, 1);
  reset();
}

function reset() {
  following = false;
  trail = [];
  peak = 0;
  zone = null;
  acc = 0;
  done = false;
  low = Infinity;
  draw(0, 1);
}

function onWheel(ev: WheelEvent) {
  if (ev.ctrlKey) return; // a pinch
  clearTimeout(quiet);
  quiet = window.setTimeout(rest, QUIET);
  const now = performance.now();
  const gap = now - lastAt;
  lastAt = now;
  // How long the fingers really paused; by the clock only if the stamps stand still.
  const pause = ev.timeStamp > lastStamp ? ev.timeStamp - lastStamp : gap;
  lastStamp = ev.timeStamp;
  const dx = ev.deltaMode === 1 ? ev.deltaX * 16 : ev.deltaX;
  const ax = Math.abs(dx);
  // The stepped swipe's momentum (see `touches`). A long rest frees it too: a mouse's sideways wheel
  // sends no stream at all.
  if (native && spent === touches && gap < 600) return;
  spent = -1;
  if (done) {
    // The last crumbs of a following swipe's momentum come far apart; they never catch the sliding picture.
    const rested = pause > Math.max(REST, QUIET) || (pause > REST && !(following && ax <= FADED));
    if (rested || (!LINUX && low <= FADED && ax >= AGAIN)) reset();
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
    // On macOS a follow zone reads the trackpad's own stream instead (onScroll).
    if (native && z.o.follow) return;
    zone = z;
    following = !!z.o.follow;
  }
  acc += dx;
  const d: Dir = acc < 0 ? -1 : 1;
  if (following) {
    const f = zone.o.follow!;
    const w = f.width();
    acc = Math.max(-w, Math.min(w, acc));
    trail.push({ t: now, dx });
    if (trail.length > 8) trail.shift();
    f.move(-acc, zone.o.can(d));
    peak = Math.max(peak, ax);
    const far = Math.abs(acc) >= farEnough(w) && Math.sign(dx) === d;
    // Over before the events are: the picture is all the way there, or only fading momentum is left.
    if (far && zone.o.can(d) && (Math.abs(acc) >= w || (peak >= AGAIN && ax <= FADED))) {
      settle();
      low = ax;
      return;
    }
    clearTimeout(quiet);
    quiet = window.setTimeout(rest, far ? QUIET : QUIET_FOLLOW);
    return;
  }
  if (!zone.o.can(d)) return draw(0, d);
  const t = Math.abs(acc) / STEP;
  draw(t, d);
  if (t >= 1) {
    done = true;
    low = ax;
    if (native) spent = touches;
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
/** Something under `target` inside `root` is wider than its box and scrolls sideways. */
function pansSideways(target: Element, root: HTMLElement) {
  for (let n: Element | null = target; n && n !== root.parentElement; n = n.parentElement) {
    if (n.scrollWidth <= n.clientWidth + 1) continue;
    const ox = getComputedStyle(n).overflowX;
    if (ox === "auto" || ox === "scroll") return true;
  }
  return false;
}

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
