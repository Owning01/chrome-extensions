// Utilidades compartidas por el popup y la página de opciones.
// Se carga como script clásico: expone el objeto global `BP`.
const BP = (() => {
  const DEFAULT_BLOCKED = ["pelispedia.mov"];

  const normalize = (s) =>
    (s || "")
      .toLowerCase()
      .trim()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];

  const originPattern = (domain) => `*://${domain}/*`;

  const getBlocked = async () => {
    const data = await chrome.storage.sync.get({ blocked: DEFAULT_BLOCKED });
    const list = Array.isArray(data.blocked) ? data.blocked : DEFAULT_BLOCKED;
    return list.map(normalize).filter(Boolean);
  };

  const setBlocked = async (list) => {
    await chrome.storage.sync.set({ blocked: list });
  };

  const getPauses = async () => {
    const { pauses = {} } = await chrome.storage.local.get("pauses");
    return pauses && typeof pauses === "object" ? pauses : {};
  };

  const isPaused = (pauses, domain) => Number(pauses?.[domain]) > Date.now();

  // El service worker es la fuente de verdad sobre permisos y sobre si la protección
  // preventiva está viva en cada sitio. Un permiso amplio ("todos los sitios") también
  // cubre un sitio concreto, y eso no se ve comparando el patrón exacto.
  const getState = async () => {
    try {
      const res = await chrome.runtime.sendMessage({ type: "BP_STATE" });
      return {
        covered: res?.covered || {},
        activeSites: res?.activeSites || {},
        paused: !!res?.paused,
      };
    } catch {
      return { covered: {}, activeSites: {}, paused: false };
    }
  };

  // Avisar al service worker que cambió un permiso: tiene que volver a registrar el
  // content script, porque registrar depende de los permisos y no de la lista.
  const resync = async () => {
    try {
      await chrome.runtime.sendMessage({ type: "BP_RESYNC" });
    } catch {
      // si el worker no está, el próximo arranque se encarga
    }
  };

  // Hay que llamarlo desde un gesto del usuario: si se pierde el gesto, Chrome
  // rechaza el pedido de permiso.
  const requestPermission = async (domain) => {
    try {
      return await chrome.permissions.request({ origins: [originPattern(domain)] });
    } catch {
      return false;
    }
  };

  const removePermission = async (domain) => {
    try {
      await chrome.permissions.remove({ origins: [originPattern(domain)] });
    } catch {
      // si no estaba, no hay nada que hacer
    }
  };

  // Tras dar el permiso, las pestañas ya abiertas del sitio siguen sin content
  // script: hay que recargarlas para que la protección preventiva entre en vigor.
  const reloadTabs = async (domain) => {
    try {
      const tabs = await chrome.tabs.query({ url: originPattern(domain) });
      for (const tab of tabs) {
        if (typeof tab.id === "number") await chrome.tabs.reload(tab.id).catch(() => {});
      }
    } catch {
      // la extensión puede no tener permiso para esa URL
    }
  };

  const getHistory = async () => {
    const { history = [] } = await chrome.storage.local.get("history");
    return Array.isArray(history) ? history : [];
  };

  const getCounts = async () => {
    const { count = 0, blockedClicks = 0, autonextCount = 0 } = await chrome.storage.local.get([
      "count",
      "blockedClicks",
      "autonextCount",
    ]);
    return { count, blockedClicks, autonextCount };
  };

  const formatTime = (ts) => {
    try {
      return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  };

  const formatHost = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url || "";
    }
  };

  return {
    DEFAULT_BLOCKED,
    normalize,
    originPattern,
    getBlocked,
    setBlocked,
    getPauses,
    isPaused,
    getState,
    resync,
    requestPermission,
    removePermission,
    reloadTabs,
    getHistory,
    getCounts,
    formatTime,
    formatHost,
  };
})();
