/**
 * Prueba de humo contra un Chrome real: carga la extensión descomprimida y comprueba
 * el comportamiento central sin tocar el Chrome del usuario.
 *
 *   node scripts/smoke.mjs
 *
 * Desde Chrome 137 el flag --load-extension ya no existe: se carga con el dominio
 * CDP "Extensions" (Extensions.loadUnpacked) sobre --remote-debugging-pipe.
 *
 * Qué verifica:
 *  1. La extensión carga (si el manifest estuviera roto, no habría service worker).
 *  2. El service worker arranca sin excepciones.
 *  3. Las reglas de red quedan creadas para los sitios bloqueados.
 *  4. Una pestaña que abre una página de un sitio bloqueado se cierra y cuenta.
 *  5. Una pestaña abierta POR LA PERSONA (sin opener) queda abierta.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8799;

const CHROME_PATHS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

const chromePath = CHROME_PATHS.find((p) => existsSync(p));
if (!chromePath) {
  console.error("✖ no encontré Chrome ni Edge");
  process.exit(1);
}

// --- servidor local: una página con un link que abre una pestaña nueva -----------
const PAGE = `<!doctype html><meta charset="utf-8">
<title>Sitio de prueba</title>
<a id="abrir" href="/popup.html" target="_blank"
   style="position:fixed;top:0;left:0;width:320px;height:120px;background:#334155;color:#fff;font:20px sans-serif;display:block;text-align:center;line-height:120px">abrir popup</a>`;
const POPUP = `<!doctype html><meta charset="utf-8"><title>Popup</title><h1>popup</h1>`;

const server = createServer((req, res) => {
  if (req.url.startsWith("/popup.html")) {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(POPUP);
  } else {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  }
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const profile = mkdtempSync(join(tmpdir(), "bp-smoke-"));
// fd 3 = escritura del padre hacia el navegador, fd 4 = lectura del navegador.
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

// Vigilante: si el navegador o el CDP se cuelgan, el script no espera para siempre.
const watchdog = setTimeout(() => {
  console.error("x el script se paso de tiempo");
  try { cleanup(); } catch {}
  process.exit(1);
}, 150000);

const cleanup = () => {
  try {
    spawn("taskkill", ["/PID", String(browser.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* el navegador ya murió */
  }
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  } catch {
    // el perfil queda en la carpeta temporal si Windows aún lo tiene tomado
  }
  server.close();
};

// --- cliente CDP sobre el pipe --------------------------------------------------
let nextId = 1;
const pending = new Map();
const events = [];

let buffer = "";
const decoder = new StringDecoder("utf8");
browser.stdio[4].on("data", (chunk) => {
  // El buffer vive fuera: un mensaje puede partirse entre dos chunks.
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

// Petición simple, sin reintentos: sirve para esperar a que el worker
// termine de arrancar (registra el content script) antes de seguir.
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
        // El pipe de DevTools se cuelga a veces: se reintenta un par de veces.
        if (attempts < 4) {
          attempts += 1;
          setTimeout(ask, 700);
          return;
        }
        rej(new Error(`la peticion ${method} no tuvo respuesta`));
      }, 4000);
      const onAnswer = (msg) => {
        clearTimeout(timer);
        if (msg.error) rej(new Error(`${method}: ${msg.error.message}`));
        else res(msg.result);
      };
      pending.set(id, onAnswer);
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      browser.stdio[3].write(JSON.stringify(payload) + "\0");
    };
    ask();
  });

const fail = async (message) => {
  console.error(`✖ ${message}`);
  cleanup();
  process.exit(1);
};

// --- carga de la extensión -------------------------------------------------------
let extensionId = "";
try {
  const loaded = await send("Extensions.loadUnpacked", { path: ROOT });
  extensionId = loaded.id;
} catch (error) {
  // A veces Chrome no contesta el loadUnpacked aunque la extensión haya cargado:
  // se sigue y se comprueba con la lista de targets.
  console.log("aviso:", error.message);
}

// --- service worker --------------------------------------------------------------
let sessionId = "";
let worker = null;
for (let i = 0; i < 60 && !worker; i++) {
  await sleep(200);
  let targetInfos = [];
  try { ({ targetInfos } = await send("Target.getTargets")); } catch { targetInfos = []; }
  worker = targetInfos.find(
    (t) => t.type === "service_worker" && t.url.includes("background.js"),
  );
  if (worker) extensionId = extensionId || new URL(worker.url).hostname;
}
if (!worker) await fail("la extensión no cargó (no hay service worker)");

