// The line endings of a text file being edited (design X12), no DOM: the editor knows only "\n", the file
// gets back the endings it had. A file with a mix keeps each one on the lines nobody touched.

export type Ends = {
  /** "LF", "CRLF", "CR", or "Mixed line endings"; what the bar says. */
  name: string;
  /** What a new line gets. */
  main: string;
  /** Every line's own ending, only when they're mixed; with the text they belong to. */
  each: { ends: string[]; lines: string[] } | null;
};

const NAME: Record<string, string> = { "\n": "LF", "\r\n": "CRLF", "\r": "CR" };

/** The text as the editor takes it, and how to put its endings back. `win`: a file with no line yet. */
export function takeEnds(raw: string, win = false): { text: string; ends: Ends } {
  const found = raw.match(/\r\n?|\n/g) ?? [];
  const n: Record<string, number> = { "\n": 0, "\r\n": 0, "\r": 0 };
  for (const e of found) n[e]++;
  const main = found.length ? Object.keys(n).reduce((a, b) => (n[b] > n[a] ? b : a)) : win ? "\r\n" : "\n";
  const text = raw.replace(/\r\n?/g, "\n");
  const mixed = Object.values(n).filter(Boolean).length > 1;
  return {
    text,
    ends: {
      name: mixed ? "Mixed line endings" : NAME[main],
      main,
      each: mixed ? { ends: [...found], lines: text.split("\n") } : null,
    },
  };
}

/** `text` with its endings back. */
export function putEnds(text: string, { main, each }: Ends) {
  if (!each) return main === "\n" ? text : text.replaceAll("\n", main);
  // The same lines from the start and from the end are the ones nobody touched.
  const now = text.split("\n");
  const was = each.lines;
  const most = Math.min(now.length, was.length);
  let head = 0;
  while (head < most && now[head] === was[head]) head++;
  let tail = 0;
  while (tail < most - head && now[now.length - 1 - tail] === was[was.length - 1 - tail]) tail++;
  const move = was.length - now.length;
  let out = "";
  now.forEach((l, i) => {
    out += l;
    if (i === now.length - 1) return;
    out += (i < head ? each.ends[i] : i >= now.length - tail ? each.ends[i + move] : undefined) ?? main;
  });
  return out;
}
