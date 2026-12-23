import { defineConfig } from "vite";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
const host = process.env.TAURI_DEV_HOST;

/** What pdf.js reads while it draws (fonts, character maps, image decoders, note icons), served under
 *  /pdfjs/ from the package: nothing about a PDF comes from the network (ADR-080). */
const PDFJS: Record<string, string> = {
  cmaps: "cmaps",
  standard_fonts: "standard_fonts",
  wasm: "wasm",
  iccs: "iccs",
  images: "legacy/web/images",
};
const pdfFiles = () => ({
  name: "pdfjs-files",
  configureServer(server: { middlewares: { use: (at: string, f: Function) => void } }) {
    server.middlewares.use("/pdfjs", (req: { url: string }, res: any, next: () => void) => {
      const [, dir, file] = /^\/(\w+)\/([\w.-]+)$/.exec(req.url.split("?")[0]) ?? [];
      const at = dir && PDFJS[dir] && `node_modules/pdfjs-dist/${PDFJS[dir]}/${file}`;
      if (!at || !existsSync(at)) return next();
      if (file.endsWith(".svg")) res.setHeader("content-type", "image/svg+xml");
      if (file.endsWith(".wasm")) res.setHeader("content-type", "application/wasm");
      createReadStream(at).pipe(res);
    });
  },
  generateBundle(this: { emitFile: (f: object) => void }) {
    // Apache-2.0: its license travels with it.
    this.emitFile({
      type: "asset",
      fileName: "pdfjs/LICENSE",
      source: readFileSync("node_modules/pdfjs-dist/LICENSE"),
    });
    for (const [dir, from] of Object.entries(PDFJS))
      for (const file of readdirSync(`node_modules/pdfjs-dist/${from}`) as string[]) {
        // The decoders' slow JavaScript twins (every webview we run on has wasm), the scripts' engine (a
        // PDF's scripts never run) and pictures of a toolbar we don't have.
        if (/_nowasm_fallback\.js$|quickjs/i.test(file) || (dir === "images" && !file.startsWith("annotation-")))
          continue;
        this.emitFile({
          type: "asset",
          fileName: `pdfjs/${dir}/${file}`,
          source: readFileSync(`node_modules/pdfjs-dist/${from}/${file}`),
        });
      }
  },
});

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [pdfFiles()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // Two pages: the app (index.html) and a document window (doc.html, docwin.ts).
  build: {
    rollupOptions: {
      input: { main: "index.html", doc: "doc.html" },
    },
  },
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 14321,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 14322,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
