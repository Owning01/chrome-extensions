/* Adblock Extract - service worker.
 * Extraido de Click Extract/background.js en el corte de las dos extensiones: aca queda solo
 * el bloqueador (arranque, alarmas, autorizacion de mensajes ADBLOCK_*). El inspector
 * (captura de pestana, modo seleccion, atajo Alt+Shift+E) quedo en Click Extract.
 * El codigo de las lineas citados es el del original, sin reescribir logica.
 */
'use strict';

// Si importScripts falla (un archivo ausente o corrupto tras una actualizacion), el throw
// en la linea 1 mataria el worker ANTES de registrar listener alguno: el popup y las
// opciones se quedarian sin respuesta y no habria forma de diagnosticarlo. Se aísla para
// que el resto de la extension siga vivo y el fallo sea un mensaje legible.
let adblockLoadError = null;
try {
  importScripts('filters.js', 'adblock.js');
} catch (error) {
  adblockLoadError = error instanceof Error ? error : new Error(String(error));
}

const Adblock = globalThis.AdblockExtract;
if (!Adblock?.handleMessage) {
  adblockLoadError = adblockLoadError || new Error('El motor de bloqueo no cargo');
}

// Los listeners del bloqueador se registran en top-level, no dentro de initialize(): si
// esperaran al primer mensaje, una alarma que despierte el service worker no tendria
// receptor (el evento se pierde) y la actualizacion automatica no ocurriria nunca.
Adblock?.installListeners?.();

function isWebTab(tab) {
  return /^https?:\/\//i.test(tab?.url || '');
}

async function activeTab() {
  const current = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentPage = current.find(isWebTab);
  if (currentPage) return currentPage;

  // El popup puede aparecer como target activo en algunos perfiles de
  // depuracion. Buscamos la pagina web mas reciente de la misma ventana.
  const allTabs = await chrome.tabs.query({});
  const webTabs = allTabs.filter(isWebTab);
  const windowId = current[0]?.windowId;
  const sameWindow = webTabs
    .filter((tab) => tab.windowId === windowId)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return sameWindow[0] || webTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
}

const ADBLOCK_MESSAGE_TYPES = new Set([
  'ADBLOCK_GET_STATE',
  'ADBLOCK_SET',
  'ADBLOCK_SET_CATEGORY',
  'ADBLOCK_TOGGLE_SITE',
  'ADBLOCK_UPDATE_FILTERS',
  'ADBLOCK_TOGGLE_SOURCE',
  'ADBLOCK_ADD_SOURCE',
  'ADBLOCK_REMOVE_SOURCE',
  'ADBLOCK_REMOVE_ALLOWLIST',
  'ADBLOCK_RESET_FILTERS',
  'ADBLOCK_GET_DIAGNOSTICS',
]);

async function resolveWebTab(message, sender) {
  if (isWebTab(sender?.tab)) return sender.tab;
  const active = await activeTab();
  // El popup puede mandar el tabId que resolvio, pero SOLO se acepta si es la pestaña
  // activa. Antes se aceptaba cualquier id validado con tabs.get, lo que dejaba que un
  // mensaje apuntara a otra pestaña: en un navegador real el permiso activeTab impide
  // leer su URL, pero no conviene que la seguridad dependa de ese detalle de Chrome.
  const requestedId = Number(message?.tabId);
  if (Number.isInteger(requestedId) && requestedId >= 0
    && (!active || Number(active.id) === requestedId)) {
    try {
      const tab = await chrome.tabs.get(requestedId);
      if (isWebTab(tab) && (!active || Number(tab.id) === requestedId)) return tab;
    } catch {
      // La pestaña pudo cerrarse; caemos a la activa.
    }
  }
  return active;
}

// Quién puede pedir cada cosa. Un content script corre dentro de una página que el
// contenido controla: aunque hoy no haya puente entre el mundo de la página y ours, un
// content script comprometido no debe poder agregar fuentes, disparar una actualización,
// tocar ajustes ni leer el diagnóstico. Es defensa en profundidad, no paranoia.
const READ_ONLY_ADBLOCK_TYPES = new Set(['ADBLOCK_GET_STATE', 'ADBLOCK_TOGGLE_SITE']);

function senderIsExtensionPage(sender) {
  const url = String(sender?.url || sender?.origin || '');
  if (!url.startsWith('chrome-extension://')) return false;
  try {
    // Debe ser NUESTRA extensión y no cualquier extensión. Si la API no está, se
    // deniega: una comprobación de autorización que falla abierta no es una comprobación.
    const base = globalThis.chrome?.runtime?.getURL?.('');
    return Boolean(base) && url.startsWith(base);
  } catch {
    return false;
  }
}

function assertAdblockSenderAllowed(message, sender) {
  const type = String(message?.type || '');
  if (READ_ONLY_ADBLOCK_TYPES.has(type)) return true;
  if (senderIsExtensionPage(sender)) return true;
  throw new Error(
    `${type} solo se acepta desde las páginas de la extensión (remitente: ${sender?.url || 'desconocido'})`,
  );
}

async function handleAdblockMessage(message, sender) {
  // Se comprueba el motor ANTES de resolver la pestaña: si no cargó, no hay nada que
  // hacer y el mensaje tiene que ser accionable, no un TypeError de handleMessage.
  if (!Adblock?.handleMessage) {
    throw new Error(`El motor de bloqueo no está disponible${adblockLoadError ? `: ${adblockLoadError.message}` : ''}`);
  }
  assertAdblockSenderAllowed(message, sender);
  const tab = await resolveWebTab(message, sender);
  return Adblock.handleMessage(message, {
    tab,
    url: isWebTab(tab) ? tab.url : '',
  });
}

// Un fallo de arranque no se traga: adblock lo persiste (settings.update + alarm de
// reintento) para que el estado sobreviva a la muerte del service worker. Si el motor no
// llego a cargar no hay a quien persistirselo: se responde con ok:false y listo.
function initializeAdblock() {
  if (!Adblock?.initialize) return Promise.resolve(false);
  return Promise.resolve(Adblock.initialize()).then(() => true).catch((error) => {
    void Promise.resolve(Adblock?.recordStartupFailure?.(error)).catch(() => {});
    return false;
  });
}

chrome.runtime.onStartup.addListener(() => {
  void initializeAdblock();
});

chrome.runtime.onInstalled.addListener(() => {
  void initializeAdblock();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!ADBLOCK_MESSAGE_TYPES.has(message?.type)) return false;
  handleAdblockMessage(message, sender)
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message || 'No se pudo actualizar el bloqueador' }));
  return true;
});

void initializeAdblock();
