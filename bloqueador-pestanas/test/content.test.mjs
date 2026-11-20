// Test de la logica de content.js con un DOM mínimo (sin dependencias).
// Comprueba la regla central: lo que dispara el sitio se corta, lo que pide la persona
// se permite (y se abre desde el service worker, sin opener, para que no se cierre).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(new URL("../content.js", import.meta.url), "utf8");

function makeEl(tag = "div") {
  return {
    tagName: String(tag).toUpperCase(),
    style: { cssText: "" },
    className: "",
    textContent: "",
    children: [],
    attrs: {},
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    remove() {
      this.removed = true;
    },
    attachShadow() {
      this.shadowRoot = makeEl("shadow-root");
      return this.shadowRoot;
    },
  };
}

function makeHarness({ blocked = ["pelispedia.mov"] } = {}) {
  const listeners = new Map();
  const sent = [];
  const messageListeners = [];

  const document = {
    body: makeEl("body"),
    documentElement: makeEl("html"),
    createElement: (tag) => makeEl(tag),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    },
  };

  const window = { open: () => "ventana" };

  const chrome = {
    storage: {
      sync: {
        get: (defaults, callback) => callback({ blocked: [...blocked], ...(defaults || {}) }),
      },
    },
    runtime: {
      sendMessage: (message) => {
        sent.push(message);
      },
      onMessage: {
        addListener: (fn) => messageListeners.push(fn),
      },
    },
  };

  const location = {
    hostname: "pelispedia.mov",
    href: "https://pelispedia.mov/pelicula/abc",
  };

  new Function("window", "document", "location", "chrome", "setTimeout", "URL", SOURCE)(
    window,
    document,
    location,
    chrome,
    setTimeout,
    URL,
  );

  // El aviso de activacion no cuenta como accion.
  const acciones = () => sent.filter((m) => m.type !== "BP_ACTIVE");

  return { listeners, sent, acciones, messageListeners, window, document };
}

function makeLink({ href = "https://ejemplo.com/articulo", target = "_blank" } = {}) {
  const link = makeEl("a");
  link.attrs = { href };
  if (target) link.attrs.target = target;
  const target_ = {
    closest: (selector) => (selector.includes("a[href]") ? link : null),
  };
  return { link, target: target_ };
}

function makeEvent({ type = "click", target, isTrusted = true, ctrlKey = false, metaKey = false, shiftKey = false, button = 0 } = {}) {
  return {
    type,
    target,
    isTrusted,
    ctrlKey,
    metaKey,
    shiftKey,
    button,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    stopImmediatePropagation() {},
    stopPropagation() {},
  };
}

function fire(harness, type, event) {
  for (const fn of harness.listeners.get(type) || []) fn(event);
}

test("el click sintetico del sitio se corta y se reporta", () => {
  const h = makeHarness();
  const { target } = makeLink();
  const event = makeEvent({ target, isTrusted: false, ctrlKey: true });
  fire(h, "click", event);

  assert.equal(event.prevented, true, "corta el click del sitio");
  assert.equal(h.acciones().length, 1);
  assert.equal(h.acciones()[0].type, "BP_BLOCKED");
  assert.equal(h.acciones()[0].url, "https://ejemplo.com/articulo");
});

test("el ctrl+click de la persona se permite y se abre en segundo plano", () => {
  const h = makeHarness();
  const { target } = makeLink();
  const event = makeEvent({ target, ctrlKey: true });
  fire(h, "click", event);

  assert.equal(event.prevented, true, "toma el control para abrirla sin opener");
  assert.equal(h.acciones().length, 1);
  assert.equal(h.acciones()[0].type, "BP_OPEN_TAB");
  assert.equal(h.acciones()[0].url, "https://ejemplo.com/articulo");
  assert.equal(h.acciones()[0].background, true);
});

test("el click normal sobre un link comun no se toca", () => {
  const h = makeHarness();
  const { target } = makeLink({ target: null });
  const event = makeEvent({ target });
  fire(h, "click", event);

  assert.equal(event.prevented, false, "deja que el sitio navegue en la misma pestaña");
  assert.deepEqual(h.acciones(), [], "no manda nada al service worker");
});

test("el click normal sobre un link con target=_blank abre la pestaña en primer plano", () => {
  const h = makeHarness();
  const { target } = makeLink();
  const event = makeEvent({ target });
  fire(h, "click", event);

  assert.equal(h.acciones().length, 1);
  assert.equal(h.acciones()[0].type, "BP_OPEN_TAB");
  assert.equal(h.acciones()[0].background, false);
});

test("el click medio abre en segundo plano", () => {
  const h = makeHarness();
  const { target } = makeLink();
  const event = makeEvent({ type: "mousedown", target, button: 1 });
  fire(h, "mousedown", event);

  assert.equal(h.acciones().length, 1);
  assert.equal(h.acciones()[0].type, "BP_OPEN_TAB");
  assert.equal(h.acciones()[0].background, true);
});

test("el sitio no puede abrir ventanas", () => {
  const h = makeHarness();
  assert.equal(h.window.open("https://ads.example"), null);
});

test("el sitio no puede volver a definir window.open", () => {
  // Con configurable: false, un sitio no puede reabrir la puerta y saltarse el bloqueo.
  const h = makeHarness();
  const descriptor = Object.getOwnPropertyDescriptor(h.window, "open");
  assert.equal(descriptor.configurable, false);
  assert.equal(descriptor.writable, false);
});

test("el content script avisa que está activo", () => {
  const h = makeHarness();
  assert.ok(
    h.sent.some((m) => m.type === "BP_ACTIVE"),
    "avisa al worker que la protección está viva",
  );
});

test("el aviso del service worker se muestra en la pagina", () => {
  const h = makeHarness();
  const before = h.document.body.children.length;
  h.messageListeners[0]({ type: "BP_TOAST", text: "Popup bloqueado" });
  assert.equal(h.document.body.children.length, before + 1, "muestra el aviso");
});
