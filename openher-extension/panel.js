/**
 * Panel lateral: la barrita de la extensión.
 *
 * QUÉ ES: el estado y los controles del control de página. Muestra sobre qué
 * pestaña está trabajando el agente, deja prender o apagar el control desde
 * OpenCode, cambiar el permiso por sitio, decidir si los cambios se recuerdan y
 * deshacer. También copia el contexto de la página para pegarlo en OpenCode.
 *
 * QUÉ NO ES: un chat. La conversación vive en OpenCode, que corre en la máquina.
 * Antes este panel embebía la web de OpenHer Chat en un iframe y le pasaba el
 * contexto por `postMessage`; eso se sacó entero, junto con el permiso de host
 * que Chrome pedía por ese sitio. La extensión ya no depende de ninguna web.
 *
 * El panel NO decide nada sobre la página: todo lo que toca el DOM pasa por el
 * service worker (`background.js`), que es el único que tiene los permisos.
 */
import { composeClipboard } from './lib/context.js';

const el = {
  toggle: document.getElementById('toggleContext'),
  badge: document.getElementById('badge'),
  refresh: document.getElementById('refresh'),
  settingsBtn: document.getElementById('settingsBtn'),
  context: document.getElementById('context'),
  title: document.getElementById('title'),
  url: document.getElementById('url'),
  selCount: document.getElementById('selCount'),
  chips: document.getElementById('chips'),
  preview: document.getElementById('preview'),
  imgSize: document.getElementById('imgSize'),
  dropImage: document.getElementById('dropImage'),
  note: document.getElementById('note'),
  recapture: document.getElementById('recapture'),
  pill: document.getElementById('pill'),
  status: document.getElementById('status'),
  copy: document.getElementById('copy'),
  app: document.getElementById('app'),
  appDown: document.getElementById('appDown'),
  appDownText: document.getElementById('appDownText'),
  settings: document.getElementById('settings'),
  appUrl: document.getElementById('appUrl'),
  saveUrl: document.getElementById('saveUrl'),
  bridgeToggle: document.getElementById('bridgeToggle'),
  bridgeRow: document.getElementById('bridgeRow'),
  bridgeState: document.getElementById('bridgeState'),
  bridgeUrl: document.getElementById('bridgeUrl'),
  saveBridge: document.getElementById('saveBridge'),
  grant: document.getElementById('grant'),
  grantText: document.getElementById('grantText'),
  grantBtn: document.getElementById('grantBtn'),
  undo: document.getElementById('undo'),
  origin: document.getElementById('origin'),
  attach: document.getElementById('attach'),
  attachTitle: document.getElementById('attachTitle'),
  attachUrl: document.getElementById('attachUrl'),
  attachClose: document.getElementById('attachClose'),
  agent: document.getElementById('agent'),
  agentText: document.getElementById('agentText'),
  agentBtn: document.getElementById('agentBtn'),
  agentDot: document.getElementById('agentDot'),
  version: document.getElementById('version'),
  persistRow: document.getElementById('persistRow'),
  persistToggle: document.getElementById('persistToggle'),
  persistCount: document.getElementById('persistCount'),
  accessToggle: document.getElementById('accessToggle'),
  accessHint: document.getElementById('accessHint'),
};

/** La pestaña anclada: sobre esta trabaja el agente hasta que se toque "Releer". */
let context = { title: '', url: '', selection: '', tabId: null };
let imageDataUrl = null;
/** El usuario sacó la captura a mano: no se vuelve a tomar sola. */
let captureSuppressed = false;

function setStatus(text, kind = '') {
  setText(el.status, text);
  if (el.status === undefined) return;
  el.status.className = `status ${kind}`.trim();
}

function setText(node, text) {
  if (node === null || node === undefined) return;
  node.textContent = text;
}

/**
 * Habla con el service worker sin posibilidad de rechazo sin capturar.
 *
 * `chrome.runtime.sendMessage` rechaza si el worker murió o se está reiniciando;
 * sin este envoltorio cada llamada es un `Uncaught (in promise)` en la consola.
 * Devuelve `undefined` si no hubo respuesta, que todos los llamadores toleran.
 */
async function workerSend(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch {
    return undefined;
  }
}

/* ── el chat: la interfaz web de OpenCode, embebida ───────────────────── */

