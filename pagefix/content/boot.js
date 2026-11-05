/**
 * PageFix — content script.
 *
 * Corre en document_start, en el frame superior. Aplica CSS y operaciones DOM
 * del sitio actual, escucha cambios de storage y atiende al panel y al agente.
 */
(function () {
  "use strict";

  const PF = globalThis.PF;
  if (!PF || globalThis.__pagefixBooted) return;
  if (location.protocol !== "http:" && location.protocol !== "https:") return;
  const host = PF.normalizeHost(location.hostname);
  if (!host) return;
  globalThis.__pagefixBooted = true;

  let state = PF.emptyState();
  let ready = document.readyState !== "loading";
  let styleEl = null;
  let previewEl = null;
  let previewTimer = 0;
  let toastHost = null;
  let toastTimer = 0;
  let observer = null;
  let observerKey = "";
  let domTimer = 0;
  let lastHref = location.href;
  const applied = new Map();
  const reloadNotified = new Set();
  const runTimes = [];
  const bridgeHits = [];

  // --- estado --------------------------------------------------------------------

  function applicable() {
    return PF.applicableChanges(state, host, location.pathname);
  }

  async function boot() {
    try {
      const data = await chrome.storage.local.get(PF.KEY);
      state = PF.normalizeState(data[PF.KEY]);
    } catch {
      state = PF.emptyState();
    }
    sync();
    try {
      await chrome.runtime.sendMessage({ type: "pf:hello", host });
    } catch {
      /* el service worker puede estar arrancando */
    }
    chrome.storage.onChanged.addListener(onStorageChanged);
    chrome.runtime.onMessage.addListener(onExtensionMessage);
    window.addEventListener("message", onPageMessage);
    window.addEventListener("popstate", checkUrl);
    window.addEventListener("hashchange", checkUrl);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) checkUrl();
    });
    setInterval(checkUrl, 500);
  }

  function onStorageChanged(changes, area) {
    if (area !== "local" || !changes[PF.KEY]) return;
    state = PF.normalizeState(changes[PF.KEY].newValue);
    sync();
  }

  function checkUrl() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    sync();
  }

  // --- CSS -----------------------------------------------------------------------

  function ensureStyle(changes) {
    const list = changes || applicable();
    const css = PF.changesToCss(list);
    if (!css) {
      if (styleEl) {
        styleEl.remove();
        styleEl = null;
      }
      return;
    }
    if (!document.documentElement) {
      setTimeout(() => ensureStyle(list), 20);
      return;
    }
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.createElement("style");
      styleEl.setAttribute("data-pagefix", host);
      (document.head || document.documentElement).appendChild(styleEl);
    }
    if (styleEl.textContent !== css) styleEl.textContent = css;
  }

  function setPreview(css) {
    const text = String(css || "");
    if (!text) {
      clearPreview();
      return;
    }
    if (!document.documentElement) return;
    if (!previewEl || !previewEl.isConnected) {
      previewEl = document.createElement("style");
      previewEl.setAttribute("data-pagefix-preview", host);
      (document.head || document.documentElement).appendChild(previewEl);
    }
    if (previewEl.textContent !== text) previewEl.textContent = text;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(clearPreview, 60000);
  }

  function clearPreview() {
    clearTimeout(previewTimer);
    previewTimer = 0;
    if (previewEl) previewEl.remove();
    previewEl = null;
  }

  // --- DOM -----------------------------------------------------------------------

  function qsAll(selector) {
    try {
      return Array.from(document.querySelectorAll(selector));
    } catch {
      return [];
    }
  }

  function insertRelative(base, node, position) {
    if (position === "before") base.before(node);
    else if (position === "after") base.after(node);
    else if (position === "prepend") base.prepend(node);
    else base.append(node);
  }

  function applyOp(entry, op, reapply) {
    if (op.op === "move" && reapply) return;
    if (op.op === "insertText" && reapply) return;
    const nodes = qsAll(op.selector);
    if (!nodes.length) return;

    if (op.op === "hide") {
      for (const node of nodes) {
        const prev = node.getAttribute("data-pf-hidden");
        if (prev === entry.id) continue;
        node.setAttribute("data-pf-hidden", entry.id);
        entry.entries.push({
          undo: () => {
            if (prev === null) node.removeAttribute("data-pf-hidden");
            else node.setAttribute("data-pf-hidden", prev);
          },
        });
      }
      return;
    }

    if (op.op === "remove") {
      for (const node of nodes) {
        if (!node.parentNode) continue;
        node.remove();
        entry.needsReload = true;
      }
      return;
    }

    if (op.op === "setText") {
      for (const node of nodes) {
        if (node.textContent === op.value) continue;
        const fragment = document.createDocumentFragment();
        while (node.firstChild) fragment.appendChild(node.firstChild);
        node.textContent = op.value;
        entry.entries.push({
          undo: () => {
            if (!node.isConnected) return;
            node.textContent = "";
            node.appendChild(fragment);
          },
        });
      }
      return;
    }

    if (op.op === "setAttr") {
      for (const node of nodes) {
        if (node.getAttribute(op.name) === op.value) continue;
        const had = node.hasAttribute(op.name);
        const prev = node.getAttribute(op.name);
        node.setAttribute(op.name, op.value);
        entry.entries.push({
          undo: () => {
            if (had) node.setAttribute(op.name, prev);
            else node.removeAttribute(op.name);
          },
        });
      }
      return;
    }

    if (op.op === "removeAttr") {
      for (const node of nodes) {
        if (!node.hasAttribute(op.name)) continue;
        const prev = node.getAttribute(op.name);
        node.removeAttribute(op.name);
        entry.entries.push({
          undo: () => node.setAttribute(op.name, prev),
        });
      }
      return;
    }

    if (op.op === "addClass" || op.op === "removeClass") {
      const tokens = op.value.split(/\s+/).filter(Boolean);
      for (const node of nodes) {
        const changed = [];
        for (const token of tokens) {
          if (op.op === "addClass" && !node.classList.contains(token)) {
            node.classList.add(token);
            changed.push(token);
          }
          if (op.op === "removeClass" && node.classList.contains(token)) {
            node.classList.remove(token);
            changed.push(token);
          }
        }
        if (changed.length) {
          entry.entries.push({
            undo: () => {
              for (const token of changed) {
                if (op.op === "addClass") node.classList.remove(token);
                else node.classList.add(token);
              }
            },
          });
        }
      }
      return;
    }

    if (op.op === "insertText") {
      for (const node of nodes) {
        const text = document.createTextNode(op.value);
        insertRelative(node, text, op.position);
        entry.entries.push({ undo: () => text.remove() });
        entry.inserts.push({ text, ref: node, position: op.position, op });
      }
      return;
    }

    if (op.op === "move") {
      const node = nodes[0];
      const target = document.querySelector(op.target);
      if (!node || !target || node === target || node.contains(target)) return;
      const parent = node.parentNode;
      const next = node.nextSibling;
      insertRelative(target, node, op.position);
      entry.entries.push({
        undo: () => {
          if (!parent || !parent.isConnected) return;
          if (next && next.parentNode === parent) parent.insertBefore(node, next);
          else parent.appendChild(node);
        },
      });
      entry.needsReload = true;
    }
  }

  function applyDomChange(change) {
    const entry = {
      id: change.id,
      change,
      fingerprint: PF.fingerprint(change),
      entries: [],
      inserts: [],
      needsReload: false,
    };
    for (const op of change.ops || []) {
      try {
        applyOp(entry, op, false);
      } catch {
        /* un selector roto no frena las demás ops */
      }
    }
    applied.set(change.id, entry);
  }

  function reapplyEntry(entry) {
    for (const op of entry.change.ops || []) {
      if (op.op === "insertText") {
        for (const insert of entry.inserts) {
          if (insert.op !== op) continue;
          if (insert.text.parentNode || !insert.ref.isConnected) continue;
          insertRelative(insert.ref, insert.text, insert.position);
        }
        continue;
      }
      try {
        applyOp(entry, op, true);
      } catch {
        /* idem */
      }
    }
  }

  function revertEntry(entry) {
    for (let index = entry.entries.length - 1; index >= 0; index -= 1) {
      try {
        entry.entries[index].undo();
      } catch {
        /* un nodo que ya no está no frena el resto */
      }
    }
    if (entry.needsReload) notifyReload(entry.id);
  }

  function notifyReload(id) {
    if (reloadNotified.has(id)) return;
    reloadNotified.add(id);
    showToast("Ese cambio quitó o movió nodos. Recargá para ver la página original.");
  }

  function sync() {
    const next = applicable();
    ensureStyle(next);
    if (!ready) return;
    if (!document.documentElement) return;

    const nextDom = next.filter((change) => change.type === "dom");
    const map = new Map(nextDom.map((change) => [change.id, change]));
    for (const [id, entry] of [...applied]) {
      const change = map.get(id);
      if (!change || PF.fingerprint(change) !== entry.fingerprint) {
        revertEntry(entry);
        applied.delete(id);
      }
    }
    for (const change of nextDom) {
      const entry = applied.get(change.id);
      if (!entry) applyDomChange(change);
      else reapplyEntry(entry);
    }
    updateObserver(nextDom);
  }

  function updateObserver(domChanges) {
    const wants = domChanges && domChanges.length;
    if (!wants) {
      if (observer) observer.disconnect();
      observer = null;
      observerKey = "";
      return;
    }
    const names = new Set(["data-pf-hidden", "class"]);
    for (const change of domChanges) {
      for (const op of change.ops || []) {
        if (op.op === "setAttr" || op.op === "removeAttr") names.add(op.name);
      }
    }
    const key = [...names].sort().join("|");
    if (observer && key === observerKey) return;
    if (observer) observer.disconnect();
    observer = new MutationObserver(scheduleReapply);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [...names],
    });
    observerKey = key;
  }

  function scheduleReapply() {
    if (domTimer) return;
    domTimer = setTimeout(() => {
      domTimer = 0;
      const now = Date.now();
      while (runTimes.length && now - runTimes[0] > 1000) runTimes.shift();
      if (runTimes.length >= 20) return;
      runTimes.push(now);
      ensureStyle();
      for (const entry of applied.values()) reapplyEntry(entry);
    }, 100);
  }

  // --- toast ---------------------------------------------------------------------

  function showToast(text) {
    if (!document.documentElement) return;
    if (!toastHost || !toastHost.isConnected) {
      toastHost = document.createElement("div");
      toastHost.setAttribute("data-pagefix-toast", "");
      toastHost.style.setProperty("all", "initial");
      toastHost.style.setProperty("position", "fixed");
      toastHost.style.setProperty("right", "18px");
      toastHost.style.setProperty("bottom", "18px");
      toastHost.style.setProperty("z-index", "2147483647");
      toastHost.style.setProperty("pointer-events", "none");
      const shadow = toastHost.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = [
        ":host { all: initial; }",
        ".card {",
        "  max-width: 340px; padding: 11px 14px;",
        "  background: #0f172a; color: #f8fafc;",
        "  border: 1px solid #334155; border-radius: 10px;",
        "  box-shadow: 0 10px 30px rgba(0,0,0,.35);",
        "  font: 13px/1.4 system-ui, -apple-system, Segoe UI, sans-serif;",
        "}",
      ].join("\n");
      const card = document.createElement("div");
      card.className = "card";
      card.setAttribute("role", "status");
      card.setAttribute("aria-live", "polite");
      shadow.append(style, card);
      document.documentElement.appendChild(toastHost);
    }
    const card = toastHost.shadowRoot?.querySelector(".card");
    if (card) card.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastHost) toastHost.remove();
      toastHost = null;
    }, 4800);
  }

  // --- puente del agente ---------------------------------------------------------

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("timeout")), ms);
      }),
    ]);
  }

  function reply(requestId, payload) {
    window.postMessage({ __pagefix: 1, requestId, ...payload }, "*");
  }

  function allowBridge() {
    const now = Date.now();
    while (bridgeHits.length && now - bridgeHits[0] > 60000) bridgeHits.shift();
    if (bridgeHits.length >= 20) return false;
    bridgeHits.push(now);
    return true;
  }

  async function onPageMessage(event) {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__pagefix !== 1 || typeof data.requestId !== "string") return;
    const op = data.op;
    if (!["ping", "list", "upsert", "setEnabled"].includes(op)) return;
    if (!allowBridge()) {
      reply(data.requestId, { ok: false, error: "rate-limit" });
      return;
    }

    const message = {
      type: "pf:bridge",
      op,
      id: data.id,
      enabled: data.enabled,
      change: data.change,
    };
    let result;
    try {
      result = await withTimeout(chrome.runtime.sendMessage(message), 2500);
    } catch (error) {
      result = { ok: false, error: String(error?.message || "bridge-failed") };
    }
    if (!result || typeof result !== "object") {
      result = { ok: false, error: "no-response" };
    }
    reply(data.requestId, result);

    if (op === "upsert" && result.ok && result.result) {
      const title = data.change?.title || result.result.title || "cambio";
      let text = `PageFix guardó: ${title}.`;
      if (result.result.appliesOn === "next-load") text += " Se aplica al recargar.";
      if (result.result.paused) text += " El sitio está en pausa.";
      else if (result.result.enabled === false) text += " Quedó desactivado.";
      showToast(text);
    }
  }

  // --- mensajes del panel --------------------------------------------------------

  function probeSelectors(selectors) {
    const list = Array.isArray(selectors) ? selectors.slice(0, 50) : [];
    return list.map((selector) => {
      try {
        return {
          selector: String(selector),
          count: document.querySelectorAll(String(selector)).length,
        };
      } catch (error) {
        return {
          selector: String(selector),
          count: -1,
          error: String(error?.message || error),
        };
      }
    });
  }

  function onExtensionMessage(message, _sender, sendResponse) {
    if (!message || typeof message.type !== "string") return false;
    if (message.type === "pf:where") {
      sendResponse({
        ok: true,
        host,
        path: location.pathname,
        url: location.href,
      });
      return false;
    }
    if (message.type === "pf:preview") {
      setPreview(message.css);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "pf:preview-clear") {
      clearPreview();
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "pf:probe-selectors") {
      sendResponse({ ok: true, results: probeSelectors(message.selectors) });
      return false;
    }
    return false;
  }

  // --- arranque ------------------------------------------------------------------

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        ready = true;
        sync();
      },
      { once: true },
    );
  } else {
    ready = true;
  }

  void boot();
})();
