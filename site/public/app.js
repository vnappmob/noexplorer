// Picks the right installer for the visitor's OS (Linux: package) from the latest *published* GitHub release.
// Drafts are invisible to this API, so a broken release never shows up here (ADR-012).
// Also: the download page's buttons, and the file types on the home page.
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
  const $ = (id) => document.getElementById(id);
  const [btn, label, meta, other] = [$("dl-main"), $("dl-label"), $("dl-meta"), $("dl-other")];
  const cards = document.querySelectorAll("[data-file]");
  if (!btn && !cards.length) return;
  if (os && label) label.textContent = `Download for ${OSES[os].name}`;
  document.querySelector(`[data-os="${os}"]`)?.classList.add("mine");

  let release;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!r.ok) throw new Error(String(r.status));
    release = await r.json();
  } catch {
    return; // no release yet, or rate-limited: the links keep opening the download page or the Releases page
  }
  const assets = release.assets || [];

  // The download page: each button gets its own file.
  const byKind = { dmg: OSES.mac.patterns, exe: [/-setup\.exe$/i], msi: [/\.msi$/i] };
  for (const c of cards) {
    const res = byKind[c.dataset.file] ?? [new RegExp(`\\.${c.dataset.file}$`, "i")];
    const a = res.map((re) => assets.find((x) => re.test(x.name))).find(Boolean);
    if (!a) continue;
    c.href = a.browser_download_url;
    c.querySelector("small").textContent += `, ${mb(a.size)}`;
  }
  if ($("dl-ver")) $("dl-ver").textContent = `Version ${release.tag_name.replace(/^v/, "")}`;
  if (!btn) return;

  const linux = os !== "linux" ? [] : LINUX.map((k) => ({ ...k, a: assets.find((x) => k.re.test(x.name)) })).filter((k) => k.a);
  const mine = linux[0]?.a ?? (os && pick(assets, os));
  if (linux.length) label.textContent = `Download for ${linux[0].name}`;
  if (!mine) return;
  btn.href = mine.browser_download_url;
  meta.textContent = `Free, ${release.tag_name.replace(/^v/, "version ")}, ${mb(mine.size)}`;
  const rest = Object.keys(OSES).filter((k) => k !== os).map((k) => OSES[k].name);
  other.innerHTML = linux.length
    ? `Other packages: ${linux.slice(1).map((k) => `<a href="${k.a.browser_download_url}">${k.file}</a>`).join(" ")} <a href="${LINUX_GUIDE}">Which one?</a>`
    : `Also for <a href="/download/">${rest.join(" and ")}</a>`;
}

main();

// The file types on the home page. The track scrolls and snaps by itself (it works without this script and
// with a swipe); this links it to the tabs, and moves on slowly until the visitor touches anything (never
// with reduced motion, off screen, or in a hidden tab).
function showcase() {
  const track = document.querySelector(".show-track");
  if (!track) return;
  const slides = [...track.children];
  const list = document.querySelector(".show-tabs");
  const tabs = [...list.children];
  let cur = 0;
  let near = false;
  let auto = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const show = (i) => track.scrollTo({ left: slides[i].offsetLeft - slides[0].offsetLeft, behavior: auto || Math.abs(i - cur) === 1 ? "smooth" : "instant" });
  const mark = (i) => {
    if (i === cur) return;
    cur = i;
    tabs.forEach((t, j) => {
      t.setAttribute("aria-selected", String(j === i));
      t.tabIndex = j === i ? 0 : -1;
    });
    // Keep the chosen tab in sight on a phone, without moving the page.
    const t = tabs[i];
    list.scrollTo({ left: t.offsetLeft - (list.clientWidth - t.offsetWidth) / 2, behavior: "smooth" });
  };
  const stop = () => (auto = false);
  const go = (i, focus) => {
    stop();
    const n = (i + slides.length) % slides.length;
    show(n);
    mark(n);
    if (focus) tabs[n].focus({ preventScroll: true });
  };
  const seen = new IntersectionObserver(
    (es) => es.forEach((e) => e.isIntersecting && mark(slides.indexOf(e.target))),
    { root: track, threshold: 0.61 },
  );
  slides.forEach((s) => seen.observe(s));
  new IntersectionObserver(([e]) => (near = e.isIntersecting), { threshold: 0.5 }).observe(track);
  tabs.forEach((t, i) => t.addEventListener("click", () => go(i)));
  const keys = (focus) => (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    go(cur + (e.key === "ArrowRight" ? 1 : -1), focus);
  };
  list.addEventListener("keydown", keys(true));
  track.addEventListener("keydown", keys(false));
  for (const ev of ["pointerdown", "wheel", "touchstart"]) track.addEventListener(ev, stop, { passive: true });
  setInterval(() => {
    if (auto && near && !document.hidden && !track.matches(":hover")) show((cur + 1) % slides.length);
  }, 4500);
}

showcase();
