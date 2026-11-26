import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const MO = require("../lib/settings.js");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIB = readFileSync(join(ROOT, "lib", "settings.js"), "utf8");
const BACKGROUND = readFileSync(join(ROOT, "background.js"), "utf8");

function setup(options = {}) {
  const listeners = {};
  const log = {
    data: options.data || {},
    badge: {},
    titles: {},
    sent: [],
    menus: [],
    created: [],
    optionsOpened: 0,
  };
  const slot = (name) => ({
    addListener(fn) {
      listeners[name] = fn;
    },
  });

  const chrome = {
    runtime: {
      onInstalled: slot("runtime.onInstalled"),
      onStartup: slot("runtime.onStartup"),
      onMessage: slot("runtime.onMessage"),
      openOptionsPage() {
        log.optionsOpened += 1;
      },
      getURL(path) {
        return `chrome-extension://test/${path}`;
      },
    },
    commands: { onCommand: slot("commands.onCommand") },
    contextMenus: {
      onClicked: slot("contextMenus.onClicked"),
      removeAll(callback) {
        callback();
      },
      create(item) {
        log.menus.push(item.id);
      },
    },
    storage: {
      local: {
        async get(key) {
          const keys = Array.isArray(key) ? key : [key];
          const out = {};
          for (const item of keys) {
            if (item in log.data) out[item] = JSON.parse(JSON.stringify(log.data[item]));
          }
          return out;
        },
        async set(values) {
          const changes = {};
          for (const [key, value] of Object.entries(values)) {
            log.data[key] = JSON.parse(JSON.stringify(value));
            changes[key] = { newValue: value };
          }
          if (listeners["storage.onChanged"]) listeners["storage.onChanged"](changes, "local");
        },
      },
      onChanged: slot("storage.onChanged"),
    },
    action: {
      async setBadgeText({ tabId, text }) {
        log.badge[tabId] = text;
      },
      async setBadgeBackgroundColor() {},
      async setTitle({ tabId, title }) {
        log.titles[tabId] = title;
      },
    },
    tabs: {
      async query() {
        return options.tabs || [{ id: 7, url: "https://www.ejemplo.com/nota" }];
      },
      async create(info) {
        log.created.push(info);
        return { id: 99 };
      },
      async sendMessage(tabId, message) {
        log.sent.push({ tabId, message });
        return options.tabState || { active: true, engine: "filtro" };
      },
      onActivated: slot("tabs.onActivated"),
      onUpdated: slot("tabs.onUpdated"),
      onRemoved: slot("tabs.onRemoved"),
    },
  };

  const context = vm.createContext({
    chrome,
    console,
    URL,
    setTimeout,
    clearTimeout,
    importScripts() {},
  });
  vm.runInContext(LIB, context);
  vm.runInContext(BACKGROUND, context);

  return { listeners, log, MO: context.MO };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("la instalación guarda los ajustes por defecto", async () => {
  const { listeners, log } = setup();
  await listeners["runtime.onInstalled"]();
  assert.ok(log.data[MO.KEY]);
  assert.equal(log.data[MO.KEY].engine, "auto");
  assert.deepEqual(log.menus, ["mo-site", "mo-pause", "mo-options"]);
});

test("la instalación no pisa ajustes existentes", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings({ brightness: 130, enabled: false }) },
  });
  await listeners["runtime.onInstalled"]();
  assert.equal(log.data[MO.KEY].brightness, 130);
  assert.equal(log.data[MO.KEY].enabled, false);
});

test("el atajo global alterna el interruptor", async () => {
  const { listeners, log } = setup({ data: { [MO.KEY]: MO.normalizeSettings(null) } });
  await listeners["commands.onCommand"]("toggle-global");
  assert.equal(log.data[MO.KEY].enabled, false);
  await listeners["commands.onCommand"]("toggle-global");
  assert.equal(log.data[MO.KEY].enabled, true);
});

test("el atajo por sitio apaga y vuelve a encender", async () => {
  const { listeners, log } = setup({ data: { [MO.KEY]: MO.normalizeSettings(null) } });
  await listeners["commands.onCommand"]("toggle-site");
  assert.equal(log.data[MO.KEY].sites["ejemplo.com"].engine, "apagado");

  await listeners["commands.onCommand"]("toggle-site");
  const rule = log.data[MO.KEY].sites["ejemplo.com"];
  assert.ok(!rule || rule.engine !== "apagado");
  assert.equal(log.data[MO.KEY].enabled, true);
});

test("el atajo por sitio enciende todo si el global está apagado", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings({ enabled: false }) },
  });
  await listeners["commands.onCommand"]("toggle-site");
  assert.equal(log.data[MO.KEY].enabled, true);
  const rule = log.data[MO.KEY].sites["ejemplo.com"];
  assert.ok(!rule || rule.engine !== "apagado");
});

test("el atajo por sitio funciona en archivos locales", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings(null) },
    tabs: [{ id: 11, url: "file:///E:/Temp/apunte.html" }],
  });
  await listeners["commands.onCommand"]("toggle-site");
  assert.equal(log.data[MO.KEY].sites.file.engine, "apagado");

  await listeners["commands.onCommand"]("toggle-site");
  const rule = log.data[MO.KEY].sites.file;
  assert.ok(!rule || rule.engine !== "apagado");
});

