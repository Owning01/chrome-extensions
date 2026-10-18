/* Click Extract - validacion estatica de la extension del inspector.
 * El bloqueador tiene su propio checker en adblock/scripts/check-extension.mjs. Aca se
 * comprueban las invariantes que son de Click Extract: que no le quede nada del bloqueador,
 * que los permisos sean los justos, y que las defensas que ya tenia (isTrusted, WAR exacta,
 * portapapeles, no leer storage.local completo) sigan en pie.
 *
 *   node scripts/check-extension.mjs
 */
import { readFile, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));

const required = [
  'manifest.json',
  'background.js',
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

const scriptFiles = ['background.js', 'content.js', 'popup.js', 'options.js'];
for (const file of scriptFiles) {
  const result = spawnSync(process.execPath, ['--check', resolve(root, file)], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`JavaScript invalido en ${file}: ${result.stderr.split('\n').slice(0, 3).join(' ')}`);
  }
}

// El bloqueador se movio a otra extension. Si queda algo suyo en la raiz, el corte esta mal.
const raizTxt = {
  'content.js': await readFile(resolve(root, 'content.js'), 'utf8'),
  'background.js': await readFile(resolve(root, 'background.js'), 'utf8'),
  'popup.js': await readFile(resolve(root, 'popup.js'), 'utf8'),
  'options.js': await readFile(resolve(root, 'options.js'), 'utf8'),
  'popup.html': await readFile(resolve(root, 'popup.html'), 'utf8'),
  'options.html': await readFile(resolve(root, 'options.html'), 'utf8'),
};
// El bloqueador se movio a otra extension. Si queda algo suyo en la raiz, el corte esta mal.
// Se buscan SOLO tokens de codigo: los comentarios que nombran la otra extension son
// documentacion util y no deben disparar el check.
const CODIGO = {
  ...raizTxt,
  'content.js': raizTxt['content.js'].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
  'background.js': raizTxt['background.js'].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
  'popup.js': raizTxt['popup.js'].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
  'options.js': raizTxt['options.js'].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
  'popup.html': raizTxt['popup.html'].replace(/<!--[\s\S]*?-->/g, ''),
  'options.html': raizTxt['options.html'].replace(/<!--[\s\S]*?-->/g, ''),
};
for (const [file, source] of Object.entries(CODIGO)) {
  if (/\badblock\b|ADBLOCK_|AdblockExtract|clickExtractorAdblock|filter-parser/i.test(source)) {
    throw new Error(`${file} todavia referencia el bloqueador en codigo: el corte de las dos extensiones esta incompleto`);
  }
}

// Permisos: el inspector solo necesita estos. declarativeNetRequest, alarms y los
// host_permissions de las listas son del bloqueador; declarativeNetRequest sin usar es
// permiso de mas que el usuario ve en la tienda.
const permitidos = new Set(['activeTab', 'scripting', 'clipboardWrite', 'storage']);
for (const permiso of manifest.permissions || []) {
  if (!permitidos.has(permiso)) {
    throw new Error(`permiso "${permiso}" fuera de Click Extract: el bloqueador se separo a Adblock Extract`);
  }
}
if (manifest.host_permissions?.length) {
  throw new Error('Click Extract no necesita host_permissions: el bloqueador se separo');
}
if (manifest.optional_host_permissions?.length) {
  throw new Error('Click Extract no necesita optional_host_permissions: el bloqueador se separo');
}
if (!manifest.permissions?.includes('activeTab') || !manifest.permissions?.includes('scripting')) {
  throw new Error('Click Extract necesita activeTab y scripting: son los permisos del inspector');
}

// El content script es solo el inspector: nada de filters.js ni del orden del bloqueador.
const scripts = manifest.content_scripts?.[0]?.js || [];
if (scripts.length !== 1 || scripts[0] !== 'content.js') {
  throw new Error(`los content scripts de Click Extract deben ser ["content.js"] (actual: ${JSON.stringify(scripts)})`);
}

