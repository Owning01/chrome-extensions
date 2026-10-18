/* Adblock Extract - content script (cosmeticos y colapso).
 * Extraido de Adblock Extract/content.js en el corte de las dos extensiones: aca vive solo el
 * bloqueador. El inspector (panel, captura, copiar, ocultar con un clic) quedo en la extension
 * Adblock Extract y no comparte codigo con este archivo.
 */
(() => {
  if (window.__clickExtractorLoaded) return;
  window.__clickExtractorLoaded = true;

  'use strict';

  // ---- content.js:13-17 ----
  const ADBLOCK_STYLE_ID = '__adblock_extract_styles__';
  const ADBLOCK_COLLAPSED_ATTR = 'data-adblock-extract-collapsed';
  const ADBLOCK_REASON_ATTR = 'data-adblock-extract-reason';
  const ADBLOCK_SIZE_ATTR = 'data-adblock-extract-size';
  const ADBLOCK_STORAGE_KEY = 'adblockExtract';
  const ADBLOCK_COSMETIC_STORAGE_KEY = 'adblockExtractCosmetics';

  // ---- content.js:19-123 ----
  const ADBLOCK_FRAME_HOSTS = [
    'doubleclick.net',
    'googlesyndication.com',
    'googleadservices.com',
    'adservice.google.com',
    'adnxs.com',
    'adsrvr.org',
    'criteo.com',
    'pubmatic.com',
    'rubiconproject.com',
    'openx.net',
    'outbrain.com',
    'taboola.com',
    'amazon-adsystem.com',
  ];
  const ADBLOCK_SLOT_SELECTOR = [
    'ins.adsbygoogle',
    '.adsbygoogle',
    '[id^="google_ads_iframe_"]',
    '[id^="google_ads_frame_"]',
    '[id^="div-gpt-ad"]',
    '[id="gpt-ad"]',
    '[id^="gpt-ad-"]',
    '[id="ad-container"]',
    '[id^="ad-container-"]',
    '[id^="ad-container_"]',
    '[id^="ad-wrapper-"]',
    '[id^="ad-unit-"]',
    '[id^="ad-slot-"]',
    '[id^="outbrain"]',
    '[id^="taboola"]',
    '[class~="ad-container"]',
    '[class^="ad-container-"]',
    '[class*=" ad-container-"]',
    '[class~="ad-wrapper"]',
    '[class^="ad-wrapper-"]',
    '[class*=" ad-wrapper-"]',
    '[class~="ad-unit"]',
    '[class^="ad-unit-"]',
    '[class*=" ad-unit-"]',
    '[class~="ad-slot"]',
    '[class^="ad-slot-"]',
    '[class*=" ad-slot-"]',
    '[class~="ad-placeholder"]',
    '[class~="adsense"]',
    '[class~="advert"]',
    '[class~="advertisement"]',
    '[class~="publicidad"]',
    '[class~="anuncio"]',
    '[class~="banner-ad"]',
    '[class~="outbrain"]',
    '[class^="outbrain-"]',
    '[class*=" outbrain-"]',
    '[class~="taboola"]',
    '[class^="taboola-"]',
    '[class*=" taboola-"]',
    '[class~="dfp-ad"]',
    '[class^="dfp-ad-"]',
    '[class*=" dfp-ad-"]',
    '[class~="gpt-ad"]',
    '[class^="gpt-ad-"]',
    '[class*=" gpt-ad-"]',
    '[data-ad-client]',
    '[data-ad-slot]',
    '[data-ad-unit]',
    '[data-adunit]',
    '[data-ad-container]',
    '[data-ad-status="unfilled"]',
    '[data-google-ad-status="unfilled"]',
    '[data-ad-state="empty"]',
    'ad-slot',
    'ad-container',
    'ad-wrapper',
    'ad-unit',
    // Clasicas de Adblock Plus/easylist para cajas publicitarias genericas (con punto: son
    // clases, no nombres de etiqueta). Sin ellas, un contenedor con estas clases se cuela en
    // paginas que no estan en ninguna lista.
    '.adsbox',
    '.adbox',
    '.banner_ads',
    '.textads',
    '.adSocial',
    '.ad_social',
    '[aria-label="Advertisement"]',
    '[aria-label^="Advertisement "]',
    '[aria-label^="Advertisement:"]',
    '[aria-label="Publicidad"]',
    '[aria-label^="Publicidad "]',
    '[aria-label^="Publicidad:"]',
    '[title="Advertisement"]',
    '[title^="Advertisement "]',
    '[title^="Advertisement:"]',
    '[title="Publicidad"]',
    '[title^="Publicidad "]',
    '[title^="Publicidad:"]',
  ].join(',');
  // Marcadores de publicidad: ademas de los kebab/space, las clases legacy (adsbox, adbox,
  // banner_ads, textads) para que la capa heuristica y el observer tambien las reconozcan.
  const ADBLOCK_MARKER_RE = /(?:^|[\s_-])(?:advertisement|ad-container|ad-slot|ad-unit|ad-wrapper)(?:$|[\s_-])|(?:^|[\s_-])(?:adsbox|adbox|banner_?ads|textads|adsocial)(?:$|[\s_-])/i;
  const BUILTIN_ADBLOCK_COSMETIC_CSS = `
    ${ADBLOCK_SLOT_SELECTOR},
    [data-adblock-extract-collapsed="true"] {
      display: none !important;
    }
  `;

  // ---- content.js:151-173 ----
  const state = {
    adblockEnabled: false,
    adblockCosmeticStatus: 'off',
    adblockCss: '',
    adblockRepairTimer: null,
    adblockRepairAttempts: 0,
    adblockObserver: null,
    adblockMarked: new Set(),
    adblockSweepScheduled: false,
    adblockSweepRoots: new Set(),
    adblockWaitingForDom: false,
  };


  // ---- content.js:174-277 ----
  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function normalizeDomain(value) {
    // Solo strings (mismo criterio que adblock.js): un numero suelto se convertiria en la
    // IP 0.0.0.5 y compararia mal contra la allowlist.
    if (typeof value !== 'string') return '';
    const raw = value.trim().toLowerCase();
    if (!raw) return '';
    try {
      return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  function currentDomain() {
    return normalizeDomain(window.location.href);
  }

  function isDomainAllowed(domain, allowlist) {
    const normalized = normalizeDomain(domain);
    if (!normalized) return false;
    // Igual que DNR: la excepción cubre el host exacto y sus subdominios.
    return allowlist.slice(0, 100).some((item) => {
      const entry = normalizeDomain(item);
      return Boolean(entry) && (normalized === entry || normalized.endsWith(`.${entry}`));
    });
  }

  function sourceSettingsMap(settings) {
    const sources = new Map();
    const add = (source, fallbackId = '') => {
      const id = source?.id || fallbackId;
      if (id) sources.set(id, { ...source, id });
    };
    if (Array.isArray(settings?.sources)) settings.sources.forEach((source) => add(source));
    else Object.entries(settings?.sources || {}).forEach(([id, source]) => add(source, id));
    if (Array.isArray(settings?.customSources)) settings.customSources.forEach((source) => add(source));
    return sources;
  }

  function activeCosmeticRules(settings, filters) {
    const categories = settings?.categories || {};
    const configured = sourceSettingsMap(settings);
    const cached = filters?.sources instanceof Map
      ? [...filters.sources.entries()]
      : Array.isArray(filters?.sources)
        ? filters.sources.map((source) => [source.id || source.sourceId, source])
        : Object.entries(filters?.sources || {});

    const queues = [];
    for (const [sourceId, data] of cached) {
      const source = configured.get(sourceId);
      // Exige fuente configurada Y origen identico: una entrada de cache huerfana (de una
      // lista que ya no esta, o con otra URL) no debe aplicar sus selectores.
      if (!source || !data || data.sourceUrl !== source.url) continue;
      if (data.schemaVersion && data.schemaVersion !== 1) continue;
      const category = source.category || data.category;
      if (source.enabled === false || data.enabled === false) continue;
      if (category && categories[category] === false) continue;
      const sourceRules = data.cosmeticRules || data.cosmetic || [];
      if (Array.isArray(sourceRules) && sourceRules.length) queues.push(sourceRules.slice(0, 2500));
    }
    if (Array.isArray(filters?.cosmeticRules) && filters.cosmeticRules.length) {
      queues.push(filters.cosmeticRules.slice(0, 1500));
    }

    const rules = [];
    for (let index = 0; rules.length < 8000; index += 1) {
      let added = false;
      for (const queue of queues) {
        if (index >= queue.length) continue;
        rules.push(queue[index]);
        added = true;
        if (rules.length >= 8000) break;
      }
      if (!added) break;
    }
    return rules;
  }

  function remoteCosmeticCss(settings, filters) {
    const api = globalThis.AdblockExtractFilters;
    if (!api || typeof api.buildCosmeticCss !== 'function') return '';
    try {
      return api.buildCosmeticCss(activeCosmeticRules(settings, filters), {
        domain: currentDomain(),
        maxRules: 5000,
        maxBytes: 262144,
      });
    } catch {
      return '';
    }
  }

  function adblockCosmeticCss(settings, filters) {
    return `${BUILTIN_ADBLOCK_COSMETIC_CSS}\n${remoteCosmeticCss(settings, filters)}`;
  }

  // Una actualizacion propia escribe status, cache, metadata y status final: sin agrupar,
  // cada pestana abierta reconstruye el CSS cuatro o cinco veces por la misma informacion
  // (y cada reescritura de un <style> obliga al navegador a repintar la pagina). El worker

  // ---- content.js:279-407 ----
  const ADBLOCK_COSMETIC_DEBOUNCE_MS = 250;
  let adblockCosmeticTimer = null;
  let adblockCosmeticsFingerprint = '';

  function adblockCosmeticFingerprint(settings, filters) {
    const sources = Object.entries(filters || {})
      .map(([id, data]) => `${id}|${data?.sourceUrl || ''}|${data?.revision || ''}|${data?.counts?.cosmeticRules ?? (data?.cosmeticRules?.length ?? 0)}`)
      .sort()
      .join(';');
    const configuradas = [...(settings?.customSources || []), ...Object.values(settings?.sources || {})]
      .map((source) => `${source?.id}:${source?.enabled === false ? 0 : 1}:${source?.url || ''}`)
      .sort()
      .join(';');
    return [
      settings?.enabled === false ? 0 : 1,
      settings?.cosmetic === false ? 0 : 1,
      (settings?.allowlist || []).join(','),
      JSON.stringify(settings?.categories || {}),
      configuradas,
      sources,
    ].join('|');
  }

  function scheduleAdblockCosmeticSync() {
    if (adblockCosmeticTimer !== null) return;
    adblockCosmeticTimer = window.setTimeout(() => {
      adblockCosmeticTimer = null;
      void syncAdblockCosmetics();
    }, ADBLOCK_COSMETIC_DEBOUNCE_MS);
  }

  function setAdblockCosmeticStatus(status) {
    state.adblockCosmeticStatus = status;
    document.documentElement?.setAttribute('data-click-extractor-cosmetic-status', status);
  }

  function cosmeticStyleApplied(style) {
    try {
      return Boolean(style?.sheet && style.sheet.cssRules && style.sheet.cssRules.length);
    } catch {
      return false;
    }
  }

  function scheduleAdblockCosmeticRepair() {
    if (!state.adblockEnabled || state.adblockRepairTimer || state.adblockRepairAttempts >= 2) return;
    const style = document.getElementById(ADBLOCK_STYLE_ID);
    if (style && style.textContent === state.adblockCss) return;
    state.adblockRepairTimer = window.setTimeout(() => {
      state.adblockRepairTimer = null;
      state.adblockRepairAttempts += 1;
      void syncAdblockCosmetics();
    }, 180);
  }

  function applyAdblockCosmetics(settings, filters = {}) {
    const domain = currentDomain();
    const allowlist = Array.isArray(settings?.allowlist) ? settings.allowlist : [];
    const categories = settings?.categories || {};
    const hasActiveCategory = !settings?.categories || Object.values(categories).some(Boolean);
    const shouldApply = Boolean(settings?.enabled && settings?.cosmetic && hasActiveCategory && !isDomainAllowed(domain, allowlist));
    const existing = document.getElementById(ADBLOCK_STYLE_ID);
    state.adblockEnabled = shouldApply;

    if (!shouldApply) {
      existing?.remove();
      state.adblockCss = '';
      state.adblockRepairAttempts = 0;
      setAdblockCosmeticStatus('off');
      stopAdblockObserver();
      return;
    }

    const css = adblockCosmeticCss(settings, filters);
    if (state.adblockCss !== css) state.adblockRepairAttempts = 0;
    state.adblockCss = css;
    try {
      if (existing) {
        // Reescribir un <style> con el mismo texto igual obliga al navegador a reparsear y
        // repintar la pagina: solo se toca si el CSS cambio de verdad.
        if (existing.textContent !== css) existing.textContent = css;
      } else {
        const style = document.createElement('style');
        style.id = ADBLOCK_STYLE_ID;
        style.textContent = css;
        (document.head || document.documentElement).append(style);
      }
    } catch {
      setAdblockCosmeticStatus('degraded');
      return;
    }

    const appliedStyle = document.getElementById(ADBLOCK_STYLE_ID);
    setAdblockCosmeticStatus(cosmeticStyleApplied(appliedStyle) ? 'active' : 'degraded');
    queueAdblockSweep(document);
    startAdblockObserver();
  }

  async function syncAdblockCosmetics() {
    try {
      const stored = await chrome.storage.local.get([
        ADBLOCK_STORAGE_KEY,
        ADBLOCK_COSMETIC_STORAGE_KEY,
      ]);
      const cosmeticFilters = stored[ADBLOCK_COSMETIC_STORAGE_KEY] || {};
      const value = stored[ADBLOCK_STORAGE_KEY] || {};
      const settings = {
        enabled: value.enabled !== false,
        cosmetic: value.cosmetic !== false,
        allowlist: Array.isArray(value.allowlist) ? value.allowlist : [],
        categories: value.categories || {},
        sources: value.sources || {},
        customSources: Array.isArray(value.customSources) ? value.customSources : [],
      };
      // Nada que cambió: no se vuelve a leer ni a reconstruir. El style ya aplicado sigue
      // en su sitio, y si una página lo borró lo repone scheduleAdblockCosmeticRepair (que
      // compara el texto del style con state.adblockCss).
      const fingerprint = adblockCosmeticFingerprint(settings, cosmeticFilters);
      if (fingerprint === adblockCosmeticsFingerprint && state.adblockCss
        && cosmeticStyleApplied(document.getElementById(ADBLOCK_STYLE_ID))) {
        return;
      }
      adblockCosmeticsFingerprint = fingerprint;
      applyAdblockCosmetics(settings, cosmeticFilters);
    } catch {
      // Un sitio puede restringir storage en su contexto; el bloqueo de red sigue activo.
    }
  }


  // ---- content.js:408-410 ----
  function isElement(value) {
    return value instanceof Element;
  }

  // ---- content.js:420-424 ----
  function isUiElement(element) {
    if (!isElement(element)) return false;
    if (element.hasAttribute(UI_ATTR)) return true;
    return Boolean(element.closest(`[${UI_ATTR}]`));
  }

  // ---- content.js:426-708 ----
  function isAdFrameElement(element) {
    if (!isElement(element) || element.localName !== 'iframe') return false;
    try {
      const hostname = new URL(element.src, window.location.href).hostname.toLowerCase();
      return ADBLOCK_FRAME_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
    } catch {
      return false;
    }
  }

  function isAdSlotElement(element) {
    if (!isElement(element) || isUiElement(element)) return false;
    if (isAdFrameElement(element)) return true;
    try {
      return element.matches(ADBLOCK_SLOT_SELECTOR);
    } catch {
      return false;
    }
  }

  function adContainerFor(element) {
    let current = element.parentElement;
    for (let depth = 0; depth < 6 && current; depth += 1) {
      if (isAdSlotElement(current)) return current;
      if (isUiElement(current)) break;
      current = current.parentElement;
    }
    return element;
  }

  function elementSize(element, useStoredSize = false) {
    if (useStoredSize) {
      const stored = element.getAttribute(ADBLOCK_SIZE_ATTR)?.split('x').map(Number);
      if (stored?.length === 2 && stored.every(Number.isFinite)) {
        return { width: stored[0], height: stored[1] };
      }
    }
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  function markAdSlot(element, reason = 'selector') {
    if (!isElement(element) || !element.isConnected || isUiElement(element) || element === document.documentElement || element === document.body) return false;
    const currentSize = elementSize(element);
    const size = currentSize.width > 0 && currentSize.height > 0
      ? currentSize
      : elementSize(element, true);
    state.adblockMarked.add(element);
    element.setAttribute(ADBLOCK_REASON_ATTR, reason);
    element.setAttribute(ADBLOCK_SIZE_ATTR, `${Math.round(size.width)}x${Math.round(size.height)}`);
    element.setAttribute(ADBLOCK_COLLAPSED_ATTR, 'true');
    return true;
  }

  function clearAdSlot(element) {
    state.adblockMarked.delete(element);
    element.removeAttribute(ADBLOCK_COLLAPSED_ATTR);
    element.removeAttribute(ADBLOCK_REASON_ATTR);
    element.removeAttribute(ADBLOCK_SIZE_ATTR);
  }

  function hasAdMarker(element) {
    const marker = [
      element.id || '',
      element.getAttribute('class') || '',
      element.getAttribute('role') || '',
      element.getAttribute('aria-label') || '',
      element.getAttribute('title') || '',
      element.getAttribute('data-ad-client') || '',
      element.getAttribute('data-ad-slot') || '',
      element.getAttribute('data-ad-unit') || '',
      element.getAttribute('data-ad-container') || '',
      element.getAttribute('data-ad-status') || '',
      element.getAttribute('data-google-ad-status') || '',
      element.getAttribute('data-ad-state') || '',
    ].join(' ');
    return ADBLOCK_MARKER_RE.test(marker);
  }

  function hasAdAncestor(element) {
    let current = element.parentElement;
    for (let depth = 0; depth < 6 && current; depth += 1) {
      if (isUiElement(current)) break;
      if (isAdSlotElement(current) || hasAdMarker(current)) return true;
      current = current.parentElement;
    }
    return false;
  }

  function hasMarkedAdAncestor(element) {
    let current = element;
    for (let depth = 0; depth < 6 && current; depth += 1) {
      if (state.adblockMarked.has(current)) return true;
      current = current.parentElement;
    }
    return false;
  }

  function isLikelyAdPlaceholder(element, useStoredSize = false) {
    if (!isElement(element) || isUiElement(element) || element === document.documentElement || element === document.body) return false;
    if (isAdSlotElement(element)) return true;

    let size;
    try {
      size = elementSize(element, useStoredSize);
    } catch {
      return false;
    }
    if ((element.textContent || '').trim()) return false;
    if (size.width < 300 || size.height < 180) return false;

    const interactive = element.querySelector('img, video, canvas, button, a, input, select, textarea, form, object, embed');
    if (interactive) return false;
    const frames = Array.from(element.querySelectorAll('iframe'));
    if (frames.some((frame) => !isAdSlotElement(frame))) return false;
    if (frames.length > 0) return true;
    if (hasAdMarker(element)) return true;

    let styles;
    let beforeStyles;
    let afterStyles;
    try {
      styles = getComputedStyle(element);
      beforeStyles = getComputedStyle(element, '::before');
      afterStyles = getComputedStyle(element, '::after');
    } catch {
      return false;
    }
    const background = `${styles.backgroundImage} ${styles.background} ${beforeStyles.backgroundImage} ${afterStyles.backgroundImage}`;
    return /repeating-linear-gradient|repeating-radial-gradient/i.test(background) && size.height >= 220 && hasAdAncestor(element);
  }

  function hasAdDescendant(element) {
    if (element.querySelector?.(ADBLOCK_SLOT_SELECTOR)) return true;
    return Array.from(element.querySelectorAll('iframe')).some(isAdFrameElement);
  }

  function reconcileAdMarkers() {
    for (const element of [...state.adblockMarked]) {
      if (!element.isConnected) {
        clearAdSlot(element);
        continue;
      }
      const reason = element.getAttribute(ADBLOCK_REASON_ATTR);
      const stillSelector = reason === 'selector' && (isAdSlotElement(element) || hasAdDescendant(element));
      const stillPlaceholder = reason === 'placeholder' && isLikelyAdPlaceholder(element, true);
      if (!stillSelector && !stillPlaceholder) clearAdSlot(element);
    }
  }

  function collapseDetectedAdSlots(root = document, deep = root === document) {
    const candidates = new Map();
    const scanSelector = 'div, section, aside, article, main, figure, ins, iframe';
    const roots = new Set();

    if (isElement(root)) roots.add(root);
    if (root?.querySelectorAll) {
      root.querySelectorAll(ADBLOCK_SLOT_SELECTOR).forEach((element) => roots.add(element));
      if (deep) root.querySelectorAll(scanSelector).forEach((element) => roots.add(element));
      else if (isElement(root)) Array.from(root.children).forEach((element) => roots.add(element));
    }

    for (const element of roots) {
      let reason = '';
      if (isAdSlotElement(element)) reason = 'selector';
      else if (isLikelyAdPlaceholder(element)) reason = 'placeholder';
      if (!reason) continue;
      const container = adContainerFor(element);
      candidates.set(container, container === element ? reason : 'selector');
    }

    for (const [element, reason] of candidates) markAdSlot(element, reason);
    reconcileAdMarkers();
  }

  function addAdblockSweepRoot(root) {
    if (!root) return;
    if (root === document) {
      state.adblockSweepRoots.clear();
      state.adblockSweepRoots.add(document);
      return;
    }
    if (state.adblockSweepRoots.has(document) || state.adblockSweepRoots.has(root)) return;
    if (state.adblockSweepRoots.size >= 64) {
      state.adblockSweepRoots.clear();
      state.adblockSweepRoots.add(document);
      return;
    }
    state.adblockSweepRoots.add(root);
  }

  function queueAdblockSweep(root = document) {
    if (!state.adblockEnabled) return;
    if (isElement(root)) {
      let current = root;
      for (let depth = 0; depth < 6 && current; depth += 1) {
        addAdblockSweepRoot(current);
        current = current.parentElement;
      }
    } else {
      addAdblockSweepRoot(root);
    }
    if (state.adblockSweepScheduled) return;
    state.adblockSweepScheduled = true;
    window.setTimeout(() => {
      state.adblockSweepScheduled = false;
      if (!state.adblockEnabled) return;
      const pendingRoots = [...state.adblockSweepRoots];
      state.adblockSweepRoots.clear();
      for (const pendingRoot of pendingRoots) collapseDetectedAdSlots(pendingRoot, pendingRoot === document);
    }, 0);
  }

  function stopAdblockObserver() {
    state.adblockObserver?.disconnect();
    state.adblockObserver = null;
    if (state.adblockRepairTimer) window.clearTimeout(state.adblockRepairTimer);
    state.adblockRepairTimer = null;
    state.adblockSweepScheduled = false;
    state.adblockSweepRoots.clear();
    state.adblockWaitingForDom = false;
    for (const element of [...state.adblockMarked]) clearAdSlot(element);
  }

  function startAdblockObserver() {
    if (state.adblockObserver) return;
    if (!document.documentElement) {
      if (!state.adblockWaitingForDom) {
        state.adblockWaitingForDom = true;
        document.addEventListener('DOMContentLoaded', () => {
          state.adblockWaitingForDom = false;
          if (state.adblockEnabled) startAdblockObserver();
        }, { once: true });
      }
      return;
    }
    state.adblockWaitingForDom = false;
    state.adblockObserver = new MutationObserver((mutations) => {
      if (state.adblockEnabled && !document.getElementById(ADBLOCK_STYLE_ID)) scheduleAdblockCosmeticRepair();
      for (const mutation of mutations) {
        const currentStyle = document.getElementById(ADBLOCK_STYLE_ID);
        if (currentStyle && (mutation.target === currentStyle || mutation.target.parentElement === currentStyle)) {
          scheduleAdblockCosmeticRepair();
          continue;
        }
        if (mutation.type === 'characterData') {
          const parent = mutation.target.parentElement;
          if (parent && (state.adblockMarked.has(parent) || hasMarkedAdAncestor(parent) || isAdSlotElement(parent) || hasAdAncestor(parent))) {
            queueAdblockSweep(parent);
          }
          continue;
        }
        const target = mutation.target;
        queueAdblockSweep(target);
        if (mutation.type === 'attributes') continue;
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) queueAdblockSweep(node);
        }
      }
    });
    // Se observan solo atributos que suelen marcar un slot; style se excluye para no recorrer páginas con animaciones.
    state.adblockObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'class',
        'id',
        'src',
        'aria-label',
        'title',
        'data-ad-status',
        'data-google-ad-status',
        'data-ad-state',
        'data-ad-client',
        'data-ad-slot',
        'data-ad-unit',
        'data-ad-container',
      ],
    });
    queueAdblockSweep(document);
  }

  // ---- content.js original:1349-1355 ----
  // El content script corre en cada pestaña y los ajustes pueden cambiar desde la pagina de
  // opciones o desde el popup mientras tanto: sin este listener el bloqueo en memoria se
  // quedaria viejo hasta la proxima navegacion.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes[ADBLOCK_STORAGE_KEY] || changes[ADBLOCK_COSMETIC_STORAGE_KEY]) {
      scheduleAdblockCosmeticSync();
    }
  });
  void syncAdblockCosmetics();

  // Fin del bloqueador. El resto del content.js original (inspector) no se copia.
})();
