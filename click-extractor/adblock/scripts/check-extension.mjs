import { readFile, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifestPath = resolve(root, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));

const required = [
  'manifest.json',
  'background.js',
  'adblock.js',
  'filters.js',
  'content.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'options.html',
  'options.css',
  'options.js',
  'assets/click-extract-logo.svg',
  'assets/click-extract-logo-16.png',
  'assets/click-extract-logo-32.png',
  'assets/click-extract-logo-48.png',
  'assets/click-extract-logo-128.png',
];
for (const file of required) {
  await access(resolve(root, file));
}

const scriptFiles = ['background.js', 'adblock.js', 'filters.js', 'content.js', 'popup.js', 'options.js'];
for (const file of scriptFiles) {
  const result = spawnSync(process.execPath, ['--check', resolve(root, file)], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || `No se pudo validar ${file}\n`);
    process.exit(result.status || 1);
  }
}

if (manifest.manifest_version !== 3) throw new Error('La extensión debe usar Manifest V3');
if (!manifest.action?.default_popup) throw new Error('Falta popup de la action');
if (!manifest.background?.service_worker) throw new Error('Falta service worker');
if (manifest.options_ui?.page !== 'options.html') throw new Error('Falta la página de configuración');
if (!manifest.permissions?.includes('alarms')) throw new Error('Falta el permiso alarms');
// Allowlist exacta de permisos: agregar tabs/cookies/webRequest/management passaria el check.
const ALLOWED_PERMISSIONS = ['activeTab', 'scripting', 'clipboardWrite', 'declarativeNetRequest', 'storage', 'alarms'];
const unexpectedPermissions = (manifest.permissions || []).filter((permission) => !ALLOWED_PERMISSIONS.includes(permission));
if (unexpectedPermissions.length) {
  throw new Error(`Permisos no previstos en el manifest: ${unexpectedPermissions.join(', ')}`);
}
for (const forbidden of ['webRequest', 'webRequestBlocking', 'cookies', 'management', 'debugger', 'history', 'downloads', 'nativeMessaging', 'unlimitedStorage']) {
  if (manifest.permissions?.includes(forbidden) || manifest.optional_permissions?.includes(forbidden)) {
    throw new Error(`Permiso prohibido: ${forbidden}`);
  }
}
// El orden importa: content.js usa ClickExtractFilters desde su IIFE.
const contentScriptFiles = manifest.content_scripts?.[0]?.js || [];
if (contentScriptFiles[0] !== 'filters.js' || contentScriptFiles[1] !== 'content.js') {
  throw new Error(`Los content scripts deben inyectarse como ["filters.js","content.js"] (actual: ${contentScriptFiles.join(', ')})`);
}
if (manifest.content_scripts?.[0]?.all_frames) {
  throw new Error('No debe inyectarse en subframes: el panel opera sobre el frame principal');
}
if (manifest.content_scripts?.[0]?.matches?.some((pattern) => pattern === '<all_urls>' || pattern.startsWith('file:'))) {
  throw new Error('Los matches de content scripts están demasiado abiertos');
}
for (const entry of manifest.web_accessible_resources || []) {
  for (const resource of entry.resources || []) {
    if (!resource.startsWith('assets/')) {
      throw new Error(`web_accessible_resources solo puede exponer assets/, no ${resource}`);
    }
  }
}
// Superficie alcanzable desde cualquier pagina: tiene que ser la minima y no puede ser una
// ruta adivinable. Tres cosas importan y ninguna se deduce sola:
//  - sin comodines: `assets/*` publica TODO el directorio ante cualquier http/https;
//  - cada recurso declarado tiene que estar en uso (una entrada vieja sigue siendo superficie);
//  - cada asset que el content script abre con getURL tiene que estar declarado (si no, el
//    panel se queda sin logo en silencio y el checker no lo nota);
//  - use_dynamic_url: sin el, la URL es estable y sirve de oraculo de fingerprinting
//    (basta con pedirla y ver si responde para saber que la extension esta instalada).
const warEntries = manifest.web_accessible_resources || [];
const declaredResources = new Set();
for (const entry of warEntries) {
  if (entry.resources.some((resource) => resource.includes('*'))) {
    throw new Error(`web_accessible_resources no puede usar comodines: ${entry.resources.join(', ')}`);
  }
  for (const resource of entry.resources || []) declaredResources.add(resource);
  if (entry.use_dynamic_url !== true) {
    throw new Error('web_accessible_resources debe llevar use_dynamic_url: true (si no, la URL es un oraculo de fingerprinting)');
  }
}
const warContentSource = await readFile(resolve(root, 'content.js'), 'utf8');
const usedByContentScript = new Set(
  [...warContentSource.matchAll(/chrome\.runtime\.getURL\(\s*'([^']+)'\s*\)/g)].map((entry) => entry[1]),
);
for (const resource of declaredResources) {
  if (!usedByContentScript.has(resource)) {
    throw new Error(`web_accessible_resources declara ${resource} pero content.js no lo usa: superficie sin motivo`);
  }
}
for (const resource of usedByContentScript) {
  if (resource.startsWith('assets/') && !declaredResources.has(resource)) {
    throw new Error(`content.js abre ${resource} con getURL pero no está declarado en web_accessible_resources: el panel se quedaria sin logo`);
  }
}
if (!manifest.minimum_chrome_version) throw new Error('Falta la versión mínima de Chrome');
// El piso no es decorativo: el motor usa excludedInitiatorDomains (Chrome 101+) y el layout
// de las generaciones de reglas. Bajarlo rompería en runtime sin que nada lo note (el probe
// de compatibilidad solo cubre excludedTopDomains, que es 145+).
const minimumChrome = Number.parseInt(String(manifest.minimum_chrome_version), 10);
if (!Number.isFinite(minimumChrome) || minimumChrome < 120) {
  throw new Error(`minimum_chrome_version debe ser 120 o posterior (actual: ${manifest.minimum_chrome_version})`);
}
const backgroundSource = await readFile(resolve(root, 'background.js'), 'utf8');
if (!backgroundSource.includes('runtime.onStartup') || !backgroundSource.includes('runtime.onInstalled')) {
  throw new Error('Faltan listeners de lifecycle del service worker');
}
const adblockSource = await readFile(resolve(root, 'adblock.js'), 'utf8');
const filtersSource = await readFile(resolve(root, 'filters.js'), 'utf8');
if (!adblockSource.includes('verifyRuleInstallation') || !adblockSource.includes('DYNAMIC_RULE_SLOT_STARTS')) {
  throw new Error('Falta el commit DNR por generación');
}
if (adblockSource.includes('adblockSyncPromise') || adblockSource.includes('message.url') || backgroundSource.includes('message.url')) {
  throw new Error('El bloqueo no debe depender de URLs de mensajes ni de un lock envenenable');
}
// Churn: la sonda excludedTopDomains debe persistirse (nunca sondear en cada lectura).
if (!adblockSource.includes('DNR_PROBE_KEY') || !adblockSource.includes('readDnrProbe')) {
  throw new Error('La sonda DNR no se persiste: cada worker reescribiría las reglas');
}
// Aislamiento núcleo/usuario: el commit debe distinguir ambos subconjuntos.
if (!adblockSource.includes('builtinsChanged') || !adblockSource.includes('dynamicChanged')) {
  throw new Error('Falta el aislamiento entre reglas base y de usuario en el commit');
}
// rulesCount debe salir de getDynamicRules, no del conteo deseado.
if (!adblockSource.includes('resolveInstalledRuleCount') || !adblockSource.includes('desiredRuleCount')) {
  throw new Error('rulesCount no se calcula desde getDynamicRules');
}
// La pausa por sitio nunca debe borrar una entrada padre.
if (!adblockSource.includes('coveringAllowlistEntry')) {
  throw new Error('Falta la semántica de cobertura por dominio padre en la allowlist');
}
// SSRF pinneado: el service worker no puede hablar con cualquier origen.
if (manifest.host_permissions?.includes('<all_urls>')) {
  throw new Error('host_permissions no debe incluir <all_urls>: el updater solo necesita los hosts pinneados');
}
for (const pinned of ['https://easylist.to/*', 'https://secure.fanboy.co.nz/*']) {
  if (!manifest.host_permissions?.includes(pinned)) {
    throw new Error(`Falta el host pinneado ${pinned} en host_permissions`);
  }
}
if (!manifest.optional_host_permissions?.includes('https://*/*')) {
  throw new Error('Faltan host_permissions opcionales para las fuentes personalizadas');
}
if (!adblockSource.includes('PINNED_UPDATE_HOSTS') || !adblockSource.includes('assertPinnedSourceUrl')) {
  throw new Error('El updater no está pinneado a hosts de lista');
}
if (!adblockSource.includes('optional_host_permissions') && !adblockSource.includes('hasHostPermission')) {
  throw new Error('Las fuentes personalizadas no verifican el permiso de host');
}
if (!adblockSource.includes('automatic = !requestedIds')) {
  throw new Error('La descarga automática debe limitarse a las fuentes integradas');
}
// Transacción DNR durable: la intención de commit se persiste y se reconcilia al arrancar.
if (!adblockSource.includes('DNR_JOURNAL_KEY') || !adblockSource.includes('reconcileDnrJournal')) {
  throw new Error('Falta el journal durable de la transacción DNR');
}
if (!backgroundSource.includes('recordStartupFailure') || backgroundSource.includes('initialize?.()).catch(() => {})')) {
  throw new Error('El service worker no persiste los fallos de arranque');
}
if (!adblockSource.includes('clearStartupFailure') || !adblockSource.includes('MAX_STARTUP_RETRIES')) {
  throw new Error('Falta el estado durable de reintentos de arranque');
}
// Radio de impacto: una pausa nunca puede ser un TLD o un sufijo público.
if (!adblockSource.includes('allowlistEntryIsScoped') || !adblockSource.includes('OVERBROAD_ALLOWLIST_DOMAINS')) {
  throw new Error('La allowlist acepta entradas de dominio demasiado amplias');
}
// Una alarma puede ser lo único que despierte al service worker: los listeners se
// registran en top-level o el evento se pierde y la revisión automática nunca ocurre.
const listenerAttach = backgroundSource.indexOf('installListeners');
// Tras el corte este service worker ya no tiene chrome.commands (el atajo Alt+Shift+E quedo en
// Click Extract), asi que la prueba es que installListeners aparezca antes de CUALQUIER
// registro de listener de chrome, no antes de uno concreto.
const primerChrome = backgroundSource.search(/chrome\.(runtime|alarms|tabs|declarativeNetRequest)\./);
if (listenerAttach < 0 || (primerChrome >= 0 && listenerAttach > primerChrome)) {
  throw new Error('installListeners() (AdblockExtract) debe ejecutarse en top-level de background.js');
}
if (!/Adblock\?\.installListeners\?\.\(\)/.test(backgroundSource)) {
  throw new Error('Falta el registro explícito de listeners del bloqueador');
}
if (!/onAlarm[\s\S]{0,400}?await initialize\(\)/.test(adblockSource)) {
  throw new Error('La alarma debe converger con initialize() antes de descargar listas');
}
if (!/!settings\.enabled \|\| !settings\.autoUpdate/.test(adblockSource)) {
  throw new Error('La alarma debe respetar la preferencia autoUpdate');
}
// Allow rules remotas: prohibidas por estructura (parser, cache y compileRules).
if (!/const allowRules = \[\];/.test(adblockSource) || /append\([^)]*,\s*'allow'\)/.test(adblockSource)) {
  throw new Error('compileRules no debe poder emitir action allow desde una lista remota');
}
// Un pedido de actualización concurrente no puede descartarse en silencio.
if (!adblockSource.includes('queuedUpdateOptions')) {
  throw new Error('updateFilters debe encolar el pedido concurrente en vez de descartarlo');
}
// Un patrón `||*` o un filtro global haría fallar updateDynamicRules (Chrome los rechaza
// por esquema) y dejaría el bloqueo en la generación anterior.
// Colapso de cobertura: las otras defensas de procedencia miran formato, version, fecha y
// checksum. Ninguna ve que una lista VALIDA traiga 40 reglas donde antes habia 13.000, que
// es lo que hace un origen comprometido. Sin esta guarda, esa lista reemplaza la buena.
if (!/COVERAGE_COLLAPSE_MIN_RULES/.test(adblockSource) || !/entryRuleCount\(parsed\)/.test(adblockSource)) {
  throw new Error('provenanceError debe rechazar una lista que pierde la cobertura de golpe (COLLAPSE): si no, un origen comprometido reemplaza la lista buena');
}
if (!filtersSource.includes("value.startsWith('||*')") || !adblockSource.includes("value.startsWith('||*')")) {
  throw new Error('El parser y el compilador deben rechazar los patrones ||*');
}
// El rechazo de "solo comodines" (**, |*/, |*|*, ^*…) va mas allá del esquema de Chrome:
// son patrones que matchearían cualquier URL.
if (!filtersSource.includes('isGlobalUrlFilter') || !adblockSource.includes('[*\\s/]')) {
  throw new Error('Falta el rechazo de filtros solo-comodín en ambos gates');
}
// Política de fuentes: solo el puerto HTTPS estándar.
if (!filtersSource.includes('if (parsed.port) return false;')) {
  throw new Error('validateSourceUrl debe rechazar puertos distintos de 443');
}
// invokeChrome no puede quedar colgado con APIs void (alarms.create, clear, ...).
if (!adblockSource.includes('VOID_CHROME_METHODS') || !adblockSource.includes('CHROME_API_TIMEOUT_MS')) {
  throw new Error('invokeChrome debe resolver APIs void y tener timeout de seguridad');
}
// Seed inicial: vive DENTRO de initialize() y no lo espera (void). Meter otro updateFilters
// en onInstalled/onStartup duplicaria la descarga en cada arranque.
if (!/if \(shouldSeed && settings\.autoUpdate\) void updateFilters\(\)/.test(adblockSource)) {
  throw new Error('El seed inicial debe seguir en initialize() y ser no bloqueante');
}
for (const lifecycle of ['onStartup', 'onInstalled']) {
  const block = backgroundSource.split(`runtime.${lifecycle}`)[1]?.split('});')[0] || '';
  if (/updateFilters/.test(block)) {
    throw new Error(`${lifecycle} no debe llamar updateFilters: el seed ya corre dentro de initialize()`);
  }
}
if (!/void initializeAdblock\(\);\s*$/m.test(backgroundSource.trimEnd())) {
  throw new Error('background.js debe inicializar el bloqueador en top-level');
}
// Eventos sintéticos: ocultar/capturar solo con eventos reales del navegador.
const contentSource = await readFile(resolve(root, 'content.js'), 'utf8');
// Los cosméticos remotos llegan por la cache compacta, no por la cache de red completa.
if (!contentSource.includes('adblockExtractCosmetics') || contentSource.includes('adblockExtractFilters')) {
  throw new Error('content.js debe leer solo la cache compacta de cosméticos');
}
// El content script corre en CADA pestaña y una actualizacion propia escribe varias claves:
// sin agrupar, cada pestaña reconstruye el CSS (y reescribe un <style>, que obliga al
// navegador a repintar la pagina) cuatro o cinco veces por la misma informacion. El worker
// ya lo resuelve con debounce + huella; el content script tiene que hacerlo igual.
// Ojo: buscar un TOKEN no sirve (la declaracion y el uso lo contienen igual, y el check
// pasa con la defensa rota). Por eso cada invariante mira la ESTRUCTURA: quien llama al
// listener, si el debounce se agenda de verdad, y si la huella corta el flujo.
const storageListener = contentSource.match(/chrome\.storage\.onChanged\.addListener\([\s\S]{0,600}?\n\s*\}\);/);
if (!storageListener) {
  throw new Error('content.js debe escuchar los cambios de storage para reordenar los cosmeticos');
}
if (!/scheduleAdblockCosmeticSync\(/.test(storageListener[0])) {
  throw new Error('el listener de storage de content.js debe pasar por el debounce, no llamar a syncAdblockCosmetics() directo');
}
if (/void syncAdblockCosmetics\(\)/.test(storageListener[0])) {
  throw new Error('el listener de storage de content.js sigue reconstruyendo sin agrupar');
}
if (!/setTimeout\([\s\S]{0,260}?ADBLOCK_COSMETIC_DEBOUNCE_MS/.test(contentSource)) {
  throw new Error('content.js debe agendar la reconstruccion con un debounce (setTimeout con ADBLOCK_COSMETIC_DEBOUNCE_MS)');
}
if (!/fingerprint === adblockCosmeticsFingerprint[\s\S]{0,320}?return;/.test(contentSource)) {
  throw new Error('content.js debe cortar el flujo cuando la huella no cambio (si no, reconstruye CSS en cada escritura)');
}
if (!contentSource.includes('existing.textContent !== css')) {
  throw new Error('content.js no debe reescribir un <style> con el mismo texto (obliga al navegador a repintar la pagina)');
}
// La huella del content script compara la revision de cada fuente: si la cache compacta no
// la lleva, solo puede comparar conteos, y una lista que cambia selectores sin cambiar la

// --- Ciclo de vida del motor ---------------------------------------------------
// importScripts es la puerta de entrada del service worker: si un archivo falta o se
// renombra, el throw ocurre en la linea 1 y el worker muere ANTES de registrar listener
// alguno. El engine queda mudo y no hay error visible en ningun lado.
const imported = backgroundSource.match(/importScripts\(([^)]*)\)/);
if (!imported) {
  throw new Error('background.js debe importar el motor con importScripts');
}
const importedFiles = [...imported[1].matchAll(/'([^']+)'/g)].map((entry) => entry[1]);
for (const engine of ['filters.js', 'adblock.js']) {
  if (!importedFiles.includes(engine)) {
    throw new Error(`background.js debe importar ${engine} en importScripts`);
  }
  await access(resolve(root, engine));
}
// El engine tiene que exponerse en el global que background.js lee, y el import de
// filters.js tiene que ocurrir ANTES que el de adblock.js (que lo consume).
if (importedFiles.indexOf('filters.js') > importedFiles.indexOf('adblock.js')) {
  throw new Error('filters.js debe importarse antes que adblock.js: el parser se carga al evaluar');
}
if (!/globalThis\.AdblockExtract/.test(backgroundSource)) {
  throw new Error('background.js debe leer el motor del global que expone adblock.js');
}

// --- Paridad de rutas de mensajes ----------------------------------------------
// adblock.js maneja N tipos; background.js solo reenvía los que están en
// ADBLOCK_MESSAGE_TYPES. Si se agrega un case y no se agrega al Set, el mensaje cae en
// default y la función falla en silencio, sin error ni aviso.
const handledRoutes = new Set(
  [...adblockSource.matchAll(/case '(ADBLOCK_[A-Z_]+)'/g)].map((entry) => entry[1]),
);
const forwarded = new Set(
  [...backgroundSource.matchAll(/'(ADBLOCK_[A-Z_]+)'/g)].map((entry) => entry[1]),
);
for (const route of handledRoutes) {
  if (!forwarded.has(route)) {
    throw new Error(`background.js no reenvía ${route}: adblock.js lo maneja pero caería en default`);
  }
}
for (const route of forwarded) {
  if (!handledRoutes.has(route)) {
    throw new Error(`background.js reenvía ${route} pero adblock.js no lo maneja`);
  }
}

// --- Autorización por remitente ---------------------------------------------------
// El worker distingue los mensajes que una pagina puede pedir (los de solo lectura) de los
// que solo aceptar de las paginas de la extension. Si las dos listas se desincronizan, o
// el filtro deja de aplicarse, la defense se vuelve decorativa sin que nada lo note.
const readOnlyMatch = backgroundSource.match(/READ_ONLY_ADBLOCK_TYPES\s*=\s*new Set\(\[([^\]]*)\]/);
if (!readOnlyMatch) {
  throw new Error('background.js debe declarar READ_ONLY_ADBLOCK_TYPES (los tipos que puede pedir un content script)');
}
const readOnlyTypes = [...readOnlyMatch[1].matchAll(/'(ADBLOCK_[A-Z_]+)'/g)].map((entry) => entry[1]);
if (!readOnlyTypes.length) {
  throw new Error('READ_ONLY_ADBLOCK_TYPES quedo vacio: el filtro de remitente rechazaria todo, o no protegeria nada');
}
for (const type of readOnlyTypes) {
  if (!forwarded.has(type)) {
    throw new Error(`READ_ONLY_ADBLOCK_TYPES incluye ${type}, que el dispatcher no reenvia: seria codigo muerto`);
  }
  if (!handledRoutes.has(type)) {
    throw new Error(`READ_ONLY_ADBLOCK_TYPES incluye ${type}, que adblock.js no maneja`);
  }
}
if (readOnlyTypes.length === forwarded.size) {
  throw new Error('READ_ONLY_ADBLOCK_TYPES cubre todos los tipos: el filtro de remitente no protege nada');
}
for (const call of ['assertAdblockSenderAllowed(message, sender)', 'function assertAdblockSenderAllowed', 'senderIsExtensionPage(sender)']) {
  if (!backgroundSource.includes(call)) {
    throw new Error(`background.js debe aplicar el filtro de remitente (falta ${call})`);
  }
}
// Y la UI solo puede pedir tipos que existen: un typo en un `type:` no debe fallar en silencio.
for (const page of ['popup.js', 'options.js']) {
  const source = await readFile(resolve(root, page), 'utf8');
  for (const entry of source.matchAll(/type: '(ADBLOCK_[A-Z_]+)'/g)) {
    if (!handledRoutes.has(entry[1])) {
      throw new Error(`${page} envía ${entry[1]}, que adblock.js no maneja`);
    }
  }
}

// --- Archivos declarados existen -----------------------------------------------
// Un typo en los arrays del manifest no falla hasta runtime, en el navegador.
for (const script of manifest.content_scripts || []) {
  for (const file of script.js || []) await access(resolve(root, file));
  for (const file of script.css || []) await access(resolve(root, file));
}
await access(resolve(root, manifest.background.service_worker));
if (manifest.options_ui?.page) await access(resolve(root, manifest.options_ui.page));
for (const icon of manifest.icons ? Object.values(manifest.icons) : []) {
  await access(resolve(root, icon));
}
// El popup abre la configuracion con openOptionsPage() (Promise desde Chrome 99; el
// manifest exige 120). Aun asi se pide fallback explicito: sin el, un `await undefined`
// cerraria el popup sin abrir nada y sin mensaje, que es el peor resultado posible para el
// usuario. Y el popup solo puede cerrarse si la apertura se intento de verdad.
const popupSource = await readFile(resolve(root, 'popup.js'), 'utf8');
if (!/typeof chrome\.runtime\.openOptionsPage === 'function'/.test(popupSource)) {
  throw new Error('popup.js debe comprobar openOptionsPage antes de llamar y tener fallback');
}
if (!/chrome\.tabs\.create\(\{\s*url:\s*chrome\.runtime\.getURL\('options\.html'\)\s*\}\)/.test(popupSource)) {
  throw new Error('popup.js debe tener un fallback con tabs.create para abrir la configuracion');
}
console.log(`OK: ${required.length} archivos y ${scriptFiles.length} scripts JavaScript validados`);
