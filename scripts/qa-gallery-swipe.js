// Gesture QA for the gallery's big picture and the preview (K13: src/track.ts, src/swipe.ts follow).
//
// Plays trackpad swipes the way macOS delivers them to the app (scrollphase.rs's stream: fingers
// touching, deltas every 8 ms, fingers resting, flicks, lifting), swipes and touches in the middle of a
// slide, mouse drags and throws, and checks what must always hold:
//   - one swipe moves at most one picture, and nothing steps while fingers are still down;
//   - clear-cut swipes do what they should (past half: on; a tenth, slowly: back; a flick: on);
//   - after any mess of overlapping swipes, back and forth, the stage settles: exactly one picture,
//     at rest in the middle, the one chosen in the strip, with its name in the caption;
//   - never more than two pictures on the stage, never a NaN position.
//
// Run it in the dev app (`npm run tauri dev`, open a folder of pictures in Gallery view, or a picture's
// preview with Space, ⌥⌘I for the console) or the browser mock, by pasting this file into the console, then:
//     await nxQaSwipe()                     // 40 single swipes, 20 during a slide, 4 × 30 chaotic ones
//     await nxQaSwipe({ seed: 7, chaos: 10 })
// It needs a dev build: `window.__nxScroll` (swipe.ts) plays the stream real fingers would send.
// The result lists failures with the seed and step that reproduce them.

