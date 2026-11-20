// Service Worker MV3: decide qué pestañas se cierran, coordina la protección preventiva
// (content script + reglas de red) y lleva la cuenta de lo bloqueado.
//
// Reglas de decisión:
//  - Una pestaña SIN opener la abrió la persona (botón "+", Ctrl+T): nunca se cierra.
//  - Una pestaña CON opener se cierra solo si el opener es un sitio bloqueado.
//  - Si el sitio está en pausa, no se cierra nada.
//  - Lo que la persona pide explícitamente (Ctrl+click, click medio) se abre desde acá
//    SIN opener, así que el bloqueo lo deja pasar.
//  - Lo que dispara el sitio (click sintético, window.open) se corta en el content script.

const DEFAULT_BLOCKED = ["pelispedia.mov"];
const CONTENT_SCRIPT_ID = "bp-content";
const PAGE_GUARD_ID = "bp-page-guard";
const DNR_RULE_BASE = 1000;
const HISTORY_MAX = 30;
const PAUSE_MS = 5 * 60 * 1000;

// Dominios de publicidad y rastreo que se frenan dentro de los sitios bloqueados.
// El permiso "declarativeNetRequest" da acceso implícito a las reglas "block", así que
// no hace falta pedir permiso de host para cada uno de estos.
const AD_HOSTS = [
  "doubleclick.net",
  "googlesyndication.com",
  "googletagservices.com",
  "adservice.google.com",
  "adservice.google.com.ar",
  "googleadservices.com",
  "google-analytics.com",
  "adnxs.com",
  "criteo.com",
  "criteo.net",
  "rubiconproject.com",
  "pubmatic.com",
  "openx.net",
  "taboola.com",
  "outbrain.com",
  "revcontent.com",
  "monetizr.com",
  "propellerads.com",
  "popads.net",
  "onclickads.net",
  "hilltopads.net",
  "exoclick.com",
  "juicyads.com",
  "clickadu.com",
  "adsterra.com",
  "zedo.com",
  "bidvertiser.com",
  "adskeeper.com",
];

// --- utilidades de dominio -----------------------------------------------------

function normalizeEntry(entry) {
  return (entry || "")
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
}

function getHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isBlockedUrl(url, list) {
  const host = getHostname(url);
  if (!host) return false;
  return list.some((entry) => {
    const e = normalizeEntry(entry);
    if (!e) return false;
    return host === e || host.endsWith("." + e);
  });
}

function originPattern(domain) {
  return `*://${domain}/*`;
}

// La pestaña que abre la persona con el botón "+" (o Ctrl+T) es una página de nueva
// pestaña. Chrome le pone como origen la pestaña que estaba activa, así que sin esta
// lista la extensión la cerraría: es la acción del usuario, nunca se toca.
const NEW_TAB_PAGES = [
  "chrome://newtab",
  "chrome://new-tab-page",
  "about:newtab",
  "edge://newtab",
  "brave://newtab",
  "opera://newtab",
  "vivaldi://newtab",
  "safari://startpage",
];

function isNewTabPage(url) {
  const value = String(url || "").trim().toLowerCase();
  if (!value) return false;
  return NEW_TAB_PAGES.includes(value.replace(/\/+$/, ""));
}

// La URL de una pestaña recién creada puede llegar un instante después (un click
// sobre un link la crea con la URL todavía vacía). Si no está, se espera un poco y se
// vuelve a mirar.
async function resolveUrl(tabId, fallback) {
  if (fallback) return fallback;
  await new Promise((r) => setTimeout(r, 150));
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return tab?.pendingUrl || tab?.url || "";
}

// Devuelve los patrones con los que hay que registrar el content script para un
// dominio, o [] si no hay acceso a ese dominio.
// Un permiso más amplio alcanza: "todos los sitios", "http://*/*", "*.ejemplo.com/*".
function patternsForDomain(origins, domain) {
  const d = normalizeEntry(domain);
  if (!d) return [];
  const patterns = new Set();
  for (const raw of origins || []) {
    const origin = String(raw || "").toLowerCase();
    if (!origin) continue;
    if (origin === "<all_urls>") {
      patterns.add(originPattern(d));
      continue;
    }
    const match = /^(\*|https?):\/\/([^/]+)\/\*$/.exec(origin);
    if (!match) continue;
    const [, scheme, host] = match;
    if (host === "*") {
      patterns.add(`${scheme === "*" ? "*" : scheme}://${d}/*`);
      continue;
    }
    const base = host.startsWith("*.") ? host.slice(2) : host;
    if (d === base || d.endsWith("." + base)) {
      patterns.add(`${scheme === "*" ? "*" : scheme}://${d}/*`);
    }
  }
  return [...patterns];
}

