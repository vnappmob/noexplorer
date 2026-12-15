// The list's columns (design F8): Name · Date modified · (Date created) · Size, each width dragged
// on the header, which columns show and the extension chips chosen from the ⚙ button before Name
// or a right-click on the header. Per pane kind and device (localStorage), like the view mode.
// Folders always come first.

import { openMenu, type MenuItem } from "./popover";
import type { Pane } from "./pane";
import { icon } from "./icons";
import { store } from "./util";

export type ColKey = "modified" | "created" | "size";

type Prefs = {
  /** Shown columns besides Name. */
  modified: boolean;
  created: boolean;
  size: boolean;
  /** File extensions as a chip at the end of the name, the name without them. */
  ext: boolean;
  /** The folder's count and size beside "Name". */
  count: boolean;
  /** Widths in px (0 = the default). */
  w: Record<ColKey, number>;
};

const DEF: Prefs = {
  modified: true,
  created: false,
  size: true,
  ext: true,
  count: true,
  w: { modified: 0, created: 0, size: 0 },
};
/** Default widths, in em of the list's text so they follow the text size. */
const EM: Record<ColKey, number> = { modified: 10, created: 10, size: 7 };
const ORDER: ColKey[] = ["modified", "created", "size"];
const LABEL: Record<ColKey, string> = { modified: "Date modified", created: "Date created", size: "Size" };
const SORT_LABEL: Record<string, string> = { name: "Name", ...LABEL };
const MIN = 56;
/** The name column never gets narrower than this by dragging. */
const NAME_MIN = 120;

const cache: Record<string, Prefs> = {};
export function colPrefs(kind: string): Prefs {
  if (!cache[kind]) {
    let p: Partial<Prefs> = {};
    try {
      p = JSON.parse(store.get(`${kind}.cols`) || "{}");
    } catch {
      /* keep the defaults */
    }
    cache[kind] = { ...DEF, ...p, w: { ...DEF.w, ...(p.w ?? {}) } };
  }
  return cache[kind];
}
const save = (kind: string) => store.set(`${kind}.cols`, JSON.stringify(cache[kind]));

/** The columns a pane of this kind shows, in order. Date created needs a disk (remotes don't say). */
export function shownCols(p: Pane): ColKey[] {
  const c = colPrefs(p.kind);
  return ORDER.filter((k) => c[k] && !(k === "created" && p.isRemote));
}

/** Splits "report.pdf" into ["report", "PDF"] for the chip; names without a short extension stay whole. */
export function splitExt(name: string, dir: boolean): [string, string] {
  // "archive.tar.gz" is one kind of file: the chip says TAR.GZ.
  const two = dir ? null : /\.tar\.(gz|bz2|xz|zst)$/i.exec(name);
  if (two && two.index > 0) return [name.slice(0, two.index), two[0].slice(1).toUpperCase()];
  const dot = dir ? -1 : name.lastIndexOf(".");
  if (dot <= 0 || name.length - dot > 6 || / /.test(name.slice(dot))) return [name, ""];
  return [name.slice(0, dot), name.slice(dot + 1).toUpperCase()];
}

/** Lays the header out for `p` and sets the grid every row uses (`--cols-t`). */
export function applyColumns(p: Pane) {
  const c = colPrefs(p.kind);
  const shown = shownCols(p);
  const head = p.el.querySelector<HTMLElement>(".cols");
  if (!head) return;
  const width = (k: ColKey) => (c.w[k] ? `${c.w[k]}px` : `${EM[k]}em`);
  p.el.style.setProperty("--cols-t", ["minmax(0, 1fr)", ...shown.map(width)].join(" "));
  p.el.classList.toggle("ext-chips", c.ext);
  p.el.classList.toggle("no-count", !c.count);
  const have = [...head.querySelectorAll<HTMLElement>(":scope > [data-sort]")].map((s) => s.dataset.sort).join();
  if (have !== shown.join()) {
    head.querySelectorAll(":scope > [data-sort]").forEach((s) => s.remove());
    for (const k of shown) {
      const s = document.createElement("span");
      s.dataset.sort = k;
      // The grip on a column's leading edge widens it (the name column takes what's left).
      s.innerHTML = `<i class="col-grip" data-col="${k}"></i><b class="lbl"></b>`;
      head.append(s);
    }
  }
  // Grid and gallery have no columns to line up with: sorting is one dropdown (styles.css shows it).
  let dd = head.querySelector<HTMLElement>(":scope > .sort-dd");
  if (!dd) {
    dd = document.createElement("button");
    dd.setAttribute("type", "button");
    dd.className = "sort-dd";
    dd.setAttribute("aria-haspopup", "menu");
    head.append(dd);
  }
  const by = (p.sortBy === "size" && p.atDrives ? "Space" : SORT_LABEL[p.sortBy]) ?? "Name";
  dd.innerHTML = `<span class="lbl"></span>${icon(p.sortDir > 0 ? "arrowUp" : "arrowDown")}${icon("chevDown")}`;
  dd.querySelector(".lbl")!.textContent = by;
  dd.title = `Sorted by ${by.toLowerCase()}, ${p.sortDir > 0 ? "ascending" : "descending"}`;
  head.querySelectorAll<HTMLElement>(":scope > [data-sort] .lbl").forEach((l) => {
    const k = l.parentElement!.dataset.sort as ColKey;
    l.textContent = k === "size" && p.atDrives ? "Space" : LABEL[k];
  });
}

