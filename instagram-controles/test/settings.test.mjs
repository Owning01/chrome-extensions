import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const S = require("../lib/settings.js");

function fakeArea(initial) {
  const data = Object.assign({}, initial);
  return {
    data,
    async get(key) {
      return { [key]: data[key] };
    },
    async set(patch) {
      Object.assign(data, patch);
    },
  };
}

test("los valores por defecto son conservadores", () => {
  const settings = S.normalize(null);
  assert.equal(settings.enabled, true);
  assert.equal(settings.alwaysVisible, false);
  assert.equal(settings.volume, 0.6);
  assert.equal(settings.rate, 1);
});

test("normaliza valores raros sin romperse", () => {
  assert.equal(S.normalize({ enabled: false }).enabled, false);
  assert.equal(S.normalize({ enabled: "no" }).enabled, true);
  assert.equal(S.normalize({ alwaysVisible: "sí" }).alwaysVisible, false);
  assert.equal(S.normalize({ alwaysVisible: true }).alwaysVisible, true);
  assert.equal(S.normalize({ volume: 9 }).volume, 1);
  assert.equal(S.normalize({ volume: -2 }).volume, 0);
  assert.equal(S.normalize({ volume: "0.25" }).volume, 0.25);
  assert.equal(S.normalize({ volume: "x" }).volume, 0.6);
  assert.equal(S.normalize({ volume: null }).volume, 0.6);
  assert.equal(S.normalize({ rate: 1.5 }).rate, 1.5);
  assert.equal(S.normalize({ rate: 1.3 }).rate, 1);
  assert.equal(S.normalize({ rate: "2" }).rate, 2);
});

test("cualquier entrada produce ajustes válidos", () => {
  for (const value of [null, undefined, 5, "x", [], {}, { volume: "a" }]) {
    const settings = S.normalize(value);
    assert.equal(typeof settings.enabled, "boolean");
    assert.equal(typeof settings.alwaysVisible, "boolean");
    assert.ok(settings.volume >= 0 && settings.volume <= 1);
    assert.ok(S.RATES.includes(settings.rate));
  }
});

test("lee, guarda y mezcla sobre el área de storage", async () => {
  const area = fakeArea();
  const loaded = await S.load(area);
  assert.equal(loaded.enabled, true);

  await S.save(area, {
    enabled: false,
    alwaysVisible: true,
    volume: 0.2,
    rate: 1.25,
  });
  const stored = area.data[S.KEY];
  assert.equal(stored.version, S.VERSION);
  assert.equal(stored.enabled, false);

  const updated = await S.update(area, { alwaysVisible: false });
  assert.equal(updated.enabled, false);
  assert.equal(updated.alwaysVisible, false);
  assert.equal(updated.volume, 0.2);
  assert.equal(updated.rate, 1.25);
  assert.equal(area.data[S.KEY].alwaysVisible, false);
});

test("sin storage o con errores devuelve los valores por defecto", async () => {
  assert.equal((await S.load(null)).enabled, true);
  const broken = {
    async get() {
      throw new Error("sin permisos");
    },
  };
  assert.equal((await S.load(broken)).enabled, true);
});
