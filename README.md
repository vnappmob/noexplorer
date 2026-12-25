<p align="center">
  <img src="assets/icon.png" width="112" alt="NoExplorer icon" />
</p>

<h1 align="center">NoExplorer</h1>

<p align="center">
  <b>One file explorer for your computer and your cloud.</b><br/>
  Browse this computer with tabs, open your storage beside it, drag between them, keep folders in sync.<br/>
  S3 (AWS, R2, B2, Wasabi, Oracle Cloud, self-hosted…) · Google Cloud · Azure · Nextcloud · WebDAV · OneDrive · SFTP &nbsp;—&nbsp; macOS · Windows · Linux
</p>

<p align="center">
  <a href="https://noexplorer.vnappmob.com">Website</a> ·
  <a href="https://noexplorer.vnappmob.com/docs/">Docs</a> ·
  <a href="https://github.com/vnappmob/noexplorer/releases/latest">Download</a> ·
  <a href="docs/DEVELOPMENT.md">Develop</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.jpg" />
    <img src="assets/screenshot-light.jpg" alt="NoExplorer: this computer with tabs on the left, a Nextcloud folder on the right, a transfer in progress" width="900" />
  </picture>
</p>

## Why

Moving files between your computer and a bucket, a Nextcloud or an SFTP server shouldn't need one
app to browse your disk, another for each kind of storage and a third to keep folders in sync.
NoExplorer is all three in one small window: this computer on the left, your storage on the right,
drag between them, and open files from either side without another app.

## Performance

Measured on an Apple Silicon Mac; remote numbers against a home server (self-hosted S3, WebDAV,
Nextcloud) over Wi-Fi.

| What | NoExplorer | Compared with |
|---|---|---|
| Size of a folder with 224,000 files (warm cache) | **0.55 s** | ncdu -t 8: 0.73 s · du -sk: 3.6 s · ncdu: 6.4 s |
| Photo thumbnail showing in the grid, median / p90 | **3 ms / 0.55 s** | NoExplorer 0.5.7: 48 s / 124 s |
| Opening a remote folder you've been to (median) | **5 ms** | asking the server: S3 41 ms · WebDAV 77 ms · Nextcloud 128 ms |
| Listing a Nextcloud folder | **13 ms** | plain WebDAV login on every request: 115 ms |
| Peak memory while making thumbnails | **under 0.6 GB** | NoExplorer 0.5.7: 1.46 GB |

## Features

### A file explorer for this computer

- **Tabs**: right-click a folder → *Open in new tab* (or *Open in new window*); ⌃Tab, ⌘1…⌘9, ⌘W,
  ⌘⇧T. Each tab keeps its folder, selection and scroll.
- **Folder sizes as you browse**, faster than ncdu: every folder's size is scanned in the background
  and kept up to date as files change, with a storage bar for the disk. Online-only cloud folders
  (iCloud, OneDrive, Google Drive…) get a ☁ and are never scanned.
