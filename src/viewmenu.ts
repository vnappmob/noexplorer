// The menu bar while a file is open (design X9): File, Edit, View and Go about that file, not about the
// list behind it. The main window (menubar.ts) and windows of their own (docwin.ts) show the same.
// An item gets a native accelerator only when the page would do the same with that key: on macOS the
// menu sees keys first.

import { toggleBars, toggleFull } from "./frame";
import type { OfficeChrome, OfficeCommand } from "./officeui";
import { IS_MAC } from "./util";
import type { MenuItem } from "./popover";
import { LIST, keyOf, nameOf, type FileActs } from "./viewcmds";
import type { Viewer } from "./viewer";

export type Cmd = {
  id: string;
  label: string;
  /** The Mac way ("⇧⌘N"); shown as Ctrl+Shift+N elsewhere. */
  key?: string;
  /** The native menu's accelerator. Left out for keys a text field needs (arrows, ⌘⌫, F2, ↵). */
  accel?: string;
  run: () => unknown;
  enabled?: boolean;
  checked?: boolean;
  /** A menu of its own beside it. */
  sub?: () => MenuItem[] | Promise<MenuItem[]>;
};
export type System = { system: string; label?: string };
export type Entry = Cmd | System | "-";
export type Menu = { title: string; items: Entry[] };

export type MenuHost = {
  viewer: Viewer;
  chrome: () => OfficeChrome | null;
  acts: () => FileActs | null;
  step?: (d: number) => void;
  undo?: () => void;
  palette?: () => void;
};

/** Typing somewhere: a field, or a cell being typed in (its field waits on the cell the rest of the time). */
const inField = () =>
  !!document.activeElement?.matches("input, textarea, [contenteditable]") &&
  !document.activeElement.closest(".ox-ced.idle");
const words = () => !getSelection()?.isCollapsed;

/** ⌘C on what's shown: selected words or cells; nothing selected copies the file, except in a document. */
export function copyShown(h: MenuHost) {
  const c = h.chrome();
  // An HTML page's frame keeps its selection to itself (htmlpage.ts).
  if (!c && h.viewer.content.text?.copyWords()) return;
  if (inField() || (!c && words())) return void document.execCommand("copy");
  if (c) c.view.copy();
  else void h.acts()?.run.copy?.(document.body);
}

