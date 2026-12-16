// File-type detection used for icons and the preview.

import { exp } from "./state";

/** URL of a local file for <img>/<video> (proxy.rs, the same nxr:// scheme remote previews use). */
export const localSrc = (path: string) =>
  `${navigator.userAgent.includes("Windows") ? "http://nxr.localhost" : "nxr://localhost"}/~local/f/${encodeURIComponent(path)}`;

/** A drive's icon: a card for removable ones, a server for network shares, a disk otherwise. */
export const driveIcon = (d: { kind: string }) =>
  d.kind === "removable" ? "sdcard" : d.kind === "network" ? "network" : "drive";

/** "124 GB free of 494 GB" (how full it is goes in a bar beside it). */
export const driveSpace = (d: { total: number; available: number }, fmt: (n: number) => string) =>
  d.total > 0 ? `${fmt(d.available)} free of ${fmt(d.total)}` : "";

/** A place from `list_local`'s roots ("🏠 Home", "💽 T7 Shield", "☁ OneDrive") → its label and icon. */
/** Places by name (local.rs local_roots): the user folders the system knows, design F7. */
const PLACE_ICON: Record<string, string> = {
  Home: "home",
  Desktop: "desktop",
  Documents: "doc",
  Downloads: "download",
  Pictures: "image",
  Music: "music",
  Movies: "film",
  Videos: "film",
};

export function placeOf(r: { name: string }) {
  const cloud = r.name.startsWith("☁");
  const label = r.name.replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, "").replace(/^☁\s*/u, "");
  const icon = cloud ? "cloud" : /^💽/u.test(r.name) ? "drive" : (PLACE_ICON[label] ?? "folder");
  return { label, icon, cloud };
}

export const ext = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

/** Extension lists per preview kind. `text` must match `util::is_text_like` in Rust. */
export const KIND: Record<string, string[]> = {
  image: ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "heif", "tif", "tiff"],
  video: ["mp4", "m4v", "mov", "webm", "ogv"],
  audio: ["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus"],
  pdf: ["pdf"],
  text: [
    "txt",
    "md",
    "log",
    "json",
    "yaml",
    "yml",
    "toml",
    "ini",
    "conf",
    "cfg",
    "env",
    "csv",
    "tsv",
    "xml",
    "sql",
    "sh",
    "bash",
    "zsh",
    "py",
    "js",
    "ts",
    "tsx",
    "jsx",
    "rs",
    "go",
    "java",
    "kt",
    "swift",
    "c",
    "h",
    "cpp",
    "hpp",
    "cs",
    "php",
    "rb",
    "html",
    "css",
    "scss",
    "vue",
    "dart",
    "gradle",
    "properties",
    "dockerfile",
    "gitignore",
  ],
  archive: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "dmg", "iso"],
};

export function kindOf(name: string) {
  const e = ext(name);
  for (const [k, list] of Object.entries(KIND)) if (list.includes(e)) return k;
  return "other";
}

/** Camera RAW files (media.rs `RAW`): no preview in the page, but a thumbnail from the JPEG the
 *  camera stored inside (design F12). */
const RAW = ["dng", "cr2", "nef", "nrw", "arw", "srf", "sr2", "orf", "rw2", "pef", "srw", "erf", "3fr", "iiq"];

/** Office files with a thumbnail of their first page (office.rs, design O1; OOXML only for now). */
const OFFICE_THUMB = ["docx", "pptx", "xlsx"];
export const isOfficeDoc = (name: string) => OFFICE_THUMB.includes(ext(name));

/** What a grid tile's thumbnail is made from: like `kindOf`, with RAW files as pictures, and Office
 *  documents as pictures while Settings → Experimental → Office previews is on (thumbs.ts then
 *  checks the switch for each side and the remote size cap). */
export const thumbKind = (name: string) =>
  RAW.includes(ext(name)) || (isOfficeDoc(name) && exp("office")) ? "image" : kindOf(name);

/** A picture or a video: what the gallery shows (design ref K12, 2026-12-08). */
export const isMedia = (e: { dir: boolean; name: string }) => {
  if (e.dir) return false;
  const k = kindOf(e.name);
  return k === "image" || k === "video";
};

/** File-kind icons (design F14) by extension; preview kinds above stay as they are. */
const TYPE_ICON: Record<string, string> = {};
for (const [icon, list] of Object.entries({
  fDoc: "doc docx docm dot dotx odt rtf pages wpd",
  fSheet: "xls xlsx xlsm xlsb ods csv tsv numbers",
  fSlides: "ppt pptx pptm pps ppsx odp key",
  fPdf: "pdf",
  fText: "txt md markdown log rst nfo",
  fCode:
    "js mjs cjs ts tsx jsx py rb rs go java kt kts swift c h cc cpp hpp cs php html htm css scss sass less vue svelte dart lua pl r sh bash zsh fish ps1 bat cmd json jsonc yaml yml toml ini conf cfg env xml gradle properties dockerfile gitignore makefile",
  fData: "sqlite sqlite3 db sql parquet arrow mdb accdb",
  fFont: "ttf otf woff woff2 ttc",
  fBook: "epub mobi azw azw3 fb2",
  fDesign: "psd psb ai fig sketch xd afdesign afphoto indd",
  fModel: "stl obj fbx glb gltf usdz blend 3mf step stp",
  fDisk: "dmg iso img vhd vhdx vmdk",
  fApp: "pkg mpkg exe msi app apk ipa deb rpm appimage",
  key: "pem key p12 pfx cer crt der asc gpg",
  link: "url webloc lnk desktop",
}))
  for (const e of list.split(" ")) TYPE_ICON[e] = icon;

/** The icon for a file in lists, grid tiles and the preview's note: its type's, else its kind's. */
export const fileIcon = (name: string) => TYPE_ICON[ext(name)] ?? KIND_ICON[kindOf(name)];

/** The app icon (icons.ts) for each kind: lists, grid tiles and the preview's "no preview" note. */
export const KIND_ICON: Record<string, string> = {
  image: "image",
  video: "film",
  audio: "music",
  pdf: "doc",
  text: "doc",
  archive: "archive",
  other: "doc",
};
