// Editing an Office document (design O15, ADR-079): the state of its edit session in
// officeedit.rs, and every question that keeps a file safe: what an old .xls becomes, where the old
// file goes when it's saved over (asked at a file's first save, then kept until it's closed, Q35; asked
// again when the file changed meanwhile), a copy's name, closing with unsaved changes, and the
// changes a crash left behind.
// The dialogs are their own: a document window doesn't have the app's #ask.

import { ext } from "./files";
import { icon } from "./icons";
import { invoke } from "./ipc";
import { app } from "./state";
import type { FileRule } from "./officefilter";
import type { Bounds, OpenDoc } from "./officeview";
import { esc, fmtDate, fmtSize, IS_MAC, toast } from "./util";

/** `officeedit::EditState`. */
export type EditState = {
  account: string;
  container: string;
  key: string;
  name: string;
  size: number;
  dirty: boolean;
  /** Not written anywhere yet (a converted old file). */
  fresh: boolean;
  undo: string | null;
  redo: string | null;
  /** The recovery copy is on disk. */
  recovery: boolean;
  /** Formulas NoExplorer can't calculate, which keep an old value; null: unknown. */
  stale: number | null;
};
/** `officecells::Tab`: a sheet's tab. */
export type Tab = { name: string; hidden: boolean; color: string | null };
type Started = EditState & { notes: string[]; sheets: Tab[] };
/** `officeedit::Changed`; `doc` null: there was nothing to change. */
export type Changed = {
  state: EditState;
  doc: OpenDoc | null;
  sheets: Tab[];
  note: string | null;
  count: number | null;
};

/** amba's `CellFormat`, what the format bar shows of it. */
export type CellFormat = {
  fontName: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fontColor: string | null;
  fill: string | null;
  hAlign: string;
  vAlign: string;
  wrap: boolean;
  numFormat: string;
  numberKind: string;
  merged: unknown;
};
/** `officecells::CellInfo`: what an editor of a cell starts from, and its look. */
export type CellInfo = { input: string; /** null in a text file. */ format: CellFormat | null };

export type What = "all" | "values" | "formats";
export type CellStyle = Record<string, unknown>;
/** `officecells::Act`: one thing the user did to a sheet, worked out into ops by the backend. */
export type Act =
  | { do: "type"; sheet: string; row: number; col: number; text: string; area?: Bounds }
  | { do: "clear"; sheet: string; area: Bounds; what: What }
  | {
      do: "paste";
      sheet: string;
      area: Bounds;
      fromSheet: string;
      from: Bounds;
      rows?: number[] | null;
      cut: boolean;
      what: What;
    }
  | {
      do: "pasteCells";
      sheet: string;
      row: number;
      col: number;
      cells: ({ value: string; style?: CellStyle } | null)[][];
      merges: Bounds[];
    }
  | { do: "fill"; sheet: string; source: Bounds; target: Bounds; toggle: boolean }
  | { do: "style"; sheet: string; area: Bounds; style: CellStyle }
  | { do: "border"; sheet: string; area: Bounds; preset: string; color?: string }
  | { do: "number"; sheet: string; area: Bounds; row: number; col: number; code?: string; step?: string }
  | { do: "merge"; sheet: string; area: Bounds; center: boolean }
  | { do: "unmerge"; sheet: string; area: Bounds }
  | { do: "sort"; sheet: string; area: Bounds; col: number; descending: boolean; header: boolean }
  | { do: "filter"; sheet: string; table?: string; area?: Bounds }
  | { do: "rule"; sheet: string; table?: string; col: number; rule?: FileRule | null }
  | { do: "showAll"; sheet: string }
  | {
      do: "replace";
      sheet: string;
      find: string;
      with: string;
      case: boolean;
      whole: boolean;
      allSheets: boolean;
      at?: [number, number];
    };

/* ---------- pages and slides (officetext.rs, O17) ---------- */

/** Left, top, width, height in page points. */
export type Box4 = [number, number, number, number];
export type ParaAt = {
  p: number;
  part: string;
  rect: Box4;
  textX: number | null;
  start: number;
  end: number;
  text: string;
};
export type BodyAt = { shape: number; cell: [number, number] | null; rect: Box4; lines: Box4 };
export type PictureAt = { shape: number; name: string; rect: Box4 };
export type EmptyAt = {
  shape: number | null;
  phType: string;
  idx: number;
  role: string;
  size: number | null;
  rect: Box4;
};
export type Places =
  | { kind: "word"; pages: number; paras: ParaAt[] }
  | { kind: "slides"; bodies: BodyAt[]; pictures: PictureAt[]; empty: EmptyAt[]; notes: string; hidden: boolean };
