// A leaf of paper turning over a book's pages (bookview's Pages layout, design X13), as e-readers draw it:
// the bottom corner comes up first, a slanted fold runs across the page to the spine, and the back of the
// paper shows. It turns by itself after a key or a click, and under the fingers on a trackpad: the corner
// goes where they pull it, and letting go sends it over or back.
//
// The fold is flat geometry: the corner is somewhere between where it lay and where it will lie, the fold
// is halfway between the two, and what's past the fold is the page mirrored in it. Shadows along the fold
// make it look bent. All of it is clips and transforms, nothing is laid out again on the way.
//
// The real page under it already shows where the turn leads. Everything else on the screen meanwhile
// (the page that stays, both sides of the leaf) is a copy of the chapter, clipped to its part: copying is
// what lets one chapter show three of its pages at once. Copies are made ahead while the reader reads,
// so a turn only moves them.

export type Spot = { chapter: number; step: number };
type Copy = { el: HTMLElement; chapter: number; busy: boolean };

/** A turn by itself, and the least of it after the fingers let go. */
const TURN_MS = 640;
const LEAST_MS = 180;
/** Most copies at once: the page that stays and the leaf's two sides. */
const COPIES = 3;

/** How high the corner rises on its way, as a share of the page's width: what slants the fold. */
const LIFT = 0.3;
/** Room around the leaf for the shadow it throws. */
const EDGE = 48;

export const FLIP_CSS = `.flip{position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:2;contain:strict}.flip.off{visibility:hidden}
.flip>*{position:absolute;top:0;bottom:0}.still,.front,.under{overflow:hidden}.still,.front,.paper{background:var(--bg)}.front,.back{will-change:clip-path}.back{transform-origin:0 0;will-change:transform,clip-path}
.paper{position:absolute;inset:0;overflow:hidden}.rim{position:absolute;inset:0;box-shadow:0 0 34px rgb(0 0 0/.42)}.through .sheet{opacity:.09}
.sheet{position:absolute;top:0}.fold{position:absolute;left:0;height:400vh;top:-200vh;transform-origin:0 50%;will-change:transform}
.fold.cast{background:linear-gradient(to right,rgb(0 0 0/.42),rgb(0 0 0/.14) 34%,transparent)}
.fold.near{background:linear-gradient(to right,rgb(0 0 0/.12),transparent)}
.fold.bend{background:linear-gradient(to right,rgb(0 0 0/.3),rgb(0 0 0/.05) 14%,rgb(255 255 255/.24) 27%,rgb(255 255 255/.06) 42%,rgb(0 0 0/.12) 68%,transparent)}
.dark .paper{background:color-mix(in srgb,var(--bg) 94%,#fff)}.dark .rim{box-shadow:0 0 0 1px rgb(255 255 255/.16),0 0 38px rgb(0 0 0/.8)}
.dark .fold.bend{background:linear-gradient(to right,rgb(0 0 0/.45),rgb(0 0 0/.1) 14%,rgb(255 255 255/.09) 30%,rgb(255 255 255/.03) 50%,transparent)}
.spine{top:44px;bottom:40px;width:1px;background:color-mix(in srgb,currentColor 14%,transparent)}
.spare{visibility:hidden;left:0;width:100%}.spare .sheet{left:0}`;

