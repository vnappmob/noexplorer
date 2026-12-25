// Making videos smaller (design X14, ADR-094): Edit on a video opens this over the viewer, the video still
// playing beside a column of sizes with what each should weigh; Reduce size… in the list asks the same for
// several at once. Always a new file: the original stays. The work is a "video" job (video.rs) in the
// transfer ring; the window that started it says when it's done.

import { listen } from "@tauri-apps/api/event";
import { idHtml } from "./frame";
import { icon } from "./icons";
import { invoke } from "./ipc";
import { mediaInfo } from "./media";
import type { Pane } from "./pane";
import { Player } from "./player";
import type { Item, JobEvent } from "./types";
import { esc, fmtSize, keys, store, toast } from "./util";
import { factsOf, fitIn, plan, shortOf, sizeName, sizesFor, type Facts, type Plan } from "./videosize";

const say = (e: unknown) => String(e).replace(/^Error: /, "");
type Ready = { can: boolean; hevc: boolean; free: number | null; downloads: number | null };
const ready = (p: Pane, e: Item) => invoke<Ready>("video_ready", { path: p.isRemote ? null : e.key });

/* ---------- the jobs this window started ---------- */

type Show = (made: string, downloads: boolean) => unknown;
const mine = new Map<string, { show: Show; downloads: boolean }>();
/** Jobs that ended before `video_smaller` had answered with their id. */
const over = new Map<string, JobEvent>();

function ended(j: JobEvent, w: { show: Show; downloads: boolean }) {
  if (j.status === "done" && j.made)
    toast(`Saved ${j.made.split(/[\\/]/).pop()}, ${fmtSize(j.made_size ?? 0)}`, false, {
      label: "Show it",
      run: () => w.show(j.made!, w.downloads),
    });
  else if (j.status === "error") toast(j.error ?? "The copy couldn't be made", true);
}
void listen<JobEvent>("job", ({ payload: j }) => {
  if (j.kind !== "video" || j.status === "running") return;
  const w = mine.get(j.id);
  if (!w) return void over.set(j.id, j);
  mine.delete(j.id);
  ended(j, w);
});

async function start(p: Pane, e: Item, how: Plan, hevc: boolean, place: boolean, downloads: boolean, show: Show) {
  const { short, rate, sound, limit, tag } = how;
  const id = await invoke<string>("video_smaller", {
    ...(p.isRemote ? p.where() : { account: null, bucket: null }),
    key: e.key,
    how: { short, rate, sound, limit, tag, hevc, place },
    downloads,
  });
  const w = { show, downloads };
  const j = over.get(id);
  if (over.delete(id)) ended(j!, w);
  else mine.set(id, w);
}

/* ---------- what's asked, for one video or several ---------- */

const NAMES: Record<number, [string, string]> = {
  1080: ["Full HD, 1080p", "Sharp on a laptop or TV"],
  720: ["HD, 720p", "Good on a phone"],
  480: ["480p", "Small screens"],
  360: ["360p", "The lightest"],
};
let forms = 0;

/** Sizes, format and the place it was filmed. `all`: one video, or the ones chosen in the list. */
class Form {
  readonly el = document.createElement("div");
  private id = `vs${++forms}`;
  private pick: number | "fit";
  private mb = Number(store.get("video-mb")) || 25;
  private sizes: number[];
  hevc: boolean;
  place = false;

  constructor(
    private all: Facts[],
    private can: Ready,
    private changed: () => void,
  ) {
    this.el.className = "vs";
    this.hevc = can.hevc && store.get("video-hevc") === "1";
    this.sizes = all.length === 1 ? sizesFor(all[0]) : [1080, 720, 0];
    // The first that gains something, from the biggest under it down.
    this.pick = this.sizes.find((s) => this.plans(s).some(Boolean)) ?? this.sizes[0];
    this.draw();
    this.el.addEventListener("change", (ev) => this.input(ev.target as HTMLInputElement));
    this.el.addEventListener("input", (ev) => {
      const i = ev.target as HTMLInputElement;
      if (!i.matches(".vs-mb")) return;
      this.mb = Number(i.value);
      this.pick = "fit";
      this.refresh();
    });
    // The number is part of its row: going there chooses it.
    this.el.addEventListener("focusin", (ev) => {
      if ((ev.target as Element).matches(".vs-mb")) ((this.pick = "fit"), this.refresh());
    });
  }

  private input(i: HTMLInputElement) {
    if (i.name === `${this.id}-size`) this.pick = i.value === "fit" ? "fit" : Number(i.value);
    else if (i.name === `${this.id}-fmt`) store.set("video-hevc", (this.hevc = i.value === "1") ? "1" : "0");
    else if (i.matches(".vs-place input")) this.place = i.checked;
    else if (i.matches(".vs-mb") && this.mb > 0) store.set("video-mb", String(this.mb));
    this.refresh();
  }