export type Spot = { p: number; was: string } | { slide: number; shape: number; cell: [number, number] | null };
/** A place in a text: its paragraph and the character there (code points, as Rust counts). */
export type Mark = [para: number, char: number];
/** The look of a part of a text; null: mixed. */
export type Look = {
  font?: string | null;
  size?: number | null;
  bold?: boolean | null;
  italic?: boolean | null;
  underline?: boolean | null;
  strike?: boolean | null;
  color?: string | null;
  highlight?: string | null;
  align?: string | null;
  style?: string | null;
  list?: string | null;
  bullet?: boolean | null;
  level?: number | null;
  styles?: { id: string; name: string }[];
};
export type Reading = { text: string[]; locked: string | null; format: Look | null };
type Part = { from?: Mark; to?: Mark; look?: Record<string, unknown> };
/** `officetext::TextAct`: one thing the user did; slides count from 1. */
export type TextAct =
  | ({ do: "para"; p: number; was: string; text: string[] } & Part)
  | { do: "join"; p: number; was: string; text: string }
  | { do: "deletePara"; p: number; was: string }
  | ({
      do: "body";
      slide: number;
      shape: number;
      cell: [number, number] | null;
      was: string[];
      text: string[];
    } & Part)
  | { do: "fill"; slide: number; phType: string; idx: number; text: string[] }
  | { do: "notes"; slide: number; text: string }
  | { do: "duplicate" | "deleteSlide"; slide: number }
  | { do: "moveSlide"; slide: number; to: number }
  | { do: "picture"; slide: number; shape: number; file: string }
  | { do: "replace"; find: string; with: string; case: boolean };

/** This user writes the day before the month: 25/12 is Christmas. */
export const DMY = (() => {
  const p = new Intl.DateTimeFormat(navigator.language).formatToParts(new Date()).map((x) => x.type);
  return p.indexOf("day") < p.indexOf("month");
})();
export type SaveCheck = {
  is: "same" | "changed" | "gone" | "unsure" | "new";
  seen: string;
  modified: number | null;
  size: number;
  open_elsewhere: boolean;
  copy_name: string;
};
export type Old = "versions" | "trash" | "beside";
type Recovered = { id: string; name: string; at: number; account: string; key: string };
type Version = { id: string; name: string; at: number; size: number };

export type Where = { account: string; container: string; key: string };

const LOCAL = "~local";
const BIN = /Win/.test(navigator.userAgent) ? "Recycle Bin" : "Trash";
export const KEPT: Record<Old, string> = {
  versions: "old version kept",
  trash: `old one in the ${BIN}`,
  beside: "old one kept beside it",
};
const LOCKED = /being used by another process|sharing violation|os error (32|33)\b/i;
export const clock = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const say = (e: unknown) => String(e).replace(/^Error: /, "");

/** Files that can be changed: cells (O16; a .csv's too, ADR-091), a document's paragraphs and slides (O17). The old Word
 *  and PowerPoint formats become new files. */
export const canEdit = (name: string) =>
  ["xlsx", "xlsm", "xls", "csv", "tsv", "docx", "docm", "doc", "pptx", "pptm", "ppt"].includes(ext(name));
/** …and Settings → Office files lets them be. Asked when a file opens: one being edited stays so. */
export const mayEdit = (name: string) => app.settings.general.edit_office !== false && canEdit(name);

export class Editing {
  state: EditState | null = null;
  /** Edits run one after another; each waits for the one before. */
  private last: Promise<unknown> = Promise.resolve();
  /** Where the old file goes, as answered at the first save; for this file, until it's closed. */
  private old: Old | null = null;
  /** The last save here: when, and what became of the old file. */
  saved: { at: string; note: string } | null = null;

  constructor(
    private id: number,
    private where: Where,
    /** The state changed; `sheets`: so did the document (its tabs now). `show`: the sheet to show.
     *  `doc`: the document as it was opened again (its pages). */
    private onChange: (sheets: Tab[] | null, show?: string, doc?: OpenDoc | null) => Promise<void> | void,
  ) {}

  get on() {
    return !!this.state;
  }
  get dirty() {
    return !!this.state?.dirty;
  }

