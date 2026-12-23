// Dropdown menus anchored to a button (account, bucket, this computer, "⋯"). One menu open at a
// time in #popover; closes on outside click, Escape, or after choosing. Keyboard: ↑/↓, Enter, typing
// in the optional search box filters the items.

import { icon } from "./icons";
import { hasSub, hoverSub, openSub, setSub, subKey } from "./submenu";
import { $, esc, keys } from "./util";

export type MenuItem =
  | { sep: true }
  | { header: string }
  /** A stepped slider with a header that names its value (the view menu's tile size, gallery.ts). */
  | {
      slider: {
        label: string;
        value: number;
        max: number;
        names: string[];
        /** Icons at the low and high ends. */
        ends: [string, string];
        hint?: string;
        set: (v: number) => void;
      };
    }
  | {
      label: string;
      sub?: string;
      /** Icon name from icons.ts, shown in a tinted square. */
      icon?: string;
      /** A picture instead of the icon (a folder's cover in the gallery's folder menu); a trusted URL. */
      img?: string;
      /** Extra classes for the icon square (e.g. "acct-ico"). */
      iconClass?: string;
      /** Inline CSS variables for the icon square (an account's color, colors.ts). */
      iconStyle?: string;
      badge?: string;
      checked?: boolean;
      /** Shown dimmed and does nothing (the menu bar's items that can't run now, menubar.ts). */
      disabled?: boolean;
      run: () => unknown;
      /** Rows of its own, beside it (submenu.ts); `run` isn't used then. */
      items?: () => MenuItem[] | Promise<MenuItem[]>;
      /** A second action as a small button at the row's end (shown on hover, or always with `always`;
       *  ⌘↵ from the keyboard). */
      side?: { icon: string; title: string; run: () => unknown; always?: boolean };
      /** A thin bar under the label: how full a drive is (0..1; amber past 80 %). */
      meter?: number;
      /** The row's tooltip (a drive's path). */
      title?: string;
    };

type Runnable = Extract<MenuItem, { run: () => unknown }>;

let anchorEl: HTMLElement | null = null;
let items: MenuItem[] = [];
let hl = -1;

const pop = () => $("popover");
const isRunnable = (m: MenuItem): m is Runnable => "run" in m;

export function closeMenu() {
  pop().hidden = true;
  anchorEl?.setAttribute("aria-expanded", "false");
  anchorEl = null;
}

export function isMenuOpenFor(el: HTMLElement) {
  return anchorEl === el && !pop().hidden;
}

/** Opens a menu under `anchor`. `search` adds a filter box (for long lists like buckets). */
/** `grid`: the rows as cards in that many columns (the gallery's subfolders, gallerynav.ts). */
/** `toggles`: on/off settings, where ✓ marks what's on (no "current item" tint). */
export function openMenu(
  anchor: HTMLElement,
  list: MenuItem[],
  opts: { search?: string; width?: number; grid?: number; toggles?: boolean } = {},
) {
  if (isMenuOpenFor(anchor)) return closeMenu(); // second click toggles it closed
  closeMenu();
  anchorEl = anchor;
  items = list;
  hostIn(anchor);
  anchor.setAttribute("aria-expanded", "true");
  const p = pop();
  p.classList.toggle("pop-grid", !!opts.grid);
  p.classList.toggle("pop-toggles", !!opts.toggles);
  p.style.setProperty("--pg-cols", String(opts.grid ?? 1));
  p.style.minWidth = `${Math.max(opts.width ?? 0, anchor.offsetWidth, 220)}px`;
  p.innerHTML =
    (opts.search
      ? `<label class="menu-search">${icon("search")}<input id="pop-q" placeholder="${esc(opts.search)}" spellcheck="false" autocomplete="off" /></label>`
      : "") + `<div id="pop-items"></div>`;
  render("");
  p.hidden = false;
  place(anchor);
  const q = p.querySelector<HTMLInputElement>("#pop-q");
  if (q) {
    q.addEventListener("input", () => render(q.value));
    q.focus();
  }
}

