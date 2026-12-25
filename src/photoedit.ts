// The picture editor (design O20, O21): crop, turn, straighten, resize, and color, over the preview.
// The picture itself is never changed while editing: `Edit` (photopixels.ts) says what was done, undo
// steps through those, and Save… draws the full picture once from the original (photosave.ts asks
// where it goes). Two tabs: Crop shows the whole picture with a box over it, Adjust what's left of it.

import { ask } from "./officeedit";
import { SAMPLE_ID } from "./state";
import { pixelsUrl } from "./thumbs";
import { idHtml, segHtml, setSeg, toolHtml } from "./frame";
import { icon } from "./icons";
import type { Pane } from "./pane";
import { pictureInfo, type PictureInfo } from "./photos";
import {
  auto,
  inside,
  kept,
  LOOK_NAMES,
  matrix,
  mirrored,
  NO_TONES,
  outSize,
  quarter,
  shaped,
  toner,
  TONES,
  towards,
  turned,
  UNTOUCHED,
  untoned,
  type Edit,
  type Look,
  type Rect,
  type Tones,
} from "./photopixels";
import { canEditPhoto, checkPhoto, savePhoto, type Saved } from "./photosave";
import type { Item } from "./types";
import { esc, IS_MAC, keys, toast } from "./util";
import { editingVideo } from "./videoedit";

const RATIOS: [string, number][] = [
  ["Free", 0],
  ["Original", 0],
  ["1 : 1", 1],
  ["5 : 4", 5 / 4],
  ["3 : 2", 3 / 2],
  ["16 : 9", 16 / 9],
];
const NAMES: Record<keyof Tones, string> = {
  brightness: "Brightness",
  contrast: "Contrast",
  highlights: "Highlights",
  shadows: "Shadows",
  saturation: "Saturation",
  warmth: "Warmth",
  tint: "Tint",
};
/** The picture on screen has at most this many pixels on its long side: sliders answer at once. */
const PREVIEW = 1600;
/** The most pixels a canvas is asked to hold. */
const MOST = 120e6;
const SIDE_MIN = 16;

let open: Editor | null = null;

/** This editor or the video one (videoedit.ts) is open: its keys and the menu bar's Undo / Redo are its own (menubar.ts). */
export const editingPhoto = () => open ?? editingVideo();

/** Around the editor: the preview (preview.ts) or a window of its own (docwin.ts). */
export type PhotoHost = {
  /** The frame it covers while it's open. */
  root: HTMLElement;
  /** Saved: as a new file (`key`), or over the picture itself. */
  saved: (s: Saved) => unknown;
  closed: () => void;
};

/** Opens the editor on the picture shown in `host`. */
export async function editPhoto(p: Pane, e: Item, host: PhotoHost) {
  if (open || !canEditPhoto(e)) return;
  if (p.account === SAMPLE_ID && p.isRemote) return toast("The tour's sample pictures can't be edited", true);
  const ed = (open = new Editor(p, e, host));
  await ed.start();
}

const canvas = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const twoD = (c: HTMLCanvasElement, space: PredefinedColorSpace, read = false) => {
  const x = c.getContext("2d", { colorSpace: space, willReadFrequently: read });
  if (!x) throw new Error("There isn't enough memory for this picture");
  x.imageSmoothingQuality = "high";
  return x;
};

/** Some color of the picture is outside sRGB: it's then edited and saved in Display P3. */
function wideColors(img: HTMLImageElement) {
  const k = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = canvas(Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k)));
  const x = c.getContext("2d", { colorSpace: "display-p3" });
  if (!x || x.getContextAttributes?.().colorSpace !== "display-p3") return false;
  x.drawImage(img, 0, 0, c.width, c.height);
  const { data } = x.getImageData(0, 0, c.width, c.height, { colorSpace: "display-p3" });
  const lin = Float32Array.from({ length: 256 }, (_, i) =>
    i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4,
  );
  let out = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [lin[data[i]], lin[data[i + 1]], lin[data[i + 2]]];
    const v = [1.2249 * r - 0.2247 * g, -0.042 * r + 1.0419 * g, -0.0197 * r - 0.0786 * g + 1.0979 * b];
    // A step or two past the edge is rounding.
    if (v.some((c) => c < -0.012 || c > 1.012)) out++;
  }
  return out > data.length / 4 / 2000;
}

