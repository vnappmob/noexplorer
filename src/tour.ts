// The tour (design K11): seven steps over the real window, each lighting up one part and asking
// you to try it. New users get it on the first launch with Sample storage (sample.ts), a made-up
// account, and are asked to add their own only afterwards; people coming from an earlier version
// get a "What's new" card first. ⌘K → Take the tour and Settings → About bring it back.
//
// The dim layer blocks clicks except over the lit part (four blockers around a hole), so the
// window keeps working where the step points. Menus (z 60), dialogs and the drag ghost sit above.

import { listen } from "@tauri-apps/api/event";
import { icon } from "./icons";
import { remotes, saveViews } from "./panes";
import { SAMPLE_BUCKET, startSample, stopSample } from "./sample";
import { addAccount, loadBuckets, renderPickers } from "./settings";
import { SAMPLE_ID, app, isSample, sampleMode } from "./state";
import { expand, expandedSide } from "./tabs";
import { $, esc, keys, store } from "./util";

type Step = {
  short: string;
  ic: string;
  title: string;
  text: () => string;
  /** The "Try it" line; none = a step you only look at. */
  tryIt?: () => string;
  /** What lights up: one part, or the box around several. */
  target: () => Element | (Element | null)[] | null;
  /** Done when this turns true (checked every 250 ms while the step shows). */
  done?: () => boolean;
  /** Runs when the step shows (resets what `done` compares with). */
  enter?: () => void;
  leave?: () => void;
  /** The lit part only shows: clicks there are blocked too. */
  look?: boolean;
  /** An animated drag from this computer to the remote, for the step words can't show. */
  demo?: boolean;
};

const SEEN = "tourSeen";
const vis = (el: Element | null) => (el && (el as HTMLElement).offsetParent !== null ? el : null);

let root: HTMLElement | null = null;
let at = -1;
let okAt = -1;
let tried = new Set<number>();
let sample = false;
let tick = 0;
let advanceTimer = 0;
/** What the current step's `done` compares with. */
let since = { expand: "" as string, jobs: 0, uploads: 0, menus: 0, ring: 0 };
const seen = { jobs: 0, uploads: 0, menus: 0, ring: 0 };

const STEPS: Step[] = [
  {
    short: "Two sides",
    ic: "split",
    title: "This computer on the left, your storage on the right",
    text: () =>
      sample
        ? "Each side has its tabs. A remote tab says which account it is, in that account's color. This one is a sample, just for the tour."
        : "Each side has its tabs. A remote tab says which account it is, in that account's color.",
    tryIt: () => "Try it: double-click <b>This computer</b> to open that side full size.",
    target: () => $("tabs"),
    enter: () => expand(""),
    done: () => expandedSide() !== since.expand,
  },
  {
    short: "One side, full size",
    ic: "expand",
    title: "The folder tree comes with it",
    text: () => "Fold, unfold, drop files on a folder, right-click it. One side full size, or both side by side.",
    tryIt: () => keys("Try it: double-click the tab again (or <kbd>⌃⌘↓</kbd>) for both sides."),
    target: () => [$("tabs"), $("panes")],
    done: () => expandedSide() !== since.expand,
  },
  {
    short: "Drag to copy",
    ic: "arrowRight",
    title: "Drag between the sides",
    text: () =>
      "Dropping on the remote uploads, dropping on this computer downloads. Drop on a folder or a tab to put it there.",
    tryIt: () =>
      sample
        ? "Try it: drag any file to <b>Sample storage</b>. It only pretends: nothing leaves your computer."
        : "Try it: drag a file to the other side. This really copies it.",
    target: () => $("panes"),
    enter: () => expand(""),
    demo: true,
    done: () => seen.uploads > since.uploads || seen.jobs > since.jobs,
  },
  {
    short: "Right-click",
    ic: "more",
    title: "Everything you can do with a file",
    text: () => "Open, preview, share, rename, copy its path, compress… Right-click empty space for the folder's own.",
    tryIt: () => "Try it: right-click a file or folder.",
    target: () => $("panes"),
    done: () => seen.menus > since.menus,
  },
  {
    short: "Transfers",
    ic: "arrowUp",
    title: "One ring for every transfer",
    text: () =>
      vis($("hub"))
        ? "It fills up while files move, and turns amber or red when something needs you. Click it to see each transfer."
        : "While files move, a ring shows up here. It turns amber or red when something needs you; click it to see each transfer.",
    tryIt: () => (vis($("hub")) ? "Try it: click the ring." : ""),
    target: () => vis($("hub")) ?? $("tabs"),
    done: () => seen.ring > since.ring,
  },
  {
    short: keys("⌘K finds everything"),
    ic: "search",
    title: "Commands, accounts, buckets, folders, files",
    text: () =>
      "Type a few letters of anything. Every menu item and shortcut is in here too, so you never have to hunt.",
    tryIt: () => keys("Try it: press <kbd>⌘K</kbd>."),
    target: () => $("palette-btn"),
    done: () => $<HTMLDialogElement>("palette").open,
  },
  {
    short: "Speed and sync",
    ic: "gauge",
    title: "Tools, one click away",
    text: () =>
      "<b>Speed test</b> measures how fast each service really is. <b>Sync folders</b> (beta, Settings → Experimental) keeps a folder here and one on your storage the same.",
    target: () => {
      const els = ["btn-speed", "btn-sync"].map((id) => vis($(id))).filter(Boolean);
      return els.length ? els[0]!.parentElement : null;
    },
    look: true,
    // Shown for the step even before there's an account to test.
    enter: () => ($("btn-speed").dataset.tour = $("btn-speed").hidden ? "1" : ""),
    leave: () => {
      const b = $("btn-speed");
      if (b.dataset.tour === "1") b.hidden = true;
      delete b.dataset.tour;
    },
  },
];