/** A menu at a point (a right-click): `open` gets an element there to hang it from. */
export function menuPoint(x: number, y: number, open: (at: HTMLElement) => void) {
  closeMenu();
  let at = document.getElementById("menu-point");
  if (!at) {
    at = document.createElement("i");
    at.id = "menu-point";
    at.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";
    document.body.append(at);
  }
  at.style.left = `${x}px`;
  at.style.top = `${y - 6}px`;
  open(at);
}

/** A modal <dialog> sits in the top layer, above anything outside it whatever its z-index: a menu
 *  opened from inside one has to live in that dialog to show above it (back in <body> otherwise). */
function hostIn(anchor: HTMLElement) {
  const p = pop();
  const host = anchor.closest<HTMLDialogElement>("dialog[open]") ?? document.body;
  if (p.parentElement !== host) host.append(p);
}

function place(anchor: HTMLElement) {
  const p = pop();
  const r = anchor.getBoundingClientRect();
  const w = p.offsetWidth;
  p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  const below = r.bottom + 6;
  p.style.top = `${below + p.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - p.offsetHeight - 6) : below}px`;
}

function render(filter: string) {
  const f = filter.trim().toLowerCase();
  const shown = items.filter((m) => !f || (isRunnable(m) && (m.label + " " + (m.sub ?? "")).toLowerCase().includes(f)));
  // `hl` indexes the item rows (.mi), not `shown` (headers and separators aren't rows). Nothing is
  // highlighted until the keyboard is used, except a typed filter: Enter picks its first match.
  hl = f ? 0 : -1;
  $("pop-items").innerHTML =
    shown
      .map((m, i) => {
        if ("sep" in m) return "<hr/>";
        if ("header" in m) return `<div class="mh">${esc(m.header)}</div>`;
        if ("slider" in m) {
          const sl = m.slider;
          return `<div class="mh mi-slider-h">${esc(sl.label)}<span>${esc(sl.names[sl.value] ?? "")}</span></div><label class="mi-slider" data-i="${items.indexOf(m)}">${icon(sl.ends[0])}<span class="mi-track" style="--f:${sl.value / sl.max}"><input type="range" min="0" max="${sl.max}" step="1" value="${sl.value}" aria-label="${esc(sl.label)}" /><span class="mi-stops">${"<i></i>".repeat(sl.max + 1)}</span></span><span class="big">${icon(sl.ends[1])}</span></label>${sl.hint ? `<div class="mi-hint">${esc(keys(sl.hint))}</div>` : ""}`;
        }
        const ico = m.img
          ? `<span class="mi-ico mi-cover"><img src="${esc(m.img)}" alt="" draggable="false" /></span>`
          : m.icon
            ? `<span class="mi-ico ${m.iconClass ?? ""}"${m.iconStyle ? ` style="${esc(m.iconStyle)}"` : ""}>${icon(m.icon)}</span>`
            : "";
        const sub = m.sub ? `<span class="mi-sub">${esc(m.sub)}</span>` : "";
        const meter =
          m.meter !== undefined
            ? `<span class="mi-meter${m.meter > 0.8 ? " full" : ""}"><i style="width:${Math.round(Math.min(1, Math.max(0, m.meter)) * 100)}%"></i></span>`
            : "";
        const badge = m.badge ? `<span class="mi-badge">${esc(keys(m.badge))}</span>` : "";
        const check = m.checked ? `<span class="mi-check">${icon("check")}</span>` : "";
        const side = m.side
          ? `<button class="mi-side" tabindex="-1" title="${esc(keys(m.side.title))}" aria-label="${esc(keys(m.side.title))}">${icon(m.side.icon)}</button>`
          : "";
        return `<div class="mi${m.checked ? " checked" : ""}${m.disabled ? " disabled" : ""}${m.side ? " has-side" : ""}${m.side?.always ? " side-always" : ""}" role="menuitem"${m.disabled ? ' aria-disabled="true"' : ""} data-i="${items.indexOf(m)}" data-s="${i}"${m.title ? ` title="${esc(m.title)}"` : ""}>${ico}<span class="mi-text"><span>${esc(m.label)}</span>${sub}${meter}</span>${badge}${check}${side}</div>`;
      })
      .join("") || `<div class="mh">No matches</div>`;
  for (const r of rows()) {
    const m = items[+r.dataset.i!];
    if (isRunnable(m) && m.items && !m.disabled) setSub(r, m.items, closeMenu);
  }
  paintHl();
}

