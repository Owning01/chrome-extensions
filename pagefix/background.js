/**
 * PageFix — service worker.
 *
 * Es el único que escribe el estado. También registra los user scripts de las
 * reglas JS, mantiene el badge y atiende al content script y al panel.
 */
importScripts("lib/rules.js", "lib/store.js", "plugins/registry.js");

const PF = self.PF;
const PFStore = self.PFStore;

const store = PFStore.createStore({
  load: async () => {
    const data = await chrome.storage.local.get(PF.KEY);
    return data[PF.KEY];
  },
  save: async (state) => {
    await chrome.storage.local.set({ [PF.KEY]: state });
  },
  onChange: () => scheduleRefresh(),
});

const PLUGIN_KEY = "pagefix:plugins";
const tabSites = new Map();
const bridgeRate = new Map();
const jsErrors = new Map();
let jsAvailable = false;
let lastJsSignature = "";
let refreshTimer = null;
let syncQueue = Promise.resolve();

// --- arranque -------------------------------------------------------------------

void configurePanel();
void refreshAll();

chrome.runtime.onInstalled.addListener(() => {
  void configurePanel();
  void refreshAll();
});

chrome.runtime.onStartup.addListener(() => {
  void configurePanel();
  void refreshAll();
});

async function configurePanel() {
  try {
    if (chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch {
    /* Chrome viejo o panel no disponible */
  }
}

function scheduleRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshAll();
  }, 80);
}

async function refreshAll() {
  let state;
  try {
    state = await store.get();
  } catch {
    return;
  }
  await Promise.allSettled([refreshBadge(state), syncUserScripts(state)]);
}

// --- badge ----------------------------------------------------------------------

function setBadge(tabId, text, color) {
  const detail = { text };
  if (tabId) detail.tabId = tabId;
  chrome.action.setBadgeText(detail).catch(() => {});
  if (color) {
    const colorDetail = { color };
    if (tabId) colorDetail.tabId = tabId;
    chrome.action.setBadgeBackgroundColor(colorDetail).catch(() => {});
  }
}

async function refreshBadge(state) {
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  } catch {
    return;
  }
  if (!tab || !tab.id) return;

  const url = tab.url || tab.pendingUrl || "";
  const host = PF.hostFromUrl(url) || tabSites.get(tab.id) || "";
  if (!host) {
    setBadge(tab.id, "", "#64748b");
    return;
  }

  let pathname = "/";
  try {
    pathname = new URL(url).pathname || "/";
  } catch {
    /* sin URL legible */
  }

  const forHost = state.changes.filter((change) => PF.hostMatches(change, host));
  if (!forHost.length) {
    setBadge(tab.id, "", "#64748b");
    return;
  }
  if (PF.isPaused(state, host)) {
    setBadge(tab.id, "off", "#b91c1c");
    return;
  }
  const count = forHost.filter(
    (change) => change.enabled && PF.pathMatches(change.pathPrefix, pathname),
  ).length;
  setBadge(tab.id, count ? String(count) : "", count ? "#0f766e" : "#64748b");
}

// --- user scripts (reglas JS) ---------------------------------------------------

async function probeUserScripts() {
  try {
    if (!chrome.userScripts || typeof chrome.userScripts.getScripts !== "function") {
      return false;
    }
    await chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

function syncUserScripts(state) {
  const run = async () => {
    jsAvailable = await probeUserScripts();
    if (!jsAvailable) {
      lastJsSignature = "";
      return;
    }

    const wanted = PF.userScriptRegistrations(state);
    const signature = JSON.stringify(wanted);
    if (signature === lastJsSignature) return;
    lastJsSignature = signature;
    jsErrors.clear();

    let registered = [];
    try {
      registered = await chrome.userScripts.getScripts();
    } catch {
      jsAvailable = false;
      lastJsSignature = "";
      return;
    }
    const ours = registered
      .map((script) => script.id)
      .filter((id) => typeof id === "string" && id.startsWith("pf_"));

    if (ours.length) {
      try {
        await chrome.userScripts.unregister({ ids: ours });
      } catch {
        /* se reintenta en el próximo cambio */
      }
    }

    for (const script of wanted) {
      try {
        await chrome.userScripts.register([script]);
      } catch (error) {
        const changeId = script.id.replace(/^pf_/, "c_");
        jsErrors.set(
          changeId,
          String(error && error.message ? error.message : error),
        );
      }
    }
  };
  syncQueue = syncQueue.then(run, run);
  return syncQueue;
}

// --- mensajes -------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string" || !message.type.startsWith("pf:")) {
    return false;
  }
  handleMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
  return true;
});

