// Settings → Experimental: features that ship off by default. Each one checks `exp("key")`
// (state.ts) where it hooks in, and listens for the "experimental" window event to react when the
// user flips it. The backend mirror is `Experimental` in config.rs.

import { invoke } from "./ipc";
import { local, remotes } from "./panes";
import { app } from "./state";
import type { Experimental, Settings } from "./types";
import { $, esc, fail, keys } from "./util";

export const EXPERIMENTS: { key: keyof Experimental; title: string; desc: string }[] = [
  {
    key: "self_signed",
    title: "Self-signed HTTPS",
    desc: "An account can trust its server's own certificate (common on NAS boxes). You confirm the certificate once, per account.",
  },
  {
    key: "bucket_policy",
    title: "Bucket access policies",
    desc: "See and change who can read an S3 bucket without a key: private, public read for the whole bucket or some folders, or your own policy JSON. Plus “Copy public link” for files. In the bucket menu, the right-click menu and ⌘K.",
  },
  {
    key: "iphone",
    title: "iPhone and iPad",
    desc: "An iPhone or iPad connected by cable as an account: its media area (photos and videos in DCIM, Downloads…) and the files of apps that share them. Copy both ways, preview, rename and delete. Plus every app's files, read-only, from a backup NoExplorer makes. The system pairs it: unlock it and tap Trust.",
  },
  {
    key: "sync",
    title: "Sync folders",
    desc: "Keep a folder on this computer and a folder on a server the same: pick both folders, when it runs (on changes here, every few minutes, at set times) and the rules (both ways or one way, files to skip) and what lives only on the server or only here. The newest edit wins; whatever is replaced or deleted is kept in Versions for 30 days. Runs while NoExplorer is in the menu bar / tray. The Sync button at the top right, the tray and ⌘K.",
  },
  {
    key: "office",
    title: "Office previews",
    desc: "Thumbnails of Word, Excel and PowerPoint files (.docx, .xlsx, .pptx) in the grid, drawn by NoExplorer itself: nothing is uploaded and no Office app is needed. Fonts and layout can differ from Office.",
  },
  {
    key: "office_edit",
    title: "Edit Office files",
    desc: "An Edit button for Excel, Word and PowerPoint files read with Office previews, which must be on. Excel: cells, formulas, formats, rows, columns and sheets. Word and PowerPoint (a first version): click a text to change it and its look, replace, and a deck's slides, pictures and notes. With undo. Nothing is written until you save, and saving over a file always asks where the old one goes.",
  },
];

/** The Office thumbnail switches, under Office previews while it's on (design O1). */
function officeRows(): string {
  const o = app.settings.general.office_thumbs ?? { local: true, remote: false, remote_max_mb: 20 };
  const sizes = [5, 20, 50].map(
    (n) => `<option value="${n}"${o.remote_max_mb === n ? " selected" : ""}>${n} MB</option>`,
  );
  return `<label class="set-row sub"><span><b>Thumbnails on this computer</b><small>The first page of each Office file up to 100 MB.</small></span>
      <input type="checkbox" class="switch" name="office_local"${o.local ? " checked" : ""} /></label>
    <div class="set-row sub"><span><b>Thumbnails on remotes</b><small>Downloads each Office file shown in the grid (a document's first page is stored with the rest of it), so it uses data and, on some providers, paid requests. Only for files on screen, up to
      <select name="office_max" aria-label="Largest remote Office file with a thumbnail">${sizes.join("")}</select></small></span>
      <input type="checkbox" class="switch" name="office_remote" aria-label="Thumbnails on remotes"${o.remote ? " checked" : ""} /></div>`;
}

/** Fills the Experimental tab (index.html #exp-form). */
export function renderExperimental() {
  const g = app.settings.general;
  $("exp-list").innerHTML = EXPERIMENTS.map(
    (e) =>
      `<label class="set-row"><span><b>${esc(e.title)}</b><small>${esc(keys(e.desc))}</small></span>
      <input type="checkbox" class="switch" name="${e.key}"${g.experimental?.[e.key] ? " checked" : ""} /></label>` +
      (e.key === "office" && g.experimental?.office ? officeRows() : ""),
  ).join("");
}

async function save() {
  const form = $<HTMLFormElement>("exp-form");
  const experimental = Object.fromEntries(
    EXPERIMENTS.map((e) => [e.key, (form.elements.namedItem(e.key) as HTMLInputElement).checked]),
  ) as Experimental;
  const el = (n: string) => form.elements.namedItem(n) as HTMLInputElement | HTMLSelectElement | null;
  const office_thumbs = el("office_local")
    ? {
        local: (el("office_local") as HTMLInputElement).checked,
        remote: (el("office_remote") as HTMLInputElement).checked,
        remote_max_mb: +el("office_max")!.value,
      }
    : app.settings.general.office_thumbs;
  try {
    app.settings = await invoke<Settings>("save_general", {
      general: { ...app.settings.general, experimental, office_thumbs },
    });
    window.dispatchEvent(new Event("experimental"));
    renderExperimental();
    // Tiles that should now show (or drop) an Office thumbnail.
    for (const p of [local, ...remotes]) if (p.isGrid) p.render();
  } catch (e) {
    fail(e);
    renderExperimental();
  }
}

export function setupExperimental() {
  $("exp-form").addEventListener("change", save);
}