class Editor {
  private el = document.createElement("div");
  private q = <T extends HTMLElement>(s: string) => this.el.querySelector<T>(s)!;
  private off = new AbortController();
  private img = new Image();
  private info!: PictureInfo;
  private opened = "";
  private w = 0;
  private h = 0;
  private space: PredefinedColorSpace = "srgb";
  /** The picture at screen size, as it is and with its colors changed. */
  private small!: HTMLCanvasElement;
  private toned!: HTMLCanvasElement;
  private tones = "";
  private now: Edit = UNTOUCHED;
  private past: Edit[] = [];
  private next: Edit[] = [];
  private tab: "crop" | "adjust" = "crop";
  private compare = false;
  private split = 0.5;
  /** The crop view: screen pixels a picture pixel, and where the picture's frame starts. */
  private at = { k: 1, x: 0, y: 0 };
  private busy = true;
  private frame = 0;
  private made: { of: string; what: Map<string, Promise<Blob>> } | null = null;

  constructor(
    private p: Pane,
    private e: Item,
    private host: PhotoHost,
  ) {
    this.el.className = "pe";
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", `Edit ${e.name}`);
    this.el.tabIndex = -1;
    const b = (a: string, ico: string, title: string) =>
      `<button type="button" class="ib" data-a="${a}" title="${esc(keys(title))}" aria-label="${esc(title.replace(/ \(.*\)$/, ""))}">${icon(ico)}</button>`;
    const slider = (id: string, name: string, min: number, max: number, step: number) =>
      `<label class="pe-s"><b>${name}</b><output data-v="${id}">0</output><input type="range" data-s="${id}" min="${min}" max="${max}" step="${step}" value="0" /></label>`;
    this.el.innerHTML = `<div class="vf-top pe-top" data-tauri-drag-region data-bar>
        ${idHtml(e.name, e.size)}
        ${segHtml(
          "Tools",
          [
            { id: "crop", text: "Crop" },
            { id: "adjust", text: "Adjust" },
          ],
          "crop",
        )}
        <div class="pe-r">${toolHtml({ id: "undo", icon: "undo", label: "Undo", key: "⌘Z" })}${toolHtml({ id: "redo", icon: "redo", label: "Redo", key: "⇧⌘Z" })}<button type="button" class="ox-cancel" data-a="cancel">Cancel</button><button type="button" class="vf-edit" data-a="save" title="${esc(keys("Save (⌘S)"))}">${icon("save")}<span>Save…</span></button></div>
      </div>
      <div class="pe-main"><div class="pe-stage"><div class="pe-wait">Opening the picture…</div></div>
        <div class="pe-side">
          <div data-tab="crop">
            <h4>Shape</h4><div class="pe-chips">${RATIOS.map(([n]) => `<button type="button" data-ratio="${n}">${n}</button>`).join("")}</div>
            <h4>Turn</h4><div class="pe-row">${b("left", "rotateLeft", "Rotate left (⌘L)")}${b("right", "rotateRight", "Rotate right (⌘R)")}${b("flip", "flip", "Flip")}</div>
            ${slider("angle", "Straighten", -45, 45, 0.1)}
            <h4>Size when saved</h4><div class="pe-row pe-size"><label><input type="number" min="1" data-n="w" aria-label="Width" /><small>px</small></label>×<label><input type="number" min="1" data-n="h" aria-label="Height" /><small>px</small></label></div><p class="pe-pct"></p>
            <span class="pe-gap"></span><button type="button" class="pe-b" data-a="reset-crop">Reset crop</button>
          </div>
          <div data-tab="adjust" hidden>
            <h4>Looks</h4><div class="pe-looks">${LOOK_NAMES.map((n) => `<button type="button" data-look="${n}"><canvas></canvas>${n}</button>`).join("")}</div>
            <h4>Light</h4>${TONES.slice(0, 4)
              .map((t) => slider(t, NAMES[t], -100, 100, 1))
              .join("")}
            <h4>Color</h4>${TONES.slice(4)
              .map((t) => slider(t, NAMES[t], -100, 100, 1))
              .join("")}
            <span class="pe-gap"></span><div class="pe-row"><button type="button" class="pe-b" data-a="auto">Auto</button><button type="button" class="pe-b" data-a="reset-tones">Reset</button><button type="button" class="pe-b" data-a="compare" aria-pressed="false">Compare</button></div>
          </div>
        </div></div>
      <div class="vf-foot pe-foot"><span class="pe-facts"></span></div>`;
    host.root.append(this.el);
    const signal = this.off.signal;
    this.el.addEventListener("click", (ev) => this.click(ev), { signal });
    this.el.addEventListener("input", (ev) => this.input(ev), { signal });
    this.el.addEventListener("change", (ev) => this.changed(ev), { signal });
    // Double-click a slider's name: back to the middle.
    this.el.addEventListener(
      "dblclick",
      (ev) => {
        const s = (ev.target as Element).closest(".pe-s");
        const id = s?.querySelector<HTMLInputElement>("input")?.dataset.s;
        if (id && !(ev.target as Element).matches("input")) this.set({ [id]: 0 } as Partial<Edit>);
      },
      { signal },
    );
    window.addEventListener("keydown", (ev) => this.key(ev), { capture: true, signal });
    // Nothing behind it moves.
    this.el.addEventListener("wheel", (ev) => ev.stopPropagation(), { signal });
    this.el.addEventListener("mousedown", (ev) => ev.stopPropagation(), { signal });
    this.el.addEventListener("contextmenu", (ev) => (ev.preventDefault(), ev.stopPropagation()), { signal });
    const ro = new ResizeObserver(() => !this.busy && this.draw());
    ro.observe(this.q(".pe-stage"));
    signal.addEventListener("abort", () => ro.disconnect());
    this.el.focus({ preventScroll: true });
  }

