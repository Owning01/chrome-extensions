/**
 * Cliente del agente local (`agent/server.mjs`), desde la extensión.
 *
 * El agente habla CDP y es lo único que puede hacer clics reales, escribir con
 * el teclado y scrollear como una persona. Vive en tu PC, escucha sólo en
 * loopback y no sale a la red.
 *
 * Si el agente no está corriendo, `isAvailable()` devuelve `false` y la
 * extensión sigue funcionando con lo que sí puede hacer por sí misma (editar el
 * DOM). Nunca es un requisito: es una capacidad extra.
 */

const DEFAULT_BASE_URL = 'http://127.0.0.1:7331';
const REQUEST_TIMEOUT_MS = 25_000;

let cachedBase = null;

/** Base del agente: se puede cambiar desde Ajustes, si vive en otro puerto. */
export async function getAgentBaseUrl() {
  if (cachedBase !== null) return cachedBase;
  const stored = await chrome.storage.local.get({ agentUrl: DEFAULT_BASE_URL });
  const value = typeof stored.agentUrl === 'string' && stored.agentUrl.trim() !== '' ? stored.agentUrl.trim() : DEFAULT_BASE_URL;
  cachedBase = value.replace(/\/+$/, '');
  return cachedBase;
}

export async function setAgentBaseUrl(value) {
  const trimmed = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
  cachedBase = trimmed === '' ? DEFAULT_BASE_URL : trimmed;
  await chrome.storage.local.set({ agentUrl: cachedBase });
}

/**
 * Estado del agente, con los dos_axes que importan.
 *
 * `running` es el proceso: contesta el latido. `browser` es si Chrome está
 * escuchando en el puerto de depuración. Son cosas distintas y confundirlas
 * rompe el panel: con `targets` como heartbeat, un agente sano sin Chrome con
 * puerto respondía `{ok:false}` y el panel decía "el agente no está corriendo"
 * (y de paso bloqueaba la transcripción, que no necesita el navegador).
 */
export async function getAgentStatus() {
  try {
    const response = await fetch(`${await getAgentBaseUrl()}/ping`, {
      signal: AbortSignal.timeout(2_500),
    });
    if (response.ok === false) return { running: false, browser: false, version: null };
    const payload = await response.json();
    if (payload?.ok !== true || typeof payload.result !== 'object' || payload.result === null) {
      return { running: false, browser: false, version: null };
    }
    return {
      running: true,
      browser: payload.result.browser === true,
      version: typeof payload.result.version === 'string' ? payload.result.version : null,
    };
  } catch {
    return { running: false, browser: false, version: null };
  }
}

/**
 * ¿El agente está vivo? Un ping barato, con timeout corto.
 *
 * Ojo con el significado: `true` es que el PROCESO contesta, no que se pueda
 * hacer clic. Para eso está `isBrowserReady()`.
 */
export async function isAvailable() {
  return (await getAgentStatus()).running;
}

/**
 * ¿Se puede hacer clic real? Requiere Chrome con `--remote-debugging-port`.
 *
 * Los verbos que no dependen del navegador (transcribir) no deben consultarlo: si
 * lo hicieran, dejarían de funcionar en una máquina donde el usuario no abrió
 * Chrome con el puerto, que es la mitad del tiempo.
 */
export async function isBrowserReady() {
  return (await getAgentStatus()).browser;
}

/** Llama a un verbo del agente. `body` siempre lleva `targetId`. */
export async function callAgent(verb, body, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const base = await getAgentBaseUrl();
  const response = await fetch(`${base}/${verb}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.ok === false) throw new Error(`El agente respondió ${response.status}`);
  const payload = await response.json();
  if (payload?.ok !== true) throw new Error(typeof payload?.error === 'string' ? payload.error : 'El agente falló');
  return payload.result;
}