/**
 * El panel embebe la interfaz de OpenCode (`opencode serve`), que corre en la
 * misma máquina. Es la MISMA app que la del escritorio: mismos mensajes, mismas
 * sesiones, mismos ajustes. No es una copia ni una réplica.
 *
 * Por qué se puede embeber: el servidor de OpenCode no manda `X-Frame-Options`
 * ni `frame-ancestors` en su CSP, así que ningún navegador lo bloquea. Se
 * verificó antes de meterlo.
 *
 * La primera vez pide conectarse. Adentro del iframe hay "Use password": con la
 * contraseña del servidor alcanza, y la sesión dura 30 días. Se elige esa vía
 * sobre el link de `opencode pair` porque no obliga a correr un comando.
 *
 * El iframe tiene su PROPIA partición de storage: la sesión de acá no es la de
 * una pestaña normal, y por eso hay que entrar una vez acá adentro.
 */
const DEFAULT_APP_URL = 'http://127.0.0.1:4098/';

/** Si el iframe no carga en este tiempo, se avisa en vez de dejar un hueco. */
const APP_TIMEOUT_MS = 8000;

let appUrl = DEFAULT_APP_URL;
let appTimer = null;

function armAppWatchdog() {
  if (appTimer !== null) clearTimeout(appTimer);
  appTimer = setTimeout(() => {
    appTimer = null;
    if (el.appDown.hidden === false) return;
    el.appDown.hidden = false;
    setText(
      el.appDownText,
      `No hubo respuesta de ${appUrl}. Comprobá que OpenCode esté corriendo (opencode service status) y que la dirección sea la correcta.`,
    );
  }, APP_TIMEOUT_MS);
}

function loadApp() {
  el.appDown.hidden = true;
  armAppWatchdog();
  el.app.src = appUrl;
}

el.app.addEventListener('load', () => {
  // El `load` de un iframe cross-origin llega igual (no dice si adentro anduvo),
  // pero sí dice que el servidor contestó: alcanza para no avisar de algo que sí
  // está.
  if (appTimer !== null) {
    clearTimeout(appTimer);
    appTimer = null;
  }
  el.appDown.hidden = true;
});

el.app.addEventListener('error', () => {
  if (appTimer !== null) {
    clearTimeout(appTimer);
    appTimer = null;
  }
  el.appDown.hidden = false;
  setText(el.appDownText, `No se pudo cargar ${appUrl}. ¿Está corriendo OpenCode?`);
});

el.saveUrl.addEventListener('click', async () => {
  const value = el.appUrl.value.trim();
  if (value === '') {
    setStatus('La dirección no puede estar vacía.', 'warn');
    return;
  }
  appUrl = value.endsWith('/') ? value : `${value}/`;
  await chrome.storage.local.set({ opencodeUrl: appUrl });
  loadApp();
  setStatus('Guardado. Recargando el chat…');
});

/* ── control desde OpenCode ───────────────────────────────────────────── */

/**
 * Los tres estados se ven iguales desde afuera y significan cosas distintas, así
 * que el texto los separa: apagado a propósito, prendido sin conectar (falta
 * arrancar el servidor) y conectado.
 */
const BRIDGE_STATES = {
  off: 'Apagado: sólo los controles de este panel pueden tocar la página.',
  connecting: 'Prendido, sin conectar. Falta arrancar el servidor.',
  on: 'Conectado: un agente puede leer y modificar la página.',
};

function syncBridge(status) {
  if (el.bridgeToggle === null || el.bridgeToggle === undefined) return;
  const enabled = status?.enabled !== false;
  const connected = status?.connected === true;
  el.bridgeToggle.checked = enabled;
  el.bridgeUrl.value = typeof status?.url === 'string' ? status.url : '';
  const state = enabled === false ? 'off' : connected ? 'on' : 'connecting';
  setText(el.bridgeState, BRIDGE_STATES[state]);
  setText(el.saveBridge, connected ? 'Reconectar' : 'Guardar y reconectar');
  // Se ilumina sólo cuando está conectado de verdad: prendido pero sin servidor
  // no es lo mismo, y el color es lo que se lee de un vistazo.
  el.bridgeRow?.classList.toggle('on', enabled && connected);
}

async function refreshBridge() {
  syncBridge(await workerSend({ type: 'bridge:status' }));
}

el.bridgeToggle.addEventListener('change', async () => {
  const enabled = el.bridgeToggle.checked;
  syncBridge(await workerSend({ type: 'bridge:set', payload: { enabled } }));
  setStatus(enabled ? 'Control desde un agente activado.' : 'Control desde un agente apagado.', 'ok');
});

