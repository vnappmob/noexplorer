// Moving around an Office document (design O12): two fingers scroll both ways at once, a pinch or
// ⌘ / Ctrl + wheel zooms around the pointer, and Space + drag or the middle mouse button pans.
// Works on the viewer's own scroll element (officeview.ts), so sheets, pages and slides share it.
//
// Why the scroll is ours on macOS: WebKit locks a native scroll to one axis for the whole swipe, but
// its wheel events still carry both deltas (measured in a WKWebView, 2026-12-22: a 240 × 240 swipe
// moved the element 0 × 240). It must take every event of the swipe: once the first one is left to
// the browser, the rest can't be cancelled. Elsewhere the native scroll stays (Chromium goes both
// ways, and a mouse wheel keeps its smooth steps there).

import type { OfficeView } from "./officeview";
import { IS_MAC } from "./util";

/** No wheel event for this long: the next one starts a new swipe (or a new zoom, with a new anchor). */
const PAUSE = 180;
/** A swipe this much steeper one way than the other holds to that axis… */
const STRAIGHT = 2.5;
/** …until it has drifted this far (px) the other way: fingers never move perfectly straight. */
const DRIFT = 14;
/** Space let go sooner than this, with no drag, was a tap (close the preview, a page down). */
const TAP_MS = 400;

const clamp = (z: number) => Math.max(0.1, Math.min(4, z));
/** 100 % is easy to land on. */
const settle = (z: number) => (Math.abs(z - 1) < 0.02 ? 1 : z);

export class Move {
  private axis: "x" | "y" | null = null;
  private drift = 0;
  private wheelAt = -Infinity;
  /** The zoom under way: what it started from and the point it keeps still. */
  private zoom: { z: number; at: (z: number) => void } | null = null;
  private zoomAt = -Infinity;
  private frame = 0;
  private space: { at: number; used: boolean; shift: boolean } | null = null;
  private drag: { id: number; x: number; y: number; left: number; top: number } | null = null;
  private off = new AbortController();

  constructor(
    private host: HTMLElement,
    private view: () => OfficeView,
    /** Space pressed and let go without a drag. */
    private tap: (shift: boolean) => void,
  ) {
    const signal = this.off.signal;
    const on = <E extends Event>(type: string, fn: (ev: E) => void, el: EventTarget = host) =>
      el.addEventListener(type, fn as (ev: Event) => void, { capture: true, passive: false, signal });

    on<WheelEvent>("wheel", (ev) => this.wheel(ev));

    // WebKit's pinch (macOS, Linux); `scale` counts from its start. Chromium sends ⌃-wheel instead.
    type Gesture = UIEvent & { scale: number; clientX: number; clientY: number };
    on<Gesture>("gesturestart", (ev) => {
      ev.preventDefault();
      this.startZoom(ev.clientX, ev.clientY);
      this.pinchFrom = this.zoom!.z;
    });
    on<Gesture>("gesturechange", (ev) => {
      ev.preventDefault();
      if (this.zoom) this.zoomTo(this.pinchFrom * ev.scale);
    });
    on<Gesture>("gestureend", (ev) => {
      ev.preventDefault();
      this.zoomAt = -Infinity;
    });

    // Panning. The viewers select on mousedown, so both events stop here.
    const mine = (ev: MouseEvent) => ev.button === 1 || (ev.button === 0 && !!this.space);
    on<PointerEvent>("pointerdown", (ev) => {
      const el = this.scroller;
      if (!mine(ev) || !el) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (this.space) this.space.used = true;
      this.drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, left: el.scrollLeft, top: el.scrollTop };
      host.setPointerCapture(ev.pointerId);
      host.classList.add("panning");
    });
    on<MouseEvent>("mousedown", (ev) => {
      if (!mine(ev)) return;
      ev.preventDefault(); // Windows' middle-click autoscroll too.
      ev.stopPropagation();
    });
    for (const type of ["click", "auxclick"])
      on<MouseEvent>(type, (ev) => {
        // The click that ends a pan isn't a click on a cell or a link.
        if (ev.button === 1 || this.space?.used) (ev.preventDefault(), ev.stopPropagation());
      });
    on<PointerEvent>("pointermove", (ev) => {
      const d = this.drag;
      const el = this.scroller;
      if (!d || !el || d.id !== ev.pointerId) return;
      ev.stopPropagation();
      el.scrollLeft = d.left - (ev.clientX - d.x);
      el.scrollTop = d.top - (ev.clientY - d.y);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
      on<PointerEvent>(type, (ev) => {
        if (this.drag?.id !== ev.pointerId) return;
        this.drag = null;
        host.classList.remove("panning");
      });

    on<KeyboardEvent>(
      "keyup",
      (ev) => {
        const s = this.space;
        if (ev.key !== " " || !s) return;
        ev.preventDefault();
        this.letGo();
        if (!s.used && performance.now() - s.at < TAP_MS) this.tap(s.shift);
      },
      window,
    );
    on("blur", () => this.letGo(), window);
  }

  private pinchFrom = 1;

  private get scroller(): HTMLElement | null {
    const v = this.view();
    return v.grid?.element ?? v.pages?.element ?? null;
  }

  /** Space went down: the hand is ready until it's let go. */
  spaceDown(ev: KeyboardEvent) {
    ev.preventDefault();
    if (ev.repeat || this.space) return;
    this.space = { at: performance.now(), used: false, shift: ev.shiftKey };
    this.host.classList.add("pan-ready");
  }

  private letGo() {
    this.space = null;
    this.host.classList.remove("pan-ready");
  }

  private wheel(ev: WheelEvent) {
    const px = ev.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    if (ev.ctrlKey || ev.metaKey) {
      ev.preventDefault();
      if (ev.timeStamp - this.zoomAt > PAUSE || !this.zoom) this.startZoom(ev.clientX, ev.clientY);
      this.zoomAt = ev.timeStamp;
      // A mouse wheel's notch is ~100: at most about 25 % a step.
      const d = Math.max(-24, Math.min(24, ev.deltaY * px));
      return this.zoomTo(this.zoom!.z * Math.exp(-d * 0.01));
    }
    const el = this.scroller;
    if (!IS_MAC || !el) return;
    ev.preventDefault();
    let dx = ev.deltaX * px;
    let dy = ev.deltaY * px;
    if (ev.shiftKey && !dx) [dx, dy] = [dy, 0];
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (ev.timeStamp - this.wheelAt > PAUSE) {
      this.drift = 0;
      this.axis = ax > ay * STRAIGHT ? "x" : ay > ax * STRAIGHT ? "y" : null;
    }
    this.wheelAt = ev.timeStamp;
    if (this.axis) {
      this.drift += this.axis === "x" ? dy : dx;
      if (Math.abs(this.drift) > DRIFT) this.axis = null;
      else if (this.axis === "x") dy = 0;
      else dx = 0;
    }
    if (dx) el.scrollLeft += dx;
    if (dy) el.scrollTop += dy;
  }

  private startZoom(x: number, y: number) {
    const v = this.view();
    this.zoom = { z: v.zoomNow(), at: v.zoomAround(x, y) };
  }

  /** Once a frame: a pinch sends more events than the screen draws. */
  private zoomTo(z: number) {
    const now = this.zoom!;
    now.z = clamp(z);
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.zoom?.at(settle(this.zoom.z));
    });
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.off.abort();
  }
}
