<p align="center">
  <img src="assets/icon.png" width="112" alt="NoExplorer icon" />
</p>

<h1 align="center">NoExplorer</h1>

<p align="center">
  <b>No explorer needed: just drag it to your bucket.</b><br/>
  A tiny two-pane file manager: your computer on the left, your cloud on the right.<br/>
  S3 (AWS, MinIO, R2, B2, Wasabi, Oracle Cloud…) · Google Cloud · Azure · Nextcloud · WebDAV · SFTP &nbsp;—&nbsp; macOS · Windows · Linux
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
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png" />
    <img src="assets/screenshot-light.png" alt="NoExplorer: this computer on the left, a MinIO bucket on the right, a folder uploading" width="900" />
  </picture>
</p>

## Why

Backing up to a self-hosted MinIO shouldn't take a heavyweight client and a trip into
"advanced settings" to enable path-style requests. With NoExplorer you open the app, drag,
and you're done.

## Features

- **Two panes**: your computer on the left, the bucket on the right. Drag either way to
  upload or download. Drop onto a folder or a breadcrumb to target it.
- **Drop from Finder / Explorer** onto the bucket pane to upload (the left pane opens their folder),
  or onto the left pane to move them there. Folders keep their structure.
- **Drag out to other apps** (macOS): drop files from either pane into a browser, Finder or Mail;
  remote files are fetched first.
- **Fast**: 6 files in parallel; large files use multipart upload with 4 parts in flight.
- **Quick look** with Space: images, video, audio, PDF and text, local or remote.
- **Folder sizes as you browse**, faster than ncdu: every folder on this computer gets its size
  scanned in the background and kept up to date as files change, plus a storage bar showing this
  folder against the whole disk. Sizes are remembered, so they show at once next time. Online-only
  cloud folders (iCloud, OneDrive, Google Drive…) get a ☁ and are never scanned, so nothing is
  downloaded behind your back.
- **Safe by design**: the app never permanently deletes or overwrites local files. Downloads that
  would collide become `name (1).ext`, partial downloads never look complete, and removing local
  files means **Move to Trash** (recoverable).
- **Self-hosted friendly**: path-style requests are on by default, and the connection test
  works even when the key can't list buckets.
- **S3, Google Cloud Storage, Azure Blob, OneDrive, Nextcloud, WebDAV and SFTP**: AWS, R2, B2,
  Wasabi, Oracle, MinIO… plus OneDrive (sign in with Microsoft), Nextcloud/ownCloud (sign in through
  the browser), any WebDAV server or NAS, and any SSH server (keys, agent, password or key
  passphrase). Previews and transfers work the same way everywhere.
- **Compare folders**: after a backup, see exactly what's missing or different on each side.
  Contents are checked by checksum without downloading, system junk (`.DS_Store`…) is explained,
  and one click uploads or downloads the difference.
- **Multiple accounts**: switch between servers from the remote pane header, or straight from
  the menu bar / tray. **Split the remote side** to show up to 3 accounts at once, and drag
  between them to copy from one cloud to another.
- **Runs in the background**: close the window and NoExplorer stays in the menu bar / tray,
  showing transfer progress there.
- **Auto-updates**: new versions install in place with one click.
- **Pause, resume and retry**: running transfers can be paused, failed files retry on their own,
  and transfers cut short by quitting or a crash continue on the next launch. Optional speed limit.
- **Rename, move and duplicate** on both sides (F2, right-click, drag onto a folder), with ⌘Z
  undo. Nothing is ever overwritten.
