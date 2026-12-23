// Markdown's format row while editing (design X12): what each button does to the source, and which ones
// are on where the cursor is. Only the marks are typed for the user: nothing else in the file changes.

import { syntaxTree } from "@codemirror/language";
import { type ChangeSpec, EditorSelection, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export type Format =
  | "text"
  | "h1"
  | "h2"
  | "h3"
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "bullets"
  | "numbers"
  | "tasks"
  | "quote"
  | "link"
  | "table"
  | "rule";

const MARK: Partial<Record<Format, [mark: string, node: string]>> = {
  bold: ["**", "StrongEmphasis"],
  italic: ["*", "Emphasis"],
  strike: ["~~", "Strikethrough"],
  code: ["`", "InlineCode"],
};

function around(s: EditorState, node: string) {
  const { from, to } = s.selection.main;
  for (const side of [1, -1] as const)
    for (
      let n = syntaxTree(s).resolveInner(from, side) as { name: string; from: number; to: number; parent: any };
      n;
      n = n.parent
    )
      if (n.name === node && n.to >= to) return n;
  return null;
}

/** The formats at the cursor. */
export function formatsAt(s: EditorState): Set<Format> {
  const on = new Set<Format>();
  for (const [f, [, node]] of Object.entries(MARK) as [Format, [string, string]][]) if (around(s, node)) on.add(f);
  if (around(s, "Link")) on.add("link");
  const line = s.doc.lineAt(s.selection.main.head).text;
  const h = /^ {0,3}(#{1,6})\s/.exec(line)?.[1].length;
  if (h && h <= 3) on.add(`h${h}` as Format);
  if (/^\s*[-*+] \[[ xX]\]\s/.test(line)) on.add("tasks");
  else if (/^\s*[-*+]\s/.test(line)) on.add("bullets");
  else if (/^\s*\d{1,9}[.)]\s/.test(line)) on.add("numbers");
  if (/^\s{0,3}>/.test(line)) on.add("quote");
  return on;
}

const PREFIX = /^(\s*)(?:#{1,6}\s+|[-*+] \[[ xX]\]\s+|[-*+]\s+|\d{1,9}[.)]\s+)?/;

/** Puts `make(n)` in front of every line of the selection, in place of a heading's or a list's own. */
function lines(v: EditorView, make: (n: number) => string) {
  const s = v.state;
  const { from, to } = s.selection.main;
  const [a, b] = [s.doc.lineAt(from).number, s.doc.lineAt(to).number];
  const changes: ChangeSpec[] = [];
  let n = 0;
  for (let i = a; i <= b; i++) {
    const l = s.doc.line(i);
    if (!l.text.trim() && a !== b) continue;
    const m = PREFIX.exec(l.text)!;
    changes.push({ from: l.from + m[1].length, to: l.from + m[0].length, insert: make(++n) });
  }
  const set = s.changes(changes);
  v.dispatch({
    changes: set,
    selection: EditorSelection.range(set.mapPos(from, 1), set.mapPos(to, 1)),
    userEvent: "input",
    scrollIntoView: true,
  });
}

/** `text` as a block of its own under the cursor's line; `at`: what's selected in it then. */
function block(v: EditorView, text: string, at?: [number, number]) {
  const s = v.state;
  let l = s.doc.lineAt(s.selection.main.head);
  // Not into the middle of a table.
  const row = /^\s*\|/;
  if (row.test(l.text))
    while (l.number < s.doc.lines && row.test(s.doc.line(l.number + 1).text)) l = s.doc.line(l.number + 1);
  const empty = !l.text.trim();
  const above = empty ? l.number === 1 || !s.doc.line(l.number - 1).text.trim() : false;
  const lead = empty ? (above ? "" : "\n") : "\n\n";
  const next = l.number < s.doc.lines ? s.doc.line(l.number + 1).text.trim() : "";
  const from = empty ? l.from : l.to;
  const start = from + lead.length;
  v.dispatch({
    changes: { from, to: l.to, insert: `${lead}${text}${next ? "\n" : ""}` },
    selection: at ? EditorSelection.range(start + at[0], start + at[1]) : EditorSelection.cursor(start + text.length),
    userEvent: "input",
    scrollIntoView: true,
  });
}

export function format(v: EditorView, f: Format) {
  const s = v.state;
  const on = formatsAt(s);
  const { from, to } = s.selection.main;
  const mark = MARK[f];
  if (mark) {
    const [m, node] = mark;
    const have = around(s, node);
    if (have) {
      // The marks as they're written: * or _, one ` or more.
      const len = f === "code" ? /^`+/.exec(s.sliceDoc(have.from, have.to))![0].length : m.length;
      const set = s.changes([
        { from: have.from, to: have.from + len },
        { from: have.to - len, to: have.to },
      ]);
      return v.dispatch({ changes: set, selection: s.selection.map(set), userEvent: "input" });
    }
    // Nothing selected: the word the cursor is in. Spaces at the ends stay outside the marks.
    const word = from === to ? s.wordAt(from) : null;
    let [a, b] = word ? [word.from, word.to] : [from, to];
    const t = s.sliceDoc(a, b);
    if (t.trim()) ((a += t.length - t.trimStart().length), (b -= t.length - t.trimEnd().length));
    return v.dispatch({
      changes: [
        { from: a, insert: m },
        { from: b, insert: m },
      ],
      selection: EditorSelection.range((from === to ? from : a) + m.length, (from === to ? to : b) + m.length),
      userEvent: "input",
    });
  }
  if (f === "text") return lines(v, () => "");
  if (f === "h1" || f === "h2" || f === "h3") return lines(v, () => (on.has(f) ? "" : `${"#".repeat(Number(f[1]))} `));
  if (f === "bullets") return lines(v, () => (on.has(f) ? "" : "- "));
  if (f === "numbers") return lines(v, (n) => (on.has(f) ? "" : `${n}. `));
  if (f === "tasks") return lines(v, () => (on.has(f) ? "" : "- [ ] "));
  if (f === "quote") {
    const [a, b] = [s.doc.lineAt(from).number, s.doc.lineAt(to).number];
    const changes: ChangeSpec[] = [];
    for (let i = a; i <= b; i++) {
      const l = s.doc.line(i);
      const m = /^(\s{0,3})> ?/.exec(l.text);
      if (!on.has("quote")) changes.push({ from: l.from, insert: "> " });
      else if (m) changes.push({ from: l.from + m[1].length, to: l.from + m[0].length });
    }
    return v.dispatch({ changes, userEvent: "input" });
  }
  if (f === "link") {
    const text = s.sliceDoc(from, to);
    const url = /^(https?:\/\/|mailto:)\S+$/.test(text);
    const [label, dest] = url ? ["text", text] : [text || "text", "https://"];
    const at = url || !text ? from + 1 : from + label.length + 3;
    return v.dispatch({
      changes: { from, to, insert: `[${label}](${dest})` },
      selection: EditorSelection.range(at, at + (url || !text ? label.length : dest.length)),
      userEvent: "input",
      scrollIntoView: true,
    });
  }
  if (f === "table") return block(v, "| Column | Column |\n| --- | --- |\n|  |  |", [2, 8]);
  if (f === "rule") return block(v, "---\n");
}
