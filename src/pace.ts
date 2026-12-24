// When a big video from a server starts, and goes on after it ran dry (ADR-090). The app reads such a
// file ahead (ahead.rs); this compares how fast that goes with what the video needs (its size over its
// length) and waits just long enough: not at all on a fast line, some seconds when it's close, and when
// the line is too slow for the file it says so and lets the user choose. Pressing play always plays.
// It only looks (every 200 ms) while the video waits.

import { invoke } from "./ipc";

/** Mirrors `Flow` in ahead.rs. */
export type Flow = { ahead: number; window: number; bps: number | null; full: boolean };

/** This much faster than the video needs: it can start at once. */
const FAST = 1.5;

/** Seconds of video to have before playing. `rate`: how much faster than needed the line is; `left`:
 *  seconds of video still to come; `stalls`: how often it ran dry already. */
export function goal(rate: number, left: number, stalls: number): number {
  const again = Math.min(stalls, 4) * 3;
  if (rate >= FAST) return 0.5 + again;
  if (rate >= 1) return 1 + (FAST - rate) * 8 + again;
  // Slower than the video: enough that the rest arrives while this plays.
  return left * (1 - rate) * 1.1 + 5 + again;
}

export type Wait =
  | { kind: "play" }
  /** `pct` of what's needed is here. */
  | { kind: "wait"; pct: number }
  /** The line is slower than the video. Bits a second it needs and the line gives; `secs`: until it would
   *  play through (null: never, more than is kept ahead). */
  | { kind: "slow"; needs: number; gets: number; secs: number | null };

/** A stop shorter than this (ms) is left alone. */
const BRIEF = 400;
/** The bytes are here this long (ms) and the player still isn't ready: it has lost its place. */
const STUCK = 1500;

/** A longer wait than this (seconds) is the user's choice. */
const PATIENCE = 10;

/** What to do now. `anyway`: the user wants to watch it on a slow line, stops and all. */
export function decide(f: Flow, size: number, duration: number, at: number, stalls: number, anyway = false): Wait {
  const need = size / duration;
  const left = Math.max(0, duration - at);
  const here = f.ahead / need;
  if (f.full || here >= left - 0.5) return { kind: "play" };
  if (f.bps === null) return here >= 2 ? { kind: "play" } : { kind: "wait", pct: 0 };
  const rate = f.bps / need;
  const want = Math.min(goal(anyway ? Math.max(rate, 1) : rate, left, stalls), left);
  if (here >= want) return { kind: "play" };
  const secs = (want - here) / rate;
  if (rate < 1 && !anyway && secs > PATIENCE)
    return { kind: "slow", needs: need * 8, gets: f.bps * 8, secs: want > (f.window / need) * 0.9 ? null : secs };
  return { kind: "wait", pct: (here / want) * 100 };
}

export const mbps = (bits: number) => `${bits >= 1e7 ? Math.round(bits / 1e6) : (bits / 1e6).toFixed(1)} Mbps`;

export class Pace {
  private off = new AbortController();
  private timer = 0;
  private brief = 0;
  private stalls = 0;
  private started = false;
  /** Paused by us, waiting for more. */
  private holding = false;
  private own = false;
  /** The user chose to watch it on a slow line. */
  private anyway = false;
  private note = document.createElement("div");

  constructor(
    private el: HTMLVideoElement,
    private url: string,
    private size: number,
    private download: (() => void) | null,
  ) {
    const signal = this.off.signal;
    this.note.className = "vf-pace";
    this.note.setAttribute("role", "status");
    el.preload = "auto";
    // Play pressed (or K) while it waits: that's an answer too.
    el.addEventListener("play", () => !this.own && this.release(true), { signal });
    el.addEventListener("waiting", () => this.dry(), { signal });
    el.addEventListener("error", () => this.stop(), { signal });
  }

  /** Plays as soon as it's worth it. */
  start() {
    this.hold();
  }

