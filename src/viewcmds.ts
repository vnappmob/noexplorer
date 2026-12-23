// What can be done with a file while looking at it (design X9): one list, with one name, icon and key
// for each thing, behind the viewer's ⋯ and its right-click menu, ⌘K, the menu bar and the keyboard, in
// the preview and in windows of their own. The host says which of them it can do (`FileActs.run`);
// what a key means depends on the kind of file: in an Office document keys belong to the document,
// so nothing there touches the file itself.

import { isCsv, isOfficeDoc, kindOf } from "./files";
import { SYS } from "./frame";
import { invoke } from "./ipc";
import { appName, chosenApp } from "./opening";
import type { MenuItem } from "./popover";
import { IS_MAC, keys } from "./util";

export type CmdId =
  | "open"
  | "open-with"
  | "window"
  | "copy"
  | "copy-path"
  | "share"
  | "share-link"
  | "edit"
  | "versions"
  | "save-copy"
  | "print"
  | "rename"
  | "transfer"
  | "extract"
  | "info"
  | "reveal"
  | "trash"
  | "delete-now";

/** Whose keys these are: Office documents (a .csv read as a sheet too), PDFs, and everything else. */
export type Family = "office" | "pdf" | "file";
export const familyOf = (name: string, asDoc: boolean): Family =>
  !asDoc ? "file" : isOfficeDoc(name) || isCsv(name) ? "office" : kindOf(name) === "pdf" ? "pdf" : "file";

export type FileActs = {
  name: string;
  family: Family;
  /** What can be done here and now; a missing one has no row and no key. */
  run: Partial<Record<CmdId, (anchor: HTMLElement) => unknown>>;
  /** Rows of its own: a menu beside it (Open with ▸). */
  sub?: Partial<Record<CmdId, () => Promise<MenuItem[]>>>;
  /** Names only the host knows: "Upload to Home NAS", "Open in Excel", "Delete from MinIO". */
  labels?: Partial<Record<CmdId, string>>;
};

type Def = { id: CmdId; label: string; icon: string; key?: string; office?: string | null; aliases?: string };
/** `office`: its key in an Office document when that differs (null: none). */
export const LIST: (Def | "|")[] = [
  { id: "open", label: "Open in default app", icon: "external", key: "⌘O", aliases: "launch application" },
  { id: "open-with", label: "Open with…", icon: "external" },
  { id: "window", label: "Open in new window", icon: "windowPlus", key: "⇧↵", office: null },
  "|",
  { id: "copy", label: "Copy file", icon: "copy", key: "⌘C", office: null },
  { id: "copy-path", label: "Copy path", icon: "path", key: IS_MAC ? "⌥⌘C" : undefined },
  { id: "share", label: "Share…", icon: "share" },
  { id: "share-link", label: "Share link…", icon: "link" },
  "|",
  { id: "edit", label: "Edit", icon: "pencil", key: "E", office: "F2" },
  { id: "save-copy", label: "Save a copy…", icon: "save", key: "⇧⌘S", aliases: "save as" },
  { id: "print", label: "Print…", icon: "print", key: "⌘P" },
  { id: "rename", label: "Rename", icon: "rename", key: "F2", office: null },
  { id: "versions", label: "Old versions…", icon: "history", aliases: "restore history" },
  "|",
  { id: "extract", label: "Extract here", icon: "archive", aliases: "unzip" },
  { id: "transfer", label: "Copy to the other side", icon: "swap", key: "F5", office: null },
  "|",
  { id: "info", label: "Get info", icon: "info", key: "⌘I", aliases: "details properties" },
  { id: "reveal", label: SYS.reveal, icon: "folder" },
  "|",
  { id: "trash", label: SYS.trash, icon: "trash", key: IS_MAC ? "⌘⌫" : "Del", office: null, aliases: "delete" },
];

export const keyOf = (d: Def, f: Family) => {
  if (f === "office" && d.office !== undefined) return d.id === "edit" ? undefined : (d.office ?? undefined);
  if (f === "pdf" && (d.id === "trash" || d.id === "edit")) return undefined;
  return d.key;
};

