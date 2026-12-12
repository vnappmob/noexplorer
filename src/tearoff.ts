// Tearing a tab off into a window of its own (comment 2026-12-12), as browsers do: press on one of this
// computer's tabs, or on a remote view's tab when there are several views, and drag it out of the tab row.
// Let go outside every NoExplorer window: a new window opens there with that folder or view, expanded,
// and the tab or view leaves this window. Let go over another NoExplorer window: it moves into that one
// (a local tab becomes a tab there, a remote view a view there, or a window of its own when it's full).
// A lone tab or view stays where it is (its menu still has Open in new window).
//
// What it looks like (design ref V6, 2026-12-12): in the tab row the tab follows as a small label. Out of
// the row, this window's page shrinks to 90 % and blurs, and the tab grows into a small window showing
// its pane, which follows the pointer (inside this window; it stops at the edge); back over the row it
// all runs backwards. Over another NoExplorer window that window gets a green outline and the label says
// so. Esc cancels. A new window opens where the small one was, at the usual size. Reduced motion: no
// shrinking or blur.
//
// Mouse events, like every drag in the app (ADR-003). The window under the pointer comes from
// `window_at`, and a move into another window goes over the `xdrag` relay with phase "tab" (windows.rs).

import { invoke } from "./ipc";
import type { Pane } from "./pane";
import { closeView, remotes, type ViewState } from "./panes";
import { closeTab, currentTab, ltabAt, tabCount, tabName, tabPath, takeTab, toWindow } from "./localtabs";
import { takeView } from "./settings";
import { icon } from "./icons";
import { newWindow } from "./windows";
import { $, esc, listenHere } from "./util";

type Src = { kind: "local"; i: number } | { kind: "remote"; p: Pane };
type Hit = { label: string; x: number; y: number };
type Tab = { kind: "local"; path: string } | { kind: "remote"; view: ViewState };

/** Pointer travel before a press on a tab becomes a drag. */
const MOVE = 6;
/** How far out of the tab row (above or below) a tab has to be let go to tear off. */
const AWAY = 36;

/** The small window's size, and where the pointer holds it (near the top, like a title bar). */
const CARD = { w: 440, h: 290, gx: 140, gy: 14 };
/** How often to ask which window is under the pointer while it's outside this one. */
const ASK_MS = 90;

let drag: {
  src: Src;
  x0: number;
  y0: number;
  on: boolean;
  away: boolean;
  /** The other window under the pointer, outlined green there. */
  over: string | null;
  asked: number;
} | null = null;
let card: HTMLElement | null = null;

/** The tab under a press that can tear off: one of several local tabs, or of several remote views. */
function sourceAt(el: Element): Src | null {
  if (el.closest(".tab-x, .tab-chev, button")) return null;
  if (tabCount() > 1) {
    const lt = ltabAt(el);
    if (lt) return { kind: "local", i: lt.i };
    if (el.closest("#tab-local")) return { kind: "local", i: currentTab() };
  }
  const seg = el.closest<HTMLElement>(".tab-seg");
  const p = seg && remotes.length > 1 ? remotes.find((v) => v.tab === seg) : null;
  return p ? { kind: "remote", p } : null;
}

const nameOf = (s: Src) => (s.kind === "local" ? tabName(s.i) : s.p.profile()?.name || "Remote");

/** Out of the dragged tab's row (the tab row; a lower view's tab sits on its own edge, mid-window), or
 *  out of the window altogether. */
function isAway(ev: MouseEvent) {
  const s = drag?.src;
  const row = s?.kind === "remote" && s.p !== remotes[0] ? s.p.tab?.parentElement : null;
  const r = (row ?? $("tabs")).getBoundingClientRect();
  const out = ev.clientX < 0 || ev.clientY < 0 || ev.clientX > innerWidth || ev.clientY > innerHeight;
  return out || ev.clientY < r.top - AWAY || ev.clientY > r.bottom + AWAY;
}

