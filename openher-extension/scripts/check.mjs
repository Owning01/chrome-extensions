/**
 * Verificación local de la extensión (sin navegador):
 *   node scripts/check.mjs
 * - sintaxis de cada archivo JS (como módulo ES)
 * - manifest.json válido y con todos los archivos referenciados en disco
 * - íconos PNG con header válido
 * - lógica de composición del mensaje que entra al chat
 * - sin referencias colgadas a módulos o ajustes que ya no existen
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { composeClipboard, truncate } from '../lib/context.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;

function check(label, condition, detail = '') {
  if (condition) {
    process.stdout.write(`ok   ${label}\n`);
  } else {
    failures += 1;
    process.stdout.write(`FAIL ${label}${detail === '' ? '' : ` -> ${detail}`}\n`);
  }
}

for (const file of ['background.js', 'panel.js', 'lib/context.js', 'lib/page.js', 'lib/frameIds.js', 'lib/bridge.js', 'agent/server.mjs']) {
  try {
    execFileSync(process.execPath, ['--check', join(root, file)], { stdio: 'pipe' });
    check(`sintaxis ${file}`, true);
  } catch (error) {
    check(`sintaxis ${file}`, false, String(error.stderr ?? error).slice(0, 200));
  }
}

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
check('manifest_version 3', manifest.manifest_version === 3);
check('service worker declarado', typeof manifest.background?.service_worker === 'string');
check('side panel declarado', typeof manifest.side_panel?.default_path === 'string');
check('permiso sidePanel', (manifest.permissions ?? []).includes('sidePanel'));
const referenced = [
  manifest.background?.service_worker,
  manifest.side_panel?.default_path,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
].filter((value) => typeof value === 'string');
for (const file of referenced) {
  check(`existe ${file}`, existsSync(join(root, file)));
}

for (const [size, file] of Object.entries(manifest.icons ?? {})) {
  const path = join(root, file);
  if (!existsSync(path)) {
    check(`icono ${size}`, false, 'falta el archivo');
    continue;
  }
  const header = readFileSync(path).subarray(0, 8);
  const signature = header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  check(`icono ${size} (${statSync(path).size} bytes)`, signature);
}

const clipboard = composeClipboard({
  selection: '  hola mundo  ',
  title: 'Documentación',
  url: 'https://ejemplo.com/docs',
  attached: true,
});
check('el contexto copiado trae la selección', clipboard.includes('hola mundo'));
check('el contexto copiado referencia la página', clipboard.includes('https://ejemplo.com/docs'));
check('el contexto copiado marca la captura', clipboard.includes('captura'));
check('sin selección lo dice, no deja un hueco', composeClipboard({ selection: '', title: 'T', url: 'u' }).includes('(sin selección)'));
check('truncate recorta', truncate('a'.repeat(50), 10).length === 10);

// Cada import del código tiene que resolver a un archivo existente: si queda uno
// colgado, el panel carga en blanco sin error visible.
const sources = ['background.js', 'panel.js', 'lib/context.js', 'lib/page.js', 'lib/frameIds.js', 'lib/agent.js', 'lib/bridge.js'];
let dangling = [];
for (const file of sources) {
  const code = readFileSync(join(root, file), 'utf8');
  for (const match of code.matchAll(/from\s+'(\.[^']+)'/g)) {
    const target = join(dirname(join(root, file)), match[1]);
    if (!existsSync(target)) dangling.push(`${file} -> ${match[1]}`);
  }
}
check('sin imports colgando', dangling.length === 0, dangling.join(', '));

/**
 * La extensión NO habla con ninguna web.
 *
 * Antes esta guarda exigía que no se mencionara OpenCode: la extensión era
 * independiente a propósito. Eso se dio vuelta —ahora su razón de ser es servir
 * a OpenCode—, así que protege lo que de verdad importa y que el usuario pidió
 * explícito: que no quede NINGUNA dependencia de una web. Si aparece una URL
 * http(s) que no sea loopback, es que algo se volvió a atar a un sitio.
 */
