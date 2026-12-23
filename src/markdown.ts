// A small Markdown reader (design X5): enough for README files, built as DOM nodes so nothing in the
// file is ever run or fetched. HTML in it shows as the text it is, a picture as its name, and a link
// asks before it leaves for the browser (textview.ts).

import { icon } from "./icons";

const el = <K extends keyof HTMLElementTagNameMap>(t: K, ...kids: (Node | string)[]) => {
  const e = document.createElement(t);
  e.append(...kids);
  return e;
};

const ESCAPABLE = /^[\\`*_{}[\]()#+\-.!|~>]/;

/** `text`'s emphasis, code, links and pictures. */
export function inline(text: string, depth = 0): Node[] {
  // Looking for closing marks is quadratic: a huge paragraph stays plain text.
  if (text.length > 20_000) return [document.createTextNode(text)];
  const out: Node[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push(document.createTextNode(plain));
    plain = "";
  };
  const push = (n: Node, len: number) => {
    flush();
    out.push(n);
    i += len;
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const c = rest[0];
    let m: RegExpMatchArray | null;
    if (c === "\\" && ESCAPABLE.test(rest.slice(1))) {
      plain += rest[1];
      i += 2;
    } else if (c === "\n") {
      if (/ {2}$|\\$/.test(plain)) {
        plain = plain.replace(/ +$|\\$/, "");
        push(document.createElement("br"), 1);
      } else ((plain += " "), i++);
    } else if (c === "`" && (m = rest.match(/^(`+)([\s\S]*?[^`])\1(?!`)/))) push(el("code", m[2].trim()), m[0].length);
    else if (c === "!" && (m = rest.match(/^!\[([^\]]*)\]\(([^)\s]*)[^)]*\)/))) {
      const pic = el("span");
      pic.className = "md-pic";
      pic.innerHTML = icon("image");
      pic.append(m[1] || m[2].split("/").pop() || "picture");
      push(pic, m[0].length);
    } else if (
      c === "[" &&
      depth < 4 &&
      (m = rest.match(/^\[((?:[^[\]]|\[[^\]]*\](?:\([^)]*\))?)+)\]\(\s*<?([^)\s>]*)>?[^)]*\)/))
    ) {
      push(link(m[2], inline(m[1], depth + 1)), m[0].length);
    } else if (c === "<" && (m = rest.match(/^<(https?:\/\/[^>\s]+|[^@>\s]+@[^>\s]+)>/)))
      push(link(m[1].includes("://") ? m[1] : `mailto:${m[1]}`, [document.createTextNode(m[1])]), m[0].length);
    else if (c === "h" && !/\w$/.test(plain) && (m = rest.match(/^https?:\/\/[^\s<>)"']*[^\s<>)"'.,;:!?]/)))
      push(link(m[0], [document.createTextNode(m[0])]), m[0].length);
    else if (depth < 6 && (m = rest.match(/^(\*\*|__)(?=\S)([\s\S]*?\S)\1/)) && !(c === "_" && /\w$/.test(plain)))
      push(el("strong", ...inline(m[2], depth + 1)), m[0].length);
    else if (depth < 6 && (m = rest.match(/^~~(?=\S)([\s\S]*?\S)~~/)))
      push(el("del", ...inline(m[1], depth + 1)), m[0].length);
    else if (
      depth < 6 &&
      (m = rest.match(/^([*_])(?=\S)((?:[^*_]|\*\*[^*]+\*\*|__[^_]+__)*?\S)\1(?![\w*_])/)) &&
      !(c === "_" && /\w$/.test(plain))
    )
      push(el("em", ...inline(m[2], depth + 1)), m[0].length);
    else ((plain += c), i++);
  }
  flush();
  return out;
}

/** A link never has an href: following one is textview.ts's click, which asks first. */
function link(to: string, kids: Node[]) {
  if (!/^(https?:|mailto:)/i.test(to)) return el("span", ...kids);
  const a = el("a", ...kids);
  a.dataset.to = to;
  a.title = to;
  a.tabIndex = 0;
  a.setAttribute("role", "link");
  return a;
}

const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^(\s{0,3})(`{3,}|~{3,})\s*(\S*)/;
const cells = (l: string) =>
  l
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

/** `first`: the page itself; its blocks say which line they come from (`data-line`, from 1). */
function blocks(lines: string[], into: HTMLElement, depth: number, first = 0) {
  let i = 0;
  let [from, said] = [0, 0];
  const say = () => {
    if (first)
      for (; said < into.children.length; said++) (into.children[said] as HTMLElement).dataset.line = `${from + first}`;
    from = i;
  };
  for (; i < lines.length; say()) {
    from = i;
    const l = lines[i];
    let m: RegExpMatchArray | null;
    if (!l.trim()) i++;
    else if ((m = l.match(FENCE))) {
      const [indent, mark] = [m[1].length, m[2]];
      const body: string[] = [];
      for (i++; i < lines.length; i++) {
        const t = lines[i].trim();
        if (t.startsWith(mark) && !t.replaceAll(mark[0], "")) break;
        body.push(lines[i].slice(Math.min(indent, lines[i].search(/\S|$/))));
      }
      i++;
      into.append(el("pre", el("code", body.join("\n"))));
    } else if ((m = l.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      into.append(el(`h${m[1].length}` as "h1", ...inline(m[2])));
      i++;
    } else if (RULE.test(l)) {
      into.append(el("hr"));
      i++;
    } else if (/^\s{0,3}>/.test(l) && depth < 12) {
      const body: string[] = [];
      for (; i < lines.length && lines[i].trim() && (/^\s{0,3}>/.test(lines[i]) || body.length); i++)
        body.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
      const q = el("blockquote");
      blocks(body, q, depth + 1);
      into.append(q);
    } else if ((m = l.match(LIST)) && depth < 12) {
      const base = m[1].length;
      const ordered = /\d/.test(m[2]);
      const list = el(ordered ? "ol" : "ul");
      if (ordered && parseInt(m[2]) !== 1) (list as HTMLOListElement).start = parseInt(m[2]);
      while (i < lines.length && (m = lines[i].match(LIST)) && m[1].length <= base + 1 && /\d/.test(m[2]) === ordered) {
        const pad = m[0].length;
        const body = [lines[i].slice(pad)];
        for (i++; i < lines.length; i++) {
          const n = lines[i];
          if (!n.trim()) {
            if (/^\s{2,}\S/.test(lines[i + 1] ?? "")) body.push("");
            else break;
          } else if (n.search(/\S/) > base + 1) body.push(n.slice(Math.min(pad, n.search(/\S/))));
          else if (LIST.test(n) || !body.at(-1)?.trim() || RULE.test(n) || /^\s{0,3}(#|>|```)/.test(n)) break;
          else body.push(n);
        }
        while (i < lines.length && !lines[i].trim() && LIST.test(lines[i + 1] ?? "")) i++;
        const li = el("li");
        const task = body[0].match(/^\[([ xX])\]\s+/);
        if (task) {
          body[0] = body[0].slice(task[0].length);
          const box = el("input");
          box.type = "checkbox";
          box.disabled = true;
          box.checked = task[1] !== " ";
          li.className = "task";
          li.append(box, " ");
        }
        // A tight item is a line of text, not a paragraph.
        const end = body.findIndex((b, k) => k > 0 && (!b.trim() || LIST.test(b) || FENCE.test(b)));
        const first = end < 0 ? body : body.slice(0, end);
        li.append(...inline(first.join("\n")));
        if (end >= 0) blocks(body.slice(end), li, depth + 1);
        list.append(li);
      }
      into.append(list);
    } else if (
      l.includes("|") &&
      /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "") &&
      lines[i + 1].includes("-")
    ) {
      const align = cells(lines[i + 1]).map((c) => (/^:.*:$/.test(c) ? "center" : c.endsWith(":") ? "right" : ""));
      const row = (t: string, tag: "th" | "td") => {
        const tr = el("tr");
        cells(t).forEach((c, k) => {
          const d = el(tag, ...inline(c));
          if (align[k]) d.style.textAlign = align[k];
          tr.append(d);
        });
        return tr;
      };
      const body = el("tbody");
      const table = el("table", el("thead", row(l, "th")), body);
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) body.append(row(lines[i], "td"));
      into.append(table);
    } else if (/^( {4}|\t)/.test(l)) {
      const body: string[] = [];
      for (; i < lines.length && (/^( {4}|\t)/.test(lines[i]) || !lines[i].trim()); i++)
        body.push(lines[i].replace(/^( {4}|\t)/, ""));
      into.append(el("pre", el("code", body.join("\n").trimEnd())));
    } else {
      const body = [l];
      for (i++; i < lines.length; i++) {
        const n = lines[i];
        if (!n.trim() || /^\s{0,3}(#{1,6}\s|>)/.test(n) || FENCE.test(n) || LIST.test(n)) break;
        const under = n.match(/^\s{0,3}(=+|-+)\s*$/);
        if (under) {
          into.append(el(under[1][0] === "=" ? "h1" : "h2", ...inline(body.join("\n"))));
          body.length = 0;
          i++;
          break;
        }
        if (RULE.test(n)) break;
        body.push(n);
      }
      if (body.length) into.append(el("p", ...inline(body.map((b) => b.trimStart()).join("\n"))));
    }
  }
}

export function markdown(text: string) {
  const root = el("article");
  root.className = "vf-md";
  // A front matter block (--- … ---) is about the file, not part of it.
  const all = text.replace(/\r\n?/g, "\n");
  const src = all.replace(/^\uFEFF?---\n[\s\S]*?\n---[^\S\n]*(\n|$)/, "");
  const over = all.slice(0, all.length - src.length).split("\n").length;
  blocks(src.split("\n"), root, 0, over);
  return root;
}
