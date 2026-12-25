// The viewer's frame (design X2, ADR-082): the bar on top, the stage and the bar below, the same in the
// preview, in document windows and around Office documents (officeui.ts draws its own bars from the
// pieces here, so nothing moves when one takes over). Seven fixed places: ‹ 3 of 12 › · the file ·
// what this kind can do · Print · Info, ⋯, own window · Edit (which becomes Save) · and below: facts on
// the left, zoom on the right. No ×: the window's own close button goes back to the files.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { ext, isCsv, kindOf, readsAsOfficeName } from "./files";
import { icon } from "./icons";
import { esc, fmtSize, IS_MAC, keys } from "./util";

/** A button of a bar. `menu`: it opens one (▾ is drawn with a text label). */
export type Tool = {
  id: string;
  icon?: string;
  /** Shown next to the icon (Slide Show); otherwise only in the tooltip. */
  text?: string;
  label: string;
  key?: string;
  on?: boolean;
  disabled?: boolean;
  menu?: boolean;
};

export function toolHtml(t: Tool | "|") {
  if (t === "|") return '<i class="vf-sep"></i>';
  const tip = keys(t.key ? `${t.label} (${t.key})` : t.label);
  return `<button type="button" class="vf-ib${t.text ? " vf-tx" : ""}${t.on ? " on" : ""}" data-a="${t.id}" title="${esc(tip)}" aria-label="${esc(t.label)}"${t.on === undefined ? "" : ` aria-pressed="${t.on}"`}${t.menu ? ' aria-haspopup="menu"' : ""}${t.disabled ? " disabled" : ""}>${t.icon ? icon(t.icon) : ""}${t.text ? `<span>${esc(t.text)}</span>` : ""}</button>`;
}

/** What a file is, as its badge says it: a letter for documents, a small picture for the rest. */
export function badgeHtml(name: string) {
  const office = readsAsOfficeName(name);
  const x = ext(name);
  const k = kindOf(name);
  const [cls, face] =
    x === "pdf"
      ? ["pdf", "PDF"]
      : office === "sheet" || isCsv(name)
        ? ["xls", "X"]
        : office === "word"
          ? ["doc", "W"]
          : office === "slides"
            ? ["ppt", "P"]
            : k === "image"
              ? ["img", icon("image")]
              : k === "video"
                ? ["vid", icon("film")]
                : k === "audio"
                  ? ["aud", icon("music")]
                  : k === "archive"
                    ? ["zip", icon("archive")]
                    : k === "book"
                      ? ["book", icon("fBook")]
                      : ["txt", icon("doc")];
  return `<span class="vf-badge ${cls}" aria-hidden="true">${face}</span>`;
}

/** ‹ 3 of 12 ›, at the very left. */
export const navHtml = () =>
  `<div class="vf-nav" hidden><button type="button" class="vf-ib" data-a="prev" title="${esc(keys("Previous file (⌥←)"))}" aria-label="Previous file">${icon("chevLeft")}</button><span class="vf-of"></span><button type="button" class="vf-ib" data-a="next" title="${esc(keys("Next file (⌥→)"))}" aria-label="Next file">${icon("chevRight")}</button></div>`;

export function setNav(root: ParentNode, at: number, n: number) {
  const nav = root.querySelector<HTMLElement>(".vf-nav");
  if (!nav) return;
  nav.hidden = at < 0 || n < 2;
  nav.querySelector(".vf-of")!.textContent = `${(at + 1).toLocaleString()} of ${n.toLocaleString()}`;
  nav.querySelector<HTMLButtonElement>('[data-a="prev"]')!.disabled = at <= 0;
  nav.querySelector<HTMLButtonElement>('[data-a="next"]')!.disabled = at >= n - 1;
}

export const idHtml = (name: string, size: number, id = "") =>
  `<div class="vf-id" data-tauri-drag-region>${badgeHtml(name)}<b class="vf-name"${id ? ` id="${id}"` : ""} title="${esc(name)}">${esc(name)}</b><small class="vf-size">${size ? fmtSize(size) : ""}</small><span class="vf-chip" hidden></span></div>`;

