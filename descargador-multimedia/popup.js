"use strict";
/* Popup: pide medios al background + content, renderiza y descarga. */

let allItems = [];
let filter = "all";
let tabUrl = "";

const $ = (s) => document.querySelector(s);
const grid = $("#grid"), emptyEl = $("#empty"), countEl = $("#count"), warnEl = $("#warn");
const MANUAL_RE = /^https?:\/\/.+\.(mp4|webm|mov|m4v|mkv|m3u8|mpd|mp3|wav|ogg|m4a|flac|jpg|jpeg|png|webp|gif|avif|bmp)(\?|#|$)/i;

// Estilo callback: funciona en todas las versiones de Chrome.
// El estilo promesa (.then/.catch) falla según versión y deja el panel colgado.
function sendTab(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (resp) => {
        resolve(chrome.runtime.lastError ? null : (resp ?? null));
      });
    } catch { resolve(null); }
  });
}

function sendBg(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (resp) => {
        resolve(chrome.runtime.lastError ? null : (resp ?? null));
      });
    } catch { resolve(null); }
  });
}

function kindOf(it) {
  const t = (it.type || "").toLowerCase();
  if (t.includes("video") || t.includes("hls") || t.includes("dash")) return "video";
  if (t.includes("audio")) return "audio";
  return "image";
}

function isStream(it) {
  return /m3u8|mpd/i.test(it.url) || /hls|dash/i.test(it.type || "");
}

function extOf(url, type) {
  const m = url.split("?")[0].match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toLowerCase();
  if (type === "video") return "mp4";
  if (type === "audio") return "mp3";
  return "jpg";
}

function filenameOf(url, type) {
  let base = url.split("?")[0].split("/").pop() || "archivo";
  try {
    base = decodeURIComponent(base);
  } catch {
    /* % suelto en la URL: se deja el nombre crudo (antes colgaba el botón en "…") */
  }
  base = base.replace(/[^\w\-. ]+/g, "_").slice(0, 100) || "archivo";
  if (!/\.[a-z0-9]{2,5}$/i.test(base)) base += "." + extOf(url, type);
  const prefix = type === "video" ? "video_" : type === "audio" ? "audio_" : "foto_";
  return prefix + base;
}

function shortErr(e) {
  const s = String((e && e.message) || e || "error");
  if (/user_canceled|cancelled/i.test(s)) return "cancelada";
  if (/network/i.test(s)) return "error de red";
  if (/forbidden|blocked|dangerous/i.test(s)) return "bloqueada";
  if (/port closed|sin respuesta/i.test(s)) return "sin respuesta";
  return s.slice(0, 28);
}