/** Header events: sort on click, the column menu on right-click, widths by dragging a grip. */
/** `sort(by)` flips the order when `by` is already the sort; `sort(by, dir)` sets both. */
export function bindColumns(p: Pane, sort: (by: string, dir?: number) => void) {
  const head = p.el.querySelector<HTMLElement>(".cols")!;
  // A drag on a grip ends with a click on whatever is under the pointer: don't let it sort.
  let dragged = false;
  head.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    if (dragged) return void (dragged = false);
    if (t.closest(".col-grip, .count, .col-menu, .sort-dd")) return;
    const s = t.closest<HTMLElement>("[data-sort]");
    if (s) sort(s.dataset.sort!);
  });
  // The ⚙ button before Name and a right-click anywhere on the header open the same menu.
  const btn = head.querySelector<HTMLElement>(".col-menu")!;
  const open = () => openMenu(btn, menu(p), { width: 230, toggles: true });
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    open();
  });
  const dd = () => head.querySelector<HTMLElement>(":scope > .sort-dd")!;
  head.addEventListener("click", (ev) => {
    if (!(ev.target as HTMLElement).closest(".sort-dd")) return;
    ev.stopPropagation();
    openMenu(dd(), sortMenu(p, sort), { width: 200, toggles: true });
  });
  head.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    open();
  });
  // The line between two columns follows the pointer and nothing else moves: next to Name only
  // this column changes (Name takes what's left); between two columns they trade width, so the
  // columns after them stay where they are.
  head.addEventListener("mousedown", (ev) => {
    const g = (ev.target as HTMLElement).closest<HTMLElement>(".col-grip");
    if (!g || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const k = g.dataset.col as ColKey;
    const shown = shownCols(p);
    const prev = shown[shown.indexOf(k) - 1];
    const widthOf = (key: ColKey) =>
      head.querySelector<HTMLElement>(`:scope > [data-sort="${key}"]`)!.getBoundingClientRect().width;
    const name = head.querySelector<HTMLElement>(":scope > .name-h")!.getBoundingClientRect().width;
    const w0 = widthOf(k);
    const p0 = prev ? widthOf(prev) : 0;
    const c = colPrefs(p.kind);
    // Every shown column gets a pixel width now, so later columns don't change with the text size.
    for (const key of shown) c.w[key] = Math.round(widthOf(key));
    const x0 = ev.clientX;
    document.body.classList.add("col-resizing");
    const move = (e: MouseEvent) => {
      dragged = true;
      // Right is positive: the line moves right, this column narrows.
      let d = e.clientX - x0;
      if (prev) {
        d = Math.min(Math.max(d, MIN - p0), w0 - MIN);
        c.w[prev] = Math.round(p0 + d);
      } else d = Math.min(Math.max(d, NAME_MIN - name), w0 - MIN);
      c.w[k] = Math.round(w0 - d);
      applyColumns(p);
    };
    const up = () => {
      document.body.classList.remove("col-resizing");
      window.removeEventListener("mousemove", move);
      // A click without a drag leaves nothing to swallow.
      setTimeout(() => (dragged = false));
      save(p.kind);
      everyPane(p.kind);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up, { once: true });
  });
  head.addEventListener("dblclick", (ev) => {
    const g = (ev.target as HTMLElement).closest<HTMLElement>(".col-grip");
    if (!g) return;
    colPrefs(p.kind).w[g.dataset.col as ColKey] = 0;
    save(p.kind);
    everyPane(p.kind);
  });
}

/** Panes that share these settings redraw (every remote view, or this computer's pane). */
let panesOf: (kind: string) => Pane[] = () => [];
export const setPaneSource = (f: (kind: string) => Pane[]) => void (panesOf = f);
function everyPane(kind: string) {
  for (const v of panesOf(kind)) {
    applyColumns(v);
    v.render();
  }
}

function sortMenu(p: Pane, sort: (by: string, dir?: number) => void): MenuItem[] {
  const keys = ["name", "modified", ...(p.isRemote ? [] : ["created"]), "size"];
  return [
    { header: "Sort by" },
    ...keys.map((k) => ({
      label: k === "size" && p.atDrives ? "Space" : SORT_LABEL[k],
      checked: p.sortBy === k,
      run: () => sort(k, p.sortBy === k ? p.sortDir : 1),
    })),
    { sep: true },
    { label: "Ascending", checked: p.sortDir > 0, run: () => sort(p.sortBy, 1) },
    { label: "Descending", checked: p.sortDir < 0, run: () => sort(p.sortBy, -1) },
  ];
}

function menu(p: Pane): MenuItem[] {
  const c = colPrefs(p.kind);
  const flip = (k: "modified" | "created" | "size" | "ext" | "count") => () => {
    c[k] = !c[k];
    save(p.kind);
    everyPane(p.kind);
  };
  const items: MenuItem[] = [
    { header: "Columns" },
    { label: "Date modified", checked: c.modified, run: flip("modified") },
  ];
  if (!p.isRemote) items.push({ label: "Date created", checked: c.created, run: flip("created") });
  items.push(
    { label: "Size", checked: c.size, run: flip("size") },
    { sep: true },
    { label: "File extension chips", checked: c.ext, run: flip("ext") },
    { label: "Show item count", checked: c.count, run: flip("count") },
    { sep: true },
    {
      label: "Reset column widths",
      run: () => {
        c.w = { ...DEF.w };
        save(p.kind);
        everyPane(p.kind);
      },
    },
  );
  return items;
}
