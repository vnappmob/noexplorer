// File-type detection used for icons and the preview.

import { icon } from "./icons";
import { invoke } from "./ipc";
import { app } from "./state";
import type { Item } from "./types";

/** URL of a local file for <img>/<video> (proxy.rs, the same nxr:// scheme remote previews use). */
const NXR = navigator.userAgent.includes("Windows") ? "http://nxr.localhost" : "nxr://localhost";
export const localSrc = (path: string) => `${NXR}/~local/f/${encodeURIComponent(path)}`;
/** On Linux the web view's player (GStreamer) fetches http, file and blob links only: never nxr://. */
export const PLAYS_HTTP_ONLY = /Linux/.test(navigator.userAgent);
/** URL of a local file for a <video> or <audio>: nxr://, or on Linux the loopback stream (stream.rs). */
export const localMedia = (path: string): Promise<string> =>
  PLAYS_HTTP_ONLY ? invoke<string>("local_media_url", { path }) : Promise.resolve(localSrc(path));
/** Any file's nxr:// link, which the page may read (CORS); its size and date keep an older copy from being shown. */
export const docUrl = (f: {
  account: string;
  container: string;
  key: string;
  size: number;
  modified?: number | null;
}) => `${NXR}/${[f.account, f.container, f.key].map(encodeURIComponent).join("/")}?${f.size}-${f.modified ?? 0}`;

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

const words = (s: string) => s.split(" ");

/** Extension lists per preview kind. `text` must match `TEXT` in util.rs (a test there compares them). */
export const KIND: Record<string, string[]> = {
  image: ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "heif", "tif", "tiff"],
  video: ["mp4", "m4v", "mov", "webm", "ogv", "3gp", "3g2"],
  audio: ["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus", "m4b", "aif", "aiff"],
  pdf: ["pdf"],
  text: words(
    "txt md markdown log json yaml yml toml ini conf cfg env csv tsv xml sql sh bash zsh py js ts tsx jsx " +
      "rs go java kt swift c h cpp hpp cs php rb html css scss vue dart gradle properties dockerfile " +
      "gitignore srt vtt ass ssa lrc htm mjs cjs jsonc json5 jsonl ndjson geojson webmanifest bat cmd ps1 " +
      "psm1 fish lua svelte astro less sass styl tex bib sty diff patch rst adoc org nfo pl pm r jl kts m " +
      "mm cc cxx hh hxx scala groovy clj ex exs erl hs ml fs vb pas asm proto graphql gql tf tfvars hcl nix " +
      "cmake mk editorconfig gitattributes gitmodules dockerignore npmrc m3u m3u8 cue opml rss atom xsl xsd " +
      "kml gpx csproj sln",
  ),
  book: ["epub"],
  archive: words("zip rar 7z tar gz tgz bz2 tbz tbz2 xz txz zst tzst jar apk ipa cbz cbr cb7 dmg iso"),
};

/** Text files known by their whole name. */
const TEXT_NAMES =
  /^(dockerfile|makefile|readme|licen[cs]e|copying|changelog|authors|gemfile|rakefile|procfile|jenkinsfile)$/i;

export function kindOf(name: string) {
  const e = ext(name);
  if (!e && TEXT_NAMES.test(name)) return "text";
  for (const [k, list] of Object.entries(KIND)) if (list.includes(e)) return k;
  return "other";
}

/** Camera RAW files (media.rs `RAW`): no preview in the page, but a thumbnail from the JPEG the
 *  camera stored inside (design F12). */
const RAW = ["dng", "cr2", "nef", "nrw", "arw", "srf", "sr2", "orf", "rw2", "pef", "srw", "raf", "erf", "3fr", "iiq"];

export const isRaw = (name: string) => RAW.includes(ext(name));
/** Pictures this system's web view can't show itself: pictures.rs decodes them (`decodedUrl`). WebKit on
 *  macOS reads HEIC and TIFF; nobody's web view reads RAW, whose stored preview is shown. */
export const needsDecoder = (name: string) =>
  isRaw(name) || (!navigator.userAgent.includes("Mac") && /^(heic|heif|tiff?)$/.test(ext(name)));
/** What the viewer shows a file as: like `kindOf`, with RAW files as pictures. */
export const viewKind = (name: string) => (isRaw(name) ? "image" : kindOf(name));
/** Shown as a page or as its source (htmlpage.ts). */
export const isHtml = (name: string) => ["html", "htm", "xhtml"].includes(ext(name));
export const isMarkdown = (name: string) => ["md", "markdown"].includes(ext(name));
/** Any picture as a JPEG or PNG the web view reads (pictures.rs). */
export const decodedUrl = (f: Parameters<typeof docUrl>[0]) => docUrl(f).replace(`${NXR}/`, `${NXR}/~img/`);

/** Office files amba reads (office.rs `EXTS`): OOXML, its macro / template twins, Office 97–2003,
 *  and LibreOffice's spreadsheets. */