/** Print · Share · own window | Info · ⋯: the same on every file. ⋯ is always the last tool. */
export const alwaysHtml = (o: { print?: boolean; share?: boolean; window?: boolean }) =>
  [
    o.print && toolHtml({ id: "print", icon: "print", label: "Print…", key: "⌘P" }),
    o.share && toolHtml({ id: "share", icon: "share", label: "Share…" }),
    o.window && toolHtml({ id: "window", icon: "windowPlus", label: "Open in its own window", key: "⇧↵" }),
    toolHtml("|"),
    toolHtml({ id: "info", icon: "info", label: "Info", key: "⌘I", on: false }),
    toolHtml({ id: "more", icon: "more", label: "More", menu: true }),
  ]
    .filter(Boolean)
    .join("");

export const editHtml = (key = "") =>
  `<button type="button" class="vf-edit" data-a="edit" title="${esc(keys(key ? `Edit (${key})` : "Edit"))}">${icon("pencil")}<span>Edit</span></button>`;

/** − ——●—— + 100 % ▾, at the right end of the bar below: zoom is only there. */
export const zoomHtml = () =>
  `<div class="vf-zoom" role="group" aria-label="Zoom">${toolHtml({ id: "zout", icon: "minus", label: "Zoom out", key: "⌘−" })}<input class="vf-range" type="range" min="0" max="100" step="1" value="0" aria-label="Zoom" />${toolHtml({ id: "zin", icon: "plus", label: "Zoom in", key: "⌘+" })}<button type="button" class="vf-pct" data-a="zmenu" aria-haspopup="menu" title="Zoom to…"><span>100%</span>${icon("chevDown")}</button></div>`;

/** Buttons that choose one of a few views (Fit | Actual size, Page | Source). */
export const segHtml = (label: string, items: { id: string; text: string; key?: string }[], on: string) =>
  `<div class="vf-seg" role="group" aria-label="${esc(label)}">${items.map((i) => `<button type="button" data-a="${i.id}" class="${i.id === on ? "on" : ""}" aria-pressed="${i.id === on}"${i.key ? ` title="${esc(keys(`${i.text} (${i.key})`))}"` : ""}>${esc(i.text)}</button>`).join("")}</div>`;

export function setSeg(root: ParentNode, on: string) {
  for (const b of root.querySelectorAll<HTMLElement>(".vf-seg button")) {
    b.classList.toggle("on", b.dataset.a === on);
    b.setAttribute("aria-pressed", String(b.dataset.a === on));
  }
}

/** What zoom a view offers. `at` 0..1 is where the slider stands. */
export type Zoom = { pct: number; at: number; to: (at: number) => void };

export function setZoom(root: ParentNode, z: Zoom | null) {
  const box = root.querySelector<HTMLElement>(".vf-zoom");
  if (!box) return;
  box.hidden = !z;
  if (!z) return;
  const r = box.querySelector<HTMLInputElement>(".vf-range")!;
  r.value = String(Math.round(z.at * 100));
  r.style.setProperty("--f", String(z.at));
  box.querySelector(".vf-pct span")!.textContent = `${Math.round(z.pct)}%`;
}

const HINT_MS = 4000;
let hintTimer = 0;

/** One line over the bottom of the stage for 4 seconds ("Press Edit to make changes"). */
export function hint(host: HTMLElement, text: string, o: { key?: string; button?: string; run?: () => void } = {}) {
  host.querySelector(".vf-hint")?.remove();
  const b = document.createElement("div");
  b.className = "vf-hint";
  b.setAttribute("role", "status");
  b.innerHTML = `<span>${esc(text)}</span>${o.key ? `<kbd>${esc(keys(o.key))}</kbd>` : ""}${o.button ? `<button type="button">${esc(o.button)}</button>` : ""}`;
  if (o.run) b.querySelector("button")?.addEventListener("click", (ev) => (ev.stopPropagation(), b.remove(), o.run!()));
  host.append(b);
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => b.remove(), HINT_MS);
}

/** The Edit button lights up for a moment: that's where typing starts (X4). */
export function glow(root: ParentNode) {
  const b = root.querySelector<HTMLElement>(".vf-edit");
  if (!b) return;
  b.classList.add("hot");
  setTimeout(() => b.classList.remove("hot"), HINT_MS);
}

