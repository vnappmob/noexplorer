// Shapes shared with the Rust backend. Keep in sync with the `#[derive(Serialize)]` structs
// referenced in each comment.

/** `config::ProviderKind` — which provider an account uses. */
export type ProviderKind = "s3" | "nextcloud" | "webdav" | "azure" | "sftp" | "onedrive" | "iphone";

/** `config::Profile` — one remote account. */
export type Profile = {
  id: string;
  /** Missing in older settings = "s3". */
  kind?: ProviderKind;
  name: string;
  endpoint: string;
  region: string;
  access_key: string;
  /** Always "" from the backend (secrets stay there); "" when saving = keep the saved one. */
  secret_key: string;
  bucket: string;
  path_style: boolean;
  /** The secret is in the OS credential store (Keychain…) rather than config.json. */
  keychain?: boolean;
  /** SHA-256 fingerprint of a trusted self-signed certificate ("" = normal checks). tls.rs. */
  cert_pin?: string;
  /** Google Cloud Storage: the project whose buckets are listed. */
  project?: string;
  /** SFTP: a private key file for `ssh -i` (optional). */
  key_file?: string;
  /** Identity color on the remote tab (colors.ts): a color name, "" = assigned automatically. */
  color?: string;
};

/** `config::General` — every page of Settings but Accounts and Appearance. */
export type General = {
  run_in_background: boolean;
  check_updates: boolean;
  auto_sizes: boolean;
  /** Count remote folders in the background (S3/Azure, capped); off by default (request costs). */
  remote_sizes: boolean;
  experimental: Experimental;
  /** Transfer speed limit in KB/s, 0 = no limit. */
  speed_limit_kbps: number;
  /** Kinds a double-click / Enter opens in the app's preview (else the OS default app). */
  open_in_app: OpenInApp;
  /** File types with a choice of their own, by extension: "here", "system" or an app's path (opening.ts). */
  open_with: Record<string, string>;
  /** Disk room for grid thumbnails, MB (the least recently used go first). */
  thumb_cache_mb: number;
  /** Two-finger swipe in a pane: up a level / back down (on by default). */
  swipe_panes: boolean;
  /** Two-finger swipe over a picture or video: previous / next file (on by default). */
  swipe_media: boolean;
  /** macOS: the Dock icon stays while every window is hidden to the tray. */
  keep_in_dock: boolean;
  /** Moving to another drive: the originals go to the Trash ("trash", default) or stay ("keep"). */
  move_originals: "trash" | "keep";
  /** Office files have an Edit button (officeedit.ts). */
  edit_office: boolean;
  /** .csv / .tsv open as a sheet; off: as text. Both can be edited. */
  csv_as_sheet: boolean;
  /** Books scroll or turn pages: Settings → Opening files, and Layout under Aa in an open book. */
  book_layout: "scroll" | "pages";
  /** What the Dock icon's menu and the tray menu list (jumpmenu.rs). */
  jump_menu: JumpMenu;
};
/** `config::JumpMenu`: parts of the Dock / tray menus (recent folders off by default). */
export type JumpMenu = { windows: boolean; folders: boolean; recent: boolean };
/** Settings → Experimental (all off by default). Mirrors `Experimental` in config.rs. */
export type Experimental = {
  self_signed: boolean;
  bucket_policy: boolean;
  iphone: boolean;
  sync: boolean;
};

/** `config::Settings` — everything in config.json. */
export type Settings = { profiles: Profile[]; active: string; download_dir: string; general: General };

/** `provider::BucketInfo` — an entry of the bucket picker. */
export type BucketInfo = { name: string; region: string | null };

/** `iphone_backup::BackupInfo` — the backup an iPhone account reads (`iphone_backup_info`). */
export type IPhoneBackup = {
  date: number;
  size: number | null;
  encrypted: boolean;
  /** The last backup finished (else it was cut off: unplugged, cancelled, disk full…). */
  complete: boolean;
  running: boolean;
};

/** `iphone::DeviceInfo` — an iPhone / iPad usbmuxd sees (`iphone_devices`). */
export type IPhoneDevice = {
  udid: string;
  name: string;
  class: string;
  model: string;
  usb: boolean;
  trusted: boolean;
  /** `devices::DeviceInfo` (the Devices group): connected now, else only its backup is here. */
  connected?: boolean;
  /** When its backup here was made (Unix millis). */
  backup?: number | null;
};

/** `remote::SizeInfo` — result of `remote_size` / `local_size`. */
export type SizeInfo = { bytes: number; files: number; partial?: boolean };

