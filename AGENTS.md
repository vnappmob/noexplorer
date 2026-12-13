# AGENTS.md — start here

> Handoff guide for AI agents and new maintainers. Read this file first. It should take
> about a minute and save you from reading the whole codebase. Go deeper only through the
> links below.

**NoExplorer** is a small cross-platform desktop app: one file explorer for your computer and
your storage (S3 and S3-compatible, Google Cloud, Azure, Nextcloud, WebDAV, OneDrive, SFTP), with
folder sync between them. **This computer on the left (with tabs), the remote on the right (1–3
split views)**. Dragging between the panes uploads or downloads.
It is built with **Tauri 2**: a Rust backend using `aws-sdk-s3`, and a framework-free
TypeScript UI. The UI is in English. License: MIT.

- Repo: `github.com/vnappmob/noexplorer` · Website: `https://noexplorer.vnappmob.com` (source in `/site`, hosted on Cloudflare Workers)
- Bundle id: `com.vnappmob.noexplorer` · Maintainer: Kris Luu (VNAppMob)

## Status (update this block when you finish a chunk of work)

| | |
|---|---|
| Version | `0.5.16` released 2026-12-13 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.16)): hidden files like Finder (macOS UF_HIDDEN / Windows Hidden / Linux `.hidden` left out of lists, tree and search; ⌘⇧. or Ctrl+H shows them dimmed), an iPhone / iPad card under this computer's pane (deviceinfo.ts, `iphone_about`: model, iOS, battery, space), the Dock icon and its menu stay after the last window closes (`general.keep_in_dock`) and Settings → General chooses what the Dock / tray menus list (`general.jump_menu`, recent off by default), accounts ordered by dragging in Settings (`reorder_profiles`), folder tree: a mounted disk once, the current folder unfolds the way you came (tree.ts `placeFrom`). Hidden flags covered by a macOS test; the rest checked by typecheck only, not yet in the real app or with a real iPhone. 0.5.15 released 2026-12-12 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.15)): the gallery's big picture and the preview slide on one track (track.ts: one position + a spring; on macOS the trackpad's own phase stream, scrollphase.rs; gesture QA scripts/qa-gallery-swipe.js), 120 fps on ProMotion (framerate.rs), videos play in the gallery with a 1920 px still before ▶ and hand over to the preview on double-click, ⓘ in the pane's line, folder tile (one subfolder opens directly, several a stack icon), drag a tab out into its own window (tearoff.ts, V6), Dock / tray jump menus (jumpmenu.rs, M7). Swipes confirmed smooth by the maintainer on a real trackpad; the rest checked in a browser mock and headless Chrome, not yet in the real app (tear-off with several windows, the Dock menu). 0.5.14 released 2026-12-08 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.14)): the gallery shows pictures and videos only; side by side a folder bar (gallerynav.ts: ‹ › folders beside, ▾ menu with covers, subfolder chips, ⌥ arrows), a folder with no pictures shows its subfolders as cover cards, details hidden side by side (caption on the picture; ⓘ / I / Show details), shown expanded. Checked in a browser mock, not yet in the real app. 0.5.13 released 2026-12-08 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.13)): the gallery's strip is one row that scrolls sideways (pane.ts drawStrip), grips resize the details column and the strip; swipes skip the folder tree and the gallery's strip (the innermost swipe zone wins); the tile size slider drawn by the app; clicking the Add account tab opens Settings → Accounts. Checked in a browser mock, not yet in the real app. 0.5.12 released 2026-12-08 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.12)): this computer's tab named after its drive, ▾ drives menu with space bars + eject (drives.ts, `eject_drive`), Windows This PC page (`::drives`), Drives group at the top of the folder tree, network shares left to the remote side; List · Grid · Gallery switch (gallery.ts) with square tiles in four sizes (right-click the switch, ⌘+ ⌘−, pinch); remote tabs show the account name only; Windows key names. Checked in a browser mock (macOS and a faked Windows user agent), not yet in the real app or on Windows. 0.5.11 released 2026-12-07 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.11)): pinch / double-click / + − 0 zoom and pan for preview pictures (zoom.ts), two-finger swipe gestures in panes and the preview behind Settings → General → Gestures (off by default, swipe.ts), Forward (⌘], mouse forward), tray menu no longer rebuilt per navigation with one window, perf log in release with `NOEXPLORER_PERF=1`; gestures confirmed by the maintainer on a real trackpad. 0.5.10 released 2026-12-07 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.10)): the window opens in place at launch instead of sliding there (made hidden, restored, then shown behind tao's queued maximize: `winstate::then_show`; confirmed by the maintainer in the dev app). 0.5.9 released 2026-12-07 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.9)): the transfer ring sits over the line between the panes (jobs.ts `placeHub`), its panel is frosted glass and the panes behind fade under a light veil instead of turning grey (solid with reduced transparency); checked in a browser mock. 0.5.8 released 2026-12-07 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.8)): speed work, measured in the dev app with perf.jsonl (perf.rs/perf.ts): remote listings kept in memory and on disk (ADR-063, ADR-067), one thumbnail queue + disk cache sized in Settings (ADR-064), ImageIO thumbnails on macOS (ADR-065), video frames by AVFoundation, OneDrive/Nextcloud server thumbnails, 128 MB budget for originals (ADR-066), thumbnails warmed on hover and when idle (ADR-067), folder tree and each account's last bucket kept across launches (ADR-069); dev services without Docker (ADR-068). Measured on WebDAV + self-hosted S3: visible thumbnail p90 104 s → 17 ms, 0 page pauses, RSS peak 1.46 GB → ~200–600 MB. Not yet checked on real accounts: OneDrive/Nextcloud server thumbnails, the P2 warming and disk listings, the tree/bucket memory (browser mock only). 0.5.7 released 2026-12-07 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.7)): dragging out from the grid view no longer crashes (thumbnails no longer start WebKit's own drag; AppKit's exception caught; confirmed by the maintainer). 0.5.6 released 2026-12-07 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.6)): drag out with hold + ⌘Tab to another app (ADR-053 note; confirmed by the maintainer). 0.5.5 released 2026-12-06 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.5)): first-run tour with Sample storage (ADR-062, checked in a browser mock), Speed test redone (own top-bar button, gauge, History), folder tree right-click + Indent guides setting, drag out onto another app's window covering NoExplorer (ADR-053 update; confirmed by the maintainer with two windows side by side). 0.5.4 released 2026-12-06 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.4)): Quick look renamed Preview; new home page (screenshot carousel, "alternative to Finder / File Explorer"), sync docs page, Trademarks page. 0.5.3 released 2026-12-06 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.3)): v2 rework (ADR-061): tab row with tabs on this computer's side (W4) and a tab per remote view, one line per pane, expand a side with a resizable side tree (buckets on top), account colors, the transfer ring instead of card + lanes, 150 ms slide, no watermarks; pictures/videos/PDFs open in the preview; Share… and Share link…; update chip; more windows standard; Speed test redesigned; window size/place and last folders/bucket remembered (`winstate.rs`). Checked in a browser mock, not yet in the real app. 0.5.2 2026-12-05 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.2)): quick look fills the window, controls in a floating bottom toolbar away from the macOS traffic lights (H hide, F full screen, Z actual size, ‹ › on the edges); checked in a browser mock, not yet in the real app. 0.5.1 2026-12-05 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.1)): design audit fixes (DESIGN.md §9 rows 7–16): two right-click menus (items / empty space, ≤ 16 rows, ↑↓ ↵ Esc), questions in the app's own `#ask` (`util::confirmAsk`, no OS dialogs or `window.confirm`), one sync rule (amber waits for you, red failed: rows, tray, Sync window, top-bar dot), `--r-*` radii and `--shadow-pop`, icons instead of emoji, search spinner, paused jobs stand still, reduced motion everywhere; Sync pair details with a bottom button bar and no [?] tooltip flash. Checked in a browser mock. 0.5.0 released 2026-12-04 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.5.0)): redesigned path bar (DESIGN.md §4: Back · tree · crumbs · ★; long paths fold into … with drop + 600 ms hover; a sync pair's crumb tinted with its state; cloud mark on online-only crumbs; folder total + Σ Size in the column header; copy path ⌥⌘C / right-click / ⌘K; ⌘K Folder tree…); one status set (DESIGN.md §2.2: --busy/--err/--off/--on-fill/--star, warn ▲ amber, err ✕ red, idle merged into off, tray icons redrawn, row badges no longer clipped); sync state badges in the panes; rubber-band selection; Backup pairs folded into Sync folders (+ Keep on the server); tray menu icons; zip/unzip, speed test and remote folder sizes standard (remote sizes off by default); experimental more windows (ADR-060). Checked in a browser mock; more windows and the sync badges not yet seen in the real app. 0.4.49  released 2026-12-03 ([release](https://github.com/vnappmob/noexplorer/releases/tag/v0.4.49)): redesigned Sync folders window (icons first, [?] tooltips, a real server folder browser), pair setup in three steps (Folders, Compare with `sync_scan` and differences per folder, Rules), New sync pair from a folder's right-click, menus inside dialogs shown above them; checked in a browser mock, `sync_scan` not yet run in the real app. 0.4.48 (2026-12-03): sync phase 3 (ADR-059 update): per-file activity, failed files retried after 1/4/16 min, Verify with checksums + Fix, pair detail view, redesigned Sync window; schedulers start at launch; a folder's choice applies to all inside it; autosave coalescing, open Office/LibreOffice files left alone, app temp files skipped; Nextcloud server changes without the timer (Client Push, else folder ETag every 30 s); remote views refresh after a run; Compare matches names in Unicode NFC; Sync button with its own icon, pairs in its right-click menu and the tray. `sync_roundtrip` passes on rclone, UI checked in a browser mock, push client tested against a fake notify_push; not yet watched on the real server. 0.4.47 (2026-12-02): sync phase 2 (ADR-059 update): Nextcloud folder ETags (unchanged run of 1,000 files 25 ms), renames and folder moves done on the server (folder of 50: 0.1 s), small files 12 at a time newest first; `sync_roundtrip` passes on rclone + dev Nextcloud, not yet in the real app. 0.4.46 (2026-12-02): sync redesign phase 1 (ADR-059 update): newest edit wins + versions vault (30 days, Restore), deletions follow (mass deletions wait), choose what syncs (only on the server = ☁ rows in the left pane, only on this computer), changed files synced on their own; `sync_roundtrip` passes against `rclone serve webdav`, UI checked in a browser mock, not yet in the real app or on Nextcloud. 0.4.45 (2026-12-02): Sync folders settings (ADR-059 update: the form picks both folders, direction both/up/down, automatic deletions with a mass-delete hold, skip patterns; opens from Settings → Experimental), checked in a browser mock only. 0.4.44 (2026-12-02): experimental zip/unzip (ADR-058: .zip/.tar.gz create, zip/tar/tgz/7z extract, local and remote, never overwrite) and two-way sync folders (ADR-059: three-way merge with a saved base, conflicts kept, deletions wait for the user; triggers on changes, every N min, daily times); tested against `rclone serve webdav`, not yet in the real app window. 0.4.43 (2026-11-19): near-zero idle energy while hidden to the tray (ADR-057: animations stop, size updates parked, noisy folders ignored, no iPhone polling, 2 async workers); Box removed (ADR-056). 0.4.42 (2026-11-16): sorting by size keeps remembered remote folder sizes in order when you come back (iPhone backups included); grid view gets Name/Size/Modified sort buttons. 0.4.41 (2026-11-15): experimental iPhone / iPad accounts by cable (ADR-054, `iphone.rs`: AFC over usbmuxd, media area + apps that share files; usbmuxd checked on macOS, no real iPhone run yet), plus apps' files from a backup NoExplorer makes (ADR-055, `iphone_backup.rs`; reader tested with a real SQLite manifest, no real backup run yet); Move to… on a remote picks the folder from a tree (`movepick.ts`). 0.4.40 (2026-11-14): drag files and folders out to browsers/Finder/Mail on macOS (ADR-053, own AppKit session, remote items ≤ 200 MB downloaded to temp first; confirmed by the maintainer in the dev app); Finder drops on the left pane move files there, drops on a remote open their folder first; Retina drop positions fixed (only Windows sends physical pixels). 0.4.39: video/audio previews without presigned URLs stream through a loopback server (ADR-052; first frame 0.17 s vs 0.24 s direct, AVFoundation test; not yet seen in the real app). 0.4.38: video previews through nxr:// (WebDAV/OneDrive/Box/SFTP) in 4 MB pieces with read-ahead, capped reads when a server ignores Range (ADR-026 update). 0.4.37: idle CPU fix (the size watcher no longer walks the whole index per changed folder; 122 ms → 18 µs). 0.4.36: cloud icons in the local list (mount points + online-only placeholders), file sizes in the system's units with an Appearance setting (ADR-051). 0.4.35: only online-only cloud folders count as cloud (location, no markers); Cloud group in the Places menu (ADR-049 update). 0.4.34: folder move/copy within a bucket 16 objects at a time on S3 and Azure (ADR-005 update). 0.4.33: speed test redesigned (Run/History tabs, explicit bucket + folder per end, checked cleanup and sweep); GCS folder delete fixed (404 = gone). 0.4.32: experimental speed test between this computer and remotes or two remotes (ADR-050); Nextcloud MKCOL race fixed. 0.4.31: cloud-synced local folders recognized (☁) and left out of size scans; refused local folders explained (ADR-049). 0.4.30: remembered folder sizes shown at once (local across launches, remote Σ results); experimental capped remote folder sizes on S3/Azure (ADR-048). 0.4.29: experimental bucket access policies (presets + JSON, Copy public link, ADR-047). 0.4.28: WebDAV rejects web pages (needs 207), refused uploads not retried, OneDrive 3 files at a time + throttling logged (ADR-005 update). 0.4.27: OneDrive standard, VNAppMob a verified Microsoft publisher, 50 MiB upload chunks and 4 parallel ranged downloads (ADR-046). 0.4.26: simple account setup (ADR-044); experimental OneDrive (ADR-045). 0.4.25: new buckets, up a level as left and folder tree standard; Oracle Cloud preset (ADR-043). 0.4.24: search below a folder (ADR-042), provider dropdown, folder tree fixes, window reopens after an update relaunch. 0.4.23: Back = up as left, experimental folder tree on ↑ (ADR-041). 0.4.22: redesigned Settings (ADR-040), experimental Back, SFTP + GCS standard, Box experimental. 0.4.21: SFTP password / key-passphrase login via askpass + key file (ADR-039); experimental Create buckets. 0.4.20: Azure Blob standard with automatic endpoint; macOS delete key deletes (⌘↑ goes up); GCS Project ID field (x-amz-project-id; GCS confirmed working with the maintainer's real key on 2026-10-19); home page benchmarks. 0.4.19: server error details in messages, redacted diagnostic log (Settings → About → Show log file). GCS still being diagnosed with the maintainer's real key. 0.4.18: GCS fix (the SDK's x-id query parameter is dropped for storage.googleapis.com; not yet confirmed against real GCS). 0.4.17: rename/move/duplicate, resumable transfers, grid and favorites standard; tabs and history removed (ADR-038); README screenshot, livelier home page, relay-copy test. 0.4.16: copies between accounts keep the Content-Type. 0.4.15: grid selection without the bold border. 0.4.14: cache folder kept under ~70 MB (previews no-store, WebKit cache trimmed at launch, thumbnails ≤ 48 MB, ADR-037). 0.4.13: fix for 0.4.12's grid-scrolling crash (custom-protocol answers on the main thread, local media through nxr://, ADR-035), cached grid thumbnails (ADR-036). 0.4.12: experimental native window look removed (opaque window everywhere), bigger and lighter grid icons. 0.4.11: hotfix, the experimental Vietnamese UI removed (it froze the window), Experimental tab one feature per row. 0.4.10: Settings → Experimental with rename/move/duplicate, resumable transfers, self-signed HTTPS, backup pairs, grid, tabs/history/favorites, GCS/Azure/SFTP, native look (all off by default, ADR-031..033); accessibility; Astro/Starlight website (ADR-034). 0.4.9: beam starts at the sent files, lanes as two boxes with full paths, remote delete as a background job. 0.4.8: transfer lanes, beam only between panes showing the job, no system notifications. 0.4.7: account-switch feedback (connecting notice, loading bar, inline errors with Try again), wrong-bucket race fix, Nextcloud session cookies (~8× faster listings). 0.4.6: Enter in the New folder dialog no longer cancels. 0.4.5: hotfix for 0.4.4's hung transfers (Job::event deadlock) and the short lone remote view. 0.4.4: split remote views + copy between accounts (ADR-029), redesigned website. Earlier in 0.4.x: Nextcloud/WebDAV (ADR-026), Box beta (ADR-027), Compare with checksums (ADR-028), provider interface (ADR-025), lean dev builds (ADR-024), disk storage bar. Releases bump the patch number by default |
| Last updated | 2026-12-13 (0.5.16 released) |
| Works and is verified | Dual-pane browse; drag both ways; drop files from the OS; multipart upload (tested with 2 GB); folder up/download; preview (image/video/audio/pdf/text, local and remote); presigned links; delete; mkdir; transfer progress/cancel; **multiple S3 accounts** (picker + manager, v1 config migration); **Σ folder size** (remote and local) and full-path bar; **theme + text size**; **resizable split**; **auto-update** (signed, GitHub `latest.json`; real OTA 0.2.0 → 0.2.1 confirmed on macOS 2026-10-15); **tray + background running** (hide on close, live transfer rows, launch at login: macOS Login Items shows "NoExplorer", confirmed 2026-10-15 after re-registration; single instance); **Settings → General / About**; **v0.3 UI** (two-row pane headers with account/bucket dropdowns, path bar editing, activity card, transfer beam, ⌘K palette, watermarks, light/dark), checked in the app against SeaweedFS; **live folder sizes** (own scanner, faster than ncdu, ADR-022) + live folder view; **Move to Trash** (macOS, ADR-023); **tray account switcher** (event path; native menu to be eyeballed); **split remote views** (1–3 accounts, drag S3 → Nextcloud, reload restores layout; checked in the dev app); **Compare** with checksums; **Nextcloud/WebDAV** (dev container) |
| Tested on | macOS (Apple Silicon) against SeaweedFS, the maintainer's MinIO, and real AWS S3 (read-only: ap-southeast-1, dotted bucket names, cross-region detection). Windows and Linux are only checked for compilation in CI |
| Next up | Rename/move/duplicate, resumable transfers, grid and favorites graduated to standard features on 2026-10-19 (ADR-038; tabs and history removed). Standard since 2026-10-19: Azure, GCS and SFTP (confirmed by the maintainer on real servers). Standard since 2026-10-19 too: create buckets, Back (up as left), folder tree. Standard since 2026-12-06 (the v2 rework needs it): more windows (ADR-060), still needs a first real run with several windows (open, drag between them local↔remote and remote↔remote, quit and relaunch, hide main to the tray, Windows/Linux drag relay). Standard since 2026-12-04: zip/unzip (ADR-058), speed test (ADR-050), automatic remote folder sizes (ADR-048). Still experimental: two-way sync folders (ADR-059), tested against `rclone serve webdav` (`sync_roundtrip`, an ignored test) and the dialog in a browser mock; not yet run in the real app window; iPhone / iPad (ADR-054; needs a first real run: `NOEXPLORER_TEST_IPHONE=1 cargo test iphone_roundtrip -- --nocapture` with an unlocked, trusted iPhone, then the app on macOS and Windows; backup: `NOEXPLORER_TEST_IPHONE_BACKUP=<folder with room> cargo test iphone_backup_roundtrip -- --nocapture`), self-signed HTTPS, bucket access policies (ADR-047, 0.4.29; checked against SeaweedFS, not yet on AWS/MinIO). Cloud-synced local folders skipped by size scans (ADR-049, 0.4.31). OneDrive (ADR-045) confirmed by the maintainer and standard since 2026-10-20 (ADR-046, 0.4.27); VNAppMob is a verified Microsoft publisher; NoExplorer's Entra app 87fa48bc-…. OneDrive speed after ADR-046 not yet measured on a real account. Oracle Cloud preset (S3 Compatibility API) confirmed working by the maintainer on 2026-10-20. Simple account setup (ADR-044, 0.4.26): endpoints built from an account ID / namespace / region for R2, B2, Wasabi, DO, Oracle, AWS, GCS. Settings redesigned 2026-10-19 (ADR-040); graduate them after real-world use. Not yet seen in the real app window (the maintainer's screen was locked): pause button and resume banner. Box removed 2026-11-16 (ADR-056). First real runs on the maintainer's setup: Nextcloud browser sign-in, split views with real accounts. Windows/Linux eyeballing. No donation buttons; Windows stays unsigned (ADR-030) |

