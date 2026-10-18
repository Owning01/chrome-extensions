// Service Worker MV3: cierra automáticamente pestañas hijas de sitios bloqueados.

const DEFAULT_BLOCKED = ["pelispedia.mov"];

function normalizeEntry(entry) {
  return (entry || "")
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
}

function getHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isBlockedUrl(url, list) {
  const host = getHostname(url);
  if (!host) return false;
  return list.some((entry) => {
    const e = normalizeEntry(entry);
    if (!e) return false;
    return host === e || host.endsWith("." + e);
  });
}

async function getBlockedList() {
  const data = await chrome.storage.sync.get({ blocked: DEFAULT_BLOCKED });
  const list = Array.isArray(data.blocked) ? data.blocked : DEFAULT_BLOCKED;
  return list.map(normalizeEntry).filter(Boolean);
}

async function incrementCounter() {
  const { count = 0 } = await chrome.storage.local.get("count");
  await chrome.storage.local.set({ count: count + 1 });
}

// 1) Al crearse una pestaña con opener: si el opener es un sitio bloqueado, cerrarla
//    y devolver el foco al opener (evita el "me llevan a la página esa").
chrome.tabs.onCreated.addListener(async (newTab) => {
  try {
    if (!newTab.openerTabId) return;
    if (!newTab.id) return;

    const opener = await chrome.tabs.get(newTab.openerTabId).catch(() => null);
    if (!opener || !opener.url) return;

    const blocked = await getBlockedList();
    if (!isBlockedUrl(opener.url, blocked)) return;

    // Devolver foco al opener antes de cerrar (evita el salto visual)
    await chrome.tabs.update(opener.id, { active: true }).catch(() => {});
    await chrome.tabs.remove(newTab.id).catch(() => {});
    await incrementCounter();
  } catch {
    // no-op
  }
});
