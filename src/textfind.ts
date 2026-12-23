// Find and replace while a text is edited (design X12): the bar at the place of the one for reading
// (textview.ts), with a second line for what to put instead.

import { icon } from "./icons";
import type { Query, TextEditor } from "./textedit";
import { esc, keys, store, toast } from "./util";

const OPTS = ["case", "word", "pattern"] as const;

export class FindBar {
  readonly el = document.createElement("div");
  private timer = 0;
  private bad = false;

  constructor(
    private ed: TextEditor,
    private closed: () => void,
  ) {
    const had = (store.get("text-find-how") ?? "").split(",");
    const opt = (id: (typeof OPTS)[number], face: string, tip: string) =>
      `<button type="button" class="vf-op" data-o="${id}" aria-pressed="${had.includes(id)}" title="${tip}" aria-label="${tip}">${face}</button>`;
    const btn = (id: string, ic: string, tip: string) =>
      `<button type="button" class="vf-ib" data-f="${id}" title="${esc(keys(tip))}" aria-label="${esc(tip.replace(/ \(.*/, ""))}">${icon(ic)}</button>`;
    this.el.className = "vf-find vf-repl";
    this.el.setAttribute("role", "search");
    this.el.innerHTML = `<div><label>${icon("search")}<input type="text" name="find" placeholder="Find" aria-label="Find" spellcheck="false" autocomplete="off" />${opt("case", "Aa", "Match case")}${opt("word", "W", "Whole words")}${opt("pattern", ".*", "Pattern (regular expression)")}</label><small role="status"></small>${btn("prev", "chevUp", "Previous (⇧↵)")}${btn("next", "chevDown", "Next (↵)")}${btn("close", "x", "Close (Esc)")}</div>
      <div><label>${icon("swap")}<input type="text" name="with" placeholder="Replace with" aria-label="Replace with" spellcheck="false" autocomplete="off" /></label><button type="button" data-f="one">Replace</button><button type="button" data-f="all">Replace all</button></div>`;
    this.el.addEventListener("input", () => {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.look(true), 120);
    });
    this.el.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") this.close();
      else if (ev.key === "Enter" && (ev.target as Element).matches("input")) {
        if ((ev.target as HTMLInputElement).name === "with") this.replace(false);
        else this.step(ev.shiftKey ? -1 : 1);
      } else return;
      ev.preventDefault();
      ev.stopPropagation();
    });
    this.el.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("button");
      if (!b) return;
      if (b.dataset.o) {
        b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
        store.set("text-find-how", OPTS.filter((o) => this.on(o)).join(","));
        return this.look(true);
      }
      const f = b.dataset.f;
      if (f === "close") this.close();
      else if (f === "one" || f === "all") this.replace(f === "all");
      else this.step(f === "prev" ? -1 : 1);
    });
  }
  private field = (n: string) => this.el.querySelector<HTMLInputElement>(`[name=${n}]`)!;
  private on = (o: string) => this.el.querySelector(`[data-o="${o}"]`)!.getAttribute("aria-pressed") === "true";
  private get query(): Query {
    return {
      find: this.field("find").value,
      with: this.field("with").value,
      case: this.on("case"),
      word: this.on("word"),
      pattern: this.on("pattern"),
    };
  }

  /** ⌘F: the words selected are looked for, and the field is ready to type in. */
  open() {
    const w = this.ed.words;
    if (w) this.field("find").value = w;
    if (this.field("find").value) this.look(false);
    this.field("find").focus();
    this.field("find").select();
  }
  private look(go: boolean) {
    clearTimeout(this.timer);
    this.bad = !this.ed.find(this.query, go);
    this.count();
  }
  /** What was typed or found changed. */
  count() {
    const { n, at } = this.ed.count();
    const some = !!this.field("find").value;
    this.el.querySelector("small")!.textContent = !some
      ? ""
      : this.bad
        ? "Not a pattern"
        : n
          ? `${at ? `${at.toLocaleString()} of ` : ""}${n.toLocaleString()}${n >= 10_000 ? "+" : ""}`
          : "Not found";
    for (const b of this.el.querySelectorAll<HTMLButtonElement>("[data-f]"))
      if (b.dataset.f !== "close") b.disabled = !n;
  }
  step(d: number) {
    if (this.timer) this.look(false);
    this.ed.step(d);
    this.count();
  }
  private replace(all: boolean) {
    this.look(false);
    const { n } = this.ed.count();
    if (!n) return;
    this.ed.replace(all);
    if (all) toast(`Replaced ${n.toLocaleString()}${n >= 10_000 ? " or more" : ""}`);
    this.count();
  }
  close() {
    clearTimeout(this.timer);
    this.el.remove();
    this.ed.endFind();
    this.closed();
  }
}
