// Transfers UI, driven by `"job"` events from the backend (src-tauri/src/jobs.rs):
// - the transfer ring (#hub, v2 K7): one progress ring in the middle of the tab row while anything
//   runs, failed or waits to resume. Hover (~300 ms) or click opens the transfers panel (#activity)
//   from the ring's center and greys the panes below; each job there shows its route, and a click
//   on either end opens that folder in its pane (what the old lanes did);
// - the transfer beam (#beam): an animated arc from the source pane to the destination's path bar
//   while the panes show both folders, and a pulsing ring on the destination crumb.

import { invoke } from "./ipc";
import { dropBucket } from "./listcache";
import { listen } from "@tauri-apps/api/event";
import { icon } from "./icons";
import { local, remotes } from "./panes";
import { openRemote } from "./settings";
import { profileOf } from "./state";
import { accountColorVars } from "./colors";
import { expand, expandedSide } from "./tabs";
import type { Pane } from "./pane";
import type { JobEvent, PendingJob } from "./types";
import { $, esc, fail, fmtSize, plural, toast } from "./util";

type JobView = JobEvent & { speed: number; lastBytes: number; lastAt: number; endedAt?: number; was?: number };

const jobs = new Map<string, JobView>();
const HIDE_AFTER = 4000; // ms the ring shows ✓ after the last transfer finishes
const KEEP_DONE = 10 * 60_000; // finished (not failed) jobs leave the panel after 10 minutes

/** Transfers still running (the updater asks before restarting over them). */
export const activeJobCount = () => [...jobs.values()].filter((j) => j.status === "running").length;

/** Jobs that work on items inside one remote (delete, move, duplicate): counted in items, not
 * bytes, and nothing moves between panes (no beam). */
const ITEM_JOBS: Record<string, [doing: string, done: string]> = {
  delete: ["Deleting", "Deleted"],
  ldelete: ["Deleting", "Deleted"],
  move: ["Moving", "Moved"],
  dup: ["Duplicating", "Duplicated"],
};
const isItemJob = (j: { kind: string }) => j.kind in ITEM_JOBS;
/** Jobs that make something next to their items (zip, unzip, a smaller video): no beam. */
const isInPlace = (j: { kind: string }) => ["zip", "unzip", "video"].includes(j.kind);
const pct = (j: JobView) => {
  const [done, total] = isItemJob(j) ? [j.files_done, j.files_total] : [j.bytes_done, j.bytes_total];
  return total ? (done / total) * 100 : j.status === "done" ? 100 : 0;
};
const ICON: Record<string, string> = {
  backup: "archive",
  up: "arrowUp",
  down: "arrowDown",
  copy: "arrowRight",
  delete: "trash",
  move: "folder",
  dup: "copy",
  zip: "archive",
  unzip: "archive",
  video: "film",
  sync: "refresh",
  lcopy: "copy",
  lmove: "folder",
  ldelete: "trash",
};
/** Copies and moves on this computer (design F2): both ends are local folders. */
const isLocalJob = (j: { kind: string }) => j.kind === "lcopy" || j.kind === "lmove" || j.kind === "ldelete";
/** A video being made smaller; a remote one is also downloaded and uploaded. */
function videoLine(j: JobView) {
  if (j.status === "done")
    return j.was && j.made_size ? `${fmtSize(j.was)} → ${fmtSize(j.made_size)}` : `Done · ${fmtSize(j.made_size ?? 0)}`;
  if (j.status !== "running") return j.status === "cancelled" ? "Cancelled" : "Failed";
  if (j.step === "wait") return "Waiting for the video before it";
  const n = { get: 1, make: 2, put: 3 }[j.step ?? "get"];
  const what = { get: "downloading", make: "making it smaller", put: "uploading" }[j.step ?? "get"];
  const head = j.account ? `Step ${n} of 3, ${what}` : "Making it smaller";
  if (j.paused) return `Paused · ${head}`;
  if (j.step !== "make") return `${head} · ${fmtSize(j.bytes_done)} of ${fmtSize(j.bytes_total)}`;
  const left = j.speed > 0 ? Math.ceil((j.bytes_total - j.bytes_done) / j.speed) : 0;
  const time = !left ? "" : left < 90 ? ` · ${left} s left` : ` · ${Math.round(left / 60)} min left`;
  return `${head} · ${Math.floor(pct(j))}%${time}`;
}
const numbersOf = (j: JobView) => {
  if (j.kind === "video") return videoLine(j);
  if (isItemJob(j)) {
    const [doing, done] = ITEM_JOBS[j.kind];
    if (j.status === "running")
      return j.files_total
        ? `${doing} · ${j.files_done.toLocaleString()} / ${plural(j.files_total, "item")}`
        : "Finding items…";
    if (j.status === "done") return `${done} · ${plural(j.files_total, "item")}`;
    return j.status === "cancelled" ? `Stopped · ${j.files_done.toLocaleString()} done` : "Failed";
  }
  // An iPhone backup: the device only says how far along it is, so the total is an estimate.
  if (j.kind === "backup" && j.status === "running")
    return j.bytes_done
      ? `${fmtSize(j.bytes_done)}${j.bytes_total ? ` of ~${fmtSize(j.bytes_total)}` : ""}${j.speed > 0 ? ` · ${fmtSize(j.speed)}/s` : ""}`
      : "Waiting for the iPhone… enter its passcode if it asks";
  if (j.status === "running" && j.paused) return `Paused · ${fmtSize(j.bytes_done)} / ${fmtSize(j.bytes_total)}`;
  return j.status === "running"
    ? j.files_total
      ? `${fmtSize(j.bytes_done)} / ${fmtSize(j.bytes_total)}${j.speed > 0 ? ` · ${fmtSize(j.speed)}/s` : ""}`
      : "Preparing…"
    : j.status === "done"
      ? `Done · ${plural(j.files_done, "file")}`
      : j.status === "cancelled"
        ? "Cancelled"
        : "Failed";
};

