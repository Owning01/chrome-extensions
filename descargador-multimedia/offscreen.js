/* Documento fuera de pantalla: baja el audio, lo decodifica y arma el MP3.
   Corre escondido: no molesta a la pestaña ni se ve.

   Ojo: el documento fuera de pantalla ve solo chrome.runtime (no storage ni
   downloads). Todo lo demás habla con el service worker por mensajes. */
"use strict";

function avisar(jobId, pct, mensaje, extra) {
  const estado = { jobId, pct, mensaje, estado: "corriendo", ...(extra || {}) };
  chrome.runtime.sendMessage({ kind: "CONVERT_PROGRESS", ...estado }).catch(() => {});
}

// Baja el archivo con progreso si el servidor dice el tamaño.
async function bajar(url, jobId) {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error("HTTP " + res.status + " al bajar el audio");
  const total = Number(res.headers.get("content-length") || 0);
  if (!res.body) return await res.arrayBuffer();
  const reader = res.body.getReader();
  const partes = [];
  let recibido = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    partes.push(value);
    recibido += value.length;
    const pct = total ? Math.min(30, Math.round((recibido / total) * 30)) : 5;
    avisar(jobId, pct, "Descargando el audio… " + Math.round((recibido / 1048576)) + " MB");
  }
  const todo = new Uint8Array(recibido);
  let off = 0;
  for (const p of partes) { todo.set(p, off); off += p.length; }
  return todo.buffer;
}

// Decodifica a PCM 44100 Hz (el MP3 trabaja mejor a 44100).
async function decodificar(buffer) {
  let ctx;
  try {
    ctx = new OfflineAudioContext(2, 1, 44100);
  } catch {
    ctx = new AudioContext({ sampleRate: 44100 });
  }
  const audio = await ctx.decodeAudioData(buffer);
  const canales = audio.numberOfChannels;
  const total = audio.length;
  const izquierda = new Float32Array(total);
  const derecha = new Float32Array(total);
  audio.copyFromChannel(izquierda, 0);
  audio.copyFromChannel(derecha, Math.min(1, canales - 1));
  return { izquierda, derecha, canales, sampleRate: audio.sampleRate, duracion: audio.duration };
}

// El codificador corre en un worker: la página no se congela y hay progreso.
function codificar(audio, bitrate, alProgresar) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("worker-mp3.js");
    worker.onerror = (e) => reject(new Error(e.message || "fallo del codificador"));
    worker.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === "progress") alProgresar(m.pct);
      else if (m.type === "done") { worker.terminate(); resolve(m.buffer); }
      else if (m.type === "error") { worker.terminate(); reject(new Error(m.error)); }
    };
    worker.postMessage(
      {
        izquierda: audio.izquierda,
        derecha: audio.derecha,
        canales: audio.canales,
        sampleRate: audio.sampleRate,
        bitrate,
      },
      [audio.izquierda.buffer, audio.derecha.buffer]
    );
  });
}

// Sin chrome.downloads acá: se usa el <a download>, que sí respeta el nombre.
function guardar(urlBlob, nombre) {
  return new Promise((resolve) => {
    const a = document.createElement("a");
    a.href = urlBlob;
    a.download = nombre;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    resolve();
  });
}

// ---------- HLS: baja los segmentos y los une en un solo archivo ----------
const MAX_HLS_BYTES = 700 * 1024 * 1024; // 700 MB: más que eso no entra cómodo en memoria

