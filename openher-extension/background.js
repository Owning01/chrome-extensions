/**
 * Service worker: el único que puede tocar la página.
 *
 * Captura el contexto de la pestaña anclada y ejecuta todo lo que hace el agente
 * (leer, modificar CSS y HTML, hacer clics, navegar) más el botón de deshacer que
 * aparece en la propia página. Los pedidos llegan por dos entradas: el panel y el
 * puente WebSocket hacia OpenCode, y las dos despachan al MISMO `handleMessage`.
 *
 * Ya no habla con ninguna web: la conversación vive en OpenCode, en la máquina.
 * Todo local: ni telemetría ni terceros.
 *
 * Regla de este archivo: **toda** llamada a la API de pestañas pasa por
 * `safely()`. Una pestaña puede cerrarse en cualquier momento (el usuario la
 * cierra, Chrome descarga la ventana) y `chrome.tabs.*` rechaza con
 * "No tab with id: N"; sin esto el error sale como `Uncaught (in promise)`.
 */
import { readSelection } from './lib/context.js';
import { callAgent, getAgentStatus } from './lib/agent.js';
import { bridgeState, ensureBridge, setBridgeEnabled, setBridgeUrl } from './lib/bridge.js';
import { PAGE_ACTION_FN, PAGE_APPLY_FN, PAGE_CAPTIONS_FN, PAGE_INSPECT_FN, PAGE_MEDIA_FN, PAGE_RECT_FN, PAGE_WAIT_FN, OPENHER_BADGE_FN, MAX_BATCH, isGlobalAccessEnabled, mergeFrameResults, sitePermission, validateActions, validateOps } from './lib/page.js';
import { createSlotRegistry, droppedNote, localToGlobalId, remapSnapshotIds, scopeBySlot } from './lib/frameIds.js';

/**
 * Reparto de ids por frame. Vive acá porque el service worker es el único lugar
 * que sabe qué documento es cuál; el panel no toca ids (ver `lib/frameIds.js`).
 */
export const frameSlots = createSlotRegistry();

const BADGE_OK = '✓';
const BADGE_FALLBACK = '!';
const BADGE_ERROR = '×';

/** ¿Chrome se quejó de que la pestaña ya no existe? */
export function isTabGone(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /no tab with id|no window with id|invalid tab id/i.test(message);
}

/**
 * Ejecuta una operación de la API de Chrome tolerando la desaparición de la
 * pestaña (y de la ventana) y cualquier otro fallo de permisos: devuelve
 * `fallback` en vez de rechazar, para que el flujo siga y el panel muestre un
 * mensaje útil en vez de una excepción sin contexto. `onError`, si se pasa,
 * recibe el error y puede devolver algo mejor informado que `fallback`.
 */
export async function safely(operation, fallback = undefined, onError = null) {
  try {
    return await operation();
  } catch (error) {
    return onError === null ? fallback : onError(error);
  }
}

async function badge(text, color) {
  try {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
  } catch {
    /* el badge es decorativo */
  }
}

function flashBadge(text, color) {
  void badge(text, color);
  setTimeout(() => {
    void badge('', '');
  }, 4000);
}

/** El clic en el ícono abre el panel lateral (Chrome 114+). */
function enableSidePanel() {
  if (chrome.sidePanel?.setPanelBehavior === undefined) return;
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}
chrome.runtime.onInstalled.addListener(enableSidePanel);
chrome.runtime.onStartup.addListener(enableSidePanel);
enableSidePanel();

/** Páginas que Chrome nunca deja capturar (ni con activeTab). */
const NO_CAPTURABLE = /^(chrome|edge|about|devtools|chrome-extension|moz-extension|view-source|chrome-untrusted):/i;
const NO_CAPTURABLE_HOST = /^(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/i;

/**
 * `null` si la pestaña se puede capturar; si no, el motivo. Sin esto el error
 * de Chrome es críptico y el panel decía "no se pudo capturar" sin más.
 */
export function captureBlock(url) {
  if (typeof url !== 'string' || url === '') return 'sin_url';
  if (NO_CAPTURABLE.test(url) || NO_CAPTURABLE_HOST.test(url)) return 'pagina_protegida';
  return null;
}

/** Traduce el error de `captureVisibleTab` a un motivo que se pueda explicar. */
export function classifyCaptureError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/active ?tab|permission|not allowed|cannot be accessed|cannot capture/i.test(message)) return 'permiso';
  if (/tab is not|captur/i.test(message)) return 'pagina_protegida';
  return 'otro';
}

/**
 * Captura la pestaña para verificación visual, reducida para el modelo.
 * Solo si la pestaña está visible (es la activa de su ventana): si el usuario
 * cambió de pestaña a mitad del turno, capturar sería mostrarle OTRA página
 * al modelo como si fuera el resultado. Devuelve `null` sin romper nada.
 */
const VERIFY_MAX_DIM = 768;
const VERIFY_JPEG_QUALITY = 0.6;

export async function captureVerifyShot(tabId) {
  const png = await captureTabPng(tabId);
  if (png === null) return null;
  return await downscaleDataUrl(png);
}

/**
 * Captura PNG cruda de la pestaña, sólo si es la activa y visible.
 *
 * Separado de `captureVerifyShot` porque el recorte necesita el tamaño real de
 * la imagen para escalar el rect del elemento: reducir primero y recortar después
 * saldría con la escala mal.
 */
async function captureTabPng(tabId) {
  try {
    const tab = await safely(() => chrome.tabs.get(tabId), null);
    if (tab?.windowId === undefined) return null;
    const [active] = await safely(() => chrome.tabs.query({ active: true, windowId: tab.windowId }), []);
    if (active?.id !== tabId) return null;
    const png = await safely(() => chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }), null);
    return typeof png === 'string' && png !== '' ? png : null;
  } catch {
    return null;
  }
}

/**
 * Captura recortada a un elemento (`page_screenshot` con `target`).
 *
 * Lo que hace el inspector de Click Extract: en vez de mandar la página entera,
 * manda el trozo. Sirve para lo que de verdad se quiere verificar ("¿el botón
 * quedó bien?") donde una captura de 768px de la página entera deja el botón en
 * cuatro píxeles.
 *
 * `rect` viene en coordenadas CSS del viewport; la captura de Chrome puede venir
 * en otra escala (device pixel ratio), así que se re-escala con las dimensiones
 * reales de la imagen. Sin `target` cae en la captura entera de siempre.
 */