  plans(pick = this.pick): (Plan | null)[] {
    return this.all.map((f) => (pick === "fit" ? fitIn(f, this.mb, this.hevc) : plan(f, pick, this.hevc)));
  }
  get bytes() {
    return this.plans().reduce((n, x) => n + (x?.bytes ?? 0), 0);
  }

  private row(value: number | "fit", name: string, note: string) {
    return `<label class="vs-op"><input type="radio" name="${this.id}-size" value="${value}" /><span>${name}</span><em></em><small>${note}</small></label>`;
  }
  private draw() {
    const one = this.all.length === 1 ? this.all[0] : null;
    const rows = this.sizes.map((s) => {
      const [name, note] = NAMES[s] ?? [
        one ? `Keep ${sizeName(shortOf(one))}` : "Keep the picture size",
        "Same picture size, packed tighter",
      ];
      return this.row(s, name, note);
    });
    if (one)
      rows.push(
        this.row(
          "fit",
          `<span class="vs-fit">Fit in <input class="vs-mb" type="number" min="1" step="1" value="${this.mb}" aria-label="Megabytes" /> MB</span>`,
          "",
        ),
      );
    this.el.innerHTML = `<div role="radiogroup" aria-label="Size"><h4>Size</h4>${rows.join("")}</div>
      <div${this.can.hevc ? "" : " hidden"}><h4>Format</h4><div class="vs-fmt" role="radiogroup" aria-label="Format">${[
        ["0", "Plays anywhere"],
        ["1", "Smaller file"],
      ]
        .map(([v, t]) => `<label><input type="radio" name="${this.id}-fmt" value="${v}" /><span>${t}</span></label>`)
        .join("")}</div><p class="vs-say"></p></div>
      <div class="vs-note" role="status" hidden>${icon("alert")}<span></span></div>
      ${this.all.some((f) => f.place) ? `<label class="vs-place"><input type="checkbox" />Keep the place ${one ? "it was" : "they were"} filmed</label>` : ""}`;
    this.refresh();
  }

  /** What's in the way, for the note: the first thing that matters. */
  private note() {
    const plans = this.plans();
    const one = this.all.length === 1 ? this.all[0] : null;
    if (!plans.some(Boolean)) {
      if (!one) return "These videos are already small. Copies at this size would save almost nothing.";
      if (this.pick === "fit") {
        if (!(this.mb > 0)) return "Type how many MB it may have.";
        if (this.mb * 1e6 >= one.size) return `The video is already under ${this.mb} MB.`;
        return "It's too long to look right in so few MB. Try a bigger number.";
      }
      const other = this.sizes.find((s) => this.plans(s)[0]);
      const how =
        other === undefined ? "" : ` Choose ${sizeName(other || shortOf(one))} to go below ${fmtSize(one.size)}.`;
      return `This video is already packed tightly. A copy at this size would save almost nothing.${how}`;
    }
    const out = this.all.filter((_, i) => !plans[i]).map((f) => f.name);
    if (out.length)
      return `${out.length > 2 ? `${out.length} videos are` : `${out.join(" and ")} ${out.length > 1 ? "are" : "is"}`} already small and left out.`;
    if (!this.hevc && this.all.some((f, i) => f.hdr && plans[i]))
      return `${one ? "This is an HDR video" : "Some of these are HDR videos"}. In this format the brightest colors become ordinary ones.${this.can.hevc ? " “Smaller file” keeps them." : ""}`;
    return "";
  }

  refresh() {
    for (const row of this.el.querySelectorAll<HTMLElement>(".vs-op")) {
      const i = row.querySelector<HTMLInputElement>("input[type=radio]")!;
      const pick = i.value === "fit" ? ("fit" as const) : Number(i.value);
      const plans = this.plans(pick);
      const sum = plans.reduce((n, x) => n + (x?.bytes ?? 0), 0);
      i.checked = pick === this.pick;
      row.classList.toggle("on", i.checked);
      row.querySelector("em")!.textContent = sum ? fmtSize(sum) : pick === "fit" ? "" : "no gain";
      if (pick === "fit")
        row.querySelector("small")!.textContent =
          i.checked && plans[0]
            ? `${plans[0].tag}: the most this length can show in it`
            : "For an email or a chat with a limit";
    }
    for (const i of this.el.querySelectorAll<HTMLInputElement>(".vs-fmt input")) {
      i.checked = (i.value === "1") === this.hevc;
      i.parentElement!.classList.toggle("on", i.checked);
    }
    this.el.querySelector(".vs-say")!.textContent = this.hevc
      ? "MP4, HEVC. Older computers and some websites can't play it."
      : "MP4, H.264. Every phone, computer and website can play it.";
    const note = this.note();
    const box = this.el.querySelector<HTMLElement>(".vs-note")!;
    box.hidden = !note;
    box.querySelector("span")!.textContent = note;
    this.changed();
  }
}

