// Find in every sheet of a workbook (design O14): the list of cells under the find bar, by sheet,
// each with its text; ↵ and ⇧↵ walk the whole list across sheets. office.rs `office_find_all`
// searches, a page at a time, through officeview.ts.

import type { FoundCell, OfficeView } from "./officeview";
import { a1 } from "./officeview";
import { esc } from "./util";

export type FindOpts = { caseSensitive: boolean; whole: boolean };

export class FindAll {
  readonly el = document.createElement("div");
  private query = "";
  private opts: FindOpts = { caseSensitive: false, whole: false };
  private hits: FoundCell[] = [];
  private next: [number, number, number] | null = null;
  private at = -1;
  private turn = 0;

  constructor(
    host: HTMLElement,
    private view: () => OfficeView,
    /** The count to show in the find bar. */
    private say: (text: string, none: boolean) => void,
  ) {
    this.el.className = "ox-fall";
    this.el.setAttribute("role", "listbox");
    this.el.setAttribute("aria-label", "Cells found");
    this.el.hidden = true;
    host.append(this.el);
    this.el.addEventListener("mousedown", (ev) => ev.preventDefault());
    this.el.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("button");
      if (!b) return;
      if (b.dataset.i) void this.go(Number(b.dataset.i));
      else void this.more().then(() => this.draw());
    });
  }

  clear() {
    this.turn++;
    this.query = "";
    this.hits = [];
    this.next = null;
    this.at = -1;
    this.el.hidden = true;
    this.el.innerHTML = "";
  }

  async run(query: string, opts: FindOpts) {
    this.clear();
    if (!query) return this.say("", false);
    this.query = query;
    this.opts = { ...opts };
    this.say("…", false);
    this.next = [0, 0, 0];
    const turn = this.turn;
    await this.more();
    if (turn !== this.turn) return;
    this.draw();
    // The first one on the sheet being read, else the first of all.
    const here = this.hits.findIndex((h) => h.sheet === this.view().sheetIndex());
    if (this.hits.length) await this.go(Math.max(0, here), false);
  }

  /** Reads the next page of matches; pages whose cells are all hidden are passed over. */
  private more() {
    // One read at a time: quick ↵s at the end of the list all wait for the same page.
    const turn = this.turn;
    if (this.reading?.turn !== turn) {
      const page = this.readMore().finally(() => this.reading?.page === page && (this.reading = null));
      this.reading = { turn, page };
    }
    return this.reading!.page;
  }
  private reading: { turn: number; page: Promise<void> } | null = null;
  private async readMore() {
    const turn = this.turn;
    const had = this.hits.length;
    try {
      while (this.next && this.hits.length === had) {
        const r = await this.view().findAll(this.query, this.opts, this.next);
        if (turn !== this.turn) return;
        this.hits.push(...r.hits);
        this.next = r.next;
      }
    } catch (e) {
      if (turn !== this.turn) return;
      this.next = null;
      this.say(String(e).replace(/^Error: /, ""), true);
      return;
    }
    this.count();
  }

  private count() {
    const n = this.hits.length;
    const total = `${n.toLocaleString()}${this.next ? "+" : ""}`;
    this.say(n ? (this.at < 0 ? total : `${this.at + 1} of ${total}`) : "No results", !n);
  }

  async step(d: 1 | -1) {
    if (!this.hits.length) return;
    if (d > 0 && this.at === this.hits.length - 1 && this.next) {
      const turn = this.turn;
      await this.more();
      if (turn !== this.turn) return;
      this.draw();
    }
    await this.go((this.at + d + this.hits.length) % this.hits.length);
  }

  private async go(i: number, scroll = true) {
    const h = this.hits[i];
    this.at = i;
    this.count();
    this.mark(scroll);
    const turn = this.turn;
    const v = this.view();
    if (v.sheetIndex() !== h.sheet || this.lit !== `${h.sheet}\n${turn}`) {
      await v.showSheet(h.sheet);
      if (turn !== this.turn) return;
      // The sheet's other matches light up too.
      await v.find(this.query, this.opts);
      if (turn !== this.turn || this.at !== i) return;
      this.lit = `${h.sheet}\n${turn}`;
    }
    await v.goToCell(h.sheet, h.row, h.col);
  }
  /** The sheet whose matches are highlighted, and for which search. */
  private lit = "";

  private mark(scroll: boolean) {
    this.el.querySelectorAll<HTMLElement>("[data-i]").forEach((b) => {
      const on = Number(b.dataset.i) === this.at;
      b.setAttribute("aria-selected", String(on));
      if (on && scroll) b.scrollIntoView({ block: "nearest" });
    });
  }

  private draw() {
    const names = this.view().names;
    let sheet = -1;
    this.el.innerHTML =
      this.hits
        .map((h, i) => {
          const head = h.sheet === sheet ? "" : `<div class="ox-fsheet">${esc(names[h.sheet] ?? "")}</div>`;
          sheet = h.sheet;
          return `${head}<button type="button" role="option" data-i="${i}" aria-selected="${i === this.at}"><b>${a1(h.row, h.col)}</b><span>${this.lightUp(h.text)}</span></button>`;
        })
        .join("") + (this.next ? `<button type="button" class="ox-fnextpage">Show more</button>` : "");
    this.el.hidden = !this.hits.length;
  }

  /** The found words marked in a cell's text; the search also matches values the text doesn't show. */
  private lightUp(text: string) {
    const i = this.opts.caseSensitive
      ? text.indexOf(this.query)
      : text.toLocaleLowerCase().indexOf(this.query.toLocaleLowerCase());
    if (i < 0) return esc(text);
    const to = i + this.query.length;
    return `${esc(text.slice(0, i))}<mark>${esc(text.slice(i, to))}</mark>${esc(text.slice(to))}`;
  }
}
