/**
 * Lectura y modificación de la página que el usuario está mirando.
 *
 * `PAGE_INSPECT_FN` y `PAGE_APPLY_FN` son funciones **autocontenidas**: se
 * inyectan con `chrome.scripting.executeScript`, que las serializa y las corre en
 * la página, así que no pueden cerrar nada del módulo.
 *
 * Los `target` de las operaciones no son selectores CSS sino ids que asigna el
 * snapshot (`p1`, `p2`…) en `data-openher-id`. Sobreviven a que la página cambie
 * de clases y le impiden al modelo escribir selectores.
 *
 * Deshacer: cada cambio guarda su valor anterior en atributos `data-openher-prev-*`
 * y los nodos removidos quedan guardados tras un marcador. Todo vive en el DOM
 * (no en el mundo aislado, que no sobrevive entre inyecciones), así que `revert`
 * funciona aunque el service worker se reinicie.
 *
 * Antes de aplicar, la app ya validó cada operación; esta capa vuelve a
 * validar el conjunto y aplica sólo lo que reconoce.
 */

export const MAX_CSS_CHARS = 6_000;
export const MAX_HTML_CHARS = 4_000;
export const MAX_TEXT_CHARS = 2_000;
export const MAX_STYLE_PROPERTIES = 12;
export const MAX_BATCH = 25;

const PREV_STYLE = 'data-openher-prev-style';
const PREV_CLASS = 'data-openher-prev-class';
const PREV_TEXT = 'data-openher-prev-text';
const PREV_ATTR = 'data-openher-prev-attr-';
const STYLE_TAG_ATTR = 'data-openher-style';
const MARKER_ATTR = 'data-openher-marker';
const HIDDEN_CLASS = 'openher-hidden';