const OFFICE = [
  ...["docx", "docm", "dotx", "dotm", "doc", "dot"],
  ...["pptx", "pptm", "potx", "potm", "ppsx", "ppsm", "ppt", "pot", "pps"],
  ...["xlsx", "xlsm", "xltx", "xltm", "xls", "xlsb", "ods"],
];
export const isOfficeDoc = (name: string) => OFFICE.includes(ext(name));
/** Text files read as a sheet (officesheet.rs). */
export const isCsv = (name: string) => ["csv", "tsv"].includes(ext(name));
/** The largest file office.rs reads (`LOCAL_MAX`): a bigger .csv shows its first part as text. */
const OFFICE_MAX = 100 * 1024 * 1024;
/** Which Office app's file this is, by name (its badge, frame.ts); "" for anything else. */
export const readsAsOfficeName = (name: string): "word" | "slides" | "sheet" | "" =>
  !isOfficeDoc(name) ? "" : /^(doc|dot)/.test(ext(name)) ? "word" : /^p/.test(ext(name)) ? "slides" : "sheet";
/** A file the Office viewer opens (a .csv unless Settings → Office files shows them as text). */
export const readsAsOffice = (e: { name: string; size: number }) =>
  isOfficeDoc(e.name) || (isCsv(e.name) && e.size <= OFFICE_MAX && app.settings.general.csv_as_sheet !== false);

/** A book (bookview.ts). */
export const isBook = (name: string) => kindOf(name) === "book";

/** Read in the Office viewer's frame: an Office document, or a PDF (pdf.ts). */
export const readsAsDoc = (e: { name: string; size: number }) => readsAsOffice(e) || kindOf(e.name) === "pdf";

/** What a grid tile's thumbnail is made from: like `kindOf`, with RAW files as pictures. */
export const thumbKind = (name: string) => (RAW.includes(ext(name)) ? "image" : kindOf(name));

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
  fBook: "epub mobi azw azw3 fb2 cbz cbr cb7",
  fDesign: "psd psb ai fig sketch xd afdesign afphoto indd",
  fModel: "stl obj fbx glb gltf usdz blend 3mf step stp",
  fDisk: "dmg iso img vhd vhdx vmdk",
  fApp: "pkg mpkg exe msi app apk ipa deb rpm appimage",
  // .key is Keynote here, the likelier one on a desktop; certificates have the rest.
  key: "pem p12 pfx cer crt der asc gpg",
  link: "url webloc lnk desktop",
  // Known by their icon only: nothing here plays or shows them as they are.
  film: "avi mkv wmv flv mpg mpeg mts",
  image: RAW.join(" "),
}))
  for (const e of list.split(" ")) TYPE_ICON[e] = icon;

/** The icon for a file in lists, grid tiles and the preview's note: its type's, else its kind's. */
const fileIcon = (name: string) => TYPE_ICON[ext(name)] ?? KIND_ICON[kindOf(name)];

/** The app icon (icons.ts) for each kind: lists, grid tiles and the preview's "no preview" note. */
export const KIND_ICON: Record<string, string> = {
  image: "image",
  video: "film",
  audio: "music",
  pdf: "doc",
  text: "doc",
  book: "fBook",
  archive: "archive",
  other: "doc",
};

/** Which color an icon has (F14, styles.css `.ft-*`): by group; what isn't here stays gray, so do all of them
 *  with Settings → Appearance → File icons: One color. */
const TYPE_HUE: Record<string, string> = {
  ...{ fDoc: "blue", fSheet: "green", fSlides: "orange", fPdf: "red" },
  ...{ fCode: "violet", fData: "violet", image: "teal", fDesign: "teal", fModel: "teal" },
  ...{ film: "pink", music: "pink", archive: "amber", fBook: "amber" },
};
/** A file's icon as markup, in its type's color. */
export const fileIconHtml = (name: string) => {
  const i = fileIcon(name);
  return TYPE_HUE[i] ? icon(i).replace('class="i"', `class="i ft-${TYPE_HUE[i]}"`) : icon(i);
};

/** Text files larger than this can only be read (textedit.rs has the same). */
export const TEXT_EDIT_MAX = 5 * 1024 * 1024;
/** A text file the viewer shows as text (a .csv is a sheet unless Settings says otherwise). */
export const canEditText = (e: Item) =>
  !e.dir && !e.ghost && kindOf(e.name) === "text" && !readsAsDoc(e) && e.size <= TEXT_EDIT_MAX;

/** The language a text's colors come from (textlang.ts); "" for none. */
const LANG: Record<string, string> = {
  json: "json",
  jsonc: "json",
  geojson: "json",
  webmanifest: "json",
  yml: "yaml",
  yaml: "yaml",
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "js",
  ts: "ts",
  tsx: "tsx",
  html: "html",
  htm: "html",
  css: "css",
  py: "py",
  sql: "sql",
  xml: "xml",
  xsl: "xml",
  xsd: "xml",
  kml: "xml",
  gpx: "xml",
  rss: "xml",
  atom: "xml",
  opml: "xml",
  csproj: "xml",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  toml: "toml",
  md: "md",
  markdown: "md",
};
export const langOf = (name: string) => LANG[ext(name)] ?? "";
