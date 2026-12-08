/* Background: puente WebSocket entre el harness local y la pestaña de Gemini. */
"use strict";

const DEFAULT_PORT = 8787;

// Se sube a mano con cada cambio de este archivo. El puente lo compara con el
// que hay en disco: así sabe (y lo dice) si la extensión quedó con código viejo.
const CODE_VERSION = 56;
let ws = null;
let port = DEFAULT_PORT;
let reconnectTimer = null;
const pending = new Map(); // taskId -> { tabId, prompt, wantImages, timeoutMs, resolve }
let activeTask = null; // { id, tabId }
const log = []; // historial corto para el popup

function pushLog(kind, text) {
  const rec = { t: Date.now(), kind, text: String(text).slice(0, 300) };
  log.push(rec);
  while (log.length > 60) log.shift();
  // El mismo log va al puente: sin esto, depurar desde afuera es a ciegas.
  try { send({ type: "extlog", kind: rec.kind, text: rec.text }); } catch { /* sin socket */ }
}

function bridgeUrl() { return `ws://127.0.0.1:${port}`; }

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(msg)); return true; } catch { /* se reintenta */ }
  }
  return false;
}

function connect() {
  clearTimeout(reconnectTimer);
  // Un solo socket. El arranque normal y onInstalled se disparan casi juntos, y
  // abrir dos hacía que el puente tomara el cierre del viejo como "extensión
  // desconectada" aunque el nuevo siguiera vivo (y ahí se cortaba el latido).
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  try {
    ws = new WebSocket(bridgeUrl());
  } catch (e) {
    pushLog("error", "No pude abrir el socket: " + e.message);
    scheduleReconnect();
    return;
  }
  ws.onopen = () => {
    pushLog("ok", "Conectado al puente " + bridgeUrl());
    send({ type: "hello", version: chrome.runtime.getManifest().version, codeVersion: CODE_VERSION });
  };
  ws.onclose = () => { ws = null; scheduleReconnect(); };
  ws.onerror = () => { /* onclose se encarga */ };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleCommand(msg);
  };
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, 3000);
}

async function findGeminiTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && /gemini\.google\.com|flow\.google\.com/.test(active.url || "")) return active;
  const tabs = await chrome.tabs.query({ url: ["https://gemini.google.com/*", "https://flow.google.com/*"] });
  return tabs[0] || null;
}

function ask(tabId, message, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ ok: false, error: "sin respuesta del content script" });
    }, timeoutMs);
    try {
      chrome.tabs.sendMessage(tabId, message, (resp) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
        else resolve(resp || { ok: true });
      });
    } catch (e) {
      clearTimeout(timer);
      resolve({ ok: false, error: String(e && e.message || e) });
    }
  });
}

// Inyecta el content script si la pestaña se abrió antes de instalar la extensión.
async function ensureContent(tabId) {
  const ping = await ask(tabId, { kind: "PING" }, 2000);
  if (ping && ping.ok) return true;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await new Promise((r) => setTimeout(r, 300));
    const again = await ask(tabId, { kind: "PING" }, 3000);
    return !!(again && again.ok);
  } catch (e) {
    pushLog("error", "No pude inyectar en la pestaña: " + (e && e.message || e));
    return false;
  }
}

async function handleCommand(msg) {
  if (!msg || !msg.type) return;

  if (msg.type === "ping") {
    send({ type: "pong", at: Date.now() });
    revisarCodigoNuevo(msg.codeHash);
    return;
  }

  if (msg.type === "generate") {
    const taskId = msg.id || ("t" + Date.now());
    pushLog("task", `Tarea ${taskId}: ${String(msg.prompt || "").slice(0, 80)}`);
    send({ type: "accepted", id: taskId });
    try {
      const result = await runTask(taskId, msg);
      send({ type: "result", id: taskId, ...result });
      pushLog(result.ok ? "ok" : "error", `Tarea ${taskId}: ${result.ok ? "lista" : result.error}`);
    } catch (e) {
      send({ type: "result", id: taskId, ok: false, error: String(e && e.message || e) });
      pushLog("error", `Tarea ${taskId}: ${e && e.message || e}`);
    }
    return;
  }

  if (msg.type === "flow") {
    const taskId = msg.id || ("f" + Date.now());
    pushLog("task", `Flow ${taskId}: ${String(msg.prompt || "").slice(0, 80)}`);
    send({ type: "accepted", id: taskId });
    try {
      const result = await runFlowTask(taskId, msg);
      send({ type: "result", id: taskId, ...result });
      pushLog(result.ok ? "ok" : "error", `Flow ${taskId}: ${result.ok ? "lista" : result.error}`);
    } catch (e) {
      send({ type: "result", id: taskId, ok: false, error: String((e && e.message) || e) });
      pushLog("error", `Flow ${taskId}: ${(e && e.message) || e}`);
    }
    return;
  }

  if (msg.type === "capture") {
    const taskId = msg.id || ("c" + Date.now());
    const tab = await findGeminiTab();
    if (!tab) { send({ type: "result", id: taskId, ok: false, error: "no hay pestaña de Gemini/Flow" }); return; }
    if (!(await ensureContent(tab.id))) { send({ type: "result", id: taskId, ok: false, error: "sin content script" }); return; }
    const cap = await ask(tab.id, { kind: "CAPTURE_IMAGES", max: msg.max || 6 }, 30000);
    send({ type: "result", id: taskId, ok: !!(cap && cap.ok), images: (cap && cap.images) || [], error: cap && cap.error });
    return;
  }

  if (msg.type === "state") {
    const tab = await findGeminiTab();
    if (!tab) { send({ type: "result", id: msg.id, ok: false, error: "no hay pestaña de Gemini/Flow" }); return; }
    const st = await ask(tab.id, { kind: "DUMP_DOM" }, 15000);
    send({ type: "result", id: msg.id, ok: !!(st && st.ok), dump: st && st.dump, error: st && st.error });
    return;
  }

  // Canal generico hacia el script de Flow (investigar y depurar).
  // EVALUA JS en la pagina por el debugger: la CSP de la extension prohibe
  // 'unsafe-eval', asi que en el content script no se puede. Sirve para ver la
  // UI real de Flow (chips, menus, paneles) sin tocar la pantalla del usuario.
  // Clic REAL (evento de mouse de verdad) en unas coordenadas de la pagina.
  if (msg.type === "flow-click") {
    const tab = await ensureFlowTab(false).catch(() => null);
    if (!tab) { send({ type: "result", id: msg.id, ok: false, error: "no hay pestaña de Flow" }); return; }
    const x = Math.round(Number(msg.x));
    const y = Math.round(Number(msg.y));
    if (!isFinite(x) || !isFinite(y)) {
      send({ type: "result", id: msg.id, ok: false, error: "hacen falta x e y" });
      return;
    }
    const sesion = await cdpAbrir(tab.id);
    if (!sesion || !sesion.ok) {
      send({ type: "result", id: msg.id, ok: false, error: (sesion && sesion.error) || "no pude tomar el teclado" });
      return;
    }
    try {
      await flowClickAt(tab.id, x, y);
      send({ type: "result", id: msg.id, ok: true, x, y });
    } catch (e) {
      send({ type: "result", id: msg.id, ok: false, error: String((e && e.message) || e) });
    } finally {
      try { await cdpCerrar(); } catch { /* no critico */ }
    }
    return;
  }

  if (msg.type === "flow-eval") {
    const tab = await ensureFlowTab(false).catch(() => null);
    if (!tab) { send({ type: "result", id: msg.id, ok: false, error: "no hay pestaña de Flow" }); return; }
    const sesion = await cdpAbrir(tab.id);
    if (!sesion || !sesion.ok) {
      send({ type: "result", id: msg.id, ok: false, error: (sesion && sesion.error) || "no pude tomar el teclado" });
      return;
    }
    try {
      const r = await conTiempo(
        cdpSend(tab.id, "Runtime.evaluate", {
          expression: String(msg.codigo || "null"),
          returnByValue: true,
          awaitPromise: true,
        }),
        20000,
        "Runtime.evaluate"
      );
      const valor = r && r.result ? r.result.value : null;
      send({ type: "result", id: msg.id, ok: !(r && r.error), salida: valor, error: (r && r.error) || null });
    } finally {
      try { await cdpCerrar(); } catch { /* no critico */ }
    }
    return;
  }

  if (msg.type === "flow-cmd") {
    const crear = msg.kind === "ENSURE_PROJECT";
    const prep = await prepararFlow(crear);
    if (!prep.ok) { send({ type: "result", id: msg.id, ok: false, error: prep.error }); return; }
    const tab = prep.tab;
    const clase = Object.assign({}, msg);
    delete clase.type;
    delete clase.id;
    const r = await ask(tab.id, clase, 30000);
    send({ type: "result", id: msg.id, ok: !!(r && r.ok), salida: r || null });
    return;
  }

  if (msg.type === "flow-dump") {
    const prep = await prepararFlow(false);
    if (!prep.ok) { send({ type: "result", id: msg.id, ok: false, error: prep.error }); return; }
    const tab = prep.tab;
    const d = await ask(tab.id, { kind: "DUMP" }, 20000);
    send({ type: "result", id: msg.id, ok: !!(d && d.ok), dump: d || null });
    return;
  }

  if (msg.type === "flow-menu") {
    const prep = await prepararFlow(false);
    if (!prep.ok) { send({ type: "result", id: msg.id, ok: false, error: prep.error }); return; }
    const tab = prep.tab;
    const m = await ask(tab.id, { kind: "MENU_PARAMS" }, 20000);
    send({ type: "result", id: msg.id, ok: !!(m && m.ok), menu: m || null });
    return;
  }

  // Abre una URL de Flow en la pestaña de Flow (por ejemplo un proyecto que ya
  // existe). Solo flow.google.com: es la unica pagina que se puede tocar.
  if (msg.type === "flow-abrir") {
    const tab = await ensureFlowTab(true).catch(() => null);
    if (!tab) { send({ type: "result", id: msg.id, ok: false, error: "no hay pestaña de Flow" }); return; }
    const url = String(msg.url || "");
    if (!/^https:\/\/flow\.google\.com\//.test(url)) {
      send({ type: "result", id: msg.id, ok: false, error: "solo se permiten URLs de flow.google.com" });
      return;
    }
    try {
      await chrome.tabs.update(tab.id, { url });
      send({ type: "result", id: msg.id, ok: true, url });
    } catch (e) {
      send({ type: "result", id: msg.id, ok: false, error: String((e && e.message) || e) });
    }
    return;
  }

  if (msg.type === "flow-inspect") {
    const prep = await prepararFlow(false);
    if (!prep.ok) { send({ type: "result", id: msg.id, ok: false, error: prep.error }); return; }
    const tab = prep.tab;
    const ins = await ask(tab.id, { kind: "INSPECCIONAR" }, 20000);
    send({ type: "result", id: msg.id, ok: !!(ins && ins.ok), inspeccion: ins || null, estado: await (async () => { const e = await ask(tab.id, { kind: "GET_STATE" }, 8000); return e && e.state; })() });
    return;
  }

  if (msg.type === "flow-probe") {
    const prep = await prepararFlow(true);
    if (!prep.ok) { send({ type: "result", id: msg.id, ok: false, error: prep.error }); return; }
    const tab = prep.tab;
    const prueba = await flowProbe(tab.id, msg.text || "SONDEO-1234", msg.forzar);
    send({ type: "result", id: msg.id, ...prueba });
    return;
  }

  // Lista de pestañas, sin content script: sirve para diagnosticar cuando la
  // página no responde (estado, si está descartada, cuál es la de Flow).
  if (msg.type === "flow-tabs") {
    try {
      const todos = await conTiempo(chrome.tabs.query({}), 8000, "tabs.query");
      if (todos && todos.ok === false) throw new Error(todos.error);
      send({ type: "result", id: msg.id, ok: true, tabs: (todos || []).map((t) => ({
        id: t.id, url: (t.url || "").slice(0, 140), status: t.status,
        discarded: !!t.discarded, active: !!t.active, windowId: t.windowId,
      })) });
    } catch (e) { send({ type: "result", id: msg.id, ok: false, error: String((e && e.message) || e) }); }
    return;
  }

  // Diagnostico de la inyeccion: prueba cada camino por separado y devuelve el
  // error real. Sirve para saber si la carpeta cargada es la del repo y por que
  // chrome.scripting no contesta.
  if (msg.type === "flow-diag") {
    const tab = await ensureFlowTab(false).catch(() => null);
    const out = {
      codigo: CODE_VERSION, manifiesto: chrome.runtime.getManifest().version,
      base: chrome.runtime.getURL(""), tab: tab ? tab.id : null, url: tab ? tab.url : null,
    };
    if (tab) {
      try {
        const r = await conTiempo(chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => 1 + 1 }), 8000, "func");
        out.func = r;
      } catch (e) { out.funcError = String((e && e.message) || e); }
      try {
        const r2 = await conTiempo(chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["flow.js"] }), 8000, "files");
        out.files = r2;
      } catch (e) { out.filesError = String((e && e.message) || e); }
      try {
        out.ping = await ask(tab.id, { kind: "PING" }, 3000);
      } catch (e) { out.pingError = String((e && e.message) || e); }
      try {
        out.version = await ask(tab.id, { kind: "VERSION" }, 3000);
      } catch (e) { out.versionError = String((e && e.message) || e); }
    }
    send({ type: "result", id: msg.id, ok: true, diag: out });
    return;
  }

  if (msg.type === "flow-state") {
    const prep = await prepararFlow(false);
    if (!prep.ok) { send({ type: "result", id: msg.id, ok: false, error: prep.error }); return; }
    const tab = prep.tab;
    const st = await ask(tab.id, { kind: "GET_STATE" }, 15000);
    send({ type: "result", id: msg.id, ok: !!(st && st.ok), state: st && st.state, error: st && st.error });
    return;
  }

  send({ type: "error", error: "comando desconocido: " + msg.type });
}

