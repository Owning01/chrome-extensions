/**
 * Prueba de humo contra un Chrome real: carga la extensión descomprimida en un
 * perfil temporal y comprueba el comportamiento de punta a punta.
 *
 *   node scripts/smoke.mjs
 *
 * Desde Chrome 137 el flag --load-extension ya no existe: se carga con el
 * dominio CDP "Extensions" (Extensions.loadUnpacked) sobre --remote-debugging-pipe.
 *
 * Qué verifica:
 *  1. Un sitio oscuro no recibe CSS y queda recordado para la próxima visita.
 *  2. Un sitio claro recibe el motor de filtro.
 *  3. Una regla manual de Nativo gana sobre la detección en un sitio oscuro.
 *  4. La pantalla de bloqueo corta la carga y permite el sitio para siempre.
 *  5. El permiso temporal de 5 minutos sobrevive a la recarga.
 *  6. La página de opciones pinta la lista y guarda los cambios.
 *  7. El popup carga sin excepciones.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "modo-oscuro:v1";
const DARK_KEY = "modo-oscuro:dark";
const PORT = 8801;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROME_PATHS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];
const chromePath = CHROME_PATHS.find((path) => existsSync(path));
if (!chromePath) {
  console.error("✖ no encontré Chrome ni Edge");
  process.exit(1);
}

// --- páginas de prueba ------------------------------------------------------------
const PAGE = (dark) => `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>${dark ? "Oscuro" : "Claro"}</title>
<style>
  html { background: ${dark ? "#0b0b0b" : "#ffffff"}; }
  body {
    margin: 0; padding: 48px; min-height: 100vh;
    background: ${dark ? "#0b0b0b" : "#ffffff"};
    color: ${dark ? "#eceef1" : "#1a1815"};
    font: 16px/1.6 system-ui, sans-serif;
  }
  .box {
    max-width: 600px; padding: 24px; border-radius: 12px;
    border: 1px solid ${dark ? "#2c313a" : "#d8d3ca"};
    background: ${dark ? "#15181c" : "#ffffff"};
  }
</style>
</head>
<body>
  <div class="box">
    <h1>Página ${dark ? "oscura" : "clara"}</h1>
    <p id="marca">Este texto existe para medir cómo responde la extensión.</p>
  </div>
</body>
</html>`;

const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(PAGE(req.url.startsWith("/dark")));
});
await new Promise((r) => server.listen(PORT, "0.0.0.0", r));

const profile = mkdtempSync(join(tmpdir(), "mo-smoke-"));
const browser = spawn(
  chromePath,
  [
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
);

let stderr = "";
browser.stderr.on("data", (chunk) => {
  stderr += chunk.toString();
});

const cleanup = () => {
  try {
    spawn("taskkill", ["/PID", String(browser.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* el navegador ya murió */
  }
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  } catch {
    /* el perfil queda en temporal si Windows lo tiene tomado */
  }
  server.close();
};

const watchdog = setTimeout(() => {
  console.error("✖ el script se pasó de tiempo");
  cleanup();
  process.exit(1);
}, 180000);

// --- cliente CDP sobre el pipe ----------------------------------------------------
let nextId = 1;
const pending = new Map();
const events = [];

let buffer = "";
const decoder = new StringDecoder("utf8");
browser.stdio[4].on("data", (chunk) => {
  buffer += decoder.write(chunk);
  let index;
  while ((index = buffer.indexOf("\0")) !== -1) {
    const raw = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!raw.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      continue;
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else {
      events.push(msg);
    }
  }
});

const sendQuick = (method, params = {}, sessionId) =>
  new Promise((res, rej) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      rej(new Error("sin respuesta"));
    }, 3000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    });
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    browser.stdio[3].write(JSON.stringify(payload) + "\0");
  });

const send = (method, params = {}, sessionId) =>
  new Promise((res, rej) => {
    let attempts = 0;
    const ask = () => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        if (attempts < 4) {
          attempts += 1;
          setTimeout(ask, 700);
          return;
        }
        rej(new Error(`la petición ${method} no tuvo respuesta`));
      }, 4000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) rej(new Error(`${method}: ${msg.error.message}`));
        else res(msg.result);
      });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      browser.stdio[3].write(JSON.stringify(payload) + "\0");
    };
    ask();
  });

const fail = (message) => {
  console.error(`✖ ${message}`);
  if (stderr.trim()) console.error(stderr.trim().split("\n").slice(-6).join("\n"));
  cleanup();
  process.exit(1);
};

const assert = (condition, message) => {
  if (!condition) fail(message);
};

