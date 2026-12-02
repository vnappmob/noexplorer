# Development

## Prerequisites

- **Node 20+** and npm
- **Rust stable** (`rustup`)
- Tauri system dependencies for your OS: <https://tauri.app/start/prerequisites/>
  - macOS: Xcode Command Line Tools
  - Windows: MSVC Build Tools and WebView2 (preinstalled on Windows 11)
  - Linux: `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`
- **Docker**, for the local S3 server used in manual and automated tests

## First run

```bash
npm install
./scripts/dev-s3.sh up      # S3 on http://localhost:8333
./scripts/dev-s3.sh seed    # bucket "demo" with sample files
npm run tauri dev
```

On first launch Settings → Accounts opens. Enter:

| Field | Value |
|---|---|
| Endpoint | `http://localhost:8333` |
| Access key / Secret key | `devkey` / `devsecret123` |
| Path-style | ✓ |

Vite serves the UI on port **14321**. The usual 1420 was moved because it often clashes with
other Tauri projects. Frontend edits hot-reload. A change to any Rust file rebuilds and
restarts the app.

**Keychain prompts after rebuilds (macOS).** A debug build is ad-hoc signed with a new code
hash every time, and Keychain remembers apps by signature, so each rebuild used to ask again for
every account's secret. `tauri dev` now builds through `scripts/dev-cargo.sh`
(`src-tauri/tauri.macos.conf.json` → `build.runner`), which signs `target/debug/noexplorer` with a
fixed identity and the identifier `com.vnappmob.noexplorer.dev` after each build. The first launch
asks once per account: click **Always Allow** (not Allow). After that, rebuilds don't ask. The
identity is the first valid "Apple Development" certificate in your keychain, or
`NOEXPLORER_DEV_SIGN=<name or SHA-1>`; `NOEXPLORER_DEV_SIGN=-` turns signing off. Without a
certificate nothing changes. Release builds (`--release`) pass straight through to cargo.