async function runTask(taskId, msg) {
  const tab = await findGeminiTab();
  if (!tab) return { ok: false, error: "No hay pestaña abierta de gemini.google.com ni flow.google.com" };
  if (!(await ensureContent(tab.id))) return { ok: false, error: "No pude conectar con la pestaña (probá recargarla)" };

  const st = await ask(tab.id, { kind: "GET_STATE" }, 8000);
  if (!st || !st.ok || !st.state || !st.state.ready) {
    return { ok: false, error: "El chat no está listo en esa pestaña" + (st && st.state && st.state.detail ? ": " + st.state.detail : "") };
  }

  if (msg.images && msg.images.length) {
    const att = await ask(tab.id, { kind: "ATTACH_IMAGES", images: msg.images }, 60000);
    if (!att || !att.ok) return { ok: false, error: "No pude adjuntar imágenes: " + (att && att.error) };
  }

  const sent = await ask(tab.id, { kind: "SEND", prompt: msg.prompt || "", human: msg.human !== false }, 120000);
  if (!sent || !sent.ok) return { ok: false, error: "No pude enviar el mensaje: " + (sent && sent.error) };

  activeTask = { id: taskId, tabId: tab.id };
  // La espera vive acá, en el service worker, y no en la pestaña.
  // En pestañas de segundo plano Chrome frena los timers del content script.
  const waited = await waitForAnswer(tab.id, msg.waitMs || 180000);
  activeTask = null;
  if (!waited.ok) return { ok: false, error: waited.error };

  const out = { ok: true, text: (waited.text || "").slice(0, 20000), images: [], mode: sent.mode };
  if (msg.wantImages !== false) {
    const cap = await ask(tab.id, { kind: "CAPTURE_IMAGES", max: msg.maxImages || 4 }, 60000);
    if (cap && cap.ok && cap.images) out.images = cap.images;
    out.imageError = cap && cap.error;
  }
  return out;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Sondea la pestaña cada 2 s y decide cuándo terminó la respuesta.
async function waitForAnswer(tabId, timeoutMs) {
  const t0 = Date.now();
  let last = "";
  let stableSince = 0;
  let sawGen = false;
  while (Date.now() - t0 < timeoutMs) {
    await sleep(2000);
    const p = await ask(tabId, { kind: "POLL" }, 10000);
    if (!p || !p.ok) continue;
    if (p.generating) {
      sawGen = true;
      stableSince = 0;
      if (p.text) last = p.text;
      continue;
    }
    const cur = p.text || "";
    if (cur !== last) { last = cur; stableSince = 0; continue; }
    if (!stableSince) stableSince = Date.now();
    const stableFor = Date.now() - stableSince;
    if (last && stableFor > 3000) return { ok: true, text: last };
    if (!last && stableFor > 5000 && sawGen) return { ok: true, text: "" };
  }
  return { ok: false, error: "timeout esperando la respuesta" + (last ? " (había texto parcial)" : "") };
}

// --- Flow: entrada real por CDP -------------------------------------------------
// Flow ignora los eventos sintéticos: el texto y el Enter van por el API debugger,
// que produce eventos confiables (isTrusted). Se adjunta solo para enviar y se suelta.

const FLOW_SCRIPT_VERSION = 46;

const FLOW_TAB_KEY = "flowTabId";

// Cuenta de Google con la que se trabaja SIEMPRE (la del plan Pro). El indice
// /u/N no sirve: se corre cuando se agrega o se quita una cuenta y el sistema
// terminaba generando con otra cuenta (y con OTRO modelo). Se resuelve por email.
const CUENTA_FLOW = "gohcreppyss@gmail.com";

// Email de la cuenta con la que esta abierta la pestana, leido del avatar de
// Google. Va por scripting (no por el content script) para poder comprobarlo
// antes de inyectarlo.
async function emailDeLaPestana(tabId) {
  try {
    const r = await conTiempo(chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const t = [...document.querySelectorAll('[aria-label*="@"]')]
          .map((e) => e.getAttribute("aria-label") || "")
          .find((x) => x.includes("@"));
        const m = t && t.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
        return m ? m[0] : null;
      },
    }), 6000, "leer la cuenta");
    if (Array.isArray(r) && r[0] && typeof r[0].result === "string") return r[0].result;
    return null;
  } catch { return null; }
}

// Deja la pestana en la cuenta Pro. Si ya esta, cuesta una sola lectura.
async function asegurarCuenta(tabId) {
  for (let i = 0; i < 8; i++) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return { ok: false, cuenta: null };
    if (t.status === "complete") break;
    await new Promise((r) => setTimeout(r, 800));
  }
  const actual = await emailDeLaPestana(tabId);
  if (actual && actual.toLowerCase() === CUENTA_FLOW.toLowerCase()) return { ok: true, cuenta: actual, cambió: false };
  pushLog("task", "La pestaña de Flow está en " + (actual || "una cuenta desconocida") + " y no en " + CUENTA_FLOW + ": busco la cuenta correcta.");
  for (let i = 0; i < 6; i++) {
    try {
      await conTiempo(chrome.tabs.update(tabId, { url: "https://flow.google.com/u/" + i + "/" }), 8000, "navegar");
    } catch { continue; }
    await new Promise((r) => setTimeout(r, 3500));
    const email = await emailDeLaPestana(tabId);
    if (email && email.toLowerCase() === CUENTA_FLOW.toLowerCase()) {
      pushLog("task", "Cuenta Pro encontrada en /u/" + i + "/ (" + email + ").");
      return { ok: true, cuenta: email, índice: i, cambió: true };
    }
  }
  pushLog("error", "No encontré la cuenta " + CUENTA_FLOW + " entre las sesiones de Chrome.");
  return { ok: false, cuenta: actual };
}

async function marcarPestanaPropia(tabId) {
  // storage.LOCAL y no session: session se borra cuando la extensión se recarga
  // (y se recarga sola con cada cambio de código), así que se olvidaba la pestaña
  // y abría una nueva cada vez. Cinco pedidos, cinco pestañas.
  try { await chrome.storage.local.set({ [FLOW_TAB_KEY]: tabId }); } catch { /* sin storage */ }
}

async function pestanaRecordada() {
  for (const area of [chrome.storage.local, chrome.storage.session]) {
    try {
      const o = await area.get(FLOW_TAB_KEY);
      const id = o && o[FLOW_TAB_KEY];
      if (!id) continue;
      const t = await chrome.tabs.get(id).catch(() => null);
      if (t && /flow\.google\.com/.test(t.url || "")) return t;
    } catch { /* sin storage */ }
  }
  return null;
}

// LA pestaña de Flow. Siempre la misma: si ya hay una abierta se usa ESA y recién
// se crea una nueva si no hay ninguna. El orden es:
//   1. la que ya usamos antes (recordada),
//   2. la que está en nuestro grupo "Generador Fotos",
//   3. cualquier pestaña de Flow que tenga abierta el usuario,
//   4. crearla.
async function buscarFlow() {
  const recordada = await pestanaRecordada();
  if (recordada) return recordada;
  try {
    const grupos = await chrome.tabGroups.query({ title: GROUP_TITLE });
    if (grupos.length) {
      const enGrupo = await chrome.tabs.query({ groupId: grupos[0].id });
      const nuestra = (enGrupo || []).find((t) => /flow\.google\.com/.test(t.url || ""));
      if (nuestra) {
        await marcarPestanaPropia(nuestra.id);
        return nuestra;
      }
    }
  } catch { /* sin grupos */ }
  const abierta = await findFlowTab();
  if (abierta) {
    await marcarPestanaPropia(abierta.id);
    pushLog("task", "Uso la pestaña de Flow que ya estaba abierta (no abro otra).");
    return abierta;
  }
  return null;
}

// Cualquier pestaña de Flow: SOLO para consultas de lectura (no se mueve ni se agrupa).
// Antes se usaba también para generar, y eso movía de ventana la pestaña del usuario.
async function findFlowTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && /flow\.google\.com/.test(active.url || "")) return active;
  const tabs = await chrome.tabs.query({ url: ["https://flow.google.com/*"] });
  return tabs[0] || null;
}

// Devuelve una pestaña de Flow LISTA para hablar con ella.
// Si la de siempre quedó ZOMBI (el renderer no responde: executeScript no
// resuelve nunca, ni con techo de tiempo, y recargarla no la revive), se la cierra
// y se abre una nueva. Es la única forma de recuperarla sin que el usuario
// recargue Chrome a mano.
async function prepararFlow(crear) {
  let tab = await ensureFlowTab(crear).catch(() => null);
  if (!tab) return { ok: false, error: "no hay pestaña de Flow" };
  const cuenta = await asegurarCuenta(tab.id);
  if (!cuenta.ok) return { ok: false, error: "la pestaña de Flow no está en la cuenta " + CUENTA_FLOW };
  if (cuenta.cambió) await new Promise((r) => setTimeout(r, 1200));
  if (await ensureFlowContent(tab.id)) return { ok: true, tab };
  if (activeTask) return { ok: false, error: "sin content script en Flow (hay una tarea en curso)" };
  pushLog("task", "La pestaña de Flow no responde (renderer muerto): la cierro y abro una nueva.");
  await conTiempo(chrome.tabs.remove(tab.id).catch(() => null), 6000, "cerrar la pestaña");
  await new Promise((r) => setTimeout(r, 1500));
  tab = await ensureFlowTab(true).catch(() => null);
  if (tab && (await ensureFlowContent(tab.id))) return { ok: true, tab };
  return { ok: false, error: "sin content script en Flow" };
}