/** Room for `bytes` more where they go; a remote video is brought here first. */
const lacks = (free: number | null, bytes: number) => free !== null && free < bytes * 1.1 + 50e6;

/* ---------- over the viewer ---------- */

export type VideoHost = { root: HTMLElement; show: Show; closed: () => void };
let open: VideoEdit | null = null;
export const editingVideo = () => open;

/** `video`: the one playing; it moves here and goes back, so nothing is loaded twice. */
export function editVideo(p: Pane, e: Item, video: HTMLVideoElement, host: VideoHost) {
  if (open) return;
  open = new VideoEdit(p, e, video, host);
  void open.start();
}

class VideoEdit {
  private el = document.createElement("div");
  private q = <T extends HTMLElement>(s: string) => this.el.querySelector<T>(s)!;
  private off = new AbortController();
  private player: Player;
  private home: { slide: HTMLElement; next: Node | null };
  private form: Form | null = null;
  private can: Ready | null = null;

  constructor(
    private p: Pane,
    private e: Item,
    private video: HTMLVideoElement,
    private host: VideoHost,
  ) {
    this.el.className = "pe vs-edit";
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", `Make ${e.name} smaller`);
    this.el.tabIndex = -1;
    this.el.innerHTML = `<div class="vf-top pe-top" data-tauri-drag-region data-bar>${idHtml(e.name, e.size)}
        <div class="pe-r"><button type="button" class="ox-cancel" data-a="cancel">Cancel</button><button type="button" class="vf-edit" data-a="save" title="${esc(keys("Save copy (⌘S)"))}" disabled>${icon("save")}<span>Save copy</span></button></div></div>
      <div class="pe-main"><div class="pe-stage"></div><aside class="pe-side vs-side"><p class="vs-wait">Reading the video…</p></aside></div>
      <div class="vf-foot playing"></div>`;
    const playing = !video.paused;
    this.home = { slide: video.parentElement!, next: video.nextSibling };
    this.q(".pe-stage").append(video);
    if (playing) void video.play().catch(() => {});
    this.player = new Player(video);
    this.q(".vf-foot").append(this.player.el);
    host.root.append(this.el);
    const signal = this.off.signal;
    this.el.addEventListener(
      "click",
      (ev) => {
        const a = (ev.target as Element).closest<HTMLElement>("[data-a]")?.dataset.a;
        if (a === "cancel") void this.cancel();
        else if (a === "save" || a === "downloads") void this.save(a === "downloads");
      },
      { signal },
    );
    window.addEventListener("keydown", (ev) => this.key(ev), { capture: true, signal });
    for (const t of ["wheel", "mousedown"]) this.el.addEventListener(t, (ev) => ev.stopPropagation(), { signal });
    this.el.addEventListener("contextmenu", (ev) => (ev.preventDefault(), ev.stopPropagation()), { signal });
    this.el.focus({ preventScroll: true });
  }

  async start() {
    try {
      const [info, can] = await Promise.all([mediaInfo(this.p, this.e), ready(this.p, this.e)]);
      if (open !== this) return;
      const f = factsOf(this.e.name, this.e.size, info);
      if (!f || !can.can) throw new Error("NoExplorer can't read this kind of video here");
      this.can = can;
      const side = this.q(".vs-side");
      side.innerHTML = `<div><div class="vs-sum"><b></b><span></span></div></div>`;
      this.form = new Form([f], can, () => this.form && this.sum());
      side.firstElementChild!.prepend(this.form.el);
      this.sum();
    } catch (err) {
      if (open !== this) return;
      this.close();
      toast(`Can't edit “${this.e.name}”: ${say(err)}`, true);
    }
  }

  private sum() {
    const bytes = this.form!.bytes;
    const full = !!bytes && lacks(this.can!.free, bytes + (this.p.isRemote ? this.e.size : 0));
    // Its own disk is full, Downloads is on another one: there, then.
    const there = full && !this.p.isRemote && !lacks(this.can!.downloads, bytes);
    this.q<HTMLButtonElement>('[data-a="save"]').disabled = !bytes || full;
    const box = this.q(".vs-sum");
    box.querySelector("b")!.textContent = full ? "Not enough free space" : bytes ? `About ${fmtSize(bytes)}` : "";
    box.querySelector("span")!.innerHTML = full
      ? `The copy needs about ${esc(fmtSize(bytes))}. This disk has ${esc(fmtSize(this.can!.free!))} left.${there ? `<button type="button" class="pe-b" data-a="downloads">Save in Downloads</button>` : ""}`
      : bytes
        ? esc(`${fmtSize(this.e.size)} now, ${Math.round((1 - bytes / this.e.size) * 100)}% smaller`)
        : "";
  }