/** A command with a menu of its own asks nothing more, so no "…". */
export const nameOf = (d: Def, a: FileActs) => a.labels?.[d.id] ?? (a.sub?.[d.id] ? d.label.replace("…", "") : d.label);

/** ⋯ and the right-click menu. */
export function moreItems(a: FileActs, anchor: () => HTMLElement): MenuItem[] {
  const out: MenuItem[] = [];
  for (const d of LIST) {
    if (d === "|") {
      if (out.length && !("sep" in out.at(-1)!)) out.push({ sep: true });
      continue;
    }
    const run = a.run[d.id];
    if (!run) continue;
    const key = keyOf(d, a.family);
    out.push({
      label: nameOf(d, a),
      badge: key && keys(key),
      icon: d.icon,
      run: () => run(anchor()),
      items: a.sub?.[d.id],
    });
  }
  while (out.length && "sep" in out.at(-1)!) out.pop();
  return out;
}

/** The same list for ⌘K, with the other words people look for. */
export const paletteItems = (a: FileActs, anchor: () => HTMLElement) =>
  LIST.flatMap((d) => {
    const run = d === "|" ? undefined : a.run[d.id];
    if (d === "|" || !run) return [];
    const key = keyOf(d, a.family);
    return [
      {
        label: a.labels?.[d.id] ?? d.label,
        icon: d.icon,
        sub: key && keys(key),
        aliases: d.aliases ?? "",
        run: () => run(anchor()),
      },
    ];
  });

/** What a key press does to the file shown; "none": nothing, and nobody else may take it either. */
export function keyCommand(ev: KeyboardEvent, f: Family, editing = false): CmdId | "none" | null {
  const mod = ev.metaKey || ev.ctrlKey;
  const k = ev.key.toLowerCase();
  const code = ev.code;
  const del = ev.key === "Delete" || ev.key === "Backspace";
  // Not off the Mac: Ctrl+Alt is AltGr on many European keyboards.
  if (IS_MAC && ev.metaKey && ev.altKey && !ev.shiftKey && code === "KeyC") return "copy-path";
  if (mod && !ev.altKey && !ev.shiftKey) {
    if (k === "p") return "print";
    if (k === "o") return editing ? "none" : "open";
    if (k === "i") return editing ? null : "info";
    // These are the file list's: while a file is open they'd act out of sight.
    if (["d", "r", "l"].includes(k) || /^[1-9]$/.test(k)) return editing ? null : "none";
  }
  if (f === "office") return del && !editing ? "none" : null;
  if (ev.key === "F2") return "rename";
  if (ev.key === "F5" && !mod) return "transfer";
  if (ev.key === "Enter" && ev.shiftKey && !mod) return "window";
  if (del) {
    if (f === "pdf") return "none";
    if (IS_MAC ? mod && ev.altKey : ev.shiftKey) return "delete-now";
    return "trash";
  }
  if (k === "e" && !mod && !ev.altKey && f === "file") return "edit";
  return null;
}

/** "Open in Excel": on macOS the app that would open it, by name. Asked once per kind of file. */
const apps = new Map<string, Promise<string>>();
export function openLabel(path: string | undefined, name: string): Promise<string> {
  const fallback = "Open in default app";
  const own = chosenApp(name);
  if (own) return Promise.resolve(`Open in ${appName(own).replace(/^Microsoft /, "")}`);
  if (!IS_MAC || !path) return Promise.resolve(fallback);
  const ext = name.split(".").pop()!.toLowerCase();
  let got = apps.get(ext);
  if (!got) {
    got = invoke<{ name: string; default: boolean }[]>("open_with_apps", { path }).then(
      (l) => {
        const app = l
          .find((a) => a.default)
          ?.name.replace(/\.app$/, "")
          .replace(/^Microsoft /, "");
        return app ? `Open in ${app}` : fallback;
      },
      () => fallback,
    );
    apps.set(ext, got);
  }
  return got;
}