  async start() {
    try {
      this.img.crossOrigin = "anonymous";
      const [info, was] = await Promise.all([
        pictureInfo(this.p, this.e),
        checkPhoto(this.p, this.e).catch(() => null),
        (async () => {
          this.img.src = await pixelsUrl(this.p, this.e);
          await this.img.decode().catch(() => {
            throw new Error("NoExplorer can't read this format here");
          });
        })(),
      ]);
      if (open !== this) return;
      if (info.animated) throw new Error("This picture moves: editing would keep only its first frame");
      this.info = info;
      this.opened = was?.seen ?? "";
      this.w = this.img.naturalWidth;
      this.h = this.img.naturalHeight;
      if (!this.w || !this.h) throw new Error("NoExplorer can't read this format here");
      if (this.w * this.h > MOST) throw new Error("This picture is too big to edit here (over 120 megapixels)");
      this.space = wideColors(this.img) ? "display-p3" : "srgb";
      const k = Math.min(1, PREVIEW / Math.max(this.w, this.h));
      this.small = canvas(Math.max(1, Math.round(this.w * k)), Math.max(1, Math.round(this.h * k)));
      twoD(this.small, this.space, true).drawImage(this.img, 0, 0, this.small.width, this.small.height);
      this.toned = canvas(this.small.width, this.small.height);
      this.busy = false;
      this.stage();
      this.looks();
      this.render();
    } catch (err) {
      if (open !== this) return;
      this.close();
      toast(`Can't edit “${this.e.name}”: ${String(err).replace(/^Error: /, "")}`, true);
    }
  }

  /* ---------- what's done to it ---------- */

