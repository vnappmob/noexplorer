// The sliding track (design ref K13), shared by the gallery's big picture (gallery.ts) and the
// preview (preview.ts). The shown file and the ones beside it sit on one track at `pos`, an index
// (3.4: file 3 with four tenths of file 4 showing). Fingers (swipe.ts `follow`), a mouse drag
// (`bindDrag`), ← → and clicks only move `pos` or its target, and `place` draws the slides from `pos`
// alone, once per frame. A spring carries `pos` to its target, starting at the speed the fingers had,
// as in the Photos app. Nothing else holds slide state, so a new swipe in the middle of a slide (back
// the other way too) picks the picture up where it is, and a picture can't be left half way
// (maintainer, 2026-12-12: stutters, then a picture stuck half way after swiping back and forth).
// The host says what's on the track: how many, each one's key, how to make its slide, which is
// chosen, and what choosing another means. QA: scripts/qa-gallery-swipe.js.

import type { Dir } from "./swipe";

export type Host = {
  /** The frame the slides sit in (overflow hidden); its width is one step. */
  frame(): HTMLElement | null;
  count(): number;
  key(i: number): string | undefined;
  /** A new slide for item `i`: an element the track places (absolutely, by transform). */
  make(i: number): HTMLElement;
  /** The chosen item's index (-1: none). */
  at(): number;
  /** A swipe let go on item `i`: choose it (the track slides there on its own). */
  choose(i: number): void;
};

export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Critically damped: no wobble, there in about a quarter of a second, the fingers' speed kept. */
const K = 260;
const C = 2 * Math.sqrt(K);

export class Track {
  pos: number;
  /** Speed in items per second. */
  v = 0;
  target: number;
  /** Where the current swipe started (its target then) and `pos` then: one swipe moves one item. */
  from: number;
  base: number;
  held = false;
  raf = 0;
  t = 0;
  dead = false;
  /** The slides drawn, by key. */
  els = new Map<string, HTMLElement>();
  /** The width the slides were last placed for: beside means that far away, so a new one moves them
   *  (a wider window let the slide before cover the picture's left side). */
  private w = 0;
  private seen: HTMLElement | null = null;
  private resized = new ResizeObserver(() => this.seen && this.seen.clientWidth !== this.w && this.place());

  constructor(readonly host: Host) {
    const i = Math.max(0, host.at());
    this.pos = this.target = this.from = this.base = i;
  }

  /** Removes the slides and stops for good. */
  drop() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.resized.disconnect();
    this.els.forEach((el) => el.remove());
    this.els.clear();
  }

  /** Draws the track: the items within one width of `pos`, each where it belongs, plus the one past
   *  each side, made and laid out off screen before a swipe needs it (making it mid-swipe cost a
   *  frame). Past the first / last item it pulls like a rubber band; that's drawn here, `pos` itself
   *  isn't bent. Places are rounded to device pixels: whole CSS pixels moved in 2 px steps on Retina. */
  place() {
    const frame = this.host.frame();
    if (!frame || this.dead) return;
    if (frame !== this.seen) {
      this.resized.disconnect();
      this.resized.observe((this.seen = frame));
    }
    this.w = frame.clientWidth;
    const w = this.w || 1;
    const n = this.host.count();
    const pos = Math.max(0, Math.min(n - 1, this.pos));
    const shift = rubber((pos - this.pos) * w, w);
    const dpr = devicePixelRatio || 1;
    const want = new Set<string>();
    for (let i = Math.floor(pos) - 1; i <= Math.ceil(pos) + 1; i++) {
      const key = i >= 0 && i < n ? this.host.key(i) : undefined;
      if (key === undefined) continue;
      want.add(key);
      let el = this.els.get(key);
      if (!el) {
        el = this.host.make(i);
        el.dataset.key = key;
        this.els.set(key, el);
      }
      if (el.parentElement !== frame) frame.prepend(el);
      el.style.transform = `translateX(${Math.round(((i - pos) * w + shift) * dpr) / dpr}px)`;
    }
    for (const [k, el] of this.els) {
      if (want.has(k)) continue;
      el.remove();
      this.els.delete(k);
    }
  }

  /** The spring, one rAF tick at a time, until it's there. With reduced motion ← → and clicks go there
   *  at once; a slide the fingers started (`hand`) is still finished: cut short, a swipe looked broken
   *  (Windows with Animation effects off, common in virtual machines; maintainer, 2026-12-24). */
  run(hand = false) {
    if (reduced() && !hand) {
      this.pos = this.target;
      this.v = 0;
      return this.place();
    }
    if (this.raf) return;
    this.t = performance.now();
    const tick = (now: number) => {
      this.raf = 0;
      if (this.held || this.dead) return;
      let dt = Math.min(0.05, Math.max(0, now - this.t) / 1000);
      this.t = now;
      while (dt > 0) {
        const h = Math.min(dt, 0.004);
        this.v += (-K * (this.pos - this.target) - C * this.v) * h;
        this.pos += this.v * h;
        dt -= h;
      }
      if (Math.abs(this.pos - this.target) < 0.002 && Math.abs(this.v) < 0.05) {
        this.pos = this.target;
        this.v = 0;
      } else this.raf = requestAnimationFrame(tick);
      this.place();
    };
    this.raf = requestAnimationFrame(tick);
  }

  /** The chosen item changed: the track goes there. One step slides; a jump is drawn there at once.
   *  A swipe already chose it, so then nothing changes. */
  sync() {
    const i = this.host.at();
    if (i < 0 || this.held || this.target === i) return this.place();
    if (Math.abs(i - this.target) === 1) {
      this.target = i;
      return this.run();
    }
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.pos = this.target = i;
    this.v = 0;
    this.place();
  }

  /** Fingers or the mouse took the picture: it stops where it is. */
  grab() {
    if (this.held) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.held = true;
    this.from = this.target;
    this.base = this.pos;
    this.v = 0;
  }

  /** The picture moved `x` px (+ right) since it was taken. Drawn at the next frame, once: the
   *  trackpad's events don't keep time with the screen, and drawing on each one put two moves in some
   *  frames and none in others. */
  follow(x: number) {
    this.grab();
    const w = this.host.frame()?.clientWidth || 1;
    this.pos = Math.max(this.from - 1, Math.min(this.from + 1, this.base - x / w));
    if (!this.raf)
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.place();
      });
  }

  /** Let go: on to the item `d` from where the swipe started (0: back to it), carrying on at `v` px
   *  per ms (the fingers' speed). */
  letGo(d: Dir | 0, v = 0) {
    if (!this.held) return;
    this.held = false;
    // A move still waiting for its frame: the spring's first frame draws it.
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    const w = this.host.frame()?.clientWidth || 1;
    const i = Math.max(0, Math.min(this.host.count() - 1, this.from + d));
    this.target = i;
    this.v = d ? d * Math.min(6, (v * 1000) / w) : 0;
    if (i !== this.host.at()) this.host.choose(i);
    this.run(true);
  }

  /** There's an item `d` from the chosen one. */
  can(d: Dir) {
    const i = this.host.at() + d;
    return i >= 0 && i < this.host.count();
  }
}

