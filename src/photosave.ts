// Saving an edited picture (design O22, Q31; photoedit.rs): a new picture beside the original unless
// the user picks to replace it, and then where the old one goes is asked every time.

import { ext, kindOf } from "./files";
import { invoke } from "./ipc";
import { ask } from "./officeedit";
import type { Pane } from "./pane";
import { whereIs, type PictureInfo } from "./photos";
import type { Item } from "./types";
import { esc, fmtSize, IS_WIN } from "./util";

/** Pictures the editor opens (what the webview can read; a drawing or an icon isn't a photo). */
export const canEditPhoto = (e: Item) =>
  !e.dir && !e.ghost && kindOf(e.name) === "image" && !["svg", "ico", "gif"].includes(ext(e.name));
/** Only these can be written back under their own name; the others become a new JPEG or PNG. */
export const canReplace = (e: Item) => ["jpg", "jpeg", "png"].includes(ext(e.name));

type PhotoCheck = { seen: string; jpeg: string; png: string; fixed: string | null };
export const checkPhoto = (p: Pane, e: Item) => invoke<PhotoCheck>("photo_check", whereIs(p, e));

export type Saved = { key: string; name: string; replaced: boolean; downloads: boolean };
type Format = "jpeg" | "png";
/** The finished picture, made once per format. */
export type Make = (f: Format) => Promise<Blob>;

const KEEP_KEY = "photo-keep";
const BIN = IS_WIN ? "Recycle Bin" : "Trash";
const say = (e: unknown) => String(e).replace(/^Error: /, "");

/** Asks how, and saves. Null: not saved (canceled). `opened`: the file as it was when editing began. */
export async function savePhoto(
  p: Pane,
  e: Item,
  info: PictureInfo,
  opened: string,
  live: boolean,
  make: Make,
): Promise<Saved | null> {
  let again = false;
  for (;;) {
    const look = await checkPhoto(p, e);
    const how = await askHow(p, e, info, look, live, make, again || (!!look.seen && !!opened && look.seen !== opened));
    if (!how) return null;
    const { format, taken, location, old } = how;
    const send = async (downloads: boolean) => {
      const body = new Uint8Array(await (await make(format)).arrayBuffer());
      const what = {
        ...whereIs(p, e),
        png: format === "png",
        taken,
        location,
        replace: old && !downloads ? { seen: look.seen, old } : null,
        downloads,
      };
      const r = await invoke<{ key: string; name: string } | null>("photo_save", body, {
        headers: { "x-photo": encodeURIComponent(JSON.stringify(what)) },
      });
      return r && { ...r, replaced: !!what.replace, downloads };
    };
    try {
      const r = await send(false);
      if (r) return r;
      again = true; // It changed between the question and the answer.
    } catch (err) {
      const r = await ask(
        "alert",
        "The picture wasn't saved",
        `<p class="ox-note">${esc(say(err))}</p><p class="ox-note">${old ? "The original is as it was. " : ""}It can be saved as a new picture in Downloads on this computer instead.</p>`,
        [
          ["cancel", "Back"],
          ["ok", "Save in Downloads", true],
        ],
      );
      if (r.value !== "ok") return null;
      return await send(true);
    }
  }
}

type How = { format: Format; taken: boolean; location: boolean; old: "versions" | "trash" | null };

