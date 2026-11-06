/* Background (service worker MV3): une DOM + red, badge, descargas y menú contextual. */
"use strict";

importScripts("yt.js", "fb.js", "platforms.js", "resolvers.js");

const tabMedia = new Map(); // tabId -> Map(url -> item)
const MEDIA_EXT_RE = /\.(mp4|webm|mov|m4v|m3u8|mpd|mp3|wav|ogg|m4a|aac|flac|jpg|jpeg|png|webp|gif|avif|bmp)(\?|#|$)/i;
const persistTimers = new Map();
const ytCache = new Map(); // videoId -> { data, at }
const activeJobs = new Set(); // conversiones MP3 en curso
const descargasPendientes = new Map(); // downloadId -> { tabId, filename }

// Avisa a la página cuando el archivo terminó de bajar de verdad.
chrome.downloads.onChanged.addListener((delta) => {
  if (!delta?.state) return;
  const info = descargasPendientes.get(delta.id);
  if (!info) return;
  const estado = delta.state.current;
  if (estado !== "complete" && estado !== "interrupted") return;
  descargasPendientes.delete(delta.id);
  try {
    chrome.tabs.sendMessage(info.tabId, {
      kind: "DM_DOWNLOAD_DONE",
      ok: estado === "complete",
      filename: info.filename,
      error: delta.error?.current || "",
    }).catch(() => {});
  } catch { /* pestaña cerrada */ }
});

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

// --- YouTube: formatos y títulos ---
function safeName(txt, max = 80) {
  return String(txt || "archivo")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max) || "archivo";
}

// --- Servidor local (yt-dlp): baja videos largos que el navegador no puede ---
const LOCAL_BASE = "http://127.0.0.1:8790";

async function localFetch(path, opt = {}, ms = 5000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(LOCAL_BASE + path, { ...opt, signal: ctrl.signal, cache: "no-store" });
    const txt = await r.text();
    let data = null;
    try { data = JSON.parse(txt); } catch { data = { error: txt.slice(0, 200) }; }
    return { ok: r.ok, status: r.status, data };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  } finally {
    clearTimeout(t);
  }
}

async function localHealth() {
  const r = await localFetch("/health", {}, 1500);
  if (!r.ok || !r.data?.ok) return { ok: false, error: r.error || r.data?.error || "servidor local apagado" };
  return { ok: true, version: r.data.version, ytdlp: r.data.ytdlp, ffmpeg: r.data.ffmpeg };
}

async function localStart(msg) {
  const r = await localFetch("/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: msg.url, format: msg.format, quality: msg.quality }),
  }, 10000);
  if (!r.ok || !r.data?.ok) return { ok: false, error: r.data?.error || r.error || "no se pudo iniciar" };
  return { ok: true, jobId: r.data.id };
}

async function localPoll(jobId) {
  const r = await localFetch("/jobs/" + encodeURIComponent(jobId), {}, 4000);
  if (!r.ok || !r.data) return { ok: false, error: r.data?.error || r.error || "sin respuesta" };
  return { ok: true, ...r.data };
}

async function localSave(msg, sender) {
  const j = await localPoll(msg.jobId);
  if (!j.ok || j.state !== "done") return { ok: false, error: j.error || "el archivo no está listo" };
  const filename = safeName(msg.filename || j.filename || "video.mp4", 120);
  return await new Promise((resolve) => {
    chrome.downloads.download({
      url: LOCAL_BASE + "/jobs/" + encodeURIComponent(msg.jobId) + "/file",
      filename,
      saveAs: false,
      conflictAction: "uniquify",
    }, (id) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      const tabId = sender?.tab?.id;
      if (Number.isInteger(tabId)) descargasPendientes.set(id, { tabId, filename });
      resolve({ ok: true, id, filename });
    });
  });
}