export async function cropShot(png, rect, maxDim = VERIFY_MAX_DIM) {
  try {
    const blob = await (await fetch(png)).blob();
    const bitmap = await createImageBitmap(blob);
    const scaleX = bitmap.width / Math.max(1, rect.viewport.width);
    const scaleY = bitmap.height / Math.max(1, rect.viewport.height);
    const sx = Math.max(0, Math.floor(rect.left * scaleX));
    const sy = Math.max(0, Math.floor(rect.top * scaleY));
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.floor(rect.width * scaleX)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.floor(rect.height * scaleY)));
    // Un recorte chico (un ícono) se agranda hasta un ancho legible: mandar 20x20
    // píxeles al modelo es gastar tokens para no ver nada.
    const grow = Math.min(4, Math.max(1, maxDim / Math.max(sw, sh)));
    const width = Math.max(1, Math.round(sw * grow));
    const height = Math.max(1, Math.round(sh * grow));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
    bitmap.close();
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: VERIFY_JPEG_QUALITY });
    const bytes = new Uint8Array(await out.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:image/jpeg;base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

/** Baja una captura a JPEG chico: el modelo verifica igual y gasta ~1k tokens. */
export async function downscaleDataUrl(dataUrl, maxDim = VERIFY_MAX_DIM) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, maxDim / Math.max(1, bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: VERIFY_JPEG_QUALITY });
    const bytes = new Uint8Array(await out.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:image/jpeg;base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

/** Datos de la pestaña activa: título, url, selección y (opcional) captura. */
export async function collectContext({ withImage = false } = {}) {
  const tab = await currentTab();
  if (tab === null || tab.id === undefined) return null;
  const selection = await readSelection(tab.id);
  let imageDataUrl = null;
  let captureError = null;
  if (withImage === true) {
    const blocked = captureBlock(tab.url);
    if (blocked !== null) {
      captureError = blocked;
    } else {
      imageDataUrl = await safely(
        () => chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }),
        null,
        (error) => {
          captureError = classifyCaptureError(error);
          return null;
        },
      );
      // Sin excepción pero sin imagen: Chrome no habilitó la captura (activeTab).
      if (typeof imageDataUrl !== 'string' || imageDataUrl === '') {
        captureError ??= 'permiso';
        imageDataUrl = null;
      }
    }
  }
  return { tabId: tab.id, title: tab.title ?? '', url: tab.url ?? '', selection, imageDataUrl, captureError };
}

/**
 * ANCLAJE DE PESTAÑA.
 *
 * Antes todo resolvía "la pestaña activa", así que al cambiar de pestaña el chat
 * se mudaba solo: empezabas a trabajar sobre una y a los dos clicks estabas
 * modificando otra, sin que nada lo dijera. Es lo que pidió el usuario: que se
 * quede sobre la pestaña en la que se abrió.
 *
 * Vive en `storage.session` (no en `local`) porque el anclaje tiene que durar lo
 * que la sesión del navegador, no el perfil: mañana se abre el panel sobre otra
 * pestaña y tiene que anclarse a esa.
 *
 * Se suelta sola cuando la pestaña anclada desaparece (cerrada): ahí se vuelve a
 * la activa, que es lo único sensato.
 */
const PIN_KEY = 'openherPinnedTabId';
let pinnedTabId = null;

async function getPinnedTabId() {
  if (pinnedTabId !== null) return pinnedTabId;
  const stored = await safely(() => chrome.storage.session.get({ [PIN_KEY]: null }), {});
  const value = stored?.[PIN_KEY];
  pinnedTabId = typeof value === 'number' && value >= 0 ? value : null;
  return pinnedTabId;
}

async function pinTab(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return null;
  pinnedTabId = tabId;
  await safely(() => chrome.storage.session.set({ [PIN_KEY]: tabId }), null);
  return tabId;
}

async function unpinTab() {
  pinnedTabId = null;
  await safely(() => chrome.storage.session.remove(PIN_KEY), null);
}

/**
 * La pestaña con la que se trabaja: la anclada si sigue viva, si no la activa.
 *
 * `active: true, currentWindow: true` estaba en todas partes y por eso el chat
 * se mudaba de pestaña solo. Ahora la activa sólo es el punto de partida.
 */
async function currentTab() {
  const pinned = await getPinnedTabId();
  if (pinned !== null) {
    const tab = await safely(() => chrome.tabs.get(pinned), null);
    if (tab !== null && tab.id !== undefined) return tab;
    await unpinTab();
  }
  const [tab] = await safely(() => chrome.tabs.query({ active: true, currentWindow: true }), []);
  return tab ?? null;
}

/**
 * La pestaña que el usuario está mirando. Nunca el chat de la extensión: si el
 * modelo intentara editar su propia interfaz, se rechaza.
 */
async function targetTab() {
  const tab = await currentTab();
  if (tab === null || tab.id === undefined) return { tab: null, id: null, reason: 'sin_pestaña' };
  return checkTab(tab);
}

/** Valida una pestaña concreta (activa o por id): bloqueos y permiso por sitio. */
async function checkTab(tab) {
  const url = tab.url ?? '';
  if (url.startsWith(`${chrome.runtime.getURL('')}`)) {
    return { tab, id: null, reason: 'es_la_extension' };
  }
  const blocked = captureBlock(url);
  if (blocked !== null) return { tab, id: null, reason: blocked };
  let origin = null;
  try {
    origin = new URL(url).origin;
  } catch {
    return { tab, id: null, reason: 'sin_url' };
  }
  const pattern = sitePermission(origin);
  // Modo total (por defecto): `<all_urls>` está declarado en `host_permissions`,
  // así que Chrome lo concedió al instalar y no hay nada que pedir por sitio.
  if ((await isGlobalAccessEnabled()) === true) return { tab, id: tab.id, reason: null, pattern };
  const granted = await safely(() => chrome.permissions.contains({ origins: pattern === null ? [] : [pattern] }), false);
  if (granted !== true) return { tab, id: null, reason: 'sin_permiso', pattern };
  return { tab, id: tab.id, reason: null, pattern };
}

/**
 * Cambios recordados: lo que el chat cambió en un sitio se guarda **siempre**
 * para que sobreviva recargas y revisitas (modo oscuro persistente, sin banners
 * que vuelvan). Se guardan las operaciones validadas por origen y al completar
 * una carga se re-aplican en silencio.
 *
 * Antes era opt-in: `rememberApplied` sólo escribía en disco si el usuario
 * había tickeado "fijar en este sitio", así que por defecto los cambios vivían
 * en la memoria del service worker — que Chrome reinicia cada ~30s — y se
 * perdían. El checkbox pasó a ser la forma de **dejar de** persistir.
 *
 * `enabled` es el opt-out por sitio: `undefined` o `true` = se reaplica;
 * `false` = queda registrado pero no se reaplica. Los sitios apagados se
 * conservan para que volver a prenderlos no pierda lo hecho.
 */
const MAX_PERSISTED_SITES = 40;

async function getPersisted() {
  const stored = await safely(() => chrome.storage.local.get({ persistedPageOps: {} }), {});
  const value = stored?.persistedPageOps;
  return typeof value === 'object' && value !== null ? value : {};
}

async function setPersisted(all) {
  await safely(() => chrome.storage.local.set({ persistedPageOps: all }), null);
}

/**
 * Libera un lugar cuando se llega al tope. Primero se va lo apagado (el usuario
 * ya dijo que no quiere esa re-aplicación) y después lo más viejo: mejor perder
 * el más antiguo que negarse a aprender un sitio nuevo.
 */
function evictIfFull(all, incoming) {
  if (Object.keys(all).length < MAX_PERSISTED_SITES || all[incoming] !== undefined) return all;
  const entries = Object.entries(all);
  const byAge = entries.sort((a, b) => (a[1]?.updatedAt ?? 0) - (b[1]?.updatedAt ?? 0));
  const victim = byAge.find(([, value]) => value?.enabled === false) ?? byAge[0];
  if (victim === undefined) return all;
  const next = { ...all };
  delete next[victim[0]];
  return next;
}

/** Ultimas operaciones aplicadas por origen (memoria): base para fijar. */
/** Última tanda aplicada por origen: base para "fijar cambios". Tope blando. */
const MAX_TRACKED_ORIGINS = 50;
const lastAppliedByOrigin = new Map();

/**
 * `Map` sin tope = fuga lenta. Con 50 orígenes ya quedan fuera los que el
 * usuario probablemente no vuelve a visitar, y el servicio se reinicia cada vez
 * que Chrome lo decide, así que la memoria no llega a ser un problema: lo que no
 * se quiere es el mapa creciendo durante una sesión muy larga.
 */