function fmtSize(n) {
  if (!n || n <= 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(0) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

function samePage(a, b) {
  const norm = (u) => (u || "").toLowerCase().replace(/^https?:\/\/(www\.|mobile\.)?/, "").replace(/[#?].*$/, "").replace(/\/$/, "");
  return norm(a) && norm(a) === norm(b);
}

// Pregunta al content; si no responde (pestaña abierta antes de instalar),
// lo inyecta con scripting y reintenta. Devuelve items o null si no hay acceso.
async function scanDom(tabId) {
  const ping = await sendTab(tabId, { kind: "GET_MEDIA" });
  if (ping?.items) return ping.items;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["fb.js", "content.js"] });
    await new Promise((r) => setTimeout(r, 400));
    const retry = await sendTab(tabId, { kind: "GET_MEDIA" });
    return retry?.items || null;
  } catch {
    return null; // chrome://, Chrome Web Store o página restringida
  }
}

async function load(forceScan = false) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  tabUrl = tab.url || "";
  warnEl.hidden = true;
  // Estado del botón flotante de la página.
  try {
    const o = await chrome.storage.local.get("dmWidgetVisible");
    $("#fabVisible").checked = o?.dmWidgetVisible !== false;
  } catch { /* sin storage */ }
  // Sección X: visible solo en URLs de post (usa x-helpers.js)
  const xinfo = parseXPostUrl(tabUrl);
  $("#xbox").hidden = !xinfo;
  if (xinfo) {
    $("#xstatus").textContent = "Listo";
    $("#xdl").textContent = "⬇ Descargar video del post";
  }
  const merged = new Map();

  // 1. Lo que el background capturó de la red
  const r = await sendBg({ kind: "GET_TAB_MEDIA", tabId: tab.id });
  (r?.items || []).forEach((i) => merged.set(i.url, i));

  // 2. Escaneo fresco del DOM (con auto-inyección si hace falta)
  try {
    const fresh = await scanDom(tab.id);
    if (fresh === null) {
      warnEl.textContent = "Sin acceso a esta pestaña (página especial o restringida). Abrí el sitio normal y reintentá.";
      warnEl.hidden = false;
    } else {
      fresh.forEach((i) => { if (!merged.has(i.url)) merged.set(i.url, i); });
    }
    if (forceScan) {
      const again = await sendTab(tab.id, { kind: "GET_MEDIA" });
      (again?.items || []).forEach((i) => { if (!merged.has(i.url)) merged.set(i.url, i); });
    }
  } catch { /* no frena el render de lo ya capturado */ }

  allItems = [...merged.values()];
  // Videos y audios primero; dentro de cada tipo, el más pesado arriba
  // (en X el video principal es el MP4 más grande, no las variantes m3u8).
  const rank = (t) => (t === "video" ? 0 : t === "audio" ? 1 : 2);
  allItems.sort((a, b) => rank(kindOf(a)) - rank(kindOf(b)) || (b.size || 0) - (a.size || 0));
  render();
  // Sección de sitio (YouTube / Facebook): se arma aparte del listado.
  cargarSitio(tab);
  // En posts de X se resuelve el video del post en segundo plano para la lista de elección
  if (xinfo) {
    $("#xstatus").textContent = "Buscando video del post…";
    resolveXPost(xinfo).then((m) => {
      render();
      $("#xstatus").textContent = m && m.video ? "Video del post listo" : (m ? "El post no trae video" : "Sin conexión: muestro capturados");
    });
  }
}

function query() {
  let q = ($("#q").value || "").trim().toLowerCase();
  // Si pegó la URL del post en el buscador, se ignora: no es un archivo
  if (q && samePage(q, tabUrl)) q = "";
  return q;
}

function render() {
  const q = query();
  const hideSmall = $("#hideSmall").checked;
  const list = allItems.filter((it) => {
    const k = kindOf(it);
    if (filter !== "all" && k !== filter) return false;
    if (q && !it.url.toLowerCase().includes(q)) return false;
    if (hideSmall && k === "image" && it.w && it.h && it.w < 80 && it.h < 80) return false;
    return true;
  });

  // Si la búsqueda es una URL directa de archivo, se ofrece igual aunque no esté listada
  const rawQ = ($("#q").value || "").trim();
  if (rawQ && MANUAL_RE.test(rawQ) && !allItems.some((i) => i.url === rawQ)) {
    const t = /\.(mp3|wav|ogg|m4a|flac)/i.test(rawQ) ? "audio" : /\.(jpg|jpeg|png|webp|gif|avif|bmp)/i.test(rawQ) ? "image" : "video";
    if (filter === "all" || filter === t) list.unshift({ url: rawQ, type: t, source: "manual" });
  }

  countEl.textContent = list.length;
  emptyEl.hidden = list.length > 0;
  grid.innerHTML = "";

  for (const it of list.slice(0, 200)) {
    grid.appendChild(card(it));
  }
  if (!$("#xbox").hidden) renderXList();
}

function placeholder(k, stream, label) {
  const d = document.createElement("div");
  d.className = "thumb ph";
  const icon = k === "audio" ? "♪" : stream ? "▤" : k === "video" ? "▶" : "🖼";
  const tag = stream ? "STREAM" : k.toUpperCase();
  d.innerHTML = "";
  const s1 = document.createElement("span");
  s1.className = "ph-icon";
  s1.textContent = icon;
  const s2 = document.createElement("span");
  s2.className = "ph-label";
  s2.textContent = label || tag;
  d.append(s1, s2);
  return d;
}