/** One card for everything that isn't the file itself (design X7): loading, a password, can't be read. */
export type Card = {
  name: string;
  /** Icon of the picture tile; the file's own badge colors otherwise. */
  icon?: string;
  title: string;
  text?: string;
  /** A command to run in a terminal, shown to be copied. */
  command?: string;
  /** 0..1, or -1 for "working, no numbers". */
  progress?: number;
  buttons?: { id: string; text: string; primary?: boolean; icon?: string; run: () => unknown }[];
};

export function cardEl(c: Card) {
  const el = document.createElement("div");
  el.className = "vf-card";
  el.setAttribute("role", "status");
  el.innerHTML = `<span class="vf-tile">${c.icon ? icon(c.icon) : badgeHtml(c.name)}</span><b></b><p></p>${c.command ? `<code>${esc(c.command)}</code>` : ""}
    ${c.progress === undefined ? "" : `<span class="vf-prog${c.progress < 0 ? " wait" : ""}" role="progressbar"><i style="width:${Math.max(0, Math.min(1, c.progress)) * 100}%"></i></span>`}
    ${c.buttons?.length ? `<div class="vf-btns">${c.buttons.map((b) => `<button type="button" data-c="${b.id}"${b.primary ? ' class="primary"' : ""}>${b.icon ? icon(b.icon) : ""}${esc(b.text)}</button>`).join("")}</div>` : ""}`;
  el.querySelector("b")!.textContent = c.title;
  const p = el.querySelector("p")!;
  p.textContent = c.text ?? "";
  p.hidden = !c.text;
  el.addEventListener("click", (ev) => {
    const id = (ev.target as Element).closest<HTMLElement>("[data-c]")?.dataset.c;
    const b = c.buttons?.find((x) => x.id === id);
    if (b) (ev.stopPropagation(), void b.run());
  });
  return el;
}

/** The card's numbers as they change. */
export function cardProgress(el: HTMLElement, title: string, at: number) {
  el.querySelector("b")!.textContent = title;
  const bar = el.querySelector<HTMLElement>(".vf-prog");
  bar?.classList.toggle("wait", at < 0);
  if (at >= 0) bar?.querySelector("i")?.style.setProperty("width", `${Math.min(1, at) * 100}%`);
}

/** "Move to Trash" and "Show in Finder" as this system says them. */
export const SYS = {
  reveal: IS_MAC
    ? "Show in Finder"
    : navigator.userAgent.includes("Windows")
      ? "Show in File Explorer"
      : "Show in file manager",
  trash: navigator.userAgent.includes("Windows") ? "Move to Recycle Bin" : "Move to Trash",
};

/** Bars (hidden or not) are remembered per device; F turns them. */
const BAR_KEY = "pv-bar-off";
let memory = false;
export function barsOff() {
  try {
    return !!localStorage.getItem(BAR_KEY);
  } catch {
    return memory;
  }
}
export function toggleBars() {
  memory = !barsOff();
  try {
    if (memory) localStorage.setItem(BAR_KEY, "1");
    else localStorage.removeItem(BAR_KEY);
  } catch {
    /* this window only */
  }
  applyBars();
}
/** Hidden bars come back while the pointer is at the window's top edge, or while a menu of theirs is open. */
export function applyBars() {
  document.body.classList.toggle("vf-bare", barsOff());
}
export function bindBars() {
  applyBars();
  // A click on a bar's button leaves the keys with the file (WebKit does that by itself, Edge doesn't).
  // Something being typed still loses them, which is how it's taken in.
  document.addEventListener("mousedown", (ev) => {
    if (!(ev.target as Element).closest?.(":is(.vf-top, .vf-foot) button")) return;
    const at = document.activeElement;
    if (!at?.matches("input:not([type=range]), textarea, [contenteditable]") || at.closest(".ox-ced.idle"))
      ev.preventDefault();
  });
  document.addEventListener("mousemove", (ev) => {
    if (!document.body.classList.contains("vf-bare")) return;
    const peek = document.body.classList.contains("vf-peek");
    const want = ev.clientY < (peek ? 60 : 6) || ev.clientY > innerHeight - (peek ? 44 : 4);
    const menu = document.getElementById("popover")?.hidden === false;
    if (want !== peek && !(peek && menu)) document.body.classList.toggle("vf-peek", want);
  });
}

