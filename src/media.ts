// What a picture or video says about itself (design F12): EXIF for photos, the MP4 / QuickTime boxes
// for videos (media.rs `media_info`). Get info shows all of it in a Photo / Video section; the
// gallery's details a short version. The location is coordinates with a Copy button, only in Get
// info: nothing is looked up anywhere.

import { invoke } from "./ipc";
import type { Pane } from "./pane";
import type { Item, MediaInfo } from "./types";

/** Asked once per file version; the backend keeps answers too. */
export function mediaInfo(p: Pane, e: Item): Promise<MediaInfo | null> {
  if (e.dir || (p.isRemote && !p.account)) return Promise.resolve(null);
  const [account, container] = p.isRemote ? [p.account!, p.bucket] : ["~local", "f"];
  return invoke<MediaInfo | null>("media_info", {
    account,
    container,
    key: e.key,
    stamp: `${e.size}-${e.modified ?? 0}`,
  }).catch(() => null);
}

/** "2026-12-02T17:41:00" (the camera's clock) or "…Z" (UTC) → the system's short date and time. */
function when(s: string) {
  const d = new Date(s.length === 19 ? s : s.replace(/(\d{2}:\d{2}:\d{2}).*Z$/, "$1Z"));
  return isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}

function length(s: number) {
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const num = (n: number) => String(Math.round(n * 100) / 100);

/** Label / value rows (plain text, escape before HTML). `short`: the gallery's few rows. */
export function mediaRows(m: MediaInfo, short = false): [string, string][] {
  const rows: [string, string][] = [];
  const add = (label: string, v: string | null | undefined, inShort = true) => {
    if (v && (!short || inShort)) rows.push([label, v]);
  };
  const mp = m.width && m.height ? (m.width * m.height) / 1e6 : 0;
  const dims = m.width && m.height ? `${m.width} × ${m.height}` : null;
  // The make is often in the model already ("Apple" "iPhone…" stays both; "Canon" "Canon EOS R5" once).
  const device = [m.make && !m.model?.toLowerCase().startsWith(m.make.toLowerCase()) ? m.make : "", m.model ?? ""]
    .filter(Boolean)
    .join(" ");
  if (m.kind === "photo") {
    add("Dimensions", dims && (short || mp < 0.5 ? dims : `${dims} · ${mp.toFixed(1)} MP`));
    add("Taken", m.taken && when(m.taken));
    add("Camera", device);
    const focal = m.focal
      ? `${num(m.focal)} mm${m.focal35 && m.focal35 !== Math.round(m.focal) ? ` (${m.focal35} mm)` : ""}`
      : "";
    add("Lens", [m.lens ?? "", m.lens?.includes("mm") ? "" : focal].filter(Boolean).join(" · "), false);
    const exp = [
      m.f_number ? `f/${num(m.f_number)}` : "",
      m.exposure ? `${m.exposure} s` : "",
      m.iso ? `ISO ${m.iso}` : "",
    ];
    if (short && focal && !m.lens) exp.push(focal);
    add("Exposure", exp.filter(Boolean).join(" · "));
    add("Flash", m.flash === null ? null : m.flash ? "Fired" : "Off", false);
  } else {
    add("Duration", m.duration ? length(m.duration) : null);
    add("Dimensions", dims && [dims, m.fps ? `${num(m.fps)} fps` : ""].filter(Boolean).join(" · "));
    add("Codec", m.codec);
    add("Bit rate", m.bitrate ? `${num(m.bitrate / 1e6)} Mb/s` : null, false);
    add("Audio", m.audio, false);
    add("Recorded", m.taken && when(m.taken), false);
    add("Device", device, false);
  }
  return rows;
}

/** "10.7769, 106.7009", or null when the file has no location. */
export const mediaPlace = (m: MediaInfo) =>
  m.lat !== null && m.lon !== null ? `${m.lat.toFixed(5)}, ${m.lon.toFixed(5)}` : null;
