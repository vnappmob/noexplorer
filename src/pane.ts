// One file list (local or remote): navigation, listing, sorting, filtering, selection, rendering.
// A Pane knows nothing about transfers/preview; it calls `paneHooks` for those (wired in main.ts).

import { applyColumns, colPrefs, shownCols, splitExt, type ColKey } from "./columns";
import { invoke } from "./ipc";
import { mark, watchScroll } from "./perf";
import { cachedOrDisk, list as listRemote, prefetch, sigOf } from "./listcache";
import { driveIcon, driveSpace, fileIconHtml, isMedia, placeOf, thumbKind } from "./files";
import { closeMenu, isMenuOpenFor, openMenu } from "./popover";
import { azureEndpoint } from "./providers";
import { icon } from "./icons";
import { app, DEVICE_ROOT, devicePlace, exp, isFsPath, parseDevicePlace, profileOf } from "./state";
import type { BucketInfo, Crumb, Drive, Item, LocalListing, Profile, SortBy, SyncCloudRow } from "./types";
import { DRIVES, esc, fail, fmtDate, fmtSize, plural, store, wkey } from "./util";

/** Row icon per file kind (files.ts `kindOf`). */

/** Rows kept in the DOM beyond the visible ones, on each side (see `drawRows`). */
const OVERSCAN = 15;
/** Grid view: grid rows kept beyond the visible ones. */
const GRID_OVERSCAN = 3;
/** Grid tile sizes in text sizes: Small · Medium · Large · Extra large = 96 · 132 · 180 · 256 px at 14 px. */
const TILE_K = [6.86, 9.4, 12.86, 18.3];
/** Gallery strip: a thumbnail's size in px, its range and default (design ref K12, resizable). */
export const STRIP = { min: 36, max: 120, def: 64 };
/** Gallery strip: tiles kept in the DOM beyond each edge. */
const STRIP_OVERSCAN = 8;
export const TILE_NAMES = ["Small", "Medium", "Large", "Extra large"];
export type ViewMode = "list" | "grid" | "gallery";

export const paneHooks = {
  /** Enter / double-click on a file. */
  openFile: (_p: Pane, _e: Item): void => {},
  /** Enter / double-click on a ☁ row (kept only on the server by a sync pair: sync.ts). */
  openGhost: (_p: Pane, _e: Item): void => {},
  /** A remote view was created (bind its DOM events and pickers: main.ts). */
  created: (_p: Pane): void => {},
  /** A remote view changed account, bucket or folder (persist the layout). */
  moved: (_p: Pane): void => {},
  /** After every listing (entries are fresh objects, so computed sizes must be re-applied). */
  listed: (_p: Pane): void => {},
  /** "Try again" on a remote view's error: reconnect the account (settings.ts loadBuckets). */
  retry: (_p: Pane): void => {},
  /** A listing succeeded (favorites star and Back, favorites.ts / history.ts). */
  visited: (_p: Pane): void => {},
  /** About to leave the current folder (Back keeps its scroll and selection, history.ts). */
  leaving: (_p: Pane): void => {},
  /** `up()` is about to open `parent` (Back restores it as it was left, history.ts). */
  goingUp: (_p: Pane, _parent: string): void => {},
  /** Grid view: tiles were (re)drawn; fill their thumbnails (thumbs.ts). */
  drawn: (_p: Pane): void => {},
  /** The selection or the listing changed (the gallery's big picture, gallery.ts). */
  selection: (_p: Pane): void => {},
  /** A folder row's sync badge: the top folder of a sync pair, with its state (sync.ts). */
  syncBadge: (_p: Pane, _e: Item): string => "",
  /** The crumbs were drawn: mark the levels that are sync pairs' folders (sync.ts). */
  crumbs: (_p: Pane): void => {},
};

/** The folder's total in the column header (P4, DESIGN.md §4.5): counted, counting, or a cloud folder. */
export type FolderTotal =
  | { bytes: number; files: number; approx?: boolean; title?: string }
  | { busy: true }
  | { cloud: string; title: string };

/** Online-only cloud folders' mount points seen in local listings: path → service ("OneDrive"). */
const cloudMounts = new Map<string, string>();
const normPath = (x: string) => x.replace(/\\/g, "/").replace(/\/+$/, "");

/** The "…" menu open now (P2): its pane and the levels' paths, so a drag can drop on its rows (dnd.ts). */
export const folded: { pane: Pane | null; ell: HTMLElement | null; paths: string[]; byDrag: boolean } = {
  pane: null,
  ell: null,
  paths: [],
  byDrag: false,
};
/** The "…" menu is the one open now (not another popover). */
export const foldedOpen = () => !!folded.ell && isMenuOpenFor(folded.ell);

/** "…" in the path bar: the folded levels, deepest first; choosing one goes there. */
export function openFolded(p: Pane, ell: HTMLElement, byDrag = false) {
  if (byDrag && isMenuOpenFor(ell)) return;
  const levels: [string, string][] = JSON.parse(ell.dataset.levels || "[]");
  openMenu(
    ell,
    levels.map(([name, path]) => ({
      label: name,
      sub: p.isRemote ? `${p.bucket}/${path}` : path,
      icon: "folder",
      run: () => p.go(path),
    })),
  );
  Object.assign(folded, { pane: p, ell, paths: levels.map((l) => l[1]), byDrag });
}

/** Closes the "…" menu a drag opened (the drag ended or moved away). */
export function closeFolded() {
  if (folded.byDrag && foldedOpen()) closeMenu();
  Object.assign(folded, { pane: null, ell: null, paths: [], byDrag: false });
}

/** Worst first: what "…" shows when several hidden levels are synced. */
const SYNC_RANK = ["k-err", "k-warn", "k-busy", "k-off", "k-ok"];

/** A search running or shown in a pane (search.ts / search.rs). */
export type Search = {
  id: string;
  query: string;
  root: string;
  running: boolean;
  dirs: number;
  files: number;
  skipped: number;
  capped: boolean;
  error: string | null;
};

/** Shown in a remote view's list instead of rows: an account being connected, or why it failed. */
export type Notice = { kind: "connecting" } | { kind: "error"; msg: string };

/** A listing slower than this gets the loading bar; faster ones would only flicker. */
const BUSY_AFTER = 150;

/** Items cut with ⌘X (clipboard.ts): dimmed in every pane until pasted or Esc (design F1). */
export const cutKeys = new Set<string>();

/** Remote files the system would hide (design F12): dot names, plus the files Windows and macOS
 *  leave in folders. Left out of the list unless ⌘⇧. / Ctrl+H shows hidden files, then dimmed. Remote
 *  storage has no hidden flag, so the name is all there is. */
const REMOTE_HIDDEN = new Set(["desktop.ini", "thumbs.db", "icon\r"]);
const hiddenName = (n: string) => n.startsWith(".") || REMOTE_HIDDEN.has(n.toLowerCase());
function shownRemote(list: Item[]): Item[] {
  if (!app.showHidden) return list.filter((e) => !hiddenName(e.name));
  for (const e of list) if (hiddenName(e.name)) e.hidden = true;
  return list;
}

