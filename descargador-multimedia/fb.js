/* Facebook: saca los videos de la página (MP4 con audio + DASH) y parsea el
   manifiesto DASH. Lo usa el content script (HTML) y el background (red). */
"use strict";

var DMFb = (function () {
  const MEDIA_RE = /\.(mp4|m4a|mpd)(\?|#|$)/i;
  const NO_MEDIA_RE = /\.(?:js|css|json|html?|php|png|jpe?g|webp|gif|svg)(?:\?|#|$)/i;

  // El HTML de Facebook viene con JSON escapado: se deshace antes de buscar.
  function unescapeJson(txt) {
    return String(txt || "")
      .replace(/\\\//g, "/")
      .replace(/\\u0026/g, "&")
      .replace(/\\u0025/g, "%")
      .replace(/\\"/g, '"')
      .replace(/&amp;/g, "&");
  }

  // Los segmentos DASH de Facebook llevan bytestart/byteend en la URL.
  // Sin esos dos parámetros el CDN entrega el archivo entero (probado).
  function sinRango(url) {
    const txt = String(url || "");
    const i = txt.indexOf("?");
    if (i < 0) return txt;
    const partes = txt.slice(i + 1).split("&");
    const quedan = partes.filter((p) => !/^byte(?:start|end)=/i.test(p));
    if (quedan.length === partes.length) return txt;
    return txt.slice(0, i) + (quedan.length ? "?" + quedan.join("&") : "");
  }

  // El parámetro efg es base64 con el id del video y el tipo de codificación
  // ("..._audio", "xpv_progressive...", "dash_r2av1...").
  function leerEfg(url) {
    try {
      const raw = new URL(url).searchParams.get("efg");
      if (!raw) return null;
      const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
      const relleno = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
      return JSON.parse(atob(relleno));
    } catch { return null; }
  }

  // Tipo de archivo según la URL y el efg. Sin datos: video.
  function tipoDe(url, efg) {
    if (/\.mpd(\?|#|$)/i.test(url)) return "dash";
    const tag = String(efg?.vencode_tag || "");
    if (/audio/i.test(tag)) return "audio";
    if (/progressive/i.test(tag)) return "progressive";
    if (tag) return "video";
    if (/\.m4a(\?|#|$)/i.test(url)) return "audio";
    return "video";
  }

  // ID del video desde la URL o desde el JSON de la página.
  function videoId(url, txt) {
    try {
      const u = new URL(url || location.href);
      const v = u.searchParams.get("v");
      if (v) return v;
      const m = u.pathname.match(/\/(?:videos|reel|watch)\/(\d+)/);
      if (m) return m[1];
      if (/fb\.watch$/.test(u.hostname)) return u.pathname.replace(/\//g, "");
    } catch { /* URL rara: seguimos con el JSON */ }
    const j = (txt || "").match(/"(?:videoID|video_id|videoId)"\s*:\s*"?(\d{5,})"?/);
    return j ? j[1] : null;
  }

  // Etiqueta legible según el campo del JSON de donde salió la URL.
  function labelFrom(field) {
    if (/hd/i.test(field)) return "HD";
    if (/sd/i.test(field)) return "SD";
    if (/audio/i.test(field)) return "audio";
    return "video";
  }

  // Duración en segundos de un "PT2314.93335S".
  function segundosDe(iso) {
    const m = String(iso || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/);
    if (!m) return 0;
    return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  }

  // Altura aproximada del video progresivo (el tag trae "640" o "720p").
  function altoDe(efg, quality) {
    const tag = String(efg?.vencode_tag || "");
    const m = tag.match(/(\d{3,4})p/);
    if (m) return Number(m[1]);
    if (/hd/i.test(quality)) return 720;
    if (/sd/i.test(quality)) return 360;
    return 0;
  }

  // Recorre el JSON de la página y devuelve las URLs descargables.
  function collect(pageHtml, pageUrl) {
    const items = [];
    const vistos = new Map(); // ruta sin query -> item
    const raw = String(pageHtml || "");
    const txt = unescapeJson(raw);
    const idBruto = videoId(pageUrl, txt);
    const id = /^\d{5,}$/.test(String(idBruto || "")) ? String(idBruto) : "";

    const agregar = (urlBruta, datos) => {
      if (!urlBruta) return;
      datos = datos || {};
      let url = unescapeJson(String(urlBruta)).trim();
      if (!/^https?:\/\//i.test(url)) return;
      url = sinRango(url.replace(/\\\//g, "/"));
      const limpia = url.split("#")[0];
      if (!MEDIA_RE.test(limpia) || NO_MEDIA_RE.test(limpia)) return;

      const efg = leerEfg(url);
      // En una página con varios videos (feed) solo sirve el que se está viendo.
      if (id && efg?.video_id && String(efg.video_id) !== String(id)) return;

      const clave = limpia.split("?")[0];
      const previo = vistos.get(clave);
      if (previo) {
        // El mismo archivo puede venir del MPD (con calidad) y de la red.
        if (datos.label && !previo.label) previo.label = datos.label;
        if (datos.height && !previo.height) previo.height = datos.height;
        if (datos.bandwidth && !previo.bandwidth) previo.bandwidth = datos.bandwidth;
        if (datos.conAudio) previo.conAudio = true;
        if (!previo.duration && datos.duration) previo.duration = datos.duration;
        return;
      }

      const tipo = datos.kind || tipoDe(url, efg);
      const item = { url, kind: tipo, duration: Number(datos.duration || efg?.duration_s || 0), ...datos };
      if (!item.label) {
        item.label = tipo === "audio" ? "audio" : tipo === "dash" ? "DASH" : "video";
      }
      vistos.set(clave, item);
      items.push(item);
    };

    // 1) progressive_urls: MP4 con audio, el que conviene para descargar.
    const reProg = /"progressive_url"\s*:\s*"((?:\\.|[^"\\])+)"/g;
    let m;
    while ((m = reProg.exec(raw))) {
      let url;
      try { url = JSON.parse('"' + m[1] + '"'); } catch { continue; }
      const cola = raw.slice(reProg.lastIndex, reProg.lastIndex + 600).replace(/\\"/g, '"');
      const calidad = (cola.match(/"quality"\s*:\s*"([^"]+)"/) || [])[1] || "";
      const efg = leerEfg(url);
      const br = Number((url.match(/[?&]bitrate=(\d+)/) || [])[1] || efg?.bitrate || 0);
      const alto = altoDe(efg, calidad);
      agregar(url, {
        kind: "progressive",
        conAudio: true,
        quality: calidad,
        height: alto,
        bandwidth: br,
        label: "MP4 con audio" + (alto ? " (" + alto + "p)" : calidad ? " (" + calidad + ")" : ""),
      });
    }

    // 2) MPD embebido: cada Representation ya es un mp4 completo (video o audio).
    const reMpd = /"manifest_xml"\s*:\s*"((?:\\.|[^"\\])*)"/g;
    while ((m = reMpd.exec(raw))) {
      let xml;
      try { xml = JSON.parse('"' + m[1] + '"'); } catch { continue; }
      const parsed = parseMpd(xml);
      for (const v of parsed.video) {
        agregar(v.url, {
          kind: "video",
          label: v.height ? v.height + "p" : "video",
          height: v.height,
          width: v.width,
          bandwidth: v.bandwidth,
          codecs: v.codecs,
          duration: parsed.duration,
        });
      }
      for (const a of parsed.audio) {
        agregar(a.url, {
          kind: "audio",
          label: "audio (DASH)",
          bandwidth: a.bandwidth,
          codecs: a.codecs,
          duration: parsed.duration,
        });
      }
    }

    // 3) Campos sueltos de páginas viejas (sin "src": metía JS y CSS).
    const fields = [
      "playable_url_quality_hd", "playable_url", "browser_native_hd_url",
      "browser_native_sd_url", "hd_src", "sd_src", "video_url",
    ];
    for (const f of fields) {
      const re = new RegExp('"' + f + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.){10,4000})"', "gi");
      while ((m = re.exec(txt))) {
        const v = unescapeJson(m[1]);
        if (!/fbcdn\.net/.test(v)) continue;
        agregar(v, { label: labelFrom(f) });
      }
    }

    // 4) Cualquier mp4/m4a/mpd de fbcdn que esté suelto en la página.
    const reSuelto = /https?:\/\/[a-z0-9.-]*fbcdn\.net\/[^"'\\\s<>]+?\.(?:mp4|m4a|mpd)(?:\?[^"'\\\s<>]*)?/gi;
    while ((m = reSuelto.exec(txt))) agregar(m[0], null);

    return { items, id: idBruto };
  }

  // MPD de Facebook: cada Representation apunta a un mp4 completo.
  function parseMpd(xml) {
    const out = { video: [], audio: [], duration: 0 };
    const texto = String(xml || "");
    out.duration = segundosDe((texto.match(/mediaPresentationDuration="([^"]+)"/i) || [])[1]);
    const sets = texto.split(/<AdaptationSet\b/i).slice(1);
    for (const set of sets) {
      const mime = (set.match(/mimeType\s*=\s*"([^"]+)"/i) || [])[1] || "";
      const esAudio = /audio/i.test(mime);
      const esVideo = /video/i.test(mime);
      if (!esAudio && !esVideo) continue;
      const reps = set.split(/<Representation\b/i).slice(1);
      for (const rep of reps) {
        const attrs = (rep.match(/^([^>]*)>/) || [])[1] || "";
        const bw = Number((attrs.match(/bandwidth\s*=\s*"(\d+)"/i) || [])[1] || 0);
        const height = Number((attrs.match(/(?:^|\s)height\s*=\s*"(\d+)"/i) || [])[1] || 0);
        const width = Number((attrs.match(/(?:^|\s)width\s*=\s*"(\d+)"/i) || [])[1] || 0);
        const codecs = (attrs.match(/codecs\s*=\s*"([^"]+)"/i) || [])[1] || "";
        const base = (rep.match(/<BaseURL>([^<]+)<\/BaseURL>/i) || [])[1];
        if (!base) continue;
        out[esAudio ? "audio" : "video"].push({
          url: base.trim().replace(/&amp;/g, "&"),
          bandwidth: bw,
          width,
          height,
          codecs,
        });
      }
    }
    out.video.sort((a, b) => b.bandwidth - a.bandwidth);
    out.audio.sort((a, b) => b.bandwidth - a.bandwidth);
    return out;
  }

  // Junta lo que vino del HTML con lo que vino de la red: limpia el rango,
  // descarta los otros videos del feed y ordena por calidad.
  function elegir(items, pageId, videoDur) {
    const out = { progressive: [], video: [], audio: [], all: [] };
    const vistos = new Map();
    const idPagina = /^\d{5,}$/.test(String(pageId || "")) ? String(pageId) : "";
    // La página trae el video que se ve y el reel siguiente. Se elige por
    // duración: el <video> en pantalla es la única medida confiable.
    const dur = Number(videoDur) || 0;
    const tolerancia = dur ? Math.max(2, dur * 0.02) : 0;
    const mismaDuracion = (d) => !dur || !d || Math.abs(d - dur) <= tolerancia;

    for (const it of items || []) {
      if (!it?.url) continue;
      const url = sinRango(it.url);
      const limpia = url.split("#")[0];
      if (!MEDIA_RE.test(limpia) || NO_MEDIA_RE.test(limpia)) continue;

      const efg = leerEfg(url);
      if (idPagina && efg?.video_id && String(efg.video_id) !== idPagina) continue;

      const duracion = Number(it.duration || efg?.duration_s || 0);
      if (!mismaDuracion(duracion)) continue;

      let kind = it.kind;
      if (kind !== "progressive" && kind !== "audio" && kind !== "video") {
        kind = tipoDe(url, efg);
      } else if (kind === "video" && /audio/i.test(efg?.vencode_tag || "")) {
        kind = "audio";
      }
      if (kind === "dash") continue; // el MPD ya viene desarmado en ítems

      const clave = limpia.split("?")[0];
      const previo = vistos.get(clave);
      if (previo) {
        // Se completa con lo que traiga la otra fuente (MPD o red).
        if (!previo.label && it.label) previo.label = it.label;
        if (!previo.height && it.height) previo.height = it.height;
        if (!previo.bandwidth && it.bandwidth) previo.bandwidth = it.bandwidth;
        if (kind === "progressive") previo.conAudio = true;
        continue;
      }

      const item = {
        url,
        kind,
        duration: duracion,
        label: it.label || (kind === "audio" ? "audio" : "video"),
        height: it.height || 0,
        bandwidth: it.bandwidth || Number(efg?.bitrate || 0),
        conAudio: kind === "progressive",
      };
      vistos.set(clave, item);
      out[kind === "progressive" ? "progressive" : kind].push(item);
      out.all.push(item);
    }

    const porCalidad = (a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0);
    out.progressive.sort(porCalidad);
    out.video.sort(porCalidad);
    out.audio.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    return out;
  }

  return { collect, parseMpd, unescapeJson, videoId, sinRango, leerEfg, tipoDe, elegir };
})();

if (typeof module !== "undefined" && module.exports) module.exports = DMFb;