function rememberInMemory(origin, ops) {
  lastAppliedByOrigin.delete(origin);
  lastAppliedByOrigin.set(origin, ops);
  while (lastAppliedByOrigin.size > MAX_TRACKED_ORIGINS) {
    const oldest = lastAppliedByOrigin.keys().next();
    if (oldest.done === true) break;
    lastAppliedByOrigin.delete(oldest.value);
  }
}

function originOf(url) {
  try {
    const origin = new URL(url ?? '').origin;
    return /^https?:\/\//.test(origin) ? origin : null;
  } catch {
    return null;
  }
}

async function rememberApplied(url, ops) {
  const origin = originOf(url);
  if (origin === null) return;
  const all = await getPersisted();
  const entry = all[origin];
  if (ops.some((op) => op.op === 'revert')) {
    // Deshacer es intencional: se borra lo aplicado pero se conserva el opt-out
    // para futuros cambios.
    if (entry !== undefined) {
      all[origin] = { enabled: entry.enabled === true, ops: [], updatedAt: Date.now() };
      await setPersisted(all);
    }
    lastAppliedByOrigin.delete(origin);
    return;
  }
  const current = Array.isArray(entry?.ops) ? entry.ops : [];
  const next = [...current, ...ops].slice(-MAX_BATCH);
  rememberInMemory(origin, next);
  // Se escribe SIEMPRE. La única condición es no pisar un opt-out: si el usuario
  // apagó este sitio, se sigue acumulando en memoria (para que al prenderlo
  // sepa qué se hizo) pero no se toca lo que ya estaba guardado.
  if (entry?.enabled === false) return;
  const room = evictIfFull(all, origin);
  room[origin] = { enabled: true, ops: next, updatedAt: Date.now() };
  await setPersisted(room);
}

/**
 * Olvida lo que se recuerda de un origen. Se usa cuando la página vuelve a su
 * estado original: si no, el próximo `reapplyPersisted` la volvería a modificar
 * y el usuario vería sus cambios de nuevo sin haberlos pedido.
 */
async function forgetApplied(tab) {
  const origin = originOf(tab?.url ?? '');
  if (origin === null) return;
  const all = await getPersisted();
  if (all[origin] === undefined) {
    lastAppliedByOrigin.delete(origin);
    return;
  }
  delete all[origin];
  await setPersisted(all);
  lastAppliedByOrigin.delete(origin);
}

async function reapplyPersisted(tabId, url) {
  const origin = originOf(url);
  if (origin === null) return;
  const entry = (await getPersisted())[origin];
  const ops = Array.isArray(entry?.ops) ? entry.ops : null;
  // Opt-out explícito: el sitio está grabado pero el usuario pidió que no se
  // reapplique. Un `enabled` ausente cuenta como activado (default).
  if (entry?.enabled === false) return;
  if (ops === null || ops.length === 0) return;
  const tab = await safely(() => chrome.tabs.get(tabId), null);
  if (tab?.id === undefined) return;
  const checked = await checkTab(tab);
  if (checked.id === null) return;
  const validation = validateOps(ops);
  if (!validation.ok) return;
  // Mismo camino que una llamada del chat: cada operación con `target` va al
  // frame de su id. Los ids guardados son de la sesión anterior, así que los que
  // ya no correspondan se descartan con una nota en vez de caer en otro elemento.
  await runScopedOnTarget(PAGE_APPLY_FN, 'ops', validation.ops, (op) => op?.target, { tabId });
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  void reapplyPersisted(tabId, tab?.url ?? '');
  // La carga nueva puede venir con cambios persistentes re-aplicados o sin
  // ninguno: el botón se sincroniza en ambos casos.
  void refreshBadge(tabId, tab?.url ?? '');
});

/**
 * Muestra u oculta el botón de "volver a como estaba" en la pestaña.
 *
 * Va **sólo al documento principal** (sin `allFrames`): el revert es global, así
 * que un botón por frame sería N botones apilados que hacen lo mismo. Y no
 * decide nada por su cuenta: la función inyectada pregunta al DOM con el mismo
 * selector que usa `canRevert`, que es la única fuente de verdad.
 */
async function refreshBadge(tabId, url) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const tab = await safely(() => chrome.tabs.get(tabId), null);
  const checked = await checkTab(tab ?? { url: url ?? '' });
  if (checked.id === null) return;
  await safely(
    () => chrome.scripting.executeScript({ target: { tabId: checked.id }, func: OPENHER_BADGE_FN, args: [] }),
    [],
  );
}

/**
 * Ejecuta una función inyectada en la pestaña objetivo.
 *
 * `allFrames: true` es lo que hace entrar a los iframes: muchas webs montan toda
 * la interfaz ahí (YouTube, Google, etc.) y sin esto el mapa llega vacío.
 * Chrome filtra solo los frames a los que la extensión tiene acceso, así que un
 * iframe de otro origen simplemente no aparece.
 *
 * `world: 'MAIN'` corre en el mundo de la página (para leer variables como
 * `ytInitialPlayerResponse`, invisibles desde el mundo aislado). Solo lectura.
 *
 * `firstFound: true` no mergea: devuelve el primer frame con hallazgo. Para
 * búsquedas (captions/media), donde cada frame responde por su cuenta.
 */
async function runOnTarget(func, args, { allFrames = false, world = null, firstFound = false } = {}) {
  const { id, reason } = await targetTab();
  if (id === null) return { ok: false, reason };
  const frames = await safely(
    () =>
      chrome.scripting.executeScript({
        target: allFrames === true ? { tabId: id, allFrames: true } : { tabId: id },
        ...(world === 'MAIN' ? { world: 'MAIN' } : {}),
        func,
        args,
      }),
    [],
  );
  if (!Array.isArray(frames) || frames.length === 0) {
    return { ok: false, reason: 'no_se_puede_leyer' };
  }
  // Con allFrames puede no haber resultado en el frame principal (si falló) o
  // haber varios: se junta todo para que el modelo no tenga que distinguir.
  if (allFrames === false) {
    return { ok: true, value: frames[0]?.result, tabId: id };
  }
  const values = frames.map((frame) => frame?.result).filter((value) => value !== undefined && value !== null);
  // Ningún frame devolvió nada útil: es fallo, no éxito con `undefined`
  // (eso reventaba después al formatear, lejos de la causa).
  if (values.length === 0) return { ok: false, reason: 'sin_respuesta' };
  if (firstFound === true) {
    const hit = values.find((value) => value?.found === true) ?? values[0];
    return { ok: true, value: hit, frameCount: values.length, tabId: id };
  }
  // Cada id se reetiqueta con el frame de su documento antes de juntar todo: sin
  // esto dos frames con el mismo `p3` colapsan en un solo id y el modelo termina
  // apuntando al elemento equivocado (ver `lib/frameIds.js`).
  const merged = mergeFrameResults(
    frames
      .filter((frame) => frame?.result !== undefined && frame?.result !== null)
      .map((frame) => remapSnapshotIds(frame.result, frameSlots.slotFor(frame.frameId ?? 0, frame.documentId ?? `frame:${frame.frameId ?? 0}`))),
  );
  return { ok: true, value: merged, frameCount: values.length, tabId: id };
}

/**
 * Ejecuta un lote de operaciones con `target` en el frame que le corresponde a
 * cada id, en vez de en todos. Sin esto, `hide p3` alcanzaba el `p3` del
 * documento y el del iframe: dos cambios donde el modelo pidió uno.
 *
 * Lo que no tiene `target` (`dark`, `css`) es un cambio de documento y se
 * reparte a todos los frames, como antes.
 */
