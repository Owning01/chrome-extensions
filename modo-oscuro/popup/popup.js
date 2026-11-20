/**
 * Popup: estado del sitio activo y controles rápidos.
 *
 * Todo lo que se toca acá queda como regla del sitio. El interruptor de
 * arriba es global. Los ajustes generales viven en la página de opciones.
 */
(function () {
  "use strict";

  const MO = globalThis.MO;
  const KEY = MO.KEY;
  const els = (id) => document.getElementById(id);
  const engineInputs = Array.from(document.querySelectorAll('input[name="engine"]'));
  const KNOBS = ["brightness", "contrast", "sepia", "saturation", "warm", "dim"];
  const CHECKS = ["invertMedia", "oled"];

  const hasChrome = typeof chrome !== "undefined" && !!(chrome.storage && chrome.tabs);

  let settings = MO.normalizeSettings(null);
  let tab = null;
  let host = "";
  let live = null;
  let writable = false;
  let saveTimer = 0;

  const context = () => ({
    now: new Date(),
    prefersDark: window.matchMedia("(prefers-color-scheme: dark)").matches,
  });

  const resolve = () => MO.resolve(settings, host, context());

  // --- pintado --------------------------------------------------------------------

  function statusText(result) {
    if (!writable) return "Esta página no admite cambios";
    if (!settings.enabled) return "Apagado en todo el navegador";
    if (live && live.paused) return "Pausado en esta pestaña hasta recargar";
    if (result.reason === "schedule") return "Fuera del horario configurado";
    if (live && live.nativeDark) return "El sitio ya tiene tema oscuro";
    if (result.configured === "apagado") return "Apagado en este sitio";
    const labels = { auto: "Automático", filtro: "Filtro", nativo: "Nativo" };
    return `Activo · ${labels[result.configured] || result.configured}`;
  }

  function engineNote(engine) {
    if (!writable) return "Solo funciona en páginas http y https.";
    switch (engine) {
      case "auto":
        return "Aplica filtro solo si la página es clara.";
      case "filtro":
        return "Invierte los colores de toda la página.";
      case "nativo":
        return "Solo fondo y controles. Para sitios con tema propio.";
      default:
        return "Sin cambios en este sitio.";
    }
  }

  function render() {
    const result = resolve();
    const cfg = result.cfg;

    els("power").setAttribute("aria-checked", String(settings.enabled));
    els("host").textContent = host || "sin sitio";
    els("host").title = host;

    for (const input of engineInputs) {
      input.checked = input.value === cfg.engine;
      input.disabled = !writable;
    }

    for (const knob of KNOBS) {
      els(knob).value = String(cfg[knob]);
      els(`${knob}-out`).textContent = `${cfg[knob]}%`;
    }
    for (const check of CHECKS) {
      els(check).checked = Boolean(cfg[check]);
    }

    const engineOff = cfg.engine === "apagado";
    const tuning = writable && settings.enabled && !engineOff;
    const media = writable && !engineOff;
    for (const knob of KNOBS) els(knob).disabled = !tuning;
    els("invertMedia").disabled = !media;
    els("oled").disabled = !media;

    els("reset-site").hidden = !result.siteRule;
    els("pause").disabled = !writable || !live;
    els("pause").textContent = live && live.paused ? "Reanudar aquí" : "Pausar aquí";
    els("pause").title =
      writable && !live ? "Recargá la pestaña para controlar la sesión" : "";

    els("status").textContent = statusText(result);
    els("note").textContent = engineNote(cfg.engine);
  }

  // --- guardado -------------------------------------------------------------------

  async function refreshLive() {
    if (!hasChrome || !writable || !tab) return;
    try {
      live = await chrome.tabs.sendMessage(tab.id, { type: "mo:hello" });
    } catch {
      live = null;
    }
    render();
  }

  function persist(immediate) {
    clearTimeout(saveTimer);
    const write = async () => {
      if (!hasChrome) return;
      try {
        await chrome.storage.local.set({ [KEY]: MO.normalizeSettings(settings) });
        await refreshLive();
      } catch {
        els("status").textContent = "No se pudo guardar el ajuste";
      }
    };
    if (immediate) {
      write();
    } else {
      saveTimer = setTimeout(write, 160);
    }
  }

  function setSite(key, value) {
    const rule = Object.assign({}, settings.sites[host] || {});
    if (value === undefined || value === null) delete rule[key];
    else rule[key] = value;
    if (Object.keys(rule).length) settings.sites[host] = rule;
    else delete settings.sites[host];
    settings = MO.normalizeSettings(settings);
    render();
    persist();
  }

  // --- eventos --------------------------------------------------------------------

  els("power").addEventListener("click", () => {
    settings.enabled = !settings.enabled;
    render();
    persist(true);
  });

  for (const input of engineInputs) {
    input.addEventListener("change", () => {
      if (input.checked) setSite("engine", input.value);
    });
  }

  for (const knob of KNOBS) {
    els(knob).addEventListener("input", (event) => {
      const value = Number(event.target.value);
      els(`${knob}-out`).textContent = `${value}%`;
      setSite(knob, value);
    });
  }

  for (const check of CHECKS) {
    els(check).addEventListener("change", (event) => {
      setSite(check, event.target.checked);
    });
  }

  els("reset-site").addEventListener("click", () => {
    delete settings.sites[host];
    settings = MO.normalizeSettings(settings);
    render();
    persist(true);
  });

  els("pause").addEventListener("click", async () => {
    if (!hasChrome || !tab) return;
    const type = live && live.paused ? "mo:resume" : "mo:pause";
    try {
      live = await chrome.tabs.sendMessage(tab.id, { type });
      render();
    } catch {
      els("status").textContent = "Recargá la pestaña y volvé a intentar";
    }
  });

  els("options").addEventListener("click", () => {
    if (hasChrome) chrome.runtime.openOptionsPage();
  });

  if (hasChrome) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[KEY]) return;
      settings = MO.normalizeSettings(changes[KEY].newValue);
      render();
    });
  }

  // --- arranque -------------------------------------------------------------------

  async function init() {
    if (!hasChrome) {
      host = "ejemplo.com";
      writable = true;
      settings = MO.normalizeSettings({
        sites: { "ejemplo.com": { engine: "filtro", brightness: 104 } },
      });
      render();
      return;
    }

    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = active || null;
      if (tab && tab.url) {
        try {
          const url = new URL(tab.url);
          host = MO.normalizeHost(url.hostname);
          writable = url.protocol === "http:" || url.protocol === "https:";
        } catch {
          writable = false;
        }
      }
      const data = await chrome.storage.local.get(KEY);
      settings = MO.normalizeSettings(data[KEY]);
      render();
      await refreshLive();
    } catch {
      render();
    }
  }

  init();
})();
