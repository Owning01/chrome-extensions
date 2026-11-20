// Test de la lógica de autonext.js con un DOM mínimo (sin dependencias).
// Se carga el archivo real en un sandbox con stubs de window/document/chrome y se
// comprueban las guardas: mismo sitio, capítulo distinto, botón equivocado, sin bucle.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const SOURCE = readFileSync(new URL("../autonext.js", import.meta.url), "utf8");

const CURRENT_URL = "https://pelispedia.mov/pelicula/abc/capitulo-1";

function makeEl({ tag = "A", attrs = {}, text = "", href = "", disabled = false } = {}) {
  const classes = attrs.class || "";
  const el = {
    tagName: tag,
    className: classes,
    id: attrs.id || "",
    textContent: text,
    disabled,
    isConnected: true,
    style: {},
    dataset: {},
    children: [],
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
  };
  Object.assign(el.dataset, attrs.dataset || {});
  if (href) el.dataset.href = href;
  return el;
}

function makeHarness({ config = {}, video = {}, querySelectorAll, querySelector = () => null } = {}) {
  const assigned = [];
  const listeners = { video: new Map(), message: [], storage: [] };
  const elements = new Map();

  const videoEl = {
    tagName: "VIDEO",
    isConnected: true,
    duration: video.duration ?? 1200,
    currentTime: video.currentTime ?? 1198,
    addEventListener: (type, fn) => listeners.video.set(type, fn),
  };
  if (video.has === false) videoEl.addEventListener = () => {};

  const document = {
    documentElement: null, // se completa abajo: en una pagina real tambien lista <video>
    visibilityState: "visible",
    querySelectorAll: (selector) => {
      if (selector === "video") return video.has === false ? [] : [videoEl];
      if (selector === "a, button") return querySelectorAll("__all") || [];
      return querySelectorAll(selector) || [];
    },
    querySelector,
    addEventListener: () => {},
  };
  document.documentElement = {
    nodeType: 1,
    attrs: {},
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
    querySelectorAll: (selector) => document.querySelectorAll(selector),
  };

  const window = {
    top: null,
    postMessage: () => {},
    addEventListener: (type, fn) => listeners[type]?.push?.(fn),
  };
  window.top = window;
  window.window = window;
  const session = new Map();

  const sandbox = {
    window,
    document,
    location: {
      href: CURRENT_URL,
      origin: "https://pelispedia.mov",
      hostname: "pelispedia.mov",
      protocol: "https:",
      pathname: "/pelicula/abc/capitulo-1",
      search: "",
      assign: (href) => assigned.push(href),
    },
    sessionStorage: {
      getItem: (k) => (session.has(k) ? session.get(k) : null),
      setItem: (k, v) => session.set(k, v),
    },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    URL,
    Number,
    Math,
    String,
    Array,
    JSON,
    Set,
    Object,
    Boolean,
    RegExp,
    Date,
    chrome: {
      storage: {
        sync: { get: async () => ({ blocked: ["pelispedia.mov"], ...config }) },
        local: { get: async () => ({}), set: async () => {} },
      },
      runtime: { onMessage: { addListener: (fn) => { sandbox.__onMessage = fn; } } },
    },
    __assigned: assigned,
    __listeners: listeners,
    __videoEl: videoEl,
    __elements: elements,
  };
  sandbox.globalThis = sandbox;
  return sandbox;
}