async function askHow(
  p: Pane,
  e: Item,
  info: PictureInfo,
  look: PhotoCheck,
  live: boolean,
  make: Make,
  changed: boolean,
): Promise<How | null> {
  const own: Format = ext(e.name) === "png" ? "png" : "jpeg";
  const same = canReplace(e) && !!look.seen && !look.fixed;
  const first: Format = ["png", "gif"].includes(ext(e.name)) ? "png" : "jpeg";
  const keep = (localStorage.getItem(KEEP_KEY) ?? "taken").split(",");
  const why =
    look.fixed ??
    (!look.seen
      ? "The original isn't there any more."
      : `A ${ext(e.name).toUpperCase()} picture can't be written back: it becomes a new JPEG or PNG.`);
  const lost = [info.hdr ? "HDR" : "", live ? "the Live Photo's motion" : ""].filter(Boolean);
  const tick = (name: string, label: string, there: boolean) =>
    `<label class="ox-check"${there ? "" : ' title="This picture has none"'}><input type="checkbox" name="${name}"${there && keep.includes(name) ? " checked" : ""}${there ? "" : " disabled"} /> ${label}</label>`;
  const body = `${changed ? `<p class="ox-warn" data-for="replace"><span>The original changed since you opened it. Replacing it puts your picture over that change.</span></p>` : ""}
    <fieldset class="ph-how">
      <label><input type="radio" name="how" value="new" checked /><span><b>Save as a new picture</b><small><span data-name></span>, in the same folder. The original stays as it is.</small></span></label>
      <label${same ? "" : ' class="off"'}><input type="radio" name="how" value="replace"${same ? "" : " disabled"} /><span><b>Replace the original</b><small>${same ? "You choose where the old picture goes." : esc(why)}</small></span></label>
      <span class="ph-old" data-for="replace"><label><input type="radio" name="old" value="versions" checked /> Keep the old one in NoExplorer for 30 days</label>
      ${p.isRemote ? "" : `<label><input type="radio" name="old" value="trash" /> Move the old one to the ${BIN}</label>`}</span>
    </fieldset>
    <dl class="ph-set"><dt>Format</dt><dd class="ph-seg"><label><input type="radio" name="format" value="jpeg" /><span>JPEG</span></label><label><input type="radio" name="format" value="png" /><span>PNG</span></label></dd>
      <dt>Quality</dt><dd data-size></dd>
      <dt>Keep</dt><dd>${tick("taken", "Date taken, camera", info.taken)}${tick("location", "Location", info.location)}</dd></dl>
    ${lost.length ? `<p class="ox-warn"><span>The edited picture is a plain one: ${lost.join(" and ")} ${lost.length > 1 ? "aren't" : "isn't"} kept.</span></p>` : ""}`;
  const asked = ask("save", `Save “${esc(e.name)}”`, body, [
    ["cancel", "Cancel"],
    ["ok", "Save", true],
  ]);
  const d = [...document.querySelectorAll<HTMLDialogElement>("dialog.ox-edit-dlg")].at(-1)!;
  d.classList.add("ph-save");
  const pick = (name: string) => d.querySelector<HTMLInputElement>(`[name=${name}]:checked`)?.value;
  const set = (name: string, v: string) =>
    (d.querySelector<HTMLInputElement>(`[name=${name}][value=${v}]`)!.checked = true);
  set("format", first);
  let chosen: Format = first;
  const draw = (ev?: Event) => {
    const replace = pick("how") === "replace";
    if ((ev?.target as HTMLInputElement | undefined)?.name === "format") chosen = pick("format") as Format;
    // Under its own name it keeps its own format.
    set("format", replace ? own : chosen);
    d.querySelectorAll<HTMLInputElement>("[name=format]").forEach((f) => (f.disabled = replace));
    d.querySelectorAll<HTMLElement>("[data-for=replace]").forEach((x) => (x.hidden = !replace));
    const f = pick("format") as Format;
    d.querySelector("[data-name]")!.textContent = look[f];
    const size = d.querySelector<HTMLElement>("[data-size]")!;
    const text = (n?: number) => `${f === "png" ? "Every pixel kept" : "High"}${n ? `, ${fmtSize(n)}` : "…"}`;
    size.textContent = text();
    void make(f).then(
      (b) => pick("format") === f && (size.textContent = text(b.size)),
      (err) => pick("format") === f && (size.textContent = say(err)),
    );
  };
  d.addEventListener("change", draw);
  draw();
  const r = await asked;
  if (r.value !== "ok") return null;
  const f = (n: string) => r.form.get(n);
  // A box that couldn't be ticked says nothing about the next picture.
  const was = new Set(keep);
  for (const [n, there] of [
    ["taken", info.taken],
    ["location", info.location],
  ] as const)
    if (there) f(n) ? was.add(n) : was.delete(n);
  localStorage.setItem(KEEP_KEY, [...was].join(","));
  const replace = f("how") === "replace";
  return {
    format: replace ? own : chosen,
    taken: f("taken") === "on",
    location: f("location") === "on",
    old: replace ? (f("old") as "versions" | "trash") : null,
  };
}
