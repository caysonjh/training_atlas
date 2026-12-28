import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/** Not fetched by the app: Cloudflare reads _headers, and the browser looks after sw.js itself. */
const NOT_SAVED = new Set(["_headers", "sw.js"]);

/** Tells the service worker which files make up this version, so that it can save all of them together. */
export function stampServiceWorker(folder: string) {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1).replaceAll("\\", "/"))
    .sort();
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update(readFileSync(join(folder, file)));
  const saved = files.filter((file) => !NOT_SAVED.has(file)).map((file) => (file === "index.html" ? "./" : `./${file}`));

  const path = join(folder, "sw.js");
  const source = readFileSync(path, "utf8");
  const stamped = source
    .replace('const VERSION = "dev";', () => `const VERSION = ${JSON.stringify(hash.digest("hex").slice(0, 12))};`)
    .replace("const FILES = [];", () => `const FILES = ${JSON.stringify(saved)};`);
  if (stamped.includes('VERSION = "dev"') || stamped.includes("FILES = [];")) throw new Error("sw.js has no place for its file list");
  writeFileSync(path, stamped);
}

export function offline(): Plugin {
  let folder = "";
  return {
    name: "atlas-offline",
    apply: "build",
    configResolved: (config) => void (folder = join(config.root, config.build.outDir)),
    closeBundle: () => stampServiceWorker(folder),
  };
}