To reset the app to first-run state, delete the config file (paths in
[ARCHITECTURE.md → Persistence](ARCHITECTURE.md#persistence)) and clear localStorage (in
devtools: `localStorage.clear()`).

Website: an Astro + Starlight project in `site/` (its own `package.json`). `npm run site:build`
builds `site/dist`; `npm run site` builds it and serves it exactly as Cloudflare will (headers,
404 page) with `wrangler dev` on http://localhost:8787 (`.claude/launch.json` uses port 8765). For
live editing: `npm run dev --prefix site`.

## Checks (the same as CI)

```bash
npm run check                                          # tsc + prettier --check
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
NOEXPLORER_TEST_ENDPOINT=http://localhost:8333 NOEXPLORER_TEST_KEY=devkey NOEXPLORER_TEST_SECRET=devsecret123 cargo test
```

Nextcloud/WebDAV: `./scripts/dev-nextcloud.sh up && ./scripts/dev-nextcloud.sh seed`, then
`NOEXPLORER_TEST_NEXTCLOUD=http://localhost:8080 NOEXPLORER_TEST_DAV_USER=dev NOEXPLORER_TEST_DAV_PASS='NoExplorer-dev-2026!' cargo test nextcloud_roundtrip`
(lists, 40 MB chunked upload, download, ranges, shares, mkdir, delete). In the app, add a
*Nextcloud* account with `http://localhost:8080` and the same user, or use **Sign in with
Nextcloud…** and log in as `dev` in the browser.

Without the `NOEXPLORER_TEST_*` variables, `s3_roundtrip` and `nextcloud_roundtrip` are
skipped and the other tests still run. On a fresh clone, run `npm run build` once before bare `cargo` commands:
`generate_context!()` embeds `../dist`.

### What the tests cover

| Test | Covers |
|---|---|
| `util::tests::*` | Path traversal guard, never-overwrite naming, labels, error truncation on UTF-8 boundaries |
| `config::tests::*` | Endpoint normalization; path-style defaulting to on for partial or old configs |
| `local::tests::*` | Local listing (hidden files, crumbs), mkdir name validation |
| `transfer::tests::collect_uploads_*` | Folder walk keeps structure and skips junk files |
| `transfer::tests::s3_roundtrip` | Real server: create bucket → multipart upload of 40 MB → list → download and byte-compare → path-style presign → delete |
| `transfer::tests::relay_copy_between_accounts` | Copy between two accounts through a temp file: bytes match, Content-Type kept (`application/pdf`), temp cleaned |
| `compare::tests::*` | Pairing, junk, and Compare against a real S3 bucket (checksums) |
| `proxy::tests::*`, `thumbs::tests::*` | `nxr://` URLs and Range reads of local files; thumbnail LRU, EXIF orientation, disk trim |
| `trash::tests::*`, `scan::tests::*`, `sizes::tests::*` | Move to Trash guard and round-trip; folder-size scanner and live index |
| `azure::tests::azurite_roundtrip`, `sftp::tests::sftp_roundtrip` | Azure Blob against Azurite (incl. `no-store` SAS links, new containers); SFTP against `atmoz/sftp` |
| `sftp::tests::sftp_logins`, `askpass::tests::*` | SFTP password and key-passphrase logins via askpass, wrong/missing secret messages; the token protocol |
| `transfer::tests::s3_create_bucket`, `util::tests::bucket_names` | New bucket on dev S3, name rules |
| `jobs::tests::*`, `resume::tests::*` | Job events never deadlock; retries, throttling |
| `transfer::tests::s3_resume`, `s3_pause_limit_journal` | Resumable transfers: multipart continued from the server's parts, `.part` download continued, pause, speed limit, journal |
| `fileops::tests::*`, round-trips | Rename / move / duplicate never overwrite (local), and remote move/copy on S3 and Nextcloud |
| `tls::tests::pinning_against_untrusted_proxy` | Self-signed HTTPS: refused by default, works pinned (S3 incl. multipart, WebDAV), refused with a wrong pin |
| `webdav::tests::nextcloud_roundtrip` | Nextcloud against dev Nextcloud |

The frontend has no automated tests yet (roadmap). Use the manual checklist below for UI changes.

### Self-signed HTTPS test

`tls::tests::pinning_against_untrusted_proxy` needs an HTTPS proxy with a certificate nobody
trusts, in front of dev S3 and dev Nextcloud. Caddy's internal CA does that:

```bash
cat > /tmp/Caddyfile <<'EOF2'
{
  auto_https disable_redirects
  skip_install_trust
}
https://localhost:8443 {
  tls internal
  reverse_proxy host.docker.internal:8333
}
https://localhost:8444 {
  tls internal
  reverse_proxy host.docker.internal:8080 {
    header_up Host localhost:8080
  }
}
EOF2
docker run -d --name nx-caddy -p 8443:8443 -p 8444:8444 -v /tmp/Caddyfile:/etc/caddy/Caddyfile caddy:2
```

Then add `NOEXPLORER_TEST_TLS_S3=https://localhost:8443 NOEXPLORER_TEST_TLS_DAV=https://localhost:8444`
to the S3 + Nextcloud test variables.

### Azure and SFTP tests

```bash
docker run -d --name nx-azurite -p 10000:10000 mcr.microsoft.com/azure-storage/azurite \
  azurite-blob --blobHost 0.0.0.0 --skipApiVersionCheck --loose
ssh-keygen -q -t ed25519 -N "" -f /tmp/nx-sftp-key
ssh-keygen -q -t ed25519 -N "phrase 123" -f /tmp/nx-sftp-locked
docker run -d --name nx-sftp -p 2222:22 -v /tmp/nx-sftp-key.pub:/home/demo/.ssh/keys/a.pub:ro \
  -v /tmp/nx-sftp-locked.pub:/home/demo/.ssh/keys/b.pub:ro atmoz/sftp demo::1001::upload pw:pwsecret:1002::upload
```

Then add `NOEXPLORER_TEST_AZURITE=http://127.0.0.1:10000/devstoreaccount1`,
`NOEXPLORER_TEST_SFTP=sftp://demo@127.0.0.1:2222/upload` and `NOEXPLORER_TEST_SFTP_KEY=/tmp/nx-sftp-key`;
for `sftp_logins` (password and key passphrase through askpass) also `NOEXPLORER_TEST_SFTP_HOST=127.0.0.1:2222`,
`NOEXPLORER_TEST_SFTP_PASS=pwsecret`, `NOEXPLORER_TEST_SFTP_KEY_LOCKED=/tmp/nx-sftp-locked` and
`NOEXPLORER_TEST_SFTP_PHRASE='phrase 123'`.

## Manual test checklist (before a release, or after UI changes)

Run against `dev-s3.sh` **and**, before a release, against a real MinIO.

- [ ] First launch: Settings → Accounts opens; **Test** shows the bucket list; **Save & use** loads the bucket
- [ ] Add a second account; switch with the picker (each account remembers its bucket/folder); remove one
- [ ] An old single-connection `config.json` still loads (migrated to one account)
- [ ] Σ Size on the current folder (path bar) and on selected folders (Size column), both panes
- [ ] Appearance: System/Light/Dark and all text sizes; the splitter drags and double-click resets it
- [ ] Wrong secret: Test shows a readable error and Save is blocked
- [ ] Secrets: after a launch `config.json` has `"secret_key": ""` and `"keychain": true`, the account still connects, and `security find-generic-password -s com.vnappmob.noexplorer.dev` lists it (macOS). Editing an account with the secret field left empty keeps the key
- [ ] Folder sizes: open a big folder; sizes and bars fill in while the Σ icon spins, the path bar shows the total. Create/delete a file in Finder: the size and the list update within ~1 s. Home shows "—" for Documents/Desktop/Downloads/Library until you open them (no macOS prompt); Σ scans them
- [ ] ⌘⌫ on a local file/folder: it lands in the Trash (Finder "Put Back" works) and the next row is selected
- [ ] Tray: lists the accounts (✓ on the active one); choosing another opens the window on it; with no account it offers "Add S3 Account…"
- [ ] Nextcloud: **Sign in with Nextcloud…** opens the browser; after approving, the account appears and lists files. Space previews an image, a PDF and a video (seeking works). Upload a folder and a > 16 MB file, download them back, Copy link gives a `/s/…` share, delete
- [ ] Compare: upload a folder, delete a remote file, edit a local file keeping its size, add `.DS_Store`; ⌘K → Compare shows each case, Verify marks the edit as "different content", junk is explained, Upload/Download fix it and a re-run says everything matches
- [ ] WebDAV (any server): list, preview, upload into a new sub-folder, download, delete
- [ ] A folder with thousands of files (`for i in $(seq 3000); do : > f$i; done`): splitter drag, scrolling to the end and arrow-key selection stay smooth
- [ ] Left pane: Places menu, breadcrumbs, ↑, filter, sorting, show hidden files
- [ ] Drag a file and a folder left → right; drop on a folder row and on a breadcrumb
- [ ] Drag right → left (file and folder). A name collision gives `name (1).ext`
- [ ] Drag files from Finder/Explorer (e.g. Downloads) onto the right pane: the left pane opens Downloads with them selected, the beam starts there, the upload runs
- [ ] (macOS) Drag local rows past the window edge onto a browser's upload box and onto Finder: the file arrives; dropping back on the app does nothing. Remote files: "Preparing…", then the drag starts; releasing before that drops nothing
- [ ] Drag files from Finder/Explorer onto the left pane: they move into its folder (or the folder row under the pointer); a taken name is skipped with a message; ⌘Z moves them back; dropping into the folder they're already in says so
- [ ] Multi-select (⌘/Ctrl-click, Shift-click, ⌘A) and drag the selection
- [ ] A big file (> 1 GB): progress, speed, **Cancel** (no leftover `.part`, multipart aborted)
- [ ] Space preview: image, video, PDF, text (local and remote); ←/→ steps; Esc closes
- [ ] ↗ Open (remote file opens in the default app); 🔗 link copied and opens in a browser
- [ ] Delete a file and a folder on S3 (a confirmation dialog appears)
- [ ] New folder, local and remote
- [ ] Keyboard: Tab / ← → switch panes, Enter, Backspace, F5, ⌘↵
- [ ] Dark mode looks right

## Debugging

- **Devtools** are only available in dev builds: **⌥⌘I** on macOS, **Ctrl+Shift+I** on Windows and Linux. Right-click is taken by the app menu.
- **Rust logs:** `eprintln!` shows up in the terminal running `npm run tauri dev`.
- **S3 errors:** every error goes through `util::err`, which prints the full cause chain.
  "service error" alone usually means a wrong endpoint, the wrong path-style setting, or a
  clock-skew/signature problem.
- **Watching S3 directly:** `curl --aws-sigv4 "aws:amz:us-east-1:s3" --user devkey:devsecret123 "http://localhost:8333/demo?list-type=2"`

## Code style

- TypeScript: Prettier (120 cols), strict `tsc` with no unused variables. Add `src/<module>.ts`
  with a header comment that says what it owns, and keep the import direction described in
  [ARCHITECTURE.md](ARCHITECTURE.md#frontend-modules-src).
- Rust: `rustfmt.toml` (120 cols), clippy clean with `-D warnings`. Commands return
  `Result<_, String>` and map SDK errors with `util::err`.
- Write user-facing strings in English, sentence case, and keep them short.