  private async take(s: EditState, sheets: Tab[] | null, show?: string, doc?: OpenDoc | null) {
    const lost = this.state?.recovery !== false && !s.recovery;
    this.state = s;
    if (lost) toast("Your changes couldn't be backed up on this computer (is the disk full?): save soon", true);
    await this.onChange(sheets, show, doc);
  }

  /** Edit pressed. False when it can't, or the user thought better of it. */
  async start(name: string) {
    if (this.on) return true;
    let oldFormat = false;
    if (ext(name) === "xls") {
      const how = await askOldFormat(name);
      if (!how) return false;
      oldFormat = how === "same";
    }
    try {
      const { notes, sheets, ...s } = await invoke<Started>("office_edit_start", {
        id: this.id,
        ...this.where,
        oldFormat,
      });
      await this.take(s, sheets);
      if (notes.length) toast(`${s.name}: ${notes.join(". ")}`, true);
      return true;
    } catch (e) {
      toast(say(e), true);
      return false;
    }
  }

  private waiting = 0;
  /** An edit or a save is still running. */
  get busy() {
    return this.waiting > 0;
  }
  private queue<T>(f: () => Promise<T>): Promise<T> {
    this.waiting++;
    const p = this.last.then(f, f).finally(() => this.waiting--);
    this.last = p.catch(() => {});
    return p;
  }

  /** Applies amba's ops as one step; null (and why, in a toast) when they were refused. */
  apply(ops: unknown[], show?: string) {
    return this.change("office_edit_apply", { ops }, show);
  }
  /** Something the user did to a sheet, as one step. */
  act(act: Act) {
    return this.change("office_edit_act", { act, dmy: DMY });
  }
  /** Something the user did to a page or a slide (officepages.ts), as one step. */
  text(act: TextAct) {
    return this.change("office_edit_text", { act });
  }
  /** What can be changed on page `index`, and where it is. */
  places(index: number) {
    return invoke<Places>("office_edit_places", { id: this.id, index });
  }
  /** A text's paragraphs, why it's locked, and its look (all of it, or between two marks). */
  read(spot: Spot, from?: Mark, to?: Mark) {
    return invoke<Reading>("office_edit_read", { id: this.id, spot, from: from ?? null, to: to ?? null });
  }
  private change(command: string, args: Record<string, unknown>, show?: string): Promise<Changed | null> {
    return this.queue(async () => {
      try {
        const r = await invoke<Changed>(command, { id: this.id, ...args });
        if (r.doc) await this.take(r.state, r.sheets, show, r.doc);
        if (r.note) toast(r.note);
        return r;
      } catch (e) {
        toast(say(e), true);
        return null;
      }
    });
  }
  /** What a cell's editor starts from, and its look. */
  cell(sheet: string, row: number, col: number) {
    return invoke<CellInfo>("office_edit_cell", { id: this.id, sheet, row, col, dmy: DMY });
  }

  undo(redo = false) {
    return this.queue(async () => {
      try {
        const r = await invoke<Changed | null>("office_edit_undo", { id: this.id, redo });
        if (r) await this.take(r.state, r.sheets, undefined, r.doc);
      } catch (e) {
        toast(say(e), true);
      }
    });
  }

  /** ⌘S. True once it's saved somewhere. */
  save() {
    return this.queue(() => this.saveNow());
  }
  private async saveNow(): Promise<boolean> {
    const s = this.state;
    if (!s) return false;
    if (!s.dirty && !s.fresh) return (toast("No changes to save"), true);
    for (let again = false; ; again = true) {
      let look: SaveCheck;
      try {
        look = await invoke<SaveCheck>("office_edit_check", { id: this.id });
      } catch (e) {
        return this.copyNow({ why: `The file can't be reached: ${say(e)}`, name: s.name, downloads: true });
      }
      if (look.is === "new") return this.copyNow({ name: look.copy_name });
      if (look.is === "gone")
        return this.copyNow({ why: "The file isn't there any more: moved, renamed or deleted.", name: look.copy_name });
      const how = this.old && look.is === "same" && !look.open_elsewhere ? this.old : await askSave(s, look, again);
      if (!how) return false;
      if (how === "copy") return this.copyNow({ name: look.copy_name });
      try {
        const r = await invoke<EditState | null>("office_edit_save", { id: this.id, seen: look.seen, old: how });
        if (!r) {
          this.old = null; // Changed between the question and the answer: ask again.
          continue;
        }
        this.old = how;
        this.saved = { at: clock(), note: KEPT[how] };
        await this.take(r, null);
        return true;
      } catch (e) {
        // Windows: Excel keeps a file it has open to itself. The edits stay here.
        if (LOCKED.test(say(e)))
          return this.copyNow({
            why: "Another app has this file open and won't let it change. Close it there and save again, or save a copy",
            name: look.copy_name,
          });
        return this.copyNow({ why: `It couldn't be saved: ${say(e)}`, name: look.copy_name });
      }
    }
  }

