// Picks the right installer for the visitor's OS (Linux: package) from the latest *published* GitHub release.
// Drafts are invisible to this API, so a broken release never shows up here (ADR-012).
// Also: the version in the hero badge.
const REPO = "vnappmob/noexplorer";
const RELEASES = `https://github.com/${REPO}/releases/latest`;

const OSES = {
  mac: { name: "macOS", patterns: [/universal\.dmg$/i, /\.dmg$/i] },
  windows: { name: "Windows", patterns: [/-setup\.exe$/i, /\.msi$/i] },
  linux: { name: "Linux", patterns: [/\.deb$/i] },
};

// Linux: a package for the distribution, not the AppImage, which can't play video (docs/linux). Browsers
// rarely say which distribution it is, so all three are offered, and Fedora's .rpm leads when they do.
const LINUX_GUIDE = "/docs/linux/";
const LINUX = [
  { re: /\.deb$/i, file: ".deb", name: "Ubuntu, Debian, Mint" },
  { re: /\.rpm$/i, file: ".rpm", name: "Fedora, openSUSE" },
  { re: /\.AppImage$/i, file: ".AppImage", name: "other systems" },
];
if (/Fedora|Red Hat|SUSE/i.test(navigator.userAgent)) LINUX.unshift(...LINUX.splice(1, 1));

function detectOS() {
  if (/Android/i.test(navigator.userAgent)) return null;
  const p = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent).toLowerCase();
  if (p.includes("mac")) return "mac";
  if (p.includes("win")) return "windows";
  if (p.includes("linux") || p.includes("x11")) return "linux";
  return null;
}

const pick = (assets, os) => {
  for (const re of OSES[os].patterns) {
    const a = assets.find((x) => re.test(x.name));
    if (a) return a;
  }
  return null;
};
const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;

async function main() {
  const os = detectOS();
  const main = document.getElementById("dl-main");
  const label = document.getElementById("dl-label");
  const meta = document.getElementById("dl-meta");
  const other = document.getElementById("dl-other");
  if (os) label.textContent = `Download for ${OSES[os].name}`;

  let release;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!r.ok) throw new Error(String(r.status));
    release = await r.json();
  } catch {
    // No published release yet, or rate-limited: keep the button pointing at the Releases page.
    meta.textContent = "See all releases on GitHub";
    return;
  }

  const badge = document.getElementById("ver-badge");
  if (badge && release.tag_name)
    badge.insertAdjacentHTML("beforeend", ` <span class="ver">· ${release.tag_name}</span>`);

  const assets = release.assets || [];
  const linux = os !== "linux" ? [] : LINUX.map((k) => ({ ...k, a: assets.find((x) => k.re.test(x.name)) })).filter((k) => k.a);
  const mine = linux[0]?.a ?? (os && pick(assets, os));
  if (linux.length) label.textContent = `Download for ${linux[0].name}`;
  if (mine) {
    main.href = mine.browser_download_url;
    meta.textContent = `${release.tag_name} · ${mine.name.split(".").pop().toUpperCase()} · ${mb(mine.size)}`;
  } else {
    main.href = RELEASES;
    meta.textContent = `${release.tag_name} · all platforms`;
  }

  const links = Object.entries(OSES)
    .filter(([k]) => k !== os)
    .map(([k, v]) => {
      if (k === "linux") return `<a href="${LINUX_GUIDE}">Linux</a>`; // three files: the page says which
      const a = pick(assets, k);
      return a ? `<a href="${a.browser_download_url}">${v.name}</a>` : "";
    })
    .filter(Boolean);
  const rest = linux.slice(1).map((k) => `<a href="${k.a.browser_download_url}">${k.file}</a> for ${k.name}`);
  const choose = linux.length ? `${rest.join(" · ")} · <a href="${LINUX_GUIDE}">Which one?</a><br />` : "";
  other.innerHTML = `${choose}Also for ${links.join(" ")} · <a href="${RELEASES}">All downloads</a>`;
}

main();

// Screenshots carousel: the track scrolls (and snaps) by itself; this adds the tabs' state, the arrows,
// ← → on the track, and a slow autoplay that stops for good once the visitor touches anything (and never
// runs with reduced motion or while the tab is hidden).
function carousel() {
  const track = document.querySelector(".shot-track");
  if (!track) return;
  const slides = [...track.children];
  const tabs = [...document.querySelectorAll(".shot-tabs button")];
  const prev = document.querySelector(".shot-nav.prev");
  const next = document.querySelector(".shot-nav.next");
  let cur = 0;
  let auto = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const show = (i) => track.scrollTo({ left: slides[i].offsetLeft - track.offsetLeft, behavior: "smooth" });
  const mark = (i) => {
    cur = i;
    tabs.forEach((t, j) => t.setAttribute("aria-selected", String(j === i)));
    prev.disabled = i === 0;
    next.disabled = i === slides.length - 1;
  };
  const stop = () => (auto = false);
  // Which slide is in view: the one covering most of the track.
  const seen = new IntersectionObserver(
    (es) => es.forEach((e) => e.isIntersecting && e.intersectionRatio > 0.6 && mark(slides.indexOf(e.target))),
    { root: track, threshold: [0.6] },
  );
  slides.forEach((s) => seen.observe(s));
  tabs.forEach((t, i) => t.addEventListener("click", () => (stop(), show(i))));
  prev.addEventListener("click", () => (stop(), show(Math.max(0, cur - 1))));
  next.addEventListener("click", () => (stop(), show(Math.min(slides.length - 1, cur + 1))));
  track.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") (stop(), show(Math.min(slides.length - 1, cur + 1)), e.preventDefault());
    if (e.key === "ArrowLeft") (stop(), show(Math.max(0, cur - 1)), e.preventDefault());
  });
  for (const ev of ["pointerdown", "wheel", "touchstart"]) track.addEventListener(ev, stop, { passive: true });
  mark(0);
  setInterval(() => {
    if (!auto || document.hidden || track.matches(":hover")) return;
    show((cur + 1) % slides.length);
  }, 6000);
}

carousel();