// --- carga de la extensión --------------------------------------------------------
let extensionId = "";
try {
  const loaded = await send("Extensions.loadUnpacked", { path: ROOT });
  extensionId = loaded.id;
} catch (error) {
  console.log("aviso:", error.message);
}

let worker = null;
for (let i = 0; i < 60 && !worker; i++) {
  await sleep(200);
  let targetInfos = [];
  try {
    ({ targetInfos } = await send("Target.getTargets"));
  } catch {
    targetInfos = [];
  }
  worker = targetInfos.find(
    (t) =>
      t.type === "service_worker" &&
      t.url.includes("background.js") &&
      (!extensionId || t.url.includes(`chrome-extension://${extensionId}/`)),
  );
  if (worker) extensionId = extensionId || new URL(worker.url).hostname;
}
if (!worker) fail("la extensión no cargó (no hay service worker)");

const { sessionId: workerSession } = await send("Target.attachToTarget", {
  targetId: worker.targetId,
  flatten: true,
});
for (let i = 0; i < 30; i++) {
  try {
    await sendQuick("Runtime.evaluate", { expression: "1", returnByValue: true }, workerSession);
    break;
  } catch {
    await sleep(400);
  }
}
await send("Runtime.enable", {}, workerSession);

const workerEval = async (expression) => {
  const res = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    workerSession,
  );
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || "error al evaluar");
  }
  return res.result?.value;
};

const version = await workerEval("chrome.runtime.getManifest().version");
assert(version === "1.1.0", `versión inesperada: ${version}`);
console.log("✔ extensión cargada, versión", version);

// --- utilidades de páginas --------------------------------------------------------
async function openPage(url) {
  const tab = await workerEval(
    `chrome.tabs.create({ url: ${JSON.stringify(url)} }).then((t) => ({ id: t.id, url: t.url }))`,
  );
  const tabId = tab.id;
  let target = null;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    let targetInfos = [];
    try {
      ({ targetInfos } = await send("Target.getTargets"));
    } catch {
      targetInfos = [];
    }
    target = targetInfos.find((t) => t.type === "page" && t.url === url);
  }
  if (!target) fail(`no se encontró la pestaña de ${url}`);
  const { sessionId } = await send("Target.attachToTarget", {
    targetId: target.targetId,
    flatten: true,
  });
  await send("Runtime.enable", {}, sessionId);
  return { tabId, targetId: target.targetId, sessionId };
}

async function pageEval(page, expression) {
  const res = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    page.sessionId,
  );
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || "error al evaluar");
  }
  return res.result?.value;
}

async function closePage(page) {
  await send("Target.closeTarget", { targetId: page.targetId }).catch(() => {});
}

async function tabState(tabId) {
  try {
    return await workerEval(`chrome.tabs.sendMessage(${tabId}, { type: "mo:hello" })`);
  } catch {
    return null;
  }
}

async function waitState(tabId, predicate, label) {
  for (let i = 0; i < 40; i++) {
    const state = await tabState(tabId);
    if (state && predicate(state)) return state;
    await sleep(150);
  }
  fail(`no llegó el estado esperado: ${label}`);
}

const baseSettings = {
  enabled: true,
  engine: "auto",
  preset: "equilibrado",
  brightness: 100,
  contrast: 100,
  sepia: 4,
  saturation: 100,
  warm: 0,
  dim: 0,
  invertMedia: true,
  oled: false,
  skipDark: true,
  schedule: { mode: "siempre", start: "20:00", end: "07:00", lat: -34.6, lon: -58.4 },
  exclude: "",
  css: "",
  sites: {},
  blocker: { enabled: false, sites: ["127.0.0.3"], exceptions: [] },
};

const writeSettings = (patch = {}) =>
  workerEval(
    `chrome.storage.local.set({ ${JSON.stringify(KEY)}: ${JSON.stringify({
      ...baseSettings,
      ...patch,
    })} }).then(() => true)`,
  );

// --- 1. sitio oscuro --------------------------------------------------------------
await writeSettings();
await workerEval(`chrome.storage.local.remove(${JSON.stringify(DARK_KEY)})`);
let page = await openPage(`http://127.0.0.1:${PORT}/dark`);
let state = await waitState(page.tabId, (s) => s.reason === "native-dark", "sitio oscuro");
assert(state.active === false, `el sitio oscuro quedó activo: ${JSON.stringify(state)}`);
assert(state.nativeDark === true, `no se detectó el sitio oscuro: ${JSON.stringify(state)}`);
const darkHasStyle = await pageEval(page, `!!document.getElementById("mo-style")`);
assert(!darkHasStyle, "el sitio oscuro recibió CSS");
let cache = null;
for (let i = 0; i < 20; i++) {
  cache = await workerEval(`chrome.storage.local.get(${JSON.stringify(DARK_KEY)})`);
  if (cache[DARK_KEY] && cache[DARK_KEY]["127.0.0.1"]) break;
  await sleep(150);
}
assert(
  cache[DARK_KEY] && cache[DARK_KEY]["127.0.0.1"],
  `el sitio oscuro no quedó recordado: ${JSON.stringify(cache)}`,
);
console.log("✔ el sitio oscuro no recibe CSS y queda recordado");
await closePage(page);

