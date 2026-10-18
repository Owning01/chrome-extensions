/**
 * openher-agent: el puente con Chrome por CDP.
 *
 * La extensión sola puede tocar el DOM (y lo hace: estilos, texto, atributos).
 * Lo que **no** puede es hacer clic real, escribir con el teclado ni scrollear
 * como un usuario, porque eso requiere el protocolo de DevTools, que una
 * extensión no puede usar. Por eso este proceso:
 *
 * - se conecta al navegador por el puerto de depuración (el mismo que usa
 *   "Inspeccionar" en el menú, pero automatizado) y habla CDP directo;
 * - expone los mismos verbos que la extensión (inspeccionar, aplicar, clic,
 *   tipear, capturar) para que el chat no tenga que saber de dónde sale;
 * - corre en localhost y escucha sólo en loopback.
 *
 * Por qué no lo hace la extensión con `chrome.debugger`: Chrome muestra un
 * cartelón rojo "está depurando este navegador", roba DevTools y puede dejar la
 * pestaña colgada. Acá el cartelón aparece una vez, al arrancar el navegador con
 * `--remote-debugging-port`, y el proceso es nuestro: se lo puede apagar.
 *
 * Uso:
 *   node agent/server.mjs                      # usa 127.0.0.1:9222
 *   node agent/server.mjs --port 9333
 *
 * Para arrancar Chrome con el puerto:
 *   chrome.exe --remote-debugging-port=9222
 */

import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from './ws-lite.mjs';

const DEFAULT_PORT = 9222;
const CONTROL_PORT = 7331;
const HOST = '127.0.0.1';
/** Chrome cierra el puerto si no se le habla seguido: keepalive cada 20 s. */
const KEEPALIVE_MS = 20_000;
/**
 * Tope para hablar con el navegador. Sin esto, `ping` puede colgarse si el
 * puerto acepta la conexión y no contesta, y el panel queda esperando un
 * estado que nunca llega (el agente parece muerto cuando está vivo).
 */
const CDP_LIST_TIMEOUT_MS = 2_000;

const args = parseArgs(process.argv.slice(2));
const debugPort = Number(args.port ?? DEFAULT_PORT);
const AGENT_VERSION = '1.8.0';
const startedAt = new Date().toISOString();

/** Sesiones CDP por targetId, para poder hablar con la pestaña correcta. */
const sessions = new Map();
let messageId = 0;
const pending = new Map();

function parseArgs(list) {
  const parsed = {};
  for (let index = 0; index < list.length; index += 1) {
    const token = list[index];
    if (token.startsWith('--') === false) continue;
    const key = token.slice(2);
    const next = list[index + 1];
    if (next === undefined || next.startsWith('--') === true) parsed[key] = true;
    else {
      parsed[key] = next;
      index += 1;
    }
  }
  return parsed;
}

/* ── CDP ───────────────────────────────────────────────────────────── */

/**
 * ¿El navegador contesta por el puerto de depuración?
 *
 * Va con timeout corto y se cachea un momento: `ping` lo consulta cada vez que
 * el panel se abre, y pegarle a Chrome por HTTP sin control abre la puerta a
 * colgar el panel si el puerto acepta y no responde.
 */
const BROWSER_PROBE_MS = 1_500;
let browserProbe = { at: 0, ok: false, tabs: 0 };

async function browserStatus() {
  const now = Date.now();
  if (now - browserProbe.at < BROWSER_PROBE_MS) return browserProbe;
  let tabs = 0;
  let ok = false;
  try {
    const targets = await listTargets();
    ok = true;
    tabs = targets.length;
  } catch {
    ok = false;
  }
  browserProbe = { at: now, ok, tabs };
  return browserProbe;
}