/** Pause / resume for a running transfer. */
const pauseBtn = (j: JobView) =>
  j.status === "running" &&
  !isItemJob(j) &&
  (!isInPlace(j) || (j.kind === "video" && j.step !== "wait")) &&
  j.kind !== "backup"
    ? `<button class="ib" data-pause="${j.id}" data-on="${!j.paused}" title="${j.paused ? "Resume" : "Pause"}" aria-label="${j.paused ? "Resume" : "Pause"} transfer">${icon(j.paused ? "play" : "pause")}</button>`
    : "";

// ---------- interrupted transfers ----------

let interrupted: PendingJob[] = [];

function renderResume() {
  const box = $("act-resume");
  box.hidden = !interrupted.length;
  if (!interrupted.length) return;
  const n = interrupted.length;
  box.innerHTML = `<div class="resume-text"><b>${n === 1 ? "A transfer" : `${n} transfers`} didn't finish</b>
      <small>${esc(interrupted.map((p) => p.label).join(", "))}</small></div>
    <button data-resume-all="1" class="primary">Resume</button>
    <button data-resume-dismiss="1">Dismiss</button>`;
}

/** At startup: offer to resume transfers the app was closed (or crashed) in the middle of. */
export async function checkInterrupted() {
  interrupted = await invoke<PendingJob[]>("interrupted_jobs").catch(() => []);
  // Nothing else says so at launch: open the panel once so the Resume question is seen.
  if (interrupted.length) pinned = true;
  scheduleRender();
}

// ---------- the transfer ring ----------

const RING_C = 2 * Math.PI * 10; // the ring's circumference (r = 10 in a 24 × 24 box)

