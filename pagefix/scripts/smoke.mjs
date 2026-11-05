/**
 * Prueba de humo contra Chrome real.
 *
 *   node scripts/smoke.mjs
 *
 * Carga la extensión descomprimida con el dominio CDP Extensions y comprueba:
 *  - CSS aplicado y persistente al recargar.
 *  - CSS apagado en vivo y al recargar.
 *  - DOM hide aplicado y reversible.
 *  - DOM remove aplicado y restaurado al recargar.
 *  - Reglas JS registradas y desregistradas.
 *  - El panel carga sin excepciones.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "pagefix:v1";
const PORT = 8798;
const URL_PAGE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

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

const PAGE = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>PageFix smoke</title>
<style>#banner { display: block; } body { margin: 0; font: 16px sans-serif; }</style>
</head>
<body>
<h1 id="title">PageFix smoke</h1>
<div id="banner">banner</div>
<div id="remove-me">quitar</div>
</body>
</html>`;

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(PAGE);
});
await new Promise((resolveListen) => server.listen(PORT, "127.0.0.1", resolveListen));

const profile = mkdtempSync(join(tmpdir(), "pagefix-smoke-"));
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

let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try {
    spawn("taskkill", ["/PID", String(browser.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* ya murió */
  }
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  } catch {
    /* Windows puede tener el perfil tomado */
  }
  server.close();
};

const watchdog = setTimeout(() => {
  console.error("✖ el smoke se pasó de tiempo");
  cleanup();
  process.exit(1);
}, 150000);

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
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      continue;
    }
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else {
      events.push(message);
    }
  }
});

const sendQuick = (method, params = {}, sessionId) =>
  new Promise((resolveSend, rejectSend) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectSend(new Error("sin respuesta"));
    }, 3000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) rejectSend(new Error(message.error.message));
      else resolveSend(message.result);
    });
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    browser.stdio[3].write(JSON.stringify(payload) + "\0");
  });

const send = (method, params = {}, sessionId) =>
  new Promise((resolveSend, rejectSend) => {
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
        rejectSend(new Error(`la petición ${method} no tuvo respuesta`));
      }, 4000);
      const onAnswer = (message) => {
        clearTimeout(timer);
        if (message.error) rejectSend(new Error(`${method}: ${message.error.message}`));
        else resolveSend(message.result);
      };
      pending.set(id, onAnswer);
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      browser.stdio[3].write(JSON.stringify(payload) + "\0");
    };
    ask();
  });

const fail = (message) => {
  console.error(`✖ ${message}`);
  if (stderr.trim()) console.error(stderr.trim().slice(-2000));
  cleanup();
  process.exit(1);
};

const evaluate = async (sessionId, expression) => {
  const result = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        "error al evaluar",
    );
  }
  return result.result?.value;
};

const waitFor = async (fn, timeout = 10000, interval = 150) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* se reintenta */
    }
    await sleep(interval);
  }
  return null;
};

// --- cargar la extensión -------------------------------------------------------

let extensionId = "";
try {
  const loaded = await send("Extensions.loadUnpacked", { path: ROOT });
  extensionId = loaded.id || "";
} catch (error) {
  console.log("aviso:", error.message);
}

// Chrome 138+ exige "Permitir scripts de usuario" por extensión. Se enciende
// desde chrome://extensions; si el navegador no trae el interruptor, el smoke
// sigue y avisa que no probó JS.
if (extensionId) {
  try {
    const optTarget = await send("Target.createTarget", {
      url: `chrome://extensions/?id=${extensionId}`,
    });
    const optSession = (
      await send("Target.attachToTarget", { targetId: optTarget.targetId, flatten: true })
    ).sessionId;
    await send("Runtime.enable", {}, optSession);
    const optResult = await evaluate(
      optSession,
      `(async () => {
        if (!chrome.developerPrivate) return { ok: false, error: "sin developerPrivate" };
        try {
          await chrome.developerPrivate.updateExtensionConfiguration({
            extensionId: ${JSON.stringify(extensionId)},
            userScriptsAccess: true,
          });
          return { ok: true };
        } catch (error) {
          return { ok: false, error: String(error.message || error) };
        }
      })()`,
    );
    await send("Target.closeTarget", { targetId: optTarget.targetId });
    if (!optResult.ok) {
      console.log(`aviso: no se pudo habilitar scripts de usuario (${optResult.error})`);
    }
  } catch (error) {
    console.log(`aviso: no se pudo abrir chrome://extensions (${error.message})`);
  }
}

const worker = await waitFor(async () => {
  const { targetInfos } = await send("Target.getTargets");
  return targetInfos.find(
    (target) =>
      target.type === "service_worker" && target.url.includes("background.js"),
  );
}, 15000, 200);
if (!worker) fail("la extensión no cargó (no hay service worker)");
extensionId = extensionId || new URL(worker.url).hostname;

