/* YouTube: pide el player (InnerTube), ordena formatos y prueba si se pueden
   descargar enteros. Lo usa el background (importScripts) y el popup. */
"use strict";

const YT_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";

const YT_CLIENTS = [
  { name: "ANDROID", version: "20.10.38", cn: "3" },
  {
    name: "IOS", version: "20.10.4", cn: "5",
    extra: { deviceMake: "Apple", deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.3.1.22D82" },
  },
  { name: "WEB", version: "2.20261019.01.00", cn: "1" },
];

// ID del video desde cualquier URL de YouTube (watch, short, embed, live, youtu.be)
function ytId(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const h = u.hostname.replace(/^(www|m|music)\./, "");
    if (h === "youtu.be") return u.pathname.slice(1).split(/[/?#]/)[0] || null;
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(h)) {
      const v = u.searchParams.get("v");
      if (v) return v;
      const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/);
      if (m) return m[1];
    }
  } catch { /* URL inválida: no hay video */ }
  return null;
}

// Un tipo de formato: progressive (video+audio), video (sin audio) o audio.
function ytKind(f) {
  const mime = f.mimeType || "";
  if (/^audio\//.test(mime)) return "audio";
  if (/^video\//.test(mime)) {
    const codecs = (mime.match(/codecs="([^"]+)"/) || [])[1] || "";
    // progressive = trae video y audio en el mismo archivo
    return codecs.includes("mp4a") || codecs.includes("opus") ? "progressive" : "video";
  }
  return "video";
}

function ytQuality(f) {
  return f.qualityLabel || f.quality || (ytKind(f) === "audio" ? "audio" : "video");
}

function ytSize(f) {
  const n = Number(f.contentLength || 0);
  return n > 0 ? n : 0;
}

// ¿La URL entrega el archivo completo? YouTube recorta a ~1,8 MB las URLs
// sin token: se comprueba con un rango abierto (bytes=0-) y se lee el tamaño
// total de Content-Range. Devuelve { ok, total }.
async function ytProbe(url) {
  if (!url) return { ok: false, total: 0 };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, { headers: { Range: "bytes=0-" }, signal: ctrl.signal });
    const ok = res.status === 200 || res.status === 206;
    const cr = res.headers.get("content-range") || "";
    const m = cr.match(/\/(\d+)\s*$/);
    const total = m ? Number(m[1]) : Number(res.headers.get("content-length") || 0);
    ctrl.abort(); // corta el cuerpo: solo queríamos las cabeceras
    return { ok, total };
  } catch {
    return { ok: false, total: 0 };
  } finally {
    clearTimeout(t);
  }
}

// Player de InnerTube. Devuelve { data, client } o { error }.
async function ytPlayer(videoId) {
  let last = "sin respuesta";
  for (const c of YT_CLIENTS) {
    try {
      const client = { clientName: c.name, clientVersion: c.version, hl: "es", gl: "US", ...(c.extra || {}) };
      const res = await fetch(`https://www.youtube.com/youtubei/v1/player?key=${YT_KEY}&prettyPrint=false`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-YouTube-Client-Name": c.cn,
          "X-YouTube-Client-Version": c.version,
          "Origin": "https://www.youtube.com",
        },
        body: JSON.stringify({
          context: { client },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      if (!res.ok) { last = "HTTP " + res.status; continue; }
      const data = await res.json();
      const status = data?.playabilityStatus?.status;
      if (status !== "OK") {
        last = data?.playabilityStatus?.reason || status || "no disponible";
        continue;
      }
      if (!data?.streamingData) { last = "sin formatos"; continue; }
      return { data, client: c.name };
    } catch (e) {
      last = String(e && e.message ? e.message : e);
    }
  }
  return { error: last };
}

// Lista de formatos con su URL plana (los cifrados se descartan).
function ytFormats(data) {
  const out = [];
  const add = (f, kind) => {
    if (!f) return;
    const url = f.url || "";
    if (!url) return; // signatureCipher: no se puede decipherar sin más
    out.push({
      itag: f.itag,
      kind,
      quality: ytQuality(f),
      mime: f.mimeType || "",
      container: (f.mimeType || "").split(";")[0].split("/")[1] || "mp4",
      codecs: (f.mimeType.match(/codecs="([^"]+)"/) || [])[1] || "",
      bitrate: Number(f.bitrate || 0),
      size: ytSize(f),
      url,
    });
  };
  for (const f of data?.streamingData?.formats || []) add(f, ytKind(f));
  for (const f of data?.streamingData?.adaptiveFormats || []) add(f, ytKind(f));
  return out;
}

function ytHeight(quality) {
  const m = String(quality).match(/(\d{3,4})p/);
  return m ? Number(m[1]) : 0;
}

// Opciones para la interfaz: MP4 (con audio si se puede) y fuente de audio
// para convertir a MP3. Las pruebas van en paralelo: una sola ida y vuelta.
async function ytOptions(data) {
  const all = ytFormats(data);
  const dur = Number(data?.videoDetails?.lengthSeconds || 0);
  const progressive = all.filter((f) => f.kind === "progressive" && f.container === "mp4");
  const videoOnly = all.filter((f) => f.kind === "video" && f.container === "mp4");
  const audio = all.filter((f) => f.kind === "audio");

  progressive.sort((a, b) => ytHeight(b.quality) - ytHeight(a.quality) || b.bitrate - a.bitrate);
  videoOnly.sort((a, b) => ytHeight(b.quality) - ytHeight(a.quality) || b.bitrate - a.bitrate);
  audio.sort((a, b) => b.bitrate - a.bitrate);

  const candsProg = progressive.slice(0, 2);
  const candsVideo = videoOnly.slice(0, 2);
  const candsAudio = audio.slice(0, 4);
  const todos = [...candsProg, ...candsVideo, ...candsAudio];
  const pruebas = await Promise.all(todos.map((f) => ytProbe(f.url)));
  const ok = new Map();
  todos.forEach((f, i) => ok.set(f, pruebas[i]));

  // Un video real no baja de ~50 kbps ni un audio de ~24 kbps. Si el total que
  // declara el servidor es menor, la URL es un fragmento (YouTube sin token).
  const entero = (f) => {
    const p = ok.get(f);
    if (!p?.ok) return false;
    const minimo = dur * (f.kind === "audio" ? 3000 : 6250);
    return !p.total || !minimo || p.total >= minimo;
  };
  const recortado = todos.some((f) => {
    const p = ok.get(f);
    if (!p?.ok || !p.total) return false;
    const minimo = dur * (f.kind === "audio" ? 3000 : 6250);
    return minimo > 0 && p.total < minimo;
  });

  const mp4 = [];
  for (const f of candsProg) {
    if (entero(f)) { mp4.push({ ...f, note: "con audio" }); break; }
  }
  if (!mp4.length) {
    for (const f of candsVideo) {
      if (entero(f)) { mp4.push({ ...f, note: "sin audio" }); break; }
    }
  }

  let mp3src = null;
  for (const f of candsAudio) {
    if (entero(f)) { mp3src = f; break; }
  }
  if (!mp3src && mp4.length && mp4[0].kind === "progressive") {
    // Sin audio suelto descargable: se saca el audio del MP4 con audio.
    mp3src = { ...mp4[0], fromVideo: true };
  }

  return { mp4, mp3src, recortado };
}