// Miniatura garantizada de 120px sin descargar nada hasta que el usuario la toca.
// 57 <video preload="metadata"> simultáneos colgaban el panel (tu captura).
function thumbFor(it, k) {
  const stream = isStream(it);

  if (k === "image" && it.url.startsWith("http")) {
    const img = document.createElement("img");
    img.src = it.url;
    img.loading = "lazy";
    img.className = "thumb";
    img.onerror = () => img.replaceWith(placeholder(k, false));
    return img;
  }
  if (k === "video" && !stream && (it.poster || "").startsWith("http")) {
    const img = document.createElement("img");
    img.src = it.poster;
    img.loading = "lazy";
    img.className = "thumb";
    img.onerror = () => img.replaceWith(placeholder(k, false));
    return img;
  }
  if (k === "video" && !stream && it.url.startsWith("http")) {
    // MP4 directo: click para previsualizar (carga solo ese)
    const ph = placeholder(k, false, "▶ TOCAR PARA VER");
    ph.classList.add("clickable");
    ph.onclick = () => {
      const v = document.createElement("video");
      v.src = it.url;
      v.controls = true;
      v.muted = true;
      v.preload = "metadata";
      v.className = "thumb";
      v.onerror = () => ph.replaceWith(placeholder(k, false));
      ph.replaceWith(v);
      v.play().catch(() => {});
    };
    return ph;
  }
  return placeholder(k, stream);
}