  saveCopy() {
    return this.queue(async () => {
      const s = this.state;
      if (!s) return false;
      const look = await invoke<SaveCheck>("office_edit_check", { id: this.id }).catch(() => null);
      return this.copyNow({ name: look?.copy_name ?? s.name, downloads: !look });
    });
  }
  private async copyNow(o: { name: string; why?: string; downloads?: boolean }): Promise<boolean> {
    for (;;) {
      const to = await askCopy(this.state!, o);
      if (!to) return false;
      try {
        const r = await invoke<EditState>("office_edit_save_copy", { id: this.id, ...to });
        this.old = null; // Another file now.
        this.saved = { at: clock(), note: "" };
        await this.take(r, null);
        toast(`Saved ${r.name}${to.downloads ? " in Downloads" : ""}`);
        return true;
      } catch (e) {
        o = { ...to, why: `${say(e)}.` };
      }
    }
  }

  /** Before the window goes: true when nothing would be lost, or the user lets it go. */
  async mayClose() {
    await this.last; // An edit just typed counts.
    if (!this.dirty) return true;
    const how = await askUnsaved(this.state!.name);
    if (how === "save") return this.save();
    if (how !== "drop") return false;
    await invoke("office_edit_discard", { id: this.id }).catch(() => {});
    return true;
  }
}

/* ---------- the questions ---------- */

/** Closing with something unsaved: "save", "drop" or "cancel". */
export const askUnsaved = async (name: string) =>
  (
    await ask("alert", `Save changes to “${esc(name)}”?`, `<p class="ox-note">They're lost if you don't.</p>`, [
      ["drop", "Don't save"],
      ["cancel", "Cancel"],
      ["save", "Save…", true],
    ])
  ).value;

type Btn = [value: string, label: string, primary?: boolean];

/** A dialog of our own. `body` is HTML: escape what goes into it. Esc answers "cancel". */
export function ask(
  ico: string,
  title: string,
  body: string,
  buttons: Btn[],
): Promise<{ value: string; form: FormData }> {
  const d = document.createElement("dialog");
  d.className = "ox-print-dlg ox-edit-dlg";
  d.innerHTML = `<form method="dialog"><h3>${icon(ico)}<span>${title}</span></h3>${body}
    <div class="ox-dlg-btns">${buttons
      .map(([v, l, p]) => `<button value="${v}" type="submit"${p ? ' class="primary"' : ""}>${esc(l)}</button>`)
      .join("")}</div></form>`;
  document.body.append(d);
  // Its keys are its own: nothing behind it scrolls or closes.
  d.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    // ↵ in a field presses the main button, not the first one.
    if (ev.key === "Enter" && (ev.target as Element).matches("input")) {
      ev.preventDefault();
      d.querySelector<HTMLButtonElement>("button.primary")?.click();
    }
  });
  d.showModal();
  const field = d.querySelector<HTMLInputElement>("input[type=text]");
  if (field) {
    field.focus();
    const dot = field.value.lastIndexOf(".");
    field.setSelectionRange(0, dot > 0 ? dot : field.value.length);
  } else d.querySelector<HTMLButtonElement>("button.primary")?.focus();
  return new Promise((done) =>
    d.addEventListener("close", () => {
      const form = new FormData(d.querySelector("form")!);
      d.remove();
      done({ value: d.returnValue || "cancel", form });
    }),
  );
}

const radio = (name: string, value: string, label: string, on: boolean, note = "") =>
  `<label><input type="radio" name="${name}" value="${value}"${on ? " checked" : ""} /><span>${label}${note ? `<small>${note}</small>` : ""}</span></label>`;
export const warn = (text: string) => `<p class="ox-warn">${icon("alert")}<span>${text}</span></p>`;