const swSession = (
  await send("Target.attachToTarget", { targetId: worker.targetId, flatten: true })
).sessionId;
await sendQuick("Runtime.evaluate", { expression: "1", returnByValue: true }, swSession);
await send("Runtime.enable", {}, swSession);
const swEval = (expression) => evaluate(swSession, expression);

const now = new Date().toISOString();
const changeCss = {
  id: "c_smoke_css",
  title: "Smoke CSS",
  type: "css",
  enabled: true,
  host: "127.0.0.1",
  includeSubdomains: false,
  pathPrefix: null,
  source: "manual",
  note: "",
  css: "body { background-color: rgb(1, 2, 3) !important; }",
  createdAt: now,
  updatedAt: now,
};
const changeHide = {
  id: "c_smoke_hide",
  title: "Smoke hide",
  type: "dom",
  enabled: true,
  host: "127.0.0.1",
  includeSubdomains: false,
  pathPrefix: null,
  source: "manual",
  note: "",
  ops: [{ op: "hide", selector: "#banner" }],
  createdAt: now,
  updatedAt: now,
};
const changeRemove = {
  id: "c_smoke_remove",
  title: "Smoke remove",
  type: "dom",
  enabled: true,
  host: "127.0.0.1",
  includeSubdomains: false,
  pathPrefix: null,
  source: "manual",
  note: "",
  ops: [{ op: "remove", selector: "#remove-me" }],
  createdAt: now,
  updatedAt: now,
};

const baseState = {
  version: 1,
  settings: {
    globalPause: false,
    agentWrites: true,
    agentScriptWrites: true,
    agentMainWorld: false,
  },
  pausedHosts: [],
  changes: [changeCss, changeHide, changeRemove],
  trash: [],
};

const setState = async (state) => {
  await swEval(`chrome.storage.local.set(${JSON.stringify({ [KEY]: state })})`);
  await sleep(700);
};

const copyWith = (overrides) => {
  const state = JSON.parse(JSON.stringify(baseState));
  for (const [id, patch] of Object.entries(overrides || {})) {
    const change = state.changes.find((item) => item.id === id);
    if (change) Object.assign(change, patch);
  }
  return state;
};

await setState(baseState);

console.log("extensión cargada, id", extensionId);

// --- pestaña de prueba ---------------------------------------------------------

const tab = await swEval(`chrome.tabs.create({ url: ${JSON.stringify(URL_PAGE)} })`);
const pageTarget = await waitFor(async () => {
  const { targetInfos } = await send("Target.getTargets");
  return targetInfos.find(
    (target) => target.type === "page" && target.url.includes(`127.0.0.1:${PORT}`),
  );
}, 10000);
if (!pageTarget) fail("no se encontró la pestaña de prueba");

const pageSession = (
  await send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true })
).sessionId;
await send("Runtime.enable", {}, pageSession);

const pageEval = (expression) => evaluate(pageSession, expression);
const pageReady = async () => {
  const state = await waitFor(
    async () => pageEval("document.readyState === 'complete'"),
    8000,
  );
  if (!state) fail("la página de prueba no terminó de cargar");
  await sleep(450);
};
const reloadPage = async () => {
  await send("Page.reload", { ignoreCache: true }, pageSession);
  await pageReady();
};

await pageReady();

const first = await pageEval(`({
  bg: getComputedStyle(document.body).backgroundColor,
  hidden: document.getElementById("banner")?.getAttribute("data-pf-hidden") || null,
  bannerDisplay: getComputedStyle(document.getElementById("banner")).display,
  removed: document.getElementById("remove-me") === null
})`);
if (first.bg !== "rgb(1, 2, 3)") fail(`el CSS no se aplicó: ${first.bg}`);
if (first.hidden !== "c_smoke_hide") fail(`el hide no se aplicó: ${first.hidden}`);
if (first.bannerDisplay !== "none") fail(`el banner no está oculto: ${first.bannerDisplay}`);
if (!first.removed) fail("el nodo de remove sigue en el DOM");
console.log("✔ CSS y DOM se aplicaron al cargar");

await reloadPage();
const persisted = await pageEval(`({
  bg: getComputedStyle(document.body).backgroundColor,
  removed: document.getElementById("remove-me") === null
})`);
if (persisted.bg !== "rgb(1, 2, 3)") fail("el CSS no persistió al recargar");
if (!persisted.removed) fail("el remove no persistió al recargar");
console.log("✔ CSS y DOM persisten al recargar");

// --- puente del agente ---------------------------------------------------------

const bridge = (message) =>
  pageEval(`new Promise((resolve, reject) => {
    const requestId = "smoke-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("el puente no contestó"));
    }, 3000);
    function onMessage(event) {
      const data = event.data;
      if (!data || data.__pagefix !== 1 || data.requestId !== requestId) return;
      if (data.op || !("ok" in data)) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(data);
    }
    window.addEventListener("message", onMessage);
    window.postMessage({ __pagefix: 1, requestId, ...${JSON.stringify(message)} }, "*");
  })`);