export function viewerMenus(h: MenuHost): Menu[] {
  const c = h.chrome();
  const a = h.acts();
  const t = h.viewer.content.text;
  const text = !c && !!t?.isEditing;
  const editing = !!c?.isEditing || text;
  const kind = c?.doc.pdf ? "pdf" : c?.doc.kind;
  /** What Find and Select all are about when it isn't a document. */
  const doc = t ?? h.viewer.content.book;
  const zoomable = !!c || !!doc || !!h.viewer.content.image;
  const cmd = (x: OfficeCommand) => () => c?.command(x);
  const both = (x: OfficeCommand, y: string) => () => (c ? c.command(x) : doc?.run(y));
  const ACCEL: Partial<Record<string, string>> = {
    open: "CmdOrCtrl+O",
    print: "CmdOrCtrl+P",
    info: editing ? undefined : "CmdOrCtrl+I",
    "copy-path": "Alt+CmdOrCtrl+C",
    "save-copy": "Shift+CmdOrCtrl+S",
  };
  const file: Entry[] = [];
  if (editing) file.push({ id: "save", label: "Save", key: "⌘S", accel: "CmdOrCtrl+S", run: both("save", "save") });
  if (a)
    for (const d of LIST) {
      if (d === "|") {
        if (file.length && file.at(-1) !== "-") file.push("-");
        continue;
      }
      const run = a.run[d.id];
      if (run)
        file.push({
          id: `v-${d.id}`,
          label: nameOf(d, a),
          sub: a.sub?.[d.id],
          key: keyOf(d, a.family),
          accel: ACCEL[d.id],
          run: () => run(document.querySelector<HTMLElement>('.vf-always [data-a="more"]') ?? document.body),
        });
    }
  if (file.at(-1) !== "-") file.push("-");
  file.push({ system: "close_window", label: "Close" });
  const undo = (redo: boolean) => () =>
    t?.undo(redo)
      ? undefined
      : inField()
        ? document.execCommand(redo ? "redo" : "undo")
        : c && editing
          ? c.command(redo ? "redo" : "undo")
          : !c && !redo && h.undo?.();
  const edit: Entry[] = [
    {
      id: "undo",
      label: "Undo",
      key: "⌘Z",
      accel: "CmdOrCtrl+Z",
      run: undo(false),
      enabled: editing || (!c && !!h.undo) || inField(),
    },
    {
      id: "redo",
      label: "Redo",
      key: "⇧⌘Z",
      accel: "Shift+CmdOrCtrl+Z",
      run: undo(true),
      enabled: editing || inField(),
    },
    "-",
    ...(IS_MAC
      ? ([
          { system: "cut", label: "Cut" },
          { system: "copy", label: "Copy" },
          { system: "paste", label: "Paste" },
        ] as Entry[])
      : ([{ id: "copy", label: "Copy", key: "⌘C", run: () => copyShown(h) }] as Entry[])),
    {
      id: "select-all",
      label: "Select all",
      key: "⌘A",
      accel: "CmdOrCtrl+A",
      run: () =>
        inField() && !(text && !document.activeElement!.matches("input"))
          ? document.execCommand("selectAll")
          : c
            ? c.view.selectAll()
            : void doc?.run("select-all"),
      enabled: !!c || !!doc || inField(),
    },
    "-",
    {
      id: "find",
      label: text ? "Find and replace…" : "Find…",
      key: "⌘F",
      accel: "CmdOrCtrl+F",
      run: both("find", "find"),
      enabled: !!c || !!doc,
    },
    {
      id: "find-next",
      label: "Find next",
      key: IS_MAC ? "⌘G" : "F3",
      accel: IS_MAC ? "CmdOrCtrl+G" : undefined,
      run: both("find-next", "find-next"),
      enabled: !!c || !!doc,
    },
    {
      id: "find-prev",
      label: "Find previous",
      key: IS_MAC ? "⇧⌘G" : "⇧F3",
      accel: IS_MAC ? "Shift+CmdOrCtrl+G" : undefined,
      run: both("find-prev", "find-prev"),
      enabled: !!c || !!doc,
    },
  ];
  const zoom = (d: 1 | -1 | 0, x: OfficeCommand) => () => (c ? c.command(x) : h.viewer.zoomStep(d));
  const view: Entry[] = [
    // While a sheet is edited ⌘− and ⇧⌘+ are its rows' and columns'.
    {
      id: "zoom-in",
      label: "Zoom in",
      key: "⌘+",
      accel: editing && !text ? undefined : "CmdOrCtrl+=",
      run: zoom(1, "zoom-in"),
      enabled: zoomable,
    },
    {
      id: "zoom-out",
      label: "Zoom out",
      key: "⌘−",
      accel: editing && !text ? undefined : "CmdOrCtrl+-",
      run: zoom(-1, "zoom-out"),
      enabled: zoomable,
    },
    {
      id: "zoom-100",
      label: "Actual size",
      key: "⌘0",
      accel: editing && !text ? undefined : "CmdOrCtrl+0",
      run: zoom(0, "zoom-100"),
      enabled: zoomable,
    },
    "-",
  ];
  if (kind === "slides")
    view.push(
      {
        id: "show",
        label: "Slide show from the start",
        key: IS_MAC ? "⇧⌘↵" : "F5",
        accel: IS_MAC && !editing ? "Shift+CmdOrCtrl+Enter" : undefined,
        run: cmd("show"),
      },
      {
        id: "show-here",
        label: "Slide show from this slide",
        key: IS_MAC ? "⌘↵" : "⇧F5",
        accel: IS_MAC && !editing ? "CmdOrCtrl+Enter" : undefined,
        run: cmd("show-here"),
      },
      "-",
    );
  if (kind === "sheet")
    view.push(
      {
        id: "filter",
        label: "Filter",
        key: IS_MAC ? "⇧⌘L" : "Ctrl+Shift+L",
        accel: "Shift+CmdOrCtrl+L",
        run: cmd("filter"),
      },
      { id: "freeze-at", label: "Freeze at the selected cell", run: cmd("freeze-at") },
      { id: "freeze-row", label: "Freeze top row", run: cmd("freeze-row") },
      { id: "freeze-col", label: "Freeze first column", run: cmd("freeze-col") },
      { id: "unfreeze", label: "Unfreeze", run: cmd("unfreeze") },
      "-",
    );
  view.push(
    { id: "bars", label: "Show or hide the bars", key: c && kind !== "pdf" ? undefined : "F", run: toggleBars },
    IS_MAC ? { system: "fullscreen" } : { id: "fullscreen", label: "Full screen", key: "F11", run: toggleFull },
  );
  const go: Entry[] = [];
  if (h.step)
    go.push(
      { id: "next-file", label: "Next file", key: "⌥→", run: () => h.step!(1), enabled: !editing },
      { id: "prev-file", label: "Previous file", key: "⌥←", run: () => h.step!(-1), enabled: !editing },
      "-",
    );
  if (c)
    go.push({
      id: "goto",
      label: kind === "sheet" ? "Go to cell…" : kind === "slides" ? "Go to slide…" : "Go to page…",
      key: IS_MAC ? "⌃G" : "Ctrl+G",
      run: cmd("goto"),
    });
  if (kind === "sheet")
    go.push(
      {
        id: "next-sheet",
        label: "Next sheet",
        key: IS_MAC ? "⌥→" : "Ctrl+PgDn",
        accel: IS_MAC ? "Alt+CmdOrCtrl+Right" : undefined,
        run: cmd("next-sheet"),
      },
      {
        id: "prev-sheet",
        label: "Previous sheet",
        key: IS_MAC ? "⌥←" : "Ctrl+PgUp",
        accel: IS_MAC ? "Alt+CmdOrCtrl+Left" : undefined,
        run: cmd("prev-sheet"),
      },
    );
  if (h.palette)
    go.push("-", {
      id: "palette",
      label: "Search and commands…",
      key: "⌘K",
      accel: "CmdOrCtrl+K",
      run: h.palette,
    });
  return [
    { title: "File", items: file },
    { title: "Edit", items: edit },
    { title: "View", items: view },
    ...(go.length ? [{ title: "Go", items: go }] : []),
  ];
}