({ sessionId } = await send("Target.attachToTarget", { targetId: worker.targetId, flatten: true }));
// El worker puede estar arrancando (registra el content script): se espera a que
// conteste antes de seguir.
for (let i = 0; i < 30; i++) {
  try {
    await sendQuick("Runtime.evaluate", { expression: "1", returnByValue: true }, sessionId);
    break;
  } catch {
    await sleep(400);
  }
}

await send("Runtime.enable", {}, sessionId);

const evaluate = async (expression) => {
  const res = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || "error al evaluar");
  }
  return res.result?.value;
};

// Sonda: qué recibe el worker cuando se crea una pestaña.
await evaluate(`globalThis.__probe = [];
chrome.tabs.onCreated.addListener((t) => {
  globalThis.__probe.push({ id: t.id, opener: t.openerTabId, url: t.url, pending: t.pendingUrl });
});
"ok"`);

console.log("extensión cargada, id", extensionId);

// 1-3: el worker arranca, las reglas de red quedan creadas.
const boot = await evaluate(`(async () => {
  await chrome.storage.sync.set({ blocked: ["127.0.0.1"] });
  await new Promise(r => setTimeout(r, 800));
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  return {
    version: chrome.runtime.getManifest().version,
    rules: rules.map(r => ({ initiator: r.condition.initiatorDomains, action: r.action.type })),
  };
})()`);

console.log("extensión cargada, versión", boot.version);
if (boot.rules.length !== 1 || boot.rules[0].initiator[0] !== "127.0.0.1") {
  await fail(`las reglas de red no se crearon como se espera: ${JSON.stringify(boot.rules)}`);
}
console.log("✔ reglas de red:", JSON.stringify(boot.rules));

// 4: una página del sitio bloqueado abre una pestaña con un click real.
//    Chrome crea esa pestaña con opener: el sitio bloqueado tiene que cerrarla.
const opened = await evaluate(`(async () => {
  const tab = await chrome.tabs.create({ url: "http://127.0.0.1:${PORT}/" });
  await new Promise(r => setTimeout(r, 900));
  return { tabId: tab.id, url: tab.url };
})()`);

let pageTarget = null;
for (let i = 0; i < 40 && !pageTarget; i++) {
  await sleep(200);
  let targetInfos = [];
  try { ({ targetInfos } = await send("Target.getTargets")); } catch { targetInfos = []; }
  pageTarget = targetInfos.find((t) => t.type === "page" && t.url.includes(`127.0.0.1:${PORT}`));
}
if (!pageTarget) await fail("no se encontró la página de prueba");

const pageSession = (await send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true }))
  .sessionId;

// Click real sobre el link (un click sintético no abriría nada por el bloqueador de
// popups de Chrome).
await send(
  "Input.dispatchMouseEvent",
  { type: "mousePressed", x: 160, y: 60, button: "left", clickCount: 1 },
  pageSession,
);
await send(
  "Input.dispatchMouseEvent",
  { type: "mouseReleased", x: 160, y: 60, button: "left", clickCount: 1 },
  pageSession,
);
await sleep(2500);

const afterPopup = await evaluate(`(async () => {
  const { count } = await chrome.storage.local.get("count");
  const { history = [] } = await chrome.storage.local.get("history");
  return { count, history, probe: globalThis.__probe };
})()`);

if (afterPopup.count !== 1) {
  await fail(
    `la pestaña que abrió el sitio bloqueado no se cerró (count=${afterPopup.count}) ` +
      `probe=${JSON.stringify(afterPopup.probe)}`,
  );
}
if (afterPopup.history[0]?.kind !== "tab") {
  await fail(`el historial no registró el popup: ${JSON.stringify(afterPopup.history)}`);
}
console.log("✔ la pestaña que abrió el sitio bloqueado se cerró y se contó");