const ping = await bridge({ op: "ping" });
if (!ping.ok || ping.result?.host !== "127.0.0.1") {
  fail(`el ping del puente falló: ${JSON.stringify(ping)}`);
}

const upsert = await bridge({
  op: "upsert",
  change: {
    title: "Bridge CSS",
    type: "css",
    host: "otro.com",
    css: "#title { color: rgb(4, 5, 6) !important; }",
  },
});
if (!upsert.ok) fail(`el upsert del puente falló: ${JSON.stringify(upsert)}`);
if (upsert.result?.host !== "127.0.0.1") {
  fail(`el puente no forzó el host: ${JSON.stringify(upsert.result)}`);
}
await sleep(400);
const bridgeColor = await pageEval(
  `getComputedStyle(document.getElementById("title")).color`,
);
if (bridgeColor !== "rgb(4, 5, 6)") {
  fail(`el cambio del puente no se aplicó: ${bridgeColor}`);
}
const bridgeId = upsert.result.id;

const disabled = await bridge({
  op: "setEnabled",
  id: bridgeId,
  enabled: false,
});
if (!disabled.ok) fail(`no se pudo apagar el cambio del puente: ${JSON.stringify(disabled)}`);
await sleep(400);
const bridgeOff = await pageEval(
  `getComputedStyle(document.getElementById("title")).color`,
);
if (bridgeOff === "rgb(4, 5, 6)") fail("el cambio del puente no se apagó");
console.log("✔ el puente del agente crea, aplica y apaga un cambio");

await setState(copyWith({ c_smoke_css: { enabled: false } }));
const cssOff = await pageEval(
  `getComputedStyle(document.body).backgroundColor`,
);
if (cssOff === "rgb(1, 2, 3)") fail("el CSS no se apagó en vivo");
await reloadPage();
const cssOffReload = await pageEval(
  `getComputedStyle(document.body).backgroundColor`,
);
if (cssOffReload === "rgb(1, 2, 3)") fail("el CSS apagado volvió al recargar");
console.log("✔ el CSS se apaga en vivo y sigue apagado al recargar");

await setState(copyWith({ c_smoke_hide: { enabled: false } }));
const hideOff = await pageEval(`({
  hidden: document.getElementById("banner")?.getAttribute("data-pf-hidden") || null,
  display: getComputedStyle(document.getElementById("banner")).display
})`);
if (hideOff.hidden !== null) fail("el atributo de hide no se revirtió");
if (hideOff.display === "none") fail("el banner sigue oculto");
console.log("✔ el hide se revierte en vivo");

await setState(copyWith({ c_smoke_remove: { enabled: false } }));
await reloadPage();
const restored = await pageEval(`document.getElementById("remove-me") !== null`);
if (!restored) fail("el nodo de remove no volvió después de recargar");
console.log("✔ el remove se restaura al recargar");

// --- JS (si el navegador lo permite) -------------------------------------------

const jsProbe = await swEval(`(async () => {
  try {
    if (!chrome.userScripts) return { ok: false, error: "sin API" };
    await chrome.userScripts.getScripts();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
})()`);

if (jsProbe.ok) {
  const changeJs = {
    id: "c_smoke_js",
    title: "Smoke JS",
    type: "js",
    enabled: true,
    host: "127.0.0.1",
    includeSubdomains: false,
    pathPrefix: null,
    source: "manual",
    note: "",
    code: "document.documentElement.dataset.pfSmoke = 'ok';",
    world: "USER_SCRIPT",
    runAt: "document_idle",
    createdAt: now,
    updatedAt: now,
  };
  const withJs = copyWith({});
  withJs.changes.push(changeJs);
  await setState(withJs);
  await sleep(900);
  await reloadPage();
  const jsApplied = await pageEval(`document.documentElement.dataset.pfSmoke || null`);
  if (jsApplied !== "ok") {
    const detail = await swEval(`JSON.stringify(Object.fromEntries(jsErrors))`);
    fail(`la regla JS no corrió: ${jsApplied} (${detail})`);
  }
  console.log("✔ la regla JS corre en cada carga");

  withJs.changes = withJs.changes.map((change) =>
    change.id === "c_smoke_js" ? { ...change, enabled: false } : change,
  );
  await setState(withJs);
  await sleep(900);
  await reloadPage();
  const jsOff = await pageEval(`document.documentElement.dataset.pfSmoke || null`);
  if (jsOff !== null) fail("la regla JS apagada siguió corriendo");
  console.log("✔ la regla JS se desregistra");
} else {
  console.log(`aviso: no se probó JS (${jsProbe.error})`);
}