type Native = Record<string, unknown>;

/** A row of a menu inside a menu, by place and name: "v-open-with/2:TextEdit". */
const subId = (id: string, m: MenuItem, i: number) => `${id}/${i}:${"label" in m ? m.label.replaceAll("/", ":") : ""}`;

async function nativeSub(id: string, list: MenuItem[]): Promise<Native[]> {
  return Promise.all(
    list.map(async (m, i): Promise<Native> => {
      if (!("run" in m)) return { sep: true };
      const me = subId(id, m, i);
      return {
        id: me,
        label: m.label,
        enabled: !m.disabled,
        checked: m.checked ? true : null,
        items: m.items ? await nativeSub(me, await m.items()) : null,
      };
    }),
  );
}

/** Menus as appmenu.rs takes them. */
export const nativeMenus = (list: Menu[]) =>
  Promise.all(
    list.map(async (m) => ({
      title: m.title,
      items: await Promise.all(
        m.items.map(async (e): Promise<Native> =>
          e === "-"
            ? { sep: true }
            : "system" in e
              ? { system: e.system, label: e.label ?? "" }
              : {
                  id: e.id,
                  label: e.label,
                  accel: e.accel ?? null,
                  enabled: e.enabled !== false,
                  checked: e.checked ?? null,
                  items: e.sub ? await nativeSub(e.id, await e.sub()) : null,
                },
        ),
      ),
    })),
  );

/** A click in the native menu. It's looked up in the menus as they are now, so it acts on the file shown
 *  or selected now; a row that isn't there any more does nothing. */
export async function runNative(list: Menu[], id: string) {
  const [top, ...path] = id.split("/");
  const e = list.flatMap((m) => m.items).find((e): e is Cmd => typeof e === "object" && "id" in e && e.id === top);
  if (!e || e.enabled === false) return;
  if (!path.length) return void e.run();
  let rows = await e.sub?.();
  let at = top;
  for (const [n, step] of path.entries()) {
    const i = Number(step.split(":")[0]);
    const m = rows?.[i];
    if (!m || !("run" in m) || subId(at, m, i) !== `${at}/${step}` || m.disabled) return;
    if (n === path.length - 1) return void m.run();
    rows = await m.items?.();
    at = `${at}/${step}`;
  }
}
