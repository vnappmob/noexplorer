---
title: Experimental features
description: Features you can try in Settings → Experimental. They're off until you turn them on.
sidebar:
  order: 5
---

New features arrive in **Settings → Experimental** first. They're off until you turn them on, and may still change.

## More windows

Open another window with <kbd>⌘ N</kbd> (<kbd>Ctrl N</kbd> on Windows and Linux), <kbd>⌘ K</kbd> → **New window**, the tray / menu-bar menu → **New Window**, or right-click a folder → **Open in new window** (that folder fills the new window's pane; right-click empty space to open the folder you're in). A new window starts on the same folders as the one it came from, and from then on keeps its own: this computer's folder, the remote views and the split.

**Drag between windows** as between panes: drop on a remote view to upload or copy there, on the left pane to download; between two folders on this computer the files move. The window under the pointer shows where they'll land. Dragging past every NoExplorer window still drops into other apps (Finder, a browser…); the hand-over starts once the pointer is outside the window.

**Closing.** Other windows close for real; the first window hides to the menu bar / tray as before, also while other windows are open. Windows still open when you quit come back at the next start. With more than one, the tray menu lists them by what they show: pick one to bring it to the front.

## Sync folders

Keep a folder on this computer and a folder on a server the same. Open **Sync folders** with the button at the top right, <kbd>⌘ K</kbd> → **Sync folders…**, or **Open…** next to it in Settings → Experimental, then **New sync pair…**; or right-click a folder in either pane (or a pane's empty space) → **New sync pair with this folder…**: that folder and the one the other pane shows start the pair. Right-click the button (or open the tray / menu-bar menu) to see every pair's state and sync one at once.

**Folders.** Click **This computer** and pick the folder from the list that opens (your places on top: Favorites, Home, Desktop, Documents, Downloads, disks, cloud folders; or type a path, or use the system's folder picker), or take the one the left pane shows. Then the account, bucket and folder on the server (or the one the right pane shows).

**When** it runs (any mix):

- **When files change here**: a few seconds after the last change.
- **When files change on the server** (Nextcloud): if your server runs the **Client Push** app (notify_push), changes others make arrive within a second or two; otherwise the server folder is checked every 30 seconds (every 2 minutes while NoExplorer is hidden in the menu bar). Each check is one tiny request; a sync runs only when something changed. Handy for shared folders that several people edit.
- **Every … minutes**: picks up changes on the server (on other servers the only way; on Nextcloud a safety net).
- **Daily at**: times like `08:00, 20:30`.
- When NoExplorer starts, and with **Sync now**.

**Rules.**

- **Direction**: both ways; only upload (the server copy follows this computer, which is never changed; turn on **Keep on the server** and files deleted or renamed here stay on the server, like a backup); or only download (the other way round).
- **Skip**: names or patterns, comma-separated: `*.tmp, node_modules, .git`. A pattern with `/` counts from the pair's top: `build/*`.

**How it decides.** You can work on files here or on the server, however you like; the folder always holds one copy of each file:

- Changed on one side: copied to the other.
- Changed on both sides: the copy edited last wins. Identical content (saved twice, copied by hand) isn't a conflict at all.
- Deleted on one side: deleted on the other too. Only when more than half of a side's files go at once (an unplugged disk looks like that) does the pair stop and ask.
- A file still being written waits for the next run; office lock files (`~$…`, `.~lock.…`) and the temporary files apps write while saving (`~WRL….tmp`, Excel's save files, macOS `.sb-…`, vim swap files, `.crdownload`) are never synced.
- **Autosave**: a file saved again within 5 minutes of its last upload goes up after a 30-second pause, and at least every 5 minutes while it keeps changing, not on every save.
- **Open files**: while Excel, Word or LibreOffice has a file open, a newer copy from the server waits until you close it, so the app can't save its old copy over it. Your own saves still go up.

**In the panes.** A pair's folder carries a small badge on its icon, on this computer and on the server: green ✓ in sync, blue ↻ syncing, amber ▲ waiting for you (deletions to confirm, differences found), red ✕ failed, gray ⏸ paused or not synced yet. The same colors and icons are used in the tray, the Sync folders window and the dot on the Sync button (amber: something waits for you, red: something failed). Hover it for the pair's name and state. In the path bar, the pair's folder is tinted with its state's color (in any folder below it too); right-click it for the pair's details. When the path is long and that folder is folded into **…**, the **…** takes the color.

**Where it stands.** Each pair shows its state: **100% in sync** (after a check with nothing found), files that couldn't sync, or differences found. **Details** opens four tabs. *Overview*: files in sync, kept only on one side, failed, waiting; the last check and the last run. *Problems*: each failed file with the server's error and how often it was tried (failed files are tried again by themselves after 1, 4 and 16 minutes), deletions waiting for you, and what the last check found. *Activity*: every run, and in each what happened to every file (uploaded, downloaded, which copy won, moved, deleted, failed). *Versions*: see below. The bar at the bottom has everything you can do with the pair: **Remove pair**, **Show folders**, **Edit**, **Verify** and **Sync now**.

**Verify** compares every file on both sides without changing anything. Where the server gives a checksum (Nextcloud usually does), the file here is read and checked against it; other files count when their size and time match the last sync. A file whose content differs although its size and time match can be fixed: **Fix** compares the two again, keeps the newer and puts the other into Versions.

**Versions.** Whatever a sync replaces or deletes is kept for 30 days: on this computer compressed in the pair's own vault (at most 2 GB per pair), on the server in the pair's hidden `.noexplorer-versions` folder (moved there on the server, nothing downloaded). Open **Versions** on the pair, or right-click a file → **Versions…**, and **Restore**: the copy there now becomes a version itself. Expired versions on this computer go to the Trash.

**Setting up a pair** takes three steps. *Folders*: the folder here (click its card: a folder list with your places on top; a folder inside an online-only cloud folder gets a warning, since syncing downloads its files) and the one on the server (click the Server card, choose the server, then its bucket and folder in the list that opens under it; listing it is also the connection test, and a folder that isn't there yet is made by the first sync). *Compare*: both folders are listed and compared before anything is copied: files the same, only here, only on the server, and different (which side is newer), in all and per folder; server errors show here instead of an empty server side. *Rules*: the direction, with what the first sync will do, and when it runs. The pair's name sits at the top of the form; leave it empty for one made from the folders.

**Choose what syncs.** On the Compare step, a folder tree (each row with its differences; **Only differences** hides the rest) sets each folder or file to **Sync**, **Only on the server** or **Only on this computer**; a folder's setting applies to everything inside it and nothing inside can choose otherwise (set `Projects` to only on the server and all of `Projects` follows; to change something inside, change the folder). The same three choices are in the left pane's right-click menu for anything inside a synced folder: **Keep only on the server**, **Keep only on this computer**, **Sync again**.

- **Only on the server**: once the sync knows the server copy matches, the copy here goes to the Trash (empty it to get the space back). It still shows in the left pane, greyed with ☁. Double-click opens a copy; **Sync again** brings it back for good.
- **Only on this computer**: never uploaded; a copy already on the server goes into Versions.

**Fast.** A change here syncs just that file: one check on the server, no full comparison. The full comparison runs on the timer, at the set times, at start and with **Sync now**. Empty folders aren't synced. On Nextcloud, a run where nothing changed asks the server once (folders that didn't change aren't listed again). A file or folder renamed or moved on one side is moved the same way on the other, on the server itself, instead of being uploaded or downloaded again. Small files go up to 12 at a time, the newest first.

## Bucket access policies

Decide who can read an S3 bucket's files **without a key**. Open it from the bucket menu (**Access policy for “…”**), the right-click menu or <kbd>⌘ K</kbd>:

- **Private**: no policy. Only access keys can read or write.
- **Public read: whole bucket**: anyone with a file's address can download it.
- **Public read: some folders**: only files in the folders you list (one per line) are public. Right-click a folder to suggest it.
- **Custom policy**: edit the policy JSON yourself, for listing, uploads, conditions or other users.

Nobody can list a public bucket's files unless a custom policy allows it. **Copy public link** in the right-click menu copies a file's plain address, the one that opens once the file is public; unlike **Copy 7-day link**, it never expires.

Your access key needs permission to read and change bucket policies. Works with AWS S3, MinIO, Wasabi, DigitalOcean Spaces, Ceph, SeaweedFS and other servers that support S3 bucket policies. On AWS, **Block Public Access** (on by default for new buckets) refuses public policies: turn it off for the bucket in the AWS console first. Cloudflare R2, Google Cloud Storage and Oracle Cloud manage public access in their own consoles instead.

## iPhone and iPad

Plug in an iPhone or iPad and it shows up by itself in the account menu (the account name at the top of a remote view), under **Devices**. There's no account to add. Unplugging it takes it out of the list again, unless NoExplorer has a backup of it (below): then it stays there as **Not connected**, and you can still read that backup. Pick it, and it opens like a drive, with these folders at the top:

- **Media**: the phone's media area, the one Image Capture and Windows see. Photos and videos are in `DCIM`, along with `Downloads`, `Books` and others. You can copy files out, preview them and delete them. Files copied *into* it don't appear in the Photos app (only importing does that); use an app's folder for files you want to open on the phone.
- **Apps**: a folder per app that shares files, such as VLC or Documents: the files you see under Files → On My iPhone → that app, or in Finder's **Files** tab. Copy files in and out, make folders, rename and delete.

Over the cable iOS only shares these two areas. For the files of **any** app, back the phone up (below).

### Apps' files from a backup

Most apps (WhatsApp, Notes…) don't share their files. Their data is in the phone's backup, so NoExplorer can make one: right-click at the top of the iPhone and choose **Back up iPhone to read app files…** (or <kbd>⌘ K</kbd> → **Back up iPhone**). It's the same full backup Finder or Apple Devices makes, kept in NoExplorer's own folder.

Afterwards a **Backup** folder appears next to Media and Apps, with a folder per app (its shared app groups and extensions inside) and **Other** for the rest. These are read-only copies from the time of the backup: copy files out and preview them, even with the phone unplugged. Backing up again (right-click at the top or in Backup) brings them up to date: only what changed is copied. **Delete backup…** moves it to the Trash.

- The first backup can take a while and needs about as much free space as the data on the phone. Keep the phone connected and unlocked; if it asks for its passcode, enter it.
- **Encrypted backups can't be read yet.** If “Encrypt local backup” is on for this phone in Finder or Apple Devices, NoExplorer says so before starting; turning it off there asks for the backup password.
- If the backup stops (the cable comes out, the phone stops answering for 10 minutes, this computer's disk gets down to its last GB, or you cancel), it says why. iOS only keeps a backup once it finishes, so backing up again **starts over** (a later backup after a finished one only copies what changed). Until then the previous finished backup stays readable; a first backup that never finished takes space but can't be read: delete it from the right-click menu.
- **“Multiple errors uploading files” (104)**: the iPhone couldn't read some of its files. NoExplorer asks the iPhone to open its protected files for the backup, as Finder does; if it still happens, keep the iPhone unlocked on its Home Screen, close busy apps, restart it if needed, and back up again.
- Files that apps keep out of backups (caches, some downloads) aren't there.

**The first time**, unlock the phone and tap **Trust** when it asks about this computer. NoExplorer uses the trust your system already keeps: on macOS it's built in; on Windows, install **Apple Devices** from the Microsoft Store (or iTunes) and, if the phone doesn't ask, open it once with the phone connected; on Linux, install `usbmuxd`. Unplugging the phone stops what was going on within a few seconds and shows **Try again** in its view; a download continues where it stopped once the phone is back.

Not yet tried on a real iPhone: please report what works and what doesn't.

## Self-signed HTTPS

Lets an account trust its server's own certificate, after you compare its fingerprint. See [Connect your storage](/docs/accounts/#self-signed-https-experimental).