el.saveBridge.addEventListener('click', async () => {
  const url = el.bridgeUrl.value.trim();
  const status = await workerSend({ type: 'bridge:set', payload: { url, enabled: el.bridgeToggle.checked } });
  syncBridge(status);
  const connected = status?.connected === true;
  setStatus(connected ? 'Conectado.' : 'Guardado. Cuando el servidor arranque, se conecta solo.', connected ? 'ok' : 'warn');
});

/* ── captura ──────────────────────────────────────────────────────────── */

const CAPTURE_ERRORS = {
  pagina_protegida: 'Esta página no se puede capturar (Chrome no deja: chrome://, la Web Store, PDFs). Probá en una web.',
  permiso: 'Chrome no habilitó la captura: cerrá el panel y abrilo desde la pestaña que querés capturar.',
  sin_url: 'No se pudo capturar: la pestaña no tiene dirección.',
  otro: 'No se pudo capturar la pestaña.',
};

/** ¿Hay algo que justifique una captura? */
function wantsCapture() {
  return imageDataUrl !== null || context.selection.trim() !== '' || el.note.value.trim() !== '';
}

function debounce(fn, ms) {
  let timer = null;
  return () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => fn(), ms);
  };
}

async function captureTab({ silent = false } = {}) {
  el.recapture.disabled = true;
  setText(el.pill, 'Capturando…');
  const response = await workerSend({ type: 'capture' });
  imageDataUrl = response?.imageDataUrl ?? null;
  captureSuppressed = false;
  renderImage();
  el.recapture.disabled = false;
  if (imageDataUrl === null) {
    if (silent === false) setStatus(CAPTURE_ERRORS[response?.captureError] ?? CAPTURE_ERRORS.otro, 'warn');
    return false;
  }
  setStatus('Captura adjunta.', 'ok');
  return true;
}

/** Si hay selección o nota, la captura se toma sola: acompaña al contexto. */
async function autoCapture() {
  if (captureSuppressed || imageDataUrl !== null || !wantsCapture()) return;
  await captureTab({ silent: true });
}

function renderContext() {
  setText(el.title, context.title === '' ? '(pestaña sin título)' : context.title);
  setText(el.url, context.url === '' ? '—' : context.url);
  const length = context.selection.length + el.note.value.length;
  setText(el.selCount, length === 0 ? '' : `${length} car.`);
  el.badge.hidden = length === 0 && imageDataUrl === null;
}

function renderImage() {
  const has = typeof imageDataUrl === 'string' && imageDataUrl !== '';
  el.chips.hidden = !has;
  if (!has) {
    el.preview.removeAttribute('src');
    setText(el.imgSize, '');
    setText(el.pill, 'Sin captura');
    el.pill.className = 'pill';
    return;
  }
  el.preview.src = imageDataUrl;
  setText(el.imgSize, `captura · ${Math.round((imageDataUrl.length * 0.75) / 1024)} KB`);
  setText(el.pill, 'Captura adjunta');
  el.pill.className = 'pill ok';
}

/* ── la pestaña anclada ───────────────────────────────────────────────── */

/**
 * Lee la pestaña activa y la deja elegida sola, para que el agente siempre tenga
 * una página sobre la que trabajar y el usuario no tenga que hacer nada.
 */
let attachSeq = 0;

async function attachActivePage({ pin = false } = {}) {
  const seq = (attachSeq += 1);
  // `pin` = el usuario acaba de abrir el panel o tocó "Releer": ahí sí se ancla a
  // la pestaña activa. Sin `pin` (un cambio de pestaña cualquiera) NO se lee nada
  // nuevo, porque el agente se queda sobre la que ya tenía: si se leyera, el chip
  // cambiaría de golpe mientras el modelo sigue operando sobre la otra, y no hay
  // forma de saber en cuál.
  const response = await workerSend(pin === true ? { type: 'page:pin' } : { type: 'preview' });
  // Si mientras tanto llegó otro enganche, este ya es viejo: no pisa el chip con
  // datos de la pestaña anterior.
  if (seq !== attachSeq) return;
  const data = response?.context ?? null;
  if (data == null) return;
  // Acá decía `preview.context`, y `preview` no existe en este archivo: lanzaba
  // ReferenceError en CADA arranque del panel. Lo atrapaba el `catch` de `load()`,
  // así que el síntoma era "No se pudo iniciar" y la tarjeta de contexto vacía,
  // sin ninguna pista de que el problema estaba en una sola palabra.
  context = data;
  renderContext();
  renderImage();
  el.attach.hidden = false;
  setText(el.attachTitle, context.title === '' ? 'esta página' : context.title);
  // Sólo el host, en la misma línea que el título: la URL entera empujaba todo lo
  // demás, y completa está en el tooltip.
  setText(el.attachUrl, hostOf(context.url));
  el.attach.title = context.url;
  await refreshGrant();
}