// Se asegura de que la pestaña corra la versión actual del script.
// Los content scripts NO se actualizan solos al recargar la extensión: si la
// versión no coincide, se recarga la pestaña una vez y queda al día.
async function ensureFlowContent(tabId) {
  const v = await ask(tabId, { kind: "VERSION" }, 2500);
  if (v && v.ok && v.version === FLOW_SCRIPT_VERSION) return true;

  // Una pestana DESCARTADA por el ahorro de memoria de Chrome no ejecuta scripts y
  // chrome.scripting.executeScript no resuelve NUNCA (ni error ni promesa cumplida):
  // el handler entero quedaba colgado y el puente decia "sin resultado para ese id".
  // Se la despierta recargandola.
  const tabAhora = await conTiempo(chrome.tabs.get(tabId).catch(() => null), 5000, "tabs.get");
  if (tabAhora && tabAhora.discarded) {
    pushLog("task", "La pestana de Flow estaba descartada por ahorro de memoria: la recargo para despertarla.");
    await conTiempo(chrome.tabs.reload(tabId), 10000, "recargar la pestana");
    await new Promise((r) => setTimeout(r, 3000));
  }

  // Primero se INYECTA (es instantáneo y no toca la página). Recargar era lo
  // primero y con una generación en curso eso la cortaba en seco.
  // Si NO hay ningún script en la página, inyectarlo alcanza (y no se recarga nada).
  // Si HAY uno viejo, en cambio, contesta primero con un contexto ya muerto y su
  // respuesta nunca llega: la única forma de quedar limpio es recargar la pestaña.
  if (!v || !v.ok) {
    try {
      const iny = await conTiempo(chrome.scripting.executeScript({ target: { tabId }, files: ["flow.js"] }), 8000, "inyectar flow.js");
      if (iny && iny.ok === false) throw new Error(iny.error);
      await new Promise((r) => setTimeout(r, 600));
      const vi = await ask(tabId, { kind: "VERSION" }, 5000);
      if (vi && vi.ok && vi.version === FLOW_SCRIPT_VERSION) return true;
    } catch (e) {
      pushLog("error", "No pude inyectar flow.js (¿la página no está cargada?): " + ((e && e.message) || e));
    }
  }

  if (activeTask) {
    pushLog("task", "Script de Flow desactualizado y hay una tarea en curso: no recargo la pestaña.");
    return false;
  }

  pushLog("task", "Script de Flow desactualizado: recargo la pestaña.");
  await conTiempo(chrome.tabs.reload(tabId), 10000, "recargar la pestana");
  // Ojo: el "status" puede seguir en "complete" de la carga ANTERIOR durante unos
  // segundos, así que primero se le da tiempo a que la recarga arranque de verdad.
  await new Promise((r) => setTimeout(r, 2500));
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 700));
    const t = await conTiempo(chrome.tabs.get(tabId).catch(() => null), 5000, "tabs.get");
    if (t && t.status === "complete") break;
  }
  await new Promise((r) => setTimeout(r, 1500));

  // El content script tarda en aparecer después de la recarga: se insiste.
  for (let i = 0; i < 6; i++) {
    const v2 = await ask(tabId, { kind: "VERSION" }, 5000);
    if (v2 && v2.ok && v2.version === FLOW_SCRIPT_VERSION) return true;
    await new Promise((r) => setTimeout(r, 1200));
  }

  // Último recurso: inyectarlo a mano.
  try {
    const iny3 = await conTiempo(chrome.scripting.executeScript({ target: { tabId }, files: ["flow.js"] }), 8000, "inyectar flow.js");
    if (iny3 && iny3.ok === false) throw new Error(iny3.error);
    await new Promise((r) => setTimeout(r, 600));
    const v3 = await ask(tabId, { kind: "VERSION" }, 5000);
    return !!(v3 && v3.ok && v3.version === FLOW_SCRIPT_VERSION);
  } catch (e) {
    pushLog("error", "No pude preparar la pestaña de Flow: " + ((e && e.message) || e));
    return false;
  }
}

// Techo de tiempo para una promesa que puede no resolver NUNCA.
// chrome.debugger.sendCommand no tiene timeout propio: si el attach quedó roto, la
// promesa se queda colgada y con ella el bucle entero (una tarea quedó pendiente
// para siempre y el sistema parecía dormido).
function conTiempo(promesa, ms, etiqueta) {
  return Promise.race([
    promesa,
    new Promise((r) => setTimeout(() => r({ ok: false, error: (etiqueta || "operación") + " sin respuesta en " + ms + " ms" }), ms)),
  ]);
}

async function cdpSend(tabId, method, params) {
  return await chrome.debugger.sendCommand({ tabId }, method, params || {});
}

// --- Sesión CDP por tarea -------------------------------------------------------
// Antes cada acción tomaba y soltaba el debugger: 8-10 ciclos por envío. Cada attach
// dibuja la barra "está depurando este navegador" y esa barra CAMBIA EL ALTO del
// viewport, así que las coordenadas medidas antes del attach quedaban corridas.
// Una sola sesión por tarea arregla las dos cosas (y el envío deja de reintentar).
let cdpSesion = null;

async function cdpAbrir(tabId) {
  if (cdpSesion && cdpSesion.tabId === tabId) {
    // La sesion puede estar MUERTA: si la pestana se recargo, el contexto que
    // se creo ya no existe y todo comando responde "Cannot find context". Se
    // comprueba con una llamada barata y, si falla, se vuelve a tomar.
    const vivo = await cdpSend(tabId, "Runtime.evaluate", { expression: "1", returnByValue: true })
      .then(() => true)
      .catch(() => false);
    if (vivo) return { ok: true, yaAbierto: true, ...cdpSesion };
    pushLog("task", "La sesion del teclado estaba caduca (la pestana se recargo): la vuelvo a tomar.");
    await cdpCerrar();
  }
  if (cdpSesion) await cdpCerrar();
  const att = await conTiempo(chrome.debugger.attach({ tabId }, "1.3").then(() => ({ ok: true })).catch((e) => ({ ok: false, error: (e && e.message) || String(e) })), 8000, "attach");
  if (!att || !att.ok) {
    return { ok: false, error: "No pude tomar el teclado (¿DevTools abierto en esa pestaña?): " + ((att && att.error) || "sin respuesta") };
  }
  cdpSesion = { tabId, focoEmulado: false, lifecycle: false };
  // 1. La página CREE que tiene el foco aunque la ventana esté detrás: el Enter y el
  //    clic dejan de depender de que el usuario esté mirando. Es lo que usa Puppeteer
  //    para las pestañas de segundo plano.
  try {
    await cdpSend(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true });
    cdpSesion.focoEmulado = true;
  } catch (e) { cdpSesion.errorFoco = String((e && e.message) || e); }
  // 2. Y si la pestaña está oculta, se la marca como activa: Flow dibuja el composer
  //    igual. Es lo que evita mover ventanas y robarle la pantalla al usuario.
  try {
    await cdpSend(tabId, "Page.enable", {});
    await cdpSend(tabId, "Page.setWebLifecycleState", { state: "active" });
    cdpSesion.lifecycle = true;
  } catch (e) { cdpSesion.errorLifecycle = String((e && e.message) || e); }
  return { ok: true, ...cdpSesion };
}

