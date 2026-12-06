// Speed test (ADR-050): moves test data between this computer and a remote, or two remotes, the
// way NoExplorer transfers files (speedtest.rs). Redone for v2 (design ref H5, 2026-12-06): its own
// top-bar button; the setup is a picture, not a form: two end tiles with a live track between them,
// one way / both ways on the track, three size tiles and a round Start. While it runs: a needle
// gauge, the step as a line with its bar, the steps as chips. Then two result cards. History is its
// own scrolling list with route filters. Right-click, ⋯ and ⌘K only fill in From / To.

import { invoke } from "./ipc";
import { listen } from "@tauri-apps/api/event";
import { accountColorVars } from "./colors";
import { icon } from "./icons";
import { remotes } from "./panes";
import { type MenuItem, openMenu } from "./popover";
import { describeAccount, hasContainers } from "./providers";
import { app } from "./state";
import type { BucketInfo, Profile } from "./types";
import { $, askText, esc, fail, fmtSize, store } from "./util";

type End = { account: string | null; bucket: string; prefix: string };
type Measure = { route: string; test: "large" | "small" | "latency"; bytes: number; files: number; secs: number };
type SpeedEvent = {
  id: string;
  phase: string;
  done: number;
  total: number;
  results: Measure[];
  notes: string[];
  finished: boolean;
  error: string | null;
};
type Run = {
  id: string;
  at: number;
  a: End;
  b: End;
  aName: string;
  bName: string;
  size: Size;
  both: boolean;
  results: Measure[];
  notes: string[];
  error?: string;
};

const SIZES = {
  quick: { title: "Quick", icon: "bolt", big: "16 MB", n: 50, bigMb: 16, smallCount: 50, smallKb: 128 },
  standard: { title: "Standard", icon: "gauge", big: "64 MB", n: 200, bigMb: 64, smallCount: 200, smallKb: 256 },
  thorough: { title: "Thorough", icon: "shield", big: "256 MB", n: 500, bigMb: 256, smallCount: 500, smallKb: 512 },
} as const;
type Size = keyof typeof SIZES;

const HISTORY = "speedTests";
const SETUP = "speedSetup";
const MAX_RUNS = 30;

const ends: Record<"a" | "b", End> = {
  a: { account: null, bucket: "", prefix: "" },
  b: { account: null, bucket: "", prefix: "" },
};
let size: Size = "standard";
let both = true;
let running: Run | null = null;
/** The run the Run tab shows once it's over (results, or what went wrong). */
let shown: Run | null = null;
/** When the current step started and what it was: the gauge's speed is this step's bytes / time. */
let stepAt = 0;
let stepPhase = "";
let filter = ""; // History: a route ("A ⇄ B"), or "" for all
const open = new Set<string>(); // History rows expanded
const buckets = new Map<string, BucketInfo[]>();

function history(): Run[] {
  try {
    const runs = JSON.parse(store.get(HISTORY) ?? "[]") as Run[];
    return runs.filter((r) => r && r.id && r.a && r.b); // runs saved by 0.4.32 had another shape
  } catch {
    return [];
  }
}
const saveHistory = (runs: Run[]) => store.set(HISTORY, JSON.stringify(runs.slice(0, MAX_RUNS)));

const profileOf = (id: string | null) => app.settings.profiles.find((p) => p.id === id) ?? null;
const endName = (e: End) => {
  const p = profileOf(e.account);
  if (!p) return "This computer";
  const where = [hasContainers(p) ? e.bucket : "", e.prefix.replace(/\/$/, "")].filter(Boolean).join("/");
  return where ? `${p.name} · ${where}` : p.name;
};
/** A route's key for History filters: the same two places either way round. */
const pairKey = (r: Run) => [r.aName, r.bName].sort().join(" ⇄ ");

// ---------- the dialog ----------

