// Printing pictures (design O19): one or several, 1 / 2 / 4 / 9 to a page, with a preview of the
// paper beside the options, then the system's dialog (printing.ts). Each picture is drawn once at the
// size it's printed (300 dots an inch), so a folder of big photos fits in memory; one the webview
// can't read (HEIC or RAW off macOS) is named and left out, never printed as a blank.

import { ask } from "./officeedit";
import { pictureInfo, type PictureInfo } from "./photos";
import { icon } from "./icons";
import { kindOf } from "./files";
import type { Pane } from "./pane";
import { pageRule, printBox, printNow } from "./printing";
import { coverUrl, pixelsUrl } from "./thumbs";
import type { Item } from "./types";
import { esc, plural, store, toast } from "./util";

/** The pictures of a selection: what Print… is about. */
export const printable = (items: Item[]) => items.filter((e) => !e.dir && !e.ghost && kindOf(e.name) === "image");

type How = { per: 1 | 2 | 4 | 9; size: "whole" | "fill" | "actual"; landscape: boolean; names: boolean };

const KEY = "photo-print";
/** Dots an inch on paper, and the paper's printable size in inches (A4 less its margins; Letter is close). */
const DPI = 300;
const PAPER = [7.5, 10.9];
const MARGIN = "10mm";
/** Columns × rows for n pictures on a page. */
export const layout = (per: How["per"], landscape: boolean): [cols: number, rows: number] =>
  per === 1 ? [1, 1] : per === 2 ? (landscape ? [2, 1] : [1, 2]) : per === 4 ? [2, 2] : [3, 3];

let busy = false;

export async function printPictures(p: Pane, items: Item[]) {
  const list = printable(items);
  if (busy || !list.length) return;
  busy = true;
  try {
    const how = await options(p, list);
    if (how) await run(p, list, how);
  } catch (e) {
    toast(`Can't print: ${String(e).replace(/^Error: /, "")}`, true);
  } finally {
    busy = false;
  }
}

/* ---------- the options, with the paper beside them ---------- */

