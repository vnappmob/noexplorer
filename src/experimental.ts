// Settings → Experimental: features that ship off by default. Each one checks `exp("key")`
// (state.ts) where it hooks in, and listens for the "experimental" window event to react when the
// user flips it. The backend mirror is `Experimental` in config.rs.

import { invoke } from "@tauri-apps/api/core";
import { app } from "./state";
import type { Experimental, Settings } from "./types";
import { $, esc, fail } from "./util";

export const EXPERIMENTS: { key: keyof Experimental; title: string; desc: string }[] = [
  {
    key: "self_signed",
    title: "Self-signed HTTPS",
    desc: "An account can trust its server's own certificate (common on NAS boxes). You confirm the certificate once, per account.",
  },
  {
    key: "backup_pairs",
    title: "Backup pairs",
    desc: "Save “this folder ↔ that remote folder” and back it up in one click: Compare, then upload what's missing.",
  },
  {
    key: "bucket_policy",
    title: "Bucket access policies",
    desc: "See and change who can read an S3 bucket without a key: private, public read for the whole bucket or some folders, or your own policy JSON. Plus “Copy public link” for files. In the bucket menu, the right-click menu and ⌘K.",
  },
  {
    key: "remote_sizes",
    title: "Remote folder sizes",
    desc: "Count the size of every folder you open on S3 or Azure, in the background (at most 200,000 files per folder; bigger ones show “≥”). Off, sizes come from Σ only, and are remembered either way.",
  },
  {
    key: "speed_test",
    title: "Speed test",
    desc: "Measure transfers between this computer and a remote, or two remotes: one large file, many small files, response time. Results are kept on this computer to compare services. In ⌘K and the right-click menu of a remote view.",
  },
  {
    key: "iphone",
    title: "iPhone and iPad",
    desc: "An iPhone or iPad connected by cable as an account: its media area (photos and videos in DCIM, Downloads…) and the files of apps that share them. Copy both ways, preview, rename and delete. Plus every app's files, read-only, from a backup NoExplorer makes. The system pairs it: unlock it and tap Trust.",
  },
  {
    key: "archives",
    title: "Zip and unzip",
    desc: "Compress files and folders to .zip or .tar.gz, and extract .zip, .tar, .tar.gz and .7z archives, on this computer and on remotes (remote ones go through a temporary folder here). Nothing is overwritten: new names get (1), (2)… In the right-click menu and ⌘K.",
  },
  {
    key: "sync",
    title: "Sync folders",
    desc: "Keep a folder on this computer and a folder on a server the same: pick both folders, when it runs (on changes here, every few minutes, at set times) and the rules (both ways or one way, files to skip) and what lives only on the server or only here. The newest edit wins; whatever is replaced or deleted is kept in Versions for 30 days. Runs while NoExplorer is in the menu bar / tray. The Sync button at the top right and ⌘K.",
  },
];

/** Fills the Experimental tab (index.html #exp-form). */
export function renderExperimental() {
  const g = app.settings.general;
  $("exp-list").innerHTML = EXPERIMENTS.map(
    (e) => `<label class="set-row"><span><b>${esc(e.title)}</b><small>${esc(e.desc)}</small></span>
      ${e.key === "sync" && g.experimental?.sync ? `<button type="button" data-open-sync>Open…</button>` : ""}
      <input type="checkbox" class="switch" name="${e.key}"${g.experimental?.[e.key] ? " checked" : ""} /></label>`,
  ).join("");
}

async function save() {
  const form = $<HTMLFormElement>("exp-form");
  const experimental = Object.fromEntries(
    EXPERIMENTS.map((e) => [e.key, (form.elements.namedItem(e.key) as HTMLInputElement).checked]),
  ) as Experimental;
  try {
    app.settings = await invoke<Settings>("save_general", {
      general: { ...app.settings.general, experimental },
    });
    window.dispatchEvent(new Event("experimental"));
    renderExperimental();
  } catch (e) {
    fail(e);
    renderExperimental();
  }
}

export function setupExperimental() {
  $("exp-form").addEventListener("change", save);
}
