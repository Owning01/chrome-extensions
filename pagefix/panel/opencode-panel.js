/**
 * OpenCode dentro del panel de PageFix.
 *
 * No dibuja una interfaz propia: embebe la GUI web oficial, igual que la
 * extensión de VS Code. La API pide Basic auth, así que la vista guarda el
 * token del servicio y lo pasa en la URL con `?auth_token=`.
 */
(() => {
  "use strict";

  const KEY = "pagefix:opencode";
  const PORTS = [4098, 4096, 4097, 4099, 4100];

  const $ = (id) => document.getElementById(id);

  const view = $("opencodeView");
  const frame = $("ocFrame");
  const form = $("ocForm");
  const urlInput = $("ocUrl");
  const tokenInput = $("ocToken");
  const errorEl = $("ocError");
  const empty = $("ocEmpty");
  const statusEl = $("ocStatus");
  const statusText = $("ocStatusText");
  const attachBtn = $("ocAttach");
  const trigger = $("opencodeBtn");

  if (!view || !frame || !trigger) return;

  let current = { url: "", token: "" };
  let connected = false;
  let busy = false;
  let statusTimer = 0;

  function setStatus(state, text) {
    statusEl.dataset.state = state;
    statusText.textContent = text;
  }

  function flash(text) {
    const previous = {
      state: statusEl.dataset.state || "",
      text: statusText.textContent,
    };
    clearTimeout(statusTimer);
    setStatus("ok", text);
    statusTimer = setTimeout(() => {
      setStatus(previous.state, previous.text);
    }, 2400);
  }

  function showError(message) {
    errorEl.textContent = message || "";
    errorEl.hidden = !message;
  }

  function encodeToken(token) {
    return btoa("opencode:" + token);
  }

  function normalize(raw) {
    const value = String(raw || "").trim();
    if (!value) return null;
    const withScheme = /^https?:\/\//i.test(value) ? value : "http://" + value;
    let url;
    try {
      url = new URL(withScheme);
    } catch {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;

    let token = "";
    const param = url.searchParams.get("auth_token");
    if (param) {
      try {
        const decoded = atob(param);
        const index = decoded.indexOf(":");
        if (index >= 0) token = decoded.slice(index + 1);
      } catch {
        /* token ilegible: se ignora */
      }
    }

    url.search = "";
    url.hash = "";
    return { base: (url.origin + url.pathname).replace(/\/+$/, ""), token };
  }

  async function probe(base, token) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    const headers = token ? { Authorization: "Basic " + encodeToken(token) } : {};
    try {
      const response = await fetch(base + "/api/info", {
        headers,
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) return { auth: true };
      if (!response.ok) return null;
      const info = await response.json();
      if (!info || typeof info !== "object") return null;
      return { info };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function frameUrl(base, token) {
    if (!token) return base + "/";
    return base + "/?auth_token=" + encodeURIComponent(encodeToken(token));
  }

  async function connect(base, token, options = {}) {
    if (busy) return false;
    busy = true;
    setStatus("", "Conectando…");
    showError("");

    const result = await probe(base, token);
    busy = false;

    if (!result) {
      connected = false;
      setStatus("error", "Sin servidor");
      showError("No responde " + base + ".");
      form.hidden = false;
      empty.hidden = false;
      return false;
    }

    if (result.auth) {
      connected = false;
      setStatus("error", "Pide token");
      showError("El servidor está en " + base + ", pero pide token.");
      form.hidden = false;
      empty.hidden = false;
      tokenInput.focus();
      return false;
    }

    current = { url: base, token };
    connected = true;
    urlInput.value = base;
    tokenInput.value = token;
    form.hidden = true;
    empty.hidden = true;
    setStatus("ok", "v" + String(result.info.version || ""));
    frame.src = frameUrl(base, token);

    if (options.remember !== false) {
      try {
        await chrome.storage.local.set({ [KEY]: current });
      } catch {
        /* sin storage: la conexión vive lo que dure el panel */
      }
    }
    return true;
  }

  async function detect() {
    const token = tokenInput.value.trim() || current.token;
    setStatus("", "Buscando…");
    showError("");

    for (const port of PORTS) {
      const base = "http://127.0.0.1:" + port;
      const result = await probe(base, token);
      if (result && result.info) {
        urlInput.value = base;
        await connect(base, token);
        return;
      }
      if (result && result.auth) {
        urlInput.value = base;
        setStatus("error", "Pide token");
        showError("Encontré el servidor en " + base + ". Pegá el token.");
        form.hidden = false;
        empty.hidden = false;
        tokenInput.focus();
        return;
      }
    }

    setStatus("error", "Sin servidor");
    showError("No encontré un servidor entre los puertos 4096 y 4100.");
    form.hidden = false;
    empty.hidden = false;
  }

  async function activePageLink() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab) return null;
      const url = tab.url || tab.pendingUrl || "";
      if (!/^https?:\/\//i.test(url)) return null;
      return { url, title: String(tab.title || "").trim() || url };
    } catch {
      return null;
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "-1000px";
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      area.remove();
      return ok;
    }
  }

  async function attachPage() {
    const page = await activePageLink();
    if (!page) {
      flash("Abrí una página web y reintentá");
      return;
    }
    const title =
      page.title.length > 120 ? page.title.slice(0, 117) + "…" : page.title;
    const ok = await copyText(`[${title}](${page.url})`);
    if (!ok) {
      flash("No se pudo copiar");
      return;
    }
    flash("Link copiado. Pegalo con Ctrl+V");
    try {
      frame.contentWindow?.focus();
    } catch {
      /* sin foco entre orígenes */
    }
  }

  async function open() {
    document.body.classList.add("oc-open");
    view.hidden = false;
    if (connected) return;

    let saved = null;
    try {
      const stored = await chrome.storage.local.get(KEY);
      saved = stored[KEY];
    } catch {
      saved = null;
    }

    if (saved && saved.url) {
      urlInput.value = saved.url;
      tokenInput.value = saved.token || "";
      if (await connect(saved.url, saved.token || "", { remember: false })) return;
    }

    await detect();
  }

  function close() {
    document.body.classList.remove("oc-open");
    view.hidden = true;
  }

  trigger.addEventListener("click", () => {
    void open();
  });

  $("ocBack").addEventListener("click", close);

  attachBtn.addEventListener("click", () => {
    void attachPage();
  });

  $("ocConfig").addEventListener("click", () => {
    form.hidden = !form.hidden;
    if (!form.hidden) urlInput.focus();
  });

  $("ocOpenConfig").addEventListener("click", () => {
    form.hidden = false;
    urlInput.focus();
  });

  $("ocDetect").addEventListener("click", () => {
    void detect();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const parsed = normalize(urlInput.value);
    if (!parsed) {
      showError("La URL no es válida.");
      return;
    }
    const token = tokenInput.value.trim() || parsed.token;
    tokenInput.value = token;
    void connect(parsed.base, token);
  });

  frame.addEventListener("load", () => {
    if (frame.src && frame.src !== "about:blank") empty.hidden = true;
  });
})();
