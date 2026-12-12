import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

test("solo se inyecta en Instagram y no pide host permissions", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.equal(manifest.content_scripts.length, 1);
  for (const pattern of manifest.content_scripts[0].matches) {
    assert.match(pattern, /^https:\/\/(www\.)?instagram\.com\/\*$/);
  }
});

test("las librerías cargan antes de la barra y del arranque", () => {
  const js = manifest.content_scripts[0].js;
  for (const lib of ["lib/format.js", "lib/geometry.js", "lib/settings.js"]) {
    assert.ok(js.includes(lib), lib);
  }
  assert.ok(js.indexOf("lib/settings.js") < js.indexOf("content/bar.js"));
  assert.ok(js.indexOf("lib/format.js") < js.indexOf("content/boot.js"));
  assert.equal(js[js.length - 1], "content/boot.js");
});

test("no depende de las clases generadas por Instagram", () => {
  for (const file of ["content/boot.js", "content/bar.js"]) {
    const source = readFileSync(join(ROOT, file), "utf8");
    assert.doesNotMatch(source, /x1lliihq|x5yr21d|x1n2onr6|x1ey2m1c/);
    assert.doesNotMatch(source, /querySelector(All)?\(["'][.#]?x[0-9]/);
  }
});

test("la barra usa Shadow DOM y no envuelve al video", () => {
  const bar = readFileSync(join(ROOT, "content", "bar.js"), "utf8");
  assert.match(bar, /attachShadow/);
  assert.doesNotMatch(bar, /insertBefore|replaceChild/);
  assert.doesNotMatch(bar, /appendChild\(video\)/);
  const boot = readFileSync(join(ROOT, "content", "boot.js"), "utf8");
  assert.match(boot, /position:fixed/);
  assert.match(boot, /pointer-events:none/);
});

test("el popup carga los ajustes antes que su propio script", () => {
  const html = readFileSync(join(ROOT, "popup", "popup.html"), "utf8");
  const settings = html.indexOf("../lib/settings.js");
  const popup = html.indexOf("popup.js");
  assert.ok(settings > -1 && popup > settings);
});