async function runScopedOnTarget(func, payloadKey, items, pickTarget, { world = null, tabId = null } = {}) {
  const target = tabId === null ? await targetTab() : { ok: true, id: tabId, reason: null };
  const id = target.id;
  if (id === null) return { ok: false, reason: target.reason };
  // Antes de repartir: que el registro sepa qué frames están vivos ahora. Sin
  // esto, un id de antes de una recarga apuntaría al frame equivocado (o a
  // ninguno) porque los slots viejos siguen en la memoria del worker.
  await refreshSlots(id);
  // Un `executeScript` por frame DIRIGIDO, no `allFrames`: así cada función
  // inyectada ve únicamente las operaciones que le tocan.
  const scoped = scopeBySlot(items, pickTarget, frameSlots);
  const notes = droppedNote(scoped.dropped);
  const jobs = [];
  for (const [slot, ops] of scoped.bySlot) {
    const frameId = frameSlots.frameFor(slot);
    // Slot 0 es el documento principal; si no aparece en la lista es que la
    // pestaña ya no tiene documento principal y no hay a qué aplicarlo.
    if (frameId === null) {
      notes.push(`operaciones sin ejecutar: el documento principal ya no está (${ops.length}).`);
      continue;
    }
    jobs.push({ target: { tabId: id, frameIds: [frameId] }, items: ops, slot });
  }
  if (scoped.broadcast.length > 0) {
    // Sin target no hay id que repartir (dark, css, scroll, find): va a todos y
    // el log de cada frame se reetiqueta con SU slot.
    jobs.push({ target: { tabId: id, allFrames: true }, items: scoped.broadcast, slot: null });
  }
  if (jobs.length === 0) {
    return { ok: true, value: { log: notes, applied: 0, canRevert: false }, tabId: id };
  }
  const values = [];
  let answered = 0;
  for (const job of jobs) {
    const result = await safely(
      () =>
        chrome.scripting.executeScript({
          target: job.target,
          ...(world === 'MAIN' ? { world: 'MAIN' } : {}),
          func,
          args: [{ [payloadKey]: job.items }],
        }),
      [],
    );
    for (const frame of Array.isArray(result) ? result : []) {
      if (frame?.result === undefined || frame?.result === null) continue;
      answered += 1;
      const slot = frameSlots.slotFor(frame.frameId ?? 0, frame.documentId ?? `frame:${frame.frameId ?? 0}`);
      // Los logs salen de la página con el id LOCAL (`p3: oculto`) porque así lo
      // ve la función inyectada. Se traducen al id global que el modelo tiene en
      // la cabeza: si no, el log le habla de un elemento que no conoce y lo da
      // por muerto.
      // En un lote dirigido, el slot es el del lote (no hace falta volver a
      // preguntarle al registro). En el broadcast, cada frame tiene el suyo.
      const relabelSlot = job.slot ?? slot;
      const spoken = Array.isArray(frame.result.log)
        ? frame.result.log.map((line) => (typeof line === 'string' ? relabelIds(line, relabelSlot) : line))
        : frame.result.log;
      values.push(remapSnapshotIds({ ...frame.result, log: spoken }, slot));
    }
  }
  if (values.length === 0) return { ok: false, reason: 'sin_respuesta' };
  const merged = mergeFrameResults(values);
  const log = [...(Array.isArray(merged.log) ? merged.log : []), ...notes];
  const applied = typeof merged.applied === 'number' ? merged.applied : 0;
  return {
    ok: true,
    value: { ...merged, log, applied, ...(applied === 0 && scoped.dropped.length > 0 ? { dropped: true } : {}) },
    tabId: id,
    frameCount: answered,
  };
}

/**
 * Sincroniza el registro de slots con los frames que existen ahora.
 *
 * Un mismo slot no puede cambiar de documento: si un iframe se recarga, su
 * `documentId` es nuevo y sus ids viejos apuntan a un documento que ya no está.
 * Por eso los slots se limpian en cada navegación y se reasignan por posición
 * estable; los ids que el modelo tiene en la cabeza mueren con el documento, que
 * es lo correcto (de todos modos el snapshot es viejo).
 */
async function refreshSlots(tabId) {
  frameSlots.reset();
  const frames = await safely(
    () => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => true, args: [] }),
    [],
  );
  if (!Array.isArray(frames)) return;
  for (const frame of frames) {
    if (frame === null || typeof frame !== 'object') continue;
    frameSlots.slotFor(frame.frameId ?? 0, frame.documentId ?? `frame:${frame.frameId ?? 0}`);
  }
}

/**
 * Vuelve a escribir en el log los ids que el modelo conoce.
 *
 * El page escribe `p3: oculto` (su id local) y el modelo tiene `p010003` en la
 * cabeza. Sin esta traducción el log parece hablar de otro elemento y el agente
 * conclusions: "ese id no existe".
 */
export function relabelIds(line, slot) {
  if (typeof line !== 'string' || typeof slot !== 'number') return line;
  return line.replace(/\bp(\d{1,4})\b/g, (match, digits) => localToGlobalId(slot, `p${digits}`) ?? match);
}

/** Verbos del agente local. Lista cerrada: nada de abrir URLs ni ejecutar JS. */
export const AGENT_VERBS = new Set([
  'click',
  'type',
  'press',
  'scroll',
  'capture',
  'transcribe_media',
  // Navegación y descubrimiento: lo que faltaba para "entrar a una sección y
  // operar lo que hay adentro". Antes sólo se podía hacer clic y escribir sobre
  // algo que el modelo ya tenía en un snapshot viejo.
  'discover',
  'navigate',
  'back',
  'forward',
  'reload',
  'wait',
  'hover',
  'focus',
  'double_click',
  'drag',
  'select',
  'check',
  'upload',
  'tabs',
]);
/**
 * Verbos que necesitan el navegador por CDP. `transcribe_media` queda fuera a
 * propósito: baja el medio y llama al proveedor, no toca el navegador, así que
 * tiene que funcionar aunque Chrome no esté con el puerto de depuración.
 */
export const AGENT_NEEDS_BROWSER = new Set([
  'click',
  'type',
  'press',
  'scroll',
  'capture',
  'discover',
  'navigate',
  'back',
  'forward',
  'reload',
  'wait',
  'hover',
  'focus',
  'double_click',
  'drag',
  'select',
  'check',
  'upload',
  'tabs',
]);