// Volver a marcarla activa: Chrome puede volver a marcarla oculta mientras corre.
async function cdpReafirmar(tabId) {
  if (!cdpSesion || cdpSesion.tabId !== tabId) return { ok: false };
  try {
    await cdpSend(tabId, "Page.setWebLifecycleState", { state: "active" });
    cdpSesion.lifecycle = true;
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

async function cdpCerrar() {
  const s = cdpSesion;
  cdpSesion = null;
  if (!s) return;
  try { await chrome.debugger.detach({ tabId: s.tabId }); } catch { /* ya suelto */ }
}

try {
  chrome.debugger.onDetach.addListener((src) => {
    if (cdpSesion && src && src.tabId === cdpSesion.tabId) cdpSesion = null;
  });
} catch { /* sin permiso de debugger */ }

async function withDebugger(tabId, fn) {
  // Dentro de una tarea la sesión ya está abierta: se usa y NO se suelta.
  if (cdpSesion && cdpSesion.tabId === tabId) {
    try { return await fn(); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    return { ok: false, error: "No pude tomar el teclado (¿DevTools abierto en esa pestaña?): " + ((e && e.message) || e) };
  }
  try {
    return await fn();
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    try { await chrome.debugger.detach({ tabId }); } catch { /* ya suelto */ }
  }
}

// Escribe el prompt en el composer (sin enviar). Entrada real vía CDP.
async function flowType(tabId, text) {
  return await withDebugger(tabId, async () => {
    await cdpSend(tabId, "Input.insertText", { text });
    await new Promise((r) => setTimeout(r, 350 + Math.random() * 500));
    return { ok: true };
  });
}

// Manda el Enter REAL. Sin esto Flow no genera.
async function flowSendEnter(tabId) {
  return await withDebugger(tabId, async () => {
    const base = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyDown", text: "\r", unmodifiedText: "\r", ...base });
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
    return { ok: true };
  });
}

// Activa la pestaña un momento y recuerda a quién hay que devolverle el foco.
// Algunos eventos reales no llegan si la pestaña nunca se dibujó (grupo colapsado).
async function activarUnMomento(tabId) {
  try {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return { ok: false, error: "la pestaña no existe" };
    if (t.active) return { ok: true, yaEstaba: true, anterior: null };
    const [act] = await chrome.tabs.query({ active: true, windowId: t.windowId });
    const anterior = act ? act.id : null;
    await chrome.tabs.update(tabId, { active: true });
    await new Promise((r) => setTimeout(r, 1400)); // que se dibuje
    pushLog("task", "Activé la pestaña un momento para poder enviar.");
    return { ok: true, anterior };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Devuelve el foco al usuario y vuelve a dejar nuestro grupo colapsado.
async function devolverFoco(anterior, groupId) {
  try {
    if (anterior) await chrome.tabs.update(anterior, { active: true });
  } catch { /* la pestaña del usuario pudo cerrarse */ }
  try {
    if (groupId) await chrome.tabGroups.update(groupId, { collapsed: true });
  } catch { /* sin permiso o sin grupo */ }
}
// Escribe el prompt y COMPRUEBA que haya entrado. Si no entró, prueba de nuevo
// tecla por tecla. Sin texto, el botón de enviar queda deshabilitado: el Enter
// y el clic no hacen nada, y el error parece ser del envío cuando no lo es.
// Clic real (CDP) en una coordenada del viewport. Sirve para tocar afuera y
// cerrar un panel abierto, que es lo que tapa el botón de enviar.
async function flowClickAt(tabId, x, y) {
  return await withDebugger(tabId, async () => {
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 0 });
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await new Promise((r) => setTimeout(r, 60));
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    return { ok: true };
  });
}

// Clic REAL en la caja de texto. Es lo único que le da el foco de verdad cuando la
// ventana no lo tiene: focus() por código mueve activeElement pero Chrome no lo
// respeta, y el Enter termina en el body (de ahí los 43 s de reintentos).
// De paso cierra cualquier panel que haya quedado abierto tapando la caja.
async function flowClickComposer(tabId) {
  const st = await ask(tabId, { kind: "COMPOSER_BOX" }, 8000);
  if (!st || !st.ok || !st.box) return { ok: false, error: (st && st.error) || "sin coordenadas de la caja" };
  const { x, y } = st.box;
  return await withDebugger(tabId, async () => {
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 0 });
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await new Promise((r) => setTimeout(r, 40));
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    await new Promise((r) => setTimeout(r, 120));
    const st2 = await ask(tabId, { kind: "GET_STATE" }, 8000);
    const s2 = (st2 && st2.state) || {};
    return { ok: true, focoEnComposer: !!s2.focoEnComposer, overlay: !!s2.overlayAbierto, donde: s2.focoEn };
  });
}

async function flowWritePrompt(tabId, texto) {
  const esperado = String(texto || "").slice(0, 24);
  const intentos = [];

  // El texto tiene que estar Y el botón de enviar habilitado: si el editor
  // (ProseMirror) no lo registró, el texto se ve pero el envío queda apagado.
  const leer = async () => {
    const st = await ask(tabId, { kind: "QUICK_STATE" }, 8000);
    const s = (st && st.state) || {};
    return {
      texto: s.text || "",
      habilitado: s.submitDisponible !== false,
      ok: !!(s.text || "").includes(esperado) && s.submitDisponible !== false,
    };
  };

  // Se espera una CONDICIÓN, no un tiempo fijo. Los 450 ms a ciegas eran parte de
  // los 12 s que tardaba escribir: cuando el texto entraba en 80 ms, igual se
  // esperaba el resto.
  const verificar = async (maxMs) => {
    const t = Date.now();
    let ultimo = await leer();
    while (!ultimo.ok && Date.now() - t < maxMs) {
      await new Promise((r) => setTimeout(r, 60));
      ultimo = await leer();
    }
    return ultimo;
  };

  const enfocar = async () => {
    await ask(tabId, { kind: "FOCUS_COMPOSER" }, 10000);
    const box = await ask(tabId, { kind: "COMPOSER_BOX" }, 5000);
    if (box && box.ok && box.box) {
      await withDebugger(tabId, async () => {
        await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x: box.box.x, y: box.box.y, button: "left", clickCount: 1 });
        await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x: box.box.x, y: box.box.y, button: "left", clickCount: 1 });
      });
    }
  };

  const limpiarSiHaceFalta = async () => {
    const s = await leer();
    if (s.texto) {
      await enfocar();
      await flowClearReal(tabId);
      const s2 = await leer();
      if (s2.texto) await ask(tabId, { kind: "CLEAR_PROMPT" }, 5000);
    }
  };

  // Vía 1: insertText, una sola orden. La más rápida y aguanta acentos y emojis.
  const escribirDeUna = async () => {
    await flowEscape(tabId);
    await enfocar();
    await limpiarSiHaceFalta();
    return await withDebugger(tabId, async () => {
      await cdpSend(tabId, "Input.insertText", { text: texto });
      return { ok: true };
    });
  };

  // Vía 2: una tecla real por carácter. Es el respaldo: la que el editor registra
  // siempre (y la que sirve si el texto quedó en un estado raro).
  const escribirConTeclas = async () => {
    await flowEscape(tabId);
    await enfocar();
    await limpiarSiHaceFalta();
    return await withDebugger(tabId, async () => {
      // Con la 'key' puesta y una pausa irregular: la pagina ve un tecleo
      // (keydown+keyup por caracter, con su key), no un texto que aparece de
      // golpe. 'key' vacia o pausas de 1 ms delatan la maquina.
      for (const ch of String(texto || "")) {
        await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, key: ch });
        await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyUp", key: ch });
        await new Promise((r) => setTimeout(r, 14 + Math.floor(Math.random() * 46)));
      }
      return { ok: true };
    });
  };

  // El tecleo va PRIMERO: es la forma que ve la pagina y la que no delata. El
  // insertText queda de respaldo (mas rapido, pero la pagina ve el texto entero
  // en un solo evento y ningun keydown: la forma de un pegado que no existe).
  for (const [via, escribir, espera] of [["tecla por tecla", escribirConTeclas, 4000], ["insertText", escribirDeUna, 1200]]) {
    const r = await escribir();
    const leido = await verificar(espera);
    intentos.push({ via, ok: r.ok, error: r.error || null, entro: leido.ok, texto: leido.texto, botonHabilitado: leido.habilitado });
    if (r.ok && leido.ok) return { ok: true, via, intentos };
  }

  const ultimo = intentos[intentos.length - 1] || {};
  return {
    ok: false,
    error: ultimo.entro
      ? "el texto entró pero el botón de enviar sigue deshabilitado"
      : "el texto no entró en la caja de texto",
    composerText: ultimo.texto,
    intentos,
  };
}

// Borra la caja con Ctrl+A y Supr REALES. El borrado sintético pelea con
// ProseMirror y deja el editor en un estado que después no acepta el Enter.
async function flowClearReal(tabId) {
  return await withDebugger(tabId, async () => {
    const a = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 };
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyDown", ...a });
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...a });
    await new Promise((r) => setTimeout(r, 150));
    const del = { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 };
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyDown", ...del });
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...del });
    return { ok: true };
  });
}

// Escape real: cierra los menús de ajustes. Si quedan abiertos, su capa tapa el
// botón de enviar y se come el Enter.
async function flowEscape(tabId) {
  return await withDebugger(tabId, async () => {
    const esc = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyDown", ...esc });
    await cdpSend(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...esc });
    return { ok: true };
  });
}
// La pestaña de Flow: la busca y, si no existe, la abre en su grupo.
// Sin esto, cualquier comando que llegue antes que la generación falla con
// "no hay pestaña de Flow" y hay que pedir a mano que se abra.
async function ensureFlowTab(crear = true) {
  const existente = await buscarFlow();
  if (existente) return existente; // una sola pestaña, siempre la misma
  if (!crear) return null;
  pushLog("task", "No había ninguna pestaña de Flow: la abro yo.");
  let tab = null;
  // Una ventana cualquiera. OJO: la lista de ventanas puede venir vacía o fallar
  // (nos pasó, y el catch lo escondía), así que primero se pregunta por las
  // pestañas, que siempre contestan, y recién después por las ventanas.
  let ventanaId = null;
  try {
    const pestañas = await chrome.tabs.query({});
    const con = (pestañas || []).find((t) => typeof t.windowId === "number" && t.windowId >= 0);
    if (con) ventanaId = con.windowId;
  } catch (e) {
    pushLog("error", "No pude listar las pestañas: " + ((e && e.message) || e));
  }
  if (ventanaId === null) {
    try {
      const ventanas = await chrome.windows.getAll();
      if (ventanas && ventanas.length) ventanaId = ventanas[0].id;
    } catch (e) {
      pushLog("error", "No pude listar las ventanas: " + ((e && e.message) || e));
    }
  }
  if (ventanaId !== null) {
    try {
      tab = await chrome.tabs.create({ url: "https://flow.google.com/", active: false, windowId: ventanaId });
    } catch (e) {
      pushLog("error", "No pude crear la pestaña: " + ((e && e.message) || e));
    }
  }
  if (!tab) {
    // Sin ventana conocida: se crea una, sin foco.
    pushLog("task", "Chrome no tenía ninguna ventana usable: creo una (sin foco).");
    try {
      const w = await chrome.windows.create({ url: "https://flow.google.com/", focused: false });
      tab = (w && w.tabs && w.tabs[0]) ? w.tabs[0] : null;
      if (!tab && w && w.id !== undefined) {
        // La ventana se creó pero no me devolvió la pestaña: la busco por su ventana.
        for (let i = 0; i < 20 && !tab; i++) {
          await new Promise((r) => setTimeout(r, 400));
          const suyas = await chrome.tabs.query({ windowId: w.id }).catch(() => []);
          if (suyas && suyas.length) tab = suyas[0];
        }
      }
    } catch (e) {
      pushLog("error", "No pude crear la ventana: " + ((e && e.message) || e));
    }
  }
  if (!tab) return null;
  tab.creada = true; // la abrimos nosotros: es la única que se puede agrupar
  await marcarPestanaPropia(tab.id);
  await ensureGroup(tab.id);
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 900));
    const t = await chrome.tabs.get(tab.id).catch(() => null);
    if (t && t.status === "complete") break;
  }
  await new Promise((r) => setTimeout(r, 2000));
  pushLog("task", "Pestaña de Flow abierta.");
  return tab;
}
// --- Visibilidad para escribir ---------------------------------------------------
// Flow NO dibuja la caja de texto si la pestaña no está visible: en segundo plano
// `hasComposer` es false y por eso el texto nunca entraba. Comprobado con el sondeo.
//
// Plan A (el bueno): vista dividida. La pestaña de Flow se ve al lado de la del
// usuario, Chrome la dibuja, y el usuario sigue viendo lo suyo. Chrome 155 tiene
// chrome.tabs.createSplit / unsplit para esto.
// Plan B: activar la pestaña un momento (funciona seguro, pero se lleva el foco).

const SPLIT_NONE = -1;

function enSplit(tab) {
  return !!(tab && tab.splitViewId !== undefined && tab.splitViewId !== null && tab.splitViewId !== SPLIT_NONE);
}

// ¿La pestaña ya tiene la caja de texto? Es la prueba de verdad de que está visible.
async function hayComposer(tabId) {
  const st = await ask(tabId, { kind: "GET_STATE" }, 8000);
  return !!(st && st.state && st.state.hasComposer);
}