async function ytInfo(url) {
  const id = ytId(url);
  if (!id) return { ok: false, error: "No es una URL de YouTube" };
  let entry = ytCache.get(id);
  if (!entry || Date.now() - entry.at > 5 * 60 * 1000) {
    const res = await ytPlayer(id);
    if (res.error) return { ok: false, error: "YouTube: " + res.error };
    entry = { data: res.data, at: Date.now() };
    ytCache.set(id, entry);
  }
  const data = entry.data;
  const { mp4, mp3src, recortado } = await ytOptions(data);
  const title = data?.videoDetails?.title || "video de YouTube";
  const dur = Number(data?.videoDetails?.lengthSeconds || 0);
  return {
    ok: true,
    id,
    title,
    duracion: dur,
    thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    mp4: mp4[0] || null,
    mp3: mp3src || null,
    recortado: !!recortado,
    error: mp4.length || mp3src
      ? null
      : recortado
        ? "YouTube solo entrega un fragmento de este video (límite sin token). No se puede bajar entero."
        : "YouTube no dio formatos que se puedan bajar enteros",
  };
}

// --- Facebook: MP4 con audio (progressive) y DASH (video/audio sueltos) ---
// Los segmentos de la red llevan bytestart/byteend: sin eso llega el archivo
// completo. El efg dice a qué video pertenece cada archivo; en un feed hay
// varios videos cargados y no se pueden mezclar.
async function fbResolve(items, pageId, videoDur) {
  return DMFb.elegir(items, pageId, videoDur);
}

// --- Página actual: elige el mejor video y el audio para MP3 ---
async function mediosDeTab(tabId, extra) {
  const merged = new Map();
  if (tabId >= 0) {
    try {
      const o = await chrome.storage.session.get("tm_" + tabId);
      (o["tm_" + tabId] || []).forEach((i) => { if (i?.url) merged.set(i.url, i); });
    } catch { /* sin respaldo: solo memoria */ }
    for (const i of tabMedia.get(tabId)?.values() || []) {
      if (!i?.url) continue;
      const prev = merged.get(i.url) || {};
      merged.set(i.url, { ...prev, ...i, size: i.size || prev.size, w: i.w || prev.w, h: i.h || prev.h });
    }
  }
  for (const i of extra || []) {
    if (!i?.url) continue;
    const prev = merged.get(i.url) || {};
    merged.set(i.url, { ...prev, ...i, size: i.size || prev.size, w: i.w || prev.w, h: i.h || prev.h, poster: i.poster || prev.poster });
  }
  return [...merged.values()];
}

async function pageMedia(msg, sender) {
  const url = msg.url || sender?.tab?.url || "";
  const tabId = Number.isInteger(msg.tabId) ? msg.tabId : (sender?.tab?.id ?? -1);
  const platform = DMPlatforms.detectPlatform(url);
  const title = msg.title || "";

  if (platform === "youtube") {
    const info = await ytInfo(url);
    if (!info.ok) {
      return {
        ok: false, platform, platformName: "YouTube", title, video: null, mp3: null,
        error: info.error || "YouTube no respondió", note: "", sources: [], count: 0,
      };
    }
    return {
      ok: !!(info.mp4 || info.mp3),
      platform,
      platformName: "YouTube",
      title: info.title,
      duration: info.duracion,
      poster: info.thumb,
      video: info.mp4
        ? {
            url: info.mp4.url,
            quality: info.mp4.quality + (info.mp4.note ? " (" + info.mp4.note + ")" : ""),
            kind: "mp4",
          }
        : null,
      mp3: info.mp3 ? { url: info.mp3.url, fromVideo: !!info.mp3.fromVideo } : null,
      note: info.error || "",
      sources: [],
      count: 0,
    };
  }

  if (platform === "facebook") {
    const pageId = DMFb.videoId(url, "");
    // El HTML trae el MPD y los progressive; la red trae los segmentos que
    // el reproductor ya pidió. Se juntan y se descartan los de otro video.
    const red = await mediosDeTab(tabId, msg.items || []);
    const res = await fbResolve([...(msg.facebook || []), ...red], pageId, msg.video?.dur);

    const prog = res.progressive[0] || null; // MP4 con audio
    const dashVideo = res.video[0] || null; // más calidad, sin audio
    const audio = res.audio[0] || null;
    const video = prog || dashVideo;
    const altVideo = prog && dashVideo && (dashVideo.height || 0) > (prog.height || 0) ? dashVideo : null;
    const mp3 = audio || (prog ? { url: prog.url, fromVideo: true } : null);
    const sinAudio = !!video && !prog;

    return {
      ok: !!(video || audio),
      platform,
      platformName: "Facebook",
      title: title || "Video de Facebook",
      duration: Number(msg.video?.dur) || 0,
      video: video ? { url: video.url, quality: video.label || "MP4", kind: "mp4" } : null,
      altVideo: altVideo ? { url: altVideo.url, quality: altVideo.label, kind: "mp4" } : null,
      mp3,
      note: sinAudio
        ? "El MP4 de Facebook viene sin audio (DASH). El MP3 va aparte."
        : altVideo
          ? "El MP4 principal ya trae audio. La versión " + altVideo.label + " viene sin audio."
          : "",
      sources: res.all.slice(0, 12),
      count: res.all.length,
    };
  }

  const items = await mediosDeTab(tabId, msg.items);
  return DMResolve.resolver(url, { items, title });
}