function dlg() {
  let d = document.getElementById("speedtest") as HTMLDialogElement | null;
  if (d) return d;
  d = document.createElement("dialog");
  d.id = "speedtest";
  d.setAttribute("aria-label", "Speed test");
  const end = (k: "a" | "b", cap: string) => `<div class="st-end" data-end="${k}">
      <span class="st-cap">${cap}</span>
      <button type="button" class="st-who" aria-haspopup="menu" aria-label="${cap}: change"><span class="st-av"></span><b><span class="st-nm"></span>${icon("chevDown")}</b></button>
      <button type="button" class="st-where" aria-label="${cap}: where the test files go"></button>
    </div>`;
  const lane = (k: string) => `<span class="st-lane ${k}"><i></i><i></i><i></i><i></i></span>`;
  d.innerHTML = `<div class="st" data-state="setup">
    <header class="st-head">
      <span class="st-logo">${icon("gauge")}</span>
      <b class="st-title">Speed test</b>
      <nav class="st-tabs" role="tablist">
        <button type="button" role="tab" data-tab="run" aria-selected="true">${icon("play")}Run</button>
        <button type="button" role="tab" data-tab="history" aria-selected="false">${icon("history")}History<span class="st-count"></span></button>
      </nav>
      <span class="spacer"></span>
      <button type="button" class="ib" data-close aria-label="Close">${icon("x")}</button>
    </header>
    <section class="st-pane" data-pane="run">
      <div class="st-route">
        ${end("a", "FROM")}
        <div class="st-track">${lane("there")}${lane("back")}
          <button type="button" class="st-swap" title="Swap From and To" aria-label="Swap From and To">${icon("swap")}</button>
          <span class="st-dir" role="radiogroup" aria-label="Directions">
            <button type="button" role="radio" data-both="0" title="One way">${icon("arrowRight")}</button>
            <button type="button" role="radio" data-both="1" title="Both ways">${icon("swap")}</button>
          </span>
        </div>
        ${end("b", "TO")}
      </div>
      <div class="st-setup">
        <div class="st-sizes" role="radiogroup" aria-label="Size">${Object.entries(SIZES)
          .map(
            ([k, s]) =>
              `<button type="button" role="radio" data-size="${k}"><span class="st-sic">${icon(s.icon)}</span><span><b>${s.title}</b><small><span title="One large file">${icon("doc")}${s.big}</span><span title="Small files">${icon("grid")}${s.n}</span></small></span></button>`,
          )
          .join("")}</div>
        <button type="button" class="st-go" id="st-go">${icon("play")}<span>START</span></button>
        <p class="st-msg" id="st-msg"></p>
        <p class="st-where-note">${icon("info")}<span id="st-where"></span></p>
      </div>
      <div class="st-live">
        <div class="st-gauge" aria-hidden="true">${gaugeSvg()}<div class="st-read"><b id="st-speed">–</b><small>MB/s</small></div></div>
        <div class="st-now"><span id="st-now-ico"></span><span id="st-phase">Starting…</span></div>
        <div class="st-track2"><i id="st-bar"></i></div>
        <div class="st-steps" id="st-steps"></div>
        <button type="button" class="st-pill" id="st-cancel">${icon("x")}Cancel</button>
      </div>
      <div class="st-done" id="st-done"></div>
    </section>
    <section class="st-pane st-hist" data-pane="history" hidden>
      <div class="st-chips" id="st-chips"></div>
      <div class="st-list" id="st-list"></div>
      <footer class="st-hfoot">${icon("info")}<span>Kept on this computer · last ${MAX_RUNS} runs</span><span class="spacer"></span><button type="button" class="st-pill" data-clear>${icon("trash")}Clear history</button></footer>
    </section>
  </div>`;
  document.body.append(d);
  d.querySelector("[data-close]")!.addEventListener("click", () => d!.close());
  d.querySelector(".st-tabs")!.addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab;
    if (t) showTab(t as "run" | "history");
  });
  d.querySelector(".st-sizes")!.addEventListener("click", (ev) => {
    const s = (ev.target as HTMLElement).closest<HTMLElement>("[data-size]")?.dataset.size;
    if (!s || running) return;
    size = s as Size;
    changed();
  });
  d.querySelector(".st-dir")!.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-both]")?.dataset.both;
    if (b == null || running) return;
    both = b === "1";
    changed();
  });
  d.querySelector(".st-swap")!.addEventListener("click", () => {
    if (running) return;
    [ends.a, ends.b] = [ends.b, ends.a];
    changed();
  });
  for (const k of ["a", "b"] as const) {
    const box = d.querySelector<HTMLElement>(`.st-end[data-end="${k}"]`)!;
    box
      .querySelector<HTMLElement>(".st-who")!
      .addEventListener("click", (ev) => whoMenu(k, ev.currentTarget as HTMLElement));
    box
      .querySelector<HTMLElement>(".st-where")!
      .addEventListener("click", (ev) => whereMenu(k, ev.currentTarget as HTMLElement));
  }
  d.querySelector("#st-go")!.addEventListener("click", () => void start());
  d.querySelector("#st-cancel")!.addEventListener("click", () => running && invoke("cancel", { id: running.id }));
  d.querySelector("#st-done")!.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.closest("[data-again]")) void start();
    else if (t.closest("[data-setup]")) setState("setup");
    else if (t.closest("[data-history]")) showTab("history");
  });
  d.querySelector("#st-chips")!.addEventListener("click", (ev) => {
    const c = (ev.target as HTMLElement).closest<HTMLElement>("[data-filter]");
    if (!c) return;
    filter = c.dataset.filter!;
    drawHistory();
  });
  d.querySelector("#st-list")!.addEventListener("click", onHistoryClick);
  d.querySelector("[data-clear]")!.addEventListener("click", () => {
    saveHistory([]);
    filter = "";
    drawCount();
    drawHistory();
  });
  return d;
}

