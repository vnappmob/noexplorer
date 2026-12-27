# Architecture

This is the deep reference. For orientation, read [AGENTS.md](../AGENTS.md) first.

## Overview

```
┌──────────────────────────── NoExplorer process ─────────────────────────────┐
│  Webview (src/*.ts, index.html)                Rust core (src-tauri/src)     │
│  ┌──────────────┐  ┌──────────────┐  invoke()  ┌─────────────────────────┐   │
│  │ local Pane   │  │ remote Pane  │ ─────────▶ │ #[tauri::command]s      │   │
│  │ (left)       │  │ (right)      │            │ config/remote/transfer/ │   │
│  └──────────────┘  └──────────────┘ ◀───────── │ local/jobs              │   │
│   dnd · preview · jobs · settings   "job" event└───────┬───────────┬─────┘   │
│                                                        │           │         │
└────────────────────────────────────────────────────────┼───────────┼─────────┘
            presigned GET (img/video/pdf src) ◀───┐      │ aws-sdk-s3│ std/tokio fs
                                                  │      ▼           ▼
                                          S3-compatible server   Local disk
                                          (AWS, R2, self-hosted)
```

- There is **one process and one window.** The Rust core owns every S3 call and all disk I/O.
  The webview talks to S3 directly in only one case: an `<img>`, `<video>`, `<audio>` or
  `<iframe>` loading a **presigned URL** for the preview.
- Long work (upload/download) runs as **jobs** on Tauri's async runtime (tokio). Short work
  (list, presign, read_text, …) is a plain async command that returns a value.
- **No framework on the frontend.** It uses DOM APIs and template strings. Every list
  re-render goes through `Pane.render()`, and selection changes use `Pane.paint()`, which
  doesn't rebuild the rows.

## Backend modules (`src-tauri/src`)

