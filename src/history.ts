// Back up a level, as you left it: up one level, back to the parent folder scrolled and selected as
// it was when you went down. ⌘[, the ← button and the mouse's back button do it, and every other "up"
// (⌘↑ Backspace) restores the parent the same way. Forward (⌘], the mouse's forward button, a left
// swipe) goes back down into the folders Back came up out of.
//
// Each pane remembers, per folder, where the list was scrolled and what was selected when it left
// (`leaving`, called by `Pane.go`, `Pane.up` and the account/bucket switches). Going up asks for the
// parent's spot back (`goingUp`), and the next listing applies it (`visited`).

import { type Pane, paneHooks } from "./pane";

type Spot = { scroll: number; x: number; selected: string[] };
/** `forward`: the folders Back came up out of, newest last (paths as `Pane.go` takes them), so
    Forward (a left swipe, ⌘], the mouse's forward button) goes back down. Any other move clears it. */
type State = { spots: Map<string, Spot>; returning: string | null; forward: string[]; descending: string | null };

/** Folders remembered per pane (oldest forgotten first). */
const MAX = 400;
const states = new WeakMap<Pane, State>();

const trim = (s: string) => s.replace(/[\\/]+$/, "");
const keyOf = (p: Pane, path = p.cwd) => (p.isRemote ? `${p.account}|${p.bucket}|${trim(path)}` : trim(path));

function state(p: Pane): State {
  let s = states.get(p);
  if (!s) states.set(p, (s = { spots: new Map(), returning: null, forward: [], descending: null }));
  return s;
}

/** Right before a pane leaves its folder (`paneHooks.leaving`). */
export function leaving(p: Pane) {
  if (!p.entries.length) return;
  const { spots } = state(p);
  const k = keyOf(p);
  spots.delete(k); // re-insert: the map's order is the forgetting order
  spots.set(k, { scroll: p.list.scrollTop, x: p.list.scrollLeft, selected: [...p.selected] });
  if (spots.size > MAX) spots.delete(spots.keys().next().value!);
}

/** `Pane.up` is about to open `parent` (`paneHooks.goingUp`): restore it once it's listed. */
function goingUp(p: Pane, parent: string) {
  const s = state(p);
  s.returning = keyOf(p, parent);
  s.forward.push(p.cwd);
  if (s.forward.length > 100) s.forward.shift();
}

/** After every listing: finish a step up by restoring the parent's scroll and selection. */
export function visited(p: Pane) {
  const s = state(p);
  const here = keyOf(p);
  const spot = s.returning === here ? s.spots.get(s.returning) : undefined;
  // Arrived by Back or Forward: the forward list stays; anywhere else and it no longer applies.
  if (s.returning !== here && s.descending !== here) s.forward = [];
  s.returning = null;
  s.descending = null;
  if (spot) {
    p.selected = new Set(spot.selected.filter((k) => p.entries.some((e) => e.key === k)));
    p.paint();
    p.list.scrollTop = spot.scroll; // the virtualized list redraws on the scroll event
    p.list.scrollLeft = spot.x; // the gallery's strip scrolls sideways
  }
  render(p);
}

export function back(p: Pane) {
  p.up();
}

/** Back down into the folder Back last came up out of. */
export function forward(p: Pane) {
  const s = state(p);
  const to = s.forward.pop();
  if (to === undefined) return;
  s.descending = keyOf(p, to);
  void p.go(to);
}

export const canBack = (p: Pane) => (p.isRemote ? !!p.cwd : !!p.parent);
export const canForward = (p: Pane) => state(p).forward.length > 0;

function render(p: Pane) {
  p.q<HTMLButtonElement>(".back").disabled = !canBack(p);
}

/** Wires the ← button and the mouse's back button (every pane, local and remote). */
export function bindBack(p: Pane) {
  p.q(".back").onclick = () => back(p);
  p.el.addEventListener("mouseup", (ev) => {
    if (ev.button === 3) (ev.preventDefault(), back(p));
    if (ev.button === 4) (ev.preventDefault(), forward(p));
  });
  render(p);
}

paneHooks.goingUp = goingUp;