/** Lista de pestañas adjuntas al navegador. */
async function listTargets() {
  const response = await fetch(`http://${HOST}:${debugPort}/json/list`, {
    signal: AbortSignal.timeout(CDP_LIST_TIMEOUT_MS),
  });
  const targets = await response.json();
  return targets
    .filter((target) => target.type === 'page')
    .map((target) => ({
      id: target.id,
      title: target.title ?? '',
      url: target.url ?? '',
      active: target.url !== 'about:blank',
    }));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Adjunta una sesión WebSocket a una pestaña y la devuelve. */
async function attach(targetId) {
  const cached = sessions.get(targetId);
  if (cached !== undefined) return cached;

  const response = await fetch(`http://${HOST}:${debugPort}/json/list`);
  const targets = await response.json();
  const target = targets.find((candidate) => candidate.id === targetId);
  if (target === undefined) throw new Error('La pestaña no existe o no se puede adjuntar');

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const session = { socket, send: null };
  session.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      messageId += 1;
      const id = messageId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP tardó demasiado: ${method}`));
      }, 20_000);
      pending.set(id, { resolve, reject, timer, method });
      socket.send(JSON.stringify({ id, method, params }));
    });

  socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id === undefined) return;
    const entry = pending.get(message.id);
    if (entry === undefined) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error !== undefined) entry.reject(new Error(`${entry.method}: ${message.error.message ?? 'error CDP'}`));
    else entry.resolve(message.result ?? {});
  });

  socket.on('close', () => sessions.delete(targetId));
  await socket.ready;

  // A partir de acá el socket existe pero todavía no está registrado: si algo
  // de lo que sigue falla, el socket queda abierto contra Chrome y nadie lo
  // cierra nunca. Cada intento fallido (una pestaña que se cerró justo antes)
  // dejaba un WebSocket colgado para toda la vida del proceso. Por eso el
  // try/finally: si no se llega a registrar, se cierra.
  let registered = false;
  try {
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    // Imprescindible: sin esto Chrome **acepta** `Input.dispatchMouseEvent` y
    // devuelve "ok", pero el renderer descarta el evento si la pestaña no está
    // enfocada (típico cuando el navegador está minimizado o en segundo plano).
    // El clic nunca llega y no hay ningún error: el síntoma es "hice clic y no
    // pasó nada". Con focus emulado, el input se procesa siempre.
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    sessions.set(targetId, session);
    registered = true;
    return session;
  } finally {
    if (registered === false) {
      for (const entry of pending.values()) entry.timer.unref?.();
      pending.clear();
      socket.destroy?.();
      socket.close?.();
    }
  }
}

/* ── verbos ────────────────────────────────────────────────────────── */

async function capture(targetId) {
  const session = await attach(targetId);
  const result = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  return `data:image/png;base64,${result.data}`;
}

/**
 * Clic real: se traduce el id del DOM a coordenadas de viewport y se despachan
 * los eventos de puntero como haría una persona (mousedown, mouseup, click).
 * El modelo elige por id (`p12`), no por píxel: si la página se acomoda, el
 * centro se recalcula justo antes de hacer clic.
 */
async function click(targetId, domId) {
  const session = await attach(targetId);
  const box = await resolveBox(session, domId);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  return `click ${domId} en (${Math.round(box.x)}, ${Math.round(box.y)})`;
}

/** Escribe con el teclado, como una persona: foco al elemento y key events. */
async function type(targetId, domId, text) {
  const session = await attach(targetId);
  const box = await resolveBox(session, domId);
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  for (const char of String(text).slice(0, 2000)) {
    await session.send('Input.dispatchKeyEvent', { type: 'keyDown', text: char });
    await session.send('Input.dispatchKeyEvent', { type: 'keyUp', text: char });
  }
  return `type ${domId}: ${String(text).slice(0, 60)}`;
}

async function press(targetId, key) {
  const session = await attach(targetId);
  const map = {
    Enter: { windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter', text: '\r' },
    Tab: { windowsVirtualKeyCode: 9, key: 'Tab', code: 'Tab' },
    Escape: { windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' },
    ArrowDown: { windowsVirtualKeyCode: 40, key: 'ArrowDown', code: 'ArrowDown' },
    ArrowUp: { windowsVirtualKeyCode: 38, key: 'ArrowUp', code: 'ArrowUp' },
    PageDown: { windowsVirtualKeyCode: 34, key: 'PageDown', code: 'PageDown' },
  };
  const descriptor = map[key] ?? map.Enter;
  await session.send('Input.dispatchKeyEvent', { type: 'keyDown', ...descriptor });
  await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...descriptor });
  return `press ${key}`;
}

/**
 * Scrollear con la rueda real (`mouseWheel`) sería lo fiel a una persona, pero
 * Chrome **acepta el comando y nunca devuelve el ack**: la promesa queda
 * colgada hasta el timeout (verificado con Chrome 154). Por eso:
 *
 * 1. se manda el evento de rueda sin esperar respuesta,
 * 2. y si la página no se movió, se scrollea por script como plan B.
 *
 * El plan B cubre además los sitios que Capture|wait de scrollear; el evento de
 * rueda de entrada real no hace falta para casi ninguno.
 */
async function scroll(targetId, deltaY) {
  const session = await attach(targetId);
  const amount = Math.max(-20000, Math.min(20000, Number(deltaY) || 0));

  const before = await pageScrollY(session);
  // Sin `await`: es el comando que no responde y no queremos bloquear 20 s.
  session.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 400, deltaX: 0, deltaY: amount }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 250));
  const afterWheel = await pageScrollY(session);
  if (afterWheel !== before) return `scroll ${amount} (rueda)`;

  await session.send('Runtime.evaluate', {
    expression: `window.scrollBy({ top: ${amount}, behavior: 'instant' });`,
  });
  const after = await pageScrollY(session);
  return after === before ? `scroll ${amount}: la página no se movió` : `scroll ${amount}`;
}

async function pageScrollY(session) {
  const result = await session.send('Runtime.evaluate', { expression: 'Math.round(window.scrollY)', returnByValue: true });
  return typeof result.result?.value === 'number' ? result.result.value : 0;
}

/**
 * Los ids que ve el modelo son globales: `p` + 2 dígitos de frame + 4 del id
 * local (`p010007`). El worker reparte las operaciones al frame correcto, pero
 * el clic real va por CDP al documento principal: si el elemento vive en un
 * iframe no hay a dónde apuntar el ratón, y hay que decirlo en vez de hacer clic
 * en el elemento equivocado del frame principal.
 */
function localDomId(domId) {
  const id = domId.trim();
  const global = /^p(\d{2})(\d{4})$/.exec(id);
  const slot = global === null ? 0 : Number(global[1]);
  const digits = global === null ? id.slice(1) : String(Number(global[2]));
  if (global !== null && slot !== 0) return { ok: false, slot };
  return { ok: true, localId: `p${digits}` };
}

/** Centro del elemento en coordenadas de viewport, recalculado ahora. */
async function resolveBox(session, domId) {
  if (typeof domId !== 'string' || !/^p[a-z0-9]{1,10}$/i.test(domId.trim())) {
    throw new Error('El objetivo tiene que ser un id del snapshot (p1, p2…)');
  }
  const local = localDomId(domId);
  const id = local.ok === true ? local.localId : domId.trim();
  // Antes esto rechazaba cualquier elemento dentro de un iframe con un error que
  // mandaba a usar `page_edit`. Eso dejaba afuera a la mitad de las webs: YouTube,
  // Google y cualquier portal con un frame de contenido no admitían clic real
  // donde justamente hacía falta.
  //
  // La clave: `Input.dispatchMouseEvent` manda coordenadas de **viewport de la
  // página**, no del frame. Así que la caja del elemento, medida en el sistema del
  // iframe, hay que sumarle el desplazamiento de cada iframe padre. Se recorre
  // hacia abajo, acumulando el offset, y el resultado ya está en coordenadas de
  // la página entera.
  const expression = `(() => {
    const WANT = ${JSON.stringify(id)};
    const findIn = (root) => {
      const direct = root.querySelector('[data-openher-id="' + WANT + '"]');
      if (direct !== null) return { el: direct, dx: 0, dy: 0 };
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      while (node !== null) {
        if (node.shadowRoot !== null) {
          const found = findIn(node.shadowRoot);
          if (found !== null) return { el: found.el, dx: found.dx, dy: found.dy };
        }
        node = walker.nextNode();
      }
      return null;
    };
    // Devuelve el elemento y el desplazamiento acumulado hasta el documento
    // principal, atravesando iframes del mismo origen.
    const seek = (doc, dx, dy, depth) => {
      if (doc === null || depth > 5) return null;
      const own = findIn(doc);
      if (own !== null) return { el: own.el, dx: dx + own.dx, dy: dy + own.dy };
      for (const frame of doc.querySelectorAll('iframe, frame')) {
        let inner = null;
        try { inner = frame.contentDocument; } catch { inner = null; }
        if (inner === null) continue;
        const rect = frame.getBoundingClientRect();
        const nested = seek(inner, dx + rect.x, dy + rect.y, depth + 1);
        if (nested !== null) return nested;
      }
      return null;
    };
    const found = seek(document, 0, 0, 0);
    if (found === null) return null;
    const { el, dx, dy } = found;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    return { x: rect.x + rect.width / 2 + dx, y: rect.y + rect.height / 2 + dy };
  })()`;
  const result = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  const value = result.result?.value;
  if (value === null || value === undefined) {
    throw new Error(`El elemento ${domId} no está en la página: volvé a inspeccionar`);
  }
  return value;
}

/* ── verbos de navegación y descubrimiento ──────────────────────────── */

/**
 * Inventario de lo que se puede tocar en la página, con id para cada cosa.
 *
 * Es el verbo del "descubrir": sin él el modelo tiene que adivinar un id de un
 * mapa que se_peut_ haber quedado viejo, y cualquier clic posterior falla. Acá se
 * recorre el DOM (incluyendo shadow roots abiertos e iframes del mismo origen),
 * se le **asigna `data-openher-id` a lo que aún no lo tiene** y se devuelve una
 * lista plana con rol, nombre y estado.
 *
 * Que asigne los ids es lo que lo hace útil: a partir de acá `click`, `type`,
 * `select`, `check` y `upload` funcionan sobre lo que encontró, porque todos
 * resuelven coordenadas por `data-openher-id`.
 *
 * Se filtran los roles no interactivos: un inventario de 900 nodos, de los cuales 12
 * botones no lo usa nadie. Lo que no está en la lista no es inaccesible, es que
 * no se puede tocar.
 */
async function discover(targetId, { selector = '', role = '', limit = 400 } = {}) {
  const session = await attach(targetId);
  const expression = `(() => {
    const MAX = ${Math.max(1, Math.min(2000, Number(limit) || 400))};
    const SEL = ${JSON.stringify(String(selector ?? '').slice(0, 300))};
    const ROLE = ${JSON.stringify(String(role ?? '').slice(0, 60))};
    // Roles que se pueden tocar o que el usuario perceive como accionables.
    const INTERACTIVE = new Set(['button', 'link', 'checkbox', 'radio', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'switch', 'slider', 'spinbutton', 'tab', 'treeitem']);
    let counter = ${DISCOVER_COUNTER};
    const out = [];
    const seen = new Set();

    const roleOf = (el) => {
      const explicit = el.getAttribute('role');
      if (typeof explicit === 'string' && explicit !== '') return explicit.split(' ')[0];
      const tag = el.tagName.toLowerCase();
      if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
      if (tag === 'button') return 'button';
      if (tag === 'select') return el.multiple === true ? 'listbox' : 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'option') return 'option';
      if (tag === 'summary') return 'button';
      if (tag === 'label') return 'label';
      if (tag === 'input') {
        const type = (el.getAttribute('type') ?? 'text').toLowerCase();
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        if (type === 'range') return 'slider';
        if (type === 'number') return 'spinbutton';
        if (type === 'search') return 'searchbox';
        if (type === 'file') return 'fileupload';
        if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
        if (type === 'hidden') return 'none';
        return 'textbox';
      }
      return tag;
    };

    // Nombre accesible, en cascada como lo haría un lector de pantalla.
    const nameOf = (el) => {
      const aria = el.getAttribute('aria-label');
      if (typeof aria === 'string' && aria.trim() !== '') return aria.trim().slice(0, 120);
      const labelledby = el.getAttribute('aria-labelledby');
      if (typeof labelledby === 'string' && labelledby.trim() !== '') {
        const text = labelledby.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
        if (text.trim() !== '') return text.trim().replace(/\\s+/g, ' ').slice(0, 120);
      }
      if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') {
        if (el.id !== '') {
          const label = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (label !== null) return (label.textContent ?? '').trim().replace(/\\s+/g, ' ').slice(0, 120);
        }
        const wrapping = el.closest('label');
        if (wrapping !== null) return (wrapping.textContent ?? '').trim().replace(/\\s+/g, ' ').slice(0, 120);
        const placeholder = el.getAttribute('placeholder');
        if (typeof placeholder === 'string' && placeholder.trim() !== '') return placeholder.trim().slice(0, 120);
        const title = el.getAttribute('title');
        if (typeof title === 'string' && title.trim() !== '') return title.trim().slice(0, 120);
        return '';
      }
      const text = (el.textContent ?? '').trim().replace(/\\s+/g, ' ');
      return text.slice(0, 120);
    };

    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      if (Number(style.opacity) === 0) return false;
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return true;
      return true;
    };

    const stateOf = (el) => {
      const state = [];
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') state.push('disabled');
      if (el.checked === true) state.push('checked');
      if (el.getAttribute('aria-checked') === 'true') state.push('checked');
      if (el.getAttribute('aria-expanded') === 'true') state.push('expanded');
      if (el.required === true) state.push('required');
      const value = el.value;
      if (typeof value === 'string' && value !== '') state.push('value=' + value.slice(0, 60));
      if (el.tagName === 'A' && el.hasAttribute('href')) state.push('href=' + el.getAttribute('href').slice(0, 120));
      return state;
    };

    const describe = (el) => {
      let id = el.getAttribute('data-openher-id');
      if (typeof id !== 'string' || id === '') {
        id = 'p' + String(counter).padStart(4, '0');
        counter += 1;
        el.setAttribute('data-openher-id', id);
      }
      const rect = el.getBoundingClientRect();
      return {
        id,
        role: roleOf(el),
        name: nameOf(el),
        state: stateOf(el),
        box: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
        inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
      };
    };

    const walk = (root) => {
      if (out.length >= MAX) return;
      const nodes = root.querySelectorAll(SEL === '' ? '*' : SEL);
      for (const el of nodes) {
        if (out.length >= MAX) return;
        if (seen.has(el)) continue;
        seen.add(el);
        const role = roleOf(el);
        if (INTERACTIVE.has(role) || ROLE !== '' && role === ROLE) {
          if (visible(el)) {
            try { out.push(describe(el)); } catch { /* elemento que desapareció */ }
          }
        }
        if (el.shadowRoot !== null) walk(el.shadowRoot);
      }
    };

    const walkFrames = (doc, depth) => {
      if (doc === null || depth > 4) return;
      for (const frame of doc.querySelectorAll('iframe, frame')) {
        let inner = null;
        try { inner = frame.contentDocument; } catch { inner = null; }
        if (inner !== null) walkFrames(inner, depth + 1);
      }
    };

    walk(document);
    walkFrames(document, 0);
    return { counter, elements: out };
  })()`;
  const result = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  const value = result.result?.value;
  if (value === null || value === undefined) return { elements: [], counter: DISCOVER_COUNTER };
  // El contador se persiste para que la próxima tanda de ids no pise a la anterior.
  if (typeof value.counter === 'number' && value.counter > DISCOVER_COUNTER) DISCOVER_COUNTER = value.counter;
  const elements = Array.isArray(value.elements) ? value.elements : [];
  return { elements, total: elements.length };
}

/** Siguiente id libre para `discover`. Los ids del snapshot siguen siendo p<N>. */
let DISCOVER_COUNTER = 1000;

/** Navega y espera a que la carga termine. Devuelve la URL final. */
async function navigate(targetId, url) {
  const session = await attach(targetId);
  const target = String(url ?? '').slice(0, 2000);
  if (!/^https?:\/\//i.test(target)) throw new Error('La URL tiene que empezar con http:// o https://');
  await waitForLifecycle(session, 'load', 20_000).catch(() => {});
  const result = await session.send('Page.navigate', { url: target });
  if (result.errorText !== undefined) throw new Error(`No se pudo navegar: ${result.errorText}`);
  await waitForLifecycle(session, 'load', 30_000).catch(() => {});
  return `navegado a ${target}`;
}

/** Atrás / adelante / recargar por el historial de navegación. */
async function history(targetId, action) {
  const session = await attach(targetId);
  const { currentIndex, entries } = await session.send('Page.getNavigationHistory');
  if (action === 'reload') {
    await session.send('Page.reload', { ignoreCache: false });
    await waitForLifecycle(session, 'load', 30_000).catch(() => {});
    return 'recargada';
  }
  const targetIndex = action === 'back' ? currentIndex - 1 : currentIndex + 1;
  const entry = entries?.[targetIndex];
  if (entry === undefined) return `no hay nada para '${action}' en el historial`;
  await session.send('Page.navigateToHistoryEntry', { entryId: entry.id });
  await waitForLifecycle(session, 'load', 30_000).catch(() => {});
  return `${action}: ${entry.url}`;
}

/**
 * Espera a que la página se acomode.
 *
 * Es el verbo que faltaba para "entrar a una sección": sin él, el clic dispara
 * la navegación y el comando siguiente corre contra la página anterior, que es
 * de donde salen los "hice clic y no pasó nada".
 *
 * `kind`: `load` | `navigation` | `selector` | `text` | `network_idle`.
 * El DOM se consulta con `Runtime.evaluate` esperando entre polls: no hay
 * evento de CDP para "apareció este elemento".
 */
async function wait(targetId, { kind = 'load', value = '', timeout = 15_000 } = {}) {
  const session = await attach(targetId);
  const ms = Math.max(500, Math.min(120_000, Number(timeout) || 15_000));
  const wanted = String(value ?? '').slice(0, 300);
  const wantedKind = String(kind ?? 'load').slice(0, 20);

  if (wantedKind === 'load' || wantedKind === 'navigation') {
    await waitForLifecycle(session, 'load', ms);
    return `esperado ${wantedKind}`;
  }
  if (wantedKind === 'network_idle') {
    await sleep(1200);
    return 'esperado network_idle';
  }

  const expression =
    wantedKind === 'selector'
      ? `(() => {
        try { return document.querySelector(${JSON.stringify(wanted)}) !== null; }
        catch { return false; }
      })()`
      : `(() => (document.body?.innerText ?? '').includes(${JSON.stringify(wanted)}))()`;

  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const result = await session.send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.result?.value === true) return `apareció ${wantedKind === 'selector' ? wanted : `"${wanted}"`}`;
    await sleep(150);
  }
  throw new Error(`No apareció ${wantedKind === 'selector' ? wanted : `"${wanted}"`} en ${ms} ms`);
}

/** Espera el evento de ciclo de vida de una navegación en curso. */
async function waitForLifecycle(session, event, timeout) {
  const deadline = Date.now() + Math.max(500, timeout);
  while (Date.now() < deadline) {
    try {
      const { result } = await session.send('Runtime.evaluate', {
        expression: 'document.readyState',
        returnByValue: true,
      });
      if (result?.value === 'complete') return;
    } catch {
      // Mientras navega, `Runtime.evaluate` falla: es lo esperado, se reintenta.
    }
    await sleep(120);
  }
}

/** Pasa el mouse por encima: abre menús, tooltips y submenús. */
async function hover(targetId, domId) {
  const session = await attach(targetId);
  const box = await resolveBox(session, domId);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 });
  await sleep(120);
  return `hover ${domId}`;
}

/** Enfoca sin clic: para poder escribir sin que el elemento se mueva. */
async function focus(targetId, domId) {
  const session = await attach(targetId);
  await resolveBox(session, domId);
  const expression = `(() => {
    const el = document.querySelector('[data-openher-id="${domId.trim()}"]');
    if (el === null) return false;
    el.focus();
    return document.activeElement === el;
  })()`;
  const result = await session.send('Runtime.evaluate', { expression, returnByValue: true });
  return result.result?.value === true ? `focus ${domId}` : `no se pudo enfocar ${domId}`;
}

/** Doble clic, con los dos down/up correctos. */
async function doubleClick(targetId, domId) {
  const session = await attach(targetId);
  const box = await resolveBox(session, domId);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  for (let index = 0; index < 2; index += 1) {
    await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
  return `doble clic ${domId}`;
}

/** Arrastra de un elemento a otro (sliders, reordenar, menús arrastrables). */
async function drag(targetId, fromId, toId) {
  const session = await attach(targetId);
  const from = await resolveBox(session, fromId);
  const to = await resolveBox(session, toId);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  // Pasos intermedios: sin movimiento intermedio, Chrome no calcula el drag.
  for (let step = 1; step <= 6; step += 1) {
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: from.x + ((to.x - from.x) * step) / 6,
      y: from.y + ((to.y - from.y) * step) / 6,
      button: 'left',
      buttons: 1,
    });
    await sleep(30);
  }
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
  return `arrastrado ${fromId} -> ${toId}`;
}

/**
 * Elige una opción de un `<select>`.
 *
 * `Input.dispatchKeyEvent` sobre un select nativo abre el desplegable del
 * sistema, que no se puede manejar. La vía que funciona es la del propio
 * elemento: se asigna el valor y se despachan los eventos que un select real
 * dispara (`input` y `change`), que es lo que escuchan los frameworks.
 */
async function select(targetId, domId, value) {
  const session = await attach(targetId);
  await resolveBox(session, domId);
  const wanted = String(value ?? '').slice(0, 200);
  const expression = `(() => {
    const el = document.querySelector('[data-openher-id="${domId.trim()}"]');
    if (el === null || el.tagName !== 'SELECT') return 'no es un select';
    const options = [...el.options];
    const target = options.find((o) => o.value === ${JSON.stringify(wanted)})
      ?? options.find((o) => (o.textContent ?? '').trim() === ${JSON.stringify(wanted)});
    if (target === undefined) return 'opción no encontrada';
    el.value = target.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok:' + target.value;
  })()`;
  const result = await session.send('Runtime.evaluate', { expression, returnByValue: true });
  const outcome = String(result.result?.value ?? '');
  if (!outcome.startsWith('ok:')) throw new Error(`select ${domId}: ${outcome}`);
  return `select ${domId} = ${outcome.slice(3)}`;
}

/** Marca o desmarca checkbox / radio con un clic real en su caja. */
async function check(targetId, domId, on) {
  const session = await attach(targetId);
  const shouldCheck = on !== false;
  await resolveBox(session, domId);
  const expression = `(() => {
    const el = document.querySelector('[data-openher-id="${domId.trim()}"]');
    if (el === null) return 'no encontrado';
    if (el.checked === ${shouldCheck}) return 'ok';
    el.click();
    return el.checked === ${shouldCheck} ? 'ok' : 'no cambió';
  })()`;
  const result = await session.send('Runtime.evaluate', { expression, returnByValue: true });
  const outcome = String(result.result?.value ?? '');
  if (outcome !== 'ok') throw new Error(`check ${domId}: ${outcome}`);
  return `${shouldCheck ? 'marcado' : 'desmarcado'} ${domId}`;
}

/** Adjunta archivos a un `<input type="file">`. */
async function upload(targetId, domId, paths) {
  const session = await attach(targetId);
  const list = (Array.isArray(paths) ? paths : [paths]).map((p) => String(p).slice(0, 500)).filter((p) => p !== '');
  if (list.length === 0) throw new Error('No hay archivos para subir');
  await resolveBox(session, domId);
  const expression = `(() => {
    const el = document.querySelector('[data-openher-id="${domId.trim()}"]');
    return el !== null && el.tagName === 'INPUT' && el.type === 'file' ? 'ok' : 'no es un input de archivo';
  })()`;
  const check = await session.send('Runtime.evaluate', { expression, returnByValue: true });
  if (String(check.result?.value ?? '') !== 'ok') {
    throw new Error(`upload ${domId}: el elemento no es un input de archivo`);
  }
  // `DOM.setFileInputFiles` necesita el node id del DOM, no el data-openher-id.
  const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
  const { nodeId } = await session.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: `[data-openher-id="${domId.trim()}"]`,
  });
  if (typeof nodeId !== 'number') throw new Error(`upload ${domId}: no se encontró el input`);
  await session.send('DOM.setFileInputFiles', { files: list, nodeId });
  return `subidos ${list.length} archivo(s) a ${domId}`;
}

/**
 * Diálogos de JavaScript (alert/confirm/prompt).
 *
 * Un `confirm` sin resolver **congela la página entera**: todos los comandos
 * siguientes fallan. Por eso el handler los atiende solo, con la respuesta
 * indicada; sin esto, `discover` sobre una página con un modal se cuelga.
 */
function dialogsOn(session, answer) {
  session.socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.method !== 'Page.javascriptDialogOpening') return;
    const kind = message.params?.type ?? 'alert';
    const promptText = message.params?.message ?? '';
    // `prompt` necesita texto de respuesta; alert y confirm son acceptor/dismiss.
    const accept = kind === 'prompt' ? String(answer ?? '').slice(0, 500) : answer !== 'dismiss';
    session.send('Page.handleJavaScriptDialog', { accept, promptText }).catch(() => {});
  });
}

/* ── quién puede hablar con el agente ────────────────────────────────── */

/**
 * El agente sólo acepta peticiones de la extensión.
 *
 * Esto no es paranoia: sin este filtro, **cualquier página web** que tengas
 * abierta podría hacer `fetch('http://127.0.0.1:7331/click', {method:'POST'})` y
 * mover el ratón y escribir en tu navegador (un POST con `content-type:
 * text/plain` no pide preflight, así que el navegador lo manda). Un sitio
 * malicioso podría, por ejemplo, hacer clic en "comprar".
 *
 * Regla: si viene cabecera `Origin`, tiene que ser de una extensión o del
 * propio loopback. Sin `Origin` (curl, tests) se permite: eso no lo hace un
 * navegador.
 *
 * Nota: la API key del proveedor (para transcribir) viaja en el body de
 * loopback y nunca se guarda ni se loguea: vive solo en la petición.
 */
function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || origin === '') return true;
  if (/^(chrome-extension|moz-extension|safari-web-extension):\/\//.test(origin)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function corsHeaders(origin) {
  const headers = { vary: 'Origin' };
  if (typeof origin === 'string' && origin !== '') {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-methods'] = 'POST, OPTIONS';
    headers['access-control-allow-headers'] = 'content-type';
    headers['access-control-max-age'] = '600';
  }
  return headers;
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

function send(response, status, payload, origin) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    ...corsHeaders(origin),
  });
  response.end(body);
}

/**
 * Descarga un medio y lo transcribe con un proveedor OpenAI-compatible
 * (Groq/OpenAI: `/audio/transcriptions`). Corre en Node: sin CORS y con
 * multipart real, las dos cosas que el navegador no puede.
 *
 * La API key viaja en el body de loopback y no se guarda en ningún lado.
 * Tope 20 MB (límite útil de Whisper); audios largos se rechazan con mensaje
 * claro en vez de colgar el upload.
 */
const TRANSCRIBE_MAX_BYTES = 20 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 180_000;

async function transcribeMedia({ mediaUrl, baseUrl, apiKey, model, language }) {
  if (typeof mediaUrl !== 'string' || !/^https?:\/\//.test(mediaUrl)) {
    throw new Error('URL de medio inválida.');
  }
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    throw new Error('Base del proveedor inválida.');
  }
  if (typeof model !== 'string' || model.trim() === '') {
    throw new Error('Falta el modelo de transcripción (p. ej. whisper-large-v3-turbo).');
  }
  const media = await fetch(mediaUrl, { signal: AbortSignal.timeout(60_000) });
  if (!media.ok) throw new Error(`No se pudo descargar el medio: HTTP ${media.status}.`);
  const contentType = media.headers.get('content-type') ?? '';
  if (contentType.includes('text/html')) {
    throw new Error('La URL devolvió una página HTML, no un archivo de medio (login o consentimiento mediante).');
  }
  const bytes = new Uint8Array(await media.arrayBuffer());
  if (bytes.length === 0) throw new Error('El medio descargado está vacío.');
  // HLS (playlist de texto) o HTML de error: no son audio transcribible.
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512));
  if (head.includes('#EXTM3U')) {
    throw new Error('Es una playlist HLS (.m3u8), no un archivo de audio: este video no se puede transcribir por esta vía.');
  }
  if (head.trimStart().startsWith('<')) {
    throw new Error('La descarga no es un medio sino una página (login o bloqueo regional).');
  }
  if (bytes.length > TRANSCRIBE_MAX_BYTES) {
    throw new Error(`El medio pesa ${(bytes.length / 1048576).toFixed(1)} MB (tope 20 MB): probá con un clip más corto.`);
  }
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'audio.mp4');
  form.append('model', model.trim());
  if (typeof language === 'string' && language.trim() !== '') form.append('language', language.trim().slice(0, 12));
  form.append('response_format', 'json');
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;
  const headers = {};
  if (typeof apiKey === 'string' && apiKey !== '') headers.Authorization = `Bearer ${apiKey}`;
  const response = await fetch(endpoint, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS) });
  const text = await response.text();
  if (!response.ok) throw new Error(`El servicio de transcripción respondió HTTP ${response.status}.`);
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.text === 'string' && parsed.text.trim() !== '') return parsed.text.trim();
  } catch {
    // Respuesta no-JSON: si trae texto, sirve igual.
  }
  if (text.trim() === '') throw new Error('La transcripción vino vacía.');
  return text.trim();
}

const VERBS = {
  /**
   * Latido. Responde **siempre** que el proceso esté vivo, y aparte dice si el
   * navegador contesta por el puerto de depuración.
   *
   * Antes el panel usaba `targets` de heartbeat, y ese verbo devuelve
   * `{ok:false}` cuando Chrome no tiene el puerto: el panel anunciaba "el agente
   * no está corriendo" con el agente perfectamente arrancado, y de paso bloqueaba
   * la transcripción, que no necesita el navegador. Son dos estados distintos y
   * el panel los muestra por separado.
   */
  ping: async () => {
    const browser = await browserStatus();
    return {
      agent: 'openher-agent',
      version: AGENT_VERSION,
      pid: process.pid,
      startedAt: startedAt,
      browser: browser.ok,
      tabs: browser.ok ? browser.tabs : 0,
      debugPort,
      controlPort: CONTROL_PORT,
    };
  },
  targets: async () => ({ targets: await listTargets() }),
  capture: (body) => capture(body.targetId),
  click: (body) => click(body.targetId, body.domId),
  type: (body) => type(body.targetId, body.domId, body.text),
  press: (body) => press(body.targetId, body.key),
  scroll: (body) => scroll(body.targetId, body.deltaY ?? 600),
  transcribe_media: (body) => transcribeMedia(body),

  /* ── navegación y descubrimiento (lo que faltaba para hacer cualquier cosa) ── */
  discover: (body) => discover(body.targetId, { selector: body.selector, role: body.role, limit: body.limit }),
  navigate: (body) => navigate(body.targetId, body.url),
  back: (body) => history(body.targetId, 'back'),
  forward: (body) => history(body.targetId, 'forward'),
  reload: (body) => history(body.targetId, 'reload'),
  wait: (body) => wait(body.targetId, { kind: body.kind, value: body.value, timeout: body.timeout }),
  hover: (body) => hover(body.targetId, body.domId),
  focus: (body) => focus(body.targetId, body.domId),
  double_click: (body) => doubleClick(body.targetId, body.domId),
  drag: (body) => drag(body.targetId, body.domId, body.target),
  select: (body) => select(body.targetId, body.domId, body.value),
  check: (body) => check(body.targetId, body.domId, body.on),
  upload: (body) => upload(body.targetId, body.domId, body.paths),
  tabs: async () => ({ tabs: (await listTargets()).map((t) => ({ id: t.id, title: t.title, url: t.url, type: t.type })) }),
};

const server = createServer((request, response) => {
  const origin = request.headers.origin;
  // La barrera: una web no puede manejar tu navegador a través de este puerto.
  if (isAllowedOrigin(origin) !== true) {
    send(response, 403, { error: 'Este endpoint sólo acepta peticiones de la extensión.' }, undefined);
    return;
  }
  const url = new URL(request.url ?? '/', `http://${HOST}`);
  const verb = url.pathname.slice(1);
  if (request.method === 'OPTIONS') {
    response.writeHead(204, corsHeaders(origin));
    response.end();
    return;
  }
  const handler = VERBS[verb];
  if (handler === undefined) {
    send(response, 404, { error: `verbo desconocido: ${verb}` }, origin);
    return;
  }
  void readBody(request)
    .then((body) => handler(body))
    .then((result) => send(response, 200, { ok: true, result }, origin))
    .catch((error) => send(response, 200, { ok: false, error: error instanceof Error ? error.message : String(error) }, origin));
});

