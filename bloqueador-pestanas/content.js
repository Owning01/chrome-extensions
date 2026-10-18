// Content script: se inyecta en document_start en todos los frames.
// Solo se activa si el sitio actual está en la lista de bloqueados.
(() => {
  const DEFAULT_BLOCKED = ["pelispedia.mov"];

  const normalize = (s) =>
    (s || "").toLowerCase().trim()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];

  const host = location.hostname.toLowerCase().replace(/^www\./, "");
  const isBlockedHost = (list) =>
    list.some((e) => {
      const n = normalize(e);
      return n && (host === n || host.endsWith("." + n));
    });

  function activate() {
    // 1) Anula window.open
    try {
      window.open = function () { return null; };
      Object.defineProperty(window, "open", { value: () => null, writable: false, configurable: true });
    } catch {}

    // 2) Bloquea clicks que abrirían pestaña nueva (target=_blank, ctrl+click, rueda, etc.)
    const kill = (e) => {
      const a = e.target && e.target.closest ? e.target.closest("a[target='_blank'], a[target='_new']") : null;
      // Si es ctrl/cmd+click o botón medio, o link con target blank -> matar
      if (a || e.ctrlKey || e.metaKey || e.button === 1) {
        const href = a ? a.getAttribute("href") : null;
        // Solo bloquea si parece popup/publicidad o target blank.
        // Para ser estricto en estos sitios: bloquea todo target=_blank.
        if (a) {
          e.preventDefault();
          e.stopImmediatePropagation();
          e.stopPropagation();
          return false;
        }
      }
    };

    ["click", "auxclick", "mousedown", "mouseup"].forEach((ev) =>
      window.addEventListener(ev, kill, true)
    );

    // 3) Algunos sitios disparan popups con eventos sintéticos / timers.
    //    Intercepta <a> insertados con target=_blank y se lo quita.
    const stripTargets = () => {
      document.querySelectorAll("a[target='_blank'], a[target='_new']").forEach((a) => {
        a.removeAttribute("target");
      });
    };
    new MutationObserver(stripTargets).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    stripTargets();
  }

  // Activación inmediata si coincide con defaults (sin esperar storage),
  // luego se confirma con la lista real del usuario.
  if (isBlockedHost(DEFAULT_BLOCKED)) activate();

  chrome.storage.sync.get({ blocked: DEFAULT_BLOCKED }, (data) => {
    const list = Array.isArray(data.blocked) ? data.blocked : DEFAULT_BLOCKED;
    if (isBlockedHost(list)) activate();
  });
})();
