// Menus inside menus (Open with ▸), for the right-click menu (menu.ts) and the dropdowns (popover.ts). A
// row given `setSub` opens its list beside it: on hover after a moment, on a click, or with → (← goes
// back). What's in it is asked for when it opens. The menus close with the one they hang from.

import { icon } from "./icons";
import type { MenuItem } from "./popover";
import { esc, keys } from "./util";

type Load = () => MenuItem[] | Promise<MenuItem[]>;
type Runnable = Extract<MenuItem, { run: () => unknown }>;
type Sub = { load: Load; close: () => void };
type Level = { el: HTMLElement; row: HTMLElement; items: MenuItem[]; hl: number };

const subs = new WeakMap<HTMLElement, Sub>();
let levels: Level[] = [];
let timer = 0;
/** Answers that come after the pointer went elsewhere are dropped. */
let asked = 0;

/** `close` closes the menu the row is in, once something was chosen. */
export function setSub(row: HTMLElement, load: Load, close: () => void) {
  subs.set(row, { load, close });
  row.classList.add("has-sub");
  row.setAttribute("aria-haspopup", "menu");
  row.setAttribute("aria-expanded", "false");
  row.insertAdjacentHTML("beforeend", `<span class="mi-more">${icon("chevRight")}</span>`);
}
export const hasSub = (row: HTMLElement | undefined) => !!row && subs.has(row);

/** Closes the menus from `from` on (0: all of them). */
function cut(from: number) {
  asked++;
  clearTimeout(timer);
  for (const l of levels.splice(from)) {
    l.el.remove();
    l.row.classList.remove("sub-open");
    l.row.setAttribute("aria-expanded", "false");
  }
}

const watch = new MutationObserver(() => {
  const l = levels[0];
  if (l && (!l.row.isConnected || l.row.closest<HTMLElement>(".menu")!.hidden)) cut(0);
});

/** `first`: from the keyboard, so its first row is picked. */
export async function openSub(row: HTMLElement, first = false) {
  const sub = subs.get(row);
  if (!sub) return;
  clearTimeout(timer);
  const depth = levels.findIndex((l) => l.el.contains(row)) + 1;
  if (levels[depth]?.row === row) {
    cut(depth + 1);
    if (first) pick(levels[depth], 0);
    return;
  }
  cut(depth);
  const mine = asked;
  const items = await sub.load();
  const parent = row.closest<HTMLElement>(".menu");
  if (mine !== asked || !row.isConnected || !parent || parent.hidden) return;
  const el = document.createElement("div");
  el.className = "menu flyout";
  el.setAttribute("role", "menu");
  const l: Level = { el, row, items, hl: -1 };
  el.innerHTML = items
    .map((m, i) =>
      "sep" in m
        ? "<hr/>"
        : "header" in m
          ? `<div class="mh">${esc(m.header)}</div>`
          : "run" in m
            ? `<div class="mi${m.checked ? " checked" : ""}${m.disabled ? " disabled" : ""}" role="menuitem" data-i="${i}"><span class="mi-tick">${m.checked ? icon("check") : ""}</span><span class="mi-text"><span>${esc(m.label)}</span>${m.sub ? `<span class="mi-sub">${esc(m.sub)}</span>` : ""}</span>${m.badge ? `<span class="mi-badge">${esc(keys(m.badge))}</span>` : ""}</div>`
            : "",
    )
    .join("");
  for (const r of rowsOf(l)) {
    const m = itemOf(l, r);
    if (m.items) setSub(r, m.items, sub.close);
  }
  // In a dialog, the menu lives there too (popover.ts `hostIn`).
  parent.parentElement!.append(el);
  if (!depth) {
    watch.disconnect();
    watch.observe(parent, { attributes: true, attributeFilter: ["hidden"], childList: true, subtree: true });
  }
  levels.push(l);
  row.classList.add("sub-open");
  row.setAttribute("aria-expanded", "true");
  place(el, row, parent);
  // A press in here isn't one outside the menu.
  el.addEventListener("mousedown", (ev) => ev.stopPropagation());
  el.addEventListener("mouseenter", () => clearTimeout(timer));
  el.addEventListener("mouseleave", () => pick(l, -1));
  el.addEventListener("mousemove", (ev) => {
    const r = (ev.target as Element).closest<HTMLElement>(".mi");
    const i = r ? rowsOf(l).indexOf(r) : -1;
    if (i === l.hl) return;
    pick(l, i, false);
    if (r) hoverSub(r);
  });
  el.addEventListener("click", (ev) => {
    const r = (ev.target as Element).closest<HTMLElement>(".mi");
    if (r) choose(l, r, ev);
  });
  if (first) pick(l, 0);
}