// Mueve la pestaña de Flow a su propia ventana, SIN foco. Una pestaña en ventana
// propia sigue "visible" aunque la ventana esté detrás: el composer se dibuja y el
// usuario no pierde ni el foco ni la mitad de su pantalla.
// Es lo mismo que pasa si Flow está instalado como aplicación (PWA).
async function moverAVentanaPropia(tabId) {
  try {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return { ok: false, error: "la pestaña no existe" };
    const ventanaOriginal = t.windowId;
    const [usuario] = await chrome.tabs.query({ active: true, windowId: ventanaOriginal });
    // Fuera del grupo: un grupo colapsado deja la pestaña OCULTA, y oculta Flow no
    // dibuja la caja de texto (es justo el problema que este plan viene a resolver).
    try { await chrome.tabs.ungroup(tabId); } catch { /* no estaba en grupo */ }
    // Chica y en un rincón: tiene que estar EN PANTALLA y no tapada. Oculta, Flow no
    // crea las tarjetas de resultado (la generación termina en menos de un minuto y
    // la imagen aparece en el DOM muchísimo después).
    let ancho = 520, alto = 420, left = undefined, top = undefined;
    try {
      const actual = await chrome.windows.get(ventanaOriginal);
      const an = actual.width || 1200;
      const al = actual.height || 800;
      left = Math.max(0, an - ancho - 20);
      top = Math.max(0, al - alto - 60);
    } catch { /* se deja que Chrome decida */ }
    const w = await chrome.windows.create({
      tabId,
      focused: false,
      type: "normal",
      width: ancho,
      height: alto,
      ...(left !== undefined ? { left, top } : {}),
    });
    // Se comprueba que la pestaña quede VISIBLE: tapada u fuera de la pantalla, Chrome
    // la marca ocluida y Flow no crea las tarjetas de resultado.
    await new Promise((r) => setTimeout(r, 800));
    const st = await ask(tabId, { kind: "QUICK_STATE" }, 6000);
    const visible = st && st.state && st.state.visible;
    pushLog("task", "Ventana propia lista: la pestana esta " + visible);
    await new Promise((r) => setTimeout(r, 700)); // que se dibuje
    return {
      ok: true,
      windowId: w.id,
      ventanaOriginal,
      volverA: usuario ? usuario.id : null,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Devuelve la pestaña a la ventana de la que salió y cierra la ventana que quedó vacía.
async function devolverAVentana(tabId, v) {
  if (!v || !v.ventanaOriginal) return;
  try {
    await chrome.tabs.move(tabId, { windowId: v.ventanaOriginal, index: -1 });
  } catch (e) {
    pushLog("task", "No pude devolver la pestaña a su ventana: " + ((e && e.message) || e));
  }
  try {
    const w = await chrome.windows.get(v.windowId);
    if (w && w.tabs && w.tabs.length === 0) await chrome.windows.remove(v.windowId);
  } catch { /* la ventana ya no está */ }
}

async function splitConUsuario(tabId) {
  if (typeof chrome.tabs.createSplit !== "function") {
    return { ok: false, error: "esta versión de Chrome no tiene vista dividida" };
  }
  try {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return { ok: false, error: "la pestaña no existe" };
    if (enSplit(t)) return { ok: true, yaEstaba: true, splitViewId: t.splitViewId, sinCambios: true };

    const [usuario] = await chrome.tabs.query({ active: true, windowId: t.windowId });
    if (!usuario || usuario.id === tabId) return { ok: false, error: "no encontré la pestaña del usuario" };
    if (enSplit(usuario)) return { ok: false, error: "la pestaña del usuario ya está en vista dividida" };

    // La API exige mismo grupo y ser adyacentes. La del usuario no se toca.
    let saqueDelGrupo = false;
    const grupoUsuario = usuario.groupId ?? -1;
    const grupoNuestro = t.groupId ?? -1;
    if (grupoUsuario !== grupoNuestro) {
      if (grupoUsuario === -1) {
        try { await chrome.tabs.ungroup([tabId]); saqueDelGrupo = true; } catch { /* sigue */ }
      } else {
        return { ok: false, error: "la pestaña del usuario está en un grupo distinto" };
      }
    }
    if (usuario.pinned !== t.pinned) {
      return { ok: false, error: "una está fijada y la otra no" };
    }
    try { await chrome.tabs.move(tabId, { index: usuario.index + 1 }); } catch { /* sigue */ }

    const splitViewId = await chrome.tabs.createSplit([usuario.id, tabId]);
    await new Promise((r) => setTimeout(r, 1200)); // que se dibuje
    pushLog("task", "Vista dividida: Flow al lado de tu pestaña.");
    return { ok: true, splitViewId, saqueDelGrupo };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Deja la pestaña lista para escribir y devuelve cómo lo hizo, para poder deshacerlo.
// El orden va de menor a mayor molestia para el usuario, y cada paso se COMPRUEBA:
// no alcanza con que la operación diga "ok", tiene que existir la caja de texto.
async function hacerVisibleParaEscribir(tabId) {
  // La sesión CDP se abre SIEMPRE, aunque la caja ya esté dibujada: con la página
  // marcada como activa, Chrome deja de congelarle los timers y el rAF, y el estado
  // de Flow (botón Detener, resultados) se actualiza de verdad. Sin esto, una
  // generación de 5 minutos es invisible hasta el final y parece que no arrancó.
  const sesion = await cdpAbrir(tabId);
  if (sesion.ok && (await hayComposer(tabId))) {
    return {
      modo: "ya-visible",
      cdp: true,
      focoEmulado: !!sesion.focoEmulado,
      lifecycle: !!sesion.lifecycle,
      errorFoco: sesion.errorFoco || null,
      errorLifecycle: sesion.errorLifecycle || null,
    };
  }

  // Plan 0: NO tocar nada de la pantalla. Con la sesión CDP la página cree que
  // tiene el foco y que está activa; si con eso Flow dibuja la caja, no hay ventana
  // nueva, ni vista dividida, ni foco robado: la pestaña se queda donde está.
  if (sesion.ok) {
    await new Promise((r) => setTimeout(r, 400));
    if (await hayComposer(tabId)) {
      return {
        modo: "sin-tocar-nada",
        cdp: true,
        focoEmulado: !!sesion.focoEmulado,
        lifecycle: !!sesion.lifecycle,
        errorFoco: sesion.errorFoco || null,
        errorLifecycle: sesion.errorLifecycle || null,
      };
    }
    pushLog("task", "Con la sesión CDP la caja todavía no está dibujada: paso a la ventana propia.");
  } else {
    pushLog("error", "No pude abrir la sesión CDP: " + sesion.error);
  }

  // Plan A: su propia ventana, sin foco.
  const v = await moverAVentanaPropia(tabId);
  if (v.ok) {
    if (await hayComposer(tabId)) return { modo: "ventana", ...v };
    await devolverAVentana(tabId, v);
  }

  // Plan B: vista dividida junto a la pestaña del usuario.
  const s = await splitConUsuario(tabId);
  if (s.ok) {
    if (await hayComposer(tabId)) return { modo: s.yaEstaba ? "split-previo" : "split", ...s };
    if (!s.yaEstaba && s.splitViewId !== undefined) {
      try { await chrome.tabs.unsplit(s.splitViewId); } catch { /* sigue */ }
    }
  }

  // Plan C: activar la pestaña un momento (funciona seguro, pero se lleva el foco).
  pushLog("task", "Sin ventana propia (" + (v.error || "sin caja de texto") +
                  ") ni vista dividida (" + (s.error || "sin caja de texto") + "): activo la pestaña.");
  const act = await activarUnMomento(tabId);
  return { modo: act.yaEstaba ? "ya-activa" : "activa", ...act, motivo: { ventana: v.error, split: s.error } };
}

// Deshace lo que hizo hacerVisibleParaEscribir.
async function restaurarVisibilidad(v, tabId) {
  if (!v) return;
  try {
    if (v.modo === "split" && v.splitViewId !== undefined) {
      await chrome.tabs.unsplit(v.splitViewId);
    } else if (v.modo === "activa" && v.anterior) {
      await chrome.tabs.update(v.anterior, { active: true });
    }
    // El modo "ventana" NO se deshace: la pestaña se queda en su ventana propia,
    // detrás y sin foco, lista para el próximo pedido. Deshacerlo costaba ~1,4 s por
    // corrida y dejaba la pestaña OCULTA justo mientras se espera el resultado.
    // Tampoco se agrupa ni se colapsa acá: un grupo colapsado oculta la pestaña, y
    // oculta Flow no dibuja la caja de texto (era la causa de perder generaciones).
  } catch (e) {
    pushLog("task", "No pude deshacer el modo de visibilidad: " + ((e && e.message) || e));
  }
}

// Espera a que Flow termine de cargar. Es la diferencia entre que el primer envío
// funcione o perder ~75 s en tres reintentos que no sirven para nada.
// Espera a que Flow termine de cargar. Es la diferencia entre que el primer envío
// funcione o perder ~75 s en tres reintentos que no sirven para nada.
//
// OJO: NO se puede esperar a que exista la caja de texto, porque en una pestaña
// oculta la caja puede no dibujarse nunca: eso es justamente lo que se está
// averiguando. Se espera a que la app esté quieta (proyecto abierto y sin spinners
// durante 1,6 s) o a que aparezca la caja, lo que pase primero.
async function esperarAppLista(tabId, maxMs = 90000) {
  const t = Date.now();
  let ultimo = {};
  let estable = 0;
  while (Date.now() - t < maxMs) {
    const st = await ask(tabId, { kind: "QUICK_STATE" }, 8000);
    ultimo = (st && st.state) || {};
    if (ultimo.hasComposer && !ultimo.cargando) {
      return { ok: true, ms: Date.now() - t, avisos: ultimo.avisos || [], visible: ultimo.visible, conComposer: true };
    }
    if (!ultimo.cargando && ultimo.projectId) {
      estable++;
      if (estable >= 4) {
        return { ok: true, ms: Date.now() - t, sinComposer: true, visible: ultimo.visible, avisos: ultimo.avisos || [] };
      }
    } else {
      estable = 0;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { ok: false, ms: Date.now() - t, error: "la app no terminó de cargar", estado: ultimo };
}

// Envoltorio: la tarea de verdad es runFlowTaskInterno y acá se le agregan los
// tiempos, que antes se calculaban y se perdían (nunca llegaban al resultado).
async function runFlowTask(taskId, msg) {
  const tiempos = {};
  try {
    const r = await runFlowTaskInterno(taskId, msg, tiempos);
    return { ...r, tiempos };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), tiempos };
  }
}

async function runFlowTaskInterno(taskId, msg, tiempos) {
  // Cronómetro por fase: sin esto no se sabe DÓNDE se va el tiempo.
  const t0 = Date.now();
  const marcar = (nombre, desde) => { tiempos[nombre] = Date.now() - (desde || t0); };
  let tFase = Date.now();

  const avisos = [];
  let tab = null;
  let visibilidad = null;
  let proj = null;
  try {
    try {
      // SOLO nuestra pestaña: la del usuario no se mueve, no se agrupa, no se toca.
      tab = await ensureFlowTab(true);
    } catch (e) {
      return { ok: false, error: "No pude abrir una pestaña de Flow: " + ((e && e.message) || e) };
    }
    if (!tab) return { ok: false, error: "No hay pestaña de Flow y no pude abrirla" };
    // Solo se agrupa la pestaña que abrimos nosotros. Si se está usando la del
    // usuario, no se toca: ni grupo, ni ventana, ni foco.
    if (tab.creada) await ensureGroup(tab.id);
    if (!(await ensureFlowContent(tab.id))) return { ok: false, error: "No pude conectar con la pestaña de Flow (recargala)" };
    marcar("pestana_lista", tFase); tFase = Date.now();

    // 1. Tiene que haber un proyecto abierto
    proj = await ask(tab.id, { kind: "ENSURE_PROJECT" }, 40000);
    if (!proj || !proj.ok) return { ok: false, error: "Proyecto: " + ((proj && proj.error) || "no pude entrar") };
    marcar("proyecto", tFase); tFase = Date.now();

    // 2. La app tiene que estar LISTA antes de decidir nada. Al revés, una pestaña
    //    recién abierta todavía no dibujó la caja, el plan 0 se descartaba por
    //    apurado y se movía una ventana al pedo.
    const lista = await esperarAppLista(tab.id, 45000);
    marcar("app_lista", tFase); tFase = Date.now();
    if (!lista.ok) pushLog("task", "Aviso: " + lista.error);
    pushLog("task", "App lista en " + Math.round(lista.ms / 1000) + " s" + (lista.sinComposer ? " (todavía sin caja de texto)" : ""));

    // 3. Que la caja exista, del modo menos invasivo al más. Con suerte, sin tocar
    //    nada de la pantalla (sesión CDP + foco emulado).
    visibilidad = await hacerVisibleParaEscribir(tab.id);
    marcar("visibilidad", tFase); tFase = Date.now();

    // 4. Si viene una imagen, se adjunta como ingrediente (para editar)
    if (msg.imagePath) {
      const att = await flowAttachImage(tab.id, msg.imagePath);
      if (!att.ok) {
        pushLog("error", "No pude adjuntar la imagen: " + att.error);
        avisos.push("adjuntar: " + att.error);
      } else pushLog("task", "Imagen adjunta para editar: " + msg.imagePath);
    }

    // 5. Escribir el prompt. Nada de pasos duplicados: el foco lo da el clic real
    //    (dentro de flowWritePrompt) y solo se limpia si hay algo escrito.
    const typed = await flowWritePrompt(tab.id, msg.prompt || "");
    if (!typed.ok) {
      return {
        ok: false,
        error: "Flow: " + typed.error + ". Por eso el botón de enviar queda deshabilitado.",
        detalles: typed,
        visibilidad: visibilidad.modo,
      };
    }
    pushLog("task", "Texto escrito y verificado con: " + typed.via);
    marcar("escritura", tFase); tFase = Date.now();

    // 6. Ajustes: modelo y aspecto. Si ya están como se pide, no se abre el panel
    //    (abrir y cerrar cuesta ~7 s y encima se lleva el foco).
    const st0 = await ask(tab.id, { kind: "QUICK_STATE" }, 8000);
    const urlsAntes = (st0 && st0.state && st0.state.urls) || [];
    const tarjetasAntes = (st0 && st0.state && st0.state.tarjetas) || [];
    const panelAntes = (st0 && st0.state && st0.state.panelInicio) || "";
    // Modo sin panel: no se toca el panel de ajustes (sus clics son SINTETICOS y
    // la pagina los ve). La proporcion llega solo por el prompt.
    const aj = msg.noPanel
      ? { avisos: [], salteado: true, soloPrompt: true }
      : await aplicarAjustes(tab.id, msg);
    avisos.push(...aj.avisos);
    marcar("ajustes", tFase); tFase = Date.now();

    // 7. Enviar. Primero un CLIC real en el botón (no depende del foco ni del
    //    Enter) y, si no arranca, el Enter. Antes era al revés y un Enter perdido
    //    costaba 4,2 s por intento.
    const intentos = [];
    const arranco = async (esperaMs) => {
      const t = Date.now();
      let debil = null;
      while (Date.now() - t < (esperaMs || 3000)) {
        const q = await ask(tab.id, { kind: "QUICK_STATE" }, 8000);
        const s = (q && q.state) || null;
        if (!s) { await new Promise((r) => setTimeout(r, 150)); continue; }
        if (s.generating) return { si: true, por: "apareció Detener", fuerte: true };
        const nuevas = (s.urls || []).filter((u) => !urlsAntes.includes(u));
        if (nuevas.length) return { si: true, por: "apareció una imagen", fuerte: true };
        // Si aparece un spinner o barra de progreso en la página:
        if (s.cargando) return { si: true, por: "apareció indicador de carga", fuerte: true };
        // La caja vacía es señal, pero DÉBIL: también queda vacía si el texto se
        // perdió. Antes alcanzaba sola y daba por bueno un envío que no salió, y
        // los reintentos duplicaban pedidos.
        if (s.vacio && s.hasComposer) debil = { si: true, por: "la caja quedó vacía", fuerte: false };
        await new Promise((r) => setTimeout(r, 120));
      }
      // La caja vacía cuenta si hay una tarjeta nueva, o si cambió el texto del panel (apareció el prompt/progreso en el tablero):
      if (debil) {
        const q2 = await ask(tab.id, { kind: "QUICK_STATE" }, 8000);
        const s2 = (q2 && q2.state) || {};
        const t2 = s2.tarjetas || [];
        const panelDespues = s2.panelInicio || "";
        const hayNuevaTarjeta = t2.length !== tarjetasAntes.length || t2.some((x) => !tarjetasAntes.includes(x));
        const fragmentoPrompt = String(msg.prompt || "").slice(0, 15).toLowerCase();
        const aparecioEnPanel = fragmentoPrompt && panelDespues.toLowerCase().includes(fragmentoPrompt) && !panelAntes.toLowerCase().includes(fragmentoPrompt);
        const hayCambio = hayNuevaTarjeta || aparecioEnPanel || s2.cargando;
        return hayCambio ? { ...debil, tarjetaNueva: true } : { si: false, por: "la caja quedó vacía pero no apareció ninguna tarjeta: el texto se perdió" };
      }
      return { si: false };
    };

    const clic = await flowClickSubmit(tab.id);
    let a = clic.ok ? await arranco(2600) : { si: false };
    intentos.push({ via: "clic", ok: clic.ok, error: clic.error || null, si: !!a.si, por: a.por || null });
    if (!a.si) {
      const sent = await flowSendEnter(tab.id);
      a = sent.ok ? await arranco(3000) : { si: false };
      intentos.push({ via: "Enter", ok: sent.ok, si: !!a.si, por: a.por || null });
    }
    if (!a.si) {
      // Último recurso: activar la pestaña un momento y volver a escribir.
      pushLog("task", "Ni el clic ni el Enter arrancaron: activo la pestaña un momento.");
      await activarUnMomento(tab.id);
      const re = await flowWritePrompt(tab.id, msg.prompt || "");
      if (!re.ok) avisos.push("reescritura: " + re.error);
      const clic2 = await flowClickSubmit(tab.id);
      a = clic2.ok ? await arranco(4000) : { si: false };
      intentos.push({ via: "pestaña activa", ok: clic2.ok, si: !!a.si, por: a.por || null });
    }
    const enviado = !!a.si;
    if (enviado) {
      pushLog("task", "Arrancó (" + (a.por || "?") + (a.fuerte === false ? ", señal débil" : "") + ")");
    }
    marcar("envio", tFase); tFase = Date.now();

    if (!enviado) {
      const st = await ask(tab.id, { kind: "GET_STATE" }, 8000);
      return {
        ok: false,
        error: "Flow no arrancó la generación (probé clic, Enter y la pestaña activa)",
        avisos,
        visibilidad: visibilidad.modo,
        intentos,
        estado: (st && st.state) || null,
      };
    }

    // 8. Esperar el resultado. LA VENTANA NO SE TOCA ACÁ. Mover la pestaña en este
    //    punto era el bug que hacía perder generaciones enteras: quedaba oculta y la
    //    imagen nueva no se contaba nunca (150 s de espera y un fracaso falso).
    activeTask = { id: taskId, tabId: tab.id };
    const waited = await esperarFinGeneracion(tab.id, urlsAntes, msg.waitMs || 180000);
    activeTask = null;
    marcar("espera_generacion", tFase); tFase = Date.now();

    // 9. Capturar. Se captura SIEMPRE que se pueda, incluso si la cuenta por URL
    //    falló: la captura toma las últimas imágenes de la página y esa es la
    //    verdad que importa (el archivo, no la señal).
    const capturar = async () => {
      if (msg.wantImages === false) return null;
      const calidad = msg.quality || msg.calidad || "2k";
      // Las URLs nuevas las sabe la espera: se las pasa para que la captura no
      // se lleve imagenes de corridas viejas.
      const nuevas = (waited && waited.nuevas) || null;
      return await ask(tab.id, { kind: "CAPTURE_IMAGES", max: msg.maxImages || 4, calidad, nuevas }, 120000);
    };

    // Que modelo y que proporcion USO Flow de verdad: el metadato del lote nuevo.
    // La app a veces ignora el panel, y sin esto el sistema parece haber
    // obeyedido cuando no fue asi.
    const stFin = await ask(tab.id, { kind: "GET_STATE", prompt: msg.prompt }, 8000);
    const usado = (stFin && stFin.state && stFin.state.ultimoLote) || null;
    if (usado) {
      const pedidoModelo = msg.model ? normModelo(msg.model) : null;
      const pedidoAspecto = msg.aspect ? normProporcion(msg.aspect) : null;
      const usadoModelo = usado.modelo ? normModelo(usado.modelo) : null;
      const usadoAspecto = usado.aspecto ? normProporcion(usado.aspecto) : null;
      if (pedidoAspecto && usadoAspecto && pedidoAspecto !== usadoAspecto) {
        avisos.push("Flow generó en " + usado.aspecto + " y se pidió " + msg.aspect + ": el panel no lo tomó.");
      }
      if (pedidoModelo && usadoModelo && pedidoModelo !== usadoModelo
        && !usadoModelo.includes(pedidoModelo) && !pedidoModelo.includes(usadoModelo)) {
        avisos.push("Flow generó con " + (usado.modelo || "?") + " y se pidió " + msg.model + ": el panel no lo tomó.");
      }
    }

    if (!waited.ok) {
      const cap = await capturar();
      if (cap && cap.ok && cap.images && cap.images.length) {
        return {
          ok: true,
          images: cap.images,
          project: proj && proj.projectId,
          nota: "no pude contar la imagen nueva (" + waited.error + "), pero la captura la trajo igual",
          espera: waited,
          avisos,
          usado,
          visibilidad: visibilidad.modo,
          intentos,
        };
      }
      return {
        ok: false,
        error: "Flow: " + waited.error,
        espera: waited,
        avisos,
        visibilidad: visibilidad.modo,
        intentos,
      };
    }

    tFase = Date.now();
    const cap = await capturar();
    marcar("captura", tFase);
    const out = {
      ok: true,
      text: "",
      images: (cap && cap.ok && cap.images) ? cap.images : [],
      project: proj && proj.projectId,
      visibilidad: visibilidad.modo,
      espera: { segundos: waited.segundos, vioDetener: waited.vioDetener, nuevas: (waited.nuevas || []).length },
      usado,
      intentos,
    };
    if (cap && !cap.ok) out.imageError = cap.error;
    if (avisos.length) out.avisos = avisos;
    return out;
  } finally {
    // La pestaña y la sesión CDP se sueltan SIEMPRE, pase lo que pase.
    try { await restaurarVisibilidad(visibilidad, tab && tab.id); } catch { /* no crítico */ }
    try { await cdpCerrar(); } catch { /* no crítico */ }
    tiempos.total = Date.now() - t0;
  }
}

// --- Esperar el resultado --------------------------------------------------------
// La espera vive en el SERVICE WORKER y no en el content script: en una pestaña
// oculta Chrome frena los timers de la página (hasta una vez por minuto) y el bucle
// de adentro se quedaba dormido justo cuando había que mirar.
async function esperarFinGeneracion(tabId, urlsAntes, timeoutMs) {
  const antes = new Set(urlsAntes || []);
  const t0 = Date.now();
  let vioDetener = false;
  let ultimo = null;
  let oculta = 0;
  let informe = Date.now();
  let huellaBase = null;
  let ultimaHuella = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 1000));
    const q = await ask(tabId, { kind: "QUICK_STATE" }, 8000);
    const s = (q && q.state) || null;
    if (!s) {
      // Sin respuesta del content script: se dice, en vez de quedarse en silencio
      // (el silencio se veía igual que "todavía generando").
      if (Date.now() - informe > 30000) {
        informe = Date.now();
        pushLog("task", "Esperando: " + Math.round((Date.now() - t0) / 1000) + " s · la pestaña no responde (" + ((q && q.error) || "?") + ")");
      }
      continue;
    }
    ultimo = s;
    if (s.generating) vioDetener = true;
    // Un informe cada 30 s: una espera de 5 minutos sin noticias parece un cuelgue.
    if (Date.now() - informe > 30000) {
      informe = Date.now();
      pushLog("task", "Esperando: " + Math.round((Date.now() - t0) / 1000) + " s · " +
        (s.generating ? "generando" : (s.cargando ? "cargando" : "sin señal de actividad")) +
        " · " + (s.urls || []).length + " imágenes en la página · " + (s.visible || "?"));
    }
    const nuevas = (s.urls || []).filter((u) => !antes.has(u));
    if (nuevas.length) {
      return {
        ok: true,
        nuevas,
        vioDetener,
        segundos: Math.round((Date.now() - t0) / 1000),
        visible: s.visible,
        avisos: s.avisos || [],
      };
    }
    // Huella por CONTENIDO cada 8 s: si la imagen más nueva cambió, la generación
    // terminó. Es la señal que sí funciona cuando Flow reusa la misma URL.
    if (Date.now() - ultimaHuella > 8000) {
      ultimaHuella = Date.now();
      const h = await ask(tabId, { kind: "HUELLA" }, 20000);
      if (h && h.ok && h.huella) {
        if (huellaBase === null) {
          huellaBase = h.huella;
          pushLog("task", "Imagen de referencia: " + h.largo + " bytes, huella " + h.huella + " (base)");
        } else if (h.huella !== huellaBase) {
          return {
            ok: true,
            nuevas: ["(cambió el contenido: " + h.largo + " bytes)"],
            porContenido: true,
            vioDetener,
            segundos: Math.round((Date.now() - t0) / 1000),
            visible: s.visible,
            avisos: s.avisos || [],
          };
        }
      }
    }
    // Si Chrome la marcó oculta, se la vuelve a marcar activa cada 5 s: oculta,
    // Flow no dibuja ni el composer ni los resultados.
    if (s.visible !== "visible") {
      oculta++;
      if (oculta % 5 === 0) {
        // Con techo: si el sendCommand no contesta, la espera sigue igual.
        const re = await conTiempo(cdpReafirmar(tabId), 3000, "reafirmar la página activa");
        if (re && re.error) pushLog("error", "No pude reafirmar la página activa: " + re.error);
      }
    } else oculta = 0;
  }
  return {
    ok: false,
    error: "no apareció ninguna imagen nueva en " + Math.round(timeoutMs / 1000) + " s",
    vioDetener,
    segundos: Math.round((Date.now() - t0) / 1000),
    visible: ultimo && ultimo.visible,
    hasComposer: !!(ultimo && ultimo.hasComposer),
    cargando: !!(ultimo && ultimo.cargando),
    avisos: (ultimo && ultimo.avisos) || [],
    tarjetas: (ultimo && ultimo.tarjetas) || [],
    urlsEnLaPagina: ((ultimo && ultimo.urls) || []).length,
  };
}

// --- Ajustes: solo si hacen falta -----------------------------------------------
function norm(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

// El modelo viene de la pagina con el emoji ("🍌 Nano Banana Pro") y el pedido
// llega sin el ("Nano Banana Pro"): sin normalizar, nunca coinciden.
function normModelo(v) {
  return String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

// Lo último que se aplicó, por proyecto. El aspecto NO se puede leer con el panel
// cerrado (ni existe en el DOM), así que sin esta memoria el panel se abría en cada
// pedido: 7-12 s y el foco perdido, siempre.
async function ajustesRecordados(projectId) {
  try {
    const o = await chrome.storage.local.get("flowAjustes");
    const todo = (o && o.flowAjustes) || {};
    return todo[projectId || "sin-proyecto"] || null;
  } catch { return null; }
}

async function recordarAjustes(projectId, model, aspect) {
  try {
    const o = await chrome.storage.local.get("flowAjustes");
    const todo = (o && o.flowAjustes) || {};
    const antes = todo[projectId || "sin-proyecto"] || {};
    todo[projectId || "sin-proyecto"] = {
      model: model || antes.model || null,
      aspect: aspect || antes.aspect || null,
      at: Date.now(),
    };
    await chrome.storage.local.set({ flowAjustes: todo });
  } catch { /* sin storage: se reaplican, no es grave */ }
}

// "9:16", "9x16" y "crop_9_16" son la misma proporcion.
function normProporcion(v) {
  const s = String(v || "").trim().toLowerCase();
  const m = s.match(/crop_(\d+)_(\d+)/);
  if (m) return m[1] + ":" + m[2];
  const n = s.match(/(\d+)\s*[:x\u00d7/]\s*(\d+)/);
  return n ? n[1] + ":" + n[2] : s;
}

async function aplicarAjustes(tabId, msg) {
  const avisos = [];
  if (!msg.model && !msg.aspect) return { avisos, salteado: true };
  const st = await ask(tabId, { kind: "GET_STATE" }, 8000);
  const s = (st && st.state) || {};
  const projectId = s.projectId;
  const settings = s.settings || {};
  const modeloActual = norm(settings.modelo);
  const radios = [].concat(...(settings.grupos || []));

  // Atajo: si ya aplicamos estos mismos ajustes en ESTE proyecto, no se abre el
  // panel (cuesta 2-3 s). La memoria se corrige cada vez que el panel se abre de
  // verdad, asi que no se accumulated: es un atajo, no la fuente de verdad.
  const rec = await ajustesRecordados(projectId);
  if (rec
    && (!msg.model || normModelo(rec.model) === normModelo(msg.model))
    && (!msg.aspect || normProporcion(rec.aspect) === normProporcion(msg.aspect))) {
    pushLog("task", "Los ajustes ya estaban como se pide (" + (rec.model || "?") + ", " + (rec.aspect || "?") + "): no abro el panel.");
    return { avisos, salteado: true, modelo: rec.model, aspecto: rec.aspect, porMemoria: true };
  }

  // Camino real: el panel se abre UNA vez, se lee como esta todo y se cambia
  // solo lo que difiere. La pagina decide (alli estan los radios de la
  // proporcion y el desplegable del modelo).
  const r = await ask(tabId, { kind: "AJUSTES", modelo: msg.model || null, aspecto: msg.aspect || null }, 45000);
  if (!r || !r.ok) {
    pushLog("error", "No pude aplicar los ajustes: " + ((r && r.error) || "sin respuesta"));
    avisos.push("ajustes: " + ((r && r.error) || "sin respuesta"));
    return { avisos, salteado: false };
  }
  for (const a of (r.avisos || [])) avisos.push(a);
  if (r.cambioAspecto || r.cambioModelo) {
    pushLog("task", "Ajustes aplicados: " + (r.modelo || "?") + " · " + (r.aspecto || "?") + ".");
  } else {
    pushLog("task", "Los ajustes ya estaban como se pide (" + (r.modelo || "?") + " · " + (r.aspecto || "?") + ").");
  }
  // Se recuerda lo que REALMENTE quedo puesto (leido de la pagina, no lo pedido).
  await recordarAjustes(projectId, r.modelo, r.aspecto);
  // Cerrar el panel solo si quedó tapando el botón de enviar (medido, no supuesto).
  const t = await ask(tabId, { kind: "QUICK_STATE" }, 8000);
  const tapa = t && t.state && t.state.tapa;
  if (tapa && tapa.hay) {
    pushLog("task", "El panel tapa el botón de enviar (" + (tapa.quien || "?") + "): lo cierro.");
    await flowEscape(tabId);
    await new Promise((r) => setTimeout(r, 200));
  }
  return { avisos, salteado: false, modelo: r.modelo, aspecto: r.aspecto };
}

// --- Sondeo de teclado ------------------------------------------------------
// Aísla la causa: ¿el debugger adjunta? ¿Input.insertText llega al composer?
// ¿Depende de que la pestaña esté activa? Prueba en las dos condiciones.
async function flowProbe(tabId, texto, forzar) {
  const marca = texto + "-" + Math.random().toString(36).slice(2, 6);
  const detalle = { marca, pasos: [] };

  const leerComposer = async () => {
    const st = await ask(tabId, { kind: "GET_STATE" }, 8000);
    return (st && st.state && st.state.composerText) || "";
  };
  const probarEscritura = async (etiqueta) => {
    const foco = await ask(tabId, { kind: "FOCUS_COMPOSER" }, 8000);
    const r = { etiqueta, focoOk: !!(foco && foco.ok), focoEnComposer: !!(foco && foco.focused), focoError: (foco && foco.error) || null };
    const st0 = await ask(tabId, { kind: "GET_STATE" }, 8000);
    if (st0 && st0.state) {
      r.hasComposer = st0.state.hasComposer;
      r.focoEn = st0.state.focoEn;
      r.submitDisponible = st0.state.submitDisponible;
      r.url = st0.state.url;
      r.tapa = st0.state.tapa || null;
      const q = await ask(tabId, { kind: "QUICK_STATE" }, 8000);
      const qs = (q && q.state) || {};
      r.visible = qs.visible;
      r.conFoco = qs.conFoco;
      r.generating = qs.generating;
    }
    const esc = await withDebugger(tabId, async () => {
      await cdpSend(tabId, "Input.insertText", { text: marca });
      return { ok: true };
    });
    r.escritura = esc;
    await new Promise((x) => setTimeout(x, 900));
    r.composerText = await leerComposer();
    r.entro = r.composerText.includes(marca);
    await ask(tabId, { kind: "CLEAR_PROMPT" }, 8000);
    detalle.pasos.push(r);
    return r.entro;
  };

  const t0 = await chrome.tabs.get(tabId).catch(() => null);
  detalle.estabaActiva = !!(t0 && t0.active);
  detalle.ventana = t0 ? t0.windowId : null;

  // Igual que la generación: primero un proyecto abierto. En la página de inicio
  // de Flow no hay caja de texto, y sin ella todo lo demás no tiene sentido.
  const proj = await ask(tabId, { kind: "ENSURE_PROJECT" }, 45000);
  detalle.proyecto = proj && proj.ok ? (proj.projectId || "ok") : "FALLÓ: " + ((proj && proj.error) || "?");
  const t1 = await chrome.tabs.get(tabId).catch(() => null);
  detalle.url = t1 ? t1.url : null;
  // forzar="ventana"|"split"|"activa" prueba ese modo solo, para medirlo aislado.
  const F = forzar || "";
  detalle.forzado = F || null;

  // Antes de medir nada: la app tiene que haber terminado de cargar. Sin esto el
  // sondeo mide "todavía no dibujó" y da un veredicto falso (pasó).
  detalle.esperaApp = await esperarAppLista(tabId, 30000);

  // Fase 0: con la sesión CDP (foco emulado + página activa) y SIN tocar nada de la
  // pantalla. Si con esto el texto entra en segundo plano, no hay que mover ventanas.
  if (F === "" || F === "cdp") {
    const sesion = await cdpAbrir(tabId);
    detalle.cdp = {
      ok: !!sesion.ok, error: sesion.error || null,
      focoEmulado: !!sesion.focoEmulado, lifecycle: !!sesion.lifecycle,
      errorFoco: sesion.errorFoco || null, errorLifecycle: sesion.errorLifecycle || null,
    };
    if (sesion.ok) {
      detalle.entroConCdp = await probarEscritura("sesion cdp");
      if (F !== "cdp") { await cdpCerrar(); detalle.cdpCerrado = true; }
    }
  }

  // Fase 1: tal como está (normalmente en segundo plano, dentro del grupo)
  if (!F) detalle.entroEnSegundoPlano = await probarEscritura("segundo plano");

  // Fase 2: en SU PROPIA VENTANA, sin foco. Es lo ideal: la pestaña está visible
  // (el composer se dibuja), la ventana está detrás y el usuario no pierde nada.
  let visVentana = null;
  if (!detalle.entroEnSegundoPlano && (F === "" || F === "ventana")) {
    visVentana = await moverAVentanaPropia(tabId);
    detalle.ventanaPropia = {
      ok: !!visVentana.ok,
      error: visVentana.error || null,
      windowId: visVentana.windowId ?? null,
    };
    if (visVentana.ok) {
      detalle.entroEnVentanaPropia = await probarEscritura("ventana propia");
      await devolverAVentana(tabId, visVentana);
      detalle.ventanaPropiaDeshecha = true;
    }
  }

  // Fase 3: en VISTA DIVIDIDA, al lado de la pestaña del usuario.
  let visSplit = null;
  if (!detalle.entroEnSegundoPlano && !detalle.entroEnVentanaPropia && (F === "" || F === "split")) {
    visSplit = await splitConUsuario(tabId);
    detalle.split = { ok: !!visSplit.ok, error: visSplit.error || null, splitViewId: visSplit.splitViewId ?? null };
    if (visSplit.ok) {
      detalle.entroEnSplit = await probarEscritura("vista dividida");
      if (!visSplit.yaEstaba) {
        await restaurarVisibilidad({ modo: "split", splitViewId: visSplit.splitViewId }, tabId);
        detalle.splitDeshecho = true;
      }
    }
  }

  // Fase 4: con la pestaña activa. Es el último recurso (se lleva el foco).
  let anterior = null;
  if (!detalle.entroEnSegundoPlano && !detalle.entroEnVentanaPropia && !detalle.entroEnSplit && (F === "" || F === "activa")) {
    try {
      const [act] = await chrome.tabs.query({ active: true, windowId: detalle.ventana });
      anterior = act ? act.id : null;
      await chrome.tabs.update(tabId, { active: true });
      await new Promise((x) => setTimeout(x, 900));
      detalle.entroActiva = await probarEscritura("pestana activa");
    } catch (e) {
      detalle.errorAlActivar = String((e && e.message) || e);
    } finally {
      if (anterior && anterior !== tabId) {
        try { await chrome.tabs.update(anterior, { active: true }); } catch { /* no critico */ }
      }
    }
  }

  if (detalle.entroConCdp) {
    detalle.veredicto = "Con la sesión CDP (foco emulado + página activa) el texto entra SIN tocar la pantalla: es el mejor modo de todos. No hay que mover ventanas ni robar el foco.";
  } else if (detalle.entroEnVentanaPropia) {
    detalle.veredicto = "Con la pestaña en SU PROPIA VENTANA (sin foco) el texto entra y el usuario no pierde el foco. Es el mejor modo. Lo mismo vale si Flow está instalado como aplicación (PWA).";
  } else if (detalle.entroEnSplit) {
    detalle.veredicto = "Con VISTA DIVIDIDA el texto entra, pero al usuario le queda media pantalla.";
  } else if (detalle.pasos.length && !detalle.pasos[0].hasComposer && detalle.entroActiva) {
    detalle.veredicto = "Flow no dibuja la caja de texto si la pestaña no está visible. Ni la ventana propia (" + ((detalle.ventanaPropia && detalle.ventanaPropia.error) || "sin caja") + ") ni la vista dividida (" + ((detalle.split && detalle.split.error) || "sin caja") + ") sirvieron; activando la pestaña sí.";
  } else if (detalle.pasos.length && !detalle.pasos[0].hasComposer) {
    detalle.veredicto = "No hay caja de texto en la pestaña (¿la página no es un proyecto?): " + (detalle.url || "");
  } else if (detalle.entroEnSegundoPlano) {
    detalle.veredicto = "El teclado real llega en segundo plano: el problema no es el foco.";
  } else if (detalle.entroActiva) {
    detalle.veredicto = "El teclado real SOLO llega con la pestaña activa: hay que activarla para enviar.";
  } else {
    detalle.veredicto = "La caja existe pero el texto no entra ni activa: revisar el attach del debugger.";
  }
  detalle.veredictoViejo = detalle.entroEnSegundoPlano
    ? "El teclado real llega en segundo plano: el problema no es el foco."
    : (detalle.entroActiva
        ? "El teclado real SOLO llega con la pestaña activa: hay que activarla para enviar."
        : "El teclado real no llega ni con la pestaña activa: revisar el attach o el composer.");
  return { ok: true, probe: detalle };
}
// --- Grupo de pestañas: nuestro trabajo no molesta al usuario -------------
const GROUP_TITLE = "Generador Fotos";
let grupoActual = null;

async function ensureGroup(tabId) {
  try {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (t) {
      const enLaVentana = await chrome.tabs.query({ windowId: t.windowId });
      // Sola en su ventana: agruparla solo puede ocultarla, porque el grupo nace
      // colapsado. Y oculta, Flow no dibuja el composer.
      if (enLaVentana.length <= 1) return null;
    }
    const groups = await chrome.tabGroups.query({ title: GROUP_TITLE });
    if (groups.length) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: groups[0].id });
      grupoActual = groups[0].id;
      return groups[0].id;
    }
    const gid = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(gid, { title: GROUP_TITLE, color: "blue", collapsed: true });
    grupoActual = gid;
    return gid;
  } catch (e) {
    pushLog("error", "No pude agrupar la pestaña: " + ((e && e.message) || e));
    return null;
  }
}

// Clic real (CDP) sobre el botón de enviar. Respaldo cuando Enter no arranca.
async function flowClickSubmit(tabId) {
  const st = await ask(tabId, { kind: "SUBMIT_BOX" }, 10000);
  if (!st || !st.ok || !st.box) return { ok: false, error: (st && st.error) || "sin coordenadas del botón" };
  // Un clic sobre un botón deshabilitado no hace nada y suma un intento fallido.
  if (st.habilitado === false) return { ok: false, error: "el botón de enviar está deshabilitado (¿el texto no entró?)" };
  return await withDebugger(tabId, async () => {
    const { x, y } = st.box;
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 0 });
    await new Promise((r) => setTimeout(r, 120));
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await new Promise((r) => setTimeout(r, 60));
    await cdpSend(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    return { ok: true, clicked: { x, y } };
  });
}