/** The pane a tab shows, if it's on screen (a local tab that isn't the open one isn't). */
function paneOf(s: Src): HTMLElement | null {
  if (s.kind === "remote") return s.p.el;
  return s.i === currentTab() ? $("pane-local") : null;
}

/** The small window: a copy of the pane as it looks now, scaled down, with a label under it. */
function makeCard(s: Src) {
  const c = document.createElement("div");
  c.className = "tear-card";
  const pane = paneOf(s);
  if (pane) {
    const k = CARD.w / Math.max(1, pane.offsetWidth);
    const copy = pane.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    copy.classList.add("tear-mini");
    copy.style.width = `${pane.offsetWidth}px`;
    copy.style.height = `${pane.offsetHeight}px`;
    copy.style.transform = `scale(${k})`;
    c.style.height = `${Math.min(CARD.h, Math.round(pane.offsetHeight * k))}px`;
    c.append(copy);
  } else {
    c.classList.add("bare");
    c.innerHTML = `<span class="tear-bare">${icon("folder")}<b>${esc(nameOf(s))}</b></span>`;
  }
  c.insertAdjacentHTML("beforeend", `<span class="tear-tag"></span>`);
  // Outside <body>: the page shrinks and blurs behind it, the card doesn't.
  document.documentElement.append(c);
  return c;
}

function render(ev: MouseEvent) {
  const g = $("ghost");
  if (!drag) return void (g.hidden = true);
  if (!drag.away) {
    // In the row: the tab follows as a small label, as before.
    const ico = drag.src.kind === "local" ? "folder" : "cloud";
    g.innerHTML = `${icon(ico)}<span>${esc(nameOf(drag.src))}</span>`;
    g.style.left = `${ev.clientX + 14}px`;
    g.style.top = `${ev.clientY + 10}px`;
    g.hidden = false;
    card?.classList.remove("on");
    return;
  }
  g.hidden = true;
  card ??= makeCard(drag.src);
  // Inside the window only: at its edge it stops.
  const x = Math.max(8, Math.min(innerWidth - CARD.w - 8, ev.clientX - CARD.gx));
  const y = Math.max(8, Math.min(innerHeight - card.offsetHeight - 8, ev.clientY - CARD.gy));
  card.style.transform = `translate(${x}px, ${y}px)`;
  card.classList.add("on");
  card.classList.toggle("join", !!drag.over);
  card.querySelector(".tear-tag")!.textContent = drag.over ? "Drop to add to that window" : "Drop to open a new window";
}

/** Outside this window: which of ours is under the pointer (a few times a second), outlined there. */
function askOver(ev: MouseEvent) {
  const d = drag;
  if (!d) return;
  const out = ev.clientX < 0 || ev.clientY < 0 || ev.clientX > innerWidth || ev.clientY > innerHeight;
  if (!out) return setOver(null);
  const now = performance.now();
  if (now - d.asked < ASK_MS) return;
  d.asked = now;
  void invoke<(Hit & { label: string }) | null>("window_at", { x: ev.screenX, y: ev.screenY })
    .catch(() => null)
    .then((hit) => {
      if (drag !== d) return;
      setOver((hit as { label?: string } | null)?.label ?? null);
      render(ev);
    });
}

/** Tells the window under the pointer to show its green outline (and the last one to drop it). */
function setOver(label: string | null) {
  if (!drag || drag.over === label) return;
  const send = (to: string, on: boolean) =>
    invoke("xdrag", { to, ev: { phase: "tabover", x: 0, y: 0, payload: { on } } }).catch(() => {});
  if (drag.over) void send(drag.over, false);
  drag.over = label;
  if (label) void send(label, true);
}

