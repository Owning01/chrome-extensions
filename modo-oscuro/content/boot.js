/**
 * Modo Oscuro, content script.
 *
 * Corre en document_start, solo en el frame superior. Decide tres cosas, en
 * este orden:
 *
 * 1. Si el dominio está en la lista de redes bloqueadas, corta la carga y
 *    muestra una pantalla de bloqueo.
 * 2. Si el sitio ya es oscuro y hay que respetarlo, no inyecta nada.
 * 3. Si no, arma el CSS del motor y lo mantiene vivo.
 *
 * La detección de sitios oscuros se aprende: queda en sessionStorage para esta
 * pestaña y en chrome.storage para las próximas visitas. Así la segunda visita
 * no parpadea.
 */
(function () {
  "use strict";

  const MO = globalThis.MO;
  const MOCSS = globalThis.MOEngine;
  if (!MO || !MOCSS || globalThis.__moBooted) return;
  if (window.top !== window) return;
  if (!["http:", "https:", "file:"].includes(location.protocol)) return;
  const isPdf = MO.isPdfUrl(location.href);
  globalThis.__moBooted = true;

  const STYLE_ID = "mo-style";
  const PDF_FILTER_ID = "mo-pdf-filter";
  const PDF_OVERLAY_ID = "mo-pdf-overlay";
  const BLOCK_ID = "mo-block-root";
  const DARK_SESSION = "modo-oscuro:dark";
  const ALLOW_SESSION = "modo-oscuro:allow";
  const ALLOW_MINUTES = 5;
  const DARK_MAX = 0.2;
  const DARK_LIGHT = 0.55;
  const DARK_CACHE_MAX = 800;
  const PROBE_DELAYS = [0, 400, 1200, 3000, 6000];
  const SAMPLE_POINTS = [
    [0.5, 0.12],
    [0.18, 0.35],
    [0.5, 0.4],
    [0.82, 0.35],
    [0.25, 0.75],
    [0.5, 0.8],
    [0.75, 0.75],
  ];

  const media = window.matchMedia("(prefers-color-scheme: dark)");

  let settings = MO.normalizeSettings(null);
  let darkCache = {};
  let settingsLoaded = false;
  let paused = false;
  let nativeDark = false;
  let cachedDark = false;
  let probed = false;
  let appliedEngine = "apagado";
  let result = null;
  let blocker = null;
  let overlay = null;
  let styleEl = null;
  let lastCss = "";
  let lastReport = "";
  let timer = 0;
  let probeTimer = 0;
  let probeIndex = 0;
  let reblockTimer = 0;
  let darkWriteTimer = 0;
  let observer = null;
  let listening = false;

  const host = () => MO.hostFromUrl(location.href);
  const context = () => ({ now: new Date(), prefersDark: media.matches });

  function readSession(key) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeSession(key, value) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch {
      /* almacenamiento bloqueado por el sitio */
    }
  }

  function send(message) {
    if (!chrome.runtime || !chrome.runtime.id) return Promise.resolve(null);
    try {
      return chrome.runtime.sendMessage(message).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  /** Motor elegido a mano en este sitio, el único que gana sobre la detección. */
  function explicitEngine() {
    const rule = settings.sites[host()];
    const engine = rule && rule.engine;
    return engine === "filtro" || engine === "nativo" ? engine : "";
  }

  function protectDark() {
    return settings.skipDark && !explicitEngine();
  }

  // --- estado ----------------------------------------------------------------------

  function state() {
    const protect = protectDark();
    const current = blocker || MO.blockerState(settings, host());
    let reason = "";
    if (overlay) reason = "blocked";
    else if (paused) reason = "paused";
    else if (nativeDark && protect) reason = "native-dark";
    else if (result) reason = result.reason;
    const configured = result
      ? result.configured
      : (settings.sites[host()] && settings.sites[host()].engine) || settings.engine;
    return {
      host: host(),
      active: appliedEngine !== "apagado",
      engine: appliedEngine,
      configured,
      paused,
      nativeDark: nativeDark && protect,
      cachedDark,
      blocked: Boolean(overlay),
      siteRule: result ? result.siteRule : Boolean(settings.sites[host()]),
      reason,
      blocker: {
        enabled: current.enabled,
        listed: current.listed,
        allowed: current.allowed,
      },
    };
  }

  function report() {
    if (!chrome.runtime || !chrome.runtime.id) return;
    const snapshot = JSON.stringify(state());
    if (snapshot === lastReport) return;
    lastReport = snapshot;
    send({ type: "mo:state", state: state() });
  }

  // --- estilo ---------------------------------------------------------------------

  function setStyle(css) {
    if (css === lastCss && (!css || (styleEl && styleEl.isConnected))) return;
    lastCss = css;
    if (!css) {
      if (styleEl) {
        styleEl.remove();
        styleEl = null;
      }
      return;
    }
    if (!document.documentElement) {
      setTimeout(() => {
        lastCss = "";
        setStyle(css);
      }, 10);
      return;
    }
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.createElement("style");
      styleEl.id = STYLE_ID;
      styleEl.setAttribute("data-modo-oscuro", "1");
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = css;
  }

  /**
   * El visor de PDF dibuja la hoja y los costados en una misma superficie. Un
   * filtro normal invierte todo y vuelve claros los costados. Este overlay
   * invierte solo los tonos claros y deja el gris del visor como está.
   */
  function pdfSideColor() {
    try {
      const node = document.body || document.documentElement;
      const match = /^rgba?\(\s*(\d+)/.exec(getComputedStyle(node).backgroundColor);
      return match ? Number(match[1]) : 40;
    } catch {
      return 40;
    }
  }

  function setPdfOverlay(active, cfg) {
    let svg = document.getElementById(PDF_FILTER_ID);
    let overlayEl = document.getElementById(PDF_OVERLAY_ID);
    if (!active) {
      if (overlayEl) overlayEl.remove();
      if (svg) svg.remove();
      return;
    }
    if (!document.documentElement) return;

    const ns = "http://www.w3.org/2000/svg";
    const tables = MOCSS.pdfTables(cfg || {}, pdfSideColor());
    if (!svg) {
      svg = document.createElementNS(ns, "svg");
      svg.id = PDF_FILTER_ID;
      svg.setAttribute("width", "0");
      svg.setAttribute("height", "0");
      svg.style.position = "absolute";
      const filter = document.createElementNS(ns, "filter");
      filter.id = "moPdfLut";
      filter.setAttribute("color-interpolation-filters", "sRGB");
      const transfer = document.createElementNS(ns, "feComponentTransfer");
      ["R", "G", "B"].forEach((channel, index) => {
        const func = document.createElementNS(ns, `feFunc${channel}`);
        func.setAttribute("type", "table");
        func.setAttribute("data-mo-channel", String(index));
        transfer.appendChild(func);
      });
      filter.appendChild(transfer);
      svg.appendChild(filter);
      document.documentElement.appendChild(svg);
    }
    Array.from(svg.querySelectorAll("[data-mo-channel]")).forEach((func) => {
      func.setAttribute("tableValues", tables[Number(func.getAttribute("data-mo-channel"))]);
    });

    if (!overlayEl) {
      overlayEl = document.createElement("div");
      overlayEl.id = PDF_OVERLAY_ID;
      overlayEl.style.cssText =
        "position:fixed;left:0;right:0;top:56px;bottom:0;z-index:2147483000;pointer-events:none;" +
        "backdrop-filter:grayscale(1) url(#moPdfLut);" +
        "-webkit-backdrop-filter:grayscale(1) url(#moPdfLut);";
      (document.body || document.documentElement).appendChild(overlayEl);
    }
  }

  /**
   * Corre una medición con el CSS propio desconectado un instante. Así se leen
   * los colores reales del sitio y no el blanco que fuerza el motor de filtro.
   * Todo pasa en la misma tarea, sin pintar en el medio.
   */
  function withPageColors(fn) {
    const style = styleEl;
    const attached = Boolean(style && style.isConnected);
    if (attached) style.remove();
    try {
      return fn();
    } finally {
      if (attached && style && !style.isConnected && document.documentElement) {
        (document.head || document.documentElement).appendChild(style);
      }
    }
  }

  // --- detección de sitios oscuros -------------------------------------------------

  function backgroundLuminance(element) {
    if (!element) return null;
    try {
      return MOCSS.luminance(getComputedStyle(element).backgroundColor);
    } catch {
      return null;
    }
  }

  function median(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /** Color de fondo que se ve de verdad en varios puntos de la ventana. */
  function surfaceSamples() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (!width || !height) return [];
    const values = [];
    for (const [fx, fy] of SAMPLE_POINTS) {
      let stack = [];
      try {
        stack = document.elementsFromPoint(
          Math.round(width * fx),
          Math.round(height * fy),
        );
      } catch {
        stack = [];
      }
      for (const element of stack) {
        const value = backgroundLuminance(element);
        if (value === null) continue;
        values.push(value);
        break;
      }
    }
    return values;
  }

  function metaText(name) {
    const meta = document.querySelector(`meta[name="${name}" i]`);
    return meta ? String(meta.getAttribute("content") || "").toLowerCase() : "";
  }

  function measureDark() {
    const html = document.documentElement;
    if (!html) return "unknown";
    const body = document.body;
    const htmlLum = backgroundLuminance(html);
    const bodyLum = backgroundLuminance(body);
    const textLum = body ? MOCSS.luminance(getComputedStyle(body).color) : null;
    const scheme = `${getComputedStyle(html).colorScheme || ""} ${metaText("color-scheme")}`;
    const declared = /\bdark\b/.test(scheme.toLowerCase());
    const theme = MOCSS.luminance(metaText("theme-color"));
    const sample = median(surfaceSamples());

    // Lo que se ve manda: si la superficie visible es oscura, listo.
    if (sample !== null && sample <= DARK_MAX) return "dark";
    if (sample !== null && sample >= DARK_LIGHT && !(declared && media.matches)) {
      return "light";
    }

    // Si no hay muestras, el fondo del body (o del html) es la segunda fuente.
    const shown = bodyLum !== null ? bodyLum : htmlLum;
    if (shown !== null && shown <= DARK_MAX) return "dark";
    if (shown !== null && shown >= DARK_LIGHT && !declared) return "light";

    // Tema declarado que sigue al sistema y texto claro: el sitio ya es oscuro.
    if (declared && media.matches && (textLum === null || textLum >= 0.5)) {
      return "dark";
    }

    // Barra del navegador oscura y texto claro: última señal razonable.
    if (theme !== null && theme <= 0.12 && (textLum === null || textLum >= 0.5)) {
      return "dark";
    }
    if (textLum !== null && textLum >= 0.75 && shown !== null && shown <= 0.4) {
      return "dark";
    }
    return "unknown";
  }

  function pageIsDark() {
    return withPageColors(measureDark);
  }

  /**
   * Señal rápida antes de inyectar. Si el fondo ya es oscuro o el sitio declara
   * un tema oscuro fijo, no se aplica nada. La sonda completa confirma después.
   */
  function quickDarkHint() {
    const html = document.documentElement;
    if (!html) return false;
    const body = document.body;
    const bodyLum = backgroundLuminance(body);
    if (bodyLum !== null) {
      if (bodyLum <= DARK_MAX) return true;
      // Un body claro manda sobre un html oscuro usado para el overscroll.
      if (bodyLum >= DARK_LIGHT) return false;
    }
    const inlineBody = body ? MOCSS.luminance(body.style.backgroundColor) : null;
    if (inlineBody !== null && inlineBody <= DARK_MAX) return true;
    const htmlLum = backgroundLuminance(html);
    if (htmlLum !== null && htmlLum <= DARK_MAX) return true;
    let scheme = "";
    try {
      scheme = String(getComputedStyle(html).colorScheme || "").toLowerCase();
    } catch {
      scheme = "";
    }
    const declared = `${scheme} ${metaText("color-scheme")}`.toLowerCase();
    if (/\bdark\b/.test(declared) && !/\blight\b/.test(declared)) return true;
    return false;
  }

  function freshDarkCache(raw) {
    const now = Date.now();
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [key, value] of Object.entries(raw)) {
      const hostKey = MO.normalizeHost(key);
      const time = Number(value);
      if (!hostKey || !Number.isFinite(time)) continue;
      if (now - time > MO.DARK_TTL || time > now + 60000) continue;
      out[hostKey] = time;
    }
    return out;
  }

  function persistDark() {
    clearTimeout(darkWriteTimer);
    darkWriteTimer = setTimeout(() => {
      const now = Date.now();
      const entries = Object.entries(darkCache)
        .filter(([, time]) => now - time <= MO.DARK_TTL)
        .sort((a, b) => b[1] - a[1])
        .slice(0, DARK_CACHE_MAX);
      darkCache = Object.fromEntries(entries);
      try {
        chrome.storage.local.set({ [MO.DARK_KEY]: darkCache }).catch(() => {});
      } catch {
        /* extensión recargada */
      }
    }, 250);
  }

  function rememberDark(hostKey) {
    if (!hostKey) return;
    darkCache[hostKey] = Date.now();
    writeSession(DARK_SESSION, "1");
    cachedDark = true;
    persistDark();
  }

  function forgetDark(hostKey) {
    if (hostKey) delete darkCache[hostKey];
    writeSession(DARK_SESSION, null);
    cachedDark = false;
    persistDark();
  }

  /** Vuelve a decidir sin esperar: útil para «Revisar» y para olvidar la caché. */
  function refreshDark() {
    forgetDark(host());
    nativeDark = false;
    probed = false;
    if (!isPdf && protectDark() && quickDarkHint()) {
      nativeDark = true;
      rememberDark(host());
    }
    apply();
  }

  // --- sonda -----------------------------------------------------------------------

  function needsProbe() {
    return Boolean(
      settingsLoaded &&
        !isPdf &&
        settings.skipDark &&
        !explicitEngine() &&
        !paused &&
        !overlay &&
        !nativeDark &&
        !probed &&
        result &&
        result.active,
    );
  }

  function probe() {
    clearTimeout(probeTimer);
    if (!needsProbe()) return;
    const verdict = pageIsDark();
    if (verdict === "dark") {
      nativeDark = true;
      rememberDark(host());
      apply();
      return;
    }
    if (verdict === "light") {
      probed = true;
      return;
    }
    scheduleProbe(true);
  }

  function scheduleProbe(again) {
    if (!needsProbe()) return;
    if (!again) probeIndex = 0;
    clearTimeout(probeTimer);
    if (probeIndex >= PROBE_DELAYS.length) return;
    const delay = again ? PROBE_DELAYS[probeIndex++] : PROBE_DELAYS[0];
    if (!again) probeIndex = 1;
    probeTimer = setTimeout(probe, delay);
  }

  // --- bloqueo de redes ------------------------------------------------------------

  function allowUntil() {
    const value = Number(readSession(ALLOW_SESSION));
    return Number.isFinite(value) && value > Date.now() ? value : 0;
  }

  function allowTemporarily() {
    const until = Date.now() + ALLOW_MINUTES * 60 * 1000;
    writeSession(ALLOW_SESSION, String(until));
    return until;
  }

  function scheduleReblock(until) {
    clearTimeout(reblockTimer);
    const delay = Math.max(0, until - Date.now());
    if (delay > 2147483647) return;
    reblockTimer = setTimeout(() => {
      const current = MO.blockerState(settings, host());
      if (current.blocked) showBlock(current);
    }, delay);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function blockButton(label, action, className) {
    const button = el("button", className, label);
    button.type = "button";
    button.dataset.act = action;
    return button;
  }

  function paintBlock(info) {
    if (document.getElementById(BLOCK_ID)) return;
    const doc = document.documentElement;
    if (!doc) return;
    const root = document.createElement("div");
    root.id = BLOCK_ID;
    root.setAttribute(
      "style",
      "position:fixed;inset:0;z-index:2147483647;display:block;margin:0;padding:0;border:0;background:#0f1113;",
    );
    const shadow = root.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      .wrap {
        position: fixed; inset: 0; display: grid; place-items: center;
        padding: 24px; background: #0f1113; color: #eceef1;
        font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      }
      .card { width: min(440px, 100%); display: grid; gap: 13px; }
      .mark {
        width: 38px; height: 38px; border-radius: 50%;
        background: #eceef1; position: relative; overflow: hidden;
      }
      .mark::after {
        content: ""; position: absolute; inset: 0;
        background: #e0a44e; clip-path: inset(0 0 0 50%);
      }
      .eyebrow {
        margin: 0; font-size: 11.5px; letter-spacing: 0.08em;
        text-transform: uppercase; color: #a3a8b0;
      }
      h1 { margin: 0; font-size: 25px; line-height: 1.15; font-weight: 650; }
      .host {
        margin: 0; font-size: 14px; color: #e0a44e;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        overflow-wrap: anywhere;
      }
      p { margin: 0; color: #a3a8b0; }
      .actions {
        display: grid; grid-template-columns: 1fr 1fr; gap: 8px;
        margin-top: 5px;
      }
      button {
        font: inherit; min-height: 40px; padding: 8px 12px; border-radius: 9px;
        border: 1px solid #454c57; background: #1b1e23; color: #eceef1;
        cursor: pointer;
      }
      button:hover { background: #242830; }
      button.primary {
        grid-column: 1 / -1; background: #e0a44e; border-color: #e0a44e;
        color: #20160a; font-weight: 600;
      }
      button.primary:hover { background: #eab568; }
      .links {
        display: flex; flex-wrap: wrap; gap: 6px 16px;
        justify-content: center; padding-top: 3px;
      }
      button.link {
        min-height: 0; padding: 0; border: 0; background: none;
        color: #a3a8b0; text-decoration: underline;
        text-underline-offset: 3px; font-size: 13px;
      }
      button.link:hover { background: none; color: #eceef1; }
      .status { min-height: 18px; font-size: 12.5px; color: #e08974; }
      @media (prefers-reduced-motion: no-preference) {
        .card { animation: mo-in 0.18s ease-out; }
        @keyframes mo-in {
          from { opacity: 0; transform: translateY(6px); }
        }
      }
    `;

    const wrap = el("div", "wrap");
    const card = el("div", "card");
    card.append(
      el("span", "mark"),
      el("p", "eyebrow", "Modo Oscuro"),
      el("h1", "", "Red social bloqueada"),
      el("p", "host", info.host),
      el(
        "p",
        "",
        "El bloqueo de redes está activo. Podés volver, permitir este sitio unos minutos o permitirlo siempre.",
      ),
    );

    const actions = el("div", "actions");
    actions.append(
      blockButton("Volver", "back"),
      blockButton("Permitir siempre", "always"),
      blockButton(`Permitir ${ALLOW_MINUTES} minutos`, "temp", "primary"),
    );

    const status = el("p", "status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const links = el("div", "links");
    links.append(
      blockButton("Editar la lista de bloqueo", "options", "link"),
      blockButton("Desactivar el bloqueo", "off", "link"),
    );

    card.append(actions, status, links);
    wrap.append(card);
    shadow.append(style, wrap);
    doc.append(root);

    // El parser pudo alcanzar a crear contenido antes de la decisión. Se borra
    // para que la página no quede usable detrás de la pantalla.
    try {
      if (document.body) document.body.replaceChildren();
      for (const child of Array.from(doc.children)) {
        if (child.tagName !== "HEAD" && child !== root) child.remove();
      }
    } catch {
      /* el sitio bloqueó el acceso al DOM */
    }

    shadow.addEventListener("click", async (event) => {
      const button = event.target.closest("button[data-act]");
      if (!button) return;
      const act = button.dataset.act;
      if (act === "back") {
        if (history.length > 1) history.back();
        else location.replace("about:blank");
        return;
      }
      if (act === "temp") {
        scheduleReblock(allowTemporarily());
        location.reload();
        return;
      }
      if (act === "always") {
        button.disabled = true;
        status.textContent = "Guardando…";
        const reply = await send({ type: "mo:allow-host" });
        if (reply && reply.ok) {
          location.reload();
        } else {
          button.disabled = false;
          status.textContent = "No se pudo guardar. Probá desde los ajustes.";
        }
        return;
      }
      if (act === "options") {
        send({ type: "mo:open-options", hash: "bloqueo" });
        return;
      }
      if (act === "off") {
        button.disabled = true;
        status.textContent = "Apagando el bloqueo…";
        const reply = await send({ type: "mo:blocker-off" });
        if (reply && reply.ok) {
          location.reload();
        } else {
          button.disabled = false;
          status.textContent = "No se pudo apagar. Probá desde los ajustes.";
        }
      }
    });
  }

  function showBlock(info) {
    if (overlay && overlay.isConnected) return;
    window.stop();
    clearTimeout(timer);
    clearTimeout(probeTimer);
    clearTimeout(reblockTimer);
    setStyle("");
    setPdfOverlay(false);
    appliedEngine = "apagado";
    result = null;

    const doc = document.documentElement;
    if (doc) {
      doc.style.setProperty("overflow", "hidden", "important");
      if (document.body) {
        document.body.style.setProperty("overflow", "hidden", "important");
      }
    }
    try {
      document.title = `Bloqueado · ${info.host}`;
    } catch {
      /* sin título */
    }

    const paint = function () {
      overlay = document.getElementById(BLOCK_ID);
      if (overlay) return;
      paintBlock(info);
      overlay = document.getElementById(BLOCK_ID);
      report();
    };
    if (document.documentElement) paint();
    else document.addEventListener("readystatechange", paint, { once: true });
  }

  // --- aplicación ------------------------------------------------------------------

  function apply() {
    clearTimeout(timer);
    if (overlay) {
      report();
      return;
    }
    result = MO.resolve(settings, host(), context());
    blocker = MO.blockerState(settings, host());

    const protect = protectDark();
    let active = result.active;
    let engine = result.configured;

    if (paused) {
      active = false;
    } else if (!isPdf && protect && nativeDark) {
      active = false;
      engine = "apagado";
    } else if (active && engine === "auto") {
      engine = "filtro";
    }

    appliedEngine = active ? engine : "apagado";
    const cfg = Object.assign({}, result.cfg, { engine: appliedEngine });
    if (isPdf) {
      setStyle("");
      setPdfOverlay(active, cfg);
    } else {
      setPdfOverlay(false);
      setStyle(active ? MOCSS.buildCss(cfg, { host: host() }) : "");
    }

    scheduleProbe();
    scheduleTimer();
    report();
  }

  function scheduleTimer() {
    const next = MO.nextFlip(settings.schedule, new Date());
    if (!next) return;
    const delay = Math.min(6 * 60 * 60 * 1000, Math.max(2000, next.getTime() - Date.now() + 1000));
    timer = setTimeout(apply, delay);
  }

  // --- arranque --------------------------------------------------------------------

  async function load() {
    let data = {};
    try {
      const stored = await chrome.storage.local.get([MO.KEY, MO.DARK_KEY]);
      data = stored || {};
    } catch {
      data = {};
    }
    settings = MO.normalizeSettings(data[MO.KEY]);
    darkCache = freshDarkCache(data[MO.DARK_KEY]);
    settingsLoaded = true;
    listen();

    blocker = MO.blockerState(settings, host());
    const until = allowUntil();
    if (blocker.blocked && !until) {
      showBlock(blocker);
      report();
      return;
    }
    if (until) scheduleReblock(until);

    if (!isPdf && protectDark()) {
      const cached = readSession(DARK_SESSION) === "1" || Boolean(darkCache[host()]);
      if (cached) {
        nativeDark = true;
        cachedDark = true;
        report();
        return;
      }
      if (quickDarkHint()) {
        nativeDark = true;
        rememberDark(host());
        report();
        return;
      }
    }

    apply();
  }

  function listen() {
    if (listening) return;
    listening = true;

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[MO.KEY]) {
        settings = MO.normalizeSettings(changes[MO.KEY].newValue);
        blocker = MO.blockerState(settings, host());
        if (overlay) {
          if (!blocker.blocked) {
            location.reload();
            return;
          }
          report();
          return;
        }
        if (blocker.blocked && !allowUntil()) {
          showBlock(blocker);
          report();
          return;
        }
        apply();
      }
      if (changes[MO.DARK_KEY] && changes[MO.DARK_KEY].newValue === undefined) {
        darkCache = {};
        nativeDark = false;
        cachedDark = false;
        probed = false;
        writeSession(DARK_SESSION, null);
        apply();
      }
    });

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || typeof message.type !== "string") return undefined;
      switch (message.type) {
        case "mo:hello":
          sendResponse(state());
          return undefined;
        case "mo:pause":
          paused = true;
          apply();
          sendResponse(state());
          return undefined;
        case "mo:resume":
          paused = false;
          apply();
          sendResponse(state());
          return undefined;
        case "mo:refresh":
        case "mo:reprobe":
          refreshDark();
          sendResponse(state());
          return undefined;
        default:
          return undefined;
      }
    });

    media.addEventListener("change", apply);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) apply();
    });

    window.addEventListener("pageshow", () => {
      if (probed) probed = false;
      apply();
    });

    document.addEventListener("DOMContentLoaded", probe, { once: true });
    window.addEventListener("load", probe, { once: true });

    if (document.documentElement) {
      observer = new MutationObserver(() => {
        if (appliedEngine !== "apagado" && (!styleEl || !styleEl.isConnected)) {
          lastCss = "";
          apply();
        }
      });
      observer.observe(document.documentElement, { childList: true });
    }
  }

  load();
})();
