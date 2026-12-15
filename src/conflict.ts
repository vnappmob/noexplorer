// Same name already there (design F3, Q14): always asked, here and on remotes, Keep both by
// default. One compact dialog per clash: the two items (where · size · date, the newer marked),
// three picture tiles (Skip, Replace or Merge for folders, Keep both) and "All N" for the rest of the
// batch; ✕ / Esc stops the whole batch. Replace on this computer sends the old one to the Trash
// first; on a remote it can't be undone, and says so.

import { copyName } from "./fileops";
import { icon } from "./icons";
import type { Item } from "./types";
import { esc, fmtDate, fmtSize, plural } from "./util";

type Answer = "skip" | "replace" | "both";

export type Plan = {
  /** What still goes (skipped ones left out). */
  send: Item[];
  /** Keep both: source key → the free name it takes there. */
  names: Record<string, string>;
  /** Replace: what's there now with that name (this computer: to the Trash first). Folders merge. */
  replace: Item[];
};

const DOC = (x: number, y: number, cls: string) =>
  `<g class="${cls}" transform="translate(${x} ${y})"><path d="M0 0h11l5 5v15H0z"/><path d="M11 0v5h5"/></g>`;
const DIR = (x: number, y: number, cls: string) =>
  `<g class="${cls}" transform="translate(${x} ${y})"><path d="M0 2h6l2 2h10v13H0z"/></g>`;
const PICT = {
  skip: `<svg viewBox="0 0 48 32" aria-hidden="true">${DOC(8, 8, "o")}${DOC(28, 8, "n gone")}<path class="cut" d="M26 6l20 24"/></svg>`,
  replace: (remote: boolean) =>
    `<svg viewBox="0 0 48 32" aria-hidden="true">${DOC(6, 8, "o gone")}<path class="ar" d="M26 18h-8m3-3l-3 3 3 3"/>${DOC(28, 8, "n")}${
      remote
        ? `<path class="bad" d="M3 5l12 18M15 5L3 23"/>`
        : `<g class="tr" transform="translate(2 22)"><path d="M0 2h10M2 2l1 8h4l1-8M4 0h2"/></g>`
    }</svg>`,
  merge: `<svg viewBox="0 0 48 32" aria-hidden="true">${DIR(15, 9, "o")}${DOC(6, 6, "n sm")}${DOC(30, 6, "n sm")}<path class="ar" d="M12 14l6 4m18-4l-6 4"/></svg>`,
  both: `<svg viewBox="0 0 48 32" aria-hidden="true">${DOC(8, 8, "o")}${DOC(26, 8, "n")}<text x="34" y="24" class="nb">2</text></svg>`,
};

let dlg: HTMLDialogElement | null = null;
function dialog() {
  if (dlg) return dlg;
  dlg = document.createElement("dialog");
  dlg.id = "conflict";
  dlg.setAttribute("aria-labelledby", "cf-title");
  document.body.append(dlg);
  return dlg;
}

