// The bar under a video or a sound (design X3): one player of our own for both, the same on every
// system, in place of the webview's controls. Play, ten seconds back and forward, the time, a line that
// also shows how much has arrived, the volume and the speed. Space closes the preview (as for every
// file); in a window of its own it plays and pauses, as K does everywhere.

import { icon } from "./icons";
import { openMenu } from "./popover";
import { store } from "./util";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function clock(s: number) {
  if (!Number.isFinite(s)) return "–:––";
  const t = Math.floor(s);
  const [h, m, x] = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), String(t % 60).padStart(2, "0")];
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
}

const btn = (a: string, ico: string, title: string) =>
  `<button type="button" class="vf-ib" data-p="${a}" title="${title}" aria-label="${title.replace(/ \(.*/, "")}">${icon(ico)}</button>`;

export class Player {
  readonly el = document.createElement("div");
  private off = new AbortController();
  private seeking = false;

  constructor(readonly m: HTMLMediaElement) {
    const signal = this.off.signal;
    this.el.className = "vf-player";
    this.el.innerHTML = `<button type="button" class="vf-play" data-p="play" title="Play (K)" aria-label="Play">${icon("play")}</button>
      ${btn("back", "back10", "Back 10 seconds (J)")}${btn("fwd", "fwd10", "Forward 10 seconds (L)")}
      <span class="vf-at">0:00</span><input class="vf-seek" type="range" min="0" max="1000" step="1" value="0" aria-label="Position" /><span class="vf-len">–:––</span>
      ${btn("mute", "volume", "Mute (M)")}<input class="vf-vol" type="range" min="0" max="100" value="100" aria-label="Volume" />
      <button type="button" class="vf-pct" data-p="speed" aria-haspopup="menu" title="Speed"><span>1×</span>${icon("chevDown")}</button>`;
    m.controls = false;
    const vol = Number(store.get("player-volume") ?? "1");
    if (vol >= 0 && vol <= 1) m.volume = vol;
    this.el.addEventListener("click", (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>("[data-p]");
      if (b) (ev.stopPropagation(), this.run(b.dataset.p!, b));
    });
    const seek = this.q<HTMLInputElement>(".vf-seek");
    seek.addEventListener("input", () => {
      this.seeking = true;
      if (Number.isFinite(m.duration)) m.currentTime = (Number(seek.value) / 1000) * m.duration;
      this.paint();
    });
    seek.addEventListener("change", () => ((this.seeking = false), this.paint()));
    this.q<HTMLInputElement>(".vf-vol").addEventListener("input", (ev) => {
      m.volume = Number((ev.target as HTMLInputElement).value) / 100;
      m.muted = m.volume === 0;
      store.set("player-volume", String(m.volume));
    });
    for (const e of [
      "timeupdate",
      "durationchange",
      "progress",
      "play",
      "pause",
      "ended",
      "volumechange",
      "ratechange",
    ])
      m.addEventListener(e, () => this.paint(), { signal });
    this.paint();
  }

  private q = <T extends HTMLElement>(s: string) => this.el.querySelector<T>(s)!;

  private paint() {
    const { m } = this;
    const face = (b: HTMLElement, ico: string, title: string) => {
      if (b.dataset.i === ico) return;
      b.dataset.i = ico;
      b.innerHTML = icon(ico);
      b.title = title;
      b.setAttribute("aria-label", title.replace(/ \(.*/, ""));
    };
    face(this.q(".vf-play"), m.paused ? "play" : "pause", m.paused ? "Play (K)" : "Pause (K)");
    const quiet = m.muted || m.volume === 0;
    face(this.q('[data-p="mute"]'), quiet ? "muted" : "volume", quiet ? "Unmute (M)" : "Mute (M)");
    this.q(".vf-at").textContent = clock(m.currentTime);
    this.q(".vf-len").textContent = clock(m.duration);
    this.q('[data-p="speed"] span').textContent = `${m.playbackRate}×`;
    const seek = this.q<HTMLInputElement>(".vf-seek");
    const at = m.duration > 0 ? m.currentTime / m.duration : 0;
    if (!this.seeking) seek.value = String(Math.round((Number.isFinite(at) ? at : 0) * 1000));
    seek.style.setProperty("--p", String(Number(seek.value) / 1000));
    // What has arrived around the moment playing: the lighter band.
    let end = 0;
    for (let i = 0; i < m.buffered.length; i++)
      if (m.buffered.start(i) <= m.currentTime + 0.5) end = Math.max(end, m.buffered.end(i));
    seek.style.setProperty("--b", String(m.duration > 0 && Number.isFinite(m.duration) ? end / m.duration : 0));
    seek.setAttribute("aria-valuetext", `${clock(m.currentTime)} of ${clock(m.duration)}`);
    const vol = this.q<HTMLInputElement>(".vf-vol");
    vol.value = String(quiet ? 0 : Math.round(m.volume * 100));
    vol.style.setProperty("--p", String(Number(vol.value) / 100));
  }

  toggle() {
    if (this.m.paused) void this.m.play().catch(() => {});
    else this.m.pause();
  }
  private jump(s: number) {
    if (Number.isFinite(this.m.duration))
      this.m.currentTime = Math.max(0, Math.min(this.m.duration, this.m.currentTime + s));
  }
  run(a: string, at: HTMLElement) {
    if (a === "play") this.toggle();
    else if (a === "back") this.jump(-10);
    else if (a === "fwd") this.jump(10);
    else if (a === "mute") this.m.muted = !this.m.muted;
    else if (a === "speed")
      openMenu(
        at,
        SPEEDS.map((n) => ({
          label: `${n}×`,
          checked: this.m.playbackRate === n,
          run: () => (this.m.playbackRate = n),
        })),
      );
  }
  /** K, J, L, M; true when taken. */
  key(ev: KeyboardEvent) {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return false;
    const a = ({ k: "play", j: "back", l: "fwd", m: "mute" } as Record<string, string>)[ev.key.toLowerCase()];
    if (!a) return false;
    this.run(a, this.el);
    return true;
  }
  destroy() {
    this.off.abort();
  }
}