// --- estado --------------------------------------------------------------------

// La lista de sitios se cachea en memoria: el cierre de una pestaña no puede
// depender de la latencia del servicio de sincronización.
let blockedCache = null;

async function getBlockedList() {
  if (blockedCache) return blockedCache;
  const data = await chrome.storage.sync.get({ blocked: DEFAULT_BLOCKED });
  const list = Array.isArray(data.blocked) ? data.blocked : DEFAULT_BLOCKED;
  blockedCache = list.map(normalizeEntry).filter(Boolean);
  return blockedCache;
}

function invalidateBlockedCache() {
  blockedCache = null;
}

async function getPauses() {
  const { pauses = {} } = await chrome.storage.local.get("pauses");
  return pauses && typeof pauses === "object" ? pauses : {};
}

async function isPaused(domain) {
  if (!domain) return false;
  const pauses = await getPauses();
  return Number(pauses[domain]) > Date.now();
}

async function grantedOrigins() {
  try {
    const perms = await chrome.permissions.getAll();
    return perms.origins || [];
  } catch {
    return [];
  }
}

// Qué sitios de la lista tienen acceso real (para que la UI no diga "sin permiso"
// cuando el permiso concedido es más amplio que el del sitio).
async function coveredSites(list) {
  const origins = await grantedOrigins();
  const out = {};
  for (const site of list) out[site] = patternsForDomain(origins, site).length > 0;
  return out;
}

// --- contadores e historial ----------------------------------------------------
// Las escrituras van en cola: dos popups cerrándose al mismo tiempo no se pisan el
// contador (leer y escribir sin serializar perdía incrementos).

let queue = Promise.resolve();

function enqueue(task) {
  queue = queue.then(task).catch(() => {});
  return queue;
}

async function bump(key, delta = 1) {
  return enqueue(async () => {
    const data = await chrome.storage.local.get(key);
    await chrome.storage.local.set({ [key]: Number(data[key] || 0) + delta });
  });
}

async function pushHistory(entry) {
  return enqueue(async () => {
    const { history = [] } = await chrome.storage.local.get("history");
    const next = [{ t: Date.now(), ...entry }, ...(Array.isArray(history) ? history : [])].slice(0, HISTORY_MAX);
    await chrome.storage.local.set({ history: next });
  });
}

// --- sincronización de la protección preventiva ---------------------------------

// El registro del content script depende de los permisos, que pueden cambiar sin
// que cambie la lista de sitios (por ejemplo, al dar permiso desde el popup). Se
// guarda una firma de lo registrado para no repetir el trabajo en cada arranque del
// service worker.
async function saveSyncSignature(matches) {
  try {
    await chrome.storage.session.set({ syncSignature: matches.join("|") });
  } catch {
    // storage.session puede no estar disponible: se registra igual
  }
}

async function clearSyncSignature() {
  try {
    await chrome.storage.session.remove("syncSignature");
  } catch {
    // sin firma guardada, se registra de nuevo en el próximo arranque
  }
}

async function currentSyncSignature() {
  try {
    const { syncSignature = "" } = await chrome.storage.session.get("syncSignature");
    return syncSignature;
  } catch {
    return "";
  }
}

// Los patrones con los que hay que registrar el content script, según la lista de
// sitios y los permisos concedidos.
async function desiredMatches() {
  const blocked = await getBlockedList();
  const origins = await grantedOrigins();
  const matches = [];
  for (const domain of blocked) {
    for (const pattern of patternsForDomain(origins, domain)) {
      if (!matches.includes(pattern)) matches.push(pattern);
    }
  }
  return matches;
}

