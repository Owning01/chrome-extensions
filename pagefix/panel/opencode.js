/**
 * OpenCode dentro de PageFix.
 *
 * Igual que la extensión de VS Code: no hay UI propia, se embebe la GUI web
 * que sirve `opencode serve`. Acá no se puede lanzar el proceso, así que se
 * detecta el servidor y, si no aparece, se explica cómo arrancarlo.
 */
(() => {
  "use strict";

  const KEY = "pagefix:opencode:url";
  const CANDIDATES = [
    "http://127.0.0.1:4098",
    "http://127.0.0.1:4096",
    "http://127.0.0.1:4097",
    "http://127.0.0.1:4099",
    "http://127.0.0.1:4100",
  ];

  const $ = (id) => document.getElementById(id);

  const frame = $("frame");
  const offline = $("offline");
  const loading = $("loading");
  const status = $("status");
  const statusText = $("statusText");
  const input = $("url");
  const form = $("form");

  let current = "";

  function setStatus(state, text) {
    status.dataset.state = state;
    statusText.textContent = text;
  }

  function normalize(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const withScheme = /^https?:\/\//i.test(raw) ? raw : "http://" + raw;
    try {
      const url = new URL(withScheme);
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return (url.origin + url.pathname).replace(/\/+$/, "");
    } catch {
      return "";
    }
  }

  async function probe(base) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    try {
      const response = await fetch(base + "/api/info", {
        signal: controller.signal,
        cache: "no-store",
        credentials: "omit",
      });
      if (!response.ok) return null;
      const info = await response.json();
      if (!info || typeof info !== "object") return null;
      return info;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function showFrame() {
    offline.hidden = true;
    frame.hidden = false;
  }

  function showOffline() {
    frame.hidden = true;
    offline.hidden = false;
    loading.hidden = true;
  }

  async function connect(base, options = {}) {
    const normalized = normalize(base);
    if (!normalized) {
      setStatus("error", "URL inválida");
      showOffline();
      return false;
    }

    setStatus("", "Conectando…");
    loading.hidden = false;
    offline.hidden = true;
    frame.hidden = true;

    const info = await probe(normalized);
    if (!info) {
      loading.hidden = true;
      setStatus("error", "Sin servidor");
      showOffline();
      return false;
    }

    current = normalized;
    input.value = normalized;
    setStatus("ok", "v" + String(info.version || ""));
    frame.src = normalized + "/";
    showFrame();

    if (options.remember !== false) {
      try {
        await chrome.storage.local.set({ [KEY]: normalized });
      } catch {
        /* sin storage: la URL vive lo que dure la pestaña */
      }
    }
    return true;
  }

  async function autoConnect() {
    let saved = "";
    try {
      const stored = await chrome.storage.local.get(KEY);
      saved = normalize(stored[KEY]);
    } catch {
      saved = "";
    }

    const queue = [...new Set([saved, ...CANDIDATES].filter(Boolean))];
    for (const base of queue) {
      if (await connect(base, { remember: base === queue[0] })) return;
    }
    setStatus("error", "Sin servidor");
    showOffline();
  }

  frame.addEventListener("load", () => {
    loading.hidden = true;
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void connect(input.value);
  });

  $("reload").addEventListener("click", () => {
    if (!current) {
      void autoConnect();
      return;
    }
    loading.hidden = false;
    frame.src = current + "/";
  });

  $("retry").addEventListener("click", () => {
    void (normalize(input.value) ? connect(input.value) : autoConnect());
  });

  void autoConnect();
})();