// --- Adjuntar una imagen (para editar): CDP pone el archivo en el input ---
async function flowAttachImage(tabId, filePath) {
  const abierto = await ask(tabId, { kind: "OPEN_INGREDIENTS" }, 20000);
  if (!abierto || !abierto.ok) return { ok: false, error: (abierto && abierto.error) || "no pude abrir ingredientes" };
  return await withDebugger(tabId, async () => {
    await cdpSend(tabId, "DOM.enable", {});
    const doc = await cdpSend(tabId, "DOM.getDocument", { depth: -1 });
    const q = await cdpSend(tabId, "DOM.querySelector", { nodeId: doc.root.nodeId, selector: 'input[type="file"]' });
    if (!q || !q.nodeId) return { ok: false, error: "no encontré el input de archivos" };
    await cdpSend(tabId, "DOM.setFileInputFiles", { files: [filePath], nodeId: q.nodeId });
    await new Promise((r) => setTimeout(r, 2500));
    return { ok: true, attached: filePath };
  });
}
// --- Mensajes desde el popup ---
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.kind === "STATUS") {
    sendResponse({
      ok: true,
      connected: !!(ws && ws.readyState === WebSocket.OPEN),
      url: bridgeUrl(),
      port,
      log: log.slice(-20),
      active: activeTask,
    });
    return true;
  }
  if (msg?.kind === "SET_PORT") {
    port = Number(msg.port) || DEFAULT_PORT;
    chrome.storage.local.set({ port });
    if (ws) { try { ws.close(); } catch {} ws = null; }
    connect();
    sendResponse({ ok: true, port });
    return true;
  }
  if (msg?.kind === "RECONNECT") {
    if (ws) { try { ws.close(); } catch {} ws = null; }
    connect();
    sendResponse({ ok: true });
    return true;
  }
  return false;
});