function rows() {
  return [...$("pop-items").querySelectorAll<HTMLElement>(".mi")];
}

function paintHl(scroll = true) {
  rows().forEach((r, i) => r.classList.toggle("hl", i === hl));
  if (scroll) rows()[hl]?.scrollIntoView({ block: "nearest" });
}

/** For menu bars, which use ← → themselves: a row with a menu of its own takes them first. */
export const popSubKey = (ev: KeyboardEvent) => !pop().hidden && subKey(ev, rows()[hl]);

function choose(el: HTMLElement | undefined, side = false) {
  const m = el ? items[+el.dataset.i!] : undefined;
  if (side && !(m && isRunnable(m) && m.side)) return;
  if (m && isRunnable(m) && m.disabled) return;
  closeMenu();
  if (m && isRunnable(m)) (side ? m.side!.run : m.run)();
}

export function setupPopover() {
  pop().addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.closest(".mi-slider")) return; // the slider changes as it moves; the menu stays open
    const row = t.closest<HTMLElement>(".mi") ?? undefined;
    if (row && hasSub(row)) return (ev.stopPropagation(), void openSub(row));
    choose(row, !!t.closest(".mi-side"));
  });
  pop().addEventListener("input", (ev) => {
    const t = ev.target as HTMLInputElement;
    const row = t.closest<HTMLElement>(".mi-slider");
    const m = row ? items[+row.dataset.i!] : undefined;
    if (!m || !("slider" in m)) return;
    const v = Number(t.value);
    m.slider.value = v;
    // WebKit's own range doesn't repaint its filled part while dragging inside the menu: we draw it.
    t.parentElement?.style.setProperty("--f", String(v / m.slider.max));
    m.slider.set(v);
    const name = row!.previousElementSibling?.querySelector("span");
    if (name) name.textContent = m.slider.names[v] ?? "";
  });
  // The pointer moves the keyboard highlight too: one gray row, never two.
  pop().addEventListener("mousemove", (ev) => {
    const i = rows().indexOf((ev.target as HTMLElement).closest<HTMLElement>(".mi")!);
    if (i === hl) return;
    hl = i;
    paintHl(false);
    if (i >= 0) hoverSub(rows()[i]);
  });
  pop().addEventListener("mouseleave", () => hl >= 0 && ((hl = -1), paintHl(false)));
  document.addEventListener("mousedown", (ev) => {
    const t = ev.target as HTMLElement;
    if (!pop().hidden && !t.closest("#popover") && !(anchorEl && anchorEl.contains(t))) closeMenu();
  });
  // Capture phase so the menu gets keys before the global shortcuts (keyboard.ts).
  document.addEventListener(
    "keydown",
    (ev) => {
      if (pop().hidden || subKey(ev, rows()[hl])) return;
      const n = rows().length;
      if (ev.key === "Escape") closeMenu();
      else if (ev.key === "ArrowDown") hl = n ? (hl + 1) % n : -1;
      else if (ev.key === "ArrowUp") hl = n ? (hl < 0 ? n - 1 : (hl - 1 + n) % n) : -1;
      else if (ev.key === "Enter")
        return (ev.preventDefault(), ev.stopPropagation(), choose(rows()[hl], ev.metaKey || ev.ctrlKey));
      else return;
      ev.preventDefault();
      ev.stopPropagation();
      paintHl();
    },
    true,
  );
  window.addEventListener("resize", closeMenu);
  window.addEventListener("blur", closeMenu);
}