/** The ring's look: state, overall %, the icon in its middle and the words beside it. */
function ringState(all: JobView[]) {
  const running = all.filter((j) => j.status === "running");
  const failed = all.filter((j) => j.status === "error");
  // Overall progress by bytes (item jobs by items), over what's still running.
  let done = 0;
  let total = 0;
  for (const j of running) {
    const [d, t] = isItemJob(j) ? [j.files_done, j.files_total] : [j.bytes_done, j.bytes_total];
    done += d;
    total += t;
  }
  const p = total ? (done / total) * 100 : 0;
  const pctTxt = `${Math.floor(p)}%`;
  if (failed.length) return { st: "err", pct: running.length ? p : 100, ico: "x", txt: `${failed.length} failed` };
  if (running.length) {
    if (running.every((j) => j.paused)) return { st: "paused", pct: p, ico: "pause", txt: "Paused" };
    const kinds = new Set(running.map((j) => j.kind));
    const ico =
      kinds.size === 1
        ? (ICON[running[0].kind] ?? "arrowDown")
        : [...kinds].every((k) => k === "up" || k === "down")
          ? "swap"
          : "refresh";
    return { st: "running", pct: p, ico, txt: running.length > 1 ? `${running.length} · ${pctTxt}` : pctTxt };
  }
  if (interrupted.length) return { st: "warn", pct: 100, ico: "alert", txt: `${interrupted.length} to resume` };
  return { st: "done", pct: 100, ico: "check", txt: "Done" };
}

const ringHtml = (st: string, pct: number, ico: string) =>
  `<span class="ring ${st}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle class="t" cx="12" cy="12" r="10"/><circle class="a" cx="12" cy="12" r="10" stroke-dasharray="${((RING_C * Math.min(100, pct)) / 100).toFixed(1)} ${RING_C.toFixed(1)}"/></svg><span class="ring-ico">${icon(ico)}</span></span>`;

let hideTimer = 0;
/** The ring stays until this time after everything finished (then hides, unless the panel is open). */
let showUntil = 0;

function renderHub() {
  const now = Date.now();
  // Finished jobs leave after a while; failed ones stay until retried or dismissed.
  for (const [id, j] of jobs)
    if ((j.status === "done" || j.status === "cancelled") && j.endedAt && now - j.endedAt > KEEP_DONE) jobs.delete(id);
  const all = [...jobs.values()].reverse(); // newest first
  renderResume();
  const st = ringState(all);
  const busy = st.st === "running" || st.st === "paused" || st.st === "err" || st.st === "warn";
  const hub = $("hub");
  clearTimeout(hideTimer);
  const show = busy || now < showUntil || isOpen();
  hub.hidden = !show;
  if (!show) return closePanel(true);
  if (!busy && !isOpen()) hideTimer = window.setTimeout(scheduleRender, Math.max(0, showUntil - now) + 20);
  hub.className = `hub ${st.st}`;
  hub.innerHTML = `${ringHtml(st.st, st.pct, st.ico)}<span class="hub-n">${esc(st.txt)}</span>`;
  hub.title = `Transfers: ${st.txt}`;
  if (isOpen()) renderList(all);
}

/** One end of a job's route; a click opens that folder in its pane. */
type Place = { local?: string; account?: string; bucket?: string; prefix?: string };

const placeHtml = (pl: Place, i: number) => {
  if (pl.local != null)
    return `<button class="jp" data-place="${i}" title="Show in This computer">${icon("desktop")}<span><bdi>${esc(pl.local)}</bdi></span></button>`;
  const prof = profileOf(pl.account ?? null);
  const name = prof?.name ?? "Remote";
  const where = `${pl.bucket ?? ""}${pl.bucket && pl.prefix ? "/" : ""}${pl.prefix ?? ""}`;
  return `<button class="jp acc" data-place="${i}" title="Show in ${esc(name)}" style="${prof ? accountColorVars(prof) : ""}"><i class="jp-dot"></i><span><bdi>${esc(name)}${where ? ` · ${esc(where)}` : ""}</bdi></span></button>`;
};

/** A job's route: [from, to] (to may be missing for jobs that work in one place). */
function route(j: JobView): [Place, Place?] {
  const remote = { account: j.account ?? undefined, bucket: j.bucket ?? undefined, prefix: j.prefix ?? undefined };
  if (j.kind === "ldelete") return [{ local: j.local_dir ?? "" }];
  if (isItemJob(j)) return [remote];
  if (isInPlace(j)) return [j.account ? remote : { local: j.local_dir ?? "" }];
  if (j.kind === "up") return [{ local: j.src_dir ?? "" }, remote];
  if (j.kind === "down") return [remote, { local: j.local_dir ?? "" }];
  if (j.kind === "backup") return [remote, { local: j.local_dir ?? "" }];
  if (j.kind === "sync") return [{ local: j.local_dir ?? "" }, remote];
  if (isLocalJob(j)) return [{ local: j.src_dir ?? "" }, { local: j.local_dir ?? "" }];
  return [
    { account: j.src_account ?? undefined, bucket: j.src_bucket ?? undefined, prefix: j.src_dir ?? undefined },
    remote,
  ];
}