const q = <T extends HTMLElement>(sel: string) => dlg().querySelector<T>(sel)!;

function showTab(t: "run" | "history") {
  for (const b of dlg().querySelectorAll<HTMLElement>("[data-tab]"))
    b.setAttribute("aria-selected", String(b.dataset.tab === t));
  for (const p of dlg().querySelectorAll<HTMLElement>("[data-pane]")) p.hidden = p.dataset.pane !== t;
  if (t === "history") drawHistory();
}

/** setup → run → done: the Run tab shows one at a time; the route stays on top in all three. */
function setState(s: "setup" | "run" | "done") {
  q(".st").dataset.state = s;
  if (s === "setup") shown = null;
}

// ---------- setup ----------

/** Where an account is tested by default: the folder an open view shows, else its default bucket. */
function defaultEnd(account: string | null): End {
  if (!account) return { account: null, bucket: "", prefix: "" };
  const v = remotes.find((r) => r.account === account && r.bucket);
  if (v) return { account, bucket: v.bucket, prefix: v.cwd };
  return { account, bucket: profileOf(account)?.bucket ?? "", prefix: "" };
}

async function bucketsOf(p: Profile) {
  if (!buckets.has(p.id)) buckets.set(p.id, await invoke<BucketInfo[]>("list_buckets", { account: p.id }));
  return buckets.get(p.id)!;
}

/** After any change: remember it, redraw, and fill in a bucket an account needs but doesn't have. */
function changed() {
  store.set(SETUP, JSON.stringify({ a: ends.a, b: ends.b, size, both }));
  drawSetup();
  for (const k of ["a", "b"] as const) {
    const e = ends[k];
    const p = profileOf(e.account);
    if (!p || !hasContainers(p) || e.bucket) continue;
    bucketsOf(p)
      .then((list) => {
        if (ends[k].account !== p.id || ends[k].bucket) return;
        ends[k].bucket = list[0]?.name ?? "";
        if (!list.length) q("#st-msg").textContent = `${p.name}: no bucket visible with this key`;
        changed();
      })
      .catch((err) => (q("#st-msg").textContent = `${p.name}: ${err}`));
  }
}

function drawSetup() {
  for (const k of ["a", "b"] as const) {
    const e = ends[k];
    const p = profileOf(e.account);
    const box = q(`.st-end[data-end="${k}"]`);
    box.classList.toggle("acc", !!p);
    box.setAttribute("style", p ? accountColorVars(p) : "");
    box.querySelector(".st-av")!.innerHTML = icon(!p ? "laptop" : hasContainers(p) ? "bucket" : "cloud");
    box.querySelector(".st-nm")!.textContent = p ? p.name : "This computer";
    const where = box.querySelector<HTMLButtonElement>(".st-where")!;
    const path = [hasContainers(p) ? e.bucket : "", e.prefix.replace(/\/$/, "")].filter(Boolean).join(" / ");
    where.innerHTML = p ? `${icon("folder")}<span>${esc(path || "Top level")}</span>` : `<span>temporary folder</span>`;
    where.disabled = !p;
    where.title = p ? "Where the test files go" : "Test files go in a temporary folder, removed afterwards";
  }
  q(".st-track").classList.toggle("one", !both);
  for (const b of dlg().querySelectorAll<HTMLElement>("[data-both]"))
    b.setAttribute("aria-checked", String((b.dataset.both === "1") === both));
  for (const b of dlg().querySelectorAll<HTMLElement>("[data-size]"))
    b.setAttribute("aria-checked", String(b.dataset.size === size));
  const places = [ends.a, ends.b].filter((e) => e.account);
  q("#st-where").innerHTML = places.length
    ? `Test files go in ${places.map((e) => `<code>${esc(endName(e))}/.noexplorer-speedtest-…</code>`).join(" and ")} and are removed afterwards`
    : "Pick a remote on at least one side";
}