/** Q29: what an old workbook becomes is the user's call, every time. */
async function askOldFormat(name: string): Promise<"new" | "same" | null> {
  const r = await ask(
    "fSheet",
    `Edit “${esc(name)}”`,
    `<p class="ox-note">This is the old Excel format (.xls).</p>
    <fieldset><legend>Save your changes as</legend>
      ${radio("as", "new", "A new .xlsx file", true, "The .xls stays as it is. Macros aren't carried over.")}
      ${radio("as", "same", "The same .xls", false, "For someone who needs the old format. Less tested; some changes can't be saved in it.")}
    </fieldset>`,
    [
      ["cancel", "Cancel"],
      ["ok", "Edit", true],
    ],
  );
  return r.value === "ok" ? (r.form.get("as") as "new" | "same") : null;
}

/** The three places for an old file, as the pictures of the "already exists" dialog (conflict.ts):
 *  blue is the new file, grey the old one. */
const DOC = (x: number, y: number, k: number, cls: string) =>
  `<g class="${cls}" transform="translate(${x} ${y}) scale(${k})"><path d="M0 0h11l5 5v15H0z"/><path d="M11 0v5h5"/></g>`;
const svg = (inner: string) => `<svg viewBox="0 0 48 32" aria-hidden="true">${inner}</svg>`;
const PLACE: Record<Old, { label: string; note: string; tip: string; pict: string }> = {
  versions: {
    label: "Old versions",
    note: "for 30 days",
    tip: "NoExplorer keeps the old file for 30 days. Get it back from ⋯, Old versions",
    pict: svg(
      `${DOC(3, 6, 1, "n")}${DOC(31, 3, 0.8, "o")}<circle class="o bg" cx="41" cy="23" r="6.5"/><path class="o" d="M41 19.5V23l2.5 1.5"/>`,
    ),
  },
  trash: {
    label: BIN,
    note: "until you empty it",
    tip: `The old file goes to the ${BIN}`,
    pict: svg(
      `${DOC(3, 6, 1, "n")}${DOC(34, 0, 0.6, "o gone")}<path class="o" d="M31 15h16M33 15l1.5 14h9L45 15M37 15v-2h4v2"/>`,
    ),
  },
  beside: {
    label: "Beside the file",
    note: "in the same folder",
    tip: "The old file stays in this folder, named “(before …)” with the date and time",
    pict: svg(`${DOC(6, 6, 1, "n")}${DOC(27, 6, 1, "o")}`),
  },
};

/** Q35: where the old file goes, asked at a file's first save. A click on a tile saves at once. */
export function askSave(
  s: Pick<EditState, "name" | "account">,
  look: SaveCheck,
  again: boolean,
): Promise<Old | "copy" | null> {
  const places: Old[] = s.account === LOCAL ? ["versions", "trash", "beside"] : ["versions", "beside"];
  const when = [look.modified ? fmtDate(look.modified) : "", fmtSize(look.size)].filter(Boolean).join(", ");
  const notes: string[] = [];
  if (look.is === "changed")
    notes.push(
      `The file changed ${again ? "just now" : "since you opened it"} (now ${esc(when)}). Saving over it replaces those changes with yours.`,
    );
  if (look.is === "unsure") notes.push("This server gives no dates, so a change made by someone else can't be seen.");
  if (look.open_elsewhere) notes.push("It looks open in Office or another app, which could save over your changes.");
  const d = document.createElement("dialog");
  d.className = "ox-save-dlg";
  d.setAttribute("aria-labelledby", "ox-save-t");
  d.innerHTML = `<div class="hd"><b id="ox-save-t">Save “${esc(s.name)}”. Keep the old one where?</b><button type="button" class="ib" data-v="" title="Cancel (Esc)" aria-label="Cancel">${icon("x")}</button></div>
    ${notes.map(warn).join("")}
    <div class="tiles">${places
      .map(
        (p, i) =>
          `<button type="button" class="tile${i ? "" : " on"}" data-v="${p}" title="${esc(PLACE[p].tip)}">${PLACE[p].pict}<b>${PLACE[p].label}</b><small>${PLACE[p].note}</small></button>`,
      )
      .join("")}</div>
    <div class="ft"><button type="button" class="lnk" data-v="copy">Save a copy…</button><small>Used until you close this file</small></div>`;
  document.body.append(d);
  const tiles = [...d.querySelectorAll<HTMLElement>(".tile")];
  const mark = (t: HTMLElement) => tiles.forEach((x) => x.classList.toggle("on", x === t));
  return new Promise((done) => {
    let answer: Old | "copy" | null = null;
    d.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("[data-v]");
      if (!b) return;
      answer = (b.dataset.v as Old | "copy") || null;
      d.close();
    });
    for (const t of tiles) t.addEventListener("focus", () => mark(t));
    d.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      const step = { ArrowRight: 1, ArrowLeft: -1 }[ev.key];
      const at = tiles.indexOf(document.activeElement as HTMLElement);
      if (step && at >= 0) (ev.preventDefault(), tiles[(at + step + tiles.length) % tiles.length].focus());
    });
    d.addEventListener("close", () => (d.remove(), done(answer)));
    d.showModal();
    tiles[0].focus();
  });
}