/** Where each place button of the open panel goes (data-place index → place). */
let placeBtns: Place[] = [];

function openPlace(pl: Place) {
  closePanel();
  if (pl.local != null) {
    if (expandedSide() === "remote") expand("");
    local.go(pl.local);
    return;
  }
  if (expandedSide() === "local") expand("");
  if (pl.account && pl.bucket != null) openRemote(pl.account, pl.bucket, pl.prefix ?? "");
}

function renderList(all: JobView[]) {
  placeBtns = [];
  const running = all.filter((j) => j.status === "running");
  const sum = [
    running.filter((j) => !j.paused).length && `${running.filter((j) => !j.paused).length} running`,
    running.filter((j) => j.paused).length && `${running.filter((j) => j.paused).length} paused`,
    all.filter((j) => j.status === "error").length && `${all.filter((j) => j.status === "error").length} failed`,
  ].filter(Boolean);
  $("jobs-sum").textContent = sum.join(" · ") || (all.length ? "All done" : "");
  $("jobs-pause-all").hidden = !running.some((j) => !j.paused && !!pauseBtn(j));
  $("jobs-clear").hidden = !all.some((j) => j.status !== "running");
  $("jobs-list").innerHTML =
    all
      .map((j) => {
        const st = j.status === "error" ? "err" : j.status === "running" ? (j.paused ? "paused" : "running") : "done";
        const ico =
          j.status === "error"
            ? "x"
            : j.status === "running"
              ? j.paused
                ? "pause"
                : (ICON[j.kind] ?? "arrowDown")
              : j.status === "done"
                ? "check"
                : "x";
        const err = j.error ? `<div class="meta err">${esc(j.error)}</div>` : "";
        const ctl =
          j.status === "running"
            ? `${pauseBtn(j)}<button class="ib" data-cancel="${j.id}" title="Cancel" aria-label="Cancel">${icon("x")}</button>`
            : `${j.kind === "down" && j.dest && j.files_done ? `<button class="t" data-reveal="${esc(j.dest)}">Show</button>` : ""}<button class="ib" data-forget="${j.id}" title="Remove from the list" aria-label="Remove from the list">${icon("x")}</button>`;
        const files =
          j.status === "running" && j.files_total && !isItemJob(j) && j.kind !== "video"
            ? `${j.files_done.toLocaleString()} / ${plural(j.files_total, "file")} · `
            : "";
        const [from, to] = route(j);
        const places = [from, to].filter(Boolean) as Place[];
        const btns = places.map((pl) => placeHtml(pl, placeBtns.push(pl) - 1));
        const routeHtml =
          btns.length === 2
            ? `${btns[0]}<span class="jr-to">${icon(j.kind === "sync" ? "swap" : "arrowRight")}</span>${btns[1]}`
            : `<span class="jr-in">in</span>${btns[0]}`;
        return `<div class="job ${j.status}${j.paused ? " paused" : ""}">
          ${ringHtml(st, pct(j), ico)}
          <div class="jh"><b>${esc(j.label)}</b><span class="meta">${files}${esc(numbersOf(j))}</span></div>
          <span class="ctl">${ctl}</span>
          <div class="jr">${routeHtml}</div>
          <div class="bar2"><i style="width:${pct(j).toFixed(1)}%"></i></div>${err}
        </div>`;
      })
      .join("") || `<div class="jobs-none">No transfers</div>`;
}

// ---------- opening the panel ----------
//
// Hover the ring ~300 ms to peek (leaving closes it again), click to pin it open until a click
// outside or Esc. Open, the panes below sit behind a light frosted veil (look, don't touch) and
// the tab row stays clear.

let peek = false;
let pinned = false;
let hoverTimer = 0;

const isOpen = () => peek || pinned;

