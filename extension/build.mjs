import { build } from "esbuild";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL(".", import.meta.url));
const distDir = resolve(root, "dist");
const publicDir = resolve(root, "public");
const srcDir = resolve(root, "src");

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

await Promise.all([
  build({
    entryPoints: [resolve(srcDir, "page-bridge.ts")],
    bundle: true,
    outfile: resolve(distDir, "page-bridge.js"),
    format: "iife",
    platform: "browser",
    target: "chrome120",
  }),
  build({
    entryPoints: [resolve(srcDir, "content.ts")],
    bundle: true,
    outfile: resolve(distDir, "content.js"),
    format: "iife",
    platform: "browser",
    target: "chrome120",
  }),
  build({
    entryPoints: [resolve(srcDir, "background.ts")],
    bundle: true,
    outfile: resolve(distDir, "background.js"),
    format: "esm",
    platform: "browser",
    target: "chrome120",
  }),
  build({
    entryPoints: [resolve(srcDir, "options.ts")],
    bundle: true,
    outfile: resolve(distDir, "options.js"),
    format: "iife",
    platform: "browser",
    target: "chrome120",
  }),
]);

await Promise.all(
  ["manifest.json", "options.html", "sidebar.css"].map(async (fileName) => {
    const contents = await readFile(resolve(publicDir, fileName));
    await writeFile(resolve(distDir, fileName), contents);
  })
);