// --- Conversión a MP3 (documento fuera de pantalla) ---
let offscreenReady = false;
let esperaListo = null;
const jobsCorriendo = new Set();
const listoResolvers = [];

// Las razones deciden qué APIs ve el documento oculto: BLOBS para el
// createObjectURL del MP3, AUDIO_PLAYBACK para el Web Audio y WORKERS para
// el codificador. El documento solo tiene chrome.runtime, así que el trabajo
// se le manda por mensaje.
async function ensureOffscreen() {
  if (offscreenReady) return true;
  if (!esperaListo || esperaListo.resuelto) {
    let resolver;
    const promise = new Promise((res) => { resolver = res; });
    esperaListo = { promise, resuelto: false };
    const t = setTimeout(() => {
      if (esperaListo && !esperaListo.resuelto) { esperaListo.resuelto = true; resolver(false); }
    }, 4000); // si no avisa, se reintenta igual
    listoResolvers.push((ok) => {
      clearTimeout(t);
      if (esperaListo) esperaListo.resuelto = true;
      resolver(ok);
    });
    try {
      const has = await chrome.offscreen.hasDocument?.();
      if (!has) {
        await chrome.offscreen.createDocument({
          url: "offscreen.html",
          reasons: ["AUDIO_PLAYBACK", "BLOBS", "WORKERS"],
          justification: "Convertir el audio del video a MP3 dentro del navegador",
        });
      }
    } catch {
      // Si ya había un documento, se sigue con el que está.
    }
  }
  return esperaListo.promise;
}

function enviarTrabajo(trabajo) {
  chrome.runtime.sendMessage({ kind: "CONVERT_START", ...trabajo }).catch(() => {});
}

async function startTrabajo(tipo, datos, mensaje) {
  if (!datos?.url) return { ok: false, error: "Falta la URL del archivo" };
  const jobId = "j" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  activeJobs.add(jobId);
  const estado = { jobId, pct: 0, mensaje: mensaje || "Preparando…", estado: "corriendo" };
  await chrome.storage.session.set({ ["job_" + jobId]: estado }).catch(() => {});
  // El documento oculto pide el trabajo (tirar en vez de empujar: así el
  // mensaje no se pierde y el trabajo no se duplica).
  await chrome.storage.session
    .set({ dmPendiente: { tipo, jobId, ...datos } })
    .catch(() => {});
  await ensureOffscreen();
  return { ok: true, jobId };
}

function startMp3({ url, filename, bitrate }) {
  return startTrabajo(
    "mp3",
    { url, filename, bitrate: Number(bitrate) || 128 },
    "Preparando la conversión…"
  );
}

function startHls({ url, filename }) {
  return startTrabajo("hls", { url, filename }, "Preparando el video…");
}

