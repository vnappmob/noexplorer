// What every page of the site shares: addresses, the version, and the structured data (JSON-LD) search
// engines read. Say only what's true and measured; no ratings or reviews we don't have.
import app from "../../../package.json";

export const site = "https://noexplorer.vnappmob.com/";
export const repo = "https://github.com/vnappmob/noexplorer";
export const releases = `${repo}/releases/latest`;
export const version = app.version;

export type QA = [q: string, a: string];

export const org = {
  "@type": "Organization",
  "@id": `${site}#org`,
  name: "VNAppMob",
  url: "https://github.com/vnappmob",
  logo: `${site}icon.png`,
};

export const software = {
  "@type": "SoftwareApplication",
  "@id": `${site}#app`,
  name: "NoExplorer",
  description:
    "A free file explorer for Mac, Windows and Linux that opens and edits files itself, with cloud storage and folder sync built in.",
  applicationCategory: "UtilitiesApplication",
  applicationSubCategory: "File manager",
  operatingSystem: "macOS 11 or later, Windows 10 or later, Linux",
  softwareVersion: version,
  url: site,
  image: `${site}og.png`,
  screenshot: ["main", "gallery", "excel", "split"].map((s) => `${site}shots/${s}.webp`),
  downloadUrl: `${site}download/`,
  releaseNotes: `${repo}/blob/main/CHANGELOG.md`,
  license: "https://opensource.org/licenses/MIT",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  featureList: [
    "File explorer with tabs, windows and a folder tree",
    "Live folder sizes",
    "Viewer for pictures, video, audio, PDF, Word, Excel, PowerPoint, EPUB, HTML, Markdown, code and archives",
    "Quick edits for pictures, text, Markdown and Office files",
    "S3, Google Cloud Storage, Azure Blob, Nextcloud, WebDAV, OneDrive and SFTP",
    "Two-way and one-way folder sync with 30-day versions",
  ],
  author: { "@id": `${site}#org` },
};

export const faqLd = (url: string, faq: QA[]) => ({
  "@type": "FAQPage",
  "@id": `${url}#faq`,
  mainEntity: faq.map(([name, text]) => ({
    "@type": "Question",
    name,
    acceptedAnswer: { "@type": "Answer", text },
  })),
});

export const crumbs = (url: string, name: string) => ({
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: "NoExplorer", item: site },
    { "@type": "ListItem", position: 2, name, item: url },
  ],
});