/** El host de una URL, o la URL misma si no se puede parsear. */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function load() {
  try {
    // La versión va a la vista: si el código no cambió, se ve sin abrir
    // chrome://extensions.
    setText(el.version, `v${chrome.runtime.getManifest().version}`);
    // Al abrirse, el agente se ancla a la pestaña que el usuario está mirando.
    await attachActivePage({ pin: true });
    void tellAgentStatus();
    void refreshBridge();
  } catch (error) {
    setStatus(`No se pudo iniciar: ${error instanceof Error ? error.message : 'error'}. Recargá la extensión.`, 'warn');
  }
}

async function refreshTab() {
  // "Releer" es el gesto de "quiero trabajar sobre ESTA pestaña": además de
  // releer, reancla. Sin esto, con el anclaje puesto no habría forma de mudarse
  // de pestaña a propósito.
  const response = await workerSend({ type: 'page:pin' });
  const data = response?.context ?? null;
  if (data != null) {
    context = data;
    renderContext();
  }
  setStatus('');
  await autoCapture();
  await refreshGrant();
}

function openContextSheet(open) {
  el.context.hidden = !open;
  el.toggle.setAttribute('aria-expanded', String(open));
  if (open === true) {
    void autoCapture();
    void refreshGrant();
    // El estado del puente cambia por fuera del panel (el servidor arranca o se
    // cae), así que se relee cada vez que se abre la hoja.
    void refreshBridge();
  }
}

/* ── el agente local ──────────────────────────────────────────────────── */

const AGENT_COMMANDS = {
  notRunning: 'powershell -ExecutionPolicy Bypass -File agent\\instalar-agente.ps1',
  noBrowser: 'chrome.exe --remote-debugging-port=9222',
};

async function tellAgentStatus() {
  const status = await workerSend({ type: 'agent:status' });
  const running = status?.running === true;
  const browser = running && status?.browser === true;
  el.agent.hidden = browser;
  el.agentDot.dataset.state = browser === true ? 'browser' : running === true ? 'running' : 'off';
  if (browser === true) {
    el.agentDot.title = 'Agente listo: eventos reales disponibles (para `real: true`).';
    return;
  }
  const detail = running === true
    ? 'Agente vivo, sin eventos reales: Chrome sin --remote-debugging-port'
    : 'Agente apagado: sin eventos reales';
  const command = running === true ? AGENT_COMMANDS.noBrowser : AGENT_COMMANDS.notRunning;
  setText(el.agentText, detail);
  el.agent.dataset.state = running === true ? 'running' : 'off';
  el.agent.title = `${detail}. Para arreglarlo:\n${command}\n(el botón lo copia)`;
  el.agentDot.dataset.command = command;
  el.agentDot.title = `${detail}. Tocá para copiar el comando:\n${command}`;
  // El botón no reintenta el ping (no lo arreglaría): copia el comando, que es lo
  // único accionable.
  setText(el.agentBtn, running === true ? 'Comando' : 'Instalar');
  el.agentBtn.dataset.command = command;
}

el.agentBtn.addEventListener('click', () => {
  const command = el.agentBtn.dataset.command;
  if (command === undefined) {
    void tellAgentStatus();
    return;
  }
  void copyText(command);
});

// El punto de la barrita no muestra nada: copiar el comando que ya está en el
// `title` es lo único útil que se puede hacer con un LED.
el.agentDot.addEventListener('click', () => {
  const command = el.agentDot.dataset.command;
  if (command === undefined) {
    void tellAgentStatus();
    return;
  }
  void copyText(command);
});

/**
 * Copia al portapapeles y avisa. El panel es una página de extensión: el
 * portapapeles funciona sin permiso raro porque el click viene del usuario.
 */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus('Copiado al portapapeles.', 'ok');
  } catch {
    setStatus('No se pudo copiar: el portapapeles está bloqueado.', 'warn');
  }
}

