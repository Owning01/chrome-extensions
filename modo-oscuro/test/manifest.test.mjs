import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("el manifiesto inyecta también en archivos locales", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
  assert.ok(manifest.host_permissions.includes("file:///*"));
  assert.ok(manifest.content_scripts[0].matches.includes("file:///*"));
});

test("el content script usa la clave file y el protocolo file", () => {
  const boot = readFileSync(join(ROOT, "content", "boot.js"), "utf8");
  assert.match(boot, /"file:"/);
  assert.match(boot, /MO\.hostFromUrl\(location\.href\)/);
});

test("el content script oscurece solo la hoja del PDF", () => {
  const boot = readFileSync(join(ROOT, "content", "boot.js"), "utf8");
  assert.match(boot, /MO\.isPdfUrl\(location\.href\)/);
  assert.match(boot, /backdrop-filter:grayscale\(1\) url\(#moPdfLut\)/);
  assert.match(boot, /setPdfOverlay\(active, cfg\)/);
});
