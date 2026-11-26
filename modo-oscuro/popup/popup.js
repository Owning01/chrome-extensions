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
  const themeSelect = els("theme");
  for (const key of MO.THEMES) {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = MO.THEME_LABELS[key] || key;
    themeSelect.appendChild(option);
  }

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
    if (live && live.blocked) return "Bloqueado por la lista de redes";
    if (live && live.paused) return "Pausado en esta pestaña hasta recargar";
    if (result.reason === "schedule") return "Fuera del horario configurado";
    if (live && live.nativeDark) return "El sitio ya tiene tema oscuro";
    if (result.configured === "apagado") return "Apagado en este sitio";
    const labels = { auto: "Automático", filtro: "Filtro", nativo: "Nativo" };
    return `Activo · ${labels[result.configured] || result.configured}`;
  }

  function engineNote(engine) {
    if (!writable) return "Solo funciona en páginas http, https y archivos.";
    if (tab && MO.isPdfUrl(tab.url)) {
      return "En PDF se oscurece solo la hoja. Los costados quedan como vienen.";
    }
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

  function renderBlocker() {
    const info = MO.blockerState(settings, host);
    const enabled = settings.blocker.enabled;
    const toggle = els("blocker-enabled");
    toggle.checked = enabled;
    toggle.disabled = !hasChrome;

    const pill = els("blocker-pill");
    const active = settings.enabled && enabled;
    pill.textContent = !settings.enabled ? "En pausa" : enabled ? "Activo" : "Apagado";
    pill.dataset.state = active ? "on" : "off";

    const count = settings.blocker.sites.length;
    const groups = MO.SOCIAL_SITES.filter((site) =>
      site.hosts.every((item) => settings.blocker.sites.includes(item)),
    ).length;

    let text;
    if (!settings.enabled) {
      text = "La extensión está apagada: no se bloquea nada.";
    } else if (info.listed) {
      if (info.allowed) {
        text = "Este sitio está permitido y se abre siempre.";
      } else if (enabled) {
        text = "Este sitio está en la lista y se bloquea.";
      } else {
        text = "Este sitio está en la lista, pero el bloqueo está apagado.";
      }
    } else if (enabled) {
      text = `${count} dominios bloqueados: ${groups} redes y los que agregues.`;
    } else {
      text = "Las redes se abren normal.";
    }
    els("blocker-note").textContent = text;

    const siteButton = els("site-block");
    siteButton.hidden = !info.listed || !writable;
    siteButton.textContent = info.allowed ? "Volver a bloquear este sitio" : "Permitir este sitio";
    siteButton.dataset.action = info.allowed ? "block" : "allow";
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
    themeSelect.value = cfg.theme;
    themeSelect.disabled = !media;

    els("reset-site").hidden = !result.siteRule;
    els("pause").disabled = !writable || !live;
    els("pause").textContent = live && live.paused ? "Reanudar aquí" : "Pausar aquí";
    els("pause").title =
      writable && !live ? "Recargá la pestaña para controlar la sesión" : "";

    els("status").textContent = statusText(result);
    els("note").textContent = engineNote(cfg.engine);
    els("reprobe").hidden = !(live && live.nativeDark) || !writable;
    renderBlocker();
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

  themeSelect.addEventListener("change", (event) => {
    setSite("theme", event.target.value);
  });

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

  els("blocker-enabled").addEventListener("change", (event) => {
    settings.blocker.enabled = event.target.checked;
    settings = MO.normalizeSettings(settings);
    render();
    persist(true);
  });

  els("blocker-edit").addEventListener("click", () => {
    if (!hasChrome || !chrome.tabs) return;
    const url = chrome.runtime.getURL("options/options.html#bloqueo");
    chrome.tabs.create({ url }).catch(() => {});
  });

  els("site-block").addEventListener("click", () => {
    if (!host) return;
    const allow = els("site-block").dataset.action === "allow";
    const list = settings.blocker.exceptions.filter((item) => !MO.hostMatches(host, [item]));
    if (allow) list.push(host);
    settings.blocker.exceptions = MO.normalizeHostList(list);
    settings = MO.normalizeSettings(settings);
    render();
    persist(true);
  });

  els("reprobe").addEventListener("click", async () => {
    if (!hasChrome || !tab) return;
    try {
      live = await chrome.tabs.sendMessage(tab.id, { type: "mo:reprobe" });
    } catch {
      live = null;
      els("status").textContent = "Recargá la pestaña y volvé a intentar";
    }
    render();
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
          host = MO.hostFromUrl(tab.url);
          writable = ["http:", "https:", "file:"].includes(url.protocol);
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
