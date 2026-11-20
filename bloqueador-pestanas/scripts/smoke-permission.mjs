/**
 * Prueba de permiso de host: comprueba que el content script se registra y se inyecta
 * cuando el permiso concedido es más amplio que el del sitio (por ejemplo, "acceso a
 * todos los sites" en chrome://extensions).
 *
 *   node scripts/smoke-permission.mjs
 *
 * Se hace sobre una COPIA de la extensión con un permiso amplio y el host de prueba.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8804;

const chromePath = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
].find((p) => existsSync(p));

const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<!doctype html><title>prueba</title><h1>hola</h1>");
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

// --- copia de la extensión ------------------------------------------------------
const copy = mkdtempSync(join(tmpdir(), "bp-perm-"));
for (const item of [
  "manifest.json",
  "background.js",
  "content.js",
  "autonext.js",
  "page-guard.js",
  "lib",
  "icons",
  "popup.html",
  "popup.css",
  "popup.js",
  "options.html",
  "options.css",
  "options.js",
]) {
  cpSync(join(ROOT, item), join(copy, item), { recursive: true });
}

// El permiso del manifiesto es el del host de prueba, para que Chrome cargue la
// extensión. El estado que importa (permiso concedido más amplio que el del sitio,
// o permiso que se acaba de dar) se simula en el service worker con una variable
// global: así se puede cambiar en caliente.
const manifest = JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8"));
manifest.host_permissions = [`*://127.0.0.1/*`];
manifest.optional_host_permissions = [];
writeFileSync(join(copy, "manifest.json"), JSON.stringify(manifest, null, 2));

const background = readFileSync(join(copy, "background.js"), "utf8").replace(
  "return perms.origins || [];",
  "return globalThis.__origins || [];",
);
writeFileSync(join(copy, "background.js"), background);

// Marca en el DOM para saber si el content script llegó a la página.
const content = readFileSync(join(copy, "content.js"), "utf8").replace(
  "(() => {",
  '(() => {\n  try { document.documentElement.setAttribute("data-bp-probe", "inyectado"); } catch {}',
);
writeFileSync(join(copy, "content.js"), content);

// --- navegador ------------------------------------------------------------------
const profile = mkdtempSync(join(tmpdir(), "bp-perm-"));
const browser = spawn(
  chromePath,
  [
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);

let nextId = 1;
const pending = new Map();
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

const fail = (message) => {
  clearTimeout(watchdog);
  console.error(`✖ ${message}`);
  cleanup();
  process.exit(1);
};

// Vigilante: si el navegador o el CDP se cuelgan, el script no espera para siempre.
const watchdog = setTimeout(() => {
  console.error("x el script se paso de tiempo");
  try { cleanup(); } catch {}
  process.exit(1);
}, 150000);

const cleanup = () => {
  try {
    spawn("taskkill", ["/PID", String(browser.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {}
  server.close();
  for (const dir of [profile, copy]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
};

let loadedOk = true;
try {
  await send("Extensions.loadUnpacked", { path: copy });
} catch (error) {
  // A veces la respuesta se pierde aunque la extensión haya cargado: se comprueba.
  loadedOk = false;
  console.log("aviso:", error.message);
}
await sleep(2000);

let targetInfos = [];
  try { ({ targetInfos } = await send("Target.getTargets")); } catch { targetInfos = []; }
const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.includes("background.js"));
if (!worker) fail(`la extensión no cargó${loadedOk ? "" : " (loadUnpacked sin respuesta)"}`);
const { sessionId } = await send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
const evaluate = async (expression) => {
  const res = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  return res.result?.value ?? res.exceptionDetails?.exception?.description;
};

// 1) Sin permiso: no hay content script registrado.
const sinPermiso = await evaluate(`(async () => {
  globalThis.__origins = [];
  await chrome.storage.sync.set({ blocked: ["127.0.0.1"] });
  await new Promise(r => setTimeout(r, 1200));
  const s = await chrome.scripting.getRegisteredContentScripts();
  return JSON.stringify(s.map(x => x.matches));
})()`);
console.log("sin permiso, scripts registrados:", sinPermiso);
if (String(sinPermiso).includes("*://127.0.0.1/*")) {
  fail("sin permiso no debería haber content script registrado");
}

// 1b) El permiso aparece (como cuando el usuario aprieta "Activar").
await evaluate(`globalThis.__origins = ["*://*/*"]; true`);

// 2) Permiso amplio ("acceso a todos los sitios"): tiene que alcanzar para el sitio.
//    El aviso de "cambió el permiso" lo manda la UI, así que se dispara desde el popup
//    (desde el service worker consigo mismo no se puede).
const extensionId = new URL(worker.url).hostname;
await evaluate(`chrome.tabs.create({ url: "chrome-extension://${extensionId}/popup.html" })`);
await sleep(1500);

const { targetInfos: popupTargets } = await send("Target.getTargets");
const popupTarget = popupTargets.find(
  (t) => t.type === "page" && t.url.endsWith("/popup.html"),
);
if (!popupTarget) fail("no se encontró el popup para avisar el cambio de permiso");
const popupSession = (await send("Target.attachToTarget", { targetId: popupTarget.targetId, flatten: true }))
  .sessionId;

const popupRes = await send(
  "Runtime.evaluate",
  {
    expression: `chrome.runtime.sendMessage({ type: "BP_RESYNC" }).then(() => "enviado", (e) => "error: " + e.message)`,
    awaitPromise: true,
    returnByValue: true,
  },
  popupSession,
);
console.log("aviso desde el popup:", popupRes.result?.value);
await sleep(1500);

const conPermiso = await evaluate(`(async () => {
  const s = await chrome.scripting.getRegisteredContentScripts();
  return JSON.stringify(s.map(x => x.matches));
})()`);
console.log("con permiso amplio, scripts registrados:", conPermiso);

if (!String(conPermiso).includes("*://127.0.0.1/*")) {
  fail(`el permiso amplio no alcanza para registrar el content script: ${conPermiso}`);
}

await evaluate(`chrome.tabs.create({ url: "http://127.0.0.1:${PORT}/" })`);
await sleep(2000);

let pageTarget = null;
for (let i = 0; i < 25 && !pageTarget; i++) {
  const { targetInfos: infos } = await send("Target.getTargets");
  pageTarget = infos.find((t) => t.type === "page" && t.url.includes(`127.0.0.1:${PORT}`));
  if (!pageTarget) await sleep(200);
}
if (!pageTarget) fail("no se encontró la página de prueba");

const pageSession = (await send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true }))
  .sessionId;
const marker = await send(
  "Runtime.evaluate",
  { expression: `document.documentElement.getAttribute("data-bp-probe")`, returnByValue: true },
  pageSession,
);
console.log("¿se inyectó el content script?", marker.result?.value ?? "no");

if (marker.result?.value !== "inyectado") {
  fail("el content script no se inyectó con permiso amplio");
}

clearTimeout(watchdog);
cleanup();
console.log("✔ todo OK");
