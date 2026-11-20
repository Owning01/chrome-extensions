// Auto-avance de capítulo: cuando termina el video de un sitio de la lista, pasa al
// siguiente capítulo solo. Va en su propio archivo (el content.js corta popups, este
// navega) pero comparte el mismo criterio: solo actúa en los sitios que el usuario
// tiene en la lista.
//
// Decisiones que importan:
//  - El video puede aparecer tarde o ser reemplazado por el reproductor (SPA), así que se
//    busca con MutationObserver y se vuelve a enganchar si el player cambia el elemento.
//  - Un `ended` inmediato (duración 0, currentTime 0) es un anuncio o un error, no el fin
//    de un capítulo: se ignora.
//  - El botón de "siguiente" puede aparecer solo cuando terminen los créditos, así que se
//    busca durante unos segundos antes de rendirse.
//  - Nunca se navega dos veces al mismo URL ni en bucle: hay un tope por sesión.
(() => {
  // Igual que content.js: la marca va en el DOM para que la compartan las dos
  // formas de inyectar (registro y inyección en las pestañas abiertas).
  const root = document.documentElement;
  if (root) {
    const installs = Number(root.getAttribute("data-bp-autonext-installs") || 0) + 1;
    root.setAttribute("data-bp-autonext-installs", String(installs));
    if (installs > 1) return;
  } else if (window.__BP_AUTONEXT__) {
    return;
  }
  window.__BP_AUTONEXT__ = true;

  const DEFAULT_BLOCKED = ["pelispedia.mov"];
  const DEFAULTS = { autoNext: true, autoNextSelector: "", autoNextDelayMs: 2000 };
  const MIN_DURATION_S = 20;      // por debajo de esto no es un capítulo
  const RESOLVE_WINDOW_MS = 8000; // cuánto esperar a que aparezca el botón de siguiente
  const POLL_MS = 400;
  const LOOP_GUARD_MS = 30_000;  // no más de un avance cada 30 s
  const IS_TOP = window.top === window;
  const CHANNEL = "bloqueador-pestanas:autonext";

  const normalize = (s) =>
    (s || "")
      .toLowerCase()
      .trim()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];

  const host = location.hostname.toLowerCase().replace(/^www\./, "");
  const inList = (list) =>
    list.some((entry) => {
      const n = normalize(entry);
      return n && (host === n || host.endsWith("." + n));
    });

  // Con el sitio en pausa el bloqueo no corta nada, así que el auto-avance tampoco:
  // la pausa significa "dejame el sitio como está".
  const isPaused = async () => {
    try {
      const { pauses = {} } = await chrome.storage.local.get("pauses");
      return Number(pauses?.[host]) > Date.now();
    } catch {
      return false;
    }
  };

  // --- resolución del enlace al siguiente capítulo ------------------------------
  // Orden: selector configurado > rel=next > etiquetas accesibles > texto > pistas de
  // clase/id. Lo configurable va primero justamente porque el DOM de cada sitio cambia.
  const TEXT_PATTERNS = [
    /^\s*(siguiente|next)\s*$/i,
    /(cap[ií]tulo|episodio|parte)\s+siguiente/i,
    /^\s*ver\s+(el\s+)?siguiente/i,
  ];
  const HINT_SELECTORS = [
    "a[rel~='next']",
    "a[rel='next']",
    "a[aria-label*='iguiente' i]",
    "button[aria-label*='iguiente' i]",
    "a[title*='iguiente' i]",
    "button[title*='iguiente' i]",
    "a[class*='next' i]",
    "a[id*='next' i]",
    "button[class*='next' i]",
    "button[id*='next' i]",
    "[class*='next-episode' i]",
    "[id*='next-episode' i]",
    "[class*='siguiente' i]",
    "[id*='siguiente' i]",
  ];
  const REJECT_HINT = /anterior|prev(ious)?|atras|volver|inicio|home/i;

  const isUsable = (el) => {
    if (!el) return false;
    if (REJECT_HINT.test(`${el.className || ""} ${el.id || ""} ${el.getAttribute?.("aria-label") || ""}`)) return false;
    if (el.disabled) return false;
    const ariaHidden = el.getAttribute?.("aria-hidden");
    if (ariaHidden === "true") return false;
    return true;
  };

  const absolute = (el) => {
    if (!el) return "";
    // Todos los caminos pasan por la misma resolucion: un data-href relativo tiene que
    // resolverse contra la URL actual, no devolverse tal cual (new URL() sin base tira y
    // el candidato se descartaba en silencio).
    const raw = el.getAttribute?.("href")
      || el.dataset?.href
      || el.dataset?.url
      || el.dataset?.next
      || el.dataset?.autonextHref
      || "";
    if (!raw || raw === "#" || /^(javascript|mailto|tel):/i.test(raw)) return "";
    try {
      return new URL(raw, location.href).href;
    } catch {
      return "";
    }
  };

  // El destino tiene que ser OTRO capítulo del mismo sitio. Sin esto, un "siguiente"
  // mal leído mandaría al inicio, a la home o a otro dominio.
  const isDifferentChapter = (href) => {
    if (!href) return false;
    let url;
    try {
      url = new URL(href);
    } catch {
      return false;
    }
    if (url.origin !== location.origin) return false;
    if (!/^https?:$/.test(url.protocol)) return false;
    if (url.href === location.href) return false;
    if (url.pathname === location.pathname && url.search === location.search) return false;
    return true;
  };

  const resolveNext = (selector) => {
    const candidates = [];
    if (selector) {
      try {
        candidates.push(...document.querySelectorAll(selector));
      } catch {
        // selector escrito a mano e inválido: se sigue con las estrategias automáticas
      }
    }
    for (const sel of HINT_SELECTORS) {
      try {
        candidates.push(...document.querySelectorAll(sel));
      } catch {
        /* selector no soportado en este navegador */
      }
    }
    try {
      for (const el of document.querySelectorAll("a, button")) {
        const text = (el.textContent || "").trim();
        if (text && TEXT_PATTERNS.some((re) => re.test(text))) candidates.push(el);
      }
    } catch {
      /* ignore */
    }
    for (const el of candidates) {
      if (!isUsable(el)) continue;
      const href = absolute(el);
      if (isDifferentChapter(href)) return href;
    }
    return "";
  };

  // --- reproducción ------------------------------------------------------------
  const bound = new WeakSet();
  let lastAdvanceAt = 0;

  const readGuard = () => {
    try {
      return Number(sessionStorage.getItem("bp:autonext:last") || 0);
    } catch {
      return 0;
    }
  };
  const writeGuard = (at) => {
    try {
      sessionStorage.setItem("bp:autonext:last", String(at));
    } catch {
      /* sessionStorage puede estar bloqueado: el tope queda sin persistir */
    }
  };

  const advance = (href) => {
    const now = Date.now();
    if (now - lastAdvanceAt < LOOP_GUARD_MS && now - readGuard() < LOOP_GUARD_MS) return;
    lastAdvanceAt = now;
    writeGuard(now);
    try {
      chrome.storage.local.get("autonextCount").then(({ autonextCount = 0 }) =>
        chrome.storage.local.set({ autonextCount: autonextCount + 1 }),
      );
    } catch {
      /* contador es informativo */
    }
    location.assign(href);
  };

  const runAdvance = async (cfg) => {
    if (!cfg.autoNext) return;
    if (await isPaused()) return;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // Los créditos pueden tardar: se busca durante una ventana en vez de una sola vez.
    const deadline = Date.now() + RESOLVE_WINDOW_MS;
    await wait(Math.max(0, Number(cfg.autoNextDelayMs) || 0));
    while (Date.now() < deadline) {
      const href = resolveNext(cfg.autoNextSelector);
      if (href) {
        advance(href);
        return;
      }
      await wait(POLL_MS);
    }
  };

  const onEnded = (event) => {
    const video = event.target;
    if (!video || !video.isConnected) return;
    const duration = Number(video.duration) || 0;
    if (duration && duration < MIN_DURATION_S) return;      // anuncio o error
    if (!duration && !Number.isFinite(video.currentTime)) return;
    if (!video.currentTime || video.currentTime < 1) return; // terminó sin avanzar
    if (IS_TOP) {
      void runAdvance(currentConfig);
    } else {
      // El player puede vivir en un iframe: quien navega es la pestaña superior.
      try {
        window.top.postMessage({ channel: CHANNEL }, "*");
      } catch {
        /* origen distinto o bloqueado */
      }
    }
  };

  const bindVideo = (video) => {
    if (!video || bound.has(video)) return;
    bound.add(video);
    video.addEventListener("ended", onEnded, true);
  };

  const scan = (root) => {
    if (!root || root.nodeType !== 1) return;
    if (root.tagName === "VIDEO") bindVideo(root);
    if (typeof root.querySelectorAll === "function") {
      for (const video of root.querySelectorAll("video")) bindVideo(video);
    }
  };

  let currentConfig = { ...DEFAULTS };

  const boot = () => {
    scan(document.documentElement);
    try {
      new MutationObserver((mutations) => {
        for (const m of mutations) for (const node of m.addedNodes) scan(node);
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch {
      /* observer no disponible */
    }
  };

  if (!IS_TOP) {
    // Solo la pestaña superior navega; los iframes solo le avisan.
    window.addEventListener("message", (event) => {
      if (event.data && event.data.channel === CHANNEL) void runAdvance(currentConfig);
    });
  } else {
    // Probador del selector desde el popup: resalta a qué elemento apuntaría, para no
    // tener que adivinar el DOM del sitio a ciegas.
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.type !== "BP_TEST_SELECTOR") return false;
      const selector = String(message.selector || "").trim();
      let matched = [];
      if (selector) {
        try {
          matched = [...document.querySelectorAll(selector)].filter(isUsable);
        } catch {
          sendResponse({ ok: false, error: "Selector inválido" });
          return false;
        }
      }
      const href = absolute(matched[0]);
      if (matched[0]) {
        matched[0].scrollIntoView({ block: "center" });
        const prev = matched[0].style.outline;
        matched[0].style.outline = "3px solid #e11";
        setTimeout(() => { matched[0].style.outline = prev; }, 2500);
      }
      sendResponse({
        ok: true,
        count: matched.length,
        href,
        usable: isDifferentChapter(href),
        tag: matched[0]?.tagName || "",
        text: (matched[0]?.textContent || "").trim().slice(0, 60),
      });
      return false;
    });

    chrome.storage.sync.get({ blocked: DEFAULT_BLOCKED, ...DEFAULTS }).then((data) => {
      const list = Array.isArray(data.blocked) ? data.blocked : DEFAULT_BLOCKED;
      if (!inList(list)) return;
      const delay = Number(data.autoNextDelayMs);
      currentConfig = {
        autoNext: data.autoNext !== false,
        autoNextSelector: String(data.autoNextSelector || ""),
        // Number(x) || DEFAULT se comia un 0 explicito y devolvia el default: si el
        // usuario pedia "sin espera", la espera seguia siendo de 2 s.
        autoNextDelayMs: Number.isFinite(delay) && delay >= 0 ? delay : DEFAULTS.autoNextDelayMs,
      };
      if (!currentConfig.autoNext) return;
      boot();
    }).catch(() => {});
  }
})();