/** Mapea el verbo a sus argumentos, y sanea lo que viene del chat. */
function agentArgs(verb, payload) {
  if (verb === 'click') return { domId: typeof payload?.domId === 'string' ? payload.domId.trim() : '' };
  if (verb === 'type') {
    return {
      domId: typeof payload?.domId === 'string' ? payload.domId.trim() : '',
      text: typeof payload?.text === 'string' ? payload.text.slice(0, 2000) : '',
    };
  }
  if (verb === 'press') {
    const allowed = ['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'PageDown'];
    return { key: allowed.includes(payload?.key) === true ? payload.key : 'Enter' };
  }
  if (verb === 'scroll') {
    const amount = typeof payload?.amount === 'number' && Number.isFinite(payload.amount) ? payload.amount : 600;
    return { deltaY: Math.max(-20000, Math.min(20000, Math.round(amount))) };
  }
  if (verb === 'discover') {
    const str = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
    const limit = typeof payload?.limit === 'number' && Number.isFinite(payload.limit) ? payload.limit : 400;
    return { selector: str(payload?.selector, 300), role: str(payload?.role, 60), limit: Math.max(1, Math.min(2000, Math.round(limit))) };
  }
  if (verb === 'navigate') {
    const url = typeof payload?.url === 'string' ? payload.url.trim().slice(0, 2000) : '';
    // El agente también valida el esquema, pero filtrar acá evita gastar un
    // round-trip en algo que se va a rechazar.
    if (!/^https?:\/\//i.test(url)) return { url: 'about:blank', invalid: true };
    return { url };
  }
  if (verb === 'wait') {
    const kinds = ['load', 'navigation', 'selector', 'text', 'network_idle'];
    const kind = kinds.includes(payload?.kind) === true ? payload.kind : 'load';
    const timeout = typeof payload?.timeout === 'number' && Number.isFinite(payload.timeout) ? payload.timeout : 15000;
    const value = typeof payload?.value === 'string' ? payload.value.trim().slice(0, 300) : '';
    return { kind, value, timeout: Math.max(500, Math.min(120000, Math.round(timeout))) };
  }
  if (verb === 'hover' || verb === 'focus' || verb === 'double_click') {
    return { domId: typeof payload?.domId === 'string' ? payload.domId.trim() : '' };
  }
  if (verb === 'drag') {
    return {
      domId: typeof payload?.domId === 'string' ? payload.domId.trim() : '',
      target: typeof payload?.target === 'string' ? payload.target.trim().slice(0, 40) : '',
    };
  }
  if (verb === 'select') {
    return {
      domId: typeof payload?.domId === 'string' ? payload.domId.trim() : '',
      value: typeof payload?.value === 'string' ? payload.value.slice(0, 200) : '',
    };
  }
  if (verb === 'check') {
    return { domId: typeof payload?.domId === 'string' ? payload.domId.trim() : '', on: payload?.on !== false };
  }
  if (verb === 'upload') {
    const paths = Array.isArray(payload?.paths)
      ? payload.paths.map((p) => String(p).slice(0, 500)).filter((p) => p !== '').slice(0, 10)
      : typeof payload?.path === 'string' && payload.path !== ''
        ? [payload.path.slice(0, 500)]
        : [];
    return { domId: typeof payload?.domId === 'string' ? payload.domId.trim() : '', paths };
  }
  if (verb === 'back' || verb === 'forward' || verb === 'reload' || verb === 'tabs' || verb === 'capture') return {};
  if (verb === 'transcribe_media') {
    // La API key viaja solo por loopback al agente y no se guarda en ningún lado.
    const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
    return {
      mediaUrl: str(payload?.mediaUrl, 2000),
      baseUrl: str(payload?.baseUrl, 300),
      apiKey: typeof payload?.apiKey === 'string' ? payload.apiKey : '',
      model: str(payload?.model, 120),
      language: str(payload?.language, 12),
    };
  }
  return {};
}

/**
 * El contexto mostrado tiene que ser el REAL: si el usuario cambia de pestaña
 * o navega, el chip del panel quedaría mostrando la página vieja (contexto
 * ficticio). Se avisa al panel, que re-engancha la pestaña activa.
 * Con antirrebote: onUpdated dispara varias veces por navegación.
 */
let tabNotifyTimer = null;

function notifyTabChanged() {
  if (tabNotifyTimer !== null) return;
  tabNotifyTimer = setTimeout(() => {
    tabNotifyTimer = null;
    // Sin panel abierto nadie escucha y la promesa rechaza: se ignora.
    // Se manda `activeTabId` para que el panel pueda decir si la pestaña
    // ancla sigue siendo la que se está mirando, sin releer el contexto.
    void (async () => {
      const [tab] = await safely(() => chrome.tabs.query({ active: true, currentWindow: true }), []);
      chrome.runtime.sendMessage({ type: 'active-tab-changed', activeTabId: tab?.id ?? null }).catch(() => {});
    })();
  }, 400);
}

chrome.tabs.onActivated.addListener(() => notifyTabChanged());
chrome.tabs.onUpdated.addListener((_tabId, info) => {
  if (info.status === 'complete' || info.url !== undefined) notifyTabChanged();
});

/** Un solo punto de entrada: siempre responde, nunca deja al panel esperando. */
async function handleMessage(message) {
  if (message?.type === 'preview') return { context: await collectContext({ withImage: false }) };
  if (message?.type === 'capture') {
    const context = await collectContext({ withImage: true });
    return { imageDataUrl: context?.imageDataUrl ?? null, captureError: context?.captureError ?? null };
  }
  if (message?.type === 'page:action') {
    const validation = validateActions(message.payload?.actions);
    if (validation.ok !== true) return { ok: false, error: `Acciones rechazadas: ${validation.errors.slice(0, 3).join('; ')}` };
    // Igual que `page:apply`: cada acción va al frame de su id, y las que no
    // tienen target (`scroll`, `find`) se reparten a todos.
    const outcome = await runScopedOnTarget(PAGE_ACTION_FN, 'actions', validation.actions, (action) => action?.target);
    if (outcome.ok !== true) {
      const { pattern } = await targetTab();
      return { ok: false, error: PAGE_ERRORS[outcome.reason] ?? 'No se pudo interactuar con la página.', ...(pattern === undefined ? {} : { pattern }) };
    }
    // Solo lo que cambia la página se verifica con captura (fill/submit):
    // leer o scrollear no deja nada que mirar. Con `verify: false` (modelo sin
    // visión) la captura ni se pide: son ~100KB de postMessage por cambio.
    const mutates = validation.actions.some((action) => action.kind === 'fill' || action.kind === 'submit');
    const wantsVerify = message.payload?.verify !== false;
    const screenshotDataUrl = mutates && wantsVerify ? await captureVerifyShot(outcome.tabId) : null;
    return {
      ok: true,
      result: outcome.value ?? { log: [] },
      ...(typeof screenshotDataUrl === 'string' ? { screenshotDataUrl } : {}),
    };
  }
  if (message?.type === 'page:captions') {
    const lang = typeof message.payload?.lang === 'string' ? message.payload.lang.slice(0, 12) : '';
    const outcome = await runOnTarget(PAGE_CAPTIONS_FN, [{ lang }], { allFrames: true, world: 'MAIN', firstFound: true });
    if (outcome.ok !== true) {
      const { pattern } = await targetTab();
      return { ok: false, error: PAGE_ERRORS[outcome.reason] ?? 'No se pudieron leer los subtítulos.', ...(pattern === undefined ? {} : { pattern }) };
    }
    return { ok: true, result: outcome.value };
  }
  if (message?.type === 'page:media') {
    const outcome = await runOnTarget(PAGE_MEDIA_FN, [{}], { allFrames: true, firstFound: true });
    if (outcome.ok !== true) {
      const { pattern } = await targetTab();
      return { ok: false, error: PAGE_ERRORS[outcome.reason] ?? 'No se pudo leer el medio.', ...(pattern === undefined ? {} : { pattern }) };
    }
    return { ok: true, result: outcome.value };
  }
  /**
 * `page:wait`: espera a que algo aparezca en la página.
 *
 * El loop vive acá y no en la función inyectada porque `executeScript` es
 * síncrono: dormir dentro congelaría la página, que es justo lo que se está
 * esperando a que termine de recomponerse. Cada sondeo cuesta un viaje al worker.
 *
 * Los timeouts están ordenados como los demás: esta espera (hasta 8 s) vive
 * debajo del timeout del puente (12 s), que a su vez vive debajo del de la tool
 * (15 s). Si se invirtieran, la tool cortaría mientras el worker sigue esperando y
 * el modelo recibiría un timeout de algo que iba a aparecer un segundo después.
 */
const WAIT_MAX_MS = 8_000;
const WAIT_POLL_MS = 300;

if (message?.type === 'page:wait') {
  const text = typeof message.payload?.text === 'string' ? message.payload.text.slice(0, 80) : '';
  const selector = typeof message.payload?.selector === 'string' ? message.payload.selector.slice(0, 200) : '';
  const target = typeof message.payload?.target === 'string' ? message.payload.target : '';
  if (text === '' && selector === '' && !/^p\d{1,6}$/.test(target)) {
    return { ok: false, error: 'Esperá por "text", "selector" o un id del mapa: sin eso no hay nada que esperar.' };
  }
  const { id: tabId, reason } = await targetTab();
  if (tabId === null) return { ok: false, error: PAGE_ERRORS[reason] ?? 'No hay una pestaña donde esperar.' };
  const requested = Math.min(WAIT_MAX_MS, Math.max(0, Number(message.payload?.timeout) || 0));
  const deadline = Date.now() + (requested === 0 ? WAIT_MAX_MS : requested);
  const startedAt = Date.now();
  let polls = 0;
  let last = null;
  let hitFrame = null;
  do {
    polls += 1;
    const frames = await safely(
      () =>
        chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: PAGE_WAIT_FN,
          args: [{ text, selector, target }],
        }),
      [],
    );
    for (const frame of Array.isArray(frames) ? frames : []) {
      const value = frame?.result;
      if (value === undefined || value === null) continue;
      if (value.reason === 'selector_invalido') {
        return { ok: false, error: `Selector inválido: "${selector.slice(0, 60)}".` };
      }
      last = value;
      if (value.ok === true) {
        hitFrame = { frameId: frame.frameId ?? 0, documentId: frame.documentId ?? `frame:${frame.frameId ?? 0}` };
        break;
      }
    }
    if (hitFrame !== null) break;
    if (Date.now() >= deadline) break;
    await safely(() => new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS)), null);
  } while (Date.now() < deadline);

  const waitedMs = Date.now() - startedAt;
  if (hitFrame === null) {
    const que = text !== '' ? `el texto "${text}"` : selector !== '' ? `el selector "${selector.slice(0, 60)}"` : `el elemento ${target}`;
    return {
      ok: false,
      result: { appeared: false, polls, waitedMs },
      error: `Pasaron ${Math.round(waitedMs)} ms y ${que} no apareció. No reintentes el mismo id: inspeccioná de nuevo o probá con otro texto.`,
    };
  }
  // Los ids que volvió la función son locales; se reetiquetan al frame suyo, como
  // en el resto del protocolo, o el modelo los usaría sobre otro documento.
  const slot = frameSlots.slotFor(hitFrame.frameId, hitFrame.documentId);
  const found = Array.isArray(last?.found)
    ? last.found
        .map((hit) => {
          const id = localToGlobalId(slot, hit?.id);
          return id === null || hit === null || typeof hit !== 'object' ? hit : { ...hit, id };
        })
        .filter((hit) => typeof hit?.id === 'string')
    : [];
  return { ok: true, result: { appeared: true, polls, waitedMs, found } };
}
if (message?.type === 'page:inspect') {
    const outcome = await runOnTarget(
      PAGE_INSPECT_FN,
      [{ target: message.payload?.target ?? null, within: message.payload?.within ?? null }],
      { allFrames: true },
    );
    if (outcome.ok !== true) {
      const { pattern } = await targetTab();
      return { ok: false, error: PAGE_ERRORS[outcome.reason] ?? 'No se pudo leer la página.', ...(pattern === undefined ? {} : { pattern }) };
    }
    return { ok: true, result: outcome.value };
  }
  if (message?.type === 'page:apply') {
    const validation = validateOps(message.payload?.ops);
    if (validation.ok !== true) return { ok: false, error: `Operaciones rechazadas: ${validation.errors.slice(0, 3).join('; ')}` };
    // Con `target` cada operación va a SU frame (el del id que el modelo vio en
    // el snapshot); sin target (`dark`, `css`) se reparte a todos. Antes esto
    // iba con `allFrames: true` a todos los frames, así que un `p3` del
    // documento y el `p3` de un iframe se cambiaban juntos.
    const outcome = await runScopedOnTarget(PAGE_APPLY_FN, 'ops', validation.ops, (op) => op?.target);
    if (outcome.ok !== true) {
      const { pattern } = await targetTab();
      return { ok: false, error: PAGE_ERRORS[outcome.reason] ?? 'No se pudo modificar la página.', ...(pattern === undefined ? {} : { pattern }) };
    }
    // El botón de la página tiene que aparecer (o irse, si lo que se aplicó fue
    // un revert) sin que el usuario vuelva a abrir el panel.
    void refreshBadge(outcome.tabId);
    // Se recuerda lo aplicado por origen: base para fijar cambios persistentes.
    const appliedTab = await safely(() => chrome.tabs.get(outcome.tabId), null);
    await rememberApplied(appliedTab?.url, validation.ops);
    // Auto-verificación: si algo cambió de verdad, se manda la captura para
    // que el modelo mire si quedó bien en vez de afirmar a ciegas.
    const changed = typeof outcome.value?.applied === 'number' && outcome.value.applied > 0;
    const wantsVerify = message.payload?.verify !== false;
    const screenshotDataUrl = changed && wantsVerify ? await captureVerifyShot(outcome.tabId) : null;
    return {
      ok: true,
      result: outcome.value,
      ...(typeof screenshotDataUrl === 'string' ? { screenshotDataUrl } : {}),
    };
  }
  /**
   * Navegar sin CDP.
   *
   * `chrome.tabs.update` es la vía de la extensión: no necesita el puerto de
   * depuración, respeta el historial (así "atrás" sigue funcionando después) y
   * dispara `onUpdated`, que es lo que reaplica los cambios recordados del sitio.
   */
  if (message?.type === 'page:navigate') {
    const url = typeof message.payload?.url === 'string' ? message.payload.url.trim().slice(0, 2000) : '';
    if (/^https?:\/\//i.test(url) === false) {
      return { ok: false, error: 'Sólo se puede navegar a direcciones http o https.' };
    }
    const { id, reason } = await targetTab();
    if (id === null) return { ok: false, error: PAGE_ERRORS[reason] ?? 'No hay una pestaña donde navegar.' };
    const updated = await safely(() => chrome.tabs.update(id, { url }), null);
    if (updated === null) return { ok: false, error: 'Chrome no dejó navegar esa pestaña.' };
    return { ok: true, result: { url, title: updated.title ?? '' } };
  }
  /** Historial y recarga sin CDP: los tres son APIs de la extensión. */
  if (message?.type === 'page:history') {
    const direction = message.payload?.direction;
    const { id, reason } = await targetTab();
    if (id === null) return { ok: false, error: PAGE_ERRORS[reason] ?? 'No hay una pestaña.' };
    const action = direction === 'back' ? 'goBack' : direction === 'forward' ? 'goForward' : 'reload';
    if (typeof chrome.tabs[action] !== 'function') {
      return { ok: false, error: `Esta versión de Chrome no tiene chrome.tabs.${action}.` };
    }
    const done = await safely(() => chrome.tabs[action](id), null);
    // Sin entradas en esa dirección, `goBack`/`goForward` rechazan. Se distingue
    // de un fallo real porque el motivo es el mismo siempre y no es un error.
    if (done === null && action !== 'reload') {
      return { ok: true, result: { direction: action, moved: false, note: 'No hay a dónde ir en el historial.' } };
    }
    return { ok: true, result: { direction: action, moved: done !== null } };
  }
  /** Las pestañas abiertas, sin CDP: `chrome.tabs.query` ya las da. */
  if (message?.type === 'page:tabs') {
    const tabs = await safely(() => chrome.tabs.query({ currentWindow: true }), []);
    const { id } = await targetTab();
    return {
      ok: true,
      result: {
        tabs: (Array.isArray(tabs) ? tabs : []).slice(0, 50).map((tab) => ({
          title: tab.title ?? '',
          url: tab.url ?? '',
          active: tab.id === id,
        })),
      },
    };
  }
  // El agente local (CDP) es lo único que puede hacer clic real, escribir con
  // el teclado y scrollear como una persona. Es opcional: si no está corriendo,
