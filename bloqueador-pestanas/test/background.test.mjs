// Test de la logica de background.js (MV3 service worker) con stubs de chrome.
// Cubre las decisiones clave:
//  - una pestana abierta por la persona (boton "+" / Ctrl+T) NO tiene openerTabId, asi que
//    queda abierta;
//  - una pestana abierta por un sitio bloqueado se cierra y devuelve el foco;
//  - con el sitio en pausa no se cierra nada;
//  - lo que la persona pide (Ctrl+click) se abre SIN opener, asi que el bloqueo la deja pasar;
//  - los contadores y el historial no se pisan.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(new URL("../background.js", import.meta.url), "utf8");
const tick = () => new Promise((r) => setTimeout(r, 0));

function makeHarness({ blocked = ["pelispedia.mov"], tabs = [], granted = [], activeUrl = "" } = {}) {
  const state = {
    blocked: [...blocked],
    granted: [...granted],
    removed: [],
    activated: [],
    created: [],
    count: 0,
    blockedClicks: 0,
    history: [],
    pauses: {},
    registered: [],
    injected: [],
    syncReads: 0,
    sessionRules: [],
    badge: "",
    notifications: [],
    session: {},
  };
  const listeners = { message: null, command: null, storageChanged: null, installed: null, startup: null };
  const tabMap = new Map(tabs.map((t) => [t.id, t]));

  const localData = () => ({
    count: state.count,
    blockedClicks: state.blockedClicks,
    history: state.history,
    pauses: state.pauses,
  });

  const chrome = {
    tabs: {
      onCreated: { addListener: (fn) => (listeners.created = fn) },
      get: async (id) => {
        const tab = tabMap.get(id);
        if (!tab) throw new Error(`no existe la pestana ${id}`);
        return tab;
      },
      update: async (id, props) => {
        state.activated.push({ id, ...props });
        return {};
      },
      remove: async (id) => {
        state.removed.push(id);
        tabMap.delete(id);
      },
      create: async (props) => {
        state.created.push(props);
        const id = 500 + state.created.length;
        tabMap.set(id, { id, url: props.url, windowId: props.windowId ?? 1, index: props.index ?? 0 });
        return { id, ...props };
      },
      query: async (query = {}) => {
        if (query.url) {
          // El patrón viene como "esquema://dominio/*": se compara de forma simple.
          const wanted = String(query.url).replace(/\*/g, "");
          return [...tabMap.values()].filter((t) => (t.url || "").includes(wanted.replace(/\/\*$/, "")));
        }
        if (activeUrl) return [{ id: 1, url: activeUrl, windowId: 1, index: 0 }];
        return [...tabMap.values()];
      },
      sendMessage: async (tabId, payload) => {
        state.notifications.push({ tabId, payload });
      },
    },
    storage: {
      sync: {
        get: async (defaults = {}) => {
          state.syncReads += 1;
          return { ...defaults, blocked: [...state.blocked] };
        },
        set: async (obj) => {
          if (Array.isArray(obj.blocked)) state.blocked = [...obj.blocked];
        },
      },
      local: {
        get: async (keys) => {
          const data = localData();
          if (typeof keys === "string") return { [keys]: data[keys] };
          if (Array.isArray(keys)) {
            const out = {};
            for (const key of keys) out[key] = data[key];
            return out;
          }
          return data;
        },
        set: async (obj) => {
          if ("count" in obj) state.count = obj.count;
          if ("blockedClicks" in obj) state.blockedClicks = obj.blockedClicks;
          if ("history" in obj) state.history = obj.history;
          if ("pauses" in obj) state.pauses = obj.pauses;
        },
      },
      session: {
        get: async () => ({ ...state.session }),
        set: async (obj) => Object.assign(state.session, obj),
        remove: async (key) => {
          delete state.session[key];
        },
      },
      onChanged: { addListener: (fn) => (listeners.storageChanged = fn) },
    },
    permissions: {
      getAll: async () => ({ origins: [...state.granted] }),
    },
    scripting: {
      registerContentScripts: async (scripts) => {
        state.registered = scripts;
      },
      unregisterContentScripts: async () => {
        state.registered = [];
      },
      executeScript: async (details) => {
        state.injected.push(details);
      },
    },
    declarativeNetRequest: {
      getSessionRules: async () => state.sessionRules,
      updateSessionRules: async ({ addRules = [], removeRuleIds = [] }) => {
        state.sessionRules = state.sessionRules
          .filter((r) => !removeRuleIds.includes(r.id))
          .concat(addRules);
      },
    },
    action: {
      setBadgeText: async ({ text }) => {
        state.badge = text;
      },
      setBadgeBackgroundColor: async () => {},
    },
    runtime: {
      onMessage: { addListener: (fn) => (listeners.message = fn) },
      onInstalled: { addListener: (fn) => (listeners.installed = fn) },
      onStartup: { addListener: (fn) => (listeners.startup = fn) },
    },
    commands: {
      onCommand: { addListener: (fn) => (listeners.command = fn) },
    },
  };

  new Function("chrome", SOURCE)(chrome);

  return {
    state,
    listeners,
    // Simula un cambio de la lista de sitios bloqueados.
    async changeBlocked(next) {
      state.blocked = [...next];
      listeners.storageChanged?.({ blocked: { newValue: [...next] } }, "sync");
      await tick();
    },
    // Manda un mensaje del content script al service worker.
    async send(message, sender = { tab: { id: 1, url: "https://pelispedia.mov/pelicula/abc", windowId: 1, index: 0 } }) {
      let response;
      listeners.message?.(message, sender, (value) => (response = value));
      await tick();
      return response;
    },
    async fireCreated(tab) {
      await listeners.created?.(tab);
      await tick();
    },
  };
}

