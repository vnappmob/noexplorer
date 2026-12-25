// Books whose chapters all sit in one big file (a whole novel in one is common in converted ones): the file
// is cut into its chapters when the book opens, and from there on each piece is a chapter like any other.
// So only the text near the screen is laid out, and a page can turn like paper (leaf.ts copies a chapter).
// The cuts are always at the same places for the same file: places kept in a book name pieces by number.

import type { Meta } from "./epubpage";

export const BASE = /Windows/.test(navigator.userAgent) ? "http://nxr.localhost" : "nxr://localhost";
/** Files up to this size stay whole. */
const WHOLE = 150 * 1024;
/** Characters a piece has at most; it ends at a paragraph then, and its last page a little early. */
const MOST = 80_000;
/** A heading of the contents starts a piece, unless this little came before it (a part's title page). */
const LEAST = 400;

/** One piece of a file: its nodes, inside copies of what they were in. */
export type Piece = { doc: Document; body: DocumentFragment; ids: Set<string> };

export function parse(src: string) {
  const doc = new DOMParser().parseFromString(src, "application/xhtml+xml");
  // Not the tidy XML it should be (an unclosed tag, an entity): read it as browsers read pages.
  return doc.querySelector("parsererror") ? new DOMParser().parseFromString(src, "text/html") : doc;
}

/** Tags a piece can end inside of: boxes around paragraphs, never a paragraph, list or table itself. */
const BOX = /^(div|section|article|main|body|blockquote)$/i;

/** `doc`'s body in pieces, cut before the elements named in `starts` and wherever one grows past `most`. */
export function cut(doc: Document, starts: Set<string>, most = MOST): Piece[] {
  const out: Piece[] = [];
  let size = 0;
  let body!: DocumentFragment;
  /** The boxes open where the walk is, as they are in this piece. */
  let open: { was: Element; made: Element }[] = [];
  const next = () => {
    body = doc.createDocumentFragment();
    out.push({ doc, body, ids: new Set() });
    size = 0;
    let into: Node = body;
    open = open.map(({ was }) => {
      const made = was.cloneNode(false) as Element;
      made.removeAttribute("id");
      into.appendChild(made);
      into = made;
      return { was, made };
    });
  };
  /** The element, or the first thing in it, is one of the starts. */
  const isStart = (el: Element) => {
    for (let e: Element | null = el; e; e = e.firstElementChild) if (starts.has(e.id)) return true;
    return false;
  };
  const walk = (from: Node) => {
    for (const n of [...from.childNodes]) {
      const long = n.textContent?.length ?? 0;
      const el = n.nodeType === 1 ? (n as Element) : null;
      const start = !!el && isStart(el);
      if (size > (start ? LEAST : 0) && (start || size + long > most) && (el || long > most)) {
        // A big box only starts a new piece when it is a start itself; otherwise what's in it is cut.
        if (start || !el || !BOX.test(el.localName) || long <= most) next();
      }
      const inside = !!el && BOX.test(el.localName) && (long > most || (long > LEAST && holds(el)));
      if (inside) {
        const made = el.cloneNode(false) as Element;
        (open.at(-1)?.made ?? body).appendChild(made);
        open.push({ was: el, made });
        walk(el);
        open.pop();
      } else {
        (open.at(-1)?.made ?? body).appendChild(n);
        size += long;
      }
    }
  };
  /** A start is somewhere in it, past its first element. */
  const holds = (el: Element) => [...el.querySelectorAll("[id]")].some((e) => starts.has(e.id));
  next();
  walk(doc.body);
  for (const p of out) p.body.querySelectorAll("[id]").forEach((e) => p.ids.add(e.id));
  return out;
}

/** The book with its big files in pieces. */
export async function divide(meta: Meta, base = `${BASE}/~epub/${meta.id}/`): Promise<Meta> {
  if (meta.fixed || !meta.chapters.some((c) => c.size > WHOLE)) return meta;
  const all = await Promise.all(
    meta.chapters.map(async (c) => {
      if (c.size <= WHOLE) return [c];
      try {
        const r = await fetch(base + c.path.split("/").map(encodeURIComponent).join("/"));
        if (!r.ok) return [c];
        const doc = parse(await r.text());
        if (!doc.body) return [c];
        const same = (p: string) => p.toLowerCase() === c.path.toLowerCase();
        const pieces = cut(doc, new Set(meta.toc.filter((t) => t.anchor && same(t.path)).map((t) => t.anchor)));
        const long = pieces.map((p) => p.body.textContent!.length + 1);
        const sum = long.reduce((a, b) => a + b, 0);
        return pieces.map((piece, i) => ({ path: c.path, size: Math.ceil((c.size * long[i]) / sum), piece }));
      } catch {
        return [c]; // shown as one chapter, or as one that can't be
      }
    }),
  );
  return { ...meta, chapters: all.flat() };
}

/** The chapter a link into the book leads to, -1 when there's none. */
export function chapterAt(m: Pick<Meta, "chapters">, path: string, anchor: string) {
  const same = (c: Meta["chapters"][number]) => c.path.toLowerCase() === path.toLowerCase();
  const at = anchor ? m.chapters.findIndex((c) => same(c) && c.piece?.ids.has(anchor)) : -1;
  return at >= 0 ? at : m.chapters.findIndex(same);
}