## Map

```
src/                 Frontend (TypeScript, no framework). Entry: main.ts
  main.ts            Wires DOM events to modules and boots the app
  pane.ts            Pane class: listing, sort, filter, selection, rendering (shared by both panes)
  panes.ts           `local`, the 1–3 remote views (`remotes`, split top/bottom), `remote` = last-focused view, the active pane
  actions.ts         transfer / open / link / delete / mkdir + paneAction() dispatcher
  localtabs.ts       This computer's tabs (W4, ADR-061): one local Pane, a tab = folder + selection + scroll; menu, ⌃Tab/⌘1–9/⌘W/⌘⇧T, drops on tabs
  tabs.ts            Tab row (v2, ADR-061): this computer first, top remote view last (lower views' tabs sit on their own top edge); click/double-click/right-click, expand a side (150 ms slide) + its resizable side tree
  gallery.ts         List · Grid · Gallery (K12): the view switch and its right-click menu (tile size), ⌘+ ⌘− and pinch, the gallery's stage (its track from track.ts, ▶ plays a video in place, ⓘ in the pane's line), its two resize grips (the sideways strip is pane.ts drawStrip)
  track.ts           The sliding track (K13) shared by the gallery and the preview: one position + a spring, fingers / mouse drag (`bindDrag`) / ← → only move it, slides beside it made off screen; QA: scripts/qa-gallery-swipe.js (gallery or an open preview)
  gallerynav.ts      The gallery's folders (K14): the folder tile pinned at the start of the strip and its pop-up list of subfolders with counts (hover 300 ms / click / ⌥↓), ⌥ arrows; no picture covers on folders
  deviceinfo.ts      The card under this computer's pane on an iPhone / iPad: name, model, iOS, battery, storage bar (`iphone_about`, asked at most every 30 s)
  drives.ts          This computer's drives (W5/W6): the ▾ drives menu (space bars, ⏏ eject, Add a NAS as remote), This PC (`DRIVES`)
  colors.ts          Account colors (ADR-061): six names, automatic least-used, CSS vars for the tab icon and menu dots
  marquee.ts         Rubber-band selection: a drag from empty space selects what the box touches (Pane.hitBox, auto-scroll)
  dnd.ts             Drag between panes (mouse events) + drops from the OS (Tauri event)
  preview.ts         Preview (Space): full-window modal on its own track (track.ts): light slides beside, the chosen one filled with the real thing
  zoom.ts            Preview pictures: pinch / double-click / + − 0 zoom, drag and scroll to pan (a transform over the fitted layout)
  swipe.ts           Two-finger swipes (General → Gestures, off by default): panes up / back down (never over the folder tree or the gallery's strip), preview previous / next, the gallery's picture following the fingers (`follow`: on macOS driven by the trackpad stream "scroll-phase", not wheel events: a touch catches it, decided when they lift; the mouse drag is gallery.ts `bindDrag`); the innermost zone under the pointer wins
  jobs.ts            "job" events → transfer ring in the tab row + its panel (routes, click an end to open it), transfer beam
  settings.ts        Settings dialog (sidebar: Accounts, General, Appearance, Experimental, About), provider picker, account form, account + bucket pickers
  appearance.ts      Theme, text size, pane splitter (localStorage)
  providers.ts       Provider presets (AWS, R2, B2, Wasabi, DO…), their badges (`LOOK`) and picker groups
  icons.ts           Stroke icons; `data-icon="name"` in markup, `icon()` in code
  popover.ts         Dropdown menus anchored to a chip/button (account, bucket, this computer)
  palette.ts         ⌘K command palette + path editing (⌘L)
  updater.ts         Auto-update: check, banner, install + relaunch
  sizes.ts           Local folder sizes: request, apply "dir-sizes" (stale = remembered), live re-list, storage bar
  remotesizes.ts     Remote folder sizes: remembered Σ results (localStorage), capped auto counting (S3/Azure, `general.remote_sizes`, off by default: billed requests)
  compare.ts         Compare dialog: run, tabs, verdict that explains count gaps, upload/download the diff
  menu.ts            Right-click menu      keyboard.ts  All shortcuts
  experimental.ts    Settings → Experimental (EXPERIMENTS list); features check `exp("key")` from state.ts
  fileops.ts         Rename / move / duplicate / undo
  thumbs.ts          Grid view thumbnails: one queue (visible tiles first, stale ones dropped, a few in flight per account), loaded elements reused across redraws, screens ahead prefetched, hover warms a folder's first screen, idle warms the rest on servers without request charges (ADR-064, ADR-067)
  favorites.ts       Favorites: the path-bar star, places/account menus and ⌘K (per device, localStorage)
  history.ts         Back (←, ⌘[, ⌘↑): up a level, restoring the parent's remembered scroll + selection; ⌘[ / ← / mouse back; Forward (⌘], mouse forward, left swipe) back down
  search.ts          Search below the current folder (↵ in the filter box): results in the pane, progress bar, Show in its folder
  listcache.ts       Remote listings kept in memory (300 folders) and IndexedDB (1,000): shown at once, then revalidated; hover / parent prefetch; dropped on our writes (ADR-063, ADR-067)
  tree.ts            Folder tree (side tree + ↑ dropdown): folders listed so far and folders unfolded by hand (memory + IndexedDB `trees`, per root, restored after a launch), unlisted ones lazy-loaded on unfold, WAI-ARIA tree keys, drops on rows
  movepick.ts        Move to… on a remote: folder-picker dialog on tree.ts's cache, lists unseen folders on open/pick
  iphonebackup.ts    iPhone backups (experimental): Back up / Delete backup in the right-click menu (device top, Backup/) and ⌘K
  archives.ts        Zip / unzip: Compress to .zip/.tar.gz, Extract here (menu, ⌘K)
  sync.ts            Sync folders (experimental): state badges on pairs' folders + path-bar chip in the panes, pairs dialog with per-pair status, detail view (Overview/Problems/Activity/Versions, Verify, Fix), form + "Choose what syncs" tree, right-click items and ☁ rows
  tearoff.ts         Drag a tab (this computer's, or a split remote view's) out of its row (V6): the page shrinks and blurs, the tab becomes a small window that follows the pointer; a window of its own where it's let go, or into the NoExplorer window under it (outlined green over "xdrag" "tabover")
  jumpmenu.ts        This window's part of the Dock / tray menus (jumpmenu.rs, M7): its panes, the known folders around each, its recent folders, sent on blur / hide / launch; opens "tray-open-folder" in the named pane
  windows.ts         More windows: a new window's folders (__NX_INIT), ⌘N / Open in new window, titles, restore at launch
  speedtest.ts       Speed test dialog: From/To places, presets, results history
  tour.ts            The tour (design K11): welcome / What's new cards, 7 steps with a lit hole + bubble, auto-advance when tried
  sample.ts          Sample storage: the tour's in-memory remote account (seeded files, pretend uploads), routed by ipc.ts
  perf.ts            Dev-only performance marks (invokes, navigation, render, thumbnails, scroll frames, page pauses) → perf_push
  ipc.ts             The one `invoke` every module imports: lets sample.ts answer commands that name Sample storage
  policy.ts          Bucket access policies (experimental): presets ↔ policy JSON dialog, Copy public link
  types.ts           Types mirrored from Rust     util.ts / files.ts / state.ts  helpers and global state
index.html           All markup (panes, dialogs, preview)      src/styles.css  All styles (light and dark)
src-tauri/src/       Backend (Rust). Entry: lib.rs run() registers every command
  config.rs          Accounts: Profile (kind = provider)/Settings (config.json, v1→v2 migration), endpoint/region helpers
  provider.rs        `enum Remote`: one interface for all providers (ADR-025); Entry/BucketInfo
  s3.rs              S3 provider: client (path-style, checksums, per-bucket region), list, multipart, downloads
  push.rs            Nextcloud Client Push (notify_push): minimal WebSocket over reqwest's upgrade; sync's instant server changes
  webdav.rs          Nextcloud/WebDAV provider: own small client, chunked upload v2, shares, Login Flow v2
  stream.rs          Loopback HTTP stream (127.0.0.1, token in the path) for video/audio previews without presigned URLs (ADR-052)
  proxy.rs           nxr:// scheme: local files, remote previews without presigned URLs (Range, CORS), grid thumbnails; answers on the main thread
  thumbs.rs          Grid thumbnails: 256 px JPEG/PNG (macOS: ImageIO, HEIC/RAW, video frames by AVFoundation; elsewhere the image crate), OneDrive/Nextcloud's own first (`Remote::server_thumb`), 128 MB budget for originals, LRU caches in memory (16 MB) and on disk (Settings, 512 MB default, OS cache folder), duplicate requests merged; trims WebKit's cache at launch
  perf.rs            Dev-only performance log (perf.jsonl in the log folder): provider calls, thumbnails, nxr, plus the UI's batches (src/perf.ts); a no-op in release
  azure.rs           Azure Blob provider: Shared Key signing, block uploads, SAS links
  sftp.rs            SFTP provider: the system `ssh` carries russh-sftp (your keys/agent/config)
  askpass.rs         Passwords / key passphrases for that `ssh`: the app binary is its SSH_ASKPASS, fetching the secret over loopback with a one-time token
  onedrive.rs        OneDrive provider: Microsoft Graph by path, our public Entra app (PKCE), upload sessions, async copies
  devices.rs         Connected iPhones / iPads (experimental): usbmuxd attach/detach → the account menu's Devices group, accounts `iphone:<UDID>` without a profile
  iphone.rs          iPhone / iPad (experimental): AFC over the system's usbmuxd (idevice crate), one folder tree: Media/, Apps/<app>/, Backup/<app>/ (ADR-054)
  iphone_backup.rs   iPhone backups (experimental): mobilebackup2 into the app data folder, Manifest.db → read-only Backup/<app>/ folders (ADR-055)
  oauth.rs           Browser sign-in helpers: loopback redirect listener, form/query encoding, RFC 3339 (OneDrive)
  compare.rs         Compare local vs remote folders: missing/changed/junk, checksum verify (ETag/SHA-1)
  secrets.rs         Secret keys in the OS credential store (Keychain / Credential Manager / Secret Service)
  remote.rs          Browsing commands (thin wrappers over Remote): buckets, list, presign, read_text, mkdir, delete
  transfer.rs        upload / download / open_object jobs (file concurrency; per-file work is the provider's)
  jobs.rs            Background Job + "job" progress events + cancel
  resume.rs          Resumable transfers: speed limit (`throttle`), `retry`, journals (pending.json, multipart.json), pause
  tls.rs             Experimental self-signed HTTPS: certificate pinning verifier; reqwest as the S3 SDK's HTTP client for pinned accounts
  fileops.rs         Rename / move / duplicate: local (never overwrite, same disk) and remote jobs (`Remote::transfer_within`)
  local.rs           Local filesystem commands for the left pane (+ volume_info for the storage bar)
  scan.rs            Parallel folder-size scanner (macOS getattrlistbulk fast path)
  scrollphase.rs     Trackpad stream (macOS): an NSEvent monitor sends "scroll-phase" {p, dx, dy, t} (touch, began, sideways deltas, ended; no momentum) to the window under the fingers; the gallery's swipe runs on it
  framerate.rs       120 frames a second on ProMotion screens (macOS): turns off WebKit's "near 60fps" feature flag in every webview as it's created
  archive.rs         Zip / unzip: zip + tar.gz create, zip/tar/tgz/7z extract, never overwrite, safe_rel (ADR-058)
  sync.rs            Sync folders (experimental): three-way merge with a saved base, newest wins + versions vault, choose what syncs (☁), scoped runs of changed files, Nextcloud folder ETags, renames as server moves, per-file run log + failed files + verify (ADR-059)
  speedtest.rs       Speed test: real provider transfers on random data, latency, cleanup
  cloud.rs           Online-only cloud folders by location (CloudStorage, iCloud, OneDrive, Google Drive volume): never scanned, ☁, Places Cloud group
  search.rs          Name search: query matcher (words, globs, ext:), parallel local walker streaming "search" events, remote via list_files
  sizes.rs           Live size index: background scans, watchers, "dir-sizes" events, remembered totals (folder-sizes.json)
  dragout.rs         Drag out to other apps (macOS): native AppKit drag session; remote files downloaded to temp first (ADR-053)
  trash.rs           Move to Trash (macOS / Windows / freedesktop), no extra crates
  diag.rs            Diagnostic log: failed server requests (redacted) in the OS log folder; `log_file` command
  windows.rs         More windows: open/restore (windows.json), titles, window_at + xdrag for drags between windows
  jumpmenu.rs        Dock menu (macOS: applicationDockMenu: added to tao's delegate) and the tray's middle: every window → its panes → folders around them, Recent, New Window (ADR-071); which parts show: `general.jump_menu` (recent off by default). The Dock icon stays when windows hide unless `general.keep_in_dock` is off (`tray::dock_policy`)
  winstate.rs        Window size, place, maximized / full screen per window label (window-state.json), restored at launch
  tray.rs            Tray/menu-bar icon: menu rows with icons (icons/menu), live transfer status, accounts, sync pairs, hide-to-tray
  autostart.rs       Launch at login (LaunchAgent with bundle id, so macOS shows "NoExplorer")
  state.rs           AppState (settings, one Remote per account, cancel flags)    util.rs  pure helpers (tested)
src-tauri/tauri.conf.json   Window, bundle and security settings (version comes from package.json)
site/                Website (Astro): home page src/pages/index.astro + docs src/content/docs/docs/*.md (Starlight) → site/dist
assets/icon.svg      Icon source → icon.png (render 1024px), then `npx tauri icon assets/icon.png`
scripts/dev-s3.sh    Local S3 server (SeaweedFS process, rclone fallback; or the home server) for dev and tests, no Docker
scripts/dev-nextcloud.sh  Nextcloud on the home server (check/seed/clean a test user) + local plain WebDAV via rclone
scripts/bump-version.sh   Sets the version in every place it lives
scripts/qa-gallery-swipe.js  Gesture QA for the gallery's big picture: paste into the dev app's console (⌥⌘I), `await nxQaSwipe()`; plays trackpad swipes with phases, flicks with momentum, drags, overlapping back-and-forth swipes, checks nothing sticks half way
scripts/menu-icons.mjs    Tray menu icons (src-tauri/icons/menu/*.png) from src/icons.ts, macOS (sips); rerun after changing one
scripts/clean-build.sh    Keeps src-tauri/target ≤ 12 GB and ≥ 60 GB free, tiered cleaning (storage policy below)
.github/workflows/   ci.yml · release.yml (signed builds → draft release) (website deploys via Cloudflare Workers Builds, not Actions)
docs/                ARCHITECTURE · DECISIONS (ADRs) · DEVELOPMENT · RELEASING · ROADMAP
```

