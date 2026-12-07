// Performance log: on in `npm run tauri dev`, and in a release build started with NOEXPLORER_PERF=1
// (the backend says so through `perf_on`); otherwise every call returns at once. Measures what the user feels: each backend command, opening a folder, drawing
// the list, thumbnails, frames while scrolling, and pauses of the page. Batches go to the backend
// (`perf_push`), which appends them to `perf.jsonl` next to the diagnostic log (perf.rs). No
// paths or names: what, how long, how many.

import { invoke as tauriInvoke } from "@tauri-apps/api/core";

/** Measuring: Vite's dev flag, or (release) the backend's answer to `perf_on`, which comes a moment
    after start, so a release log misses the first few marks of a launch. */
export let PERF = (import.meta as unknown as { env: { DEV: boolean } }).env.DEV;

type Line = Record<string, unknown>;
let buf: Line[] = [];
let timer = 0;

/** Records one measurement (`account` is turned into the provider kind by the backend). */
export function mark(ev: string, data: Line) {
  if (!PERF) return;
  buf.push({ ev, t: Date.now(), ...data });
  if (!timer) timer = window.setTimeout(flush, 3000);
}

function flush() {
  timer = 0;
  if (!buf.length) return;
  const lines = buf;
  buf = [];
  tauriInvoke("perf_push", { lines }).catch(() => {});
}

/** Items in a command's answer, when it's a list. */
const countOf = (r: unknown) =>
  Array.isArray(r)
    ? r.length
    : r && typeof r === "object" && Array.isArray((r as { entries?: unknown }).entries)
      ? (r as { entries: unknown[] }).entries.length
      : undefined;

/** Wraps a backend call (ipc.ts). */
export function timed<T>(cmd: string, args: Record<string, unknown>, p: Promise<T>): Promise<T> {
  if (!PERF || cmd === "perf_push" || cmd.startsWith("plugin:")) return p;
  const t = performance.now();
  const account = typeof args.account === "string" ? args.account : undefined;
  p.then(
    (r) => mark("invoke", { cmd, ms: performance.now() - t, ok: true, n: countOf(r), account }),
    () => mark("invoke", { cmd, ms: performance.now() - t, ok: false, account }),
  );
  return p;
}

/** Frames while scrolling a list: how many, how many slow (> 25 ms apart), the worst gap. */
export function watchScroll(el: HTMLElement, what: () => Line) {
  if (!PERF) return;
  let until = 0;
  let last = 0;
  let frames = 0;
  let slow = 0;
  let worst = 0;
  const tick = (now: number) => {
    if (last) {
      const gap = now - last;
      frames++;
      if (gap > 25) slow++;
      worst = Math.max(worst, gap);
    }
    last = now;
    if (now < until) requestAnimationFrame(tick);
    else {
      if (frames > 5) mark("scroll", { frames, slow, worst, ...what() });
      last = frames = slow = worst = 0;
    }
  };
  el.addEventListener(
    "scroll",
    () => {
      const run = performance.now() < until;
      until = performance.now() + 400;
      if (!run) requestAnimationFrame(tick);
    },
    { passive: true },
  );
}

/** Pauses of the page (main thread busy) over 120 ms, while the window shows. */
function watchJank() {
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const gap = now - last - 50;
    last = now;
    if (gap > 120 && document.visibilityState === "visible") mark("jank", { ms: gap });
  }, 50);
}

if (PERF) {
  watchJank();
  mark("boot_script", { ms: performance.now() });
} else {
  tauriInvoke<boolean>("perf_on")
    .then((on) => {
      if (!on) return;
      PERF = true;
      watchJank();
    })
    .catch(() => {});
}