test("permite la pestana que abre la persona con el boton '+' de Chrome", async () => {
  // El boton "+" / Ctrl+T crean la pestana desde la interfaz del navegador:
  // no hay pestana que la abrio, asi que no viene openerTabId.
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://pelispedia.mov/pelicula/abc" }],
  });
  await h.fireCreated({ id: 99, url: "chrome://newtab" });
  assert.deepEqual(h.state.removed, [], "no cierra la pestana del usuario");
  assert.deepEqual(h.state.activated, [], "no mueve el foco");
  assert.equal(h.state.count, 0, "no cuenta como popup bloqueado");
});

test("cierra la pestana que abre un sitio bloqueado y devuelve el foco", async () => {
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://pelispedia.mov/pelicula/abc" }],
  });
  await h.fireCreated({ id: 99, openerTabId: 7, url: "https://ads.example/promo" });
  assert.deepEqual(h.state.removed, [99], "cierra la pestana del popup");
  assert.deepEqual(h.state.activated, [{ id: 7, active: true }], "vuelve al sitio original");
  assert.equal(h.state.count, 1, "cuenta el popup bloqueado");
  assert.equal(h.state.history[0].kind, "tab");
  assert.equal(h.state.history[0].url, "https://ads.example/promo");
});

test("no cierra la pestana si el sitio que la abrio no esta bloqueado", async () => {
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://ejemplo.com/pagina" }],
  });
  await h.fireCreated({ id: 99, openerTabId: 7, url: "https://ejemplo.com/otra" });
  assert.deepEqual(h.state.removed, [], "deja la pestana abierta");
  assert.equal(h.state.count, 0);
});

test("no cierra nada si el sitio que abrio la pestana ya no existe", async () => {
  const h = makeHarness({ tabs: [] });
  await h.fireCreated({ id: 99, openerTabId: 7, url: "https://ads.example/promo" });
  assert.deepEqual(h.state.removed, []);
  assert.equal(h.state.count, 0);
});

test("no cierra la pestana del boton '+' aunque tenga origen", async () => {
  // Chrome le pone como origen la pestana que estaba activa. La pestana del boton "+"
  // es una pagina de nueva pestana: es la persona, no el sitio.
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://unificadoc.web.app/pelicula" }],
  });
  await h.fireCreated({ id: 99, openerTabId: 7, url: "chrome://newtab/", pendingUrl: "chrome://newtab/" });
  assert.deepEqual(h.state.removed, [], "la pestana del usuario queda abierta");
  assert.equal(h.state.count, 0);
  assert.deepEqual(h.state.history, []);
});