function onMove(ev: MouseEvent) {
  if (!drag) return;
  if (!drag.on) {
    if (Math.hypot(ev.clientX - drag.x0, ev.clientY - drag.y0) < MOVE) return;
    drag.on = true;
    document.body.classList.add("tearing");
  }
  drag.away = isAway(ev);
  document.documentElement.classList.toggle("tear-away", drag.away);
  if (drag.away) askOver(ev);
  else setOver(null); // back over the row: the other window drops its outline
  render(ev);
}

function onKey(ev: KeyboardEvent) {
  if (ev.key !== "Escape" || !drag) return;
  ev.preventDefault();
  ev.stopPropagation();
  end(); // cancelled: the page grows back, the tab stays
}

function end() {
  setOver(null);
  drag = null;
  document.body.classList.remove("tearing");
  document.documentElement.classList.remove("tear-away");
  $("ghost").hidden = true;
  const c = card;
  card = null;
  if (c) {
    // Folds back toward where it came from, then goes.
    c.classList.remove("on");
    window.setTimeout(() => c.remove(), 240);
  }
  document.removeEventListener("mousemove", onMove, true);
  document.removeEventListener("mouseup", onUp, true);
  document.removeEventListener("keydown", onKey, true);
}

function onUp(ev: MouseEvent) {
  const d = drag;
  const away = !!d && isAway(ev); // where it's let go decides, not where the last move was
  end();
  if (!d?.on) return;
  // The click that follows the drag isn't a click on the tab.
  window.addEventListener("click", (e) => (e.stopPropagation(), e.preventDefault()), { capture: true, once: true });
  // The new window opens where the small one was (its top left), at the usual size.
  if (away) void tear(d.src, ev.screenX, ev.screenY, ev.screenX - CARD.gx, ev.screenY - CARD.gy);
}

/** What the other window needs to show the tab. */
function tabOf(s: Src): Tab {
  return s.kind === "local"
    ? { kind: "local", path: tabPath(s.i) ?? "" }
    : { kind: "remote", view: { account: s.p.account, bucket: s.p.bucket, prefix: s.p.cwd } };
}

async function tear(s: Src, x: number, y: number, wx: number, wy: number) {
  const hit = await invoke<Hit | null>("window_at", { x, y }).catch(() => null);
  if (hit) {
    // Another window of ours: the tab moves there, and leaves this one.
    await invoke("xdrag", { to: hit.label, ev: { phase: "tab", x: hit.x, y: hit.y, payload: tabOf(s) } }).catch(
      () => {},
    );
    return s.kind === "local" ? closeTab(s.i) : closeView(s.p);
  }
  // Nowhere of ours: a window of its own, right where the tab was let go.
  if (s.kind === "local") return toWindow(s.i, { x: wx, y: wy });
  await newWindow({ pane: s.p, dir: s.p.cwd }, "remote", { x: wx, y: wy });
  closeView(s.p);
}

export function setupTearOff() {
  const start = (ev: MouseEvent) => {
    if (ev.button !== 0 || drag) return;
    const src = sourceAt(ev.target as Element);
    if (!src) return;
    drag = { src, x0: ev.clientX, y0: ev.clientY, on: false, away: false, over: null, asked: 0 };
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("keydown", onKey, true);
  };
  // The tab row, and the lower views' tabs on their own top edges (panes.ts).
  $("tabs").addEventListener("mousedown", start);
  $("remotes").addEventListener("mousedown", start);
  window.addEventListener("blur", () => drag && !drag.on && end());
  // A tab torn off another window and let go over this one.
  listenHere<{ phase: string; payload: Tab }>("xdrag", ({ payload: ev }) => {
    // Another window's tab is over this one: the green outline (V6).
    if (ev.phase === "tabover")
      return void document.documentElement.classList.toggle(
        "tab-target",
        !!(ev.payload as unknown as { on: boolean }).on,
      );
    if (ev.phase !== "tab") return;
    document.documentElement.classList.remove("tab-target");
    const t = ev.payload;
    if (t.kind === "local" && t.path) takeTab(t.path);
    else if (t.kind === "remote") void takeView(t.view);
  });
}