- **One viewer for every file** (Space or a double-click): pictures (TIFF, AVIF, WebP, camera RAW previews, and
  HEIC with your system's decoder), video, audio, text and code in color, Markdown, EPUB books, PDFs with find and an
  outline, **Word, Excel and PowerPoint** files (.doc / .xls / .ppt too, with filters, find and slide shows),
  and what's inside an archive. Print them, or keep one in a window of its own. Any kind or file
  type can go to another app instead.
- **Edit** pictures (crop, turn, straighten, resize, color), text or Markdown files (source and page side
  by side), Excel, Word and PowerPoint files (cells and formulas; text, slides and pictures), and .csv / .tsv as a table.
  The old file is always kept.
  On macOS, save a smaller copy of a video.
- **Search** every folder below the current one (↵ in the filter box): words, `*`/`?` wildcards and
  `ext:pdf`, ~5× faster than `find`.
- **Rename, move, duplicate** (F2, drag onto a folder) with ⌘Z undo; **zip and unzip** (.zip,
  .tar.gz / .xz / .bz2 / .zst, .7z, .rar); **grid view** with thumbnails in four tile sizes and a **gallery view**; **favorites**; a **folder tree** when a side is
  expanded; **Share…** (macOS share sheet).
- **Safe by design**: the app never overwrites local files. Downloads that would collide become
  `name (1).ext`, partial downloads never look complete, and removing local files means **Move to
  Trash**, unless you choose **Delete Immediately** (⌥⌘⌫ / Shift+Delete) and confirm it.

### A remote explorer for your storage

- **S3, Google Cloud Storage, Azure Blob, OneDrive, Nextcloud, WebDAV and SFTP**: AWS, R2, B2,
  Wasabi, Oracle, your own server (VersityGW, SeaweedFS, MinIO…) plus OneDrive (sign in with
  Microsoft), Nextcloud/ownCloud (sign in through the browser), any WebDAV server or NAS, and any SSH server.
- **Drag either way**: left to right uploads, right to left downloads; drops from Finder / Explorer
  and drags out to other apps (macOS, Linux) work too. 6 files in parallel, multipart uploads with 4 parts
  in flight, pause, resume after a restart, retry, speed limit.
- **Split the remote side** into up to 3 accounts, each with its own tab and color, and drag between
  them to copy from one cloud to another.
- **Self-hosted friendly**: path-style requests on by default; the connection test works even when
  the key can't list buckets. New buckets from the folder tree.
- **Compare folders** by checksum after a backup, **Σ folder sizes** on remotes, **share links**
  that expire (1 hour to 7 days, 30 on some providers), a **speed test**.

### Sync between them (beta)

- **Sync folders**: keep a folder here and a folder on a server the same, both ways or one way, on
  changes, every few minutes or at set times. The newest edit wins, and whatever is replaced or
  deleted is kept in Versions for 30 days. Choose what lives only on the server (☁ rows) or only
  here. One-way pairs can keep deleted files on the server, like a backup. Turn it on in
  **Settings → Experimental** ([docs](https://noexplorer.vnappmob.com/docs/sync/)).

### And

- **More windows** (⌘N), each with its own folders; drag files between them.
- **Runs in the background**: close the window and NoExplorer stays in the menu bar / tray, showing
  transfer progress and your sync pairs there. **Auto-updates** with one click.
- Theme, text size, account colors, keyboard for everything (⌘K palette). About a 42 MB download on
  macOS.

### Experimental

Newer features ship in **Settings → Experimental**, off until you turn them on
([docs](https://noexplorer.vnappmob.com/docs/experimental/)): Sync folders (above), **iPhone and
iPad** by cable (the media area, apps' shared files, and every app's files from a backup),
**bucket access policies** (private or public read, or your own policy JSON), and **self-signed
HTTPS** (trust a NAS's own certificate after comparing its fingerprint).

## Install

Download the installer for your OS from the
[latest release](https://github.com/vnappmob/noexplorer/releases/latest) or the
[website](https://noexplorer.vnappmob.com).

| OS | File |
|---|---|
| macOS (Apple Silicon and Intel) | `NoExplorer_x.y.z_universal.dmg`, signed and notarized |
| Windows 10/11 | `NoExplorer_x.y.z_x64-setup.exe` or `.msi` |
| Ubuntu, Debian, Mint | `NoExplorer_x.y.z_amd64.deb` |
| Fedora, openSUSE | `NoExplorer-x.y.z-1.x86_64.rpm` |
| Other Linux | `.AppImage` (can't play video or sound; [Linux guide](https://noexplorer.vnappmob.com/docs/linux/)) |

> Windows builds aren't code-signed (a certificate costs money every year; see
> [code signing](https://noexplorer.vnappmob.com/docs/code-signing)). If SmartScreen appears,
> click **More info → Run anyway**. Updates are always signed with NoExplorer's own update key.

## Connect

The first time you launch the app it opens **Settings → Accounts**. Add as many accounts as
you like, then switch between them with the ▾ on the remote tab (or the tray / menu-bar menu).

**OneDrive:** pick *OneDrive* and click **Sign in with Microsoft…**. That's all: personal, work
and school accounts, no app or key to set up.

**Nextcloud / ownCloud:** pick *Nextcloud*, enter your server address and click **Sign in with
Nextcloud…**. Approve in the browser and you're done (NoExplorer gets its own app password, kept
in your system keychain). **WebDAV / NAS:** pick *WebDAV* and enter the folder URL, user name and
password.

**S3 and compatible services:**

| Field | Example |
|---|---|
| Provider | Pick yours (AWS, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, or self-hosted). The form then shows what to enter |
| Endpoint | `https://s3.example.com` or `http://192.168.1.10:7070`. **Leave it empty for Amazon S3**: each bucket's region is detected automatically |
| Access key / Secret key | Your S3 credentials |
| Region | `us-east-1` (fine for most self-hosted servers) |
| Path-style requests | ✓ Leave it on for self-hosted servers |

Click **Test**, then **Save & use**. Secret keys and passwords are stored only on your computer,
in the system credential store (Keychain, Credential Manager or Secret Service).

More in the [docs](https://noexplorer.vnappmob.com/docs/): accounts, transfers, Compare,
shortcuts, FAQ and [privacy](https://noexplorer.vnappmob.com/docs/privacy).

## Keyboard

| Key | Action |
|---|---|
| `Tab` / `←` `→` | Switch pane (Tab also cycles through split remote views) |
| `↑` `↓` (+`Shift`) | Move or extend the selection |
| `Home` `End` `PgUp` `PgDn` · `⌥↑` `⌥↓` (+`Shift`) | First · last · a page up or down · first · last |
| Type a name | Jump to the first file starting with it (accents and case ignored) |
| Drag from empty space (+`⌘/Ctrl` toggles, `Shift` adds) | Select the files a box touches (dragging a name or icon moves files) |
| `Enter` | Open a folder, or a file: in NoExplorer when it can show it, else in the default app (on a remote, the preview). Settings → Opening files |
| `⌘/Ctrl + O` | Open the file in its default app, or the one you chose for its type |
| `Space` | Preview the file, and back to the list (`Esc` too). Inside it: `←` `→` previous / next file, `⌥←` `⌥→` from any kind, `F` hides or shows both bars, `+` `-` zoom, `0` 100 %, `Z` fit; pinch and double-click zoom too |
| `⌘P` · `⌘I` · `F6` | Print what's open, or the selected pictures · Info column · next bar |
| `K` `J` `L` `M` (video, audio) | Play or pause · 10 s back · 10 s forward · mute |
| An Office document | `⌘F` find, `⌃G` go to, `⌥←` `⌥→` sheets (Windows, Linux: `Ctrl+PgUp` `Ctrl+PgDn`), `⌘Enter` slide show, `Space` + drag or the middle mouse button to pan, `⇧⌘L` filter a sheet, `⌥↓` the filter of a header cell |
| `Alt` or `F10` (Windows, Linux) | The menus while a file is open |
| `E` (Office files: `F2`) | Edit what's open (a picture: `⌘L` `⌘R` turn it; Markdown: `⌘B` `⌘I`; `⌘S` saves, `⇧⌘S` saves a copy, `⌘Z` undoes) |
| `F5` or `⌘/Ctrl + Enter` | Copy the selection to the other pane (upload or download) |
| `⌘↑` (macOS) · `Backspace` (Windows, Linux) | Up one folder |
| `delete` / `⌘⌫` (macOS) · `Delete` (Windows, Linux) | Delete on the remote (asks first) · on this computer: Move to Trash (asks first) |
| `⌥⌘⌫` (macOS) · `Shift+Delete` (Windows, Linux) | Delete immediately, without the Trash (asks first; hold ⌥ / Shift in the right-click menu) |
| `⌘K` | Command palette: commands, accounts, buckets, places, files |
| `⌘⇧.` (Ctrl+H) | Show or hide hidden files on this computer (dimmed when shown) |
| `⌘L` | Type a path |
| `⌥⌘C` | Copy the current folder's path |
| `⌃⌘←` · `⌃⌘→` · `⌃⌘↓` (Windows, Linux: `Ctrl+Alt` + arrow) | This computer alone · the remote alone · both side by side (or double-click a tab) |
| `⌘\` · `⌘W` | Split the remote side (another account below) · close this computer's tab, or the focused remote view |
| `⌃Tab` · `⌃⇧Tab` · `⌘1`…`⌘9` · `⌘⇧T` | This computer's tabs: next · previous · that tab · reopen the last closed one |
| `⌘[` | Up a level, back to the folder as you left it |
| `⌘]` | Back down into the folder you came up out of |
| `⌥⌘1` · `⌥⌘2` · `⌥⌘3` | List · Grid · Gallery view (right-click the switch for the tile size) |
| `⌥←` · `⌥→` · `⌥↑` · `⌥↓` | In the gallery: the folder beside, up a level, the first subfolder |
| `I` | In the gallery: show or hide the details |
| `⌘+` · `⌘−` | Bigger · smaller grid tiles (or pinch on a trackpad) |
| `⌘N` | New window |
| `⌘R` · `⌘F` · `⌘,` | Refresh · Filter (↵ searches all subfolders) · Settings |
| `F2` (or click the selected name) | Rename in the list (`Tab` goes on to the next file) |
| `⌘C` · `⌘X` · `⌘V` · `⌥⌘V` | Copy · cut · paste · move here (also with Finder / File Explorer on this computer's files) |
| `⌘D` · `⌘I` (Windows, Linux: also `Alt+Enter`) · `⌥⌘A` | Duplicate · Get info · select none |
| `⇧Enter` | The file in a window of its own |
| `F2` · `⌘S` · `⇧⌘S` | While editing an Office file: change the cell · save · save a copy |
| `⌘Enter` · `⌘B` `⌘I` `⌘U` · `⌘D` | While editing a document or a deck: keep the text · bold, italic, underline · duplicate the slide |
| `⌥Enter` · `⌘Enter` · `⌘D` · `⌘R` · `⇧⌘V` | While editing a sheet: new line in the cell · fill the selection · fill down · fill right · paste values |
| `⌘Z` · `⇧⌘Z` (Windows, Linux: also `Ctrl+Y`) | Undo · redo the last 10 renames, moves, duplicates and Trash moves |
| `↑` `↓` · `Enter` · `Esc` (in a menu) | Move through the right-click and account menus · choose · close (`⌘↵` on an account: open it in a new window) |
| `↑` `↓` · `→` `←` · `Enter` (in a folder tree) | Move · unfold or go in, fold or go to the parent · open the folder (type a name to jump to it; `⇧F10` opens its menu) |

## Limitations

- Dragging files out of the app (to a browser, Finder, Mail) works on macOS and Linux so far; remote
  files and folders up to 200 MB per drag. On Windows, drop them in the left pane instead.
- Self-signed HTTPS certificates need the experimental option above (one pinned certificate per
  account); TLS checks are never switched off.
- Copying between two different accounts goes through your computer, one file at a time
  (a copy within one S3 account runs on the server).
- HEIC pictures on Windows and Linux need the system's decoder (HEVC is patented, so NoExplorer doesn't
  bring one). RAR archives can be read, not made.
- Office files: fonts come from your system, so a page can look different from Office.

See the [roadmap](docs/ROADMAP.md) for what's next.

## Contributing

Pull requests are welcome. Start with [AGENTS.md](AGENTS.md), a one-minute tour of the
codebase, then [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm install
./scripts/dev-s3.sh up && ./scripts/dev-s3.sh seed   # local S3 (SeaweedFS, no Docker)
npm run tauri dev
```

## License

[MIT](LICENSE) © 2026 Kris Luu (VNAppMob). The libraries inside the app and their licenses are in
[THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

Finder, macOS, iPhone and iPad are trademarks of Apple Inc.; Windows, File Explorer, OneDrive and
Azure are trademarks of Microsoft; other names belong to their owners. NoExplorer is an independent
project, not affiliated with or endorsed by any of them. More on the
[trademarks page](https://noexplorer.vnappmob.com/docs/trademarks/).
