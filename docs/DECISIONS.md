# Architecture Decision Records

Short records of *why* things are the way they are. Each has a status: **Accepted**, or
**Superseded by ADR-x**. To change one of these decisions, add a new ADR. Don't rewrite history.

Template:

```
## ADR-NNN: Title
Status · Date
**Context** — the problem / forces.  **Decision** — what we do.  **Consequences** — trade-offs, what to watch.
```

---

<a id="adr-001"></a>

## ADR-001: Tauri 2 (Rust and the system webview) instead of Electron
Accepted · 2026-10-15

**Context.** The app has to be cross-platform, start fast, and stay small. The tool it
replaces (Cyberduck) is heavy. Node and Rust were both available.
**Decision.** Use Tauri 2: a Rust core with `aws-sdk-s3`, and the UI in the OS webview
(WKWebView, WebView2, WebKitGTK).
**Consequences.** The macOS bundle is about 10 MB instead of about 150 MB. S3 and file I/O
happen natively in Rust, with real multipart concurrency. Webview engines differ between
OSes (see ADR-003). A Linux build needs the webkit2gtk-4.1 system packages.

<a id="adr-002"></a>

## ADR-002: No frontend framework
Accepted · 2026-10-15

**Context.** The UI is two lists, a few dialogs and a progress panel.
**Decision.** Use plain TypeScript and DOM APIs, with Vite as the dev server and bundler.
State lives in the `Pane` instances plus a small `app` object.
**Consequences.** The JS bundle is about 41 KB and there is no framework churn. Rendering is
manual: `Pane.render()` rebuilds rows and `Pane.paint()` only toggles selection classes.
Folders with tens of thousands of items render all rows at once (virtualization is on the
roadmap). If the UI grows a lot, revisit this (Svelte or Solid would be the light options).

<a id="adr-003"></a>

## ADR-003: Drag between panes uses mouse events, not HTML5 drag-and-drop
Accepted · 2026-10-15

**Context.** Files dropped from Finder/Explorer only arrive with absolute paths through
Tauri's native drag-drop handler (`dragDropEnabled: true`). On Windows that handler disables
HTML5 DnD inside the webview.
**Decision.** In-app drags are built on `mousedown` / `mousemove` / `mouseup` (`dnd.ts`):
a 5 px threshold, a floating ghost label, and drop targets found with `elementFromPoint`.
**Consequences.** The same behavior on every OS. Dragging *out* of the window to the OS
desktop isn't possible this way. That would need a native drag plugin (roadmap).

<a id="adr-004"></a>

## ADR-004: Checksums only `WhenRequired`
Accepted · 2026-10-15

**Context.** Recent `aws-sdk-s3` versions add CRC32 checksums to every request by default.
Some self-hosted or older S3-compatible servers reject them or mishandle them, especially
for multipart uploads.
**Decision.** `make_client` sets `request_checksum_calculation` and
`response_checksum_validation` to `WhenRequired`.
**Consequences.** Maximum compatibility. Integrity relies on TLS plus S3's own MD5/ETag
handling, as classic S3 clients do.

<a id="adr-005"></a>

## ADR-005: Transfer tuning — 6 files × 4 parts, 16 MB multipart threshold, parts ≥ 8 MB
Accepted · 2026-10-15

**Context.** The primary use is "back up as fast as possible" to a LAN or VPS MinIO.
**Decision.** Per job: `FILE_CONCURRENCY = 6`; multipart above 16 MB with
`PART_CONCURRENCY = 4`; part size `max(8 MB, size / 9000)`. Each part is read into memory
(not streamed).
**Consequences.** Worst-case memory is about 6 × 4 × part size, around 200 MB for typical
files. It grows with very large files, because part size scales to stay under 10 000 parts.
Many small files are handled well. Downloads stream with a 1 MB buffer and don't use ranged
parallel GETs yet (roadmap). Measured on a laptop against local SeaweedFS in Docker: about
70 MB/s, limited by the server.

<a id="adr-006"></a>

**Update 2026-10-20 (per provider).** `Remote::file_concurrency()` sets files in flight per provider:
6 by default, 3 for OneDrive. The maintainer saw one file upload to OneDrive faster than several at
once; Graph throttles a user's concurrent requests with 429/503 + Retry-After, so extra parallel
files mostly add waiting. Copies between accounts use the smaller of the two. Throttling is
logged (`diag.rs`, path only) so slow runs can be told apart from throttled ones.

**Update 2026-10-22 (moves within a bucket).** S3 and Azure have no rename: moving a folder copies
every object on the server, then deletes the originals. That ran one object at a time, so a folder
of small files waited one round trip per object (500 objects on a local server: 0.9–1.4 s; over the
internet at ~50 ms a request, ~25 s). Copies now run `COPY_CONCURRENCY` = 16 at once (0.27 s on the
same server); the originals are still deleted only after every copy succeeded.