- **Grid view** with image and video thumbnails, cached (48 MB at most on disk).
- **Favorites**: star a folder, local or remote, and reach it from the places menu or ⌘K.
- **Up a level, as you left it** (←, ⌘[, ⌘↑) and a **folder tree** (↑) to jump to any folder you've opened.
- **New buckets** (and Azure containers) from the bucket menu, when your key is allowed to.
- **Search** every folder below the current one (↵ in the filter box): results stream in, words,
  `*`/`?` wildcards and `ext:pdf`, on this computer (parallel, ~5× faster than `find`) or a remote.
- **Σ Size** for any folder, local or remote, beside the item count in the column header. A path bar always shows where you are; long paths fold into **…**.
- Share a link that expires (1 hour to 7 days, 30 on some providers), create folders, delete remote files (in the background, with
  progress), follow and cancel every transfer. Theme and text size settings, resizable panes.
  About a 15 MB download on macOS.

### Experimental

Newer features ship in **Settings → Experimental**, off until you turn them on
([docs](https://noexplorer.vnappmob.com/docs/experimental/)):

- **Sync folders**: keep a folder here and a folder on a server the same, both ways or one way,
  on changes, every few minutes or at set times. The newest edit wins, and whatever is replaced or
  deleted is kept in Versions for 30 days. Choose what lives only on the server (☁ rows) or only
  here. One-way pairs can keep deleted files on the server, like a backup.
- **Zip and unzip**: compress to .zip or .tar.gz, extract .zip, .tar, .tar.gz and .7z, locally or
  on a remote. Nothing is overwritten.
- **iPhone and iPad** by cable: the media area and apps' shared files, plus every app's files
  (read-only) from a backup NoExplorer makes.
- **Speed test** between this computer and a remote, or two remotes, with a history to compare.
- **Bucket access policies**: private or public read for a bucket or some folders, or your own
  policy JSON, plus *Copy public link*.
- **Remote folder sizes** counted in the background on S3 and Azure.
- **Self-signed HTTPS**: trust a NAS's own certificate after comparing its fingerprint.

## Install

Download the installer for your OS from the
[latest release](https://github.com/vnappmob/noexplorer/releases/latest) or the
[website](https://noexplorer.vnappmob.com).

| OS | File |
|---|---|
| macOS (Apple Silicon and Intel) | `NoExplorer_x.y.z_universal.dmg`, signed and notarized |
| Windows 10/11 | `NoExplorer_x.y.z_x64-setup.exe` or `.msi` |
| Linux | `.AppImage`, `.deb` or `.rpm` |

> Windows builds aren't code-signed (a certificate costs money every year; see
> [code signing](https://noexplorer.vnappmob.com/docs/code-signing)). If SmartScreen appears,
> click **More info → Run anyway**. Updates are always signed with NoExplorer's own update key.

## Connect

The first time you launch the app it opens **Settings → Accounts**. Add as many accounts as
you like, then switch between them from the picker in the remote pane header.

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
| Endpoint | `https://minio.example.com` or `http://192.168.1.10:9000`. **Leave it empty for Amazon S3**: each bucket's region is detected automatically |
| Access key / Secret key | Your MinIO / S3 credentials |
| Region | `us-east-1` (fine for MinIO) |
| Path-style requests | ✓ Leave it on for MinIO and other self-hosted servers |

Click **Test**, then **Save & use**. Secret keys and passwords are stored only on your computer,
in the system credential store (Keychain, Credential Manager or Secret Service).

More in the [docs](https://noexplorer.vnappmob.com/docs/): accounts, transfers, Compare,
shortcuts, FAQ and [privacy](https://noexplorer.vnappmob.com/docs/privacy).

## Keyboard

| Key | Action |
|---|---|
| `Tab` / `←` `→` | Switch pane (Tab also cycles through split remote views) |
| `↑` `↓` (+`Shift`) | Move or extend the selection |
| Drag from empty space (+`⌘/Ctrl` toggles, `Shift` adds) | Select the files a box touches (dragging a name or icon moves files) |
| `Enter` | Open a folder. Pictures, videos, PDFs: preview (Settings → General → Opening files). Other files: preview on a remote, the default app here |
| `⌘/Ctrl + O` | Open the file in its default app |
| `Space` | Quick look (inside it, `←` `→` go to the previous or next file, `F` (or `H`) hides or shows the toolbar, `Z` actual size) |
| `F5` or `⌘/Ctrl + Enter` | Copy the selection to the other pane (upload or download) |
| `⌘↑` (macOS) · `Backspace` (Windows, Linux) | Up one folder |
| `delete` / `⌘⌫` (macOS) · `Delete` (Windows, Linux) | Delete on the remote (asks first) · on this computer: Move to Trash |
| `⌘K` | Command palette: commands, accounts, buckets, places, files |
| `⌘L` | Type a path |
| `⌥⌘C` | Copy the current folder's path |
| `⌃⌘←` · `⌃⌘→` · `⌃⌘↓` | This computer alone · the remote alone · both side by side (or double-click a tab) |
| `⌘\` · `⌘W` | Split the remote side (another account below) · close this computer's tab, or the focused remote view |
| `⌃Tab` · `⌃⇧Tab` · `⌘1`…`⌘9` · `⌘⇧T` | This computer's tabs: next · previous · that tab · reopen the last closed one |
| `⌘[` | Up a level, back to the folder as you left it |
| `⌘N` | New window |
| `⌘R` · `⌘F` · `⌘,` | Refresh · Filter (↵ searches all subfolders) · Settings |
| `F2` · `⌘Z` | Rename · undo the last rename / move / duplicate |
| `↑` `↓` · `Enter` · `Esc` (in a menu) | Move through the right-click and account menus · choose · close |

## Limitations

- Dragging files out of the app (to a browser, Finder, Mail) works on macOS only so far; remote
  files and folders up to 200 MB per drag. On Windows/Linux, drop them in the left pane instead.
- Self-signed HTTPS certificates need the experimental option above (one pinned certificate per
  account); TLS checks are never switched off.
- Copying between two different accounts goes through your computer, one file at a time
  (a copy within one S3 account runs on the server).
- Local files are only ever moved to the Trash, never deleted permanently, on purpose.

See the [roadmap](docs/ROADMAP.md) for what's next.

## Contributing

Pull requests are welcome. Start with [AGENTS.md](AGENTS.md), a one-minute tour of the
codebase, then [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm install
./scripts/dev-s3.sh up && ./scripts/dev-s3.sh seed   # local S3 in Docker
npm run tauri dev
```

## License

[MIT](LICENSE) © 2026 Kris Luu (VNAppMob)
