/**
 * PageFix — panel lateral.
 *
 * Lee el estado, pero no lo escribe: cada mutación va al service worker, que
 * tiene la cola y registra los user scripts.
 */
(function () {
  "use strict";

  const PF = globalThis.PF;
  if (!PF) return;

  const PLUGIN_KEY = "pagefix:plugins";

  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

  const OP_LABELS = {
    hide: "Ocultar",
    remove: "Quitar",
    setText: "Cambiar texto",
    setAttr: "Setear atributo",
    removeAttr: "Borrar atributo",
    addClass: "Agregar clase",
    removeClass: "Quitar clase",
    insertText: "Insertar texto",
    move: "Mover",
  };

  const ERROR_TEXT = {
    "title-required": "Falta el título.",
    "title-too-long": "El título supera los 80 caracteres.",
    "type-invalid": "El tipo de cambio no es válido.",
    "host-invalid": "El dominio no es válido.",
    "path-invalid": "La ruta no es válida. Tiene que empezar con /.",
    "css-empty": "El CSS está vacío.",
    "css-too-large": "El CSS supera los 100 KB.",
    "css-import": "No se permite @import en el CSS.",
    "css-javascript": "El CSS no puede tener javascript:.",
    "css-expression": "El CSS no puede tener expression().",
    "css-angle": "El CSS no puede tener el carácter <.",
    "dom-empty": "Agregá al menos una operación DOM.",
    "dom-too-many": "Hay demasiadas operaciones (máximo 50).",
    "dom-op-invalid": "Una operación DOM no es válida.",
    "dom-op-unknown": "Hay una operación DOM desconocida.",
    "dom-selector": "Falta un selector o es demasiado largo.",
    "dom-value": "Falta un valor de texto o es demasiado largo.",
    "dom-position": "La posición no es válida.",
    "dom-attr": "El nombre del atributo no es válido.",
    "dom-attr-value": "Falta el valor del atributo.",
    "dom-class": "La clase no es válida.",
    "dom-target": "Falta el selector de destino.",
    "js-empty": "El código JS está vacío.",
    "js-too-large": "El JS supera los 200 KB.",
    "js-world": "El mundo del script no es válido.",
    "js-run-at": "El momento de ejecución no es válido.",
    "js-unavailable":
      "Activá «Permitir scripts de usuario» en los detalles de la extensión.",
    "agent-writes-off": "Las escrituras del agente están apagadas.",
    "agent-script-writes-off": "Las escrituras JS del agente están apagadas.",
    "main-world-off": "El agente no puede crear reglas MAIN.",
    "rate-limit": "Demasiadas operaciones seguidas. Esperá un minuto.",
    "change-not-found": "El cambio ya no existe.",
    "change-exists": "Ese cambio ya existe.",
    "trash-not-found": "El cambio ya no está en la papelera.",
    "no-changes": "No hay cambios guardados en ese sitio.",
    "json-invalid": "El archivo no es un JSON válido.",
    "app-invalid": "El archivo no es de PageFix.",
    "changes-invalid": "El archivo no tiene una lista de cambios.",
    "host-mismatch": "Ese cambio pertenece a otro sitio.",
    "no-response": "La extensión no respondió.",
    "tab-invalid": "No hay una pestaña activa.",
    "execute-unavailable": "Chrome no permite ejecutar JS de prueba en esta versión.",
    "bridge-failed": "No se pudo hablar con la extensión.",
    "timeout": "La extensión tardó demasiado en responder.",
  };

  let state = PF.emptyState();
  let activeHost = "";
  let activePath = "/";
  let tabId = null;
  let tabUrl = "";
  let host = "";
  let followActive = true;
  let jsStatus = { jsAvailable: false, jsErrors: {}, version: "" };
  let pluginStates = {};
  let editing = null;
  let editingId = null;
  let opsDraft = [];
  let draggingId = "";
  let previewTimer = 0;
  let toastTimer = 0;
  let toastToken = 0;
  let importText = "";
  let importData = null;

  // --- utilidades ----------------------------------------------------------------

  function node(tag, props, ...children) {
    const element = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === "class") element.className = value;
        else if (key === "text") element.textContent = value;
        else if (key === "checked") element.checked = Boolean(value);
        else if (key === "disabled") element.disabled = Boolean(value);
        else if (key === "value") element.value = value;
        else if (key === "dataset") Object.assign(element.dataset, value);
        else if (key === "on") {
          for (const [event, handler] of Object.entries(value)) {
            element.addEventListener(event, handler);
          }
        } else if (value === true) element.setAttribute(key, "");
        else element.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === undefined || child === null || child === false) continue;
      element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
  }

  function errorText(code) {
    if (!code) return "No se pudo completar la operación.";
    return ERROR_TEXT[code] || `No se pudo completar: ${code}`;
  }

  function toast(text) {
    const element = $("#toast");
    const token = ++toastToken;
    element.textContent = text;
    element.hidden = false;
    requestAnimationFrame(() => {
      if (token === toastToken) element.classList.add("show");
    });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (token !== toastToken) return;
      element.classList.remove("show");
      setTimeout(() => {
        if (token === toastToken) element.hidden = true;
      }, 180);
    }, 3400);
  }

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }

  async function sendToTab(id, message) {
    if (!id) return null;
    try {
      return await chrome.tabs.sendMessage(id, message);
    } catch {
      return null;
    }
  }

  async function loadState() {
    try {
      const data = await chrome.storage.local.get(PF.KEY);
      state = PF.normalizeState(data[PF.KEY]);
    } catch {
      state = PF.emptyState();
    }
  }

  function visibleChanges() {
    if (!host) return [];
    return state.changes.filter((change) => PF.hostMatches(change, host));
  }

  function sites() {
    return [...new Set([activeHost, host, ...state.changes.map((change) => change.host)]
      .filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
  }

  function isPausedSite() {
    return Boolean(host) && state.pausedHosts.includes(host);
  }

  function canTryInTab() {
    if (!editing || !tabId || !activeHost) return false;
    return PF.hostMatches(editing, activeHost);
  }

  function fmtDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString("es-AR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }

  // --- arranque ------------------------------------------------------------------

  function start() {
    bind();
    void (async () => {
      await refreshContext({ initial: true });
      await loadState();
      await refreshStatus();
      await refreshPlugins();
      render();
    })();

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[PF.KEY]) {
        state = PF.normalizeState(changes[PF.KEY].newValue);
        render();
      }
      if (changes[PLUGIN_KEY]) {
        pluginStates = changes[PLUGIN_KEY].newValue || {};
        renderPlugins();
      }
    });

    chrome.tabs.onActivated.addListener(() => {
      void onActiveTabChanged();
    });
    chrome.tabs.onUpdated.addListener((id, info) => {
      if (id !== tabId) return;
      if (info.url || info.status === "complete") void onActiveTabChanged();
    });
    window.addEventListener("focus", () => {
      void refreshStatus();
    });
    window.addEventListener("pagehide", () => {
      clearPreview();
    });
  }

  async function refreshContext(options) {
    let tab = null;
    try {
      [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    } catch {
      tab = null;
    }
    tabId = tab?.id ?? null;
    tabUrl = tab?.url || tab?.pendingUrl || "";
    activeHost = "";
    activePath = "/";

    if (tabId) {
      const where = await sendToTab(tabId, { type: "pf:where" });
      if (where?.ok) {
        activeHost = where.host || "";
        activePath = where.path || "/";
      }
    }
    if (!activeHost && tabUrl) {
      activeHost = PF.hostFromUrl(tabUrl);
      try {
        activePath = new URL(tabUrl).pathname || "/";
      } catch {
        activePath = "/";
      }
    }

    if (options?.initial || followActive || !host) {
      host = activeHost;
    }
    if (host && !sites().includes(host)) host = activeHost;
  }

  async function onActiveTabChanged() {
    clearPreview();
    await refreshContext();
    await refreshStatus();
    await refreshPlugins();
    render();
  }

  async function refreshPlugins() {
    const response = await send({ type: "pf:panel", action: "plugins" });
    pluginStates = response?.ok && response.states ? response.states : {};
    renderPlugins();
  }

  async function setPlugin(plugin, enabled) {
    const response = await send({
      type: "pf:panel",
      action: "set-plugin",
      id: plugin.id,
      enabled,
    });
    if (!response?.ok) {
      toast(errorText(response?.error));
      return;
    }
    pluginStates = { ...pluginStates, [plugin.id]: enabled };
    renderPlugins();
    toast(
      enabled
        ? `${plugin.name}: prendido. Recargá la pestaña.`
        : `${plugin.name}: apagado. Recargá la pestaña.`,
    );
  }

  async function refreshStatus() {
    const response = await send({ type: "pf:status" });
    if (response?.ok) {
      jsStatus = {
        jsAvailable: Boolean(response.jsAvailable),
        jsErrors: response.jsErrors || {},
        version: response.version || "",
      };
    } else {
      jsStatus = { jsAvailable: false, jsErrors: {}, version: "" };
    }
    renderBanner();
    renderSettingsStatus();
    if (editorIsOpen()) updateEditorAvailability();
    else renderList();
  }

  // --- render --------------------------------------------------------------------

  function render() {
    renderSitePicker();
    renderHeader();
    renderPlugins();
    renderList();
    renderBanner();
    renderSettingsStatus();
  }

  function renderPlugins() {
    const box = $("#pluginsBox");
    const list = $("#pluginsList");
    if (!box || !list) return;

    const catalog = globalThis.PFPlugins;
    const site = activeHost || host;
    const plugins = catalog && site ? catalog.forHost(site) : [];

    if (!plugins.length) {
      box.hidden = true;
      list.replaceChildren();
      return;
    }

    box.hidden = false;
    list.replaceChildren(
      ...plugins.map((plugin) => {
        const on = pluginStates[plugin.id] !== false;
        const input = node("input", { type: "checkbox", checked: on });
        input.addEventListener("change", () => {
          void setPlugin(plugin, input.checked);
        });
        return node(
          "div",
          { class: "plugin-item" },
          node(
            "div",
            { class: "plugin-text" },
            node("p", { class: "plugin-name", text: plugin.name }),
            node("p", { class: "plugin-desc", text: plugin.description }),
          ),
          node(
            "label",
            { class: "switch", title: on ? "Apagar plugin" : "Prender plugin" },
            input,
            node("span", { class: "slider", "aria-hidden": "true" }),
          ),
        );
      }),
    );
  }

  function renderSitePicker() {
    const picker = $("#sitePicker");
    const list = sites();
    picker.replaceChildren(node("option", { value: "" }, "Elegir sitio…"));
    for (const site of list) {
      picker.append(node("option", { value: site }, site));
    }
    picker.value = host && list.includes(host) ? host : "";
    picker.disabled = !list.length;
  }

  function renderHeader() {
    const changes = visibleChanges();
    const enabled = changes.filter((change) => change.enabled).length;
    const count = $("#siteCount");
    if (!host) {
      count.textContent = "—";
    } else if (state.settings.globalPause) {
      count.textContent = `${enabled} · pausa global`;
    } else if (isPausedSite()) {
      count.textContent = `${enabled} · en pausa`;
    } else {
      count.textContent = `${enabled} ${enabled === 1 ? "activo" : "activos"}`;
    }

    const pause = $("#sitePause");
    pause.checked = isPausedSite();
    pause.disabled = !host;

    $("#newBtn").disabled = !host;
    $("#resetBtn").disabled =
      !host || !state.changes.some((change) => change.host === host);
    $("#reloadBtn").disabled = !tabId;
    $("#trashCount").textContent = state.trash.length ? String(state.trash.length) : "";
  }

  function renderList() {
    const list = $("#list");
    const empty = $("#empty");
    const changes = visibleChanges();
    list.replaceChildren();
    list.hidden = !changes.length;
    empty.hidden = Boolean(changes.length);

    changes.forEach((change, index) => {
      list.append(createRow(change, index, changes));
    });
  }

  function createRow(change, index, changes) {
    const jsError = jsStatus.jsErrors?.[change.id];
    const sub = [
      PF.summary(change),
      change.pathPrefix ? `ruta ${change.pathPrefix}` : "",
      change.host !== host ? `desde ${change.host}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    const row = node(
      "article",
      {
        class: "row",
        draggable: "true",
        dataset: { id: change.id },
      },
      node("span", { class: "drag", title: "Arrastrar", "aria-hidden": "true" }, "⠿"),
      node(
        "div",
        { class: "row-main" },
        node(
          "div",
          { class: "row-top" },
          node("span", { class: "badge", dataset: { type: change.type } }, change.type),
          node("span", { class: "row-title", title: change.title }, change.title),
        ),
        node("div", { class: "row-sub", title: sub }, sub),
        change.note
          ? node("div", { class: "row-note", title: change.note }, change.note)
          : null,
        jsError
          ? node(
              "span",
              { class: "row-warn", title: String(jsError) },
              "No se pudo registrar la regla JS",
            )
          : null,
      ),
      node(
        "label",
        { class: "switch", title: change.enabled ? "Apagar" : "Prender" },
        node("input", {
          type: "checkbox",
          checked: change.enabled,
          dataset: { act: "toggle", id: change.id },
          "aria-label": change.enabled ? "Apagar cambio" : "Prender cambio",
        }),
        node("span", { class: "slider", "aria-hidden": "true" }),
      ),
      createMenu(change, index, changes),
    );

    row.addEventListener("dragstart", (event) => {
      draggingId = change.id;
      row.classList.add("dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", change.id);
      }
      const details = row.querySelector("details");
      if (details) details.removeAttribute("open");
    });
    row.addEventListener("dragend", () => {
      draggingId = "";
      row.classList.remove("dragging");
      $$(".row.drop-target").forEach((item) => item.classList.remove("drop-target"));
    });
    row.addEventListener("dragover", (event) => {
      if (!draggingId || draggingId === change.id) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      row.classList.add("drop-target");
    });
    row.addEventListener("dragleave", () => {
      row.classList.remove("drop-target");
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      event.stopPropagation();
      row.classList.remove("drop-target");
      const id = draggingId;
      draggingId = "";
      if (id && id !== change.id) {
        void mutate({ action: "reorder", id, beforeId: change.id });
      }
    });
    row.addEventListener("dblclick", (event) => {
      if (event.target.closest("input, button, summary, details")) return;
      openEditor(change);
    });

    return row;
  }

  function createMenu(change, index, changes) {
    const details = node("details", { class: "menu" });
    details.append(
      node("summary", { title: "Acciones", "aria-label": "Acciones" }, "⋯"),
    );
    const pop = node("div", { class: "menu-pop" });
    pop.append(
      menuButton("Editar", "edit", change.id),
      menuButton("Duplicar en otro dominio", "duplicate", change.id),
      menuButton("Subir", "up", change.id, "", index === 0),
      menuButton("Bajar", "down", change.id, "", index === changes.length - 1),
      menuButton("Eliminar", "delete", change.id, "danger"),
    );
    details.append(pop);
    return details;
  }

  function menuButton(label, act, id, className, disabled) {
    return node(
      "button",
      {
        type: "button",
        class: className || "",
        dataset: { act, id },
        disabled: Boolean(disabled),
      },
      label,
    );
  }

  function renderBanner() {
    const banner = $("#banner");
    banner.replaceChildren();
    banner.hidden = true;

    if (state.settings.globalPause) {
      banner.hidden = false;
      banner.append(
        node("strong", null, "PageFix está en pausa global"),
        node("div", null, "Los cambios están guardados, pero no se aplican."),
        node(
          "button",
          {
            type: "button",
            class: "ghost small",
            on: { click: () => void resumeAll() },
          },
          "Reanudar",
        ),
      );
      return;
    }

    if (host && activeHost && host !== activeHost) {
      banner.hidden = false;
      banner.append(
        node("strong", null, `Estás viendo ${host}`),
        node("div", null, `La pestaña activa es ${activeHost}.`),
        node(
          "button",
          {
            type: "button",
            class: "ghost small",
            on: {
              click: () => {
                host = activeHost;
                followActive = true;
                render();
              },
            },
          },
          "Ir a la pestaña activa",
        ),
      );
      return;
    }

    if (!host) {
      banner.hidden = false;
      banner.append(
        node("strong", null, "Este sitio no se puede modificar"),
        node(
          "div",
          null,
          "Abrí una página web en una pestaña o elegí un sitio guardado.",
        ),
      );
      return;
    }

    const hasJs = state.changes.some((change) => change.type === "js");
    if (!jsStatus.jsAvailable && hasJs) {
      banner.hidden = false;
      banner.append(
        node("strong", null, "Las reglas JS no se ejecutan"),
        node(
          "div",
          null,
          "Activá «Permitir scripts de usuario» en los detalles de la extensión.",
        ),
        node(
          "button",
          {
            type: "button",
            class: "ghost small",
            on: { click: () => openSettings() },
          },
          "Cómo activarlas",
        ),
      );
    }
  }

  function renderSettingsStatus() {
    const line = $("#jsStatusLine");
    if (line) {
      line.textContent = jsStatus.jsAvailable
        ? "Disponibles: las reglas JS se registran."
        : "Bloqueados: las reglas JS no se ejecutan.";
      line.className = "status-line " + (jsStatus.jsAvailable ? "ok" : "bad");
    }
    const version = $("#versionLine");
    if (version) {
      version.textContent = `PageFix v${jsStatus.version || chrome.runtime.getManifest().version}`;
    }
  }

  // --- acciones de la lista ------------------------------------------------------

  async function mutate(payload, options) {
    const response = await send({ type: "pf:panel", ...payload });
    if (!response?.ok) {
      if (!options?.quiet) toast(errorText(response?.error));
      return response || { ok: false, error: "no-response" };
    }
    await loadState();
    render();
    void refreshStatus();
    return response;
  }

  /**
   * Confirmación o pedido de un dato, con un <dialog> propio. window.confirm y
   * window.prompt no son confiables dentro del panel lateral.
   */
  function ask(options) {
    const dialog = $("#ask");
    const wantsInput = Boolean(options?.input);
    let settled = false;
    return new Promise((resolve) => {
      if (dialog.open) dialog.close();
      $("#askTitle").textContent = options?.title || "Confirmar";
      $("#askMessage").textContent = options?.message || "";
      $("#askLabel").textContent = options?.label || "Valor";
      $("#askField").hidden = !wantsInput;
      $("#askInput").value = options?.value || "";
      $("#askInput").placeholder = options?.placeholder || "";
      $("#askConfirm").textContent = options?.confirmLabel || "Aceptar";
      $("#askConfirm").className = options?.danger ? "danger-btn" : "primary";
      $("#askError").hidden = true;
      $("#askError").textContent = "";

      const finish = (value) => {
        if (settled) return;
        settled = true;
        $("#askConfirm").removeEventListener("click", onConfirm);
        $("#askInput").removeEventListener("keydown", onKey);
        dialog.removeEventListener("close", onClose);
        if (dialog.open) dialog.close();
        resolve(value);
      };
      const onConfirm = () => {
        if (wantsInput && !$("#askInput").value.trim()) {
          $("#askError").textContent = "Escribí un valor.";
          $("#askError").hidden = false;
          $("#askInput").focus();
          return;
        }
        finish(wantsInput ? $("#askInput").value.trim() : true);
      };
      const onKey = (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onConfirm();
        }
      };
      const onClose = () => finish(null);

      dialog.addEventListener("close", onClose);
      $("#askConfirm").addEventListener("click", onConfirm);
      $("#askInput").addEventListener("keydown", onKey);
      if (!dialog.open) dialog.showModal();
      setTimeout(() => {
        if (wantsInput) $("#askInput").focus();
        else $("#askConfirm").focus();
      }, 0);
    });
  }

  async function toggleChange(id, enabled) {
    const response = await mutate({ action: "set-enabled", id, enabled });
    if (!response?.ok) {
      const input = $(`input[data-act="toggle"][data-id="${CSS.escape(id)}"]`);
      if (input) input.checked = !enabled;
    }
  }

  async function deleteChange(change) {
    const extra = PF.domNeedsReload(change)
      ? " Si estaba aplicado en esta pestaña, recargá para restaurar los nodos."
      : "";
    const ok = await ask({
      title: "Mover a la papelera",
      message: `¿Mover «${change.title}» a la papelera?${extra}`,
      confirmLabel: "Mover",
    });
    if (!ok) return;
    const response = await mutate({ action: "delete", id: change.id });
    if (response?.ok) {
      toast(
        PF.domNeedsReload(change) && PF.hostMatches(change, activeHost)
          ? "Movido a la papelera. Recargá la pestaña para restaurar los nodos."
          : "Movido a la papelera.",
      );
    }
  }

  async function duplicateChange(change) {
    const answer = await ask({
      title: "Duplicar en otro dominio",
      message: `Copia de «${change.title}». Se guarda con el mismo contenido.`,
      input: true,
      label: "Dominio",
      placeholder: "twitter.com",
      confirmLabel: "Duplicar",
    });
    if (answer === null) return;
    const target = PF.normalizeHost(answer);
    if (!target) {
      toast("El dominio no es válido.");
      return;
    }
    if (target === change.host) {
      toast("Elegí un dominio distinto.");
      return;
    }
    const copy = {
      ...change,
      id: "",
      host: target,
      includeSubdomains: false,
      source: "manual",
      createdAt: undefined,
      updatedAt: undefined,
    };
    const response = await mutate({ action: "upsert", change: copy });
    if (response?.ok) toast(`Duplicado en ${target}.`);
  }

  async function moveChange(id, direction) {
    const changes = visibleChanges();
    const index = changes.findIndex((change) => change.id === id);
    if (index === -1) return;
    let beforeId = null;
    if (direction === "up") {
      if (index === 0) return;
      beforeId = changes[index - 1].id;
    } else {
      if (index === changes.length - 1) return;
      beforeId = changes[index + 2]?.id || null;
    }
    await mutate({ action: "reorder", id, beforeId });
  }

  async function resumeAll() {
    const response = await mutate({
      action: "save-settings",
      settings: { globalPause: false },
    });
    if (response?.ok) toast("PageFix reanudado.");
  }

  async function resetSite() {
    const count = state.changes.filter((change) => change.host === host).length;
    if (!count) {
      toast("No hay cambios guardados en este sitio.");
      return;
    }
    if (
      !(await ask({
        title: "Restablecer sitio",
        message:
          `Se van a quitar ${count} ${count === 1 ? "cambio" : "cambios"} de ${host}. ` +
          "Van a la papelera, no se borran para siempre.",
        confirmLabel: "Restablecer",
        danger: true,
      }))
    ) {
      return;
    }
    const response = await mutate({ action: "reset-host", host });
    if (response?.ok) {
      toast(
        `${response.removed} ${response.removed === 1 ? "cambio" : "cambios"} a la papelera.`,
      );
    }
  }

  // --- editor --------------------------------------------------------------------

  function editorIsOpen() {
    return Boolean($("#editor")?.open);
  }

  function openEditor(change) {
    editingId = change?.id || null;
    editing = change
      ? JSON.parse(JSON.stringify(change))
      : {
          id: "",
          title: "",
          type: "css",
          host,
          includeSubdomains: false,
          pathPrefix: null,
          enabled: true,
          source: "manual",
          note: "",
          css: "",
          ops: [],
          code: "",
          world: "USER_SCRIPT",
          runAt: "document_idle",
        };
    if (!editing.host) editing.host = host;
    opsDraft = (editing.ops || []).map((op) => ({ ...op }));

    $("#editorTitle").textContent = change ? "Editar cambio" : "Nuevo cambio";
    $("#editorSite").textContent = editorSiteText();
    $("#fTitle").value = editing.title || "";
    $("#fType").value = editing.type || "css";
    $("#fPath").value = editing.pathPrefix || "";
    $("#fSubdomains").checked = Boolean(editing.includeSubdomains);
    $("#fCss").value = editing.css || "";
    $("#fCode").value = editing.code || "";
    $("#fWorld").value = editing.world || "USER_SCRIPT";
    $("#fRunAt").value = editing.runAt || "document_idle";
    $("#fNote").value = editing.note || "";
    $("#editorError").hidden = true;
    $("#editorError").textContent = "";
    $("#testJsResult").textContent = "";
    $("#probeResult").replaceChildren();
    $("#probeHint").textContent = "";

    renderTypeFields();
    renderOps();
    updateEditorAvailability();

    const dialog = $("#editor");
    if (!dialog.open) dialog.showModal();
    setTimeout(() => $("#fTitle").focus(), 0);
  }

  function editorSiteText() {
    if (!editing) return "";
    return `Sitio: ${editing.host}${editing.includeSubdomains ? " y subdominios" : ""}`;
  }

  function renderTypeFields() {
    const type = $("#fType").value;
    $("#cssFields").hidden = type !== "css";
    $("#domFields").hidden = type !== "dom";
    $("#jsFields").hidden = type !== "js";
    if (type !== "css") clearPreview();
    if (type === "js" && !jsStatus.jsAvailable) {
      $("#testJsResult").textContent = "Scripts de usuario bloqueados.";
    }
    updateEditorAvailability();
  }

  function updateEditorAvailability() {
    if (!editing) return;
    const canTry = canTryInTab();
    const previewBtn = $("#previewBtn");
    const clearBtn = $("#previewClearBtn");
    const probeBtn = $("#probeBtn");
    const testBtn = $("#testJsBtn");
    if (previewBtn) previewBtn.disabled = !canTry;
    if (clearBtn) clearBtn.disabled = !tabId;
    if (probeBtn) probeBtn.disabled = !canTry;
    if (testBtn) testBtn.disabled = !canTry || !jsStatus.jsAvailable;
    const hint = $("#previewHint");
    if (hint) {
      if (!tabId) hint.textContent = "No hay una pestaña activa.";
      else if (!canTry) hint.textContent = `Abrí una pestaña de ${editing.host} para probar.`;
      else hint.textContent = "";
    }
    const probeHint = $("#probeHint");
    if (probeHint) {
      if (!tabId) probeHint.textContent = "No hay una pestaña activa.";
      else if (!canTry) probeHint.textContent = `Abrí una pestaña de ${editing.host}.`;
      else probeHint.textContent = "";
    }
  }

  function buildDraft() {
    const draft = { ...editing };
    draft.title = $("#fTitle").value.trim();
    draft.type = $("#fType").value;
    draft.pathPrefix = $("#fPath").value.trim() || null;
    draft.includeSubdomains = $("#fSubdomains").checked;
    draft.note = $("#fNote").value;
    draft.id = editingId || "";
    if (draft.type === "css") {
      draft.css = $("#fCss").value;
    } else if (draft.type === "dom") {
      draft.ops = opsDraft.map(cleanOp);
    } else {
      draft.code = $("#fCode").value;
      draft.world = $("#fWorld").value;
      draft.runAt = $("#fRunAt").value;
    }
    return draft;
  }

  function cleanOp(op) {
    const clean = { op: op.op, selector: String(op.selector || "").trim() };
    if (op.op === "setText") clean.value = String(op.value ?? "");
    if (op.op === "insertText") {
      clean.value = String(op.value ?? "");
      clean.position = op.position || "after";
    }
    if (op.op === "setAttr") {
      clean.name = String(op.name || "").trim();
      clean.value = String(op.value ?? "");
    }
    if (op.op === "removeAttr") clean.name = String(op.name || "").trim();
    if (op.op === "addClass" || op.op === "removeClass") {
      clean.value = String(op.value || "").trim();
    }
    if (op.op === "move") {
      clean.target = String(op.target || "").trim();
      clean.position = op.position || "append";
    }
    return clean;
  }

  async function saveEditor() {
    const validation = PF.canonicalChange(buildDraft(), { allowMain: true });
    if (!validation.ok) {
      showEditorError(errorText(validation.error));
      return;
    }
    const change = validation.change;
    const response = await mutate({ action: "upsert", change }, { quiet: true });
    if (!response?.ok) {
      showEditorError(errorText(response?.error));
      return;
    }
    const savedType = change.type;
    clearPreview();
    const dialog = $("#editor");
    if (dialog.open) dialog.close();
    if (savedType === "js") {
      toast(
        jsStatus.jsAvailable
          ? "Guardado. Se aplica al recargar."
          : "Guardado. Activá scripts de usuario para que corra.",
      );
    } else if (savedType === "dom" && PF.domNeedsReload(change)) {
      toast("Guardado. Si lo apagás, recargá para restaurar los nodos.");
    } else {
      toast("Guardado.");
    }
  }

  function showEditorError(text) {
    const error = $("#editorError");
    error.textContent = text;
    error.hidden = false;
    error.scrollIntoView({ block: "nearest" });
  }

  // --- operaciones DOM -----------------------------------------------------------

  function renderOps() {
    const list = $("#opsList");
    list.replaceChildren();
    if (!opsDraft.length) {
      list.append(node("p", { class: "hint" }, "Agregá una operación para este cambio."));
      return;
    }
    opsDraft.forEach((op, index) => {
      list.append(createOpRow(op, index));
    });
  }

  function createOpRow(op, index) {
    const row = node("div", { class: "op-row", dataset: { index: String(index) } });
    const select = node("select", { "aria-label": "Operación" });
    for (const name of PF.OP_NAMES) {
      select.append(
        node(
          "option",
          { value: name, selected: name === op.op },
          OP_LABELS[name] || name,
        ),
      );
    }
    select.addEventListener("change", () => {
      const selector = opsDraft[index].selector || "";
      opsDraft[index] = { op: select.value, selector };
      renderOps();
    });

    const selector = node("input", {
      value: op.selector || "",
      placeholder: "Selector CSS",
      "aria-label": "Selector",
    });
    selector.addEventListener("input", () => {
      opsDraft[index].selector = selector.value;
    });

    const remove = node(
      "button",
      { type: "button", class: "op-remove", title: "Quitar operación", "aria-label": "Quitar operación" },
      "×",
    );
    remove.addEventListener("click", () => {
      opsDraft.splice(index, 1);
      renderOps();
    });

    row.append(select, selector, remove);

    const extras = node("div", { class: "op-extra" });
    if (op.op === "setText" || op.op === "insertText") {
      const value = node("input", {
        value: op.value ?? "",
        placeholder: "Texto",
        "aria-label": "Texto",
      });
      value.addEventListener("input", () => {
        opsDraft[index].value = value.value;
      });
      extras.append(value);
      if (op.op === "insertText") extras.append(positionSelect(op, index, "after"));
    }
    if (op.op === "setAttr") {
      const name = node("input", {
        value: op.name || "",
        placeholder: "atributo",
        "aria-label": "Atributo",
      });
      const value = node("input", {
        value: op.value ?? "",
        placeholder: "valor",
        "aria-label": "Valor del atributo",
      });
      name.addEventListener("input", () => {
        opsDraft[index].name = name.value;
      });
      value.addEventListener("input", () => {
        opsDraft[index].value = value.value;
      });
      extras.append(name, value);
    }
    if (op.op === "removeAttr") {
      const name = node("input", {
        value: op.name || "",
        placeholder: "atributo",
        "aria-label": "Atributo",
      });
      name.addEventListener("input", () => {
        opsDraft[index].name = name.value;
      });
      extras.append(name);
    }
    if (op.op === "addClass" || op.op === "removeClass") {
      const value = node("input", {
        value: op.value || "",
        placeholder: "clase-1 clase-2",
        "aria-label": "Clases",
      });
      value.addEventListener("input", () => {
        opsDraft[index].value = value.value;
      });
      extras.append(value);
    }
    if (op.op === "move") {
      const target = node("input", {
        value: op.target || "",
        placeholder: "Selector destino",
        "aria-label": "Selector destino",
      });
      target.addEventListener("input", () => {
        opsDraft[index].target = target.value;
      });
      extras.append(target, positionSelect(op, index, "append"));
    }
    if (extras.childElementCount) row.append(extras);
    return row;
  }

  function positionSelect(op, index, fallback) {
    const select = node("select", { "aria-label": "Posición" });
    for (const position of PF.POSITIONS) {
      select.append(
        node(
          "option",
          { value: position, selected: (op.position || fallback) === position },
          position,
        ),
      );
    }
    select.addEventListener("change", () => {
      opsDraft[index].position = select.value;
    });
    return select;
  }

  async function probeSelectors() {
    if (!canTryInTab()) {
      toast("Abrí una pestaña del sitio para probar los selectores.");
      return;
    }
    const selectors = [
      ...new Set(
        opsDraft
          .flatMap((op) => [op.selector, op.target])
          .map((value) => String(value || "").trim())
          .filter(Boolean),
      ),
    ];
    if (!selectors.length) {
      toast("No hay selectores para probar.");
      return;
    }
    const response = await sendToTab(tabId, {
      type: "pf:probe-selectors",
      selectors,
    });
    if (!response?.ok) {
      toast("No se pudo probar en esta pestaña.");
      return;
    }
    const result = $("#probeResult");
    result.replaceChildren();
    let found = 0;
    for (const item of response.results || []) {
      const ok = item.count > 0;
      if (ok) found += 1;
      result.append(
        node(
          "div",
          { class: ok ? "ok" : "bad" },
          ok
            ? `${item.selector}: ${item.count} ${item.count === 1 ? "elemento" : "elementos"}`
            : item.count === 0
              ? `${item.selector}: 0 elementos`
              : `${item.selector}: ${item.error || "selector inválido"}`,
        ),
      );
    }
    $("#probeHint").textContent =
      found === 0 ? "Ninguno matchea en esta página." : `${found} con resultados.`;
  }

  // --- preview y prueba de JS ----------------------------------------------------

  function schedulePreview() {
    if (!editing || $("#fType").value !== "css") return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(previewNow, 260);
  }

  async function previewNow() {
    if (!canTryInTab()) {
      updateEditorAvailability();
      return;
    }
    const css = $("#fCss").value;
    if (!css.trim()) {
      await clearPreview();
      return;
    }
    await sendToTab(tabId, { type: "pf:preview", css });
  }

  async function clearPreview() {
    clearTimeout(previewTimer);
    previewTimer = 0;
    if (tabId) await sendToTab(tabId, { type: "pf:preview-clear" });
  }

  async function testJs() {
    if (!canTryInTab()) {
      $("#testJsResult").textContent = "Abrí una pestaña del sitio.";
      return;
    }
    if (!jsStatus.jsAvailable) {
      $("#testJsResult").textContent = "Scripts de usuario bloqueados.";
      return;
    }
    const code = $("#fCode").value;
    if (!code.trim()) {
      $("#testJsResult").textContent = "El código está vacío.";
      return;
    }
    $("#testJsResult").textContent = "Ejecutando…";
    const response = await send({
      type: "pf:panel",
      action: "test-js",
      tabId,
      code,
      world: $("#fWorld").value,
    });
    if (!response?.ok) {
      $("#testJsResult").textContent = errorText(response?.error);
      return;
    }
    const value = response.result;
    $("#testJsResult").textContent =
      value === undefined || value === null
        ? "OK."
        : "OK: " + (typeof value === "string" ? value : JSON.stringify(value));
  }

  // --- ajustes -------------------------------------------------------------------

  function openSettings() {
    $("#setGlobalPause").checked = Boolean(state.settings.globalPause);
    $("#setAgentWrites").checked = Boolean(state.settings.agentWrites);
    $("#setAgentScriptWrites").checked = Boolean(state.settings.agentScriptWrites);
    $("#setAgentMainWorld").checked = Boolean(state.settings.agentMainWorld);
    renderSettingsStatus();
    const dialog = $("#settings");
    if (!dialog.open) dialog.showModal();
    void refreshStatus();
  }

  async function saveSettings() {
    const settings = {
      globalPause: $("#setGlobalPause").checked,
      agentWrites: $("#setAgentWrites").checked,
      agentScriptWrites: $("#setAgentScriptWrites").checked,
      agentMainWorld: $("#setAgentMainWorld").checked,
    };
    const response = await mutate({ action: "save-settings", settings });
    if (response?.ok) {
      const dialog = $("#settings");
      if (dialog.open) dialog.close();
      toast("Ajustes guardados.");
    }
  }

  async function openChromeDetails() {
    try {
      await chrome.tabs.create({
        url: "chrome://extensions/?id=" + chrome.runtime.id,
      });
    } catch {
      toast("Abrí chrome://extensions y entrá a los detalles de PageFix.");
    }
  }

  // --- papelera ------------------------------------------------------------------

  function openTrash() {
    renderTrash();
    const dialog = $("#trash");
    if (!dialog.open) dialog.showModal();
  }

  function renderTrash() {
    const list = $("#trashList");
    list.replaceChildren();
    if (!state.trash.length) {
      list.append(node("p", { class: "hint" }, "La papelera está vacía."));
      return;
    }
    const entries = [...state.trash].sort(
      (a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt),
    );
    for (const entry of entries) {
      list.append(
        node(
          "div",
          { class: "trash-item" },
          node(
            "div",
            { class: "trash-main" },
            node("div", { class: "trash-title", title: entry.title }, entry.title),
            node(
              "div",
              { class: "trash-sub" },
              `${entry.host} · ${entry.type.toUpperCase()} · ${fmtDate(entry.deletedAt)}`,
            ),
          ),
          node(
            "div",
            { class: "trash-actions" },
            node(
              "button",
              {
                type: "button",
                class: "ghost small",
                dataset: { act: "restore", id: entry.id },
              },
              "Restaurar",
            ),
            node(
              "button",
              {
                type: "button",
                class: "ghost small danger",
                dataset: { act: "purge", id: entry.id },
              },
              "Borrar",
            ),
          ),
        ),
      );
    }
  }

  async function restoreTrash(id) {
    const response = await mutate({ action: "restore", id });
    if (response?.ok) {
      toast("Restaurado.");
      renderTrash();
    }
  }

  async function purgeTrashItem(id) {
    const ok = await ask({
      title: "Borrar para siempre",
      message: "Este cambio no se va a poder recuperar.",
      confirmLabel: "Borrar",
      danger: true,
    });
    if (!ok) return;
    const response = await mutate({ action: "purge", id });
    if (response?.ok) {
      toast("Borrado.");
      renderTrash();
    }
  }

  async function emptyTrash() {
    if (!state.trash.length) return;
    const ok = await ask({
      title: "Vaciar papelera",
      message: "Se borran todos los cambios de la papelera. No se puede deshacer.",
      confirmLabel: "Vaciar",
      danger: true,
    });
    if (!ok) return;
    const response = await mutate({ action: "purge-trash" });
    if (response?.ok) {
      toast("Papelera vacía.");
      renderTrash();
    }
  }

  // --- importar / exportar -------------------------------------------------------

  function exportChanges() {
    const payload = PF.exportState(state);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `pagefix-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast("Exportado.");
  }

  async function readImportFile(file) {
    if (!file) return;
    let text = "";
    try {
      text = await file.text();
    } catch {
      toast("No se pudo leer el archivo.");
      return;
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      toast("El archivo no es un JSON válido.");
      return;
    }
    if (!raw || raw.app !== "pagefix" || !Array.isArray(raw.changes)) {
      toast("El archivo no es de PageFix.");
      return;
    }
    importText = text;
    importData = raw;
    const jsCount = raw.changes.filter((change) => change?.type === "js").length;
    const hosts = [
      ...new Set(
        raw.changes
          .map((change) => PF.normalizeHost(change?.host))
          .filter(Boolean),
      ),
    ];
    $("#importFileLine").textContent = file.name;
    $("#importSummary").replaceChildren(
      node("strong", null, `${raw.changes.length} ${raw.changes.length === 1 ? "cambio" : "cambios"}`),
      node(
        "div",
        null,
        jsCount
          ? `${jsCount} ${jsCount === 1 ? "regla JS" : "reglas JS"} · revisá el código antes de aceptar.`
          : "Sin reglas JS.",
      ),
      node("div", null, hosts.length ? `Sitios: ${hosts.join(", ")}` : "Sin sitios."),
    );
    $("#importAckRow").hidden = jsCount === 0;
    $("#importAck").checked = false;
    $("#importError").hidden = true;
    $("#importError").textContent = "";
    const merge = $('input[name="importMode"][value="merge"]');
    if (merge) merge.checked = true;
    const dialog = $("#importDialog");
    if (!dialog.open) dialog.showModal();
  }

  async function confirmImport() {
    if (!importText) return;
    const jsCount = (importData?.changes || []).filter(
      (change) => change?.type === "js",
    ).length;
    if (jsCount && !$("#importAck").checked) {
      const error = $("#importError");
      error.textContent = "Marcá la casilla para aceptar reglas JS.";
      error.hidden = false;
      return;
    }
    const mode =
      $('input[name="importMode"]:checked')?.value === "replace" ? "replace" : "merge";
    const response = await mutate(
      { action: "import", text: importText, mode },
      { quiet: true },
    );
    if (!response?.ok) {
      const error = $("#importError");
      error.textContent = errorText(response?.error);
      error.hidden = false;
      return;
    }
    const counts = response.counts || {};
    const dialog = $("#importDialog");
    if (dialog.open) dialog.close();
    importText = "";
    importData = null;
    toast(
      `Importado: ${counts.added || 0} nuevos, ${counts.updated || 0} actualizados, ` +
        `${counts.skipped || 0} omitidos.`,
    );
    await loadState();
    render();
    void refreshStatus();
  }

  // --- eventos -------------------------------------------------------------------

  function bind() {
    $("#settingsBtn").addEventListener("click", openSettings);
    $("#newBtn").addEventListener("click", () => openEditor(null));
    $("#opencodeBtn").addEventListener("click", () => {
      void chrome.tabs.create({ url: chrome.runtime.getURL("panel/opencode.html") });
    });
    $("#reloadBtn").addEventListener("click", async () => {
      if (!tabId) return;
      try {
        await chrome.tabs.reload(tabId);
      } catch {
        toast("No se pudo recargar la pestaña.");
      }
    });
    $("#sitePicker").addEventListener("change", (event) => {
      host = event.target.value;
      followActive = host === activeHost;
      render();
    });
    $("#sitePause").addEventListener("change", async (event) => {
      const checked = event.target.checked;
      const response = await mutate({
        action: "pause-host",
        host,
        paused: checked,
      });
      if (!response?.ok) {
        event.target.checked = !checked;
        return;
      }
      toast(checked ? "Sitio en pausa." : "Sitio activo.");
    });
    $("#resetBtn").addEventListener("click", resetSite);
    $("#trashBtn").addEventListener("click", openTrash);
    $("#exportBtn").addEventListener("click", exportChanges);
    $("#importBtn").addEventListener("click", () => $("#importFile").click());
    $("#importFile").addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      void readImportFile(file);
    });

    $("#list").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-act]");
      if (!button) return;
      const details = button.closest("details");
      if (details) details.removeAttribute("open");
      const id = button.dataset.id;
      const change = state.changes.find((item) => item.id === id);
      if (!change) return;
      const act = button.dataset.act;
      if (act === "edit") openEditor(change);
      if (act === "duplicate") void duplicateChange(change);
      if (act === "up" || act === "down") void moveChange(id, act);
      if (act === "delete") void deleteChange(change);
    });
    $("#list").addEventListener("change", (event) => {
      const input = event.target.closest('input[data-act="toggle"]');
      if (!input) return;
      void toggleChange(input.dataset.id, input.checked);
    });
    $("#list").addEventListener("dragover", (event) => {
      if (!draggingId) return;
      if (event.target.closest(".row")) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });
    $("#list").addEventListener("drop", (event) => {
      if (!draggingId || event.target.closest(".row")) return;
      event.preventDefault();
      const id = draggingId;
      draggingId = "";
      void mutate({ action: "reorder", id, beforeId: null });
    });

    $$("dialog").forEach((dialog) => {
      const form = $("form", dialog);
      if (form) form.addEventListener("submit", (event) => event.preventDefault());
    });
    $$("[data-close]").forEach((button) => {
      button.addEventListener("click", () => {
        const dialog = button.closest("dialog");
        if (dialog?.open) dialog.close();
      });
    });

    $("#editor").addEventListener("close", () => {
      clearPreview();
      editing = null;
      editingId = null;
      opsDraft = [];
    });
    $("#fType").addEventListener("change", renderTypeFields);
    $("#fSubdomains").addEventListener("change", () => {
      if (!editing) return;
      editing.includeSubdomains = $("#fSubdomains").checked;
      $("#editorSite").textContent = editorSiteText();
      updateEditorAvailability();
      if (!canTryInTab()) clearPreview();
    });
    $("#fCss").addEventListener("input", schedulePreview);
    $("#previewBtn").addEventListener("click", () => void previewNow());
    $("#previewClearBtn").addEventListener("click", () => void clearPreview());
    $("#addOpBtn").addEventListener("click", () => {
      opsDraft.push({ op: "hide", selector: "" });
      renderOps();
    });
    $("#probeBtn").addEventListener("click", () => void probeSelectors());
    $("#testJsBtn").addEventListener("click", () => void testJs());
    $("#saveBtn").addEventListener("click", () => void saveEditor());

    $("#settingsSave").addEventListener("click", () => void saveSettings());
    $("#openDetailsBtn").addEventListener("click", () => void openChromeDetails());

    $("#trashList").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-act]");
      if (!button) return;
      if (button.dataset.act === "restore") void restoreTrash(button.dataset.id);
      if (button.dataset.act === "purge") void purgeTrashItem(button.dataset.id);
    });
    $("#trashEmptyBtn").addEventListener("click", () => void emptyTrash());

    $("#importConfirm").addEventListener("click", () => void confirmImport());

    document.addEventListener("click", (event) => {
      for (const details of $$("details.menu[open]")) {
        if (!details.contains(event.target)) details.removeAttribute("open");
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