// 5: una pestaña abierta por la persona (sin opener) queda abierta.
const personal = await evaluate(`(async () => {
  const mine = await chrome.tabs.create({ url: "http://127.0.0.1:${PORT}/popup.html" });
  await new Promise(r => setTimeout(r, 1200));
  const { count } = await chrome.storage.local.get("count");
  const stillThere = await chrome.tabs.get(mine.id).then(() => true).catch(() => false);
  await chrome.tabs.remove(mine.id).catch(() => {});
  return { count, stillThere };
})()`);

if (!personal.stillThere) await fail("se cerró una pestaña abierta por la persona");
if (personal.count !== 1) await fail(`la pestaña del usuario alteró el contador (count=${personal.count})`);
console.log("✔ la pestaña abierta por la persona quedó abierta");

const exceptions = events
  .filter((e) => e.method === "Runtime.exceptionThrown")
  .map((e) => e.params.exceptionDetails?.exception?.description || "excepción");
if (exceptions.length) await fail(`el service worker lanzó excepciones: ${exceptions.join(" | ")}`);

// 6: la pestaña del botón "+" (una página de nueva pestaña) no se cierra, aunque la
//    pestaña de la que sale esté bloqueada. Es lo que hace Chrome con el botón "+":
//    le pone como origen la pestaña activa.
const ntp = await evaluate(`(async () => {
  const opener = await chrome.tabs.create({ url: "https://example.com" });
  await new Promise(r => setTimeout(r, 500));
  let error = "";
  let tab = null;
  try {
    tab = await chrome.tabs.create({ url: "chrome://newtab/", openerTabId: opener.id });
  } catch (e) {
    error = e.message;
  }
  await new Promise(r => setTimeout(r, 1500));
  const stillThere = tab ? await chrome.tabs.get(tab.id).then(() => true).catch(() => false) : null;
  const { count } = await chrome.storage.local.get("count");
  await chrome.tabs.remove(opener.id).catch(() => {});
  if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
  return { error, stillThere, count };
})()`);

if (ntp.error) {
  console.log("aviso: Chrome no dejó crear una pestaña chrome://newtab:", ntp.error);
} else if (!ntp.stillThere) {
  await fail("la pestaña del botón '+' se cerró: eso es lo que el usuario reporta");
} else if (ntp.count !== 1) {
  await fail(`la pestaña del botón '+' alteró el contador (count=${ntp.count})`);
} else {
  console.log("✔ la pestaña del botón '+' quedó abierta");
}

// 7: las páginas de la extensión (popup y opciones) cargan y pintan sin errores.
for (const page of ["popup.html", "options.html"]) {
  await evaluate(`(async () => {
    await chrome.tabs.create({ url: chrome.runtime.getURL("${page}") });
    await new Promise(r => setTimeout(r, 1200));
    return true;
  })()`);

  let pageTarget = null;
  for (let i = 0; i < 25 && !pageTarget; i++) {
    let targetInfos = [];
  try { ({ targetInfos } = await send("Target.getTargets")); } catch { targetInfos = []; }
    pageTarget = targetInfos.find((t) => t.type === "page" && t.url.endsWith(page));
    if (!pageTarget) await sleep(200);
  }
  if (!pageTarget) await fail(`no se encontró la pestaña de ${page}`);

  const pageSessionId = (
    await send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true })
  ).sessionId;
  await send("Runtime.enable", {}, pageSessionId);
  await sleep(800);
  const info = await send(
    "Runtime.evaluate",
    {
      expression: `({
        title: document.title,
        count: document.getElementById("count")?.textContent,
        sites: document.querySelectorAll("#list li").length,
        hasCommon: typeof BP === "object",
      })`,
      returnByValue: true,
    },
    pageSessionId,
  );
  const value = info.result?.value;
  const pageErrors = events
    .filter((e) => e.method === "Runtime.exceptionThrown" && e.sessionId === pageSessionId)
    .map((e) => e.params.exceptionDetails?.exception?.description || "excepción");
  if (pageErrors.length) await fail(`${page} lanzó excepciones: ${pageErrors.join(" | ")}`);
  if (!value || value.count === undefined) await fail(`${page} no renderizó los contadores`);
  console.log(`✔ ${page} renderiza:`, JSON.stringify(value));
  await send("Target.closeTarget", { targetId: pageTarget.targetId }).catch(() => {});
}

clearTimeout(watchdog);
cleanup();
console.log("✔ todo OK");
