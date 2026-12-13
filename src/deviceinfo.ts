// The card under this computer's pane when it shows an iPhone / iPad (ADR-070): name, model, iOS,
// battery and the storage bar, in the place a disk's storage bar has (sizes.ts drawDisk). One
// lockdown session per ask (iphone.rs `about`), so it's asked when the pane lands on a device and
// again at most every half minute while you browse it: space and battery change slowly.

import { invoke } from "./ipc";
import { icon } from "./icons";
import { local } from "./panes";
import type { IPhoneAbout } from "./types";
import { esc, fmtSize } from "./util";

/** Asked again after this long, while the pane stays on the device. */
const FRESH = 30_000;

let shown: { account: string; at: number; about: IPhoneAbout | null } | null = null;
let asking = "";

/** The local pane listed a folder: on a device, show its card (asking it when stale). */
export function deviceListed() {
  const card = local.q<HTMLElement>(".devcard");
  if (!local.onDevice) return void (card.hidden = true);
  const account = local.account;
  if (shown?.account === account) draw(shown.about);
  else card.hidden = true;
  if (asking === account || (shown?.account === account && Date.now() - shown.at < FRESH)) return;
  asking = account;
  invoke<IPhoneAbout>("iphone_about", { account }).then(
    (a) => done(account, a),
    () => done(account, null),
  );
}

function done(account: string, about: IPhoneAbout | null) {
  asking = "";
  // Keep the last good numbers through a failed ask (the phone locked a moment).
  const keep = shown?.account === account ? shown.about : null;
  shown = { account, at: Date.now(), about: about ?? keep };
  if (local.onDevice && local.account === account) draw(shown.about);
}

function draw(a: IPhoneAbout | null) {
  const card = local.q<HTMLElement>(".devcard");
  card.hidden = !a;
  if (!a) return;
  const used = Math.max(0, a.total - a.available);
  const pct = a.total ? (used / a.total) * 100 : 0;
  card.querySelector(".dev-name")!.innerHTML = `${icon("phone")}<b>${esc(a.name)}</b>`;
  card.querySelector(".dev-sub")!.textContent = [a.model, a.ios && `iOS ${a.ios}`].filter(Boolean).join(" · ");
  const bat = card.querySelector<HTMLElement>(".dev-bat")!;
  bat.hidden = a.battery == null;
  if (a.battery != null) {
    bat.classList.toggle("low", a.battery <= 20 && !a.charging);
    bat.classList.toggle("charging", a.charging);
    bat.querySelector("i")!.style.width = `${a.battery}%`;
    bat.querySelector("span")!.textContent = `${a.battery}%${a.charging ? " · charging" : ""}`;
  }
  const bar = card.querySelector<HTMLElement>(".disk-bar")!;
  bar.parentElement!.hidden = !a.total;
  if (!a.total) return;
  bar.querySelector<HTMLElement>(".seg.other")!.style.width = `${pct.toFixed(2)}%`;
  bar.setAttribute("aria-label", `${a.name}: ${fmtSize(used)} used of ${fmtSize(a.total)}`);
  card.querySelector(".dev-used span")!.textContent = `Used ${fmtSize(used)}`;
  card.querySelector(".dev-free span")!.textContent = `Available ${fmtSize(a.available)}`;
  card.querySelector(".dev-total")!.textContent = `${fmtSize(a.total)} · ${a.usb ? "USB" : "Wi-Fi"}`;
}
