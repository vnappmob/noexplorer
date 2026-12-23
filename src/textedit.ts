// The text editor (CodeMirror 6, design X12), loaded only when Edit is pressed (textview.ts). It knows the text,
// where the cursor is and what's found; the bars, the page beside it and saving are others'.

import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { deleteMarkupBackward, insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { indentUnit, syntaxHighlighting } from "@codemirror/language";
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  highlightSelectionMatches,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import { Compartment, EditorState, Prec, type Text } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { format, type Format, formatsAt } from "./textformat";
import { colors, language } from "./textlang";

export type Query = { find: string; with: string; case: boolean; word: boolean; pattern: boolean };
export type Doc = Text;

export type EditorOptions = {
  name: string;
  md: boolean;
  wrap: boolean;
  nums: boolean;
  /** Where to start: that line at the top, and the cursor in it or where the reader had it. */
  line: number;
  cursor: { line: number; col: number } | null;
  changed: () => void;
  /** The cursor or the selection moved, or the text changed. */
  moved: () => void;
  scrolled: () => void;
};

const COUNT_MAX = 10_000;
const indentOf = (text: string) => {
  // The file's own way: tabs, or the smallest step of spaces most of its lines take.
  const lead = text.slice(0, 200_000).match(/^(\t+|(?: {2})+)(?=\S)/gm) ?? [];
  if (lead.filter((l) => l[0] === "\t").length > lead.length / 2) return "\t";
  const steps = lead.filter((l) => l[0] === " ").map((l) => l.length);
  return " ".repeat(steps.length && steps.every((n) => n % 4 === 0) ? 4 : 2);
};

export class TextEditor {
  readonly view: EditorView;
  private wrap = new Compartment();
  private nums = new Compartment();
  private lang = new Compartment();

  constructor(
    text: string,
    private o: EditorOptions,
  ) {
    const run = (f: Format) => () => (this.format(f), true);
    const state = EditorState.create({
      doc: text,
      extensions: [
        this.nums.of(this.numsOf(o.nums)),
        this.wrap.of(this.wrapOf(o.wrap)),
        this.lang.of([]),
        history(),
        // Our own bar (textfind.ts) is the panel: this one only lets the matches show.
        search({ createPanel: () => ({ dom: Object.assign(document.createElement("i"), { hidden: true }) }) }),
        highlightSelectionMatches(),
        highlightActiveLine(),
        syntaxHighlighting(colors),
        EditorState.tabSize.of(4),
        indentUnit.of(indentOf(text)),
        o.md
          ? Prec.high(
              keymap.of([
                { key: "Enter", run: insertNewlineContinueMarkup },
                { key: "Backspace", run: deleteMarkupBackward },
                { key: "Mod-b", run: run("bold") },
                { key: "Mod-i", run: run("italic") },
              ]),
            )
          : [],
        keymap.of([...historyKeymap, ...defaultKeymap.filter((k) => k.key !== "Mod-i"), indentWithTab]),
        EditorView.editorAttributes.of({ class: "vf-edit-text" }),
        EditorView.contentAttributes.of({
          "aria-label": o.name,
          spellcheck: "false",
          autocorrect: "off",
          autocapitalize: "off",
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) o.changed();
          if (u.docChanged || u.selectionSet) o.moved();
        }),
      ],
    });
    this.view = new EditorView({ state });
    this.view.scrollDOM.addEventListener("scroll", o.scrolled, { passive: true });
    void language(o.name)?.then((l) => this.view.dispatch({ effects: this.lang.reconfigure(l) }));
  }
  private wrapOf = (on: boolean) => (on ? EditorView.lineWrapping : []);
  private numsOf = (on: boolean) => (on ? [lineNumbers(), highlightActiveLineGutter()] : []);

  /** Once it's in the page: the cursor where the reader was. */
  begin() {
    const doc = this.view.state.doc;
    const line = (n: number) => doc.line(Math.min(doc.lines, Math.max(1, n)));
    const top = line(this.o.line);
    const at = line(this.o.cursor?.line ?? this.o.line);
    this.view.dispatch({
      selection: { anchor: Math.min(at.to, at.from + (this.o.cursor?.col ?? 0)) },
      effects: this.o.line > 1 ? EditorView.scrollIntoView(top.from, { y: "start", yMargin: 0 }) : [],
    });
    this.view.focus();
  }

  get doc() {
    return this.view.state.doc;
  }
  /** Line and column of the cursor, from 1. */
  get at() {
    const { head } = this.view.state.selection.main;
    const l = this.doc.lineAt(head);
    return { line: l.number, col: [...l.text.slice(0, head - l.from)].length + 1 };
  }
  get canUndo() {
    return undoDepth(this.view.state) > 0;
  }
  get canRedo() {
    return redoDepth(this.view.state) > 0;
  }
  focus() {
    this.view.focus();
  }
  get focused() {
    return this.view.hasFocus;
  }
  undo(redoing: boolean) {
    (redoing ? redo : undo)(this.view);
  }
  selectAll() {
    this.view.dispatch({ selection: { anchor: 0, head: this.doc.length } });
    this.view.focus();
  }
  setWrap(on: boolean) {
    this.view.dispatch({ effects: this.wrap.reconfigure(this.wrapOf(on)) });
  }
  setNums(on: boolean) {
    this.view.dispatch({ effects: this.nums.reconfigure(this.numsOf(on)) });
  }
  measure() {
    this.view.requestMeasure();
  }

  /* ---------- the page beside it ---------- */

  /** The line at the top, with how much of it is over the edge (12.5). */
  get top() {
    const s = this.view.scrollDOM;
    const y = s.scrollTop - this.view.documentPadding.top;
    const b = this.view.lineBlockAtHeight(Math.max(0, y));
    return this.doc.lineAt(b.from).number + (b.height ? Math.min(1, Math.max(0, y - b.top) / b.height) : 0);
  }
  set top(line: number) {
    const n = Math.min(this.doc.lines, Math.max(1, Math.floor(line)));
    const b = this.view.lineBlockAt(this.doc.line(n).from);
    this.view.scrollDOM.scrollTop = line <= 1 ? 0 : b.top + (line - n) * b.height + this.view.documentPadding.top;
  }
  get atEnd() {
    const s = this.view.scrollDOM;
    return s.scrollTop > 0 && s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
  }
  toEnd() {
    this.view.scrollDOM.scrollTop = this.view.scrollDOM.scrollHeight;
  }

  /* ---------- Markdown ---------- */

  format(f: Format) {
    format(this.view, f);
    this.view.focus();
  }
  formats() {
    return formatsAt(this.view.state);
  }

  /* ---------- find and replace ---------- */

  private query: SearchQuery | null = null;
  /** The words selected, for the find field. */
  get words() {
    const { from, to } = this.view.state.selection.main;
    const t = to - from < 200 ? this.view.state.sliceDoc(from, to) : "";
    return t.includes("\n") ? "" : t;
  }
  /** Looks for `q`; `go`: the first one from the cursor is selected. False: not a valid pattern. */
  find(q: Query, go: boolean) {
    this.query = new SearchQuery({
      search: q.find,
      replace: q.with,
      caseSensitive: q.case,
      wholeWord: q.word,
      regexp: q.pattern,
      literal: !q.pattern,
    });
    const had = document.activeElement as HTMLElement | null;
    openSearchPanel(this.view);
    this.view.dispatch({ effects: setSearchQuery.of(this.query) });
    had?.focus();
    if (q.find && !this.query.valid) return false;
    if (go && this.query.valid) {
      const from = this.view.state.selection.main.from;
      const next = this.query.getCursor(this.view.state, from).next();
      const hit = next.done ? this.query.getCursor(this.view.state).next() : next;
      if (!hit.done)
        this.view.dispatch({
          selection: { anchor: hit.value.from, head: hit.value.to },
          effects: EditorView.scrollIntoView(hit.value.from, { y: "center" }),
        });
    }
    return true;
  }
  /** Which one is selected, of how many. */
  count() {
    let [n, at] = [0, 0];
    if (!this.query?.valid) return { n, at };
    const { from, to } = this.view.state.selection.main;
    const c = this.query.getCursor(this.view.state);
    for (let r = c.next(); !r.done && n < COUNT_MAX; r = c.next()) {
      n++;
      if (r.value.from === from && r.value.to === to) at = n;
    }
    return { n, at };
  }
  step(d: number) {
    (d > 0 ? findNext : findPrevious)(this.view);
  }
  replace(all: boolean) {
    (all ? replaceAll : replaceNext)(this.view);
  }
  endFind() {
    this.query = null;
    closeSearchPanel(this.view);
  }

  destroy() {
    this.view.destroy();
  }
}