// --- Auto-actualización ------------------------------------------------------
// El puente calcula la huella del código en disco. Si cambió, la extensión se
// recarga sola: así no hay que tocar ⟳ en chrome://extensions nunca más.
const CODE_HASH_KEY = "codeHash";

// El puente manda la huella del código en cada latido (cada 5 s). Si no coincide
// con la que tengo anotada, hay código nuevo en disco y me recargo solo.
//
// La huella va en storage.local y NO en una variable: el service worker se reinicia
// todo el tiempo, y con una variable cada arranque tomaba el hash nuevo como propio
// y nunca veía el cambio. Ese error costó una hora de diagnóstico.
let ultimaRecarga = 0;
let hashPendiente = null; // para no repetir el aviso en cada latido

async function revisarCodigoNuevo(hash) {
  if (!hash) return;
  try {
    const o = await chrome.storage.local.get(CODE_HASH_KEY);
    const anotado = o && o[CODE_HASH_KEY];
    if (!anotado) {
      await chrome.storage.local.set({ [CODE_HASH_KEY]: hash });
      return;
    }
    if (anotado === hash) return;
    if (Date.now() - ultimaRecarga < 45000) return; // una sola vez cada 45 s
    // Con una tarea en curso NO se recarga: recargar el service worker mata la
    // tarea, y la tarea es una generación real de la cuenta del usuario.
    if (activeTask) {
      // Se avisa UNA vez por huella: el latido llega cada 5 s y esto inundaba el log.
      if (hashPendiente !== hash) {
        hashPendiente = hash;
        pushLog("task", "Hay código nuevo en disco, pero espero: hay una tarea en curso.");
      }
      return;
    }
    hashPendiente = null;
    ultimaRecarga = Date.now();
    pushLog("task", "Código nuevo en disco (" + anotado.slice(0, 7) + " a " + hash.slice(0, 7) + "): me recargo.");
    await chrome.storage.local.set({ [CODE_HASH_KEY]: hash });
    setTimeout(() => {
      try { chrome.runtime.reload(); } catch (e) { pushLog("error", "No pude recargarme: " + e); }
    }, 700);
  } catch (e) {
    pushLog("error", "No pude revisar la versión del código: " + ((e && e.message) || e));
  }
}