/**
 * Log en archivo además de la consola.
 *
 * El arranque automático no tiene ventana: lo que escribiera en stdout se
 * perdería, y sin log un agente que falla al iniciar es indistinguible de uno que
 * no está. Se corta por tamaño para no crecer sin límite.
 */
const LOG_DIR = join(dirname(fileURLToPath(import.meta.url)), 'logs');
const LOG_FILE = join(LOG_DIR, 'agent.log');
const LOG_MAX_BYTES = 512 * 1024;

function log(line) {
  process.stdout.write(line);
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    // Rotar a mano antes de escribir: `rename` sobre un archivo abierto en otro
    // proceso es un problema que no tenemos (somos el único que escribe).
    if (existsSync(LOG_FILE) && statSync(LOG_FILE).size > LOG_MAX_BYTES) {
      renameSync(LOG_FILE, `${LOG_FILE}.1`);
    }
    appendFileSync(LOG_FILE, line);
  } catch {
    // Sin permiso para el log: el proceso sigue sirviendo, sólo no deja rastro.
  }
}

/**
 * Puerto ya tomado: hay otra instancia corriendo.
 *
 * Con el arranque automático esto pasa cada vez que se prende la máquina con el
 * agente ya andando. Salir con un mensaje y código 0 es lo correcto; reventar
 * con EADDRINUSE-filled deja basura en el log y asusta sin motivo.
 */
