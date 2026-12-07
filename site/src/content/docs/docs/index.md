---
title: Getting started
description: Install NoExplorer, the free file explorer for your computer and your cloud storage, and move your first files.
sidebar:
  order: 1
---

NoExplorer is one file explorer for **your computer and your cloud storage**, side by side: this computer on the left (with tabs), your S3, Nextcloud, WebDAV, OneDrive, SFTP, Google Cloud or Azure storage on the right. It does three jobs:

- **Explore this computer**: tabs, folder sizes kept up to date, preview, search, rename, move, zip, Move to Trash.
- **Explore your storage**: browse buckets and folders, preview without downloading, drag to upload or download, copy between up to three accounts.
- **Keep folders in sync** (beta): a folder here and one on a server, both ways or one way, with 30-day versions. See [Sync folders](/docs/sync/).

## 1. Install

Download the installer for your system from the [home page](/) or the [latest release](https://github.com/vnappmob/noexplorer/releases/latest).

| System | File | Notes |
| --- | --- | --- |
| macOS 11+ | `.dmg` (Apple Silicon and Intel) | Signed and notarized by Apple. |
| Windows 10/11 | `-setup.exe` or `.msi` | Not code-signed: if SmartScreen appears, click **More info → Run anyway** ([why](/docs/code-signing/)). |
| Linux | `.AppImage`, `.deb` or `.rpm` | Make the AppImage executable first: `chmod +x NoExplorer_*.AppImage`. |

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

Under the search box sit two tabs: **This computer** on the left and your **remote account** on the right. Each pane has one line: ← (up a level), the bucket (S3, Azure, GCS), the path, and on the right Filter, List / Grid, New folder and ⋯ (Refresh, Compare and more).

- **Click a tab** to work in that pane. While one side has the whole window, a click on the other (small) tab shows both side by side again. The **▾** on a tab opens Places (this computer) or the account menu (remote).
- **Double-click a tab** to give that side the whole window, with a folder tree on its outer edge (drag its edge to make it wider). On S3, Azure and GCS the tree starts with your buckets. Switching back to an account returns to the bucket and folder you were last in there. Double-click again for both side by side. <kbd>⌃ ⌘ ←</kbd> / <kbd>⌃ ⌘ →</kbd> / <kbd>⌃ ⌘ ↓</kbd> do the same.
- **Split the remote side** (<kbd>⌘ \</kbd>) to see up to three accounts at once. Each lower view has its own tab on its top edge, with ▾ to switch its account and × to close it.
- **Double-click a file** to open it: pictures, videos and PDFs open in NoExplorer's preview, other files in their default app (on a remote, in the preview). Settings → General → Opening files sends pictures, videos or PDFs to the default app instead; <kbd>⌘ O</kbd> always does.
- **In the preview**, pinch to zoom a picture (or double-click, <kbd>+</kbd> <kbd>−</kbd>) and drag or scroll to move around it.
- **Swipe with two fingers** (off by default, Settings → General → Gestures): in a pane, right goes up a level and left goes back into the folder you came from; in the preview, left and right show the previous or next file.
- **Right-click a tab** for Expand / Show both, Hide this pane (the other side fills the window), Split view and Close this view (remote tabs), Open in new window, Places or Switch account, and Copy path.
- While one side has the window, **drag files onto the other tab**: after a moment both sides show again so you can drop into the right folder; drop straight on the tab to put them in the folder that side has open.
- **Tabs on this computer.** Right-click a folder → **Open in new tab**, or right-click empty space → **Open this folder in a new tab** (also in <kbd>⌘ K</kbd>). The tab you're in is the big one; the others sit beside it. Click one, or use <kbd>⌃ Tab</kbd> / <kbd>⌃ ⇧ Tab</kbd> and <kbd>⌘ 1</kbd>…<kbd>⌘ 9</kbd>. Each tab remembers its folder, what was selected and how far you scrolled. Close one with its ×, a middle-click or <kbd>⌘ W</kbd>; <kbd>⌘ ⇧ T</kbd> brings it back. Right-click a tab to duplicate it, move it into a new window or close the others. Hold a drag over a tab to open it, or drop straight on it to put the files in its folder. The remote side has no tabs: split it instead.
- Each account has its own **color** on the tab and in the account menu (change it in Settings → Accounts). It never means a state.

## 5. More windows

Open another window with <kbd>⌘ N</kbd> (<kbd>Ctrl N</kbd> on Windows and Linux), <kbd>⌘ K</kbd> → **New window**, the tray / menu-bar menu → **New Window**, or right-click a folder → **Open in new window** (that folder fills the new window's pane; right-click empty space to open the folder you're in). A new window starts on the same folders as the one it came from, and from then on keeps its own: this computer's folder, the remote views and the split.

**Drag between windows** as between panes: drop on a remote view to upload or copy there, on the left pane to download; between two folders on this computer the files move. The window under the pointer shows where they'll land. Dragging past every NoExplorer window still drops into other apps (Finder, a browser…); the hand-over starts once the pointer is outside the window.

**Closing.** Other windows close for real; the first window hides to the menu bar / tray as before, also while other windows are open. Windows still open when you quit come back at the next start. With more than one, the tray menu lists them by what they show: pick one to bring it to the front.
