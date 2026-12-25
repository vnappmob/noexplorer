// What a double-click or ↵ on a file does (ADR-085): a kind the viewer shows opens in NoExplorer unless
// Settings → Opening files sends that kind to the default app, and one file type can have an
// app of its own ("Always open .md files with", as in Finder's Get info): `general.open_with`, by
// extension. Nothing here may import the panes: windows with one file use it too (docwin.ts).

import { isArchive } from "./archives";
import { ext, readsAsOffice, viewKind } from "./files";
import { invoke } from "./ipc";
import type { MenuItem } from "./popover";
import { app } from "./state";
import type { OpenInApp, Settings } from "./types";
import { fail, IS_MAC, toast } from "./util";

/** NoExplorer, the system's default app, or an app's path (macOS). */
export const HERE = "here";
export const SYSTEM = "system";
export type App = { name: string; path: string; default: boolean };
type File = { name: string; size: number };

/** Its switch in Settings → Opening files; null: a kind the viewer doesn't show. */
export function groupOf(e: File): keyof OpenInApp | null {
  if (readsAsOffice(e)) return "office";
  // These have an app of their own (an installer, Java, a comic reader) or are run: a double-click stays
  // the system's. A web page is for a browser: here it would be its source. Space shows all of them.
  if (/^(jar|apk|ipa|cb[zr7]|bat|cmd|html?)$/.test(ext(e.name))) return null;
  if (isArchive(e.name)) return "archive";
  const k = viewKind(e.name);
  return k === "image" || k === "video" || k === "audio" || k === "pdf" || k === "text" || k === "book" ? k : null;
}

const own = (name: string): string | undefined => {
  const map = app.settings.general.open_with ?? {};
  return Object.hasOwn(map, ext(name)) ? map[ext(name)] : undefined;
};

/** Without a choice for its type. A kind the viewer doesn't show: remote files get the viewer's card,
 *  which downloads nothing; local ones their default app. */
export function usual(e: File, remote: boolean): string {
  const g = groupOf(e);
  if (!g) return remote ? HERE : SYSTEM;
  return app.settings.general.open_in_app?.[g] === false ? SYSTEM : HERE;
}

export const choiceFor = (e: File, remote: boolean) => own(e.name) ?? usual(e, remote);

/** The app picked for this type, if it's neither NoExplorer nor the default app: ⌘O uses it too. */
export const chosenApp = (name: string) => {
  const c = own(name);
  return c && c !== HERE && c !== SYSTEM ? c : null;
};

/** "/Applications/Sublime Text.app" → "Sublime Text". */
export const appName = (choice: string) =>
  choice === HERE
    ? "NoExplorer"
    : choice === SYSTEM
      ? "Default app"
      : choice
          .split("/")
          .pop()!
          .replace(/\.app$/, "");

/** The apps the system offers for files of this type (macOS; empty elsewhere). */
export function appsFor(name: string): Promise<App[]> {
  const type = ext(name);
  const had = asked.get(type);
  if (had && Date.now() - had.at < 30_000) return had.apps;
  const apps = invoke<App[]>("open_with_apps_for", { ext: type }).catch(() => [] as App[]);
  asked.set(type, { at: Date.now(), apps });
  return apps;
}
/** Kept for a moment: the menu bar asks at every selection. */
const asked = new Map<string, { at: number; apps: Promise<App[]> }>();

/** `choice` null: back to what Settings says for its kind. */
export async function setChoice(type: string, choice: string | null) {
  try {
    // What's saved now, not this window's copy: a window with one file may not have read it yet.
    const { general } = await invoke<Settings>("get_settings");
    const open_with = { ...general.open_with };
    if (choice === null) delete open_with[type];
    else open_with[type] = choice;
    app.settings = await invoke<Settings>("save_general", { general: { ...general, open_with } });
    return true;
  } catch (err) {
    fail(err);
    return false;
  }
}

/** Every answer to "always open this type with", the one in use ticked. */
export function choices(e: File, remote: boolean, apps: App[], done?: () => void): MenuItem[] {
  const type = ext(e.name);
  const now = choiceFor(e, remote);
  const std = apps.find((a) => a.default);
  const pick = (choice: string) => async () => {
    if (!(await setChoice(type, choice === usual(e, remote) ? null : choice))) return;
    toast(`.${type} files open with ${choice === SYSTEM ? (std?.name ?? "their default app") : appName(choice)}`);
    done?.();
  };
  const row = (label: string, choice: string, sub?: string): MenuItem => ({
    label,
    sub,
    checked: now === choice,
    run: pick(choice),
  });
  const items: MenuItem[] = [{ header: `Always open .${type} files with` }];
  if (groupOf(e) || now === HERE) items.push(row("NoExplorer", HERE));
  items.push(row("Default app", SYSTEM, std ? `${std.name}, set in ${IS_MAC ? "macOS" : "the system"}` : undefined));
  const rest = apps.filter((a) => !a.default);
  if (rest.length) items.push({ sep: true }, ...rest.map((a) => row(a.name, a.path)));
  // Its app is gone, or no longer offers itself: still shown, so it can be seen and changed.
  if (now !== HERE && now !== SYSTEM && !rest.some((a) => a.path === now)) items.push(row(appName(now), now));
  return items;
}