function whoMenu(k: "a" | "b", anchor: HTMLElement) {
  if (running) return;
  const pick = (account: string | null) => {
    ends[k] = defaultEnd(account);
    q("#st-msg").textContent = "";
    changed();
  };
  const items: MenuItem[] = [
    { header: k === "a" ? "From" : "To" },
    { label: "This computer", icon: "laptop", checked: !ends[k].account, run: () => pick(null) },
    ...app.settings.profiles.map<MenuItem>((p) => ({
      label: p.name,
      sub: describeAccount(p),
      icon: "cloud",
      iconClass: "acct-ico",
      iconStyle: accountColorVars(p),
      checked: ends[k].account === p.id,
      run: () => pick(p.id),
    })),
  ];
  openMenu(anchor, items, { width: 260 });
}

async function whereMenu(k: "a" | "b", anchor: HTMLElement) {
  const e = ends[k];
  const p = profileOf(e.account);
  if (!p || running) return;
  const folder = async () => {
    const v = await askText(`Folder for the test files on ${p.name}`, e.prefix.replace(/\/$/, ""));
    if (v == null) return;
    const f = v.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    ends[k] = { ...ends[k], prefix: f ? `${f}/` : "" };
    changed();
  };
  if (!hasContainers(p)) return folder();
  let list: BucketInfo[] = [];
  try {
    list = await bucketsOf(p);
  } catch (err) {
    q("#st-msg").textContent = `${p.name}: ${err}`;
  }
  const items: MenuItem[] = [
    { header: "Bucket" },
    ...list.map<MenuItem>((b) => ({
      label: b.name,
      icon: "bucket",
      iconClass: "bucket-ico",
      checked: b.name === e.bucket,
      run: () => {
        ends[k] = { ...ends[k], bucket: b.name, prefix: b.name === e.bucket ? e.prefix : "" };
        changed();
      },
    })),
    { sep: true },
    { label: "Folder…", sub: e.prefix.replace(/\/$/, "") || "Top level", icon: "folder", run: folder },
  ];
  openMenu(anchor, items, { width: 260, search: list.length > 8 ? "Find a bucket" : undefined });
}

/** Opens the dialog; `to` = a remote folder to test against (From becomes this computer). */
export function openSpeedTest(to?: { account: string; bucket: string; cwd: string }) {
  const d = dlg();
  if (!running) {
    q("#st-msg").textContent = "";
    if (to) {
      ends.a = defaultEnd(null);
      ends.b = { account: to.account, bucket: to.bucket, prefix: to.cwd };
    } else restore();
    changed();
    setState(shown ? "done" : "setup");
  }
  drawCount();
  showTab("run");
  if (!d.open) d.showModal();
}

/** The last setup, as long as its accounts still exist. */
function restore() {
  let s: { a?: End; b?: End; size?: Size; both?: boolean } = {};
  try {
    s = JSON.parse(store.get(SETUP) ?? "{}");
  } catch {
    /* none */
  }
  const ok = (e?: End) => !!e && (!e.account || !!profileOf(e.account));
  if (ok(s.a) && ok(s.b) && (s.a!.account || s.b!.account)) {
    ends.a = s.a!;
    ends.b = s.b!;
  } else if (!ends.a.account && !ends.b.account) {
    ends.a = defaultEnd(null);
    ends.b = defaultEnd(remotes.find((r) => r.account)?.account ?? app.settings.profiles[0]?.id ?? null);
  }
  if (s.size && s.size in SIZES) size = s.size;
  if (typeof s.both === "boolean") both = s.both;
}

// ---------- running ----------

