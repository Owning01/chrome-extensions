/**
 * Página de ajustes: generales, horario, sitios y avanzado.
 *
 * Cada cambio se guarda solo, con 250 ms de espera. La vista previa del badge
 * de guardado es la única señal de estado.
 */
(function () {
  "use strict";

  const MO = globalThis.MO;
  const KEY = MO.KEY;
  const els = (id) => document.getElementById(id);
  const engineInputs = Array.from(document.querySelectorAll('input[name="engine"]'));
  const KNOB_LABELS = {
    brightness: "Brillo",
    contrast: "Contraste",
    sepia: "Sepia",
    saturation: "Saturación",
    warm: "Luz cálida",
    dim: "Atenuar",
  };
  const ENGINE_LABELS = {
    auto: "Automático",
    filtro: "Filtro",
    nativo: "Nativo",
    apagado: "Apagado",
  };

  const hasChrome = typeof chrome !== "undefined" && !!chrome.storage;
  const prefs = window.matchMedia("(prefers-color-scheme: dark)");

  let settings = MO.normalizeSettings(null);
  let saveTimer = 0;
  let clockTimer = 0;

  const context = () => ({ now: new Date(), prefersDark: prefs.matches });
  const markSaving = (text) => {
    els("save-state").textContent = text;
  };

  // --- guardado -------------------------------------------------------------------

  async function saveNow() {
    settings = MO.normalizeSettings(settings);
    if (!hasChrome) {
      markSaving("Vista de ejemplo");
      return;
    }
    try {
      await chrome.storage.local.set({ [KEY]: settings });
      markSaving("Guardado");
    } catch {
      markSaving("Error al guardar");
    }
  }

  function scheduleSave() {
    if (!hasChrome) {
      markSaving("Vista de ejemplo");
      return;
    }
    markSaving("Guardando");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 250);
  }

  // --- controles finos -------------------------------------------------------------

  function buildSliders() {
    const container = els("sliders");
    container.replaceChildren();
    for (const knob of MO.KNOBS) {
      const [min, max] = MO.KNOB_LIMITS[knob];
      const wrap = document.createElement("div");
      wrap.className = "slider";

      const head = document.createElement("div");
      head.className = "slider-head";
      const label = document.createElement("label");
      label.htmlFor = knob;
      label.textContent = KNOB_LABELS[knob] || knob;
      const output = document.createElement("output");
      output.htmlFor = knob;
      output.id = `${knob}-out`;
      head.append(label, output);

      const input = document.createElement("input");
      input.type = "range";
      input.id = knob;
      input.min = String(min);
      input.max = String(max);
      input.step = "1";

      input.addEventListener("input", () => {
        const value = Number(input.value);
        output.textContent = `${value}%`;
        settings[knob] = value;
        settings.preset = "personalizado";
        renderPresets();
        scheduleSave();
      });

      wrap.append(head, input);
      container.append(wrap);
    }
  }

  function renderSliders() {
    for (const knob of MO.KNOBS) {
      const input = els(knob);
      const output = els(`${knob}-out`);
      if (!input || !output) continue;
      input.value = String(settings[knob]);
      output.textContent = `${settings[knob]}%`;
    }
  }

  function renderPresets() {
    const current = settings.preset;
    const target = MO.PRESET_VALUES[current];
    const equal =
      Boolean(target) && Object.keys(target).every((knob) => settings[knob] === target[knob]);
    for (const button of document.querySelectorAll("[data-preset]")) {
      const active = equal && button.dataset.preset === current;
      button.setAttribute("aria-pressed", String(active));
    }
  }

  // --- general --------------------------------------------------------------------

  function renderGeneral() {
    els("global").setAttribute("aria-checked", String(settings.enabled));
    for (const input of engineInputs) {
      input.checked = input.value === settings.engine;
    }
    els("skipDark").checked = settings.skipDark;
    els("invertMedia").checked = settings.invertMedia;
    els("oled").checked = settings.oled;
  }

  // --- programación ---------------------------------------------------------------

  function formatMoment(date) {
    const now = new Date();
    const time = date.toLocaleTimeString("es-AR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const sameDay = date.toDateString() === now.toDateString();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (sameDay) return `hoy a las ${time}`;
    if (date.toDateString() === tomorrow.toDateString()) return `mañana a las ${time}`;
    return `${date.toLocaleDateString("es-AR", { day: "2-digit", month: "short" })} a las ${time}`;
  }

  function renderSchedule() {
    const schedule = settings.schedule;
    els("schedule-mode").value = schedule.mode;
    els("schedule-start").value = schedule.start;
    els("schedule-end").value = schedule.end;
    if (document.activeElement !== els("schedule-lat")) {
      els("schedule-lat").value = String(schedule.lat);
    }
    if (document.activeElement !== els("schedule-lon")) {
      els("schedule-lon").value = String(schedule.lon);
    }
    els("when-horario").hidden = schedule.mode !== "horario";
    els("when-sol").hidden = schedule.mode !== "sol";
    els("sun-hint").hidden = schedule.mode !== "sol";

    const night = MO.scheduleActive(schedule, new Date(), prefs.matches);
    const next = MO.nextFlip(schedule, new Date());
    let text = night ? "Ahora está activo." : "Ahora está apagado.";
    if (next) text += ` Próximo cambio ${formatMoment(next)}.`;
    els("next-flip").textContent = text;
  }

  // --- sitios ---------------------------------------------------------------------

  function option(value, text) {
    const node = document.createElement("option");
    node.value = value;
    node.textContent = text;
    return node;
  }

  let siteFieldId = 0;

  function siteField(labelText, value, onInput) {
    siteFieldId += 1;
    const id = `site-field-${siteFieldId}`;
    const field = document.createElement("div");
    field.className = "field";
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = labelText;
    const area = document.createElement("textarea");
    area.id = id;
    area.rows = 2;
    area.spellcheck = false;
    area.value = value || "";
    area.addEventListener("input", () => onInput(area.value));
    field.append(label, area);
    return field;
  }

  function patchRule(host, patch) {
    const rule = Object.assign({}, settings.sites[host]);
    for (const [key, value] of Object.entries(patch)) {
      if (value) rule[key] = value;
      else delete rule[key];
    }
    if (Object.keys(rule).length) settings.sites[host] = rule;
    else delete settings.sites[host];
    scheduleSave();
  }

  function renderSites() {
    const list = els("site-list");
    list.replaceChildren();
    const hosts = Object.keys(settings.sites).sort();
    els("sites-empty").hidden = hosts.length > 0;

    for (const host of hosts) {
      const rule = settings.sites[host];
      const item = document.createElement("li");
      item.className = "site";

      const name = document.createElement("span");
      name.className = "site-host";
      name.textContent = host;
      name.title = host;

      const select = document.createElement("select");
      select.setAttribute("aria-label", `Motor para ${host}`);
      select.append(option("", "Heredar"));
      for (const engine of ["auto", "filtro", "nativo", "apagado"]) {
        select.append(option(engine, ENGINE_LABELS[engine]));
      }
      select.value = rule.engine || "";
      select.addEventListener("change", () => {
        const current = Object.assign({}, settings.sites[host]);
        if (select.value) current.engine = select.value;
        else delete current.engine;
        if (Object.keys(current).length) settings.sites[host] = current;
        else delete settings.sites[host];
        renderSites();
        scheduleSave();
      });

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn";
      remove.textContent = "Quitar";
      remove.setAttribute("aria-label", `Quitar la regla de ${host}`);
      remove.addEventListener("click", () => {
        delete settings.sites[host];
        renderSites();
        scheduleSave();
      });

      const more = document.createElement("details");
      more.className = "site-more";
      const summary = document.createElement("summary");
      summary.textContent = "CSS y exclusiones de este sitio";
      more.append(
        summary,
        siteField("No invertir en este sitio", rule.exclude, (value) =>
          patchRule(host, { exclude: value }),
        ),
        siteField("CSS de este sitio", rule.css, (value) =>
          patchRule(host, { css: value }),
        ),
      );

      item.append(name, select, remove, more);
      list.append(item);
    }
  }

  function addSite(event) {
    event.preventDefault();
    const input = els("new-host");
    const engine = els("new-engine").value;
    const host = MO.normalizeHost(input.value);
    const error = els("add-error");
    if (!host) {
      error.textContent = "Escribí un dominio válido, por ejemplo ejemplo.com.";
      error.hidden = false;
      input.focus();
      return;
    }
    error.hidden = true;
    const rule = Object.assign({}, settings.sites[host] || {});
    rule.engine = engine;
    settings.sites[host] = rule;
    input.value = "";
    renderSites();
    scheduleSave();
  }

  // --- avanzado -------------------------------------------------------------------

  function renderAdvanced() {
    if (document.activeElement !== els("exclude")) {
      els("exclude").value = settings.exclude;
    }
    if (document.activeElement !== els("css")) {
      els("css").value = settings.css;
    }
  }

  function exportSettings() {
    const blob = new Blob([MO.toJson(settings)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "modo-oscuro.json";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    els("io-state").textContent = "Ajustes exportados.";
  }

  async function importSettings(file) {
    if (!file) return;
    try {
      const text = await file.text();
      settings = MO.fromJson(text);
      render();
      await saveNow();
      els("io-state").textContent = "Ajustes importados.";
    } catch (error) {
      els("io-state").textContent = error.message || "No se pudo importar el archivo.";
    }
  }

  function resetAll() {
    const ok = window.confirm(
      "Se borran los ajustes generales y las reglas por sitio. ¿Continuar?",
    );
    if (!ok) return;
    settings = MO.normalizeSettings(null);
    render();
    saveNow();
    els("io-state").textContent = "Ajustes restablecidos.";
  }

  function openShortcuts() {
    if (!hasChrome || !chrome.tabs) return;
    chrome.tabs.create({ url: "chrome://extensions/shortcuts" }).catch(() => {});
  }

  // --- pintado --------------------------------------------------------------------

  function render() {
    renderGeneral();
    renderSliders();
    renderPresets();
    renderSchedule();
    renderSites();
    renderAdvanced();
    els("global").setAttribute("aria-checked", String(settings.enabled));
  }

  // --- eventos --------------------------------------------------------------------

  els("global").addEventListener("click", () => {
    settings.enabled = !settings.enabled;
    els("global").setAttribute("aria-checked", String(settings.enabled));
    scheduleSave();
  });

  for (const input of engineInputs) {
    input.addEventListener("change", () => {
      if (!input.checked) return;
      settings.engine = input.value;
      scheduleSave();
    });
  }

  for (const button of document.querySelectorAll("[data-preset]")) {
    button.addEventListener("click", () => {
      settings = MO.applyPreset(settings, button.dataset.preset);
      renderSliders();
      renderPresets();
      scheduleSave();
    });
  }

  for (const check of ["skipDark", "invertMedia", "oled"]) {
    els(check).addEventListener("change", (event) => {
      settings[check] = event.target.checked;
      scheduleSave();
    });
  }

  els("schedule-mode").addEventListener("change", (event) => {
    settings.schedule.mode = event.target.value;
    renderSchedule();
    scheduleSave();
  });

  for (const field of ["start", "end"]) {
    els(`schedule-${field}`).addEventListener("change", (event) => {
      settings.schedule[field] = MO.normalizeTime(event.target.value, settings.schedule[field]);
      renderSchedule();
      scheduleSave();
    });
  }

  for (const field of ["lat", "lon"]) {
    els(`schedule-${field}`).addEventListener("change", (event) => {
      settings.schedule[field] = Number(event.target.value);
      settings = MO.normalizeSettings(settings);
      renderSchedule();
      scheduleSave();
    });
  }

  els("add-site").addEventListener("submit", addSite);

  els("exclude").addEventListener("input", (event) => {
    settings.exclude = event.target.value;
    scheduleSave();
  });

  els("css").addEventListener("input", (event) => {
    settings.css = event.target.value;
    scheduleSave();
  });

  els("export").addEventListener("click", exportSettings);
  els("import").addEventListener("click", () => els("import-file").click());
  els("import-file").addEventListener("change", (event) => {
    importSettings(event.target.files[0]);
    event.target.value = "";
  });
  els("reset").addEventListener("click", resetAll);
  els("shortcuts").addEventListener("click", openShortcuts);

  prefs.addEventListener("change", renderSchedule);
  clockTimer = setInterval(renderSchedule, 60000);

  if (hasChrome) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[KEY]) return;
      settings = MO.normalizeSettings(changes[KEY].newValue);
      render();
    });
  }

  // --- arranque -------------------------------------------------------------------

  async function init() {
    buildSliders();
    if (!hasChrome) {
      settings = MO.normalizeSettings({
        preset: "equilibrado",
        sites: {
          "ejemplo.com": { engine: "filtro" },
          "noticias.com": { engine: "nativo", brightness: 96 },
        },
      });
      render();
      markSaving("Vista de ejemplo");
      return;
    }
    try {
      const data = await chrome.storage.local.get(KEY);
      settings = MO.normalizeSettings(data[KEY]);
      render();
      markSaving("");
    } catch {
      render();
      markSaving("No se pudieron leer los ajustes");
    }
  }

  init();
})();