// Cuando no quedan trabajos, se cierra el documento oculto (libera memoria).
async function cerrarOffscreenSiNoHayTrabajos() {
  setTimeout(async () => {
    if (activeJobs.size) return;
    try {
      await chrome.offscreen.closeDocument();
      offscreenReady = false;
      esperaListo = null;
    } catch { /* no había documento abierto */ }
  }, 4000);
}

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
          } else {
            const tabId = sender?.tab?.id;
            if (Number.isInteger(tabId)) {
              descargasPendientes.set(id, { tabId, filename: msg.filename || "" });
            }
            sendResponse({ ok: true, id, filename: msg.filename || "" });
          }
        }
      );
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
    return true;
  }
  if (msg?.kind === "YT_INFO") {
    ytInfo(msg.url).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.kind === "LOCAL_HEALTH") {
    localHealth().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.kind === "LOCAL_START") {
    localStart(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.kind === "LOCAL_POLL") {
    localPoll(msg.jobId).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.kind === "LOCAL_SAVE") {
    localSave(msg, sender).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.kind === "FB_RESOLVE") {
    fbResolve(msg.items).then(sendResponse, (e) => sendResponse({ video: [], audio: [], error: String(e) }));
    return true;
  }
  if (msg?.kind === "PAGE_MEDIA") {
    pageMedia(msg, sender).then(sendResponse, (e) => sendResponse({
      ok: false, platform: "otro", platformName: "Esta página",
      video: null, mp3: null, error: String(e), sources: [], count: 0,
    }));
    return true;
  }
  if (msg?.kind === "CONVERT_MP3") {
    startMp3(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.kind === "HLS_DOWNLOAD") {
    startHls(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.kind === "JOB_STATUS") {
    (async () => {
      let estado = null;
      try {
        const o = await chrome.storage.session.get("job_" + msg.jobId);
        estado = o["job_" + msg.jobId] || null;
      } catch { /* sin session */ }
      sendResponse(estado);
    })();
    return true;
  }
  if (msg?.kind === "OFFSCREEN_LISTO") {
    // El documento oculto avisó que ya puede recibir trabajo.
    offscreenReady = true;
    while (listoResolvers.length) listoResolvers.pop()(true);
    return false;
  }
  if (msg?.kind === "OFFSCREEN_PIDO_TRABAJO") {
    // El documento oculto pide lo que haya para convertir o descargar.
    (async () => {
      let trabajo = null;
      try {
        const o = await chrome.storage.session.get(["dmPendiente", "mp3Pendiente"]);
        trabajo = o.dmPendiente || o.mp3Pendiente || null;
        if (trabajo) await chrome.storage.session.remove(["dmPendiente", "mp3Pendiente"]);
      } catch { /* sin storage */ }
      sendResponse(trabajo);
    })();
    return true;
  }
  if (msg?.kind === "CONVERT_PROGRESS") {
    jobsCorriendo.add(msg.jobId);
    chrome.storage.session
      .set({ ["job_" + msg.jobId]: { jobId: msg.jobId, pct: msg.pct, mensaje: msg.mensaje, estado: msg.estado } })
      .catch(() => {});
    return false;
  }
  if (msg?.kind === "CONVERT_DONE") {
    jobsCorriendo.delete(msg.jobId);
    activeJobs.delete(msg.jobId);
    chrome.storage.session
      .set({ ["job_" + msg.jobId]: { jobId: msg.jobId, pct: msg.pct, mensaje: msg.mensaje, estado: msg.estado } })
      .catch(() => {});
    cerrarOffscreenSiNoHayTrabajos();
    return false;
  }
  return false;
});

// --- Menú contextual (clic derecho) ---
function crearMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "dl-media", title: "Descargar con Descargador Multimedia", contexts: ["image", "video", "audio", "link"] });
    chrome.contextMenus.create({ id: "dl-media-fab", title: "Mostrar/ocultar el botón del descargador", contexts: ["page"] });
  });
}

chrome.runtime.onInstalled.addListener(crearMenus);
try {
  crearMenus(); // también al reiniciar el service worker
} catch { /* los menús ya estaban */ }

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "dl-media-fab") {
    // Muestra u oculta el botón flotante de esta página.
    chrome.storage.local.get("dmWidgetVisible", (o) => {
      const visible = o?.dmWidgetVisible === false;
      chrome.storage.local.set({ dmWidgetVisible: visible });
      if (tab?.id >= 0) {
        chrome.tabs.sendMessage(tab.id, { kind: "DM_WIDGET", accion: visible ? "mostrar" : "ocultar" }, () => {
          void chrome.runtime.lastError;
        });
      }
    });
    return;
  }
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
