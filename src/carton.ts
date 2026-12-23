// The carton an archive's list stands in (design X11): open around the list, closed with a padlock while
// a password is asked for. Drawn for the room there is: in a small window the carton gives way, not the list.

const lim = (a: number, v: number, z: number) => Math.max(a, Math.min(z, v));
let made = 0;

const defs = (
  n: number,
) => `<defs><linearGradient id="kraft${n}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d0a673"/><stop offset="1" stop-color="#bb8d58"/></linearGradient>
  <linearGradient id="steel${n}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4f5f6"/><stop offset=".5" stop-color="#b9bec5"/><stop offset="1" stop-color="#878d96"/></linearGradient>
  <linearGradient id="brass${n}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6c453"/><stop offset="1" stop-color="#d99a1e"/></linearGradient></defs>`;

function layer(className: string) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", className);
  s.setAttribute("aria-hidden", "true");
  return s;
}

/** An open carton around `inside`, redrawn when its room changes. */
export class Carton {
  readonly el = document.createElement("div");
  private back = layer("back");
  private front = layer("front");
  private label = document.createElement("div");
  private id = ++made;
  private done: number | null = null;

  constructor(
    private inside: HTMLElement,
    name: string,
    about: string,
  ) {
    this.el.className = "vf-box";
    this.label.className = "vf-box-label";
    const b = document.createElement("b");
    b.textContent = name;
    const s = document.createElement("span");
    s.textContent = about;
    this.label.append(b, s);
    this.el.append(this.back, inside, this.front, this.label);
    new ResizeObserver(() => this.draw()).observe(this.el);
  }

  /** How far extracting has come (0–1): the tape runs along the edge. null: the box as it stands. */
  progress(done: number | null) {
    this.done = done;
    this.draw();
  }

  private draw() {
    const w = this.el.clientWidth;
    const h = this.el.clientHeight;
    if (!w || !h) return;
    // The sides shrink with the width (k), the front with the height (q).
    const side = lim(26, (w - 600) * 0.2083, 150);
    const k = side / 150;
    const bw = Math.min(w - 2 * side, 1240);
    const x = (w - bw) / 2;
    const z = x + bw;
    const fh = lim(54, (h - 300) * 0.291, 128);
    const q = fh / 128;
    const y = h - fh;
    const f = y - 62 * q;
    const fold = 48 * q;
    const inset = Math.max(14, 84 * k);
    const top = lim(12, 22 * q, 22);
    const kraft = `url(#kraft${this.id})`;
    const flap = (d: number, c: string) => {
      const e = d < 0 ? x : z;
      return `<path d="M${e} ${y}L${e - d * 60 * k} ${f}L${e + d * 40 * k} ${f - 34 * q}L${e + d * 112 * k} ${y - 22 * q}Z" fill="${c}"/>`;
    };
    this.back.innerHTML = `<path d="M${x + 60 * k} ${f}H${z - 60 * k}L${z - 20 * k} ${f - 58 * q}H${x + 20 * k}Z" fill="#c4965f"/><path d="M${x} ${y}L${x + 60 * k} ${f}H${z - 60 * k}L${z} ${y}Z" fill="#7b5530"/>${flap(-1, "#dcb686")}${flap(1, "#cfa470")}`;
    const strip = (width: number, fill: string) =>
      `<rect x="${x}" y="${y + fold / 2 - 8 * q}" width="${width}" height="${16 * q}" fill="${fill}"/>`;
    const tape =
      this.done === null
        ? `<path transform="translate(${w / 2} ${y}) scale(${q})" d="M-34 0h68v48l-9 -6 -8 6 -8 -6 -9 6 -9 -6 -8 6 -8 -6 -9 6z" fill="#efe0bd" fill-opacity=".85"/>`
        : strip(bw, "rgba(169,122,71,.45)") + strip(bw * lim(0, this.done, 1), "#fbf0d3");
    this.front.innerHTML = `${defs(this.id)}<rect x="${x}" y="${y}" width="${bw}" height="${fh}" fill="${kraft}"/><path d="M${x} ${y + fold}H${z}V${y + fold + 10 * q}H${x}Z" fill="#8d6234" fill-opacity=".45"/><path d="M${x} ${y}H${z}L${z + 20 * k} ${y + fold}H${x - 20 * k}Z" fill="#dcb686"/>${tape}`;
    this.inside.style.left = `${x + inset}px`;
    this.inside.style.top = `${top}px`;
    this.inside.style.width = `${bw - 2 * inset}px`;
    this.inside.style.height = `${y - top}px`;
    this.inside.classList.toggle("narrow", bw - 2 * inset < 520);
    this.label.hidden = fh < 116 || bw < 560;
    this.label.style.left = `${x + 40}px`;
    this.label.style.top = `${y + 64}px`;
  }
}

/** A closed, locked carton: the question goes into `slot`. */
export function lockedCarton() {
  const id = ++made;
  const el = document.createElement("div");
  el.className = "vf-box locked";
  const slot = document.createElement("div");
  slot.className = "vf-box-ask";
  const art = layer("art");
  // Always 400 wide; only its foot is cut off when the window is low.
  art.setAttribute("viewBox", "0 0 400 400");
  art.setAttribute("preserveAspectRatio", "xMidYMin slice");
  art.innerHTML = `${defs(id)}<path d="M44 62L84 20H316L356 62Z" fill="#dcb686"/><rect x="44" y="62" width="312" height="318" fill="url(#kraft${id})"/><path d="M44 62H356" stroke="#96693a" stroke-width="2"/><path d="M166 20h68v112l-9 -6 -8 6 -8 -6 -9 6 -9 -6 -8 6 -8 -6 -9 6z" fill="#efe0bd" fill-opacity=".85"/><g transform="translate(200 74) scale(1.1)"><path d="M-9 0v-9a9 9 0 0 1 18 0v9" fill="none" stroke="url(#steel${id})" stroke-width="5"/><rect x="-16" y="-2" width="32" height="27" rx="5" fill="url(#brass${id})" stroke="#a8730c"/><circle cy="9" r="3.4" fill="#5d3f05"/><path d="M-1.7 10h3.4l1 8h-5.4z" fill="#5d3f05"/></g>`;
  const box = document.createElement("div");
  box.className = "vf-box-shut";
  box.append(art, slot);
  el.append(box);
  return { el, slot };
}