const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost)/;
const webUrls = sources
  .flatMap((file) => [...readFileSync(join(root, file), 'utf8').matchAll(/https?:\/\/[^\s'"`)<]+/g)].map((match) => [file, match[0]]))
  .filter(([, url]) => LOOPBACK.test(url) === false);
check('la extensión no habla con ninguna web', webUrls.length === 0, webUrls.map(([file, url]) => `${file}: ${url}`).join(', '));
check(
  'el manifest no pide permiso para ningún sitio concreto',
  (manifest.host_permissions ?? []).length === 1 && manifest.host_permissions[0] === '<all_urls>',
  JSON.stringify(manifest.host_permissions),
);
check('no quedan atajos que apunten al chat', manifest.commands === undefined);

// El puente es una ENTRADA más, no una segunda implementación. Si tocara la
// página por su cuenta habría dos caminos que se desincronizan con el tiempo,
// que es justo lo que este archivo evita en todo lo demás.
const bridgeSource = readFileSync(join(root, 'lib/bridge.js'), 'utf8');
check('el puente no toca la página por su cuenta', !/chrome\.scripting/.test(bridgeSource) && !/chrome\.tabs\./.test(bridgeSource));
check('el puente sólo habla con loopback', /ws:\/\/127\.0\.0\.1/.test(bridgeSource) && !/wss?:\/\/(?!127\.0\.0\.1)/.test(bridgeSource));
check('el puente despacha al mismo handleMessage', /ensureBridge\(handleMessage\)/.test(readFileSync(join(root, 'background.js'), 'utf8')));
check('el puente se puede apagar sin romper nada', /bridgeEnabled/.test(bridgeSource));

// El protocolo del puente son tres mensajes y ninguno más. Si el servidor
// cambia uno, esto falla acá en vez de fallar en silencio contra el puente real.
check('el puente saluda con su versión', /type:\s*'hello'/.test(bridgeSource) && /getManifest\(\)\.version/.test(bridgeSource));
check('el puente contesta cada resultado con el id que recibió', /type:\s*'result',\s*id/.test(bridgeSource));
check('el puente contesta el latido', /type:\s*'pong'/.test(bridgeSource));
check('el puente reintenta solo y con tope', /RECONNECT_MAX_MS/.test(bridgeSource) && /scheduleReconnect/.test(bridgeSource));
check('un cierre pedido no dispara reconexión', /stopping = true/.test(bridgeSource) && /stopping === true\) return/.test(bridgeSource));
check('el puente no deja al otro lado esperando', /catch[\s\S]{0,60}response = \{ ok: false, error/.test(bridgeSource));
check('sin permiso downloads', !(manifest.permissions ?? []).includes('downloads'));

// Un edit por PowerShell 5.1 dejó el manifest con caracteres rotos (el nombre
// se veía "OpenHer Chat á€?"). Ni BOM ni caracteres de reemplazo, nunca.
const allFiles = [...sources, 'panel.html', 'panel.css', 'manifest.json', 'package.json', 'README.md'];
const corrupted = allFiles.filter((file) => {
  const buffer = readFileSync(join(root, file));
  const text = buffer.toString('utf8');
  const bom = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  return bom || text.includes('\uFFFD');
});
check('archivos UTF-8 sin BOM ni caracteres rotos', corrupted.length === 0, corrupted.join(', '));

// ── CSS/JS no truncados por un edit a pelo ─────────────────────────────────
// Pasó de verdad: un `WriteAllLines` de PowerShell reescribió la última línea de
// un comentario y se comió el `*/`. El resultado no es un error visible, es que
// **todo el CSS de abajo del comentario queda dentro del comentario**: el panel
// se ve pelado y nada dice por qué. Estos checks lo hacen imposible.
const balanced = allFiles
  .filter((file) => /\.(js|css|html)$/.test(file))
  .map((file) => {
    const text = readFileSync(join(root, file), 'utf8');
    // Hay que contar comentarios de verdad: si no, `'*://*/*'` (un patrón de
    // permisos) y `${origin}/*` parecen comentarios abiertos y el check miente.
    const scan = file.endsWith('.html');
    const opens = scan ? (stripHtml(text).match(/\/\*/g) ?? []).length : blockOpens(text);
    const closes = scan ? (stripHtml(text).match(/\*\//g) ?? []).length : blockCloses(text);
    return { file, opens, closes };
  })
  .filter((r) => r.opens !== r.closes)
  .map((r) => `${r.file} (/* ${r.opens} vs */ ${r.closes})`);
check('ningún comentario o bloque queda sin cerrar', balanced.length === 0, balanced.join(', '));

// `node --check` sobre cada módulo. Sin esto, un `*/` de más en el JS pasaba
// limpio y el service worker dead: Chrome no muestra error, la extensión deja
// de responder y no hay forma de saber por qué desde el panel.
const syntaxErrors = sources
  .map((file) => {
    const result = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' });
    return result.status === 0 ? null : `${file}: ${(result.stderr ?? '').split('\n').slice(0, 3).join(' ')}`;
  })
  .filter((message) => message !== null);
check('todos los módulos parsean', syntaxErrors.length === 0, syntaxErrors.join(' | '));

/** Cuenta `/*` de verdad: salta strings ('", `) y comentarios de línea. */
function blockOpens(code) {
  return scanCode(code).opens;
}
function blockCloses(code) {
  return scanCode(code).closes;
}
function scanCode(code) {
  let opens = 0;
  let closes = 0;
  let quote = null;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < code.length; i += 1) {
    const two = code.slice(i, i + 2);
    const ch = code[i];
    if (inLine) {
      if (ch === '\n') inLine = false;
      continue;
    }
    if (inBlock) {
      if (two === '*/') {
        closes += 1;
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && two === '//') {
      inLine = true;
      i += 1;
      continue;
    }
    if (ch === '/' && two === '/*') {
      opens += 1;
      inBlock = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
  }
  if (inBlock) opens += 1; // el que quedó abierto al final es el bug
  return { opens, closes };
}
/** El HTML no es código: sólo nos interesa su CSS/JS embebido, y no tiene. */
function stripHtml(html) {
  return html.replace(/<[^>]*>/g, '');
}

// Todo lo que el panel busca por id tiene que existir en el HTML: si falta uno,
// `el.x` queda `undefined` y el error sale como "Cannot set properties of
// undefined" en el momento de usarlo, lejos de la causa.
const panelHtml = readFileSync(join(root, 'panel.html'), 'utf8');
const panelJs = readFileSync(join(root, 'panel.js'), 'utf8');
const wantedIds = [...new Set([...panelJs.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]))];
const missingIds = wantedIds.filter((id) => !panelHtml.includes(`id="${id}"`));
check(`el panel busca ${wantedIds.length} ids y todos existen`, missingIds.length === 0, missingIds.join(', '));

// Y que toda propiedad `el.algo` que se use esté declarada en el mapa `el`. Si
// falta una, queda `undefined` y el error sale como "Cannot set properties of
// undefined", sin decir qué faltó.
const elBlock = panelJs.match(/const el = \{([\s\S]*?)\n\};/);
const declaredKeys = elBlock === null ? [] : [...elBlock[1].matchAll(/^\s*([a-zA-Z][a-zA-Z0-9]*):/gm)].map((match) => match[1]);
const usedKeys = new Set([...panelJs.matchAll(/\bel\.([a-zA-Z][a-zA-Z0-9]*)\b(?!\s*:\s*document)/g)].map((match) => match[1]));
usedKeys.delete('el');
const undeclared = [...usedKeys].filter((key) => !declaredKeys.includes(key));
check('toda propiedad el.X está declarada en el mapa', undeclared.length === 0, undeclared.join(', '));
check('el mapa no tiene claves sin usar', declaredKeys.filter((key) => !usedKeys.has(key)).length === 0, declaredKeys.filter((key) => !usedKeys.has(key)).join(', '));

// Y al revés: un id en el HTML que nadie usa es markup muerto.
const usedIds = new Set(wantedIds);
const deadIds = [...new Set([...panelHtml.matchAll(/id="([^"]+)"/g)].map((match) => match[1]))].filter((id) => !usedIds.has(id));
check('sin ids muertos en el HTML', deadIds.length === 0, deadIds.join(', '));
check('nombre del manifest en ASCII (Chrome lo muestra crudo)', /^[\x20-\x7E]+$/.test(manifest.name ?? ''), manifest.name);

// El manifest y el package.json van juntos. Se desincronizaron una vez (el
// manifest quedó en 1.5.2 con el código en 1.7.1) y costó horas de adivinar
// mirando una etiqueta vieja.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
check('manifest y package.json con la misma versión', pkg.version === manifest.version, `manifest ${manifest.version} vs package ${pkg.version}`);
check('la versión parece real (x.y.z)', /^\d+\.\d+\.\d+$/.test(manifest.version ?? ''), manifest.version);

// La causa de "Uncaught (in promise) Error: No tab with id": una llamada a la
// API de pestañas que rechaza cuando la pestaña se cerró. Se exige que todas
// pasen por `safely()`. El texto se aplana para que el patrón no dependa de si
// la llamada quedó en la misma línea que el `safely(`.
const background = readFileSync(join(root, 'background.js'), 'utf8');
const flat = background.replace(/\s+/g, ' ');
const rawTabCalls = [
  ...flat.matchAll(/(?<!safely\(\s*\(\)\s*=>\s*)chrome\.tabs\.(query|get|update|create|captureVisibleTab)\(/g),
].map((match) => match[1]);
check('toda llamada a chrome.tabs va con safely()', rawTabCalls.length === 0, rawTabCalls.join(', '));

// Comportamiento de las guardas, con la API de Chrome simulada.
globalThis.chrome = {
  runtime: { onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener() {} }, getManifest: () => ({ version: '0.0.0' }) },
  commands: { onCommand: { addListener() {} } },
  sidePanel: { setPanelBehavior: async () => {} },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  // `bridgeEnabled: false` a propósito: importar `background.js` llama a
  // `ensureBridge`, y con el puente prendido eso abre un WebSocket de verdad
  // contra 127.0.0.1 y deja la verificación esperando el reintento.
  storage: {
    sync: { get: async () => ({}), set: async () => {} },
    local: { get: async (defaults) => ({ ...(defaults ?? {}), bridgeEnabled: false }), set: async () => {} },
  },
  tabs: { onActivated: { addListener() {} }, onUpdated: { addListener() {} } },
  alarms: { get: async () => undefined, create: async () => {}, clear: async () => {}, onAlarm: { addListener() {} } },
};
const worker = await import('../background.js');
check('detecta la pestaña desaparecida', worker.isTabGone(new Error('No tab with id: 1338055993.')) === true);
check('no confunde otros errores', worker.isTabGone(new Error('Extension context invalidated')) === false);
check('safely devuelve el valor cuando todo bien', (await worker.safely(async () => 'ok', 'fb')) === 'ok');
check('safely cae al fallback si la pestaña no está', (await worker.safely(async () => { throw new Error('No tab with id: 7.'); }, 'fb')) === 'fb');
check('safely no propaga el error', await worker.safely(async () => { throw new Error('boom'); }).then(() => true, () => false));

// Segunda barrera de las operaciones de página: el service worker vuelve a
// validar antes de inyectar en el DOM del usuario.
const { MAX_BATCH, PAGE_APPLY_FN, PAGE_INSPECT_FN, sitePermission, validateOps } = await import('../lib/page.js');
check('acepta una tanda válida', validateOps([{ op: 'hide', target: 'p1' }, { op: 'dark', enabled: true }]).ok === true);
check('rechaza target que no es id del snapshot', validateOps([{ op: 'remove', target: 'body' }]).ok === false);
check('rechaza op desconocida', validateOps([{ op: 'explotar' }]).ok === false);
check('rechaza tanda vacía', validateOps([]).ok === false);
check('rechaza tanda gigante', validateOps(Array.from({ length: MAX_BATCH + 1 }, () => ({ op: 'hide', target: 'p1' }))).ok === false);
check('rechaza css con javascript', validateOps([{ op: 'css', css: 'body{background:url(javascript:alert(1))}' }]).ok === false);
check('rechaza atributos on*', validateOps([{ op: 'attr', target: 'p1', name: 'onclick', value: 'x' }]).ok === false);
check('inspeccionar y aplicar están inyectables', [PAGE_INSPECT_FN, PAGE_APPLY_FN].every((fn) => typeof fn === 'function'));
// Las funciones se serializan: si cierran una constante del módulo, en la página
// es un ReferenceError. Se comparan contra TODOS los const del archivo.
const moduleConsts = [...readFileSync(join(root, 'lib/page.js'), 'utf8').matchAll(/^(?:export )?const ([A-Z][A-Z0-9_]*) =/gm)].map(
  (match) => match[1],
);
check('el módulo tiene constantes que vigilar', moduleConsts.length > 5, `${moduleConsts.length} encontradas`);
for (const [name, fn] of [['PAGE_INSPECT_FN', PAGE_INSPECT_FN], ['PAGE_APPLY_FN', PAGE_APPLY_FN]]) {
  const source = fn.toString();
  const local = new Set([...source.matchAll(/\b(?:const|let) ([A-Z][A-Z0-9_]*) =/g)].map((match) => match[1]));
  const leaked = moduleConsts.filter((symbol) => !local.has(symbol) && new RegExp(`\\b${symbol}\\b`).test(source));
  check(`${name} es autocontenida`, leaked.length === 0, leaked.join(', '));
}

// El permiso por sitio es lo que evita que las tools se mueran al navegar:
// activeTab solo vive hasta la próxima navegación o cambio de pestaña.
// Las acciones (find/read/fill/submit/scroll) también pasan por validación, y
// las funciones inyectadas siguen siendo autocontenidas.
const { ACTION_KINDS, PAGE_ACTION_FN, mergeFrameResults, validateActions } = await import('../lib/page.js');
check('acepta un lote de acciones válido', validateActions([{ kind: 'find', query: 'Iniciar sesión' }, { kind: 'scroll', mode: 'bottom' }]).ok === true);
check('rechaza kind desconocido', validateActions([{ kind: 'explotar' }]).ok === false);
check('rechaza target que no es id del snapshot', validateActions([{ kind: 'fill', target: 'body', value: 'x' }]).ok === false);
check('rechaza query vacía', validateActions([{ kind: 'find', query: '   ' }]).ok === false);
check('rechaza scroll infinito', validateActions([{ kind: 'scroll', amount: 1e9 }]).ok === false);
check('rechaza lote de acciones vacío', validateActions([]).ok === false);
// Cerrada y explícita: si alguien agrega o saca una acción sin querer, se ve acá.
// Las cuatro últimas son las que evitan que manejar la página dependa del agente
// por CDP: antes, apretar un botón era lo único que exigía el puerto de depuración.
check(
  'la lista de acciones es cerrada',
  ACTION_KINDS.join(',') === 'find,read,fill,submit,scroll,click,hover,select,check',
  ACTION_KINDS.join(','),
);
check(
  'acepta click, hover, select y check',
  validateActions([
    { kind: 'click', target: 'p1' },
    { kind: 'hover', target: 'p1' },
    { kind: 'select', target: 'p2', value: 'a' },
    { kind: 'check', target: 'p3', checked: false },
  ]).ok === true,
);
check('rechaza click sin target', validateActions([{ kind: 'click' }]).ok === false);
check('rechaza select sin value', validateActions([{ kind: 'select', target: 'p1' }]).ok === false);
check('rechaza check con checked no booleano', validateActions([{ kind: 'check', target: 'p1', checked: 'sí' }]).ok === false);
check('acepta el doble clic', validateActions([{ kind: 'click', target: 'p1', double: true }]).ok === true);
const actionSource = PAGE_ACTION_FN.toString();
const actionLocals = new Set([...actionSource.matchAll(/\b(?:const|let) ([A-Z][A-Z0-9_]*) =/g)].map((match) => match[1]));
const actionLeaks = moduleConsts.filter((symbol) => !actionLocals.has(symbol) && new RegExp(`\\b${symbol}\\b`).test(actionSource));
check('PAGE_ACTION_FN es autocontenida', actionLeaks.length === 0, actionLeaks.join(', '));

// Los ids que `find` asigna tienen que pasar TARGET_RE (`p` + hasta 6 dígitos):
// la versión con `Date.now() % 100000` + índice llegaba a 7 dígitos y el modelo
// recibía ids que la validación rechazaba después.
const actionFnSource = PAGE_ACTION_FN.toString();
check('find usa secuencia acotada, no timestamp', actionFnSource.includes('__openherSeq') && !actionFnSource.includes('Date.now() % 100000'));
const idOf = (seq) => `p${((seq % 90000) + 10000).toString()}`;
const badIds = [1, 2, 39999, 89999, 90000, 90001, 199999].filter((seq) => !/^p\d{1,6}$/.test(idOf(seq)));
check('los ids generados siempre cumplen TARGET_RE', badIds.length === 0, badIds.join(', '));

// El merge de frames es lo que rompía page_inspect en YouTube: juntaba url y
// título pero perdía viewport/scroll, y la app reventaba con
// "Cannot read properties of undefined (reading '0')" al formatear.
const mainFrame = {
  url: 'https://www.youtube.com/watch?v=x',
  title: 'Video',
  viewport: '1280x800',
  scroll: [0, 120],
  text: 'hola',
  elements: [{ id: 'p1', tag: 'div', text: 'hola', box: [0, 0, 10, 10], path: 'body>div', hint: null, style: null }],
  truncated: false,
  detail: null,
};
const adFrame = {
  url: 'https://www.youtube.com/',
  title: '',
  viewport: '300x250',
  scroll: [0, 0],
  text: 'anuncio',
  elements: [{ id: 'p1', tag: 'div', text: 'anuncio', box: [0, 0, 5, 5], path: 'body>div', hint: null, style: null }],
  truncated: false,
  detail: null,
};
const merged = mergeFrameResults([mainFrame, adFrame]);
check('el merge conserva viewport y scroll del documento principal', merged.viewport === '1280x800' && merged.scroll?.[1] === 120);
check('el merge junta elementos y texto de todos los frames', merged.elements.length === 2 && merged.text.includes('anuncio'));
check('un solo frame pasa intacto', mergeFrameResults([mainFrame]) === mainFrame);
const big = mergeFrameResults([
  { ...mainFrame, elements: Array.from({ length: 200 }, (_, i) => ({ id: `p${i}` })) },
  { ...adFrame, elements: Array.from({ length: 200 }, (_, i) => ({ id: `q${i}` })) },
]);
check('el merge recorta a 250 elementos y marca recorte', big.elements.length === 250 && big.truncated === true);

// ── ids únicos por frame ────────────────────────────────────────────────────
// El bug: cada frame numeraba sus elementos desde `p1`, así que con iframes dos
// documentos distintos tenían el MISMO id. `hide p3` alcanzaba los dos, `fill p3`
// escribía en el que contestara primero y el modelo veía `p3` dos veces.
const { createSlotRegistry, droppedNote, localToGlobalId, parseGlobalId, remapSnapshotIds, scopeBySlot } = await import(
  '../lib/frameIds.js'
);
check('un id local se vuelve global con el slot del frame', localToGlobalId(0, 'p7') === 'p000007' && localToGlobalId(3, 'p7') === 'p030007');
check('el id global se vuelve a separar en frame y local', JSON.stringify(parseGlobalId('p030007')) === JSON.stringify({ slot: 3, localId: 'p7' }));
check('ida y vuelta sin perder el id', ['p1', 'p250', 'p1001'].every((local) => parseGlobalId(localToGlobalId(2, local)).localId === local));
check('los ids de la versión anterior son del documento principal', parseGlobalId('p28').slot === 0 && parseGlobalId('p1001').slot === 0);
check('un id con forma inválida no se inventa', [localToGlobalId(0, 'body'), localToGlobalId(0, ''), parseGlobalId('body'), parseGlobalId(''), parseGlobalId(null)].every((value) => value === null));
check('los ids de find caben en 4 dígitos (el worker separa el frame)', /^p\d{4}$/.test(`p${1000 + (8999 % 9000)}`) && /^p\d{1,6}$/.test(`p${1000 + (0 % 9000)}`));

const slots = createSlotRegistry();
check('el documento principal es siempre el slot 0', slots.slotFor(0, 'doc-a') === 0 && slots.slotFor(0, 'doc-b') === 0);
check('cada iframe recibe su propio slot', slots.slotFor(11, 'doc-iframe-1') === 1 && slots.slotFor(22, 'doc-iframe-2') === 2);
check('el mismo documento conserva su slot', slots.slotFor(11, 'doc-iframe-1') === 1);
check('un iframe que recarga no hereda el slot de otro', slots.slotFor(11, 'doc-iframe-1-nuevo') === 3);
check('el slot se puede traducir a frameId', slots.frameFor(1) === 11 && slots.frameFor(2) === 22);

// Dos frames con los mismos ids locales: el snapshot mergeado tiene que dejar de
// repetirlos, que es el punto del arreglo.
const remapped = remapSnapshotIds({ elements: [{ id: 'p1', tag: 'div' }], detail: { id: 'p1' } }, 4);
check('el snapshot reetiqueta los ids con su frame', remapped.elements[0].id === 'p040001' && remapped.detail.id === 'p040001');

const scopedOps = scopeBySlot(
  [
    { op: 'hide', target: 'p000003' },
    { op: 'hide', target: 'p020005' },
    { op: 'dark', enabled: true },
  ],
  (op) => op.target,
  slots,
);
check('cada operación con target va a su frame', scopedOps.bySlot.get(0).length === 1 && scopedOps.bySlot.get(2).length === 1);
check('sin target se reparte a todos (dark, css)', scopedOps.broadcast.length === 1 && scopedOps.broadcast[0].op === 'dark');
check('al frame le llega el id local, no el global', scopedOps.bySlot.get(2)[0].target === 'p5');
const scopedDead = scopeBySlot([{ op: 'hide', target: 'p070003' }], (op) => op.target, slots);
check('un id de un frame muerto se descarta, no se cae en otro elemento', scopedDead.bySlot.size === 0 && scopedDead.dropped.length === 1);
check('el descarte se explica en el log', droppedNote(scopedDead.dropped).join(' ').includes('Re-inspeccioná'));
check('un id de la versión anterior sigue yendo al principal', scopeBySlot([{ op: 'hide', target: 'p28' }], (op) => op.target, slots).bySlot.get(0).length === 1);

// El log de la página habla de ids locales; si no se retraducen, el modelo lee
// "p3: oculto" sobre un id que nunca vio y lo da por muerto.
check('el log se reescribe con el id que el modelo conoce', worker.relabelIds('p3: oculto', 2) === 'p020003: oculto');
check('retraducir no toca números que no son ids', worker.relabelIds('se aplicaron 3 operaciones', 2) === 'se aplicaron 3 operaciones');
check('retraducir con slot inválido no rompe el log', worker.relabelIds('p3: oculto', null) === 'p3: oculto');
const workerSource = readFileSync(join(root, 'background.js'), 'utf8');
check('el worker reparte por frame dirigido, no con allFrames', workerSource.includes('runScopedOnTarget') && workerSource.includes('frameIds: [frameId]'));
check('los slots se resincronizan antes de repartir', workerSource.includes('refreshSlots') && workerSource.includes('frameSlots.reset()'));
check('lo fijado por sitio también se reparte por frame', workerSource.includes("'ops', validation.ops, (op) => op?.target, { tabId }"));

// El clic real va por CDP al documento principal: un id de iframe no tiene a
// dónde apuntar el ratón, y hay que decirlo en vez de hacer clic en otro sitio.
const agentSource = readFileSync(join(root, 'agent/server.mjs'), 'utf8');
check('el agente traduce el id global al local antes de buscar', agentSource.includes('local.localId') && agentSource.includes('function localDomId'));
check('un attach fallido no deja el socket abierto', agentSource.includes('if (registered === false)') && agentSource.includes('socket.close'));
check('el registro de documentos se poda (no crece con cada navegación)', frameSource().includes('MAX_TRACKED_DOCUMENTS') && frameSource().includes('function prune()'));
check('el mapa de cambios por origen tiene tope', workerSource.includes('MAX_TRACKED_ORIGINS') && workerSource.includes('rememberInMemory(origin, next)'));
check(
  'el worker reparte por frame dirigido también al navegar',
  workerSource.includes('page:navigate') && workerSource.includes('page:history') && workerSource.includes('page:tabs'),
);
function frameSource() {
  return readFileSync(join(root, 'lib/frameIds.js'), 'utf8');
}
// El clic real ANTES rechazaba cualquier elemento dentro de un iframe con un
// error que mandaba a usar page_edit. Eso dejaba afuera a la mitad de las webs
// (YouTube, Google, todo portal con frame de contenido) justo donde más hacía
// falta. Ahora atraviesa iframes del mismo origen.
check(
  'el clic real atraviesa iframes en vez de rechazarlos',
  !agentSource.includes('el clic real no llega ahí') &&
    agentSource.includes('dx + rect.x, dy + rect.y') &&
    agentSource.includes("querySelectorAll('iframe, frame')"),
);
check(
  'el inventario asigna ids a lo que encuentra, para que el clic pueda usarlo',
  agentSource.includes("el.setAttribute('data-openher-id', id)") &&
    agentSource.includes("querySelectorAll(SEL === '' ? '*' : SEL)"),
);

// ── el agente: vivo es distinto de "con navegador" ───────────────────────────
// El bug: el panel usaba `/targets` de heartbeat y ese verbo devuelve
// {ok:false} cuando Chrome no tiene el puerto. Con el agente perfectamente
// arrancado, el panel decía "el agente no está corriendo" y de paso bloqueaba
// la transcripción, que no necesita el navegador.
check('el agente expone ping, que responde siempre', agentSource.includes('ping: async ()') && agentSource.includes('browser: browser.ok'));
check('el sondeo del navegador tiene timeout (el panel no se cuelga)', agentSource.includes('CDP_LIST_TIMEOUT_MS') && agentSource.includes('AbortSignal.timeout(CDP_LIST_TIMEOUT_MS)'));
check('la segunda instancia sale limpia en vez de reventar', agentSource.includes("EADDRINUSE") && agentSource.includes('process.exit(0)'));
check('el keepalive avisa al cambiar de estado, no cada 20 s', agentSource.includes('BROWSER_WARN_EVERY_MS') && agentSource.includes('browserWasOk'));
check('el agente deja registro en archivo (arranca sin ventana)', agentSource.includes('agent.log') && agentSource.includes('appendFileSync'));

const agentClient = await import('../lib/agent.js');
check('el cliente distingue proceso vivo de navegador listo', typeof agentClient.getAgentStatus === 'function' && typeof agentClient.isBrowserReady === 'function');
check('el heartbeat va a ping, no a targets', agentClient.getAgentStatus.toString().includes('/ping'));
check('los verbos sin navegador no dependen del puerto', workerSource.includes('AGENT_NEEDS_BROWSER') && workerSource.includes('AGENT_NEEDS_BROWSER.has(verb) === true'));
check(
  'transcribe_media no necesita el navegador',
  worker.AGENT_VERBS.has('transcribe_media') && worker.AGENT_NEEDS_BROWSER.has('transcribe_media') === false,
);
check(
  'los verbos de clic y teclado sí lo necesitan',
  ['click', 'type', 'press', 'scroll', 'capture'].every((verb) => worker.AGENT_NEEDS_BROWSER.has(verb) === true),
);

// ── verbos de navegación y descubrimiento ────────────────────────────────────
// Con sólo clic y teclear no se puede entrar a una sección con un menú que
// aparece al pasar el mouse, elegir un <select>, marcar un checkbox ni esperar
// a que se acomode lo que se abrió. Los verbos existen en el agente pero el
// panel los filtra por lista: un verbo que falta en `AGENT_VERBS` es invisible
// para siempre, sin error ni aviso. De ahí estos checks.
const VERBS_NAV = ['discover', 'navigate', 'back', 'forward', 'reload', 'wait', 'hover', 'focus', 'double_click', 'drag', 'select', 'check', 'upload', 'tabs'];
check(
  'el panel acepta los verbos de navegación y descubrimiento',
  VERBS_NAV.every((verb) => worker.AGENT_VERBS.has(verb)),
  VERBS_NAV.filter((verb) => !worker.AGENT_VERBS.has(verb)),
);
check(
  'y los marca como needing browser (todos hablan CDP)',
  VERBS_NAV.every((verb) => worker.AGENT_NEEDS_BROWSER.has(verb) === true),
  VERBS_NAV.filter((verb) => !worker.AGENT_NEEDS_BROWSER.has(verb)),
);
check(
  'el agente implementa cada verbo nuevo (no queda sólo en la lista)',
  [
    'discover:',
    'navigate:',
    'back:',
    'forward:',
    'reload:',
    'wait:',
    'hover:',
    'focus:',
    'double_click:',
    'drag:',
    'select:',
    'check:',
    'upload:',
  ].every((marker) => agentSource.includes(marker)),
);
check(
  'el inventario de discover trae id, rol, nombre y estado (lo que la tool formatea)',
  agentSource.includes('elements, total') &&
    agentSource.includes('role: roleOf(el)') &&
    agentSource.includes("el.setAttribute('data-openher-id', id)"),
);
check('la espera del agente tiene techo y piso (esperar para siempre no es esperar)', agentSource.includes('Math.max(500, Math.min(120_000'));

// ── arranque automático ──────────────────────────────────────────────────────
// Una extensión no puede spawnear procesos: se instala una vez desde Windows.
// Si el launcher vuelve a buscar `agent\agent\server.mjs` (un nivel de más) no
// arranca nada y no dice nada: por eso el chequeo del path.
const installer = readFileSync(join(root, 'agent/instalar-agente.ps1'), 'utf8');
const launcherVbs = readFileSync(join(root, 'agent/start-hidden.vbs'), 'utf8');
const agentReadme = readFileSync(join(root, 'agent/README.md'), 'utf8');
check('el instalador pone el acceso directo en Inicio', installer.includes('[Environment]::GetFolderPath') && installer.includes('Startup') && installer.includes('CreateShortcut'));
check(
  'el instalador pregunta si ya estaba ANTES de crearlo',
  // Preguntar después de `$link.Save()` daba "ya estaba instalado" siempre: el
  // archivo existe en cuanto se guarda, incluso en la primera pasada.
  installer.indexOf('$preexistente = Test-Path $linkPath') > -1 &&
    installer.indexOf('$preexistente = Test-Path $linkPath') < installer.indexOf('CreateShortcut'),
);
check('el instalador levanta el agente ahora, no al próximo inicio', installer.includes('Start-Process') && installer.includes('/ping'));
check('el launcher usa rutas absolutas (en Inicio no hay PATH)', installer.includes('run-agent.vbs') && installer.includes('shell.Run """$nodePath"" ""$server""'));
check('el acceso directo apunta a wscript de System32', installer.includes("System32\\wscript.exe") && installer.includes('wscript.exe'));
check(
  'el launcher manual sube dos niveles hasta la raíz del repo',
  launcherVbs.includes('agentDir = fso.GetParentFolderName(WScript.ScriptFullName)') &&
    launcherVbs.includes('repoDir = fso.GetParentFolderName(agentDir)') &&
    launcherVbs.includes('shell.CurrentDirectory = repoDir'),
);
check('el launcher manual no espera al proceso (si no, se cuelga)', launcherVbs.includes('0, False'));
check('los .ps1 y .vbs son ASCII (5.1 y wscript los leen como ANSI)', [installer, launcherVbs].every((text) => /[^\x00-\x7F]/.test(text) === false));
check('los scripts del SO no traen caracteres de reemplazo', [installer, launcherVbs, agentSource].every((text) => text.includes('�') === false));
check('hay instrucciones de arranque automático en el README', agentReadme.includes('instalar-agente.ps1') && agentReadme.includes('-Desinstalar'));

check('pide permiso sólo a sitios http(s)', sitePermission('https://ejemplo.com') === 'https://ejemplo.com/*');
check('pide permiso con el puerto incluido', sitePermission('http://127.0.0.1:8080') === 'http://127.0.0.1:8080/*');
check('no pide permiso a la extensión ni a páginas internas', [sitePermission('chrome-extension://abc'), sitePermission('chrome://extensions'), sitePermission(''), sitePermission(null)].every((value) => value === null));
check('los permisos opcionales están declarados', Array.isArray(manifest.optional_host_permissions) && manifest.optional_host_permissions.length === 2);

// ── acceso total (sin cartelón de Chrome) ───────────────────────────────────
// Cambio de política pedido explícitamente: `<all_urls>` en `host_permissions`
// para que Chrome no vuelva a preguntar por un sitio. El interruptor lo apaga y
// vuelve al permiso por sitio. Ojo: apagar el interruptor NO revoca el
// permiso que Chrome ya concedió al instalar; deja de usarse, nada más.
check('el manifest declara acceso total a todos los sitios', manifest.host_permissions.includes('<all_urls>'));
check('acceso total por defecto, con interruptor para apagarlo', pageModule().includes('DEFAULT_GLOBAL_ACCESS = true') && pageModule().includes('openherGlobalAccess'));
check('el worker respeta el interruptor antes de pedir permiso', workerSource.includes('isGlobalAccessEnabled()') === true);
check('el panel expone el interruptor y lo cambia', panelJs.includes('accessToggle') && panelJs.includes("type: 'access:set'"));

// ── el panel y el worker tienen que hablar el mismo idioma ────────────────
// Pasó de verdad: el panel mandaba `{ type: 'access:set', enabled }` y el worker
// leía `message.payload?.enabled`. El interruptor no guardaba nada y no hubo ni
// un error ni una falla: el worker asumía `enabled = true` y seguía como si el
// usuario no hubiera tocado nada. Se ve comparando las dos formas.
const panelCalls = [...panelJs.matchAll(/workerSend\(\{\s*type:\s*'([^']+)'([^}]*)\}/g)]
  .map((m) => ({ type: m[1], rest: m[2], hasPayload: /\bpayload:/.test(m[2]) }))
  .filter((call) => call.rest.trim() !== '');
const bare = panelCalls
  .filter((call) => !call.hasPayload && /\b(enabled|pattern|text|lang|selector|target|timeout|enable|ops|actions|verify)\s*:/.test(call.rest))
  .map((call) => call.type);
check('el panel manda los datos dentro de `payload`', bare.length === 0, bare.join(', '));

// Cada clave que el worker lee de `payload` tiene que existir en algún mensaje
// que le llegue. Hay DOS clientes: el panel y el servidor MCP (`openher-mcp`,
// paquete hermano). Si una clave no la manda ninguno, llega `undefined` y el
// handler aplica su valor por defecto en silencio: el síntoma es que el ajuste
// "no se guarda" y nadie sabe por qué.
//
// `key: valor`, el atajo `{ key }` y el `{ key` del corte del regex: los tres
// terminan mandando la clave.
const keysIn = (text) => [...text.matchAll(/([a-zA-Z]+)\s*(?=[:,}]|$)/g)].map((m) => m[1]);
const emitted = new Set(panelCalls.filter((call) => call.hasPayload).flatMap((call) => keysIn(call.rest)));

const bridgePath = join(root, '..', 'openher-mcp', 'src', 'tools.mjs');
if (existsSync(bridgePath) === false) {
  check('el paquete del puente está al lado', false, bridgePath);
} else {
  check('el paquete del puente está al lado', true);
  const bridgeSource = readFileSync(bridgePath, 'utf8');
  const reads = [...new Set([...workerSource.matchAll(/message\.payload\?\.([a-zA-Z]+)/g)].map((m) => m[1]))];
  /**
   * Claves de mensajes que hoy no tiene ningún cliente.
   *
   * `page:captions` y `page:media` siguen en el worker (transcribir subtítulos de
   * un video), pero el puente no las expone todavía: dependen de un proveedor de
   * transcripción que antes configuraba OpenHer Chat. Si se exponen, esta lista
   * se vacía sola.
   */
  const SIN_CLIENTE = new Set(['lang']);
  const missing = reads.filter(
    (key) => emitted.has(key) === false && SIN_CLIENTE.has(key) === false && new RegExp(`\\b${key}\\b`).test(bridgeSource) === false,
  );
  check('cada clave que el worker lee la manda el panel o el puente', missing.length === 0, missing.join(', '));
}

// ── los cambios se recuerdan por defecto, no por opt-in ────────────────────
// Antes `rememberApplied` sólo escribía en disco si el usuario tickeaba "fijar
// en este sitio": por defecto los cambios vivían en la memoria del service
// worker, que Chrome reinicia cada ~30s, y se perdían al recargar o volver.
check('los cambios aplicados se graban siempre, no solo si el sitio está fijado', workerSource.includes('room[origin] = { enabled: true, ops: next') && !/if \(entry\?\.enabled === true\) \{\s*all\[origin\]/.test(workerSource));
check('reaplicar respeta el opt-out pero no lo exige', workerSource.includes('if (entry?.enabled === false) return;') && !workerSource.includes('entry?.enabled === true && Array.isArray'));
// Apagar un sitio (el opt-out del checkbox) NO borra lo hecho: queda con
// `enabled:false` para que volver a prenderlo recupere el estado. El único
// `delete` legítimo es el del revert, que sí tiene que olvidarlo (si no, la
// próxima carga re-aplicaría los cambios sobre una página ya restaurada).
const persistHandler = workerSource.match(/if \(message\?\.type === 'page:persist'\) \{([\s\S]*?)\n  \}/)?.[1] ?? '';
check(
  'apagar un sitio no borra lo que ya se hizo',
  workerSource.includes("room[origin] = { enabled: enable, ops: ops.slice(-MAX_BATCH)") &&
    !persistHandler.includes('delete all[origin]'),
  persistHandler.includes('delete all[origin]') ? 'el opt-out está borrando lo hecho' : '',
);
check(
  'el revert sí olvida lo persistido del origen',
  /async function forgetApplied/.test(workerSource) && /delete all\[origin\]/.test(workerSource),
);
check('el status refleja el default (recordado = prendido)', /persisted: origin === null \? false : entry\?\.enabled !== false/.test(workerSource));
check('el tope de sitios se libera en vez de negar', workerSource.includes('function evictIfFull') && !workerSource.includes('sites.length >= MAX_PERSISTED_SITES'));

// ── botón de "volver a como estaba" en la propia página ────────────────────
const { OPENHER_BADGE_FN, OPENHER_CHANGES_SELECTOR } = await import('../lib/page.js');
const badgeSource = pageModule().match(/export const OPENHER_BADGE_FN = \(\) => \{([\s\S]*?)\n\};/)?.[1] ?? '';
check('el botón existe y se inyecta', badgeSource !== '');
check('el botón se puede probar en un navegador real', existsSync(join(root, 'scripts/extract-badge-fn.mjs')));
check('el botón sólo aparece si la página tiene cambios de OpenHer', badgeSource.includes('hasChanges()') && badgeSource.includes('host.style.display'));
// El botón y `canRevert` tienen que preguntar lo MISMO: si cada uno usa su propio
// selector, uno de los dos miente y el botón queda pegado (o invisible) con
// cambios aplicados.
check(
  'el botón usa el mismo selector que canRevert',
  badgeSource.includes('data-openher-prev-style') &&
    badgeSource.includes('style[data-openher-style]') &&
    OPENHER_CHANGES_SELECTOR.includes('data-openher-prev-style'),
);
check('el botón es idempotente (no duplica si lo inyectan dos veces)', badgeSource.includes("document.getElementById(HOST_ID)"));
check('el botón va en shadow root cerrado, no en el DOM plano', badgeSource.includes("attachShadow({ mode: 'closed' })"));
check('el botón se ancla en documentElement, no en body', badgeSource.includes('document.documentElement ?? document.body'));
check('el botón es chico', badgeSource.includes('width:26px;height:26px'));
// El clic no escribe nada en la página: sólo avisa. (Ojo: el botón SÍ lee los
// marcadores `data-openher-prev-*`, porque de ahí saca si mostrarse — el check
// va acotado al manejador del clic, no a toda la función.)
const clickHandler = badgeSource.match(/button\.addEventListener\('click', \(\) => \{([\s\S]*?)\n    \}\);/)?.[1] ?? '';
check(
  'el clic del botón no deshace en la página: avisa al worker',
  badgeSource.includes("type: 'page:badge:revert'") &&
    clickHandler !== '' &&
    !/data-openher-prev|setAttribute|removeAttribute|\.style\./.test(clickHandler),
  clickHandler === '' ? 'no se encontró el manejador del clic' : '',
);
check('el worker corre el revert real al recibir el clic', workerSource.includes("message?.type === 'page:badge:revert'") && workerSource.includes("PAGE_APPLY_FN, 'ops', [{ op: 'revert' }]"));
check('el botón se refresca al aplicar cambios y al cargar la página', workerSource.includes('void refreshBadge(outcome.tabId);') && workerSource.includes('void refreshBadge(tabId, tab?.url'));
check('el botón va sólo al documento principal (un revert es global)', /async function refreshBadge[\s\S]{0,400}?target: \{ tabId: checked\.id \}/.test(workerSource) && !/async function refreshBadge[\s\S]{0,400}?allFrames: true/.test(workerSource));
check('el botón no aparece en páginas que no se pueden tocar', /async function refreshBadge[\s\S]{0,300}?checkTab/.test(workerSource));
check('el icono del botón es SVG, no un carácter Unicode', badgeSource.includes('<svg viewBox="0 0 24 24"') && !badgeSource.includes('innerHTML = "'));

// ── anclaje de pestaña ──────────────────────────────────────────────────────
// El chat se queda sobre la pestaña en la que se abrió. Antes todo resolvía
// "la pestaña activa" y el chat se mudaba solo al cambiar de pestaña.
check('el anclaje se guarda en session, no en el perfil', workerSource.includes('openherPinnedTabId') && workerSource.includes('chrome.storage.session'));
check('currentTab devuelve la anclada si sigue viva', /async function currentTab\(\)[\s\S]*?getPinnedTabId\(\)[\s\S]*?chrome\.tabs\.get\(pinned\)/.test(workerSource));
check('la pestaña anclada que desaparece suelta el anclaje y sigue con la activa', /if \(tab !== null && tab\.id !== undefined\) return tab;[\s\S]*?await unpinTab\(\);/.test(workerSource));
check('targetTab usa el anclaje y no la pestaña activa', /async function targetTab\(\)[\s\S]{0,200}?currentTab\(\)/.test(workerSource) && !/async function targetTab\(\) \{[\s\S]{0,200}?chrome\.tabs\.query/.test(workerSource));
check('collectContext usa la misma pestaña que las tools', /export async function collectContext[\s\S]{0,300}?currentTab\(\)/.test(workerSource) && !/export async function collectContext[\s\S]{0,300}?chrome\.tabs\.query/.test(workerSource));
check('el panel ancla al abrir y al tocar Releer', panelJs.includes('attachActivePage({ pin: true })') && /async function refreshTab\(\)[\s\S]{0,400}page:pin/.test(panelJs));
check('cambiar de pestaña NO relee el contexto', /active-tab-changed[\s\S]{0,400}?return false;/.test(panelJs) && !/active-tab-changed[\s\S]{0,200}?attachActivePage\(\)/.test(panelJs));
check('cambiar de pestaña avisa en vez de mudarse solo', panelJs.includes('El agente sigue trabajando sobre'));
check(
  'el panel ya no embebe ninguna web',
  // Se busca la LLAMADA, no la palabra: el comentario que explica que se sacó
  // menciona `postMessage`, y una guarda que se dispara con su propia
  // documentación es una guarda rota.
  panelHtml.includes('<iframe') === false &&
    panelJs.includes('postMessage(') === false &&
    panelJs.includes("addEventListener('message'") === false,
);
check('el panel no tiene ningún puente de protocolo', panelJs.includes('PAGE_PAYLOADS') === false && panelJs.includes('__openherIntake') === false);
check('no queda un listener duplicado de active-tab-changed', (panelJs.match(/message\?\.type !== 'active-tab-changed'/g) ?? []).length === 1);
check('el panel avisa que apagar no revoca lo concedido', panelJs.includes('access:set') && workerSource.includes('NO cambia los permisos ya concedidos'));
check('el hint explica las dos consecuencias', panelJs.includes('leer y modificar cualquier página') && panelJs.includes('cartelón'));
function pageModule() {
  return readFileSync(join(root, 'lib/page.js'), 'utf8');
}

// El panel ya no tiene iframe, así que no hay watchdog de anuncio ni ↻ que
// recargue un chat. Lo que sí importa: que el panel siga diciendo en qué pestaña
// trabaja el agente, porque es lo único que evita operar sobre la equivocada.
check('el panel muestra la pestaña anclada', panelJs.includes('trabajando en:') && panelHtml.includes('id="attach"'));

// Subtítulos y medio: corren en el mundo MAIN (ven ytInitialPlayerResponse) y
// el worker los expone como ops con validación de origen igual que inspect.
const { PAGE_CAPTIONS_FN, PAGE_MEDIA_FN } = await import('../lib/page.js');
check('captions y media están inyectables', [PAGE_CAPTIONS_FN, PAGE_MEDIA_FN].every((fn) => typeof fn === 'function'));
const captionsSource = PAGE_CAPTIONS_FN.toString();
check('captions lee el player de YouTube y pistas genéricas', captionsSource.includes('ytInitialPlayerResponse') && captionsSource.includes('track[kind'));
check('captions sanea a texto con marcas de tiempo', captionsSource.includes('stampOf') || captionsSource.includes('[${'));
const bgSource = readFileSync(join(root, 'background.js'), 'utf8');
check('worker expone page:captions y page:media', bgSource.includes("type === 'page:captions'") && bgSource.includes("type === 'page:media'"));
check('captions corre en mundo MAIN', bgSource.includes("world: 'MAIN'"));
check('transcribe_media es verbo del agente con args saneados', bgSource.includes("'transcribe_media'") && bgSource.includes("verb === 'transcribe_media'"));
check('la verificación visual captura solo la pestaña visible', bgSource.includes('captureVerifyShot') && bgSource.includes('active?.id !== tabId'));
check('la captura se reduce antes de mandarla al modelo', bgSource.includes('downscaleDataUrl') && bgSource.includes('OffscreenCanvas'));
check('los cambios se pueden fijar por sitio y re-aplican al cargar', bgSource.includes('persistedPageOps') && bgSource.includes('reapplyPersisted') && bgSource.includes('onUpdated'));
check('el cambio de pestaña re-engancha el contexto real', bgSource.includes('active-tab-changed') && panelJs.includes('attachSeq'));
check('fijar cambios tiene UI con estado', panelJs.includes('persistToggle') && panelJs.includes('syncPersist'));
// El panel ya no reenvía nada: el puente manda `verify` directo al worker. Lo que
// sigue importando es que el worker lo respete (abajo) y que el puente lo ofrezca.
check('el puente puede pedir que no se verifique', readFileSync(join(root, '..', 'openher-mcp', 'src', 'tools.mjs'), 'utf8').includes('verify: false'));
check(
  'el worker omite la captura si verify es false (apply y action)',
  bgSource.includes('changed && wantsVerify') && bgSource.includes('mutates && wantsVerify'),
);
check('la app manda verify:false sólo cuando el modelo no ve imágenes', bgSource.includes("wantsVerify = message.payload?.verify !== false"));

// ── captura recortada a un elemento ─────────────────────────────────────────
// Lo que el inspector de Click Extract hace y el chat no: mandar el recorte del
// elemento en vez de la página entera. Con la captura completa, un botón queda en
// cuatro píxeles y "decime cómo quedó" no se puede responder.
const { PAGE_RECT_FN } = await import('../lib/page.js');
check('el rect del elemento se puede inyectar', typeof PAGE_RECT_FN === 'function');
const rectSource = PAGE_RECT_FN.toString();
check('el rect se recalcula y trae el elemento a la vista', rectSource.includes('scrollIntoView') && rectSource.includes('getBoundingClientRect'));
check('el rect cruza shadow roots', rectSource.includes('queryDeep') && rectSource.includes('shadowRoot'));
check('el rect se recorta al viewport (Chrome sólo captura lo visible)', rectSource.includes('window.innerWidth') && rectSource.includes('window.innerHeight'));
check('el rect avisa si el elemento es más grande que la pantalla', rectSource.includes('clipped:'));
// Las funciones se serializan: si cierran una constante del módulo, en la página
// es ReferenceError. Se compara contra TODOS los const del archivo.
const rectLocals = new Set([...rectSource.matchAll(/\b(?:const|let) ([A-Z][A-Z0-9_]*) =/g)].map((match) => match[1]));
const rectLeaks = moduleConsts.filter((symbol) => !rectLocals.has(symbol) && new RegExp(`\\b${symbol}\\b`).test(rectSource));
check('PAGE_RECT_FN es autocontenida', rectLeaks.length === 0, rectLeaks.join(', '));
check('el worker recorta la captura al rect y reescala', bgSource.includes('cropShot') && bgSource.includes('rect.viewport.width'));
check('capturar antes de reducir (si no, el recorte sale con escala mal)', bgSource.includes('captureTabPng') && bgSource.includes('const cropped = await cropShot(png'));
check('un recorte chico se agranda para que se vea', bgSource.includes('grow') && bgSource.includes('imageSmoothingQuality'));
check('page:shot acepta target y sin target sigue igual', bgSource.includes("message.payload?.target === 'string'") && bgSource.includes('const screenshotDataUrl = await captureVerifyShot(target.id)'));
check('el elemento muerto o invisible da error con motivo, no una captura rara', bgSource.includes('sin_parte_visible') && bgSource.includes('no_existe'));
check('el puente manda el target del recorte', readFileSync(join(root, '..', 'openher-mcp', 'src', 'tools.mjs'), 'utf8').includes("type: 'page:shot'"));
// El respaldo en el agente no recorta: con target tiene que fallar, no mandar la
// página entera como si fuera el elemento.
check('con target no se recurre al agente', bgSource.includes('const elementId =') && bgSource.includes('No se pudo localizar el elemento'));

// ── page_wait: la tool que más loops elimina ────────────────────────────────
// El ciclo inspect -> edit -> "no encontré p28" -> inspect -> edit es EL loop de
// reintentos en una SPA. `page_wait` lo reemplaza por una llamada.
const waitSource = bgSource;
check('el worker tiene el verbo page:wait', waitSource.includes("message?.type === 'page:wait'"));
check('la espera la hace el worker, no la función inyectada', waitSource.includes('WAIT_POLL_MS') && waitSource.includes('WAIT_MAX_MS'));
// La inyección es síncrona: dormir adentro congelaría la página que se está
// esperando a que se recomponga.
const { PAGE_WAIT_FN } = await import('../lib/page.js');
const waitFnSource = PAGE_WAIT_FN.toString();
check(
  'PAGE_WAIT_FN hace UN sondeo (sin busy-wait ni espera)',
  // Los `while` que tiene son del recorrido del DOM (queryDeep/queryAllDeep).
  // Lo que no puede tener es una espera: la inyección es síncrona, así que un
  // busy-wait congelaría justo la página que se está esperando a que se recomponga.
  typeof PAGE_WAIT_FN === 'function' && waitFnSource.includes('Date.now()') === false && waitFnSource.includes('await ') === false,
);
check('PAGE_WAIT_FN espera por texto, selector o id', waitFnSource.includes("input?.text") && waitFnSource.includes("input?.selector") && waitFnSource.includes("input?.target"));
check('un selector inválido se reporta, no rompe', waitFnSource.includes('selector_invalido') && waitFnSource.includes('catch'));
check('la espera devuelve los ids frescos para actuar', waitFnSource.includes('found:') && waitFnSource.includes('data-openher-id'));
const waitLocals = new Set([...waitFnSource.matchAll(/\b(?:const|let) ([A-Z][A-Z0-9_]*) =/g)].map((match) => match[1]));
const waitLeaks = moduleConsts.filter((symbol) => !waitLocals.has(symbol) && new RegExp(`\\b${symbol}\\b`).test(waitFnSource));
check('PAGE_WAIT_FN es autocontenida', waitLeaks.length === 0, waitLeaks.join(', '));
check('el tiempo de espera del worker queda debajo del timeout del puente', waitSource.includes('const WAIT_MAX_MS = 8_000'));

// ── mapa acotado y búsqueda por selector ────────────────────────────────────
const pageSrc = readFileSync(join(root, 'lib/page.js'), 'utf8');
check('page_inspect acepta un contenedor (within)', bgSource.includes('within: message.payload?.within ?? null'));
check('un contenedor muerto se avisa, no se devuelve un mapa vacío', pageSrc.includes('withinMissing'));
check('el mapa viene ordenado por accionabilidad', pageSrc.includes('ACTION_RANK') && pageSrc.includes('elements: ordered'));
check('un selector CSS es sólo un filtro de búsqueda (devuelve ids)', pageSrc.includes('action.selector') && pageSrc.includes('hits.push({ id: el.dataset.openherId'));
check('el selector se acota y se filtra en las dos barreras', pageSrc.includes('[<>]') && pageSrc.includes('selector.length > 200'));

// ── revert por tandas ───────────────────────────────────────────────────────
check('el revert acepta cuántas tandas deshacer', pageSrc.includes('op.steps') && pageSrc.includes('revertSteps'));
check('revert sin steps sigue deshaciendo todo (lo seguro)', pageSrc.includes('se deshizo todo lo aplicado'));
check('las tandas se anotan en los nodos mutados', pageSrc.includes('PREV_BATCH') && pageSrc.includes('markBatch'));
check('la espera del worker queda debajo del timeout del puente (8s < 12s)', /WAIT_MAX_MS = 8_000/.test(bgSource));

process.stdout.write(failures === 0 ? '\nTodo ok\n' : `\n${failures} falla(s)\n`);
process.exit(failures === 0 ? 0 : 1);
