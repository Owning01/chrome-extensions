/**
 * Puente hacia OpenCode, desde la extensión.
 *
 * QUÉ ES: un cliente WebSocket que se conecta al servidor MCP que corre en la
 * misma máquina (`openher-mcp`). Los comandos que llegan se despachan al MISMO
 * `handleMessage` que ya usa el panel: no hay protocolo nuevo ni una segunda
 * implementación de nada. El puente es una entrada más, al lado del panel.
 *
 * POR QUÉ LA EXTENSIÓN SE CONECTA Y NO AL REVÉS: un service worker de Chrome no
 * puede abrir un puerto. Sólo puede salir. Así que el servidor escucha en
 * loopback y la extensión se conecta ahí.
 *
 * EL PROBLEMA DE FONDO — Chrome duerme el service worker:
 * a los 30 s sin actividad, Chrome lo mata, y con él muere el WebSocket. Desde
 * Chrome 116, el tráfico por WebSocket reinicia ese temporizador; un socket
 * abierto y callado NO alcanza. De ahí las dos piezas:
 *
 *   1. El servidor late cada 15 s y la extensión contesta: eso mantiene vivo al
 *      worker MIENTRAS OpenCode está corriendo.
 *   2. Una alarma despierta al worker cada 30 s para reconectar si el socket se
 *      cayó (por ejemplo, porque OpenCode todavía no estaba abierto).
 *
 * Nada sale a la red: es `ws://127.0.0.1`, en la misma máquina.
 */

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:7332';

/** Reintento tras una caída. Crece hasta el tope: no se martilla un puerto muerto. */
const RECONNECT_START_MS = 3_000;
const RECONNECT_MAX_MS = 30_000;

let socket = null;
/** Promesa del intento en curso: evita abrir dos conexiones a la vez. */
let pending = null;
let reconnectTimer = null;
let reconnectDelay = RECONNECT_START_MS;
let nextAttemptAt = 0;
let connectedAt = null;
let lastError = '';
let lastUrl = DEFAULT_BRIDGE_URL;
/**
 * `true` mientras se cierra a propósito.
 *
 * `close()` dispara el evento `close`, y ese evento programa una reconexión. Sin
 * esta bandera, apagar el puente o cambiar la dirección dejaba un reintento
 * agendado que además pisaba `nextAttemptAt`: el botón "Guardar y reconectar"
 * tardaba 3 segundos en reconectar.
 */
let stopping = false;

/** ¿Hay conexión usable ahora mismo? */
function isOpen() {
  return socket !== null && socket.readyState === WebSocket.OPEN;
}

async function readSettings() {
  const stored = await chrome.storage.local.get({ bridgeUrl: DEFAULT_BRIDGE_URL, bridgeEnabled: true });
  const url = typeof stored.bridgeUrl === 'string' && stored.bridgeUrl.trim() !== '' ? stored.bridgeUrl.trim() : DEFAULT_BRIDGE_URL;
  return { url, enabled: stored.bridgeEnabled !== false };
}

function send(value) {
  const ws = socket;
  if (ws === null || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Programa el próximo intento. El worker puede morir antes: la alarma es el respaldo. */
function scheduleReconnect(dispatch) {
  if (reconnectTimer !== null) return;
  nextAttemptAt = Date.now() + reconnectDelay;
  reconnectDelay = Math.min(RECONNECT_MAX_MS, reconnectDelay * 2);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void ensureBridge(dispatch);
  }, reconnectDelay);
}

/**
 * Despacha un comando y contesta.
 *
 * Nunca deja al otro lado esperando: si `dispatch` explota, se manda el error
 * como respuesta, porque un silencio se lee como "la extensión está colgada" y
 * el modelo reintenta a ciegas.
 */