export class Pane {
  readonly el: HTMLElement;
  readonly list: HTMLElement;
  /** The opposite pane (set by panes.ts). */
  other!: Pane;
  /** Remote: prefix ("" = bucket root, else ends with "/"). Local: absolute folder path. */
  cwd = "";
  /** Local only: parent folder, null at a filesystem root. */
  parent: string | null = null;
  crumbs: Crumb[] = [];
  /** Local only: Home, common folders, disks and volumes (the "This computer" menu). */
  roots: Crumb[] = [];
  /** Local pane: this computer's disks (`list_local`). */
  drives: Drive[] = [];
  /** Local pane: the drive the folder is on, which names this computer's tab. */
  drive = { name: "This computer", path: "", icon: "drive" };
  /** Everything in `cwd`. */
  entries: Item[] = [];
  /** Search results shown instead of the folder (search.ts); any normal load ends it. */
  search: Search | null = null;
  /** `entries` after filter + sort — what's on screen; row `data-i` indexes into this. */
  view: Item[] = [];
  selected = new Set<string>();
  /** Anchor row for shift-click / shift-arrow range selection. */
  anchor = -1;
  sortBy: SortBy;
  sortDir: number;
  /** Guards against out-of-order async listings. */
  private seq = 0;
  /** Remote views: the folder whose listing is on screen (a refresh of it skips the kept one). */
  private shownAt = "";
  /** The last load showed a kept listing (perf.ts). */
  private fromCache = false;
  /** Virtualized list: only rows near the viewport are in the DOM, inside `.rows`, which is as tall
   * as all of them (a width change, like dragging the splitter, would otherwise re-lay out every row
   * of a big folder). `rowH` is measured from a rendered row; `win` = [first, end) rows in the DOM. */
  private rowsEl: HTMLElement | null = null;
  private rowH = 0;
  /** Where the rows start inside the scrolling list (read in drawGrid / drawRows). */
  private boxTop = 0;
  private win: [number, number] = [0, 0];
  /** Local: the automatic size scan of this folder finished; folders still without a size were
   * skipped (other disk, private folder not opened yet) and show "—". Set by sizes.ts. */
  sizesSettled = false;
  /** The current folder's total for the column header (sizes.ts, remotesizes.ts, actions.ts calcSize). */
  total: FolderTotal | null = null;
  /** Σ is counting the selected folders. */
  countingSel = false;

  /** Remote views only: the account (profile id) and container this view shows (ADR-029). */
  account = "";
  bucket = "";
  /** Containers of `account` (the bucket picker). */
  buckets: BucketInfo[] = [];
  /** List, grid or gallery, per pane kind. */
  mode: ViewMode;
  /** Grid tile size, 0..3 = Small, Medium, Large, Extra large (per pane kind). */
  tile: number;
  /** Gallery: the strip's thumbnail size in px (per pane kind, dragged in gallery.ts). */
  stripPx: number;
  /** Grid view: tiles per row and a column's width in px (measured in `drawGrid`). */
  cols = 1;
  private cw = 0;
  /** Gallery: the big picture and details above the strip of tiles (gallery.ts fills it). */
  stage: HTMLElement | null = null;
  /** Gallery: files of this folder it leaves out (not pictures or videos), for the column header. */
  hiddenByGallery = 0;
  /** Gallery of a folder with no pictures but folders inside: the strip shows those folders (K14). */
  galleryFolders = false;
  /** Keys being deleted in the background: shown dimmed until the job ends (actions.ts). */
  pending = new Set<string>();
  /** Bumped on every account switch, so a slow answer for the previous account is dropped. */
  token = 0;
  notice: Notice | null = null;
  /** Remote views: this view's segment of the remote tab (panes.ts addView). */
  tab: HTMLElement | null = null;
  private busyTimer = 0;