/** `provider::Entry` — a row in either pane. `key` is the remote key/path (remote) or absolute path (local). */
export type Item = {
  key: string;
  name: string;
  size: number;
  modified: number | null;
  dir: boolean;
  /** UI-only: a folder whose `size` was computed (Σ, or automatic sizes; folders are listed as 0). */
  calc?: boolean;
  /** UI-only, search results: the folder it's in, relative to the folder searched (search.ts). */
  where?: string;
  /** UI-only: `size` is a lower bound (some subfolders were skipped, or a remote count stopped early). */
  partial?: boolean;
  /** UI-only: `size` is remembered (an earlier scan or calculation), not fresh. */
  stale?: boolean;
  /** UI-only: when a remembered remote `size` was calculated (ms). */
  sizeAt?: number;
  /** UI-only, local: an online-only cloud folder's mount point (the service); not counted (cloud.rs). */
  cloud?: string;
  /** UI-only, local: an online-only placeholder (its content downloads when opened). */
  online?: boolean;
  /** UI-only, local: hidden by the system or a dot name, listed because hidden files are shown (dimmed). */
  hidden?: boolean;
  /** UI-only, local: when it was created (Unix millis), for the Date created column. */
  created?: number;
  /** UI-only, local: kept only on the server by a sync pair (not on this disk; sync.ts). */
  ghost?: SyncCloudRow;
};

/** `compare::Diff` — result of `compare` (Compare dialog). */
export type Diff = {
  local_files: number;
  remote_files: number;
  only_local: { rel: string; size: number }[];
  only_remote: { rel: string; size: number }[];
  changed: { rel: string; local_size: number; remote_size: number; reason: "size" | "content" }[];
  junk: { rel: string; size: number }[];
  symlinks: { rel: string; size: number }[];
  same_verified: number;
  same_size: number;
  errors: string[];
};

/** `iphone::About` — the card under this computer's pane on a device (deviceinfo.ts). */
export type IPhoneAbout = {
  name: string;
  model: string;
  ios: string;
  total: number;
  available: number;
  battery: number | null;
  charging: boolean;
  usb: boolean;
};

/** `local::VolumeInfo` — the disk under the local pane's folder (storage bar). */
export type VolumeInfo = { name: string; total: number; available: number };

/** `scan::Totals` — a folder and everything below it. `skipped` > 0 = a lower bound. */
export type Totals = { bytes: number; files: number; dirs: number; skipped: number };

/** `sizes::DirSizes` — `folder_sizes` result and the `"dir-sizes"` event. */
export type DirSizes = {
  folder: string;
  sizes: (Totals & { path: string; stale?: boolean; cloud?: string })[];
  total: Totals | null;
  /** `total` is remembered from an earlier scan (shown until the scan refreshes it). */
  total_stale?: boolean;
  /** The folder is inside a cloud-synced folder (this service): no automatic sizes. */
  cloud?: string;
  scanning: boolean;
  /** The folder's own entries changed on disk: list it again. */
  relist: boolean;
};

/** `local::Crumb` */
export type Crumb = { name: string; path: string };

/** `local::LocalListing` */
/** `local::Drive`: one of this computer's disks. */
export type Drive = {
  name: string;
  path: string;
  kind: "internal" | "external" | "removable" | "network";
  total: number;
  available: number;
  /** It can be ejected from the folder tree (`eject_drive`). */
  eject: boolean;
};

export type LocalListing = {
  path: string;
  parent: string | null;
  crumbs: Crumb[];
  roots: Crumb[];
  /** This computer's disks (network shares too, kind "network", kept out of the drive lists). */
  drives: Drive[];
  entries: Item[];
  /** Online-only cloud folders' mount points here: key → service ("OneDrive"). */
  cloud: Record<string, string>;
  /** Online-only placeholders here (content not on this disk). */
  online: string[];
  /** Hidden entries here (dot names, macOS hidden flag, Windows Hidden attribute), when shown. */
  hidden: string[];
  /** When entries were created (Unix millis), where the disk keeps it: key → time. */
  created: Record<string, number>;
};

/** `jobs::JobEvent` — payload of the `"job"` event. */
export type JobEvent = {
  id: string;
  kind:
    | "up"
    | "down"
    | "copy"
    | "delete"
    | "move"
    | "dup"
    | "backup"
    | "zip"
    | "unzip"
    | "video"
    | "sync"
    | "lcopy"
    | "lmove"
    | "ldelete";
  label: string;
  /** Profile id of the remote account. */
  account: string;
  bucket: string;
  prefix: string;
  files_done: number;
  files_total: number;
  bytes_done: number;
  bytes_total: number;
  status: "running" | "done" | "error" | "cancelled";
  error: string | null;
  dest: string | null;
  /** Extractions, once done: what came out, a path here or a key; a folder ends in "/". */
  made?: string | null;
  /** Videos made smaller: waiting its turn, downloading, encoding, uploading; at the end the copy's size. */
  step?: "wait" | "get" | "make" | "put" | null;
  made_size?: number;
  local_dir: string | null;
  /** Copy jobs: where the files come from. */
  src_account: string | null;
  src_bucket: string | null;
  /** Uploads and copies: the folder the files come from (local path or source prefix). */
  src_dir: string | null;
  /** Paused from the UI (experimental resume). */
  paused: boolean;
};

export type SortBy = "name" | "size" | "modified" | "created";

/** A transfer that didn't finish last time (resume.rs `PendingJob`). */
export type PendingJob = { id: string; kind: "up" | "down"; label: string; bucket: string; prefix: string };

