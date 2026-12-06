// Account colors (v2, W2): six identity colors, picked so none reads as the accent (blue) or a
// state (green / amber / red). They show only on the remote tab's icon and as dots in account
// menus: never on text, buttons, selection or status badges. A color is a name saved in
// `Profile.color`; an account without one gets the least-used color, in list order.

import { guessProvider, LOOK } from "./providers";
import { app } from "./state";
import type { Profile } from "./types";

export const ACCOUNT_COLORS = [
  { key: "violet", name: "Violet", l: "#7c5cd6", d: "#a48cf0" },
  { key: "cyan", name: "Cyan", l: "#0e9bb5", d: "#4cc3d9" },
  { key: "pink", name: "Pink", l: "#cf4f93", d: "#ec86bd" },
  { key: "teal", name: "Teal", l: "#14907a", d: "#4cc2a9" },
  { key: "olive", name: "Olive", l: "#7f8a1c", d: "#b5c04a" },
  { key: "slate", name: "Slate", l: "#5f6b7d", d: "#9aa6b8" },
] as const;

export type ColorKey = (typeof ACCOUNT_COLORS)[number]["key"];

/** The color key of account `p`: its own, else assigned so accounts in a row differ. */
export function accountColor(p: Pick<Profile, "id" | "color" | "kind">): ColorKey {
  const own = ACCOUNT_COLORS.find((c) => c.key === p.color);
  if (own) return own.key;
  if (p.kind === "iphone") return "slate";
  // Saved colors first, then each account without one takes the least-used color in list order.
  const used = new Map<string, number>(ACCOUNT_COLORS.map((c) => [c.key, 0]));
  for (const q of app.settings.profiles) if (used.has(q.color ?? "")) used.set(q.color!, used.get(q.color!)! + 1);
  for (const q of app.settings.profiles) {
    if (used.has(q.color ?? "")) continue;
    const pick = ACCOUNT_COLORS.reduce((a, c) => (used.get(c.key)! < used.get(a.key)! ? c : a), ACCOUNT_COLORS[0]);
    if (q.id === p.id) return pick.key;
    used.set(pick.key, used.get(pick.key)! + 1);
  }
  // A new account (not in the list yet): the least-used color now.
  return ACCOUNT_COLORS.reduce((a, c) => (used.get(c.key)! < used.get(a.key)! ? c : a), ACCOUNT_COLORS[0]).key;
}

/** CSS variables for an element tinted with the account's color (`--acc-l` / `--acc-d`, styles.css). */
export function accountColorVars(p: Pick<Profile, "id" | "color" | "kind">) {
  const c = ACCOUNT_COLORS.find((x) => x.key === accountColor(p))!;
  return `--acc-l:${c.l};--acc-d:${c.d}`;
}

/** The provider's short name, for the tab's second line: "MinIO & self-hosted", "Nextcloud / ownCloud". */
export const kindName = (p: Profile) => LOOK[guessProvider(p)].name;

/** The tab's icon for an account. */
export const providerIcon = (p: Profile) => (p.kind === "iphone" ? "phone" : "cloud");

/** The account form's color choice: one radio per color. */
export const swatchesHtml = () =>
  ACCOUNT_COLORS.map(
    (c) =>
      `<label class="sw" title="${c.name}" style="--acc-l:${c.l};--acc-d:${c.d}"><input type="radio" name="color" value="${c.key}" aria-label="${c.name}" /></label>`,
  ).join("");
