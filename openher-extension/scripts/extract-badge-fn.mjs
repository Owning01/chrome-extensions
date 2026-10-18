/**
 * Extrae `OPENHER_BADGE_FN` a un archivo que se pueda cargar en un navegador.
 *
 * El botón se inyecta con `chrome.scripting.executeScript`, así que su
 * comportamiento se verifica en un DOM real (navegador), no leyendo su texto ni
 * con un DOM de mentira. Este script deja la función a mano para pegarla en la
 * página de prueba; no corre nada por sí solo.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'lib/page.js'), 'utf8');
const name = 'OPENHER_BADGE_FN';

const start = source.indexOf(`export const ${name} = (`);
if (start < 0) throw new Error(`no existe ${name}`);
const open = source.indexOf('{', start);
let depth = 0;
let end = -1;
for (let i = open; i < source.length; i += 1) {
  if (source[i] === '{') depth += 1;
  else if (source[i] === '}') {
    depth -= 1;
    if (depth === 0) {
      end = i;
      break;
    }
  }
}
if (end < 0) throw new Error(`no se pudo cortar ${name}`);

const extracted = source.slice(start, end + 1);
// `export const X = (args) => {…}` → la expresión pelada, asignable.
const expression = extracted
  .replace(`export const ${name} = `, '')
  .trim()
  .replace(/;$/, '');

const dir = process.env.TEMP ?? '.';
const fnOut = join(dir, 'openher-badge-fn.js');
writeFileSync(fnOut, `window.__openherBadgeFn = ${expression};\n`, 'utf8');

// Y una página de prueba que la carga, para poder ejecutarla en un navegador de
// verdad: el botón se inyecta con `executeScript`, así que un DOM de mentira
// (jsdom) no alcanza para comprobar tamaño, sombra ni layout.
//
// Arranca SIN cambios (para comprobar que no aparece nada) y el párrafo se
// marca sólo cuando el test lo pide, con `window.__mark()`.
const fixture = `<!doctype html>
<html><head><meta charset="utf-8"><title>Badge fixture</title></head>
<body style="font:14px sans-serif;padding:20px;background:#fff;color:#111">
<p>Página normal, sin cambios de OpenHer.</p>
<div id="con-cambios" style="margin-top:24px">
<p id="p1">Este párrafo todavía no tiene cambios.</p>
</div>
<script>
window.__SENT__ = [];
window.chrome = {
  runtime: {
    sendMessage(message, callback) { window.__SENT__.push(message); if (typeof callback === 'function') callback({ ok: true }); },
    lastError: null,
  },
};
// El shadow root es cerrado a propósito (el JS de la página no debe poder
// encontrarlo). Para probarlo se guarda una referencia al crearse, que es un
// seam sólo del fixture: no toca el código de la extensión.
window.__SHADOWS__ = [];
const realAttachShadow = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (init) {
  const root = realAttachShadow.call(this, init);
  window.__SHADOWS__.push(root);
  return root;
};
window.__mark__ = () => document.getElementById('p1').setAttribute('data-openher-prev-style', 'color:red');
window.__unmark__ = () => document.getElementById('p1').removeAttribute('data-openher-prev-style');
window.__openherBadgeFn = ${expression};
</script>
</body></html>`;
const fixtureOut = join(dir, 'openher-badge-fixture.html');
writeFileSync(fixtureOut, fixture, 'utf8');
process.stdout.write(`${fnOut}\n${fixtureOut}\n`);