function runAutonext(sandbox) {
  const fn = new Function(
    "window", "document", "location", "sessionStorage", "MutationObserver", "chrome",
    "URL", "Number", "Math", "String", "Array", "JSON", "Set", "Object", "Boolean",
    "RegExp", "Date", "setTimeout", "clearTimeout",
    SOURCE,
  );
  fn(
    sandbox.window, sandbox.document, sandbox.location, sandbox.sessionStorage,
    sandbox.MutationObserver, sandbox.chrome, URL, Number, Math, String, Array, JSON,
    Set, Object, Boolean, RegExp, Date, setTimeout, clearTimeout,
  );
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("cuando el video termina, avanza al capitulo siguiente por texto", async () => {
  const next = makeEl({ text: "Siguiente", href: "/pelicula/abc/capitulo-2" });
  const sandbox = makeHarness({
    querySelectorAll: (sel) => (sel === "__all" ? [next] : []),
    config: { autoNextDelayMs: 0 },
  });
  runAutonext(sandbox);
  await wait(50);
  sandbox.__listeners.video.get("ended")({ target: sandbox.__videoEl });
  await wait(400);
  assert.deepEqual(sandbox.__assigned, ["https://pelispedia.mov/pelicula/abc/capitulo-2"]);
});

test("ignora un final que no es un capitulo (anuncio o error)", async () => {
  const next = makeEl({ text: "Siguiente", href: "/pelicula/abc/capitulo-2" });
  const sandbox = makeHarness({
    querySelectorAll: (sel) => (sel === "__all" ? [next] : []),
    video: { duration: 4, currentTime: 4 },
    config: { autoNextDelayMs: 0 },
  });
  runAutonext(sandbox);
  await wait(50);
  sandbox.__listeners.video.get("ended")({ target: sandbox.__videoEl });
  await wait(400);
  assert.deepEqual(sandbox.__assigned, [], "no avanza con un video de 4 segundos");
});

test("ignora un final sin avance real (currentTime 0)", async () => {
  const next = makeEl({ text: "Siguiente", href: "/pelicula/abc/capitulo-2" });
  const sandbox = makeHarness({
    querySelectorAll: (sel) => (sel === "__all" ? [next] : []),
    video: { currentTime: 0 },
    config: { autoNextDelayMs: 0 },
  });
  runAutonext(sandbox);
  await wait(50);
  sandbox.__listeners.video.get("ended")({ target: sandbox.__videoEl });
  await wait(400);
  assert.deepEqual(sandbox.__assigned, []);
});

test("no avanza si el boton apunta al mismo capitulo, a atras o a otro sitio", async () => {
  const casos = [
    { nombre: "mismo capitulo", el: makeEl({ text: "Siguiente", href: "/pelicula/abc/capitulo-1" }) },
    { nombre: "anterior", el: makeEl({ text: "Anterior", href: "/pelicula/abc/capitulo-0" }) },
    { nombre: "otro dominio", el: makeEl({ text: "Siguiente", href: "https://otro.example/capitulo-2" }) },
    { nombre: "hash vacio", el: makeEl({ text: "Siguiente", href: "#" }) },
    { nombre: "javascript", el: makeEl({ text: "Siguiente", href: "javascript:void(0)" }) },
    { nombre: "deshabilitado", el: makeEl({ text: "Siguiente", href: "/c2", disabled: true }) },
  ];
  for (const caso of casos) {
    const sandbox = makeHarness({
      querySelectorAll: (sel) => (sel === "__all" ? [caso.el] : []),
      config: { autoNextDelayMs: 0 },
    });
    runAutonext(sandbox);
    await wait(50);
    sandbox.__listeners.video.get("ended")({ target: sandbox.__videoEl });
    await wait(400);
    assert.deepEqual(sandbox.__assigned, [], `no avanza: ${caso.nombre}`);
  }
});

test("no entra en bucle: dos finales seguidos solo avanzan una vez", async () => {
  const next = makeEl({ text: "Siguiente", href: "/pelicula/abc/capitulo-2" });
  const sandbox = makeHarness({
    querySelectorAll: (sel) => (sel === "__all" ? [next] : []),
    config: { autoNextDelayMs: 0 },
  });
  runAutonext(sandbox);
  await wait(50);
  const onEnded = sandbox.__listeners.video.get("ended");
  onEnded({ target: sandbox.__videoEl });
  await wait(400);
  onEnded({ target: sandbox.__videoEl });
  await wait(400);
  assert.equal(sandbox.__assigned.length, 1, "el segundo final no vuelve a navegar");
});

test("usa el selector configurado y respeta el orden de estrategias", async () => {
  const byText = makeEl({ text: "Siguiente", href: "/c-por-texto" });
  const bySelector = makeEl({ attrs: { class: "btn-next" }, href: "/c-por-selector" });
  const sandbox = makeHarness({
    querySelectorAll: (sel) => {
      if (sel === "__all") return [byText];
      if (sel === ".mi-selector") return [bySelector];
      return [];
    },
    config: { autoNextDelayMs: 0, autoNextSelector: ".mi-selector" },
  });
  runAutonext(sandbox);
  await wait(50);
  sandbox.__listeners.video.get("ended")({ target: sandbox.__videoEl });
  await wait(400);
  // El selector configurado tiene prioridad sobre la deteccion por texto.
  assert.deepEqual(sandbox.__assigned, ["https://pelispedia.mov/c-por-selector"]);
});

test("con autoNext desactivado no hace nada", async () => {
  const next = makeEl({ text: "Siguiente", href: "/c2" });
  const sandbox = makeHarness({
    querySelectorAll: (sel) => (sel === "__all" ? [next] : []),
    config: { autoNext: false, autoNextDelayMs: 0 },
  });
  runAutonext(sandbox);
  await wait(60);
  if (sandbox.__listeners.video.has("ended")) {
    sandbox.__listeners.video.get("ended")({ target: sandbox.__videoEl });
    await wait(300);
  }
  assert.deepEqual(sandbox.__assigned, [], "no engancha el video si esta desactivado");
});
