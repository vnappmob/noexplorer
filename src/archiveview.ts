// What's inside an archive (design X5): names, sizes and dates, without extracting it (viewer.rs
// `archive_list`), standing in an open carton (carton.ts, design X11). Extract here puts it beside the
// archive, as the right-click menu does; the carton's tape shows how far it is.

import type { Extracting } from "./archives";
import { Carton } from "./carton";
import { fileIconHtml } from "./files";
import { icon } from "./icons";
import { esc, fmtDate, fmtSize, plural } from "./util";

export type Listing = {
  rows: { name: string; size: number; dir: boolean; modified: number | string | null }[];
  files: number;
  bytes: number;
  partial: boolean;
  /** Why it isn't the whole list, when it isn't the length. */
  note: string | null;
};

const ROW = 30;

export class ArchiveView {
  /** The whole stage; `list` in it scrolls and takes the keys. */
  readonly el: HTMLElement;
  readonly list = document.createElement("div");
  private box: Carton;
  private job: Extracting | null = null;
  private body = document.createElement("div");
  private from = -1;

  constructor(
    private of: Listing,
    name: string,
    size: number,
  ) {
    this.list.className = "vf-zip";
    this.list.tabIndex = 0;
    this.list.innerHTML = `<div class="r h"><span>Name</span><span>Size</span><span>Date modified</span></div>`;
    // Folders first inside each folder would need a tree: the archive's own order, by name, is enough.
    this.of.rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    this.body.className = "rows";
    this.body.style.cssText = `height:${this.of.rows.length * ROW}px`;
    this.list.append(this.body);
    this.list.addEventListener("scroll", () => this.draw());
    new ResizeObserver(() => ((this.from = -1), this.draw())).observe(this.list);
    this.box = new Carton(this.list, name, `${this.count()}, ${fmtSize(size)}`);
    this.el = this.box.el;
    // The wheel scrolls the list from anywhere on the stage.
    this.el.addEventListener(
      "wheel",
      (ev) => !this.list.contains(ev.target as Node) && this.list.scrollBy(0, ev.deltaY),
      {
        passive: true,
      },
    );
  }

  /** Only the rows near the screen exist (an archive may hold tens of thousands). */
  private draw() {
    // Ten rows at a time, the same ones for a place whichever way it was reached.
    const from = Math.max(0, Math.floor(this.list.scrollTop / ROW / 10) * 10 - 20);
    if (from === this.from) return;
    this.from = from;
    const n = Math.ceil(this.list.clientHeight / ROW) + 50;
    this.body.innerHTML = this.of.rows
      .slice(from, from + n)
      .map((r, i) => {
        const name = r.name.replace(/[\\/]+$/, "");
        const when = r.modified === null ? "" : fmtDate(new Date(r.modified).getTime() || null);
        return `<div class="r${(from + i) % 2 ? "" : " odd"}" style="top:${(from + i) * ROW}px"><span class="n" title="${esc(name)}">${r.dir ? icon("folder") : fileIconHtml(name)}<span>${esc(name)}</span></span><span>${r.dir ? "" : fmtSize(r.size)}</span><span>${esc(when)}</span></div>`;
      })
      .join("");
  }

  /** What extracting this archive is doing, or null. */
  working(job: Extracting | null) {
    if (!job && !this.job) return;
    this.job = job;
    this.box.progress(job ? job.part : null);
  }
  get busy() {
    return this.job;
  }
  private count() {
    return `${plural(this.of.files, "file")}${this.of.partial ? " so far" : ""}`;
  }

  facts() {
    const j = this.job;
    if (j)
      return `<span>Extracting${j.steps ? "…" : `, <b>${Math.floor(j.part * 100)}%</b>`}</span>${j.steps || !j.total ? "" : `<span>${j.files} of ${plural(j.total, "file")}</span>`}`;
    const l = this.of;
    return `<span>${plural(l.files, "file")}${l.partial ? ` so far (${esc(l.note ?? "a very long archive")})` : ""}, ${fmtSize(l.bytes)} when extracted</span>`;
  }
  key(ev: KeyboardEvent) {
    const by: Record<string, number> = {
      ArrowDown: ROW,
      ArrowUp: -ROW,
      PageDown: this.list.clientHeight * 0.9,
      PageUp: -this.list.clientHeight * 0.9,
      Home: -1e9,
      End: 1e9,
    };
    if (ev.altKey || ev.metaKey || ev.ctrlKey || !by[ev.key]) return false;
    this.list.scrollBy(0, by[ev.key]);
    return true;
  }
}