/** A two-way sync pair (sync.rs `Pair`). */
export type SyncPair = {
  id: string;
  name: string;
  local: string;
  account: string;
  bucket: string;
  prefix: string;
  enabled: boolean;
  on_change: boolean;
  /** Run when files change on the server (Nextcloud: Client Push, else its folder ETag every 30 s). */
  on_server: boolean;
  every_min: number;
  at: string[];
  /** Which way files go: both, this computer → server only, server → this computer only. */
  direction: "both" | "up" | "down";
  /** This computer → server only: files deleted or renamed here stay on the server (a backup). */
  keep_on_server: boolean;
  /** Names or `*`/`?` patterns never synced; with `/` they match the path from the top. */
  skip: string[];
  /** Choose what syncs: path inside the pair → where it lives (unlisted = "sync"). */
  modes: Record<string, SyncMode>;
};

/** Where a part of a sync pair lives: both sides, only on the server, only on this computer. */
export type SyncMode = "sync" | "server" | "local";

/** `sync::Version`: a copy a sync run put aside. */
export type SyncVersion = {
  id: string;
  rel: string;
  at: number;
  size: number;
  why: "replaced" | "deleted" | "conflict" | "only here";
  place: "here" | "server";
  file: string;
};

/** `sync::TreeRow`: a row of "Choose what syncs". */
/** `sync::Diff`: how the two folders of a pair compare (files). */
export type SyncDiff = {
  here: number;
  server: number;
  differ: number;
  same: number;
  here_bytes: number;
  server_bytes: number;
  /** Different files whose copy on this computer is the newer one. */
  here_newer: number;
};

export type SyncTreeRow = {
  name: string;
  rel: string;
  dir: boolean;
  /** How the two sides compare (a folder: everything inside it). */
  diff: SyncDiff;
  mode: SyncMode;
  set: boolean;
};

/** `sync::CloudRow`: something in a local folder that is kept only on the server (☁ row). */
export type SyncCloudRow = {
  key: string;
  name: string;
  size: number;
  modified: number | null;
  dir: boolean;
  pair: string;
  rel: string;
  account: string;
  bucket: string;
  remote_key: string;
};

/** A deletion waiting for the user: `side` is where it would happen. */
export type SyncPending = { rel: string; side: "local" | "remote"; size: number };

/** sync.rs `PairView`: a pair with its status. */
export type SyncPairView = SyncPair & {
  last: { at: number; text: string; ok: boolean } | null;
  pending: SyncPending[];
  running: boolean;
  /** How many versions are kept, and how many files are only on the server. */
  versions: number;
  cloud: number;
  /** Files in sync after the last run, files that failed, the last check (when, problems found). */
  files: number;
  issues: number;
  checked: number | null;
  check_problems: number;
  /** When a run last changed or failed something. */
  changed: number | null;
};

/** `sync::Issue`: a file the last runs couldn't sync (retried by later runs). */
export type SyncIssue = { rel: string; what: string; error: string; since: number; at: number; tries: number };

/** `sync::RunItem`: what a run did with one file. */
export type SyncRunItem = {
  rel: string;
  what:
    | "uploaded"
    | "downloaded"
    | "kept-here"
    | "kept-server"
    | "moved"
    | "deleted-server"
    | "deleted-here"
    | "removed-server"
    | "freed"
    | "same"
    | "waits"
    | "held"
    | "failed";
  detail?: string;
};

/** `sync::RunLog`: one run; `quiet` = runs with nothing to do folded into it since. */
export type SyncRun = {
  at: number;
  ms: number;
  full: boolean;
  ok: boolean;
  text: string;
  items: SyncRunItem[];
  more: number;
  quiet: number;
  quiet_at: number;
};

/** `sync::CheckItem`: something the last check found not in sync. */
export type SyncCheckItem = { rel: string; kind: "differs" | "failed" | "held" | "pending" | "busy"; detail: string };

/** `sync::Check`: the last full check (Verify). */
export type SyncCheck = {
  at: number;
  ms: number;
  in_sync: number;
  by_hash: number;
  by_stamp: number;
  only_server: number;
  only_here: number;
  one_way: number;
  problems: SyncCheckItem[];
  more: number;
};

/** `sync::Status`: a pair's detail view. */
export type SyncStatus = { files: number; issues: SyncIssue[]; runs: SyncRun[]; check: SyncCheck | null };

/** Settings → Opening files (config.rs `OpenInApp`). */
export interface OpenInApp {
  image: boolean;
  video: boolean;
  pdf: boolean;
  audio: boolean;
  text: boolean;
  book: boolean;
  archive: boolean;
  office: boolean;
}

/** What a picture or video says about itself (media.rs `media_info`, design F12). */
export type MediaInfo = {
  kind: "photo" | "video";
  width: number | null;
  height: number | null;
  taken: string | null;
  make: string | null;
  model: string | null;
  lens: string | null;
  focal: number | null;
  focal35: number | null;
  f_number: number | null;
  exposure: string | null;
  iso: number | null;
  flash: boolean | null;
  lat: number | null;
  lon: number | null;
  duration: number | null;
  fps: number | null;
  codec: string | null;
  bitrate: number | null;
  audio: string | null;
  hdr: boolean;
};