server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    log(`[${new Date().toISOString()}] Ya hay un agente escuchando en ${HOST}:${CONTROL_PORT}. Saliendo.\n`);
    process.exit(0);
  }
  log(`[${new Date().toISOString()}] No se pudo abrir el puerto ${CONTROL_PORT}: ${error?.message ?? error}\n`);
  process.exit(1);
});

server.listen(CONTROL_PORT, HOST, () => {
  log(`openher-agent ${AGENT_VERSION} escuchando en http://${HOST}:${CONTROL_PORT}\n`);
  log(`navegador: http://${HOST}:${debugPort}\n`);
  log(`registro: ${LOG_FILE}\n`);
});

/**
 * Keepalive: mantiene viva la conexión con el navegador y avisa **una vez** si no
 * contesta.
 *
 * Antes escribía la línea cada 20 s: 1.800 renglones por hora y 43.000 por día
 * para decir siempre lo mismo, que además tapaba el log de rotación. Ahora sólo
 * al cambiar el estado y, si sigue caído, cada `BROWSER_WARN_EVERY_MS`.
 */
const BROWSER_WARN_EVERY_MS = 5 * 60_000;
let browserWasOk = null;
let lastBrowserWarning = 0;

const keepalive = setInterval(() => {
  void browserStatus().then((status) => {
    const now = Date.now();
    if (status.ok === true) {
      if (browserWasOk === false) log(`[${new Date().toISOString()}] El navegador volvio a responder.\n`);
      browserWasOk = true;
      return;
    }
    browserWasOk = false;
    if (now - lastBrowserWarning < BROWSER_WARN_EVERY_MS) return;
    lastBrowserWarning = now;
    log(
      `[${new Date().toISOString()}] El navegador no contesta en el puerto ${debugPort}. El clic real y el teclado necesitan Chrome con --remote-debugging-port=${debugPort}; el resto sigue funcionando.\n`,
    );
  });
}, KEEPALIVE_MS);
keepalive.unref?.();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const session of sessions.values()) session.socket.close();
    server.close();
    process.exit(0);
  });
}