function dormir(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function traerBytes(url, intentos = 3) {
  let ultimo = null;
  for (let i = 0; i < intentos; i++) {
    try {
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      ultimo = e;
      if (i < intentos - 1) await dormir(400 * (i + 1));
    }
  }
  throw new Error("no se pudo bajar un segmento: " + String((ultimo && ultimo.message) || ultimo));
}

async function textoDe(url) {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error("HTTP " + res.status + " al leer el manifiesto");
  return await res.text();
}

function ivDeClave(key, secuencia) {
  if (key.iv) {
    const hex = String(key.iv).replace(/^0x/i, "");
    if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error("IV de HLS inválido");
    return Uint8Array.from(hex.match(/.{2}/g).map((h) => parseInt(h, 16)));
  }
  // Sin IV explícito: el número de secuencia, en 16 bytes big-endian.
  const iv = new Uint8Array(16);
  let n = secuencia;
  for (let i = 15; i >= 0; i--) {
    iv[i] = n & 255;
    n = Math.floor(n / 256);
  }
  return iv;
}

async function bajarHls(job) {
  const { jobId, url, filename } = job;
  const claves = new Map();
  try {
    avisar(jobId, 2, "Leyendo el manifiesto HLS…");
    let mediaUrl = url;
    let texto = await textoDe(url);
    if (DMPlatforms.esMasterHls(texto)) {
      const variantes = DMPlatforms.parseHlsMaster(texto, url);
      if (!variantes.length) throw new Error("el manifiesto HLS no tiene variantes");
      variantes.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0) || (b.height || 0) - (a.height || 0));
      mediaUrl = variantes[0].url;
      texto = await textoDe(mediaUrl);
    }

    const plan = DMPlatforms.parseHlsMedia(texto, mediaUrl);
    if (!plan.segments.length) throw new Error("el manifiesto HLS no tiene segmentos");
    if (!plan.endlist) throw new Error("es un video en vivo; no se puede guardar entero");

    const partes = [];
    let bytes = 0;

    // Init de fMP4 (si existe). Casi siempre va sin cifrar; si está cifrado,
    // se intenta descifrar y si no, se usa tal cual.
    if (plan.map) {
      let init = await traerBytes(plan.map);
      const k0 = plan.segments[0] && plan.segments[0].key;
      if (k0 && k0.method === "AES-128" && k0.uri) {
        try {
          const ck = await claveDe(k0, claves);
          init = new Uint8Array(await crypto.subtle.decrypt(
            { name: "AES-CBC", iv: ivDeClave(k0, plan.segments[0].seq) }, ck, init
          ));
        } catch { /* init claro: se deja como vino */ }
      }
      partes.push(init);
      bytes += init.byteLength;
    }

    const total = plan.segments.length;
    for (let i = 0; i < total; i++) {
      const seg = plan.segments[i];
      let datos = await traerBytes(seg.url);
      if (seg.key && seg.key.method && seg.key.method !== "NONE") {
        if (seg.key.method !== "AES-128") {
          throw new Error("HLS cifrado con " + seg.key.method + " (no soportado)");
        }
        if (!seg.key.uri) throw new Error("HLS cifrado sin URL de clave");
        const ck = await claveDe(seg.key, claves);
        datos = new Uint8Array(await crypto.subtle.decrypt(
          { name: "AES-CBC", iv: ivDeClave(seg.key, seg.seq) }, ck, datos
        ));
      }
      partes.push(datos);
      bytes += datos.byteLength;
      if (bytes > MAX_HLS_BYTES) throw new Error("el video supera 700 MB; no se puede unir en memoria");
      const pct = 5 + Math.round(((i + 1) / total) * 85);
      avisar(jobId, pct, "Bajando el video… " + (i + 1) + "/" + total);
    }

    const primero = plan.segments[0].url.split("?")[0];
    const ext = plan.isFmp4 ? ".mp4" : /\.aac$/i.test(primero) ? ".aac" : ".ts";
    const base = String(filename || "video").replace(/\.(ts|mp4|m4a|aac|mp3)$/i, "");
    const nombre = base + ext;
    const tipo = plan.isFmp4 ? "video/mp4" : ext === ".aac" ? "audio/aac" : "video/mp2t";

    avisar(jobId, 94, "Guardando el video…");
    const blob = new Blob(partes, { type: tipo });
    const objUrl = URL.createObjectURL(blob);
    await guardar(objUrl, nombre);
    setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
    const nota = ext === ".ts" ? " (se abre con VLC)" : "";
    chrome.runtime
      .sendMessage({ kind: "CONVERT_DONE", jobId, pct: 100, mensaje: "Listo: " + nombre + nota, estado: "listo" })
      .catch(() => {});
  } catch (e) {
    chrome.runtime
      .sendMessage({
        kind: "CONVERT_DONE",
        jobId,
        pct: 0,
        mensaje: "Falló: " + String((e && e.message) || e),
        estado: "error",
      })
      .catch(() => {});
  }
}

async function claveDe(key, cache) {
  if (cache.has(key.uri)) return cache.get(key.uri);
  const raw = await traerBytes(key.uri);
  if (raw.byteLength !== 16) throw new Error("la clave AES no mide 16 bytes");
  const k = await crypto.subtle.importKey("raw", raw, { name: "AES-CBC" }, false, ["decrypt"]);
  cache.set(key.uri, k);
  return k;
}

async function convertir(job) {
  const { jobId, url, filename, bitrate } = job;
  try {
    if (job.tipo === "hls") {
      await bajarHls(job);
      return;
    }
    avisar(jobId, 3, "Descargando el audio…");
    const buffer = await bajar(url, jobId);
    avisar(jobId, 33, "Decodificando el audio…");
    const audio = await decodificar(buffer);
    avisar(jobId, 40, `Convirtiendo a MP3 (${Math.round(audio.duracion)} s de audio)…`);
    const mp3 = await codificar(audio, bitrate, (pct) =>
      avisar(jobId, 40 + Math.round(pct * 0.5), `Convirtiendo a MP3… ${pct}%`)
    );
    avisar(jobId, 95, "Guardando el MP3…");
    const blob = new Blob([mp3], { type: "audio/mpeg" });
    const objUrl = URL.createObjectURL(blob);
    await guardar(objUrl, filename);
    setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
    chrome.runtime
      .sendMessage({ kind: "CONVERT_DONE", jobId, pct: 100, mensaje: "Listo: " + filename, estado: "listo" })
      .catch(() => {});
  } catch (e) {
    chrome.runtime
      .sendMessage({
        kind: "CONVERT_DONE",
        jobId,
        pct: 0,
        mensaje: "Falló: " + String((e && e.message) || e),
        estado: "error",
      })
      .catch(() => {});
  }
}

let ocupado = false;

// El documento pide el trabajo al service worker: el mensaje nunca se pierde
// y el trabajo nunca se duplica.
function pedirTrabajo() {
  return new Promise((res) => {
    try {
      chrome.runtime.sendMessage({ kind: "OFFSCREEN_PIDO_TRABAJO" }, (r) => res(r || null));
    } catch {
      res(null);
    }
  });
}

async function buscarTrabajo() {
  if (ocupado) return;
  const trabajo = await pedirTrabajo();
  if (!trabajo || !trabajo.url) return;
  ocupado = true;
  try {
    await convertir(trabajo);
  } finally {
    ocupado = false;
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.kind === "CONVERT_START" && !ocupado) {
    ocupado = true;
    convertir(msg)
      .catch(() => {})
      .finally(() => { ocupado = false; });
  }
  return false;
});

setInterval(buscarTrabajo, 1200);
buscarTrabajo();

// Le aviso al service worker que ya estoy listo para recibir trabajo.
chrome.runtime.sendMessage({ kind: "OFFSCREEN_LISTO" }).catch(() => {});