function options(p: Pane, list: Item[]): Promise<How | null> {
  let last: Partial<How> = {};
  try {
    last = JSON.parse(store.get(KEY) ?? "{}") as Partial<How>;
  } catch {
    /* the defaults */
  }
  const how: How = {
    per: list.length === 1 ? 1 : ([1, 2, 4, 9] as const).includes(last.per as 1) ? last.per! : 1,
    size: last.size === "fill" ? "fill" : "whole",
    landscape: false,
    names: !!last.names,
  };
  let page = 0;
  let turned = false; // The user picked the paper's direction: ours no longer applies.
  const d = document.createElement("dialog");
  d.className = "ox-print-dlg ph-print";
  const cells = (n: How["per"]) => {
    const [c] = layout(n, false);
    return `<i style="grid-template-columns:repeat(${c},1fr)">${"<u></u>".repeat(n)}</i>${n}`;
  };
  const radio = (name: string, value: string, label: string) =>
    `<label><input type="radio" name="${name}" value="${value}" /> ${label}</label>`;
  d.innerHTML = `<form method="dialog">
    <div class="ph-sheet"><div class="ph-paper"></div>
      <div class="ph-pages"><button type="button" class="ib" data-d="-1" aria-label="Previous page">${icon("chevLeft")}</button><span></span><button type="button" class="ib" data-d="1" aria-label="Next page">${icon("chevRight")}</button></div></div>
    <div class="ph-opts"><h3>${icon("print")}<span>Print ${list.length === 1 ? `“${esc(list[0].name)}”` : plural(list.length, "picture")}</span></h3>
      <fieldset class="ph-per"><legend>On a page</legend><div>${([1, 2, 4, 9] as const)
        .map(
          (n) =>
            `<label title="${n} on a page"><input type="radio" name="per" value="${n}" /><span>${cells(n)}</span></label>`,
        )
        .join("")}</div></fieldset>
      <fieldset><legend>Size</legend>${radio("size", "whole", "Whole picture")}${radio("size", "fill", "Fill the space, crop the edges")}${radio("size", "actual", "Actual size (1 a page)")}<small class="ox-note ph-dpi"></small></fieldset>
      <fieldset><legend>Paper</legend>${radio("orient", "p", "Portrait")}${radio("orient", "l", "Landscape")}</fieldset>
      <label class="ox-check"><input type="checkbox" name="names" /> File names</label>
      <div class="ox-dlg-btns"><button value="cancel" type="submit">Cancel</button><button value="ok" type="submit" class="primary">Print…</button></div></div></form>`;
  document.body.append(d);
  const q = <T extends HTMLElement>(s: string) => d.querySelector<T>(s)!;
  const set = (name: string, v: string) => (q<HTMLInputElement>(`[name=${name}][value="${v}"]`).checked = true);
  set("per", String(how.per));
  set("size", how.size);
  set("orient", "p");
  q<HTMLInputElement>("[name=names]").checked = how.names;

  const sizes = new Map<string, { w: number; h: number }>();
  const infos = new Map<string, PictureInfo>();
  let gone = false;

  const draw = () => {
    const n = Math.ceil(list.length / how.per);
    page = Math.max(0, Math.min(n - 1, page));
    const [cols, rows] = layout(how.per, how.landscape);
    const paper = q(".ph-paper");
    paper.classList.toggle("wide", how.landscape);
    paper.style.gridTemplate = `repeat(${rows}, minmax(0, 1fr)) / repeat(${cols}, minmax(0, 1fr))`;
    paper.replaceChildren(
      ...list.slice(page * how.per, (page + 1) * how.per).map((e) => {
        const c = cell(how, e.name);
        const img = c.querySelector("img")!;
        const shown = () => {
          sizes.set(e.key, { w: img.naturalWidth, h: img.naturalHeight });
          if (how.size === "actual") actual(img, e);
          suggest();
        };
        img.onload = shown;
        // The light thumbnail first; the picture itself where there's none.
        const small = how.size === "actual" ? null : coverUrl(p, e);
        img.onerror = () => {
          if (small && !img.dataset.full)
            return ((img.dataset.full = "1"), void pixelsUrl(p, e).then((u) => (img.src = u)));
          c.classList.add("ph-bad");
          c.firstElementChild!.textContent = "Can't be shown here";
        };
        if (small) img.src = small;
        else void pixelsUrl(p, e).then((u) => (img.src = u));
        return c;
      }),
    );
    q(".ph-pages span").textContent = `Page ${page + 1} of ${n}`;
    q<HTMLButtonElement>('[data-d="-1"]').disabled = page === 0;
    q<HTMLButtonElement>('[data-d="1"]').disabled = page >= n - 1;
    q<HTMLInputElement>('[value="actual"]').disabled = how.per !== 1;
    const info = infos.get(list[page]?.key ?? "");
    const s = sizes.get(list[page]?.key ?? "");
    const note = q(".ph-dpi");
    note.hidden = how.size !== "actual";
    if (info && s) {
      const [w, h] = [s.w / info.dpi, s.h / info.dpi];
      const [pw, ph] = how.landscape ? [PAPER[1], PAPER[0]] : PAPER;
      note.textContent = `${w.toFixed(1)} × ${h.toFixed(1)} in at ${Math.round(info.dpi)} dots an inch${w > pw || h > ph ? ": bigger than the page, so only its middle prints" : ""}`;
    } else note.textContent = "";
  };
  /** Actual size on the paper in the preview: a share of the page, not of the screen. */
  const actual = (img: HTMLImageElement, e: Item) => {
    const put = (i: PictureInfo) => {
      const [pw] = how.landscape ? [PAPER[1]] : PAPER;
      img.style.width = `${(img.naturalWidth / i.dpi / pw) * 100}%`;
    };
    const known = infos.get(e.key);
    if (known) return put(known);
    void pictureInfo(p, e).then((i) => {
      infos.set(e.key, i);
      if (!gone) draw();
    });
  };
  /** One wide picture alone on a page prints on its side, until the user says otherwise. */
  const suggest = () => {
    if (turned || how.per !== 1) return;
    const known = list.map((e) => sizes.get(e.key)).filter((s) => !!s);
    const wide = known.length > 0 && known.every((s) => s.w > s.h);
    if (wide === how.landscape) return;
    how.landscape = wide;
    set("orient", wide ? "l" : "p");
    draw();
  };

  d.addEventListener("change", (ev) => {
    const f = new FormData(q<HTMLFormElement>("form"));
    const first = page * how.per;
    how.per = Number(f.get("per")) as How["per"];
    page = Math.floor(first / how.per);
    how.size = (f.get("size") as How["size"]) ?? "whole";
    if (how.per !== 1 && how.size === "actual") ((how.size = "whole"), set("size", "whole"));
    how.landscape = f.get("orient") === "l";
    how.names = f.get("names") === "on";
    if ((ev.target as HTMLInputElement).name === "orient") turned = true;
    draw();
    suggest();
  });
  d.addEventListener("click", (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>("[data-d]");
    if (b) ((page += Number(b.dataset.d)), draw());
  });
  d.addEventListener("keydown", (ev) => ev.stopPropagation());
  draw();
  d.showModal();
  q<HTMLButtonElement>("button.primary").focus();
  return new Promise((done) =>
    d.addEventListener("close", () => {
      gone = true;
      const ok = d.returnValue === "ok";
      d.remove();
      if (ok) store.set(KEY, JSON.stringify({ per: how.per, size: how.size, names: how.names }));
      done(ok ? how : null);
    }),
  );
}