## ADR-006: The app never deletes or overwrites local files
Accepted · 2026-10-15 · amended by [ADR-023](#adr-023) (Move to Trash, never a permanent delete)

**Context.** This is a backup tool, so losing local data is the worst possible failure.
**Decision.** There is no local delete. A download that would collide gets the next free
`name (n).ext`. Bytes stream into `name.part` and are renamed only on success. Cancelled
or failed transfers remove their `.part` file.
**Consequences.** Re-downloading a folder creates `folder (1)/`. A "sync / overwrite" mode
would be an explicit opt-in feature.

<a id="adr-007"></a>

## ADR-007: Path-style addressing is on by default
Accepted · 2026-10-15

**Context.** MinIO and most self-hosted servers don't have wildcard DNS for
`bucket.host` (virtual-hosted style). This was the reason the original user had to tweak
Cyberduck.
**Decision.** `Config.path_style` defaults to `true` in Rust (`Default` + `#[serde(default)]`)
and in the Settings form.
**Consequences.** It works with self-hosted servers out of the box. AWS users can uncheck it.
AWS still accepts path style for existing buckets.

<a id="adr-008"></a>

## ADR-008: Credentials stored in a 0600 JSON file, not the OS keychain
Superseded by [ADR-020](#adr-020) · 2026-10-16

**Context.** The keychain is the gold standard, but cross-platform support is uneven: Linux
needs the Secret Service, and headless setups vary.
**Decision.** Store `config.json` in the app config dir with permissions 0600 on Unix.
**Consequences.** Simple and portable, and the same as most CLI tools (`~/.aws/credentials`).
On Windows the file inherits the user-profile ACLs. Moving to the keychain via the
`keyring` crate is on the roadmap.

<a id="adr-009"></a>

## ADR-009: SeaweedFS for local development and CI
Accepted · 2026-10-15

**Context.** The `minio/minio` Docker image is no longer published, and quay.io needs auth.
**Decision.** `scripts/dev-s3.sh` runs `chrislusf/seaweedfs` with an S3 identity file. The
CI round-trip test uses the same script. (Since ADR-068 SeaweedFS runs as a local process, without Docker.)
**Consequences.** It is the same S3 API with path-style addressing. Behavior specific to
MinIO should still be smoke-tested by hand against a real MinIO before releases.

<a id="adr-010"></a>

## ADR-010: Progress rendering with `setTimeout`, not `requestAnimationFrame`
Accepted · 2026-10-15

**Context.** WebKit pauses rAF while the window is hidden or covered. Users start a big
backup and switch apps, and the panel looked frozen when they came back.
**Decision.** Throttle Transfers-panel renders with a 60 ms `setTimeout`. The backend
already throttles events to 4 per second.
**Consequences.** Progress is always current when the window comes back.

<a id="adr-011"></a>

## ADR-011: English UI, no i18n framework yet
Accepted · 2026-10-15

**Context.** The project is public and open source. The first user is Vietnamese.
**Decision.** All UI strings are English, inline in `index.html` and the TS modules.
**Consequences.** Adding i18n later means extracting strings into a dictionary module. They
are concentrated in `index.html`, `pane.ts`, `actions.ts`, `menu.ts`, `jobs.ts`,
`preview.ts` and `settings.ts`.
**Update 2026-10-18.** An experimental Vietnamese UI (0.4.10, a DOM-rewriting MutationObserver)
froze the window and was removed. The maintainer doesn't want translations: the UI stays English only.

<a id="adr-012"></a>

## ADR-012: Releases are drafts and the website reads the latest release from the GitHub API
Accepted · 2026-10-15

**Context.** Signing and notarization can fail partway through. A broken release must never
reach the website.
**Decision.** `release.yml` creates a **draft**. A human checks the assets and then
publishes it. `site/` calls `api.github.com/repos/vnappmob/noexplorer/releases/latest`,
which ignores drafts, and picks the asset for the visitor's OS.
**Consequences.** The site never needs a redeploy for a new version. If the API rate limit
is hit, the buttons fall back to the Releases page.

<a id="adr-013"></a>

## ADR-013: Host the website on Cloudflare Workers static assets, not GitHub Pages
Accepted · 2026-10-15

**Context.** `vnappmob.com` already uses Cloudflare DNS. GitHub Pages needs manual DNS plus
a repo setting, has a slower CDN, and doesn't support custom response headers. Cloudflare
now recommends Workers static assets over Pages for new sites.
**Decision.** Serve `/site` with Workers static assets (`wrangler.jsonc`, no Worker script).
Deploys use Cloudflare **Workers Builds** (the Git integration): it watches the repo and runs
`npx wrangler deploy`. The custom domain is declared in config, so DNS and TLS are automatic.
**Consequences.** Faster global delivery, `_headers` for security and caching, a custom 404
page, preview URLs on pull requests, and an instant rollback (`wrangler rollback`). No API
tokens or secrets in GitHub. The trade-off: deploy logs and the repo connection live in the
Cloudflare dashboard, not in `.github/workflows`. (An earlier draft deployed through a GitHub
Action with `wrangler-action`. It was dropped because Workers Builds needs no secrets.)

<a id="adr-014"></a>

## ADR-014: Multiple S3 accounts live in one `config.json` (v2) with a single active client
Accepted · 2026-10-15 · extends ADR-008 · the single client is replaced by [ADR-025](#adr-025)

**Context.** Users back up to more than one server (home NAS, company MinIO, R2…).
**Decision.** `config.json` becomes `{profiles[], active, download_dir}`. The backend holds one
S3 client, for the active profile. Jobs clone it at start, so switching accounts mid-transfer is
safe. v1 files are migrated in memory on load (`parse_settings`) and written back as v2 on the
next save. Last bucket and prefix are remembered per profile in localStorage. Appearance
(theme, text size, split) is a per-device UI preference, so it lives in localStorage, not in
`config.json`.
**Consequences.** The remote pane always shows a single account. Two remote panes, or copying
between accounts, would need a client per pane (roadmap). Secrets for all accounts sit in the
same 0600 file. The keychain move (roadmap) should cover all profiles. (Done in ADR-020.)

<a id="adr-015"></a>

## ADR-015: Auto-update through Tauri's updater with GitHub Releases as the feed
Accepted · 2026-10-15

**Context.** Users shouldn't have to download and reinstall for every version.
**Decision.** `tauri-plugin-updater` with one endpoint:
`releases/latest/download/latest.json`. `tauri-action` generates that file and the `.sig` files
when `bundle.createUpdaterArtifacts` is on and `TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)` are set.
The app checks at startup and every 6 h (if `general.check_updates`), shows a banner, and
installs only after the user clicks (it asks first when transfers are running). The keypair was
generated on 2026-10-15. The private key and its password live in `~/.tauri/noexplorer-updater.*`
on the maintainer's machine and as repo secrets. The public key is embedded in `tauri.conf.json`.
**Consequences.** Shipping an update means publishing a release. Drafts are never served. **The
private key must be backed up.** Losing it means existing installs can't verify new updates, and
users must reinstall manually once. v0.1.0 has no updater, so its users need one manual upgrade.
Verified end-to-end on macOS: an installed v0.2.0 updated itself to v0.2.1 through the banner (2026-10-15).

<a id="adr-016"></a>

## ADR-016: Tray / menu-bar app with hide-on-close
Accepted · 2026-10-15

**Context.** Long backups should keep running when the user closes the window, and they should
be able to glance at progress.
**Decision.** A tray icon (template icon on macOS) with live transfer rows and a % title on
macOS. Closing the window hides it when `general.run_in_background` is on (the default). On
macOS the Dock icon is hidden too (`ActivationPolicy::Accessory`). (Notifications when a job
finished were removed on 2026-10-17: the maintainer doesn't want them, since each platform
handles them differently and macOS asks for permission.) `single-instance` and launch-at-login
(`--hidden`) complete the background-app behavior.
**Consequences.** "Quit" is now an explicit action (tray menu or ⌘Q). The tray menu is rebuilt
only when its rows change and texts update in place, so an open menu doesn't flicker. Linux
tray support depends on the desktop environment (AppIndicator).

<a id="adr-017"></a>

## ADR-017: AWS S3 is special-cased: SDK endpoint resolution and a region per bucket
Accepted · 2026-10-15

**Context.** A user pointed an account at `s3.amazonaws.com` with Region `ap-southeast-1` and
got `AuthorizationHeaderMalformed … expecting 'us-east-1'`. AWS signs per region, the global
endpoint only accepts us-east-1, and one AWS account's buckets can live in different regions.
Generic "endpoint + region" settings can't express that.
**Decision.**
- `config::is_aws()`: an empty endpoint or `*.amazonaws.com(.cn)` means AWS. For AWS the
  endpoint field is ignored and the SDK resolves `s3.<region>.amazonaws.com` itself. Bucket
  names with dots automatically fall back to path-style there.
- `region_from_endpoint()` reads the region out of regional hosts (AWS, Wasabi, B2,
  DigitalOcean, Linode), and `effective_region()` lets it win over the Region field, because a
  mismatch can never work.
- `AppState::client_for(bucket)`: on AWS, each bucket's region comes from `ListBuckets`
  (`BucketRegion`) or a `HEAD Bucket` (`x-amz-bucket-region`, also present on the 301).
  It's cached and served by a client for that region. Other providers always use the single client.
- The account form has provider presets (AWS, R2, B2, Wasabi, DO Spaces, self-hosted) with hints.
  Errors go through `util::humanize` (S3 code + message + hint) instead of the SDK's debug chain.
**Consequences.** AWS works with an empty endpoint and any default region, across regions,
with no settings to get wrong. Every command that talks to a bucket must use
`state.client_for(&bucket)` (not `state.client()`). The region cache resets whenever settings change.

<a id="adr-018"></a>

## ADR-018: Own launch-at-login module instead of tauri-plugin-autostart
Accepted · 2026-10-15

**Context.** With the plugin's LaunchAgent, macOS System Settings → Login Items → *Allow in
the Background* listed the item under the **code-signing developer's name** ("Khoa Luu")
instead of "NoExplorer". The plist had an empty `AssociatedBundleIdentifiers`, and the plugin
gives no way to set it. `SMAppService.mainApp` would show the app properly but can't pass
`--hidden` (start in the tray).
**Decision.** `autostart.rs` uses the `auto-launch` crate directly (the same crate the plugin
wraps). It keeps the LaunchAgent and sets `AssociatedBundleIdentifiers =
[com.vnappmob.noexplorer]`, so macOS 13+ attributes the background item to the app. The
label and app name are unchanged, so enabling overwrites the old entry. `refresh()` rewrites
an enabled entry at every launch, which repairs entries made by ≤ 0.2.1 and follows a moved app.
**Consequences.** Two Tauri commands replace the plugin's JS API. One less plugin and
capability. macOS may show a "Background Items Added" notice once when the entry is rewritten.

**Correction (v0.2.3).** Rewriting the plist was not enough. `sfltool dumpbtm` showed the
item with `Assoc. Bundle IDs: [com.vnappmob.noexplorer]` but still `Parent Identifier: Khoa
Luu`, because Background Task Management picks the parent only when the item is first
*added*. Removing the plist, waiting until BTM dropped the record (about 10 s), and adding
it back re-parented it to `2.com.vnappmob.noexplorer` (type app). `refresh()` now does that
once per install (marker file `autostart-entry-version` = `ENTRY_VERSION`, on a background
thread with a 12 s delay). Bump `ENTRY_VERSION` whenever entries must be re-created from scratch.
Verified on the maintainer's Mac (2026-10-15): after the remove → re-add, System Settings →
Login Items shows "NoExplorer". The automatic one-time path in `refresh()` uses the same
steps but hadn't run on a real stale install yet when v0.2.3 shipped.

<a id="adr-019"></a>

## ADR-019: v0.3 UI: a modern skin on the classic dual-pane layout
Accepted · 2026-10-15

**Context.** The maintainer wanted a clearer, current-looking UI that keeps the two-pane split
(the "previous generation" idea). The design was agreed on the canvas "NoExplorer UI Redesign"
before implementation.
**Decision.**
- Two header rows per pane: source chips (account › bucket as dropdowns, or "This computer")
  over a separate path bar with editable crumbs, copy and Σ.
- No transfer buttons between the panes: they made the window narrower. Transfers come from
  drag, the right-click menu, F5, or ⌘K.
- Context lives in floating layers: the activity card and an animated beam while transferring.
- A ⌘K palette for commands, accounts, buckets, places and files.
- Faint watermarks (a computer / clouds) mark local vs remote at a glance.
- Geist and Geist Mono are bundled (`@fontsource-variable/*`, no network). Stroke icons replace
  emoji. Tokens are redefined for light and dark, and everything sizes from `--fs`.
- The macOS title bar is an overlay, so the search bar shares the row with the traffic lights.
**Consequences.** About 70 KB of JS (was about 45 KB) plus about 150 KB of fonts. Windows and
Linux keep their native title bar above `#topbar`. Animations stop under
`prefers-reduced-motion`. Dropdowns use our own `popover.ts` instead of native `<select>`, so
keyboard access is implemented there.
**Amendment (v0.3.1).** The floating selection bar is gone: it was noisy and easy to click by
accident, and the right-click menu already has every action. The selection count and size show in
the column header instead.
**Amendment (v0.3.2).** The watermark is a fixed background at the bottom of the pane, behind the
transparent list (`.mark` z-index 0, `.list` z-index 1). Rows scroll over it, so it is always
visible. (0.3.1 stacked it after the last row, which still hid it in long folders.)

<a id="adr-020"></a>

## ADR-020: Secret keys in the OS credential store
Accepted · 2026-10-16 · supersedes [ADR-008](#adr-008)

**Context.** The app replaces Cyberduck, which keeps secrets in the Keychain, and it is used for
production buckets. Plain-text secrets in a 0600 file block other OS users. They don't stop any
process running as the same user, and they end up readable in backups. The UI also received every
secret through `get_settings`, which it never needed.
**Decision.**
- `secrets.rs` stores each account's secret with the `keyring` crate (v4, default mode): macOS
  Keychain, Windows Credential Manager, Secret Service on Linux (zbus, pure Rust). Entry =
  `service: <app identifier>`, `account: <profile id>`. Dev builds run with the `….dev` identifier,
  so they never touch the installed app's entries.
- `config.json` keeps `keychain: true` and an empty `secret_key`. When the store is unavailable
  (a minimal Linux box), the secret stays in the 0600 file as before, and saving retries the store.
- Existing files are migrated on launch (`load_settings`). Deleting an account deletes its entry.
- Secrets never go to the UI: every command returns `config::redacted()` settings. The form's
  empty secret means "keep the saved one" (`keep_secret`).
**Consequences.** One new dependency (`keyring` plus its platform stores). On macOS the item is
tied to the app's code signature, so signed updates read it without a prompt. If the signing team
ever changes, macOS asks once per machine. Ad-hoc-signed dev builds may prompt after a rebuild.
Copying `config.json` to another machine no longer carries the secrets, and downgrading to 0.3.x
shows an empty secret: re-enter it in Settings.

<a id="adr-021"></a>

## ADR-021: Virtualized file lists
Accepted · 2026-10-16

**Context.** Dragging the splitter in a 3,000-file folder took about 55 ms per mouse move (under
20 fps). Every width change re-laid out every row in both panes. Disabling animations, shadows,
`contain` and `content-visibility` made no measurable difference; only fewer row elements did.
**Decision.** `Pane` keeps only the rows near the viewport in the DOM (`drawRows`, 15 rows of
overscan on each side) inside `.rows`, which is as tall as all rows (`padding-top` = rows above).
Row height is measured from a rendered row and re-measured on the `textsize` event. Scroll and
resize call `drawRows` directly (no rAF, which pauses in covered windows), and it returns early
while the visible rows are already present. `selectIndex` scrolls with `reveal(i)` because the
target row may not exist yet.
**Consequences.** About 1 ms per splitter move in the same folder. Scrolling and refreshes are
cheap for very large buckets too. Rows must keep one fixed height. Code must read rows from
`view`/`selected`, never by querying `.row` elements, which only cover the visible window.

<a id="adr-022"></a>

## ADR-022: Own folder-size scanner and a live size index
Accepted · 2026-10-16

**Context.** The maintainer used ncdu for disk usage and wanted the local pane to show folder
sizes on its own, faster than ncdu and without a slow, blocking scan. Re-walking each folder on
every visit (the old `local_size`) repeats work. Scanning everything automatically would read
the disk constantly, and on macOS it would raise privacy prompts for Desktop/Documents/Downloads
just from opening Home.
**Decision.**
- `scan.rs` is our own parallel scanner, with no walker crate. On macOS one `getattrlistbulk`
  call returns name, type, device, inode, link count and size for a batch of entries, instead of
  one `stat` per file. Elsewhere `read_dir` is used. Workers go depth-first on their own stack and
  share half of it only while another worker is idle. Totals bubble up lock-free (a `pending`
  counter per folder). Rules: apparent size, hard links counted once, symlinks not followed,
  mount points not entered. Threads are capped at 6, where scaling stops.
- `sizes.rs` keeps an index (`path → Totals`) of finished roots, at most 6 roots and 1.5 M
  folders, least recently used dropped first. Each root is watched with the `notify` crate
  (FSEvents / ReadDirectoryChangesW natively recursive; inotify only on the root, because of its
  per-folder watch limit). A change re-reads just that folder and applies the difference to its
  ancestors. Watched roots below a new scan are reused instead of being walked again. The
  `notify` crate is a thin layer over the OS APIs, so writing our own gives no speed.
- The UI asks for sizes when the local pane lists a folder (`folder_sizes`). Results stream as
  `"dir-sizes"` events, batched every 100 ms and only for the folder on screen. The same event
  carries `relist` when that folder's own entries changed, which gives a live folder view.
- Automatic scans are polite: utility-QoS threads on macOS, same volume as the home folder only,
  and they skip macOS privacy-protected folders (Desktop, Documents, Downloads, ~/Library and its
  app-data folders, the Photos library) until the user has opened them in the app (remembered
  in `granted.json`). Skipped folders show "—" (their ancestors' totals are lower bounds, explained in a tooltip). Σ scans everything.
  Can be turned off in Settings → General.
**Consequences.** Measured on an M-series Mac with a warm cache: 224k files take 1.2 s with 1
thread and 0.55 s with 6. `du -sk` takes 3.6 s, ncdu 2.8 takes 6.4 s (1 thread) and 0.73 s
(`-t 8`). In the app, the first sizes show after about 0.6 s, the full folder after 1.2 s, and
a revisit after 0.13 s. A whole home folder (1.3 M files) takes about 6 s in the background.
Memory is about 100 bytes per indexed folder. Linux only follows changes at a root's top level.
Remote (S3) folder sizes stay manual (Σ): listing a prefix costs requests.

**Amendment (0.4.2).** No per-row bars. A storage bar under the local pane puts the current
folder in context: this folder, other used space and available space on its disk
(`volume_info`; on macOS `NSURLVolumeAvailableCapacityForImportantUsageKey`, the figure System
Settings shows). Lower bounds no longer get a "≥" prefix (a tooltip explains them).

<a id="adr-023"></a>

**Update 2026-11-02 (idle CPU).** The maintainer measured 15–18% CPU after 5 days in the
background. `sample` showed the watcher's refresh thread: for every changed folder `reread` looked
for removed subfolders by walking the entire index (`map.keys()`, up to 1.5M entries: 122 ms per
folder in release), and a home folder with builds, caches and Docker changes several folders per
400 ms batch. Removed subfolders are now looked for only among the paths the events named (18 µs per
folder); the full walk is kept for FSEvents' rescan flag, and a removed folder's subtree is dropped
in one pass. `reread_is_cheap_with_a_large_index` guards it.

## ADR-023: Move to Trash for local files
Accepted · 2026-10-16 · amends [ADR-006](#adr-006)

**Context.** Cleaning up after spotting big folders (the ncdu workflow) needs a way to remove
local files. ADR-006 promises that local data is never lost.
**Decision.** The local pane gets **Move to Trash** (⌘⌫ / Delete, the context menu, ⌘K), with
no confirmation, like Finder and Explorer, because it is reversible. It never deletes
permanently. `trash.rs` uses each OS's own mechanism with no extra crate:
`NSFileManager trashItemAtURL` on macOS (Put Back works), and `SHFileOperationW` with
`FOF_ALLOWUNDO | FOF_WANTNUKEWARNING` on Windows, so Windows asks before anything it can't
recycle. Elsewhere it follows the freedesktop.org Trash spec (home trash, or
`$topdir/.Trash-$uid` on other filesystems, `.trashinfo` reserved with `O_EXCL`). It refuses
`/`, the home folder and its parents.
**Consequences.** ADR-006 still holds: no download overwrites and no permanent delete.
Transfers never trash anything.

<a id="adr-024"></a>

## ADR-024: Lean dev builds (desktop-only crate type, no dependency debug info)
Accepted · 2026-10-16 · see the storage policy in `AGENTS.md`

**Context.** `src-tauri/target` had reached 22 GB and grew by GB a day. With the template
profile, one clean dev build plus clippy left 5.1 GB, 3.7 GB of it dependency objects with full
debug info. The template's `crate-type = ["staticlib", "cdylib", "rlib"]` also linked a
`libnoexplorer_lib.a` (0.73 GB) and a dylib on every dev build, and those only serve iOS/Android.
**Decision.**
- `[lib] crate-type = ["rlib"]` (desktop only; add the others back with a mobile target).
- `[profile.dev] debug = "line-tables-only"` (backtraces keep file:line for our code) and
  `[profile.dev.package."*"] debug = false` (no debug info for dependencies).
- No `split-debuginfo`: macOS already defaults to `unpacked` in dev, and on stable Rust Windows
  MSVC rejects `-Csplit-debuginfo=unpacked` (checked with rustc).
- Release builds are unchanged: LTO, one codegen unit, `opt-level = 3`, abort on panic, stripped.
**Measurements** (clean target, `CARGO_INCREMENTAL=0`, `cargo build` then `cargo clippy`):

| Profile | build | clippy | target | deps |
|---|---|---|---|---|
| Template (before) | 44 s | 26 s | 5.1 GB | 3.7 GB |
| `line-tables-only` + `split-debuginfo = "unpacked"` | 39 s | 24 s | 4.1 GB | 2.9 GB |
| **This ADR** | **37 s** | **15 s** | **2.1 GB** | 1.6 GB |

**Consequences.** A debugger shows dependency frames without source. Set `debug = true`
locally to step into a crate. `scripts/clean-build.sh` still keeps the total bounded over time.

<a id="adr-025"></a>

## ADR-025: Providers behind one `Remote` interface, one client per account
Accepted · 2026-10-16 · replaces ADR-014's single active client

**Context.** Nextcloud/WebDAV and Box accounts are next, and the remote pane will split into
several views, each on its own account. Every command used to call `state.client_for(bucket)` on
one S3 client for the active profile.
**Decision.**
- `provider.rs` defines `enum Remote` with one variant per provider (`S3` today). It uses static
  dispatch: no `dyn` and no async-trait crate. Each method (`containers`, `list`, `list_all`,
  `link`, `read_head`, `mkdir`, `delete`, `upload_file`, `download_file`) is a `match` on the
  variant. Locations are `(container, key)`: S3 container = bucket, folder keys end with `/`.
- `s3.rs` owns everything S3: client construction (path-style ADR-007, checksums ADR-004), the
  per-bucket region cache on AWS (ADR-017), multipart upload, streamed `.part` downloads.
- `AppState::remote(account)` caches one `Arc<Remote>` per profile id. `None` means the active
  account. A settings change drops only the clients of accounts that changed. Running jobs hold
  their own `Arc`.
- Every remote command takes an optional `account`, and `"job"` events carry it.
  `Profile.kind` (default `s3`) selects the provider.
**Consequences.** No UI change yet; the S3 round-trip test passes unchanged. A new provider is a
new variant plus its file. Transfers stay generic: `transfer.rs` only schedules files.

<a id="adr-026"></a>

## ADR-026: Nextcloud and WebDAV through our own small client, previews through `nxr://`
Accepted · 2026-10-16

**Context.** The maintainer wants Nextcloud (and NAS/WebDAV) accounts next to S3, without
sync-client folders. WebDAV has no presigned URLs, so `<img>`/`<video>` can't reach files that
need an auth header.
**Decision.**
- `webdav.rs` is a `Remote` variant (`ProviderKind::Nextcloud | Webdav`). It is a small client
  on the `reqwest`/`rustls` (ring)/`quick-xml`/`percent-encoding` builds already in the tree, so
  no new compile units, and it doesn't use a WebDAV crate. It covers PROPFIND Depth 1 (recursive
  listings walk level by level, 6 at a time, because Depth: infinity is often disabled), GET with
  Range, PUT (streamed, counting progress), MKCOL (parents created as needed), DELETE and MOVE.
  It uses Basic auth with the user name and an (app) password.
- Nextcloud extras: the root is `<server>/remote.php/dav/files/<user>/`; files over 16 MB use
  chunked upload v2 (MKCOL session → numbered PUTs → MOVE `.file`, session deleted on
  failure); "Copy link" creates an expiring public share through the OCS API.
- Sign-in uses **Login Flow v2** (`nextcloud_login`): the browser approves, the app polls,
  and the returned app password goes straight to the keychain (ADR-020). It never reaches the
  UI. Typing a user name and an app password also works.
- Previews use a custom scheme `nxr://localhost/<account>/<container>/<key>`
  (`http://nxr.localhost/…` on Windows), served by `proxy.rs` through `Remote::read_range`.
  Range requests are honored (video seeks; ranged answers are capped at 8 MB, whole files at
  512 MB). CORS headers are set because the page's origin differs. `Content-Length` is left to
  the webview, since a duplicate stops AVFoundation from playing media.
- WebDAV accounts have one container, "Files", and the UI hides the bucket picker for them.
**Consequences.** Tested end to end against Nextcloud 31 in Docker
(`scripts/dev-nextcloud.sh`): listing, 40 MB chunked upload, upload into new folders,
byte-exact download, ranged reads, shares, mkdir, delete, and in-app previews (image, video seek,
PDF). Plain WebDAV can't make share links. Listing a very large tree is one PROPFIND per folder.

**Update 2026-11-05 (video previews).** Video quick look from a WebDAV NAS stalled where S3 played
smoothly: S3 previews stream from a presigned link, but `nxr://` answers whole pieces, and each piece
was downloaded in full (8 MB) before the player got any of it, with nothing fetched while it played.
Pieces are now 4 MB, and the next piece of a remote file is fetched while the player is on the
current one (`proxy::Ahead`, one slot). Reading a piece streams the body and stops at the cap
(`provider::ranged_body`), so a server that ignores `Range` no longer sends the whole file for
every request the player makes. Opening a WebDAV file in its default app still downloads the
whole file first: the app can't hand another program a link that needs our login.

<a id="adr-027"></a>

## ADR-027: Box through the user's own OAuth app (beta)
Superseded by [ADR-056](#adr-056) · 2026-10-16

**Context.** NoExplorer is open source, so it can't ship a Box client secret. The maintainer
chose bring-your-own-app, the way rclone and Cyberduck handle it. There was no Box account
available to test against while building it.
**Decision.**
- `box_api.rs` is a `Remote` variant (`ProviderKind::Box`). It talks to the REST API on the shared
  reqwest/rustls client, with SHA-1 and base64 from crates already in the tree.
- Sign-in (`box_login`): the user's Client ID and secret, the browser's authorize page, and a
  loopback listener on the fixed redirect `http://127.0.0.1:53682/callback` (registered in the
  Box app) with a `state` check. The code is exchanged for tokens.
- Tokens: the access token stays in memory. The refresh token rotates on every refresh, so it is
  saved to the keychain each time (`box-refresh:<profile id>`, via the global store that
  `secrets::init` sets up). Refreshes are serialized, a 401 refreshes once and retries, and a 429
  waits for Retry-After.
- Paths are mapped to IDs through a cache that listings fill; a missing path resolves by listing
  its parents (Box forbids duplicate names in a folder).
- Uploads under 50 MB use one multipart POST, built by hand and streamed (no `multipart`
  feature). Larger files use an upload session: parts read in order (whole-file SHA-1), 4 in
  flight, each with its own SHA-1, then a commit that retries on 202. An existing name gets a new
  version instead of a conflict. Deletes go to the Box trash. "Copy link" makes an open shared
  link that expires.
**Consequences.** Covered by `box_roundtrip_against_mock`, an in-memory Box API that checks part
and file digests, paging, token rotation, 401 retry, versions, ranges, shares and trash. It has
**not yet run against the real Box service**, so it is labeled beta in the UI until the
maintainer confirms it. Expiring links may be refused on free Box plans; Box's message is shown.

<a id="adr-028"></a>

## ADR-028: Compare folders with server-side hashes
Accepted · 2026-10-16

**Context.** After uploading a folder, the maintainer saw 1,932 files locally and 1,928 on the
remote. They needed a way to see exactly what differs and to prove that the files that are
there are intact.
**Decision.**
- `compare.rs` pairs files by path relative to the two roots: missing on the remote, missing
  locally, size differs. Junk the uploader skips on purpose (`SKIP_NAMES`: `.DS_Store`,
  `Thumbs.db`, `desktop.ini`) and symlinks (never followed) are reported separately, and the
  dialog explains the count gap in plain words.
- "Verify" checks content without downloading. The local file is hashed (in parallel, up to 6
  files) and compared with what the server already has: S3 ETag (MD5; multipart = MD5 of part
  MD5s, tried with NoExplorer's own part size first, then common sizes from aws-cli, rclone,
  s3cmd…), Box SHA-1, or Nextcloud `oc:checksums`. When no hash can be reproduced (SSE-KMS
  ETags, unknown part sizes, plain WebDAV), the file counts as "same size", never "verified".
- Fixes are one click: `upload_rel` (missing and changed files) and `download_rel` (files only
  on the remote; `safe_rel` on server paths, never overwriting locally).
**Consequences.** Tested on dev S3 (`compare_s3_roundtrip`: deleted, remote-only, same-size
edit, size change, junk, a 20 MB multipart file verified). Hashing reads every compared byte
once (twice for multipart files with two candidate part sizes).

<a id="adr-029"></a>

## ADR-029: Split remote views
Accepted · 2026-10-16

**Context.** People with several accounts (a NAS, AWS, Nextcloud) had to switch the single
remote pane back and forth, and couldn't copy between two remotes without going through a
local folder.
**Decision.**
- The right column holds 1–3 remote views stacked top/bottom (not tabs: both must be visible to
  drag between them). Each is a full `Pane` cloned from `#remote-tpl` with its own account,
  bucket and folder. The global `app.bucket` and "active profile as current client" were
  removed; every command takes the view's `account` (already possible since ADR-025). The
  account picked in a view still becomes the default for new windows and the tray.
- `panes.remote` stays as the target for local → remote actions and means "the remote view that
  last had focus", marked with an accent bar when several are open.
- Remote → remote drops call `copy_remote`. Same S3 account: `CopyObject` on the server (single
  call, so ≤ 5 GB; bigger files fall back to the relay). Anything else: download each object to
  a temp file under the app temp dir, upload it, delete it. The job counts bytes twice (down +
  up) so the progress bar is honest.
- The layout is per device (localStorage `"views"`), like the pane split. Views on a deleted
  account fall back to the default account.
**Consequences.** Copies between providers use local disk for one file at a time and are as slow
as download + upload. A direct stream (pipe the GET body into the PUT) is a later optimisation;
it needs a size-aware streaming upload for each provider. Tested in the dev app against
SeaweedFS + Nextcloud (split, drag S3 → Nextcloud folder, close, reload restores views) and by
`s3_roundtrip` (server-side copy of a key with spaces, Unicode and `#`).

<a id="adr-030"></a>

## ADR-030: Windows code signing through SignPath Foundation
Rejected · 2026-10-17 (SignPath declined the project; see the update at the end)

**Context.** Unsigned Windows installers show "Windows protected your PC" and "Unknown
publisher". A code signing certificate costs money every year and now needs a hardware token or
a cloud HSM. Azure Artifact Signing is cheap but only open to individuals in the US and Canada.
**Decision.**
- Use SignPath Foundation's free certificate for open-source projects. The publisher shown is
  "SignPath Foundation", not VNAppMob; that's the price of free.
- Sign twice per release, in the `windows` job of `release.yml`: the app binary first (built with
  `tauri build --no-bundle`), then the installers that `tauri bundle` builds around it. SignPath
  can't look inside an NSIS installer, so signing only the installers would leave the installed
  `noexplorer.exe` unsigned. Each round needs a manual approval (a SignPath Foundation rule).
- SignPath's GitHub connector only signs workflow artifacts, which proves the files came from
  this repository's CI. So signed Windows builds skip `tauri-action`. Updater signatures are made
  again after Authenticode signing, and a final job merges the Windows entries into
  `latest.json`, after every other job has written its own.
- Everything is behind the `SIGNPATH_ORGANIZATION_ID` repo variable, so releases keep working
  unsigned until the project is approved.
**Consequences.** Releases wait for two approvals (the timeout is one hour each). The signed
path can't run before approval, so it has only been checked statically (actionlint, the
`latest.json` merge script with sample signatures). The first signed release needs an eye on
the Windows job and a check of the installer's signature and the auto-update.

**Update (2026-10-17).** SignPath Foundation declined the application. The SignPath flow was
removed from `release.yml` (Windows builds in the matrix again, unsigned), along with
`.signpath/` and the `latest.json` merge script. Windows stays unsigned until there's budget for
a certificate; Tauri's own `bundle.windows` signing would be used then, which needs none of that
machinery (docs/RELEASING.md → Windows signing).

<a id="adr-031"></a>

## ADR-031: Experimental features behind Settings → Experimental
Accepted · 2026-10-18

**Context.** A batch of large features (file operations, resumable transfers, backup pairs, grid,
tabs, three providers, and a native look and a Vietnamese UI, both since removed) landed at once, mostly tested against local
servers and a browser harness rather than daily use.
**Decision.** Each ships behind its own toggle in Settings → Experimental (`general.experimental`
in config, `exp("key")` in the frontend), **off by default**. Turning one off hides its UI again;
data it created (favorites, backup pairs, pinned certificates) stays. A feature graduates when it
has had real-world use, by deleting its `exp()` checks.
**Consequences.** Existing users see no change until they opt in. Code paths stay in every build
(the toggle is a runtime switch, not a Cargo feature), so CI compiles and tests them all.

<a id="adr-032"></a>

## ADR-032: Self-signed HTTPS by certificate pinning
Accepted · 2026-10-18

**Context.** NAS boxes and home servers often use self-signed certificates. The usual "ignore
certificate errors" switch disables protection against interception for that account.
**Decision.** Pin one certificate per account: the form reads the server's SHA-256 fingerprint,
the user compares and confirms, `Profile.cert_pin` keeps it. A custom rustls verifier accepts that
exact certificate and sends everything else to the platform verifier (`tls.rs`). WebDAV uses it
directly; the AWS SDK's TLS can't take a verifier, so pinned S3 accounts swap the SDK's HTTP
client for reqwest (`PinnedHttpClient`). TLS is never switched off.
**Consequences.** A renewed self-signed certificate needs trusting again (by design). Tested
against a Caddy proxy with an untrusted CA, including a multipart upload through the swapped
client.

<a id="adr-033"></a>

## ADR-033: Google Cloud Storage, Azure Blob and SFTP
Accepted · 2026-10-18

**Decision.**
- GCS is an S3 preset (XML API with HMAC keys); nothing new in Rust.
- Azure Blob is a `Remote` variant over its REST API with Shared Key signing (`azure.rs`),
  reusing reqwest, hmac and sha2 from the tree. Tested against Azurite.
- SFTP runs the system `ssh` (`-s sftp`, BatchMode, `StrictHostKeyChecking=accept-new`) and speaks
  SFTP over its stdio with `russh-sftp`. A pure-Rust SSH stack (russh) would add 76 crates; this
  adds 5, and the user's keys, agent, `~/.ssh/config` and `known_hosts` apply as in a terminal.
**Consequences.** SFTP needs OpenSSH installed (macOS, Linux, Windows 10+ have it) and has no
password login yet. Tested against atmoz/sftp.

<a id="adr-034"></a>

## ADR-034: Website on Astro + Starlight
Accepted · 2026-10-18

**Context.** The docs were pre-built HTML from a small generator: fast, but a full page load per
click, no search, and hand-made SEO.
**Decision.** `site/` is an Astro project (its own `package.json`): the home page is an Astro page,
the docs are Markdown rendered by Starlight (Pagefind search, sitemap, dark mode), with link
prefetch on hover. `wrangler.jsonc`'s `build.command` builds it during `wrangler deploy`, so
Cloudflare Workers Builds needed no dashboard change. CI builds the site too.
**Consequences.** The site needs `npm ci` in `site/` to build (Cloudflare does it). Old
`/docs/<page>` URLs redirect to `/docs/<page>/`.

<a id="adr-035"></a>

## ADR-035: Custom-protocol answers go out on the main thread; local media through nxr://
Accepted · 2026-10-18

**Context.** 0.4.12 aborted while scrolling the grid. wry answers a custom-protocol request with
`didReceiveResponse`/`didReceiveData`/`didFinish` after checking the request is still running,
but WebKit stops requests on the main thread (a tile scrolled away) while the answer came from a
tokio worker. A stop between the check and the answer makes WebKit throw an Objective-C
exception; wry catches it with `objc2::exception::catch`, which can't work under
`panic = "abort"` (a foreign unwind into abort-mode Rust aborts). Tauri's own asset protocol,
used for local thumbnails, answers from a worker the same way.
**Decision.** `nxr://` hands its answer to the main thread (`proxy::respond`), so the check and
the answer can't be split by a stop. Local files are served by `nxr://localhost/~local/f/<path>`
(`files.ts` `localSrc`) with Range support; the asset protocol and the `protocol-asset` feature
are removed.
**Consequences.** One scheme for every preview. Answers wait for a free main-thread slot (they're
small and cheap to hand over). Switching the release profile to `panic = "unwind"` would make
wry's catch work too; that is a profile change for the maintainer to approve.

<a id="adr-036"></a>

## ADR-036: Grid thumbnails made by the backend, cached in memory and on disk
Accepted · 2026-10-18

**Context.** The grid showed each image file itself: whole photos downloaded and decoded per tile,
and because the grid is virtualized, every redraw while scrolling dropped them and loaded them
again (remote Nextcloud files had no HTTP cache at all through `nxr://`).
**Decision.** `thumbs.rs` makes 256 px thumbnails (JPEG q80, PNG when the image has transparency,
EXIF orientation applied) with the `image` crate, which Tauri already builds; only the JPEG, WebP
and GIF decoders are new. Two LRU caches: 16 MB in memory, 64 MB on disk in the OS cache folder,
trimmed by modified time (a disk hit refreshes it) down to 56 MB. The key hashes account, container,
key, size and modified time, so edits invalidate. At most 4 thumbnails are made at once. The
frontend keeps loaded elements (120 images, 8 video frames) and moves them into the new tiles on
redraw, and requests the next screen's thumbnails at low priority. Formats the crate can't read
(HEIC, TIFF) fall back to the file itself. Videos keep their live frame (no codec library).
**Consequences.** Scrolling back is instant and costs no network. Thumbnails of remote files sit
unencrypted in the user's cache folder, like any file manager's. 25 MB remote / 64 MB local caps
on originals.

<a id="adr-037"></a>

## ADR-037: Previews are `no-store`; WebKit's disk cache is trimmed at launch
Accepted · 2026-10-19

**Context.** After 0.4.13 the app's cache folder passed 100 MB. Not the thumbnails (ADR-036) but
WebKit's own HTTP cache (`Caches/<id>/WebKit/NetworkCache`): every photo and video opened in quick
look through a presigned link was stored, and WebKit sizes that cache from the disk size.
**Decision.** Preview responses say `Cache-Control: no-store`: S3 presigned links ask for it
(`response-cache-control`, inline links only), Azure SAS links sign `rscc=no-store`, and `nxr://`
sends it (thumbnails stay `immutable`). A tiny plugin registered right after single-instance
deletes WebKit's `NetworkCache` and `MediaCache` (macOS) at launch when they're over 16 MB; plugins
are set up before the window exists, and a second launch exits inside single-instance first, so a
running app's cache is never touched. The thumbnail disk cap drops to 48 MB (trimmed to 40 MB).
**Consequences.** On disk: ≤ 48 MB thumbnails + ≤ 16 MB WebKit cache at launch, plus whatever
WebKit keeps during one session (only non-preview responses now). Reopening a previewed file
downloads it again. WebView2 and WebKitGTK manage their own caches.

<a id="adr-038"></a>

## ADR-038: Four experiments become standard; tabs and history are removed
Accepted · 2026-10-19

**Context.** After a few days of use the maintainer judged rename / move / duplicate, resumable
transfers, the thumbnail grid and favorites good enough to keep, and tabs / back-forward history not
worth their space (ADR-031 batch).
**Decision.** Those four are always on: their `exp()` gates and the `file_ops`, `resume`, `grid`,
`tabs` fields of `Experimental` are gone (old configs still load; unknown fields are ignored).
Every tracked job is resumable (`Job::resume`), and the speed limit moves to Settings → General.
Favorites keep the path-bar star and live in `favorites.ts`; `nav.ts` (tabs, history, ⌘[ ⌘] ⌘T
Ctrl+Tab, mouse back/forward) is deleted, and ⌘W only closes a remote view again.
**Consequences.** Fewer header buttons and shortcuts. The pause button, resume banner, F2/⌘Z,
same-pane drag-to-move and the grid button show for everyone, so their docs moved from the
Experimental page into Moving files and Compare, sizes & more.

<a id="adr-039"></a>

## ADR-039: SFTP passwords and key passphrases through SSH_ASKPASS
Accepted · 2026-10-19

**Context.** SFTP ran `ssh` in batch mode (ADR-033), so servers that want a password and keys with
a passphrase simply failed ("Permission denied"), with no way in from the app.
**Decision.** Keep the system `ssh` (keys, agent, `~/.ssh/config`, known_hosts) and answer its
prompts with `SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force`, pointing at the app's own binary. In that
mode `run()` exits before any UI: it connects to a one-shot loopback listener the app opened for
this `ssh` start (`NOEXPLORER_ASKPASS=<port> <256-bit token>`), sends the token and the prompt, and
prints the answer. The listener answers at most 4 times within 60 s and is dropped once the session
is up. The account's secret field holds the password or the key passphrase (keychain, ADR-020),
`key_file` adds `-i`. With no secret, batch mode stays on. `NumberOfPasswordPrompts=1` avoids
lockouts from retries. Clear hints for "Permission denied" with and without a saved secret.
**Consequences.** Password servers and locked keys work; the secret never sits in an environment
variable, a file or a command line. A pure-Rust SSH client (russh) would avoid the subprocess but
adds a crypto stack and loses `~/.ssh/config`.

<a id="adr-040"></a>

## ADR-040: Settings as a sidebar of card pages; a provider picker; Back without Forward
Accepted · 2026-10-19

**Context.** Settings had grown into a tab strip over one long column per page: a plain provider
dropdown with twelve entries, every account field in one list, checkboxes with long captions. The
maintainer asked for a modern layout. Separately, tabs and two-way history were removed (ADR-038)
but going back to the folder you were in, as you left it, was missed.
**Decision.**
- The dialog is a sidebar of sections (icons) and pages of cards. Rows put the label and a short
  explanation on the left and a switch (a styled `<input type=checkbox class="switch">`, so forms,
  keyboard and `change` handlers are unchanged) or control on the right.
- Accounts: a list with provider badges (monograms on a hue from `providers.ts` `LOOK`, not vendor
  logos) and a ✓ for the default account. A new account starts with a grid of storage types grouped
  as object storage / file servers / cloud drives; "Change provider" reopens it. The form is grouped
  (hint, Connection, Sign in, collapsible Options) with Test, Save and the test result in a fixed
  footer. The hidden `<select id="acct-provider">` stays the single source of the chosen provider,
  so the existing logic (`applyPreset`, `readForm`, certificates) didn't change.
- Back (experimental `back_history`, `history.ts`): per pane, a stack of left locations (account,
  bucket, path) with scroll and selection. `Pane.go` and the account/bucket/favorite switches call
  `paneHooks.leaving` to snapshot synchronously (scroll events arrive a frame late, and not at all
  in a hidden window). No Forward.
**Consequences.** Every settings page scrolls on its own inside a fixed-size dialog; at the minimum
window (820 × 480) the sidebar and account list narrow but stay. New per-account fields go into one
of the form's groups.

<a id="adr-041"></a>

## ADR-041: Back means "up, as you left it"; ↑ can open a folder tree
Accepted · 2026-10-19

**Context.** The first Back (ADR-040) followed history, like a browser. The maintainer expected it to
go up a level, with the parent the way they left it, and wanted ↑ to become a quick jump instead.
**Decision.**
- `history.ts` remembers, per pane, each folder's scroll and selection when it's left
  (`paneHooks.leaving`, from `Pane.go`, `Pane.up` and the account/bucket switches; at most 400
  folders). `Pane.up` calls `paneHooks.goingUp`; with `back_history` on, the next listing of the
  parent restores its spot. ⌘[, ← and the mouse's back button are `up()`; so are ↑ ⌘↑ Backspace.
- `tree.ts` (`folder_tree`): every listing records the folder's subfolders (folders only, per local
  disk or account + bucket, in memory, at most 5000 listings). ↑ opens a dropdown tree: the
  breadcrumb chain expanded with the siblings seen at each level, a ▸ on any folder that was
  listed, a filter over every known folder, keyboard (↑↓ ← → Enter Esc). ⌘↑ and Backspace still go
  up.
**Consequences.** The tree only shows folders opened since launch; persisting it (or seeding it from
the local size scanner, which already walks folders) is possible later. No Forward.

<a id="adr-042"></a>

## ADR-042: Search below a folder; the provider list as a dropdown
Accepted · 2026-10-19

**Context.** The filter box only filters the folder on screen, but it looks like a search, and the
maintainer wanted a real one, as fast as possible. Separately, the provider grid (ADR-040) made going
back a detour ("Change provider").
**Decision.**
- `search.rs`: a query is words (all must be in the name, any case), `*`/`?` globs over the whole
  name, and `ext:`. Locally, a parallel walker (up to 8 threads, a shared queue) reads folders with
  `scan::read_dir` (one `getattrlistbulk` per batch on macOS), stays on one disk, skips hidden
  entries unless shown and the same private folders as automatic size scans (`enter_policy`, no
  permission prompts), and streams hits every 100 ms as `"search"` events until 10,000. Remotes
  list everything below the folder (`Remote::list_files`) and match files plus the folders on their
  paths. `cancel_search` stops a walk.
- UI (`search.ts`): ↵ in the filter box runs the search in the pane: rows show the folder they're in,
  a bar shows progress, Stop / ✕ / Esc / any normal load end it, right-click → Show in its folder.
  Folder-level actions (rename, move, new folder…) are hidden while results are shown.
- Measured (debug build, warm cache): `/System/Library` 2.6–2.9 s vs 13–16 s for
  `find -xdev -iname`, first results after ~0.1 s; `/usr` same hits as `find`.
- The account form picks the provider from a dropdown (badges, groups) built inside the dialog: a
  modal `<dialog>` sits above the app's shared popover.
**Consequences.** Remote search costs a full listing (one request per 1,000 keys on S3); streaming
pages and server-side search (Nextcloud SEARCH, Box search API) are possible later. Spotlight isn't
used: it skips unindexed folders and would need its own permission story.

<a id="adr-043"></a>

## ADR-043: Three more features standard; Oracle Cloud as an S3 preset
Accepted · 2026-10-19

**Context.** The maintainer judged Create buckets, Back (up a level, as you left it) and the folder
tree ready, and asked whether Oracle Cloud Object Storage needs its own provider.
**Decision.**
- The three lose their toggles (ADR-038 recipe). The path bar's ← is always shown and goes up as you
  left it (so do ⌘[, ⌘↑, Backspace, the mouse's back button); ↑ always opens the folder tree.
- Oracle Cloud is an S3 preset, not a provider: its Amazon S3 Compatibility API takes SigV4, a
  Customer Secret Key, path-style `https://<namespace>.compat.objectstorage.<region>.oci.customer-oci.com`
  (or `.oraclecloud.com`), the OCI region id to sign with (read from the endpoint,
  `region_from_endpoint`), and wants checksums only when required (as ADR-004 already does; newer
  SDK defaults break it). Multi-delete, multipart and copies are supported; the compartment for S3
  buckets is set on Oracle's side.
**Consequences.** Not yet run against a real Oracle tenancy; the diagnostic log
(`diag.rs`) will show the server's answer if something differs (ListObjectsV2 isn't on Oracle's
list, though it's widely used with it).

## ADR-044: Simple account setup builds the endpoint

**Context.** Every S3 preset asked for a full endpoint URL, which users had to find in each
provider's docs. Azure already built its endpoint from the account name, and that was easier.

**Decision.** `SETUP` in `providers.ts` gives a preset a few fields (R2 account ID; B2, Wasabi,
DigitalOcean region; Oracle namespace + region; none for AWS and GCS), an `endpoint()` that builds
the URL and a `parse()` that reads one back. The form (`settings.ts` `renderSetup`) shows those
fields instead of the endpoint box and writes the endpoint into the hidden field, so the backend
and `config.json` still only see an endpoint. A saved endpoint that `parse()` can't show (an R2
jurisdiction, a private address) opens in the raw endpoint box. A pasted endpoint, in any field,
is recognized with `guessProvider` and fills the form.

**Consequences.** Nothing changes in Rust or in saved accounts. Region lists are suggestions
(`<datalist>`), so a new region still works by typing it. Saving an Oracle account rewrites an
old `…oraclecloud.com` endpoint to the `…oci.customer-oci.com` form, which Oracle documents as
equivalent.

## ADR-045: OneDrive through Microsoft Graph with NoExplorer's own public app

**Context.** Users asked for OneDrive. Google Drive was dropped because its file scopes need a paid
security assessment; Box needs each user to create their own OAuth app. Microsoft's identity
platform lets a desktop app be a *public client*: it ships its client ID and has no secret.

**Decision.** NoExplorer has one app registration in Microsoft Entra (multi-tenant + personal
accounts, "Mobile and desktop" redirect `http://localhost`, public client flows on; delegated
`Files.ReadWrite`, `offline_access`, `User.Read`). Its client ID is a constant in `onedrive.rs`.
Sign-in is authorization code + PKCE through the browser to a random loopback port (Entra ignores
the port of a localhost redirect). The refresh token lives in the keychain; Graph is addressed by
path (`/me/drive/root:/a/b:`), so no ID cache. Uploads ≤ 4 MB are one PUT; larger ones use an
upload session in 10 MiB chunks (a multiple of 320 KiB), sent without the bearer token. Copies are
asynchronous on Microsoft's side and followed through the monitor URL. OneNote notebooks and
items shared from other drives are left out of listings (they can't be addressed by path here).
Ships behind Settings → Experimental until it's been used on real accounts.

**Consequences.** Users click one button. Work and school tenants that block user consent need an
admin to approve the app; publisher verification (free, through Microsoft Partner Center with the
vnappmob.com domain) makes that rarer. Compare can only verify files on personal accounts (SHA-1);
work accounts report only quickXorHash, so they count as "same size". Tested against a mock Graph
(`onedrive_roundtrip_against_mock`); the diagnostic log drops query strings, which carry
pre-authorized upload and download tokens.

## ADR-046: OneDrive standard; bigger upload chunks, parallel downloads

**Context.** The maintainer confirmed OneDrive on a real account and verified VNAppMob as the app's
publisher (2026-10-20), but found OneDrive much slower than MinIO or Azure. Part of that is the
service: an internet round trip per request and Microsoft's throttling, against a server on the
LAN. Part was ours. An upload session takes its chunks strictly in order, one request at a time
(S3 and Azure send 4 parts at once), and we used 10 MiB chunks, so a 1 GB file waited on ~100
round trips plus Microsoft's processing between them. Downloads came down one connection, which
OneDrive's download servers often cap per connection.

**Decision.** `onedrive_beta` is removed (graduated as ADR-038 describes). Upload chunks are 50 MiB
(160 × 320 KiB, under Graph's 60 MiB per request). Files ≥ 32 MiB download as 16 MiB ranges, 4 at
once, from the item's pre-authorized `@microsoft.graph.downloadUrl`, written at their offsets in
the `.part`; a server that ignores Range falls back to one stream.

**Consequences.** A failed chunk costs up to 50 MiB to resend. A parallel download that fails
removes its `.part` instead of keeping it for resume (it has gaps); resumed downloads and files
under 32 MiB keep the single-stream path. Not measured against real OneDrive yet: the mock only
proves the ranges and chunk order.

## ADR-047: Bucket access policies as presets over a standard policy (experimental)

**Context.** The maintainer asked to manage S3 bucket permissions from the app. Most people want
one of a few things: keep a bucket private, publish it, or publish one folder (a website's assets,
shared photos). Bucket policies are the S3-standard way and work on AWS, MinIO, Wasabi, Ceph and
SeaweedFS. ACLs are disabled by default on new AWS buckets, and each provider's IAM/user policies
differ, so neither is used.

**Decision.** `policy.ts` offers Private (no policy), Public read for the whole bucket, Public read
for listed folders (one `s3:GetObject` statement for everyone, Sid `NoExplorerPublicRead`), and
Custom (raw JSON). An existing policy opens as the preset it matches, otherwise as Custom, so a
policy written elsewhere is never rewritten silently. The backend only fetches, validates as JSON,
stores and deletes (`GetBucketPolicy` / `PutBucketPolicy` / `DeleteBucketPolicy` on the bucket's
regional client); the server's own rules (AWS Block Public Access, providers without policies)
come back as its errors. A "Copy public link" builds the unsigned address of a file.

**Consequences.** Presets never grant listing (`s3:ListBucket`), so public buckets can't be
enumerated unless a custom policy says so. Checked against SeaweedFS (`s3_bucket_policy`: an
unsigned GET succeeds in the public folder only, and fails again once the policy is removed). R2,
GCS and Oracle manage public access in their consoles and will show the server's error.

## ADR-048: Remembered folder sizes; automatic remote sizes are capped and experimental

**Context.** Opening the app or a folder the index didn't cover (after a restart, or once its root
was evicted) showed "Scanning…" and empty sizes until the scan finished. Remote sizes came only
from Σ and were forgotten as soon as the folder was left. Counting remote folders automatically
is risky: one bucket folder can hold millions of objects.

**Decision.** Local: `sizes.rs` keeps the last fresh totals of folders the pane has shown
(`Seen`, at most 20,000, in `<OS cache dir>/folder-sizes.json`, written at most every 10 s and
when a scan ends). `folder_sizes` answers from the live index first and from `Seen` otherwise,
marked `stale`; the scan then sends fresh numbers. Only what the pane showed is kept, not the
whole index. Remote: `remotesizes.ts` remembers what Σ (or automatic sizes) counted, per device in
localStorage (3,000 folders), and fills listings from it, dimmed with the age. The experiment
`remote_sizes` counts a listing's folders in the background, 2 at a time, only on S3 and Azure
(flat listings: one request per 1,000 objects), at most 200,000 objects per folder
(`remote_size` `cap`; `partial` = "≥"), and recounts after 15 minutes. Walking providers
(WebDAV, SFTP, drives) cost a request per folder and stay Σ-only.

**Consequences.** Remembered sizes can be out of date until refreshed, so they're always dimmed
and say so. A capped folder shows a lower bound. The folder total is the sum of its folders and
files once every folder is known, so it needs no extra request.

**Update 2026-12-04:** graduated to a standard feature (automatic remote sizes have their own switch, `general.remote_sizes`, off by default: listings are billed requests on AWS, Azure, GCS, Oracle, R2 and B2, and Settings names the accounts that applies to); the `Experimental` flag is gone.

## ADR-049: Cloud-synced folders are recognized and left out of size scans

**Context.** Automatic size scans went into folders kept by cloud sync clients. On macOS most are
File Provider folders (Google Drive, OneDrive, Dropbox, Box, iCloud Drive): listing one can fetch
it from the server, and access is a separate permission that can be revoked, after which opening
the folder bounced back to the parent with no explanation. Classic clients (Nextcloud, Synology
Drive, MEGA) keep real files, but they're a copy of a cloud, not this disk's own data.

**Decision.** `cloud.rs` recognizes them for free during a scan: by location
(`~/Library/CloudStorage/*`, `~/Library/Mobile Documents`, Windows OneDrive/iCloudDrive) and by
the marker file a sync client keeps in its folder's top level (Nextcloud `.sync_*.db`, `.dropbox`,
OneDrive's GUID file, `.SynologyWorkingDirectory`, Google Drive's `.tmp.drive*`, MEGA `.debris`),
which the scanner reads with the listing anyway. Scans don't enter them and report them
(`DirSize::cloud`), so the row shows ☁ and the service. Inside one, no automatic scan runs; Σ
counts it. CloudStorage and Mobile Documents left the "protected" list: they're never scanned
automatically, whatever the user opened. A local folder the system refuses now gets an
explanation (privacy settings, cloud access) before the pane goes back to the parent.

**Consequences.** Totals of folders containing a cloud folder are lower bounds (counted as
skipped, as before for protected folders). Cloud folders aren't added to Places: the maintainer
wants cloud services as remote accounts (OneDrive, Nextcloud), and here only recognized.

**Update 2026-10-23.** Marker files are gone: they caught sync clients that keep real copies on
disk (the maintainer's Nextcloud folder), which should count like any folder, and missed what
matters. Only online-only folders are cloud now, found by where the OS puts them: macOS File
Provider domains in `~/Library/CloudStorage` (OneDrive, Google Drive, Dropbox, Box, Nextcloud with
virtual files), iCloud Drive, Drive File Stream's `/Volumes/GoogleDrive`, and on Windows the
OneDrive / iCloudDrive folders and Google Drive's virtual drive (a drive with `My Drive` on top).
The Places menu lists them in a Cloud group (`local_roots` adds them before disks, so a Google
Drive volume isn't also a plain disk), at the maintainer's request.

## ADR-050: A speed test that moves data the way transfers do (experimental)

**Context.** The maintainer wants users to see which service (and which route: this computer ↔
remote, remote ↔ remote) is fastest for them. Generic speed tests measure the internet line, not
an S3 multipart upload, a Nextcloud chunked upload or a OneDrive session, nor the per-file cost
that dominates folders of small files.

**Decision.** `speedtest.rs` runs the real provider code (`upload_file` / `download_file`,
`copy_within` or a relay for remote → remote) with each provider's file concurrency, on random
(incompressible) data: one large file and many small files, plus the median of three listings as
response time. A probe job is cancellable but unthrottled and outside the activity card. Test
data lives in the OS temp folder and `<folder>/.noexplorer-speedtest-<id>/` on each remote, and
is deleted after every run, including failures and Cancel. Results stream as `"speedtest"`
events; the dialog (`speedtest.ts`) keeps the last 20 runs per device and stars the fastest
large-file route.

**Consequences.** Needs write access where it runs (the open view's folder, else the bucket's
top). A remote → remote relay counts what the user would wait for, not the raw line between the
two servers. Writing it surfaced a real Nextcloud bug: parallel uploads into a new folder raced
on MKCOL (423 / 403); `Dav::ensure_parents` now creates one folder at a time per account and
retries a 423.

**Update 2026-10-21.** The first version picked an account's first bucket by itself and could
leave test data behind. Each end is now an explicit account + bucket + optional folder (an open
view's folder by default); the dialog says where test data goes. Cleanup is checked (`remove`
lists the test folder again, retries what's left, and reports failures as notes), and `sweep`
removes `.noexplorer-speedtest-*` folders an interrupted run left in the same place. One cause
was a general bug: S3's one-by-one delete fallback (used on GCS, which has no bulk delete) stopped
at the folder's missing marker, because GCS answers 404 for a missing object. Results moved to a
History tab: one line per run, expandable to the numbers, notes and Run again.

**Update 2026-12-04:** graduated to a standard feature; the `Experimental` flag is gone.

## ADR-051: Sizes in the system's units; online-only items marked in the local list

**Context.** The maintainer saw different totals in NoExplorer and macOS System Settings →
Storage. The bytes were the same (both read `NSURLVolume…CapacityKey`, available space includes
purgeable space); the units weren't: macOS has counted 1 KB = 1000 bytes since 10.6, NoExplorer
divided by 1024 and still wrote "GB". The maintainer also wanted cloud items to look different from
files really on disk.

**Decision.** `fmtSize` follows a per-device setting (Appearance → File sizes, localStorage):
"Like this system" (decimal on macOS and Linux, 1024 on Windows, matching Finder, Files and
Explorer), or either base explicitly. Labels stay KB/MB/GB, as each OS writes them. `list_local`
returns `cloud` (mount points of online-only cloud folders, cloud.rs, also through a symlink) and
`online` (placeholders: macOS `SF_DATALESS`, Windows `RECALL_ON_DATA_ACCESS` / `RECALL_ON_OPEN` /
`OFFLINE`), from the metadata it already reads. Mount points get a cloud icon; placeholders keep
their type icon with a small cloud.

**Consequences.** Numbers change for existing users on macOS and Linux (larger by ~7% at GB),
now matching their system. The placeholder flags couldn't be seen on the maintainer's Mac (no
online-only files there); they're the documented OS flags.

## ADR-052: Video previews stream through a loopback server

**Context.** Quick look of a video from WebDAV (a NAS) took seconds to start where the same file
on S3 played at once, over the same connection. S3 previews are presigned links the player reads
itself. WebDAV, OneDrive, Box and SFTP need a login the player can't send, so their previews went
through `nxr://`, and a custom scheme in Tauri answers with a whole body: every piece the player
asked for (4 MB after the ADR-026 update) had to download before the player saw a byte, and a
video whose index sits at the end of the file (DJI `.mov`) costs several of those.

**Decision.** Video and audio previews of those providers get a plain HTTP URL from a small server
in the app (`stream.rs`, command `media_url`): bound to 127.0.0.1 on a random port, started with
the first media preview, with a random token in every path so other programs on the computer
can't read through it. It opens the provider's ranged GET (`Remote::get_range`) with the
account's login and passes bytes on as they arrive, as 206 with `Content-Range`; a server that
ignores `Range` is skipped and cut to the asked span. SFTP, which has no HTTP GET, is relayed in
1 MiB pieces. No new dependency: requests are parsed by hand (GET/HEAD, `Range`, one request per
connection). Images and PDFs keep `nxr://`, and the preview falls back to it if the webview
refuses the loopback URL.

**Consequences.** Measured with AVFoundation (WebKit's player) against a WebDAV server throttled
to 5 MB/s, 40 s 12 Mbps H.264 with its index at the end: first frame in 0.17 s through the stream
versus 0.24 s from a direct link (the S3 case), and a seek to 30 s in 1.5 s for both. Not yet seen
in the real app window. The token lives only in memory and changes every launch; a local program
that could read the app's memory could already read its keychain items.

## ADR-053: Drag out to other apps with our own native drag session (macOS first)

**Context.** Users want to drop files from NoExplorer onto a browser's upload box (or Finder,
Mail). A webview can't hand real files to other apps through HTML5 drag & drop, and the app
doesn't use HTML5 DnD anyway (ADR-003). Only a native drag session carrying file URLs works. The
`drag` crate (CrabNebula) does that, but everything it needs (objc2, objc2-app-kit, windows, gtk)
is already in the tree through Tauri, and the roadmap prefers our own small code over crates.

**Decision.** `dragout.rs` starts the session itself: about 60 lines of AppKit (an
`NSDraggingSource` that allows Copy outside the app only, an `NSDraggingItem` per file URL with its
Finder icon, a synthesized left-mouse-dragged event, `beginDraggingSession` on the window's content
view). `dnd.ts` hands over when the in-app drag (still mouse events) leaves the window with the
button down. Remote files are downloaded first into `$TMP/noexplorer/drag-<uuid>/` (wiped at
launch): browsers only take files that exist, and file promises work with Finder and Mail only.
Remote folders are listed (`Remote::list_all`) and rebuilt there, empty ones included. Drags over
200 MB, counted after listing and before any download, are refused with a message (download
first; the backend checks, since folder sizes are usually unknown in the list). If the button
came up while downloading, `drag_out` refuses to start (`pressedMouseButtons`), so nothing is
dropped by accident. No new crate: only extra features of `objc2-app-kit` / `objc2-foundation`.

**Timing.** Started once the pointer had left the window, the session began over the other app,
which only noticed the drag on the next mouse move (users had to nudge it). So the session starts
8 px inside the window edge, and crossing into the other app is that move. Remote items start
downloading 64 px from the edge, so they're usually ready by then; a drag that comes near the edge
and turns back has downloaded for nothing (bounded by the 200 MB cap, wiped at launch). When the
download finishes after the pointer is already over the other app, the nudge is still needed.

**Consequences.** macOS only for now. Windows (COM `IDropSource` + `CF_HDROP` + `DoDragDrop`) and
Linux (GTK `drag_begin` with `text/uri-list`) need real machines to try; until then the drag just
stays inside the window there. Remote drag-outs are copies in the temp folder, so ADR-006 holds.
Not yet tried in the real app window (written and checked with clippy only).

**Update (2026-12-06): another app's window over ours.** Dropping onto a mail composer that sat
over the NoExplorer window did nothing, while the same file from Finder attached. While the
button is held the webview keeps receiving the moves inside our frame even where another app's
window covers it, so the drag never "left" and `drag_out` was never called. Now, during an in-app
drag, `dnd.ts` asks `drag_foreign` (one question at a time) whether the frontmost window under the
pointer belongs to another app (`NSWindow windowNumberAtPoint:belowWindowWithWindowNumber:` and
`NSApp windowWithWindowNumber:`); if so it hands over right there. `window_at` uses the same check,
so another app in front of a second NoExplorer window takes the drop instead of that window. The
8 px / 64 px edge handoff above had been unreachable since more windows (ADR-060) and is removed:
past the edge `window_at` decides, and remote items download then. The source mask is now Copy |
Generic outside the app (some apps accept only Generic). Released before the drag could start
(remote files still downloading): a message instead of silence, and the downloaded copies are
reused when the same items are dragged again. `drag-out` lines in the diagnostic log record each
start (item count, error) and how the session ended (operation), never paths. A full Finder-style
session from the first pixel was considered and left for later: drops inside the app would then
need an `NSDraggingDestination` of our own instead of the mouse-event drag (ADR-003).
Later the same day: holding a drag and pressing ⌘Tab (Finder's way to reach a covered app) blurred
the window, and the blur handler ended the drag. Now an active drag hands over to `drag_out` on blur
instead; if the button is already up, `drag_out` refuses and the drag ends quietly.

**Update (2026-12-24): Linux.** `dragout.rs` `linux` starts a GTK 3 drag (`gtk_drag_begin_with_coordinates`,
`text/uri-list`, Copy only) from the toplevel window, not the webview, because WebKit answers its own
widget's drag signals. `gtk` was already in the tree through Tauri. WebKit never hears the button come up
once GTK has the pointer, so it's sent a release. GTK, unlike AppKit, also offers the drag to our own window:
`dnd.ts` `outside` recognizes it and does what the in-app drop would. Another app over our window is found on
X11 (GDK knows only our windows); Wayland tells neither that nor window positions, so there the drag has to
cross the window's edge, and `window_at` answers nothing (a second NoExplorer window takes the files like any
other app). Compiled for Linux; not yet run on a real desktop.

## ADR-054: iPhone / iPad over the system's usbmuxd, with the `idevice` crate (experimental)

**Context.** Users want to move files to and from a phone plugged into the computer. iOS shares
two areas over USB without a jailbreak, both through Apple File Conduit (AFC): the media area
(DCIM, Downloads, Books…) and the Documents folder of each app that sets `UIFileSharingEnabled`
(house_arrest `VendDocuments`, Finder's "Files" tab). AFC still works this way on iOS 17/18; only
developer services moved to RemoteXPC. The usual library is libimobiledevice (C, LGPL), which would
have to be bundled for three OSes.

**Decision.** A new provider, `Remote::IPhone` (`iphone.rs`), on the `idevice` crate: pure Rust,
MIT, maintained and used by shipping apps; pinned (`=0.1.68`) because every 0.1.x release breaks
its API. Features `usbmuxd`, `afc`, `house_arrest` and `ring` (the tree's rustls provider): 5 new
crates. It talks to the OS's usbmuxd (macOS built in; Apple Devices / iTunes on Windows at
127.0.0.1:27015; the `usbmuxd` package on Linux), so no driver ships with the app.

- **Account = device.** `endpoint` holds the UDID ("" = whichever is connected), chosen in the form
  from `iphone_devices`. A device that's unplugged is a connection error with Try again, like an
  unreachable server; nothing appears or disappears on its own (ADR-029 keeps one model).
- **Containers** are "Media" plus one per file-sharing app, named after the app (with its bundle id
  when two names clash). The app list comes from installation_proxy `Browse`, spoken directly (four
  plist frames) rather than through the crate's feature, which brings zip support for installs.
- **No pairing of our own.** The `pair` feature would add 27 crates (rsa, x509-cert…). The system
  already answers "Trust This Computer?" and keeps the pair record in usbmuxd; without one, the
  error tells the user to unlock the phone and tap Trust (on Windows, to open Apple Devices once).
- **Connections.** AFC is one request at a time per connection, so a few connections per container
  are pooled (`POOL` = 4) and a listing stats its entries over all of them (one stat per entry is
  how AFC lists). A pooled connection found dead is replaced once. The pooled-connection helper is a
  macro: a method taking an async closure over `&mut AfcClient` made rustc unable to prove the
  futures `Send` (higher-ranked lifetimes), which Tauri commands need.
- **Writes** go to `.name.noexplorer-part` and are renamed into place (as SFTP does); copies on the
  device pass through the app (AFC has no copy). Previews go through `nxr://` / the stream, which
  read with `read_range`. Two files at a time: they share one USB link.

**Consequences.** Files copied into the media area don't show up in Photos (that needs Photos'
database; importing is a different feature). Checked against the real usbmuxd on macOS (it answers
and lists devices) and with unit tests for paths, device choice, app names and the Browse exchange;
the AFC round trip (`iphone_roundtrip`, `NOEXPLORER_TEST_IPHONE=1`) hasn't run on a real iPhone
yet, so it stays experimental until it has, on macOS and on Windows with Apple Devices.

**Update (devices without accounts).** A phone isn't something to configure: `devices.rs` follows
usbmuxd's attach/detach events (its own thread: the listen stream isn't `Send`; idle while the
experiment is off; reconnects every 3 s when usbmuxd is missing) and keeps the list the account
menu shows under **Devices**: connected devices, one row per UDID with name/model from lockdown
(no pairing needed) and whether a pair record exists (re-checked every 3 s until it does: tapping
Trust sends no event), plus devices that only have a backup here. Changes are emitted as
`"iphone-devices"`. A view on a device uses the account id `iphone:<UDID>`; `AppState::remote`
builds that `Remote::IPhone` without a saved profile (refused while the experiment is off), and
the UI builds its profile from the list (`profileOf` in state.ts). Devices never become the default
account. Views on a device that comes or goes list again, so an unplugged phone falls back to its
backup's containers or shows Try again. The "iPhone / iPad" entry left the Add account picker;
accounts saved that way still work.

**Update (folders, not buckets).** A phone has no buckets to pick: the account now has one
container (`iphone::ROOT`) laid out as folders, `Media/`, `Apps/<app>/` and, once there's a
backup, `Backup/<app>/`. `iphone::route` maps a key's first segments to the internal container
(media area, an app's Documents, an app in the backup) and the rest of the key, so breadcrumbs,
Back, the folder tree, search, Σ, favorites and Compare work across the whole device. The top level,
`Apps/`, `Backup/` and each app's own folder are fixed: no uploads, folders, renames or deletes
there. Copies between areas pass through the app (from the backup, files are uploaded from their
backed-up copies); moves between areas are refused (copy, then delete). App names that contain
`/` get `∕`. The backup actions moved from the bucket menu to the right-click menu (at the top of the
device and in `Backup/`) and ⌘K.

## ADR-055: Read apps' files from a backup NoExplorer makes itself (experimental)

**Context.** Over USB iOS only shares the media area and the Documents folder of apps that turn
on file sharing (ADR-054). Most apps (WhatsApp, Notes, most App Store apps) don't, and house_arrest
`VendContainer` only opens apps signed for development. A device backup holds almost every app's
data. Reading Finder's backups would need Full Disk Access on macOS (`MobileSync` is protected) and
would depend on the user making them.

**Decision.** NoExplorer asks the device for the backup itself, over mobilebackup2 (`idevice`'s
`mobilebackup2` feature, no extra crates; its DeviceLink loop and file-system delegate do the
protocol), into its own data folder (`<app data>/iphone-backups/<UDID>`, Finder's layout), as a job
of kind `backup`. Around it, like libimobiledevice and pymobiledevice3: the AFC sync lock
(`/com.apple.itunes.lock_sync`, refused while Finder syncs), and a check of `WillEncrypt` so an
encrypted backup is refused before it starts instead of after an hour. The sync notifications
(notification_proxy) are skipped.

The backup is read from disk: `Manifest.db` (SQLite, through `rusqlite` with bundled SQLite: 5
crates, one C library, no system SQLite to find on Windows) gives each file's domain, path and an
NSKeyedArchiver `MBFile` with size and date. Each app becomes a read-only container `Backup · <app
name>` (shown as the folder `Backup/<app name>/` since the folders update to ADR-054) (names saved from the device at backup time, so it works unplugged), holding its own domain
plus `App Group · …` and `Extension · …` folders for the groups and extensions that belong to it;
everything else (HomeDomain, MediaDomain…) is in `Backup · Other`. Writes there answer "read-only".
The index is cached per account and read again when `Manifest.db` changes; during a backup the old
one is kept. Deleting a backup moves it to the Trash (ADR-006/023 spirit: nothing permanent).

**Consequences.** A backup is the whole device (no per-app backups since iOS 9's changes), as big as
the phone's data, slow the first time and incremental after. Encrypted backups ("Encrypt local
backup", required by some MDM setups and for Health/Keychain data) can't be read yet; decrypting
them (keybag + per-file keys) is the next step if people need it. Restoring changes is out of
scope. The reader is tested with a real SQLite manifest and archived metadata; the backup itself
(`iphone_backup_roundtrip`) hasn't run on a real iPhone yet.

**Update (failure handling).** Pulling the cable mid-backup hung forever: a socket to a vanished
device doesn't reliably fail, and the cleanup (AFC unlock) waited on it too. Now every device
request in `iphone.rs` is `guarded`: it ends when usbmuxd no longer lists the device's id (polled
every 2 s while a request is in flight, so a replug with a new id counts too) or at a deadline
(120 s per request, 20 s to connect, 5 s for usbmuxd itself), both treated as a lost connection
that drops every pooled connection. The backup runs alongside a watchdog: unplugged, nothing from
the device for 10 minutes (it may be waiting for its passcode, or preparing quietly), less than
1 GB left on this computer's disk (2 GB needed to start), or cancel; the unlock and close get 3 s.
A `noexplorer-incomplete` marker stays in the backup folder until a backup succeeds: the menu then
offers "Finish the backup", and a manifest that can't be read is explained instead of shown as an
SQLite error. Uploads cut off by a pulled cable leave `.name.noexplorer-part` on the device; listings
hide them and the next upload of that file replaces them. `hung_requests_end` checks the guard
against the real usbmuxd (an id it doesn't list ends the request in about 2 s).

**Update (error 104, starting over).** A real 24 GB backup ended with MBErrorDomain 104 "Multiple
errors uploading files" every time, after 120 k files. The crate's `MobileBackup2Client::connect`
starts the service without the pair record's escrow keybag; Finder and libimobiledevice
(`lockdownd_start_service_with_escrow_bag`) present it, which lets backupd read data-protected files
while the screen is locked. Without it, files of protection classes A/B fail once the phone locks,
and the device reports 104 at the end. `connect_backup` now starts mobilebackup2 with the
`EscrowBag`. The failed backup on disk also showed why every retry started from zero: iOS writes a
full backup into `Snapshot/` (Status.plist `SnapshotState` "uploading", `BackupState` "empty") and
moves it into place only when it finishes, so an unfinished backup is never resumed. That isn't ours
to change; messages now say so, and a first backup that never finished (no Manifest.db, only the
`noexplorer-incomplete` marker) still shows `Backup/` with an explanation and can be deleted from
the right-click menu to free its space. A 104 without an escrow keybag in the pair record suggests
setting Auto-Lock to Never.

<a id="adr-056"></a>

## ADR-056: Box removed
Accepted · 2026-11-16

**Context.** Box (ADR-027) needed every user to create their own Box developer app and register
the exact redirect URI. The maintainer's first real sign-in ended in Box's `redirect_uri_mismatch`
page, Box never got past "beta" (only the in-memory mock ever ran), and keeping a provider nobody
can easily set up costs code (~1,400 lines), tests and docs.
**Decision.** Box is removed: `box_api.rs`, `ProviderKind::Box`, `Remote::Box`, the `box_login`
command, the `box_beta` experiment, and the form, picker and docs entries. The loopback sign-in
listener and the form/query/RFC 3339 helpers OneDrive shared with it moved to `oauth.rs`.
`config::parse_settings` drops saved accounts with `kind: "box"`, because an unknown kind would
otherwise make the whole `config.json` fail to load. Online-only Box Drive folders on the local
disk (`cloud.rs`) are unrelated and still recognized.
**Consequences.** Box users lose the account on upgrade (it was experimental and off by default).
Their keychain entries (client secret, `box-refresh:<id>`) stay behind, harmless; they can be
deleted in Keychain Access. Box can come back as a new ADR if a simpler sign-in exists.

## ADR-057: Idle stays idle while hidden to the tray
Accepted · 2026-11-19

**Context.** Hidden to the menu bar with nothing to do, 0.4.42 used ~3.6% CPU in the app process
and ~1.6% in its WebContent process (`top -l 13 -s 5`, energy "Significant"). `sample` showed why:
the size watchers re-read folders that change all day (`getattrlistbulk` in the batcher, a home
folder holding build output and caches), every re-read ended in a `"dir-sizes"` event that woke
the hidden webview, and WebKit kept starting `CVDisplayLink` for the beam's `stroke-dashoffset`
animation, which runs forever at `opacity: 0` once a transfer has drawn it.
**Decision.**
- `tray.rs` knows whether the window is shown (`visible()`), emits `"window-visibility"` and tells
  `sizes.rs` / `devices.rs` when it changes; `window_visible` gives the UI the state at startup.
- `sizes.rs`: changes inside `target/`, `node_modules/`, `.git/`, `~/Library` and `~/.cache` are
  dropped in the watcher callback, before they wake the batcher (the folder the pane shows always
  counts). Bursts settle for 1 s (was 400 ms). While hidden, changes are only noted (`parked`,
  limited to indexed folders) and no `"dir-sizes"` is sent; `resume` re-reads them on show.
- The UI sets `data-asleep` while hidden, which turns off every CSS animation and transition; the
  faded-out beam no longer animates at all, and the floating watermarks stop while another app is
  in front.
- `devices.rs` no longer wakes every 3 s: with the experiment off it waits for a settings change;
  with it on, attach/detach come from usbmuxd's Listen stream and a timer runs only while a device
  is untrusted or unnamed (3 s, 15 s hidden). Reconnecting to an absent usbmuxd: 5 s, 30 s hidden.
- Tauri's tokio runtime has 2 workers instead of one per core (`ASYNC_WORKERS`).
**Measured** (`top -l 13 -s 5`, hidden, home folder watched, after the first scan): 0.4.42
release 2.0–3.6% app + 0.4–1.6% WebContent; a debug build with this change 0.0% + 0.0% idle,
0.03% + 0.00% while `cargo build` loops in a watched project, 0.20% + 0.02% with 20 writes/s
into a plain home folder. `sample` shows no `CVDisplayLink` thread and no folder reads while hidden.
**Rejected.** Destroying the webview when hidden: the UI holds the views, running jobs' lanes,
search results and selection, and with the sources above stopped the hidden webview measures
~0%. FSEvents exclusion paths / a latency above 0: `notify` doesn't expose them.
**Consequences.** Sizes of folders inside the noisy ones keep their last scanned value until Σ or
a new scan (a project's `target/` doesn't follow a build live). Two async workers are plenty for
network I/O and short bursts; blocking work stays on `spawn_blocking`. If transfers ever look
CPU-bound on fast LANs, raise `ASYNC_WORKERS` first.

<a id="adr-058"></a>

## ADR-058: Zip and unzip in the app (experimental)
Accepted · 2026-12-02

**Context.** People move folders of small files between the computer and servers, and get
archives from them. Without compress/extract they had to leave the app for Finder or a terminal.
**Decision.**
- `archive.rs`: create `.zip` (Deflate, zip64) and `.tar.gz`; extract `.zip`, `.tar`,
  `.tar.gz`/`.tgz` and `.7z`. Crates: `zip` (deflate only), `tar` + `flate2` (already in the tree),
  `sevenz-rust2` (read only; PPMd on, no compression in release builds), `chrono` for zip times.
- Never overwrite: an archive is written as `.nxarchive-<uuid>` and renamed to a free name; an
  extraction goes into `.<name>.nxextract-<uuid>` and is then moved in. A single top item keeps its
  own name (`name (n)` if taken); several go into a folder named after the archive.
- Every entry name goes through `safe_rel` (zip-slip guard, `\` read as `/`); links, devices and
  password-protected entries are skipped or refused (locked archives open since [ADR-087](#adr-087)).
- Remote archives are downloaded to the temp folder, processed there and the result uploaded
  beside them; the temp folder is removed.
- They run as jobs (`zip` / `unzip`) with progress and cancel; no beam or lane (they stay in place).
**Rejected.** RAR (non-free decoder; reading was added in [ADR-086](#adr-086)). Shelling out to `zip`/`tar`/`7z`: not on every system, and
we'd lose progress, cancel and the path guard. Creating `.7z`: rarely asked for, larger binary.
**Consequences.** Remote archives cost one download + one upload. Big 7z solid archives are
decoded in one pass (no random access); fine for "Extract here".

<a id="adr-059"></a>

**Update 2026-12-04:** graduated to a standard feature; the `Experimental` flag is gone.

## ADR-059: Two-way sync folders (experimental)
Accepted · 2026-12-02

**Context.** The maintainer runs the Nextcloud desktop client only to keep one folder in step
with the server, and asked for the same in NoExplorer, on any account, with rules: on local
changes, on server changes, on a schedule.
**Decision.**
- A pair is `local folder ⇄ account · bucket/prefix` with triggers: when files change here
  (`notify` watcher, 5 s settle), every N minutes (picks up server changes), daily `HH:MM` times
  (this computer's clock), plus a run at start. Pairs live in `sync-pairs.json`; each pair's state
  (the base) in `sync/<id>.json`, written atomically.
- Three-way merge of the local listing, the remote listing and the base (both sides after the
  last good run). Change tags: local mtime (ms) + size; remote hash (ETag) or modified time + size.
  One side changed → copy it over. Both changed → keep both: the older one becomes
  `name (conflict YYYY-MM-DD).ext`. Deleted on one side → held as pending until the user chooses
  "delete on the other side too" or "keep them (copy back)" (maintainer's choice: ask each time).
- A local file is replaced only through a temp download `.nxsync-<uuid>-name`; the old file goes
  to the Trash first (ADR-006 stays: nothing local is overwritten or deleted for good).
- A run makes a `sync` job only when files move. Empty folders aren't synced.
- Scheduler: one sleeping tokio task per enabled pair, restarted when pairs or the experiment
  change. Nothing ticks while idle (ADR-057): timers sleep until due and the watcher only wakes on
  real changes.
**Update 2026-12-02 (rules).** Each pair also has a direction (`both` / `up` / `down`: a one-way
pair never changes its source side; the source wins conflicts and copies back what the other side
lost, `one_way`), automatic deletions (`auto_delete`, applied after the run unless more than half
of a side's files (and over 20) would go: `mass_delete` holds those for the user) and skip
patterns (names or `*`/`?` globs, case-insensitive; with `/` matched from the pair's top; skipped
folders aren't walked). The form picks both folders itself (system folder picker; account, bucket,
folder) instead of taking the open panes.
**Update 2026-12-02 (versions, choose what syncs, speed).** The maintainer found the first version
"Nextcloud again": "(conflict)" copies in the folder, questions, full scans. Now:
- *Decide, never ask, never lose.* Edited on both sides → the copy edited last wins (local mtime vs
  the server's modified time); same size → the server hash, or a download, checks for identical
  content first (no version, no transfer). Deleted on one side → deleted on the other. The loser
  or deleted copy is put aside as a **version**: locally gzip-compressed into
  `<config>/vault/<id>/` (already-compressed formats stored as they are), on the server moved (no
  download) into `<prefix>.noexplorer-versions/<day>/` with flat names (WebDAV MOVE makes no
  parent folders). Kept 30 days, vault ≤ 2 GB per pair (newest kept); expired vault files go to
  the Trash, so ADR-006 holds: a local file leaves only to the Trash or into the vault, and the
  vault only to the Trash. Only a mass deletion (> half of a side, > 20 files) still waits.
- *Choose what syncs* (`Pair.modes`; since 2026-12-02 the outermost folder decides, see below): `server` = the copy here goes to the
  Trash once base + (when given) the server hash say it matches, listed as ☁ rows in the left pane
  from the last listing (`sync_cloud`); `local` = never uploaded, a server copy is put aside.
  One-way pairs keep their source untouched (no freeing in upload-only, no shelving in download-only).
- *Speed.* Watcher events carry paths; up to 200 changed files (no folders) run a **scoped** run:
  a stat each and one listing per parent folder on the server, falling back to the full run when a
  folder is missing there. A file written in the last 1.5 s waits (maybe still being written);
  office lock files are never synced. Schedulers read the pair before every run, so mode changes
  need no restart; a run that is aborted no longer stays "Already syncing" (drop guard).
**Update 2026-12-02 (phase 2: change detection, moves, parallel small files).**
- *Folder ETags.* Nextcloud's folder ETag changes when anything below changes. Each full run
  stores the server listing and its folder tags (`rsnap`, `rtags` in the pair's state); the next
  one PROPFINDs the pair's folder (Depth 1, with `getetag`): same tag → the saved listing is used,
  else only the folders whose tag changed are listed again (8 at once). Plain WebDAV and the other
  providers have no such guarantee (`Remote::list_tagged` → None) and keep the full listing.
  Changing the folders or skip rules forgets the saved listing. Scoped runs leave it alone.
- *Moves.* After the plan, a file gone on one side whose base stamp (size + local mtime or server
  hash/time) uniquely matches a new file on that side is a move (`find_moves`): first matched with
  the file name too (files written in the same instant share size and time), then without it
  (renames). Here → a server `transfer_within`; whole folders whose server copy holds exactly the
  moved files become one folder move (`folder_moves`). On the server → a local rename (never over
  a file). If either fails, the old way (transfer + version). The old path's base is dropped only
  after its move succeeded, so a cancelled run can't bring the old name back.
- *Concurrency.* Files under 4 MB run 12 at a time beside the big ones at the provider's count
  (OneDrive and iPhone keep theirs), newest first.
- *Measured* (`sync_bench`, dev Nextcloud 31 in Docker on the same Mac, 1,000 files of 1–4 KB in
  20 folders): unchanged run 23–28 ms vs 66–72 ms for the full server listing alone; one file
  changed deep down 66–81 ms; a folder of 50 renamed 0.1 s (0.6–0.8 s as 50 file moves). Upload of
  the 1,000 files 6 vs 12 at once: 8.8/7.7, 7.6/6.9, 8.7/9.2 s, no clear gain against a local
  server (PHP-bound); the gain over real network latency isn't measured. The Nextcloud desktop
  client wasn't benchmarked: it can't be driven from a test, so no comparison is claimed.
**Update 2026-12-02 (phase 3: what synced, what failed, is it all in sync).** The maintainer
wanted the sync window to say file by file what happened and whether the end state is really
100%. Each run now records what it did with every file (`RunLog`, 40 runs, 500 files each, problems
first; runs with nothing to do fold into one entry so the log isn't drowned by timer checks).
Failed files stay in the pair's state (`Issue`: what, the error, first/last try, count) until they
sync, and are retried by themselves after 1, 4 and 16 min. **Verify** (`sync_verify`) lists both
sides in full (never the ETag snapshot) and runs the same plan without acting; files in step are
confirmed by reading the local file against the server's hash when the server gives one
(Nextcloud `oc:checksums`, S3 single-part ETags…), else by size + time. "100% in sync" is shown
only for a check with no problems newer than the last run that changed or failed something. A file whose stamps match but
whose content differs is fixed by forgetting its base (`sync_repair`): the next run compares it
afresh (identical stays, else newer wins, the other kept as a version). Verify holds the pair's
run lock, so a run and a check never write the state at the same time. Checked against
`rclone serve webdav` (which gives no hashes: all "by size and time") and in a browser mock;
real Nextcloud checksums only by the maintainer.
**Update 2026-12-02 (Unicode forms).** The maintainer's real Nextcloud pair showed 210 problems:
105 files with Vietnamese names, each seen twice. macOS hands out names in NFD, Nextcloud keeps
NFC; as bytes they differed, so every run uploaded them again. Every sync path is now NFC
(`nfc`, the `unicode-normalization` crate: small, pure Rust, the standard implementation). On
macOS local paths are normalized (APFS/HFS+ open a file by either form); on Windows/Linux, where
names are bytes, they stay as they are. Server names that aren't NFC (S3 keys written from a Mac)
are remembered per pair (`rnames`, saved with the state) so downloads and deletes use the real
key. Saved state is converted once (the snapshot and the check are dropped).
**Update 2026-12-02 (schedulers, folder choices, the window).**
- *Schedulers never started at launch.* `sync::init` ran before `set_settings`, so it saw the
  experiment off and started nothing: no run on changes, no timer, until a settings change called
  `restart`. A Finder copy showed in the left pane and never reached the server. `init` now runs
  after the settings are in place.
- *Events during a run are kept.* The scheduler used to drop everything that arrived while a run
  was busy (to ignore its own downloads), so a copy that finished meanwhile was lost until the
  timer. Now nothing is dropped: `scope_in` skips files whose stamp equals the base (our own
  downloads, a chmod) and folders the base knows (their files bring their own events), so the
  follow-up costs nothing when nothing changed. A Rescan event means a full run. Files a run left
  waiting (still being written) are looked at again 3 s later.
- *A folder decides for everything inside it.* "Deepest wins" let `Projects/2026` stay synced inside
  a `Projects` kept only on the server; the maintainer found that wrong (a folder choice should
  hold for all of it). `mode_entry` takes the outermost entry; setting a folder removes the choices
  below it, and something inside a decided folder can't choose (`set_mode` refuses; the tree shows a
  lock and the right-click items go away). Entries left below a folder by older versions are ignored.
- *The window* was redrawn: pair cards with a route (this computer → server) and status, icon
  buttons, trigger chips; the detail view gets a status banner, segmented tabs, stat tiles and a
  timeline for runs; the form puts both folders side by side, direction as a segmented control, and
  three icon buttons per row in the tree.

**Update 2026-12-03 (autosave, open files, temp files).** The maintainer asked how sync copes
with Excel or apps that autosave.
- *Autosave is coalesced per file* (`hold_back`). Neither WebDAV nor S3 can write part of a file,
  so every save is a whole upload, plus a Nextcloud version. A file saved again within 5 minutes
  of its last upload (`UPLOADED`, kept in memory) waits until it has been left alone for 30 s, and
  goes up at the latest 5 minutes after that upload. An app autosaving every few seconds therefore
  costs one upload per ≤ 5 minutes. A single edit later than that goes up at once. After a launch
  the memory is empty, so the first save after a launch always goes up at once.
- *Open files aren't replaced.* An Office lock file beside a file (`~$Book.xlsx`, Word's shortened
  `~$cument.docx`) or a LibreOffice one (`.~lock.Book.ods#`) means an app has it open. A
  download, a "server copy wins" conflict, a delete, a local move or freeing the copy here waits
  (`Act::Open`, looked at again every 20 s). Otherwise the app would save its in-memory copy over
  the new one. Saving an open file still uploads it. Numbers, Pages and Keynote leave no lock
  file, so those aren't caught.
- *More temporary names are skipped* (`app_temp`):
  - Office's `~*.tmp` and Excel's 8-hex-digit save files (not all-digit names, which can be
    dates);
  - macOS safe-save `*.sb-xxxxxxxx-*`;
  - vim swap files, GNOME's `.goutputstream-*` and `.crdownload`.

  A plain `*.tmp` or `*~` can be someone's own file and stays synced (a skip pattern can
  exclude it).
- Held files aren't written to the run log, since an autosaving file would fill it every few
  seconds. The scheduler takes their due times from `HELD` and sleeps until the earliest; Verify
  lists them as "busy".
- The remote views refresh after a run that changed something when they show the pair's folder or
  anything inside it. The job's own refresh only reached views at or above the folder, and quiet
  runs have no job.
**Update 2026-12-03 (server changes without waiting for the timer).** The maintainer asked for
server changes to arrive at once, for shared folders that several people edit. Per pair,
`on_server` (default on, also for older pairs) starts `watch_server` beside the scheduler; it is
aborted with the scheduler.
- *Client Push* (notify_push), when the server's authenticated capabilities name a WebSocket on
  the account's own host (`push::same_server`; TLS whenever the account uses it, since the app
  password is sent).
  - `push.rs` is a minimal RFC 6455 client over the account's reqwest connection
    (`Response::upgrade`). Pinned certificates and proxies apply, and no WebSocket crate was added:
    notify_push only sends short text frames.
  - Sign-in is user, then app password; "notify_file" means some file of the user changed.
  - Bursts are folded (1 s), then the pair folder's ETag is compared with the last full run's
    (`rtags[""]`), and the scheduler runs only if it moved.
  - The connection is idle when nothing changes: a ping only after 2 silent minutes, to notice a
    dead connection after sleep. A safety check runs every 10 min.
  - When the connection drops, the watcher falls back to ETag checks for 5 minutes, then reconnects.
- *Without Client Push*: one PROPFIND depth 0 for the pair folder's ETag every 30 s (2 min while
  hidden, ADR-057). On the maintainer's server that is ~13 ms with the session cookie. The
  endpoint is asked for again every 30 minutes, in case an admin installs Client Push.
- The scheduler re-checks the ETag before a run the watcher asked for, because a run that was busy
  meanwhile may already have caught the change.
- Our own uploads move the ETag too. A full run saves the new ETag at its end, so there is no echo;
  after a scoped run (a local change) one cheap full run follows and records it.
- *Other providers* have no folder marker, so the watcher ends at once and the timer remains.
  Rejected for them: S3 / Azure / GCS event notifications (they need SNS/SQS, Event Grid or
  Pub/Sub set up in the cloud console, which doesn't fit a desktop app) and Graph webhooks (they
  need a public HTTPS endpoint). OneDrive delta queries and MinIO's ListenBucketNotification
  remain possible.

**Not yet.** OneDrive delta queries, MinIO bucket notifications, merging text
edited on both sides, a real-network comparison with the Nextcloud client.
**Rejected.** Mirror one way without a base (what Backup pairs were, until they became up pairs). Last-writer-wins on conflicts (loses edits).
Deleting automatically (one bad mount or an emptied folder would wipe the other side).
**Consequences.** Server changes are seen only at the next timer or run (no push from servers).
Renames are moves since phase 2 (a rename plus an edit is still delete + new). The first run of a new
pair has no base, so files that differ on both sides become conflict pairs, never lost.

**Update (pair setup, 2026-12-03).** The pair form is three steps: Folders → Compare → Rules. The
server folder is picked from a folder list (its listing is the connection test). Compare lists both
sides once (`sync_scan`, the same `walk` + `list_remote` a run uses) and keeps the result in memory
for the tree (`sync_tree`), so each row shows its differences and choosing what syncs happens with
them in view; the direction comes after, with what the first sync will do. Before, the tree listed
one level at a time and a server error left only this computer's side, silently. A folder in either
pane starts a pair from the right-click menu with the other pane's folder.

**Update (Backup pairs folded in, 2026-12-03).** Backup pairs (experimental since 0.4.10: Compare,
then upload what's missing or changed, by hand) were a one-way sync pair without a base. The
maintainer asked to keep one feature. At the first start after the change, each backup pair still
in the device's storage becomes a sync pair with direction **up** and no automatic runs (Sync now
runs it), and Sync folders is switched on if it was off. A backup pair never deleted on the server,
while an up pair mirrors local deletions (kept in Versions for 30 days), so up pairs got **Keep on
the server** (`keep_on_server`, off by default, on for migrated backup pairs): a deletion here
becomes nothing, and a rename uploads the new name and leaves the old one, since `one_way` drops
the deletion before `settle` could pair it into a server move. Pairs whose folder or account is gone stay
stored and are retried at the next start. The `backup_pairs` setting is gone; old config files
still load (unknown fields are ignored).

## ADR-060: More windows, each with its own folders
Accepted · 2026-12-04 · standard since 2026-12-06

**Update 2026-12-06.** No longer experimental: the v2 rework (ADR-061) opens folders in new windows all the time (Open in new window on tabs, rows and empty space), so the `windows` flag, its Settings row and every `exp("windows")` gate are gone. ⌘N, the tray's New Window and restoring windows at launch are always on.

**Context.** The maintainer asked for separate windows on different remotes or different local
folders, with drag and drop between them. Until now the app had exactly one window (`main`), and
several things assumed it: the tray shows and hides `main`, the UI's layout lives under single
localStorage keys, every event went to every page, and drags are mouse events inside one webview
(ADR-003).
**Decision.**
- Every extra window (`w2`, `w3`…) is the whole UI, built by `windows.rs` like `main` (same size
  limits, macOS overlay title bar, cascaded from the window it came from). One backend serves all
  of them: one `Remote` per account, one job list, one size index.
- **Per-window state**: `localPath`, `views` and `split` are stored under `<label>:<key>` for the
  extra windows (`wkey`); `main` keeps the plain keys, so nothing changes for one window. A new
  window gets its starting folders through `window.__NX_INIT`, an initialization script holding
  JSON re-serialized by the backend (never script text from the UI), applied once per page.
- **Closing**: an extra window closes for real; only `main` hides to the tray. Closing `main` while
  others are open only hides it. With background running off, closing the last window quits.
  `windows.json` lists the extra windows; a close by the user removes one, quitting doesn't, and the
  main window reopens the rest at the next start (`restore_windows`), after it's first shown.
- **Events**: app-wide ones (`job`, `sync`, `settings`, devices) still go to every window; the
  tray's (`tray-*`) go to `main` only and `"window-visibility"` to each window with its own state.
  The UI listens to those with `listenHere` (the window's own target): the plain `listen` hears
  events sent to any window. Settings saved in one window reach the others as `"settings"`.
- **Sleep (ADR-057)** is now "no window shown": `tray::visible()` is true while any window is
  visible; macOS hides the Dock icon only then.
- **Drags between windows**: the source window keeps receiving mouse moves while the button is
  down, also outside its frame. Past its edge it asks `window_at` (screen point → the NoExplorer
  window there, in that window's page coordinates) and relays `over` / `leave` / `drop` through
  `xdrag` to that window, which highlights its target, draws its own ghost and, on drop, runs the
  same `transfer()` a pane drop does (local → local moves). Over no window, the drag goes out to
  other apps as before (ADR-053), a little later than without the experiment (once outside rather
  than 8 px before the edge), and remote files are no longer downloaded ahead near the edge.
- Folder sizes keep one focus folder (`sizes.rs`): the window that asked last. A window asks again
  when it's focused (its local pane re-lists then), so the one in front is the one kept live.
- The tray lists the windows by title (`set_title`: "folder ⇄ account · bucket") when there's more
  than one, plus New Window. Updates and the resume banner stay in `main`.
**Consequences.** Each window is another webview (~60–100 MB). Search, Compare and the speed test
already carry ids, so their app-wide events reach only the window that asked. Not yet run in the
real app with several windows; the drag relay relies on WebKit and WebView2 sending moves outside
the window while the button is down.


## ADR-061: Window layout v2: two end tabs, one line per pane, expand a side
Accepted · 2026-12-05

**Context.** With more windows (ADR-060), a window could show local, remote or both, but nothing
said clearly which window was connected to what. Each pane also had two header rows (where: chips;
then the path bar), and the remote side tinted nothing to tell two accounts apart.
**Decision.** (Design reference "NoExplorer v2 Rework", V1–V5, W1–W3; maintainer, 2026-12-05.)
- A tab row under `#topbar` (`tabs.ts`): the first tab is this computer, the last is the remote,
  one segment per remote view in view order. The middle stays empty for now. The tabs replace the
  This computer and account chips; their ▾ opens the same Places and account menus.
- Click = work in that pane (no toggles: a click on an open tab changes nothing else).
  Double-click = that side alone, double-click again = both. Right-click = Expand / Show both, Open
  in new window (`newWindow(at, expand)`), Places / Switch account, Copy path. ⌃⌘← ⌃⌘→ ⌃⌘↓ and ⌘K too.
  The state is per window (`wkey("expand")`) and goes into a new window's `__NX_INIT`.
- An expanded side is a full browser: the folder tree on its outer edge (`tree.ts sideTree`, the
  same cache as the ↑ popover), toggled by the tree button; with the tree on, the line drops the
  path (the tree shows where you are).
- One line per pane: ← · bucket box (accounts with buckets) · path bar (tree | crumbs ★) · filter ·
  Filter, List / Grid, New folder, ⋯. Three fixed tools so hands learn the place; Refresh, Split,
  Close view live in ⋯ and their shortcuts. A remote's top crumb is ⌂ (the bucket box names it).
- Account colors (`colors.ts`, `Profile.color`): six names, light and dark values, never the accent
  or a state color. Only the tab icon and menu dots use them. Without a saved color, an account gets
  the least-used one in list order.
- Drags held 600 ms on a collapsed tab show both sides (the same beat as the "…" crumb); a drop on a
  tab goes into that side's open folder.
**Consequences.** One header row less per pane. The ⋯ menu carries more. The tray's account
dots and the expand/collapse slide (Q4) aren't done yet; the switch is instant.

**Update (2026-12-06, part 2: v16 of the reference, approved).**
- W3: each remote view has its own tab. The top view's ends the tab row; a lower view's sits in the
  handle on its own top edge (`.hsplit.vhead`, `panes.ts applyLayout` moves the tabs), so a tab
  always touches its view. × closes a view when there are several; the free part of the handle
  still resizes. No segments inside one tab any more.
- K7 / K1 #9: the activity card and the lanes are gone. One transfer ring (`#hub`, `jobs.ts`) sits
  in the middle of the tab row while anything runs, failed or waits to resume: overall % by bytes,
  the state colors (blue running, grey paused, red failed, green ✓ for 4 s), never an account
  color. Hover ~300 ms peeks, a click pins; the panel (`#activity`) grows from the ring's center in
  150 ms and `#hub-dim` greys the panes (look, don't touch). Each job shows its route; a click on
  either end opens that folder (`openPlace`), the job the lanes did. Finished jobs leave after 10
  minutes, failed ones stay until removed. The beam is unchanged.
- Expanded: the crumbs stay next to the tree (the tree no longer replaces them); the tree button
  leads the tools; the tree's grip resizes it 180–400 px (`treeW.<side>` per window, double-click
  = 236). On accounts with buckets the tree's top level is the buckets: the open one unfolds in
  place, another one's row switches bucket (folding the old), New bucket… ends the list; the bucket
  box hides and the bucket leads the crumbs.
- Q4: expanding grows the side from its old edge (a clip-path that opens) and coming back slides
  the returning side in, 150 ms, Web Animations on transform / clip-path / opacity only; none with
  reduced motion. Q5: the watermarks are removed (and with them the `data-unfocused` pause).
- Opening files: double-click / Enter opens pictures, videos and PDFs in the preview, local ones
  too, unless Settings → General → Opening files (`General.open_in_app`, per kind, on by default)
  hands that kind to the default app. Other kinds keep their way (remote: preview, local: default
  app); ⌘O always opens the default app. Kinds join the list as the preview handles them well.
  (Changed by [ADR-085](#adr-085).)
- V3 (maintainer, 2026-12-06): a click on the collapsed tab now shows both sides again (it used to
  expand that side); a double-click expands the side it's on. Closer to the habit of a click that
  "brings back" and a double-click that "maximizes".
- Not done: Windows / Linux keep ⌃ + Win + arrows for expanding, which Windows takes for virtual
  desktops (proposal: Ctrl+Alt + arrows there); Retry on a failed job. The tray's accounts use their color since 2026-12-06 (a cloud on the color, ✓ on it for the open one: native menu rows can't carry both an icon and a check).

**Update (2026-12-06, part 3: W4, approved).** This computer's side has tabs; the remote side keeps
split views. The two sides look different on purpose: tabs = this computer, stacked views = remote.
ADR-038 removed tabs in 0.4.17 because they were one more layer on both sides at once; these are
narrower: one local Pane, and a tab is only a folder plus how it was left (selection, scroll).
- `localtabs.ts`: the open tab is the big `#tab-local` (with two or more tabs it takes the folder's
  name and ×); the others are `.ltab`s inside `#ltabs`, same height and baseline, transparent, a
  hairline between two, × on hover. Opening a tab lists its folder in the one pane, so only the
  open tab lists, scans sizes and watches (ADR-057).
- No + button (maintainer): tabs open from the right-click menu (Open in new tab on a folder, Open
  this folder in a new tab on empty space) and ⌘K. ⌃Tab / ⌃⇧Tab and ⌘1…⌘9 switch; ×, middle-click
  and ⌘W (when this computer's pane is the one you're in) close, never the last; ⌘⇧T reopens.
  A tab's Open in new window moves it into a new window.
- Drags: held 600 ms over a tab, it opens; a drop on it goes into its folder.
- Per window (`wkey("localTabs")`: paths, names, the open index); `localPath` stays the open tab's
  folder. A new window starts with one tab (`applyInit` clears the list).

## ADR-062: A first-run tour with an in-memory Sample storage

**Context.** Two panes side by side don't show what the v2 rework added (tabs, expand + tree, the
ring, ⌘K, Speed test), and a new user with no account saw an empty right side and Settings. The
maintainer asked for a tour on the first launch that uses a made-up account, so people see the
remote side working before they're asked to add their own (design K11, 2026-12-06).

**Decision.** `tour.ts` draws a dim layer with a hole around one part of the real window (four
transparent blockers around it, so only that part takes clicks), a bubble with a "Try it" line and
seven steps that advance about a second after you've done the thing. Menus, dialogs and the drag
ghost stay above it (z 55). New users (no account, `tourSeen` unset) get a welcome card; people with
accounts get "What's new" once. Esc skips (after closing a menu, dialog, the ring's panel or a preview
first). **Sample storage** is a profile that exists only in the frontend (`state.ts` `SAMPLE_ID`,
`profileOf`) while the tour runs; `sample.ts` holds a seeded file tree in memory and answers the
commands that name it. To route those without touching every caller, all modules import `invoke`
from `ipc.ts`, a one-line wrapper with a shim slot; outside the tour it calls Tauri directly. Uploads
to Sample storage only pretend: a fake `JobEvent` (`jobs.ts` `fakeJob`) runs the ring for a moment and
the names appear; nothing is read from disk. Downloads, previews, deletes and the rest answer "this is
the tour's sample storage". After the tour Sample storage disappears and its views go back to the
default account or to Add account.

**Consequences.** No backend change and no new account in config.json, so nothing about secrets,
TLS or local files (ADR-006) is touched. A view saved while on Sample storage is dropped at the next
launch (`profileOf` returns null). Every new module must import `invoke` from `./ipc` (AGENTS.md
gotcha). No analytics: whether steps are tried or skipped stays in the window.

## ADR-063: Remote listings kept and shown at once; thumbnails fetched wider

**Context.** The maintainer wants remote folders to feel like local ones on a fast line (1 Gbps).
Measured in a browser mock with a 150 ms server round trip and a folder of 4,000 pictures: every
folder open, Back included, took 160–180 ms, almost all of it waiting for the server (rendering
the 4,000 tiles took ~25 ms, a grid redraw while scrolling ~1.5 ms). Remote thumbnails shared four
workers for downloading the original and decoding it, so a fast line sat idle behind the decoder.

**Decision.** `listcache.ts` keeps the last 300 remote listings in memory. Opening a folder shows
its kept listing at once and asks the server again right after (stale-while-revalidate); the answer
replaces it only if names, sizes or dates changed. A refresh of the folder on screen (⌘R, a finished
job) asks the server directly. Listings are fetched ahead only on intent, because each one is a
billed LIST request: the remote folder the pointer rests on for 150 ms, and the parent of the folder
just opened (so Back is instant). At most two prefetches run at once and a real open joins one
already on the way. Our own writes (any finished upload, copy, move, delete, sync job) drop the
bucket's kept listings, and the source bucket's for moves. Sample storage is never kept.
Thumbnails (`thumbs.rs`) download up to 8 remote originals at once and decode on about half the
cores (2–6); local originals are read under the decode turn so whole files in memory stay bounded.
`thumbs.ts` requests two screens ahead in the scroll direction and one behind, keeps more decoded
pictures on big windows (3 screens, up to 240), and shows a thumbnail that arrived in under 80 ms
(a cache hit) without the fade.

**Consequences.** Revisits and Back take ~2–11 ms instead of a round trip (same mock). A folder
changed by someone else shows the old listing for one round trip, then updates in place (scroll
and still-existing selection kept). Kept listings live in memory only: a relaunch starts cold
(a disk cache and a size setting are the next step). More LIST requests than before on S3-style
providers, bounded by hover intent; up to 8 originals (≤ 25 MB each) may be in memory at once.

## ADR-064: Thumbnails through one queue, and a disk cache sized in Settings

**Context.** A 9-minute session in the maintainer's dev app (perf.jsonl, `perf.rs`/`perf.ts`, new
dev-only tools) browsing big picture folders on Nextcloud and a self-hosted S3: the UI was fine
(renders ~3 ms, no slow frames while scrolling, no page pauses), but a visible tile waited a median
104 s (Nextcloud) and 113 s (S3) for its thumbnail, while the download itself took 61 ms and 196 ms.
Every tile ever drawn and every prefetch went to the backend at once and waited in order behind
the download gate, so tiles on screen sat behind thousands scrolled past; 490 requests failed after
~100 s. The 48 MB disk cache (ADR-037) was full, so thumbnails were made, evicted and made again.
CPU sat at ~4.5 cores (dev build: dependencies unoptimized) and memory peaked at 1.46 GB.

**Decision.** `thumbs.ts` sends every load (thumbnail, a video's frame, the original as a fallback,
prefetches) through one queue with a few in flight per account (8 remote, 6 local). Each time a
slot frees it drops the loads no longer wanted (tile gone, prefetch out of range) and starts the
best: tiles on screen nearest the middle first, prefetches only after them. `thumbs.rs` merges
requests for a thumbnail already being made. The disk cache is sized in Settings → General
(`thumb_cache_mb`: 128 MB–4 GB, 512 MB by default, ~25 KB a picture); it already rolled (reading
marks a file used, trimming drops the least recently used), now with room for ~20,000 pictures.
Clear empties memory and disk.

**Consequences.** The backend never has more than a handful of thumbnail requests per account, so
a visible tile waits at most for those. This supersedes ADR-037's ~70 MB total cache size: the user
picks the room, the OS may still clear the folder. Thumbnails still download the whole original
(next: server previews on Nextcloud/OneDrive, ImageIO decoding on macOS).

## ADR-065: Thumbnails through ImageIO on macOS; pictures never load their original in the grid

**Context.** The second measured session (after ADR-064) brought a visible tile's thumbnail to a
median 210 ms on Nextcloud, but showed 61 page pauses of 130 ms to 3 s and blank tiles while
scrolling. 2,460 thumbnails failed fast (~95 ms): iPhone HEIC photos, which the `image` crate can't
read. Each failure fell back to loading the original into the tile, so the page decoded 12 MP
pictures for 120 px tiles. The queue also read layout (`getBoundingClientRect`) for every waiting
tile on every finished load. Locally, a 2 MB JPEG took ~1 s to shrink in a dev build.

**Decision.** On macOS `thumbs.rs` makes thumbnails with ImageIO
(`CGImageSourceCreateThumbnailAtIndex`: decodes straight to 256 px, applies EXIF orientation,
reads everything the system reads, HEIC and RAW included) and encodes them with
`CGImageDestination`; the `image` crate stays for Windows, Linux and what ImageIO refuses. New
dependency: `objc2-image-io` (bindings from the objc2 project; Core Foundation / Graphics were
already in the tree). Pictures only ever show the backend's thumbnail; one it can't make keeps its
icon. The queue pumps once per event-loop turn and ranks by view index (`Pane.onScreen`, plain
arithmetic) instead of reading layout.

**Consequences.** A 12 MP JPEG: 16 ms with ImageIO vs 1.15 s with the crate (dev build; the
`thumbs_speed` ignored test); a 12 MP HEIC: ~200 ms, where it failed before. Rare formats that
neither decoder reads show an icon instead of the original. Windows (WIC) and Linux keep the crate.

## ADR-066: Video frames by AVFoundation, server thumbnails from OneDrive and Nextcloud, a memory budget for originals

**Context.** The third measured session (after ADR-065) had visible thumbnails at a median 2 ms,
but 23 video tiles made ~10,000 ranged reads and ~7,800 `nxr://` answers (each tile a live
`<video>` streaming through the preview proxy, ~17 s per tile). OneDrive and Nextcloud thumbnails
downloaded whole originals (median 358 KB, 106 ms on the user's server) although both servers make
and cache thumbnails themselves. Remote originals finished downloading faster than decodes could
take them, so originals waiting for a decode turn were held in memory without a bound.

**Decision.** On macOS `thumbs.rs` makes video thumbnails with AVFoundation
(`AVAssetImageGenerator`: a keyframe near 1 s, at most 256 px, the track's rotation applied),
reading straight from the file, the provider's presigned link or the loopback stream (ADR-052),
and encodes the frame with ImageIO; they are cached like pictures. The calls go through
`objc2::msg_send!` (a handful of methods; no AVFoundation bindings crate). Grabs have their own gate (3 at
once; sharing the download turns made pictures wait behind videos), and one that hangs frees it
after 30 s. Windows and Linux keep the live `<video>` frame. Before downloading an
original, `Remote::server_thumb` asks the server: OneDrive's Graph `thumbnails/0/c256x256` (then the
standard `large`, scaled down here), Nextcloud's `core/preview.png` (`mimeFallback=0`, so a type with
no preview answers 404). Anything that isn't a picture counts as none and the app makes its own.
Originals in memory are bounded by a 128 MB budget, reserved by size (from the URL's stamp)
before the read and held until the thumbnail is made.

**Consequences.** A 4K, 10 s H.264 video: a frame in 0.24 s, 6 KB (the `video_frame` ignored
test), instead of a live stream per tile. OneDrive and Nextcloud thumbnails are a few KB from the
server's cache, and HEIC works there whatever the local decoder reads (when the server makes
previews of it). Plain WebDAV, S3, Azure and SFTP still download originals (≤ 25 MB). A Nextcloud
file without a preview costs one extra 404 the first time. Not yet measured against the real
OneDrive and Nextcloud accounts.

## ADR-067: Listings on disk, thumbnails warmed on hover and when idle

**Context.** After ADR-063..066 a folder seen in this session opens at once, but the first visit
after a launch waits a full listing, and an unseen folder opens with empty tiles that fill over the
next second or two.

**Decision.** `listcache.ts` writes each listing to IndexedDB (up to 1,000 folders, newest kept;
folders over 5,000 entries aren't written) and reads it back when memory has none, waiting at most
150 ms before asking the server; the server is asked right after either way (stale-while-revalidate
as before). Our writes drop a bucket's listings there too, and removing an account drops its own.
In the grid, the hover prefetch of a folder's listing also queues its first screen of thumbnails
(sorted as the pane sorts). When the thumbnail queue has been empty for 1.5 s and the window is
visible, the rest of the folder on screen is warmed outward from the screen, 120 at a time, up to
2,000 entries, on this computer and on providers without request charges only (S3 at a custom
endpoint, WebDAV, Nextcloud, SFTP). All warm loads rank after every tile and prefetch, and drop out
when the folder or account changes. No HTTP/2: every transfer would share one TCP connection per
host, which needs measuring on big downloads first; connections are already reused (one client per
account).

**Consequences.** File names of visited remote folders sit in the app's WebKit storage on disk, like
the remembered folder sizes. A hover in the grid costs one listing plus up to a screen of
thumbnail requests, on billed providers too (it follows intent, like the listing prefetch). Idle
warming stops by itself when the folder is done, and never runs while the window is hidden
(ADR-057).

## ADR-068: No Docker for development services

Accepted · 2026-12-07

**Context.** Docker Desktop was removed from the development Mac: no `docker` command. The dev S3
(ADR-009), the dev Nextcloud and the documented Azurite, SFTP and Caddy test setups all ran in
containers.

**Decision.** Nothing in the repo needs Docker locally. `scripts/dev-s3.sh` runs SeaweedFS as a
plain process (`weed server`, from Homebrew: the same server as before, so every S3 test still
passes; CI downloads SeaweedFS's pinned release binary, checks its md5 and runs the same script),
falling back to `rclone serve s3`. Its volumes are small and unlimited in number
(`-volume.max=0 -master.volumeSizeLimitMB=64`): each bucket is a collection with its own volumes,
and with the default 8 the tests' new buckets failed with InternalError. `scripts/dev-nextcloud.sh` checks, seeds and cleans a
test user on the home server's Nextcloud (it can't run as a local process), and starts a local
plain WebDAV with `rclone serve webdav`. Azurite runs from npm, Caddy from Homebrew, SFTP tests use
the home server. Servers and logins come from `NOEXPLORER_TEST_*` variables, kept in
`scripts/.dev-home.env` (git-ignored); the scripts hand them to curl in a private temp config file,
never on a command line. New tests prefer mocks and in-process servers (like OneDrive's).

**Consequences.** `rclone serve s3` alone is not enough for the S3 tests: the AWS SDK can't parse
its multipart answers and it has no bucket policies (s3_roundtrip, s3_resume, s3_folder_size,
s3_bucket_policy, compare_s3_roundtrip fail). Nextcloud tests need the home server reachable; they
write at the test user's root, so that user must not be a real account.

## ADR-069: The folder tree and each account's last place kept across launches

Accepted · 2026-12-07

**Context.** The folder tree (tree.ts) knew only what this session listed: after a launch it showed
just the way to the last folder, and every folder unfolded before had to be listed again. Switching
a view to another account reset its bucket to the account's default, else the first by name, so on
S3 going back to an account lost the bucket you were in (the window's own views were already
restored at launch, ADR-061).

**Decision.** tree.ts keeps one IndexedDB record per root (local disk, or account + bucket): the
newest 2,000 folder listings (folders only) and the folders unfolded by hand. A root is read back
the first time a tree needs it and merged under this session's listings (which win); changes are
written a second later, never before the read-back finished. Removing an account deletes its
records. `panes.ts` keeps each account's last bucket and folder (`place.<account>` in
localStorage, written whenever a remote view moves); `setViewAccount` starts from it, and the
usual bucket check falls back to the default bucket when it's gone.

**Consequences.** Folder names of visited places stay in the app's WebKit storage, like the
listings of ADR-067. A tree restored from disk may show a folder that was since deleted until its
parent is listed again (opening or unfolding it does). Checked in a browser mock: bucket per account
across switches, and the tree (unfolded folders included) across reloads.


## ADR-070: iPhones and iPads on this computer's side

Accepted · 2026-12-12

**Context.** A device plugged in by cable (ADR-054) was a remote account with no profile, picked in
a remote view's account menu. The maintainer asked for it to come in like any peripheral, on this
computer's side; only what's reached over the network belongs on the remote side (as with NAS
shares, 0.5.12). The local pane only read the file system, and `isRemote` meant both "which side"
and "reads remote storage" (about 140 places).

**Decision.** The two meanings are split. `Pane.isRemote` is "reads remote storage": a remote view,
or this computer's pane while it has an account (`onDevice`, the device's `iphone:<UDID>` and its one
container). `Pane.onRight` is the side: layout, tab menus, the beam's end, "the other side" of a
transfer. The device is reached through the same `Remote` as before (no backend change). Its place
is kept as `::device/<UDID>/<folder>` in tabs, windows and the saved layout (`Pane.place`); `load()`
turns such a place into account + prefix, and a file-system path (absolute, or `::drives`) leaves the
device. Devices are listed under Devices in the drives menu and gone from the account menu; saved
remote views on a device aren't restored. Copies from the device go to the remote side
(`copy_remote`, relayed); drops from Finder onto it upload from a stand-in source.

**Consequences.** On a device the folder tree shows the device's folders, not the drives; the drives
menu still lists the disks (a listing of Home fetches them when the pane starts on the device). The
storage bar hides there. Favorites made on a device keep its place. Checked in a browser mock (open,
browse, copy to a remote, restart on the device, back to a disk); not yet with a real iPhone.

## ADR-071: Dock and tray menus of remote folders

Accepted · 2026-12-12

**Context.** The maintainer asked for the Dock icon's right-click menu to list the active remote
accounts' folders, several levels deep, and the same in the tray if it works out. Tauri 2 has no
Dock menu API, and its menus don't expose their NSMenu.

**Decision.** `jumpmenu.rs` adds `applicationDockMenu:` to the class of tao's app delegate at launch
(`class_addMethod`: it leaves the class alone if a later tao has the method) and hands out an NSMenu
it builds itself, whose items carry an index into the list of places and call a small target object.
The tray's account rows become submenus of the same places (Tauri `Submenu`), with "Open <account>"
first. The places come from the UI (`set_jump_menu`): for each account in the main window's views,
its buckets and the folders tree.ts knows, three levels, twenty per level, at most 400. Nothing asks
a server when a menu opens. The main window sends the list when it loses focus or hides and once
after launch, never per navigation: rebuilding the tray menu on every folder was removed in 0.5.11.

**Consequences.** A folder appears once the app has listed it (or kept it from an earlier launch,
ADR-069). Folders seen while the window has focus reach the menus when it loses focus. Windows'
taskbar jump lists aren't used (they don't nest). Not yet seen on the real Dock or tray.

**Update 2026-12-12 (design ref M7).** By account, other windows' views were missing and nothing said
which window showed which folder. Now **every window** sends its own part (`set_jump_menu` takes the
calling window): its title, its panes in order (this computer, then each remote view) with the folder
each shows, the folders around it (from two levels up, as far as the tree knows), and the last five
folders it opened. `jumpmenu::rows` turns all windows' parts into one list of rows and actions shared
by the Dock menu and the middle of the tray menu (which no longer turns account rows into
submenus): a window row brings it forward, a pane's submenu opens a folder in that pane of that
window, "Recent" (the five newest of all windows) opens in the window that was in front (the one that
sent last), and New Window is always the last action so both menus number alike. A closed window's
part goes (`forget`, on `Destroyed`).

## ADR-072: Local copies and moves to another disk as jobs

Accepted · 2026-12-14

**Context.** Explorer parity (design F2, docs/EXPLORER-PARITY.md): copying on this computer, and moving
to another disk, were missing. `move_local` refused other disks, so a drag from an internal disk to an
external one did nothing useful.

**Decision.** `copy_local` (fileops.rs) runs as an ordinary `Job` (kind `lcopy` / `lmove`), so it gets
the ring, cancel, pause and the speed limit through `Job::flow`. Each file is written to `name.part`,
its size checked against the source, its modified time kept, then renamed into place without replacing
anything (`rename_no_clobber`). A move on the same disk stays a rename. A move to another disk copies
everything first and only then puts the originals in the Trash (or keeps them, `general.move_originals`
= "keep", Settings → General). `move_local` hands back the items it can't rename (other disk, a folder
to merge) in `copy` and the UI sends those to `copy_local`.

**Consequences.** Nothing local is ever deleted or overwritten (ADR-006 holds): a cancelled or failed
copy leaves the originals and removes its `.part`. Free space isn't checked up front; a full disk
fails the file being written.

## ADR-073: Asking when a name is taken

Accepted · 2026-12-14

**Context.** Uploads and downloads used to pick `name (n).ext` on their own, local moves refused taken
names, and remote copies replaced them. The maintainer chose "always ask, Keep both by default" (Q14).

**Decision.** Before any transfer, paste, drop or local copy, the UI lists the destination folder
(`planFor` in actions.ts) and, if names clash (compared case-insensitively), `conflict.ts` asks:
Skip, Replace, Keep both, or Merge for a folder, with "All" for the rest. The answer becomes a plan:
items to send, `names` {source → new name} for Keep both, and items to replace. Replace on this
computer trashes the old item first (`trash_local`), so it can still be put back; on a remote it says
it can't be undone. Keep both and duplicates are named `name (2).ext` like Finder and Explorer (was
`name copy.ext`). `upload`, `download` and `copy_remote` take the `names` map (journaled for resume);
with a plan, a download merges into folders instead of renaming the top one.

**Consequences.** Only the top level is asked about: files inside a merged folder that already exist
are still replaced on a remote (an upload) or kept as `name (n).ext` here (a download).

## ADR-074: The system file clipboard

Accepted · 2026-12-14

**Context.** ⌘C / ⌘X / ⌘V on files (F1), both ways with Finder and File Explorer (Q18).

**Decision.** The app keeps its own clipboard (items + the pane's account, bucket and folder) for
everything, and for files on this computer also writes the system's: NSPasteboard file URLs on macOS,
CF_HDROP with "Preferred DropEffect" (move for a cut) on Windows, through raw user32 / shell32 calls
rather than a new crate. On paste the system's change count decides: if it changed since our copy,
something else was copied (Finder, Explorer) and its files are pasted. Cut works as Finder does: the
files are dimmed and move on paste; ⌥⌘V moves what was copied. Linux has no common file clipboard
format among file managers, so it's app-only there.

**Consequences.** A cut in Finder can't be told from a copy (Finder doesn't mark it), so pasting it
copies; use ⌥⌘V. Cutting across sides copies (an upload or download leaves the originals).

## ADR-075: Undo with the Trash, and drives with no Trash

Accepted · 2026-12-14

**Context.** Undo covered only the last rename, move or duplicate (F11). Windows silently deletes for
good on drives with no Recycle Bin (Q21: refuse, say why).

**Decision.** Undo keeps 10 steps, with redo. `trash_local` now returns where each item went in the
Trash, and undoing it calls `restore_trashed`, which moves them back without replacing anything (and
drops the freedesktop `.trashinfo`). On Windows the Recycle Bin gives no path back, so undo there
can't restore yet. `trash_local` refuses removable, network and RAM-disk drives (`GetDriveTypeW`)
before calling the shell, with `FOF_WANTNUKEWARNING` kept as a second guard.

**Consequences.** Undo of a duplicate moves the copies to the Trash. Undo steps live only as long as
the window.

## ADR-076: Delete Immediately

Accepted · 2026-12-15

**Context.** ADR-006 and ADR-023 kept every local delete recoverable: the only way out was the Trash.
Finder has Delete Immediately (⌥⌘⌫, or ⌥ in its menus) and File Explorer has Shift+Delete; people who
know those expect them, and the Trash is slow for big build or cache folders. The maintainer approved
adding it (2026-12-15), with no setting to hide it.

**Decision.** `trash::delete_local` removes files and folders for good as a background job (`ldelete`,
progress per item, Stop leaves the rest). Each OS keeps its own habit: ⌥⌘⌫ and ⌥ in the right-click
menu on macOS, Shift+Delete and Shift in the menu on Windows and Linux; the menu bar's File menu and ⌘K
have it too. The app always asks first, with Cancel as the default, and there is no undo. The backend
removes children first and never follows a symlink (the link itself goes). It refuses roots, Home and
the folders above it, the system's own folders (`/System`, `/usr`, `C:\Windows`… and their insides; the top
of `/Applications`, `/Users`…), and any folder that holds a sync pair's folder. On a remote the keys do
what Delete does, which is already for good.

**Consequences.** The invariant "never permanently deletes local files" becomes "only when the user asks
for it by name and confirms". Every other path out still goes through the Trash. The plain Delete key
asks too now (2026-12-15), after type-to-select picked a folder and a Backspace meant for the typed
name trashed it.

## ADR-077: Photo and video details, and stored previews

Accepted · 2026-12-15

**Context.** Design F12 asked for remote pictures to behave like local ones: thumbnails for big pictures
and camera RAW files (remote ones over 25 MB kept their icon, since a thumbnail meant downloading the whole
file), and the maintainer asked for EXIF details in Get info (comment, 2026-12-15).

**Decision.** `media.rs` reads only the start of a file (512 KB) by a ranged read, on this computer or a
remote, and only when Get info opens or a picture is chosen in the gallery, never ahead of time. Photos:
EXIF through the `kamadak-exif` crate (pure Rust, one small dependency, `mutate_once`), the same on every
OS so tests run in CI; JPEG, HEIC / HEIF, TIFF and the TIFF-based RAW formats. Videos: the MP4 /
QuickTime boxes, parsed by hand (a few hundred lines; a video crate would be far bigger), walking the
top-level box headers to find `moov` even when it's at the end. Thumbnails of remote pictures over 25 MB,
local ones over 64 MB, RAW files on remotes, and RAW files locally off macOS come from the biggest JPEG
the EXIF points at (a RAW file's preview strip in IFD0, the thumbnail in IFD1), turned by the main
picture's orientation; a second ranged read fetches it when it lies past the first 512 KB (up to 8 MB).
A location is shown as coordinates with Copy, in Get info only: nothing is sent anywhere to name a place.

**Consequences.** One new dependency. A big picture with no stored preview (some PNG, TIFF scans) keeps
its icon, as before. CR3 (an ISO box format, not TIFF) gets no RAW preview yet. ImageIO / AVFoundation
could read more on macOS, but would give different answers per OS.

## ADR-078: Office thumbnails with amba-office

Accepted · 2026-12-16

**Context.** Design O (approved O1, 2026-12-16): show Word, Excel and PowerPoint files in the grid the
way pictures are shown, with no Office app, no upload and no helper process. amba-office (a sibling
project, MIT / Apache-2.0) built a `preview` module to our requirements (docs/OFFICE-PREVIEW.md):
pure Rust, `forbid(unsafe_code)`, no network, processes, file writes, environment or threads,
typed errors for broken files, a deadline and size limits per call.

**Decision.** Depend on `amba-office = { version = "0.4", default-features = false, features =
["pdf"] }`: OOXML only, no C code, no bundled fonts (+1.53 MB compressed on macOS by amba's
measurement; the bundled fonts would be ~5 MB more). `office.rs` loads the system's fonts once, the
first time a document is drawn, and maps amba's missing stand-ins (Noto Sans, Liberation, Carlito,
Caladea) to Arial / Helvetica / Times New Roman / Courier New: without that, a missing font fell to
the first face loaded and every letter drew as a box. One file gets 6 s and two are drawn at once;
a file that fails is remembered by its thumbnail id (size + modified time) and keeps its icon until
it changes. thumbs.rs reads the whole file (OOXML is a zip with its table of contents at the end):
this computer up to 100 MB; remotes only when `general.office_thumbs.remote` is on, up to its cap,
and the grid asks only for tiles on screen (no prefetch or idle warming). The feature sits behind
Settings → Experimental, off by default.

**Consequences.** Release builds abort on a panic, so a panic in amba would close the app; amba's
fuzzing (5,000 mutated files and a broken corpus) found none, and the feature stays experimental
until real use agrees. If one shows up, the drawing moves to a child process (the app binary, as
askpass does). The Windows numbers come from amba's own CI, not from us (no Windows hardware; the
VM checks only that it works). A document's stored thumbnail is used when it has one; some
generators store a blank page there, which amba 0.4 shows as is.

**Update 2026-12-16 (design O, the viewer).** Converting a document to PDF only to look at it was
dropped: it redid the whole layout up front (a 100,000-row sheet: 50 pages in 18 s in a dev build)
and a 60 MB-XML docx peaked at 581 MB in `to_pdf`. amba-office instead hands out pages one at a time
and, from 19/12, display lists with its own canvas renderer (`page_display` + amba-office-render,
the renderer amba's own app uses). Now on amba 0.5 (`default-features = false`, no `pdf`): office.rs
keeps a document open while it's shown (`office_open`, at most six, the oldest closed; amba keeps the
layout between pages, so page 40 doesn't lay out 1–39 again), draws a page on request
(`office_page`, `render_page`, sent as a JPEG through `ipc::Response`) and cancels with amba's
`Cancel` when the viewer closes it. officeview.ts has amba-office-render's PageViewer surface
(`fetchPage`, page count, default size, zoom), so swapping it in changes the page format, not the
callers. Page counts come from `info()` without layout: exact for decks, as stored for documents,
unknown for workbooks, whose count grows as pages answer. Documents also open in windows of their
own (`open_doc_window`, `dN` labels loading doc.html), one per file; macOS's Window menu lists them
(`set_as_windows_menu_for_nsapp`). They aren't restored at the next launch yet.

**Update 2026-12-16 (amba's viewer).** amba's viewer landed ahead of plan, on its public main
(rev `cd6cd22`, then `5ff3ff4`), and was pinned from git until 0.7.0 reached crates.io the same
day; `amba-office` is now `0.7` from crates.io. Its TypeScript painter was copied into
`vendor/amba-office-render` from the matching tag until 2026-12-19, when amba-office 0.8.0 came
with the npm package `amba-office-render` 0.2.0 (ESM + types, no dependencies of its own); it is
pinned exactly in package.json and must move with the crate (the crate encodes tiles, the package
decodes them). The Vue components (`amba-office-vue`) are not used: the UI has no framework. Pages travel as AMBD display lists
(`page_display`) with a small JSON header naming their faces; the webview registers each face once
(`office_font` → `registerFonts`) and paints vectors, so pages are sharp at any zoom and a Word
page costs ~40 ms instead of ~0.5 s as a JPEG (dev build). Text can be selected and copied.
Workbooks are shown as amba's read-only grid (`sheet_layout_json` + 64 × 32 AMBT tiles, a tab per
visible sheet) rather than printed pages: a spreadsheet is read as cells, and the grid copies them
as a table. The first screen comes from the sheet's head (40 ms for 1.3 MB in a dev build, ~6 ms
for 100 MB in amba's measure); `office_sheet_full` then reads the whole sheet without holding the
document (tiles keep coming) and the grid takes the exact layout (`updateLayout`): merges,
conditional formats and the real extent appear then. Rev `5ff3ff4` (2026-12-16) brought that, the
`countchange` event and `splitFramedPage`. The fonts stay the system's (no `bundled-fonts`
or `fallback-fonts`, ~7 MB and ~2.2 MB): a missing Calibri falls back to Arial or Helvetica, so
some text sits a little wider than in Excel, and a printed workbook's "fits, else ####" check
measures with that fallback rather than Calibri's metric twin. Dev builds compile `amba-office` at `opt-level = 3` (Cargo.toml; switching to a big sheet took
4.8 s unoptimised), and since 2026-12-17 the crates it reads workbooks with too (zip, flate2,
miniz_oxide, quick-xml, calamine: a four-sheet prefetch 0.84 → 0.30 s). Since 0.7.1 (2026-12-17) each sheet keeps its tiles, scroll, zoom and
selection across tab switches (`GridViewer.reset` takes the layout's `sheetIndex`), and once the
first sheet is read `office_prefetch` reads every other visible sheet in full off the document
(`prefetch_layouts` → `LayoutPrefetch::run` → `finish_prefetch`, queued behind whole-sheet reads),
so a switch is a cache hit: layout + first tile ~0.01–0.3 ms afterwards (dev build, test file).
Since 0.7.2 the prefetch goes one sheet a step (`run_next` off the document, then
`finish_prefetched_sheet` under its lock), each step taking its turn with whole-sheet reads; a tab
clicked meanwhile is moved to the front (`prioritize`), and if it is the sheet being read the click
waits for that step instead of reading it again under the lock (a real 8 MB workbook's first click
took 1.26 s that way). Charts, pictures and shapes paint over the cells: `office_drawings`
(`sheet_drawings_json`, kept per sheet and filled by the prefetch) answers GridViewer's
`fetchDrawings`, their fonts registered like the cells'.
Not yet: find UI (the commands are in), restoring document windows at
launch.

**Update 2026-12-22 (moving around, O12).** On macOS the document's scroll is ours
(`src/officemove.ts`): WebKit locks a native scroll to one axis for the whole swipe while its wheel
events carry both deltas, and once one event of a swipe is left to it the rest can't be cancelled.
The cost is no rubber band at the edges. Zoom keeps the point under the pointer still, computed from
the viewers' public geometry. Space is decided when it's let go: a tap closes the preview (a page
down in a document window), held with a drag it pans.

**Update 2026-12-22 (filter and freeze in the view, O13).** Both only change the layout handed to the
grid (`shownLayout` in `src/officeview.ts`): hidden row runs and `frozen`. The file and amba's document
are untouched, and stats, find, copy and print follow because they already skip hidden rows. A column's
values come from its tiles, so no backend command was added. Rows the file itself hides stay hidden.

**Update 2026-12-22 (the rest of reading, O14).** Notes, links, find in all sheets, sums and printed sheet
pages come from amba (`src-tauri/src/officesheet.rs`). A link in a document is untrusted: only http, https
and mailto are opened, always after a question that shows the parsed address (so look-alike letters show as
`xn--…`); file, script and other addresses are refused, places inside the workbook are followed at once.
.csv and .tsv use amba's `DelimitedView`, not a conversion to .xlsx, which would hold the file many times
over and rewrite the text (`1.50` as `1.5`). Cells show the file's text; numbers and dates are typed only for
sums and filters, and a date that could be read two ways stays text. The tiles' "General" flag is cleared,
or the grid would redraw numbers its own way. A csv keeps its plain icon in the grid view, and with Office
previews off or above 100 MB it opens as text as before. Printing "the file's own pages" is the default, and
a plain table when a filter is on, since those pages don't know the view's filter; the system prints one
paper size, so landscape sheets among portrait ones are turned.

**Update 2026-12-24 (no thumbnails).** The maintainer found the thumbnails of no use: a page at 256 px
can't be read, and each one cost a whole file (a download, on a remote). The grid shows Office files as
icons again, `general.office_thumbs` and its switches are gone (old settings files still load), and
office.rs only serves the viewer.

## ADR-079: Editing Office files and saving over them

**Status:** accepted 2026-12-22 (design O15, Q26–Q29), experimental (`office_edit`, off by default).

**Context.** Reading Office files (ADR-078) leads to fixing a number in one. That needs the first save in
the app that replaces a file the user has, which ADR-006 forbids.

**Decision.**
- **One named exception to "never overwrites".** `office_edit_save`, after ⌘S / Save…, may replace the file
  being edited. The **first save** of a file asks where the old one goes (until 2026-12-22 every save did; Q35): NoExplorer's own versions (30 days, at most
  2 GB, `<app data>/office/versions`), the Trash (this computer only), or beside it as
  `name (before YYYY-MM-DD HH.MM).ext`. The old file is kept before the new one is put in place.
- **The answer is bound to what the user saw.** `office_edit_check` returns a token (SHA-256 of the
  contents here; ETag, date and size on a remote) and saving refuses, and asks again, when the file no
  longer matches. A changed file, a server that gives no dates, or a file open in Office (`~$name`,
  `.~lock.name#`) shows a warning and makes Save a copy the main button.
- **On this computer** the new contents go to a temporary file beside the old one (a copy of it first, so
  permissions and extended attributes stay), are flushed, checked again and moved over in one rename. A
  symlink's target is replaced, not the link. A crash, a full disk or a failed write leaves the old file.
- **On a remote** there is no conditional write: a change in the moment between the last check and the upload
  isn't seen. The old file is kept by then, in our versions or beside.
- **Edits are amba's**: one operation, its gate (which refuses a change outside what was asked), then the
  result must open again before it counts. Undo keeps 200 steps or 256 MB of whole files.
- **A recovery copy** is written after every edit (`office/recovery`, readable by the user only) and goes when
  it's saved or dropped. What a crash or a quit leaves is offered at the next launch, as a new file.
- **Later saves use the same answer** until the file is closed, keep the old version each time, and say so in
  the bottom bar. They ask again when the file changed meanwhile or the chosen place refuses.
- **Editing happens in place** (design X6, Q34; at first only in windows of their own). While a file is edited,
  ‹ ›, swipes, Space and Esc can't leave it, and closing asks when something isn't saved.
- **Old formats ask** (Q29): a new .xlsx, with the .xls left alone, or the same .xls.
- **Nothing Excel can't open is written.** amba's gate checks quotes and parentheses, not grammar, so
  `officeformula.rs` reads every formula that's typed, pasted from another app or changed by a replace (O16).
- **Word and PowerPoint are edited a text at a time** (O17, a prototype). The page viewer draws glyphs and knows
  no paragraphs, so the layout is asked where they are, and one becomes a field over the page. amba's own
  edits for a paragraph keep the looks inside it; what it refuses (fields, some links) stays as it is and says why.
- .csv, .xlsb, .ods, files with a password, read-only files and files on an iPhone stay read only.

**Consequences.** amba's calculation doesn't know named ranges and some functions. Such formulas keep their
last value, so the window says how many (`stale`, from `recalc_package`, counted again only when an edit can
change it); saved files ask Excel to calculate everything when they open. Quitting the app doesn't ask about
unsaved documents; the recovery copy covers it.

## ADR-080: PDFs in our own viewer, with pdf.js

**Status:** accepted 2026-12-22 (design O18, Q30).

**Context.** PDFs were shown in an `<iframe>` by each system's web view: a different toolbar on every system,
none on macOS, no printing (`window.print()` does nothing in WKWebView) and nothing at all on Linux.

**Decision.** `pdfjs-dist` (Mozilla, Apache-2.0), pinned, legacy build, in the Office viewer's frame
(`pdf.ts`, `pdfview.ts` behind the same `Pages` interface as amba's viewer).
- **Loaded only when a PDF is opened.** Its fonts, character maps and decoders are in the app under
  `/pdfjs/` (a small plugin in `vite.config.ts`); nothing comes from the network.
- **Read in 256 KB pieces** through `nxr://`; only small local files are read ahead, so a long PDF on a
  remote costs the pages looked at.
- **Our own Worker** is handed over (`port`): pdf.js starts one only from an http(s) page, ours is `tauri://`.
- **PDFs are untrusted:** scripts never run (their engine isn't shipped), forms aren't filled in, links go
  through the same question as a workbook's (`openAddress`), a password is used once and never kept.
- **No viewer, no loss:** a web view too old for pdf.js falls back to the `<iframe>`.

**Consequences.** The frontend grows from 1.1 MB to 6.2 MB unpacked (most of it the worker, fonts and
character maps). Measured in WKWebView: first page with its text after ~0.2 s, 24 or 1,500 pages alike.
Printing draws each page as a picture (300 dpi, fewer for long ones), at most 500 pages at a time.

## ADR-081: Editing pictures, and the second place that may replace a file

**Status:** accepted 2026-12-22 (design O20–O22, Q31).

**Decision.**
- **The picture is drawn by the page, saved by Rust.** `photopixels.ts` holds the arithmetic; the screen and
  the saved file go through the same function. A picture with colors outside sRGB is edited and saved in Display
  P3 (WebKit writes the profile). `photo_save` gets the finished JPEG / PNG as raw bytes and adds the EXIF.
- **A new picture is the default**, under a free name beside the original. **Replacing** goes through
  ADR-079's save: asked every time where the old one goes, the old one kept first, refused when the file
  changed since the question. Only JPEG and PNG, only in their own format.
- **The location is kept only when ticked.** An edited picture is usually about to be shared.
- **What would be lost is said, not hidden:** moving pictures aren't edited (one frame would be left); HDR and a
  Live Photo's motion are named before saving. iPhones and folders that refuse get "Save in Downloads".

**Consequences.** Every edit encodes the picture again. Up to 120 megapixels. RAW files open only where the
web view reads them (macOS). Edits aren't kept as steps in the file: undo lasts until the editor closes.

## ADR-082: One viewer for every file

**Status:** accepted 2026-12-22 (design chapter X, Q32–Q36).

**Context.** The preview had grown a toolbar per kind: a floating one for pictures, the web view's own for video,
an Office one, a PDF one. The same thing had another place, name or key in each, and none on some systems.

**Decision.**
- **One frame** (`frame.ts`): where you are and the file on the left, the kind's tools, then Print, Info, ⋯ and
  own window; facts, view and zoom below. **Edit** sits in the far corner and becomes **Save** there.
- **One list of commands** (`viewcmds.ts`) feeds ⋯, right-click, ⌘K, the menus and the keys, and one router
  (`viewkeys.ts`) reads the keyboard. No key reaches the file list while a file is open.
- **No close button of our own.** The system's one goes back to the files, and closes the window from there;
  Esc and Space go back too. In a window with one file it closes that window.
- **Office documents keep their own keys**: letters say that Edit is needed, arrows move in the document.
- **Our own player** for video and audio, so it's the same on every system.
- **Text is read a part at a time** (512 KB), Markdown is built as DOM nodes: HTML in it is shown as text,
  pictures as their name, links ask first.
- **A window with one file** exists for every kind, with the same frame and keys.

**Consequences.** The main window may be 500 px wide (it was wider before) so a file can stand beside another app.
Pages in the old `.ox-*` toolbar style are gone; a new kind of file needs a `Content` in `viewer.ts`, not a toolbar.

## ADR-083: Our own decoder for HEIC, AVIF and TIFF

**Status:** accepted 2026-12-22 (design X3). HEIC changed by [ADR-084](#adr-084).

**Context.** WebKit on macOS shows HEIC and TIFF. Edge's web view and WebKitGTK usually don't, and a phone's
pictures are HEIC.

**Decision.** `heifer` (pure Rust, no unsafe code, pinned) for HEIC / HEIF / AVIF and the `image` crate's TIFF, in
`pictures.rs`. macOS asks ImageIO first. The picture reaches the page as a JPEG or PNG under `nxr://…/~img/`.
- **Files are untrusted.** Release builds abort on a panic or a failed allocation, so every size is checked before
  memory is asked for: at most 100 MB of file and 120 megapixels, big ones one at a time. Fuzzed with over a
  million inputs without a panic.
- **RAW files show the preview the camera stored**, labelled so. They aren't developed.

**Consequences.** About 2.6 MB more in the app. A 12-megapixel HEIC takes about 42 ms in an optimized build on
the dev Mac. CR3, X3F and ORF files give an error; CMYK TIFFs have wrong colors outside macOS; HDR gain maps are
ignored. Only made-up samples were tried, no phone's or camera's own files.

<a id="adr-084"></a>
## ADR-084: HEIC with the system's decoder, no HEVC in our builds

**Status:** accepted 2026-12-23. Changes ADR-083 for HEIC only.

**Context.** HEIC pictures are compressed with HEVC, which is patented. An open source decoder's license doesn't cover
the patents, so a build that carries one leaves licensing to whoever ships it. A switch in Settings wouldn't
change that: the decoder would still be in the installer.

**Decision.** Released builds carry no HEVC decoder. `heifer` is built with `avif` only (it still reads what a HEIC
says about itself: size, turns, color profile).
- **macOS**: ImageIO, as before.
- **Windows**: the system's imaging component with Microsoft's HEIF and HEVC extensions (`heicsys.rs`).
- **Linux**: `libheif.so.1`, loaded when the first HEIC is read, so it isn't a dependency. The .deb recommends it.
- **No decoder**: the viewer's card names what's missing and links to it. Remote HEICs aren't downloaded for a
  thumbnail nobody can make.
- **`bundled-hevc`** (Cargo feature, off) puts heifer's decoder back for a build of your own:
  `npm run tauri build -- --features bundled-hevc`. CI fails if the default build ever contains it.

Microsoft doesn't document whether its decoder turns pictures. The first use decodes a known picture, which tells
that and whether there is a decoder.

**Consequences.** Some Windows and Linux users must install a package, and Microsoft may charge for one. The system's
decoders are C / C++ code running in our process on untrusted files, as ImageIO always was; sizes are checked first.
CI reads real HEICs with libheif on Ubuntu; Windows needs a hand test on a computer with the extensions, and one without.
This lowers the risk; it isn't legal advice.

<a id="adr-085"></a>
## ADR-085: A double-click opens in NoExplorer, and a file type can have its own app

**Status:** accepted 2026-12-23. Changes the rule for opening files in ADR-061.

**Context.** The viewer (ADR-082) shows text, Markdown, audio and archives, but a double-click still sent local ones to
their default app: only pictures, videos and PDFs opened here. Finder and File Explorer let people choose an app
per file type.

**Decision.** One rule, `opening.ts` `choiceFor`, on both sides:
1. the type's own choice (`General.open_with`, by extension): NoExplorer, the default app, or an app's path (macOS);
2. else the kind's switch (`General.open_in_app`): images (RAW too), videos, audio, PDFs, text, archives the viewer lists, and
   Office files while they're switched on. All on by default;
3. a kind the viewer doesn't show: the default app here, the preview's card on a remote (nothing is downloaded).

- **.html stays with the browser**: the viewer would show its source. It can be chosen for the type.
- **⌘O always opens an app**: the type's own one, else the default.
- **The system's defaults are never changed.** The choice counts only inside NoExplorer.
- **Windows and Linux** offer NoExplorer or the default app. The app never runs a program from a stored path there;
  on macOS only an existing .app bundle is opened.

**Consequences.** People who expect a double-click on an archive to unpack it now see its list, with Extract here.
Choices are for this computer (config.json), by extension, so .jpg and .jpeg are chosen separately.

<a id="adr-086"></a>
## ADR-086: RAR archives, reading only, with the `rars` crate

**Status:** accepted 2026-12-23. Replaces "Rejected. RAR" in ADR-058.

**Context.** People get .rar files and only need to open them. The UnRAR source may be used to read RAR files in any
program, but not to recreate the RAR compression: Fedora and Debian class it as non-free, and the Rust crates built on it
carry the same condition. The libarchive in macOS reads no locked RARs, differs per system and had several RAR
security holes in 2026.

**Decision.** `rar.rs` reads RAR 1.3 to 7 with [`rars`](https://github.com/bitplane/rars): Apache-2.0, pure Rust.
- **Reading only.** The crate's `write` feature is off and NoExplorer never makes RAR files.
- **Pinned to `=0.13.6`**: its API changes between minor versions.
- **Same rules as the other archives** (ADR-058): `safe_rel`, never overwrite, a temporary folder first, no links. We
  don't use the crate's own extract-to-folder. A file stored as a copy of another one is copied.
- **Sets of parts** are read from the first one, whichever was chosen; a missing part stops an extraction with its
  name. From a remote, all parts are downloaded to extract, one to look inside.
- **Passwords** are asked for while the job waits (`"archive-password"` / `archive_password`), so a remote archive isn't
  downloaded twice. They aren't kept, logged or written.
- **Memory** is capped at a 1 GB dictionary, as release builds abort when an allocation fails.

Measured before choosing, on 239 sample archives (many damaged on purpose): rars read 175 in full, `rar-reader` 108,
macOS's libarchive 98. No panic on them, nor in about 882,000 mutated files.

**Consequences.** Up to about 1.6 MB more in the app. rars is young (April 2026), mostly one person's work and
started as AI-written code; it says it never used UnRAR's source, which we can't verify. If it goes wrong, `rar-reader`
(BSD, no passwords) is the fallback. This isn't legal advice.

<a id="adr-087"></a>
## ADR-087: Locked .zip and .7z files open with their password

**Status:** accepted 2026-12-23. Changes ADR-058, which refused them.

**Decision.** Reading only, with the libraries already used: `zip`'s `aes-crypto` (the old ZipCrypto needs nothing) and
`sevenz-rust2`'s `aes256`. `passwords.rs` asks for all three formats (.rar too).
- **A zip never locks its list**, so only Extract here asks. A .7z asks to look inside when its names are locked.
- **Ask before working**: an archive with any locked entry asks first, even when other entries aren't locked.
- **A wrong password can look right.** ZipCrypto's check lets 1 in 256 through and 7z has none. Data that can't be
  read or fails its checksum in a locked entry means "wrong password, or the archive is damaged": the temporary folder is
  emptied and the question comes again. Errors writing to the disk are never taken for a wrong password.
- **NoExplorer doesn't make locked archives.** ZipCrypto is weak, and that would be a feature of its own.

**Consequences.** An archive whose entries have different passwords can't be extracted here. Old zips made with a password
in another encoding than UTF-8 (letters with accents) refuse the right one.

<a id="adr-088"></a>
## ADR-088: Text files are edited with CodeMirror and saved through the Office save

**Status:** accepted 2026-12-23 (design X12, Q48, Q49).

**Context.** Text and Markdown could only be read. Editing needs a text field that holds megabytes, works with input
methods (Vietnamese was tested by the maintainer), and a save that never damages a file.

**Decision.**
- **CodeMirror 6** (MIT), exact versions, loaded when Edit is pressed; its parsers also color code while reading, each one
  loaded when a file of its kind is shown. The words are on screen first, the colors come after, as CSS highlights over
  the lines, so find, select and copy didn't change. Writing our own was weighed: weeks of work for something worse.
- **`@codemirror/view` stays at 6.44.3.** 6.44.4 loops forever in `isAtDocEnd` when typing in the last line drawn (found
  here on 2026-12-23). Before updating, run a test that types there.
- **The same save as Office files** ([ADR-079](#adr-079)): the first one asks where the old file goes, it's kept first,
  and a file that changed since is asked about. Drafts are the same recovery copies.
- **Only what comes back byte for byte can be edited.** `textedit.rs` reads the file whole (5 MB at most), writes it
  again in memory and refuses when the two differ. UTF-8, UTF-16 and Windows-1252 keep their encoding and mark. Letters
  the encoding doesn't have are asked about: UTF-8, or not saved.
- **Line endings stay.** The editor has only "\n"; `textends.ts` puts the file's own back. In a file with a mix, lines
  nobody touched keep theirs, new ones get the commonest.
- **Markdown** opens as source and page side by side, scrolling together. The buttons only type Markdown's marks.

**Consequences.** About 620 KB more on disk (216 KB compressed), none of it loaded at launch. No autosave, no code
completion. Files over 5 MB and those on an iPhone or iPad are read only.

<a id="adr-089"></a>

## ADR-089: Office files are standard; Settings has a page per subject

Accepted · 2026-12-24

**Context.** Reading ([ADR-078](#adr-078)) and editing ([ADR-079](#adr-079)) Office files were experiments. The maintainer
asked for both as regular features with settings, and for Settings to be split up: General had grown to eight groups.

**Decision.**
- `experimental.office` and `experimental.office_edit` are gone. Office files are read like every other kind the viewer
  shows (`open_in_app.office` decides what a double-click does), and `general.edit_office` (on) gives them an Edit button.
  An old "off" is not carried over: it was the default, so it says nothing about what somebody wanted.
- `general.csv_as_sheet` (on). A sheet made from a .csv can only be read, while 0.6.0 edits a .csv as text when Office
  previews are off. With Office always there, that needed a switch of its own.
- Pages, in the sidebar's three groups: Accounts · General (app, Dock and tray, updates), Appearance, Browsing (folder
  sizes, gestures, thumbnails), Opening files, Office files, Transfers · Experimental, About. ⌘K lists them
  ("Settings: Transfers").
- The pages between General and Transfers share one form (`#general-form`), since every change saves all of
  `config::General`. A new setting goes on the page of its subject, or gets a new page; General is for the app itself.

**Consequences.** Everyone gets an Edit button on Office files. What guards their files is ADR-079, unchanged: nothing is
written before Save, the first save asks where the old file goes, and it's always kept. Neither feature has run on real
Windows hardware or on Linux yet.

<a id="adr-090"></a>

## ADR-090: Big remote videos are read ahead and wait until they can play through

Accepted · 2026-12-24

**Context.** A 4K video from a server stalled on a line that should carry it (maintainer, WebDAV and VersityGW at about
300 Mbps). The player got one connection, started at the first frame, and kept as much ahead as the web view chose.

**Decision.**
- Videos and sounds of 64 MB and up on S3, Azure, WebDAV, Nextcloud and OneDrive go through the loopback stream
  (ADR-052), S3 and Azure too instead of their presigned link. `ahead.rs` fetches 1 MB pieces with up to 6 requests at
  once and keeps 112 MB past the reader and 48 MB behind it. A new position starts with one request and adds one per piece, so the piece the
  player waits for has the line to itself. Pieces belong to the file, since a player drops connections as it likes; one
  file is kept, for 20 s after the last reader.
- A server that ignores `Range` is relayed as before: each piece would send the whole file. SFTP and iPhones too.
- The player is given 8 MB at once, then 50 MB a second. Given everything, WebKit took 130 MB in a fifth of a second,
  hung up, kept about 5 and came back for the rest, which had been dropped: on the maintainer's servers a 600 MB file was
  fetched up to 1.8 times and still stalled 1 to 3 times. Readers close to each other share one window.
- `pace.ts` compares the measured speed with size ÷ length. 1.5 times or more: plays at once. Less: waits for 1 to 5 s of
  video. Slower than the video: waits for enough that the rest arrives meanwhile, and past 10 s it asks. After a stall it
  waits longer. Pressing play always plays. It polls only while the video waits.
  A stop under 0.4 s is left alone, and a player that isn't ready 1.5 s after its bytes came is made to ask again.
- What's ahead is counted from the pieces fetched. WebKit's `buffered` is seconds late and can't be used.

**Consequences.** Measured with a 24 s, 22 Mbps 4K file on simulated lines (30 ms delay): 60 Mbps per connection of 300,
WebDAV 55 → 188 Mbps, S3 46 → 183 Mbps; one connection filling a slow line, no difference. In a macOS web view at 18 Mbps
per connection of 100: one 8 s stall before, none now, starting after 2.3 s instead of 0.8. At 14 Mbps, less than the video
needs, it can still stop once. With a made-up 40 Mbps, 60 s, 294 MB file after the pacing: 295 to 299 MB fetched (614 MB in
25 s before), and on a 90 Mbps line that drops to 8 for 6 s of every 20, no stall, against 7 stalls and 30 s for one
connection. Up to 160 MB of memory while a big video is open, and closing one early can
waste up to 112 MB of download, which some S3 providers bill.

**Update 2026-12-27, for the website.** Measured again on an Apple Silicon Mac, a simulated line of 100 Mbps with 30 ms
delay, `ahead.rs`, `stream.rs` and `pace.ts` in a macOS web view: a made-up 4K file of 451 MB and 120 s starts after 1.05 to
1.09 s (5 runs, median 1.06) and plays through with no stall, 458 MB fetched; the same file with no line in between, 0.31 s.
Photos of 24 megapixels (3.2 MB) in the real preview, 0.6 s on each, from the key to the decoded picture: the next one takes
84 ms from S3 on that line and 83 ms from the disk (median of 27 each), the first one 401 and 120 ms. From the maintainer's
`perf.jsonl`, 8 to 25 December: a server folder opened again 6 ms (1,091 times), for the first time 106 (213), a local folder
21 (1,808); a remote thumbnail 1 ms (13,495), 69 at the 90th percentile.

<a id="adr-091"></a>

## ADR-091: A .csv is edited as text in a table, not as a small workbook

Accepted · 2026-12-24

**Context.** .csv and .tsv files opened as a sheet but could only be edited as plain text, with the setting off.
Spreadsheet apps edit them by turning them into a workbook and back, which loses leading zeros, rewrites dates and
numbers, and turns text starting with `=` into a formula.

**Decision.**
- The Excel editing frame is reused (`Act`, undo, recovery copy and the checked save of ADR-079); `officecsv.rs` turns each
  act into the file's new bytes with amba's `DelimitedDoc`, which keeps the bytes of every record nobody touched.
- What's typed or pasted is what's written. Numbers and dates are only read to sort and to go on with a series, which
  is written the way the cells beside it are.
- What the file can't keep isn't offered: looks, merges, sheets, filters. Column widths and freezes belong to the window.
  Filters are off while editing, so no change lands in a row out of sight.
- A sort always takes whole records.
- The separator is told once, when the file opens, and kept while it's edited: it's guessed from the first line, so an
  edit there could split the table differently under the user's hands. If other apps would now guess another one, a note
  says so.
- Each change is read back before it counts (rows, the cells written, the encoding). A character the encoding lacks is
  refused. A file that wouldn't come back byte for byte, a workbook under a .csv name or one with zero bytes can only be
  viewed.

**Consequences.** Changing one cell in a 14 MB, 300,000-line file takes about 0.02 s in a debug build, sorting it about 3 s.
Every undo step holds the whole file, within ADR-079's memory limit. A .csv that used `;` with commas in its first line is still
guessed wrong when it opens, as before.

<a id="adr-092"></a>

## ADR-092: .xz, .bz2 and .zst are read by Rust ports, reading only

Accepted · 2026-12-25

**Context.** .tar.xz and .tar.zst are how Linux software and backups come, and .gz / .xz / .zst around one file is how logs
and database dumps do. NoExplorer only opened .tar and .tar.gz.

**Decision.**
- `unpack.rs` turns such a file into its bytes; archive.rs and viewer.rs read a .tar, or the one file, from there.
- `lzma-rust2` (already built for .7z), `bzip2` with its Rust backend and `ruzstd`: no C code to build on three systems,
  licenses that allow it. Slower than the C libraries, by an amount only big archives show.
- Several streams in one file are all read, as the usual tools do. An .xz may ask for 512 MB of memory and a .zst
  for ruzstd's 128 MB; past that it's refused.
- NoExplorer still makes only .zip and .tar.gz.
- A file with one compressed file inside is named after the archive. The size is found by unpacking it, for up to 20 s.
- .jar, .apk, .ipa and comic books are read as the zip, 7z or rar they are, but a double-click leaves them to their own app.

**Consequences.** Four more crates (`bzip2`, `libbz2-rs-sys`, `ruzstd`, `twox-hash`). A .zst made with `--long=28` or more
can't be opened. A 4.8 MB .tar gave the same bytes back from xz, bzip2, zstd and gzip files.

<a id="adr-093"></a>

## ADR-093: EPUB books are read by our own small reader

Accepted · 2026-12-25

**Context.** An .epub is a zip of web pages. epub.js and foliate-js show them; the first is no longer kept up, both are
bigger than what's needed here and hand a book's own pages, scripts and all, to a frame that must be trusted.

**Decision.**
- `epub.rs` reads the zip with what .zip archives already use, no new crate: the spine, the contents (EPUB 3 nav, else the
  EPUB 2 NCX), what the book says about itself. Font scrambling is undone; any other encryption is a store's lock, and
  the book is refused with a card that says so. We don't try to open those.
- A chapter is never shown as it comes. `epubpage.ts` makes it again from a list of allowed tags and attributes, in an
  iframe whose CSP refuses scripts and the network. Styles are the book's, cleaned, each chapter in a shadow root.
  (The frame has `allow-scripts` because WebKit otherwise doesn't run our listeners in it; the CSP is what stops scripts.)
- Only chapters near the screen exist. Turning pages shows one chapter in CSS columns; how many pages the others take is
  counted out of sight, and is "about" until then (always, over 6 MB of text).
- A place is an element and how far down it, so it survives another font, size, window or layout. Places (500 books) and
  how books look are kept on this computer in localStorage; scrolling or turning pages is a setting (`book_layout`).
- Turning pages looks like paper (`leaf.ts`): the corner comes up, a slanted fold runs to the spine and the back shows,
  under the fingers on a trackpad or by itself in 0.64 s. A stiff leaf turning in 3D was tried first and looked like
  cardboard. The fold is clips and transforms, no canvas: a web view can't draw a page into one. One
  chapter must show three of its pages at once then, so up to three copies of it are kept, made while nothing else goes
  on. Chapters over 300 KB aren't copied; their pages slide in a little. A key held down and reduced motion skip it.
- Files over 150 KB are cut into the chapters the contents name (`bookcut.ts`), and at a paragraph past 80,000
  characters. Converted books often are one file: a real one was 1.4 MB with 81 chapters in it, all laid out at once
  and too big for the leaf.
- Reading only. A web link shows its real address and asks before the browser opens.
- Sideways swipes don't change files in a book, as in Office documents (`inOffice`).

**Consequences.** About 0.03 s to the first page of a 365-chapter sample book, 1.5 s to count its 2,762 pages (macOS web
view, synthetic book). Vertical Japanese is set in rows. No printing, bookmarks or notes yet; .mobi and .azw3 aren't
planned.

<a id="adr-094"></a>

## ADR-094: Videos are made smaller by the system's encoder, always as a copy

Accepted · 2026-12-25

**Context.** Phone videos are big, and people want a lighter one to send or keep. FFmpeg would do it on every system, but
it's large and brings patented codecs we'd have to ship ([ADR-084](#adr-084)).

**Decision.**
- `video.rs` uses what the system has; on macOS AVFoundation, a reader and a writer with a thread per track.
  `AVAssetExportSession` was not enough: its presets don't take a bit rate, so no size could be promised. Windows and
  Linux don't offer it yet.
- Always a new file, "name 1080p.mp4", beside the original; there's no replace, unlike pictures: encoding loses quality,
  and the original can't be made again. It's written as a hidden `.part` and named once whole.
- "Plays anywhere" (H.264) is chosen at first, "Smaller file" (HEVC) when the computer can encode it; the last choice is
  kept. HDR in H.264 is mapped to ordinary colors by the system; in HEVC it stays HDR, 10 bits.
- The UI works out the bit rate from the picture's size, frames a second and what the original spends (`videosize.ts`), so
  the size shown and the size asked for are one number. "Fit in N MB" picks the biggest picture that still looks fair,
  and encodes again a little lower if it comes out over. A copy that saves under a tenth isn't offered.
- The date and camera are kept; the place it was filmed only when ticked. AAC sound is copied as it is.
- One video at a time: the encoder is one piece of hardware. A remote video is downloaded, encoded and uploaded.

**Consequences.** On an M4 Pro (debug build) 18 s of 4K became 1080p in 2.6 s and smaller 4K in 9 s. 24 copies of three
clips came out −7 % to +5 % from the size shown. An HDR (HLG) clip made ordinary came out about 8 levels of 255 brighter
than the system's own still of it, with the same hues. Other sound tracks, subtitles and chapters aren't copied.

<a id="adr-095"></a>

## ADR-095: An HTML file is shown as a page behind two frames, its scripts only where nothing gets out

Accepted · 2026-12-27

**Context.** An HTML file was shown as code. People want to see the page, but an HTML file is a program by someone else,
and our window can read the user's files (`nxr://`) and call our commands. A page can also tell its maker it was opened.

**Decision.**
- A page opens as **Page**, with **Source** beside it, and the choice is kept. While it's edited, both are side by side.
- `htmlpage.ts` makes the page again from its text: our `<base>` and policy first in the head, then the page's own. It
  goes into a sandboxed frame inside another sandboxed frame, both `srcdoc`, without `allow-same-origin`. The outer one's
  `frame-src about:` refuses any address the inner one is sent to: that's what stops `location = "https://…?secrets"`,
  which a page's own policy can't.
- Off at first: **scripts** (ours alone runs, with a nonce) and **the web**. Of the files beside the page, a local one
  gets pictures, styles, fonts and sound; for one on a server they're downloaded after **Load them**. `webpage.rs`
  serves only those kinds, from that folder down, without CORS, so a page can show a file but not read it.
- **Run scripts…** asks first, for this one opening of this file. Together with the web it asks again, because then the
  page can send away what it shows and what's typed in it.
- Scripts are offered only where `framerate::sealed()` is true. WebKit's WebRTC and early connections ignore the
  policy, so five of its features are turned off in every web view; on Windows and Linux there's no such switch yet,
  and on Windows Tauri's key is put into every frame. There the page is shown without its scripts.
- `scripts/qa-html-page` is a page that tries every way out we know of and a listener that hears it.

**Consequences.** On macOS (WebKit, real frontend, 2026-12-27) nothing got out with scripts on; without the frames and
switches about eighteen ways did. Whether a page can make the system look up a name (DNS) could not be shown either
way. With scripts on, a page can't `fetch` the files beside it or load modules from them, as when a browser opens it
from the disk. A page over 5 MB is shown as source only.
