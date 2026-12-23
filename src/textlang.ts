// Colors for code (design X12, Q49): which language a file is in, its parser (each one loaded only when a file of
// its kind is shown), and the colors over the lines being read. The editor (textedit.ts) uses the
// same languages and classes. Reading, nothing in the page changes: the colors are CSS highlights over the
// lines on screen, so finding, selecting and copying work as they did.

import { type Language, StreamLanguage } from "@codemirror/language";
import { highlightTree, tagHighlighter, tags as t } from "@lezer/highlight";
import type { Tree } from "@lezer/common";
import { langOf } from "./files";

/** One class for each of the four colors, and the looks Markdown's source has. */
export const colors = tagHighlighter([
  { tag: [t.comment, t.meta, t.processingInstruction], class: "tk-c" },
  { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], class: "tk-s" },
  { tag: [t.number, t.bool, t.null, t.atom, t.color, t.unit], class: "tk-n" },
  {
    tag: [t.keyword, t.tagName, t.propertyName, t.definition(t.propertyName), t.attributeName, t.modifier],
    class: "tk-k",
  },
  { tag: [t.heading, t.strong], class: "tk-b" },
  { tag: t.emphasis, class: "tk-i" },
  { tag: t.strikethrough, class: "tk-x" },
  { tag: [t.link, t.url], class: "tk-l" },
  { tag: [t.monospace, t.quote], class: "tk-q" },
]);

const loads: Record<string, () => Promise<Language>> = {
  json: () => import("@codemirror/lang-json").then((m) => m.jsonLanguage),
  yaml: () => import("@codemirror/lang-yaml").then((m) => m.yamlLanguage),
  js: () => import("@codemirror/lang-javascript").then((m) => m.jsxLanguage),
  ts: () => import("@codemirror/lang-javascript").then((m) => m.typescriptLanguage),
  tsx: () => import("@codemirror/lang-javascript").then((m) => m.tsxLanguage),
  html: () => import("@codemirror/lang-html").then((m) => m.htmlLanguage),
  css: () => import("@codemirror/lang-css").then((m) => m.cssLanguage),
  py: () => import("@codemirror/lang-python").then((m) => m.pythonLanguage),
  sql: () => import("@codemirror/lang-sql").then((m) => m.StandardSQL.language),
  xml: () => import("@codemirror/lang-xml").then((m) => m.xmlLanguage),
  sh: () => import("@codemirror/legacy-modes/mode/shell").then((m) => StreamLanguage.define(m.shell)),
  toml: () => import("@codemirror/legacy-modes/mode/toml").then((m) => StreamLanguage.define(m.toml)),
  md: () => import("@codemirror/lang-markdown").then((m) => m.markdownLanguage),
};
export const language = (name: string): Promise<Language> | null => loads[langOf(name)]?.() ?? null;

type Highlights = Map<string, unknown>;
const registry = (CSS as unknown as { highlights?: Highlights }).highlights;
const Hl = (window as unknown as { Highlight?: new (...r: AbstractRange[]) => { priority: number } }).Highlight;
const KINDS = ["tk-c", "tk-s", "tk-n", "tk-k"];

/** Colors `lines` (an element a line) inside `box` as they come on screen. */
export async function paintCode(name: string, box: HTMLElement, lines: HTMLElement, text: string, gone: () => boolean) {
  const load = registry && Hl ? language(name) : null;
  if (!load) return null;
  const lang = await load;
  // A piece at a time: a long file must scroll while it's read.
  const parse = lang.parser.startParse(text);
  let tree: Tree | null = null;
  while (!tree) {
    const until = performance.now() + 8;
    while (!tree && performance.now() < until) tree = parse.advance();
    if (gone()) return null;
    if (!tree) await new Promise((r) => setTimeout(r));
  }
  const done = tree;
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const clear = () => KINDS.forEach((k) => registry!.delete(k));
  const draw = () => {
    if (gone()) return;
    if (lines.hidden) return clear();
    const rows = lines.children;
    const [top, bottom] = [box.getBoundingClientRect().top, box.getBoundingClientRect().bottom];
    const from = Math.max(0, lineAt(lines, top) - 20);
    const to = Math.min(rows.length, starts.length, lineAt(lines, bottom) + 20);
    if (from >= to) return clear();
    const got = new Map<string, AbstractRange[]>(KINDS.map((k) => [k, []]));
    const end = starts[to] ?? text.length;
    let row = from;
    highlightTree(
      done,
      colors,
      (a, b, cls) => {
        const list = got.get(cls);
        if (!list) return;
        while (row + 1 < to && starts[row + 1] <= a) row++;
        // A comment or a string over several lines is a piece on each.
        for (let r = row; r < to && starts[r] < b; r++) {
          const node = rows[r].firstChild;
          const len = node?.nodeValue?.length ?? 0;
          const [s, e] = [Math.max(0, a - starts[r]), Math.min(len, b - starts[r])];
          if (node && s < e)
            list.push(new StaticRange({ startContainer: node, startOffset: s, endContainer: node, endOffset: e }));
        }
      },
      starts[from],
      end,
    );
    for (const [k, list] of got) {
      const h = new Hl!(...list);
      h.priority = -1; // what Find marks is over it
      registry!.set(k, h);
    }
  };
  draw();
  return { draw, clear };
}

/** The line (a child of `lines`) at height `y` of the window. */
export function lineAt(lines: HTMLElement, y: number) {
  let [a, b] = [0, lines.children.length - 1];
  while (a < b) {
    const m = (a + b) >> 1;
    if (lines.children[m].getBoundingClientRect().bottom <= y) a = m + 1;
    else b = m;
  }
  return Math.max(0, a);
}
