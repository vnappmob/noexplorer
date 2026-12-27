---
title: "Install NoExplorer on Linux, and play HEVC video"
description: Which NoExplorer file to download for Ubuntu, Debian, Fedora, openSUSE or Arch, and how to add the decoders that play HEVC video and open HEIC pictures.
sidebar:
  label: "Linux"
  order: 1.5
---

Which file to download, and what to add so every video and photo opens.

## Which file

| Your system | Download | Install it |
| --- | --- | --- |
| Ubuntu, Debian, Linux Mint, Pop!_OS, Zorin OS | `.deb` | `sudo apt install ./NoExplorer_*_amd64.deb` |
| Fedora | `.rpm` | `sudo dnf install ./NoExplorer-*.x86_64.rpm` |
| openSUSE | `.rpm` | `sudo zypper install ./NoExplorer-*.x86_64.rpm` |
| Anything else | `.AppImage` | `chmod +x NoExplorer_*.AppImage`, then open it |

Run the command in the folder you downloaded the file to. All of them are on the [latest release](https://github.com/vnappmob/noexplorer/releases/latest), for 64-bit Intel and AMD computers.

**Take the `.deb` or `.rpm` if you can.** The AppImage brings its own copy of the system's libraries and can't use the decoders installed on your computer, so video and sound don't play in it. The rest works the same.

**Moving from the AppImage:** quit NoExplorer (from its tray icon too), install the package, open NoExplorer from your apps menu, then delete the AppImage. Your accounts and settings stay.

## Video and sound

NoExplorer plays video and sound with GStreamer, the media system most Linux desktops use. Many distributions leave out the decoders for HEVC (H.265, what iPhones and many cameras record) and sometimes H.264, because those formats are patented. NoExplorer doesn't include them either.

**Ubuntu, Debian, Mint and others based on them**

```bash
sudo apt install gstreamer1.0-libav gstreamer1.0-plugins-bad
```

**Arch, Manjaro, EndeavourOS**

```bash
sudo pacman -S --needed gst-libav gst-plugins-bad
```

**Fedora**: the decoders are in [RPM Fusion](https://rpmfusion.org/Configuration), a separate repository. Add it, then follow its [multimedia steps](https://rpmfusion.org/Howto/Multimedia):

```bash
sudo dnf install https://mirrors.rpmfusion.org/free/fedora/rpmfusion-free-release-$(rpm -E %fedora).noarch.rpm
```

```bash
sudo dnf swap ffmpeg-free ffmpeg --allowerasing
```

```bash
sudo dnf install @multimedia --setopt="install_weak_deps=False" --exclude=PackageKit-gstreamer-plugin
```

**openSUSE**: they're in the Packman repository. See [Installing codecs from Packman](https://en.opensuse.org/SDB:Installing_codecs_from_Packman_repositories).

Then quit NoExplorer, from its tray icon too, and open it again. The same decoders make the thumbnails of videos in the grid.

**Still not playing?** Check that GStreamer finds the HEVC decoder:

```bash
gst-inspect-1.0 avdec_h265
```

(On Ubuntu and Debian the command is in the `gstreamer1.0-tools` package.) If it prints a page about the decoder, the video itself may be the problem: try **Open with…** and another player. If it says there's no such element, the packages above aren't installed.

## HEIC pictures

HEIC, the format of iPhone photos, needs `libheif` with its HEVC decoder. On Ubuntu and Debian:

```bash
sudo apt install libheif1 libheif-plugin-libde265
```

If your release has no `libheif-plugin-libde265` package (Ubuntu 22.04), `libheif1` is enough. Other distributions may keep the HEVC part in a separate package or repository. Then quit NoExplorer and open it again.

JPEG, PNG, WebP, GIF, AVIF, TIFF and camera RAW previews need nothing.