function card(it) {
  const k = kindOf(it);
  const stream = isStream(it);
  const el = document.createElement("div");
  el.className = "card";
  el.appendChild(thumbFor(it, k));

  const meta = document.createElement("div");
  meta.className = "meta";
  const badge = document.createElement("span");
  badge.className = "badge " + (stream ? "b-hls" : k === "video" ? "b-video" : k === "audio" ? "b-audio" : "b-image");
  badge.textContent = (stream ? "STREAM" : k.toUpperCase()) + (it.source === "red" ? " · red" : "");
  const urlEl = document.createElement("span");
  urlEl.className = "url";
  urlEl.title = it.url;
  urlEl.textContent = it.url.slice(0, 90);
  const dim = document.createElement("span");
  dim.className = "dim";
  dim.textContent = (it.w && it.h ? `${it.w}×${it.h}` : "") + (it.size ? " · " + fmtSize(it.size) : "") + (stream ? " · ver nota abajo" : "");
  meta.append(badge, urlEl, dim);

  const row = document.createElement("div");
  row.className = "row";
  const esHls = /\.m3u8(\?|#|$)/i.test(it.url);
  const bDl = document.createElement("button");
  bDl.className = "dl";
  bDl.textContent = esHls ? "Video HLS" : "Descargar";
  bDl.title = esHls ? "Baja todos los segmentos y los une en un archivo" : "";
  bDl.onclick = () => download(it, bDl);
  const bOpen = document.createElement("button");
  bOpen.className = "open";
  bOpen.textContent = "Abrir";
  bOpen.onclick = () => chrome.tabs.create({ url: it.url });
  const bCopy = document.createElement("button");
  bCopy.className = "copy";
  bCopy.textContent = "URL";
  bCopy.onclick = async () => {
    await navigator.clipboard.writeText(it.url);
    bCopy.textContent = "✓";
    setTimeout(() => (bCopy.textContent = "URL"), 1200);
  };
  row.append(bDl, bOpen, bCopy);
  meta.appendChild(row);
  el.appendChild(meta);
  return el;
}

function flash(btn, msg, ms = 2500, orig) {
  btn.textContent = msg;
  setTimeout(() => { btn.textContent = orig || "Descargar"; }, ms);
}

async function esperarJobBoton(jobId, btn, origLabel) {
  for (;;) {
    const st = await sendBg({ kind: "JOB_STATUS", jobId });
    if (!st) {
      flash(btn, "✗ sin respuesta", 3500, origLabel);
      return;
    }
    if (st.estado === "listo") {
      flash(btn, "✓ " + (st.mensaje || "Guardado"), 4500, origLabel);
      return;
    }
    if (st.estado === "error") {
      flash(btn, "✗ " + (st.mensaje || "falló"), 4500, origLabel);
      return;
    }
    btn.textContent = st.pct ? st.pct + "%" : "…";
    await new Promise((r) => setTimeout(r, 700));
  }
}

async function download(it, btn) {
  const origLabel = btn.textContent;
  btn.textContent = "…";
  btn.title = "";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const type = kindOf(it);
    const filename = filenameOf(it.url, type);

    // HLS: no se guarda la lista, se bajan los segmentos y se unen.
    if (type === "video" && /\.m3u8(\?|#|$)/i.test(it.url)) {
      const base = filename.replace(/\.m3u8$/i, "").replace(/\.mp4$/i, "");
      const r = await sendBg({ kind: "HLS_DOWNLOAD", url: it.url, filename: base });
      if (!r?.ok) {
        flash(btn, "✗ " + shortErr(r?.error || "sin respuesta"), 3500, origLabel);
        return;
      }
      await esperarJobBoton(r.jobId, btn, origLabel);
      return;
    }
    if (it.url.startsWith("blob:") || it.url.startsWith("data:")) {
      // El blob vive en la pestaña: lo descarga el content script.
      // En streams MSE (X, etc.) el fetch falla: el archivo real llega por red o embebido.
      const r = await sendTab(tab.id, { kind: "DOWNLOAD_BLOB", url: it.url, filename });
      if (r?.ok) {
        flash(btn, "✓ Guardado", 2500, origLabel);
      } else {
        flash(btn, "Es stream: elegí el MP4", 2500, origLabel);
        btn.title = shortErr(r?.error);
      }
      return;
    }
    const r = await sendBg({ kind: "DOWNLOAD_URL", url: it.url, filename });
    if (r?.ok) {
      flash(btn, "✓ Guardado (Descargas)", 2500, origLabel);
    } else {
      flash(btn, "✗ " + shortErr(r?.error), 2500, origLabel);
      btn.title = String((r && r.error) || "sin respuesta del fondo");
    }
  } catch (e) {
    flash(btn, "✗ " + shortErr(e), 2500, origLabel);
    btn.title = String((e && e.message) || e);
  }
}

document.querySelectorAll(".filters button").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll(".filters button").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    filter = b.dataset.f;
    render();
  };
});
$("#q").addEventListener("input", render);
$("#hideSmall").addEventListener("change", render);
$("#refresh").onclick = () => load(true);

// Botón flotante de la página: se puede mostrar u ocultar desde el popup.
$("#fabVisible").addEventListener("change", async (e) => {
  const visible = e.currentTarget.checked;
  try {
    await chrome.storage.local.set({ dmWidgetVisible: visible });
  } catch { /* sin storage */ }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id >= 0) {
    chrome.tabs.sendMessage(tab.id, { kind: "DM_WIDGET", accion: visible ? "mostrar" : "ocultar" }, () => {
      void chrome.runtime.lastError;
    });
  }
});

// Autotest: descarga un PNG de 1px. Si guarda bien, el pipeline funciona
// y el problema es la URL/fuente. Si falla, muestra el motivo real.
$("#test").onclick = async (e) => {
  const b = e.currentTarget;
  b.textContent = "…";
  b.title = "";
  const png1px = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const r = await sendBg({ kind: "DOWNLOAD_URL", url: png1px, filename: "prueba_descargador.png" });
  if (r?.ok) {
    b.textContent = "✓ OK";
  } else {
    b.textContent = "✗ " + shortErr(r?.error);
    b.title = String((r && r.error) || "sin respuesta del fondo");
  }
  setTimeout(() => { b.textContent = "Probar"; b.title = "Prueba si la descarga funciona"; }, 3000);
};