  constructor(
    readonly kind: "local" | "remote",
    el: HTMLElement,
  ) {
    this.el = el;
    this.list = this.q(".list");
    // Screen readers: a list of files you can select several of.
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-multiselectable", "true");
    this.list.setAttribute("aria-label", kind === "local" ? "Files on this computer" : "Remote files");
    const m = store.get(`${kind}.view`);
    this.mode = m === "grid" || m === "gallery" ? m : "list";
    this.tile = Math.max(0, Math.min(3, Number(store.get(`${kind}.tile`) ?? 1) || 0));
    this.stripPx = clampStrip(Number(store.get(`${kind}.strip`)) || STRIP.def);
    this.sortBy = (store.get(`${kind}.sortBy`) as SortBy) || "name";
    this.sortDir = store.get(`${kind}.sortDir`) === "desc" ? -1 : 1;
    // Called straight from the events (no rAF: it pauses in covered windows); drawRows returns
    // early while the visible rows are already in the DOM.
    const redraw = () => this.drawRows();
    this.list.addEventListener("scroll", redraw, { passive: true });
    watchScroll(this.list, () => ({ side: this.kind, mode: this.mode, n: this.view.length }));
    new ResizeObserver(redraw).observe(this.list);
    // Long paths fold into "…" to fit (P2): measured again whenever the bar changes width.
    new ResizeObserver(() => this.fitCrumbs()).observe(this.q(".crumbs"));
    // Text size changes the row height.
    window.addEventListener("textsize", () => ((this.rowH = 0), this.drawRows(true)));
    // KB = 1000 or 1024 bytes changed: redraw sizes (the local pane re-lists for its totals too).
    window.addEventListener("sizeunits", () => (this.isRemote ? this.repaintRows() : this.load(true)));
    // Gallery of a folder with no pictures: its folders in the strip open on one click (K14, maintainer
    // 2026-12-12), unless the press was the start of a drag or picked more than one.
    let down: [number, number] | null = null;
    this.list.addEventListener("mousedown", (ev) => (down = [ev.clientX, ev.clientY]));
    this.list.addEventListener("click", (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-notice]");
      if (b?.dataset.notice === "retry") paneHooks.retry(this);
      else if (b?.dataset.notice === "top") this.go("");
      const cell = (ev.target as HTMLElement).closest<HTMLElement>(".row.cell[data-dir]");
      const still = down && Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) < 5;
      if (this.galleryFolders && cell && still && !(ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey))
        this.go(cell.dataset.dir!);
    });
  }

  /** Tiles are on screen: the grid, or the gallery's strip (the same grid, one row tall). */
  get isGrid() {
    return this.mode !== "list";
  }

  get isGallery() {
    return this.mode === "gallery";
  }

  /** Switches between list, grid and gallery, keeping the selection in view. */
  setMode(mode: ViewMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    store.set(`${this.kind}.view`, mode);
    this.rowH = 0;
    this.applyMode();
    this.render();
    const i = this.cursor();
    if (i >= 0) this.reveal(i);
  }

  /** Grid tile size (0..3); applies to the grid, the gallery's strip stays small. */
  setTile(t: number) {
    t = Math.max(0, Math.min(3, t));
    if (t === this.tile && this.mode === "grid") return;
    this.tile = t;
    store.set(`${this.kind}.tile`, String(t));
    if (this.mode !== "grid") return this.setMode("grid");
    this.rowH = 0;
    this.applyMode();
    this.drawRows(true);
    const i = this.cursor();
    if (i >= 0) this.reveal(i);
  }

  /** Gallery: the strip's thumbnail size in px; `save` keeps it (false while dragging). */
  setStrip(px: number, save = true) {
    px = clampStrip(px);
    if (save) store.set(`${this.kind}.strip`, String(px));
    if (px === this.stripPx) return;
    this.stripPx = px;
    if (!this.isGallery) return;
    this.rowH = 0;
    this.drawRows(true);
    const i = this.cursor();
    if (i >= 0) this.reveal(i);
  }

  /** Header buttons, list classes and the tile size follow the mode. */
  applyMode() {
    for (const m of ["list", "grid", "gallery"] as const) {
      const b = this.el.querySelector(`.view-${m}`);
      b?.classList.toggle("on", this.mode === m);
      b?.setAttribute("aria-pressed", String(this.mode === m));
    }
    this.list.classList.toggle("grid", this.isGrid);
    this.el.classList.toggle("grid-mode", this.isGrid);
    this.el.classList.toggle("gallery-mode", this.isGallery);
    this.list.style.setProperty("--tile-k", String(TILE_K[this.isGallery ? 0 : this.tile]));
    if (this.isGallery && !this.stage) {
      this.stage = document.createElement("div");
      this.stage.className = "stage";
      // Above the column header: the header sorts the strip of tiles below it.
      this.q(".cols").before(this.stage);
    }
    if (!this.isGallery) this.el.style.removeProperty("--strip");
    paneHooks.selection(this);
  }

  /** `.loading` on the pane (the bar under the column header), only for slow work. */
  setBusy(on: boolean) {
    clearTimeout(this.busyTimer);
    if (on) this.busyTimer = window.setTimeout(() => this.el.classList.add("loading"), BUSY_AFTER);
    else this.el.classList.remove("loading");
  }

  /** Account switch: drop the old account's rows at once and say what we're waiting for. */
  showConnecting() {
    this.entries = [];
    this.selected.clear();
    this.notice = { kind: "connecting" };
    this.render();
    this.setBusy(true);
  }

  /** Remote views: show why listing failed, with Try again (and Go to top in a subfolder). */
  showError(e: unknown) {
    this.entries = [];
    this.notice = { kind: "error", msg: String(e) };
    this.setBusy(false);
    this.render();
  }

  q<T extends HTMLElement = HTMLElement>(sel: string) {
    return this.el.querySelector(sel) as T;
  }

  /** Reads remote storage: a remote view, or this computer's pane while it shows an iPhone / iPad
   *  (drives.ts), which lists, copies and previews like a remote view. Which side a pane is on is
   *  `onRight`. */
  get isRemote() {
    return this.kind === "remote" || !!this.account;
  }

  /** The right-hand side (the remote views), whatever it shows. */
  get onRight() {
    return this.kind === "remote";
  }

  /** This computer's pane on an iPhone / iPad. */
  get onDevice() {
    return this.kind === "local" && !!this.account;
  }

  /** Where this computer's pane is, as tabs, windows and the saved layout keep it: a path, or a
   *  device's `::device/…` place. */
  get place() {
    return this.onDevice ? devicePlace(this.account, this.cwd) : this.cwd;
  }

  /** The place of row `key` here (a tab or window opened on it). */
  placeOf(key: string) {
    return this.onDevice ? devicePlace(this.account, key) : key;
  }

  /** This computer's pane: a device's place goes onto the device; a file-system path leaves it. */
  private resolvePlace() {
    if (this.kind !== "local") return;
    const dev = parseDevicePlace(this.cwd);
    if (dev) {
      this.account = dev.account;
      this.bucket = DEVICE_ROOT;
      this.cwd = dev.prefix;
    } else if (this.account && isFsPath(this.cwd)) {
      this.account = "";
      this.bucket = "";
      this.notice = null;
    }
  }

  /** Remote views: this view's account, or null when it has none (or it was removed). */
  profile(): Profile | null {
    return profileOf(this.account);
  }

  /** `account` + `bucket` for backend commands about this view. */
  where() {
    return { account: this.account || null, bucket: this.bucket };
  }

  /** Re-lists `cwd`. `keepSelection` keeps still-existing selected rows (used after refreshes). */
  async load(keepSelection = false): Promise<void> {
    if (this.search) this.endSearch();
    const seq = ++this.seq;
    const t0 = performance.now();
    this.fromCache = false;
    this.resolvePlace();
    if (this.kind === "local") this.el.classList.toggle("on-device", this.onDevice);
    this.setBusy(true);
    try {
      if (this.isRemote) await this.loadRemote(seq);
      else await this.loadLocal(seq);
      if (seq !== this.seq) return;
      this.notice = null;
    } catch (e) {
      if (seq !== this.seq) return;
      this.setBusy(false);
      // Remote: say what failed and let the user retry. Jumping to the root hid timeouts and made
      // a slow server look like a random folder change.
      if (this.isRemote) return this.showError(e);
      this.entries = [];
      if (this.cwd) {
        // Folder may have vanished (an unplugged disk): fall back to the parent. When the system
        // refused it (privacy settings, a cloud folder whose access was revoked), say so.
        const denied = /not permitted|permission denied|access is denied|os error (1|5|13)\)/i.test(String(e));
        if (denied) fail(deniedMessage(this.cwd, e));
        this.cwd = this.parent ?? "";
        return this.load();
      }
      fail(e);
    }
    this.setBusy(false);
    if (!keepSelection) {
      this.selected.clear();
      this.anchor = -1;
    } else {
      const keys = new Set(this.entries.map((e) => e.key));
      this.selected = new Set([...this.selected].filter((k) => keys.has(k)));
    }
    this.render();
    paneHooks.listed(this);
    paneHooks.visited(this);
    mark("nav", {
      side: this.kind,
      ms: performance.now() - t0,
      n: this.entries.length,
      cached: this.fromCache,
      mode: this.mode,
      account: this.isRemote ? this.account : undefined,
    });
  }

  private async loadRemote(seq: number) {
    paneHooks.moved(this);
    // On this computer's side a device is named like a drive: its name, a phone for its icon.
    const dev = this.onDevice ? this.profile()?.name || "iPhone" : "";
    if (this.onDevice) {
      this.drive = { name: dev, path: devicePlace(this.account), icon: "phone" };
      this.parent = null;
      this.el.classList.remove("drives-page");
      store.set(wkey("localPath"), this.place);
      // Started on a device (a restart, a tab): the folder tree still needs this
      // computer's disks and places, which only a listing of its own brings.
      if (!this.drives.length)
        void invoke<LocalListing>("list_local", { path: null, hidden: false }).then(
          (l) => {
            this.roots = l.roots;
            this.drives = l.drives ?? [];
          },
          () => {},
        );
    }
    this.crumbs = [{ name: dev || this.bucket || "—", path: "" }];
    let acc = "";
    for (const p of this.cwd.split("/").filter(Boolean)) {
      acc += p + "/";
      this.crumbs.push({ name: p, path: acc });
    }
    this.renderCrumbs();
    if (!this.bucket) {
      this.entries = [];
      return;
    }
    const w = { ...this.where(), prefix: this.cwd };
    const at = JSON.stringify(w);
    const shown = this.shownAt;
    // Opening another folder: a listing kept from before shows at once, and the server is asked
    // again right after (`revalidate`). A refresh of the folder on screen just asks the server.
    this.shownAt = at;
    // The server is asked at once: a kept listing's revalidation joins this request, and a disk
    // miss doesn't wait for the disk first.
    const net = listRemote(w);
    net.catch(() => {});
    const hit = at !== shown ? await cachedOrDisk(w) : null;
    if (seq !== this.seq) return;
    if (hit) {
      this.fromCache = true;
      this.entries = shownRemote(hit.items);
      setTimeout(() => void this.revalidate(seq, net, hit.sig));
      return;
    }
    this.q(".count").textContent = "· loading…";
    const list = await net;
    if (seq === this.seq) this.entries = shownRemote(list);
    // The way back up: Back and ⌘↑ show at once too.
    if (this.cwd) prefetch({ ...w, prefix: this.cwd.replace(/[^/]+\/$/, "") });
  }

  /** After showing a kept listing: the server's answer replaces it if anything changed. */
  private async revalidate(seq: number, net: Promise<Item[]>, sig: string) {
    let list: Item[];
    try {
      list = await net;
    } catch {
      return; // the kept listing stays; the next visit or ⌘R asks again
    }
    if (seq !== this.seq || sigOf(list) === sig) return;
    this.entries = shownRemote(list);
    const keys = new Set(this.entries.map((e) => e.key));
    this.selected = new Set([...this.selected].filter((k) => keys.has(k)));
    this.render();
    paneHooks.listed(this);
  }

  private async loadLocal(seq: number) {
    this.sizesSettled = false;
    const l = await invoke<LocalListing>("list_local", { path: this.cwd || null, hidden: app.showHidden });
    if (seq !== this.seq) return;
    this.cwd = l.path;
    this.parent = l.parent;
    this.crumbs = l.crumbs;
    this.entries = l.entries;
    const online = new Set(l.online);
    const hidden = new Set(l.hidden);
    for (const e of this.entries) {
      if (hidden.has(e.key)) e.hidden = true;
      if (l.created?.[e.key]) e.created = l.created[e.key];
      if (l.cloud[e.key]) ((e.cloud = l.cloud[e.key]), cloudMounts.set(normPath(e.key), e.cloud));
      if (online.has(e.key)) e.online = true;
    }
    // Sync pairs: what this folder keeps only on the server shows as ☁ rows (sync.rs `sync_cloud`).
    if (exp("sync")) {
      const ghosts = await invoke<SyncCloudRow[]>("sync_cloud", { path: l.path }).catch(() => []);
      if (seq !== this.seq) return;
      for (const g of ghosts)
        this.entries.push({
          key: g.key,
          name: g.name,
          size: g.size,
          modified: g.modified,
          dir: g.dir,
          online: true,
          calc: g.dir,
          ghost: g,
        });
    }
    store.set(wkey("localPath"), this.cwd);
    this.roots = l.roots;
    this.drives = l.drives ?? [];
    // The tab is named after the drive we're on, as a remote tab is after its account: the longest
    // disk or online-only cloud root above the folder ("Macintosh HD", "T7 Shield", "OneDrive").
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
    const here = norm(this.cwd);
    const under = (p: string) => here === norm(p) || here.startsWith(norm(p) + "/") || norm(p) === "";
    const cloud = l.roots
      .filter((r) => placeOf(r).cloud)
      .map((r) => ({ name: placeOf(r).label, path: r.path, icon: "cloud" }));
    const disks = this.drives.map((d) => ({ name: d.name, path: d.path, icon: driveIcon(d) }));
    const at = [...cloud, ...disks].filter((d) => under(d.path)).sort((a, b) => b.path.length - a.path.length)[0];
    this.el.classList.toggle("drives-page", this.atDrives);
    this.drive =
      this.cwd === DRIVES
        ? { name: "This PC", path: DRIVES, icon: "drive" }
        : (at ?? { name: "This computer", path: "", icon: "drive" });
    this.renderCrumbs();
  }

  /** Windows' page of drives (This PC): its rows are drives. */
  get atDrives() {
    return !this.isRemote && this.cwd === DRIVES;
  }

  /** A folder row's icon: on the page of drives, the drive's own. */
  dirIcon(key = "") {
    const d = this.atDrives && this.drives.find((x) => x.path === key);
    return d ? driveIcon(d) : this.atDrives ? "drive" : "folder";
  }

  /** Full location of `cwd`: an absolute local path, `s3://bucket/prefix`, or a WebDAV URL. */
  fullPath() {
    if (!this.isRemote) return this.cwd;
    const p = this.profile();
    if (!this.bucket || !p) return "";
    const base = p.endpoint.replace(/\/+$/, "");
    if (p.kind === "nextcloud") return `${base}/remote.php/dav/files/${encodeURIComponent(p.access_key)}/${this.cwd}`;
    if (p.kind === "webdav") return `${base}/${this.cwd}`;
    if (p.kind === "onedrive") return `onedrive://${this.cwd}`;
    if (p.kind === "azure") return `${azureEndpoint(p)}/${this.bucket}/${this.cwd}`;
    if (p.kind === "sftp") return `${base}/${this.cwd}`;
    if (p.kind === "iphone") return `iphone://${this.cwd}`;
    return `s3://${this.bucket}/${this.cwd}`;
  }

  go(path: string, keepSelection = false, noteLeaving = true) {
    if (noteLeaving) paneHooks.leaving(this);
    this.cwd = path;
    this.q<HTMLInputElement>(".filter").value = "";
    this.list.scrollTop = this.list.scrollLeft = 0;
    return this.load(keepSelection);
  }

  /** Leaves search results (stopping a search still running); the caller lists the folder. */
  endSearch() {
    if (this.search?.running) invoke("cancel_search", { id: this.search.id }).catch(() => {});
    this.search = null;
    this.el.querySelector(".search-bar")?.remove();
  }

  /** Shows/hides the filter box in the header (⌘F, the magnifier button); hiding clears it. */
  toggleFilter(on: boolean) {
    const f = this.q<HTMLInputElement>(".filter");
    f.hidden = !on;
    this.q(".filter-btn").classList.toggle("on", on);
    if (on) f.focus();
    else if (f.value) {
      f.value = "";
      this.render();
    }
  }

  /** Goes to the parent folder and re-selects the folder we came out of. */
  up() {
    if (this.isRemote) {
      if (!this.cwd) return;
      const parts = this.cwd.split("/").filter(Boolean);
      parts.pop();
      this.goUpTo(parts.length ? parts.join("/") + "/" : "");
    } else if (this.parent) {
      this.goUpTo(this.parent);
    }
  }

  /** Opens `parent` with the folder we came out of selected (Back may restore more, history.ts). */
  private goUpTo(parent: string) {
    paneHooks.leaving(this); // before the selection changes below
    paneHooks.goingUp(this, parent);
    this.selected = new Set([this.cwd]);
    this.go(parent, true, false);
  }

  /** Path bar row: one button per folder level (click = go there, drop target while dragging). The bar
   * holds only navigation (DESIGN.md §4, P1): Back, the tree, the crumbs and ★. */
  renderCrumbs() {
    const el = this.q(".crumbs");
    const sep = `<span class="crumb-sep">${icon("chevRight")}</span>`;
    // An online-only cloud folder (OneDrive, iCloud Drive…) shows a cloud before its name (P3): not a
    // state, just where its files live. Known from the Places' Cloud group and from listings.
    const clouds = new Map(this.roots.filter((r) => placeOf(r).cloud).map((r) => [normPath(r.path), placeOf(r).label]));
    const cloud = (path: string) =>
      this.isRemote ? "" : (clouds.get(normPath(path)) ?? cloudMounts.get(normPath(path)) ?? "");
    el.innerHTML = this.crumbs
      .map((c, i) => {
        const last = i === this.crumbs.length - 1 ? " last" : "";
        // The filesystem root ("/", "C:\\", or unnamed) reads better as a disk icon.
        // A remote's top is ⌂: the bucket box before the path bar (or the account's tab) names it (v2).
        // Expanded with the side tree (which lists the buckets), the bucket box goes and its name
        // leads the crumbs instead (styles.css .has-buckets.with-tree).
        const label =
          this.isRemote && i === 0
            ? `<span class="c-home">${icon("home")}</span><span class="c-bucket"><span class="c-bi">${icon("bucket")}</span><span class="ct">${esc(c.name)}</span></span>`
            : !this.isRemote && i === 0 && (!c.name.trim() || /^([/\\]|[A-Za-z]:[\\/]?)$/.test(c.name))
              ? icon("drive")
              : `${cloud(c.path) ? `<span class="cl">${icon("cloud")}</span>` : ""}<span class="ct">${esc(c.name)}</span>`;
        const tip = cloud(c.path) ? `${c.path} · ${cloud(c.path)}: online-only cloud folder` : c.path || c.name;
        return `${i ? sep : ""}<button class="crumb${last}" data-p="${esc(c.path)}" title="${esc(tip)}">${label}</button>`;
      })
      .join("");
    // ↑ opens the folder tree (useful at the top too, tree.ts); ← goes up (history.ts).
    this.q<HTMLButtonElement>(".back").disabled = this.isRemote ? !this.cwd : !this.parent;
    this.total = null; // a new folder: its total comes from sizes.ts / remotesizes.ts / Σ
    this.countingSel = false;
    paneHooks.crumbs(this);
    this.fitCrumbs();
  }

  /**
   * Folds a path that doesn't fit (P2, DESIGN.md §4.3), stopping as soon as it fits:
   * 1 · middle levels go into "…", nearest the root first; 2 · a remote root becomes its bucket icon;
   * 3 · the parent goes into "…" too; 4 · ★ hides unless the folder is a favorite; 5 · the tree button
   * hides. The root, the current folder and Back always stay; the current folder's name is cut last.
   */
  fitCrumbs() {
    const el = this.q(".crumbs");
    if (el.hidden !== false || !el.isConnected) return;
    const bar = this.q(".pathbar");
    el.querySelectorAll(".crumb.ell, .ell-sep").forEach((x) => x.remove());
    const crumbs = [...el.querySelectorAll<HTMLElement>(".crumb[data-p]")];
    const seps = [...el.querySelectorAll<HTMLElement>(".crumb-sep")];
    crumbs.forEach((c) => (c.hidden = false));
    seps.forEach((x) => (x.hidden = false));
    bar.classList.remove("no-star", "no-tree");
    const root = crumbs[0];
    if (root && this.isRemote && root.dataset.label) ((root.innerHTML = root.dataset.label), delete root.dataset.label);
    el.classList.add("fitting"); // the current crumb doesn't shrink while measuring
    const over = () => el.scrollWidth > el.clientWidth + 1;
    const n = crumbs.length;
    let hidden = 0; // levels 1..hidden are folded
    const ell = document.createElement("button");
    ell.className = "crumb ell";
    ell.textContent = "…";
    ell.setAttribute("aria-haspopup", "menu");
    const fold = (k: number) => {
      hidden = k;
      for (let i = 1; i < n - 1; i++) {
        crumbs[i].hidden = i <= k;
        seps[i - 1].hidden = i <= k;
      }
      if (k && !ell.isConnected) {
        const sep = seps[0].cloneNode(true) as HTMLElement;
        sep.classList.add("ell-sep");
        root.after(sep, ell);
      }
    };
    // Steps 1 and 3: everything between the root and the parent, then the parent too.
    for (let k = 1; over() && k <= n - 3; k++) fold(k);
    if (over() && this.isRemote && root && n > 1 && !root.dataset.label && root.querySelector(".ct")) {
      root.dataset.label = root.innerHTML; // step 2
      root.innerHTML = icon("bucket");
    }
    if (over() && n > 2) fold(n - 2);
    if (over() && !this.q(".fav-btn").classList.contains("on")) bar.classList.add("no-star");
    if (over()) bar.classList.add("no-tree");
    el.classList.remove("fitting");
    if (!hidden) return;
    const gone = crumbs.slice(1, hidden + 1);
    ell.title = gone.map((c) => c.textContent).join(" › ");
    ell.dataset.levels = JSON.stringify(gone.map((c) => [c.textContent, c.dataset.p]).reverse());
    // A synced level folded away: "…" carries the worst state among them (P6).
    const k = SYNC_RANK.find((r) => gone.some((c) => c.classList.contains(r)));
    if (k) ell.classList.add("synced", k);
  }

  render() {
    const t = performance.now();
    this.renderNow();
    paneHooks.selection(this);
    mark("render", { side: this.kind, mode: this.mode, n: this.view.length, ms: performance.now() - t });
  }

  /** Sorts items the way this pane shows them: folders first, then the chosen column. */
  order(items: Item[]): Item[] {
    const { sortBy, sortDir } = this;
    // This PC keeps the system's order (C:, D:, E:…), as Explorer does.
    if (this.atDrives) {
      const at = new Map(this.drives.map((d, i) => [d.path, i]));
      return items.sort((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0));
    }
    return items.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1; // folders first
      let r = 0;
      if (sortBy === "size") r = a.size - b.size;
      else if (sortBy === "modified") r = (a.modified ?? 0) - (b.modified ?? 0);
      else if (sortBy === "created") r = (a.created ?? 0) - (b.created ?? 0);
      if (r === 0) r = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      return r * sortDir;
    });
  }

  private renderNow() {
    // Search results are already the matches: the box holds the query, not a filter.
    const q = this.search ? "" : this.q<HTMLInputElement>(".filter").value.trim().toLowerCase();
    // The gallery shows pictures and videos only (design ref K12, 2026-12-08); folders are reached
    // through the tree or the folder tile at the start of its strip (gallerynav.ts). A folder with no
    // pictures shows its folders in the strip instead (K14).
    const match = (e: Item) => !q || e.name.toLowerCase().includes(q);
    const media = this.isGallery ? this.entries.filter((e) => match(e) && isMedia(e)) : [];
    this.galleryFolders =
      this.isGallery && !media.length && !this.search && this.entries.some((e) => e.dir && match(e));
    this.view = !this.isGallery
      ? this.entries.filter(match)
      : this.galleryFolders
        ? this.entries.filter((e) => e.dir && match(e))
        : media;
    this.el.classList.toggle("gallery-folders", this.galleryFolders);
    this.hiddenByGallery = this.isGallery ? this.entries.filter((e) => !e.dir && !isMedia(e)).length : 0;
    const { sortBy, sortDir } = this;
    this.order(this.view);
    applyColumns(this);
    this.el.querySelectorAll<HTMLElement>(".cols [data-sort]").forEach((s) => {
      s.classList.toggle("asc", s.dataset.sort === sortBy && sortDir > 0);
      s.classList.toggle("desc", s.dataset.sort === sortBy && sortDir < 0);
    });

    this.rowsEl = null;
    const n = this.isRemote ? this.notice : null;
    // Gallery of a folder with no pictures: the stage shows its folders instead, the strip goes.
    this.el.classList.toggle(
      "gallery-empty",
      this.isGallery && !n && !this.search && !q && !this.view.length && this.entries.length > 0,
    );
    const p = this.isRemote ? this.profile() : null;
    if (n && p) {
      const host =
        p.kind === "onedrive"
          ? "onedrive.live.com"
          : p.kind === "iphone"
            ? "by cable"
            : (p.kind === "azure" ? azureEndpoint(p) : p.endpoint).replace(/^https?:\/\//, "").replace(/\/+$/, "") ||
              "Amazon S3";
      this.list.innerHTML =
        n.kind === "connecting"
          ? `<div class="empty notice"><span class="spin" aria-hidden="true"></span><b>Connecting to ${esc(p.name)}…</b>${esc(host)}</div>`
          : `<div class="empty notice err"><b>Couldn’t open ${this.cwd ? "this folder" : esc(p.name)}</b><span class="msg">${esc(n.msg)}</span>
             <span class="actions"><button data-notice="retry" class="primary">Try again</button>${this.cwd ? `<button data-notice="top">Go to top</button>` : ""}</span></div>`;
    } else if (this.isRemote && !p) {
      this.list.innerHTML = `<div class="empty"><b>No remote account yet</b>Click the account button above to add S3, Nextcloud or WebDAV storage.</div>`;
    } else if (!this.view.length) {
      const hint = this.isRemote
        ? "Drag files here from the left pane or from Finder / Explorer to upload."
        : "Drag files here from the bucket to download.";
      const s = this.search;
      this.list.innerHTML = s
        ? `<div class="empty">${s.running ? `<span class="spin" aria-hidden="true"></span><b>Searching…</b>` : `<b>No matches</b>Nothing named like “${esc(s.query)}” in this folder or below.`}</div>`
        : `<div class="empty">${q ? "<b>No matches</b>" : `<b>Empty folder</b>${hint}`}</div>`;
    } else {
      // Keep the scroll position (re-sorts, refreshes, sizes arriving); go() resets it itself.
      const keep = this.list.scrollTop;
      const keepX = this.list.scrollLeft;
      this.list.innerHTML = `<div class="rows"></div>`;
      this.rowsEl = this.list.firstElementChild as HTMLElement;
      if (this.rowH && !this.isGallery) this.rowsEl.style.height = `${this.view.length * this.rowH}px`;
      this.list.scrollTop = keep;
      this.drawRows(true);
      // Gallery: `.rows` has its width now, so the strip can go back to where it was.
      if (this.isGallery && keepX) ((this.list.scrollLeft = keepX), this.drawRows());
    }
    this.updateStatus();
    this.el.dispatchEvent(new Event("panechange", { bubbles: true }));
  }

  /** Redraws the rows in place (new sizes) without re-sorting. */
  repaintRows() {
    if (this.rowsEl) this.drawRows(true);
    this.updateStatus();
  }

  /** A row's icon. Cloud mount points (OneDrive, Google Drive, iCloud Drive…) get a cloud; online-only
   * files and folders keep their own icon with a small cloud: they aren't on this disk yet. */
  private iconHtml(e: Item, svg: string) {
    // A sync pair's top folder, here or on the server, wears its pair's state (sync.ts).
    const sync = e.dir && !e.ghost ? paneHooks.syncBadge(this, e) : "";
    if (e.cloud && e.dir)
      return `<span class="ico dir cloud${sync ? " synced" : ""}" title="${esc(`${e.cloud}: online-only cloud folder`)}">${icon("cloud")}${sync}</span>`;
    const badge =
      sync ||
      (e.online ? `<i class="ico-online" title="Online only: downloads when you open it">${icon("cloud")}</i>` : "");
    return `<span class="ico${e.dir ? " dir" : ""}${e.online ? " online" : ""}${sync ? " synced" : ""}">${svg}${badge}</span>`;
  }

  private rowHtml(i: number) {
    const e = this.view[i];
    // This PC: how full each drive is, in place of size and date (design W6).
    const d = this.atDrives && this.drives.find((x) => x.path === e.key);
    if (d) {
      const u = d.total > 0 ? Math.max(0, d.total - d.available) / d.total : 0;
      return `<div class="row${this.selected.has(e.key) ? " sel" : ""}" role="option" aria-selected="${this.selected.has(e.key)}" data-i="${i}" data-dir="${esc(e.key)}" title="${esc(d.path)}">
      <span class="name">${this.iconHtml(e, icon(driveIcon(d)))}<span>${esc(e.name)}</span></span>
      <span class="space"><span class="drive-meter${u > 0.8 ? " full" : ""}"><i style="width:${Math.round(u * 100)}%"></i></span><span>${esc(driveSpace(d, fmtSize))}</span></span>
    </div>`;
    }
    const known = !e.dir || e.calc;
    const skipped = !known && !e.cloud && this.sizesSettled;
    const size = e.cloud
      ? "☁"
      : known
        ? (e.partial && this.isRemote ? "≥ " : "") + fmtSize(e.size)
        : skipped
          ? "—"
          : "";
    const title = e.cloud
      ? `Synced by ${e.cloud}: not counted (its files live in the cloud, and scanning can download them or need permission). Open it and press Σ to count it.`
      : skipped
        ? "Not scanned automatically (another disk, or a private folder you haven’t opened yet). Click Σ to scan it."
        : e.stale
          ? e.sizeAt
            ? `Calculated ${ago(e.sizeAt)}. Σ calculates it again.`
            : "From the last scan; updating…"
          : e.partial
            ? this.isRemote
              ? "Stopped counting at a very large number of files: at least this much. Σ counts everything."
              : "Some folders inside were skipped. Click Σ to include them."
            : "";
    const [stem, ext] = colPrefs(this.kind).ext ? splitExt(e.name, e.dir) : [e.name, ""];
    const cells: Record<ColKey, string> = {
      modified: `<span class="date">${fmtDate(e.modified)}</span>`,
      created: `<span class="date created">${fmtDate(e.created ?? null)}</span>`,
      size: `<span class="size${e.calc ? " calc" : ""}${e.stale ? " stale" : ""}"${title ? ` title="${esc(title)}"` : ""}>${size}</span>`,
    };
    return `<div class="row${this.selected.has(e.key) ? " sel" : ""}${this.pending.has(e.key) ? " deleting" : ""}${cutKeys.has(e.key) ? " cut" : ""}${e.ghost ? " ghost" : ""}${e.hidden ? " dim" : ""}" role="option" aria-selected="${this.selected.has(e.key)}" data-i="${i}"${e.dir ? ` data-dir="${esc(e.key)}"` : ""}${ext ? ` title="${esc(e.name)}"` : ""}>
      <span class="name">${this.iconHtml(e, e.dir ? icon(this.dirIcon(e.key)) : fileIconHtml(e.name))}<span>${esc(stem)}</span>${ext ? `<span class="ext">${esc(ext)}</span>` : ""}${e.cloud ? `<span class="cloud-tag">☁ ${esc(e.cloud)}</span>` : ""}${e.where !== undefined ? `<span class="where" title="${esc(e.where)}">${esc(e.where || "·")}</span>` : ""}</span>
      ${shownCols(this)
        .map((k) => cells[k])
        .join("")}
    </div>`;
  }

  /** Grid view tile: same `.row` element (selection, drag & drop, menus work unchanged). */
  private cellHtml(i: number) {
    const e = this.view[i];
    const k = e.dir ? "" : thumbKind(e.name);
    // A book's cover is a picture like the others to thumbs.ts.
    const thumb =
      k === "image" || k === "video" || k === "book"
        ? ` data-thumb="${k === "video" ? k : "image"}"${k === "book" ? " data-book" : ""}`
        : "";
    const [stem, ext] = colPrefs(this.kind).ext && !this.isGallery ? splitExt(e.name, e.dir) : [e.name, ""];
    return `<div class="row cell${this.selected.has(e.key) ? " sel" : ""}${this.pending.has(e.key) ? " deleting" : ""}${cutKeys.has(e.key) ? " cut" : ""}${e.ghost ? " ghost" : ""}${e.hidden ? " dim" : ""}" role="option" aria-selected="${this.selected.has(e.key)}" data-i="${i}"${e.dir ? ` data-dir="${esc(e.key)}"` : ""}${thumb}${this.isGallery ? ` title="${esc(e.name)}"` : ""}>
      <span class="tile">${this.iconHtml(e, e.dir ? icon(this.dirIcon(e.key)) : fileIconHtml(e.name))}${ext && !this.isGallery ? `<span class="ext">${esc(ext)}</span>` : ""}</span>
      <span class="cname" title="${esc(e.name)}">${esc(stem)}</span>
      <span class="csize">${e.dir ? (e.calc ? fmtSize(e.size) : "") : fmtSize(e.size)}</span>
    </div>`;
  }

  /** Grid view: like `drawRows`, by rows of `cols` tiles. */
  private drawGrid(force: boolean) {
    if (this.isGallery) return this.drawStrip(force);
    const box = this.rowsEl!;
    const n = this.view.length;
    box.style.width = box.style.paddingLeft = "";
    // The smallest tile width: the text size times the tile size (`--cell` in styles.css says the same).
    const fs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--fs")) || 14;
    const cell = fs * TILE_K[this.tile];
    // Tiles fill `.rows` minus its 8 px inline padding; each column is as wide as the tiles are tall.
    const inner = Math.max(cell, box.clientWidth - 16);
    const cols = Math.max(1, Math.floor(inner / cell));
    const cw = Math.floor((inner / cols) * 10) / 10;
    if (cols !== this.cols) ((this.cols = cols), (force = true));
    if (cw !== this.cw) ((this.cw = cw), (this.rowH = 0));
    box.style.setProperty("--cols", String(cols));
    box.style.setProperty("--cw", `${cw}px`);
    if (!this.rowH) {
      box.innerHTML = this.cellHtml(0);
      this.rowH = box.firstElementChild!.getBoundingClientRect().height || cell;
      force = true;
    }
    const h = this.rowH;
    const rows = Math.ceil(n / cols);
    this.boxTop = box.offsetTop;
    const top = this.list.scrollTop - this.boxTop;
    const first = Math.max(0, Math.floor(top / h));
    const end = Math.min(rows, Math.ceil((top + this.list.clientHeight) / h));
    if (!force && first * cols >= this.win[0] && Math.min(n, end * cols) <= this.win[1]) return;
    const a = Math.max(0, first - GRID_OVERSCAN) * cols;
    const b = Math.min(n, (end + GRID_OVERSCAN) * cols);
    this.win = [a, b];
    box.style.height = `${rows * h}px`;
    box.style.paddingTop = `${(a / cols) * h}px`;
    let html = "";
    for (let i = a; i < b; i++) html += this.cellHtml(i);
    box.innerHTML = html;
    this.placeEditor();
    paneHooks.drawn(this);
  }

  /** Gallery: the folder's tiles in one row that scrolls sideways (design ref K12, 2026-12-08), only
   * the tiles near the visible part in the DOM, like `drawRows`. `.rows` is as wide as all of them;
   * its left padding stands for the tiles before the window. Tiles are `stripPx` + the cell's padding. */
  private drawStrip(force: boolean) {
    const box = this.rowsEl!;
    const n = this.view.length;
    const l = this.list;
    const cw = this.stripPx + 12;
    if (cw !== this.cw) ((this.cw = cw), (this.rowH = 0));
    this.cols = 1; // ↑ ↓ step one file, like ← →
    this.el.style.setProperty("--stile", `${this.stripPx}px`); // the pinned folder tile matches a thumbnail
    box.style.setProperty("--cw", `${cw}px`);
    box.style.height = box.style.paddingTop = "";
    if (!this.rowH) {
      box.style.setProperty("--cols", "1");
      box.innerHTML = this.cellHtml(0);
      this.rowH = box.firstElementChild!.getBoundingClientRect().height || cw;
      force = true;
      // One row tall, plus room for a scrollbar that doesn't overlay.
      this.el.style.setProperty(
        "--strip",
        `${Math.ceil(this.rowH + box.offsetTop + (l.offsetHeight - l.clientHeight) + 6)}px`,
      );
    }
    this.boxTop = box.offsetTop;
    const first = Math.max(0, Math.floor((l.scrollLeft - 8) / cw));
    const end = Math.min(n, Math.ceil((l.scrollLeft + l.clientWidth) / cw));
    if (!force && first >= this.win[0] && end <= this.win[1]) return;
    const a = Math.max(0, first - STRIP_OVERSCAN);
    const b = Math.min(n, end + STRIP_OVERSCAN);
    this.win = [a, b];
    box.style.width = `${n * cw + 16}px`;
    box.style.paddingLeft = `${8 + a * cw}px`;
    box.style.setProperty("--cols", String(Math.max(1, b - a)));
    let html = "";
    for (let i = a; i < b; i++) html += this.cellHtml(i);
    box.innerHTML = html;
    this.placeEditor();
    paneHooks.drawn(this);
  }

  /** Puts the rows around the viewport in the DOM. Skipped while the visible rows are already
   * there, so scrolling rebuilds the window only every ~OVERSCAN rows. `force` = rows changed. */
  private drawRows(force = false) {
    const box = this.rowsEl;
    if (!box) return;
    if (this.isGrid) return this.drawGrid(force);
    const n = this.view.length;
    if (!this.rowH) {
      box.innerHTML = this.rowHtml(0);
      this.rowH = box.firstElementChild!.getBoundingClientRect().height || 36;
      force = true;
    }
    const h = this.rowH;
    const top = this.list.scrollTop - box.offsetTop;
    const first = Math.max(0, Math.floor(top / h));
    const end = Math.min(n, Math.ceil((top + this.list.clientHeight) / h));
    if (!force && first >= this.win[0] && end <= this.win[1]) return;
    const a = Math.max(0, first - OVERSCAN);
    const b = Math.min(n, end + OVERSCAN);
    this.win = [a, b];
    box.style.height = `${n * h}px`;
    box.style.paddingTop = `${a * h}px`;
    let html = "";
    for (let i = a; i < b; i++) html += this.rowHtml(i);
    box.innerHTML = html;
    this.placeEditor();
  }

  /** The view indexes on screen now and the one in the middle, without touching layout (thumbs.ts
   * ranks loads by it on every finished one). */
  onScreen(): { first: number; last: number; mid: number } {
    if (this.isGallery) {
      const w = this.cw || 1;
      const first = Math.max(0, Math.floor((this.list.scrollLeft - 8) / w));
      const last = Math.ceil((this.list.scrollLeft + this.list.clientWidth) / w) - 1;
      return { first, last, mid: (first + last) / 2 };
    }
    const h = this.rowH || 1;
    const per = this.isGrid ? this.cols : 1;
    const top = this.list.scrollTop - this.boxTop;
    const first = Math.max(0, Math.floor(top / h)) * per;
    const last = Math.ceil((top + this.list.clientHeight) / h) * per - 1;
    return { first, last, mid: (first + last) / 2 };
  }

  /** Scrolls row `i` into view (it may not be in the DOM yet). */
  private reveal(i: number) {
    if (!this.rowsEl || !this.rowH) return;
    const l = this.list;
    if (this.isGallery) {
      // The strip scrolls sideways just enough to show the tile, with a little of the next one.
      const x = 8 + i * this.cw;
      const pad = this.cw / 2;
      if (x - pad < l.scrollLeft) l.scrollLeft = x - pad;
      else if (x + this.cw + pad > l.scrollLeft + l.clientWidth) l.scrollLeft = x + this.cw + pad - l.clientWidth;
      return this.drawRows();
    }
    const top = this.rowsEl.offsetTop + (this.isGrid ? Math.floor(i / this.cols) : i) * this.rowH;
    if (top < l.scrollTop) l.scrollTop = top;
    else if (top + this.rowH > l.scrollTop + l.clientHeight) l.scrollTop = top + this.rowH - l.clientHeight;
    this.drawRows();
  }

  /** Rows (grid: tiles) that a box in the list's scroll coordinates touches, by geometry, so rows
   * outside the DOM count too (marquee.ts). Returns indices into `view`, in order. */
  hitBox(x0: number, y0: number, x1: number, y1: number): number[] {
    const box = this.rowsEl;
    const n = this.view.length;
    const h = this.rowH;
    if (!box || !h || !n) return [];
    if (this.isGallery) {
      // One row: what the box spans sideways, if it reaches the row at all.
      if (y1 < box.offsetTop || y0 > box.offsetTop + h) return [];
      const c0 = Math.max(0, Math.floor((x0 - 8) / this.cw));
      const c1 = Math.min(n - 1, Math.ceil((x1 - 8) / this.cw) - 1);
      const out: number[] = [];
      for (let c = c0; c <= c1; c++) out.push(c);
      return out;
    }
    const rows = this.isGrid ? Math.ceil(n / this.cols) : n;
    const r0 = Math.max(0, Math.floor((y0 - box.offsetTop) / h));
    const r1 = Math.min(rows - 1, Math.ceil((y1 - box.offsetTop) / h) - 1);
    if (r1 < r0) return [];
    const out: number[] = [];
    if (!this.isGrid) {
      for (let r = r0; r <= r1; r++) out.push(r);
      return out;
    }
    // Tiles fill `.rows` minus its 8 px inline padding (styles.css `.list.grid .rows`), no gaps.
    const left = box.offsetLeft + 8;
    const w = (box.clientWidth - 16) / this.cols;
    const c0 = Math.max(0, Math.floor((x0 - left) / w));
    const c1 = Math.min(this.cols - 1, Math.ceil((x1 - left) / w) - 1);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        const i = r * this.cols + c;
        if (i < n) out.push(i);
      }
    return out;
  }

  selectedItems() {
    return this.view.filter((e) => this.selected.has(e.key));
  }

  /** Records the folder's total and redraws the column header. */
  setTotal(t: FolderTotal | null) {
    this.total = t;
    this.updateStatus();
  }

  /**
   * Column header (P4, DESIGN.md §4.5): one text button beside "Name" with the item count and the
   * folder's size, or the selection's. A counted total is in the accent color (≈ and faded when it's
   * remembered or partly counted); with folders not counted yet it shows the files' size and Σ Size.
   * A click is Σ (actions.ts calcSize).
   */
  updateStatus() {
    const btn = this.q<HTMLButtonElement>(".count");
    const sel = this.selectedItems();
    const n = this.view.length;
    const spin = `<i class="spin">${icon("refresh")}</i><i>Calculating…</i>`;
    // Σ Size sits outside the text that shrinks, so a narrow pane cuts the words, never Σ.
    const sigma = `<i class="sig">${icon("sigma")}Size</i>`;
    let tail = "";
    let html: string;
    let title: string;
    if (sel.length) {
      const sz = sel.reduce((s, e) => s + e.size, 0);
      html = `· ${sel.length.toLocaleString()} of ${n.toLocaleString()} selected${sz ? ` · ${esc(fmtSize(sz))}` : ""}`;
      if (this.countingSel) html += ` · ${spin}`;
      title = sel.some((e) => e.dir)
        ? "Size of the selection. Click to count the selected folders."
        : "Size of the selection";
    } else {
      html = `· ${esc(plural(n, this.galleryFolders ? "folder" : this.isGallery ? "picture" : "item"))}`;
      if (this.hiddenByGallery) html += ` <i class="hid">+${this.hiddenByGallery.toLocaleString()} in List</i>`;
      const t = this.total;
      const files = this.view.reduce((s, e) => s + (e.dir ? 0 : e.size), 0);
      const dirs = this.view.filter((e) => e.dir);
      const all = dirs.every((e) => e.calc);
      if (t && "busy" in t) {
        html += ` · ${spin}`;
        title = "Counting this folder and all subfolders…";
      } else if (t && "bytes" in t) {
        html += ` · <b class="tot${t.approx ? " stale" : ""}">${t.approx ? "≈ " : ""}${esc(fmtSize(t.bytes))}</b>`;
        title = t.title || `${fmtSize(t.bytes)} in this folder and all subfolders`;
      } else if (t && "cloud" in t) {
        html += ` · ☁ ${esc(t.cloud)} ·`;
        tail = sigma;
        title = t.title;
      } else if (n && all && !this.search) {
        // Nothing left to count: the rows add up to the folder.
        const bytes = this.view.reduce((s, e) => s + e.size, 0);
        html += ` · <b class="tot">${esc(fmtSize(bytes))}</b>`;
        title = `${fmtSize(bytes)} in this folder and all subfolders`;
      } else if (n && !this.search) {
        if (files) html += ` · ${esc(fmtSize(files))}`;
        html += " ·";
        tail = sigma;
        title = files
          ? `${fmtSize(files)} in the files here; subfolders not counted yet. Click Σ Size to count everything.`
          : "Click Σ Size to count this folder and all subfolders.";
      } else title = "Items in this folder";
    }
    btn.innerHTML = `<i class="u">${html}</i>${tail}`;
    btn.title = title;
  }

  /** Repaints selection highlight without re-rendering rows. */
  paint() {
    this.list.querySelectorAll<HTMLElement>(".row").forEach((r) => {
      const sel = this.selected.has(this.view[+r.dataset.i!].key);
      r.classList.toggle("sel", sel);
      r.setAttribute("aria-selected", String(sel));
    });
    this.updateStatus();
    paneHooks.selection(this);
  }

  selectIndex(i: number, extend = false) {
    if (!this.view.length) return;
    i = Math.max(0, Math.min(this.view.length - 1, i));
    if (extend && this.anchor >= 0) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      this.selected = new Set(this.view.slice(a, b + 1).map((e) => e.key));
    } else {
      this.selected = new Set([this.view[i].key]);
      this.anchor = i;
    }
    this.paint();
    this.reveal(i);
  }

  /** Selects the rows whose keys are in `keys` (trailing separators ignored) and scrolls to the first. */
  selectKeys(keys: string[]) {
    const norm = (k: string) => k.replace(/[\\/]+$/, "");
    const want = new Set(keys.map(norm));
    const hit = this.view.filter((e) => want.has(norm(e.key)));
    this.selected = new Set(hit.map((e) => e.key));
    this.anchor = hit.length ? this.view.indexOf(hit[0]) : -1;
    this.paint();
    if (this.anchor >= 0) this.reveal(this.anchor);
    return hit;
  }

  /** Index of the first selected row in `view`, or -1. */
  cursor() {
    return this.view.findIndex((e) => this.selected.has(e.key));
  }

  /** Rows (grid: tiles) that fit on one screen: PgUp / PgDn step this far (F6). */
  pageSize() {
    const rows = Math.max(1, Math.floor(this.list.clientHeight / (this.rowH || 36)) - 1);
    return rows * (this.isGrid ? this.cols : 1);
  }

  /** The name being edited in place (F5). It lives on its row: redraws of the virtualized list put
   * the same input back, so typing survives scrolling. */
  private editing: { key: string; input: HTMLInputElement; hint: HTMLElement } | null = null;

  get isEditing() {
    return !!this.editing;
  }

  /**
   * Edits `e`'s name in its row: the name without its extension is selected, as in Finder. Resolves
   * with the new name (↵, Tab or a click elsewhere) and whether Tab asked for the next row, or null
   * (Esc, or the name didn't change). `check` returns a message to show under the box when a name
   * can't be used, and the box stays open.
   */
  editName(e: Item, check: (name: string) => string): Promise<{ name: string; next: boolean } | null> {
    this.editing?.input.blur();
    const i = this.view.indexOf(e);
    if (i < 0) return Promise.resolve(null);
    this.selectIndex(i);
    const input = document.createElement("input");
    input.className = "rename";
    input.value = e.name;
    input.spellcheck = false;
    input.setAttribute("aria-label", `Rename ${e.name}`);
    const hint = document.createElement("span");
    hint.className = "rename-hint";
    hint.hidden = true;
    this.editing = { key: e.key, input, hint };
    this.placeEditor();
    input.focus({ preventScroll: true });
    const dot = e.dir ? -1 : e.name.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : e.name.length);
    return new Promise((resolve) => {
      let closed = false;
      const close = (v: { name: string; next: boolean } | null) => {
        if (closed) return;
        closed = true;
        this.editing = null;
        hint.remove();
        input.remove();
        this.drawRows(true);
        this.list.focus({ preventScroll: true });
        resolve(v && v.name !== e.name ? v : null);
      };
      const commit = (next: boolean) => {
        const name = input.value.trim();
        const why = name === e.name ? "" : check(name);
        if (!why) return close({ name, next });
        hint.textContent = why;
        hint.hidden = false;
        input.classList.remove("bad");
        void input.offsetWidth; // restart the shake
        input.classList.add("bad");
        input.focus();
      };
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation(); // the list's keys (type to select, Delete…) stay out of the box
        if (ev.key === "Enter") (ev.preventDefault(), commit(false));
        else if (ev.key === "Tab") (ev.preventDefault(), commit(true));
        else if (ev.key === "Escape") (ev.preventDefault(), close(null));
      });
      input.addEventListener("input", () => ((hint.hidden = true), input.classList.remove("bad")));
      input.addEventListener("mousedown", (ev) => ev.stopPropagation());
      input.addEventListener("dblclick", (ev) => ev.stopPropagation());
      // A click elsewhere confirms (Finder). A redraw moving the box around blurs it too: only a
      // blur that leaves it out of focus while still on screen counts.
      input.addEventListener("blur", () =>
        setTimeout(() => {
          if (!closed && input.isConnected && document.activeElement !== input) {
            const name = input.value.trim();
            if (name === e.name || !check(name)) close({ name, next: false });
            else close(null);
          }
        }, 0),
      );
    });
  }

  /** Puts the name editor back on its row after the rows were redrawn. */
  private placeEditor() {
    const ed = this.editing;
    if (!ed) return;
    const i = this.view.findIndex((x) => x.key === ed.key);
    const row = i >= 0 ? this.list.querySelector<HTMLElement>(`.row[data-i="${i}"]`) : null;
    if (!row) return;
    const text = row.querySelector<HTMLElement>(".name > span:not(.ico)") ?? row.querySelector<HTMLElement>(".cname");
    if (!text || text.contains(ed.input)) return;
    const had = document.activeElement === ed.input;
    text.textContent = "";
    text.classList.add("editing");
    text.append(ed.input, ed.hint);
    if (had || !document.activeElement || document.activeElement === document.body)
      ed.input.focus({ preventScroll: true });
  }

  /** Enter / double-click: open folders here, hand files to the app. */
  activate(e: Item) {
    if (e.ghost) paneHooks.openGhost(this, e);
    else if (e.dir) this.go(e.key);
    else paneHooks.openFile(this, e);
  }
}

/** "5 min ago", "3 h ago", "2 days ago". */
export function ago(ms: number) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** Why the system refused a local folder, and where to allow it. */
function deniedMessage(path: string, e: unknown) {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const where = navigator.userAgent.includes("Mac")
    ? "System Settings → Privacy & Security → Files & Folders (or Full Disk Access) → NoExplorer. Cloud folders (Google Drive, OneDrive, Dropbox…) also ask once in their own prompt"
    : "the folder's permissions";
  return `Can't open “${name}”: the system didn't allow it. Check ${where}. (${String(e)})`;
}

const clampStrip = (px: number) => Math.round(Math.max(STRIP.min, Math.min(STRIP.max, px)));