  /** Ran dry while playing, or a jump to a part that isn't here. */
  private dry() {
    const { el } = this;
    const idle = () => !this.started || this.holding || el.paused || el.ended || !el.isConnected;
    if (idle()) return;
    // Often it goes on by itself in a moment: pausing would make a real stop of it.
    const at = el.currentTime;
    clearTimeout(this.brief);
    this.brief = window.setTimeout(() => {
      if (idle() || el.currentTime !== at || (el.readyState >= 3 && !el.seeking)) return;
      if (!el.seeking) this.stalls++;
      this.hold();
      el.pause();
    }, BRIEF);
  }

  private hold() {
    if (this.holding) return;
    this.holding = true;
    const since = performance.now();
    let here = 0;
    const look = async () => {
      if (!this.holding) return;
      if (!this.el.isConnected) return this.stop();
      const { el } = this;
      const ok = el.duration > 0 && Number.isFinite(el.duration);
      const at = ok ? el.currentTime / el.duration : 0;
      const flow = await invoke<Flow | null>("media_flow", { url: this.url, at }).catch(() => null);
      if (!this.holding || !el.isConnected) return;
      const waited = performance.now() - since;
      // No film: it's relayed as it comes, and there's nothing to go by.
      if (!flow && waited > 1500) return this.go();
      if (flow && ok) {
        const w = decide(flow, this.size, el.duration, el.currentTime, this.stalls, this.anyway);
        if (w.kind === "play") {
          if (el.readyState >= 3) return this.go();
          here ||= performance.now();
          if (performance.now() - here > STUCK) {
            el.currentTime = el.currentTime; // asks for the bytes again
            return this.go();
          }
        } else here = 0;
        if (w.kind === "slow") this.slow(w.needs, w.gets, w.secs);
        else if (waited > 400) this.say(w.kind === "wait" ? w.pct : 100);
      } else if (waited > 400) this.say(0);
      this.timer = window.setTimeout(look, 200);
    };
    void look();
  }

  private say(pct: number) {
    const p = Math.max(0, Math.min(99, Math.round(pct)));
    if (this.note.classList.contains("ask") || !this.note.querySelector("i"))
      this.note.innerHTML = `<span></span><div class="vf-prog"><i></i></div>`;
    this.note.classList.remove("ask");
    this.note.querySelector("span")!.textContent = p ? `Buffering… ${p}%` : "Buffering…";
    this.note.querySelector<HTMLElement>(".vf-prog")!.classList.toggle("wait", !p);
    this.note.querySelector<HTMLElement>("i")!.style.width = `${p}%`;
    if (!this.note.isConnected) this.el.after(this.note);
  }

  private slow(needs: number, gets: number, secs: number | null) {
    const text = `It needs about ${mbps(needs)} and gets ${mbps(gets)}. ${secs === null ? "Played now, it stops now and then." : `It plays without stopping in about ${Math.ceil(secs / 5) * 5} s.`}`;
    if (this.note.classList.contains("ask")) {
      this.note.querySelector("span")!.textContent = text;
      return;
    }
    this.note.classList.add("ask");
    this.note.innerHTML = `<b>Your connection is slower than this video</b><span></span>
      <div class="vf-btns"><button type="button" data-w="play" class="primary">Play now</button>${this.download ? `<button type="button" data-w="get">Download</button>` : ""}</div>`;
    this.note.querySelector("span")!.textContent = text;
    this.note.onclick = (ev) => {
      const w = (ev.target as Element).closest<HTMLElement>("[data-w]")?.dataset.w;
      if (!w) return;
      ev.stopPropagation();
      if (w === "get") return this.download?.();
      this.anyway = true;
      this.go();
    };
    if (!this.note.isConnected) this.el.after(this.note);
  }

  private go() {
    this.release();
    this.own = true;
    void this.el
      .play()
      .catch(() => {})
      .finally(() => (this.own = false));
  }
  private release(asked = false) {
    // Pressed on a slow line: short waits from now on.
    if (asked && this.holding) this.anyway = true;
    this.started = true;
    this.holding = false;
    clearTimeout(this.timer);
    clearTimeout(this.brief);
    this.note.remove();
  }
  stop() {
    this.release();
    this.off.abort();
  }
}