// Resuelve el video/fotos del post X (con caché por post). Suma lo nuevo a allItems.
let xMainCache = null;
async function resolveXPost(info) {
  if (xMainCache && xMainCache.id === info.id) return xMainCache.data;
  try {
    const res = await fetch(`https://api.fxtwitter.com/${info.user}/status/${info.id}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const parsed = parseFixTweet(await res.json());
    if (parsed.video && !allItems.some((i) => i.url === parsed.video.url)) {
      allItems.unshift({
        url: parsed.video.url, type: "video",
        w: parsed.video.width || 0, h: parsed.video.height || 0,
        poster: parsed.video.thumbnail_url, source: "x-post",
      });
    }
    parsed.photos.forEach((u) => {
      if (!allItems.some((i) => i.url === u)) {
        allItems.unshift({ url: u, type: "image", source: "x-post" });
      }
    });
    xMainCache = { id: info.id, data: parsed };
    return parsed;
  } catch {
    return null;
  }
}

function phMini() {
  const d = document.createElement("div");
  d.className = "xthumb phmini";
  d.textContent = "▶";
  return d;
}

// Lista de elección: video del post primero, luego MP4 capturados. Cada uno con su botón.
function renderXList() {
  const box = $("#xlist");
  if (!box) return;
  box.innerHTML = "";
  const mains = allItems.filter((it) => it.source === "x-post" && kindOf(it) === "video");
  const rest = allItems.filter((it) => it.source !== "x-post" && kindOf(it) === "video" &&
    !isStream(it) && it.url.startsWith("http") && /\.(mp4|webm|mov)(\?|#|$)/i.test(it.url));
  rest.sort((a, b) => (b.size || 0) - (a.size || 0));
  const cands = [...mains, ...rest].slice(0, 10);
  if (!cands.length) return;
  const head = document.createElement("div");
  head.className = "xhead";
  head.textContent = "Elegí cuál descargar:";
  box.appendChild(head);
  cands.forEach((it, idx) => {
    const row = document.createElement("div");
    row.className = "xitem";
    let th;
    if ((it.poster || "").startsWith("http")) {
      th = document.createElement("img");
      th.src = it.poster;
      th.loading = "lazy";
      th.className = "xthumb";
      th.onerror = () => th.replaceWith(phMini());
    } else {
      th = phMini();
    }
    const lab = document.createElement("div");
    lab.className = "lab";
    lab.textContent = it.source === "x-post"
      ? `★ Del post${it.w ? ` · ${it.w}×${it.h}` : ""}`
      : `Capturado ${idx - mains.length + 1}${it.size ? " · " + fmtSize(it.size) : ""}${/twimg\.com/i.test(it.url) ? " · twimg" : ""}`;
    const sm = document.createElement("small");
    sm.textContent = it.url.slice(0, 80);
    lab.appendChild(sm);
    const b = document.createElement("button");
    b.className = "dl";
    b.textContent = "⬇";
    b.title = "Descargar este video";
    b.onclick = () => download(it, b);
    row.append(th, lab, b);
    box.appendChild(row);
  });
}

// Flujo X: el video PRINCIPAL del post manda. Orden:
// 1) datos del post (API pública) → video del post,
// 2) si el post no trae video, mejor MP4 capturado (puede ser de comentarios).
async function xDownloadFlow() {
  const btn = $("#xdl"), st = $("#xstatus");
  const info = parseXPostUrl(tabUrl);
  if (!info) return;
  const origX = btn.textContent;
  btn.textContent = "…";
  try {
    st.textContent = "Leyendo video del post…";
    const main = await resolveXPost(info);
    render();
    if (main && main.video) {
      $("#xstatus").textContent = "Video del post listo";
    } else if (main) {
      $("#xstatus").textContent = "El post no trae video";
    }

    let url, label;
    if (main && main.video) {
      url = main.video.url;
      label = "del post" + (main.video.width ? ` (${main.video.width}×${main.video.height})` : "");
    } else {
      const best = pickBestMp4(allItems);
      if (!best) {
        st.textContent = main ? "El post no trae video." : "Sin video: ni el post ni la página traen MP4.";
        btn.textContent = origX;
        return;
      }
      url = best.url;
      label = "capturado (puede ser de comentarios)";
    }
    st.textContent = "Descargando video " + label + "…";
    const r = await sendBg({ kind: "DOWNLOAD_URL", url, filename: filenameOf(url, "video") });
    if (r?.ok) {
      st.textContent = "✓ Guardado en Descargas.";
      btn.textContent = "✓ Guardado";
    } else {
      st.textContent = "✗ " + shortErr(r?.error);
      btn.title = String((r && r.error) || "sin respuesta del fondo");
      btn.textContent = "Reintentar";
    }
  } catch (e) {
    st.textContent = "✗ " + shortErr(e);
    btn.title = String((e && e.message) || e);
    btn.textContent = "Reintentar";
  }
  setTimeout(() => { btn.textContent = "⬇ Descargar video del post"; }, 4000);
}
$("#xdl").onclick = xDownloadFlow;

// --- Sección de sitio: YouTube y Facebook ---
function hostDe(url) {
  try {
    return new URL(url).hostname.replace(/^(www|m|web|mobile|music)\./, "");
  } catch {
    return "";
  }
}

function esYouTube(url) {
  const h = hostDe(url);
  return h === "youtu.be" || /(^|\.)youtube(-nocookie)?\.com$/.test(h);
}

function esFacebook(url) {
  const h = hostDe(url);
  return h === "facebook.com" || h === "fb.watch" || /(^|\.)facebook\.com$/.test(h);
}

function sitioBoton(texto, fn, clase) {
  const b = document.createElement("button");
  b.textContent = texto;
  if (clase) b.className = clase;
  b.onclick = () => fn(b);
  return b;
}

// Espera la conversión a MP3 y muestra el avance en la caja del sitio.
async function esperarJob(jobId, boton) {
  const st = $("#sitestatus");
  for (;;) {
    const r = await sendBg({ kind: "JOB_STATUS", jobId });
    if (!r) return { ok: false, error: "Sin respuesta del fondo" };
    if (r.estado === "listo") return { ok: true, mensaje: r.mensaje };
    if (r.estado === "error") return { ok: false, error: r.mensaje };
    st.textContent = r.mensaje || "Convirtiendo…";
    await new Promise((res) => setTimeout(res, 600));
  }
}

async function bajarEnPopup(url, nombre, boton) {
  const st = $("#sitestatus");
  boton.disabled = true;
  const previo = boton.textContent;
  boton.textContent = "…";
  st.textContent = "Descargando…";
  const r = await sendBg({ kind: "DOWNLOAD_URL", url, filename: nombre });
  boton.disabled = false;
  boton.textContent = previo;
  if (r?.ok) st.textContent = "✓ Guardado en Descargas";
  else st.textContent = "✗ " + (r?.error || "no se pudo descargar");
}

async function mp3EnPopup(url, nombreBase, bitrate, boton) {
  const st = $("#sitestatus");
  boton.disabled = true;
  const previo = boton.textContent;
  boton.textContent = "…";
  st.textContent = "Preparando el MP3…";
  const r = await sendBg({
    kind: "CONVERT_MP3",
    url,
    filename: nombreBase + ".mp3",
    bitrate,
  });
  if (!r?.ok) {
    boton.disabled = false;
    boton.textContent = previo;
    st.textContent = "✗ " + (r?.error || "no se pudo convertir");
    return;
  }
  const fin = await esperarJob(r.jobId, boton);
  boton.disabled = false;
  boton.textContent = previo;
  st.textContent = fin.ok ? "✓ " + (fin.mensaje || "MP3 guardado") : "✗ " + (fin.error || "falló");
}

function selectorKbps() {
  const sel = document.createElement("select");
  sel.className = "ghost";
  sel.style.cssText = "background:#334155;color:#e2e8f0;border:0;border-radius:8px;padding:9px 8px";
  for (const k of [128, 192, 320]) {
    const o = document.createElement("option");
    o.value = String(k);
    o.textContent = k + " kbps";
    sel.appendChild(o);
  }
  sel.value = "128";
  return sel;
}

async function bajarHlsPopup(url, nombreBase, boton) {
  const st = $("#sitestatus");
  boton.disabled = true;
  const previo = boton.textContent;
  boton.textContent = "…";
  st.textContent = "Preparando el video…";
  const r = await sendBg({ kind: "HLS_DOWNLOAD", url, filename: nombreBase });
  if (!r?.ok) {
    boton.disabled = false;
    boton.textContent = previo;
    st.textContent = "✗ " + (r?.error || "no se pudo preparar");
    return;
  }
  const fin = await esperarJob(r.jobId, boton);
  boton.disabled = false;
  boton.textContent = previo;
  st.textContent = fin.ok ? "✓ " + (fin.mensaje || "Video guardado") : "✗ " + (fin.error || "falló");
}

// Una sola caja para todas las plataformas: YouTube, Facebook, Vimeo, X,
// TikTok, Instagram, Reddit, Dailymotion y cualquier página con video.
async function cargarSitio(tab) {
  const box = $("#sitebox");
  const btns = $("#sitebtns");
  const nota = $("#sitenote");
  const st = $("#sitestatus");
  box.hidden = true;
  btns.innerHTML = "";
  nota.textContent = "";
  if (!tab?.url) return;

  // X tiene su propia caja con lista de videos capturados.
  if (parseXPostUrl(tab.url)) return;

  st.textContent = "Buscando el video…";
  let facebook = [];
  if (esFacebook(tab.url)) {
    const sitio = await sendTab(tab.id, { kind: "GET_SITE_MEDIA" });
    facebook = sitio?.facebook?.items || [];
  }

  const info = await sendBg({
    kind: "PAGE_MEDIA",
    url: tab.url,
    title: tab.title || "",
    tabId: tab.id,
    items: allItems,
    facebook,
  });
  if (!info || (!info.video && !info.mp3)) return; // sin caja: queda la lista de abajo

  box.hidden = false;
  $("#sitetitle").textContent = info.platformName || "Sitio";
  st.textContent = "Listo";
  nota.innerHTML = "";
  if (info.title) nota.innerHTML += "<b>" + escapeHtml(info.title) + "</b>";
  const meta = [];
  if (info.duration) meta.push(duracionTexto(info.duration));
  if (info.video?.quality) meta.push(info.video.quality);
  if (meta.length) nota.innerHTML += "<br>" + escapeHtml(meta.join(" · "));

  const prefijo = info.platform && info.platform !== "otro" ? info.platform : "video";
  const base = prefijo + "_" + nombreLimpio(info.title || tab.title || "video", 70);
  if (info.video) {
    const hls = info.video.kind === "hls";
    btns.appendChild(
      sitioBoton(hls ? "⬇ Video (HLS)" : "⬇ MP4", (b) =>
        hls
          ? bajarHlsPopup(info.video.url, base, b)
          : bajarEnPopup(info.video.url, base + ".mp4", b)
      )
    );
  }
  if (info.mp3) {
    const sel = selectorKbps();
    btns.appendChild(sel);
    btns.appendChild(sitioBoton("⬇ MP3", (b) => mp3EnPopup(info.mp3.url, base, Number(sel.value), b), "mp3"));
  }
  if (info.note) nota.innerHTML += "<br>" + escapeHtml(info.note);
  if (info.error) nota.innerHTML += "<br>" + escapeHtml(info.error);
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function nombreLimpio(txt, max = 80) {
  return String(txt || "archivo").replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, max) || "archivo";
}

function duracionTexto(seg) {
  const n = Number(seg) || 0;
  if (!n) return "";
  return n < 60 ? n + " s" : Math.floor(n / 60) + " min";
}

load(false);