/** F6 / ⇧F6 through the parts of the frame: the file, the top bar, the tool row, the column, the bar
 *  below. Each remembers the button last used. Inside a bar ← → move, Esc goes back to the file. */
const lastIn = new WeakMap<HTMLElement, HTMLElement>();
const focusables = (bar: HTMLElement) =>
  [...bar.querySelectorAll<HTMLElement>("button, input, select")].filter(
    (b) => !(b as HTMLButtonElement).disabled && b.offsetParent && b.tabIndex >= -1,
  );
export function cycleParts(parts: (HTMLElement | null | undefined)[], file: () => void, back: boolean) {
  const bars = parts.filter((p): p is HTMLElement => !!p && !!p.offsetParent && focusables(p).length > 0);
  const now = bars.findIndex((b) => b.contains(document.activeElement));
  const next = back ? (now < 0 ? bars.length - 1 : now - 1) : now + 1;
  const bar = bars[next];
  if (!bar) return file();
  const last = lastIn.get(bar);
  (last?.isConnected && last.offsetParent ? last : focusables(bar)[0]).focus();
}
/** ← → Home End Esc in a focused bar; true when taken. */
export function barKey(ev: KeyboardEvent, file: () => void) {
  const at = document.activeElement as HTMLElement | null;
  const bar = at?.closest<HTMLElement>("[data-bar]");
  if (!bar || !at || at.matches("input:not([type=range])")) return false;
  if (ev.key === "Escape") return (file(), true);
  if (at.matches("input[type=range]")) return ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key);
  const list = focusables(bar);
  const i = list.indexOf(at);
  const to =
    ev.key === "ArrowRight"
      ? i + 1
      : ev.key === "ArrowLeft"
        ? i - 1
        : ev.key === "Home"
          ? 0
          : ev.key === "End"
            ? -1
            : null;
  if (to === null || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  list.at(to % list.length)!.focus();
  return true;
}
document.addEventListener("focusin", (ev) => {
  const t = ev.target as HTMLElement;
  const bar = t.closest?.<HTMLElement>("[data-bar]");
  if (bar) lastIn.set(bar, t);
});

/** The window's own full screen: without traffic lights the bar starts at the left edge. */
export function bindFull() {
  const sync = () =>
    getCurrentWindow()
      .isFullscreen()
      .then(
        (on) => document.body.classList.toggle("is-full", on),
        () => {},
      );
  window.addEventListener("resize", () => void sync());
  void sync();
}
export const toggleFull = () => {
  const w = getCurrentWindow();
  void w.isFullscreen().then((on) => w.setFullscreen(!on));
};

/** The name in the bar becomes a field: ↵ takes the new one, Esc or a click elsewhere leaves it.
 *  `check` says what's wrong with a name ("" when it's fine). */
export function renameField(root: ParentNode, name: string, check: (n: string) => string): Promise<string | null> {
  const b = root.querySelector<HTMLElement>(".vf-name")!;
  if (b.hidden) return Promise.resolve(null);
  const f = document.createElement("input");
  f.className = "vf-rename";
  f.value = name;
  f.spellcheck = false;
  f.setAttribute("aria-label", "New name");
  b.hidden = true;
  b.after(f);
  f.focus();
  const dot = name.lastIndexOf(".");
  f.setSelectionRange(0, dot > 0 ? dot : name.length);
  return new Promise((done) => {
    let over = false;
    const end = (v: string | null) => {
      if (over) return;
      over = true;
      f.remove();
      b.hidden = false;
      done(v);
    };
    f.addEventListener("input", () => {
      const why = check(f.value.trim());
      f.classList.toggle("bad", !!why);
      f.title = why;
    });
    f.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      const v = f.value.trim();
      if (ev.key === "Escape") return (ev.preventDefault(), end(null));
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      if (v === name) return end(null);
      const why = check(v);
      if (why) return hint(f.closest<HTMLElement>("#preview, .vf-own") ?? document.body, why);
      end(v);
    });
    f.addEventListener("blur", () => end(null));
  });
}
