---
title: "Getting started with NoExplorer"
description: "Install NoExplorer on Mac, Windows or Linux, connect your storage and move your first files."
sidebar:
  label: "Getting started"
  order: 1
---

NoExplorer is one file explorer for **your computer and your cloud storage**, side by side: this computer on the left (with tabs), your S3, Nextcloud, WebDAV, OneDrive, SFTP, Google Cloud or Azure storage on the right. It does four jobs:

- **Explore this computer**: tabs, folder sizes kept up to date, search, rename, move, zip, Move to Trash.
- **Open files where they are**: pictures, video, audio, text, Markdown, HTML pages, PDFs, books (EPUB), archives and Office documents, with edits for pictures, text and Office files.
- **Explore your storage**: browse buckets and folders, preview without downloading, drag to upload or download, copy between up to three accounts.
- **Keep folders in sync** (beta): a folder here and one on a server, both ways or one way, with 30-day versions. See [Sync folders](/docs/sync/).

## 1. Install

Download the installer for your system from the [home page](/) or the [latest release](https://github.com/vnappmob/noexplorer/releases/latest).

| System | File | Notes |
| --- | --- | --- |
| macOS 11+ | `.dmg` (Apple Silicon and Intel) | Signed and notarized by Apple. |
| Windows 10/11 | `-setup.exe` or `.msi` | Not code-signed: if SmartScreen appears, click **More info → Run anyway** ([why](/docs/code-signing/)). |
| Ubuntu, Debian, Mint | `.deb` | `sudo apt install ./NoExplorer_*_amd64.deb`. [More about Linux](/docs/linux/), with what to add for HEVC video. |
| Fedora, openSUSE | `.rpm` | Fedora: `sudo dnf install ./NoExplorer-*.x86_64.rpm`. [More about Linux](/docs/linux/). |
| Other Linux | `.AppImage` | `chmod +x NoExplorer_*.AppImage`, then open it. It [can't play video or sound](/docs/linux/#which-file). |

After that, NoExplorer updates itself: when a new version is out, a small ↑ chip with its number shows in the top-right corner; click it, then **Install & restart**.

## 2. Add your storage

The first time you open the app, a welcome card offers a one-minute **tour**: seven steps over the real window, each asking you to try one thing (double-click a tab, drag a file, right-click, ⌘K…). It uses **Sample storage**, a made-up account marked SAMPLE that lives only in memory: dropping files on it only pretends, nothing is read or sent anywhere, and it's gone when the tour ends. **Esc** or **Skip tour** stops it at any time.

Then choose **Add account…** (Settings → Accounts): pick your service, fill in the form and click **Save & use**. Each service is explained in [Connect your storage](/docs/accounts/). Or choose **Not now** and use NoExplorer for this computer only; **Add account** stays on the right-hand tab.

To see the tour again: <kbd>⌘ K</kbd> → **Take the tour**, or Settings → About → **Take the tour**. Coming from an earlier version, you get a short "What's new" card once, with the same tour on your own accounts (where dropping a file really copies it).

## 3. Move files

- **Upload:** drag files or folders from the left pane to the right one.
- **Download:** drag from the right pane to the left one.
- Or select files and press <kbd>F5</kbd>.

Progress shows in the ring in the middle of the tab row. More in [Moving files](/docs/transfers/).

## 4. The window

Under the search box sit two tabs: **This computer** on the left and your **remote account** on the right. Each pane has one line: ← (up a level), the bucket (S3, Azure, GCS), the path, and on the right Filter, List / Grid / Gallery, New folder and ⋯ (Refresh, Compare and more).

- **Click a tab** to work in that pane. While one side has the whole window, a click on the other (small) tab shows both side by side again. The tree button on this computer's tab opens the folder tree; the **▾** on a remote tab opens the account menu. In the account menu, the window button at the end of an account's row (or <kbd>⌘ ↵</kbd>) opens that account in a new window and leaves this one as it is.
- **Double-click a tab** to give that side the whole window, with a folder tree on its outer edge (drag its edge to make it wider). On S3, Azure and GCS the tree starts with your buckets. Switching back to an account returns to the bucket and folder you were last in there. Double-click again for both side by side. <kbd>⌃ ⌘ ←</kbd> / <kbd>⌃ ⌘ →</kbd> / <kbd>⌃ ⌘ ↓</kbd> do the same.
- **Split the remote side** (<kbd>⌘ \</kbd>) to see up to three accounts at once. Each lower view has its own tab on its top edge, with ▾ to switch its account and × to close it. Drag a view's tab out (or right-click it → **Move to new window**) to give that view a window of its own.
- **Double-click a file** to open it: pictures, videos, audio, PDFs, EPUB books, text, code, Markdown and archives (.zip, .rar, .7z, .tar, .tar.gz, .tar.xz…) open in NoExplorer, other files in their default app (on a remote, in the preview). Settings → Opening files turns that off for a kind, and [one file type can have its own app](/docs/transfers/#get-info-and-open-with); <kbd>⌘ O</kbd> always opens an app.
- **In the preview**, pinch to zoom a picture (or double-click, <kbd>+</kbd> <kbd>−</kbd>) and drag or scroll to move around it.
- **Swipe with two fingers** (Settings → Browsing → Gestures; on by default): in a pane, right goes up a level and left goes back into the folder you came from; in the preview, left and right show the previous or next file (not on an Office document, where a swipe scrolls). A swipe never changes folders over the folder tree or in the gallery, where it shows the previous or next picture over the big one and scrolls the strip of thumbnails over the strip.
- **Right-click a tab** for Expand / Show both, Hide this pane (the other side fills the window), Split view and Close this view (remote tabs), Open in new window, Places or Switch account, and Copy path.
- While one side has the window, **drag files onto the other tab**: after a moment both sides show again so you can drop into the right folder; drop straight on the tab to put them in the folder that side has open.
- **This computer's tab is named after the drive you're on** (Macintosh HD, an external disk, C:), as a remote tab is after its account; hover it for the folder. Its tree button (at the tab's left edge) opens the whole folder tree, the same one an expanded side shows: the drives first, each saying how much is free, with ⏏ to eject an external drive or memory card, the one you're on unfolded down to the current folder; then Home, Desktop, Documents, Downloads, Pictures, Music and Movies (Videos on Windows and Linux), wherever the system keeps them; your favorites (folders starred in the path bar); and online-only cloud folders. Type to find a folder you've opened. On Windows the drives sit under **This PC**: click it (or go up from the top of a drive) to see every drive in one list. An iPhone or iPad plugged in by cable is listed under **Devices** (experimental) and opens here like a memory card. Network shares the system has mounted (a NAS, SMB) aren't listed as drives: anything reached over the network belongs on the remote side, so add the NAS as a remote instead (**Add a NAS or server as remote…** at the end of the tree). The current folder unfolds the way you came: opened from Places → Downloads, it unfolds there; reached from Macintosh HD → Users, it unfolds under the disk. A folder on a memory card unfolds under the card's own drive.
- **Tabs on this computer.** Right-click a folder → **Open in new tab**, or right-click empty space → **Open this folder in a new tab** (also in <kbd>⌘ K</kbd>). The tab you're in is the big one; the others sit beside it. Click one, or use <kbd>⌃ Tab</kbd> / <kbd>⌃ ⇧ Tab</kbd> and <kbd>⌘ 1</kbd>…<kbd>⌘ 9</kbd>. Each tab remembers its folder, what was selected and how far you scrolled. Close one with its ×, a middle-click or <kbd>⌘ W</kbd>; <kbd>⌘ ⇧ T</kbd> brings it back. Right-click a tab to duplicate it, move it into a new window or close the others, or **drag it out of the tab row** to give it a window of its own: the window behind shrinks and the tab becomes a small window with its folder, which opens where you let go (over another NoExplorer window, outlined green, it moves into that one; <kbd>Esc</kbd> cancels). Hold a drag over a tab to open it, or drop straight on it to put the files in its folder. The remote side has no tabs: split it instead.
- Each account has its own **color** on the tab and in the account menu (change it in Settings → Accounts). It never means a state.
- **The menu bar** has File, Edit, View, Go, Window and Help: on macOS at the top of the screen, on Windows and Linux as a row at the top of the window (<kbd>Alt</kbd> or <kbd>F10</kbd> opens it; in a narrow window the last menus fold into ⋯). Items that can't be used now are dimmed, and Undo and Paste say what they'll do ("Undo Move to Trash", "Paste 2 items").
- **Columns.** The list shows Date modified and Size; right-click the column header to add Date created (this computer) or hide one, turn the extension chips (PDF, JPG) or the item count off, or reset the widths. Drag a column's edge to resize it (double-click it to reset). Folders always come first.

## 5. More windows

Open another window with <kbd>⌘ N</kbd> (<kbd>Ctrl N</kbd> on Windows and Linux), <kbd>⌘ K</kbd> → **New window**, the tray / menu-bar menu → **New Window**, or right-click a folder → **Open in new window** (that folder fills the new window's pane; right-click empty space to open the folder you're in). A new window starts on the same folders as the one it came from, and from then on keeps its own: this computer's folder, the remote views and the split.

**Drag between windows** as between panes: drop on a remote view to upload or copy there, on the left pane to download; between two folders on this computer the files move. The window under the pointer shows where they'll land. Dragging past every NoExplorer window still drops into other apps (Finder, a browser…); the hand-over starts once the pointer is outside the window.

**Jump to a folder from outside the window.** Right-click NoExplorer's icon in the Dock (macOS), or open the menu-bar / tray menu: the remote accounts you have open list their buckets and the folders you've been in, a few levels deep. Choose one and the window opens on it. Settings → General → Dock and tray menus chooses what these menus list: open windows, their folders, and recent folders (off unless you turn them on). On macOS NoExplorer stays in the Dock when you close its last window, unless you turn off Keep in the Dock.

**Closing.** Other windows close for real; the first window hides to the menu bar / tray as before, also while other windows are open. Windows still open when you quit come back at the next start. With more than one, the tray menu lists them by what they show: pick one to bring it to the front.
