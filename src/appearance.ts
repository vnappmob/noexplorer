// Per-device look & layout preferences (localStorage): theme, text size, pane split.
// Theme/size are applied as `data-theme` and `--fs` on <html>; styles.css does the rest.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { $, setSizeUnits, store, wkey, type SizeUnits } from "./util";

export type Theme = "system" | "light" | "dark";
/** Folder tree indent guides: while the pointer or focus is in the tree (default), always, or never. */
export type Guides = "hover" | "always" | "off";
export type FileIcons = "color" | "plain";
const SIZES = ["13", "14", "16", "18"];

export const appearance = {
  get theme(): Theme {
    const t = store.get("theme");
    return t === "light" || t === "dark" ? t : "system";
  },
  get size(): string {
    const s = store.get("textSize") ?? "";
    return SIZES.includes(s) ? s : "14";
  },
  get units(): SizeUnits {
    const u = store.get("sizeUnits");
    return u === "decimal" || u === "binary" ? u : "system";
  },
  /** File icons in their type's color (default), or all gray (F14). */
  get fileIcons(): FileIcons {
    return store.get("fileIcons") === "plain" ? "plain" : "color";
  },
  get guides(): Guides {
    const g = store.get("treeGuides");
    return g === "always" || g === "off" ? g : "hover";
  },
};

/** File sizes in 1000s or 1024s; panes redraw with the new numbers. */
export function setUnits(u: SizeUnits) {
  store.set("sizeUnits", u);
  setSizeUnits(u);
  window.dispatchEvent(new Event("sizeunits"));
}

export function applyAppearance() {
  const root = document.documentElement;
  const t = appearance.theme;
  if (t === "system") root.removeAttribute("data-theme");
  else root.dataset.theme = t;
  root.style.setProperty("--fs", `${appearance.size}px`);
  root.dataset.treeGuides = appearance.guides;
  root.dataset.fileIcons = appearance.fileIcons;
  // Native title bar / dialogs follow the chosen theme too (null = follow the OS).
  getCurrentWindow()
    .setTheme(t === "system" ? null : t)
    .catch(() => {});
}

export function setTheme(t: Theme) {
  store.set("theme", t);
  applyAppearance();
}

export function setGuides(g: Guides) {
  store.set("treeGuides", g);
  applyAppearance();
}

export function setFileIcons(v: FileIcons) {
  store.set("fileIcons", v);
  applyAppearance();
}

export function setTextSize(px: string) {
  store.set("textSize", px);
  applyAppearance();
  window.dispatchEvent(new Event("textsize")); // panes re-measure their row height
}

// ---------- pane splitter ----------

const MIN = 20; // % of the window, per pane

function setSplit(pct: number) {
  pct = Math.max(MIN, Math.min(100 - MIN, pct));
  $<HTMLElement>("panes").style.setProperty("--left", `${pct}%`);
  return pct;
}

export function setupSplitter() {
  const panes = $<HTMLElement>("panes");
  const splitter = panes.querySelector<HTMLElement>(".splitter")!;
  const saved = Number(store.get(wkey("split")));
  if (saved) setSplit(saved);

  splitter.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    document.body.classList.add("resizing");
    const rect = panes.getBoundingClientRect();
    let pct = 50;
    const move = (e: MouseEvent) => (pct = setSplit(((e.clientX - rect.left) / rect.width) * 100));
    const up = () => {
      document.body.classList.remove("resizing");
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      store.set(wkey("split"), pct.toFixed(1));
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
  splitter.addEventListener("dblclick", () => store.set(wkey("split"), String(setSplit(50))));
}