type Point = [x: number, y: number];
/** The part of a shape on one side of the line through `m` (`n`: the side kept). */
export function cut(shape: Point[], m: Point, n: Point): Point[] {
  const side = (p: Point) => (p[0] - m[0]) * n[0] + (p[1] - m[1]) * n[1];
  return shape.flatMap((p, i) => {
    const q = shape[(i + 1) % shape.length];
    const [a, b] = [side(p), side(q)];
    const out: Point[] = a >= 0 ? [p] : [];
    if (a >= 0 !== b >= 0) out.push([p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)]);
    return out;
  });
}
const clip = (el: HTMLElement, shape: Point[], left: number) => {
  el.style.clipPath = shape.length
    ? `polygon(${shape.map(([x, y]) => `${(x - left).toFixed(2)}px ${y.toFixed(2)}px`).join()})`
    : "inset(50%)";
};

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export class Leaf {
  private root: HTMLElement;
  private spare: HTMLElement;
  private copies: Copy[] = [];
  private frame = 0;
  /** The turn going on: how far (0–1), and what's drawn for it. */
  private now: { t: number; over: boolean; draw(t: number): void; end(over: boolean): void } | null = null;

  constructor(
    private doc: Document,
    private o: {
      rtl: boolean;
      /** A copy of a chapter laid out, and that copy put at one of its screens. */
      copy(chapter: number): HTMLElement | null;
      put(copy: HTMLElement, step: number): void;
    },
  ) {
    this.root = doc.createElement("div");
    this.root.className = "flip off";
    this.root.setAttribute("aria-hidden", "true");
    this.spare = this.make("spare");
    this.root.append(this.spare);
    doc.body.append(this.root);
  }
  private make(cls: string) {
    const el = this.doc.createElement("div");
    el.className = cls;
    return el;
  }

  /** The copies' text is as big as the page's: another size here made the words jump as a turn began. */
  set fontSize(to: string) {
    this.root.style.fontSize = to;
  }
  private over(on: boolean) {
    this.doc.defaultView?.frameElement?.toggleAttribute("data-turning", on);
  }
  get turning() {
    return !!this.now;
  }

  /** One more copy of `chapter` for the next turn; false when there are enough. */
  prepare(chapter: number) {
    if (this.now) return false;
    this.trim(chapter);
    return this.copies.length < COPIES && !!this.add(chapter);
  }
  /** The chapters copied, to color what Find found in them too. */
  get all() {
    return this.copies.map((c) => ({ chapter: c.chapter, el: c.el.firstElementChild as HTMLElement }));
  }
  private trim(chapter: number) {
    this.copies = this.copies.filter((c) => c.busy || c.chapter === chapter || (c.el.remove(), false));
  }
  private add(chapter: number) {
    const el = this.o.copy(chapter);
    if (!el) return null;
    const sheet = this.make("sheet");
    sheet.append(el);
    this.spare.append(sheet);
    const c = { el: sheet, chapter, busy: false };
    this.copies.push(c);
    this.size(c);
    return c;
  }
  private size(c: Copy) {
    c.el.style.cssText = `width:${this.root.clientWidth}px;height:${this.root.clientHeight}px`;
  }
  private take(at: Spot) {
    const c = this.copies.find((x) => !x.busy && x.chapter === at.chapter) ?? this.add(at.chapter);
    if (!c) return null;
    c.busy = true;
    this.o.put(c.el.firstElementChild as HTMLElement, at.step);
    return c;
  }
  /** The copies look like the chapter did: after a change of size, font or color they're made again. */
  forget() {
    this.finish();
    for (const c of this.copies) c.el.remove();
    this.copies = [];
  }

  /** `from` is on the screen, `to` is the real page under the leaf from now on. False: it can't be drawn. */
  begin(from: Spot, to: Spot, d: 1 | -1, two: boolean, done: (over: boolean) => void) {
    this.finish();
    const W = this.root.clientWidth;
    const H = this.root.clientHeight;
    // One page: the leaf going away uncovers the next one; the one before comes back over this one, the same
    // turn played backwards.
    const out = two || d > 0;
    /** The leaf lies to the right of the spine: the next page of a book read from left to right. */
    const right = two ? d > 0 !== this.o.rtl : !this.o.rtl;
    const spine = two ? W / 2 : right ? 0 : W;
    const w = two ? W / 2 : W;
    const s = right ? 1 : -1;
    /** Left edges of the leaf as it lies, and of the side it turns to. */
    const x0 = right ? spine : spine - w;
    const x1 = right ? spine - w : spine;
    const used: Copy[] = [];
    const show = (at: Spot, x: number, width: number, cls: string) => {
      const c = this.take(at);
      if (!c) return null;
      used.push(c);
      const el = this.make(cls);
      el.style.cssText = `left:${x}px;width:${width}px`;
      c.el.style.left = `${-x}px`;
      el.append(c.el);
      return el;
    };
    const still = two ? show(from, x1, w, "still") : out ? undefined : show(from, 0, W, "still");
    const front = show(out ? from : to, x0, w, "front");
    // Two pages: the next one is printed on the back. One: blank paper, its own words showing through.
    const paper = two ? show(to, x1, w, "paper") : show(out ? from : to, x0, w, "paper through");
    if (still === null || !front || !paper) {
      for (const c of used) this.free(c);
      return false;
    }
    const fold = (cls: string, width: number) => {
      const el = this.make(`fold ${cls}`);
      el.style.width = `${width}px`;
      return el;
    };
    const wide = Math.min(260, w * 0.45);
    const under = this.make("under");
    under.style.cssText = `left:${x0}px;width:${w}px`;
    const cast = fold("cast", wide * 0.8);
    under.append(cast);
    const near = fold("near", wide * 0.5);
    front.append(near);
    const back = this.make("back");
    const xb = two ? x1 : x0;
    back.style.cssText = `left:${xb}px;width:${w}px`;
    paper.style.cssText = "";
    const rim = this.make("rim");
    const bend = fold("bend", wide);
    paper.append(bend);
    back.append(rim, paper);
    if (still) this.root.append(still);
    // The line between two pages is bookview.ts's, over the frame: meanwhile it's drawn here, under the leaf.
    const line = this.make(two ? "spine" : "");
    line.style.left = `${spine}px`;
    this.root.append(under, front, line, back);
    this.over(true);
    this.root.classList.toggle("dark", this.doc.documentElement.style.colorScheme === "dark");
    this.root.classList.remove("off");

    const edge = spine + s * w;
    const page: Point[] = [
      [spine, 0],
      [edge, 0],
      [edge, H],
      [spine, H],
    ];
    const room: Point[] = [
      [spine, -EDGE],
      [edge + s * EDGE, -EDGE],
      [edge + s * EDGE, H + EDGE],
      [spine, H + EDGE],
    ];
    const draw = (share: number) => {
      const t = out ? share : 1 - share;
      const hidden = t < 0.001;
      back.style.visibility = under.style.visibility = near.style.visibility = hidden ? "hidden" : "";
      if (hidden) return void (front.style.clipPath = "none");
      // Where the corner is, the fold halfway to it (through `m`), and `n` across the fold, to the lifted side.
      const rise = LIFT * w * 2 * Math.sqrt(t * (1 - t));
      const [dx, dy] = [s * 2 * w * t, rise];
      const long = Math.hypot(dx, dy);
      const n: Point = [dx / long, dy / long];
      const m: Point = [edge - dx / 2, H - dy / 2];
      clip(front, cut(page, m, [-n[0], -n[1]]), x0);
      // The back: with two pages it's drawn as it will lie, so first over the spine, then in the fold.
      const over = (p: Point): Point => (two ? [2 * spine - p[0], p[1]] : p);
      const k = two ? -1 : 1;
      const o: Point = over([xb, 0]);
      const far = 2 * ((o[0] - m[0]) * n[0] + (o[1] - m[1]) * n[1]);
      const [nx, ny] = n;
      const a = [k * (1 - 2 * nx * nx), k * -2 * nx * ny, -2 * nx * ny, 1 - 2 * ny * ny];
      back.style.transform = `matrix(${a.join()},${o[0] - far * nx - xb},${o[1] - far * ny})`;
      clip(back, cut(room, m, n).map(over), xb);
      const lay = (el: HTMLElement, at: Point, left: number, [x, y]: Point, dim: number) => {
        el.style.transform = `matrix(${x},${y},${-y},${x},${at[0] - left},${at[1]})`;
        el.style.opacity = String(Math.min(1, Math.max(0, dim)));
      };
      // Paper lying flat, before and after, has no shadows.
      const flat = Math.min(1, 5 * t, 5 * (1 - t));
      lay(cast, m, x0, n, flat);
      lay(near, m, x0, [-nx, -ny], flat);
      lay(bend, over(m), xb, [k * nx, ny], flat);
      rim.style.opacity = String(flat);
    };
    const end = (over: boolean) => {
      cancelAnimationFrame(this.frame);
      this.now = null;
      done(over);
      this.over(false);
      this.root.classList.add("off");
      for (const c of used) this.free(c);
      still?.remove();
      for (const el of [under, front, line, back]) el.remove();
    };
    this.now = { t: 0, over: false, draw, end };
    draw(0);
    return true;
  }
  private free(c: Copy) {
    c.busy = false;
    this.spare.append(c.el);
  }

  /** Under the fingers. */
  at(t: number) {
    if (!this.now) return;
    this.now.t = Math.min(1, Math.max(0, t));
    this.now.draw(this.now.t);
  }
  /** Over, or back where it lay. */
  go(over: boolean) {
    const n = this.now;
    if (!n) return;
    n.over = over;
    if (reduced()) return n.end(over);
    const from = n.t;
    const to = over ? 1 : 0;
    // By itself it gathers speed first; let go, it's moving already.
    const ease = from ? (k: number) => 1 - (1 - k) ** 3 : (k: number) => (1 - Math.cos(Math.PI * k)) / 2;
    const ms = Math.max(LEAST_MS, TURN_MS * Math.abs(to - from));
    let start = 0;
    const tick = (time: number) => {
      if (this.now !== n) return;
      start ||= time;
      const k = Math.min(1, (time - start) / ms);
      n.t = from + (to - from) * ease(k);
      n.draw(n.t);
      if (k < 1) this.frame = requestAnimationFrame(tick);
      else n.end(over);
    };
    this.frame = requestAnimationFrame(tick);
  }
  /** At once where it was going (another turn, a new size); a leaf still held goes back. */
  finish() {
    this.now?.end(this.now.over);
  }
}