function applyOpen() {
  const open = isOpen() && !$("hub").hidden;
  $("activity").hidden = !open;
  $("hub-dim").hidden = !open;
  document.body.classList.toggle("hub-open", open);
  $("hub").setAttribute("aria-expanded", String(open));
  if (open) renderList([...jobs.values()].reverse());
}

function closePanel(quiet = false) {
  if (!peek && !pinned) return;
  peek = pinned = false;
  if (!quiet) scheduleRender();
  applyOpen();
}

/** The ring sits over the line between the two panes (the window's middle when one side fills
 * it), moved only as far as the tabs on either side leave room. Before, it centered in the space
 * left between the tabs, so it drifted with their widths. */
function placeHub() {
  const hub = $("hub");
  const mid = hub.parentElement!;
  if (hub.hidden) return;
  const m = mid.getBoundingClientRect();
  const s = document.querySelector<HTMLElement>(".splitter")?.getBoundingClientRect();
  const want = s && s.width ? s.left + s.width / 2 : window.innerWidth / 2;
  const half = hub.offsetWidth / 2 + 8;
  const x = m.width >= 2 * half ? Math.min(Math.max(want, m.left + half), m.right - half) : m.left + m.width / 2;
  mid.style.setProperty("--hub-dx", `${Math.round(x - (m.left + m.width / 2))}px`);
}

function setupPanel() {
  const hub = $("hub");
  const panel = $("activity");
  // Panes resized (splitter, a side expanded, the window), tabs or the ring changed width.
  const ro = new ResizeObserver(() => placeHub());
  for (const el of [$("pane-local"), $("tabs"), hub]) ro.observe(el);
  const enter = () => {
    clearTimeout(hoverTimer);
    if (!isOpen()) hoverTimer = window.setTimeout(() => ((peek = true), applyOpen()), 300);
  };
  const leave = () => {
    clearTimeout(hoverTimer);
    if (pinned) return;
    hoverTimer = window.setTimeout(() => {
      peek = false;
      applyOpen();
    }, 220);
  };
  for (const el of [hub, panel]) {
    el.addEventListener("mouseenter", enter);
    el.addEventListener("mouseleave", leave);
  }
  hub.addEventListener("click", () => {
    clearTimeout(hoverTimer);
    pinned = !pinned;
    peek = false;
    applyOpen();
  });
  $("hub-dim").addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    closePanel();
  });
  document.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key === "Escape" && isOpen()) {
        ev.stopPropagation();
        closePanel();
      }
    },
    true,
  );
}

// ---------- transfer beam ----------
//
// The beam only connects things that are on screen: the source and destination must each be shown
// by a pane (a remote view on the job's account + bucket, not connecting or failed). Otherwise it
// fades out, rather than pointing into a view that now shows another account. Its ends glide to new
// positions instead of jumping when panes scroll, switch or reload.

type Pt = { x: number; y: number };

/** The remote view showing `account` + `bucket` and ready (not connecting / failed), if any. */
const viewFor = (account: string | null | undefined, bucket: string | null | undefined) =>
  remotes.find((v) => v.account === account && v.bucket === bucket && !v.notice) ?? null;

const trimSlash = (p: string) => p.replace(/[\\/]+$/, "");
const same = (a: string | null | undefined, b: string | null | undefined) => trimSlash(a ?? "") === trimSlash(b ?? "");

/** Keys of the items each transfer carries (from `transfer()` in actions.ts): the beam starts at
 * them, never at whatever happens to be selected now. Jobs started elsewhere (Compare) have none. */
const jobItems = new Map<string, Set<string>>();

export function noteJobItems(id: string, keys: string[]) {
  const j = jobs.get(id);
  if (j && j.status !== "running") {
    // Already over (a quick delete can finish before its id comes back): un-dim right away.
    if (j.kind === "delete") for (const v of remotes) keys.forEach((k) => v.pending.delete(k));
    if (j.kind === "ldelete") return void (keys.forEach((k) => local.pending.delete(k)), local.load(true));
    return void remotes.forEach((v) => v.render());
  }
  jobItems.set(id, new Set(keys));
  scheduleRender();
}

