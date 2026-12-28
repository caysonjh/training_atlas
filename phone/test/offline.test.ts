import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { stampServiceWorker } from "../build/offline";

function build(script: string) {
  const folder = mkdtempSync(join(tmpdir(), "atlas-"));
  mkdirSync(join(folder, "assets"));
  writeFileSync(join(folder, "index.html"), "<html>");
  writeFileSync(join(folder, "_headers"), "/*");
  writeFileSync(join(folder, "assets/index-a.js"), script);
  cpSync(new URL("../public/sw.js", import.meta.url), join(folder, "sw.js"));
  stampServiceWorker(folder);
  const worker = readFileSync(join(folder, "sw.js"), "utf8");
  return {
    version: /const VERSION = "(.+)";/.exec(worker)![1],
    files: JSON.parse(/const FILES = (.+);/.exec(worker)![1]) as string[],
  };
}

test("the service worker lists every file of the version", () => {
  expect(build("one").files).toEqual(["./assets/index-a.js", "./"]);
});

test("the version changes only when a file does", () => {
  expect(build("one").version).toBe(build("one").version);
  expect(build("one").version).not.toBe(build("two").version);
});
