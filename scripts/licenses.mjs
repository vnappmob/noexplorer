#!/usr/bin/env node
// Writes THIRD-PARTY-LICENSES.md: every library that ends up in the app (Rust crates for all systems we
// build for, npm packages), its license, and each license text once. Run it before a release:
//   node scripts/licenses.mjs
// Stops when a library has no license, or one we haven't agreed to ship (copyleft beyond MPL-2.0).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, maxBuffer: 1 << 30 }).toString();
const OK =
  /^(MIT|MIT-0|Apache-2\.0|0BSD|BSD-[23]-Clause|ISC|Zlib|Unlicense|Unicode-3\.0|CC0-1\.0|BSL-1\.0|MPL-2\.0|CDLA-Permissive-2\.0|OFL-1\.1|bzip2-1\.0\.6)$/;
/** "A OR B" is fine when one side is; "A AND B" needs both. */
const allowed = (l) =>
  l
    .replace(/ WITH LLVM-exception/g, "")
    .replace(/\s*\/\s*/g, " OR ")
    .split(/ AND (?![^(]*\))/)
    .every((part) =>
      part
        .replace(/[()]/g, "")
        .split(" OR ")
        .some((x) => x.split(" AND ").every((y) => OK.test(y.trim()))),
    );

const libs = [];
const tauri = join(root, "src-tauri");
const shipped = new Set(
  run("cargo", ["tree", "--locked", "--target", "all", "-e", "normal", "--prefix", "none", "-f", "{p}"], tauri)
    .split("\n")
    .map((l) => l.replace(/ \(.*/, "").trim()),
);
for (const p of JSON.parse(run("cargo", ["metadata", "--format-version", "1", "--locked"], tauri)).packages)
  if (p.source && shipped.has(`${p.name} v${p.version}`))
    libs.push({
      name: p.name,
      version: p.version,
      license: p.license,
      url: p.repository,
      dir: dirname(p.manifest_path),
    });
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages;
for (const [path, p] of Object.entries(lock)) {
  if (!path || p.dev || p.optional || !existsSync(join(root, path))) continue;
  const j = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
  const url = (typeof j.repository === "string" ? j.repository : j.repository?.url) ?? j.homepage;
  libs.push({ name: j.name, version: j.version, license: j.license, url, dir: join(root, path) });
}

const bad = libs.filter((l) => !l.license || !allowed(l.license));
if (bad.length) {
  console.error("Look at these first:\n" + bad.map((l) => `  ${l.name} ${l.version}: ${l.license}`).join("\n"));
  process.exit(1);
}

libs.sort((a, b) => a.name.localeCompare(b.name, "en") || a.version.localeCompare(b.version, "en"));
const texts = new Map();
for (const l of libs)
  for (const f of readdirSync(l.dir)) {
    if (!/^(un)?licen[sc]e|^copying|^notice/i.test(f) || !statSync(join(l.dir, f)).isFile()) continue;
    const text = readFileSync(join(l.dir, f), "utf8").replace(/\r/g, "").trim();
    const key = text.replace(/\s+/g, " ");
    if (!texts.has(key)) texts.set(key, { text, names: new Set() });
    texts.get(key).names.add(l.name);
  }
const web = (u) =>
  (u ?? "")
    .replace(/^git\+/, "")
    .replace(/^git:/, "https:")
    .replace(/^github:/, "https://github.com/")
    .replace(/\.git$/, "");
writeFileSync(
  join(root, "THIRD-PARTY-LICENSES.md"),
  `# Third-party licenses

NoExplorer is MIT licensed. The app also contains these ${libs.length} open-source libraries, each under its own
license. Not every one is in every build: some are for one system only. Made by \`scripts/licenses.mjs\`.

| Library | Version | License |
|---|---|---|
${libs.map((l) => `| ${web(l.url).startsWith("http") ? `[${l.name}](${web(l.url)})` : l.name} | ${l.version} | ${l.license} |`).join("\n")}

## License texts

${[...texts.values()].map((t) => `### ${[...t.names].join(", ")}\n\n\`\`\`\`text\n${t.text}\n\`\`\`\`\n`).join("\n")}`,
);
console.log(`${libs.length} libraries, ${texts.size} license texts`);