// --- panel ---------------------------------------------------------------------

await swEval(
  `chrome.tabs.create({ url: "chrome-extension://${extensionId}/panel/panel.html" })`,
);
const panelTarget = await waitFor(async () => {
  const { targetInfos } = await send("Target.getTargets");
  return targetInfos.find(
    (target) => target.type === "page" && target.url.endsWith("/panel/panel.html"),
  );
}, 8000);
if (!panelTarget) fail("no se abrió el panel");
const panelSession = (
  await send("Target.attachToTarget", { targetId: panelTarget.targetId, flatten: true })
).sessionId;
await send("Runtime.enable", {}, panelSession);
await sleep(900);
const panelEval = (expression) => evaluate(panelSession, expression);
const panelBase = await evaluate(
  panelSession,
  `({
    title: document.title,
    picker: Boolean(document.querySelector("#sitePicker")),
    settings: Boolean(document.querySelector("#settingsBtn")),
    empty: Boolean(document.querySelector("#empty"))
  })`,
);
if (!panelBase.picker || !panelBase.settings) {
  fail(`el panel no renderizó: ${JSON.stringify(panelBase)}`);
}

await panelEval(`(() => {
  const picker = document.querySelector("#sitePicker");
  picker.value = "127.0.0.1";
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  return picker.value;
})()`);
await sleep(250);
const rows = await panelEval(
  `({ count: document.querySelectorAll("#list .row").length, host: document.querySelector("#sitePicker").value })`,
);
if (rows.count !== 4) fail(`el panel no listó los 4 cambios: ${JSON.stringify(rows)}`);

await panelEval(`document.querySelector("#newBtn").click()`);
await sleep(250);
const editorOpen = await panelEval(`document.querySelector("#editor").open`);
if (!editorOpen) fail("el panel no abrió el editor");

await panelEval(`(() => {
  document.querySelector("#fTitle").value = "Panel CSS";
  document.querySelector("#fCss").value = "#title { color: rgb(7, 8, 9) !important; }";
  document.querySelector("#saveBtn").click();
  return true;
})()`);
await sleep(800);

const afterSave = await swEval(`(async () => {
  const data = await chrome.storage.local.get(${JSON.stringify(KEY)});
  return data[${JSON.stringify(KEY)}];
})()`);
const panelChange = (afterSave.changes || []).find((change) => change.title === "Panel CSS");
if (!panelChange) fail("el panel no guardó el cambio nuevo");
const panelClosed = await panelEval(`document.querySelector("#editor").open`);
if (panelClosed) fail("el editor siguió abierto después de guardar");

await panelEval(`(() => {
  const input = [...document.querySelectorAll('#list input[data-act="toggle"]')]
    .find((item) => item.dataset.id === ${JSON.stringify(panelChange.id)});
  if (!input) return false;
  input.click();
  return true;
})()`);
await sleep(500);
const afterToggle = await swEval(`(async () => {
  const data = await chrome.storage.local.get(${JSON.stringify(KEY)});
  return data[${JSON.stringify(KEY)}];
})()`);
const toggled = (afterToggle.changes || []).find(
  (change) => change.id === panelChange.id,
);
if (!toggled || toggled.enabled !== false) {
  fail(`el panel no apagó el cambio: ${JSON.stringify(toggled)}`);
}

await panelEval(`(() => {
  const button = [...document.querySelectorAll('#list button[data-act="delete"]')]
    .find((item) => item.dataset.id === ${JSON.stringify(panelChange.id)});
  if (!button) return false;
  button.click();
  return true;
})()`);
await sleep(250);
const askOpen = await panelEval(`document.querySelector("#ask").open`);
if (!askOpen) fail("el panel no pidió confirmación para borrar");
await panelEval(`document.querySelector("#askConfirm").click()`);
await sleep(600);
const afterDelete = await swEval(`(async () => {
  const data = await chrome.storage.local.get(${JSON.stringify(KEY)});
  return data[${JSON.stringify(KEY)}];
})()`);
if ((afterDelete.changes || []).some((change) => change.id === panelChange.id)) {
  fail("el panel no borró el cambio");
}
if (!(afterDelete.trash || []).some((change) => change.id === panelChange.id)) {
  fail("el cambio borrado no fue a la papelera");
}
console.log("✔ el panel lista, crea, apaga y borra cambios");

// --- excepciones ---------------------------------------------------------------

const exceptions = events
  .filter((event) => event.method === "Runtime.exceptionThrown")
  .map(
    (event) =>
      event.params?.exceptionDetails?.exception?.description ||
      event.params?.exceptionDetails?.text ||
      "excepción",
  );
if (exceptions.length) fail(`excepciones: ${exceptions.join(" | ")}`);

console.log("✔ smoke completo");
clearTimeout(watchdog);
cleanup();
process.exit(0);