/** Beside the row, on the side with room; in a narrow window under it. */
function place(el: HTMLElement, row: HTMLElement, parent: HTMLElement) {
  const [r, p] = [row.getBoundingClientRect(), parent.getBoundingClientRect()];
  const [w, h] = [el.offsetWidth, el.offsetHeight];
  const right = p.right - 3;
  const left = p.left - w + 3;
  const beside = right + w <= innerWidth - 4 ? right : left >= 4 ? left : null;
  const x = beside ?? Math.max(4, innerWidth - w - 4);
  let y = beside === null ? r.bottom : r.top - 7;
  // Under the row and too low: over it, so the row stays in sight.
  if (beside === null && y + h > innerHeight - 4 && r.top - h >= 4) y = r.top - h;
  el.style.left = `${x}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - h - 4))}px`;
}

const rowsOf = (l: Level) => [...l.el.querySelectorAll<HTMLElement>(".mi")];
const itemOf = (l: Level, row: HTMLElement) => l.items[Number(row.dataset.i)] as Runnable;
function pick(l: Level, i: number, scroll = true) {
  l.hl = i;
  rowsOf(l).forEach((r, n) => r.classList.toggle("hl", n === i));
  if (scroll) rowsOf(l)[i]?.scrollIntoView({ block: "nearest" });
}

function choose(l: Level, row: HTMLElement, ev: Event) {
  const m = itemOf(l, row);
  if (m.disabled) return;
  if (hasSub(row)) return (ev.stopPropagation(), void openSub(row, ev.type === "keydown"));
  const close = subs.get(l.row)!.close;
  cut(0);
  close();
  m.run();
}

/** The pointer is on `row` of a menu: its own menu opens in a moment; another row's stays that long, so
 *  the way to it may cross other rows. */
export function hoverSub(row: HTMLElement) {
  clearTimeout(timer);
  const depth = levels.findIndex((l) => l.el.contains(row)) + 1;
  const open = levels[depth];
  if (open?.row === row) return;
  if (hasSub(row)) timer = window.setTimeout(() => void openSub(row), open ? 220 : 90);
  else if (open) timer = window.setTimeout(() => cut(depth), 260);
}

/** Keys while a menu is open; `row`: the one picked in the menu itself. True when taken. */
export function subKey(ev: KeyboardEvent, row: HTMLElement | undefined): boolean {
  const took = () => (ev.preventDefault(), ev.stopImmediatePropagation(), true);
  let at = levels.length - 1;
  while (at >= 0 && levels[at].hl < 0) at--;
  const l = levels[at];
  if (!l) {
    if ((ev.key === "ArrowRight" || ev.key === "Enter") && row && hasSub(row)) return (void openSub(row, true), took());
    if (!levels.length) return false;
    if (ev.key === "ArrowLeft") return (cut(0), took());
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") cut(0);
    return false;
  }
  const all = rowsOf(l);
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    cut(at + 1);
    pick(l, (l.hl + (ev.key === "ArrowDown" ? 1 : all.length - 1)) % all.length);
  } else if (ev.key === "ArrowLeft") cut(at);
  else if (ev.key === "ArrowRight") void openSub(all[l.hl], true);
  else if (ev.key === "Enter") choose(l, all[l.hl], ev);
  else return false;
  return took();
}