  private async save(downloads = false) {
    const how = this.form?.plans()[0];
    if (!how || (!downloads && this.q<HTMLButtonElement>('[data-a="save"]').disabled)) return;
    const { hevc, place } = this.form!;
    this.close();
    toast("Making it smaller. You can go on working.");
    await start(this.p, this.e, how, hevc, place, downloads, this.host.show).catch((e) => toast(say(e), true));
  }

  private key(ev: KeyboardEvent) {
    if (document.querySelector("dialog[open]")) return;
    const mod = ev.metaKey || ev.ctrlKey;
    const t = ev.target as Element;
    const k = ev.key.toLowerCase();
    // Nothing behind it hears a key.
    ev.stopPropagation();
    if (k === "escape" || (mod && k === "w")) return (ev.preventDefault(), void this.cancel());
    if (mod && k === "s") return (ev.preventDefault(), void this.save());
    if (t.matches?.("input") || mod) return;
    if (k === " " && !t.closest?.("button")) return (ev.preventDefault(), this.player.toggle());
    if (this.player.key(ev)) ev.preventDefault();
  }

  undo(_redo = false) {}
  /** Nothing is lost by leaving: the video was never changed. */
  async cancel() {
    this.close();
    return true;
  }
  private close() {
    if (open === this) open = null;
    this.off.abort();
    this.player.destroy();
    const { slide, next } = this.home;
    const playing = !this.video.paused;
    if (slide.isConnected) {
      slide.insertBefore(this.video, next?.parentNode === slide ? next : null);
      if (playing) void this.video.play().catch(() => {});
    } else this.video.pause();
    this.el.remove();
    this.host.closed();
  }
}

/* ---------- Reduce size… in the list ---------- */

export async function shrinkVideos(p: Pane, items: Item[], show: Show) {
  const got = await Promise.all([ready(p, items[0]), ...items.map((e) => mediaInfo(p, e))]).catch(
    (e) => void toast(say(e), true),
  );
  if (!got) return;
  const [can, ...infos] = got;
  const all = items.flatMap((e, i) => {
    const f = factsOf(e.name, e.size, infos[i]);
    return f ? [{ e, f }] : [];
  });
  if (!all.length || !can.can)
    return toast(`NoExplorer can't read ${items.length > 1 ? "these videos" : `“${items[0].name}”`} here`, true);
  const d = document.createElement("dialog");
  d.className = "ox-print-dlg vs-dlg";
  const n = all.length;
  d.innerHTML = `<form method="dialog"><h3><span></span></h3><div class="ox-dlg-btns"><small></small><button value="cancel" type="submit">Cancel</button><button value="ok" type="submit" class="primary"></button></div></form>`;
  d.querySelector("h3 span")!.textContent =
    n > 1 ? `Reduce the size of ${n} videos` : `Reduce the size of “${all[0].e.name}”`;
  const ok = d.querySelector<HTMLButtonElement>(".primary")!;
  const form = new Form(
    all.map((x) => x.f),
    can,
    () => queueMicrotask(() => tell()),
  );
  const tell = () => {
    const bytes = form.bytes;
    const copies = form.plans().filter(Boolean).length;
    const full = lacks(can.free, bytes + (p.isRemote ? Math.max(...all.map((x) => x.e.size)) : 0));
    ok.disabled = !copies || full;
    ok.textContent = copies > 1 ? `Save ${copies} copies` : "Save copy";
    d.querySelector(".ox-dlg-btns small")!.textContent = full
      ? "Not enough free space"
      : items.length > n
        ? `${items.length - n} can't be read`
        : "";
  };
  d.querySelector("h3")!.after(form.el);
  document.body.append(d);
  // ↵ in the MB field saves; its keys are its own.
  d.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter" && !(ev.target as Element).matches("button")) (ev.preventDefault(), ok.click());
  });
  d.addEventListener("close", () => {
    const yes = d.returnValue === "ok";
    const plans = form.plans();
    d.remove();
    if (!yes) return;
    toast("Making it smaller. You can go on working.");
    all.forEach(({ e }, i) => {
      if (plans[i]) start(p, e, plans[i], form.hevc, form.place, false, show).catch((x) => toast(say(x), true));
    });
  });
  d.showModal();
  ok.focus();
}