| Module | Owns | Key items |
|---|---|---|
| `lib.rs` | App bootstrap | `run()`: plugins (opener, dialog), loads the config, wipes the temp dir, registers commands |
| `config.rs` | Accounts | `Profile` (`kind` = provider), `Settings` (upsert/remove/active), `parse_settings` (v1→v2 migration), secrets in the keychain (ADR-020), `is_aws` / `region_from_endpoint` / `effective_region` (ADR-017) |
| `provider.rs` | Provider interface | `enum Remote` (static dispatch, ADR-025): `containers`, `list`, `list_all`, `link`, `read_head`, `mkdir`, `delete`, `upload_file`, `download_file`; `Entry`, `BucketInfo` |
| `s3.rs` | S3 provider | `make_client(_in)` (path-style, checksums), `detect_bucket_region`, `S3` (per-bucket region cache, `client_for`), multipart upload, streamed `.part` downloads, tuning constants |
| `push.rs` | Nextcloud Client Push | Minimal WebSocket client over reqwest's upgraded connection; signs in to notify_push and reports file changes (ADR-059) |
| `webdav.rs` | Nextcloud / WebDAV provider | `Dav` (own client: PROPFIND/GET Range/PUT/MKCOL/DELETE/MOVE), Nextcloud chunked upload v2 and OCS shares, `parse_multistatus`, Login Flow v2 (`nextcloud_login`, `cancel_login`), shared `http()` client (ADR-026) |
| `proxy.rs` | Preview proxy | The `nxr://` scheme: streams `Remote::read_range` to the webview with Range + CORS for providers without presigned URLs, local files (`~local`) and grid thumbnails (`~thumb`; `?<stamp>~big` asks a video for a 1920 px still, the gallery's stage and the preview); answers on the main thread (ADR-035) |
| `thumbs.rs` | Grid thumbnails | 256 px JPEG/PNG thumbnails (macOS: ImageIO, video frames by AVFoundation; OneDrive / Nextcloud: the server's own via `Remote::server_thumb`), LRU caches in memory (16 MB) and on disk (sized in Settings), 128 MB budget for originals in flight; trims WebKit's disk cache at launch (ADR-036, ADR-037, ADR-064..066) |
| `onedrive.rs` | OneDrive provider | `OneDrive`: Microsoft Graph by path, NoExplorer's public Entra app (PKCE, no secret), refresh token in the keychain, ≤ 4 MB PUT or 50 MiB upload-session chunks, 4 parallel ranged downloads ≥ 32 MiB, async copies via the monitor URL, recycle-bin deletes; `onedrive_login` (ADR-045) |
| `devices.rs` | Connected iPhones / iPads (experimental) | usbmuxd listen on its own thread → the account menu's Devices group (`"iphone-devices"` event, `iphone_connected`); device accounts `iphone:<UDID>` without a saved profile (`profile`, used by `AppState::remote`) |
| `iphone.rs` | iPhone / iPad provider (experimental) | `IPhone`: AFC over the system's usbmuxd (`idevice` crate), one container `iPhone` laid out as folders `Media/`, `Apps/<app>/`, `Backup/<app>/` (`route` → internal containers: media area, apps that share files (house_arrest VendDocuments, app list from installation_proxy Browse), a few pooled AFC connections per internal container, temp-name uploads renamed into place; `iphone_devices` (ADR-054) |
| `iphone_backup.rs` | iPhone backups (experimental) | mobilebackup2 backup into the app data folder (`iphone-backups/<UDID>`, sync lock, encryption refused up front), `Index` from `Manifest.db` (SQLite) + archived `MBFile` sizes/dates, `Backup/<app>/` folders (app + its groups and extensions, the rest under `Other`); `iphone_backup`, `iphone_backup_info`, `iphone_delete_backup` (ADR-055) |
| `oauth.rs` | Browser sign-in helpers | Loopback listener for the OAuth redirect (`wait_for_code`), form/query encoding, RFC 3339 timestamps (OneDrive) |
| `compare.rs` | Compare folders | `compare` / `diff`: local walk (junk, symlinks), `Remote::list_files` with hashes, pairing, parallel hash checks (MD5 / multipart ETag / SHA-1), `"compare-progress"` (ADR-028) |
| `state.rs` | Shared state | `AppState { settings, remotes, cancels }`. **`remote(account)`** returns the cached `Arc<Remote>` for a profile id (active when `None`); `set_settings()` drops the clients of changed accounts only |
| `jobs.rs` | Background jobs | `Job` (atomic counters, errors, cancel flag), `Job::spawn` (250 ms ticker + final event), `cancel` |
| `remote.rs` | Browsing commands | Thin wrappers over `Remote`: `list_buckets`, `list`, `remote_size`, `presign`, `media_url`, `read_text`, `mkdir`, `delete` |
| `stream.rs` | Media stream | Loopback HTTP server on 127.0.0.1 (random port, secret token in the path) that relays a provider's ranged GET to the webview's player as bytes arrive, for video/audio previews without presigned URLs (ADR-052) |
| `archive.rs` | Zip / unzip | `compress_local`, `extract_local`, `compress_remote`, `extract_remote`: zip and tar.gz writers, readers for zip, tar (plain, gz, xz, bz2, zst: `unpack.rs`), one compressed file, 7z and rar through `safe_rel`, temp names then rename (ADR-058) |
| `leftovers.rs` | Our own temporary files | `making` (written down until renamed or removed), `handed` (copies other apps were given), swept at launch and hourly while there are any |
| `video.rs` | Videos made smaller (macOS) | `video_ready`, `video_smaller`: AVFoundation reader + writer, one at a time, a new file beside the original, here or on a remote (ADR-094) |
| `rar.rs` | RAR, reading only | `list`, `extract` over the `rars` crate, sets of parts (ADR-086) |
| `passwords.rs` | Passwords of locked archives | `unlock` tries until one fits, `ask` / `archive_password`: a job waits for the window's answer (ADR-087) |
| `sync.rs` | Sync folders | Pairs + per-pair state (`sync-pairs.json`, `sync/<id>.json`: base, versions, ☁ files, mass-deletion pending), three-way `plan` → `one_way` → `apply_modes`, `execute` (full or scoped to changed files; Nextcloud folder ETags reuse the saved listing; renames as `find_moves`/`folder_moves`; per-file run log, failed files with retries, `verify`), versions vault (`vault/<id>/`, server `.noexplorer-versions/`), scheduler (watcher with paths, server watch via Client Push or folder ETag polling, every N min, daily times), autosave/open-file hold-back (ADR-059); tests in `sync/tests.rs` |
| `transfer.rs` | Transfer jobs | `upload`, `download`, `open_object`: expand files, schedule `FILE_CONCURRENCY` at a time, call `Remote::upload_file` / `download_file` |
| `dragout.rs` | Drag out to other apps | `drag_out` (native drag session with file URLs: AppKit on macOS, GTK on Linux), `drag_foreign` (another app's window under the pointer), `drag_out_prepare` (remote files → `$TMP/noexplorer/drag-<uuid>/`) (ADR-053) |
| `local.rs` | Local disk (left pane) | `list_local` (+ crumbs and Places roots; tells `sizes` which private folders were opened), `local_size`, `read_local_text`, `mkdir_local`, `eject_drive`, `open_local`, `reveal`; `drives()` lists disks with their kind and space |
| `scan.rs` | Folder-size engine | Parallel scanner (`scan`, `Totals`, `Sink`), macOS `getattrlistbulk` fast path, generic `read_dir` (ADR-022) |
| `sizes.rs` | Live size index | `SizeIndex` (index of watched roots, focus folder, batched `"dir-sizes"` events), polite auto-scan policy, `notify` watchers, `folder_sizes` / `stop_sizes` |
| `trash.rs` | Move to Trash | `trash_local`: NSFileManager (macOS), SHFileOperationW (Windows), freedesktop spec (Linux) (ADR-023); `restore_trashed` puts items back for undo (ADR-075) |
| `clipboard.rs` | System file clipboard | `clip_files_set` / `clip_files_get`: NSPasteboard file URLs (macOS), CF_HDROP + Preferred DropEffect (Windows), nothing on Linux (ADR-074) |
| `officesheet.rs` | Workbooks for the Office viewer beyond the cells on screen | .csv / .tsv read straight from their text (number style and day / month order told from the first 500 rows), a selection's figures, find through every sheet; no app state |
| `officecsv.rs` | Editing .csv / .tsv as a table (ADR-091) | `Table::act` / `lines` / `block`: an `Act`, or whole rows and columns, to the file's new bytes through amba's `DelimitedDoc`, read back before they count; no sessions, no app state |
| `officeedit.rs` | Editing Office files (design O15, ADR-079) | One session per open document: whole-file undo steps, amba's edit + gate, recovery copies, the checked save on this computer and remotes, old versions; `stale` counts formulas that keep an old value |
| `office.rs` | Reading Office files (design O, ADR-078, ADR-089) | amba-office `preview`: system fonts loaded once on first use, a deadline per file, two at a time; the viewer's open documents (`office_open` / `office_page` / `office_close`, at most six, cancelled on close) |
| `media.rs` | Photo / video details, stored previews (F12, ADR-077) | `media_info`: EXIF via `kamadak-exif`, MP4 / QuickTime boxes by hand, from a ranged read of the file's start; `embedded_preview` for thumbs.rs |
| `openwith.rs` | Get info, Open with | `local_info`, `open_with_apps`, `open_with_apps_for` (NSWorkspace on macOS), `open_with` |
| `appmenu.rs` | macOS menu bar | `set_app_menu` builds the native menu from the UI's command list (menubar.ts); clicks come back as a `"menu"` event to the window that sent it |
| `autostart.rs` | Launch at login | `launcher()` via `auto-launch` (bundle id on macOS, AppImage path on Linux), `refresh()` rewrites an enabled entry at startup (ADR-018) |
| `windows.rs` | More windows (ADR-060) | `open_window` / `restore_windows` (`windows.json`), `set_title`, `window_at` + `xdrag` for drags between windows, the tray's window list; document windows `dN` (`open_doc_window`, doc.html) |
| `scrollphase.rs` | Trackpad stream (macOS) | A local NSEvent monitor for precise scroll events; emits `"scroll-phase"` `{p, dx, dy, t}` to the window under the fingers (touch, began, sideways deltas, ended / cancelled; no momentum) and passes the event on |
| `framerate.rs` | Full frame rate (macOS) | A plugin that turns off WebKit's `PreferPageRenderingUpdatesNear60FPSEnabled` flag in each new webview (through WKPreferences' private feature list, each call checked), so ProMotion screens get 120 frames a second |
| `jumpmenu.rs` | Dock and tray folder menus (ADR-071) | `set_jump_menu` stores each window's part; `rows` builds one list of rows + actions (windows → panes → folders, Recent, New Window) for both menus; macOS: `applicationDockMenu:` added to tao's app delegate, an NSMenu with a target object; `tray.rs` puts the same rows in the tray's middle |
| `winstate.rs` | Window size and place | `window-state.json` by window label: recorded on move / resize (written 0.5 s after the last change), restored when a window is made; maximized and full screen too; places on no screen are skipped |
| `tray.rs` | Tray / menu-bar icon | Menu (status line, up to 5 transfer rows, the S3 accounts (✓ = active) or "Add S3 Account…", Check for Updates / Quit), macOS % title, `show_main`/`hide_main` (Dock icon toggles via activation policy), `on_job` fed by `jobs.rs`, `set_accounts` fed by `config.rs` |
| `util.rs` | Pure helpers | `err`/`humanize` (S3 code + message + hint for common mistakes), `safe_rel` (traversal guard), `unique_path`, `job_label`, `file_name`, `is_text_like` |

## IPC commands

Arguments are passed from JS as an object. Tauri converts camelCase keys to snake_case.
Every command returns `Result<T, String>`, and the error string is shown to the user as-is.
Remote commands (`list_buckets`, `list`, `remote_size`, `presign`, `read_text`, `mkdir`, `delete`,
`upload`, `download`, `open_object`) also take an optional **`account`** (a profile id). Omitted
means the active account (ADR-025).

| Command | Args | Returns | Module | Notes |
|---|---|---|---|---|
| `get_settings` | – | `Settings` | config | All accounts plus the active id, with secrets blanked (`redacted`). No profiles means first run → the UI opens Settings |
| `test_profile` | `profile` | `string[]` buckets | config | An empty secret uses the saved one. Falls back to `HeadBucket(profile.bucket)` if ListBuckets is denied |
| `save_profile` | `profile` | `Settings` | config | Upsert (an empty `id` means new; an empty secret keeps the saved one), make it active, store the secret in the OS keychain, write `config.json` (0600), rebuild the client |
| `delete_profile` | `id` | `Settings` | config | Also deletes its keychain entry. If it was active, the first remaining account becomes active |
| `set_active_profile` | `id` | `Settings` | config | Switches the remote pane's account. Running jobs keep their own client |
| `reorder_profiles` | `ids` | `Settings` | Accounts in the order dragged in Settings → Accounts; ids not named keep their order after |
| `save_general` | `general` | `Settings` | config | Everything in Settings but accounts and appearance (`config::General`) |
| `autostart_enabled` | – | `bool` | autostart | Is "Launch at login" registered with the OS |
| `set_autostart` | `enabled` | – | autostart | macOS: LaunchAgent **with `AssociatedBundleIdentifiers`**; Windows: Run key; Linux: `.desktop` autostart. Starts with `--hidden` |
| `list_buckets` | – | `BucketInfo[] {name, region}` | config | Buckets of the active account. `region` comes from AWS ListBuckets (null elsewhere) and is shown as a badge in the bucket menu |
| `remote_size` | `bucket, prefix, cap?` | `SizeInfo {bytes, files, partial}` | remote | Recursive. `""` = whole bucket. Lists every object, so it's slow on huge folders. `cap` (automatic sizes, S3/Azure only) stops after that many objects: `partial` = a lower bound |
| `local_size` | `path` | `SizeInfo` | local | Recursive walk; symlinks are not followed (single folder; the local pane uses `folder_sizes`) |
| `folder_sizes` | `path, dirs[], auto` | `DirSizes` | sizes | Sets the focus folder, answers `dirs` + `path` from the index, starts a background scan if needed (`auto` = polite rules; false = Σ, scans everything). More arrives as `"dir-sizes"` |
| `search_local` | `path, query, hidden` | `string` (id) | search | Searches every folder below `path` (parallel walker on `scan::read_dir`, polite folder rules); results stream as `"search"` events |
| `search_remote` | `account, bucket, prefix, query` | `string` (id) | search | Searches below `prefix` from the provider's full listing (files, and folders from their paths); one `"search"` event |
| `cancel_search` | `id` | – | search | Stops a running search |
| `stop_sizes` | – | – | sizes | Clears the focus and cancels the running scan (auto sizes turned off) |
| `volume_info` | `path` | `VolumeInfo {name, total, available}` | local | The disk under `path`, for the storage bar. macOS: NSURL volume resource values (available = "important usage", as System Settings shows); Windows: `GetDiskFreeSpaceExW`; Linux: `statvfs` |
| `nextcloud_login` | `server, id?, name` | `Settings` | webdav | Login Flow v2: opens the browser, polls until approved (20 min), saves the account with its app password in the keychain, makes it active |
| `cancel_login` | – | – | webdav | Stops a waiting `nextcloud_login`, `box_login` or `onedrive_login` |
| `onedrive_login` | `id?, name` | `Settings` | onedrive | Opens Microsoft's sign-in (auth code + PKCE) with a `http://localhost:<random port>` redirect, exchanges the code, saves the account (refresh token in the keychain) |
| `iphone_connected` | – | `IPhoneDevice[]` (+ `connected`, `backup`) | devices | The Devices group: connected devices and those with a backup here; changes also arrive as the `"iphone-devices"` event |
| `iphone_devices` | – | `IPhoneDevice[] {udid, name, class, model, usb, trusted}` | iphone | iPhones / iPads usbmuxd sees (cable before Wi-Fi), with whether the system has a pair record; name and model need no pairing |
| `iphone_about` | `account` | `About` | The card under this computer's pane on a device: name, model, iOS, space (lockdown `com.apple.disk_usage`, AFC as fallback), battery |
| `iphone_backup` | `account` | job id | iphone_backup | Backs up the account's iPhone (job kind `backup`; `bytes_total` is the device's estimate, `local_dir` the backup folder); refuses encrypted backups and a second backup of the same device |
| `iphone_backup_info` | `account, size` | `IPhoneBackup {date, size?, encrypted, running}` or null | iphone_backup | The backup the account reads (its UDID, the connected device, else the latest); `size` walks it |
| `iphone_delete_backup` | `account` | – | iphone_backup | Moves the backup folder to the Trash |
| `compare` | `id, account?, bucket, prefix, local, verify` | `Diff` | compare | Local folder vs remote folder; emits `"compare-progress"`; `cancel(id)` stops it |
| `upload_rel` | `account?, bucket, prefix, root, rels[]` | job id | transfer | Uploads `root/rel` to `prefix + rel` (Compare → Upload) |
| `copy_remote` | `srcAccount?, srcBucket, srcPrefix, items[{key,size}], dstAccount?, dstBucket, dstPrefix, names?` | job id | transfer | Remote → remote (split views, ADR-029). Same S3 account: server-side CopyObject (≤ 5 GB); otherwise relayed through a temp file per object. `names` {key → new name}: Keep both (ADR-073) |
| `download_rel` | `account?, bucket, prefix, root, items[{key: rel, size}]` | job id | transfer | Downloads `prefix + rel` to `root/rel` (`safe_rel`, never overwrites) |
| `trash_local` | `paths[]` | `{done[[original, in Trash]], errors}` | trash | Moves local items to the OS Trash / Recycle Bin, going on past failures. Refuses `/`, home and its parents, and (Windows) drives with no Recycle Bin |
| `delete_local` | `paths` | job id | trash | Delete Immediately (⌥⌘⌫ / ⇧Del, ADR-076): removes for good as an `ldelete` job, children first, never through a symlink; refuses roots, Home, system folders and folders holding a sync pair. The UI asks first |
| `restore_trashed` | `pairs[[original, in Trash]]` | `{done, errors}` | trash | Undo of Move to Trash: moves each item back without replacing anything |
| `list` | `bucket, prefix` | `Entry[]` | remote | One folder level. Folders have `dir: true` and a key ending in `/` |
| `presign` | `bucket, key, secs, inline` | URL | remote | `secs` is clamped to 60 s–7 d. `inline` forces Content-Type/Disposition for preview |
| `media_url` | `bucket, key, size` | URL | remote | Video/audio preview: the presigned link, or the loopback stream (`stream.rs`) for providers without one and for files of 64 MB and up, read ahead (`ahead.rs`) |
| `local_media_url` | `path` | URL | stream | Linux only: a video or sound on this computer as a loopback URL, since GStreamer can't fetch `nxr://`. Other kinds of file are refused |
| `linux_about` | – | `{family, appimage}` | linux | Which package manager this Linux uses and whether this is the AppImage, for the "how to install a decoder" cards (`linuxhelp.ts`) |
| `media_flow` | `url, at` | `{ahead, window, bps, full}` or null | stream | How reading ahead goes from the moment played (`at` 0–1), for the wait in `pace.ts` |
| `read_text` | `bucket, key, max` | string | remote | Range GET `0..max`, decoded as lossy UTF-8 |
| `speed_test` | `id, a, b, plan {bigMb, smallCount, smallKb, both}` | – | speedtest | Starts a speed test between two nodes (`{name, account?, bucket, prefix}`, account null = this computer); `"speedtest"` events carry progress and results; `cancel(id)` stops it |
| `bucket_policy` | `account, bucket` | `string \| null` | remote | The bucket's policy as pretty JSON, null when it has none (experimental `bucket_policy`) |
| `set_bucket_policy` | `account, bucket, policy?` | – | remote | Saves the policy JSON (checked first) or removes it (null) |
| `public_url` | `account, bucket, key` | `string` | remote | A file's unsigned address (AWS virtual-hosted, path-style or the endpoint's host style) |
| `create_bucket` | `account, name` | – | remote | Creates a bucket (S3-compatible, incl. GCS with its project) or an Azure container; name checked first (experimental `create_buckets`) |
| `mkdir` | `bucket, prefix, name` | – | remote | Writes an empty `prefix+name/` marker object |
| `delete` | `account?, bucket, keys[]` | job id | remote | Background job (kind `delete`): folders with everything inside; progress in `files_done/files_total` (S3: per batch of up to 1000, WebDAV: per item); cancellable between steps |
| `remote_move` | `account?, bucket, pairs[[from,to]], copy` | job id | fileops | Rename / move (`copy` false) or duplicate (true) inside one container, server-side (`Remote::transfer_within`); job kind `move` / `dup`; never overwrites |
| `rename_local` | `path, name` | new path | fileops | Same-folder rename; refuses a taken name |
| `move_local` | `paths, dest, names?` | `{done, errors, copy}` | fileops | Same-disk move (`names`: Keep both); refuses taken names and moving a folder into itself. Items on another disk or merging into a folder come back in `copy` for `copy_local` |
| `copy_local` | `paths, dest, mv, names?` | job id | fileops | Local copy / cross-disk move as a job (`lcopy` / `lmove`): folders merge, `.part` files, sizes checked, times kept; a move then trashes the originals unless `general.move_originals` is "keep" (ADR-072) |
| `duplicate_local` | `paths` | `{done, errors}` | fileops | Copies next to the original as "name (2).ext" (symlinks skipped) |
| `clip_files_set` | `paths, cut` | – | clipboard | Puts local files on the system clipboard |
| `clip_files_get` | – | `[[path, dir][], cut, changeCount]` | clipboard | Files on the system clipboard and its change count |
| `local_info` | `path` | `LocalInfo` | openwith | Size, created / modified / opened, permissions |
| `media_info` | `account` (`~local` for this computer), `container`, `key`, `stamp` | `MediaInfo \| null` | media | A photo's EXIF or a video's length, size, codec, audio, location |
| `open_with_apps` | `path` | `[{name, path, default}]` | openwith | Apps that open a file (macOS; empty elsewhere) |
| `open_with_apps_for` | `ext` | `[{name, path, default}]` | openwith | The same for a file type, asked with an empty temp file (macOS; empty elsewhere) |
| `open_with` | `path, app?` | – | openwith | Opens with that app (macOS), the system's chooser (Windows), xdg-open (Linux) |
| `set_app_menu` | `menus[{title, items}]` | – | appmenu | The macOS menu bar (no-op elsewhere) |
| `pause` | `id, on` | – | resume | Pauses / resumes a running job (data flow waits in `Flow`) |
| `interrupted_jobs` | – | `PendingJob[]` | resume | Transfers journaled in `pending.json` that didn't finish (not running now) |
| `resume_job` | `id` | job id | resume | Starts it again with `resume: true`: uploads skip remote files with the same size, downloads skip complete files and continue `.part` files |
| `dismiss_interrupted` | `id` | – | resume | Forgets an interrupted transfer |
| `cert_fingerprint` | `endpoint` | `"AB:CD:…"` | tls | SHA-256 of the certificate an https:// server presents, read without trusting it (to pin it in `Profile.cert_pin`) |
| `upload` | `bucket, prefix, paths, names?` | job id | transfer | `paths` are absolute local files or folders. Folders keep their structure; `names` {path → new name} for Keep both |
| `download` | `bucket, prefix, items[{key,size}], dest?, names?` | job id | transfer | Writes to `dest` (the left pane's folder), else to the configured or OS Downloads folder. With `names` (asked first, ADR-073) folders merge and those items take the new name; without, a taken name becomes `name (n).ext` |
| `open_object` | `bucket, key` | – | transfer | Downloads to `$TMP/noexplorer/<uuid>/` and opens with the default app |
| `compress_local` | `paths, format` (`zip`/`tgz`) | job id | archive | Archive beside the first item, at a free name |
| `extract_local` | `path` | job id | archive | Extracts beside the archive (one top item as itself, else a folder) |
| `compress_remote` | `bucket, prefix, keys, format` | job id | archive | Downloads to temp, archives, uploads into `prefix` |
| `extract_remote` | `bucket, key` | job id | archive | Downloads, extracts in temp, uploads beside the archive |
| `archive_password` | `id, password?` | – | passwords | Answers an `"archive-password"` event `{id, name, last}`, sent to the window whose job or viewer (`id`) waits for an archive's password; null gives up |
| `sync_pairs` | – | `SyncPairView[]` | sync | Pairs with last run, pending deletions, running |
| `sync_save` | `pair` | `SyncPairView` | sync | Adds or updates a pair; a changed folder resets its base; restarts the scheduler |
| `sync_remove` | `id` | – | sync | Removes a pair and its state |
| `sync_now` | `id` | – | sync | Runs a pair now (`"sync"` event when done) |
| `sync_resolve` | `id, delete` | – | sync | Pending deletions: delete on the other side (remote delete / local Trash), or copy back |
| `sync_restart` | – | – | sync | Restarts the scheduler (after the experiment is switched) |
| `sync_set_mode` | `id, rel, mode` (`sync`/`server`/`local`) | `SyncPairView[]` | sync | Choose what syncs for one path; runs the pair in the background |
| `sync_scan` | `pair` | `SyncDiff` | sync | Lists and compares both folders of a pair (saved or not): same / only here / only on the server / different; kept for `sync_tree`; errors are returned, never hidden |
| `sync_tree` | `pair, rel` | `SyncTreeRow[]` | sync | One level of the last `sync_scan`, both sides merged, with each row's differences (folders: everything inside) and mode |
| `sync_cloud` | `path` | `SyncCloudRow[]` | sync | What a local folder keeps only on the server (☁ rows) |
| `sync_versions` | `id` | `SyncVersion[]` | sync | A pair's versions, newest first |
| `sync_restore` | `id, version` | string | sync | Puts a version back (the current copy becomes a version), then syncs |
| `sync_status` | `id` | `Status` | sync | Failed files, the run log (newest first, file by file) and the last check |
| `sync_verify` | `id` | `Check` | sync | Compares both sides in full without changing anything (checksums where the server has them); shows as a job |
| `sync_repair` | `id, rels` | – | sync | Forgets those files' base so the next run compares them afresh, then starts it |
| `drag_out` | `paths` | – | dragout | Starts a native drag of local files from under the pointer (macOS, Linux; errors on Windows, or when the button is already up) |
| `drag_foreign` | `x, y` (screen, logical) | `bool` | dragout | Whether the frontmost window under that point is another app's (macOS, Linux on X11; `false` elsewhere): an in-app drag hands over to `drag_out` there |
| `share_local` | `paths` | — | dragout | Share…: the system share sheet for local paths at the pointer (macOS; elsewhere an error). Remote items go through `drag_out_prepare` first |
| `drag_out_prepare` | `bucket, keys` | `string[]` | dragout | Downloads remote files to `$TMP/noexplorer/drag-<uuid>/` for `drag_out`; returns their paths |
| `cancel` | `id` | – | jobs | Sets the job's cancel flag. In-flight multipart uploads are aborted |
| `list_local` | `path?, hidden` | `LocalListing` | local | No `path` means the home folder; `"::drives"` (`DRIVES`) is the page of drives, which is the parent of a drive's top on Windows. Includes `crumbs`, `roots` (Places, with "☁ " cloud places), `cloud` (mount points of online-only cloud folders → service) `online` (online-only placeholders) and `drives` (`Drive`: name, path, kind internal/external/removable/network, total, available, eject) |
| `read_local_text` | `path, max` | string | local | |
| `mkdir_local` | `path, name` | – | local | Rejects `/`, `\`, `.`, `..` |
| `eject_drive` | `path` | – | local | Only a path `drives()` lists as ejectable; macOS NSWorkspace, Windows Shell "Eject" verb, Linux `gio mount -e` |
| `open_local` | `path` | – | local | Opens with the OS default app |
| `reveal` | `path` | – | local | Shows the item in Finder, Explorer or the Linux file manager |
| `perf_push` | `lines: object[]` | – | perf | Appends the UI's measurements to perf.jsonl (dev builds, or a release started with `NOEXPLORER_PERF=1`; otherwise a no-op) |
| `perf_on` | – | `bool` | perf | Whether the performance log is on (the page can't read the variable) |
| `thumb_cache_info` | – | `[bytes, files]` | thumbs | What the grid thumbnail cache holds on disk (Settings → Browsing) |
| `clear_thumb_cache` | – | – | thumbs | Empties the thumbnail caches (memory and disk) |
| `log_file` | – | `string` | diag | Path of the diagnostic log (created if missing), for Settings → About → Show log file |
| `show_after_relaunch` | – | – | tray | Leaves a marker so the next start shows the window even with `--hidden` (the updater relaunches with the same arguments) |
| `relaunch_updated` | – | bool | tray | Restarts after an update. macOS: a helper waits until this process has ended, then opens the app without `-n`, so the Dock keeps one icon; `false` elsewhere: the UI calls the process plugin's `relaunch()` |
| `window_visible` | – | `boolean` | tray | Whether any window is shown (a login start begins hidden); changes arrive as `"window-visibility"` |
| `open_doc_window` | `account, container, key, title, init` | `string` | windows | A file in a window of its own (`dN`, doc.html → docwin.ts); the window already showing that file is brought forward instead. `init` = JSON `{doc: {account, container, key, name, size, modified, place}}` read as `window.__NX_INIT` |
| `office_open` | `account` (`~local` for this computer), `container`, `key`, `token?` (for `"viewer-load"` and `viewer_cancel`) | `OpenDoc` | office | Reads an Office file, .csv or .tsv (≤ 100 MB) and keeps it open for the viewer: kind, page count when known without layout (`exact`), first page size in points, `simplified` |
| `office_page` | `id, index, sheet?` | bytes (`ipc::Response`) | office | Page `index` (with `sheet`: of that worksheet as the file prints it): u32 LE header length, JSON `{w, h, simplified, fonts}`, then amba's AMBD display list; empty = no such page |
| `office_text` | `id, index` | `string \| null` | office | A page's plain text (find) |
| `office_font` | `id, index` | bytes | office | A face listed in a page's or sheet's `fonts` (empty when there's none) |
| `office_sheet` | `id, sheet` | `{layout, fonts}` | office | A worksheet for the grid: amba's layout JSON (with `sheetNames`, `complete`) and its cells' faces; reads only the sheet's head, so the first screen is quick |
| `office_sheet_full` | `id, sheet` | `{layout, fonts}` | office | Reads the rest of a sheet shown from its head (`sheet_loader` off the document lock, one at a time, 120 s), then answers as `office_sheet` with the exact layout |
| `office_prefetch` | `id` | number of sheets kept | office | After the first sheet: reads every other visible sheet in full off the document, a sheet a step (`prefetch_layouts` / `run_next` / `finish_prefetched_sheet`, each step queued with `office_sheet_full`), so tab switches are cache hits; a clicked tab goes first and `office_sheet` waits for its step instead of reading it again |
| `office_drawings` | `id, sheet` | `{json, fonts}` | office | A worksheet's charts, pictures and shapes (amba's `sheet_drawings_json`, AMBD with cell anchors) and the faces their text uses, for GridViewer's `fetchDrawings` |
| `office_tile` | `id, sheet, rows, cols` | bytes | office | Cells `rows` × `cols` (half-open `[start, end)`) as an AMBT tile |
| `office_find` | `id, sheet, query, caseSensitive, wholeCell` | `[row, col][]` | office | Cells whose shown text matches |
| `office_find_all` | `id, query, caseSensitive, wholeCell, from: [sheet, row, col], limit` | `{hits: {sheet, row, col, text}[], next}` | office | Find in every visible sheet, a page at a time (≤ 1,000); cells the file hides are left out |
| `office_stats` | `id, sheet, rows: [first, last][], cols: [first, last]` | `{count, numericCount, sum, min, max}` | office | A selection's figures at any size; `rows` are the runs a filter leaves in view |
| `office_notes` | `id, sheet` | JSON string `{comments, links}` | office | A worksheet's notes with replies, and its links (amba's `sheet_notes`) |
| `office_sheet_pages` | `id, sheet` | number | office | Pages a worksheet prints on; drawn with `office_page` and `sheet` |
| `office_close` | `id` | — | office | Closes an open document; a page being drawn stops |
| `open_window` | `label?, init?, x?, y?` | `string` | windows | Opens another window (ADR-060): `label` brings back an earlier one, else a new `wN`; `init` = JSON starting layout (`{localPath, views, split}`) the page reads as `window.__NX_INIT`; `x`/`y` = a screen point to open it at (a torn-off tab, `tearoff.ts`), else it cascades |
| `show_place` | `account?, bucket?, key` | – | jumpmenu | Brings the NoExplorer window that was in front forward and sends it `"show-place"`: a folder (`key` ends in `/`) or a file in its folder; used by windows with one file after an extraction |
| `set_jump_menu` | `menu {title, panes [{pane, name, at, account, bucket, prefix, head, nodes [{label, bucket, prefix, on, kids}]}], recent [{label, pane, account, bucket, prefix, at}]}` | – | jumpmenu | The calling window's part of the Dock menu (macOS) and the tray menu (ADR-071, M7); a choice emits `"tray-open-folder"` `{pane, account, bucket, prefix}` to that window |
| `preview_open` | `open` | — | windows | The page's preview opened or closed: while it's open, the window's close button closes the preview (emits `"close-preview"` to that window) instead of the window |
| `restore_windows` | – | `string[]` | windows | The extra windows open at the last quit (`windows.json`), reopened |
| `set_title` | `title` | – | windows | The calling window's title; the tray lists windows by it |
| `office_edit_start` | `id, account, container, key, oldFormat` | `EditState` + `notes` | officeedit | Starts editing an open document (its own switch, `office_edit`): reads the file again, converts an old format unless `oldFormat` |
| `office_edit_apply` | `id, ops` | `{state, doc}` | officeedit | Applies amba's operations as one undo step: gate, reopened, recovery copy written |
| `office_edit_act` | `id, act, dmy` | `{state, doc, note?, count?}` | officeedit | One thing a user does to a sheet (type, paste, fill, sort, merge, filter…): `officecells.rs` plans amba's operations, one undo step |
| `office_edit_cell` | `id, sheet, row, col, dmy` | `CellInfo` | officeedit | What the formula bar and the format bar show for a cell |
| `office_edit_filters` | `id, sheet` | `FileFilter[]` | officeedit | The filters saved in a sheet and its tables |
| `office_edit_block` | `id, sheet, area` | `[area, headed]` | officeedit | The filled block around a cell (sort, filter) and whether its first row is a header |
| `office_edit_places` | `id, index` | `Places` | officeedit | What can be changed on a page or slide, and where it is (`officetext.rs`) |
| `office_edit_read` | `id, spot, from?, to?` | `Reading` | officeedit | A paragraph's or a shape's text, its look between two marks, and why it can't be changed |
| `office_edit_text` | `id, act` | `{state, doc, note?, count?}` | officeedit | One thing a user does to a document or a deck (text, look, join, replace, slides, notes, picture), one undo step |
| `office_edit_undo` | `id, redo` | `{state, doc} \| null` | officeedit | Undo / redo one step |
| `office_edit_check` | `id` | `{is, seen, modified, size, open_elsewhere, copy_name}` | officeedit | Before the save question: is the file still the one read (`same`, `changed`, `gone`, `unsure`, `new`), and is it open in Office |
| `office_edit_save` | `id, seen, old` | `EditState \| null` | officeedit | Saves over the file, the old one to `versions`, `trash` or `beside`; null when it no longer matches `seen` (ask again) |
| `office_edit_save_copy` | `id, name, downloads` | `EditState` | officeedit | Saves as a new file, never over one; editing goes on with it |
| `office_edit_discard` | `id` | – | officeedit | Drops unsaved edits and their recovery copy |
| `office_recovered` · `office_recover` · `office_recover_drop` | – · `id` · `id` | `{id, name, at, account, container, key}[]` · path · – | officeedit | Changes a crash or a quit left: list, save as `name (recovered).ext`, move to the Trash |
| `office_versions` · `office_version_copy` | `account, container, key` · `id` | `{id, name, at, size}[]` · path | officeedit | Old files kept by saving (30 days, 2 GB); one comes back as a new file |
| `photo_info` | `account, container, key` | `{dpi, animated, hdr, taken, location}` | photoedit | What a picture's first bytes say: print size, what can be kept or would be lost |
| `photo_check` | `account, container, key` | `{seen, jpeg, png, fixed}` | photoedit | Before saving: the file's token, free names beside it, why it can't be replaced |
| `photo_save` | raw body + `x-photo` header (percent-encoded JSON) | `{key, name}` or null | photoedit | Writes an edited picture beside the original or over it (ADR-081); null = the original changed, ask again |
| `video_ready` | `path?` | `{can, hevc, free, downloads}` | video | Whether this computer can encode, and room for the copy (no `path`: a remote video, the temp folder) |
| `video_smaller` | `account?, bucket?, key, how {short, rate, sound, hevc, place, limit?, tag}, downloads` | job id | video | Saves a smaller copy as "name tag.mp4"; `downloads`: there instead of beside it (local videos) |
| `text_part` | `account, container, key, start, max, encoding?` | `TextPart` | viewer | A text file a part at a time (512 KB first), with its encoding found from the bytes |
| `text_edit_open` | `account, container, key` | `{text, encoding, bom, token, rid}` | textedit | All of a text file, to edit it; an error says why it can only be read (ADR-088) |
| `text_edit_check` | `account, container, key, token` | as `office_edit_check` | textedit | Before the save question: is the file still the one read |
| `text_edit_save` | `draft {account, container, key, rid, text, encoding, bom}, seen, old` | `{is: saved \| changed \| letters, …}` | textedit | Saves over the file; `changed`: ask again; `letters`: the encoding doesn't have them, nothing was written |
| `text_edit_copy` | `draft, name, downloads` | as `text_edit_save` | textedit | Saves as a new file, never over one |
| `text_edit_draft` · `text_edit_end` | `draft` · `rid, open` | – | textedit | Keeps what isn't saved as a recovery copy; drops it (`open`: editing goes on) |
| `archive_list` | `account, container, key, token?` | `Listing` | viewer | What's inside an archive, nothing extracted; one on a server is downloaded to the temp folder first |
| `epub_open` | `account, container, key, token?` | `Meta {id, title, author, publisher, published, language, uid, cover, chapters [{path, size}], toc [{title, path, anchor, depth}], fixed, rtl}` | epub | Opens a book (≤ 8 at once); one on a server is downloaded to the temp folder first. Its files are then read at `nxr://…/~epub/<id>/<path>` |
| `page_open` | `account, container, key` | `{id, scripts}` | webpage | Lets an HTML page have the files of its folder as `nxr://…/~page/<id>/…` (pictures, styles, fonts, sound, scripts; never outside the folder); `scripts`: may its own run on this system |
| `page_close` | `id` | – | webpage | Lets that folder go |
| `epub_close` | `id` | – | epub | Lets the book go, with its temp file |
| `viewer_cancel` | `token` | – | viewer | Stops a load the viewer started |
| `print_window` | – | – | windows | The system's print dialog for the calling window's page (`WebviewWindow::print`; `window.print()` does nothing in WKWebView). officeui.ts fills `#ox-print` first |
| `window_at` | `x, y` (screen, logical) | `{label, x, y} \| null` | windows | The other NoExplorer window under a screen point, with the point in its page coordinates (drags between windows); `null` on Wayland, which hides positions |
| `xdrag` | `to, ev {phase, x, y, payload}` | – | windows | Relays a drag to window `to` as an `"xdrag"` event (`over` / `leave` / `drop`, or `tab`: a torn-off tab or view moving into that window, `tearoff.ts`) |

## Events

**`"job"`** is emitted by `jobs.rs` every 250 ms while a job runs, plus once at the end.
The TS mirror is `JobEvent` in `src/types.ts`.

```jsonc
{
  "id": "uuid", "kind": "up" | "down" | "copy" | "delete" | "move" | "dup" | "backup" | "zip" | "unzip" | "video" | "sync" | "lcopy" | "lmove" | "ldelete", "label": "a.txt, b.txt +3 more",
  "account": "profile-id", "bucket": "demo", "prefix": "backups/",   // remote side (copy: the destination)
  "src_account": null, "src_bucket": null,         // copy: the source view (for the beam)
  "src_dir": "/Users/me/Projects",                 // upload: local folder; copy: source prefix (route in the ring's panel)
  "paused": false,                                 // experimental resume: paused from the UI
  "files_done": 3, "files_total": 5, "bytes_done": 123, "bytes_total": 456,
  "status": "running" | "done" | "error" | "cancelled",
  "error": null | "2 errors. First: x.bin: …",     // per-file failures don't stop the job
  "dest": "/Users/me/Downloads/x.bin",             // download: what "Show" reveals
  "made": "/Users/me/Downloads/Photos/",           // unzip and video, when done: what came out (path or key; a folder ends in "/")
  "step": "make",                                  // video: "wait" | "get" | "make" | "put"
  "made_size": 0,                                  // video, when done: the copy's bytes
  "local_dir": "/Users/me/Downloads"               // download: refresh the left pane if it shows this folder
}
```

**`"viewer-load"`** `{token, done, total}` is emitted by `viewer.rs`, at most ten times a second, while a remote
file is fetched for the viewer; `token` is the caller's.

**`"dir-sizes"`** is emitted by `sizes.rs` (batched, ~100 ms) while the local pane's folder is
being scanned or changes on disk. The TS mirror is `DirSizes`; `folder_sizes` returns the same
shape.

```jsonc
{
  "folder": "/Users/me/Projects",                 // only sizes for the folder on screen
  "sizes": [{ "path": "/Users/me/Projects/app", "bytes": 1234, "files": 10, "dirs": 2, "skipped": 0 }],
  "total": { "bytes": 99, "files": 9, "dirs": 1, "skipped": 1 } | null,   // skipped > 0: a lower bound (tooltip)
  "scanning": true,                               // more will come
  "relist": false                                 // the folder's own entries changed: list it again
}
```

**`"compare-progress"`** `{id, phase: "listing" | "hashing" | "done", done, total}` (bytes while
hashing) is emitted by `compare.rs` for the Compare dialog.

**`"tray-check-updates"`** is emitted by `tray.rs` when the tray's "Check for Updates…" is
clicked. `updater.ts` runs a manual check. **`"tray-open-account"`** (payload: profile id) and
**`"tray-add-account"`** come from the tray's account items; `settings.ts` switches the remote
pane to that account (or opens the account form) and focuses it. **`"tray-open-sync"`** comes from the tray's
"Open Sync Folders…" (or a pair whose deletions wait for an answer); `sync.ts` opens the Sync
folders window. A tray pair item itself runs that pair in the backend (`sync::run_from_tray`); the
items are fed by `sync.rs` (`tray::set_syncs`) whenever a pair starts or ends a run.

**`"settings"`** (payload: the redacted `Settings`) is emitted whenever settings are saved, so
every window (ADR-060) keeps the same accounts and experiments. **`"tray-new-window"`** comes
from the tray's New Window. The `tray-*` events go to the main window only, and the UI listens to
them with `listenHere` (its own window's target). **`"xdrag"`** (`{phase, x, y, payload}`) is a
drag from another window, relayed by `xdrag`; `dnd.ts` highlights, ghosts and drops.

**`"scroll-phase"`** (payload `{p, dx, dy, t}`, macOS only) is the trackpad's own stream from an
AppKit event monitor (`scrollphase.rs`), sent in order to the window under the fingers: `p` is
`"maybegin"` (fingers touch the pad), `"began"`, `"changed"` (deltas in the page's sense, only while
mostly sideways), `"ended"` or `"cancelled"`; `t` is the event's time in ms. No momentum. `swipe.ts`
drives follow zones (the gallery's picture) from it instead of wheel events: touching catches the
picture, it follows the fingers, and it's decided when they lift.

**`"window-visibility"`** (payload: `true` shown / `false` hidden to the tray) is emitted by
`tray.rs` to each window with its own state, from `show_main` / `hide_main` and when windows
open or close. `main.ts` sets `data-asleep` on `<html>` while hidden,
which stops every CSS animation; `window_visible` gives the state at startup (ADR-057). While
hidden, `sizes.rs` sends no `"dir-sizes"` and only notes changes; it catches up on show.

The UI also uses Tauri's built-in **drag-drop** events (`getCurrentWebview().onDragDropEvent`)
for files dragged in from the OS. A drop on a remote view first opens the files' folder in the
left pane (`local.go` + `selectKeys`, when they share one) and then uploads; a drop on the left
pane is a `move_local` into the target folder (same disk, never overwrite, undoable).

## Data flows

**Upload (drag local → remote, F5, or OS drop on the right pane)**
`dnd.ts`/`keyboard.ts` → `transfer(local, items, targetPrefix)` → `invoke("upload")` →
`collect_uploads` walks folders (skipping `.DS_Store`, `Thumbs.db`, `desktop.ini`) →
6 files in parallel → each file is either a single `PutObject` (≤ 16 MB) or a multipart upload
(parts ≥ 8 MB, ≤ 9 000 parts, 4 in flight; aborted on error) → `"job"` events →
`jobs.ts` re-lists the remote pane when the job's prefix is under the current one.

**Download (drag remote → local, F5)**
`transfer(remote, items, targetDir)` → `invoke("download", { dest })` → folders expand via
`list_all` → local paths come from `safe_rel(key − currentPrefix)` → a top-level name collision
becomes `unique_path` → `GetObject` is streamed into `name.part` and renamed on success →
`"job"` events → the left pane refreshes when `local_dir` is under its folder.

**Preview (Space)**
Remote image/video/audio/pdf: `presign(inline=true)` → a media element's `src`.
Local media: `localSrc(path)` (`nxr://localhost/~local/f/…`, served by `proxy.rs`; Tauri's asset
protocol is off, ADR-035). Pictures the web view can't read (HEIC, TIFF, AVIF, RAW previews) come from
`nxr://…/~img/…` as JPEG or PNG (`pictures.rs`, ADR-083; HEIC through the system's decoder, `heicsys.rs`, ADR-084). Text: `text_part`, put in through
`textContent`. Archives: `archive_list`. Books: `epub_open`, then
`nxr://…/~epub/…` for chapters, styles, fonts and pictures (`bookview.ts`, `epubpage.ts`, ADR-093). HTML: `text_part`, then `page_open` and two sandboxed
frames (`htmlpage.ts`, `htmlbridge.ts`, ADR-095). Anything else shows a card with Open with….
The frame, commands and keys are the same for every kind and in one-file windows (ADR-082).

**Accounts (profiles)**
`config.json` holds `{profiles[], active, download_dir}` (`config::Settings`). The backend keeps
one S3 client, for the active profile. Settings → Accounts: **Save & use** runs `test_profile`
first, and only on success calls `save_profile`. That returns the new `Settings`, and
`applySettings()` then reloads the account picker, the bucket list and the remote pane. The last
bucket and prefix are remembered **per account** (localStorage `bucket@<id>`, `prefix@<id>`).
v1 files (one flat connection) are migrated in memory by `config::parse_settings` and written
back in v2 format on the next save.
Secret keys live in the OS credential store (`secrets.rs`, ADR-020): `config.json` keeps
`keychain: true` and an empty `secret_key`, unless no store is available. The backend fills
secrets in on load (`load_settings`, which also migrates secrets left in the file) and never
sends them to the UI: every command returns `redacted()` settings, and an empty secret from the
form means "keep the saved one".

**Folder sizes**
Local pane (ADR-022): after every listing, `paneHooks.listed` → `sizes.ts::requestSizes` →
`folder_sizes(path, dirs, auto: true)` (when Settings → Browsing → auto sizes is on). Known
totals come back at once. The rest stream as `"dir-sizes"` into the rows (`Item.calc`,
`Item.partial` → a tooltip) and the path-bar total. The storage bar under the pane
(`footer.disk`, `sizes.ts::drawDisk`) shows the folder's total against its disk from
`volume_info`: this folder / other used / available. Rows are redrawn in place (`Pane.repaintRows`), and
re-sorted only when the scan ends if sorted by size. `relist` re-lists the folder (live view).
Σ on the local pane is `folder_sizes(auto: false)`: a full scan including skipped folders.
Remote pane: Σ calls `remote_size` for the selected folders (or the current one) as before.

**Move to Trash**
`actions.ts::trashLocal` (⌘⌫ / Delete, context menu, ⌘K) → `trash_local` → toast, re-list,
select the next row. The size index follows through its watcher.

**Background running and the tray**
`lib.rs` intercepts `CloseRequested`: when `general.run_in_background` is on (the default) it
calls `prevent_close()` + `tray::hide_main()`. On macOS that also switches to the `Accessory`
activation policy, so there's no Dock icon. Jobs keep running, and every tick goes to the UI
(`"job"`) **and** to `tray::on_job`, which updates the menu rows in place and rebuilds the menu
only when the set of rows changes. There are no system notifications (removed in 0.4.8: they
behave differently on every platform and ask for permission). Quit happens only from the tray, ⌘Q, or with
run_in_background off. `single-instance` focuses the running app on a second launch, and
`RunEvent::Reopen` (Dock click) shows the window. Launch at login (`autostart.rs`) passes
`--hidden`, so the app starts in the tray. The tray lists the S3 accounts (`tray::set_accounts`,
called on every settings commit). Choosing one shows the window and opens that account in the
right pane.

**Auto-update (OTA)**
The release workflow signs the update bundles (`*.app.tar.gz`, `*-setup.exe`, `*.AppImage`
→ `*.sig`) with the updater private key (secret `TAURI_SIGNING_PRIVATE_KEY`) and uploads
`latest.json`. Installed apps fetch
`https://github.com/vnappmob/noexplorer/releases/latest/download/latest.json`
(`tauri.conf.json → plugins.updater`), verify the signature against the embedded `pubkey`,
then `downloadAndInstall()` + `relaunch_updated` / `relaunch()` (`updater.ts`). Drafts are invisible to
`releases/latest`, so an update ships only when a release is **published**.

**Window and pane layout (v2, ADR-061)**
On macOS the title bar is an overlay (`titleBarStyle: Overlay`): the traffic lights sit in
`#topbar`'s `.tl-space`, and `data-tauri-drag-region` makes the bar draggable. Under it, the tab
row (`#tabs`, `tabs.ts`): this computer's tabs on the left (`#ltabs`: the open one is `#tab-local`
with the folder tree button (tree.ts `openTree`, design W7), the others `.ltab`, `localtabs.ts`), the transfer ring in the middle (`#hub`),
the top remote view's tab on the right (each lower view's tab sits on its own top edge). A
double-click on a tab expands that side, with a folder tree on its outer edge. Each pane has one
line: Back, the bucket box (accounts with buckets), the path bar (`.pathbar`, navigation only,
DESIGN.md §4: the folder tree, clickable crumbs (empty
space or ⌘L switches to typing a path) and ★), then Filter, List / Grid, New folder and ⋯. Long paths fold into "…" (`Pane.fitCrumbs`, on a
ResizeObserver); a sync pair's folder is a tinted crumb (`paneHooks.crumbs` → `sync.ts markCrumbs`).
The column header's `.count` button shows the item count and the folder's total (`Pane.setTotal`,
fed by sizes.ts, remotesizes.ts and Σ), or the selection's; a click is Σ. Copy path: ⌥⌘C, right-click, ⌘K.
Transfers show in the ring in the middle of the tab row (`#hub`, its panel `#activity`), plus the beam: an SVG arc over `#panes`, computed from the
real element rects on every job tick and resize. Lists are virtualized (ADR-021): `.list > .rows`
is as tall as all rows, and `Pane.drawRows` keeps only the rows near the viewport in the DOM.

**Split remote views (v0.4.4, ADR-029)**
`#remotes` stacks 1–3 remote `Pane`s cloned from `<template id="remote-tpl">`, separated by
`.hsplit` handles (heights are flex-grow ratios). Each view owns `account`, `bucket` and
`buckets`; every backend call passes `view.where()` (`{account, bucket}`), so nothing reads a
global account or bucket. `panes.remote` is an ES live binding to the view that last had focus:
local → remote actions (F5, OS drops onto the left pane's target, Compare) go there. A job
refreshes every view showing its destination, and the beam finds its ends by account + bucket.

**Appearance**
`appearance.ts` stores theme (`system`/`light`/`dark`), text size (13/14/16/18 px) and the pane
split (%) in localStorage. It applies them as `<html data-theme>`, the `--fs` CSS variable and
`#panes --left`. `styles.css` sizes everything from `--fs`. The native window theme follows via
`getCurrentWindow().setTheme()`.

## Frontend modules (`src/`)

| Module | Owns |
|---|---|
| `main.ts` | Boot sequence and per-pane DOM bindings (row selection, dblclick, crumbs, sort headers, footer buttons) |
| `pane.ts` | `Pane` class (`isRemote` = reads remote storage, `onRight` = the remote side; this computer's pane on an iPhone has `onDevice` and a `place` like `::device/<UDID>/<folder>`, ADR-070): `cwd`, `entries` → `view` (filter + sort), `selected`, `load/go/up/render/repaintRows/paint/selectIndex`, virtualized rows (ADR-021), size bars, loading bar (`setBusy`) and remote notices (`showConnecting`, `showError` with Try again → `paneHooks.retry`). Calls `paneHooks.openFile` for files and `paneHooks.listed` after each listing |
| `panes.ts` | `local`, the remote views `remotes[]` (cloned from `#remote-tpl`), `remote` (live binding to the last-focused view), `active`, `addView/closeView`, the `.hsplit` handles, saved layout (`"views"` in localStorage), `setActive`, `switchTo`, `cyclePane` |
| `listcache.ts` | Remote listings kept in memory and IndexedDB (`cachedOrDisk`, `list`, `prefetch`, `dropBucket`, `dropAccount`): `pane.ts` shows a kept one at once and revalidates, `main.ts` prefetches hovered folders (and their first screen of thumbnails), `jobs.ts` drops a bucket after our writes, removing an account drops its listings (ADR-063, ADR-067) |
| `localtabs.ts` | This computer's tabs (W4): the tab list (`wkey("localTabs")`), `openTab/selectTab/closeTab/reopenTab`, the `.ltab` row beside `#tab-local`, tab menus; `ltabAt` for drops |
| `actions.ts` | `transfer`, `openItem`, `copyLink`, `deleteRemote`, `trashLocal`, `mkdir`, `calcSize`, `paneAction(pane, name)` |
| `sizes.ts` | Local folder sizes: `requestSizes`, `stopSizes`, the `"dir-sizes"` listener (rows, path-bar total, live re-list), and the storage bar (`drawDisk`) |
| `dnd.ts` | Mouse-event drag between panes (`armDrag` on mousedown, threshold 5 px, ghost label, drop-target highlight), OS drops, drag-out, and drags between windows (`window_at` + `xdrag`) |
| `tearoff.ts` | Dragging a tab (this computer's, or a remote view's when split) out of its row: a new window at the drop point (`open_window` x/y), or into the window under it (`xdrag` phase `tab`); the tab or view then closes here |
| `jumpmenu.ts` | Every window sends its part of the Dock / tray menus (`set_jump_menu`: its panes, the folders around each from tree.ts, its recent folders) on blur, hide and launch; opens `"tray-open-folder"` in the named pane |
| `windows.ts` | More windows: `applyInit` (a new window's folders), `newWindow`, window titles, `restoreWindows` |
| `preview.ts` | Modal state `pv`, `openPreview`, `previewStep`, `closePreview`; an Office document's viewer (`showOffice`, one open at a time), `openDocWindow` |
| `officeedit.ts` | Editing in a document window: `Editing` (state, one edit after another), every question about saving, closing, old formats and recovered changes, the ⌘S / ⌘Z keys |
| `officeview.ts` | Office documents (design O): `openDoc` / `closeDoc` over office.rs and `OfficeView`, which puts amba-office-render's `PageViewer` (pages) or `GridViewer` + `SheetTabs` (a workbook) in the preview or a document window, registers the faces pages and sheets ask for (once per window), and reports the bar's "Page n of N" / sheet · cell, zoom and Simplified |
| `amba-office-render` (npm, pinned) | amba-office's canvas viewers, the version paired with the crate's (0.10.2 ↔ 0.4.1; no dependencies of its own): AMBD page painter with select / copy / find, AMBT grid |
| `docwin.ts` | A document window (doc.html): one Office document's pages and bar, its own macOS menu while in front, Open with default app; closing it closes the document |
| `jobs.ts` | `"job"` listener, speed smoothing, the transfer ring (#hub, middle of the tab row) and its panel (#activity: each job with its route, a click on either end opens that folder; #hub-dim greys the panes), the transfer beam (#beam, only between panes that show the job's folders, gliding ends) |
| `settings.ts` | Settings dialog (Accounts / General / Appearance / About tabs), account picker and bucket picker, `applySettings()`, autostart toggle |
| `appearance.ts` | Theme, text size, pane splitter (per-device prefs) |
| `providers.ts` | Provider presets (AWS, R2, B2, Wasabi, DO, self-hosted) for the account form; `describeAccount()` |
| `icons.ts` | Stroke icon set (`icon()`, `hydrateIcons()` for `data-icon` placeholders) |
| `popover.ts` | Anchored dropdown menus (account, bucket, this computer): search box, ↑/↓/Enter/Esc |
| `palette.ts` | ⌘K command palette (commands, accounts, buckets, places, files) and path editing (⌘L, `editPath`) |
| `updater.ts` | Update check (startup + every 6 h, tray, Settings), banner, download progress, relaunch |
| `menu.ts` / `keyboard.ts` | Right-click and "⋯" menu / every shortcut |
| `types.ts`, `files.ts`, `util.ts`, `state.ts` | Shared types, file kinds and icons, DOM and format helpers, global `app` state (`cfg`, `bucket`, `showHidden`) |

Imports go one way to avoid cycles: `main → (actions, dnd, keyboard, menu, settings, jobs, preview) → panes → pane → (state, util, files, types)`.
`pane.ts` never imports actions or preview. It calls `paneHooks.openFile`, which `main.ts` assigns.

## Persistence

| What | Where |
|---|---|
| Accounts + General (`Settings`, JSON, mode 0600; secret keys only when no OS store is available) | `<app config dir>/config.json`: macOS `~/Library/Application Support/com.vnappmob.noexplorer/`, Windows `%APPDATA%\com.vnappmob.noexplorer\`, Linux `~/.config/com.vnappmob.noexplorer/` |
| OneDrive refresh tokens | OS credential store, `account = onedrive-refresh:<profile id>` (saved again whenever Microsoft sends a new one) |
| Secret keys | OS credential store: Keychain / Credential Manager / Secret Service, `service = <app identifier>`, `account = <profile id>` |
| Open extra windows (ADR-060) | `<app config dir>/windows.json`: labels reopened at the next start |
| UI preferences (`localStorage`) | Per window (`<label>:` prefix for `w2`, `w3`…): `localPath`, `views`, `split`. Shared: `bucket@<profileId>`, `prefix@<profileId>`, `hidden`, `local.sortBy`, `local.sortDir`, `remote.sortBy`, `remote.sortDir`, `theme`, `textSize`, `split` |
| "Open", drag-out and Share temp files | `$TMP/noexplorer/` (wiped at startup; while running, a copy goes a day after its last use unless an app has it open or it was changed: `leftovers.rs`) |
| Temporary files being made beside the user's | `<app data dir>/making.json`: their paths, so those a killed app left are removed at the next start (`leftovers.rs`) |
| Private folders opened in the app (macOS) | `<app config dir>/granted.json`: lets automatic size scans enter them (ADR-022) |
| Remote folder listings (ADR-063, ADR-067) | Memory (300 folders) and IndexedDB `listings` in the webview's storage (1,000 folders, ≤ 5,000 entries each) (`listcache.ts`) |
| Folder tree (ADR-069) | IndexedDB `trees`, one record per root: the newest 2,000 folder listings + folders unfolded by hand (`tree.ts`) |
| Each account's last bucket + folder (ADR-069) | localStorage `place.<account>` (`panes.ts`), used when a view switches to that account |
| Folder-size index | Memory only (rebuilt on demand, kept fresh by watchers) |

## Security model

- Secrets (S3 secret keys, Nextcloud app passwords, WebDAV passwords) live in the OS keychain
  (ADR-020) and never reach the UI: commands return redacted settings, and Nextcloud sign-in
  stores the app password without passing it through the webview (ADR-026).
- The webview only loads local app assets, presigned S3 URLs and `nxr://` previews (remote
  files streamed by `proxy.rs` for WebDAV/Nextcloud, ADR-026, and local files, ADR-035).
  `csp` is `null` and `nxr://` serves any local path so local preview works anywhere. That is
  acceptable because no third-party content is rendered as HTML: PDFs are forced to
  `application/pdf`, and text goes in through `textContent`. Tightening this is on the
  [roadmap](ROADMAP.md).
- Object keys are untrusted. `safe_rel()` strips `..` and empty segments before a key becomes
  a local path, and every name or key goes through `esc()` before it is put into `innerHTML`.

## Build and release pipeline

`ci.yml`: frontend check/build · Rust fmt/clippy/tests, including the S3 round-trip against
SeaweedFS · compile check on macOS and Windows.
`release.yml` runs on tag `vX.Y.Z`: verifies the version → `tauri-action` builds a universal
macOS build (signed + notarized when secrets exist), plus Windows (msi/nsis) and Linux
(deb/AppImage/rpm) → a **draft** GitHub Release.
Website: Cloudflare Workers Builds deploys `/site` as Workers static assets (`wrangler.jsonc`, custom
domain `noexplorer.vnappmob.com`). The site reads the latest *published* release
from the GitHub API to build its download buttons. Details: [RELEASING.md](RELEASING.md).