(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));

  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function stageNow() {
    // The preview, when it's open (the same track, preview.ts); else the gallery's stage.
    const pv = document.getElementById("preview");
    if (pv && !pv.hidden) {
      const media = document.getElementById("pv-body");
      const meta = document.querySelector("#preview .vf-of")?.textContent.match(/(\d+) of (\d+)/);
      const name = document.getElementById("pv-title").textContent;
      const all = slides(media, ".pv-slide");
      return {
        media,
        pane: null,
        w: media.clientWidth,
        i: meta ? Number(meta[1]) - 1 : 0,
        count: meta ? Number(meta[2]) : 1,
        name,
        cap: name,
        pics: all.filter((p) => Math.abs(p.x) < media.clientWidth - 1 || !Number.isFinite(p.x)),
        all,
      };
    }
    const media = [...document.querySelectorAll(".stage-media")].find((m) => m.offsetWidth > 0);
    if (!media) throw new Error("Open a folder of pictures in Gallery view (or a preview) first.");
    const pane = media.closest(".pane");
    const sel = pane.querySelector(".row.cell.sel");
    const all = slides(media, ".stage-pic");
    return {
      media,
      pane,
      w: media.clientWidth,
      i: sel ? Number(sel.dataset.i) : -1,
      count: pane.querySelectorAll(".row.cell").length,
      name: sel?.title ?? "",
      cap: media.querySelector(".stage-cap")?.textContent ?? "",
      // On screen only: the pictures beside it wait just off screen, one width away.
      pics: all.filter((p) => Math.abs(p.x) < media.clientWidth - 1 || !Number.isFinite(p.x)),
      all,
    };
  }

  const slides = (media, sel) =>
    [...media.querySelectorAll(sel)].map((p) => ({
      key: p.dataset.key ?? "",
      x: new DOMMatrixReadOnly(getComputedStyle(p).transform).m41,
    }));

  /** The trackpad's own stream, as scrollphase.rs sends it on macOS (src/swipe.ts onScroll). */
  const pad = (p, dx = 0, dy = 0) => {
    if (!window.__nxScroll) throw new Error("Needs a dev build (window.__nxScroll).");
    window.__nxScroll({ p, dx, dy, t: performance.now() });
  };

  /** The pointer over the picture: the stream has no position, the app takes the pointer's. */
  function point(media) {
    const r = media.getBoundingClientRect();
    media.dispatchEvent(
      new PointerEvent("pointermove", { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true }),
    );
  }

  /** A trackpad swipe. `px` > 0 moves the content left (to the next picture). `touch`: the fingers
   *  rest on the pad a moment before moving ("maybegin"). */
  async function swipe(media, { px, ms, rest = 0, touch = false }) {
    point(media);
    const n = Math.max(2, Math.round(ms / 8));
    if (touch) {
      pad("maybegin");
      await sleep(30);
    }
    pad("began");
    for (let k = 0; k < n; k++) {
      pad("changed", px / n, (Math.random() - 0.5) * 0.6);
      await sleep(8);
    }
    if (rest) await sleep(rest);
    const during = stageNow().i;
    pad("ended");
    return during;
  }

  /** Fingers touch the pad and stay, then lift without moving. Returns how far the picture moved
   *  while they were down (it should stand still: caught). */
  async function touchHold(media, ms) {
    point(media);
    pad("maybegin");
    await sleep(40);
    const a = stageNow().pics.map((p) => p.x);
    await sleep(ms);
    const b = stageNow().pics.map((p) => p.x);
    pad("cancelled");
    return a.length === b.length ? Math.max(0, ...a.map((x, k) => Math.abs(x - b[k]))) : 999;
  }

  /** A mouse drag (or a throw). */
  async function drag(media, { px, ms, hold = 0 }) {
    const r = media.getBoundingClientRect();
    const x0 = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const ev = (type, x) =>
      media.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 7,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: x,
          clientY: y,
          bubbles: true,
        }),
      );
    ev("pointerdown", x0);
    const n = Math.max(2, Math.round(ms / 8));
    for (let k = 1; k <= n; k++) {
      ev("pointermove", x0 - (px * k) / n);
      await sleep(8);
    }
    if (hold) await sleep(hold);
    const during = stageNow().i;
    ev("pointerup", x0 - px);
    return during;
  }

  async function settle(fail, what) {
    let still = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 2500) {
      await sleep(30);
      let s = stageNow();
      if (s.pics.length === 1 && Math.abs(s.pics[0].x) < 0.5) still++;
      else still = 0;
      if (still >= 4) {
        // The words follow the picture after a short wait (120 ms on a remote, gallery.ts onSelection):
        // a swipe dragged a whole width is at rest the moment it's let go, so give them that time.
        for (let k = 0; k < 15 && s.name && !s.cap.startsWith(s.name); k++) {
          await sleep(30);
          s = stageNow();
        }
        return check(s, fail, what);
      }
    }
    const s = stageNow();
    fail(what, `never settled: ${s.pics.length} picture(s) at ${s.pics.map((p) => Math.round(p.x)).join(", ")} px`);
    return s;
  }

  function check(s, fail, what) {
    const key = s.pics[0]?.key ?? "";
    if (!s.name) fail(what, "nothing chosen in the strip");
    else if (!key.endsWith(s.name)) fail(what, `the stage shows ${key.split("/").pop()} but ${s.name} is chosen`);
    else if (!s.cap.startsWith(s.name)) fail(what, `the caption says "${s.cap.slice(0, 40)}" for ${s.name}`);
    return s;
  }

  /** Watches every frame while gestures run: never more than two pictures, never NaN. */
  function watch(fail, label) {
    let on = true;
    (async () => {
      while (on) {
        await frame();
        try {
          const s = stageNow();
          if (s.pics.length > 2) fail(label(), `${s.pics.length} pictures on the stage at once`);
          if (s.all.some((p) => !Number.isFinite(p.x))) fail(label(), "a picture at NaN");
          if (s.all.length > 4) fail(label(), `${s.all.length} pictures kept at once`);
        } catch {
          /* between draws */
        }
      }
    })();
    return () => (on = false);
  }

  window.nxQaSwipe = async ({ seed = 1, singles = 40, chaos = 4, chaosLen = 30 } = {}) => {
    const R = rng(seed);
    const pick = (a) => a[Math.floor(R() * a.length)];
    const failures = [];
    let step = "";
    const fail = (what, msg) => failures.length < 40 && failures.push(`[seed ${seed}] ${what}: ${msg}`);
    let s = stageNow();
    // Choose a picture to start from (with nothing chosen the stage shows the first one).
    if (s.i < 0 && s.pane) {
      const cell = s.pane.querySelector('.row.cell[data-i="0"]');
      const r = cell?.getBoundingClientRect();
      const at = r ? { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, button: 0 } : {};
      for (const type of ["mousedown", "mouseup", "click"]) cell?.dispatchEvent(new MouseEvent(type, at));
      await sleep(300);
      s = stageNow();
    }
    const last = s.count - 1;
    const W = s.w;
    const stop = watch(fail, () => step);
    let count = 0;

    // 1. Single swipes, each on a settled stage, with a known outcome.
    for (let k = 0; k < singles; k++) {
      s = stageNow();
      // Away from the ends half of the time, toward them sometimes.
      const dir = s.i <= 0 ? 1 : s.i >= last ? -1 : R() < 0.5 ? 1 : -1;
      const kind = pick(["far", "short", "flick", "rest-far", "rest-short", "mouse-far", "mouse-short", "throw"]);
      const far = (0.45 + R() * 0.4) * W;
      const short = (0.04 + R() * 0.1) * W;
      let during;
      let expect;
      step = `single ${k} ${kind} ${dir > 0 ? "→next" : "←prev"} from ${s.i}`;
      if (kind === "far")
        ((during = await swipe(s.media, { px: dir * far, ms: 260 + R() * 200, rest: 60, touch: R() < 0.5 })),
          (expect = dir));
      else if (kind === "short")
        ((during = await swipe(s.media, { px: dir * short, ms: 200 + R() * 200, rest: 80 })), (expect = 0));
      else if (kind === "flick")
        ((during = await swipe(s.media, { px: dir * (40 + R() * 60), ms: 40 + R() * 40, touch: R() < 0.5 })),
          (expect = dir));
      else if (kind === "rest-far")
        ((during = await swipe(s.media, { px: dir * far, ms: 300, rest: 300 + R() * 500 })), (expect = dir));
      else if (kind === "rest-short")
        ((during = await swipe(s.media, { px: dir * short, ms: 200, rest: 300 + R() * 500 })), (expect = 0));
      else if (kind === "mouse-far")
        ((during = await drag(s.media, { px: dir * far, ms: 300, hold: 120 })), (expect = dir));
      else if (kind === "mouse-short")
        ((during = await drag(s.media, { px: dir * short, ms: 250, hold: 120 })), (expect = 0));
      else ((during = await drag(s.media, { px: dir * (70 + R() * 80), ms: 50 })), (expect = dir));
      if (during !== s.i) fail(step, `stepped to ${during} with the fingers / button still down`);
      const want = Math.max(0, Math.min(last, s.i + expect));
      const after = await settle(fail, step);
      if (after.i !== want) fail(step, `ended on ${after.i}, expected ${want}`);
      count++;
    }

    // 2. During a slide (maintainer, 2026-12-12: a swipe while the last one was still sliding was
    //    caught wrong): the next swipe the same way, one back the other way, a touch that catches it.
    for (let k = 0; k < singles / 2; k++) {
      s = stageNow();
      const dir = s.i <= 1 ? 1 : s.i >= last - 1 ? -1 : R() < 0.5 ? 1 : -1;
      const kind = pick(["again", "back", "catch", "back-short"]);
      step = `mid-slide ${k} ${kind} ${dir > 0 ? "→" : "←"} from ${s.i}`;
      await swipe(s.media, { px: dir * 90, ms: 50 }); // a flick: it slides on
      await sleep(20 + R() * 100);
      let want = s.i + dir;
      if (kind === "again") (await swipe(s.media, { px: dir * 90, ms: 50, touch: true }), (want += dir));
      else if (kind === "back") (await swipe(s.media, { px: -dir * 0.5 * W, ms: 220, touch: true }), (want -= dir));
      else if (kind === "back-short") await swipe(s.media, { px: -dir * 0.06 * W, ms: 150, rest: 80 });
      else {
        const moved = await touchHold(s.media, 200);
        if (moved > 1) fail(step, `the picture kept moving ${Math.round(moved)} px under resting fingers`);
      }
      want = Math.max(0, Math.min(last, want));
      const after = await settle(fail, step);
      if (after.i !== want) fail(step, `ended on ${after.i}, expected ${want}`);
      count += 2;
    }

    // 3. Chaos: swipes overlapping the slides before them, back and forth, short gaps.
    for (let c = 0; c < chaos; c++) {
      const start = stageNow().i;
      for (let k = 0; k < chaosLen; k++) {
        s = stageNow();
        const dir = R() < 0.5 ? 1 : -1;
        const kind = pick(["far", "short", "flick", "flick", "rest-far", "mouse-far", "throw"]);
        step = `chaos ${c}.${k} ${kind} ${dir > 0 ? "→" : "←"}`;
        const px =
          dir * (kind === "short" ? 0.1 : kind.includes("flick") || kind === "throw" ? 0.12 : 0.5 + R() * 0.4) * W;
        if (kind.startsWith("mouse") || kind === "throw") await drag(s.media, { px, ms: kind === "throw" ? 50 : 200 });
        else
          await swipe(s.media, {
            px,
            ms: kind === "flick" ? 50 : 150 + R() * 150,
            rest: kind === "rest-far" ? 250 : 0,
            touch: R() < 0.5,
          });
        await sleep(pick([0, 0, 20, 60, 120, 250]));
        count++;
      }
      step = `chaos ${c} end`;
      const after = await settle(fail, step);
      if (Math.abs(after.i - start) > chaosLen) fail(step, `moved ${after.i - start} pictures in ${chaosLen} swipes`);
    }
    stop();
    const report = { seed, gestures: count, failures };
    console.log(failures.length ? `✗ ${failures.length} failure(s)` : `✓ ${count} gestures, no failures`, report);
    return report;
  };
})();
