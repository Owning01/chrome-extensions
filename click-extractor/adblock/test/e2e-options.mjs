// E2E de la página de opciones contra un navegador real, sin dependencias externas:
// CDP directo (fetch + WebSocket nativo de Node >= 22).
//
// Qué valida (la matriz options.js <-> adblock.js que seKEA en review):
//   1. options.html renderiza contra el estado real del service worker.
//   2. Campos que la UI lee: #source-count, #last-attempt, #filter-version,
//      #source-list (lastSuccess/error por fuente) y #diagnostics-detail.
//   3. ADBLOCK_GET_DIAGNOSTICS hace round-trip y trae el bloque de seguridad.
//   4. ADBLOCK_TOGGLE_SITE con el contexto de la pestaña + el botón de la UI que quita
//      la excepción (REMOVE_ALLOWLIST con {domain}).
//   5. Sin errores de consola ni de carga en la página.
//
// Requisitos: un Chromium que soporte --load-extension (el de Playwright o un Chrome for
// Testing). Chrome estable >=137 lo ignora y la página responde ERR_BLOCKED_BY_CLIENT.
//   node adblock/test/e2e-options.mjs            (auto-detecta el Chromium de Playwright)
//   E2E_CHROME=... node adblock/test/e2e-options.mjs
//   node adblock/test/e2e-options.mjs --keep-open
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// La extension que se carga es adblock/ y este script esta en adblock/test/: '..' desde el
// archivo ES la carpeta de la extension. Se resuelve con fileURLToPath y no con un replace
// sobre el pathname porque las letras de unidad y las rutas UNC de Windows salen mal con el
// replace. El nombre se comprueba abajo (preflight) en vez de confiar en el calculo: si este
// archivo volviera a test/, ROOT seria la raiz del repo y --load-extension cargaria la
// extension del inspector, con todos los checks cayendo por un motivo que no es del bloqueador.
const EXTENSION_DIR = fileURLToPath(new URL('..', import.meta.url));
const ROOT = resolve(EXTENSION_DIR);
const args = process.argv.slice(2);
const PORT_INDEX = args.indexOf('--port');
const PORT = PORT_INDEX > -1 ? Number(args[PORT_INDEX + 1]) : 9300 + Math.floor(Math.random() * 200);
const KEEP_OPEN = args.includes('--keep-open');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const checks = [];
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail ? ` -> ${detail}` : ''}`);
}

// Chrome estable >=137 ignora --load-extension: se busca un Chromium que lo soporte.
function playwrightChromium() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    'D:/UserData/ms-playwright',
    `${process.env.LOCALAPPDATA}/ms-playwright`,
    `${process.env.USERPROFILE}/ms-playwright`,
  ].filter(Boolean);
  const found = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('chromium-')) continue;
      const relative = [
        'chrome-win64/chrome.exe',
        'chrome-win/chrome.exe',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      ];
      for (const path of relative) {
        const candidate = join(root, entry.name, path);
        if (existsSync(candidate)) found.push({ version: Number(entry.name.split('-')[1]) || 0, candidate });
      }
    }
  }
  found.sort((left, right) => right.version - left.version);
  return found[0]?.candidate || '';
}

function resolveBrowser() {
  const candidates = [
    process.env.E2E_CHROME,
    process.env.CHROME_PATH,
    playwrightChromium(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  ].filter(Boolean);
  const browser = candidates.find((candidate) => existsSync(candidate));
  if (!browser) throw new Error('No se encontro un navegador (setear E2E_CHROME)');
  return browser;
}

// Antes de arrancar Chrome: que la carpeta que se le pasa a --load-extension sea la
// extension del bloqueador y este completa. Devuelve el motivo del rechazo, o '' si todo
// esta bien. Sin esto, un --load-extension sobre la ruta equivocada produce una pagina en
// ERR_BLOCKED_BY_CLIENT y el unico sintoma es que "no se encontro el id de la extension".
function preflight() {
  if (basename(ROOT) !== 'adblock') {
    return `ROOT resuelve a ${ROOT}, que no es la carpeta adblock/ de la extension`;
  }
  const requeridos = ['manifest.json', 'background.js', 'content.js', 'adblock.js', 'options.html', 'popup.html'];
  const faltan = requeridos.filter((nombre) => !existsSync(join(ROOT, nombre)));
  if (faltan.length) {
    return `faltan en ${ROOT}: ${faltan.join(', ')}`;
  }
  return '';
}

// --- CDP mínimo ---------------------------------------------------------------
class CdpSession {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve: done, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else done(message.result);
        return;
      }
      this.events.push(message);
    });
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((done, reject) => {
      this.pending.set(id, { resolve: done, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`timeout en ${method}`));
        // 30s: la maquina suele tener muchas instancias de Chrome y el CDP va lento.
      }, 30_000);
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || 'error al evaluar');
    }
    return result.result?.value;
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', () => fail(new Error(`no se pudo abrir ${url}`)), { once: true });
  });
  const session = new CdpSession(socket);
  await session.send('Runtime.enable');
  return session;
}

async function waitForDevtools(port, attempts = 80) {
  let lastError = '';
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return response.json();
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await sleep(250);
  }
  throw new Error(`Chrome no expuso el puerto ${port} de depuracion (${lastError})`);
}

async function openPage(port, url) {
  const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return response.json();
}

async function listTargets(port) {
  return (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
}

async function waitForText(page, selector, needle, attempts = 40) {
  let text = '';
  for (let index = 0; index < attempts; index += 1) {
    text = await page.evaluate(
      `(document.querySelector('${selector}')?.textContent || '')`,
    ).catch(() => '');
    if (text.includes(needle)) return text;
    await sleep(250);
  }
  return text;
}

// El id de una extensión desempaquetada depende de la normalización interna de la ruta de
// Chrome (no es un hash simple del path). Se lee del WebUI de extensiones por nombre, que
// no depende de que el service worker esté despierto.
async function extensionIdFromWebUi(port) {
  const target = await openPage(port, 'chrome://extensions/').catch(() => null);
  if (!target?.webSocketDebuggerUrl) return '';
  const page = await connect(target.webSocketDebuggerUrl);
  let id = '';
  for (let index = 0; index < 20 && !id; index += 1) {
    id = await page.evaluate(`(() => {
      const manager = document.querySelector('extensions-manager');
      const list = manager?.shadowRoot?.querySelector('extensions-item-list');
      const items = [...(list?.shadowRoot?.querySelectorAll('extensions-item') || [])];
      const match = items.find((item) => /adblock extract/i.test(
        item.shadowRoot?.querySelector('#name')?.textContent || '',
      ));
      return match?.id || '';
    })()`).catch(() => '');
    if (!id) await sleep(300);
  }
  page.socket.close();
  await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
  return id;
}

// --- Inspeccion real: el raton y el atajo de verdad -----------------------------
// El modo de inspeccion lo arranca el click en la action de la barra o el atajo
// Alt+Shift+E. Desde CDP no se puede pulsar la barra del navegador, pero el atajo SI:
// es un acelerador global, lo atiende el proceso del navegador ANTES de que el evento
// llegue al renderer, asi que la pagina nunca ve la tecla (la sonda de eventos no
// registra ningun keydown) y sin embargo la extension arranca el modo. Ademas, el comando
// es lo que concede activeTab: sin un gesto real, chrome.tabs.sendMessage responde
// "Cannot access contents of the page" y el content script no se puede ni tocar.
async function shortcutDeInspeccion(page) {
  const tecla = {
    modifiers: 1 | 8, // Alt | Shift
    windowsVirtualKeyCode: 69, // E
    nativeVirtualKeyCode: 69,
    key: 'E',
    code: 'KeyE',
  };
  await page.send('Input.dispatchKeyEvent', { ...tecla, type: 'rawKeyDown', text: 'e', unmodifiedText: 'e' });
  await page.send('Input.dispatchKeyEvent', { ...tecla, type: 'keyUp' });
}

// Click de raton REAL: entra por el pipeline de entrada del navegador, asi que la pagina
// lo recibe con event.isTrusted === true. content.js exige justo eso (una pagina no puede
// elegir las coordenadas ni robarle sus eventos a la propia pagina), y por eso el click no
// se puede simular con dispatchEvent desde la pagina: seria exactamente el caso que el
// codigo tiene que rechazar.
async function clickReal(page, punto) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: punto.x, y: punto.y, button: 'none', buttons: 0 });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: punto.x, y: punto.y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: punto.x, y: punto.y, button: 'left', buttons: 0, clickCount: 1 });
}

// Sonda hasta que la expresion devuelva algo truthy. El arranque del modo espera a que el
// service worker despierte, y uno frio tarda (carga los scripts y recompila las reglas de
// red): un sleep fijo hacia el E2E flaky.
async function esperarEstado(page, expresion, intentos = 60, espera = 250) {
  let ultimo = null;
  for (let index = 0; index < intentos; index += 1) {
    ultimo = await page.evaluate(expresion).catch(() => null);
    if (ultimo) return ultimo;
    await sleep(espera);
  }
  return ultimo;
}

// Recorrido completo de una inspeccion real sobre una pagina con CSP: arranca el modo con
// el atajo de la extension, pasa el raton, prueba el click sintetico (control negativo),
// hace el click de verdad, lee el panel, hace que la pagina vuelva a cumplir su CSP a
// mano y cierra el panel con un click real. Devuelve la medicion cruda; los checks se
// escriben en el llamador porque cada pagina tiene su propio contrato.
async function medirInspeccion(port, { url, idObjetivo }) {
  let target = null;
  let page = null;
  try {
    target = await openPage(port, url);
    page = await connect(target.webSocketDebuggerUrl);
    await page.send('Page.enable');
    await page.send('Log.enable');

    // 1. La pagina cargada y con los cosmeticos ya sincronizados. El atajo lo atiende el
    //    navegador sobre la pestana activa, asi que esa pestana tiene que estar al frente.
    await esperarEstado(page, `document.readyState === 'complete' && Boolean(document.getElementById('${idObjetivo}')) ? 1 : null`);
    await esperarEstado(page, "document.documentElement.getAttribute('data-click-extractor-cosmetic-status') === 'active' ? 1 : null");
    await page.send('Page.bringToFront');
    await sleep(250);

    // 2. Sonda de eventos en la pagina: separa lo confiado de lo sintetico sin tocar nada.
    await page.evaluate(`(() => {
      window.__eventos = [];
      for (const tipo of ['keydown', 'mousemove', 'mousedown', 'mouseup', 'click']) {
        window.addEventListener(tipo, (evento) => {
          window.__eventos.push({
            tipo,
            isTrusted: evento.isTrusted,
            x: evento.clientX,
            y: evento.clientY,
          });
        }, true);
      }
      return true;
    })()`);

    // 3. Arrancar el modo con el atajo de la extension (no con un mensaje inventado).
    const inicio = Date.now();
    await shortcutDeInspeccion(page);
    const armado = await esperarEstado(page, `(() => {
      const overlay = document.getElementById('__click_extractor_overlay__');
      if (!overlay) return null;
      return {
        toast: document.getElementById('__click_extractor_toast__')?.textContent || '',
        estilos: [...document.querySelectorAll('style')].map((nodo) => nodo.id || '(sin id)'),
      };
    })()`, 80);
    const arranque = Date.now() - inicio;

    // 4. Donde va el raton: el centro del elemento, y que hay DEBAJO de ese punto, que es
    //    justo lo que la extension deberia terminar reportando.
    const plan = await page.evaluate(`(() => {
      const nodo = document.getElementById('${idObjetivo}');
      const rect = nodo.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      const bajo = document.elementFromPoint(x, y);
      return {
        x,
        y,
        ancho: Math.round(rect.width),
        alto: Math.round(rect.height),
        bajo: bajo ? bajo.localName + (bajo.id ? '#' + bajo.id : '') : '',
        dentro: Boolean(bajo && bajo.closest('#${idObjetivo}')),
        foco: document.hasFocus(),
      };
    })()`);

    // 5. Hover real: el overlay tiene que seguir al raton y decir que elemento es.
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: plan.x, y: plan.y, button: 'none', buttons: 0 });
    await sleep(200);
    const hover = await page.evaluate(`(() => {
      const overlay = document.getElementById('__click_extractor_overlay__');
      if (!overlay) return null;
      return {
        display: overlay.style.display,
        etiqueta: (overlay.textContent || '').trim(),
        alto: Math.round(parseFloat(overlay.style.height) || 0),
      };
    })()`);

    // 6. Control negativo: el MISMO click, en el MISMO punto y sobre el MISMO elemento,
    //    pero sintetico (isTrusted false). Es lo que haria la pagina si quisiera quedarse
    //    con la inspeccion: si el panel se abriera, el gate de confianza no estaria protegiendo.
    await page.evaluate(`(() => {
      document.getElementById('${idObjetivo}').dispatchEvent(new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        clientX: ${plan.x},
        clientY: ${plan.y},
      }));
      return true;
    })()`);
    await sleep(300);
    const trasSintetico = await page.evaluate("Boolean(document.getElementById('__click_extractor_panel__'))");

    // 7. Click real: entra por el navegador y llega con isTrusted true.
    await clickReal(page, plan);
    await esperarEstado(page, "document.getElementById('__click_extractor_panel__') ? 1 : null", 20, 200);
    await sleep(200);
    const panel = await page.evaluate(`(() => {
      const host = document.getElementById('__click_extractor_panel__');
      if (!host) return { existe: false };
      const root = host.shadowRoot;
      if (!root) return { existe: true, sombra: false };
      const style = root.querySelector('style');
      let hoja = 'sin-nodo';
      let reglas = null;
      try {
        if (!style) hoja = 'sin-nodo';
        else if (!style.sheet) hoja = 'sheet-null';
        else { hoja = 'sheet-ok'; reglas = style.sheet.cssRules.length; }
      } catch (error) { hoja = 'error:' + error.name; }
      const caja = root.querySelector('.panel');
      const boton = root.querySelector('[data-action="close"]');
      const anuncio = document.getElementById('publicidad');
      return {
        existe: true,
        sombra: true,
        hoja,
        reglas,
        titulo: root.querySelector('[data-role="title"]')?.textContent || '',
        resumen: root.querySelector('[data-role="summary"]')?.textContent || '',
        previa: (root.querySelector('[data-role="preview"]')?.textContent || '').split('\\n').slice(0, 5),
        botones: [...root.querySelectorAll('[data-action]')].map((nodo) => nodo.dataset.action),
        fondo: caja ? getComputedStyle(caja).backgroundColor : '',
        borde: boton ? getComputedStyle(boton).borderTopWidth : '',
        fuente: caja ? getComputedStyle(caja).fontSize : '',
        cosmeticos: document.documentElement.getAttribute('data-click-extractor-cosmetic-status') || '',
        anuncio: anuncio ? getComputedStyle(anuncio).display : 'ausente',
      };
    })()`);

    // 8. La pagina vuelve a cumplir su CSP a mano y borra todos sus <style>. El panel
    //    deberia seguir intacto: su CSS vive en el shadow root, no en el documento.
    const trasBorrado = await page.evaluate(`(() => {
      let borrados = 0;
      for (const nodo of document.querySelectorAll('style')) {
        nodo.remove();
        borrados += 1;
      }
      const root = document.getElementById('__click_extractor_panel__')?.shadowRoot;
      const style = root ? root.querySelector('style') : null;
      const caja = root ? root.querySelector('.panel') : null;
      let reglas = null;
      try { reglas = style && style.sheet ? style.sheet.cssRules.length : null; } catch (error) { reglas = 'error'; }
      return {
        borrados,
        panelVivo: Boolean(root),
        reglas,
        fondo: caja ? getComputedStyle(caja).backgroundColor : '',
      };
    })()`);

    // 9. Click real en el boton de cerrar del panel. Antes se comprueba que el panel es de
    //    verdad el elemento que hay bajo ese punto (que no este tapado por nada).
    const cierre = await page.evaluate(`(() => {
      const root = document.getElementById('__click_extractor_panel__')?.shadowRoot;
      const boton = root ? root.querySelector('[data-action="close"]') : null;
      if (!boton) return null;
      const rect = boton.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      const encima = document.elementFromPoint(x, y);
      return {
        x,
        y,
        ancho: Math.round(rect.width),
        alto: Math.round(rect.height),
        encima: encima ? encima.id || encima.localName : '',
      };
    })()`);
    if (cierre) {
      await clickReal(page, cierre);
      await sleep(400);
    }
    const trasCerrar = await page.evaluate(`(() => ({
      panel: Boolean(document.getElementById('__click_extractor_panel__')),
      toast: document.getElementById('__click_extractor_toast__')?.textContent || '',
    }))()`);

    const eventos = await page.evaluate('window.__eventos || []').catch(() => []);
    const errores = page.events
      .filter((evento) => evento.method === 'Runtime.consoleAPICalled' && evento.params?.type === 'error')
      .map((evento) => (evento.params.args || []).map((argumento) => argumento.value ?? argumento.description).join(' '));
    const cargas = page.events
      .filter((evento) => evento.method === 'Log.entryAdded' && evento.params?.entry?.level === 'error')
      .map((evento) => evento.params.entry.text);

    return { armado, arranque, plan, hover, trasSintetico, panel, trasBorrado, cierre, trasCerrar, eventos, errores, cargas };
  } catch (error) {
    return { error: String(error?.message || error) };
  } finally {
    try { page?.socket?.close(); } catch { /* ignore */ }
    if (target?.id) await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
  }
}

async function main() {
  // El preflight va antes de resolver el navegador y de hacer spawn: si la extension no esta
  // donde corresponde, conviene que lo diga en un segundo y no despues de dos minutos de
  // Chrome arrancando.
  const problema = preflight();
  check('el E2E apunta a la extension de adblock/ y esta completa', problema === '', problema || ROOT);
  if (problema) {
    const pendientes = checks.filter((entry) => !entry.ok).length;
    console.log(`\n${checks.length - pendientes}/${checks.length} verificaciones OK`);
    process.exitCode = 1;
    return;
  }

  const browser = resolveBrowser();
  console.log(`Navegador: ${browser}`);
  console.log(`Extension: ${ROOT}`);

  // Servidor local: hace falta una pestaña http(s) real para que el worker resuelva el
  // contexto de ADBLOCK_TOGGLE_SITE (content scripts y tabs no aceptan file://).
  const site = createServer((request, response) => {
    const url = String(request.url);
    if (url.startsWith('/adtest')) {
      // Autotest de las tres capas, en una pagina real: estatico moderno, estatico legacy
      // (clases clasicas de ABP) y anuncio inyectado por JS.
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><title>E2E adtest</title>
        <div id="contenido" class="post">contenido real</div>
        <div id="ad-estatico-moderno" class="ad-container">anuncio moderno</div>
        <div id="ad-estatico-legacy" class="textads adsbox banner_ads adbox">anuncio legacy</div>
        <div id="anfitrion"></div>
        <script>
          setTimeout(() => {
            const node = document.createElement('div');
            node.id = 'ad-dinamico';
            node.className = 'ad-container';
            node.textContent = 'anuncio inyectado';
            document.getElementById('anfitrion').append(node);
          }, 400);
        <\/script>`);
      return;
    }
    if (url.startsWith('/ads')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      // Slot con los selectores builtin: permite comprobar en Chrome real que el CSS
      // cosmetico se aplica (settings + cache compacta + content script, cadena completa).
      response.end('<!doctype html><title>E2E ads</title>'
        + '<div id="contenido" class="post">contenido real</div>'
        + '<div id="publicidad" class="ad-container">anuncio</div>');
      return;
    }
    if (url.startsWith('/csp-none')) {
      // Pagina con CSP que prohibe TODO el CSS inyectado, incluido el nuestro. El bloqueo
      // de red (DNR) no depende del CSS: lo que se pierde es el filtrado cosmetico.
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "style-src 'none'",
      });
      response.end('<!doctype html><title>E2E csp none</title>'
        + '<style nonce="lo-que-sea">.nada { color: red }</style>'
        + '<div id="contenido" class="post">contenido real</div>'
        + '<div id="publicidad" class="ad-container">anuncio</div>');
      return;
    }
    if (url.startsWith('/csp-strict')) {
      // CSP con nonce: la pagina tiene su nonce valido y el nosso no, que es el caso tipico
      // de un sitio serio. Ademas esta pagina borra a mano el <style> que inyecta la
      // extension, para probar el camino de reparacion.
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "style-src 'nonce-abc123'",
      });
      response.end('<!doctype html><title>E2E csp strict</title>'
        + '<style nonce="abc123">.nada { color: red }</style>'
        + '<div id="contenido" class="post">contenido real</div>'
        + '<div id="publicidad" class="ad-container">anuncio</div>'
        + '<script nonce="abc123">'
        + '  setTimeout(() => { document.querySelectorAll("style")'
        + '    .forEach((n) => { if (n.id !== "cero") n.remove(); }); }, 300);'
        + '<\/script>');
      return;
    }
    if (url.startsWith('/inspect')) {
      // Pagina de inspeccion con el CSP mas duro posible (style-src 'none'): prohibe todos
      // los estilos, los de la pagina y los que le inyecte quien sea. Aca se hace una
      // inspeccion de verdad sobre ella: arrancar el modo con el atajo de la extension,
      // pasar el raton, hacer click y abrir el panel, cuyo CSS vive en un shadow root con
      // su propio <style>. Es el escenario que faltaba medir.
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "style-src 'none'",
      });
      response.end('<!doctype html><title>E2E inspect</title>'
        + '<article id="articulo" class="nota">'
        + '<h2>Titulo real</h2>'
        + '<p id="detalle">Cuerpo de la nota que hay que inspeccionar</p>'
        + '</article>'
        + '<div id="publicidad" class="ad-container">anuncio</div>');
      return;
    }
    if (url.startsWith('/war')) {
      // Pagina limpia para medir, desde el contexto de la pagina, que se puede y que no se
      // puede sacar de la extension. Es el vector de fingerprinting: si una pagina puede
      // pedir un recurso de la extension y la respuesta distingue "instalada" de "no
      // instalada", la extension es detectable sin permiso ni cooperacion.
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>E2E war</title><p>fixture local</p>');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>E2E options</title><p>fixture local</p>');
  });
  await new Promise((done) => site.listen(0, '127.0.0.1', done));
  const siteUrl = `http://127.0.0.1:${site.address().port}/`;
  const adsUrl = `${siteUrl}ads`;
  const adTestUrl = `${siteUrl}adtest`;

  const profile = mkdtempSync(join(tmpdir(), 'adblock-extract-e2e-'));
  const chrome = spawn(browser, [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${PORT}`,
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--disable-features=DisableLoadExtensionCommandLineSwitch,Translate,MediaRouter',
    siteUrl,
  ], { stdio: 'ignore' });

  let page;
  try {
    await waitForDevtools(PORT);

    // El id de una extensión desempaquetada depende de la normalización de la ruta de
    // Chrome: se descubre desde los targets y se valida abriendo options.html.
    const candidateIds = new Set();
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const listed = await listTargets(PORT);
      for (const target of listed) {
        const match = String(target.url || '').match(/^chrome-extension:\/\/([a-p]{32})\//);
        if (match) candidateIds.add(match[1]);
      }
      if (listed.some((target) => target.type === 'service_worker'
        && String(target.url || '').endsWith('/background.js'))) break;
      await sleep(500);
    }

    let extensionId = '';
    let optionsTarget = null;
    for (const id of candidateIds) {
      const target = await openPage(PORT, `chrome-extension://${id}/options.html`).catch(() => null);
      if (!target?.webSocketDebuggerUrl) continue;
      const probe = await connect(target.webSocketDebuggerUrl);
      const href = await probe.evaluate('location.href').catch(() => 'chrome-error://');
      probe.socket.close();
      if (!String(href).startsWith('chrome-error')) {
        extensionId = id;
        optionsTarget = target;
        break;
      }
      await fetch(`http://127.0.0.1:${PORT}/json/close/${target.id}`).catch(() => {});
    }
    if (!extensionId) {
      // El service worker puede estar dormido y no listar target: el id sale del WebUI.
      const fromWebUi = await extensionIdFromWebUi(PORT);
      if (fromWebUi) {
        const target = await openPage(PORT, `chrome-extension://${fromWebUi}/options.html`).catch(() => null);
        if (target?.webSocketDebuggerUrl) {
          extensionId = fromWebUi;
          optionsTarget = target;
        }
      }
    }
    check('la extension carga y su pagina de opciones abre', Boolean(extensionId), extensionId || 'sin id');
    if (!extensionId) {
      throw new Error(
        'Ningun target de extension sirvio options.html. Si el navegador ignora '
        + '--load-extension, usar el Chromium de Playwright o un Chrome for Testing (E2E_CHROME).',
      );
    }

    page = await connect(optionsTarget.webSocketDebuggerUrl);
    await page.send('Log.enable');
    await page.send('Page.enable');

    let ready = false;
    for (let index = 0; index < 60 && !ready; index += 1) {
      await sleep(250);
      ready = await page.evaluate(
        "document.readyState === 'complete' && Boolean(document.querySelector('#source-url'))",
      ).catch(() => false);
    }
    check('options.html completa la carga del DOM', ready);

    // 1-2. Render + campos que la UI lee del estado. El estado llega despues del DOM
    // (el worker inicializa en el primer mensaje): se espera a que se rendericen filas.
    for (let index = 0; index < 60; index += 1) {
      const rows = await page.evaluate(
        "document.querySelectorAll('#source-list .source-row').length",
      ).catch(() => 0);
      if (rows > 0) break;
      await sleep(250);
    }
    const snapshot = await page.evaluate(`(() => {
      const text = (selector) => document.querySelector(selector)?.textContent?.trim() || '';
      return {
        sourceCount: text('#source-count'),
        lastAttempt: text('#last-attempt'),
        filterVersion: text('#filter-version'),
        sources: [...document.querySelectorAll('#source-list .source-row')]
          .map((node) => node.textContent.replace(/\\s+/g, ' ').trim()),
        hasForm: Boolean(document.querySelector('#source-url')),
      };
    })()`);

    check('options.html renderiza el formulario de fuentes', snapshot.hasForm);
    check('#source-count muestra el numero de listas activas', /^\d+$/.test(snapshot.sourceCount), snapshot.sourceCount);
    check('#last-attempt renderiza la fecha del ultimo intento', snapshot.lastAttempt.length > 0, snapshot.lastAttempt);
    check(
      '#filter-version renderiza la version de la cache',
      /^[\d.,\s]+$/.test(snapshot.filterVersion),
      snapshot.filterVersion,
    );
    check('#source-list lista las fuentes integradas', snapshot.sources.length >= 3, `${snapshot.sources.length} filas`);
    check(
      'las filas de fuente muestran el estado de descarga (lastSuccess/error)',
      snapshot.sources.some((row) => /actualizada|sin datos descargados/i.test(row)),
      snapshot.sources[0]?.slice(0, 60),
    );

    // 3. ADBLOCK_GET_DIAGNOSTICS: se pide en paralelo (fire-and-forget), hay que esperar.
    const diagnostics = await waitForText(page, '#diagnostics-detail', 'pinnedUpdateHosts');
    check('#diagnostics-detail trae el diagnostico del worker', diagnostics.includes('pinnedUpdateHosts'));
    check('el diagnostico declara la descarga automatica restringida', diagnostics.includes('builtins-only'));
    check('el diagnostico declara los hosts pinneados', diagnostics.includes('"easylist": "easylist.to"'));
    check('el diagnostico trae el conteo real de reglas instaladas', diagnostics.includes('installedRuleCount'));
    check('el diagnostico lista las fuentes con lastSuccess/error', diagnostics.includes('lastSuccess'));

    // 4. Allowlist por la UI. La pausa se siembra por storage porque ADBLOCK_TOGGLE_SITE
    // necesita activeTab (concesion por gesto del usuario al abrir el popup u opciones);
    // una pagina abierta por CDP no la tiene y el worker no ve la URL de la pestaña.
    // Lo que se valida aqui es el contrato real: la UI lista la entrada y su boton dispara
    // ADBLOCK_REMOVE_ALLOWLIST con {domain}.
    const seeded = await page.evaluate(`(async () => {
      const stored = await chrome.storage.local.get('adblockExtract');
      const settings = stored.adblockExtract || {};
      await chrome.storage.local.set({
        adblockExtract: { ...settings, allowlist: ['127.0.0.1'] },
      });
      await new Promise((done) => setTimeout(done, 400));
      const after = await chrome.storage.local.get('adblockExtract');
      // El worker puede tardar en despertar y en reconciliar: se SONDA hasta que el estado
      // refleje la siembra en vez de leer una sola vez tras un tiempo fijo. Con un solo
      // sample el E2E era flaky, y initialize() hace mas trabajo cuanto mas crece el motor.
      let state = null;
      for (let attempt = 0; attempt < 40 && !state?.allowlist?.includes('127.0.0.1'); attempt += 1) {
        await new Promise((done) => setTimeout(done, 200));
        state = (await chrome.runtime.sendMessage({ type: 'ADBLOCK_GET_STATE' })) || null;
      }
      return {
        before: (settings.allowlist || []).length,
        stored: after.adblockExtract?.allowlist,
        state: state?.allowlist,
      };
    })()`);
    console.log('seed allowlist:', JSON.stringify(seeded));
    check('la allowlist se puede sembrar por storage', seeded.state?.includes('127.0.0.1'), JSON.stringify(seeded));

    const listed = await waitForText(page, '#allowlist-list', '127.0.0.1', 20);
    check('la UI lista la excepcion sembrada', listed.includes('127.0.0.1'), listed.slice(0, 60));

    const removed = await page.evaluate(`(async () => {
      const host = '127.0.0.1';
      // El boton dice "Quitar": se busca el que vive en la fila que contiene el host.
      const button = [...document.querySelectorAll('#allowlist-list button')].find((node) => {
        let scope = node;
        for (let depth = 0; depth < 4 && scope; depth += 1, scope = scope.parentElement) {
          if (scope.textContent?.includes(host)) return true;
        }
        return false;
      });
      if (!button) return { ok: false, host, allowlist: [], error: 'sin boton de baja' };
      if (button.disabled) return { ok: false, host, allowlist: [], error: 'boton deshabilitado (controles ocupados)' };
      button.click();
      // La baja recompila DNR: se espera a que el estado quede limpio.
      let allowlist = [];
      for (let index = 0; index < 24; index += 1) {
        await new Promise((done) => setTimeout(done, 250));
        const state = await chrome.runtime.sendMessage({ type: 'ADBLOCK_GET_STATE' });
        allowlist = state?.allowlist || [];
        if (!allowlist.length) break;
      }
      const status = (document.querySelector('#page-status')?.textContent || '').trim();
      return { ok: true, host, allowlist, error: status };
    })()`);
    check(
      'el boton de la UI quita la excepcion (REMOVE_ALLOWLIST con domain)',
      removed.ok && removed.allowlist.length === 0,
      `${removed.host}: ${JSON.stringify(removed.allowlist)} ${removed.error}`,
    );

    // 5. Cosmeticos en Chrome real: el slot con selector builtin debe quedar oculto y el
    //    contenido legitimo intacto. Prueba la cadena completa (settings -> cache compacta ->
    //    content script -> CSS), no solo que la cache tenga reglas.
    const adsTarget = await openPage(PORT, adsUrl);
    const adsPage = await connect(adsTarget.webSocketDebuggerUrl);
    await adsPage.send('Page.enable');
    for (let index = 0; index < 40; index += 1) {
      await sleep(250);
      const applied = await adsPage.evaluate(
        "document.documentElement.getAttribute('data-click-extractor-cosmetic-status') || ''",
      ).catch(() => '');
      if (applied) break;
    }
    const cosmetics = await adsPage.evaluate(`(() => {
      const ad = document.querySelector('#publicidad');
      const post = document.querySelector('#contenido');
      return {
        status: document.documentElement.getAttribute('data-click-extractor-cosmetic-status') || '',
        adDisplay: ad ? getComputedStyle(ad).display : 'ausente',
        postDisplay: post ? getComputedStyle(post).display : 'ausente',
      };
    })()`).catch(() => null);
    adsPage.socket.close();
    await fetch(`http://127.0.0.1:${PORT}/json/close/${adsTarget.id}`).catch(() => {});
    check('el content script activa los cosmeticos en una pagina real', cosmetics?.status === 'active', cosmetics?.status || 'sin estado');
    check('el selector publicitario builtin queda oculto', cosmetics?.adDisplay === 'none', cosmetics?.adDisplay);
    check('el contenido legitimo no se toca', cosmetics?.postDisplay !== 'none', cosmetics?.postDisplay);

    // 5b. Autotest de las tres capas en una pagina real: estatico moderno, estatico legacy
    //     (clases clasicas de ABP) y anuncio inyectado por JS + sonda de red a un host bloqueado.
    const adTarget = await openPage(PORT, adTestUrl);
    const adPage = await connect(adTarget.webSocketDebuggerUrl);
    await adPage.send('Page.enable');
    for (let index = 0; index < 40; index += 1) {
      await sleep(250);
      const ready = await adPage.evaluate(
        // Ambas cosas: cosmeticos activos y el anuncio inyectado por JS ya en el DOM (la
        // sonda de red falla rapido, asi que sin esto se mide antes de los 400 ms).
        "document.documentElement.getAttribute('data-click-extractor-cosmetic-status') === 'active'"
        + " && Boolean(document.querySelector('#ad-dinamico'))",
      ).catch(() => false);
      if (ready) break;
    }
    const adProbe = await adPage.evaluate(`(async () => {
      const display = (id) => {
        const node = document.getElementById(id);
        return node ? getComputedStyle(node).display : 'ausente';
      };
      const network = await new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => resolve('cargada');
        probe.onerror = () => resolve('bloqueada');
        probe.src = 'https://doubleclick.net/e2e-probe.gif?t=' + Date.now();
        setTimeout(() => resolve('timeout'), 6000);
      });
      // Ojo: en una pagina http normal no hay chrome.storage (solo en contextos de la
      // extension), asi que el estado de cosmeticos se lee del atributo del documento.
      return {
        status: document.documentElement.getAttribute('data-click-extractor-cosmetic-status') || '',
        allowlist: 'n/a',
        moderno: display('ad-estatico-moderno'),
        legacy: display('ad-estatico-legacy'),
        dinamico: display('ad-dinamico'),
        contenido: display('contenido'),
        network,
      };
    })()`).catch(() => null);
    adPage.socket.close();
    await fetch(`http://127.0.0.1:${PORT}/json/close/${adTarget.id}`).catch(() => {});
    console.log('autotest:', JSON.stringify(adProbe));
    check('red: un host de la lista base queda bloqueado desde la pagina', adProbe?.network === 'bloqueada', adProbe?.network);
    check('cosmetico: slot estatico moderno oculto', adProbe?.moderno === 'none', adProbe?.moderno);
    check('cosmetico: anuncio inyectado por JS oculto', adProbe?.dinamico === 'none', adProbe?.dinamico);
    check('cosmetico: contenido legitimo intacto', adProbe?.contenido !== 'none', adProbe?.contenido);
    check('cosmetico: clases legacy clasicas (adsbox/adbox/textads/banner_ads) ocultas', adProbe?.legacy === 'none', adProbe?.legacy);

    // 6. Invariante DNR en Chrome real: lo instalado debe ser válido por esquema.

    const dnr = await page.evaluate(`(async () => {
      const rules = await chrome.declarativeNetRequest.getDynamicRules();
      return {
        total: rules.length,
        actions: [...new Set(rules.map((rule) => rule.action?.type))],
        badPatterns: rules.filter((rule) => String(rule.condition?.urlFilter || '').startsWith('||*')).length,
        globalFilters: rules.filter((rule) => /^[*\\s/]+$/.test(String(rule.condition?.urlFilter || 'x'))).length,
        regexRules: rules.filter((rule) => rule.condition?.regexFilter).length,
      };
    })()`);
    check('Chrome instalo las reglas esperadas', dnr.total > 0, `${dnr.total} reglas`);
    check('DNR solo contiene block rules', dnr.actions.every((action) => action === 'block'), dnr.actions.join(','));
    check('ninguna regla instalada usa el patron ||*', dnr.badPatterns === 0, String(dnr.badPatterns));
    check('ninguna regla instalada es un filtro global', dnr.globalFilters === 0, String(dnr.globalFilters));
    check('ninguna regla instalada usa regexFilter', dnr.regexRules === 0, String(dnr.regexRules));

    // 6. Consola y carga limpias.
    const consoleErrors = page.events
      .filter((event) => event.method === 'Runtime.consoleAPICalled' && event.params?.type === 'error')
      .map((event) => (event.params.args || []).map((arg) => arg.value ?? arg.description).join(' '));
    const logProblems = page.events
      .filter((event) => event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error')
      .map((event) => event.params.entry.text);
    check('sin errores de consola en options.html', consoleErrors.length === 0, consoleErrors.join(' | '));
    check('sin errores de carga en options.html', logProblems.length === 0, logProblems.join(' | '));

    // El popup abre la pagina de opciones con chrome.runtime.openOptionsPage(): es el camino
    // real del usuario y hasta ahora solo se probaba options.html abierta a mano. Va al
    // final porque openOptionsPage REUTILIZA la pestaña ya abierta en vez de crear otra, as
    // que hay que cerrar la original para poder observar la nueva.
    try { page?.socket?.close(); } catch { /* ignore */ }
    await fetch(`http://127.0.0.1:${PORT}/json/close/${optionsTarget.id}`).catch(() => {});
    await sleep(400);
    const stillOpen = (await listTargets(PORT)).filter((target) => /options\.html/.test(target.url || ''));
    check('la pestana de opciones se cerro para probar el camino del popup', stillOpen.length === 0, `${stillOpen.length} restantes`);

    const popupTarget = await openPage(PORT, `chrome-extension://${extensionId}/popup.html`)
      .catch(() => null);
    const popupPage = popupTarget?.webSocketDebuggerUrl
      ? await connect(popupTarget.webSocketDebuggerUrl)
      : null;
    let popupReady = false;
    for (let index = 0; index < 40 && !popupReady && popupPage; index += 1) {
      await sleep(250);
      popupReady = await popupPage.evaluate(
        "document.readyState === 'complete' && Boolean(document.querySelector('#manage-filters'))",
      ).catch(() => false);
    }
    check('el popup carga y expone el boton de administrar listas', popupReady);

    if (popupPage) {
      await popupPage.evaluate("document.querySelector('#manage-filters').click(); true").catch(() => false);
      let openedTarget = null;
      for (let index = 0; index < 40 && !openedTarget; index += 1) {
        await sleep(250);
        openedTarget = (await listTargets(PORT))
          .find((target) => /options\.html/.test(target.url || '')) || null;
      }
      check('el popup abre la pagina de opciones con openOptionsPage', Boolean(openedTarget), openedTarget?.url || 'no abrio');
      // El popup no debe reportar error al abrir: si la apertura fallara en silencio, el
      // popup se cerraria sin mensaje y este check es lo unico que lo detecta.
      const popupStatus = await popupPage.evaluate(
        "document.querySelector('#status')?.textContent || ''",
      ).catch(() => '');
      check('el popup no reporta error al abrir la configuracion', !/no se pudo/i.test(popupStatus), popupStatus);
      if (openedTarget?.webSocketDebuggerUrl) {
        const openedPage = await connect(openedTarget.webSocketDebuggerUrl);
        let openedReady = false;
        for (let index = 0; index < 40 && !openedReady; index += 1) {
          await sleep(250);
          openedReady = await openedPage.evaluate(
            "document.readyState === 'complete' && Boolean(document.querySelector('#source-url'))",
          ).catch(() => false);
        }
        check('la pagina abierta desde el popup renderiza el formulario de fuentes', openedReady);
        openedPage.socket.close();
        await fetch(`http://127.0.0.1:${PORT}/json/close/${openedTarget.id}`).catch(() => {});
      }
      popupPage.socket.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${popupTarget.id}`).catch(() => {});
    }

    // --- Superficie alcanzable desde la pagina -----------------------------------
    // Lo que se comprueba: desde una pagina http normal, NADA de la extension se puede
    // leer. Incluye el asset que si esta declarado en web_accessible_resources: con
    // use_dynamic_url su ruta estatica tiene que fallar, porque si respondiera bastaria
    // con pedirla para saber que la extension esta instalada.
    const warTarget = await openPage(PORT, `${siteUrl}war`);
    const warPage = await connect(warTarget.webSocketDebuggerUrl);
    const enumeracion = await warPage.evaluate(`(async () => {
      const base = 'chrome-extension://${extensionId}/';
      const rutas = [
        'assets/click-extract-logo-32.png',
        'assets/click-extract-logo-48.png',
        'assets/click-extract-logo-128.png',
        'manifest.json',
        'adblock.js',
        'options.html',
      ];
      const resultado = {};
      for (const ruta of rutas) {
        const url = base + ruta;
        // Por imagen: el vector real de fingerprinting (naturalWidth > 0 = respondio).
        const comoImagen = await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img.naturalWidth > 0);
          img.onerror = () => resolve(false);
          img.src = url;
          setTimeout(() => resolve(false), 2500);
        });
        // Por fetch: no basta con que no sea una imagen, tampoco se puede leer el texto.
        let comoTexto = false;
        try {
          const respuesta = await fetch(url, { cache: 'no-store' });
          comoTexto = respuesta.ok;
        } catch {
          comoTexto = false;
        }
        resultado[ruta] = { imagen: comoImagen, texto: comoTexto };
      }
      return resultado;
    })()`).catch((error) => ({ error: String(error?.message || error) }));

    for (const [ruta, resultado] of Object.entries(enumeracion || {})) {
      if (ruta === 'error') continue;
      check(`una pagina no puede cargar ${ruta} como imagen`, resultado.imagen === false,
        resultado.imagen ? 'respondio: la pagina podria detectar la extension' : 'no responde');
      check(`una pagina no puede leer ${ruta} como texto`, resultado.texto === false,
        resultado.texto ? 'respondio con contenido' : 'no responde');
    }
    check('la pagina de enumeracion dio resultados y ninguno respondio',
      Boolean(enumeracion && !enumeracion.error && Object.keys(enumeracion).length === 6),
      enumeracion?.error || `${Object.keys(enumeracion || {}).length} rutas medidas`);
    try { warPage.socket.close(); } catch { /* ignore */ }
    await fetch(`http://127.0.0.1:${PORT}/json/close/${warTarget.id}`).catch(() => {});

    // Lo que cada pestaña lee de verdad al construir su CSS cosmetico. El claim era "la
    // cache completa (8 MB)": se mide el payload real de las dos claves que el content
    // script pide, para que el numero quede en evidencia y no en una suposicion.
    const opcionesTarget0 = await openPage(PORT, `chrome-extension://${extensionId}/options.html`);
    if (opcionesTarget0?.webSocketDebuggerUrl) {
      const sizePage = await connect(opcionesTarget0.webSocketDebuggerUrl);
      for (let index = 0; index < 20; index += 1) {
        const listo = await sizePage.evaluate("document.readyState === 'complete'").catch(() => false);
        if (listo) break;
        await sleep(150);
      }
      const tamanos = await sizePage.evaluate(`(async () => {
        const claves = ['adblockExtract', 'adblockExtractCosmetics', 'adblockExtractFilters'];
        const guardado = await chrome.storage.local.get(claves);
        const bytes = (valor) => new TextEncoder().encode(JSON.stringify(valor ?? null)).length;
        const salida = {};
        for (const clave of claves) salida[clave] = bytes(guardado[clave]);
        return salida;
      })()`).catch(() => null);
      const compacto = tamanos?.adblockExtractCosmetics ?? 0;
      const red = tamanos?.adblockExtractFilters ?? 0;
      check('la cache que lee cada pestaña (compacta) es mucho menor que la de red',
        compacto > 0 && compacto < red,
        `cosmeticos ${compacto} B vs red ${red} B`);
      check('la cache cosmetica compacta esta acotada (no crece con las listas)',
        compacto > 0 && compacto <= 2 * 1024 * 1024,
        `${compacto} B (tope del test: 2 MiB)`);
      sizePage.socket.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${opcionesTarget0.id}`).catch(() => {});
    }

    // --- CSP: el CSS inyectado es del documento de la pagina --------------------------
    // El <style> de los cosmeticos lo crea el content script, pero vive en el DOM de la
    // pagina: si la pagina tiene un CSP que no lo permite, el filtrado cosmetico no aplica.
    // Lo que NO puede pasar es que la extension finja que aplica (o se quede en silencio),
    // ni que el panel y la inspeccion dejen de funcionar por ello: el bloqueo de red es DNR
    // y no depende del CSS.
    for (const caso of [
      { ruta: 'csp-none', nombre: "style-src 'none'" },
      { ruta: 'csp-strict', nombre: 'style-src con nonce (y la pagina borra el <style>)' },
    ]) {
      const target = await openPage(PORT, `${siteUrl}${caso.ruta}`);
      const cspPage = await connect(target.webSocketDebuggerUrl);
      let estado = '';
      for (let intento = 0; intento < 30 && !estado; intento += 1) {
        await sleep(200);
        estado = await cspPage.evaluate(
          "document.documentElement.getAttribute('data-click-extractor-cosmetic-status') || ''",
        ).catch(() => '');
      }
      // La pagina con nonce borra sus <style> a mano 300 ms despues de cargar y el content
      // script los vuelve a inyectar por su cuenta (MutationObserver de reparacion, 180 ms de
      // debounce). Medir en cuanto aparece el atributo de estado es una carrera: se puede caer
      // entre el borrado y la reparacion y leer "sin-nodo" con el CSS a punto de volver, que
      // es como fallo esta comprobacion en una corrida con la maquina cargada. Se espera a que
      // la hoja este aplicada, CON TOPE: si la reparacion se rompe, el check sigue cayendo.
      for (let intento = 0; intento < 24; intento += 1) {
        const aplicada = await cspPage.evaluate(
          "(function () { var s = document.getElementById('__adblock_extract_styles__');"
          + ' try { return Boolean(s && s.sheet && s.sheet.cssRules && s.sheet.cssRules.length); }'
          + ' catch (e) { return false; } })()',
        ).catch(() => false);
        if (aplicada) break;
        await sleep(250);
      }
      const medida = await cspPage.evaluate(`(() => {
        const style = document.getElementById('__adblock_extract_styles__');
        let reglas = null;
        let hoja = 'sin-nodo';
        try {
          if (!style) { hoja = 'sin-nodo'; }
          else if (!style.sheet) { hoja = 'sheet-null'; }
          else { hoja = 'sheet-ok'; reglas = style.sheet.cssRules.length; }
        } catch (e) { hoja = 'error:' + e.name; }
        const anuncio = document.getElementById('publicidad');
        return {
          hoja,
          reglas,
          anuncioVisible: anuncio ? getComputedStyle(anuncio).display !== 'none' : null,
          status: document.documentElement.getAttribute('data-click-extractor-cosmetic-status') || '',
        };
      })()`).catch(() => null);
      console.log(`   [csp ${caso.nombre}] ${JSON.stringify(medida)}`);
      // Contrato MEDIDO en Chrome, no supuesto: el <style> que crea el content script vive
      // en el DOM de la pagina pero su CSS no pasa por el style-src de la pagina, asi que un
      // CSP estricto no lo frena. Fijarlo aqui es util: si alguien mueve la inyeccion al
      // contexto de la pagina, estos checks lo cazan.
      check(`con ${caso.nombre} el CSS cosmetico sigue aplicando`,
        medida?.hoja === 'sheet-ok' && Number(medida?.reglas) > 0,
        `hoja=${medida?.hoja} reglas=${medida?.reglas}`);
      check(`con ${caso.nombre} la extension no se declares degradada sin motivo`,
        medida?.status === 'active',
        `status=${medida?.status}`);
      check(`con ${caso.nombre} el anuncio sigue oculto (el bloqueador funciona)`,
        medida?.anuncioVisible === false,
        `anuncioVisible=${medida?.anuncioVisible}`);
      cspPage.socket.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${target.id}`).catch(() => {});
    }

    // --- Inspeccion de verdad sobre una pagina con CSP ----------------------------
    // Lo que faltaba: entrar al modo inspeccion y abrir el panel sobre una pagina que
    // restringe sus estilos. El arranque es real (el atajo Alt+Shift+E lo despacha el
    // navegador, que es lo que concede activeTab) y el raton tambien (Input.dispatchMouseEvent
    // -> event.isTrusted === true). El panel vive en un shadow root con su propio <style>:
    // aca se mide si ese CSS se aplica de verdad contra un CSP hostil, no se razona.
    const inspeccion = await medirInspeccion(PORT, { url: `${siteUrl}inspect`, idObjetivo: 'articulo' });
    console.log('   [inspeccion style-src \'none\']', JSON.stringify(inspeccion));
    const plan = inspeccion?.plan || {};
    const panel = inspeccion?.panel || {};
    const previa = (panel.previa || []).join(' | ');
    const eventosClick = (inspeccion?.eventos || []).filter((evento) => evento.tipo === 'click');

    check('la pagina de inspeccion con CSP se abrio y se pudo medir',
      !inspeccion?.error, inspeccion?.error || 'sin error');
    check('el atajo Alt+Shift+E de la extension arranca el modo inspeccion',
      Boolean(inspeccion?.armado) && /clic en un elemento/i.test(inspeccion?.armado?.toast || ''),
      inspeccion?.armado
        ? `toast="${inspeccion.armado.toast}" en ${inspeccion.arranque} ms (foco=${plan.foco})`
        : 'el modo no arranco');
    check('el raton real marca el elemento que esta bajo el cursor',
      inspeccion?.hover?.display === 'block'
      && plan.dentro === true
      && String(inspeccion?.hover?.etiqueta || '').startsWith(plan.bajo || 'sin-etiqueta'),
      `overlay=${inspeccion?.hover?.display} etiqueta="${inspeccion?.hover?.etiqueta}" bajo=${plan.bajo}`);
    check('un click sintetico de la pagina NO abre el panel',
      inspeccion?.trasSintetico === false
      && Boolean(inspeccion?.armado)
      && eventosClick.some((evento) => evento.isTrusted === false),
      `panelTrasSintetico=${inspeccion?.trasSintetico} (modo armado, click sintetico entregado a la pagina)`);
    check('el click del navegador llega a la pagina como evento confiado',
      eventosClick.filter((evento) => evento.isTrusted === true).length > 0
      && eventosClick.filter((evento) => evento.isTrusted === false).length > 0,
      `${eventosClick.filter((evento) => evento.isTrusted).length} confiados vs `
      + `${eventosClick.filter((evento) => !evento.isTrusted).length} sinteticos en las mismas coordenadas`);
    check('el click confiado abre el panel de inspeccion',
      panel.existe === true && panel.sombra === true && (panel.botones || []).length === 8,
      `sombra=${panel.sombra} botones=${(panel.botones || []).length}`);
    check('el panel identifica el elemento que estaba bajo el cursor',
      plan.dentro === true && panel.titulo === plan.bajo,
      `titulo="${panel.titulo}" bajoElPunto=${plan.bajo}`);
    check('el panel extrae texto, selector y medidas reales del elemento',
      /selector: #articulo/.test(previa)
      && /tag: article/.test(previa)
      && previa.includes(`size: ${plan.ancho} x ${plan.alto}px`)
      && String(panel.resumen || '').includes(`${plan.ancho} × ${plan.alto}px`)
      && previa.includes('Cuerpo de la nota'),
      `resumen="${panel.resumen}" previa="${previa.slice(0, 90)}"`);
    check("con style-src 'none' el CSS del panel se aplica igual (shadow root propio)",
      panel.hoja === 'sheet-ok' && Number(panel.reglas) > 0
      && Boolean(panel.fondo) && panel.fondo !== 'rgba(0, 0, 0, 0)'
      && Number.parseFloat(panel.borde) > 0,
      `hoja=${panel.hoja} reglas=${panel.reglas} fondo=${panel.fondo} borde=${panel.borde} fuente=${panel.fuente}`);
    check('inspeccionar no degrada el estado cosmetico de la pagina',
      panel.cosmeticos === 'active' && panel.anuncio === 'none',
      `status=${panel.cosmeticos} anuncio=${panel.anuncio}`);
    check('el panel responde a un click real y se cierra',
      inspeccion?.trasCerrar?.panel === false
      && /panel cerrado/i.test(inspeccion?.trasCerrar?.toast || '')
      && inspeccion?.cierre?.encima === '__click_extractor_panel__',
      `toast="${inspeccion?.trasCerrar?.toast}" encimaDelBoton=${inspeccion?.cierre?.encima}`);
    check('la inspeccion no deja errores de consola ni de carga en la pagina',
      (inspeccion?.errores || []).length === 0 && (inspeccion?.cargas || []).length === 0,
      [...(inspeccion?.errores || []), ...(inspeccion?.cargas || [])].join(' | '));

    // La misma inspeccion sobre la pagina con CSP de nonce, que ademas borra a mano sus
    // <style>. Ahi la exencion del shadow root se mide contra un sitio que la ataca.
    const inspeccionFuerte = await medirInspeccion(PORT, { url: `${siteUrl}csp-strict`, idObjetivo: 'contenido' });
    console.log('   [inspeccion style-src con nonce] ', JSON.stringify(inspeccionFuerte));
    const panelFuerte = inspeccionFuerte?.panel || {};

    check('la pagina con CSP de nonce se abrio y se pudo medir',
      !inspeccionFuerte?.error, inspeccionFuerte?.error || 'sin error');
    check('con style-src de nonce el modo inspeccion tambien arranca',
      Boolean(inspeccionFuerte?.armado)
      && /clic en un elemento/i.test(inspeccionFuerte?.armado?.toast || ''),
      inspeccionFuerte?.armado
        ? `toast="${inspeccionFuerte.armado.toast}" en ${inspeccionFuerte.arranque} ms`
        : 'el modo no arranco');
    check('el panel se abre y su CSS aplica en la pagina que borra sus <style>',
      panelFuerte.existe === true && panelFuerte.hoja === 'sheet-ok' && Number(panelFuerte.reglas) > 0
      && panelFuerte.fondo !== 'rgba(0, 0, 0, 0)',
      `titulo="${panelFuerte.titulo}" hoja=${panelFuerte.hoja} reglas=${panelFuerte.reglas} fondo=${panelFuerte.fondo}`);
    check('una pagina que vuelve a borrar sus <style> no deja sin CSS al panel',
      Number(inspeccionFuerte?.trasBorrado?.borrados) > 0
      && inspeccionFuerte?.trasBorrado?.panelVivo === true
      && Number(inspeccionFuerte?.trasBorrado?.reglas) > 0
      && inspeccionFuerte?.trasBorrado?.fondo !== 'rgba(0, 0, 0, 0)',
      `estilosBorrados=${inspeccionFuerte?.trasBorrado?.borrados} `
      + `reglasDelPanel=${inspeccionFuerte?.trasBorrado?.reglas} fondo=${inspeccionFuerte?.trasBorrado?.fondo}`);

    // Y del lado de la extension, la via sancionada tiene que seguir funcionando: el
    // content script abre el logo con getURL, y con use_dynamic_url esa URL no es la ruta
    // estatica. Si esto fallara, el panel se quedaria sin logo en silencio.
    // La pestana de opciones se abrio y se cerro antes (el flujo del popup la reutiliza),
    // asi que aqui se abre una propia contra la extension.
    const opcionesTarget = await openPage(PORT, `chrome-extension://${extensionId}/options.html`);
    if (opcionesTarget?.webSocketDebuggerUrl) {
      const warExtensionPage = await connect(opcionesTarget.webSocketDebuggerUrl);
      for (let index = 0; index < 20; index += 1) {
        const listo = await warExtensionPage.evaluate("document.readyState === 'complete'").catch(() => false);
        if (listo) break;
        await sleep(150);
      }
      const viaSancionada = await warExtensionPage.evaluate(`(async () => {
        const estatico = 'chrome-extension://${extensionId}/assets/click-extract-logo-32.png';
        const dinamica = chrome.runtime.getURL('assets/click-extract-logo-32.png');
        let cargada = false;
        try {
          const respuesta = await fetch(dinamica, { cache: 'no-store' });
          const blob = await respuesta.blob();
          cargada = respuesta.ok && blob.size > 0;
        } catch {
          cargada = false;
        }
        return { esDistinta: dinamica !== estatico, cargada };
      })()`).catch(() => null);
      check('getURL devuelve una URL dinamica, no la ruta estatica',
        Boolean(viaSancionada?.esDistinta), viaSancionada ? '' : 'no se pudo evaluar');
      check('la propia extension si puede cargar el logo por getURL',
        viaSancionada?.cargada === true, viaSancionada ? '' : 'la URL dinamica no respondio');
      warExtensionPage.socket.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${opcionesTarget.id}`).catch(() => {});
    } else {
      check('se encontro la pagina de la extension para probar getURL', false, 'no se pudo abrir options.html');
    }
  } finally {
    try { page?.socket?.close(); } catch { /* ignore */ }
    site.close();
    if (!KEEP_OPEN) {
      chrome.kill();
      await sleep(600);
      // Chrome sigue soltando handles en Windows: el perfil se borra best-effort.
      for (let index = 0; index < 3; index += 1) {
        try {
          rmSync(profile, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
          break;
        } catch {
          await sleep(400);
        }
      }
    } else {
      console.log(`\nNavegador queda abierto (perfil ${profile}, puerto ${PORT}).`);
    }
  }

  const failed = checks.filter((entry) => !entry.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} verificaciones OK`);
  if (failed.length) {
    console.log('FALLAS:');
    for (const entry of failed) console.log(` - ${entry.name}${entry.detail ? ` -> ${entry.detail}` : ''}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('E2E fallo:', error.message);
  process.exitCode = 1;
});