// --- 2. sitio oscuro recordado ----------------------------------------------------
page = await openPage(`http://127.0.0.1:${PORT}/dark`);
state = await waitState(page.tabId, (s) => s.cachedDark === true, "caché oscura");
assert(state.reason === "native-dark", `la segunda visita no usó la caché: ${JSON.stringify(state)}`);
console.log("✔ la segunda visita usa la caché y no parpadea");
await closePage(page);

// --- 3. sitio claro ---------------------------------------------------------------
page = await openPage(`http://127.0.0.2:${PORT}/light`);
state = await waitState(page.tabId, (s) => s.engine === "filtro", "sitio claro");
assert(state.active === true, `el sitio claro no quedó activo: ${JSON.stringify(state)}`);
const lightCss = await pageEval(
  page,
  `document.getElementById("mo-style")?.textContent || ""`,
);
assert(lightCss.includes("filtro"), "el sitio claro no recibió el motor de filtro");
console.log("✔ el sitio claro recibe el motor de filtro");
await closePage(page);

// --- 4. regla manual sobre un sitio oscuro ----------------------------------------
await writeSettings({ sites: { "127.0.0.4": { engine: "nativo" } } });
page = await openPage(`http://127.0.0.4:${PORT}/dark`);
state = await waitState(page.tabId, (s) => s.engine === "nativo", "regla manual");
assert(state.siteRule === true, "la regla manual no se marcó como regla del sitio");
assert(state.nativeDark === false, "la detección pisó la regla manual");
const manualCss = await pageEval(
  page,
  `document.getElementById("mo-style")?.textContent || ""`,
);
assert(manualCss.includes("nativo"), "la regla manual no inyectó el motor nativo");
console.log("✔ el motor manual gana sobre la detección oscura");
await closePage(page);

// --- 5. bloqueo de redes ----------------------------------------------------------
await writeSettings({ sites: {}, blocker: { enabled: true, sites: ["127.0.0.3"], exceptions: [] } });
await workerEval(`chrome.storage.local.remove(${JSON.stringify(DARK_KEY)})`);
page = await openPage(`http://127.0.0.3:${PORT}/light`);
let block = null;
for (let i = 0; i < 40 && !block; i++) {
  await sleep(150);
  block = await pageEval(
    page,
    `(() => {
      const root = document.getElementById("mo-block-root");
      return root ? {
        title: document.title,
        buttons: Array.from(root.shadowRoot.querySelectorAll("button")).map((b) => b.textContent),
        texto: root.shadowRoot.textContent.includes("Red social bloqueada"),
        contenido: document.body ? document.body.innerText.includes("Este texto existe") : false
      } : null;
    })()`,
  );
}
assert(block, "la pantalla de bloqueo no apareció");
assert(block.texto, "la pantalla de bloqueo no tiene el título esperado");
assert(
  block.buttons.includes("Permitir siempre") && block.buttons.includes("Permitir 5 minutos"),
  `faltan los botones de permiso: ${JSON.stringify(block.buttons)}`,
);
assert(!block.contenido, "la página bloqueada siguió cargando su contenido");
console.log("✔ la pantalla de bloqueo corta la carga");

// Permitir siempre: la excepción queda guardada y la recarga abre el sitio.
await pageEval(
  page,
  `document.getElementById("mo-block-root").shadowRoot.querySelector('[data-act="always"]').click()`,
);
await sleep(1600);
const exceptions = await workerEval(
  `chrome.storage.local.get(${JSON.stringify(KEY)}).then((d) => d[${JSON.stringify(KEY)}].blocker.exceptions)`,
);
assert(
  exceptions.includes("127.0.0.3"),
  `el permiso permanente no se guardó: ${JSON.stringify(exceptions)}`,
);
const afterAllow = await pageEval(page, `!!document.getElementById("mo-block-root")`);
assert(!afterAllow, "la página siguió bloqueada después del permiso permanente");
console.log("✔ «Permitir siempre» guarda la excepción y abre el sitio");
await closePage(page);