/* ── eventos ──────────────────────────────────────────────────────────── */

el.toggle.addEventListener('click', () => openContextSheet(el.context.hidden));
el.refresh.addEventListener('click', () => void refreshTab());

el.note.addEventListener(
  'input',
  debounce(() => {
    renderContext();
    void autoCapture();
  }, 250),
);

el.recapture.addEventListener('click', () => void captureTab());
el.dropImage.addEventListener('click', () => {
  imageDataUrl = null;
  captureSuppressed = true;
  renderImage();
  setStatus('Sin captura.');
});

/**
 * Copia el contexto de la página para pegarlo en OpenCode.
 *
 * Es lo que reemplaza al botón "Pasar al chat": sin chat embebido, el camino es
 * el portapapeles. El texto sale de `composeClipboard`, que ya existía.
 */
el.copy.addEventListener('click', async () => {
  const selection = [context.selection.trim(), el.note.value.trim()].filter((part) => part !== '').join('\n\n');
  const text = composeClipboard({ selection, title: context.title, url: context.url, attached: imageDataUrl !== null });
  await navigator.clipboard.writeText(text);
  setStatus('Contexto copiado. Pegalo en OpenCode.', 'ok');
});

el.settingsBtn.addEventListener('click', () => {
  openContextSheet(true);
  el.settings.hidden = !el.settings.hidden;
  if (el.settings.hidden === false) el.bridgeUrl.focus();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || (!event.ctrlKey && !event.metaKey)) return;
  if (el.context.hidden === false) el.copy.click();
});

// La ✕ saca la página del contexto. Vuelve a aparecer sola si el usuario abre la
// hoja de Contexto (ahí se elige de nuevo a propósito).
el.attachClose.addEventListener('click', () => {
  context = { title: '', url: '', selection: '', tabId: null };
  imageDataUrl = null;
  renderContext();
  renderImage();
  el.attach.hidden = true;
  setText(el.origin, 'sin página anclada');
  setStatus('Página sacada del contexto.');
});

el.undo.addEventListener('click', async () => {
  el.undo.disabled = true;
  const response = await workerSend({ type: 'page:apply', payload: { ops: [{ op: 'revert' }] } });
  el.undo.hidden = response?.ok !== true;
  setStatus(response?.ok === true ? 'Deshecho.' : 'No se pudo deshacer.', response?.ok === true ? 'ok' : 'warn');
  el.undo.disabled = false;
});

/* ── permiso y persistencia ───────────────────────────────────────────── */

/**
 * Interruptor de acceso total.
 *
 * Con acceso total el manifest declara `<all_urls>`, así que Chrome no vuelve a
 * pedir nada por sitio. Apagado, se vuelve al permiso por sitio (el cartelón de
 * "leer y cambiar datos" por cada dominio). El texto del hint cambia porque las
 * dos opciones tienen consecuencias opuestas y hay que ver cuál está activa.
 */
function syncAccessToggle(globalAccess) {
  if (el.accessToggle === null || el.accessToggle === undefined) return;
  el.accessToggle.checked = globalAccess;
  setText(
    el.accessHint,
    globalAccess
      ? 'Sin preguntar nunca. Con esto el agente puede leer y modificar cualquier página.'
      : 'Pregunta por cada sitio. Más seguro, pero Chrome muestra un cartelón la primera vez.',
  );
}

el.accessToggle.addEventListener('change', async () => {
  const enabled = el.accessToggle.checked;
  await workerSend({ type: 'access:set', payload: { enabled } });
  setStatus(
    enabled ? 'Acceso total activado: no se vuelve a pedir permiso por sitio.' : 'Modo por sitio: Chrome va a pedir permiso para cada dominio.',
    'ok',
  );
  await refreshGrant();
});

/** Refleja si hay cambios fijados en este sitio (viene en el `page:status`). */
function syncPersist(status) {
  const show = status?.granted === true;
  el.persistRow.hidden = !show;
  el.persistToggle.checked = status?.persisted === true;
  el.persistRow.classList.toggle('on', status?.persisted === true);
  const count = typeof status?.persistedOps === 'number' ? status.persistedOps : 0;
  setText(el.persistCount, count > 0 ? `(${count} cambios)` : '');
}