/**
 * Start of the beam in `p`: the first of the job's rows that's in view. When they're scrolled
 * away, the list edge on their side (top or bottom); when unknown, the middle of the list.
 */
function anchorFrom(p: Pane, side: "left" | "right", keys: Set<string> | undefined): Pt {
  const box = p.list.getBoundingClientRect();
  const x = (r: DOMRect) => (side === "right" ? r.right - 24 : r.left + 24);
  const middle = { x: x(box), y: box.top + Math.min(box.height / 2, 160) };
  if (!keys?.size) return middle;
  const ids = p.view.flatMap((e, i) => (keys.has(e.key) ? [i] : []));
  if (!ids.length) return middle;
  // Rows in the DOM that are inside the list's viewport (the list is virtualized).
  const shown = [...p.list.querySelectorAll<HTMLElement>(".row")]
    .map((el) => ({ i: Number(el.dataset.i), r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.bottom > box.top + 2 && r.top < box.bottom - 2);
  const hit = shown.find(({ i }) => ids.includes(i));
  if (hit) return { x: x(hit.r), y: hit.r.top + hit.r.height / 2 };
  const first = shown.length ? Math.min(...shown.map((s) => s.i)) : 0;
  return { x: x(box), y: ids[0] < first ? box.top + 6 : box.bottom - 6 };
}

/**
 * Where the files land in `p`: the crumb of `dir` when the pane is in it or below it, the row of
 * the subfolder leading to it when the pane is above it, else the pane's first crumb (the bucket or
 * disk). `exact` = it's the destination folder itself (it gets the pulsing ring).
 */
function anchorTo(p: Pane, dir: string): { at: Pt; el: HTMLElement; exact: boolean } {
  const want = trimSlash(dir);
  // Folded levels (P2) are hidden: the beam aims at a crumb you can see, else "…".
  const crumbs = [...p.el.querySelectorAll<HTMLElement>(".crumb[data-p]")].filter((c) => !c.hidden);
  let el = crumbs.find((c) => trimSlash(c.dataset.p ?? "") === want);
  let exact = !!el;
  if (!el) {
    const here = trimSlash(p.cwd);
    const sep = p.isRemote ? "/" : want.includes("\\") ? "\\" : "/";
    if (want.startsWith(here ? here + sep : "")) {
      const next = (here ? here + sep : "") + want.slice(here ? here.length + 1 : 0).split(sep)[0];
      el =
        [...p.list.querySelectorAll<HTMLElement>(".row[data-dir]")].find(
          (r) => trimSlash(r.dataset.dir ?? "") === next,
        ) ?? undefined;
    }
  }
  el ??= crumbs[0] ?? p.q(".pathbar");
  const r = el.getBoundingClientRect();
  const isRow = el.classList.contains("row");
  return {
    at: isRow ? { x: r.left + 40, y: r.top + r.height / 2 } : { x: r.left + r.width / 2, y: r.bottom - 2 },
    el,
    exact,
  };
}

/** `dir` is `cwd` or inside it. */
function under(dir: string, cwd: string) {
  const d = trimSlash(dir);
  const c = trimSlash(cwd);
  return !c || d === c || d.startsWith(c + "/") || d.startsWith(c + "\\");
}

/**
 * Where the beam goes for job `j`, or null when the panes have left its folders (then it gets a
 * place in the ring's panel only): the source pane must show the source folder, and the destination pane
 * the destination folder or a folder above it (the beam then aims at the row leading into it).
 */
function placement(j: JobView): { from: Pane; to: Pane; dir: string } | null {
  if (isItemJob(j) || isInPlace(j) || isLocalJob(j) || j.kind === "backup" || j.kind === "sync") return null;
  let from: Pane | null, to: Pane | null, srcDir: string | null, dstDir: string | null;
  if (j.kind === "up") [from, to, srcDir, dstDir] = [local, viewFor(j.account, j.bucket), j.src_dir, j.prefix];
  else if (j.kind === "down") [from, to, srcDir, dstDir] = [viewFor(j.account, j.bucket), local, j.prefix, j.local_dir];
  else
    [from, to, srcDir, dstDir] = [
      viewFor(j.src_account, j.src_bucket),
      viewFor(j.account, j.bucket),
      j.src_dir,
      j.prefix,
    ];
  if (!from || !to || from === to || srcDir == null || dstDir == null) return null;
  if (!same(from.cwd, srcDir) || !under(dstDir, to.cwd)) return null;
  return { from, to, dir: dstDir };
}

// Current beam ends (relative to #panes) and the glide towards new ones.
let cur: [number, number, number, number] | null = null;
let glide = 0;

function drawPath([sx, sy, ex, ey]: [number, number, number, number]) {
  const dx = (ex - sx) * 0.5;
  const d = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${ex - dx} ${ey + 40}, ${ex} ${ey}`;
  $("beam")
    .querySelectorAll("path")
    .forEach((p) => {
      p.setAttribute("d", d);
      p.setAttribute("pathLength", "100");
    });
}

/** Moves the beam to `to` over ~200 ms (or at once when it was hidden or barely moves). */
function moveBeam(to: [number, number, number, number], wasOn: boolean) {
  clearInterval(glide);
  const from = cur;
  cur = to;
  const far = from && Math.max(...to.map((v, i) => Math.abs(v - from[i]))) > 4;
  if (!wasOn || !from || !far) return drawPath(to);
  // setInterval, not rAF: rAF pauses in a covered window, which would freeze the beam mid-glide.
  const t0 = performance.now();
  glide = window.setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / 200);
    const e = 1 - (1 - k) ** 3; // ease-out
    drawPath(from.map((v, i) => v + (to[i] - v) * e) as [number, number, number, number]);
    if (k >= 1) clearInterval(glide);
  }, 16);
}

function renderBeam() {
  const beam = $("beam") as unknown as SVGSVGElement;
  const wasOn = beam.classList.contains("on");
  document.querySelectorAll(".crumb.target").forEach((c) => c.classList.remove("target"));
  // The newest running job whose two ends are on screen.
  const running = [...jobs.values()].filter((j) => j.status === "running").reverse();
  const job = running.find((j) => placement(j));
  const ends = job && placement(job);
  if (!job || !ends) {
    beam.classList.remove("on"); // fades out where it was (no jump while fading)
    return;
  }
  const box = $("panes").getBoundingClientRect();
  const s = anchorFrom(ends.from, ends.from.onRight ? "left" : "right", jobItems.get(job.id));
  const e = anchorTo(ends.to, ends.dir);
  moveBeam([s.x - box.left, s.y - box.top, e.at.x - box.left, e.at.y - box.top], wasOn);
  beam.classList.add("on");
  if (e.exact) e.el.classList.add("target");
}

// ---------- events ----------

let renderTimer = 0;
function scheduleRender() {
  // setTimeout, not requestAnimationFrame: rAF is paused while the window is hidden/occluded.
  if (!renderTimer)
    renderTimer = window.setTimeout(() => {
      renderTimer = 0;
      renderHub();
      renderBeam();
    }, 60);
}

/** A job that isn't the backend's: the tour's Sample storage pretends to upload (sample.ts). */
export const fakeJob = (ev: JobEvent) => onJob(ev);

function onJob(ev: JobEvent) {
  const now = performance.now();
  const prev = jobs.get(ev.id);
  // Smoothed speed from byte deltas, sampled at most every 200 ms.
  let speed = prev?.step === ev.step ? (prev?.speed ?? 0) : 0;
  if (prev && now - prev.lastAt > 200) {
    const inst = ((ev.bytes_done - prev.lastBytes) * 1000) / (now - prev.lastAt);
    speed = speed ? speed * 0.6 + inst * 0.4 : inst;
  }
  const keepTiming = prev && now - prev.lastAt <= 200;
  const ended = ev.status !== "running";
  jobs.set(ev.id, {
    ...ev,
    speed,
    lastBytes: keepTiming ? prev!.lastBytes : ev.bytes_done,
    lastAt: keepTiming ? prev!.lastAt : now,
    was: ev.step === "make" && ev.bytes_total ? ev.bytes_total : prev?.was,
    endedAt: ended ? (prev?.endedAt ?? Date.now()) : undefined,
  });
  if (ended && prev?.status === "running") showUntil = Date.now() + HIDE_AFTER;
  if (ev.status !== "running") {
    // A finished delete un-dims only its own rows (the refresh below drops the deleted ones).
    if (ev.kind === "delete") for (const v of remotes) jobItems.get(ev.id)?.forEach((k) => v.pending.delete(k));
    if (ev.kind === "ldelete") jobItems.get(ev.id)?.forEach((k) => local.pending.delete(k));
    jobItems.delete(ev.id);
    // Refresh the views showing the destination. A move changes two folders (source and target),
    // so item jobs refresh every view on that bucket.
    // Our own write: kept listings of the bucket (and of a move's source) may be out of date.
    if (ev.kind !== "down" && !isLocalJob(ev)) dropBucket(ev.account, ev.bucket);
    if (ev.src_account !== null && ev.src_bucket) dropBucket(ev.src_account, ev.src_bucket);
    if (isLocalJob(ev)) local.load(true);
    else if (ev.kind !== "down")
      for (const v of remotes)
        if (v.account === ev.account && v.bucket === ev.bucket && (isItemJob(ev) || ev.prefix.startsWith(v.cwd)))
          v.load(true);
    if ((ev.kind === "down" || isInPlace(ev) || ev.kind === "sync") && !(ev.account && isInPlace(ev)))
      if (ev.local_dir && local.cwd && ev.local_dir.startsWith(local.cwd)) local.load(true);
    if (ev.kind === "backup") window.dispatchEvent(new CustomEvent("iphone-backup", { detail: ev.account }));
    const verbs: Record<string, string> = {
      up: "Uploaded",
      copy: "Copied",
      down: "Downloaded",
      backup: "Done",
      zip: "Compressed",
      unzip: "Extracted",
      sync: "Synced",
      lcopy: "Copied",
      lmove: "Moved",
    };
    const verb = ITEM_JOBS[ev.kind]?.[1] ?? verbs[ev.kind];
    // The window that asked for a smaller video says so itself (videoedit.ts).
    if (ev.status === "done" && ev.kind !== "video") toast(`${verb}: ${ev.label}`);
  }
  scheduleRender();
}

/** A new remote view: keep the beam on its rows while it scrolls. */
export function watchView(v: Pane) {
  v.list.addEventListener("scroll", scheduleRender, { passive: true });
}

export async function setupJobs() {
  setupPanel();
  $("activity").addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("button");
    if (!t) return;
    if (t.dataset.place) return openPlace(placeBtns[Number(t.dataset.place)]);
    if (t.dataset.cancel) return void invoke("cancel", { id: t.dataset.cancel });
    if (t.dataset.pause) return void invoke("pause", { id: t.dataset.pause, on: t.dataset.on === "true" });
    if (t.dataset.resumeAll) {
      const all = interrupted;
      interrupted = [];
      scheduleRender();
      return void Promise.all(all.map((p) => invoke("resume_job", { id: p.id }))).catch(fail);
    }
    if (t.dataset.resumeDismiss) {
      const all = interrupted;
      interrupted = [];
      scheduleRender();
      return void all.forEach((p) => invoke("dismiss_interrupted", { id: p.id }));
    }
    if (t.dataset.reveal) return void invoke("reveal", { path: t.dataset.reveal }).catch(fail);
    if (t.dataset.forget) {
      jobs.delete(t.dataset.forget);
      return scheduleRender();
    }
    if (t.id === "jobs-pause-all") {
      for (const j of jobs.values())
        if (j.status === "running" && !j.paused && pauseBtn(j)) invoke("pause", { id: j.id, on: true }).catch(fail);
      return;
    }
    if (t.id === "jobs-clear") {
      for (const [id, j] of jobs) if (j.status !== "running") jobs.delete(id);
      return scheduleRender();
    }
  });
  window.addEventListener("resize", scheduleRender);
  // A pane re-rendered (switched account, reloaded, scrolled to new rows): re-aim the beam.
  document.addEventListener("panechange", () => activeJobCount() && scheduleRender());
  local.list.addEventListener("scroll", scheduleRender, { passive: true });
  await listen<JobEvent>("job", (e) => onJob(e.payload));
}