test("el atajo por sitio también sirve en archivos PDF", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings(null) },
    tabs: [{ id: 12, url: "file:///E:/Temp/apunte.pdf" }],
  });
  await listeners["commands.onCommand"]("toggle-site");
  assert.equal(log.data[MO.KEY].sites.file.engine, "apagado");
});

test("el atajo por sitio no toca páginas internas", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings(null) },
    tabs: [{ id: 9, url: "chrome://extensions" }],
  });
  await listeners["commands.onCommand"]("toggle-site");
  assert.deepEqual(log.data[MO.KEY].sites, {});
});

test("el menú contextual pausa la pestaña", async () => {
  const { listeners, log } = setup();
  await listeners["contextMenus.onClicked"]({ menuItemId: "mo-pause" }, { id: 7 });
  assert.equal(log.sent[0].tabId, 7);
  assert.equal(log.sent[0].message.type, "mo:pause");
});

test("el menú contextual abre los ajustes", async () => {
  const { listeners, log } = setup();
  await listeners["contextMenus.onClicked"]({ menuItemId: "mo-options" }, { id: 7 });
  assert.equal(log.optionsOpened, 1);
});

test("el estado del content script pinta el badge", async () => {
  const { listeners, log } = setup();
  listeners["runtime.onMessage"](
    { type: "mo:state", state: { active: true, engine: "filtro" } },
    { tab: { id: 7 }, frameId: 0 },
  );
  await settle();
  assert.equal(log.badge[7], "ON");
  assert.match(log.titles[7], /activo/);
});

test("ignora el estado de un iframe", async () => {
  const { listeners, log } = setup();
  listeners["runtime.onMessage"](
    { type: "mo:state", state: { active: true } },
    { tab: { id: 7 }, frameId: 2 },
  );
  await settle();
  assert.equal(log.badge[7], undefined);
});

test("al recargar la pestaña se limpia el badge", async () => {
  const { listeners, log } = setup();
  listeners["runtime.onMessage"](
    { type: "mo:state", state: { active: true } },
    { tab: { id: 7 }, frameId: 0 },
  );
  await settle();
  listeners["tabs.onUpdated"](7, { status: "loading" });
  await settle();
  assert.equal(log.badge[7], "");
});

test("al activar una pestaña pregunta su estado", async () => {
  const { listeners, log } = setup();
  listeners["tabs.onActivated"]({ tabId: 7 });
  await settle();
  assert.equal(log.sent[0].message.type, "mo:hello");
});

test("permite un sitio desde la pantalla de bloqueo", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings(null) },
  });
  let reply = null;
  const keep = listeners["runtime.onMessage"](
    { type: "mo:allow-host" },
    { tab: { id: 7, url: "https://m.facebook.com/inicio" } },
    (value) => {
      reply = value;
    },
  );
  assert.equal(keep, true);
  await settle();
  assert.equal(reply.ok, true);
  assert.ok(log.data[MO.KEY].blocker.exceptions.includes("m.facebook.com"));
});

test("no permite un sitio sin dominio http", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings(null) },
  });
  let reply = null;
  listeners["runtime.onMessage"](
    { type: "mo:allow-host" },
    { tab: { id: 9, url: "chrome://extensions" } },
    (value) => {
      reply = value;
    },
  );
  await settle();
  assert.equal(reply.ok, false);
  assert.deepEqual(log.data[MO.KEY].blocker.exceptions, []);
});

test("volver a bloquear quita la excepción padre", async () => {
  const base = MO.normalizeSettings({
    blocker: { exceptions: ["facebook.com", "docs.google.com"] },
  });
  const { listeners, log } = setup({ data: { [MO.KEY]: base } });
  await new Promise((resolve) => {
    listeners["runtime.onMessage"](
      { type: "mo:block-host" },
      { tab: { id: 7, url: "https://m.facebook.com/inicio" } },
      resolve,
    );
  });
  assert.deepEqual(log.data[MO.KEY].blocker.exceptions, ["docs.google.com"]);
});

test("la pantalla de bloqueo puede apagar el bloqueo", async () => {
  const { listeners, log } = setup({
    data: { [MO.KEY]: MO.normalizeSettings(null) },
  });
  await new Promise((resolve) => {
    listeners["runtime.onMessage"]({ type: "mo:blocker-off" }, {}, resolve);
  });
  assert.equal(log.data[MO.KEY].blocker.enabled, false);
});

test("abre los ajustes en la sección de bloqueo", async () => {
  const { listeners, log } = setup();
  let reply = null;
  listeners["runtime.onMessage"](
    { type: "mo:open-options", hash: "bloqueo" },
    {},
    (value) => {
      reply = value;
    },
  );
  await settle();
  assert.equal(reply.ok, true);
  assert.equal(log.created[0].url, "chrome-extension://test/options/options.html#bloqueo");
});
