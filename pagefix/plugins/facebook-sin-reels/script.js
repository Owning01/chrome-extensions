// PageFix — Facebook: sin Reels y sin publicidad.
// Oculta el menú Reels, el carrusel de reels del feed, los posts de reels y
// los anuncios con etiqueta Publicidad/Patrocinado. Vuelve al inicio cuando
// se abre un /reel/. Corre como plugin (content script), sin user scripts.

(() => {
  if (window.__pfFbClean) return;
  window.__pfFbClean = true;

  const REEL = 'a[href*="/reel/"], a[href*="/reels/"]';
  const AD_LABEL = /^(publicidad|patrocinado|sponsored|anuncio)$/i;
  const AD_IN_LABEL = /\b(publicidad|patrocinado|sponsored)\b/i;
  // Facebook antepone espacios de ancho cero a la etiqueta.
  const cleanLabel = (value) =>
    String(value || "")
      .replace(/[\u200b-\u200d\ufeff]/g, "")
      .trim();

  // La etiqueta puede venir con separadores: "Publicidad ·", "Patrocinado -".
  const isAdLabel = (value) =>
    AD_LABEL.test(cleanLabel(value).replace(/[\s·•|\-–—]+$/, ""));
  const isComment = (node) =>
    /^(comentario|comment)/i.test(cleanLabel(node.getAttribute("aria-label")));
  const seen = new WeakSet();
  let pending = false;

  // Un reel abierto por link directo vuelve al inicio.
  if (/^\/reels?\//.test(location.pathname)) {
    location.replace("https://www.facebook.com/");
    return;
  }

  const metrics = () => ({
    articles: [...document.querySelectorAll('[role="article"]')].filter(
      (node) => node.getBoundingClientRect().height > 0,
    ).length,
    main: (document.querySelector('[role="main"]') || {
      getBoundingClientRect: () => ({ height: 0 }),
    }).getBoundingClientRect().height,
  });

  // Publicacion de reel: oculta el post solo si el link esta en el propio post.
  // Si el link vive dentro de un comentario, no se toca nada.
  function hideReelPost(link) {
    const article = link.closest('[role="article"]');
    if (!article) return;
    if (isComment(article)) return;
    const nested = [...article.querySelectorAll('[role="article"]')];
    if (nested.some((node) => node !== article && node.contains(link))) return;
    article.classList.add("pf-fb-hide");
  }

  // Carrusel "Reels y videos cortos": oculta la tarjeta entera y verifica que
  // el feed no se haya ido con ella. Si se rompe, deshace.
  function hideReelCard(link) {
    let node = link;
    let pick = null;
    for (let i = 0; i < 9 && node && node.parentElement; i += 1) {
      node = node.parentElement;
      if (node.closest('[role="navigation"]')) return;
      if (node.querySelector('[role="article"]')) break;
      const rect = node.getBoundingClientRect();
      const text = (node.innerText || "").replace(/\s+/g, " ").trim();
      if (rect.height > 90 && rect.height < 800 && /^reels?\b/i.test(text)) pick = node;
      if (rect.height > 900) break;
    }
    if (!pick) return;

    const before = metrics();
    pick.classList.add("pf-fb-hide");
    const after = metrics();
    const broke =
      after.articles < before.articles ||
      (before.main > 600 && after.main < before.main * 0.7);
    if (broke) pick.classList.remove("pf-fb-hide");
  }

  // Oculta la tarjeta que contiene el nodo: post del feed, ficha de
  // Marketplace o bloque del panel derecho.
  function hideCardFor(node) {
    const article = node.closest('[role="article"]');
    if (article) {
      // Un comentario es role=article: no se oculta nunca por etiqueta.
      if (isComment(article)) return true;
      article.classList.add("pf-fb-hide");
      return true;
    }

    // La ficha es el propio nodo (aria-label en la tarjeta o en el link).
    const selfItems = node.querySelectorAll
      ? node.querySelectorAll('a[href*="/marketplace/item/"]').length
      : 0;
    const selfRect = node.getBoundingClientRect();
    if (selfItems === 1 && selfRect.height >= 120 && selfRect.height <= 800) {
      const cell = node.closest('[role="gridcell"]') || node;
      cell.classList.add("pf-fb-hide");
      return true;
    }

    let current = node;
    for (let i = 0; i < 10 && current && current.parentElement; i += 1) {
      current = current.parentElement;
      if (current === document.body) break;
      const items = current.querySelectorAll('a[href*="/marketplace/item/"]').length;
      if (items > 1) break;
      const rect = current.getBoundingClientRect();
      if (items === 1 && rect.height >= 150 && rect.height <= 700) {
        current.classList.add("pf-fb-hide");
        return true;
      }
    }

    // Bloque "Publicidad" de la columna derecha: contenedor chico con título,
    // imagen o video del anuncio.
    let rail = node;
    for (let i = 0; i < 12 && rail && rail.parentElement; i += 1) {
      rail = rail.parentElement;
      if (rail === document.body) break;
      const rect = rail.getBoundingClientRect();
      if (rect.height < 120) continue;
      if (rect.height > 700) break;
      const text = (rail.innerText || "").trim();
      if (text.length && text.length < 400 && rail.querySelector("img, video, svg")) {
        rail.classList.add("pf-fb-hide");
        return true;
      }
      break;
    }

    return false;
  }

  // Anuncios: etiqueta visible y también aria-label del anuncio.
  function hideAds() {
    document
      .querySelectorAll(
        '[role="main"] span, [role="main"] div, [role="complementary"] span',
      )
      .forEach((label) => {
        if (label.childElementCount) return;
        if (!isAdLabel(label.textContent)) return;
        hideCardFor(label);
      });

    document.querySelectorAll('[role="main"] [aria-label]').forEach((node) => {
      const text = cleanLabel(node.getAttribute("aria-label"));
      if (!text || !AD_IN_LABEL.test(text)) return;
      hideCardFor(node);
    });
  }

  // Panel derecho vacio: se oculta y el contenido queda centrado.
  function markEmptyRail() {
    document.querySelectorAll('div[role="complementary"]').forEach((rail) => {
      if (rail.classList.contains("pf-fb-rail-empty")) return;
      // innerText, no textContent: el panel puede tener anuncios en el DOM
      // que no se pintan. Si no se ve nada, la columna esta vacia.
      if ((rail.innerText || "").trim() !== "") return;
      const row = rail.parentElement;
      if (!row) return;
      if (!row.querySelector(':scope > div[role="main"]')) return;
      rail.classList.add("pf-fb-rail-empty");
      row.classList.add("pf-fb-centered");
    });
  }

  function scan() {
    pending = false;
    markEmptyRail();
    document.querySelectorAll(REEL).forEach((link) => {
      if (seen.has(link)) return;
      if (link.closest('[role="navigation"]')) {
        seen.add(link);
        return;
      }
      if (link.getBoundingClientRect().height < 40) return;
      seen.add(link);
      hideReelPost(link);
      hideReelCard(link);
    });
    hideAds();
  }

  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(scan, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });

  scan();
})();