// --- 6. permiso temporal ----------------------------------------------------------
await writeSettings({ blocker: { enabled: true, sites: ["127.0.0.5"], exceptions: [] } });
page = await openPage(`http://127.0.0.5:${PORT}/light`);
for (let i = 0; i < 40; i++) {
  const ready = await pageEval(page, `!!document.getElementById("mo-block-root")`);
  if (ready) break;
  await sleep(150);
}
await pageEval(
  page,
  `document.getElementById("mo-block-root").shadowRoot.querySelector('[data-act="temp"]').click()`,
);
await sleep(1600);
const tempBlocked = await pageEval(page, `!!document.getElementById("mo-block-root")`);
const tempUntil = await pageEval(page, `sessionStorage.getItem("modo-oscuro:allow")`);
assert(!tempBlocked, "el permiso temporal no dejó abrir el sitio");
assert(Number(tempUntil) > Date.now(), "el permiso temporal no quedó guardado");
console.log("✔ «Permitir 5 minutos» sobrevive a la recarga");
await closePage(page);

// --- 7. página de opciones --------------------------------------------------------
await writeSettings({
  sites: {},
  blocker: {
    enabled: true,
    sites: ["facebook.com", "x.com", "127.0.0.3"],
    exceptions: ["docs.google.com"],
  },
});
const optionsUrl = `chrome-extension://${extensionId}/options/options.html#bloqueo`;
page = await openPage(optionsUrl);
await sleep(600);
const options = await pageEval(
  page,
  `({
    hash: location.hash,
    enabled: document.getElementById("block-enabled").checked,
    groups: document.querySelectorAll("#block-groups .group").length,
    chips: document.querySelectorAll("#block-chips .chip").length,
    exceptions: document.querySelectorAll("#block-exceptions .chip").length,
    top: Math.round(document.getElementById("bloqueo").getBoundingClientRect().top)
  })`,
);
assert(options.enabled === true, "el interruptor de bloqueo no se pintó");
assert(options.groups === 12, `se esperaban 12 redes, hay ${options.groups}`);
assert(options.chips === 3, `se esperaban 3 dominios, hay ${options.chips}`);
assert(options.exceptions === 1, `se esperaba 1 excepción, hay ${options.exceptions}`);
assert(options.top < 400, `la sección de bloqueo no quedó a la vista: ${options.top}`);
console.log("✔ la página de opciones pinta la lista y la sección #bloqueo");

await pageEval(
  page,
  `(() => {
    document.getElementById("new-block").value = "foro.test";
    document.getElementById("add-block").dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );
    return true;
  })()`,
);
await sleep(600);
const saved = await workerEval(
  `chrome.storage.local.get(${JSON.stringify(KEY)}).then((d) => d[${JSON.stringify(KEY)}])`,
);
assert(saved.blocker.sites.includes("foro.test"), "agregar un dominio no se guardó");
assert(
  saved.blocker.exceptions.includes("docs.google.com"),
  "las excepciones se perdieron al guardar",
);
console.log("✔ agregar un dominio desde opciones se guarda");

await pageEval(page, `document.getElementById("block-enabled").click()`);
await sleep(500);
const disabled = await workerEval(
  `chrome.storage.local.get(${JSON.stringify(KEY)}).then((d) => d[${JSON.stringify(KEY)}].blocker.enabled)`,
);
assert(disabled === false, "apagar el bloqueo desde opciones no se guardó");
console.log("✔ apagar el bloqueo desde opciones se guarda");
await closePage(page);

// --- 8. popup ---------------------------------------------------------------------
page = await openPage(`chrome-extension://${extensionId}/popup/popup.html`);
await sleep(500);
const popup = await pageEval(
  page,
  `({
    title: document.title,
    pill: document.getElementById("blocker-pill").textContent,
    toggle: !!document.getElementById("blocker-enabled"),
    note: document.getElementById("blocker-note").textContent,
    edit: document.getElementById("blocker-edit").textContent
  })`,
);
assert(popup.title === "Modo Oscuro", "el popup no cargó");
assert(popup.toggle, "el popup no tiene el interruptor de bloqueo");
assert(popup.pill === "Apagado", `el popup no refleja el bloqueo apagado: ${popup.pill}`);
assert(popup.edit.includes("Editar"), "el popup no tiene el acceso a la lista");
console.log("✔ el popup carga con el panel de bloqueo");
await closePage(page);

// --- excepciones ------------------------------------------------------------------
const exceptionsThrown = events
  .filter((e) => e.method === "Runtime.exceptionThrown")
  .map((e) => e.params.exceptionDetails?.exception?.description || "excepción");
assert(exceptionsThrown.length === 0, `hubo excepciones: ${exceptionsThrown.join(" | ")}`);

clearTimeout(watchdog);
cleanup();
console.log("✔ todo OK");
