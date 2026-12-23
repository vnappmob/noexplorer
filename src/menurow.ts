// Windows and Linux: the menus while a file is open (design X9). The row is out of sight until Alt (let go
// alone) or F10; Alt+F opens File at once. ← → go between menus, Esc puts the row away. Alt with a
// click, a wheel turn or Tab is somebody else's.

import { closeMenu, openMenu, popSubKey, type MenuItem } from "./popover";
import { esc, keys } from "./util";
import type { Menu } from "./viewmenu";

const isOpen = () => document.getElementById("popover")?.hidden === false;

export function rowItems(m: Menu): MenuItem[] {
  const out: MenuItem[] = [];
  for (const e of m.items) {
    if (e === "-") {
      if (out.length && !("sep" in out.at(-1)!)) out.push({ sep: true });
    } else if (!("system" in e))
      out.push({
        label: e.label,
        badge: e.key && keys(e.key),
        checked: e.checked,
        disabled: e.enabled === false,
        run: () => e.run(),
        items: e.sub,
      });
  }
  while (out.length && "sep" in out.at(-1)!) out.pop();
  return out;
}

/** `menus` null: not now (no file is open), the keys stay whoever's they were. */
export function setupMenuRow(menus: () => Menu[] | null) {
  let row: HTMLElement | null = null;
  let at = 0;
  let alone = false;
  const hide = () => {
    row?.remove();
    row = null;
  };
  const show = (list: Menu[]) => {
    hide();
    row = document.createElement("nav");
    row.className = "vf-menurow";
    row.setAttribute("role", "menubar");
    row.setAttribute("aria-label", "Menu");
    row.innerHTML = list
      .map(
        (m, i) =>
          `<button type="button" role="menuitem" aria-haspopup="menu" data-i="${i}"><u>${esc(m.title[0])}</u>${esc(m.title.slice(1))}</button>`,
      )
      .join("");
    row.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("button");
      if (b) (ev.stopPropagation(), open(Number(b.dataset.i)));
    });
    document.body.append(row);
    pick(0);
  };
  const pick = (i: number) => {
    const all = row!.querySelectorAll<HTMLElement>("button");
    at = (i + all.length) % all.length;
    all[at].focus();
  };
  const open = (i: number) => {
    const list = menus();
    if (!list || !row) return;
    pick(i);
    closeMenu();
    openMenu(row.children[at] as HTMLElement, rowItems(list[at]), { width: 280 });
  };
  for (const t of ["mousedown", "wheel"] as const)
    window.addEventListener(
      t,
      (ev) => {
        alone = false;
        if (row && !(ev.target as Element).closest?.(".vf-menurow, #popover, .flyout")) hide();
      },
      { capture: true, passive: true },
    );
  window.addEventListener("blur", () => ((alone = false), hide()));
  // On the window, so before the open menu's own keys (popover.ts): Esc in a menu leaves the row.
  window.addEventListener(
    "keydown",
    (ev) => {
      const list = menus();
      const took = () => (ev.preventDefault(), ev.stopPropagation());
      alone = !!list && ev.key === "Alt" && !ev.ctrlKey && !ev.shiftKey && !ev.metaKey;
      if (!list || document.querySelector("dialog[open]")) return;
      if (ev.key === "F10" && !ev.shiftKey) return (took(), row ? hide() : show(list));
      if (ev.altKey && !ev.ctrlKey && !ev.shiftKey && /^Key[A-Z]$/.test(ev.code)) {
        const i = list.findIndex((m) => `Key${m.title[0].toUpperCase()}` === ev.code);
        if (i >= 0) return (took(), show(list), open(i));
      }
      if (!row) return;
      if (ev.key === "Escape") {
        took();
        if (isOpen()) return (closeMenu(), pick(at));
        return hide();
      }
      if (popSubKey(ev)) return;
      const step = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
      if (step) {
        took();
        return isOpen() ? open(at + step) : pick(at + step);
      }
      if (isOpen()) return;
      if (ev.key === "ArrowDown" || ev.key === "Enter" || ev.key === " ") return (took(), open(at));
      const i = list.findIndex((m) => m.title[0].toLowerCase() === ev.key.toLowerCase());
      if (i >= 0) return (took(), open(i));
      if (ev.key !== "Alt") hide();
    },
    true,
  );
  document.addEventListener(
    "keyup",
    (ev) => {
      const list = menus();
      if (ev.key === "Alt" && alone && list) {
        ev.preventDefault();
        ev.stopPropagation();
        if (row) hide();
        else show(list);
      }
      alone = false;
    },
    true,
  );
  // A row of a menu was chosen: the menus go with it.
  document.addEventListener("click", (ev) => row && !(ev.target as Element).closest?.(".vf-menurow") && hide());
}