export async function askCopy(s: Pick<EditState, "account">, o: { name: string; why?: string; downloads?: boolean }) {
  const r = await ask(
    "save",
    "Save as a new file",
    `${o.why ? warn(esc(o.why)) : ""}
    <label class="ox-name">Name<input type="text" name="name" value="${esc(o.name)}" spellcheck="false" autocomplete="off" /></label>
    <fieldset><legend>Where</legend>
      ${radio("to", "here", s.account === LOCAL ? "The same folder" : "The same folder on the server", !o.downloads)}
      ${radio("to", "downloads", "Downloads on this computer", !!o.downloads)}
    </fieldset>`,
    [
      ["cancel", "Cancel"],
      ["ok", "Save", true],
    ],
  );
  if (r.value !== "ok") return null;
  return { name: String(r.form.get("name") ?? ""), downloads: r.form.get("to") === "downloads" };
}

/** ⋯ → Old versions: the file as it was before each save here; one comes back as a new file. */
export async function showVersions(at: Where, name: string) {
  const all = await invoke<Version[]>("office_versions", { ...at }).catch(() => []);
  const r = await ask(
    "history",
    `Old versions of “${esc(name)}”`,
    all.length
      ? `<fieldset class="ox-vers">${all.map((v, i) => radio("v", esc(v.id), esc(fmtDate(v.at)), i === 0, esc(fmtSize(v.size)))).join("")}</fieldset>
      <p class="ox-note">Kept for 30 days. A version comes back as a new file; this one stays.</p>`
      : `<p class="ox-note">None yet. When you save over this file, you can keep the old one here for 30 days.</p>`,
    all.length
      ? [
          ["cancel", "Close"],
          ["ok", "Save as a new file", true],
        ]
      : [["cancel", "Close", true]],
  );
  if (r.value !== "ok") return;
  await invoke<string>("office_version_copy", { id: String(r.form.get("v")) }).then(
    (p) => shown(p),
    (e) => toast(say(e), true),
  );
}

const shown = (path: string) => {
  toast(`Saved ${path.split(/[\\/]/).pop()}`);
  void invoke("reveal", { path }).catch(() => {});
};

/** At launch: changes that were never saved (a crash, a quit). Each is saved out or dropped. */
export async function offerRecovered() {
  const all = await invoke<Recovered[]>("office_recovered").catch(() => []);
  for (const r of all ?? []) {
    const a = await ask(
      "history",
      `Unsaved changes to “${esc(r.name)}”`,
      `<p class="ox-note">NoExplorer closed before they were saved (last change ${esc(fmtDate(r.at))}). They can be saved as a new file, “${esc(r.name.replace(/(\.[^.]+)?$/, " (recovered)$1"))}”; the original stays as it is. Discard moves them to the ${BIN}.</p>`,
      [
        ["drop", "Discard"],
        ["cancel", "Later"],
        ["ok", "Save as a new file", true],
      ],
    );
    const why = (e: unknown) => toast(say(e), true);
    if (a.value === "ok") await invoke<string>("office_recover", { id: r.id }).then(shown, why);
    else if (a.value === "drop") await invoke("office_recover_drop", { id: r.id }).catch(why);
  }
}

/** The save and undo keys: ⌘S, ⇧⌘S, ⌘Z, ⇧⌘Z (Ctrl, and Ctrl+Y, elsewhere). */
export function editKey(ev: KeyboardEvent): "save" | "save-copy" | "undo" | "redo" | null {
  if (!(IS_MAC ? ev.metaKey : ev.ctrlKey) || ev.altKey) return null;
  const k = ev.key.toLowerCase();
  if (k === "s") return ev.shiftKey ? "save-copy" : "save";
  if (k === "z") return ev.shiftKey ? "redo" : "undo";
  return k === "y" && !IS_MAC ? "redo" : null;
}
