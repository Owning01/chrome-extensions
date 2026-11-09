/**
 * PageFix — catálogo de plugins.
 *
 * Un plugin es una carpeta dentro de `plugins/` con un CSS y un JS que se
 * cargan en su sitio cuando el interruptor del panel está prendido. No usa
 * `chrome.userScripts`: corre como content script, así que no depende del
 * permiso "Permitir scripts de usuario".
 */
(function (root) {
  "use strict";

  const PLUGINS = [
    {
      id: "youtube-cine",
      name: "Modo cine en YouTube",
      description:
        "Oscurece todo lo que rodea al video. Botón flotante y atajo Shift+D.",
      host: "youtube.com",
      includeSubdomains: false,
      pathPrefix: "/watch",
      style: "style.css",
      script: "script.js",
    },
  ];

  function normalizeHost(host) {
    return String(host || "")
      .trim()
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\.$/, "");
  }

  function forHost(host) {
    const target = normalizeHost(host);
    if (!target) return [];
    return PLUGINS.filter((plugin) => {
      const base = normalizeHost(plugin.host);
      if (!base) return false;
      if (target === base) return true;
      return Boolean(plugin.includeSubdomains) && target.endsWith("." + base);
    });
  }

  function pathMatches(prefix, pathname) {
    if (!prefix) return true;
    const base = String(prefix).replace(/\/+$/, "") || "/";
    const path = String(pathname || "/").replace(/\/+$/, "") || "/";
    if (base === "/") return true;
    return path === base || path.startsWith(base + "/");
  }

  function get(id) {
    return PLUGINS.find((plugin) => plugin.id === id) || null;
  }

  function list() {
    return PLUGINS.map((plugin) => ({ ...plugin }));
  }

  root.PFPlugins = { list, get, forHost, pathMatches, normalizeHost };
})(typeof globalThis !== "undefined" ? globalThis : this);