## Commands

| Task | Command |
|---|---|
| Install | `npm install` |
| Run the app (dev, hot reload) | `npm run tauri dev` (Vite on port **14321**) |
| Local S3 for testing | `./scripts/dev-s3.sh up && ./scripts/dev-s3.sh seed` → endpoint `http://localhost:8333`, key `devkey` / `devsecret123` (needs `brew install seaweedfs`; `env` prints the test variables) |
| Nextcloud for testing | Home server: `NOEXPLORER_TEST_NEXTCLOUD` / `_DAV_USER` / `_DAV_PASS` (a test user) in `scripts/.dev-home.env`, then `./scripts/dev-nextcloud.sh up && ./scripts/dev-nextcloud.sh seed`. Plain WebDAV locally: `./scripts/dev-nextcloud.sh webdav-up` |
| Nextcloud round-trip test | `set -a; . scripts/.dev-home.env; set +a; cargo test nextcloud_roundtrip` (the home server's test user) |
| Frontend typecheck + format check | `npm run check` |
| Format everything | `npm run fmt` |
| Rust lint | `cd src-tauri && cargo clippy --all-targets -- -D warnings` |
| Rust tests (unit) | `cd src-tauri && cargo test` |
| Rust tests (including the S3 round-trip) | `NOEXPLORER_TEST_ENDPOINT=http://localhost:8333 NOEXPLORER_TEST_KEY=devkey NOEXPLORER_TEST_SECRET=devsecret123 cargo test` |
| Release build | `npm run tauri build` |
| Keep build output within limits | `npm run clean:build` (tiered; deps are kept). Agents: see [Storage policy](#storage-policy-maintainers-rules-for-agents-2026-10-16) |
| Preview / deploy the website | `npm run site` (local, wrangler dev) · Cloudflare deploys automatically on push to `main` |
| Cut a release | `./scripts/bump-version.sh X.Y.Z`, then follow [docs/RELEASING.md](docs/RELEASING.md) |

Before you say a change is done, CI must pass locally: `npm run check`, `cargo fmt --check`,
`cargo clippy --all-targets -- -D warnings`, and `cargo test`.

## Storage policy (maintainer's rules for agents, 2026-10-16)

`src-tauri/target` once grew to 22 GB, and several more GB every day. These rules keep it bounded.

**Hard limits:** `src-tauri/target` ≤ **12 GB**, and the disk keeps **> 60 GB free**.
`scripts/clean-build.sh` (`npm run clean:build`) measures both and cleans in tiers. Tier 0
always removes leftovers of the old crate name `noback`. Tier 1 removes incremental caches.
Tier 2 removes this crate's own artifacts (the `noexplorer` binary, `libnoexplorer_lib*`, test
binaries, fingerprints, build-script output). Dependencies stay, so the next build only
recompiles the app crate. It exits 1 when it can't get under the limits.

1. **Run `scripts/clean-build.sh` at the start of every session and after every release build**,
   without being asked. If it exits 1 (still over the limits), **stop and tell the maintainer
   before building anything else.**
2. **Never run a full `cargo clean`** (or delete `target/` or `deps/`) unless the maintainer asks.
3. **Prefix every cargo command you run with `CARGO_INCREMENTAL=0`.** Agents build once and move
   on, so incremental caches are pure waste. Don't change the maintainer's own setup: their
   `npm run tauri dev` keeps incremental builds.
4. **Verify with `cargo check` and `cargo clippy`.** Use `cargo build` / `cargo test` only when
   something has to actually run. **Never build a release "to try it"**; release builds happen
   only when the maintainer approves a release.
5. **No test files or fixtures over 100 MB** in the scratchpad or the repo. Generate them inside
   the test and delete them right after.
6. **Remove worktrees when their work is done**: the worktree and its branch, once the branch is
   merged or the maintainer says it's no longer needed.
7. Changes to build profiles in `src-tauri/Cargo.toml` are **proposed with before/after
   measurements** (target size, build time) and applied only after the maintainer approves.

## How it works (30 seconds)

1. The UI calls `invoke("command", args)`. Each command is a `#[tauri::command]` in
   `src-tauri/src/*.rs` and is listed in `lib.rs`.
2. Listing, preview and settings commands return their result directly.
3. `upload` and `download` return a **job id** right away and run in the background. A
   `Job` emits a `"job"` event every 250 ms plus a final one. `jobs.ts` renders those events
   and refreshes the pane that shows the destination folder.
4. The two panes are the same `Pane` class. `key` is the S3 key on the remote pane and the
   absolute path on the local pane. `transfer(fromPane, items, targetDir?)` in `actions.ts`
   is the one place that decides between upload and download.

Full detail, including the command table, event schema and data flows, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Invariants: do not break these

- **Path-style addressing defaults to ON.** Self-hosted S3 needs it ([ADR-007](docs/DECISIONS.md#adr-007)).
- **Checksums are `WhenRequired`.** Don't remove this from `s3::make_client_in`; it breaks MinIO and older servers ([ADR-004](docs/DECISIONS.md#adr-004)).
- **The app never permanently deletes or overwrites local files.** Downloads go to `name (n).ext` and stream through `.part` files ([ADR-006](docs/DECISIONS.md#adr-006)). The only way local files leave is **Move to Trash** (`trash.rs`), recoverable from the OS Trash ([ADR-023](docs/DECISIONS.md#adr-023)), or, for sync pairs, the pair's versions vault, whose expired files go to the Trash ([ADR-059](docs/DECISIONS.md#adr-059)).
- **Automatic folder scans stay polite** ([ADR-022](docs/DECISIONS.md#adr-022)): low-priority threads, same volume as home, and never into macOS privacy-protected folders the user hasn't opened (`sizes.rs::protected`). Otherwise just opening Home makes macOS ask for Documents/Desktop/Downloads access.
- **Reach remote storage only through `state.remote(account)?` → `Remote` methods** ([ADR-025](docs/DECISIONS.md#adr-025)). Never build an SDK client in a command: `Remote` carries per-account caches (on AWS, each bucket's region, [ADR-017](docs/DECISIONS.md#adr-017)). New providers are a new `Remote` variant.
- **`safe_rel()` must wrap every object key that becomes a local path.** It is the path-traversal guard.
- **Drag between panes uses mouse events, not HTML5 drag-and-drop.** HTML5 DnD is broken on Windows while Tauri's file drop is enabled ([ADR-003](docs/DECISIONS.md#adr-003)).
- **Escape every untrusted string before it goes into `innerHTML`** (file names, keys, errors), using `esc()`. Text previews use `textContent`.
- **TLS is never switched off.** Self-signed servers are handled by pinning one certificate per account (`tls.rs`); don't add an "accept invalid certificates" option.
- **Secrets never go into a child's environment, a file or a command line.** `ssh` gets SFTP passwords through `askpass.rs` (the app binary answers `SSH_ASKPASS` over 127.0.0.1 with a one-time token); `run()` checks for askpass mode before anything else.
- **The diagnostic log (`diag.rs`) gets server errors only through `diag::log`, which redacts signatures, key ids and tokens.** Never log a request's headers or a secret key; add new patterns to `redact` (and its test) when a provider echoes something sensitive.
- **Secrets stay in the backend.** Secret keys live in the OS credential store (`secrets.rs`, [ADR-020](docs/DECISIONS.md#adr-020)); `config.json` (mode 600) holds them only when no store exists. Every command that returns `Settings` must return `config::redacted()`, and none goes into logs or errors.
- **Never lose or rotate the updater signing key** (`~/.tauri/noexplorer-updater.key` on the maintainer's Mac, plus the repo secret `TAURI_SIGNING_PRIVATE_KEY`). Installed apps only accept updates signed by it; a new key means every user has to reinstall by hand ([ADR-015](docs/DECISIONS.md#adr-015)).
- **Closing the window hides to the tray; it doesn't quit** (when `general.run_in_background` is on). Code that must run "on exit" has to handle `app.exit()` from the tray, not window close.
- **The UI is in English.** User-facing strings live in the TS files and `index.html`.

## Recipes

**Add a backend command**
1. Write `#[tauri::command] pub async fn foo(state: State<'_, AppState>, …) -> Result<T, String>` in the right module. Map SDK errors with `util::err`.
2. Register it in `lib.rs` `generate_handler![]`.
3. Add a row to the command table in `docs/ARCHITECTURE.md`. If it returns a new struct, mirror the type in `src/types.ts`.
4. Call it with `invoke<T>("foo", { camelOrSnakeArgs })`. Tauri maps JS camelCase keys to Rust snake_case args.

**Add a UI action** (button, menu item, shortcut)
- Implement the action in `actions.ts` and add a case to `paneAction()`.
- There is no per-selection toolbar (removed in 0.3.1, ADR-019): selection actions belong in the right-click menu, a shortcut and the ⌘K palette (`palette.ts` `build()`). Pane-level tools (filter, refresh, …) go in the `.src` header row in `index.html`.
- Menu item: add it in `menu.ts`. Shortcut: add it in `keyboard.ts`, then update the shortcut table in `README.md` and in `site/src/content/docs/docs/shortcuts.md`.

**Add a preview type:** add extensions in `files.ts` (`KIND`) and a render branch in `preview.ts`. Text types must also be added to `util::is_text_like` in Rust.

**Add a per-account setting:** add the field to `Profile` in `config.rs` (`#[serde(default)]` keeps old files loading), to `types.ts`, to `#acct-form` in `index.html`, and to `FIELDS`/`readForm` in `settings.ts`.
**Add a look/layout preference:** keep it per device in `appearance.ts` (localStorage), add a control to the Appearance tab, and drive it with a CSS variable or `data-*` attribute. Size new CSS from `--fs`/`--fs-sm`/`--fs-xs`, never fixed px font sizes.

**Tune transfer speed:** files in flight: `FILE_CONCURRENCY` in `transfer.rs`; S3 part size/concurrency: the constants at the top of `s3.rs`. Record the reason in ADR-005.

**Add a provider:** add a `ProviderKind` variant (`config.rs`, `types.ts`), a module like `s3.rs` with the same methods, and a `Remote` variant whose `match` arms call it (`provider.rs`). Then the account form fields.

**Add an experimental feature:** add a field to `Experimental` in `config.rs` and `types.ts`, an
entry to `EXPERIMENTS` in `experimental.ts`, and gate the feature with `exp("key")`. Listen for the
`"experimental"` window event if the UI must react when it's flipped.
To graduate one, remove its field, its `EXPERIMENTS` entry and its `exp()` gates, and move its docs
from `experimental.md` into the regular pages (as ADR-038 did).

## Keep docs in sync

| If you change… | …also update |
|---|---|
| A command (add, rename, change args) | `lib.rs` handler list, ARCHITECTURE command table, `types.ts` |
| A `"job"` event field | `jobs.rs` `JobEvent`, `types.ts` `JobEvent`, ARCHITECTURE event schema |
| A shortcut | `keyboard.ts`, README table, `site/src/content/docs/docs/shortcuts.md` |
| A user-visible behavior or setting | The matching docs page in `site/src/content/docs/docs/` |
| Something a user would notice | `CHANGELOG.md` → `## [Unreleased]` |
| An architectural choice or trade-off | Add an ADR to `docs/DECISIONS.md` |
| Known limitations or the plan | `docs/ROADMAP.md` and the **Status** block above |

## Gotchas (each of these has cost time before)

- **Changed the gallery's swipe? Run the gesture QA** (`scripts/qa-gallery-swipe.js`, dev app or browser mock, the pane on screen: `requestAnimationFrame` stops in a hidden page and nothing settles). Slide state lives only in the track (track.ts: `pos`, target, spring); don't add animations or classes that hold a picture's place on their own: that's how pictures got stuck half way.
- **Web wheel events have no trackpad phases, and IPC doesn't keep time with them.** A swipe's end can only be guessed from a pause, momentum looks like a new swipe, and mixing wheel deltas with phases sent over IPC put the last swipe's momentum into the next one (a swipe during a slide was caught wrong). On macOS anything that follows fingers on the pad (`swipe.ts` `follow`) reads only `scrollphase.rs`'s ordered stream (`"scroll-phase"`: touch, deltas, lift) and ignores wheel events.
- **WebKit draws at ~60 fps unless told otherwise**, even on a 120 Hz screen (`PreferPageRenderingUpdatesNear60FPSEnabled`); `framerate.rs` turns that off per webview. Something that follows the fingers draws once per frame (`requestAnimationFrame`), never once per input event: the trackpad's events don't keep time with the screen.
- **Measure before optimizing: `npm run tauri dev` writes `perf.jsonl`** next to the diagnostic log (macOS: `~/Library/Logs/com.vnappmob.noexplorer/`), one JSON line per provider call, thumbnail, nxr answer, navigation, render, scroll and page pause, with provider kinds instead of names (perf.rs, perf.ts; nothing in release builds unless started with `NOEXPLORER_PERF=1`, e.g. `NOEXPLORER_PERF=1 /Applications/NoExplorer.app/Contents/MacOS/noexplorer`). Dev builds don't optimize dependencies, so CPU-bound numbers (image decoding) are many times slower than in a release.

- **Import `invoke` from `./ipc`, never from `@tauri-apps/api/core`.** `ipc.ts` is where the tour's Sample storage (`sample.ts`) answers commands for its made-up account; a direct import would send them to the backend, which doesn't know it.
- **TypeScript 7's DOM types make `el.hidden` `boolean | "until-found"`.** Compare explicitly (`el.hidden !== false`) when you need a boolean.
- **The `hidden` attribute loses to CSS `display: flex`.** `styles.css` has `[hidden]{display:none!important}`. Keep that rule.
- **`requestAnimationFrame` pauses when the window is hidden or covered.** Progress rendering uses `setTimeout` for that reason.
- **Dev builds are lean on purpose** ([ADR-024](docs/DECISIONS.md#adr-024)): `crate-type = ["rlib"]` (desktop only) and no debug info for dependencies. Don't restore the template's `staticlib`/`cdylib` without a mobile target, and don't add `split-debuginfo = "unpacked"` (Windows MSVC rejects it).
- **`tauri::generate_context!()` embeds `../dist`.** Run `npm run build` once before any bare `cargo build/test/clippy` on a fresh clone. CI does this.
- **No Docker on the dev machine** (removed 2026-12-07, [ADR-068](docs/DECISIONS.md#adr-068)). Never write a script or test that needs it. Services for tests are mocks / in-process servers (like the OneDrive mock), plain local processes (`weed`, `rclone serve`), or the home server through `NOEXPLORER_TEST_*` variables (`scripts/.dev-home.env`, git-ignored). `rclone serve s3` is not enough for the S3 tests: the SDK can't parse its multipart answers and it has no policies.
- **Right-click is captured by the app's context menu.** To open devtools in dev builds use **⌥⌘I** (macOS) or **Ctrl+Shift+I**.
- **`npm run tauri dev` restarts the app when any Rust file changes.** Frontend edits hot-reload.
- **CI lints on Linux, but you probably develop on macOS.** Anything used only inside `#[cfg(target_os = "macos")]` (or another OS) becomes an unused import elsewhere and fails `-D warnings`. Use full paths (`tauri::RunEvent::Reopen`) inside cfg blocks instead of top-level `use`.
- **macOS keeps a login item's attribution from its first registration.** Rewriting the LaunchAgent plist doesn't change it; check with `sfltool dumpbtm` and re-register (remove, wait ~10 s, add) by bumping `ENTRY_VERSION` in `autostart.rs` ([ADR-018](docs/DECISIONS.md#adr-018)).
- **An update relaunch reuses the process's arguments**, so a login start (`--hidden`) came back hidden after an update. The updater calls `show_after_relaunch` first, and startup also treats a changed version (`last-version` in the config folder) as a relaunch (`tray::take_relaunch_marker`).
- **Debug builds register "Launch at login" as `NoExplorer Dev`** (`autostart.rs`), never as `NoExplorer`. Before that rule, a dev build's startup `refresh()` rewrote the installed app's login item to `target/debug`. Don't remove the debug-name split.
- **Run dev builds with `--config '{"identifier":"com.vnappmob.noexplorer.dev"}'` when NoExplorer is installed and running.** Otherwise single-instance hands every launch to the installed app, and both share one `config.json`.
- **`"dir-sizes"` only carries the local pane's current folder** (`folder_sizes` sets the focus). To show sizes elsewhere, call `folder_sizes` for that folder. On Linux only a root's top level is watched (inotify limits).
- **Benchmark the scanner:** `cd src-tauri && NOEXPLORER_BENCH_DIR=~/some/big/folder cargo test --release bench_scan -- --ignored --nocapture`. Compare with `du -sk -x` and `ncdu -x -t 8 -0 -o /dev/null` (warm cache; run twice).
- **`reqwest` 0.13 hides `.form()` behind a feature**: `webdav.rs` builds form bodies itself (`FormExt::form_body`) so the shared reqwest build stays unchanged. Install the rustls ring provider before building a client (`webdav::http()` does).
- **Nextcloud: keep sending the session cookie** (`Dav::send` / `keep_cookies` in `webdav.rs`). Basic auth alone makes Nextcloud verify the app password on every request (~100 ms each); with the cookie a PROPFIND drops from ~115 ms to ~13 ms. Requests still carry basic auth, which is what lets writes pass Nextcloud's CSRF check. Route every new Dav request through `self.send(self.req(…))`.
- **Moving bytes goes through `Job::flow(n)`** (count + speed limit + pause) or `Job::gate(n)` before a whole request (then count). A new provider loop must use them, or pause and the speed limit won't apply to it. `.part` handling for downloads is shared: `provider::{part_path, resume_offset, open_part, drop_part}`.
- **Nothing may tick while the window is hidden to the tray** ([ADR-057](docs/DECISIONS.md#adr-057)). Check `tray::visible()` before work that only feeds the UI, don't emit to a hidden webview in a loop, and don't add CSS animations that run forever on elements that stay in the DOM (an animation at `opacity: 0` still drives WebKit's display link). Measure with `top -l 13 -s 5 -stats pid,command,cpu,idlew,power` and `sample <pid> 5` (look for `CVDisplayLink` and `getattrlistbulk`).
- **There can be several windows** ([ADR-060](docs/DECISIONS.md#adr-060)). Layout keys that belong to one window (`localPath`, `views`, `split`) go through `wkey()`. Plain `listen` hears events sent to *any* window: listen to window-targeted ones (`tray-*`, `window-visibility`, `xdrag`) with `listenHere`, and send them with `emit_to(EventTarget::webview_window(...))`. Things that must happen once (updates, the resume banner, first-run Settings) check `isMain`. A Pane can't cross windows: drags between windows send `{remote, account, bucket, cwd}` + items.
- **Windows are made hidden and shown after `winstate::restore`, through `winstate::then_show`.** On macOS tao maximizes later, on the main dispatch queue; a window shown first got the zoom animated (it slid in from the side at launch, 0.5.9). Don't add `"visible": true` back or show before `then_show`.
- **Never hold a tray `Mutex` while calling a menu item's `set_text` / `set_icon`.** Those wait for the main thread, and `build_menu` on the main thread takes the same locks: clone the items out first (`tray::refresh`, `set_syncs`). Holding `sync_items` there froze the app at start once windows.rs rebuilt the menu from the main thread.
- **No system notifications** (removed 2026-10-17 at the maintainer's request: each platform behaves differently and macOS asks for permission). Don't add them back; progress lives in the activity card, lanes, beam and tray.
- **The beam reads panes at render time** (`jobs.ts`): `viewFor()` only returns a view that shows the job's account + bucket and isn't connecting/failed. `placement()` is the one rule: beam when the source pane is in the source folder and the destination pane is in the destination folder or above it; otherwise the job is only in the ring's panel. The beam starts at the job's own items (`noteJobItems`, from `transfer()`), never at the current selection. `Pane.render` fires a bubbling `panechange` event that re-aims it. The ring's panel lives inside `#tabs` (raised over `#hub-dim` by `body.hub-open`); its place buttons index `placeBtns`, rebuilt on every list render.
- **Remote views report their state in the list** (`Pane.notice`: connecting / error with Try again), and `Pane.setBusy` shows the loading bar after 150 ms. Don't `fail()` (toast) listing errors of a remote view; `load()` already shows them. `Pane.token` drops answers for an account the view has left.
- **`nxr://` responses must not set `Content-Length`**: the webview adds it, and a duplicate makes macOS video stay at `readyState 0`. Keep the CORS headers too: `fetch()` from the app's origin preflights.
- **Compare must never call a file "verified" without reproducing the server's hash.** Unknown multipart part sizes and KMS ETags count as "same size".
- **`quick-xml` 0.42 gives names as `&str`, and entities arrive as separate `GeneralRef` events** (`parse_multistatus` handles both).
- **The grid view is the same virtualized list** (`Pane.drawGrid`): tiles are `.row.cell` with `data-i`, so selection, drag & drop and menus work unchanged. Thumbnails never use a canvas (remote links usually have no CORS).
- **Answer custom-protocol requests on the main thread** (`proxy::respond`, [ADR-035](docs/DECISIONS.md#adr-035)). From a worker, a request WebKit stopped in between makes it throw an Objective-C exception, and release builds (`panic = "abort"`) die. Tauri's asset protocol does that, so it's off: local media goes through `nxr://` (`localSrc`).
- **File lists are virtualized** ([ADR-021](docs/DECISIONS.md#adr-021)). Only rows near the viewport exist as `.row` elements. Read rows from `pane.view` / `pane.selected`, scroll with `selectIndex`, and keep every row the same height.
- **`isRemote` means "reads remote storage", `onRight` means "the remote side"** ([ADR-070](docs/DECISIONS.md#adr-070)). This computer's pane on an iPhone / iPad has an account (`onDevice`) and lists, copies and previews like a remote view, but it's still the left side: layout, tabs and "the other side" use `onRight`. Tabs, windows and the saved layout keep its `place` (`::device/<UDID>/<folder>`), not `cwd`.
- **There is no global account or bucket any more** ([ADR-029](docs/DECISIONS.md#adr-029)). Each remote view has its own; pass `view.where()` to every remote command. `remote` from `panes.ts` is a *live* binding to the last-focused view: read it at call time, never cache it in a module-level const.
- **Never take the same `Mutex` twice in one expression or struct literal.** The first guard lives until the end of the statement, so the second `lock()` deadlocks (std mutexes aren't reentrant). This shipped in 0.4.4 inside `Job::event` and hung every transfer; `jobs::tests` guards it.
- **Dev builds keep their secrets under the `com.vnappmob.noexplorer.dev` keychain service** (when run with that identifier). On macOS `tauri dev` builds through `scripts/dev-cargo.sh` (`tauri.macos.conf.json` → `build.runner`, which Tauri calls as `<runner> run <flags> -- <args>`), signing the debug binary with a fixed Apple Development identity so Keychain's "Always Allow" survives rebuilds ([DEVELOPMENT.md](docs/DEVELOPMENT.md#first-run)). Keep `--release` passing straight through: CI's release build goes through the same runner.
- **Sync and Compare match paths in Unicode NFC** (`util::nfc`). macOS file names are NFD, Nextcloud's NFC: compared as bytes, every Vietnamese name was two files and re-uploaded on every run. Server names that aren't NFC are remembered (`rkey`); on macOS local files open by their NFC path.
- **Tauri drop positions are typed as physical pixels but only Windows sends physical ones.** macOS and Linux (wry 0.57) send logical points = CSS pixels. `dnd.ts` `DROP_SCALE` divides by `devicePixelRatio` on Windows only; dividing on macOS halved the position and drops on the right landed on the left pane.
- **The website deploys from Cloudflare, not GitHub Actions.** Workers Builds watches the repo. Build logs live in the Cloudflare dashboard (Workers & Pages → `noexplorer-site` → Deployments), not under Actions.
- **"A timestamp was expected but was not found" in the macOS release job** is Apple's timestamp server failing, not our code. Re-run only that job (`gh run rerun <id> --failed`); it uploads into the same draft and tauri-action merges its entries into `latest.json`.
- **The home page presents NoExplorer as an alternative to Finder / File Explorer, with cloud and sync built in** (maintainer, 2026-12-06: "alternative", never "replacement"; other companies' names only as plain words, never their logos, see the Trademarks docs page): the explorer comes first, then remote storage, then sync (beta); it's written for search. Its parts: the hero, a carousel of real screenshots (the `shots` array in `index.astro` → `public/shots/<id>.jpg` and `<id>-dark.jpg`, 1800×1075 JPEG; `app.js` `carousel()`), the explorer feature grid, measured benchmarks only (ADR-022 scanner vs du/ncdu, Nextcloud session reuse), "Steady by design", cloud, sync, and a FAQ whose text is also the FAQPage JSON-LD (the `faq` array). Feature detail goes into the docs pages. The screenshots are the real frontend in a browser with a mocked Tauri backend and sample data, rendered by headless Chrome at 2× (the mock script isn't in the repo). Retake them when the UI changes. `public/og.png` (1200×666) is the title over `shots/main.jpg`.
- **The workflow token can't create releases in the vnappmob org** (403 "Resource not accessible by integration"). Create the draft with `gh release create vX.Y.Z --draft --verify-tag` right after pushing the tag; `tauri-action` uploads into it.
- **macOS signing secrets live in GitHub Actions.** Without them `release.yml` still builds, but unsigned ([docs/RELEASING.md](docs/RELEASING.md)).

## Conventions

- Formatting: Prettier (width 120) for TS, `rustfmt.toml` (width 120) for Rust. Run `npm run fmt`.
- Comments explain *why*, not *what*. Each module starts with a header comment that says what it owns.
- Commits use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `ci:`, `release:`).
- No new runtime dependencies without a reason in the PR. Bundle size and simplicity are features.
