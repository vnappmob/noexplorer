---
title: Experimental features
description: Features you can try in Settings → Experimental. They're off until you turn them on.
sidebar:
  order: 6
---

New features arrive in **Settings → Experimental** first. They're off until you turn them on, and may still change.

## Office previews

Thumbnails of Word, Excel and PowerPoint files (.docx, .xlsx, .pptx) in the grid: the first page of a
document, the first slide of a deck, the first printed page of a workbook. NoExplorer draws them
itself: nothing is uploaded, no Office app is needed, and the files are only read. Fonts come from
your system, so fonts and layout can differ from Office. Older formats (.doc, .xls, .ppt) keep their
icon for now.

Two switches below it choose where:

- **Thumbnails on this computer** (on): files up to 100 MB.
- **Thumbnails on remotes** (off): a document's first page is stored inside the whole file, so each
  thumbnail downloads it. That uses data and, on some providers, paid requests. When on, only files
  up to the size you pick (5, 20 or 50 MB), and only for tiles on screen. OneDrive and Nextcloud
  send their own thumbnail when they have one.

A file that can't be drawn (protected with a password, damaged, or too slow) keeps its icon until it
changes.

**Space** (or a double-click; **⌘O** still opens the default app) reads the whole document: its pages one under the other (a deck's slides), with the page
you're on, zoom (**+** **−**, or the buttons) and **Fit** width (**0**) in the bar at the bottom.
**↑ ↓ PgUp PgDn Home End** scroll the pages; **← →** still go to the previous or next file. Pages are
drawn as you reach them, so a long document opens at once, and stay sharp at any zoom. Drag across
text to select it (double-click a word, triple-click a line) and **⌘C** to copy it.

A workbook opens as a spreadsheet you can read but not change, with a tab for each sheet above the
bar, and its charts, pictures and shapes drawn over the cells. Click a cell or drag over several, use the arrows to move, and **⌘C** copies the selection as
a table you can paste into another spreadsheet. A remote file is downloaded first (up to 100 MB).

**Open in new window** (**⇧↵**, the right-click menu, **⋯** in the preview, or ⌘K) reads a document in
a window of its own, as Preview does on macOS, so you can put two side by side. Opening one that's
already open brings its window forward. On macOS the **Window** menu lists every open window; ⌘\`
goes from one to the next.

A document that can't be read (protected with a password, damaged, too big) says why, with **Open
with default app**. Find in the document is coming.

## Sync folders

Two-way and one-way folder sync between this computer and a server, with 30-day versions. It has its own page: [Sync folders](/docs/sync/).

## Bucket access policies

Decide who can read an S3 bucket's files **without a key**. Open it from the bucket menu (**Access policy for “…”**), the right-click menu or <kbd>⌘ K</kbd>:

- **Private**: no policy. Only access keys can read or write.
- **Public read: whole bucket**: anyone with a file's address can download it.
- **Public read: some folders**: only files in the folders you list (one per line) are public. Right-click a folder to suggest it.
- **Custom policy**: edit the policy JSON yourself, for listing, uploads, conditions or other users.

Nobody can list a public bucket's files unless a custom policy allows it. **Copy public link** in the right-click menu copies a file's plain address, the one that opens once the file is public; unlike **Share link…**, it never expires.

Your access key needs permission to read and change bucket policies. Works with AWS S3, MinIO, Wasabi, DigitalOcean Spaces, Ceph, SeaweedFS and other servers that support S3 bucket policies. On AWS, **Block Public Access** (on by default for new buckets) refuses public policies: turn it off for the bucket in the AWS console first. Cloudflare R2, Google Cloud Storage and Oracle Cloud manage public access in their own consoles instead.

## iPhone and iPad

Plug in an iPhone or iPad and it shows up by itself in this computer's folder tree (the tree button on the left tab), under **Devices**, like a memory card. There's no account to add. Unplugging it takes it out of the list again, unless NoExplorer has a backup of it (below): then it stays there as **Not connected**, and you can still read that backup. Pick it, and it opens on this computer's side like a drive (the tab takes its name), with these folders at the top. A card at the bottom of the pane shows its name, model, iOS version, battery and how much space is used and available, where a disk shows its storage bar. Copy from it to the remote side, or drag files onto it from the remote side or from Finder / File Explorer:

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
