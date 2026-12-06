// The website: the home page (src/pages/index.astro) and the docs (Starlight, under /docs/).
// Built by `npm run build` here; Cloudflare runs it through wrangler.jsonc's build command.
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

export default defineConfig({
  site: "https://noexplorer.vnappmob.com",
  // Pages load when a link is hovered, so moving around the docs feels instant.
  prefetch: { prefetchAll: true, defaultStrategy: "hover" },
  integrations: [
    starlight({
      title: "NoExplorer",
      description:
        "Docs for NoExplorer, the free file explorer for your computer and your cloud: S3, MinIO, Nextcloud, WebDAV, OneDrive, SFTP, Google Cloud and Azure, with folder sync.",
      logo: { src: "./src/assets/icon.svg", alt: "NoExplorer" },
      favicon: "/favicon.png",
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/vnappmob/noexplorer" }],
      editLink: { baseUrl: "https://github.com/vnappmob/noexplorer/edit/main/site/" },
      customCss: ["./src/styles/docs.css"],
      // The site has its own 404 page (public/404.html).
      disable404Route: true,
      sidebar: [{ label: "Docs", items: [{ autogenerate: { directory: "docs" } }] }],
      head: [
        { tag: "meta", attrs: { property: "og:image", content: "https://noexplorer.vnappmob.com/og.png" } },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "666" } },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
        { tag: "meta", attrs: { name: "twitter:image", content: "https://noexplorer.vnappmob.com/og.png" } },
      ],
    }),
  ],
});