// El content script se registra solo para los dominios bloqueados que tienen permiso
// de host. Así no corre en cada página y la extensión no pide acceso a todo internet.
async function syncContentScripts() {
  const matches = await desiredMatches();
  const wanted = matches.join("|");

  // Si ya está registrado así, no se toca nada: registrar de nuevo en cada
  // arranque del worker es trabajo de sobra.
  if (wanted === (await currentSyncSignature())) return;

  try {
    await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID, PAGE_GUARD_ID] });
  } catch {
    // si nunca se registraron, no hay nada que quitar
  }
  if (!matches.length) {
    await clearSyncSignature();
    return;
  }

  try {
    await chrome.scripting.registerContentScripts([
      {
        id: CONTENT_SCRIPT_ID,
        js: ["content.js", "autonext.js"],
        matches,
        runAt: "document_start",
        allFrames: true,
        persistAcrossSessions: true,
      },
      {
        // El guardián corre en el mundo principal: es el único que puede tapar el
        // window.open de la página (el content script está en un mundo aislado).
        id: PAGE_GUARD_ID,
        js: ["page-guard.js"],
        matches,
        runAt: "document_start",
        allFrames: true,
        persistAcrossSessions: true,
        world: "MAIN",
      },
    ]);
    await saveSyncSignature(matches);
    await injectIntoOpenTabs(matches);
  } catch {
    // si el registro falla, el bloqueo principal (background) sigue funcionando
  }
}

// Las sincronizaciones van en fila: dos registros al mismo tiempo se traban.
let syncChain = Promise.resolve();

function scheduleSync() {
  syncChain = syncChain
    .then(async () => {
      await syncContentScripts();
      await syncAdRules();
    })
    .catch(() => {});
  return syncChain;
}

// Registrar el content script no alcanza para las pestañas que ya estaban abiertas:
// hay que inyectarlo ahí, así la protección empieza de entrada.
async function injectIntoOpenTabs(matches) {
  for (const pattern of matches) {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ url: pattern });
    } catch {
      continue;
    }
    for (const tab of tabs) {
      if (typeof tab.id !== "number") continue;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ["content.js", "autonext.js"],
        });
      } catch {
        // la pestaña puede no admitir la inyección (por ejemplo, una chrome://)
      }
      try {
        // El guardián va en el mundo principal: si no, no tapa el window.open de la
        // página.
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ["page-guard.js"],
          world: "MAIN",
        });
      } catch {
        // idem
      }
    }
  }
}

// Reglas de red: desde los sitios bloqueados no se cargan anuncios ni rastreadores,
// aunque se sirvan en la misma pestaña (no solo en una pestaña nueva).
async function syncAdRules() {
  try {
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: existing.map((r) => r.id),
    });
  } catch {
    // sin reglas previas o API no disponible
  }

  const blocked = await getBlockedList();
  if (!blocked.length) return;

  const rules = blocked.map((domain, i) => ({
    id: DNR_RULE_BASE + i,
    priority: 1,
    action: { type: "block" },
    condition: {
      initiatorDomains: [domain],
      requestDomains: AD_HOSTS,
    },
  }));

  try {
    await chrome.declarativeNetRequest.updateSessionRules({ addRules: rules });
  } catch {
    // si el navegador no soporta las reglas, el resto sigue igual
  }
}

async function refreshBadge() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url || "";
    const blocked = await getBlockedList();
    const onBlockedSite = isBlockedUrl(url, blocked);
    const paused = onBlockedSite && (await isPaused(getHostname(url)));
    await chrome.action.setBadgeText({ text: paused ? "II" : "" });
    if (paused) await chrome.action.setBadgeBackgroundColor({ color: "#b45309" });
  } catch {
    // el badge es informativo
  }
}

// --- bloqueo de pestañas -------------------------------------------------------

chrome.tabs.onCreated.addListener(async (newTab) => {
  try {
    if (!newTab.id) return;

    // Chrome no siempre trae openerTabId en el evento: sí lo trae cuando la pestaña
    // la abrió una página, pero no cuando la creó una extensión. Por eso se consulta
    // la pestaña y se usa su opener como alternativa.
    let openerTabId = newTab.openerTabId;
    if (!openerTabId) {
      const full = await chrome.tabs.get(newTab.id).catch(() => null);
      openerTabId = full?.openerTabId;
    }
    // Sin opener no hay sitio que la haya abierto: la abrió la persona (botón "+",
    // Ctrl+T). Nunca se cierra.
    if (!openerTabId) return;

    const opener = await chrome.tabs.get(openerTabId).catch(() => null);
    if (!opener || !opener.url) return;

    const blocked = await getBlockedList();
    if (!isBlockedUrl(opener.url, blocked)) return;

    // La pestaña del botón "+" es una página de nueva pestaña: no se cierra nunca,
    // aunque la pestaña de la que salió esté en la lista.
    const url = await resolveUrl(newTab.id, newTab.pendingUrl || newTab.url || "");
    if (isNewTabPage(url)) return;

    const site = getHostname(opener.url);
    if (await isPaused(site)) return;

    // Primero se cierra la pestaña: recién ahí se devuelve el foco al opener. Al revés,
    // el popup queda a la vista un momento más.
    await chrome.tabs.remove(newTab.id).catch(() => {});
    await chrome.tabs.update(opener.id, { active: true }).catch(() => {});
    await bump("count");
    await pushHistory({
      kind: "tab",
      url,
      site,
    });
    await notifyTab(opener.id, { type: "BP_TOAST", text: "Popup bloqueado", kind: "tab" });
  } catch {
    // no-op
  }
});