async function handleMessage(message, sender) {
  const tab = sender?.tab || null;
  const tabId = tab?.id;
  const tabHost = PF.hostFromUrl(tab?.url || tab?.pendingUrl || "");

  if (message.type === "pf:hello") {
    if (tabId && message.host) {
      tabSites.set(tabId, PF.normalizeHost(message.host));
      void refreshAll();
    }
    return { ok: true, jsAvailable };
  }

  if (message.type === "pf:bridge") {
    return handleBridge(message, tab, tabHost);
  }

  if (message.type === "pf:load-plugin") {
    return loadPlugin(message, tab, tabHost);
  }

  if (message.type === "pf:status") {
    jsAvailable = await probeUserScripts();
    if (jsAvailable) scheduleRefresh();
    return {
      ok: true,
      jsAvailable,
      jsErrors: Object.fromEntries(jsErrors),
      version: chrome.runtime.getManifest().version,
    };
  }

  if (message.type === "pf:panel") {
    return handlePanel(message, tab);
  }

  return { ok: false, error: "message-unknown" };
}

async function handleBridge(message, tab, host) {
  if (!tab || !tab.id || !host) return { ok: false, error: "tab-invalid" };
  const op = String(message.op || "");
  if (!["ping", "list", "upsert", "setEnabled"].includes(op)) {
    return { ok: false, error: "op-invalid" };
  }

  const state = await store.get();
  if (op === "ping") {
    jsAvailable = await probeUserScripts();
    if (jsAvailable) scheduleRefresh();
    return {
      ok: true,
      result: {
        version: chrome.runtime.getManifest().version,
        host,
        jsAvailable,
        canWrite: state.settings.agentWrites,
        canWriteJs: state.settings.agentScriptWrites,
        canMain: state.settings.agentMainWorld,
      },
    };
  }

  if (op === "list") {
    const changes = PF.applicableChanges(state, host, "/").map(PF.publicChange);
    const all = state.changes
      .filter((change) => PF.hostMatches(change, host))
      .map(PF.publicChange);
    return { ok: true, result: { host, enabled: changes, all } };
  }

  if (!takeRate(tab.id)) return { ok: false, error: "rate-limit" };

  if (op === "setEnabled") {
    const id = String(message.id || "");
    const change = state.changes.find((item) => item.id === id);
    if (!change) return { ok: false, error: "change-not-found" };
    if (change.host !== host) return { ok: false, error: "host-mismatch" };
    const result = await store.setEnabled(id, Boolean(message.enabled));
    return result.ok
      ? { ok: true, result: { id, enabled: Boolean(message.enabled), host } }
      : { ok: false, error: result.error };
  }

  // upsert
  const input = message.change;
  if (!input || typeof input !== "object") return { ok: false, error: "change-invalid" };
  if (input.type === "js" && !state.settings.agentScriptWrites) {
    return { ok: false, error: "agent-script-writes-off" };
  }
  if (input.type !== "js" && !state.settings.agentWrites) {
    return { ok: false, error: "agent-writes-off" };
  }
  if (input.id) {
    const existing = state.changes.find((item) => item.id === input.id);
    if (existing && existing.host !== host) {
      return { ok: false, error: "host-mismatch" };
    }
  }
  if (input.type === "js" && !jsAvailable) {
    jsAvailable = await probeUserScripts();
    if (!jsAvailable) return { ok: false, error: "js-unavailable" };
  }

  const result = await store.upsert(input, {
    forBridge: true,
    allowMain: state.settings.agentMainWorld,
    forceHost: host,
    forceSource: "agent",
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    result: {
      id: result.change.id,
      created: result.created,
      host: result.change.host,
      type: result.change.type,
      appliesOn: PF.appliesOn(result.change.type),
      title: result.change.title,
      enabled: result.change.enabled,
      paused: PF.isPaused(state, result.change.host),
    },
  };
}

async function handlePanel(message, tab) {
  const action = String(message.action || "");
  switch (action) {
    case "upsert": {
      const result = await store.upsert(message.change, {
        allowMain: true,
        forceSource: message.change?.source || "manual",
      });
      return result.ok
        ? { ok: true, id: result.change.id, created: result.created }
        : { ok: false, error: result.error };
    }
    case "set-enabled": {
      const result = await store.setEnabled(message.id, Boolean(message.enabled));
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "delete": {
      const result = await store.remove(message.id);
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "restore": {
      const result = await store.restore(message.id);
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "purge": {
      const result = await store.purge(message.id);
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "purge-trash": {
      const result = await store.purgeTrash();
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "reset-host": {
      const result = await store.resetHost(message.host);
      return result.ok
        ? { ok: true, removed: result.removed }
        : { ok: false, error: result.error };
    }
    case "pause-host": {
      const result = await store.setHostPaused(message.host, Boolean(message.paused));
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "save-settings": {
      const result = await store.saveSettings(message.settings);
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "plugins": {
      return { ok: true, states: await readPluginStates() };
    }
    case "set-plugin": {
      const id = String(message.id || "").trim();
      if (!id) return { ok: false, error: "plugin-invalid" };
      const states = await readPluginStates();
      states[id] = Boolean(message.enabled);
      await chrome.storage.local.set({ [PLUGIN_KEY]: states });
      return { ok: true, id, enabled: states[id] };
    }
    case "reorder": {
      const result = await store.reorder(message.id, message.beforeId || null);
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    case "import": {
      const result = await store.importJson(message.text, message.mode);
      return result.ok
        ? { ok: true, counts: result.counts }
        : { ok: false, error: result.error };
    }
    case "test-js": {
      return testJs(message, tab);
    }
    case "reload": {
      const tabId = Number(message.tabId || tab?.id || 0);
      if (!tabId) return { ok: false, error: "tab-invalid" };
      try {
        await chrome.tabs.reload(tabId);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String(error?.message || error) };
      }
    }
    case "open-details": {
      try {
        await chrome.tabs.create({
          url: "chrome://extensions/?id=" + chrome.runtime.id,
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String(error?.message || error) };
      }
    }
    default:
      return { ok: false, error: "action-invalid" };
  }
}

async function loadPlugin(message, tab, host) {
  if (!tab || !tab.id) return { ok: false, error: "tab-invalid" };
  const catalog = self.PFPlugins;
  if (!catalog) return { ok: false, error: "plugins-unavailable" };

  const id = String(message.id || "").trim();
  const plugin = catalog.get(id);
  if (!plugin) return { ok: false, error: "plugin-invalid" };

  let pathname = "/";
  try {
    pathname = new URL(tab.url || tab.pendingUrl || "").pathname || "/";
  } catch {
    pathname = "/";
  }
  const allowed = catalog
    .forHost(host)
    .some((item) => item.id === id && catalog.pathMatches(item.pathPrefix, pathname));
  if (!allowed) return { ok: false, error: "plugin-host-mismatch" };

  const base = `plugins/${id}/`;
  try {
    await chrome.scripting.insertCSS({
      target: { tabId: tab.id },
      files: [base + plugin.style],
      origin: "USER",
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: [base + plugin.script],
      world: "ISOLATED",
      injectImmediately: true,
    });
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

async function readPluginStates() {
  try {
    const stored = await chrome.storage.local.get(PLUGIN_KEY);
    const value = stored[PLUGIN_KEY];
    return value && typeof value === "object" ? { ...value } : {};
  } catch {
    return {};
  }
}

async function testJs(message, tab) {
  const tabId = Number(message.tabId || tab?.id || 0);
  if (!tabId) return { ok: false, error: "tab-invalid" };
  const available = await probeUserScripts();
  jsAvailable = available;
  if (!available) return { ok: false, error: "js-unavailable" };
  if (!chrome.userScripts.execute) return { ok: false, error: "execute-unavailable" };
  const code = String(message.code || "");
  if (!code.trim() || code.length > PF.MAX_JS) return { ok: false, error: "js-invalid" };
  try {
    const results = await chrome.userScripts.execute({
      target: { tabId },
      js: [{ code }],
      world: message.world === "MAIN" ? "MAIN" : "USER_SCRIPT",
      injectImmediately: true,
    });
    const first = Array.isArray(results) ? results[0] : null;
    if (first && first.error) {
      return { ok: false, error: String(first.error.message || first.error) };
    }
    return {
      ok: true,
      result: first && "result" in first ? first.result : null,
    };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

// --- límites y limpieza ---------------------------------------------------------

function takeRate(tabId) {
  const now = Date.now();
  let entry = bridgeRate.get(tabId);
  if (!entry || now >= entry.reset) {
    entry = { count: 0, reset: now + 60000 };
    bridgeRate.set(tabId, entry);
  }
  if (entry.count >= 10) return false;
  entry.count += 1;
  return true;
}

chrome.tabs.onActivated.addListener(() => {
  void refreshAll();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) tabSites.delete(tabId);
  if (changeInfo.url || changeInfo.status === "complete") {
    void refreshAll();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabSites.delete(tabId);
  bridgeRate.delete(tabId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[PF.KEY]) return;
  store.invalidate();
  scheduleRefresh();
});