test("no cierra una pestana sin URL recien creada", async () => {
  // Un click sobre un link crea la pestaña con la URL todavía vacía: se espera a que
  // aparezca. La del botón "+" siempre trae "chrome://newtab", así que no se confunde.
  const h = makeHarness({
    blocked: ["unificadoc.web.app"],
    tabs: [
      { id: 7, url: "https://unificadoc.web.app/pelicula" },
      { id: 99, url: "https://ads.example/promo", openerTabId: 7 },
    ],
  });
  await h.fireCreated({ id: 99, openerTabId: 7, url: "", pendingUrl: "" });
  assert.deepEqual(h.state.removed, [99], "la URL aparece después y se cierra como popup");
  assert.equal(h.state.count, 1);
});

test("busca el opener en la pestana cuando el evento no lo trae", async () => {
  // Chrome no trae openerTabId en el evento cuando la pestaña la creó una extensión.
  const h = makeHarness({
    tabs: [
      { id: 7, url: "https://pelispedia.mov/pelicula/abc" },
      { id: 99, url: "https://ads.example/promo", openerTabId: 7 },
    ],
  });
  await h.fireCreated({ id: 99, url: "https://ads.example/promo" });
  assert.deepEqual(h.state.removed, [99], "consulta la pestana y encuentra el opener");
  assert.equal(h.state.count, 1);
});

test("con el sitio en pausa no cierra la pestana", async () => {
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://pelispedia.mov/pelicula/abc" }],
  });
  h.state.pauses = { "pelispedia.mov": Date.now() + 60_000 };
  await h.fireCreated({ id: 99, openerTabId: 7, url: "https://ads.example/promo" });
  assert.deepEqual(h.state.removed, [], "la pausa deja pasar los popups");
  assert.equal(h.state.count, 0);
});

test("el clic del usuario abre la pestana sin opener, asi que no se cierra", async () => {
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://pelispedia.mov/pelicula/abc" }],
  });
  await h.send(
    { type: "BP_OPEN_TAB", url: "https://ejemplo.com/articulo", background: true },
    { tab: { id: 7, url: "https://pelispedia.mov/pelicula/abc", windowId: 1, index: 0 } },
  );
  assert.equal(h.state.created.length, 1, "abre la pestana");
  assert.equal(h.state.created[0].url, "https://ejemplo.com/articulo");
  assert.equal(h.state.created[0].active, false, "ctrl+click abre en segundo plano");
  assert.equal(h.state.created[0].openerTabId, undefined, "sin opener: el bloqueo la deja pasar");

  // La pestaña creada llega a onCreated sin opener: tiene que quedar abierta.
  await h.fireCreated({ id: h.state.created[0].id ? 501 : 501, url: "https://ejemplo.com/articulo" });
  assert.deepEqual(h.state.removed, []);
  assert.equal(h.state.count, 0);
});

test("el bloqueo preventivo cuenta el click y lo deja en el historial", async () => {
  const h = makeHarness();
  await h.send({ type: "BP_BLOCKED", url: "https://ads.example/promo" });
  assert.equal(h.state.blockedClicks, 1, "cuenta el click bloqueado");
  assert.equal(h.state.history[0].kind, "click");
  assert.equal(h.state.history[0].url, "https://ads.example/promo");
});

test("dos popups a la vez no se pisan el contador", async () => {
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://pelispedia.mov/pelicula/abc" }],
  });
  await Promise.all([
    h.fireCreated({ id: 99, openerTabId: 7, url: "https://ads.example/a" }),
    h.fireCreated({ id: 100, openerTabId: 7, url: "https://ads.example/b" }),
  ]);
  assert.equal(h.state.count, 2, "los dos incrementos quedan");
  assert.equal(h.state.history.length, 2);
});

test("registra el content script solo para los dominios con permiso", async () => {
  const h = makeHarness({
    blocked: ["pelispedia.mov", "otro.example"],
    granted: ["*://pelispedia.mov/*"],
  });
  await h.changeBlocked(["pelispedia.mov", "otro.example"]);
  assert.equal(h.state.registered.length, 2, "el content script y el guardián del mundo principal");
  assert.deepEqual(h.state.registered[0].matches, ["*://pelispedia.mov/*"]);
  assert.deepEqual(h.state.registered[0].js, ["content.js", "autonext.js"]);
});