//  `ok:false` con un motivo claro y el resto sigue igual.
  //
  //  Dos estados, no uno: el proceso puede estar vivo y aun así no poder hacer
  //  clic si Chrome no se abrió con `--remote-debugging-port`. Y hay verbos que
  //  no necesitan el navegador (transcribir): esos se niegan sólo si el proceso
  //  no está, no por el puerto.
  if (message?.type === 'agent:status') {
    const status = await getAgentStatus();
    return { ok: true, ...status };
  }
  if (message?.type === 'agent:call') {
    const verb = message.payload?.verb;
    if (!AGENT_VERBS.has(verb)) return { ok: false, error: `Acción desconocida: ${String(verb)}` };
    const status = await getAgentStatus();
    if (status.running !== true) {
      return {
        ok: false,
        error:
          'El agente local no está corriendo. Abrilo con: node agent/server.mjs — o instalá el arranque automático con pwsh -File agent/instalar-agente.ps1 para que arranque solo al iniciar sesión.',
      };
    }
    if (AGENT_NEEDS_BROWSER.has(verb) === true && status.browser !== true) {
      return {
        ok: false,
        error: `El agente está corriendo pero Chrome no contesta en el puerto de depuración: el clic real y el teclado necesitan abrirlo con chrome.exe --remote-debugging-port=9222.`,
      };
    }
    const { id } = await targetTab();
    if (id === null) return { ok: false, error: 'No hay una pestaña donde trabajar.' };
    try {
      const result = await callAgent(verb, { targetId: id, ...agentArgs(verb, message.payload) });
      // Clic/tecla/envío reales también se verifican con captura (el worker
      // captura la pestaña objetivo, sin tocar el protocolo del agente). El
      // verbo capture devuelve la imagen como resultado: se reduce igual.
      let screenshotDataUrl = null;
      if (verb === 'click' || verb === 'type' || verb === 'submit' || verb === 'press') {
        screenshotDataUrl = await captureVerifyShot(id);
      } else if (verb === 'capture' && typeof result === 'string' && result.startsWith('data:image/')) {
        screenshotDataUrl = (await downscaleDataUrl(result)) ?? result;
      }
      return {
        ok: true,
        result,
        ...(typeof screenshotDataUrl === 'string' ? { screenshotDataUrl } : {}),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (message?.type === 'page:grant') {
    const pattern = message.payload?.pattern;
    if (typeof pattern !== 'string' || sitePermission(pattern.replace(/\/\*$/, '')) === null) {
      return { ok: false, granted: false, reason: 'sitio_invalido' };
    }
    // Sólo desde un clic del usuario: `chrome.permissions.request` lo exige.
    const granted = await safely(() => chrome.permissions.request({ origins: [pattern] }), false);
    return { ok: true, granted: granted === true };
  }
  if (message?.type === 'access:set') {
    // Cambiar esto NO cambia los permisos ya concedidos por Chrome: `<all_urls>`
    // sigue declarado en el manifest. Lo que cambia es si el worker los usa solo
    // o además exige el permiso por sitio. Por eso el aviso del panel tiene que
    // ser exacto y no prometer "se revoca el acceso".
    const enabled = message.payload?.enabled !== false;
    await safely(() => chrome.storage.local.set({ openherGlobalAccess: enabled }), null);
    return { ok: true, globalAccess: enabled };
  }
  if (message?.type === 'page:status') {
    const globalAccess = await isGlobalAccessEnabled();
    const { tab, id, reason, pattern } = await targetTab();
    const origin = originOf(tab?.url ?? '');
    const entry = origin === null ? undefined : (await getPersisted())[origin];
    // `persisted` es el opt-out invertido: por defecto se recuerda, así que el
    // checkbox sale prendido salvo que el usuario lo apagara.
    return {
      ok: true,
      granted: id !== null,
      reason,
      globalAccess,
      ...(pattern === undefined ? {} : { pattern }),
      title: tab?.title ?? '',
      url: tab?.url ?? '',
      persisted: origin === null ? false : entry?.enabled !== false,
      persistedOps: Array.isArray(entry?.ops) ? entry.ops.length : 0,
    };
  }
  if (message?.type === 'page:shot') {
    const target = await targetTab();
    if (target.id === null) {
      return {
        ok: false,
        error: PAGE_ERRORS[target.reason] ?? 'No hay una pestaña visible para capturar.',
        ...(target.pattern === undefined ? {} : { pattern: target.pattern }),
      };
    }
    // Con `target`, el recorte es de UN elemento: se pide su rect en la página y
    // se corta la captura con esa caja. Sin target, la página entera como antes.
    const elementId = typeof message.payload?.target === 'string' ? message.payload.target.trim() : '';
    if (elementId === '') {
      const screenshotDataUrl = await captureVerifyShot(target.id);
      if (screenshotDataUrl === null) {
        return { ok: false, error: 'No se pudo capturar: la pestaña no está visible o Chrome no habilitó la captura.' };
      }
      return { ok: true, result: { screenshotDataUrl } };
    }
    if (!/^p\d{1,6}$/.test(elementId)) return { ok: false, error: 'El objetivo debe ser un id del mapa (p1, p2…).' };
    const png = await captureTabPng(target.id);
    if (png === null) {
      return { ok: false, error: 'No se pudo capturar: la pestaña no está visible o Chrome no habilitó la captura.' };
    }
    const [located] = await safely(
      () => chrome.scripting.executeScript({ target: { tabId: target.id, allFrames: true }, func: PAGE_RECT_FN, args: [{ target: elementId }] }),
      [],
    );
    const box = located?.result;
    if (box?.ok !== true || typeof box.rect !== 'object' || box.rect === null) {
      const reason =
        box?.reason === 'no_existe'
          ? `El elemento ${elementId} ya no está en la página. Volvé a inspeccionar para tener ids frescos.`
          : box?.reason === 'sin_parte_visible'
            ? `El elemento ${elementId} no tiene parte visible (está oculto o es de tamaño cero).`
            : 'No se pudo localizar el elemento para capturar.';
      return { ok: false, error: reason };
    }
    // El elemento puede estar más grande que la pantalla: se recorta lo visible y
    // se avisa, para que el modelo no describa como "completo" algo que no lo está.
    const cropped = await cropShot(png, { ...box.rect, viewport: box.viewport });
    if (cropped === null) return { ok: false, error: 'No se pudo recortar la captura del elemento.' };
    return { ok: true, result: { screenshotDataUrl: cropped, clipped: box.clipped === true } };
  }
  if (message?.type === 'page:pin') {
    // Ancla explícita: el panel la manda al abrirse y cuando el usuario toca
    // "Releer" (el gesto de "quiero trabajar acá"). Sin esto el anclaje sería
    // la pestaña activa en el primer uso, que ya puede no ser la que se abrió.
    const [active] = await safely(() => chrome.tabs.query({ active: true, currentWindow: true }), []);
    if (typeof active?.id !== 'number') return { ok: false, reason: 'sin_pestaña' };
    await pinTab(active.id);
    const context = await collectContext({ withImage: false });
    return { ok: context !== null, pinned: active.id, context };
  }
  if (message?.type === 'page:unpin') {
    await unpinTab();
    return { ok: true };
  }
  if (message?.type === 'page:badge:revert') {
    // El botón de la página no deshace por su cuenta: corre el mismo `revert`
    // que usaría el chat, para que los dos caminos no puedan divergir.
    const target = await targetTab();
    if (target.id === null) return { ok: false, error: 'Esta pestaña no se puede tocar.' };
    const outcome = await runScopedOnTarget(PAGE_APPLY_FN, 'ops', [{ op: 'revert' }], () => null, { tabId: target.id });
    if (outcome.ok !== true) return { ok: false, error: PAGE_ERRORS[outcome.reason] ?? 'No se pudo volver atrás.' };
    // Se limpia lo persistido de este origen: la página volvió a su estado
    // original, así que reaplicar después la volvería a modificar.
    await forgetApplied(target.tab ?? null);
    void refreshBadge(outcome.tabId);
    const reverted = typeof outcome.value?.applied === 'number' ? outcome.value.applied : 0;
    return { ok: true, reverted, canRevert: outcome.value?.canRevert === true };
  }
  if (message?.type === 'page:persist') {
    const enable = message.payload?.enable === true;
    const { tab } = await targetTab();
    const origin = originOf(tab?.url ?? '');
    if (origin === null) return { ok: false, error: 'Abrí primero la página donde querés que los cambios se recuerden.' };
    const all = await getPersisted();
    // Persiste por defecto: apagar NO borra lo hecho, sólo deja de reaplicar.
    // Así volver a prenderlo recupera el estado en vez de empezar de cero.
    const ops = lastAppliedByOrigin.get(origin) ?? (Array.isArray(all[origin]?.ops) ? all[origin].ops : []);
    const room = evictIfFull(all, origin);
    room[origin] = { enabled: enable, ops: ops.slice(-MAX_BATCH), updatedAt: Date.now() };
    await setPersisted(room);
    if (enable === true) lastAppliedByOrigin.set(origin, room[origin].ops);
    else lastAppliedByOrigin.delete(origin);
    return { ok: true, persisted: enable, ops: room[origin].ops.length };
  }
  if (message?.type === 'bridge:status') {
    return { ok: true, ...(await bridgeState()) };
  }
  if (message?.type === 'bridge:set') {
    // El puente es opcional: si está apagado, la extensión sigue funcionando
    // como siempre y sólo se pierde el control desde el servidor MCP.
    if (typeof message.payload?.url === 'string') await setBridgeUrl(message.payload.url);
    if (typeof message.payload?.enabled === 'boolean') await setBridgeEnabled(message.payload.enabled);
    await syncBridgeAlarm();
    void ensureBridge(handleMessage);
    return { ok: true, ...(await bridgeState()) };
  }
  return { ok: false, reason: 'mensaje_desconocido' };
}

/**
 * Motivos de la API de pestañas o del chat → frases sin jerga, con el motivo
 * real y qué hacer.
 *
 * `no_se_puede_leyer` y `sin_permiso` describían el mismo síntoma con dos
 * palabras distintas, y el primero MENTÍA: también salía con el permiso ya
 * concedido, cuando lo que fallaba era la inyección (página protegida,
 * extensión recién recargada, frame bloqueado). El modelo leía "tocá Permitir
 * en este sitio", lo hacía, y volvía a fallar: el loop de reintentos nacía del
 * mensaje, no del fallo.
 */
const PAGE_ERRORS = {
  sin_pestaña: 'No hay ninguna pestaña activa: abrí la página que querés trabajar.',
  es_la_extension: 'Esa es una página de la extensión: cambia a la web que querés modificar.',
  pagina_protegida: 'Esa página no se puede modificar desde la extensión (Chrome no lo permite: chrome://, la Web Store, PDFs).',
  sin_url: 'Esa pestaña no tiene dirección.',
  no_se_puede_leyer:
    'No pude inyectar código en esa pestaña. Causas posibles: falta el permiso del sitio (tocá "Permitir en este sitio" en el panel), la página está protegida por Chrome, o la extensión se acaba de recargar (recargala). No repitas la llamada sin cambiar una de esas tres cosas.',
  sin_respuesta: 'La página no devolvió nada útil: recargala y probá de nuevo.',
  sin_permiso: 'Falta permiso para esa página: tocá "Permitir en este sitio" en el panel.',
  sitio_invalido: 'Ese sitio no admite permiso.',
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message).then(sendResponse, (error) => {
    flashBadge(BADGE_ERROR, '#e11d48');
    sendResponse({ ok: false, delivered: false, reason: 'error', error: error instanceof Error ? error.message : String(error) });
  });
  return true;
});