  /** One step: goes on the undo list. */
  private set(change: Partial<Edit>) {
    this.commit({ ...this.now, ...change });
  }
  private commit(e: Edit, from = this.now) {
    if (JSON.stringify(e) !== JSON.stringify(from)) {
      this.past.push(from);
      this.next = [];
    }
    this.now = e;
    this.render();
  }
  undo(redo = false) {
    if (this.busy) return;
    const [a, b] = redo ? [this.next, this.past] : [this.past, this.next];
    const e = a.pop();
    if (!e) return;
    b.push(this.now);
    this.now = e;
    this.render();
  }
  private get edited() {
    return JSON.stringify({ ...this.now, ratio: "" }) !== JSON.stringify({ ...UNTOUCHED, ratio: "" });
  }
  private get box() {
    return kept(this.now, this.w, this.h);
  }

  private ratioOf(name: string) {
    const [W, H] = turned(this.now, this.w, this.h);
    if (name === "Original") return W / H;
    const r = RATIOS.find(([n]) => n === name)?.[1] ?? 0;
    // An upright picture gets the shape upright.
    return r && W < H ? 1 / r : r;
  }

  private pickRatio(name: string) {
    const [W, H] = turned(this.now, this.w, this.h);
    let r = this.ratioOf(name);
    if (!r) return this.set({ ratio: name });
    // The same shape again: lying down ↔ upright.
    const was = this.box;
    if (this.now.ratio === name && Math.abs(was.w / was.h / r - 1) < 0.02) r = 1 / r;
    this.set({ ratio: name, crop: shaped(r, was, W, H, this.now.angle) });
  }

  private click(ev: Event) {
    if (this.busy) {
      if ((ev.target as Element).closest('[data-a="cancel"]')) void this.cancel();
      return;
    }
    const t = (ev.target as Element).closest<HTMLElement>("[data-a], [data-ratio], [data-look]");
    if (!t) return;
    if (t.dataset.ratio) return this.pickRatio(t.dataset.ratio);
    if (t.dataset.look) return this.set({ look: t.dataset.look as Look });
    this.act(t.dataset.a!);
  }

  act(a: string) {
    const { now, w, h } = this;
    switch (a) {
      case "crop":
      case "adjust":
        this.tab = a;
        return this.stage();
      case "undo":
        return this.undo();
      case "redo":
        return this.undo(true);
      case "left":
      case "right":
        return this.commit(quarter(now, w, h, a === "left"));
      case "flip":
        return this.commit(mirrored(now, w, h));
      case "reset-crop":
        return this.set({ turn: 0, flip: false, angle: 0, crop: null, ratio: "Free", width: null });
      case "reset-tones":
        return this.set({ ...NO_TONES, look: "Original" });
      case "auto": {
        const c = this.small;
        return this.set({
          look: "Original",
          ...auto(twoD(c, this.space, true).getImageData(0, 0, c.width, c.height).data),
        });
      }
      case "compare":
        this.compare = !this.compare;
        return this.stage();
      case "cancel":
        return void this.cancel();
      case "save":
        return void this.save();
    }
  }

  /** Where a slider being dragged started: one drag is one step back. */
  private from: Edit | null = null;
  private input(ev: Event) {
    const s = (ev.target as HTMLElement).dataset.s;
    if (!s || this.busy) return;
    this.from ??= this.now;
    let v = Number((ev.target as HTMLInputElement).value);
    // The middle holds a little.
    if (s === "angle" ? Math.abs(v) < 0.4 : Math.abs(v) < 3) v = 0;
    this.now = { ...this.now, [s]: v };
    this.soon();
  }
  private changed(ev: Event) {
    const t = ev.target as HTMLInputElement;
    if (this.busy) return;
    if (t.dataset.s) {
      const from = this.from ?? this.now;
      this.from = null;
      return this.commit(this.now, from);
    }
    if (!t.dataset.n) return;
    const r = this.box;
    const v = Math.round(Number(t.value));
    if (!(v > 0)) return this.render();
    const w = t.dataset.n === "w" ? v : Math.round((v * r.w) / r.h);
    const most = Math.round(r.w);
    if (w > most) toast("A picture can be made smaller here, not bigger");
    this.set({ width: w >= most ? null : Math.max(1, w) });
    this.render(); // The field shows what it became, even when nothing changed.
  }