el.persistToggle.addEventListener('change', async () => {
  const enable = el.persistToggle.checked;
  el.persistToggle.disabled = true;
  const response = await workerSend({ type: 'page:persist', payload: { enable } });
  el.persistToggle.disabled = false;
  if (response === undefined) {
    setStatus('Sin respuesta del servicio. Recargá la extensión (↻).', 'warn');
    el.persistToggle.checked = !enable;
    return;
  }
  if (response?.ok !== true) {
    setStatus(response?.error ?? 'No se pudo cambiar si este sitio se recuerda.', 'warn');
    el.persistToggle.checked = !enable;
    return;
  }
  setStatus(
    response.persisted === true
      ? `Este sitio se recuerda (${response.ops ?? 0} cambios): se reaplican al volver.`
      : 'Este sitio ya no se recuerda. Lo que ya se había guardado sigue guardado.',
    'ok',
  );
  await refreshGrant();
});

/**
 * Estado del permiso de la pestaña anclada: sin esto el agente falla a mitad de
 * camino y el usuario no entiende por qué. Se refresca al abrir la hoja y cuando
 * vuelve una respuesta pidiendo permiso.
 */
async function refreshGrant() {
  const status = await workerSend({ type: 'page:status' });
  syncAccessToggle(status?.globalAccess === true);
  if (status === undefined) {
    // Worker muerto o reiniciándose: no mostrar el botón de permiso (sería
    // mentira) sino el estado real.
    el.persistRow.hidden = true;
    setStatus('La extensión se está reiniciando. Cerrá y abrí el panel.', 'warn');
    return false;
  }
  const page = typeof status?.title === 'string' && status.title !== '' ? status.title : 'esta página';
  if (status?.granted === true) {
    el.grant.hidden = true;
    setText(el.origin, `trabajando en: ${page}`);
    syncPersist(status);
    return true;
  }
  if (status?.reason === 'sin_pestaña') {
    el.grant.hidden = true;
    setText(el.origin, 'contexto de la pestaña activa');
    el.persistRow.hidden = true;
    return false;
  }
  if (status?.reason === 'pagina_protegida' || status?.reason === 'sin_url') {
    el.grant.hidden = true;
    setText(el.origin, 'esta página no se puede tocar');
    el.persistRow.hidden = true;
    return false;
  }
  el.grant.hidden = false;
  setText(el.grantText, `Para que el agente pueda trabajar en ${page} hace falta permiso.`);
  el.grantBtn.dataset.pattern = typeof status?.pattern === 'string' ? status.pattern : '';
  setText(el.origin, 'contexto de la pestaña activa');
  syncPersist(status);
  return false;
}

el.grantBtn.addEventListener('click', async () => {
  const pattern = el.grantBtn.dataset.pattern ?? '';
  if (pattern === '') return;
  el.grantBtn.disabled = true;
  const response = await workerSend({ type: 'page:grant', payload: { pattern } });
  el.grantBtn.disabled = false;
  if (response === undefined) {
    setStatus('Sin respuesta del servicio. Recargá la extensión (↻).', 'warn');
    return;
  }
  if (response?.granted === true) {
    setStatus('Permiso dado: el agente ya puede trabajar en esta página.', 'ok');
    await refreshGrant();
  } else {
    setStatus('Sin permiso: el agente sólo puede mirar, no modificar.', 'warn');
  }
});

/**
 * El worker avisa cuando la pestaña activa cambia. NO se relee el contexto: el
 * agente está anclado a la pestaña en la que se abrió y tiene que SEGUIR ahí. Si
 * el chip se actualizara, mostraría una página mientras el modelo sigue operando
 * sobre otra, sin forma de saber en cuál.
 *
 * Lo único que se hace es avisar cuando la pestaña ancla ya no es la que se está
 * mirando: trabajar sobre la correcta es un clic ("Releer"), y el panel lo dice
 * en vez de mudarse solo.
 */
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'active-tab-changed') return false;
  const activeTabId = typeof message.activeTabId === 'number' ? message.activeTabId : null;
  const pinnedTabId = typeof context.tabId === 'number' ? context.tabId : null;
  if (activeTabId === null || pinnedTabId === null || activeTabId === pinnedTabId) {
    setStatus('');
    return false;
  }
  const where = context.title === '' ? 'la pestaña anterior' : context.title;
  setStatus(`Estás en otra pestaña. El agente sigue trabajando sobre "${where}" — tocá Releer para pasarlo a esta.`, 'warn');
  return false;
});

void load();
