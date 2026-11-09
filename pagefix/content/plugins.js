/**
 * PageFix — loader de plugins.
 *
 * Corre en los hosts declarados en el manifest. Lee el interruptor de cada
 * plugin y le pide al service worker que inyecte su CSS y su JS. La inyección
 * usa chrome.scripting, así que no depende de `web_accessible_resources` ni
 * del permiso "Permitir scripts de usuario".
 */
(async () => {
  const STORE_KEY = "pagefix:plugins";

  const catalog = self.PFPlugins;
  if (!catalog) return;

  const plugins = catalog.forHost(location.hostname);
  if (!plugins.length) return;

  let states = {};
  try {
    const stored = await chrome.storage.local.get(STORE_KEY);
    const value = stored[STORE_KEY];
    if (value && typeof value === "object") states = value;
  } catch {
    return;
  }

  for (const plugin of plugins) {
    if (states[plugin.id] === false) continue;
    if (!catalog.pathMatches(plugin.pathPrefix, location.pathname)) continue;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "pf:load-plugin",
        id: plugin.id,
      });
      if (!response?.ok) {
        console.warn("[PageFix] no pude cargar el plugin", plugin.id, response?.error);
      }
    } catch (error) {
      console.warn("[PageFix] no pude cargar el plugin", plugin.id, error);
    }
  }
})();