/** Pulled `x` px past the first / last item: it follows less the further it goes, up to a fifth of
 *  the width (the rubber band of scroll views). */
function rubber(x: number, w: number) {
  const max = w * 0.2;
  return Math.sign(x) * max * (1 - 1 / ((Math.abs(x) * 0.55) / max + 1));
}

/** Press and drag the picture with the mouse (or a pen, or a tap-and-drag on the trackpad): it
 *  follows like a two-finger swipe and steps if let go past a third of the width or thrown. Not a
 *  setting: a drag is always meant. A press that doesn't move stays a click / double-click. `ok`
 *  says whether a press on that element may start one (not on buttons, not a zoomed picture). */
export function bindDrag(el: HTMLElement, track: () => Track | null, ok: (t: HTMLElement) => boolean) {
  let start: { x: number; y: number; id: number } | null = null;
  let dragging = false;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  el.addEventListener("pointerdown", (ev) => {
    const t = ev.target as HTMLElement;
    if (ev.button !== 0 || !track() || !ok(t) || t.closest("button, video, audio, iframe, pre")) return;
    start = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
    dragging = false;
    lastX = ev.clientX;
    lastT = ev.timeStamp;
    vx = 0;
  });
  el.addEventListener("pointermove", (ev) => {
    if (!start || ev.pointerId !== start.id) return;
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (!dragging) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) start = null;
      if (!start || Math.abs(dx) < 6) return;
      dragging = true;
      try {
        el.setPointerCapture(ev.pointerId);
      } catch {
        // The pointer is gone already (it was let go between the events).
      }
      el.classList.add("dragging");
    }
    const dt = ev.timeStamp - lastT;
    if (dt > 0) vx = 0.7 * ((ev.clientX - lastX) / dt) + 0.3 * vx;
    lastX = ev.clientX;
    lastT = ev.timeStamp;
    track()?.follow(dx);
  });
  const end = (ev: PointerEvent) => {
    if (!start || ev.pointerId !== start.id) return;
    const dx = ev.clientX - start.x;
    const was = dragging;
    start = null;
    dragging = false;
    el.classList.remove("dragging");
    const t = track();
    if (!was || !t) return;
    const d: Dir = dx < 0 ? 1 : -1;
    const w = t.host.frame()?.clientWidth || el.clientWidth;
    // A throw: still moving the same way when let go (px per ms), and some way along.
    const thrown = ev.timeStamp - lastT < 80 && Math.abs(vx) > 0.45 && Math.sign(vx) === Math.sign(dx);
    const step = t.can(d) && (Math.abs(dx) >= w * 0.3 || (thrown && Math.abs(dx) > 24));
    t.letGo(step ? d : 0, step && thrown ? Math.abs(vx) : 0);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", (ev) => {
    if (start && ev.pointerId === start.id && dragging) track()?.letGo(0);
    start = null;
    dragging = false;
    el.classList.remove("dragging");
  });
}
