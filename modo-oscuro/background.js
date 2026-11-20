/**
 * Modo Oscuro, service worker.
 *
 * Guarda ajustes, pinta el badge por pestaña, atiende atajos y menú
 * contextual. No hace red ni guarda historial de navegación.
 */
importScripts("lib/settings.js");

const MO = globalThis.MO;
const tabStates = new Map();
const BADGE_ON = "#965c0a";

async function readSettings() {
  const data = await chrome.storage.local.get(MO.KEY);
  return MO.normalizeSettings(data[MO.KEY]);
}

async function writeSettings(settings) {
  await chrome.storage.local.set({ [MO.KEY]: MO.normalizeSettings(settings) });
}

function safeCall(promise) {
  if (promise && typeof promise.catch === "function") promise.catch(() => {});
  return promise;
}

function paintBadge(tabId) {
  if (!Number.isInteger(tabId)) return;
  const state = tabStates.get(tabId);
  const active = !!(state && state.active);
  safeCall(chrome.action.setBadgeText({ tabId, text: active ? "ON" : "" }));
  if (active) safeCall(chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_ON }));
  safeCall(
    chrome.action.setTitle({
      tabId,
      title: active ? "Modo Oscuro: activo" : "Modo Oscuro: apagado",
    }),
  );
}

async function askTab(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    const state = await chrome.tabs.sendMessage(tabId, { type: "mo:hello" });
    if (state) {
      tabStates.set(tabId, state);
      paintBadge(tabId);
    }
    return state;
  } catch {
    return null;
  }
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs[0] || null;
}

function hostOf(tab) {
  if (!tab || !tab.url) return "";
  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return MO.normalizeHost(url.hostname);
  } catch {
    return "";
  }
}

async function toggleSite() {
  const tab = await activeTab();
  const host = hostOf(tab);
  if (!host) return;
  const settings = await readSettings();
  const rule = settings.sites[host] ? Object.assign({}, settings.sites[host]) : {};
  const engine = rule.engine || settings.engine;

  if (!settings.enabled) {
    settings.enabled = true;
    if (rule.engine === "apagado") delete rule.engine;
    if (settings.engine === "apagado") settings.engine = "auto";
  } else if (engine !== "apagado") {
    rule.engine = "apagado";
  } else {
    if (rule.engine === "apagado") delete rule.engine;
    if (settings.engine === "apagado") settings.engine = "auto";
  }

  if (Object.keys(rule).length) settings.sites[host] = rule;
  else delete settings.sites[host];

  await writeSettings(settings);
  await askTab(tab.id);
}

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "mo-site",
      title: "Alternar Modo Oscuro en este sitio",
      contexts: ["page"],
    });
    chrome.contextMenus.create({
      id: "mo-pause",
      title: "Pausar en esta pestaña",
      contexts: ["page"],
    });
    chrome.contextMenus.create({
      id: "mo-options",
      title: "Ajustes de Modo Oscuro",
      contexts: ["page"],
    });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  const data = await chrome.storage.local.get(MO.KEY);
  if (!data[MO.KEY]) {
    await chrome.storage.local.set({ [MO.KEY]: MO.normalizeSettings(null) });
  }
  createMenus();
});

chrome.runtime.onStartup.addListener(() => {
  createMenus();
  activeTab().then((tab) => tab && askTab(tab.id));
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== "mo:state") return undefined;
  if (!sender.tab || sender.frameId) return undefined;
  tabStates.set(sender.tab.id, message.state);
  paintBadge(sender.tab.id);
  return undefined;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-global") {
    const settings = await readSettings();
    settings.enabled = !settings.enabled;
    await writeSettings(settings);
  } else if (command === "toggle-site") {
    await toggleSite();
  } else if (command === "open-options") {
    chrome.runtime.openOptionsPage();
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "mo-site") {
    await toggleSite();
  } else if (info.menuItemId === "mo-pause" && tab && tab.id) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "mo:pause" });
    } catch {
      /* la pestaña no tiene content script */
    }
  } else if (info.menuItemId === "mo-options") {
    chrome.runtime.openOptionsPage();
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  askTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    tabStates.delete(tabId);
    paintBadge(tabId);
  } else if (changeInfo.status === "complete") {
    askTab(tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !changes[MO.KEY]) return;
  const tab = await activeTab();
  if (tab) askTab(tab.id);
});
