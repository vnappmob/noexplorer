---
title: "FAQ and troubleshooting"
description: "Answers to common NoExplorer questions: the Windows SmartScreen warning, HEIC photos, file counts after a backup, failed connection tests and where passwords are kept."
sidebar:
  label: "FAQ & troubleshooting"
  order: 8
---

### What does NoExplorer do?

It's one file explorer for your computer and your cloud storage: browse this computer with tabs on the left, your S3, Nextcloud, WebDAV, OneDrive, SFTP, Google Cloud or Azure storage on the right, drag between them, and keep folders in sync. It's free and open source, for macOS, Windows and Linux.

### Can it sync a folder with my server?

Yes: [Sync folders](/docs/sync/) keeps a folder here and one on a server the same, both ways or one way. It's in beta: turn it on in **Settings → Experimental**.

### Which files can it open and edit?

Pictures, video, audio, text, Markdown, code, PDFs, EPUB books and archives (.zip, .7z, .rar, .tar) open in NoExplorer: see [Preview](/docs/tools/#preview). You can edit pictures, text and Markdown. Word, Excel and PowerPoint files open too, and can be edited: see [Office files](/docs/office/).

### A double-click opens NoExplorer, I want my own app

**Settings → Opening files** turns that off by kind. For one file type, right-click a file → **Open with** → **Always open .md files with**. <kbd>⌘ O</kbd> always opens an app.

### iPhone photos (HEIC) don't open

On Windows and Linux they need your system's decoder: see [HEIC pictures](/docs/tools/#heic-pictures).

### Can I open several folders of this computer at once?

Yes: right-click a folder → **Open in new tab** (or **Open in new window**). The remote side shows several accounts by splitting instead (<kbd>⌘ \\</kbd>).

### Windows says “Windows protected your PC”

Windows builds aren't code-signed (a certificate costs money every year; see [Code signing](/docs/code-signing/)). Click **More info → Run anyway**. Updates after that install without the warning.

### My file counts don't match after a backup

Open [Compare](/docs/tools/#compare-folders). It lists exactly what's missing or different. Usually it's system files like `.DS_Store`, which uploads skip on purpose.

### Can NoExplorer delete or overwrite my local files?

Only when you ask for it. Downloads never overwrite (a taken name asks, or becomes `name (1).ext`), and removing local files moves them to the Trash or Recycle Bin. Two things change that, and both ask first: **Delete Immediately**, and **Save** on a file you're editing, which always keeps the old file (30 days in NoExplorer, the Trash, or beside the new one).

### The connection test fails on my self-hosted server

- Keep **Path-style requests** on.
- Check the port in the endpoint, e.g. `:7070` for VersityGW, `:8333` for SeaweedFS or `:9000` for MinIO (their defaults).
- A self-signed HTTPS certificate: turn on **Settings → Experimental → Self-signed HTTPS** and trust the certificate after comparing its fingerprint, or use plain HTTP inside your network, or a trusted certificate (for example from Let's Encrypt).

### Where are my keys and passwords stored?

In your system's credential store (macOS Keychain, Windows Credential Manager or Linux Secret Service). They're never shown in the app and only sent to the server you configured.

### Closing the window doesn't quit the app

That's so transfers can finish. Quit from the menu bar or tray icon, or turn off **Keep running in the background** in **Settings → General**.

### Something else is wrong

Please [open an issue on GitHub](https://github.com/vnappmob/noexplorer/issues) with your system, the NoExplorer version (Settings → About) and what you did.

When a server refuses something, its full answer is written to a log: **Settings → About → Show log file** opens its folder. Attach `noexplorer.log` to the issue. It never contains passwords or secret keys, and signatures, key ids and tokens are blanked out. It lists the names of the files involved, so look it over first.
