import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(ROOT, "plugins", "registry.js"), "utf8");
const registry = new Function(
  "globalThis",
  "self",
  `${source}\n;return globalThis.PFPlugins;`,
)({}, {});
const plugins = registry.list();

test("el catálogo expone PFPlugins", () => {
  assert.equal(typeof registry.forHost, "function");
  assert.ok(plugins.length >= 1);
});

test("cada plugin tiene id, host, CSS y JS", () => {
  const ids = new Set();
  for (const plugin of plugins) {
    assert.ok(plugin.id, "falta id");
    assert.equal(ids.has(plugin.id), false, `id repetido: ${plugin.id}`);
    ids.add(plugin.id);
    assert.ok(plugin.host, `falta host en ${plugin.id}`);
    assert.ok(plugin.name, `falta nombre en ${plugin.id}`);
    assert.ok(plugin.description, `falta descripción en ${plugin.id}`);
    assert.equal(existsSync(join(ROOT, "plugins", plugin.id, plugin.style)), true);
    assert.equal(existsSync(join(ROOT, "plugins", plugin.id, plugin.script)), true);
  }
});

test("el modo cine aplica a youtube.com y a www.youtube.com", () => {
  assert.equal(registry.forHost("youtube.com").length, 1);
  assert.equal(registry.forHost("www.youtube.com").length, 1);
  assert.equal(registry.forHost("WWW.YouTube.com").length, 1);
});

test("no aplica a otros hosts ni a subdominios sin permiso", () => {
  assert.equal(registry.forHost("music.youtube.com").length, 0);
  assert.equal(registry.forHost("example.com").length, 0);
  assert.equal(registry.forHost("").length, 0);
});

test("el modo cine solo corre en /watch", () => {
  assert.equal(registry.pathMatches("/watch", "/watch"), true);
  assert.equal(registry.pathMatches("/watch", "/watch/"), true);
  assert.equal(registry.pathMatches("/watch", "/watch/abc"), true);
  assert.equal(registry.pathMatches("/watch", "/"), false);
  assert.equal(registry.pathMatches("/watch", "/watchlater"), false);
  assert.equal(registry.pathMatches(null, "/cualquiera"), true);
});
