// A text file being edited (design X12, ADR-088): read whole by textedit.rs, saved back in its own encoding
// and with its own line endings, with a draft of what isn't saved kept on this computer. The
// questions are the ones Office documents ask (officeedit.ts), plus two of its own: the file
// changed meanwhile, and letters its encoding doesn't have.

import { ext } from "./files";
import { invoke } from "./ipc";
import { ask, askCopy, askSave, askUnsaved, clock, KEPT, type Old, type SaveCheck, type Where } from "./officeedit";
import { type Ends, putEnds, takeEnds } from "./textends";
import type { Doc } from "./textedit";
import { esc, IS_WIN, toast } from "./util";

/** `textedit::Coding`. */
type Coding = { encoding: string; bom: boolean };
/** `textedit::Opened`. */
type Opened = Coding & { text: string; token: string; rid: string };
/** `textedit::Written`. */
type Written =
  | ({ is: "saved"; name: string; token: string; size: number } & Where)
  | { is: "changed" }
  | { is: "letters"; letters: string[] };

const say = (e: unknown) => String(e).replace(/^Error: /, "");
/** A draft waits for a pause in the typing, but not longer than this. */
const [DRAFT_MS, DRAFT_MAX] = [1000, 5000];

export class TextFile {
  /** What the editor starts from. */
  readonly text: string;
  private ends: Ends;
  private coding: Coding;
  private token: string;
  private rid: string;
  size = 0;
  /** The text as it's on the disk; null until the editor has it. */
  private base: Doc | null = null;
  private doc: () => Doc = () => this.base!;
  private old: Old | null = null;
  saved: { at: string; note: string } | null = null;
  /** The last draft couldn't be written. */
  unsafe = false;

  private constructor(
    public at: Where & { name: string },
    o: Opened,
    /** Saved, or gone on with a copy. */
    private onSaved: () => void,
  ) {
    const { text, ends } = takeEnds(o.text, IS_WIN);
    this.text = text;
    this.ends = ends;
    this.coding = { encoding: o.encoding, bom: o.bom };
    this.token = o.token;
    this.rid = o.rid;
  }
  static async open(at: Where & { name: string }, onSaved: () => void) {
    const { account, container, key, name } = at;
    const o = await invoke<Opened>("text_edit_open", { account, container, key });
    return new TextFile({ account, container, key, name }, o, onSaved);
  }
  /** The editor has the text now. */
  watch(doc: () => Doc) {
    this.doc = doc;
    this.base = doc();
  }

  get dirty() {
    return !!this.base && !this.doc().eq(this.base);
  }
  /** The text as it is on the disk. */
  get disk() {
    return this.base?.toString() ?? this.text;
  }
  get encoding() {
    return this.coding.encoding + (this.coding.bom ? " with BOM" : "");
  }
  get endings() {
    return this.ends.name;
  }
  private get where() {
    const { account, container, key } = this.at;
    return { account, container, key };
  }
  private draft(doc: Doc) {
    return { ...this.where, ...this.coding, rid: this.rid, text: putEnds(doc.toString(), this.ends) };
  }

  /* ---------- the draft ---------- */

  private timer = 0;
  private since = 0;
  private drafts: Promise<unknown> = Promise.resolve();
  private over = false;
  /** The text changed. */
  touch() {
    const now = performance.now();
    this.since ||= now;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(
      () => void this.keep(),
      Math.max(0, Math.min(DRAFT_MS, this.since + DRAFT_MAX - now)),
    );
  }
  private keep() {
    this.since = 0;
    return (this.drafts = this.drafts.then(async () => {
      if (this.over) return;
      if (!this.dirty) return void (await invoke("text_edit_end", { rid: this.rid, open: true }).catch(() => {}));
      const ok = await invoke("text_edit_draft", { draft: this.draft(this.doc()) }).then(
        () => true,
        () => false,
      );
      if (!ok && !this.unsafe)
        toast("Your changes couldn't be backed up on this computer (is the disk full?): save soon", true);
      this.unsafe = !ok;
    }));
  }
  /** Editing is over: nothing is left to recover. */
  async end() {
    clearTimeout(this.timer);
    this.over = true;
    await this.drafts;
    await invoke("text_edit_end", { rid: this.rid, open: false }).catch(() => {});
  }

  /* ---------- saving ---------- */

  private last: Promise<unknown> = Promise.resolve();
  private queue(f: () => Promise<boolean>) {
    const p = this.last.then(f, f);
    this.last = p.catch(() => {});
    return p;
  }