/** A picture's place on the page, the same in the preview and on paper. */
function cell(how: How, name: string) {
  const c = document.createElement("figure");
  c.className = `ph-cell ph-${how.size}`;
  c.innerHTML = `<div><img alt="" /></div>${how.names ? `<figcaption>${esc(name)}</figcaption>` : ""}`;
  return c;
}

/* ---------- the pages ---------- */

async function run(p: Pane, list: Item[], how: How) {
  const [cols, rows] = layout(how.per, how.landscape);
  const [pw, ph] = how.landscape ? [PAPER[1], PAPER[0]] : PAPER;
  const max = [Math.ceil((pw / cols) * DPI), Math.ceil((ph / rows) * DPI)];
  const done: { e: Item; url: string; w: number }[] = [];
  const bad: string[] = [];
  for (const [i, e] of list.entries()) {
    if (i % 4 === 0) toast(`Preparing to print… ${i + 1} of ${list.length}`);
    const dpi = how.size === "actual" ? (await pictureInfo(p, e)).dpi : 0;
    const got = await atPrintSize(await pixelsUrl(p, e), max, how).catch(() => null);
    if (got) done.push({ e, url: got.url, w: dpi ? got.w / dpi : 0 });
    else bad.push(e.name);
  }
  const drop = () => done.forEach((d) => URL.revokeObjectURL(d.url));
  if (bad.length) {
    const names = bad.slice(0, 5).map(esc).join(", ") + (bad.length > 5 ? ` and ${bad.length - 5} more` : "");
    if (!done.length) return toast(`NoExplorer can't read ${bad.length === 1 ? bad[0] : "these pictures"} here`, true);
    const r = await ask(
      "alert",
      `${plural(bad.length, "picture")} can't be printed`,
      `<p class="ox-note">NoExplorer can't read ${bad.length === 1 ? "this format" : "these formats"} here: ${names}.</p>`,
      [
        ["cancel", "Cancel"],
        ["ok", `Print the other ${done.length === 1 ? "one" : done.length}`, true],
      ],
    );
    if (r.value !== "ok") return drop();
  }
  const box = printBox();
  pageRule(`size: ${how.landscape ? "landscape" : "portrait"}; margin: ${MARGIN}`);
  for (let i = 0; i < done.length; i += how.per) {
    const page = document.createElement("section");
    page.className = "ph-page";
    page.style.gridTemplate = `repeat(${rows}, minmax(0, 1fr)) / repeat(${cols}, minmax(0, 1fr))`;
    for (const d of done.slice(i, i + how.per)) {
      const c = cell(how, d.e.name);
      const img = c.querySelector("img")!;
      img.src = d.url;
      if (d.w) img.style.width = `${d.w}in`;
      page.append(c);
    }
    box.append(page);
  }
  // Printing doesn't wait for pictures.
  await Promise.all([...box.querySelectorAll("img")].map((img) => img.decode().catch(() => {})));
  await printNow();
}

/** Loads a picture and draws it no bigger than its place on paper needs. Throws when it can't be read. */
async function atPrintSize(url: string, [mw, mh]: number[], how: How) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  await img.decode();
  const [w, h] = [img.naturalWidth, img.naturalHeight];
  if (!w || !h) throw new Error("Not a picture");
  const k =
    how.size === "actual" ? 1 : Math.min(1, how.size === "fill" ? Math.max(mw / w, mh / h) : Math.min(mw / w, mh / h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const ctx = c.getContext("2d", { colorSpace: "display-p3" }) ?? c.getContext("2d");
  if (!ctx) throw new Error("No canvas");
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff"; // a transparent picture prints on paper, not on black
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  img.removeAttribute("src");
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.93));
  c.width = c.height = 0;
  if (!blob) throw new Error("Too big");
  return { url: URL.createObjectURL(blob), w };
}