/** One question: resolves with the answer and whether it goes for the rest, or null (Stop). */
function ask(
  src: Item,
  there: Item,
  o: { remote: boolean; from: string; to: string; fromIcon: string; toIcon: string; left: number },
): Promise<{ a: Answer; all: boolean } | null> {
  const d = dialog();
  const folder = src.dir && there.dir;
  const newer =
    (src.modified ?? 0) > (there.modified ?? 0) ? "src" : (there.modified ?? 0) > (src.modified ?? 0) ? "there" : "";
  const side = (e: Item, where: string, ico: string, isNew: boolean) =>
    `<div class="it${isNew ? " new" : ""}">${icon(e.dir ? "folder" : "doc")}<span class="wh">${icon(ico)}${esc(where)}</span><span class="meta">${e.dir ? "" : `${fmtSize(e.size)} · `}${esc(fmtDate(e.modified) || "—")}</span>${isNew ? `<span class="tag">${icon("arrowUp")}Newer</span>` : ""}</div>`;
  const act = (key: Answer, label: string, pict: string, cls = "") =>
    `<button type="button" class="act ${key} ${cls}" data-a="${key}">${pict}<span>${label}</span></button>`;
  const danger = o.remote && !folder;
  d.innerHTML = `<form method="dialog" class="ask-form">
    <div class="hd">${icon("alert")}<b id="cf-title">“${esc(src.name)}” already exists</b><button type="button" class="x" data-a="stop" title="Stop (Esc)" aria-label="Stop">${icon("x")}</button></div>
    <div class="cmp">${side(there, o.to, o.toIcon, newer === "there")}${side(src, o.from, o.fromIcon, newer === "src")}</div>
    <div class="acts">
      ${act("skip", "Skip", PICT.skip)}
      ${folder ? act("replace", "Merge", PICT.merge) : act("replace", "Replace", PICT.replace(o.remote), danger ? "danger" : "")}
      ${act("both", "Keep both", PICT.both)}
    </div>
    <div class="ft">${o.left ? `<label class="all"><input type="checkbox" checked /> All ${o.left + 1}</label>` : ""}${danger ? `<span class="warn">${icon("alert")}Replace can’t be undone</span>` : ""}</div>
  </form>`;
  d.showModal();
  d.querySelector<HTMLButtonElement>(".act.both")!.focus();
  return new Promise((resolve) => {
    const done = (v: { a: Answer; all: boolean } | null) => {
      d.removeEventListener("click", onClick);
      d.removeEventListener("cancel", onCancel);
      d.close();
      resolve(v);
    };
    const onClick = (ev: Event) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-a]");
      if (!b) return;
      const a = b.dataset.a!;
      if (a === "stop") return done(null);
      done({ a: a as Answer, all: !!d.querySelector<HTMLInputElement>(".all input")?.checked });
    };
    const onCancel = (ev: Event) => (ev.preventDefault(), done(null));
    d.addEventListener("click", onClick);
    d.addEventListener("cancel", onCancel);
  });
}

/**
 * Checks `items` against what `existing` (the destination folder) holds and asks about every name
 * that's taken. null = the user stopped. Names compare without case: most disks and several
 * providers treat "A.txt" and "a.txt" as one.
 */
export async function resolveConflicts(
  items: Item[],
  existing: Item[],
  o: { remote: boolean; from: string; to: string; fromIcon: string; toIcon: string },
): Promise<Plan | null> {
  const norm = (n: string) => n.replace(/\/$/, "").toLowerCase();
  const byName = new Map(existing.map((e) => [norm(e.name), e]));
  const clashes = items.filter((e) => byName.has(norm(e.name)));
  const plan: Plan = { send: [], names: {}, replace: [] };
  const taken = new Set([...existing.map((e) => e.name), ...items.map((e) => e.name)]);
  let all: Answer | null = null;
  let left = clashes.length;
  for (const e of items) {
    const there = byName.get(norm(e.name));
    if (!there) {
      plan.send.push(e);
      continue;
    }
    left--;
    let a: Answer | null = all;
    if (!a) {
      const r = await ask(e, there, { ...o, left });
      if (!r) return null;
      a = r.a;
      if (r.all) all = a;
    }
    if (a === "skip") continue;
    plan.send.push(e);
    // A file over a folder (or the other way) can't merge or replace in place: keep both.
    if (a === "replace" && e.dir === there.dir) {
      if (!e.dir) plan.replace.push(there);
    } else if (a === "both" || e.dir !== there.dir) {
      const n = copyName(e.name, e.dir, taken);
      taken.add(n);
      plan.names[e.key] = n;
    }
  }
  return plan;
}

/** "3 items skipped" style note for a batch the plan made smaller. */
export const skippedNote = (before: number, plan: Plan) =>
  before > plan.send.length ? `${plural(before - plan.send.length, "item")} skipped` : "";