let avisoVersionDado = false;
async function checkCodeVersion() {
  try {
    const r = await fetch("http://127.0.0.1:8788/extension/version");
    if (!r.ok) return;
    const j = await r.json();
    const ahora = j && j.hash;
    if (!ahora) return;
    const o = await chrome.storage.local.get(CODE_HASH_KEY);
    const antes = o && o[CODE_HASH_KEY];
    if (antes && antes !== ahora) {
      pushLog("task", "Código nuevo en disco (" + antes.slice(0, 7) + " → " + ahora.slice(0, 7) + "): me recargo.");
      await new Promise((x) => setTimeout(x, 500)); // que salga el log
      chrome.runtime.reload();
      return;
    }
    if (!antes) await chrome.storage.local.set({ [CODE_HASH_KEY]: ahora });
  } catch { /* el puente no está: no pasa nada */ }
}
// --- Arranque y latido -----------------------------------------------------------
// Sin esto, el service worker no arranca solo cuando abrís Chrome: recién despierta
// cuando pasa algo. Estos dos listeners lo despiertan y lo mantienen conectado.

function ensureConnected() {
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    connect();
  }
}

chrome.storage.local.get("port").then((o) => {
  if (o && o.port) port = Number(o.port) || DEFAULT_PORT;
  connect();
  try { chrome.alarms.create("latido", { periodInMinutes: 1 }); } catch { /* sin alarms */ }
}).catch(() => connect());

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get("port").then((o) => {
    if (o && o.port) port = Number(o.port) || DEFAULT_PORT;
    connect();
    try { chrome.alarms.create("latido", { periodInMinutes: 1 }); } catch { /* sin alarms */ }
  }).catch(() => connect());
});

chrome.runtime.onStartup.addListener(() => {
  ensureConnected();
  try { chrome.alarms.create("latido", { periodInMinutes: 1 }); } catch { /* sin alarms */ }
});

chrome.alarms?.onAlarm?.addListener(() => {
  ensureConnected();
  if (activeTask) send({ type: "progress", id: activeTask.id, note: "trabajando" });
  else send({ type: "ping" });
});
