/* Helpers puros de plataformas y HLS. Sin DOM ni chrome.*: se prueban con node.
   Lo usan el background, el documento fuera de pantalla y el content script. */
"use strict";

var DMPlatforms = (function () {
  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      return "";
    }
  }

  function detectPlatform(url) {
    const h = hostOf(url);
    if (!h) return "otro";
    if (h === "youtu.be" || /(^|\.)youtube(-nocookie)?\.com$/.test(h)) return "youtube";
    if (h === "fb.watch" || h === "fb.com" || /(^|\.)facebook\.com$/.test(h)) return "facebook";
    if (h === "x.com" || h === "twitter.com" || /(^|\.)twitter\.com$/.test(h)) return "x";
    if (/(^|\.)vimeo\.com$/.test(h)) return "vimeo";
    if (h === "redd.it" || /(^|\.)reddit\.com$/.test(h)) return "reddit";
    if (h === "dai.ly" || /(^|\.)dailymotion\.com$/.test(h)) return "dailymotion";
    if (/(^|\.)tiktok\.com$/.test(h)) return "tiktok";
    if (/(^|\.)instagram\.com$/.test(h)) return "instagram";
    if (/(^|\.)twitch\.tv$/.test(h)) return "twitch";
    return "otro";
  }

  const NOMBRES = {
    youtube: "YouTube",
    facebook: "Facebook",
    x: "X",
    vimeo: "Vimeo",
    reddit: "Reddit",
    dailymotion: "Dailymotion",
    tiktok: "TikTok",
    instagram: "Instagram",
    twitch: "Twitch",
    otro: "Esta página",
  };

  // ---------- IDs de cada sitio ----------
  function youtubeId(url) {
    try {
      const u = new URL(url);
      if (u.hostname.replace(/^www\./, "") === "youtu.be") {
        return u.pathname.split("/")[1] || null;
      }
      const v = u.searchParams.get("v");
      if (v) return v;
      const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{6,})/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  const X_POST_RE = /^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/i;

  function parseXPostUrl(url) {
    const m = (url || "").match(X_POST_RE);
    return m ? { user: m[3], id: m[4] } : null;
  }

  function vimeoId(url) {
    if (detectPlatform(url) !== "vimeo") return null;
    try {
      const m = new URL(url).pathname.match(/\/(?:video\/)?(\d{5,})/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function redditId(url) {
    if (detectPlatform(url) !== "reddit") return null;
    try {
      const u = new URL(url);
      const m = u.pathname.match(/\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)/i);
      if (m) return m[1];
      if (u.hostname.replace(/^www\./, "") === "redd.it") {
        return u.pathname.split("/")[1] || null;
      }
    } catch { /* URL rara */ }
    return null;
  }

  function dailymotionId(url) {
    if (detectPlatform(url) !== "dailymotion") return null;
    try {
      const u = new URL(url);
      if (u.hostname.replace(/^www\./, "") === "dai.ly") {
        return u.pathname.split("/")[1] || null;
      }
      const m = u.pathname.match(/\/video\/([a-z0-9]+)/i) || u.pathname.match(/\/embed\/video\/([a-z0-9]+)/i);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function tiktokId(url) {
    if (detectPlatform(url) !== "tiktok") return null;
    try {
      const m = new URL(url).pathname.match(/\/video\/(\d+)/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function instagramShortcode(url) {
    if (detectPlatform(url) !== "instagram") return null;
    try {
      const m = new URL(url).pathname.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function twitchClipSlug(url) {
    if (detectPlatform(url) !== "twitch") return null;
    try {
      const u = new URL(url);
      if (u.hostname.replace(/^www\./, "") === "clips.twitch.tv") {
        return u.pathname.split("/")[1] || null;
      }
      const m = u.pathname.match(/\/clip\/([A-Za-z0-9_-]+)/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  // ---------- limpieza ----------
  function unescapeJson(txt) {
    return String(txt || "")
      .replace(/\\\//g, "/")
      .replace(/\\u0026/gi, "&")
      .replace(/\\u0025/gi, "%")
      .replace(/\\u003d/gi, "=")
      .replace(/\\u003f/gi, "?")
      .replace(/\\"/g, '"')
      .replace(/&amp;/g, "&");
  }

  function safeUrl(u) {
    const s = unescapeJson(u || "").trim();
    if (!/^https?:\/\//i.test(s)) return null;
    return s;
  }

  function num(v) {
    return Number(v) || 0;
  }

  // ---------- X ----------
  function parseFixTweet(data) {
    if (!data || data.code !== 200 || !data.tweet) {
      throw new Error((data && data.message) || "post no disponible");
    }
    const media = data.tweet.media || {};
    const vids = (media.videos || []).filter((v) => v && safeUrl(v.url) && /\.mp4(\?|#|$)/i.test(v.url));
    vids.sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
    const photos = (media.photos || []).map((p) => p && safeUrl(p.url)).filter(Boolean);
    return {
      video: vids[0] ? {
        url: vids[0].url,
        quality: vids[0].width ? vids[0].width + "×" + vids[0].height : "MP4",
        kind: "mp4",
        poster: vids[0].thumbnail_url || "",
      } : null,
      photos,
      text: data.tweet.text || "",
    };
  }

  // ---------- Vimeo ----------
  function parseVimeoConfig(j) {
    const v = (j && j.video) || {};
    const files = (j && j.files) || {};
    let prog = (files.progressive || []).filter((f) => f && safeUrl(f.url));
    if (!prog.length && j && j.request && j.request.files) {
      prog = (j.request.files.progressive || []).filter((f) => f && safeUrl(f.url));
    }
    prog.sort((a, b) => num(b.height) - num(a.height) || num(b.width) - num(a.width));
    const best = prog[0] || null;

    let hls = null;
    const h = files.hls || (j && j.request && j.request.files && j.request.files.hls) || null;
    if (h && h.cdns) {
      const cdn = h.default_cdn || Object.keys(h.cdns)[0];
      hls = safeUrl(h.cdns[cdn] && h.cdns[cdn].url);
    }
    return {
      title: v.title || "",
      duration: num(v.duration),
      video: best
        ? { url: best.url, quality: best.quality || (best.height ? best.height + "p" : "MP4"), kind: "mp4" }
        : hls
          ? { url: hls, quality: "HLS", kind: "hls" }
          : null,
    };
  }

  // ---------- Reddit ----------
  function parseRedditJson(j) {
    const post = j && j[0] && j[0].data && j[0].data.children && j[0].data.children[0] && j[0].data.children[0].data;
    if (!post) throw new Error("Reddit no devolvió el post");
    const rv = (post.secure_media && post.secure_media.reddit_video) ||
      (post.media && post.media.reddit_video) ||
      (post.preview && post.preview.reddit_video_preview) || null;
    let video = null;
    if (rv) {
      const url = safeUrl(rv.fallback_url) || safeUrl(rv.hls_url);
      if (url) {
        video = {
          url,
          quality: rv.height ? rv.height + "p" : "MP4",
          kind: /\.m3u8(\?|#|$)/i.test(url) ? "hls" : "mp4",
        };
      }
    }
    return { title: post.title || "", duration: num(rv && rv.duration), video };
  }

  // ---------- Dailymotion ----------
  function parseDailymotionMetadata(j) {
    if (j && j.error) throw new Error("Dailymotion: " + (j.error.message || "video no disponible"));
    const auto = (j && j.qualities && j.qualities.auto) || [];
    const hls = auto.find((q) => q && /mpegurl/i.test(q.type || "") && safeUrl(q.url));
    const mp4 = auto.find((q) => q && /mp4/i.test(q.type || "") && safeUrl(q.url));
    const url = mp4 ? mp4.url : hls ? hls.url : null;
    return {
      title: (j && j.title) || "",
      duration: num(j && j.duration),
      video: url
        ? {
            url,
            quality: mp4 ? (mp4.height ? mp4.height + "p" : "MP4") : "HLS",
            kind: mp4 ? "mp4" : "hls",
          }
        : null,
    };
  }

  // ---------- TikTok ----------
  function parseTikTokHtml(html) {
    const txt = String(html || "");
    let item = null;

    let m = txt.match(/<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i);
    if (m) {
      try {
        const j = JSON.parse(m[1]);
        const scope = j.__DEFAULT_SCOPE__ || j;
        const detail = scope["webapp.video-detail"];
        item = detail && detail.itemInfo && detail.itemInfo.itemStruct;
      } catch { /* JSON roto: se prueba el Plan B */ }
    }

    if (!item) {
      m = txt.match(/<script[^>]*id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/i);
      if (m) {
        try {
          const j = JSON.parse(m[1]);
          const keys = Object.keys(j.ItemModule || {});
          item = keys.length ? j.ItemModule[keys[0]] : null;
        } catch { /* JSON roto */ }
      }
    }

    if (!item) {
      const p = txt.match(/"playAddr"\s*:\s*"((?:[^"\\]|\\.)+)"/);
      const d = txt.match(/"downloadAddr"\s*:\s*"((?:[^"\\]|\\.)+)"/);
      const raw = p ? p[1] : d ? d[1] : null;
      if (raw) {
        return {
          title: "",
          video: { url: unescapeJson(raw), quality: "MP4", kind: "mp4" },
        };
      }
      return { title: "", video: null };
    }

    const video = item.video || {};
    const bitrates = Array.isArray(video.bitrateInfo) ? video.bitrateInfo.slice() : [];
    bitrates.sort((a, b) => num(b.Bitrate) - num(a.Bitrate) || num(b.PlayAddr && b.PlayAddr.Width) - num(a.PlayAddr && a.PlayAddr.Width));
    let url = null;
    for (const b of bitrates) {
      const list = (b.PlayAddr && b.PlayAddr.UrlList) || [];
      url = safeUrl(list[0]) || safeUrl(b.PlayAddr && b.PlayAddr.Url);
      if (url) break;
    }
    url = url || safeUrl(video.playAddr) || safeUrl(video.downloadAddr);
    return {
      title: item.desc || "",
      video: url
        ? {
            url,
            quality: video.height ? video.height + "p" : "MP4",
            kind: "mp4",
            poster: safeUrl(video.cover || video.originCover) || "",
          }
        : null,
    };
  }

  // ---------- Instagram ----------
  function parseInstagramHtml(html) {
    const txt = String(html || "");
    const found = [];

    const blocks = txt.match(/"video_versions"\s*:\s*\[[\s\S]*?\]/g) || [];
    for (const block of blocks) {
      const objs = block.match(/\{[^{}]*\}/g) || [];
      for (const obj of objs) {
        const u = obj.match(/"url"\s*:\s*"([^"]+)"/);
        if (!u) continue;
        const url = safeUrl(unescapeJson(u[1]));
        if (!url) continue;
        found.push({
          url,
          w: num((obj.match(/"width"\s*:\s*(\d+)/) || [])[1]),
          h: num((obj.match(/"height"\s*:\s*(\d+)/) || [])[1]),
        });
      }
    }

    if (!found.length) {
      const re = /"(?:video_url|playable_url|contentUrl)"\s*:\s*"([^"]+\.mp4[^"]*)"/g;
      let m;
      while ((m = re.exec(txt))) {
        const url = safeUrl(unescapeJson(m[1]));
        if (url) found.push({ url, w: 0, h: 0 });
      }
    }

    found.sort((a, b) => (b.w * b.h) - (a.w * a.h));
    const best = found[0] || null;
    const t = txt.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i) ||
      txt.match(/"caption"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    return {
      title: t ? unescapeJson(t[1]).slice(0, 140) : "",
      video: best
        ? {
            url: best.url,
            quality: best.h ? best.h + "p" : "MP4",
            kind: "mp4",
          }
        : null,
    };
  }

  // ---------- Twitch (clips) ----------
  function parseTwitchClipHtml(html) {
    const txt = String(html || "");
    let quals = [];
    const m = txt.match(/"videoQualities"\s*:\s*(\[[\s\S]*?\])\s*,\s*"/);
    if (m) {
      try {
        quals = JSON.parse(m[1]);
      } catch { /* JSON roto */ }
    }
    if (!quals.length) {
      const re = /"src"\s*:\s*"(https:[^"]+\.m3u8[^"]*)"/g;
      let x;
      while ((x = re.exec(txt))) {
        const u = safeUrl(unescapeJson(x[1]));
        if (u) quals.push({ quality: "HLS", src: u });
      }
    }
    quals = quals.filter((q) => q && safeUrl(q.src));
    quals.sort((a, b) => parseInt(b.quality, 10) - parseInt(a.quality, 10));
    const best = quals[0] || null;
    const t = txt.match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    return {
      title: t ? unescapeJson(t[1]).slice(0, 140) : "",
      video: best ? { url: best.src, quality: best.quality || "HLS", kind: "hls" } : null,
    };
  }

  // ---------- Reddit en el HTML de la página ----------
  function parseRedditHtml(html) {
    const txt = String(html || "");
    const f = txt.match(/"fallback_url"\s*:\s*"((?:[^"\\]|\\.)+)"/);
    const h = txt.match(/"hls_url"\s*:\s*"((?:[^"\\]|\\.)+)"/);
    const url = safeUrl(f ? f[1] : h ? h[1] : null);
    const t = txt.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
    return {
      title: t ? unescapeJson(t[1]).slice(0, 140) : "",
      video: url
        ? {
            url,
            quality: /\.m3u8(\?|#|$)/i.test(url) ? "HLS" : "MP4",
            kind: /\.m3u8(\?|#|$)/i.test(url) ? "hls" : "mp4",
          }
        : null,
    };
  }

  // ---------- elegir el mejor de una lista capturada ----------
  function isDirectMp4(u) {
    return /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(u || "");
  }

  function isHls(u) {
    return /\.m3u8(\?|#|$)/i.test(u || "");
  }

  function isDash(u) {
    return /\.mpd(\?|#|$)/i.test(u || "");
  }

  function pickBest(items) {
    const list = (items || []).filter((it) => it && typeof it.url === "string" && /^https?:/i.test(it.url));
    const peso = { "x-post": 9, dom: 8, player: 6, embebido: 5, plataforma: 5, meta: 3, red: 2 };

    function puntaje(it) {
      const src = peso[it.source] || 1;
      const area = num(it.w) * num(it.h);
      return src * 1e9 + num(it.size) + area * 100;
    }

    const direct = list.filter((it) => isDirectMp4(it.url) && !isHls(it.url) && !isDash(it.url));
    direct.sort((a, b) => puntaje(b) - puntaje(a));

    const hls = list.filter((it) => isHls(it.url));
    hls.sort((a, b) => puntaje(b) - puntaje(a));

    return {
      video: direct[0] || null,
      hls: hls[0] || null,
      count: list.length,
      list,
    };
  }

  // ---------- HLS ----------
  function attrs(line) {
    const out = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(line))) {
      let v = m[2].trim();
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      out[m[1]] = v;
    }
    return out;
  }

  function absUrl(u, base) {
    try {
      return new URL(u, base).href;
    } catch {
      return null;
    }
  }

  function esMasterHls(text) {
    return /#EXT-X-STREAM-INF:/i.test(String(text || ""));
  }

  function parseHlsMaster(text, baseUrl) {
    const lines = String(text || "").split(/\r?\n/);
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!/^#EXT-X-STREAM-INF:/i.test(line)) continue;
      const a = attrs(line);
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith("#"))) j++;
      const url = absUrl(lines[j] ? lines[j].trim() : "", baseUrl);
      if (!url) continue;
      let w = 0;
      let h = 0;
      const res = (a.RESOLUTION || "").match(/(\d+)x(\d+)/);
      if (res) {
        w = Number(res[1]);
        h = Number(res[2]);
      }
      variants.push({ url, bandwidth: num(a.BANDWIDTH), width: w, height: h, codecs: a.CODECS || "" });
    }
    return variants;
  }

  // Devuelve segmentos con su clave (puede cambiar a mitad del stream).
  function parseHlsMedia(text, baseUrl) {
    const lines = String(text || "").split(/\r?\n/);
    const segments = [];
    let map = null;
    let endlist = false;
    let mediaSequence = 0;
    let key = null;
    let duration = 0;
    let esperandoDuracion = 0;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/^#EXT-X-MEDIA-SEQUENCE:/i.test(line)) {
        mediaSequence = num(line.split(":")[1]);
        continue;
      }
      if (/^#EXT-X-MAP:/i.test(line)) {
        const a = attrs(line.slice(line.indexOf(":") + 1));
        map = absUrl(a.URI || "", baseUrl);
        continue;
      }
      if (/^#EXT-X-KEY:/i.test(line)) {
        const a = attrs(line.slice(line.indexOf(":") + 1));
        key = {
          method: (a.METHOD || "").toUpperCase(),
          uri: a.URI ? absUrl(a.URI, baseUrl) : null,
          iv: a.IV || null,
          keyformat: a.KEYFORMAT || "identity",
        };
        continue;
      }
      if (/^#EXT-X-ENDLIST/i.test(line)) {
        endlist = true;
        continue;
      }
      if (/^#EXTINF:/i.test(line)) {
        esperandoDuracion = parseFloat(line.slice(line.indexOf(":") + 1)) || 0;
        continue;
      }
      if (line.startsWith("#")) continue;

      const url = absUrl(line, baseUrl);
      if (!url) continue;
      const seq = mediaSequence + segments.length;
      segments.push({ url, key, seq, duration: esperandoDuracion });
      duration += esperandoDuracion;
      esperandoDuracion = 0;
    }

    const ext = (segments[0] ? segments[0].url.split("?")[0].match(/\.([a-z0-9]{2,5})$/i) : null);
    const isFmp4 = !!map || (ext && /^(m4s|mp4|m4a)$/i.test(ext[1]));
    return { segments, map, endlist, isFmp4, duration, mediaSequence };
  }

  return {
    hostOf,
    detectPlatform,
    NOMBRES,
    youtubeId,
    parseXPostUrl,
    vimeoId,
    redditId,
    dailymotionId,
    tiktokId,
    instagramShortcode,
    twitchClipSlug,
    unescapeJson,
    parseFixTweet,
    parseVimeoConfig,
    parseRedditJson,
    parseDailymotionMetadata,
    parseTikTokHtml,
    parseInstagramHtml,
    parseTwitchClipHtml,
    parseRedditHtml,
    pickBest,
    attrs,
    absUrl,
    esMasterHls,
    parseHlsMaster,
    parseHlsMedia,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = DMPlatforms;