  private key(ev: KeyboardEvent) {
    // A question on top of it has its own keys.
    if (document.querySelector("dialog[open]")) return;
    ev.stopImmediatePropagation();
    const mod = IS_MAC ? ev.metaKey : ev.ctrlKey;
    const k = ev.key.toLowerCase();
    const typing = (ev.target as Element).matches?.("input[type=number]");
    const go = (a: string) => (ev.preventDefault(), this.busy || this.act(a));
    if (ev.key === "Escape") return (ev.preventDefault(), void this.cancel());
    if (mod && k === "z" && !typing) return go(ev.shiftKey ? "redo" : "undo");
    if (ev.ctrlKey && !IS_MAC && k === "y" && !typing) return go("redo");
    if (mod && k === "l") return go("left");
    if (mod && k === "r") return go("right");
    if (mod && k === "s") return go("save");
    const step = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
    if (step && this.tab === "crop" && !this.busy && !(ev.target as Element).matches?.("input")) {
      ev.preventDefault();
      const [W, H] = turned(this.now, this.w, this.h);
      const by = Math.max(1, Math.round(Math.max(W, H) / (ev.shiftKey ? 20 : 200)));
      const r = this.box;
      const to = { ...r, x: r.x + step[0] * by, y: r.y + step[1] * by };
      return this.set({ crop: towards(r, to, (x) => inside(x, W, H, this.now.angle)) });
    }
    // The browser's own shortcuts would leave the page or print the editor.
    if (mod && ["p", "f", "w", "n", "k", "o"].includes(k)) ev.preventDefault();
  }

  /* ---------- on screen ---------- */

  private soon() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  /** Builds the tab's stage. */
  private stage() {
    setSeg(this.el, this.tab);
    this.el.querySelectorAll<HTMLElement>("[data-tab]").forEach((t) => (t.hidden = t.dataset.tab !== this.tab));
    const s = this.q(".pe-stage");
    if (this.tab === "crop") {
      s.innerHTML = `<div class="pe-frame"></div><div class="pe-box">${["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((d) => `<i data-d="${d}"></i>`).join("")}</div><span class="pe-tag"></span>`;
      s.querySelector(".pe-frame")!.append(this.toned);
      this.bindBox(s.querySelector<HTMLElement>(".pe-box")!);
    } else {
      s.innerHTML = `<div class="pe-after"><canvas></canvas></div>`;
      if (this.compare) {
        s.firstElementChild!.insertAdjacentHTML(
          "beforeend",
          `<canvas class="pe-was"></canvas><span class="pe-line" role="slider" aria-label="Before and after"></span><em>Before</em><em>After</em>`,
        );
        this.bindSplit(s.querySelector<HTMLElement>(".pe-after")!);
      }
      this.q('[data-a="compare"]').setAttribute("aria-pressed", String(this.compare));
    }
    if (!this.busy) this.draw();
  }

