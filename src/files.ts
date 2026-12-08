// File-type detection used for icons and the preview.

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
export function placeOf(r: { name: string }) {
  const cloud = r.name.startsWith("☁");
  const label = r.name.replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, "").replace(/^☁\s*/u, "");
  const icon = cloud
    ? "cloud"
    : /Home$/.test(r.name)
      ? "home"
      : /Downloads$/.test(r.name)
        ? "download"
        : /Desktop$/.test(r.name)
          ? "desktop"
          : /^💽/u.test(r.name)
            ? "drive"
            : "folder";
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

/** A picture or a video: what the gallery shows (design ref K12, 2026-12-08). */
export const isMedia = (e: { dir: boolean; name: string }) => {
  if (e.dir) return false;
  const k = kindOf(e.name);
  return k === "image" || k === "video";
};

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
