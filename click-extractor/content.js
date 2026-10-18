  // ---- content.js original:1-12 ----
(() => {
  'use strict';

  if (window.__clickExtractorLoaded) return;
  window.__clickExtractorLoaded = true;

  const UI_ATTR = 'data-click-extractor-ui';
  const HIDDEN_ATTR = 'data-click-extractor-hidden';
  const OVERLAY_ID = '__click_extractor_overlay__';
  const PANEL_ID = '__click_extractor_panel__';
  const TOAST_ID = '__click_extractor_toast__';
  const STYLE_ID = '__click_extractor_styles__';

  // ---- content.js original:124-173 ----
  const STYLE_KEYS = [
    'display',
    'position',
    'width',
    'height',
    'box-sizing',
    'margin',
    'padding',
    'font',
    'font-family',
    'font-size',
    'font-weight',
    'line-height',
    'letter-spacing',
    'color',
    'background-color',
    'background-image',
    'border',
    'border-radius',
    'box-shadow',
    'opacity',
    'overflow',
    'z-index',
    'transform',
    'object-fit',
  ];

  const state = {
    active: false,
    mode: 'inspect',
    panelSide: 'right',
    hovered: null,
    selected: null,
    overlay: null,
    overlayLabel: null,
    panel: null,
    toast: null,
    toastTimer: null,
    hiddenStack: [],
    rememberHidden: false,
  };


  // ---- content.js original:174-177 ----
  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }


  // ---- content.js original:408-425 ----
  function isElement(value) {
    return value instanceof Element;
  }

  function isUiTarget(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    return path.some((node) => {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
      return node.hasAttribute(UI_ATTR) || node.id === OVERLAY_ID || node.id === PANEL_ID;
    });
  }

  function isUiElement(element) {
    if (!isElement(element)) return false;
    if (element.hasAttribute(UI_ATTR)) return true;
    return Boolean(element.closest(`[${UI_ATTR}]`));
  }


  // ---- content.js original:710-1348 ----
  function elementFromPoint(x, y) {
    let root = document;
    let found = null;

    for (let depth = 0; depth < 10; depth += 1) {
      const next = root.elementFromPoint?.(x, y);
      if (!next) return found;
      found = next;
      const shadowRoot = next.shadowRoot;
      if (!shadowRoot || typeof shadowRoot.elementFromPoint !== 'function') break;
      const nested = shadowRoot.elementFromPoint(x, y);
      if (!nested || nested === next) break;
      root = shadowRoot;
    }

    return found;
  }

  function escapeSelector(value) {
    if (window.CSS?.escape) return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`);
  }

  function uniqueSelector(element) {
    if (!(element instanceof Element)) return '';

    if (element.id) {
      const idSelector = `#${escapeSelector(element.id)}`;
      if (document.querySelectorAll(idSelector).length === 1) return idSelector;
    }

    const parts = [];
    let current = element;

    while (current && current.nodeType === Node.ELEMENT_NODE) {
      if (current === document.documentElement) {
        parts.unshift('html');
        break;
      }

      let part = current.localName || current.tagName.toLowerCase();
      if (current.id) {
        const idSelector = `#${escapeSelector(current.id)}`;
        if (document.querySelectorAll(idSelector).length === 1) {
          parts.unshift(idSelector);
          break;
        }
      }

      const parent = current.parentElement;
      if (parent) {
        const sameTagSiblings = Array.from(parent.children).filter(
          (sibling) => sibling.localName === current.localName,
        );
        if (sameTagSiblings.length > 1) {
          part += `:nth-of-type(${sameTagSiblings.indexOf(current) + 1})`;
        }
      }
      parts.unshift(part);
      current = parent;
    }

    return parts.join(' > ');
  }

  function elementText(element) {
    if (!isElement(element)) return '';
    if (element instanceof HTMLInputElement) {
      // Nunca copiar el valor de un campo de contraseña: terminaba en el portapapeles del
      // sistema y quedaba disponible para cualquier página que lo leyera después.
      if (element.type === 'password') return '[campo oculto]';
      return String(element.value || '');
    }
    if (element instanceof HTMLTextAreaElement) {
      return String(element.value || '');
    }
    if (element instanceof HTMLSelectElement) {
      return String(element.selectedOptions?.[0]?.textContent || element.value || '');
    }
    if (element instanceof HTMLImageElement) return String(element.alt || element.src || '');
    return String(element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function elementRect(element) {
    const rect = element.getBoundingClientRect();
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  function elementStyles(element) {
    const computed = window.getComputedStyle(element);
    const result = {};
    for (const property of STYLE_KEYS) {
      const value = computed.getPropertyValue(property).trim();
      if (value) result[property] = value;
    }
    return result;
  }

  function elementAttributes(element) {
    const result = {};
    for (const attribute of Array.from(element.attributes).slice(0, 30)) {
      result[attribute.name] = attribute.value;
    }
    return result;
  }

  function buildRecord(element) {
    return {
      tag: element.localName || element.tagName.toLowerCase(),
      selector: uniqueSelector(element),
      text: elementText(element),
      html: element.outerHTML,
      rect: elementRect(element),
      style: elementStyles(element),
      attributes: elementAttributes(element),
    };
  }

  function styleAsCss(record) {
    const declarations = Object.entries(record.style)
      .map(([property, value]) => `  ${property}: ${value};`)
      .join('\n');
    return `${record.selector} {\n${declarations}\n}`;
  }

  function recordPreview(record) {
    const lines = [
      `selector: ${record.selector}`,
      `tag: ${record.tag}`,
      `size: ${record.rect.width} x ${record.rect.height}px`,
      `position: ${record.rect.x}, ${record.rect.y}`,
      `text: ${record.text ? record.text.slice(0, 180) : '(sin texto visible)'}`,
      '',
      'estilos:',
      JSON.stringify(record.style, null, 2),
    ];
    return lines.join('\n');
  }

  function ensureStyleRule() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `[${HIDDEN_ATTR}="true"] { display: none !important; }`;
    (document.head || document.documentElement).append(style);
  }

  function ensureOverlay() {
    if (state.overlay?.isConnected) return;
    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute(UI_ATTR, '');
    overlay.style.cssText = [
      'position:fixed',
      'display:none',
      'pointer-events:none',
      'z-index:2147483647',
      'box-sizing:border-box',
      'border:2px solid #22d3ee',
      'border-radius:4px',
      'background:rgba(34,211,238,0.08)',
      'transition:left .06s linear, top .06s linear, width .06s linear, height .06s linear',
    ].join(';');

    const label = document.createElement('span');
    label.style.cssText = [
      'position:absolute',
      'left:0',
      'top:0',
      'max-width:360px',
      'padding:4px 7px',
      'border-radius:3px',
      'background:#0b1220',
      'color:#e8eef7',
      'font:600 12px/1.25 Consolas, monospace',
      'white-space:nowrap',
      'overflow:hidden',
      'text-overflow:ellipsis',
    ].join(';');
    overlay.append(label);
    document.documentElement.append(overlay);
    state.overlay = overlay;
    state.overlayLabel = label;
  }

  function hideOverlay() {
    if (state.overlay) state.overlay.style.display = 'none';
  }

  function showOverlay(element) {
    if (!state.overlay || !isElement(element)) return;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      hideOverlay();
      return;
    }
    state.overlay.style.left = `${rect.left}px`;
    state.overlay.style.top = `${rect.top}px`;
    state.overlay.style.width = `${rect.width}px`;
    state.overlay.style.height = `${rect.height}px`;
    const classes = Array.from(element.classList).slice(0, 2).map((name) => `.${name}`).join('');
    state.overlayLabel.textContent = `${element.localName}${element.id ? `#${element.id}` : ''}${classes}  ${Math.round(rect.width)} × ${Math.round(rect.height)}`;
    state.overlay.style.display = 'block';
  }

  function ensureToast() {
    if (state.toast?.isConnected) return;
    const toast = document.createElement('div');
    toast.id = TOAST_ID;
    toast.setAttribute(UI_ATTR, '');
    toast.style.cssText = [
      'position:fixed',
      'left:50%',
      'top:16px',
      'transform:translateX(-50%)',
      'max-width:min(520px,calc(100vw - 24px))',
      'padding:9px 13px',
      'border:1px solid #2a3a55',
      'border-radius:6px',
      'background:#0b1220',
      'color:#e8eef7',
      'font:13px/1.35 "Segoe UI",system-ui,sans-serif',
      'box-shadow:0 8px 24px rgba(0,0,0,.28)',
      'pointer-events:none',
      'z-index:2147483647',
      'opacity:0',
      'transition:opacity .12s ease',
    ].join(';');
    document.documentElement.append(toast);
    state.toast = toast;
  }

  function toast(message) {
    ensureToast();
    if (!state.toast) return;
    state.toast.textContent = message;
    state.toast.style.opacity = '1';
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
      if (state.toast) state.toast.style.opacity = '0';
    }, 2400);
  }

  function hideUiForCapture() {
    const nodes = [state.overlay, state.panel, state.toast].filter(Boolean);
    const previous = nodes.map((node) => ({ node, visibility: node.style.visibility }));
    for (const { node } of previous) node.style.visibility = 'hidden';
    return () => {
      for (const item of previous) item.node.style.visibility = item.visibility;
    };
  }

  function restoreVisibility(restore) {
    if (typeof restore === 'function') restore();
  }

  async function copyText(text) {
    const value = String(text ?? '');
    if (!value) {
      toast('El elemento no tiene texto visible para copiar');
      return false;
    }

    try {
      await navigator.clipboard.writeText(value);
      toast('Copiado al portapapeles');
      return true;
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.setAttribute('readonly', '');
      textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.documentElement.append(textarea);
      textarea.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      textarea.remove();
      toast(copied ? 'Copiado al portapapeles' : 'No se pudo copiar el texto');
      return copied;
    }
  }

  function downloadDataUrl(dataUrl, filename) {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    link.style.display = 'none';
    document.documentElement.append(link);
    link.click();
    link.remove();
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('No se pudo decodificar la captura'));
      image.src = dataUrl;
    });
  }

  function canvasBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('No se pudo crear el PNG'));
      }, 'image/png');
    });
  }

  async function captureElement(element) {
    if (!element?.isConnected) {
      toast('El elemento ya no está en la página');
      return;
    }

    try {
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    } catch {
      // Algunos navegadores rechazan behavior instant, pero el rect sigue sirviendo.
    }
    await wait(120);

    const rect = element.getBoundingClientRect();
    const left = Math.max(0, Math.floor(rect.left));
    const top = Math.max(0, Math.floor(rect.top));
    const right = Math.min(window.innerWidth, Math.ceil(rect.right));
    const bottom = Math.min(window.innerHeight, Math.ceil(rect.bottom));
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    if (width < 2 || height < 2) {
      toast('El elemento no tiene una parte visible para capturar');
      return;
    }

    const restore = hideUiForCapture();
    try {
      const response = await chrome.runtime.sendMessage({ type: 'CAPTURE_TAB' });
      if (!response?.ok) throw new Error(response?.error || 'Chrome no permitió capturar la pestaña');
      const image = await loadImage(response.dataUrl);
      const scaleX = image.width / Math.max(1, window.innerWidth);
      const scaleY = image.height / Math.max(1, window.innerHeight);
      const sourceX = Math.max(0, Math.floor(left * scaleX));
      const sourceY = Math.max(0, Math.floor(top * scaleY));
      const sourceWidth = Math.max(1, Math.min(image.width - sourceX, Math.floor(width * scaleX)));
      const sourceHeight = Math.max(1, Math.min(image.height - sourceY, Math.floor(height * scaleY)));
      const canvas = document.createElement('canvas');
      canvas.width = sourceWidth;
      canvas.height = sourceHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('No se pudo preparar el recorte');
      context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);
      const blob = await canvasBlob(canvas);
      let copied = false;
      if (navigator.clipboard?.write && globalThis.ClipboardItem) {
        try {
          await navigator.clipboard.write([new globalThis.ClipboardItem({ 'image/png': blob })]);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (copied) {
        toast('Captura copiada al portapapeles');
      } else {
        downloadDataUrl(canvas.toDataURL('image/png'), 'click-extractor.png');
        toast('Captura descargada como PNG');
      }
    } catch (error) {
      toast(error.message || 'No se pudo capturar el elemento');
    } finally {
      restoreVisibility(restore);
    }
  }

  function closePanel() {
    if (state.panel) state.panel.remove();
    state.panel = null;
  }

  function panelMarkup() {
    return `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .panel {
          width: 100%;
          max-height: min(720px, calc(100vh - 24px));
          overflow: auto;
          border: 1px solid #2a3a55;
          border-radius: 8px;
          background: #111c30;
          color: #e8eef7;
          box-shadow: 0 16px 40px rgba(0, 0, 0, .34);
          font: 13px/1.4 "Segoe UI", system-ui, sans-serif;
        }
        header { display: flex; align-items: start; gap: 10px; padding: 13px 14px 10px; border-bottom: 1px solid #2a3a55; }
        .mini-logo { width: 30px; height: 30px; flex: 0 0 auto; border-radius: 7px; }
        .heading { min-width: 0; flex: 1; }
        .eyebrow { color: #22d3ee; font: 700 11px/1.2 Consolas, monospace; letter-spacing: .04em; }
        h2 { margin: 3px 0 0; font-size: 15px; line-height: 1.2; overflow-wrap: anywhere; }
        .close { flex: 0 0 auto; width: 28px; height: 28px; border: 1px solid #2a3a55; border-radius: 5px; background: #16243b; color: #e8eef7; cursor: pointer; font: 18px/20px system-ui, sans-serif; }
        .close:hover { border-color: #22d3ee; }
        .close:focus-visible, button:focus-visible { outline: 2px solid #22d3ee; outline-offset: 2px; }
        .summary { margin: 0; padding: 10px 14px; color: #9aa8bd; font-size: 12px; }
        .summary strong { color: #e8eef7; }
        pre { margin: 0; padding: 10px 14px; border-top: 1px solid #2a3a55; border-bottom: 1px solid #2a3a55; background: #0b1220; color: #b9c7da; font: 11px/1.45 Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 190px; overflow: auto; }
        .actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; padding: 12px 14px 14px; }
        button { min-height: 44px; border: 1px solid #2a3a55; border-radius: 5px; background: #16243b; color: #e8eef7; cursor: pointer; font: 650 12px/1.2 "Segoe UI", system-ui, sans-serif; }
        button:hover { border-color: #22d3ee; background: #1c2d48; }
        button.primary { border-color: #0e7490; background: #0e7490; }
        button.primary:hover { background: #0891b2; }
        button.warm { border-color: #9a3412; background: #9a3412; }
        button.warm:hover { background: #c2410c; }
        button.full { grid-column: 1 / -1; }
        @media (max-width: 420px) { .actions { grid-template-columns: 1fr; } button.full { grid-column: auto; } }
      </style>
      <section class="panel" role="dialog" aria-label="Elemento seleccionado">
        <header>
          <img class="mini-logo" src="${chrome.runtime.getURL('assets/click-extract-logo-32.png')}" alt="">
          <div class="heading">
            <div class="eyebrow">ELEMENTO SELECCIONADO</div>
            <h2 data-role="title"></h2>
          </div>
          <button class="close" type="button" data-action="close" aria-label="Cerrar panel">×</button>
        </header>
        <p class="summary" data-role="summary"></p>
        <pre data-role="preview"></pre>
        <div class="actions">
          <button class="primary" type="button" data-action="text">Copiar texto</button>
          <button type="button" data-action="selector">Copiar selector</button>
          <button type="button" data-action="html">Copiar HTML</button>
          <button type="button" data-action="styles">Copiar estilos</button>
          <button class="primary" type="button" data-action="capture">Capturar PNG</button>
          <button class="warm" type="button" data-action="hide">Ocultar visualmente</button>
          <button class="full" type="button" data-action="undo">Deshacer ocultación</button>
        </div>
      </section>
    `;
  }

  function renderPanel(element) {
    closePanel();
    const record = buildRecord(element);
    const host = document.createElement('div');
    host.id = PANEL_ID;
    host.setAttribute(UI_ATTR, '');
    host.tabIndex = -1;
    host.style.cssText = [
      'position:fixed',
      'bottom:12px',
      'width:min(380px,calc(100vw - 24px))',
      'z-index:2147483647',
      'font-size:16px',
      'line-height:normal',
    ].join(';');
    // El lado (izquierda/derecha) sale de la preferencia guardada, no de un valor fijo.
    host.style[state.panelSide === 'left' ? 'left' : 'right'] = '12px';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = panelMarkup();
    document.documentElement.append(host);
    state.panel = host;

    const title = root.querySelector('[data-role="title"]');
    const summary = root.querySelector('[data-role="summary"]');
    const preview = root.querySelector('[data-role="preview"]');
    title.textContent = `${record.tag}${element.id ? `#${element.id}` : ''}`;
    summary.innerHTML = `<strong>${record.rect.width} × ${record.rect.height}px</strong> en ${record.rect.x}, ${record.rect.y}`;
    preview.textContent = recordPreview(record);

    for (const button of root.querySelectorAll('[data-action]')) {
      button.addEventListener('click', (event) => {
        // El panel vive en un shadow root abierto: un evento sintético del sitio no debe
        // disparar ocultar/capturar/copiar.
        if (!event.isTrusted) return;
        event.preventDefault();
        event.stopPropagation();
        void handleAction(button.dataset.action, element, record);
      });
    }

    host.focus({ preventScroll: true });
  }

  async function handleAction(action, element, record) {
    if (action === 'text') return copyText(record.text);
    if (action === 'selector') return copyText(record.selector);
    if (action === 'html') return copyText(record.html);
    if (action === 'styles') return copyText(styleAsCss(record));
    if (action === 'capture') return captureElement(element);
    if (action === 'hide') {
      hideElement(element);
      return undefined;
    }
    if (action === 'undo') {
      undoHide();
      renderPanel(element);
      return undefined;
    }
    if (action === 'close') {
      closePanel();
      state.selected = null;
      toast('Panel cerrado');
    }
    return undefined;
  }

  function hideElement(element) {
    if (!isElement(element) || !element.isConnected || element.hasAttribute(HIDDEN_ATTR)) return;
    if (element === document.documentElement) {
      toast('Seleccioná un contenedor más específico, no <html>');
      return;
    }
    ensureStyleRule();
    element.setAttribute(HIDDEN_ATTR, 'true');
    state.hiddenStack.push(element);
    let remembered = false;
    if (state.rememberHidden) {
      const selector = uniqueSelector(element);
      if (selector && countMatches(selector) <= MAX_REMEMBER_MATCHES) {
        void rememberSelector(currentHost(), selector);
        remembered = true;
      }
    }
    toast(remembered
      ? 'Elemento oculto y recordado para este sitio.'
      : state.rememberHidden
        ? 'Elemento oculto (no se recordó: el selector abarca demasiados elementos).'
        : 'Elemento oculto. Se puede deshacer.');
  }

  function undoHide() {
    // Se recorre la pila hasta encontrar algo que siga conectado: si el elemento superior
    // se desconectó (SPA, navegación interna) el botón quedaba inservible en esa pestaña.
    while (state.hiddenStack.length) {
      const element = state.hiddenStack.pop();
      if (!element?.isConnected) continue;
      const selector = uniqueSelector(element);
      element.removeAttribute(HIDDEN_ATTR);
      if (state.rememberHidden && selector) void forgetSelector(currentHost(), selector);
      toast('Elemento restaurado');
      return;
    }
    toast('No hay una ocultación activa para deshacer');
  }

  function selectElement(element) {
    if (!isElement(element) || isUiElement(element)) return;
    state.selected = element;
    state.active = false;
    hideOverlay();
    renderPanel(element);
    toast('Elemento seleccionado');
  }

  function startSelection(mode = 'inspect') {
    ensureStyleRule();
    closePanel();
    state.active = true;
    state.mode = mode === 'hide' ? 'hide' : 'inspect';
    state.selected = null;
    ensureOverlay();
    toast(state.mode === 'hide' ? 'Modo ocultar: hacé clic en un elemento. Esc para salir.' : 'Hacé clic en un elemento. Esc para salir.');
  }

  function stopSelection() {
    state.active = false;
    state.hovered = null;
    hideOverlay();
  }

  function onClick(event) {
    if (!event.isTrusted || !state.active || isUiTarget(event)) return;
    const element = elementFromPoint(event.clientX, event.clientY) || event.target;
    if (!isElement(element) || isUiElement(element)) return;
    event.preventDefault();
    event.stopPropagation();

    if (state.mode === 'hide') {
      hideElement(element);
      return;
    }
    selectElement(element);
  }

  function onMouseMove(event) {
    // Sin isTrusted, la pagina puede elegir las coordenadas: el overlay (que es
    // pointer-events:none, o sea no roba clicks) se moveria a donde ella quiera y el
    // usuario veria una inspeccion que no esta pasando. No es un cambio destructivo --
    // ocultar y seleccionar ya estan gateados -- pero es nuestra UI y la mueve la pagina.
    if (!event.isTrusted) return;
    if (!state.active || isUiTarget(event)) return;
    const element = elementFromPoint(event.clientX, event.clientY) || event.target;
    if (!isElement(element) || isUiElement(element)) {
      hideOverlay();
      return;
    }
    state.hovered = element;
    showOverlay(element);
  }

  function onMouseDown(event) {
    // Sin isTrusted, un dispatchEvent de la página en modo selección le roba a la propia
    // página sus handlers de mousedown (preventDefault + stopPropagation en capture).
    if (!event.isTrusted) return;
    if (!state.active || isUiTarget(event)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyDown(event) {
    if (!event.isTrusted) return;
    if (event.key === 'Escape') {
      if (state.active) {
        const wasHide = state.mode === 'hide';
        stopSelection();
        // Salir del modo ocultar tiene que notarse: sin aviso, el usuario sigue
        // haciendo clic y nada pasa, o cree que sigue ocultando.
        if (wasHide) toast('Modo ocultar desactivado');
      } else {
        closePanel();
        // Sin esto, Supr/Retroceso seguía ocultando el elemento seleccionado aunque el
        // panel ya estuviera cerrado: ESC cerraba la ventana pero no soltaba la selección.
        state.selected = null;
      }
      return;
    }
    // Tras seleccionar, selectElement() ya dejó state.active en false: la rama pedía
    // active y selected a la vez, o sea nunca se cumplía y el atajo no ocultaba nada.
    if (!state.active && state.mode === 'inspect' && state.selected && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      hideElement(state.selected);
      renderPanel(state.selected);
    }
  }

  window.addEventListener('click', onClick, true);
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('keydown', onKeyDown, true);
  // Scroll y resize repintan nuestro overlay. Una pagina puede despachar miles de eventos
  // sinteticos de cualquiera de los dos y quemarle CPU a nuestra UI sin mover el raton.
  window.addEventListener('scroll', (event) => {
    if (!event.isTrusted) return;
    if (state.active && state.hovered) showOverlay(state.hovered);
  }, true);
  window.addEventListener('resize', (event) => {
    if (!event.isTrusted) return;
    if (state.active && state.hovered) showOverlay(state.hovered);
  });
  document.addEventListener('selectstart', (event) => {
    if (!event.isTrusted) return;
    if (state.active) event.preventDefault();
  }, true);


  /* Preferencia del panel (pagina de preferencias -> storage.local).
     Es la unica razon por la que Click Extract conserva el permiso "storage": el panel se
     dibuja en el lado que el usuario eligio y se actualiza sin recargar la pagina. */
  const PREFS_KEY = 'clickExtractorPrefs';
  const HIDDEN_KEY = 'clickExtractorHidden';
  // Memoria por sitio: mapa hostname -> lista de selectores. Acotada para no crecer
  // sin freno en storage.local.
  const MAX_HIDDEN_PER_HOST = 200;
  const MAX_HIDDEN_HOSTS = 50;
  // Un selector que hoy matchea más de esto no se recuerda ni se reaplica: sería un
  // selector ancho (ej: "div") y en la próxima visita ocultaría media página.
  const MAX_REMEMBER_MATCHES = 3;
  const PANEL_SIDES = new Set(['left', 'right']);

  function normalizePanelSide(value) {
    return PANEL_SIDES.has(value) ? value : 'right';
  }

  function applyPanelSide(value) {
    const side = normalizePanelSide(value);
    if (side === state.panelSide) return;
    state.panelSide = side;
    const host = document.getElementById(PANEL_ID);
    if (!host) return;
    host.style.left = '';
    host.style.right = '';
    host.style[side === 'left' ? 'left' : 'right'] = '12px';
  }

  function readPrefs(stored) {
    const prefs = stored?.[PREFS_KEY];
    const obj = typeof prefs === 'object' && prefs ? prefs : null;
    applyPanelSide(obj ? obj.panelSide : undefined);
    state.rememberHidden = obj?.rememberHidden === true;
  }

  function currentHost() {
    try {
      return String(window.location?.hostname || '');
    } catch {
      return '';
    }
  }

  function countMatches(selector) {
    try {
      return document.querySelectorAll(selector).length;
    } catch {
      // Selector que ya no compila: tratarlo como demasiado ancho lo excluye solo.
      return Number.MAX_SAFE_INTEGER;
    }
  }

  function applyRememberedHidden(stored) {
    const host = currentHost();
    if (!host || typeof stored !== 'object' || !stored) return;
    const selectors = stored[host];
    if (!Array.isArray(selectors)) return;
    ensureStyleRule();
    for (const selector of selectors.slice(0, MAX_HIDDEN_PER_HOST)) {
      if (typeof selector !== 'string' || !selector) continue;
      let nodes;
      try {
        nodes = document.querySelectorAll(selector);
      } catch {
        // Selector viejo que ya no compila: se salta, no rompe la aplicación.
        continue;
      }
      if (nodes.length > MAX_REMEMBER_MATCHES) continue;
      for (const node of nodes) {
        if (!(node instanceof Element) || node === document.documentElement) continue;
        if (node.hasAttribute(HIDDEN_ATTR)) continue;
        node.setAttribute(HIDDEN_ATTR, 'true');
        state.hiddenStack.push(node);
      }
    }
  }

  async function rememberSelector(host, selector) {
    if (!host || !selector) return;
    try {
      const stored = await chrome.storage.local.get([HIDDEN_KEY]);
      const map = stored?.[HIDDEN_KEY];
      const data = typeof map === 'object' && map ? { ...map } : {};
      const list = Array.isArray(data[host]) ? data[host].filter((s) => typeof s === 'string') : [];
      if (!list.includes(selector)) list.push(selector);
      data[host] = list.slice(-MAX_HIDDEN_PER_HOST);
      const hosts = Object.keys(data);
      if (hosts.length > MAX_HIDDEN_HOSTS) {
        for (const extra of hosts.slice(0, hosts.length - MAX_HIDDEN_HOSTS)) delete data[extra];
      }
      await chrome.storage.local.set({ [HIDDEN_KEY]: data });
    } catch {
      // storage lleno o no disponible: la ocultación visual ya se aplicó igual.
    }
  }

  async function forgetSelector(host, selector) {
    if (!host || !selector) return;
    try {
      const stored = await chrome.storage.local.get([HIDDEN_KEY]);
      const map = stored?.[HIDDEN_KEY];
      if (typeof map !== 'object' || !map || !Array.isArray(map[host])) return;
      const rest = map[host].filter((s) => s !== selector);
      const data = { ...map };
      if (rest.length) data[host] = rest;
      else delete data[host];
      await chrome.storage.local.set({ [HIDDEN_KEY]: data });
    } catch {
      // Mejor esfuerzo: no rompe el deshacer visual.
    }
  }

  void chrome.storage.local.get([PREFS_KEY, HIDDEN_KEY]).then((stored) => {
    readPrefs(stored);
    // Apagada por defecto: sin el permiso del usuario no se aplica nada guardado.
    if (state.rememberHidden) applyRememberedHidden(stored?.[HIDDEN_KEY]);
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[PREFS_KEY]) return;
    readPrefs({ [PREFS_KEY]: changes[PREFS_KEY].newValue });
  });

  // ---- content.js original:1357-1370 ----
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'START_SELECTION') {
      startSelection(message.mode);
      sendResponse({ ok: true, mode: state.mode });
      return false;
    }
    if (message?.type === 'UNDO_HIDE') {
      undoHide();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();