// ---------- layer ----------

function layer(): HTMLElement {
  if (root) return root;
  root = document.createElement("div");
  root.id = "tour";
  root.innerHTML =
    `<div class="tr-block"></div><div class="tr-block"></div><div class="tr-block"></div><div class="tr-block"></div>` +
    `<div class="tr-hole"></div><div class="tr-ghost" hidden></div><div class="tr-tip" role="dialog" aria-live="polite"></div>` +
    `<div class="tr-card" role="dialog" aria-modal="true" hidden></div>`;
  document.body.append(root);
  root.addEventListener("click", onClick);
  return root;
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => layer().querySelector<T>(sel)!;

/** A centered card over a dim window (welcome, what's new, the end). */
function card(html: string) {
  const r = layer();
  r.className = "card";
  r.querySelectorAll<HTMLElement>(".tr-block").forEach((b, i) => (b.style.cssText = i ? "display:none" : "inset:0"));
  q(".tr-hole").hidden = true;
  q(".tr-tip").hidden = true;
  q(".tr-ghost").hidden = true;
  const c = q(".tr-card");
  c.innerHTML = html;
  c.hidden = false;
  c.querySelector<HTMLElement>(".tr-big")?.focus();
}

const li = (ic: string, b: string, s: string, cls = "") =>
  `<div class="tr-li ${cls}"><span class="ic">${icon(ic)}</span><div><b>${b}</b><span>${s}</span></div></div>`;

// ---------- steps ----------

function show(i: number) {
  STEPS[at]?.leave?.();
  clearTimeout(advanceTimer);
  at = i;
  okAt = -1;
  const s = STEPS[i];
  since = { ...seen, expand: expandedSide() };
  s.enter?.();
  since.expand = expandedSide();
  if (i === STEPS.length - 1) $("btn-speed").hidden = false;
  const r = layer();
  r.className = "step";
  q(".tr-card").hidden = true;
  q(".tr-tip").hidden = false;
  drawTip();
  // The window may still be sliding (expand): place the hole once it's there too.
  place();
  setTimeout(place, 200);
}

function drawTip() {
  const s = STEPS[at];
  const ok = okAt === at;
  const t = s.tryIt?.() ?? "";
  const last = at === STEPS.length - 1;
  const dots = STEPS.map((_, i) => `<i class="${i === at ? "on" : i < at ? "done" : ""}"></i>`).join("");
  q(".tr-tip").innerHTML =
    `<div class="tr-k"><span class="ic">${icon(s.ic)}</span>STEP ${at + 1} OF ${STEPS.length} · ${esc(s.short.toUpperCase())}</div>` +
    `<h4>${esc(s.title)}</h4><p>${s.text()}</p>` +
    (t
      ? `<div class="tr-try${ok ? " ok" : ""}">${icon(ok ? "check" : "play")}<span>${ok ? "Done" : t}</span></div>`
      : "") +
    `<div class="tr-foot"><span class="tr-dots">${dots}</span><button class="tr-skip" data-a="end">Skip tour</button>` +
    (at > 0 ? `<button class="tr-next ghost" data-a="back">Back</button>` : "") +
    `<button class="tr-next" data-a="next">${last ? "Done" : ok || !t ? "Next" : "Skip step"}${last ? "" : icon("chevRight")}</button></div>`;
}

/** Puts the hole around the step's part, the blockers around the hole and the bubble next to it. */
function place() {
  if (!root || at < 0 || root.className !== "step") return;
  const s = STEPS[at];
  const t = s.target();
  const W = window.innerWidth;
  const H = window.innerHeight;
  const PAD = 6;
  const r = (Array.isArray(t) ? t : [t])
    .filter((e): e is Element => !!e)
    .map((e) => e.getBoundingClientRect())
    .reduce<DOMRect | null>(
      (a, b) =>
        a
          ? new DOMRect(
              Math.min(a.left, b.left),
              Math.min(a.top, b.top),
              Math.max(a.right, b.right) - Math.min(a.left, b.left),
              Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top),
            )
          : b,
      null,
    );
  const box = r
    ? {
        x: Math.max(4, r.left - PAD),
        y: Math.max(4, r.top - PAD),
        w: Math.min(W - 8, r.width + PAD * 2),
        h: Math.min(H - 8, r.height + PAD * 2),
      }
    : { x: W / 2, y: H / 2, w: 0, h: 0 };
  const hole = q(".tr-hole");
  hole.hidden = !r;
  hole.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`;
  hole.classList.toggle("pulse", !!s.tryIt?.() && okAt !== at);
  const [top, right, bottom, left] = [...root.querySelectorAll<HTMLElement>(".tr-block")];
  if (!r || s.look) {
    top.style.cssText = "inset:0";
    for (const b of [right, bottom, left]) b.style.cssText = "display:none";
  } else {
    top.style.cssText = `left:0;top:0;right:0;height:${box.y}px`;
    bottom.style.cssText = `left:0;top:${box.y + box.h}px;right:0;bottom:0`;
    left.style.cssText = `left:0;top:${box.y}px;width:${box.x}px;height:${box.h}px`;
    right.style.cssText = `left:${box.x + box.w}px;top:${box.y}px;right:0;height:${box.h}px`;
  }
  // The bubble: below the part when it fits, else above, else inside its bottom (big parts).
  const tip = q(".tr-tip");
  const tw = tip.offsetWidth || 380;
  const th = tip.offsetHeight || 200;
  let y: number;
  let side: string;
  if (box.y + box.h + 12 + th < H) ((y = box.y + box.h + 12), (side = "up"));
  else if (box.y - 12 - th > 0) ((y = box.y - 12 - th), (side = "down"));
  else ((y = box.y + box.h - th - 24), (side = "in"));
  const cx = box.x + box.w / 2;
  const x = Math.round(
    Math.min(W - tw - 12, Math.max(12, side === "in" ? cx - tw / 2 : Math.min(cx - 60, box.x + 12))),
  );
  tip.className = `tr-tip ${side}`;
  tip.style.cssText = `left:${x}px;top:${Math.round(y)}px;--ax:${Math.round(Math.min(tw - 30, Math.max(16, cx - x - 7)))}px`;
  // The drag demo: a file name gliding from this computer to the remote side.
  const g = q(".tr-ghost");
  const from = vis($("pane-local"))?.getBoundingClientRect();
  const to = vis(remotes[0]?.el ?? null)?.getBoundingClientRect();
  g.hidden = !(s.demo && from && to && okAt !== at);
  if (!g.hidden) {
    g.innerHTML = `${icon("doc")}<span>report.pdf</span>`;
    const sx = from!.left + from!.width * 0.3;
    const sy = from!.top + from!.height * 0.35;
    g.style.cssText = `left:${sx}px;top:${sy}px;--dx:${to!.left + to!.width * 0.45 - sx}px;--dy:${to!.top + to!.height * 0.3 - sy}px`;
  }
}

function check() {
  if (document.hidden || at < 0 || !root || root.className !== "step") return;
  const s = STEPS[at];
  if (okAt !== at && s.done?.()) {
    okAt = at;
    tried.add(at);
    drawTip();
    place();
    advanceTimer = window.setTimeout(next, 1000);
  }
}

function next() {
  if (at < STEPS.length - 1) show(at + 1);
  else finish(false);
}

function onClick(ev: MouseEvent) {
  const a = (ev.target as HTMLElement).closest<HTMLElement>("[data-a]")?.dataset.a;
  if (!a) return;
  ({
    next,
    back: () => at > 0 && show(at - 1),
    end: () => finish(true),
    go: () => begin(),
    close: () => close(),
    add: () => (close(), addAccount()),
    explorer: () => (close(), expand("local")),
  })[a as "next"]?.();
}

function onKey(ev: KeyboardEvent) {
  if (ev.key !== "Escape" || !root) return;
  // A menu, dialog, the ring's panel or a preview over the tour closes first (window capture: before the menus' own handlers).
  if (document.querySelector("dialog[open], .menu:not([hidden]), body.hub-open, #preview:not([hidden])")) return;
  ev.preventDefault();
  if (root.className === "step") return finish(true);
  // A card: its quiet way out (Not now, Skip), else Close.
  const out = root.querySelector<HTMLElement>("[data-a=explorer], [data-a=end]");
  if (out) out.click();
  else close();
}

// ---------- start and end ----------

function watch() {
  window.addEventListener("keydown", onKey, true);
  document.addEventListener("contextmenu", onMenu, true);
  $("hub").addEventListener("click", onRing);
  window.addEventListener("sample-upload", onUpload);
  window.addEventListener("resize", place);
  clearInterval(tick);
  tick = window.setInterval(check, 250);
}

const onMenu = (ev: Event) => (ev.target as Element).closest?.(".panes .row") && seen.menus++;
const onRing = () => seen.ring++;
const onUpload = () => seen.uploads++;

/** Sample storage in the first remote view (new users: no account yet). */
async function useSample() {
  sample = true;
  startSample();
  const v = remotes[0];
  v.account = SAMPLE_ID;
  v.bucket = SAMPLE_BUCKET;
  v.cwd = "";
  await loadBuckets(v, true);
}

/** Sample storage goes; its views go back to the default account, or to "Add account". */
async function dropSample() {
  if (!sampleMode.on) return;
  stopSample();
  sample = false;
  for (const v of remotes.filter((x) => isSample(x.account))) {
    v.account = app.settings.profiles.length ? app.settings.active : "";
    v.bucket = "";
    v.cwd = "";
    if (v.account) await loadBuckets(v, true);
    else ((v.entries = []), renderPickers(v), v.load());
  }
  saveViews();
}

async function begin() {
  at = -1;
  tried = new Set();
  watch();
  if (!app.settings.profiles.length) await useSample();
  show(0);
}

function finish(skipped: boolean) {
  STEPS[at]?.leave?.();
  clearTimeout(advanceTimer);
  clearInterval(tick);
  store.set(SEEN, "1");
  at = -1;
  if (sample || !app.settings.profiles.length) {
    void dropSample();
    card(
      `<div class="hero"><span class="ic">${icon(skipped ? "cloud" : "check")}</span><div><h3>${skipped ? "Connect your storage" : "That's the tour"}</h3>` +
        `<small>${skipped ? "Or just use NoExplorer for this computer." : "The sample storage is gone. Connect your own, or just use NoExplorer for this computer."}</small></div></div>` +
        `<div class="tr-kinds">${["AWS S3", "Cloudflare R2", "Backblaze B2", "Self-hosted S3", "Nextcloud", "OneDrive", "SFTP", "Azure", "Google Cloud"].map((k) => `<span>${k}</span>`).join("")}</div>` +
        `<div class="tr-acts"><span class="tr-q">${icon("search")}<span>${keys("⌘K")} → <b>Take the tour</b> shows it again</span></span><span class="sp"></span>` +
        `<button class="tr-next ghost" data-a="explorer">Not now</button><button class="tr-big" data-a="add">${icon("plus")}Add account…</button></div>`,
    );
    return;
  }
  if (skipped) return close();
  card(
    `<div class="hero"><span class="ic">${icon("check")}</span><div><h3>You're all set</h3><small>${tried.size} of ${STEPS.length} tried. The rest is waiting whenever you need it.</small></div></div>` +
      `<div class="tr-list">${STEPS.map((s, i) => (tried.has(i) ? li("check", esc(s.short), "Tried", "ok") : li(s.ic, esc(s.short), "Skipped"))).join("")}</div>` +
      `<div class="tr-acts"><span class="tr-q">${icon("search")}<span>${keys("⌘K")} → <b>Take the tour</b> shows it again</span></span><span class="sp"></span>` +
      `<button class="tr-big" data-a="close">Start using NoExplorer</button></div>`,
  );
}