/**
 * PUENTE HACIA EL SERVIDOR MCP.
 *
 * Corre al final del archivo a propósito. El service worker se re-evalúa cada
 * vez que Chrome lo despierta, así que esto se ejecuta de nuevo en cada
 * despertar y reconecta solo. Y está después de `handleMessage` porque el
 * puente no tiene lógica propia: despacha al mismo lugar que el panel.
 *
 * El ciclo de vida de MV3 obliga a dos piezas, y ninguna alcanza sola:
 *
 *  - El LATIDO del servidor (cada 15 s) mantiene vivo al worker mientras hay
 *    conexión: desde Chrome 116, el tráfico por WebSocket reinicia el
 *    temporizador de 30 s. Un socket abierto y callado NO alcanza.
 *  - La ALARMA (cada 30 s) es el respaldo: si Chrome mató al worker con el
 *    socket abierto, no queda nada escuchando. La alarma lo despierta y
 *    `ensureBridge` reconecta. Con el puente apagado no se crea, para no
 *    despertar al worker sin motivo.
 */
const BRIDGE_ALARM = 'openher-bridge';
const BRIDGE_ALARM_MINUTES = 0.5;

/** Crea o borra la alarma según el puente esté prendido o apagado. */
async function syncBridgeAlarm() {
  const stored = await safely(() => chrome.storage.local.get({ bridgeEnabled: true }), { bridgeEnabled: true });
  const enabled = stored?.bridgeEnabled !== false;
  if (enabled === false) {
    await safely(() => chrome.alarms.clear(BRIDGE_ALARM), null);
    return;
  }
  // `create` con un nombre que ya existe REINICIA el contador. Si se llamara en
  // cada despertar del worker, la alarma no dispararía nunca: por eso se
  // consulta antes si ya está.
  const existing = await safely(() => chrome.alarms.get(BRIDGE_ALARM), null);
  if (existing === null || existing === undefined) {
    await safely(() => chrome.alarms.create(BRIDGE_ALARM, { periodInMinutes: BRIDGE_ALARM_MINUTES }), null);
  }
}

void ensureBridge(handleMessage);
void syncBridgeAlarm();

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== BRIDGE_ALARM) return;
  void ensureBridge(handleMessage);
  void syncBridgeAlarm();
});