/**
 * Popup: interruptor general y controles siempre visibles.
 *
 * Los ajustes se comparten con el content script en chrome.storage.local.
 * Cada cambio se ve al instante en las pestañas de Instagram abiertas.
 */
(function () {
  "use strict";

  const Settings = globalThis.IGC && globalThis.IGC.Settings;
  if (!Settings) return;

  const els = (id) => document.getElementById(id);
  const power = els("power");
  const always = els("always");
  const status = els("status");

  let settings = Settings.normalize(null);
  let storage = null;

  function render() {
    power.setAttribute("aria-checked", String(settings.enabled));
    always.checked = settings.alwaysVisible;
    always.disabled = !settings.enabled;
    status.textContent = settings.enabled
      ? "Activo en Instagram"
      : "Apagado";
    status.dataset.state = settings.enabled ? "on" : "off";
  }

  async function commit(patch) {
    try {
      settings = await Settings.update(storage, patch);
    } catch (error) {
      settings = Settings.normalize(Object.assign({}, settings, patch));
    }
    render();
  }

  async function init() {
    try {
      storage = chrome.storage.local;
      settings = await Settings.load(storage);
      els("version").textContent = "v" + chrome.runtime.getManifest().version;
    } catch (error) {
      settings = Settings.normalize(null);
    }
    render();
  }

  power.addEventListener("click", () =>
    commit({ enabled: !settings.enabled }),
  );
  always.addEventListener("change", () =>
    commit({ alwaysVisible: always.checked }),
  );

  init();
})();
