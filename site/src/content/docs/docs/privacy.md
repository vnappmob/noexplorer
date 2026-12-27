---
title: "Privacy: what NoExplorer sends, and where"
description: "NoExplorer has no account and no telemetry. What it connects to, what it stores on your computer, and where your passwords are kept."
sidebar:
  label: "Privacy"
  order: 9
---

NoExplorer has no accounts, no analytics and no tracking. It talks only to the places below.

## What the app connects to

- **The storage you add** (your S3 server, Google Cloud Storage, Azure, Nextcloud, WebDAV server, SFTP server, OneDrive). Only what you ask for: listing folders, moving files, previews, links.
- **GitHub**, to check for updates (at startup and every few hours) and to download them. This sends no personal data. Turn it off in **Settings → General → Check for updates automatically**.
- **Your browser**, when you sign in to Nextcloud or OneDrive. You approve the sign-in on their site, and NoExplorer receives an app password or token.

Files you open or edit are read on your computer: nothing is uploaded to show a picture, a PDF or an Office document. Passwords for locked archives, PDFs and documents aren't saved.

Nothing else: no usage statistics, no crash reports, no information sent to VNAppMob.

## What stays on your computer

- Passwords, secret keys and tokens, in your system's credential store.
- Account settings, in the app's settings file (readable only by your user).
- Layout and look preferences, in the app's local storage.
- Thumbnails, in your system's cache folder. Settings → Browsing → Thumbnails sets their size and clears them.
- Old versions of files you edited or synced, for 30 days, when you choose to keep them in NoExplorer.
- Unsaved changes of a file you're editing, so a crash doesn't lose them. They're removed once you save or discard them.
- A log of failed requests (what the server answered, without passwords, keys or tokens), at most 1 MB. Settings → About → Show log file opens it. It's only sent anywhere if you attach it to a report yourself.

## This website

The site is hosted on Cloudflare and uses no cookies or analytics. The download button asks GitHub's public API which release is the latest, straight from your browser.

## Questions

The code is open, so you can check all of this: [github.com/vnappmob/noexplorer](https://github.com/vnappmob/noexplorer). Questions go to [GitHub issues](https://github.com/vnappmob/noexplorer/issues).
