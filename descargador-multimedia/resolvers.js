/* Resuelve el mejor video de una página. Usa las APIs públicas de cada sitio
   cuando existen y, si fallan, cae a los medios ya capturados por la red.
   Necesita fetch y host_permissions; corre en el service worker. */
"use strict";

var DMResolve = (function () {
  const P = typeof DMPlatforms !== "undefined"
    ? DMPlatforms
    : (typeof require === "function" ? require("./platforms.js") : null);

  const UA_ACEPTAR = "application/json, text/plain, */*";

  async function texto(url, opts) {
    const res = await fetch(url, {
      credentials: "include",
      redirect: "follow",
      ...(opts || {}),
      headers: {
        Accept: (opts && opts.accept) || UA_ACEPTAR,
        ...((opts && opts.headers) || {}),
      },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.text();
  }

  async function json(url, opts) {
    const t = await texto(url, { ...(opts || {}), accept: "application/json" });
    try {
      return JSON.parse(t);
    } catch {
      throw new Error("respuesta no JSON");
    }
  }

  function limpiarTitulo(t, max = 110) {
    return String(t || "").replace(/\s+/g, " ").trim().slice(0, max);
  }

  function armar(platform, title, video, extra) {
    const e = extra || {};
    const mp3 = e.mp3 !== undefined
      ? e.mp3
      : video && video.kind === "mp4"
        ? { url: video.url, fromVideo: true }
        : null;
    const sources = (e.sources || []).filter((i) => i && i.url).slice(0, 12);
    return {
      ok: !!(video || mp3),
      platform,
      platformName: P.NOMBRES[platform] || platform,
      title: limpiarTitulo(title || e.fallbackTitle || ""),
      video,
      mp3,
      poster: e.poster || (video && video.poster) || "",
      duration: Number(e.duration) || 0,
      note: e.note || "",
      error: e.error || "",
      sources,
      count: Number(e.count) || sources.length,
    };
  }

  function generico(items, url, title, platform, nota) {
    const best = P.pickBest(items || []);
    let video = null;
    let note = nota || "";
    if (best.video) {
      video = {
        url: best.video.url,
        quality: best.video.w && best.video.h ? best.video.w + "×" + best.video.h : "MP4",
        kind: "mp4",
        poster: best.video.poster || "",
      };
    } else if (best.hls) {
      video = { url: best.hls.url, quality: "HLS", kind: "hls" };
      note = note || "El video va por HLS: se descarga entero y se guarda como .ts (se abre con VLC).";
    } else {
      const dash = (best.list || []).find((i) => /\.mpd(\?|#|$)/i.test(i.url));
      if (dash) note = note || "Esta página usa DASH con audio y video separados. Probá el MP4 capturado o el botón MP3 del audio.";
    }

    const sources = (best.list || [])
      .filter((i) => /video|audio/i.test(i.type || "") || /\.(mp4|webm|mov|m4v|m3u8|mp3|m4a)(\?|#|$)/i.test(i.url))
      .slice(0, 12);

    return armar(platform || "otro", title || "", video, {
      note,
      sources,
      count: best.count,
      error: video ? "" : (nota ? "" : "No encontré un video descargable. Reproducí el video y reintentá."),
      fallbackTitle: P.hostOf(url),
    });
  }

  async function vimeo(url) {
    const id = P.vimeoId(url);
    if (!id) throw new Error("no encontré el ID de Vimeo");
    const j = await json("https://player.vimeo.com/video/" + id + "/config");
    const parsed = P.parseVimeoConfig(j);
    if (!parsed.video) throw new Error("Vimeo no dio un archivo para este video");
    return { data: parsed, extra: { duration: parsed.duration } };
  }

  async function reddit(url) {
    const id = P.redditId(url);
    if (!id) throw new Error("no encontré el ID de Reddit");
    let j;
    try {
      j = await json("https://www.reddit.com/comments/" + id + ".json?raw_json=1&limit=1");
    } catch {
      j = await json("https://old.reddit.com/comments/" + id + ".json?raw_json=1&limit=1");
    }
    const parsed = P.parseRedditJson(j);
    if (!parsed.video) throw new Error("el post de Reddit no trae video");
    return { data: parsed, extra: { duration: parsed.duration } };
  }

  async function dailymotion(url) {
    const id = P.dailymotionId(url);
    if (!id) throw new Error("no encontré el ID de Dailymotion");
    const j = await json("https://www.dailymotion.com/player/metadata/video/" + encodeURIComponent(id));
    const parsed = P.parseDailymotionMetadata(j);
    if (!parsed.video) throw new Error("Dailymotion no dio un archivo para este video");
    return { data: parsed, extra: { duration: parsed.duration } };
  }

  async function tiktok(url) {
    const t = await texto(url, { accept: "text/html,application/xhtml+xml" });
    const parsed = P.parseTikTokHtml(t);
    if (!parsed.video) throw new Error("TikTok pidió verificación o no mostró el video");
    return { data: parsed, extra: {} };
  }

  async function instagram(url) {
    const code = P.instagramShortcode(url);
    if (!code) throw new Error("no encontré el código del post");
    let tipo = "p";
    try {
      const m = new URL(url).pathname.match(/\/(reel|reels|tv)\//);
      tipo = m ? m[1] : "p";
    } catch { /* se usa p */ }

    // El embed público suele traer el MP4 sin pedir sesión.
    const embeds = [
      "https://www.instagram.com/" + tipo + "/" + code + "/embed/captioned/",
      url,
    ];
    let ultimo = null;
    for (const u of embeds) {
      try {
        const t = await texto(u, { accept: "text/html,application/xhtml+xml" });
        const parsed = P.parseInstagramHtml(t);
        if (parsed.video) return { data: parsed, extra: {} };
        ultimo = parsed;
      } catch (e) {
        ultimo = { video: null, title: "" };
      }
    }
    throw new Error("Instagram no mostró el video" + (ultimo ? "" : ""));
  }

  async function twitch(url) {
    const slug = P.twitchClipSlug(url);
    if (!slug) throw new Error("solo los clips públicos de Twitch");
    const t = await texto(url, { accept: "text/html,application/xhtml+xml" });
    const parsed = P.parseTwitchClipHtml(t);
    if (!parsed.video) throw new Error("Twitch no mostró el clip");
    return { data: parsed, extra: {} };
  }

  async function x(url, items) {
    const info = P.parseXPostUrl(url);
    if (!info) throw new Error("no encontré el post de X");
    const j = await json("https://api.fxtwitter.com/" + info.user + "/status/" + info.id);
    const parsed = P.parseFixTweet(j);
    if (!parsed.video) throw new Error("el post no trae video");
    return {
      data: { title: parsed.text, video: parsed.video },
      extra: {
        poster: parsed.video.poster,
        note: parsed.photos.length ? "El post también tiene " + parsed.photos.length + " foto(s)." : "",
      },
    };
  }

  // Punto de entrada: decide por plataforma y nunca deja la UI sin respuesta.
  async function resolver(url, opts) {
    const o = opts || {};
    const platform = P.detectPlatform(url);
    const items = o.items || [];
    const baseTitle = o.title || "";
    const fallbackTitle = P.hostOf(url);

    try {
      let r = null;
      if (platform === "x") r = await x(url, items);
      else if (platform === "vimeo") r = await vimeo(url);
      else if (platform === "reddit") r = await reddit(url);
      else if (platform === "dailymotion") r = await dailymotion(url);
      else if (platform === "tiktok") r = await tiktok(url);
      else if (platform === "instagram") r = await instagram(url);
      else if (platform === "twitch") r = await twitch(url);

      if (r) {
        const data = r.data;
        return armar(platform, data.title || baseTitle || fallbackTitle, data.video, {
          ...(r.extra || {}),
          sources: items,
          count: items.length,
          fallbackTitle,
        });
      }
      return generico(items, url, baseTitle || fallbackTitle, platform);
    } catch (e) {
      const msg = String((e && e.message) || e);
      const g = generico(items, url, baseTitle || fallbackTitle, platform, "No pude leer " + (P.NOMBRES[platform] || "la página") + ": " + msg + ".");
      return g;
    }
  }

  return {
    resolver,
    texto,
    json,
    generico,
    vimeo,
    reddit,
    dailymotion,
    tiktok,
    instagram,
    twitch,
    x,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = DMResolve;
