/* Background (service worker MV3): une DOM + red, badge, descargas y menú contextual. */
"use strict";

const tabMedia = new Map(); // tabId -> Map(url -> item)
const MEDIA_EXT_RE = /\.(mp4|webm|mov|m4v|m3u8|mpd|mp3|wav|ogg|m4a|aac|flac|jpg|jpeg|png|webp|gif|avif|bmp)(\?|#|$)/i;
const persistTimers = new Map();

// El service worker se duerme y pierde el Map: se respalda en storage.session
function persist(tabId) {
  try {
    clearTimeout(persistTimers.get(tabId));
    persistTimers.set(tabId, setTimeout(() => {
      const items = [...(tabMedia.get(tabId)?.values() || [])].slice(-300);
      chrome.storage.session.set({ ["tm_" + tabId]: items }).catch(() => {});
    }, 500));
  } catch { /* sin storage: se sigue solo con memoria */ }
}

function store(tabId, items, from = "dom") {
  if (tabId < 0 || !items?.length) return;
  if (!tabMedia.has(tabId)) tabMedia.set(tabId, new Map());
  const bucket = tabMedia.get(tabId);
  for (const it of items) {
    if (!it?.url || !(it.url.startsWith("http") || it.url.startsWith("blob:") || it.url.startsWith("data:"))) continue;
    if (it.url.startsWith("data:") && it.url.length > 400000) continue;
    if (!bucket.has(it.url)) bucket.set(it.url, { ...it, from });
    else Object.assign(bucket.get(it.url), it);
  }
  // Tope de 300 por pestaña
  while (bucket.size > 300) bucket.delete(bucket.keys().next().value);
  updateBadge(tabId);
  persist(tabId);
}

function guessType(url, contentType = "") {
  const ct = contentType.toLowerCase();
  if (ct.includes("mpegurl") || url.includes(".m3u8")) return "video-hls";
  if (ct.includes("dash") || url.includes(".mpd")) return "video-dash";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("audio/")) return "audio";
  if (/\.(mp4|webm|mov|m4v|avi|mkv)/i.test(url)) return "video";
  if (/\.(mp3|wav|ogg|oga|m4a|aac|flac)/i.test(url)) return "audio";
  if (/\.(jpg|jpeg|png|webp|gif|avif|bmp|svg)/i.test(url)) return "image";
  return null;
}

function updateBadge(tabId) {
  const n = tabMedia.get(tabId)?.size || 0;
  chrome.action.setBadgeText({ tabId, text: n > 0 ? String(Math.min(n, 99)) : "" }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#2563eb" }).catch(() => {});
}

// --- Red: captura lo que el DOM no muestra (CDN de IG, TikTok, X, etc.) ---
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    const header = (details.responseHeaders || []).find((h) => h.name.toLowerCase() === "content-type");
    const lenH = (details.responseHeaders || []).find((h) => h.name.toLowerCase() === "content-length");
    const type = guessType(details.url, header?.value || "");
    if (!type) return;
    // Ignora íconos/tracking chicos (<8 KB) salvo que sea audio/video
    const len = parseInt(lenH?.value || "0", 10);
    if ((type === "image") && len > 0 && len < 8000) return;
    if (details.tabId >= 0) {
      store(details.tabId, [{ url: details.url, type: type.startsWith("video") ? "video" : type, size: len || 0, source: "red" }], "red");
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

// Respaldo por extensión cuando no hay Content-Type útil
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (!MEDIA_EXT_RE.test(details.url) || details.tabId < 0) return;
    const bucket = tabMedia.get(details.tabId);
    if (bucket?.has(details.url)) return;
    const type = guessType(details.url, "");
    if (type) store(details.tabId, [{ url: details.url, type, source: "red" }], "red");
  },
  { urls: ["<all_urls>"] }
);

// --- Mensajes del content y del popup ---
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.kind === "UPDATE_MEDIA" && sender.tab?.id >= 0) {
    store(sender.tab.id, msg.items, "dom");
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.kind === "GET_TAB_MEDIA") {
    (async () => {
      const merged = new Map();
      try {
        const o = await chrome.storage.session.get("tm_" + msg.tabId);
        (o["tm_" + msg.tabId] || []).forEach((i) => { if (i?.url) merged.set(i.url, i); });
      } catch { /* sin respaldo: solo memoria */ }
      for (const i of tabMedia.get(msg.tabId)?.values() || []) {
        merged.set(i.url, { ...merged.get(i.url), ...i });
      }
      if (merged.size && !tabMedia.has(msg.tabId)) tabMedia.set(msg.tabId, merged);
      updateBadge(msg.tabId);
      sendResponse({ items: [...merged.values()] });
    })();
    return true;
  }
  if (msg?.kind === "DOWNLOAD_URL") {
    // Estilo callback: chrome.downloads.download no devuelve promesa fiable.
    // conflictAction evita que un nombre repetido cancele la descarga.
    try {
      chrome.downloads.download(
        { url: msg.url, filename: msg.filename, saveAs: false, conflictAction: "uniquify" },
        (id) => {
          if (chrome.runtime.lastError) {
            console.warn("Descarga fallida:", msg.url, "-", chrome.runtime.lastError.message);
            sendResponse({ ok: false, error: chrome.runtime.lastError.message });
          } else sendResponse({ ok: true, id });
        }
      );
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
    return true;
  }
  return false;
});

// --- Menú contextual (clic derecho) ---
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "dl-media", title: "Descargar con Descargador Multimedia", contexts: ["image", "video", "audio", "link"] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "dl-media") return;
  const url = info.srcUrl || info.linkUrl;
  if (!url) return;
  const name = (url.split("?")[0].split("/").pop() || "archivo").slice(0, 120);
  try {
    chrome.downloads.download({ url, filename: name, saveAs: false, conflictAction: "uniquify" }, () => {
      if (chrome.runtime.lastError) console.warn("No se pudo descargar:", chrome.runtime.lastError.message);
    });
  } catch (e) {
    console.warn("No se pudo descargar:", e);
  }
});

// --- Limpieza ---
chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
  chrome.storage.session.remove("tm_" + tabId).catch(() => {});
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") {
    tabMedia.delete(tabId);
    chrome.storage.session.remove("tm_" + tabId).catch(() => {});
    updateBadge(tabId);
  }
});
chrome.tabs.onActivated.addListener(({ tabId }) => updateBadge(tabId));