test("un permiso amplio cubre todos los sitios de la lista", async () => {
  // El caso real: el usuario tiene "acceso a todos los sitios" en chrome://extensions.
  // Comparar el patrón exacto dejaba al sitio sin content script.
  const h = makeHarness({
    blocked: ["pelispedia.mov", "unificadoc.web.app"],
    granted: ["*://*/*"],
  });
  await h.changeBlocked(["pelispedia.mov", "unificadoc.web.app"]);
  assert.equal(h.state.registered.length, 2);
  assert.deepEqual(h.state.registered[0].matches, [
    "*://pelispedia.mov/*",
    "*://unificadoc.web.app/*",
  ]);
});

test("la lista de sitios se cachea: el cierre no depende del sync", async () => {
  // Si cada pestaña nueva leyera storage.sync, un servicio de sincronización lento
  // haría que los popups tarden mucho en cerrarse.
  const h = makeHarness({
    tabs: [{ id: 7, url: "https://pelispedia.mov/pelicula/abc" }],
  });
  await h.fireCreated({ id: 99, openerTabId: 7, url: "https://ads.example/a" });
  const llamadas = h.state.syncReads;
  await h.fireCreated({ id: 100, openerTabId: 7, url: "https://ads.example/b" });
  assert.equal(h.state.syncReads, llamadas, "la segunda pestaña no vuelve a leer storage.sync");
});

test("el estado dice que sitios están cubiertos", async () => {
  const h = makeHarness({
    blocked: ["pelispedia.mov", "otro.example"],
    granted: ["*://*/*"],
  });
  const res = await h.send({ type: "BP_STATE" });
  assert.deepEqual(res.covered, { "pelispedia.mov": true, "otro.example": true });
});

test("dar permiso y avisar vuelve a registrar el content script", async () => {
  const h = makeHarness({ blocked: ["unificadoc.web.app"], granted: [] });
  await h.changeBlocked(["unificadoc.web.app"]);
  assert.deepEqual(h.state.registered, [], "sin permiso no hay content script");

  h.state.granted = ["*://unificadoc.web.app/*"];
  await h.send({ type: "BP_RESYNC" });
  await tick();
  assert.equal(h.state.registered.length, 2, "vuelve a registrar tras el permiso");
  assert.deepEqual(h.state.registered[0].matches, ["*://unificadoc.web.app/*"]);
});

test("inyecta el content script en las pestanas que ya estaban abiertas", async () => {
  const h = makeHarness({
    blocked: ["unificadoc.web.app"],
    granted: ["*://*/*"],
    tabs: [{ id: 7, url: "https://unificadoc.web.app/pelicula" }],
  });
  await h.changeBlocked(["unificadoc.web.app"]);
  assert.ok(h.state.injected.length >= 2, "inyecta el content script y el guardián");
  const ultimo = h.state.injected[h.state.injected.length - 1];
  assert.equal(ultimo.target.tabId, 7);
  assert.deepEqual(ultimo.files, ["page-guard.js"]);
  assert.equal(ultimo.world, "MAIN", "el guardián va en el mundo principal");
});

test("las reglas de red se limitan a los sitios bloqueados", async () => {
  const h = makeHarness({ blocked: ["pelispedia.mov"] });
  await h.changeBlocked(["pelispedia.mov"]);
  assert.equal(h.state.sessionRules.length, 1);
  assert.deepEqual(h.state.sessionRules[0].condition.initiatorDomains, ["pelispedia.mov"]);
  assert.ok(h.state.sessionRules[0].condition.requestDomains.length > 0);
  assert.equal(h.state.sessionRules[0].action.type, "block");
});

test("el atajo pausa y reanuda el sitio actual", async () => {
  const h = makeHarness({ activeUrl: "https://pelispedia.mov/pelicula/abc" });
  await h.listeners.command("toggle-pause");
  await tick();
  assert.ok(h.state.pauses["pelispedia.mov"] > Date.now(), "queda en pausa");
  assert.equal(h.state.badge, "II", "el badge avisa que está pausado");

  await h.listeners.command("toggle-pause");
  await tick();
  assert.equal(h.state.pauses["pelispedia.mov"], undefined, "vuelve a bloquear");
  assert.equal(h.state.badge, "");
});