async function start(again?: Run) {
  if (running) return;
  if (again) {
    ends.a = { ...again.a };
    ends.b = { ...again.b };
    size = again.size in SIZES ? again.size : "standard";
    both = again.both;
    changed();
    showTab("run");
  }
  const a = { ...ends.a };
  const b = { ...ends.b };
  const msg = q("#st-msg");
  msg.textContent = "";
  setState("setup");
  if (!a.account && !b.account) return void (msg.textContent = "Pick a remote on at least one side.");
  if (JSON.stringify(a) === JSON.stringify(b)) return void (msg.textContent = "Pick two different places.");
  for (const e of [a, b]) {
    const p = profileOf(e.account);
    if (p && hasContainers(p) && !e.bucket) return void (msg.textContent = `Pick a bucket for ${p.name}.`);
    // Single-container accounts (WebDAV, drives) use their one container.
    if (p && !hasContainers(p)) e.bucket = (await bucketsOf(p).catch(() => []))[0]?.name ?? e.bucket;
  }
  const run: Run = {
    id: `st-${Date.now()}`,
    at: Date.now(),
    a,
    b,
    aName: endName(a),
    bName: endName(b),
    size,
    both,
    results: [],
    notes: [],
  };
  const { bigMb, smallCount, smallKb } = SIZES[size];
  running = run;
  setRunning(true);
  drawLive(null);
  try {
    await invoke("speed_test", {
      id: run.id,
      a: { name: run.aName, ...a },
      b: { name: run.bName, ...b },
      plan: { bigMb, smallCount, smallKb, both: run.both },
    });
  } catch (e) {
    running = null;
    setRunning(false);
    setState("setup");
    msg.textContent = String(e);
  }
}

function setRunning(on: boolean) {
  q(".st").classList.toggle("busy", on);
  $("btn-speed").classList.toggle("run", on);
  $("btn-speed").title = on ? "Speed test: running" : "Speed test";
  if (on) setState("run");
}

// ---------- numbers ----------