async function handleCommand(id, message, dispatch) {
  let response;
  try {
    response = await dispatch(message);
  } catch (error) {
    response = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  send({ type: 'result', id, response });
}

function onMessage(event, dispatch) {
  let message;
  try {
    message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
  } catch {
    return;
  }
  if (message === null || typeof message !== 'object') return;

  // El latido del servidor. Contestarlo no es cortesía: es lo que reinicia el
  // temporizador de vida del service worker (Chrome 116+).
  if (message.type === 'ping') {
    send({ type: 'pong', t: message.t });
    return;
  }
  if (message.type !== 'command') return;
  void handleCommand(message.id, message.message, dispatch);
}

/** Abre la conexión si hace falta. Idempotente: se puede llamar sin pensar. */
export function ensureBridge(dispatch) {
  if (pending !== null) return pending;
  pending = connect(dispatch).finally(() => {
    pending = null;
  });
  return pending;
}

async function connect(dispatch) {
  if (isOpen() === true) return;
  if (Date.now() < nextAttemptAt) return;

  let settings;
  try {
    settings = await readSettings();
  } catch {
    return;
  }
  if (settings.enabled === false) return;
  lastUrl = settings.url;
  // Se está intentando de nuevo: lo anterior ya no es un cierre pedido.
  stopping = false;

  // El service worker puede haber despertado con un socket zombi en la mano.
  if (socket !== null) {
    try {
      socket.close();
    } catch {
      // da igual: abajo se reemplaza
    }
    socket = null;
  }

  let ws;
  try {
    ws = new WebSocket(settings.url);
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    scheduleReconnect(dispatch);
    return;
  }
  socket = ws;

  ws.addEventListener('open', () => {
    connectedAt = Date.now();
    lastError = '';
    reconnectDelay = RECONNECT_START_MS;
    let version = '';
    try {
      version = chrome.runtime.getManifest().version;
    } catch {
      version = '';
    }
    send({ type: 'hello', version });
  });

  ws.addEventListener('message', (event) => onMessage(event, dispatch));

  ws.addEventListener('error', () => {
    // El detalle real no lo da el navegador (por seguridad). El motivo más
    // común es que el puente no está corriendo todavía.
    lastError = 'No se pudo conectar con el puente (¿está corriendo openher-mcp?)';
  });

  ws.addEventListener('close', () => {
    if (socket === ws) socket = null;
    // Un cierre pedido por nosotros (apagar el puente, cambiar la dirección) no
    // es una caída: reconectar sería deshacer lo que el usuario acaba de pedir.
    if (stopping === true) return;
    scheduleReconnect(dispatch);
  });
}

/** Cierra la conexión y cancela los reintentos. Se usa al apagar el puente. */
export function stopBridge() {
  stopping = true;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const ws = socket;
  socket = null;
  if (ws !== null) {
    try {
      ws.close();
    } catch {
      // da igual
    }
  }
}

/** Estado del puente, para diagnóstico y para el panel. */
export async function bridgeState() {
  let enabled = true;
  let url = lastUrl;
  try {
    const settings = await readSettings();
    enabled = settings.enabled;
    url = settings.url;
  } catch {
    // Sin storage disponible se informa lo que haya en memoria: es mejor que
    // decir "apagado" cuando en realidad no se pudo leer.
  }
  return {
    connected: isOpen(),
    enabled,
    url,
    connectedAt,
    lastError,
  };
}

/** Cambia la URL del puente y reconecta. */
export async function setBridgeUrl(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  await chrome.storage.local.set({ bridgeUrl: trimmed === '' ? DEFAULT_BRIDGE_URL : trimmed });
  reconnectDelay = RECONNECT_START_MS;
  nextAttemptAt = 0;
  stopBridge();
}

/** Prende o apaga el puente. */
export async function setBridgeEnabled(enabled) {
  await chrome.storage.local.set({ bridgeEnabled: enabled === true });
  if (enabled === true) {
    nextAttemptAt = 0;
    reconnectDelay = RECONNECT_START_MS;
  } else {
    stopBridge();
  }
}