  /** ⌘S. True once it's saved somewhere. */
  save() {
    return this.queue(async () => {
      if (!this.dirty) return (toast("No changes to save"), true);
      for (let again = false; ; again = true) {
        let look: SaveCheck;
        try {
          look = await invoke<SaveCheck>("text_edit_check", { ...this.where, token: this.token });
        } catch (e) {
          return this.copy({ why: `The file can't be reached: ${say(e)}`, name: this.at.name, downloads: true });
        }
        const name = look.copy_name;
        if (look.is === "gone")
          return this.copy({ why: "The file isn't there any more: moved, renamed or deleted.", name });
        const how =
          look.is === "changed"
            ? await askChanged(this.at.name, look)
            : this.old && look.is === "same" && !look.open_elsewhere
              ? this.old
              : await askSave(this.at, look, again);
        if (!how) return false;
        if (how === "copy") return this.copy({ name });
        try {
          const r = await this.write("text_edit_save", { seen: look.seen, old: how });
          if (r === "no") return false;
          if (r === "changed") continue;
          if (look.is !== "changed") this.old = how;
          this.saved = { at: clock(), note: KEPT[how] };
          this.onSaved();
          return true;
        } catch (e) {
          return this.copy({ why: `It couldn't be saved: ${say(e)}`, name });
        }
      }
    });
  }

  saveCopy() {
    return this.queue(async () => {
      const look = await invoke<SaveCheck>("text_edit_check", { ...this.where, token: this.token }).catch(() => null);
      return this.copy({ name: look?.copy_name ?? this.at.name, downloads: !look });
    });
  }
  private async copy(o: { name: string; why?: string; downloads?: boolean }): Promise<boolean> {
    for (;;) {
      const to = await askCopy(this.at, o);
      if (!to) return false;
      // A name typed without an ending keeps the file's own.
      if (!ext(to.name) && ext(this.at.name)) to.name += this.at.name.slice(this.at.name.lastIndexOf("."));
      try {
        if ((await this.write("text_edit_copy", to)) !== "saved") return false;
        this.old = null; // Another file now.
        this.saved = { at: clock(), note: "" };
        toast(`Saved ${this.at.name}${to.downloads ? " in Downloads" : ""}`);
        this.onSaved();
        return true;
      } catch (e) {
        o = { ...to, why: `${say(e)}.` };
      }
    }
  }

  /** Sends the text as it is now. "no": it has letters the encoding doesn't, and the user thought better. */
  private async write(command: string, more: Record<string, unknown>): Promise<"saved" | "changed" | "no"> {
    clearTimeout(this.timer);
    await this.drafts;
    for (;;) {
      const doc = this.doc();
      const draft = this.draft(doc);
      const r = await invoke<Written>(command, { draft, ...more });
      if (r.is === "changed") return "changed";
      if (r.is === "letters") {
        if (!(await askLetters(this.coding.encoding, r.letters))) return "no";
        this.coding = { encoding: "UTF-8", bom: false };
        continue;
      }
      this.at = { account: r.account, container: r.container, key: r.key, name: r.name };
      this.token = r.token;
      this.size = r.size;
      this.base = doc;
      this.ends = takeEnds(draft.text, IS_WIN).ends;
      if (this.dirty) this.touch(); // Typed while it was being saved.
      return "saved";
    }
  }

  /** Before the text goes: true when nothing would be lost, or the user lets it go. */
  async mayClose() {
    await this.last;
    if (this.dirty) {
      const how = await askUnsaved(this.at.name);
      if (how === "save" ? !(await this.save()) : how !== "drop") return false;
    }
    await this.end();
    return true;
  }
}

async function askChanged(name: string, look: SaveCheck): Promise<Old | "copy" | null> {
  const when = look.modified
    ? ` at ${new Date(look.modified).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "";
  const r = await ask(
    "alert",
    `“${esc(name)}” changed while you were editing`,
    `<p class="ox-note">Another app saved it${esc(when)}. Saving now replaces that version; it's kept in Old versions.</p>`,
    [
      ["cancel", "Cancel"],
      ["replace", "Replace"],
      ["copy", "Save a copy…", true],
    ],
  );
  return r.value === "replace" ? "versions" : r.value === "copy" ? "copy" : null;
}

async function askLetters(encoding: string, letters: string[]) {
  const some = letters.slice(0, 5).join(" ");
  const r = await ask(
    "alert",
    `“${esc(some)}” can't be saved in this file's encoding`,
    `<p class="ox-note">The file uses ${esc(encoding)}, which doesn't have ${letters.length > 1 ? "these letters" : "this letter"}. UTF-8 holds every letter, and nearly every app reads it.</p>`,
    [
      ["cancel", "Cancel"],
      ["ok", "Save as UTF-8", true],
    ],
  );
  return r.value === "ok";
}