const speed = (m?: Measure) => (m && m.secs > 0 ? m.bytes / m.secs : 0);
const mbps = (bps: number) => bps / 1e6;
const fmtMb = (bps: number) => {
  const v = mbps(bps);
  return v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
};
const secs = (s: number) => (s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`);

// ---------- the gauge ----------

// A 240° arc, log scale from 1 MB/s to 1 GB/s; the needle and the filled arc follow the speed.
const G = { r: 96, cx: 150, cy: 112, a0: (Math.PI * 5) / 6, a1: (Math.PI * 13) / 6 };
const GLEN = G.r * (G.a1 - G.a0);
const at = (a: number, r = G.r) => [G.cx + r * Math.cos(a), G.cy + r * Math.sin(a)].map((n) => n.toFixed(1));

function gaugeSvg() {
  const [x0, y0] = at(G.a0);
  const [x1, y1] = at(G.a1);
  const arc = `M${x0} ${y0} A${G.r} ${G.r} 0 1 1 ${x1} ${y1}`;
  const ticks = (
    [
      ["1", 0],
      ["10", 1 / 3],
      ["100", 2 / 3],
      ["1 GB/s", 1],
    ] as const
  )
    .map(([t, p]) => {
      const [x, y] = at(G.a0 + (G.a1 - G.a0) * p, G.r + 18);
      return `<text x="${x}" y="${Number(y) + 3}" text-anchor="middle">${t}</text>`;
    })
    .join("");
  const [nx, ny] = at(-Math.PI / 2, G.r - 30); // straight up; rotated to the value
  return `<svg viewBox="0 0 300 196" width="300" height="196">
    <path class="g-track" d="${arc}"/><path class="g-val" id="st-arc" d="${arc}" stroke-dasharray="0 ${GLEN.toFixed(1)}"/>${ticks}
    <g class="g-needle" id="st-needle"><line x1="${G.cx}" y1="${G.cy}" x2="${nx}" y2="${ny}"/><circle cx="${G.cx}" cy="${G.cy}" r="6"/></g>
  </svg>`;
}

function setGauge(bps: number) {
  const p = bps > 0 ? Math.max(0, Math.min(1, Math.log10(Math.max(1, mbps(bps))) / 3)) : 0;
  q("#st-arc").setAttribute("stroke-dasharray", `${(GLEN * p).toFixed(1)} ${GLEN.toFixed(1)}`);
  const deg = ((G.a0 + (G.a1 - G.a0) * p) * 180) / Math.PI + 90; // the needle is drawn pointing up
  q("#st-needle").style.transform = `rotate(${deg.toFixed(1)}deg)`;
  q("#st-speed").textContent = bps > 0 ? fmtMb(bps) : "–";
}

// ---------- live ----------

type Step = { key: string; label: string; icon: string };
function stepsOf(r: Run): Step[] {
  const s: Step[] = [{ key: "latency", label: "Response", icon: "clock" }];
  for (const t of ["large", "small"] as const) {
    s.push({
      key: `${t}:${r.aName} → ${r.bName}`,
      label: t === "large" ? "Large →" : "Small →",
      icon: t === "large" ? "doc" : "grid",
    });
    if (r.both)
      s.push({
        key: `${t}:${r.bName} → ${r.aName}`,
        label: t === "large" ? "Large ←" : "Small ←",
        icon: t === "large" ? "doc" : "grid",
      });
  }
  s.push({ key: "cleanup", label: "Clean up", icon: "trash" });
  return s;
}
/** Which step a backend phase belongs to ("One large file: A → B", "Response time: …", "Cleaning up…"). */
function stepOfPhase(phase: string) {
  const m = /^(One large file|Many small files): (.*)$/.exec(phase);
  if (m) return `${m[1].startsWith("One") ? "large" : "small"}:${m[2]}`;
  if (phase.startsWith("Response time")) return "latency";
  if (phase.startsWith("Cleaning") || phase.startsWith("Checking")) return "cleanup";
  return "";
}

function drawLive(e: SpeedEvent | null) {
  const r = running;
  if (!r) return;
  const phase = e?.phase || "Starting…";
  if (phase !== stepPhase) {
    stepPhase = phase;
    stepAt = performance.now();
  }
  const cur = stepOfPhase(phase);
  const measuring = cur.startsWith("large:") || cur.startsWith("small:");
  // Copies between two remotes count each byte twice (read + write); show the transfer speed.
  const weight = r.a.account && r.b.account ? 2 : 1;
  const el = (performance.now() - stepAt) / 1000;
  const live = measuring && e && e.done > 0 && el > 0.2 ? e.done / weight / el : 0;
  const last = e?.results.filter((m) => m.test !== "latency").at(-1);
  setGauge(live || speed(last));
  const back = cur.includes(`:${r.bName} → `);
  q("#st-now-ico").innerHTML = icon(
    cur === "latency" ? "clock" : cur === "cleanup" ? "trash" : back ? "arrowLeft" : "arrowRight",
  );
  q("#st-phase").textContent = e?.total
    ? `${phase} · ${fmtSize(e.done / weight)} of ${fmtSize(e.total / weight)}`
    : phase;
  q<HTMLElement>("#st-bar").style.width = `${e?.total ? Math.min(100, (e.done / e.total) * 100) : 0}%`;
  // The track's dots run fast the way data is going now.
  q(".st-track").classList.toggle("go-back", measuring && back);
  const done = (k: string) =>
    k === "latency"
      ? !!e?.results.some((m) => m.test === "latency") && cur !== "latency"
      : k === "cleanup"
        ? false
        : !!e?.results.some((m) => `${m.test}:${m.route}` === k);
  q("#st-steps").innerHTML = stepsOf(r)
    .map((s) => {
      const m = e?.results.filter((x) =>
        s.key === "latency" ? x.test === "latency" : `${x.test}:${x.route}` === s.key,
      );
      const val =
        s.key === "latency" && m?.length
          ? `${Math.round(Math.max(...m.map((x) => x.secs)) * 1000)} ms`
          : m?.[0]
            ? s.key.startsWith("large")
              ? `${fmtMb(speed(m[0]))} MB/s`
              : `${(m[0].files / m[0].secs).toFixed(0)}/s`
            : "";
      const st = done(s.key) ? "ok" : s.key === cur ? "now" : "";
      return `<span class="st-step ${st}"><span class="d">${icon(st === "ok" ? "check" : s.icon)}</span>${esc(s.label)}${val ? ` <b>${esc(val)}</b>` : ""}</span>`;
    })
    .join("");
}

// ---------- results ----------

/** A run's results as cards: one per direction, the large file in MB/s and the small files in files/s,
 * each with a bar against the faster direction; ★ when it beats every earlier run of the same route. */
function cards(r: Run, earlier: Run[]) {
  const routes = [`${r.aName} → ${r.bName}`, `${r.bName} → ${r.aName}`].filter((x) =>
    r.results.some((m) => m.route === x && m.test !== "latency"),
  );
  const large = (route: string) => r.results.find((m) => m.route === route && m.test === "large");
  const small = (route: string) => r.results.find((m) => m.route === route && m.test === "small");
  const fps = (m?: Measure) => (m && m.secs > 0 ? m.files / m.secs : 0);
  const topL = Math.max(0, ...routes.map((x) => speed(large(x))));
  const topS = Math.max(0, ...routes.map((x) => fps(small(x))));
  const bestBefore = (route: string) =>
    Math.max(0, ...earlier.flatMap((h) => h.results.filter((m) => m.route === route && m.test === "large").map(speed)));
  const endIcon = (name: string) => {
    const e = name === r.aName ? r.a : r.b;
    const p = profileOf(e.account);
    return p
      ? `<span class="st-dot" style="${accountColorVars(p)}"></span>`
      : `<span class="st-dot here">${icon("laptop")}</span>`;
  };
  const metric = (ic: string, v: string, unit: string, w: number, note: string) =>
    `<div class="st-m"><span class="st-mic">${icon(ic)}</span><b>${v}<small>${unit}</small></b><em>${esc(note)}</em><span class="st-mbar"><i style="width:${Math.max(3, w).toFixed(1)}%"></i></span></div>`;
  const body = routes
    .map((route) => {
      const [from, to] = route.split(" → ");
      const L = large(route);
      const S = small(route);
      const best = L && earlier.length > 0 && speed(L) > bestBefore(route);
      return `<div class="st-card">
        <h5>${endIcon(from)}${icon("arrowRight")}${endIcon(to)}<span class="st-cr" title="${esc(route)}">${esc(to)}</span>${best ? `<span class="st-best">${icon("star")}best so far</span>` : ""}</h5>
        ${L ? metric("doc", fmtMb(speed(L)), "MB/s", topL ? (speed(L) / topL) * 100 : 0, `${fmtSize(L.bytes)} in ${secs(L.secs)}`) : ""}
        ${S ? metric("grid", fps(S).toFixed(fps(S) < 10 ? 1 : 0), "files/s", topS ? (fps(S) / topS) * 100 : 0, `${S.files} files · ${fmtSize(speed(S))}/s`) : ""}
      </div>`;
    })
    .join("");
  const lat = r.results.filter((m) => m.test === "latency");
  return `${body ? `<div class="st-cards">${body}</div>` : ""}${
    lat.length
      ? `<p class="st-lat">${icon("clock")}Response ${lat.map((m) => `<span class="st-chip">${esc(m.route)} <b>${Math.round(m.secs * 1000)} ms</b></span>`).join("")}</p>`
      : ""
  }${
    r.error
      ? `<p class="st-note warn">${icon("alert")}${esc(r.error === "cancelled" ? "Cancelled; test files removed." : r.error)}</p>`
      : ""
  }${r.notes.map((n) => `<p class="st-note${n.startsWith("Couldn't") ? " warn" : ""}">${icon(n.startsWith("Couldn't") ? "alert" : "check")}${esc(n)}</p>`).join("")}`;
}

function drawDone(r: Run) {
  shown = r;
  const earlier = history().filter((h) => h.id !== r.id && h.at < r.at);
  const saved = r.results.length || (r.error && r.error !== "cancelled");
  q("#st-done").innerHTML = `${cards(r, earlier)}
    <div class="st-acts">${saved ? `<span class="st-saved">${icon("check")}Saved to History</span>` : ""}<span class="spacer"></span>
      <button type="button" class="st-pill" data-setup>${icon("sliders")}Change</button>
      <button type="button" class="st-pill" data-history>${icon("history")}History</button>
      <button type="button" class="st-pill primary" data-again>${icon("refresh")}Run again</button></div>`;
  setState("done");
}

// ---------- history ----------

function drawCount() {
  const n = history().length;
  q(".st-count").textContent = n ? String(n) : "";
}

const failedCleanup = (r: Run) => r.notes.some((n) => n.startsWith("Couldn't"));

function drawHistory() {
  const all = history();
  const pairs = [...new Set(all.map(pairKey))];
  if (filter && !pairs.includes(filter)) filter = "";
  q("#st-chips").innerHTML =
    pairs.length > 1
      ? [`<button type="button" class="st-fc${filter ? "" : " on"}" data-filter="">All routes</button>`]
          .concat(
            pairs.map(
              (k) =>
                `<button type="button" class="st-fc${k === filter ? " on" : ""}" data-filter="${esc(k)}" title="${esc(k)}">${esc(k)}</button>`,
            ),
          )
          .join("")
      : "";
  q("#st-chips").hidden = pairs.length < 2;
  q<HTMLElement>("[data-clear]").hidden = !all.length;
  const runs = filter ? all.filter((r) => pairKey(r) === filter) : all;
  const list = q("#st-list");
  if (!runs.length) {
    list.innerHTML = `<div class="st-empty">${icon("history")}<b>No runs yet</b><small>Each run is kept here, on this computer, so you can compare services.</small></div>`;
    return;
  }
  const larges = runs.flatMap((r) => r.results.filter((m) => m.test === "large").map(speed));
  const best = Math.max(0, ...larges);
  const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const cell = (m?: Measure) =>
    m
      ? `<span class="st-hv${best > 0 && speed(m) >= best ? " best" : ""}">${best > 0 && speed(m) >= best ? icon("star") : ""}${fmtMb(speed(m))} MB/s<i style="--w:${best ? ((speed(m) / best) * 100).toFixed(1) : 0}%"></i></span>`
      : `<span class="st-hv none">–</span>`;
  const mini = (r: Run) => {
    const one = (e: End) => {
      const p = profileOf(e.account);
      return p
        ? `<span class="st-ma acc" style="${accountColorVars(p)}">${icon(hasContainers(p) ? "bucket" : "cloud")}</span>`
        : `<span class="st-ma">${icon("laptop")}</span>`;
    };
    return `<span class="st-mini">${one(r.a)}${icon(r.both ? "swap" : "arrowRight")}${one(r.b)}</span>`;
  };
  list.innerHTML =
    `<div class="st-hrow st-hhead"><span>Route</span><span>There</span><span>Back</span><span>Response</span><span></span></div>` +
    runs
      .map((r) => {
        const there = r.results.find((m) => m.test === "large" && m.route === `${r.aName} → ${r.bName}`);
        const back = r.results.find((m) => m.test === "large" && m.route === `${r.bName} → ${r.aName}`);
        const lat = r.results.filter((m) => m.test === "latency");
        const warn = !!r.error || failedCleanup(r);
        const expanded = open.has(r.id);
        const earlier = all.filter((h) => h.at < r.at && pairKey(h) === pairKey(r));
        const detail = expanded
          ? `<div class="st-detail">${cards(r, earlier)}<div class="st-acts"><small class="st-meta">${esc(SIZES[r.size] ? `${SIZES[r.size].title} · ${SIZES[r.size].big} · ${SIZES[r.size].n} small files` : "")}${r.both ? " · both ways" : ""}</small><span class="spacer"></span><button type="button" class="st-pill" data-remove>${icon("trash")}Remove</button><button type="button" class="st-pill" data-again>${icon("refresh")}Run again</button></div></div>`
          : "";
        return `<div class="st-item${expanded ? " open" : ""}" data-id="${esc(r.id)}">
        <button type="button" class="st-hrow st-sum" aria-expanded="${expanded}">
          <span class="st-hroute">${mini(r)}<span><b title="${esc(`${r.aName} ${r.both ? "⇄" : "→"} ${r.bName}`)}">${esc(r.a.account ? r.aName : r.bName)}</b><small>${esc(when(r.at))} · ${SIZES[r.size]?.title ?? ""}</small></span></span>
          ${cell(there)}${r.both ? cell(back) : `<span class="st-hv none">–</span>`}
          <span class="st-hl">${lat.length ? `${Math.round(Math.max(...lat.map((m) => m.secs)) * 1000)} ms` : "–"}</span>
          <span class="st-flag ${warn ? "warn" : "ok"}" title="${warn ? "Something went wrong: open for details" : "Test files removed"}">${icon(warn ? "alert" : "check")}</span>
        </button>${detail}
      </div>`;
      })
      .join("");
}

function onHistoryClick(ev: Event) {
  const t = ev.target as HTMLElement;
  const item = t.closest<HTMLElement>(".st-item");
  if (!item) return;
  const id = item.dataset.id!;
  const run = history().find((r) => r.id === id);
  if (t.closest("[data-remove]")) {
    saveHistory(history().filter((r) => r.id !== id));
    drawCount();
    return drawHistory();
  }
  if (t.closest("[data-again]") && run) return void start(run);
  if (t.closest(".st-sum")) {
    if (open.has(id)) open.delete(id);
    else open.add(id);
    drawHistory();
  }
}

export function setupSpeedTest() {
  const btn = $("btn-speed");
  btn.onclick = () => openSpeedTest();
  const show = () => (btn.hidden = !canSpeedTest());
  window.addEventListener("settings-loaded", show);
  show();
  listen<SpeedEvent>("speedtest", (ev) => {
    const e = ev.payload;
    if (!running || e.id !== running.id) return;
    drawLive(e);
    if (!e.finished) return;
    const run: Run = { ...running, results: e.results, notes: e.notes, error: e.error ?? undefined };
    running = null;
    setRunning(false);
    if (e.results.length || (e.error && e.error !== "cancelled")) {
      saveHistory([run, ...history()]);
      drawCount();
    }
    if (e.error === "cancelled" && !e.results.length) setState("setup");
    else drawDone(run);
  }).catch(fail);
}

/** For the top bar, ⌘K and menus: is there a remote to test? */
export const canSpeedTest = () => app.settings.profiles.length > 0;