// web_accessible_resources: una sola ruta exacta y con URL dinamica, como antes del corte.
const war = manifest.web_accessible_resources || [];
if (war.length !== 1) throw new Error('web_accessible_resources debe tener una sola entrada');
if (war[0].use_dynamic_url !== true) throw new Error('web_accessible_resources debe usar use_dynamic_url');
const recursos = war[0].resources || [];
if (recursos.length !== 1 || recursos[0] !== 'assets/click-extract-logo-32.png') {
  throw new Error(`web_accessible_resources debe exponer solo assets/click-extract-logo-32.png (actual: ${recursos.join(', ')})`);
}
for (const recurso of recursos) {
  if (/[*?[\]]/.test(recurso)) throw new Error(`web_accessible_resources no admite comodines: ${recurso}`);
}
const contentSource = raizTxt['content.js'];
const usados = [...contentSource.matchAll(/getURL\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
for (const usado of usados) {
  if (!recursos.includes(usado)) {
    throw new Error(`content.js abre ${usado} con getURL pero no esta declarado en web_accessible_resources`);
  }
}
for (const recurso of recursos) {
  if (!usados.includes(recurso)) {
    throw new Error(`web_accessible_resources declara ${recurso} pero content.js no lo usa: superficie de mas`);
  }
}

// La preferencia del panel tiene que existir de verdad en las tres puntas: el manifest
// concede storage, content.js la lee y la aplica, y options.js la escribe. Una preferences
// pagina que no cambia nada es peor que no tenerla.
if (!manifest.permissions.includes('storage')) {
  throw new Error('la pagina de preferencias escribe en storage.local: falta el permiso "storage"');
}
for (const [archivo, tokens] of Object.entries({
  'content.js': ['clickExtractorPrefs', 'panelSide', 'chrome.storage.onChanged'],
  'options.js': ['clickExtractorPrefs', 'panelSide', 'chrome.storage.local.set'],
})) {
  for (const token of tokens) {
    if (!raizTxt[archivo].includes(token)) {
      throw new Error(`${archivo} debe manejar la preferencia del panel (falta ${token})`);
    }
  }
}
if (!/state\.panelSide === 'left' \? 'left' : 'right'/.test(contentSource)) {
  throw new Error('content.js debe aplicar el lado guardado al dibujar el panel');
}
if (!manifest.options_ui?.page || manifest.options_ui.page !== 'options.html') {
  throw new Error('options_ui debe apuntar a options.html');
}

// Defensas del inspector que ya existian y no pueden relajarse en el corte.
const trustedGates = (contentSource.match(/if\s*\(\s*!event\.isTrusted\s*\)\s*return/g) || []).length;
if (trustedGates < 4) {
  throw new Error(`content.js: hay ${trustedGates} gates de isTrusted y se exigen 4`);
}
const requiredGates = ['onClick', 'onMouseMove', 'onMouseDown', 'onKeyDown'];
for (const nombre of requiredGates) {
  const inicio = contentSource.search(new RegExp(`function ${nombre}\\(`));
  if (inicio < 0) {
    throw new Error(`content.js debe definir ${nombre}(): no se encontro la funcion`);
  }
  // El cuerpo va hasta la primera linea con solo "  }" (2 espacios): lo anidado lleva 4+.
  const cuerpoFn = contentSource.slice(inicio);
  const fin = cuerpoFn.indexOf('\n  }');
  // El gate puede venir solo (if (!event.isTrusted) return) o combinado con otras condiciones en
  // el mismo return, como en onClick. Y puede ir precedido por un comentario largo (onMouseMove
  // tiene 4 lineas explicando por que), asi que se mira el cuerpo entero, no las 3 primeras
  // lineas, y se exige que el gate aparezca ANTES de la primera sentencia con efecto.
  const cuerpo = cuerpoFn.slice(0, fin < 0 ? 900 : fin);
  const gate = /if\s*\([\s\S]{0,240}?!event\.isTrusted[\s\S]{0,120}?\)\s*return/.test(cuerpo);
  if (!gate) {
    throw new Error(`el handler ${nombre} de content.js debe descartar eventos sinteticos (isTrusted)`);
  }
}
if (!/pointer-events:none/.test(contentSource)) {
  throw new Error('el overlay de content.js debe ser pointer-events:none para no interceptar los clics de la pagina');
}
if (/pointer-events:\s*(auto|all)/.test(contentSource)) {
  throw new Error('content.js no debe declarar pointer-events auto/all: lo inyectado tiene que ser inerte');
}
if (/chrome\.storage\.local\.get\(\s*(\)|null)\s*\)/.test(contentSource)) {
  throw new Error('content.js no debe leer storage.local completo (pasaria allowlist y fuentes al mundo de la pagina)');
}
if (!/type=['"]password['"]|password/.test(contentSource)) {
  throw new Error('content.js debe enmascarar los campos de contrasena antes de copiar su valor');
}

// El service worker del inspector no importa el motor del bloqueador.
if (/importScripts|installListeners/.test(raizTxt['background.js'])) {
  throw new Error('background.js no debe cargar el motor del bloqueador: ese SW vive en Adblock Extract');
}
if (!/files:\s*\['content\.js'\]/.test(raizTxt['background.js'])) {
  throw new Error('background.js debe inyectar solo content.js al seleccionar');
}

// El popup abre las preferencias con openOptionsPage y fallback explicito.
if (!/typeof chrome\.runtime\.openOptionsPage === 'function'/.test(raizTxt['popup.js'])) {
  throw new Error('popup.js debe comprobar openOptionsPage antes de llamar y tener fallback');
}
if (!/chrome\.tabs\.create\(\{\s*url:\s*chrome\.runtime\.getURL\('options\.html'\)\s*\}\)/.test(raizTxt['popup.js'])) {
  throw new Error('popup.js debe tener un fallback con tabs.create para abrir las preferencias');
}

console.log(`OK: ${required.length} archivos y ${scriptFiles.length} scripts JavaScript validados (Click Extract)`);