async function notifyTab(tabId, payload) {
  try {
    await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    // la pestaña puede no tener content script
  }
}

// --- mensajes del content script -----------------------------------------------

// La persona pidió abrir un link en otra pestaña: se abre SIN opener para que el
// bloqueo no la cierre. Es la excepción que hace valer "si lo hago yo, se permite".
async function openAllowedTab(url, sender, background) {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) return;
  const openerId = sender?.tab?.id;
  const opener = openerId ? await chrome.tabs.get(openerId).catch(() => null) : null;
  await chrome.tabs.create({
    url: target,
    active: !background,
    windowId: sender?.tab?.windowId ?? undefined,
    index: opener ? opener.index + 1 : undefined,
  });
}

async function reportBlocked(message, sender) {
  await bump("blockedClicks");
  await pushHistory({
    kind: "click",
    url: String(message?.url || ""),
    site: getHostname(sender?.tab?.url || ""),
  });
}

// Última vez que el content script se activó en cada sitio: la UI lo muestra para
// saber de un vistazo si la protección preventiva está viva.
async function recordActive(message, sender) {
  const site = getHostname(sender?.tab?.url || "");
  if (!site) return;
  await enqueue(async () => {
    const { activeSites = {} } = await chrome.storage.local.get("activeSites");
    activeSites[site] = Date.now();
    await chrome.storage.local.set({ activeSites });
  });
}

async function getActiveSites() {
  const { activeSites = {} } = await chrome.storage.local.get("activeSites");
  return activeSites && typeof activeSites === "object" ? activeSites : {};
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "BP_OPEN_TAB") {
    void openAllowedTab(message.url, sender, !!message.background);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "BP_BLOCKED") {
    void reportBlocked(message, sender);
    sendResponse({ ok: true });
    return false;
  }

  // La UI avisa que cambió un permiso: hay que volver a registrar el content script
  // (sin esto, el sitio queda sin protección preventiva hasta que cambie la lista).
  if (message.type === "BP_RESYNC") {
    void scheduleSync();
    sendResponse({ ok: true });
    return false;
  }

  // El content script avisa que está activo en un sitio: sirve para saber si la
  // protección preventiva está funcionando ahí.
  if (message.type === "BP_ACTIVE") {
    void recordActive(message, sender);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "BP_STATE") {
    void (async () => {
      try {
        const blocked = await getBlockedList();
        const pauses = await getPauses();
        sendResponse({
          ok: true,
          blocked,
          pauses,
          covered: await coveredSites(blocked),
          activeSites: await getActiveSites(),
          paused: await isPaused(getHostname(sender?.tab?.url || "")),
        });
      } catch {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  return false;
});

// --- pausa por sitio -----------------------------------------------------------

async function togglePause(domain) {
  const pauses = await getPauses();
  const now = Date.now();
  const wasPaused = Number(pauses[domain]) > now;
  if (wasPaused) {
    delete pauses[domain];
  } else {
    pauses[domain] = now + PAUSE_MS;
  }
  await chrome.storage.local.set({ pauses });
  return !wasPaused;
}

chrome.commands.onCommand.addListener(async (command) => {
  try {
    if (command !== "toggle-pause") return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url || "";
    const blocked = await getBlockedList();
    if (!isBlockedUrl(url, blocked)) return;
    await togglePause(getHostname(url));
    await refreshBadge();
  } catch {
    // el atajo nunca debe romper el worker
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.blocked) {
    invalidateBlockedCache();
    void scheduleSync();
  }
  if (area === "local" && changes.pauses) {
    void refreshBadge();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void scheduleSync();
  void refreshBadge();
});

chrome.runtime.onStartup.addListener(() => {
  void scheduleSync();
  void refreshBadge();
});

// El service worker se apaga y se enciende cada pocos minutos. Cada arranque
// comprueba que el content script siga registrado con los permisos actuales: si el
// usuario dio permiso después, así se registra solo.
// Se hace un instante después de arrancar, para noorskizar la primera pestaña que
// se abra: el worker tiene que estar listo para responder al instante.
setTimeout(() => void scheduleSync(), 400);
