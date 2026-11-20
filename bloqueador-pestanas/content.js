// Content script: se inyecta SOLO en los sitios bloqueados (registro dinámico) y decide
// si lo que pasó lo pidió el sitio o lo pidió la persona.
//
// Reglas:
//  - window.open del sitio: se anula. Es un popup.
//  - Click sintético (el sitio simulando un click): se corta. `isTrusted` es false y la
//    página no puede fingirlo.
//  - Ctrl+click, click medio o click normal sobre un link con target=_blank: lo pidió la
//    persona, así que se permite. La pestaña la abre el service worker SIN opener, para
//    que el bloqueo no la cierre.
(() => {
  // El script puede inyectarse dos veces en la misma página (una por el registro y
  // otra por la inyección en las pestañas abiertas). La marca va en el DOM porque es
  // lo único que comparten las dos formas de inyectar.
  const root = document.documentElement;
  if (root) {
    const installs = Number(root.getAttribute("data-bp-installs") || 0) + 1;
    root.setAttribute("data-bp-installs", String(installs));
    if (installs > 1) return;
  } else if (window.__BP_BLOCKER__) {
    return;
  }
  window.__BP_BLOCKER__ = true;

  const normalize = (s) =>
    (s || "").toLowerCase().trim()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];

  const host = location.hostname.toLowerCase().replace(/^www\./, "");
  const inList = (list) =>
    list.some((entry) => {
      const n = normalize(entry);
      return n && (host === n || host.endsWith("." + n));
    });

  const send = (message) => {
    try {
      chrome.runtime.sendMessage(message);
    } catch {
      // el service worker puede estar durmiendo: no es crítico
    }
  };

  // --- aviso en la página -------------------------------------------------------
  // Va en un shadow root para que los estilos del sitio no lo deformen.
  const showToast = (text) => {
    try {
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;z-index:2147483647;right:16px;bottom:16px;";
      const root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
      if (host.attachShadow) {
        const style = document.createElement("style");
        style.textContent =
          ".bp-toast{font:500 13px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;" +
          "color:#f8fafc;background:rgba(15,23,42,.94);border:1px solid rgba(248,250,252,.16);" +
          "padding:9px 13px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.32);" +
          "max-width:260px;letter-spacing:.01em}";
        root.appendChild(style);
      }
      const box = document.createElement("div");
      box.className = "bp-toast";
      box.textContent = text;
      root.appendChild(box);
      (document.body || document.documentElement).appendChild(host);
      setTimeout(() => host.remove(), 2600);
    } catch {
      // si no se puede mostrar, el bloqueo sigue funcionando
    }
  };

  // --- el sitio no puede abrir ventanas ----------------------------------------
  // Sin "configurable" el sitio no puede volver a definir window.open y reabrir la
  // puerta: muchos sitios lo redefinen justamente para esquivar el bloqueo.
  const blockWindowOpen = () => {
    try {
      Object.defineProperty(window, "open", {
        value: () => null,
        writable: false,
        configurable: false,
      });
    } catch {
      // si no se puede definir, al menos se intenta tapar
      try {
        window.open = () => null;
      } catch {}
    }
  };

  // --- clicks -------------------------------------------------------------------
  const linkOf = (target) => {
    if (!target || typeof target.closest !== "function") return null;
    return target.closest("a[href],area[href],iframe[src],frame[src]");
  };

  const urlOf = (el) => {
    const raw = el.getAttribute("href") || el.getAttribute("src") || "";
    if (!raw) return "";
    if (/^(javascript|mailto|tel|data):/i.test(raw)) return "";
    if (raw.startsWith("#")) return "";
    try {
      return new URL(raw, location.href).href;
    } catch {
      return "";
    }
  };

  const wantsBlankTarget = (el) => {
    const target = (el.getAttribute("target") || "").toLowerCase();
    return target === "_blank" || target === "_new";
  };

  const kill = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
  };

  const handleNewTabRequest = (event, middle) => {
    const el = linkOf(event.target);
    if (!el) return;

    const url = urlOf(el);
    if (!url) return;

    const modified = event.ctrlKey || event.metaKey || event.shiftKey;
    const blank = wantsBlankTarget(el);
    const isMiddle = !!middle || event.button === 1;

    // Un click normal sobre un link común abre en la misma pestaña: no se toca.
    if (!modified && !isMiddle && !blank) return;

    if (event.isTrusted !== true) {
      // Lo disparó el sitio: se corta y se avisa.
      kill(event);
      send({ type: "BP_BLOCKED", url });
      showToast("El sitio intentó abrir una pestaña: bloqueada");
      return;
    }

    // Lo pidió la persona: se permite. Se abre desde el service worker sin opener.
    kill(event);
    send({ type: "BP_OPEN_TAB", url, background: modified || isMiddle });
  };

  let middleHandled = false;

  const onMouseDown = (event) => {
    if (event.button !== 1) return;
    middleHandled = true;
    handleNewTabRequest(event, true);
  };

  const onMouseUp = () => {
    middleHandled = false;
  };

  const onAuxClick = (event) => {
    if (event.button !== 1) return;
    if (middleHandled) return;
    handleNewTabRequest(event, true);
  };

  const onClick = (event) => {
    handleNewTabRequest(event, false);
  };

  let active = false;

  const activate = () => {
    if (active) return;
    active = true;
    blockWindowOpen();
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("auxclick", onAuxClick, true);
    document.addEventListener("click", onClick, true);
    // Avisar que la protección está viva en este sitio.
    send({ type: "BP_ACTIVE" });
  };

  const deactivate = () => {
    if (!active) return;
    active = false;
    document.removeEventListener("mousedown", onMouseDown, true);
    document.removeEventListener("mouseup", onMouseUp, true);
    document.removeEventListener("auxclick", onAuxClick, true);
    document.removeEventListener("click", onClick, true);
  };

  // --- aviso que manda el service worker al cerrar un popup ---------------------
  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "BP_TOAST") return false;
    showToast(message.text || "Popup bloqueado");
    return false;
  });

  // --- activación --------------------------------------------------------------
  // Se activa de entrada: el registro dinámico ya limita este script a los sitios
  // bloqueados con permiso, así que un click no puede quedar sin cubrir por esperar
  // la respuesta del storage. Después se desactiva solo si el usuario sacó el sitio
  // de la lista.
  activate();

  chrome.storage.sync.get({ blocked: ["pelispedia.mov"] }, (data) => {
    const list = Array.isArray(data.blocked) ? data.blocked : [];
    if (!inList(list)) deactivate();
  });
})();
