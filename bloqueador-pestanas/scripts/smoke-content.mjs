/**
 * Prueba del content script en un Chrome real: verifica la regla central
 * "si lo pidió la persona, se permite; si lo pidió el sitio, se corta".
 *
 *   node scripts/smoke-content.mjs
 *
 * Se hace sobre una COPIA de la extensión con 127.0.0.1 como host permitido (si no,
 * Chrome no inyecta el content script: está comprobado).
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
const PORT = 8803;

const chromePath = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
].find((p) => existsSync(p));

const PAGE = `<!doctype html><meta charset="utf-8"><title>Sitio de prueba</title>
<a id="abrir" href="/popup.html" target="_blank"
   style="position:fixed;top:0;left:0;width:320px;height:120px;background:#334155;color:#fff;font:20px sans-serif;display:block;text-align:center;line-height:120px">abrir popup</a>
<script>
  if (location.hash === "#sintetico") setTimeout(() => document.getElementById("abrir").click(), 400);
</script>`;

const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(req.url.startsWith("/popup") ? "<!doctype html><title>Popup</title><h1>popup</h1>" : PAGE);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

// --- copia de la extensión con el host de prueba --------------------------------
const copy = mkdtempSync(join(tmpdir(), "bp-copy-"));
for (const item of [
  "manifest.json",
  "background.js",
  "content.js",
  "page-guard.js",
  "autonext.js",
  "lib",
  "scripts",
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
const manifest = JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8"));
manifest.host_permissions = [`*://127.0.0.1/*`];
writeFileSync(join(copy, "manifest.json"), JSON.stringify(manifest, null, 2));

// --- navegador ------------------------------------------------------------------
const profile = mkdtempSync(join(tmpdir(), "bp-smoke-"));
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

await send("Extensions.loadUnpacked", { path: copy });
await sleep(1500);

let targetInfos = [];
  try { ({ targetInfos } = await send("Target.getTargets")); } catch { targetInfos = []; }
const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.includes("background.js"));
if (!worker) fail("la extensión no cargó");
const { sessionId } = await send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
const evaluate = async (expression) => {
  const res = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  return res.result?.value ?? res.exceptionDetails?.exception?.description;
};

// El sitio queda bloqueado y con permiso: el content script tiene que estar inyectado.
console.log("diagnostico MAIN:", await evaluate(`(async () => { try { await chrome.scripting.registerContentScripts([{ id: "diag-main", js: ["page-guard.js"], matches: ["*://127.0.0.1/*"], world: "MAIN" }]); return "ok"; } catch (e) { return "error: " + e.message; } })()`));
console.log(
  "scripts registrados:",
  await evaluate(`(async () => {
    await chrome.storage.sync.set({ blocked: ["127.0.0.1"] });
    await new Promise(r => setTimeout(r, 900));
    const s = await chrome.scripting.getRegisteredContentScripts();
    return JSON.stringify(s.map(x => x.matches));
  })()`),
);

await evaluate(`chrome.tabs.create({ url: "http://127.0.0.1:${PORT}/" })`);
await sleep(1800);

let pageTarget = null;
for (let i = 0; i < 25 && !pageTarget; i++) {
  const { targetInfos: infos } = await send("Target.getTargets");
  pageTarget = infos.find((t) => t.type === "page" && t.url.includes(`127.0.0.1:${PORT}`));
  if (!pageTarget) await sleep(200);
}
if (!pageTarget) fail("no se encontró la página de prueba");

const pageSession = (await send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true }))
  .sessionId;

// --- 1: el click del sitio (sintético) se corta ----------------------------------
const beforeSynthetic = await evaluate(`chrome.tabs.query({}).then(t => t.filter(x => (x.url||"").includes("/popup.html")).length)`);

await evaluate(`chrome.tabs.create({ url: "http://127.0.0.1:${PORT}/#sintetico" })`);
await sleep(2500);

const afterSynthetic = await evaluate(`(async () => {
  const { blockedClicks, count } = await chrome.storage.local.get(["blockedClicks", "count"]);
  const popups = (await chrome.tabs.query({})).filter(x => (x.url||"").includes("/popup.html")).length;
  return { blockedClicks, count, popups };
})()`);

if (afterSynthetic.blockedClicks !== 1) {
  fail(`el click del sitio no se contó (blockedClicks=${afterSynthetic.blockedClicks})`);
}
if (afterSynthetic.popups !== beforeSynthetic) {
  fail("el click del sitio abrió una pestaña");
}
console.log("✔ el click sintético del sitio se corta y se cuenta");

// --- 2: el ctrl+click de la persona se permite ----------------------------------
const pageSession2 = await (async () => {
  const { targetInfos: infos } = await send("Target.getTargets");
  const paginas = infos.filter((t) => t.type === "page" && t.url.includes(`127.0.0.1:${PORT}`));
  // Puede haber varias pestañas de prueba: se usa la que ya tiene el link pintado.
  for (const target of paginas) {
    const sesion = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }))
      .sessionId;
    const listo = await send(
      "Runtime.evaluate",
      { expression: `!!document.getElementById("abrir")`, returnByValue: true },
      sesion,
    ).catch(() => null);
    if (listo?.result?.value) return sesion;
  }
  return null;
})();
if (!pageSession2) fail("no se encontró la página para el ctrl+click");

await send(
  "Input.dispatchMouseEvent",
  { type: "mousePressed", x: 160, y: 60, button: "left", clickCount: 1, modifiers: 2 },
  pageSession2,
);
await send(
  "Input.dispatchMouseEvent",
  { type: "mouseReleased", x: 160, y: 60, button: "left", clickCount: 1, modifiers: 2 },
  pageSession2,
);
await sleep(2500);

const afterUser = await evaluate(`(async () => {
  const { blockedClicks, count } = await chrome.storage.local.get(["blockedClicks", "count"]);
  const popups = (await chrome.tabs.query({})).filter(x => (x.url||"").includes("/popup.html"));
  return {
    blockedClicks, count,
    popups: popups.length,
    sinOpener: popups.filter(p => !p.openerTabId).length,
  };
})()`);

if (afterUser.popups !== beforeSynthetic + 1) {
  fail(`el ctrl+click de la persona no abrió la pestaña (popups=${afterUser.popups})`);
}
if (afterUser.sinOpener !== 1) {
  fail(`la pestaña del ctrl+click tiene opener (sinOpener=${afterUser.sinOpener}): el bloqueo la cerraría`);
}
if ((afterUser.count ?? 0) !== 0) {
  fail(`el bloqueo cerró la pestaña del usuario (count=${afterUser.count})`);
}
console.log("✔ el ctrl+click de la persona abre la pestaña y no se cierra");

clearTimeout(watchdog);
// --- 3: el sitio no puede abrir ventanas ---------------------------------------
// Esta es la vía real de los popups de publicidad: window.open. Con el content
// script vivo, la pestaña ni siquiera llega a crearse.
const antesDeAbrir = await evaluate(`(async () => {
  const tabs = await chrome.tabs.query({});
  return tabs.filter(t => (t.url || "").includes("/popup.html")).length;
})()`);

const ventana = await (async () => {
  const { targetInfos: infos } = await send("Target.getTargets");
  const target = infos.find((t) => t.type === "page" && t.url.includes(`127.0.0.1:${PORT}`));
  if (!target) return null;
  const sesion = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }))
    .sessionId;
  const res = await send(
    "Runtime.evaluate",
    {
      expression: `(() => { try { return String(window.open("/popup.html")); } catch (e) { return "error"; } })()`,
      returnByValue: true,
    },
    sesion,
  );
  return res.result?.value;
})();

await sleep(1500);
const despuesDeAbrir = await evaluate(`(async () => {
  const tabs = await chrome.tabs.query({});
  return tabs.filter(t => (t.url || "").includes("/popup.html")).length;
})()`);

if (ventana !== "null") {
  fail(`window.open no está bloqueado en la página (devolvió ${ventana})`);
}
if (despuesDeAbrir !== antesDeAbrir) {
  fail("window.open abrió una pestaña: la protección preventiva no está activa");
}
console.log("✔ el sitio no puede abrir ventanas: la pestaña ni se crea");

cleanup();
console.log("✔ todo OK");
