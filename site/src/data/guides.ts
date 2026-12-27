// The guides: one page per thing people look for, each with its own facts, screenshots and questions.
// Say what NoExplorer does and what it doesn't; other products only by plain name and only what's true
// of them. A new guide is linked from the footer by itself (group).
import type { QA } from "./site";

type Shot = [id: string, alt: string];
export type Guide = {
  slug: string;
  group: "explorer" | "cloud";
  /** The footer's words. */
  link: string;
  title: string;
  description: string;
  h1: string;
  lead: string;
  shot: Shot;
  /** Three to six short points. */
  points: [head: string, text: string][];
  /** One more picture with a paragraph and a list of steps or facts. */
  second?: { h2: string; text?: string; steps?: string[]; shot: Shot };
  table?: { h2: string; head: string[]; rows: string[][]; note?: string };
  faq: QA[];
  more: [text: string, href: string][];
};

export const guides: Guide[] = [
  {
    slug: "finder-alternative",
    group: "explorer",
    link: "For Mac",
    title: "Free Finder alternative for Mac with folder sizes | NoExplorer",
    description:
      "NoExplorer is a free, open-source Finder alternative for macOS: two panes, tabs, live folder sizes, a viewer for every file, and S3, SFTP and Nextcloud built in.",
    h1: "A free Finder alternative for Mac",
    lead: "Two panes, tabs, folder sizes that are simply there, and a viewer that opens and edits files. Keep Finder; use this for the work.",
    shot: ["explorer", "A Mac's Projects folder in NoExplorer with a folder tree and a size next to every folder"],
    points: [
      ["Two folders side by side", "This Mac on the left with its tabs, your server or cloud on the right. Drag across to copy."],
      ["Sizes for every folder", "Counted in the background and kept up to date, with no setting to turn on per folder."],
      ["The shortcuts you know", "Space to preview, ⌘C and ⌥⌘V to copy and move, ⌘I for info, ⌘⇧. for hidden files, ⌘Z up to ten steps back."],
      ["Opens and edits", "Word, Excel, PDF, books, archives and code open right there, with quick edits for pictures, text and Office files."],
      ["Servers Finder can't mount", "S3 buckets, SFTP, Azure and Google Cloud, next to Nextcloud, WebDAV and OneDrive."],
      ["Made for the Mac", "One app for Apple silicon and Intel, signed and notarized, smooth at 120 Hz on ProMotion screens."],
    ],
    second: {
      h2: "A folder of photos, the way it should look",
      text: "The gallery shows one photo big and the rest in a strip. Swipe with two fingers to go through them; press Space to fill the window.",
      shot: ["gallery", "Landscape photos in NoExplorer's gallery on a Mac"],
    },
    faq: [
      ["Does NoExplorer replace Finder?", "No. macOS always keeps Finder running for the desktop, and NoExplorer works beside it. Files you delete go to the same Trash, and copy and paste work between the two."],
      ["Which Macs does it run on?", "macOS 11 Big Sur or later, on Apple silicon and Intel. The app is signed and notarized by Apple."],
      ["Does it work with Finder tags or iCloud Drive?", "iCloud Drive folders are shown with a cloud icon, and online-only files download when you open them. Finder tags aren't shown."],
    ],
    more: [["See folder sizes on a Mac", "/folder-sizes/"], ["Every file type it opens", "/file-viewer/"], ["Keyboard shortcuts", "/docs/shortcuts/"]],
  },
  {
    slug: "file-explorer-alternative",
    group: "explorer",
    link: "For Windows",
    title: "Free File Explorer alternative for Windows 10 and 11 | NoExplorer",
    description:
      "A free, open-source File Explorer alternative for Windows: dual pane, tabs, folder sizes in the list, a built-in viewer for Office, PDF and archives, and cloud storage.",
    h1: "A free File Explorer alternative for Windows",
    lead: "Dual pane, tabs, folder sizes in the list, and files that open without starting another program.",
    shot: ["windows", "NoExplorer on Windows with a project folder on the C: drive on the left and a NAS on the right"],
    points: [
      ["Dual pane by design", "Your PC on the left, a server or cloud on the right. Double-click a tab and one side takes the whole window."],
      ["Folder sizes in the list", "No Properties window: each folder's size sits in its row and stays up to date."],
      ["This PC, tidy", "Every drive with its free space, and an eject button for the ones you can unplug."],
      ["Ctrl K", "One box finds files, folders, places, servers and commands."],
      ["Office files without Office", "Read Word, Excel and PowerPoint, filter a sheet, fix a cell, save."],
      ["The habits stay", "Ctrl C and Ctrl V, F2 to rename, Del to the Recycle Bin, Ctrl Z to undo."],
    ],
    second: {
      h2: "Open the spreadsheet, not another program",
      text: "Excel files show with formulas, filters, charts and sheet tabs. Select cells for their sum and average. Small fixes save back to the same file, and the old one is kept.",
      shot: ["excel", "An Excel budget with a chart open in NoExplorer"],
    },
    faq: [
      ["Windows says it protected my PC. Is that normal?", "Yes. The Windows installer isn't code-signed, so SmartScreen may ask the first time: choose More info, then Run anyway. The code is open source, and updates are checked against NoExplorer's own signing key."],
      ["Which versions of Windows does it run on?", "Windows 10 and 11, 64-bit. There is a setup .exe and an .msi."],
      ["Does it replace File Explorer?", "It runs beside it. The desktop, taskbar and Open dialogs of other programs keep using File Explorer."],
    ],
    more: [["Which installer to choose", "/download/"], ["Every file type it opens", "/file-viewer/"], ["How downloads are signed", "/docs/code-signing/"]],
  },
  {
    slug: "linux-file-manager",
    group: "explorer",
    link: "For Linux",
    title: "Dual-pane Linux file manager with S3 and SFTP | NoExplorer",
    description:
      "A free, open-source Linux file manager with two panes, live folder sizes, a file viewer and S3, SFTP, Nextcloud and WebDAV built in. For Ubuntu, Debian, Fedora and more.",
    h1: "A dual-pane file manager for Linux",
    lead: "Your folders on one side, your servers on the other, and a viewer that opens what's in them. As a .deb, .rpm or AppImage.",
    shot: ["linux", "NoExplorer on Linux with local files on the left and Nextcloud, self-hosted S3 and AWS on the right"],
    points: [
      ["SFTP that uses your ssh", "Your keys, agent and ~/.ssh/config apply, just like in a terminal."],
      ["S3 without the command line", "Browse buckets on AWS or your own server and drag files in and out."],
      ["Folder sizes as you browse", "Like ncdu, but in the file list and kept up to date."],
      ["Reads Office files", "Word, Excel and PowerPoint, with no office suite installed."],
      ["Follows the desktop's rules", "Deleting uses the freedesktop Trash, and passwords go to the Secret Service."],
      ["Open source", "MIT license. Rust underneath, no telemetry, no account."],
    ],
    table: {
      h2: "Which file to download",
      head: ["Your system", "File", "Install"],
      rows: [
        ["Ubuntu, Debian, Mint, Pop!_OS", ".deb", "sudo apt install ./NoExplorer_*_amd64.deb"],
        ["Fedora", ".rpm", "sudo dnf install ./NoExplorer-*.x86_64.rpm"],
        ["openSUSE", ".rpm", "sudo zypper install ./NoExplorer-*.x86_64.rpm"],
        ["Anything else", ".AppImage", "chmod +x NoExplorer_*.AppImage"],
      ],
      note: "For 64-bit Intel and AMD computers. Take a package if you can: video and sound don't play in the AppImage.",
    },
    faq: [
      ["Why doesn't my HEVC video play?", "Many distributions leave out the HEVC decoder. NoExplorer shows the command that adds it for your system, and the Linux page of the docs lists them all."],
      ["Does it run on ARM?", "Not yet. The Linux builds are for 64-bit Intel and AMD computers."],
      ["Is it a terminal file manager?", "No, it's a desktop app with a window. Most of it works from the keyboard, starting with Ctrl K."],
    ],
    more: [["Linux: files, packages and decoders", "/docs/linux/"], ["SFTP client", "/sftp-client/"], ["S3 browser", "/s3-browser/"]],
  },
  {
    slug: "file-viewer",
    group: "explorer",
    link: "File viewer",
    title: "Free file viewer: Word, Excel, PDF, EPUB, RAR | NoExplorer",
    description:
      "A free file viewer for Mac, Windows and Linux: photos, video, PDF, Word, Excel, PowerPoint, CSV, EPUB, HTML, Markdown, code, ZIP, 7z and RAR. Nothing is uploaded.",
    h1: "One viewer for every file",
    lead: "Select a file and press Space. It opens on your computer, with nothing uploaded and no other app to install.",
    shot: ["word", "A Word report open in NoExplorer's viewer"],
    points: [
      ["The same bar for everything", "Find, zoom, print, share and edit sit in the same place whatever the file is."],
      ["Next, and next", "Go through a folder with ← and →, or a swipe."],
      ["On servers too", "No download first. On a 100 Mbps line, a 451 MB 4K video starts in 1.1 seconds, and the next photo shows in 84 ms."],
      ["Small fixes on the spot", "Crop a photo, correct a cell, change a line. The old file is always kept."],
    ],
    table: {
      h2: "What it opens",
      head: ["Kind", "File types", "You can also"],
      rows: [
        ["Pictures", "JPEG, PNG, GIF, WebP, AVIF, TIFF, SVG, HEIC*, the preview in camera RAW", "Crop, turn, straighten, resize, adjust, print"],
        ["Video and audio", "What your system plays: MP4, MOV, MP3, M4A and more", "Change speed; on a Mac, save a smaller copy"],
        ["Documents", "PDF, DOCX, PPTX, and the older DOC and PPT", "Find, print, slide show, edit text in Word and PowerPoint"],
        ["Spreadsheets", "XLSX, XLS, ODS, CSV, TSV", "Filter, find in all sheets, edit cells (not in ODS)"],
        ["Books", "EPUB", "Scroll or turn pages, find, pick up where you left"],
        ["Text and code", "Markdown, HTML, TXT, JSON, and dozens of languages", "Edit, with the finished page beside Markdown and HTML"],
        ["Archives", "ZIP, 7z, RAR, TAR, GZ, XZ, BZ2, ZST", "Look inside and extract, with a password too"],
      ],
      note: "* HEIC opens with your system's decoder: built into macOS, an add-on on Windows and most Linux systems.",
    },
    faq: [
      ["Can I open Word and Excel files without Microsoft Office?", "Yes. NoExplorer reads .docx, .xlsx and .pptx by itself on your computer. Most documents look as they should; very elaborate layouts can differ from Word."],
      ["Are my files uploaded anywhere?", "No. Files are read on your computer. There is no NoExplorer server."],
      ["Can it open a RAR file on a Mac?", "Yes, .rar files open and extract, also with a password. NoExplorer doesn't create .rar files; it makes .zip and .tar.gz."],
      ["Can I keep my own app for some types?", "Yes. In Settings, Opening files, choose per kind or per file type what a double-click does."],
    ],
    more: [["Office files in detail", "/docs/office/"], ["Preview, books and pictures", "/docs/tools/#preview"], ["Download", "/download/"]],
  },
  {
    slug: "folder-sizes",
    group: "explorer",
    link: "Folder sizes",
    title: "See folder sizes on Mac, Windows and Linux | NoExplorer",
    description:
      "See how big every folder is right in the file list. NoExplorer sized 224,000 files in 0.55 s, faster than ncdu and du, and keeps sizes up to date. Free and open source.",
    h1: "See every folder's size as you browse",
    lead: "No separate disk scan, no Properties window. Each folder's size is in the list, and changes when the files do.",
    shot: ["explorer", "NoExplorer's list with a size next to every folder and a storage bar for the disk"],
    points: [
      ["Always on", "Folders are counted in the background at low priority, so the rest of your computer stays quick."],
      ["Remembered", "Sizes from last time show at once, dimmed until they're confirmed."],
      ["Sort by size", "Click Size, and what fills the disk is at the top."],
      ["Against the whole disk", "The bar at the bottom shows this folder, everything else and what's free."],
    ],
    table: {
      h2: "Measured against du and ncdu",
      head: ["Tool", "Folder with 224,000 files"],
      rows: [["NoExplorer", "0.55 s"], ["ncdu, 8 threads", "0.73 s"], ["du -sk", "3.6 s"], ["ncdu, 1 thread", "6.4 s"]],
      note: "Apple silicon Mac, warm cache. Going back to a folder already counted takes 0.13 s.",
    },
    faq: [
      ["How do I see folder sizes in Finder?", "In Finder's list view, choose View, Show View Options, then Calculate all sizes. It's a setting for each folder's view. NoExplorer shows them everywhere without it."],
      ["Can it count folders on S3 or a NAS?", "Yes, when you ask: select a folder and click Σ Size. On paid storage each listing is a billed request, so automatic counting is off by default."],
      ["Does it scan my iCloud or OneDrive files?", "Not the online-only ones. Reading them could download them, so they're left out and marked with a cloud."],
    ],
    more: [["How sizes are counted", "/docs/tools/#folder-sizes"], ["For Mac", "/finder-alternative/"], ["For Windows", "/file-explorer-alternative/"]],
  },
  {
    slug: "s3-browser",
    group: "cloud",
    link: "S3 browser",
    title: "Free S3 browser for Mac, Windows and Linux | NoExplorer",
    description:
      "A free, open-source S3 client: browse buckets, drag to upload, preview files, copy between accounts. AWS, Cloudflare R2, Backblaze B2, Wasabi or your own server.",
    h1: "A free S3 browser that feels like a file explorer",
    lead: "Buckets on the right, your computer on the left. Drag to upload, press Space to preview, and copy between accounts.",
    shot: ["split", "Three accounts open in NoExplorer: Nextcloud, a self-hosted S3 server and Amazon S3"],
    points: [
      ["Big files, whole folders", "Uploads go in parallel parts, and pick up where they stopped after a restart."],
      ["Look before you download", "Pictures, video, Office files and PDFs open from the bucket."],
      ["Cloud to cloud", "Up to three accounts at once. Drag from one bucket to another, even between providers."],
      ["Share links", "Copy a link that stops working after an hour, a week, or when you choose."],
      ["Check a backup", "Compare a folder with a bucket and see what's missing, by checksum where the server allows it."],
      ["Keys in your keychain", "Secret keys stay in your system's credential store."],
    ],
    second: {
      h2: "Connect a bucket in a minute",
      steps: [
        "Open Settings, Accounts, and choose Add account.",
        "Pick your provider. For AWS, R2, B2, Wasabi, DigitalOcean, Google Cloud and Oracle there's no endpoint to look up.",
        "Paste your access key and secret key, click Test, then Save & use.",
        "Pick a bucket, and drag a file in.",
      ],
      shot: ["transfers", "An S3 download, an upload and a finished cloud copy in NoExplorer's transfers panel"],
    },
    faq: [
      ["Which S3-compatible services work?", "Amazon S3, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, Oracle Cloud and Google Cloud Storage have their own forms. Your own server works too: VersityGW, SeaweedFS, Garage, Ceph or MinIO."],
      ["Does it cost anything to use?", "NoExplorer is free. Your provider may charge for requests and downloads as usual, so NoExplorer doesn't count remote folder sizes unless you ask."],
      ["Can I sync a folder with a bucket?", "Yes, in beta: both ways or one way, when files change or on a schedule, with 30 days of old versions."],
      ["Which permissions does the key need?", "Listing, reading and writing the buckets you use. If the key can't list all buckets, enter a default bucket in the account."],
    ],
    more: [["All S3 settings", "/docs/accounts/#s3-and-compatible-services"], ["Moving files", "/docs/transfers/"], ["Folder sync", "/docs/sync/"]],
  },
  {
    slug: "nextcloud-client",
    group: "cloud",
    link: "Nextcloud and WebDAV",
    title: "Nextcloud and WebDAV client with a file explorer | NoExplorer",
    description:
      "Browse Nextcloud, ownCloud or any WebDAV NAS without syncing it all first. Free for Mac, Windows and Linux, with previews, drag and drop, and optional folder sync.",
    h1: "Nextcloud and WebDAV, without syncing everything",
    lead: "Open your server like a folder. Files stay there until you need them, and nothing fills your disk.",
    shot: ["main", "A Nextcloud server open in NoExplorer beside this computer, with an upload running"],
    points: [
      ["Sign in with your browser", "Nextcloud gives NoExplorer its own app password. You never type yours into the app."],
      ["Quick lists", "A folder lists in 13 ms on our home server, against 115 ms for plain WebDAV, because the session is kept."],
      ["Preview from the server", "Photos, video, documents and books open without downloading them first."],
      ["Your NAS too", "Synology, QNAP, Apache, nginx: anything that speaks WebDAV."],
    ],
    second: {
      h2: "Sync only the folders you choose",
      text: "Folder sync is in beta. Pair a folder here with one on the server, both ways or one way. Big folders can stay on the server only, and whatever a sync replaces is kept for 30 days.",
      shot: ["sync", "Folder pairs in sync between a computer, Nextcloud and S3"],
    },
    faq: [
      ["Do I still need the Nextcloud desktop app?", "Not for browsing, uploading or previewing. If you want your whole Nextcloud synced all the time, the official app is made for that, and both can run together."],
      ["What address do I use for a Synology NAS?", "Install WebDAV Server from Package Center, turn on HTTPS, then use https://your-nas:5006/ followed by the shared folder's name."],
      ["Why do I get error 405?", "The address is the NAS's web page, not its WebDAV address. The docs show the right one for Synology, QNAP and servers behind nginx."],
    ],
    more: [["Connect Nextcloud or a NAS", "/docs/accounts/#nextcloud-and-owncloud"], ["Folder sync", "/docs/sync/"], ["SFTP client", "/sftp-client/"]],
  },
  {
    slug: "sftp-client",
    group: "cloud",
    link: "SFTP client",
    title: "Free SFTP client for Mac, Windows and Linux | NoExplorer",
    description:
      "A free, open-source SFTP client with two panes. Uses your SSH keys, agent and ~/.ssh/config, previews and edits files on the server, and resumes interrupted transfers.",
    h1: "A free SFTP client that uses your SSH setup",
    lead: "If ssh connects, so does NoExplorer: the same keys, agent and config, with a file explorer on top.",
    shot: ["code", "A TypeScript file open with colored code in NoExplorer"],
    points: [
      ["No keys to import", "It connects with your system's ssh command, so ~/.ssh/config, jump hosts and hardware keys just apply."],
      ["Edit on the server", "Open a config or a Markdown file, change it, save. It checks that nobody changed the file meanwhile, and keeps the old one."],
      ["Drag both ways", "Whole folders too. Interrupted transfers continue where they stopped."],
      ["Passwords done properly", "Kept in your system's keychain and handed to ssh only when it asks."],
      ["Safe by default", "New servers are remembered on first use. If a server's key changes, NoExplorer refuses to connect."],
      ["More than SFTP", "Copy straight from an SFTP server to S3 or Nextcloud in the same window."],
    ],
    second: {
      h2: "Connect",
      steps: [
        "Open Settings, Accounts, Add account, and pick SFTP.",
        "Enter an address like sftp://me@nas.local/volume1/backups.",
        "Leave the password empty to use your SSH keys, or type the password or the key's passphrase.",
        "Click Test, then Save & use.",
      ],
      shot: ["markdown", "Editing a Markdown file with its page beside it"],
    },
    faq: [
      ["Does it support plain FTP?", "No. FTP sends passwords unprotected. Use SFTP, which almost every server with SSH already has."],
      ["Does it work on Windows?", "Yes, with the OpenSSH client that comes with Windows 10 and 11."],
      ["Can I keep a local folder and a server folder the same?", "Yes, with folder sync, which is in beta: both ways or one way."],
    ],
    more: [["SFTP settings", "/docs/accounts/#sftp"], ["Editing text files", "/docs/tools/#edit-text-and-markdown"], ["S3 browser", "/s3-browser/"]],
  },
];