  private render() {
    if (this.busy) return;
    const e = this.now;
    const chip = this.q(".vf-chip");
    chip.hidden = !this.edited;
    chip.textContent = "Edited";
    chip.classList.add("dirty");
    this.q<HTMLButtonElement>('[data-a="undo"]').disabled = !this.past.length;
    this.q<HTMLButtonElement>('[data-a="redo"]').disabled = !this.next.length;
    this.q<HTMLButtonElement>('[data-a="save"]').disabled = !this.edited;
    this.el
      .querySelectorAll<HTMLElement>("[data-ratio]")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.ratio === e.ratio)));
    this.el
      .querySelectorAll<HTMLElement>("[data-look]")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.look === e.look)));
    this.el.querySelectorAll<HTMLInputElement>("[data-s]").forEach((i) => {
      const id = i.dataset.s as keyof Tones | "angle";
      const v = e[id];
      if (Number(i.value) !== v && !(this.from && document.activeElement === i)) i.value = String(v);
      const max = Number(i.max);
      // The middle of the knob, which is 14 px wide and stays inside the line.
      const knob = (x: number) => `calc(7px + ${x} * (100% - 14px))`;
      i.style.setProperty("--a", knob(Math.min(0.5, 0.5 + v / max / 2)));
      i.style.setProperty("--b", knob(Math.max(0.5, 0.5 + v / max / 2)));
      i.closest(".pe-s")!.classList.toggle("set", v !== 0);
      this.q(`[data-v="${id}"]`).textContent = id === "angle" ? `${v.toFixed(1)}°` : v > 0 ? `+${v}` : String(v);
    });
    const [ow, oh] = outSize(e, this.w, this.h);
    this.q<HTMLInputElement>("[data-n=w]").value = String(ow);
    this.q<HTMLInputElement>("[data-n=h]").value = String(oh);
    this.q(".pe-facts").textContent =
      `${this.w.toLocaleString()} × ${this.h.toLocaleString()}` +
      (ow !== this.w || oh !== this.h ? `, saved as ${ow.toLocaleString()} × ${oh.toLocaleString()}` : "");
    const pct = Math.round((ow / this.box.w) * 100);
    this.q(".pe-pct").textContent =
      pct >= 100 ? "Every pixel of the cropped picture" : `${pct}% of the cropped picture`;
    this.tone();
    this.draw();
  }

  /** `toned` = the small picture with its colors as they are now. */
  private tone() {
    const e = this.now;
    const id = JSON.stringify([e.look, ...TONES.map((t) => e[t])]);
    if (id === this.tones) return;
    this.tones = id;
    const { width, height } = this.small;
    const px = twoD(this.small, this.space, true).getImageData(0, 0, width, height);
    if (!untoned(e)) toner(e)(px.data);
    twoD(this.toned, this.space).putImageData(px, 0, 0);
  }

  private looks() {
    const k = 128 / Math.max(this.small.width, this.small.height);
    const [w, h] = [Math.ceil(this.small.width * k), Math.ceil(this.small.height * k)];
    this.el.querySelectorAll<HTMLElement>("[data-look]").forEach((b) => {
      const c = b.querySelector("canvas")!;
      [c.width, c.height] = [w, h];
      const x = twoD(c, this.space, true);
      x.drawImage(this.small, 0, 0, w, h);
      const px = x.getImageData(0, 0, w, h);
      toner({ ...NO_TONES, look: b.dataset.look as Look })(px.data);
      x.putImageData(px, 0, 0);
    });
  }

  private draw() {
    const s = this.q(".pe-stage");
    const { clientWidth: cw, clientHeight: ch } = s;
    if (!cw || !ch) return;
    const e = this.now;
    const r = this.box;
    if (this.tab === "crop") {
      const [W, H] = turned(e, this.w, this.h);
      // Room for the corners of a straightened picture, and for the size under it.
      const k = Math.min((cw - 96) / W, (ch - 120) / H);
      const a = (this.at = { k, x: (cw - W * k) / 2, y: (ch - H * k) / 2 });
      const c = this.toned;
      c.style.width = `${this.w * k}px`;
      c.style.height = `${this.h * k}px`;
      c.style.left = `${a.x + (W * k) / 2}px`;
      c.style.top = `${a.y + (H * k) / 2}px`;
      c.style.transform = `translate(-50%, -50%) rotate(${e.angle + e.turn * 90}deg) scaleX(${e.flip ? -1 : 1})`;
      const b = this.q(".pe-box").style;
      b.left = `${a.x + r.x * k}px`;
      b.top = `${a.y + r.y * k}px`;
      b.width = `${r.w * k}px`;
      b.height = `${r.h * k}px`;
      this.q(".pe-tag").textContent = `${Math.round(r.w)} × ${Math.round(r.h)}`;
      return;
    }
    const k = Math.min((cw - 64) / r.w, (ch - 64) / r.h);
    const [w, h] = [Math.max(1, r.w * k), Math.max(1, r.h * k)];
    const host = this.q(".pe-after");
    host.style.width = `${w}px`;
    host.style.height = `${h}px`;
    const dpr = devicePixelRatio || 1;
    host.querySelectorAll("canvas").forEach((c) => {
      const out = Math.max(1, Math.round(Math.min(w * dpr, (r.w * this.small.width) / this.w)));
      c.width = out;
      c.height = Math.max(1, Math.round((out * r.h) / r.w));
      this.put(twoD(c, this.space), c.classList.contains("pe-was") ? this.small : this.toned, out);
    });
    host.style.setProperty("--split", `${this.split * 100}%`);
  }

  /** Draws what's left of the picture `out` pixels wide. */
  private put(x: CanvasRenderingContext2D, from: CanvasImageSource, out: number) {
    x.setTransform(...matrix(this.now, this.w, this.h, this.box, out));
    x.drawImage(from, -this.w / 2, -this.h / 2, this.w, this.h);
    x.resetTransform();
  }

  /* ---------- the crop box ---------- */

  private bindBox(box: HTMLElement) {
    box.addEventListener("pointerdown", (ev) => {
      if (ev.button || this.busy) return;
      ev.preventDefault();
      box.setPointerCapture(ev.pointerId);
      const d = (ev.target as HTMLElement).dataset.d ?? "";
      const was = this.now;
      const r0 = this.box;
      const [W, H] = turned(was, this.w, this.h);
      const ok = (r: Rect) => r.w >= SIDE_MIN && r.h >= SIDE_MIN && inside(r, W, H, was.angle);
      const [sx, sy] = [ev.clientX, ev.clientY];
      const ratio = was.ratio === "Free" ? 0 : r0.w / r0.h;
      let last = r0;
      const move = (m: PointerEvent) => {
        const dx = (m.clientX - sx) / this.at.k;
        const dy = (m.clientY - sy) / this.at.k;
        // One way, then the other: along an edge the box still slides.
        if (!d) {
          last = towards(last, { ...r0, x: r0.x + dx, y: last.y }, ok);
          last = towards(last, { ...last, y: r0.y + dy }, ok);
        } else last = ratio || m.shiftKey ? this.scaled(r0, d, dx, dy, ok) : this.pulled(r0, last, d, dx, dy, ok);
        this.now = { ...was, crop: last };
        this.soon();
      };
      const end = () => {
        box.removeEventListener("pointermove", move);
        this.now = was;
        this.commit({ ...was, crop: last });
      };
      box.addEventListener("pointermove", move);
      box.addEventListener("lostpointercapture", end, { once: true });
    });
  }

  /** A side or corner pulled: only that side moves, each way as far as the picture goes. */
  private pulled(r0: Rect, last: Rect, d: string, dx: number, dy: number, ok: (r: Rect) => boolean): Rect {
    let r = last;
    if (d.includes("w"))
      r = towards(r, { ...r, x: Math.min(r0.x + dx, r0.x + r0.w - SIDE_MIN), w: Math.max(SIDE_MIN, r0.w - dx) }, ok);
    if (d.includes("e")) r = towards(r, { ...r, w: Math.max(SIDE_MIN, r0.w + dx) }, ok);
    if (d.includes("n"))
      r = towards(r, { ...r, y: Math.min(r0.y + dy, r0.y + r0.h - SIDE_MIN), h: Math.max(SIDE_MIN, r0.h - dy) }, ok);
    if (d.includes("s")) r = towards(r, { ...r, h: Math.max(SIDE_MIN, r0.h + dy) }, ok);
    return r;
  }

  /** The shape kept: it grows or shrinks from the opposite corner (or side). */
  private scaled(r0: Rect, d: string, dx: number, dy: number, ok: (r: Rect) => boolean): Rect {
    const fx = d.includes("w") ? -dx / r0.w : d.includes("e") ? dx / r0.w : null;
    const fy = d.includes("n") ? -dy / r0.h : d.includes("s") ? dy / r0.h : null;
    const f = 1 + (fx === null ? fy! : fy === null ? fx : (fx + fy) / 2);
    const k = Math.max(f, SIDE_MIN / Math.min(r0.w, r0.h));
    const [w, h] = [r0.w * k, r0.h * k];
    const x = d.includes("w") ? r0.x + r0.w - w : d.includes("e") ? r0.x : r0.x + (r0.w - w) / 2;
    const y = d.includes("n") ? r0.y + r0.h - h : d.includes("s") ? r0.y : r0.y + (r0.h - h) / 2;
    return towards(r0, { x, y, w, h }, ok);
  }

  private bindSplit(host: HTMLElement) {
    host.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      host.setPointerCapture(ev.pointerId);
      const to = (m: PointerEvent) => {
        const b = host.getBoundingClientRect();
        this.split = Math.max(0, Math.min(1, (m.clientX - b.left) / b.width));
        host.style.setProperty("--split", `${this.split * 100}%`);
      };
      to(ev);
      host.addEventListener("pointermove", to);
      host.addEventListener("lostpointercapture", () => host.removeEventListener("pointermove", to), { once: true });
    });
  }

  /* ---------- saving ---------- */

  /** The finished picture from the original's own pixels. */
  private make(format: "jpeg" | "png"): Promise<Blob> {
    const of = JSON.stringify(this.now);
    if (this.made?.of !== of) this.made = { of, what: new Map() };
    const had = this.made.what.get(format);
    if (had) return had;
    const p = (async () => {
      await new Promise((r) => setTimeout(r, 60)); // The dialog shows first.
      const [w, h] = outSize(this.now, this.w, this.h);
      const c = canvas(w, h);
      const x = twoD(c, this.space);
      if (format === "jpeg") {
        // JPEG has no transparency: white behind, as paper.
        x.fillStyle = "#fff";
        x.fillRect(0, 0, w, h);
      }
      this.put(x, this.img, w);
      if (!untoned(this.now)) {
        const paint = toner(this.now);
        // In strips: the whole picture twice over in memory would be too much.
        for (let y = 0; y < h; y += 256) {
          const px = x.getImageData(0, y, w, Math.min(256, h - y));
          paint(px.data);
          x.putImageData(px, 0, y);
          if (y % 2048 === 0) await new Promise((r) => setTimeout(r));
        }
      }
      const b = await new Promise<Blob | null>((r) => c.toBlob(r, `image/${format}`, 0.92));
      c.width = c.height = 0;
      if (!b) throw new Error("The picture is too big to save");
      return b;
    })();
    p.catch(() => this.made?.what.delete(format));
    this.made.what.set(format, p);
    return p;
  }

  private async save() {
    if (this.busy || !this.edited) return;
    this.busy = true;
    this.el.classList.add("saving");
    const stem = this.e.name.replace(/\.[^.]+$/, "").toLowerCase();
    const live =
      /\.(heic|heif|jpe?g)$/i.test(this.e.name) && this.p.view.some((x) => x.name.toLowerCase() === `${stem}.mov`);
    try {
      const s = await savePhoto(this.p, this.e, this.info, this.opened, live, (f) => this.make(f));
      if (!s) return;
      this.close();
      toast(s.downloads ? `Saved ${s.name} in Downloads` : `Saved ${s.name}`);
      await this.host.saved(s);
    } catch (err) {
      toast(`The picture wasn't saved: ${String(err).replace(/^Error: /, "")}`, true);
    } finally {
      this.busy = false;
      this.el.classList.remove("saving");
      if (open === this) this.draw(); // The window may have been resized meanwhile.
    }
  }

  /** Closes, asking first when something would be lost. False: stays open. */
  async cancel() {
    if (this.el.classList.contains("saving")) return false;
    if (this.edited && !this.busy) {
      const r = await ask(
        "pencil",
        "Leave without saving?",
        `<p class="ox-note">What you changed in “${esc(this.e.name)}” is dropped. The picture stays as it was.</p>`,
        [
          ["drop", "Don't save"],
          ["cancel", "Keep editing", true],
        ],
      );
      if (r.value !== "drop") return false;
    }
    this.close();
    return true;
  }

  close() {
    if (open === this) open = null;
    this.off.abort();
    cancelAnimationFrame(this.frame);
    this.img.removeAttribute("src");
    if (this.small) this.small.width = this.toned.width = 0;
    this.el.remove();
    this.host.closed();
  }
}