function close() {
  STEPS[at]?.leave?.();
  clearInterval(tick);
  clearTimeout(advanceTimer);
  window.removeEventListener("keydown", onKey, true);
  document.removeEventListener("contextmenu", onMenu, true);
  $("hub").removeEventListener("click", onRing);
  window.removeEventListener("sample-upload", onUpload);
  window.removeEventListener("resize", place);
  void dropSample();
  root?.remove();
  root = null;
  at = -1;
}

/** ⌘K → Take the tour, Settings → About. */
export function startTour() {
  if (root) return;
  void begin();
}

/** Boot (main window): the welcome card for a new user, "What's new" for one from an earlier version. */
export function maybeWelcome() {
  if (store.get(SEEN)) return;
  window.addEventListener("keydown", onKey, true);
  if (!app.settings.profiles.length) {
    card(
      `<div class="hero"><span class="ic">${icon("split")}</span><div><h3>Welcome to NoExplorer</h3><small>A file explorer for this computer and your storage, side by side.</small></div></div>` +
        `<div class="tr-list">` +
        li("split", "Two sides", "This computer on the left, your storage on the right") +
        li("expand", "One side, full size", "Double-click a tab; a folder tree comes with it") +
        li("arrowRight", "Drag to copy", "Drag between the sides to upload or download") +
        li("more", "Right-click", "Everything you can do with a file or folder") +
        `</div><div class="tr-acts"><span class="tr-q">1 minute · with a sample storage, nothing is uploaded</span><span class="sp"></span>` +
        `<button class="tr-next ghost" data-a="end">Skip</button><button class="tr-big" data-a="go">${icon("play")}Take the tour</button></div>`,
    );
    return;
  }
  card(
    `<div class="hero"><span class="ic">${icon("update")}</span><div><h3>What's new in NoExplorer</h3><small>A new look: the same app, easier to find your way around.</small></div></div>` +
      `<div class="tr-list">` +
      li("split", "Tabs on both sides", "Tabs for this computer, a tab per remote view, colors per account") +
      li("expand", "Full size + folder tree", "Double-click a tab; the tree works like Finder's") +
      li("arrowUp", "One transfer ring", "Replaces the activity card and lanes") +
      li("eye", "Preview", "Pictures, videos and PDFs open full window") +
      li("gauge", "Speed test", "Its own button, a gauge, a History that scrolls") +
      li("window", "More windows", keys("⌘N, each with its own sides")) +
      `</div><div class="tr-acts"><span class="sp"></span><button class="tr-next ghost" data-a="close">Close</button>` +
      `<button class="tr-big" data-a="go">${icon("play")}Show me (1 min)</button></div>`,
  );
  store.set(SEEN, "1");
}

/** Tauri jobs during the drag step count as "tried" (real accounts). */
export async function setupTour() {
  $("about-tour").addEventListener("click", () => {
    $<HTMLDialogElement>("settings").close();
    startTour();
  });
  await listen("job", () => at >= 0 && seen.jobs++);
}
