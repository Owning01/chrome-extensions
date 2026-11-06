/* Content script: escanea el DOM y reporta medios al background. */
(() => {
  "use strict";
  // Guardia: el popup puede re-inyectar este archivo en pestañas abiertas
  // antes de instalar. Sin esto los listeners y timers se duplican.
  if (window.__dmLoaded) return;
  window.__dmLoaded = true;

  const MEDIA_EXT = /\.(mp4|webm|mov|m4v|avi|mkv|m3u8|mpd|mp3|wav|ogg|oga|m4a|aac|flac|jpg|jpeg|png|webp|gif|avif|bmp|svg)(\?|#|$)/i;
  const MAX_ITEMS = 300;
  let lastSent = "";
  let fbCache = { at: 0, items: [] };
  let platCache = { at: 0, href: "", items: [] };

  // Facebook: el video no está en el DOM, viene en el JSON de la página.
  // Se cachea 30 s porque el HTML es gigante y el escaneo es caro.
  function facebookItems() {
    if (!/(^|\.)facebook\.com$|(^|\.)fb\.watch$/.test(location.hostname)) return [];
    if (fbCache.items.length && Date.now() - fbCache.at < 30000) return fbCache.items;
    try {
      const r = DMFb.collect(document.documentElement.innerHTML, location.href);
      fbCache = { at: Date.now(), items: r.items || [] };
    } catch {
      fbCache = { at: Date.now(), items: [] };
    }
    return fbCache.items;
  }

  // TikTok, Instagram, Twitch y Reddit guardan el video en el JSON de la
  // página, no en el DOM. Se lee el HTML una vez cada 20 s: es caro y no
  // cambia a cada rato.
  function platformItems() {
    if (typeof DMPlatforms === "undefined") return [];
    let plataforma = "otro";
    try {
      plataforma = DMPlatforms.detectPlatform(location.href);
    } catch {
      return [];
    }
    if (!/^(tiktok|instagram|twitch|reddit)$/.test(plataforma)) return [];
    if (platCache.items.length && platCache.href === location.href && Date.now() - platCache.at < 20000) {
      return platCache.items;
    }
    let html = "";
    try {
      html = document.documentElement.innerHTML || "";
    } catch {
      return [];
    }
    let parsed = null;
    try {
      if (plataforma === "tiktok") parsed = DMPlatforms.parseTikTokHtml(html);
      else if (plataforma === "instagram") parsed = DMPlatforms.parseInstagramHtml(html);
      else if (plataforma === "twitch") parsed = DMPlatforms.parseTwitchClipHtml(html);
      else if (plataforma === "reddit") parsed = DMPlatforms.parseRedditHtml(html);
    } catch {
      parsed = null;
    }
    const items = [];
    if (parsed && parsed.video && parsed.video.url) {
      items.push({
        url: parsed.video.url,
        type: "video",
        source: "plataforma",
        label: parsed.video.quality || "",
      });
    }
    platCache = { at: Date.now(), href: location.href, items };
    return items;
  }

  function absUrl(u) {
    if (!u || typeof u !== "string") return null;
    u = u.trim();
    if (!u || u.startsWith("javascript:") || u.startsWith("mailto:")) return null;
    try {
      const full = new URL(u, location.href).href;
      if (full.startsWith("http") || full.startsWith("blob:") || full.startsWith("data:")) return full;
      return null;
    } catch {
      return null;
    }
  }

  function pickSrcset(srcset) {
    if (!srcset) return null;
    try {
      const parts = srcset.split(",").map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
      return parts.length ? parts[parts.length - 1] : null; // el último suele ser el más grande
    } catch {
      return null;
    }
  }

  function dataAttrs(el, keys) {
    for (const k of keys) {
      const v = el.getAttribute(k);
      if (v && v.length > 4 && (v.startsWith("http") || v.startsWith("blob:") || v.startsWith("//"))) return v;
    }
    return null;
  }

  function scan() {
    const out = new Map(); // url -> item
    const push = (rawUrl, type, extra = {}) => {
      const url = absUrl(rawUrl);
      if (!url) return;
      if (url.startsWith("data:") && url.length > 400000) return; // data URL gigante: se omite
      if (out.has(url)) return;
      if (out.size >= MAX_ITEMS) return;
      out.set(url, { url, type, page: location.href, ...extra });
    };

    // 1. <video> + <source> dentro de video
    document.querySelectorAll("video").forEach((v) => {
      const src = v.currentSrc || v.src || v.querySelector("source[src]")?.src ||
        dataAttrs(v, ["data-src", "data-video-url", "data-hd", "data-sd", "data-url"]);
      if (src) {
        push(src, "video", {
          w: v.videoWidth || v.clientWidth || 0,
          h: v.videoHeight || v.clientHeight || 0,
          poster: absUrl(v.poster),
          source: "dom",
        });
      }
      if (v.poster) push(v.poster, "image", { source: "poster" });
    });

    // 2. <audio>
    document.querySelectorAll("audio").forEach((a) => {
      const src = a.currentSrc || a.src || a.querySelector("source[src]")?.src;
      if (src) push(src, "audio", { source: "dom" });
    });

    // 3. <img>, <picture> <source srcset>
    document.querySelectorAll("img").forEach((img) => {
      const raw = img.currentSrc || img.src ||
        pickSrcset(img.getAttribute("srcset")) ||
        dataAttrs(img, ["data-src", "data-original", "data-lazy-src", "data-srcset", "data-image", "data-full"]);
      if (raw) {
        push(raw, "image", {
          w: img.naturalWidth || img.clientWidth || 0,
          h: img.naturalHeight || img.clientHeight || 0,
          source: "dom",
        });
      }
      const ss = pickSrcset(img.getAttribute("data-srcset"));
      if (ss) push(ss, "image", { source: "srcset" });
    });
    document.querySelectorAll("picture source[srcset], picture source[src]").forEach((s) => {
      const raw = s.src || pickSrcset(s.getAttribute("srcset"));
      if (raw) push(raw, "image", { source: "picture" });
    });

    // 4. <source> suelto + <track> no, solo source con extensión de medios
    document.querySelectorAll("source[src]").forEach((s) => {
      if (MEDIA_EXT.test(s.src)) {
        const kind = /\.(mp3|wav|ogg|m4a|aac|flac)/i.test(s.src) ? "audio" : "video";
        push(s.src, kind, { source: "source" });
      }
    });

    // 5. Fondos inline (style="background-image: url(...)")
    document.querySelectorAll("[style*='background']").forEach((el) => {
      const m = el.style.backgroundImage?.match(/url\(["']?(.+?)["']?\)/);
      if (m) push(m[1], "image", { source: "bg" });
    });

    // 6. <style> embebido: urls de imagen/video
    document.querySelectorAll("style").forEach((st) => {
      const txt = st.textContent || "";
      const re = /url\(["']?(https?:[^)"']+|blob:[^)"']+)["']?\)/gi;
      let m;
      let n = 0;
      while ((m = re.exec(txt)) && n++ < 50) {
        push(m[1], MEDIA_EXT.test(m[1]) && /\.mp4|\.webm|\.mov/i.test(m[1]) ? "video" : "image", { source: "css" });
      }
    });

    // 7. Meta og:/twitter: (portada del sitio, útil en Instagram/X/Pinterest)
    document.querySelectorAll("meta[property='og:image'], meta[name='twitter:image']").forEach((m) => {
      if (m.content) push(m.content, "image", { source: "meta" });
    });
    document.querySelectorAll("meta[property='og:video'], meta[property='og:video:url']").forEach((m) => {
      if (m.content) push(m.content, "video", { source: "meta" });
    });
    document.querySelectorAll("link[rel='image_src']").forEach((l) => {
      if (l.href) push(l.href, "image", { source: "meta" });
    });

    // 8. Enlaces directos a archivos (<a href="....mp4">)
    document.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href");
      if (href && MEDIA_EXT.test(href)) {
        const kind = /\.(jpg|jpeg|png|webp|gif|avif|bmp|svg)/i.test(href) ? "image"
          : /\.(mp3|wav|ogg|m4a|aac|flac)/i.test(href) ? "audio" : "video";
        push(href, kind, { source: "link" });
      }
    });

    // 9. Medios embebidos en scripts/JSON (X video_info, IG video_url, TikTok playAddr).
    // En X el <video> es un blob MSE indescargable, pero la página incrusta el MP4
    // directo (video.twimg.com/...mp4). Sin esto no hay nada descargable.
    try {
      document.querySelectorAll("script:not([src])").forEach((st) => {
        const raw = st.textContent || "";
        if (raw.length < 50 || raw.length > 600000) return;
        if (!/twimg|video_url|playAddr|video_info|\.mp4|\.webm/i.test(raw)) return; // filtro rápido
        const txt = raw.replace(/\\\//g, "/").replace(/\\u0026/gi, "&");
        const re = /https?:\/\/[^\s"'<>\\]+\.(mp4|webm|mov|m4v|mp3|m4a|jpg|jpeg|png|webp)(\?[^\s"'<>\\]*)?/gi;
        let m;
        let n = 0;
        while ((m = re.exec(txt)) && n++ < 60) {
          const u = m[0];
          const kind = /\.(mp3|m4a)/i.test(u) ? "audio"
            : /\.(jpg|jpeg|png|webp)/i.test(u) ? "image" : "video";
          push(u, kind, { source: "embebido" });
        }
      });
    } catch {
      /* JSON raro: se ignora */
    }

    // 10. Recursos que el reproductor ya pidió (X carga el MP4 por fetch/range
    // y el <video> queda como blob MSE). performance es del documento y se lee
    // desde el content script sin problemas de CSP.
    try {
      const entries = performance.getEntriesByType("resource") || [];
      for (const e of entries) {
        const u = e.name || "";
        if (!u.startsWith("http")) continue;
        if (/\.m3u8(\?|#|$)/i.test(u)) {
          push(u, "video", { source: "player" });
        } else if (u.includes("twimg.com") ? MEDIA_EXT.test(u) : /\.(mp4|webm|mov|m4v|mp3|m4a)(\?|#|$)/i.test(u)) {
          const kind = /\.(mp3|m4a)/i.test(u) ? "audio"
            : /\.(jpg|jpeg|png|webp)/i.test(u) ? "image" : "video";
          const extra = { source: "player" };
          const sz = e.transferSize || e.encodedBodySize || 0;
          if (sz > 0) extra.size = sz;
          push(u, kind, extra);
        }
        if (out.size >= MAX_ITEMS) break;
      }
    } catch {
      /* sin performance: se ignora */
    }

    // 11. Facebook: el video sale del JSON de la página, no del DOM.
    for (const fb of facebookItems()) {
      const kind = fb.kind === "audio" ? "audio" : "video";
      push(fb.url, kind, { source: "facebook", label: fb.label });
    }

    // 12. Plataformas con el video en su JSON (TikTok, Instagram, Twitch, Reddit).
    for (const it of platformItems()) {
      push(it.url, "video", { source: it.source, label: it.label });
    }

    return [...out.values()];
  }

  function report(force = false) {
    try {
      const items = scan();
      const key = JSON.stringify(items.map((i) => i.url).sort());
      if (!force && key === lastSent) return;
      lastSent = key;
      try {
        // Estilo callback: vale aunque sendMessage no devuelva promesa
        chrome.runtime.sendMessage({ kind: "UPDATE_MEDIA", items }, () => { void chrome.runtime.lastError; });
      } catch {
        /* sin fondo: se ignora */
      }
    } catch {
      /* página sin acceso (chrome://, etc): se ignora */
    }
  }

  // Descarga de blob:/data: (el background no puede leerlos, se hace acá)
  async function downloadInPage(url, filename) {
    const res = await fetch(url);
    const blob = await res.blob();
    const obj = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = obj;
    a.download = filename || "archivo";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(obj), 10000);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.kind === "GET_MEDIA") {
      sendResponse({ items: scan() });
      return true;
    }
    if (msg?.kind === "GET_SITE_MEDIA") {
      // Lo que el widget y el popup necesitan de esta página.
      const info = window.__dmSiteInfo ? window.__dmSiteInfo() : { items: scan(), facebook: { items: [] } };
      sendResponse(info);
      return true;
    }
    if (msg?.kind === "DOWNLOAD_BLOB") {
      downloadInPage(msg.url, msg.filename).then(
        () => sendResponse({ ok: true }),
        (e) => sendResponse({ ok: false, error: String(e) })
      );
      return true;
    }
    return false;
  });

  // Re-escaneo: al cargar, con observer (debounce) y cada 3s para SPA (IG, TikTok, X)
  report(true);
  window.addEventListener("load", () => report(true));
  let t = null;
  new MutationObserver(() => {
    clearTimeout(t);
    t = setTimeout(() => report(false), 800);
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  setInterval(() => report(false), 3000);

  // El <video> que se está viendo: duración y tamaño. En Facebook el feed
  // precarga el reel siguiente, así que sin esto se baja el video de al lado.
  function videoEnPantalla() {
    try {
      const vids = [...document.querySelectorAll("video")];
      if (!vids.length) return null;
      const datos = vids.map((v) => {
        const r = v.getBoundingClientRect();
        const visible = r.width > 40 && r.height > 40 &&
          r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
        return { v, visible, area: visible ? r.width * r.height : 0, sonando: !v.paused && !v.ended };
      });
      const elegido = datos.find((d) => d.sonando && d.visible)
        || datos.filter((d) => d.visible).sort((a, b) => b.area - a.area)[0]
        || datos.sort((a, b) => b.area - a.area)[0];
      const v = elegido.v;
      const dur = Number.isFinite(v.duration) ? Number(v.duration.toFixed(2)) : 0;
      return { dur, w: v.videoWidth || 0, h: v.videoHeight || 0 };
    } catch {
      return null;
    }
  }

  // El widget vive en el mismo mundo aislado: usa estas funciones directo.
  window.__dmScan = scan;
  window.__dmSiteInfo = () => {
    let facebook = { items: [], id: null };
    if (/(^|\.)facebook\.com$|(^|\.)fb\.watch$/.test(location.hostname)) {
      try {
        facebook = DMFb.collect(document.documentElement.innerHTML, location.href);
      } catch { /* página sin JSON de Facebook */ }
    }
    const og = document.querySelector('meta[property="og:title"]');
    return {
      items: scan(),
      facebook,
      video: videoEnPantalla(),
      url: location.href,
      title: (og && og.content) || document.title,
    };
  };
})();