const TARGET_RE = /^p\d{1,6}$/;
const CSS_PROPERTY_RE = /^-?[a-zA-Z][a-zA-Z0-9-]{0,40}$/;
const CLASS_RE = /^-?[A-Za-z_][\w-]{0,60}$/;
const ATTR_NAME_RE = /^[a-zA-Z][a-zA-Z0-9-]{0,40}$/;
const DANGEROUS_VALUE_RE = /(javascript:|vbscript:|expression\s*\(|behavior\s*:|-moz-binding)/i;

const INTERESTING_TAGS = new Set([
  'a', 'button', 'input', 'select', 'textarea', 'img', 'video', 'canvas', 'svg', 'picture',
  'form', 'nav', 'header', 'footer', 'main', 'aside', 'section', 'article', 'h1', 'h2', 'h3',
  'h4', 'table', 'ul', 'ol', 'dialog', 'label', 'summary',
]);

/**
 * ¿Tenemos permiso para tocar esta URL?
 *
 * `activeTab` alcanza mientras el usuario no navegue, pero se pierde al cambiar de
 * pestaña o al recargar: si el chat está abierto y el usuario navega, las tools
 * dejan de poder actuar. Por eso hay permiso **por sitio** (`optional_host_
 * permissions`), que Chrome concede con su cartelón de "leer y cambiar datos".
 * Es el mismo modelo que usan las extensiones de Google/OpenAI.
 *
 * Nunca pide permiso para la app del chat ni para páginas que Chrome no deja
 * tocar (chrome://, la Web Store): ahí no hay nada que conceder.
 */
export function sitePermission(origin) {
  if (typeof origin !== 'string' || origin === '') return null;
  if (origin.startsWith('chrome-extension://')) return null;
  if (!/^https?:\/\//.test(origin)) return null;
  return `${origin}/*`;
}

/** El patrón que cubre cualquier sitio http(s). */
export const ALL_SITES_PATTERN = '<all_urls>';

/**
 * Acceso total declarado en el manifest, sin cartelón de Chrome.
 *
 * Es el modo por defecto pedido explícitamente: la extensión declara
 * `<all_urls>` en `host_permissions`, así que Chrome concede el acceso al
 * instalarla y nunca vuelve a preguntar por un sitio.
 *
 * El interruptor `openherGlobalAccess` (Configuración → hoja *Contexto*) lo
 * apaga: en ese caso se vuelve al permiso **por sitio**, con el cartelón de
 * "leer y cambiar datos" de cada dominio. Es un commitment real: con el modo
 * total, el código inyectado corre en todas las páginas donde abras el chat.
 */
export const DEFAULT_GLOBAL_ACCESS = true;

/** ¿Sigue el modo de acceso total? Se lee de `storage.local` en el worker. */
export async function isGlobalAccessEnabled() {
  const stored = await chrome.storage.local.get({ openherGlobalAccess: DEFAULT_GLOBAL_ACCESS });
  return stored?.openherGlobalAccess !== false;
}

export function hasSiteAccess(patterns) {
  if (!Array.isArray(patterns)) return false;
  return patterns.includes(ALL_SITES_PATTERN) || patterns.some((pattern) => pattern === '*://*/*');
}

/** Snapshot + detalle opcional de un elemento. Los límites van en el número: la función se serializa. */
export const PAGE_INSPECT_FN = (input) => {
  // Las constantes van dentro a propósito: la función se serializa y no puede
  // cerrar nada del módulo (en la página eso sería un ReferenceError).
  const TARGET_RE = /^p\d{1,6}$/;
  const MAX_DETAIL_HTML = 6_000;
  const MAX_TEXT = 4_000;
  const INTERESTING_TAGS = new Set([
    'a', 'button', 'input', 'select', 'textarea', 'img', 'video', 'canvas', 'svg', 'picture',
    'form', 'nav', 'header', 'footer', 'main', 'aside', 'section', 'article', 'h1', 'h2', 'h3',
    'h4', 'table', 'ul', 'ol', 'dialog', 'label', 'summary',
  ]);
  const options = input !== null && typeof input === 'object' ? input : {};
  const MAX_ELEMENTS = 250;
  const max = Math.min(Math.max(Number(options.maxElements) || 0 || MAX_ELEMENTS, 20), 400);
  const seen = new Set();

  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.02;
  };

  const ownText = (el) => {
    let text = '';
    for (const node of el.childNodes) {
      if (node.nodeType === 3) text += node.nodeValue ?? '';
    }
    return text.replace(/\s+/g, ' ').trim().slice(0, 80);
  };

  const shortPath = (el) => {
    const parts = [];
    let node = el;
    let depth = 0;
    while (node !== null && node !== document.body && node.parentElement !== null && depth < 3) {
      const tag = node.tagName.toLowerCase();
      const cls = typeof node.className === 'string' && node.className.trim() !== ''
        ? `.${node.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
      parts.unshift(`${tag}${cls}`);
      node = node.parentElement;
      depth += 1;
    }
    return `body>${parts.join('>')}`;
  };

  const describe = (el) => {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const hint = el.getAttribute('href') ?? el.getAttribute('alt') ?? el.getAttribute('placeholder') ?? el.getAttribute('aria-label') ?? null;
    return {
      id: el.getAttribute('data-openher-id') ?? '',
      tag: el.tagName.toLowerCase(),
      text: ownText(el),
      box: [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)],
      path: shortPath(el),
      hint: typeof hint === 'string' ? hint.slice(0, 80) : null,
      style: {
        color: cs.color,
        background: cs.backgroundColor,
        font: `${cs.fontSize} ${cs.fontFamily.split(',')[0]}`,
        border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
      },
    };
  };

  const elements = [];
  /**
   * Raíz del recorrido.
   *
   * `options.within` acota el mapa a un contenedor (por id del snapshot). El
   * problema que resuelve: con 250 elementos de tope, el mapa entero se llena en
   * orden de documento y en YouTube la barra lateral se come el lugar donde
   * estaba el video. Con `within` el modelo mapea sólo lo que le interesa.
   */
  const queryDeep = (root, sel) => {
    const direct = root.querySelector(sel);
    if (direct !== null) return direct;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) {
        const found = queryDeep(node.shadowRoot, sel);
        if (found !== null) return found;
      }
      node = walker.nextNode();
    }
    return null;
  };

  const collect = (root) => {
    const walkChildren = (node, depth) => {
      if (elements.length >= max || depth > 14) return;
      for (const child of node.children ?? []) {
        if (elements.length >= max) return;
        if (child.nodeType !== 1) continue;
        if (child.hasAttribute('data-openher-style')) continue;
        // Subárboles invisibles no aportan nada y son la mitad del trabajo.
        if (isVisible(child) === false) continue;
        const text = ownText(child);
        if (text !== '' || INTERESTING_TAGS.has(child.tagName.toLowerCase())) {
          if (child.dataset.openherId === undefined) {
            child.dataset.openherId = `p${elements.length + 1}`;
          }
          elements.push(describe(child));
        }
        walkChildren(child, depth + 1);
        // Muchas webs (YouTube, Gmail, Web Components) montan casi todo dentro de
        // shadow roots: sin esto el mapa llega casi vacío.
        if (child.shadowRoot !== null) walkChildren(child.shadowRoot, depth + 1);
      }
    };
    if (root !== null) walkChildren(root, 0);
  };

  // `within` inválido o muerto: se cae al documento entero en vez de devolver
  // un mapa vacío, que el modelo lee como "la página no tiene nada".
  let scope = null;
  let withinMissing = false;
  if (typeof options.within === 'string' && options.within !== '' && TARGET_RE.test(options.within)) {
    scope = queryDeep(document, `[data-openher-id="${options.within}"]`);
    if (scope === null) withinMissing = true;
  }
  collect(scope === null ? document.body : scope);

  /**
   * Ordena por "accionable": primero lo que se puede tocar.
   *
   * En orden de documento el modelo lee 250 nodos antes de llegar al botón. Esto
   * no cambia el contenido, sólo el orden de la lista, y es lo que hace que el
   * mapa truncado deje de ser un problema en la práctica.
   */
  const ACTION_RANK = { button: 0, a: 0, input: 0, select: 0, textarea: 0, summary: 1, label: 1, option: 1, h1: 1, h2: 1, h3: 2, nav: 3, header: 3, main: 3, section: 3, form: 2, img: 4, video: 4, canvas: 4, img: 4 };
  const rankOf = (element) => {
    const rank = ACTION_RANK[element.tag];
    return rank === undefined ? 5 : rank;
  };
  const ordered = elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => rankOf(a.element) - rankOf(b.element) || a.index - b.index)
    .map((entry) => entry.element);

  let text = (document.body === null ? '' : document.body.innerText ?? '').replace(/\s+/g, ' ').trim();
  const truncated = text.length > MAX_TEXT || elements.length >= max;
  text = text.slice(0, MAX_TEXT);

  let detail = null;
  if (typeof options.target === 'string' && TARGET_RE.test(options.target)) {
    // Igual que en apply: el id puede vivir dentro de un shadow root.
    const queryDeep = (root, sel) => {
      const direct = root.querySelector(sel);
      if (direct !== null) return direct;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      while (node !== null) {
        if (node.shadowRoot !== null) {
          const found = queryDeep(node.shadowRoot, sel);
          if (found !== null) return found;
        }
        node = walker.nextNode();
      }
      return null;
    };
    const el = queryDeep(document, `[data-openher-id="${options.target}"]`);
    if (el !== null) {
      const cs = getComputedStyle(el);
      const styles = {};
      for (const name of ['display', 'position', 'color', 'background-color', 'font-size', 'font-weight', 'font-family', 'border-radius', 'padding', 'margin', 'width', 'height', 'opacity', 'z-index', 'grid-template-columns', 'flex-direction']) {
        styles[name] = cs.getPropertyValue(name);
      }
      detail = {
        id: options.target,
        html: (el.outerHTML ?? '').slice(0, MAX_DETAIL_HTML),
        styles,
        children: el.children.length,
      };
    }
  }

  return {
    url: location.href,
    title: document.title,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    scroll: [Math.round(window.scrollX), Math.round(window.scrollY)],
    text,
    // El mapa viene ordenado por accionabilidad (el `index` es el orden real
    // del documento, y `describe()` ya lo guarda en `path`).
    elements: ordered,
    truncated,
    detail,
    // Para que el chat sepa POR QUÉ el mapa vino incompleto y no repita igual.
    ...(withinMissing === true ? { withinMissing: true } : {}),
    ...(scope !== null ? { within: options.within } : {}),
  };
};

/** Aplica operaciones ya validadas (o las sanea aquí) y devuelve el log. */
export const PAGE_APPLY_FN = (input) => {
  // Igual que en la inspección: las constantes viven dentro porque la función
  // se serializa y corre en la página del usuario.
  const PREV_STYLE = 'data-openher-prev-style';
  const PREV_CLASS = 'data-openher-prev-class';
  const PREV_TEXT = 'data-openher-prev-text';
  const PREV_ATTR = 'data-openher-prev-attr-';
  const STYLE_TAG_ATTR = 'data-openher-style';
  const MARKER_ATTR = 'data-openher-marker';
  const HIDDEN_CLASS = 'openher-hidden';
  const TARGET_RE = /^p\d{1,6}$/;
  const CSS_PROPERTY_RE = /^-?[a-zA-Z][a-zA-Z0-9-]{0,40}$/;
  const CLASS_RE = /^-?[A-Za-z_][\w-]{0,60}$/;
  const ATTR_NAME_RE = /^[a-zA-Z][a-zA-Z0-9-]{0,40}$/;
  const DANGEROUS_VALUE_RE = /(javascript:|vbscript:|expression\s*\(|behavior\s*:|-moz-binding)/i;
  const MAX_BATCH_OPS = 25;
  const MAX_CSS = 6_000;
  const MAX_HTML = 4_000;
  const MAX_TEXT_OP = 2_000;
  const MAX_STYLE_PROPS = 12;
  const MISSING = '\u0000';
  /**
   * Historial por lote: en qué tanda se guardó el estado previo de cada elemento.
   *
   * Sin esto `revert` deshace TODO de golpe (que es lo que hacía, aunque el chat
   * lo anunciara como "deshacer la última tanda"), y no hay forma de volver atrás
   * de dos pasos: el segundo error del agente era irreversible.
   *
   * Es una LISTA por elemento, no un número: si algo se oculta en la tanda 1, se
   * muestra en la 2 y se oculta otra vez en la 3, el estado previo original se
   * guardó una sola vez (no se pisa) y pertenece a las tres. Deshacer la tanda 3
   * lo devuelve al estado previo al 1, no al del 2: es la mejor aproximación sin
   * guardar una copia del DOM por tanda, y en la práctica es lo que quiere
   * quien deshace "los últimos pasos".
   */
  const PREV_BATCH = 'data-openher-prev-batch';

  const ops = Array.isArray(input?.ops) ? input.ops : [];
  const log = [];
  let applied = 0;
  /** Número de esta tanda. El contador vive en la página: sobrevive al worker. */
  const batch = (window.__openherBatch = (window.__openherBatch ?? 0) + 1);

  const batchesOf = (el) =>
    (el.getAttribute(PREV_BATCH) ?? '')
      .split(',')
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0);

  /** ¿Toca esta tanda lo que este elemento tiene guardado? */
  const inRange = (el) => {
    const mine = batchesOf(el);
    if (mine.length === 0) return false;
    if (revertSteps === 0) return true;
    return mine.some((value) => value >= currentBatch - revertSteps + 1 && value <= currentBatch);
  };

  /** Al revertir una tanda, se saca del historial del elemento. */
  const forgetBatch = (el) => {
    const mine = batchesOf(el);
    const left = revertSteps === 0 ? [] : mine.filter((value) => value < currentBatch - revertSteps + 1);
    if (left.length === 0) el.removeAttribute(PREV_BATCH);
    else el.setAttribute(PREV_BATCH, left.join(','));
  };

  const remember = (el, attribute, value) => {
    // El lote se anota siempre, aunque el estado previo ya estuviera guardado:
    // así el revert por tanda sabe que a este elemento lo tocó esta tanda.
    const mine = batchesOf(el);
    if (mine.includes(batch) === false) mine.push(batch);
    el.setAttribute(PREV_BATCH, mine.join(','));
    if (el.getAttribute(attribute) !== null) return;
    el.setAttribute(attribute, value);
  };

  /** Igual que `remember`, pero para nodos que no son elementos con atributo. */
  const markBatch = (el) => {
    if (el === null) return;
    const mine = batchesOf(el);
    if (mine.includes(batch) === false) mine.push(batch);
    el.setAttribute(PREV_BATCH, mine.join(','));
  };

  /**
   * Tope de lotes que se pueden deshacer de una vez.
   *
   * `revert` sin `steps` mantiene su significado original: deshace todo lo hecho
   * en esta página (es lo seguro, y lo que el botón ↩ del panel espera). Con
   * `steps` se deshacen los últimos N, que es lo que hace falta cuando el agente
   * se equivocó dos veces seguidas.
   */
  const revertSteps = (() => {
    const raw = ops.find((op) => op !== null && typeof op === 'object' && op.op === 'revert');
    const value = Number(raw?.steps);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.min(20, Math.floor(value));
  })();
  const currentBatch = revertSteps === 0 ? Number.POSITIVE_INFINITY : (window.__openherBatch ?? 0) - revertSteps + 1;

  const find = (target) => {
    if (typeof target !== 'string' || !TARGET_RE.test(target)) return null;
    return queryDeep(document, `[data-openher-id="${target}"]`);
  };

  /**
   * Atraviesa shadow roots abiertos. El snapshot los recorre al mapear pero la
   * búsqueda plana no: sin esto, todo lo que vive adentro (YouTube/Polymer) se
   * inspecciona pero `page_edit` responde "no está en la página" siempre.
   */
  const queryDeep = (root, sel) => {
    const direct = root.querySelector(sel);
    if (direct !== null) return direct;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) {
        const found = queryDeep(node.shadowRoot, sel);
        if (found !== null) return found;
      }
      node = walker.nextNode();
    }
    return null;
  };

  const queryAllDeep = (root, sel, out = []) => {
    root.querySelectorAll(sel).forEach((el) => out.push(el));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) queryAllDeep(node.shadowRoot, sel, out);
      node = walker.nextNode();
    }
    return out;
  };

  const rememberClass = (el) => {
    remember(el, PREV_CLASS, el.getAttribute('class') ?? '');
  };

  const sheet = () => {
    let tag = document.querySelector(`style[${STYLE_TAG_ATTR}]`);
    if (tag === null) {
      tag = document.createElement('style');
      tag.setAttribute(STYLE_TAG_ATTR, '1');
      document.head.append(tag);
    }
    return tag;
  };

  for (const op of ops.slice(0, MAX_BATCH_OPS)) {
    if (op === null || typeof op !== 'object') continue;
    const kind = op.op;

    if (kind === 'revert') {
      const hidden = queryAllDeep(document, `.${HIDDEN_CLASS}`);
      for (const el of hidden) {
        if (inRange(el) === false) continue;
        el.classList.remove(HIDDEN_CLASS);
        if (el.getAttribute(PREV_CLASS) !== null) {
          const previous = el.getAttribute(PREV_CLASS) ?? '';
          el.setAttribute('class', previous);
          el.removeAttribute(PREV_CLASS);
        }
        forgetBatch(el);
      }
      for (const tag of queryAllDeep(document, `style[${STYLE_TAG_ATTR}]`)) {
        if (inRange(tag) === false) continue;
        tag.remove();
      }
      for (const el of queryAllDeep(document, `[${PREV_STYLE}]`)) {
        if (inRange(el) === false) continue;
        const previous = el.getAttribute(PREV_STYLE) ?? '';
        el.setAttribute('style', previous);
        el.removeAttribute(PREV_STYLE);
        forgetBatch(el);
      }
      for (const el of queryAllDeep(document, `[${PREV_CLASS}]`)) {
        if (inRange(el) === false) continue;
        el.setAttribute('class', el.getAttribute(PREV_CLASS) ?? '');
        el.removeAttribute(PREV_CLASS);
        forgetBatch(el);
      }
      for (const el of queryAllDeep(document, `[${PREV_TEXT}]`)) {
        if (inRange(el) === false) continue;
        el.innerHTML = el.getAttribute(PREV_TEXT) ?? '';
        el.removeAttribute(PREV_TEXT);
        forgetBatch(el);
      }
      for (const el of queryAllDeep(document, '[data-openher-prev-attr]')) {
        if (inRange(el) === false) continue;
        for (const attribute of Array.from(el.attributes)) {
          if (!attribute.name.startsWith('data-openher-prev-attr-')) continue;
          const original = attribute.name.slice('data-openher-prev-attr-'.length);
          const missing = attribute.value === '\u0000' ? true : false;
          if (missing) el.removeAttribute(original);
          else el.setAttribute(original, attribute.value);
          el.removeAttribute(attribute.name);
        }
        forgetBatch(el);
      }
      for (const marker of queryAllDeep(document, `[${MARKER_ATTR}]`)) {
        if (inRange(marker) === false) continue;
        const parked = marker.nextElementSibling;
        if (parked !== null && parked.hasAttribute('data-openher-parked')) {
          marker.replaceWith(parked);
        }
        marker.remove();
      }
      for (const el of queryAllDeep(document, '[data-openher-parked]')) {
        if (inRange(el) === false) continue;
        el.remove();
      }
      for (const el of queryAllDeep(document, '[data-openher-id]')) el.removeAttribute('data-openher-id');
      applied += 1;
      log.push(revertSteps === 0 ? 'revert: se deshizo todo lo aplicado en esta página' : `revert: se deshizaron las últimas ${revertSteps} tanda(s)`);
      break;
    }

    if (kind === 'css') {
      const css = typeof op.css === 'string' ? op.css : '';
      if (css === '' || css.length > MAX_CSS || DANGEROUS_VALUE_RE.test(css)) {
        log.push('css: rechazada');
        continue;
      }
      const tag = sheet();
      // El CSS global es una hoja compartida: sin marcar el lote, un
      // `revert steps` no sabría qué parte del texto es de esta tanda.
      markBatch(tag);
      tag.textContent += `${css.replace(/@(import|charset)/gi, '/* bloqueado */')}\n`;
      applied += 1;
      log.push(`css: +${css.length} caracteres`);
      continue;
    }

    if (kind === 'dark') {
      const existing = document.querySelector(`style[${STYLE_TAG_ATTR}="dark"]`);
      if (op.enabled === true) {
        if (existing === null) {
          const tag = document.createElement('style');
          tag.setAttribute(STYLE_TAG_ATTR, 'dark');
          tag.textContent = [
            'html{background-color:#111!important;color-scheme:dark}',
            'html{filter:invert(1) hue-rotate(180deg)}',
            'img,video,picture,canvas,svg,iframe,[style*="background-image"]{filter:invert(1) hue-rotate(180deg)}',
          ].join('\n');
          // Sin el lote, un `revert steps` posterior no loSacaría.
          markBatch(tag);
          document.head.append(tag);
        }
        applied += 1;
        log.push('dark: modo oscuro activado');
      } else if (existing !== null) {
        existing.remove();
        applied += 1;
        log.push('dark: modo oscuro desactivado');
      }
      continue;
    }

    const el = find(op.target);
    if (el === null) {
      log.push(`${kind} ${String(op.target)}: el elemento no está en la página (volvé a inspeccionar)`);
      continue;
    }

    if (kind === 'hide' || kind === 'show') {
      rememberClass(el);
      if (kind === 'hide') {
        el.style.setProperty('display', 'none', 'important');
        el.classList.add(HIDDEN_CLASS);
        applied += 1;
        log.push(`${op.target}: oculto`);
      } else {
        el.style.removeProperty('display');
        el.classList.remove(HIDDEN_CLASS);
        el.setAttribute('class', el.getAttribute(PREV_CLASS) ?? '');
        el.removeAttribute(PREV_CLASS);
        applied += 1;
        log.push(`${op.target}: visible`);
      }
      continue;
    }

    if (kind === 'remove') {
      const marker = document.createComment('openher');
      marker.setAttribute(MARKER_ATTR, '1');
      // El lote se anota en el marcador y en el elemento estacionado: los dos
      // hacen falta para que `revert steps` sepa qué va a reponer.
      markBatch(marker);
      el.replaceWith(marker);
      el.setAttribute('data-openher-parked', '1');
      markBatch(el);
      marker.after(el);
      applied += 1;
      log.push(`${op.target}: quitado de la página (deshacible)`);
      continue;
    }

    if (kind === 'style') {
      const styles = op.styles !== null && typeof op.styles === 'object' ? op.styles : {};
      const entries = Object.entries(styles).slice(0, MAX_STYLE_PROPS);
      if (entries.length === 0) {
        log.push(`${op.target}: style sin propiedades`);
        continue;
      }
      remember(el, PREV_STYLE, el.getAttribute('style') ?? '');
      for (const [property, value] of entries) {
        if (!CSS_PROPERTY_RE.test(property)) continue;
        if (typeof value !== 'string' || value.length > 200 || DANGEROUS_VALUE_RE.test(value)) continue;
        el.style.setProperty(property, value);
      }
      applied += 1;
      log.push(`${op.target}: estilos aplicados (${Object.keys(styles).join(', ')})`);
      continue;
    }

    if (kind === 'class') {
      rememberClass(el);
      const add = Array.isArray(op.add) ? op.add : [];
      const remove = Array.isArray(op.remove) ? op.remove : [];
      for (const item of remove) {
        if (typeof item === 'string' && CLASS_RE.test(item)) el.classList.remove(item);
      }
      for (const item of add) {
        if (typeof item === 'string' && CLASS_RE.test(item)) el.classList.add(item);
      }
      applied += 1;
      log.push(`${op.target}: clases +${add.length}/-${remove.length}`);
      continue;
    }

    if (kind === 'text') {
      if (typeof op.text !== 'string' || op.text.length > MAX_TEXT_OP) {
        log.push(`${op.target}: text inválido`);
        continue;
      }
      remember(el, PREV_TEXT, el.innerHTML);
      el.textContent = op.text;
      applied += 1;
      log.push(`${op.target}: texto reemplazado`);
      continue;
    }

    if (kind === 'attr') {
      if (typeof op.name !== 'string' || !ATTR_NAME_RE.test(op.name) || op.name.toLowerCase().startsWith('on')) {
        log.push(`${op.target}: atributo inválido`);
        continue;
      }
      remember(el, `${PREV_ATTR}${op.name}`, el.getAttribute(op.name) ?? '\u0000');
      if (op.value === null) el.removeAttribute(op.name);
      else if (typeof op.value === 'string' && op.value.length <= 500 && !DANGEROUS_VALUE_RE.test(op.value)) {
        el.setAttribute(op.name, op.value);
      } else {
        log.push(`${op.target}: valor de atributo inválido`);
        continue;
      }
      applied += 1;
      log.push(`${op.target}: atributo ${op.name}`);
      continue;
    }

    if (kind === 'insert') {
      const html = typeof op.html === 'string' ? op.html : '';
      const position = op.position;
      if (html === '' || html.length > MAX_HTML) {
        log.push(`${op.target}: html inválido`);
        continue;
      }
      const template = document.createElement('template');
      template.innerHTML = html.replace(/<\s*(script|iframe|object|embed|link|meta)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
        .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|src|formaction)\s*=\s*("|')?\s*(javascript|vbscript|data:text\/html)/gi, '$1="#"');
      const nodes = Array.from(template.content.childNodes);
      if (position === 'before') el.before(...nodes);
      else if (position === 'after') el.after(...nodes);
      else if (position === 'prepend') el.prepend(...nodes);
      else el.append(...nodes);
      applied += 1;
      log.push(`${op.target}: ${nodes.length} nodo(s) ${String(position)}`);
      continue;
    }

    log.push(`${String(kind)}: operación desconocida`);
  }

  return {
    applied,
    log,
    canRevert: queryAllDeep(document, '[data-openher-prev-style],[data-openher-prev-class],[data-openher-prev-text],[data-openher-parked],style[data-openher-style]').length > 0,
  };
};

/** Selector de "esta página tiene cambios de OpenHer". La misma fuente que `canRevert`. */
export const OPENHER_CHANGES_SELECTOR =
  '[data-openher-prev-style],[data-openher-prev-class],[data-openher-prev-text],[data-openher-parked],style[data-openher-style]';

/**
 * `OPENHER_BADGE_FN`: el botón chiquito de "volvé a como estaba" que aparece en
 * la propia página cuando el chat le cambió algo.
 *
 * Va en un **shadow root cerrado** por tres razones concretas, no por moda:
 *   1. el CSS de la página no lo puede alcanzar ni romper (muchos sitios tienen
 *      reglas globales que pisarían `button`);
 *   2. el JS de la página no lo encuentra con `querySelector`, así que no lo
 *      puede usar para detectar la extensión ni clonarlo;
 *   3. `all: initial` lo deja con los valores del navegador, y después se
 *      declara sólo lo que se quiere.
 *
 * Es idempotente: si ya existe, sólo actualiza la visibilidad. Y **no decide**
 * si hay cambios: los pregunta al DOM con el mismo selector que usa `canRevert`,
 * que es la única fuente de verdad (nada de llevar una cuenta aparte que pueda
 * desfasarse).
 *
 * El clic no deshace nada por su cuenta: avisa al worker, que corre el mismo
 * `revert` que usa el chat. Así el botón y la tool no pueden divergir.
 */
export const OPENHER_BADGE_FN = () => {
  const HOST_ID = 'openher-restore-badge';
  const SELECTOR =
    '[data-openher-prev-style],[data-openher-prev-class],[data-openher-prev-text],[data-openher-parked],style[data-openher-style]';

  const hasChanges = () => {
    try {
      if (document.querySelector(SELECTOR) !== null) return true;
      // Los shadow roots abiertos guardan los marcadores adentro.
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (node.shadowRoot?.querySelector(SELECTOR) != null) return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  let host = document.getElementById(HOST_ID);
  if (host === null) {
    if (!hasChanges()) return { shown: false };
    host = document.createElement('div');
    host.id = HOST_ID;
    // `documentElement` y no `body`: sitios que reemplazan el body (SPAs,
    // React roots) se llevarían el botón puesto en el body.
    const root = document.documentElement ?? document.body;
    if (root === null) return { shown: false };
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = [
      ':host{all:initial;position:fixed;z-index:2147483647;bottom:14px;right:14px;',
      'font:500 11px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;}',
      'button{all:initial;box-sizing:border-box;display:grid;place-items:center;width:26px;height:26px;',
      'border-radius:999px;cursor:pointer;color:#fff;',
      'background:linear-gradient(180deg,#6b78e0,#4f5bc4);',
      'border:1px solid rgba(255,255,255,.22);',
      'box-shadow:0 2px 10px -2px rgba(20,20,60,.45),inset 0 1px 0 rgba(255,255,255,.28);',
      'transition:transform 120ms ease-out,box-shadow 120ms ease-out;}',
      'button:hover{transform:scale(1.08);box-shadow:0 3px 14px -2px rgba(20,20,60,.55),inset 0 1px 0 rgba(255,255,255,.28);}',
      'button:active{transform:scale(.96);}',
      'button:focus-visible{outline:2px solid #6b78e0;outline-offset:2px;}',
      'button[disabled]{opacity:.55;cursor:default;transform:none;}',
      'svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:2;',
      'stroke-linecap:round;stroke-linejoin:round;}',
      'span{position:absolute;right:32px;top:50%;translate:0 -50%;white-space:nowrap;',
      'padding:5px 9px;border-radius:8px;font-size:11px;color:#fff;opacity:0;pointer-events:none;',
      'background:#22223a;box-shadow:0 2px 10px -2px rgba(0,0,0,.5);transition:opacity 120ms ease-out;}',
      'button:hover+span,button:focus-visible+span{opacity:1;}',
      '@media (prefers-reduced-motion: reduce){button{transition:none}button:hover{transform:none}}',
    ].join('');
    // Icono dibujado (no un carácter Unicode): la flecha es la misma del botón
    // "deshacer" del panel, para que se lean como la misma acción.
    const button = document.createElement('button');
    button.type = 'button';
    button.title = 'OpenHer: volver esta página a como estaba';
    button.setAttribute('aria-label', 'OpenHer: volver esta página a como estaba');
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
    const label = document.createElement('span');
    label.textContent = 'Volver a como estaba';
    button.addEventListener('click', () => {
      button.disabled = true;
      try {
        chrome.runtime.sendMessage({ type: 'page:badge:revert' }, () => {
          void chrome.runtime.lastError;
          button.disabled = false;
        });
      } catch {
        button.disabled = false;
      }
    });
    shadow.append(style, button, label);
    root.appendChild(host);
  }

  const shown = hasChanges();
  host.style.display = shown ? 'block' : 'none';
  return { shown };
};

/**
 * `PAGE_ACTION_FN`: una sola función para todo lo que no es cambiar estilos:
 * buscar, leer texto, completar formularios, hacer scroll.
 *
 * Se inyecta por frame (con `allFrames`) así también entra a los iframes, que es
 * donde muchas webs poner la interfaz entera (YouTube, Google, etc.).
 */
export const PAGE_ACTION_FN = (input) => {
  const MAX_TEXT = 8000;
  const MAX_HITS = 40;
  const actions = Array.isArray(input?.actions) ? input.actions.slice(0, 12) : [];
  const log = [];
  const detail = {};

  const normalize = (text) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');
  const TARGET_RE = /^p\d{1,6}$/;

  const byId = (target) => {
    if (typeof target !== 'string' || !TARGET_RE.test(target)) return null;
    return queryDeep(document, `[data-openher-id="${target}"]`);
  };

  /**
   * Como `querySelector` pero atravesando shadow roots abiertos. El snapshot
   * los recorre al mapear, pero la búsqueda plana no los ve: sin esto los ids
   * de adentro (YouTube/Polymer) se inspeccionan pero nunca se pueden usar.
   */
  const queryDeep = (root, sel) => {
    const direct = root.querySelector(sel);
    if (direct !== null) return direct;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) {
        const found = queryDeep(node.shadowRoot, sel);
        if (found !== null) return found;
      }
      node = walker.nextNode();
    }
    return null;
  };

  /** Como `closest('form')` pero cruzando shadow roots hacia afuera. */
  const closestForm = (el) => {
    let node = el;
    while (node !== null) {
      const form = node.closest('form');
      if (form !== null) return form;
      const root = node.getRootNode();
      node = root instanceof ShadowRoot ? root.host : null;
    }
    return null;
  };

  const queryAllDeep = (root, sel, out = []) => {
    root.querySelectorAll(sel).forEach((el) => out.push(el));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) queryAllDeep(node.shadowRoot, sel, out);
      node = walker.nextNode();
    }
    return out;
  };

  /**
   * Busca por texto visible, por rol o por atributo. Devuelve candidatos con id.
   *
   * Con `selector`, busca por CSS en vez de por texto. Existe por los botones de
   * icono (menú, ajustes, "más opciones"): no tienen texto visible, así que la
   * búsqueda por texto es ciega para ellos.
   *
   * El selector es sólo un modo de BUSCAR: lo que vuelve son ids del snapshot,
   * igual que con texto. El modelo nunca escribe un selector como destino de una
   * mutación, así que la barrera de "sólo ids que le mostraste" sigue en pie.
   */
  const findElements = (query, limit, selector) => {
    const hits = [];
    const seen = new Set();
    if (typeof selector === 'string' && selector !== '') {
      let found = [];
      try {
        found = queryAllDeep(document, selector);
      } catch {
        // Selector inválido: `querySelectorAll` lanza. Se devuelve vacío y lo
        // dice el log, en vez de romper la acción entera.
        return [];
      }
      for (const el of found) {
        if (hits.length >= limit) break;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const label = normalize(
          [
            el.innerText ?? '',
            el.value ?? '',
            el.getAttribute('aria-label') ?? '',
            el.getAttribute('placeholder') ?? '',
            el.getAttribute('title') ?? '',
            el.getAttribute('alt') ?? '',
            el.getAttribute('data-tooltip-content') ?? '',
          ].join(' '),
        ).slice(0, 200);
        const role = el.getAttribute('role') ?? el.tagName.toLowerCase();
        const key = `${role}:${label}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (el.dataset.openherId === undefined) el.dataset.openherId = nextId();
        hits.push({ id: el.dataset.openherId, role, label: label === '' ? '(sin texto visible)' : label.slice(0, 90) });
      }
      return hits;
    }
    const needle = normalize(query).toLowerCase();
    if (needle === '') return [];
    const all = queryAllDeep(
      document,
      'a,button,input,select,textarea,label,[role],h1,h2,h3,h4,summary,li,td,th,option,[data-openher-id]',
    );
    for (const el of all) {
      if (hits.length >= limit) break;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const label = normalize(
        [
          el.innerText ?? '',
          el.value ?? '',
          el.getAttribute('aria-label') ?? '',
          el.getAttribute('placeholder') ?? '',
          el.getAttribute('title') ?? '',
          el.getAttribute('alt') ?? '',
          el.getAttribute('data-tooltip-content') ?? '',
        ].join(' '),
      ).slice(0, 200);
      const role = el.getAttribute('role') ?? el.tagName.toLowerCase();
      if (!label.toLowerCase().includes(needle) && !role.toLowerCase().includes(needle)) continue;
      const key = `${role}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (el.dataset.openherId === undefined) el.dataset.openherId = nextId();
      hits.push({ id: el.dataset.openherId, role, label: label.slice(0, 90) });
    }
    return hits;
  };

  /**
   * Ids para elementos que el snapshot no numeró.
   *
   * Los ids que ve el modelo son globales: `p` + 2 dígitos de frame + 4 del id
   * local (`p010007`), y el worker los reparte al frame correcto. Por eso el id
   * local tiene que caber en 4 dígitos: arranco en 1000 para no pisar los que
   * numera el snapshot (`p1`…`p250`) y con tope de 4 (`% 9000`). La versión
   * anterior usaba 5 dígitos y el modelo recibía ids que el worker no sabía
   * separar del frame.
   */
  const nextId = () => {
    const seq = (window.__openherSeq = (window.__openherSeq ?? 0) + 1);
    return `p${(1000 + (seq % 9000)).toString()}`;
  };

  for (const action of actions) {
    if (action === null || typeof action !== 'object') continue;
    const kind = action.kind;

    if (kind === 'find') {
      const selector = typeof action.selector === 'string' ? action.selector.slice(0, 200) : '';
      const hits = findElements(action.query, MAX_HITS, selector);
      detail.find = hits;
      log.push(
        selector === ''
          ? `find "${String(action.query).slice(0, 60)}": ${hits.length} coincidencia(s)`
          : `find por selector "${selector.slice(0, 60)}": ${hits.length} coincidencia(s)`,
      );
      continue;
    }

    if (kind === 'read') {
      const el = byId(action.target);
      if (el === null) {
        log.push(`read ${String(action.target)}: no encontrado`);
        continue;
      }
      detail.read = { id: action.target, text: normalize(el.innerText ?? el.value ?? '').slice(0, MAX_TEXT) };
      log.push(`read ${action.target}: ${detail.read.text.length} caracteres`);
      continue;
    }

    if (kind === 'fill') {
      const el = byId(action.target);
      if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
        log.push(`fill ${String(action.target)}: no es un campo de texto`);
        continue;
      }
      const value = typeof action.value === 'string' ? action.value.slice(0, 2000) : '';
      const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')?.set;
      // React y los frameworksvigilan `value`: hay que pasar por el setter.
      if (typeof setter === 'function') setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      log.push(`fill ${action.target}: escrito`);
      continue;
    }

    if (kind === 'submit') {
      const el = byId(action.target);
      const form = el === null ? null : (el.tagName === 'FORM' ? el : (el.form ?? closestForm(el)));
      if (form === null || typeof form.requestSubmit !== 'function') {
        log.push(`submit ${String(action.target)}: no es un formulario`);
        continue;
      }
      form.requestSubmit();
      log.push(`submit ${action.target}: enviado`);
      continue;
    }

    /**
     * `click` sin CDP.
     *
     * No es un clic "confiable" (el evento no lleva `isTrusted`), pero recorre la
     * secuencia completa —pointerdown, mousedown, pointerup, mouseup, click— que
     * es lo que esperan las webs modernas: las que escuchan `pointerdown` para
     * cerrar menús, las que delegan en el documento (React) y las que corren la
     * acción nativa en el `click`.
     *
     * Por qué existe: el clic era lo ÚNICO que exigía el agente por CDP, o sea
     * abrir un puerto de depuración y un proceso aparte sólo para apretar un
     * botón. Eso convertía "manejame la página" en una instalación. El clic real
     * sigue disponible para los pocos sitios que miran `isTrusted`, pero deja de
     * ser el requisito para lo de todos los días.
     */
    if (kind === 'click') {
      const el = byId(action.target);
      if (el === null) {
        log.push(`click ${String(action.target)}: no encontrado`);
        continue;
      }
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      const shared = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2),
        button: 0,
      };
      const pointer = (name) => {
        const Ctor = window.PointerEvent ?? MouseEvent;
        return new Ctor(name, { ...shared, pointerId: 1, pointerType: 'mouse', isPrimary: true });
      };
      const press = () => {
        for (const event of [pointer('pointerdown'), new MouseEvent('mousedown', shared)]) el.dispatchEvent(event);
        for (const event of [pointer('pointerup'), new MouseEvent('mouseup', shared)]) el.dispatchEvent(event);
        // `click()` y no un `MouseEvent` suelto: es el único que garantiza la
        // acción nativa (seguir el link, marcar la casilla, enviar el formulario).
        el.click();
      };
      press();
      if (action.double === true) {
        press();
        el.dispatchEvent(new MouseEvent('dblclick', shared));
      }
      detail.click = { id: action.target, tag: el.tagName.toLowerCase(), double: action.double === true };
      log.push(`click ${action.target}: disparado`);
      continue;
    }

    /**
     * `hover` sin CDP: los menús que sólo se abren al pasar por encima.
     *
     * `pointerenter`/`mouseenter` NO burbujean por especificación: si se mandaran
     * con `bubbles: true` el evento llegaría dos veces a los padres que escuchan
     * `mouseover` y `mouseenter` a la vez.
     */
    if (kind === 'hover') {
      const el = byId(action.target);
      if (el === null) {
        log.push(`hover ${String(action.target)}: no encontrado`);
        continue;
      }
      const rect = el.getBoundingClientRect();
      const at = {
        view: window,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2),
      };
      const fire = (name, ctor, bubbles) => {
        try {
          el.dispatchEvent(new ctor(name, { ...at, bubbles, cancelable: true, composed: true }));
        } catch {
          // Un evento que el navegador no deja construir no corta el resto.
        }
      };
      const Pointer = window.PointerEvent ?? MouseEvent;
      fire('pointerover', Pointer, true);
      fire('mouseover', MouseEvent, true);
      fire('pointerenter', Pointer, false);
      fire('mouseenter', MouseEvent, false);
      fire('pointermove', Pointer, true);
      fire('mousemove', MouseEvent, true);
      detail.hover = { id: action.target };
      log.push(`hover ${action.target}: mouse encima`);
      continue;
    }

    /** `select` sin CDP: elige una opción por valor o por texto visible. */
    if (kind === 'select') {
      const el = byId(action.target);
      if (!(el instanceof HTMLSelectElement)) {
        log.push(`select ${String(action.target)}: no es un desplegable`);
        continue;
      }
      const wanted = typeof action.value === 'string' ? action.value : '';
      const option = Array.from(el.options).find(
        (item) => item.value === wanted || (item.textContent ?? '').trim() === wanted,
      );
      if (option === undefined) {
        const seen = Array.from(el.options).slice(0, 8).map((item) => item.value || item.textContent?.trim() || '?');
        log.push(`select ${String(action.target)}: no existe "${wanted}". Opciones: ${seen.join(', ')}`);
        continue;
      }
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
      if (typeof setter === 'function') setter.call(el, option.value);
      else el.value = option.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      detail.select = { id: action.target, value: option.value };
      log.push(`select ${action.target}: "${option.value}"`);
      continue;
    }

    /**
     * `check` sin CDP: marca o desmarca una casilla.
     *
     * Se usa `click()` y no `checked = true` porque el clic nativo deja el estado
     * coherente con el DOM y dispara `input`/`change`: asignar la propiedad a mano
     * deja a los frameworks creyendo que nada cambió.
     */
    if (kind === 'check') {
      const el = byId(action.target);
      if (!(el instanceof HTMLInputElement)) {
        log.push(`check ${String(action.target)}: no es una casilla`);
        continue;
      }
      const wanted = action.checked !== false;
      if (el.checked !== wanted) el.click();
      detail.check = { id: action.target, checked: wanted };
      log.push(`check ${action.target}: ${wanted ? 'marcada' : 'desmarcada'}`);
      continue;
    }

    if (kind === 'scroll') {
      const amount = typeof action.amount === 'number' ? action.amount : 600;
      const mode = action.mode === 'top' ? 'top' : action.mode === 'bottom' ? 'bottom' : action.mode === 'element' ? 'element' : 'delta';
      if (mode === 'top') window.scrollTo({ top: 0 });
      else if (mode === 'bottom') window.scrollTo({ top: document.body.scrollHeight });
      else if (mode === 'element') {
        const el = byId(action.target);
        if (el === null) {
          log.push(`scroll element ${String(action.target)}: no encontrado`);
          continue;
        }
        el.scrollIntoView({ block: 'center' });
      } else window.scrollBy({ top: amount });
      log.push(`scroll ${mode}`);
      continue;
    }

    log.push(`${String(kind)}: acción desconocida`);
  }

  return { log, ...detail };
};

/**
 * `PAGE_RECT_FN`: dónde está un elemento ahora, en coordenadas del viewport.
 *
 * Para `page_screenshot` con `target`: el worker recorta la captura de la pestaña
 * con este rect. Es lo que hace Click Extract con su inspector, y lo que le
 * faltaba al chat: "decime cómo quedó **este** botón" con la página entera de
 * fondo no dice nada.
 *
 * El rect se recalcula en el momento (no se usa el del snapshot) y el elemento se
 * trae a la vista antes: entre inspeccionar y capturar la página ya cambió. Se
 * recorta al viewport, porque la captura de Chrome es justo lo que se ve: si el
 * elemento es más alto que la pantalla, se devuelve la parte visible y el
 * resultado lo dice, en vez de una franja rara sin contexto.
 */
export const PAGE_RECT_FN = (input) => {
  const TARGET_RE = /^p\d{1,4}$/;
  const MIN_SIDE = 2;
  const target = typeof input?.target === 'string' ? input.target : '';
  if (!TARGET_RE.test(target)) return { ok: false, reason: 'target invalido' };

  const queryDeep = (root, sel) => {
    const direct = root.querySelector(sel);
    if (direct !== null) return direct;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) {
        const found = queryDeep(node.shadowRoot, sel);
        if (found !== null) return found;
      }
      node = walker.nextNode();
    }
    return null;
  };

  const el = queryDeep(document, `[data-openher-id="${target}"]`);
  if (el === null) return { ok: false, reason: 'no_existe' };
  try {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  } catch {
    // Safari/Chrome viejo rechazan 'instant'; el rect igual sirve.
  }
  const rect = el.getBoundingClientRect();
  const left = Math.max(0, Math.floor(rect.left));
  const top = Math.max(0, Math.floor(rect.top));
  const right = Math.min(window.innerWidth, Math.ceil(rect.right));
  const bottom = Math.min(window.innerHeight, Math.ceil(rect.bottom));
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  if (width < MIN_SIDE || height < MIN_SIDE) return { ok: false, reason: 'sin_parte_visible' };
  return {
    ok: true,
    rect: { left, top, width, height },
    // Si el elemento es más grande que lo que se ve, avisamos en vez de
    // entregar un recorte cualquiera.
    clipped: rect.width > width + 1 || rect.height > height + 1,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
};

/**
 * `PAGE_WAIT_FN`: UN sondeo de "¿apareció lo que espero?".
 *
 * Es la tool que más loop de reintentos elimina. En una SPA (YouTube, Gmail) el
 * mapa caduca en segundos: hoy el modelo hace inspect, edita, recibe "no encontré
 * p28", inspecciona de nuevo y edita otra vez: tres llamadas para una acción.
 * Con esto, una sola.
 *
 * La espera la hace el WORKER, no esta función: la inyección es síncrona y
 * bloquear el hilo con un busy-wait congelaría la página, que es justo lo que se
 * está esperando a que termine de recomponerse. Acá sólo se responde "sí o no y
 * qué", y el worker insiste cada `POLL_MS` hasta el timeout.
 *
 * Espera por texto visible, por selector CSS, o por un id que reaparezca.
 */
export const PAGE_WAIT_FN = (input) => {
  const TARGET_RE = /^p\d{1,4}$/;
  const text = typeof input?.text === 'string' ? input.text.slice(0, 80) : '';
  const selector = typeof input?.selector === 'string' ? input.selector.slice(0, 200) : '';
  const target = typeof input?.target === 'string' ? input.target : '';

  const queryDeep = (root, sel) => {
    const direct = root.querySelector(sel);
    if (direct !== null) return direct;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) {
        const found = queryDeep(node.shadowRoot, sel);
        if (found !== null) return found;
      }
      node = walker.nextNode();
    }
    return null;
  };
  const queryAllDeep = (root, sel, out = []) => {
    root.querySelectorAll(sel).forEach((el) => out.push(el));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node.shadowRoot !== null) queryAllDeep(node.shadowRoot, sel, out);
      node = walker.nextNode();
    }
    return out;
  };
  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.02;
  };
  const tag = (el) => {
    if (el.dataset.openherId === undefined) {
      window.__openherSeq = (window.__openherSeq ?? 0) + 1;
      el.dataset.openherId = `p${(1000 + (window.__openherSeq % 9000)).toString()}`;
    }
    return el.dataset.openherId;
  };
  const asHit = (el) => ({
    id: tag(el),
    role: el.getAttribute('role') ?? el.tagName.toLowerCase(),
    label: (el.innerText ?? el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '(sin texto visible)').replace(/\s+/g, ' ').trim().slice(0, 90),
  });

  if (selector !== '') {
    let found = [];
    try {
      found = queryAllDeep(document, selector).filter(isVisible);
    } catch {
      // Selector inválido: `querySelectorAll` lanza. Se dice, no se rompe.
      return { ok: false, reason: 'selector_invalido', found: [] };
    }
    return { ok: found.length > 0, reason: found.length > 0 ? 'aparecio' : 'todavia_no', found: found.slice(0, 12).map(asHit) };
  }

  if (target !== '' && TARGET_RE.test(target)) {
    const el = queryDeep(document, `[data-openher-id="${target}"]`);
    const ok = el !== null && isVisible(el);
    return { ok, reason: ok ? 'aparecio' : 'todavia_no', found: ok ? [asHit(el)] : [] };
  }

  const needle = text.trim().toLowerCase();
  if (needle === '') {
    const ok = document.readyState === 'complete';
    return { ok, reason: ok ? 'aparecio' : 'todavia_no', found: [] };
  }

  const haystack = (document.body?.innerText ?? '').toLowerCase();
  const hayTexto = haystack.includes(needle);
  const candidates = queryAllDeep(
    document,
    'a,button,input,select,textarea,label,[role],h1,h2,h3,h4,summary,li,td,th,option',
  ).filter(isVisible);
  const hits = [];
  for (const el of candidates) {
    const label = [el.innerText ?? '', el.value ?? '', el.getAttribute('aria-label') ?? '', el.getAttribute('placeholder') ?? ''].join(' ').replace(/\s+/g, ' ').trim();
    if (label.toLowerCase().includes(needle) === false) continue;
    if (hits.length >= 12) break;
    hits.push(asHit(el));
  }
  // El texto puede estar en un nodo que no es accionable: cuenta igual.
  return { ok: hayTexto, reason: hayTexto ? 'aparecio' : 'todavia_no', found: hits };
};

/** Acciones permitidas (todo lo que no cambia estilos). Se validan aquí y en la app. */
/**
 * Acciones posibles sobre la página.
 *
 * Las cinco primeras son las originales. `click`, `hover`, `select` y `check` se
 * agregaron después para que manejar la página no dependa del agente por CDP:
 * antes, apretar un botón era lo único que exigía abrir el puerto de depuración.
 */
export const ACTION_KINDS = ['find', 'read', 'fill', 'submit', 'scroll', 'click', 'hover', 'select', 'check'];

/**
 * Valida el lote de acciones. Segunda barrera: aunque la app ya validó, aquí se
 * repite porque es lo que corre dentro de la página del usuario.
 */
export function validateActions(input) {
  const errors = [];
  if (!Array.isArray(input) || input.length === 0) return { ok: false, errors: ['actions vacío'] };
  if (input.length > 12) return { ok: false, errors: ['más de 12 acciones por tanda'] };
  const actions = [];
  input.forEach((raw, index) => {
    if (raw === null || typeof raw !== 'object') {
      errors.push(`actions[${index}]: no es un objeto`);
      return;
    }
    if (!ACTION_KINDS.includes(raw.kind)) {
      errors.push(`actions[${index}]: kind desconocido ${String(raw.kind)}`);
      return;
    }
    if (raw.kind !== 'find' && raw.kind !== 'scroll' && !TARGET_RE.test(String(raw.target))) {
      errors.push(`actions[${index}]: target inválido`);
      return;
    }
    if (raw.kind === 'find' && typeof raw.selector === 'string' && raw.selector.trim() !== '') {
      // El selector es un modo de BUSCAR, no un destino: lo que vuelve son ids.
      // Tope de largo y sin corchetes angulares (evita selectores de atributo con
      // expresiones raras); la página lo prueba en un try/catch igual.
      if (raw.selector.length > 200 || /[<>]/.test(raw.selector)) {
        errors.push(`actions[${index}]: selector inválido`);
        return;
      }
    }
    if (raw.kind === 'find' && (raw.selector === undefined || raw.selector === '') && (typeof raw.query !== 'string' || raw.query.trim() === '' || raw.query.length > 120)) {
      errors.push(`actions[${index}]: query inválida`);
      return;
    }
    if (raw.kind === 'fill' && (typeof raw.value !== 'string' || raw.value.length > 2000)) {
      errors.push(`actions[${index}]: value inválido`);
      return;
    }
    if (raw.kind === 'scroll' && raw.amount !== undefined && (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount) || Math.abs(raw.amount) > 20000)) {
      errors.push(`actions[${index}]: amount fuera de rango`);
      return;
    }
    if (raw.kind === 'click' && raw.double !== undefined && typeof raw.double !== 'boolean') {
      errors.push(`actions[${index}]: double inválido`);
      return;
    }
    if (raw.kind === 'select' && (typeof raw.value !== 'string' || raw.value.length > 200)) {
      errors.push(`actions[${index}]: value inválido`);
      return;
    }
    if (raw.kind === 'check' && raw.checked !== undefined && typeof raw.checked !== 'boolean') {
      errors.push(`actions[${index}]: checked inválido`);
      return;
    }
    actions.push(raw);
  });
  return errors.length === 0 ? { ok: true, actions } : { ok: false, errors };
}

/**
 * Junta los resultados de varios frames en una respuesta única.
 *
 * Vive acá (y no en el service worker) para poder testearse: es la pieza que
 * rompía `page_inspect` en páginas con iframes (YouTube), porque perdía
 * `viewport`/`scroll` y la app reventaba al formatear `scroll[0]` de undefined.
 */
export const MAX_MERGED_ELEMENTS = 250;
export const MAX_MERGED_TEXT_CHARS = 4_000;

export function mergeFrameResults(values) {
  const first = values[0] ?? {};
  if (values.length === 1) return first;
  const merged = { log: [], frames: values.length, applied: 0, canRevert: false, elements: [], text: '' };
  for (const value of values) {
    for (const line of Array.isArray(value?.log) ? value.log : []) merged.log.push(line);
    // `applied` y `canRevert` son los que le dicen al chat si algo cambió de
    // verdad: si se pierden en el merge, page_edit reporta "no se cambió nada"
    // aunque haya aplicado los cambios.
    if (typeof value?.applied === 'number') merged.applied += value.applied;
    if (value?.canRevert === true) merged.canRevert = true;
    if (Array.isArray(value?.elements) && value.elements.length > 0) {
      merged.elements.push(...value.elements);
    }
    if (typeof value?.text === 'string' && value.text !== '') {
      merged.text = `${merged.text}${merged.text === '' ? '' : ' '}${value.text}`.trim();
    }
    if (Array.isArray(value?.find) && value.find.length > 0) {
      merged.find = [...(merged.find ?? []), ...value.find];
    }
    if (value?.read !== undefined && merged.read === undefined) merged.read = value.read;
    if (typeof value?.url === 'string' && merged.url === undefined) merged.url = value.url;
    if (typeof value?.title === 'string' && merged.title === undefined) merged.title = value.title;
    // viewport/scroll/detail vienen del documento principal: sin ellos la app
    // revienta al formatear (`scroll[0]` de undefined). Se toman del primer
    // frame que los traiga, que es el documento principal en la práctica.
    if (typeof value?.viewport === 'string' && merged.viewport === undefined) merged.viewport = value.viewport;
    if (Array.isArray(value?.scroll) && merged.scroll === undefined) merged.scroll = value.scroll;
    if (value?.detail !== undefined && value.detail !== null && merged.detail === undefined) merged.detail = value.detail;
  }
  // El mapa por frame ya viene acotado; juntos pueden pasarse: se recorta y se
  // marca, para que el modelo sepa que hay más página de la que ve.
  if (merged.elements.length > MAX_MERGED_ELEMENTS) {
    merged.elements = merged.elements.slice(0, MAX_MERGED_ELEMENTS);
    merged.truncated = true;
  } else {
    merged.truncated = values.some((value) => value?.truncated === true);
  }
  if (merged.text.length > MAX_MERGED_TEXT_CHARS) {
    merged.text = merged.text.slice(0, MAX_MERGED_TEXT_CHARS);
    merged.truncated = true;
  }
  return merged;
}

/**
 * Segunda barrera, en el service worker: el modelo (o un bug del bridge) no
 * llega al DOM sin pasar por acá.
 */
export function validateOps(input) {
  const errors = [];
  if (!Array.isArray(input) || input.length === 0) return { ok: false, errors: ['ops vacío'] };
  if (input.length > MAX_BATCH) return { ok: false, errors: [`más de ${MAX_BATCH} operaciones`] };
  const allowed = ['hide', 'show', 'remove', 'style', 'class', 'text', 'attr', 'insert', 'css', 'dark', 'revert'];
  for (const [index, op] of input.entries()) {
    if (op === null || typeof op !== 'object') {
      errors.push(`ops[${index}]: no es un objeto`);
      continue;
    }
    if (!allowed.includes(op.op)) errors.push(`ops[${index}]: op desconocido ${String(op.op)}`);
    if (op.op !== 'css' && op.op !== 'dark' && op.op !== 'revert') {
      if (!TARGET_RE.test(String(op.target))) errors.push(`ops[${index}]: target inválido`);
    }
    if (op.op === 'style') {
      const keys = Object.keys(op.styles ?? {});
      if (keys.length === 0 || keys.length > MAX_STYLE_PROPERTIES) errors.push(`ops[${index}]: styles`);
    }
    if (op.op === 'css' && (typeof op.css !== 'string' || op.css.length === 0 || op.css.length > MAX_CSS_CHARS || DANGEROUS_VALUE_RE.test(op.css))) {
      errors.push(`ops[${index}]: css`);
    }
    if (op.op === 'insert' && (typeof op.html !== 'string' || op.html.length > MAX_HTML_CHARS || DANGEROUS_VALUE_RE.test(op.html))) {
      errors.push(`ops[${index}]: html`);
    }
    if (op.op === 'attr' && typeof op.name === 'string' && op.name.toLowerCase().startsWith('on')) {
      errors.push(`ops[${index}]: atributos on* no permitidos`);
    }
    if (op.op === 'text' && (typeof op.text !== 'string' || op.text.length > MAX_TEXT_CHARS)) {
      errors.push(`ops[${index}]: text`);
    }
    // `steps` sólo tiene sentido en revert, y con tope: sin tope, un "deshacé todo
    // lo que hice" con 1000 parece un bug y lo es.
    if (op.steps !== undefined) {
      if (op.op !== 'revert') errors.push(`ops[${index}]: steps sólo vale para revert`);
      else if (!Number.isInteger(op.steps) || op.steps < 1 || op.steps > 20) {
        errors.push(`ops[${index}]: steps debe ser un entero entre 1 y 20`);
      }
    }
  }
  return errors.length === 0 ? { ok: true, ops: input } : { ok: false, errors };
}

/**
 * Subtítulos del video de la pestaña. Corre en el mundo MAIN (necesita leer
 * `ytInitialPlayerResponse`, invisible desde el mundo aislado). Solo lectura.
 *
 * YouTube expone las pistas en el player response y las sirve en el mismo
 * origen, así que el fetch no tiene problema de CORS. Otras páginas: se
 * prueban los `<track>` del primer video. Si no hay nada, `found: false` con
 * la lista de pistas vistas (vacía si no había).
 */
export const PAGE_CAPTIONS_FN = async (input) => {
  const MAX_CHARS = 12_000;
  const wanted = typeof input?.lang === 'string' ? input.lang.trim().toLowerCase().split('-')[0].slice(0, 12) : '';
  const normLang = (value) => (typeof value === 'string' ? value.toLowerCase().split('-')[0] : '');
  const tracks = [];

  try {
    const player = window.ytInitialPlayerResponse;
    const ytTracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (Array.isArray(ytTracks)) {
      for (const track of ytTracks) {
        if (track?.baseUrl) tracks.push({ lang: track.languageCode ?? '', auto: (track.kind ?? '') === 'asr', url: track.baseUrl, platform: 'youtube' });
      }
    }
  } catch {
    // La página puede no exponer el player (consentimiento, embed raro).
  }
  document.querySelectorAll('video track[kind="captions"], video track[kind="subtitles"], track[kind="captions"], track[kind="subtitles"]').forEach((el) => {
    if (el.src) tracks.push({ lang: el.srclang ?? '', auto: false, url: el.src, platform: 'track' });
  });

  const pick =
    tracks.find((t) => wanted !== '' && normLang(t.lang) === wanted && !t.auto) ??
    tracks.find((t) => !t.auto) ??
    tracks[0] ??
    null;
  if (pick === null) {
    return { found: false, tracks: [], hint: 'Esta página no expone subtítulos. Si es un video sin subtítulos, pedí transcribe_audio.' };
  }

  const parseBlocks = (text) => {
    const lines = [];
    const clean = (s) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    // srv3 (XML de YouTube): <text start="12.3" dur="2.1">hola</text>
    if (text.includes('<transcript') || /<text[\s>]/.test(text)) {
      for (const match of text.matchAll(/<text[^>]*start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g)) {
        const body = clean(match[2] ?? '');
        if (body !== '') lines.push({ at: Number(match[1] ?? 0), text: body });
      }
    } else {
      // WebVTT / SRT: bloques separados por línea vacía, con timestamp.
      const stamp = /(\d{2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->/;
      for (const block of text.split(/\n\s*\n/)) {
        const parts = block.split('\n').map((l) => l.trim()).filter((l) => l !== '' && l !== 'WEBVTT' && !/^\d+$/.test(l) && !stamp.test(l));
        const body = clean(parts.join(' '));
        if (body === '') continue;
        const head = block.match(/((?:\d{2}:)?\d{2}:\d{2})[.,]\d{3}/);
        lines.push({ at: toSeconds(head?.[1] ?? '00:00'), text: body });
      }
    }
    // Sin duplicados consecutivos (los vivos repiten el renglón anterior).
    const out = [];
    for (const line of lines) {
      if (out.length === 0 || out[out.length - 1].text !== line.text) out.push(line);
    }
    return out;
  };

  const toSeconds = (stamp) => {
    const parts = stamp.split(':').map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  };

  const stampOf = (seconds) => {
    const total = Math.max(0, Math.floor(seconds));
    const hh = Math.floor(total / 3600);
    const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const ss = String(total % 60).padStart(2, '0');
    return hh > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
  };

  const candidates = [pick, ...tracks.filter((t) => t !== pick)].slice(0, 3);
  let lastError = null;
  for (const candidate of candidates) {
    try {
      const url = candidate.url.includes('fmt=') || candidate.platform !== 'youtube' ? candidate.url : `${candidate.url}&fmt=vtt`;
      const response = await fetch(url);
      if (!response.ok) {
        lastError = `HTTP ${response.status}`;
        continue;
      }
      const lines = parseBlocks(await response.text());
      if (lines.length === 0) {
        lastError = 'pista vacía';
        continue;
      }
      const text = lines.map((l) => `[${stampOf(l.at)}] ${l.text}`).join('\n');
      return {
        found: true,
        platform: candidate.platform,
        lang: candidate.lang,
        auto: candidate.auto,
        tracks: tracks.map((t) => ({ lang: t.lang, auto: t.auto })),
        truncated: text.length > MAX_CHARS,
        text: text.slice(0, MAX_CHARS),
        pageUrl: location.href,
        pageTitle: document.title,
      };
    } catch {
      lastError = 'descarga bloqueada';
    }
  }
  return { found: false, tracks: tracks.map((t) => ({ lang: t.lang, auto: t.auto })), hint: `Hay pistas pero no se pudieron descargar (${lastError ?? 'error'}).` };
};

/**
 * URL directa del medio de la pestaña (og:video, twitter:player:stream).
 * Solo extracción: la descarga y transcripción las hace el agente local con
 * Node (sin CORS y con multipart real), vía `transcribe_audio`.
 */
export const PAGE_MEDIA_FN = (input) => {
  void input;
  const meta = (selector) => document.querySelector(`meta[${selector}]`)?.content ?? '';
  const stream = meta('name="twitter:player:stream"');
  const candidates = [
    meta('property="og:video:secure_url"'),
    meta('property="og:video"'),
    (() => {
      const video = document.querySelector('video[src], video source[src]');
      return video?.src ?? video?.querySelector?.('source[src]')?.src ?? '';
    })(),
    stream,
  ].filter((url) => url !== '');
  // Las playlists HLS (.m3u8) no son audio transcribible: solo como último
  // recurso, y marcadas para que el error sea claro en vez de transcribir
  // texto de playlist.
  const isPlaylist = (url) => url.includes('.m3u8') || url.includes('mime=hls') || url.includes('format=m3u8');
  const direct = candidates.find((url) => !isPlaylist(url)) ?? candidates[0] ?? '';
  if (direct === '') return { mediaUrl: null, pageUrl: location.href, pageTitle: document.title };
  return { mediaUrl: direct, playlist: isPlaylist(direct), pageUrl: location.href, pageTitle: document.title };
};
