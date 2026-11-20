/**
 * Modo Oscuro, content script.
 *
 * Corre en document_start, solo en el frame superior. Lee los ajustes, arma el
 * CSS del sitio y lo mantiene vivo ante cambios de storage, horario o SPA.
 */
(function () {
  "use strict";

  const MO = globalThis.MO;
  const MOCSS = globalThis.MOEngine;
  if (!MO || !MOCSS || globalThis.__moBooted) return;
  if (window.top !== window) return;
  if (location.protocol !== "http:" && location.protocol !== "https:") return;
  globalThis.__moBooted = true;

  const STYLE_ID = "mo-style";
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  let settings = MO.normalizeSettings(null);
  let paused = false;
  let nativeDark = false;
  let probed = false;
  let appliedEngine = "apagado";
  let result = null;
  let styleEl = null;
  let lastCss = "";
  let lastReport = "";
  let timer = 0;
  let probeTimer = 0;
  let observer = null;

  const host = () => MO.normalizeHost(location.hostname);
  const context = () => ({ now: new Date(), prefersDark: media.matches });

  function state() {
    return {
      host: host(),
      active: appliedEngine !== "apagado",
      engine: appliedEngine,
      configured: result ? result.configured : "apagado",
      paused,
      nativeDark,
      siteRule: result ? result.siteRule : false,
      reason: paused ? "paused" : nativeDark ? "native-dark" : result ? result.reason : "",
    };
  }

  function report() {
    if (!chrome.runtime || !chrome.runtime.id) return;
    const snapshot = JSON.stringify(state());
    if (snapshot === lastReport) return;
    lastReport = snapshot;
    try {
      chrome.runtime.sendMessage({ type: "mo:state", state: state() }).catch(() => {});
    } catch {
      /* contexto de extensión invalidado */
    }
  }

  // --- estilo ---------------------------------------------------------------------

  function setStyle(css) {
    if (css === lastCss && (!css || (styleEl && styleEl.isConnected))) return;
    lastCss = css;
    if (!css) {
      if (styleEl) {
        styleEl.remove();
        styleEl = null;
      }
      return;
    }
    if (!document.documentElement) {
      setTimeout(() => {
        lastCss = "";
        setStyle(css);
      }, 10);
      return;
    }
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.createElement("style");
      styleEl.id = STYLE_ID;
      styleEl.setAttribute("data-modo-oscuro", "1");
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = css;
  }

  // --- decisión por sitio ----------------------------------------------------------

  function pageLuminance() {
    const candidates = [document.body, document.documentElement];
    for (const element of candidates) {
      if (!element) continue;
      const value = MOCSS.luminance(getComputedStyle(element).backgroundColor);
      if (value !== null) return value;
    }
    return 1;
  }

  function probe() {
    clearTimeout(probeTimer);
    if (probed) return;
    probed = true;
    if (!settings.skipDark) return;
    if (!result || result.configured !== "auto" || !result.active) return;
    if (pageLuminance() < 0.18) {
      nativeDark = true;
      apply();
    }
  }

  function scheduleProbe() {
    if (probed || nativeDark) return;
    if (!result || result.configured !== "auto" || !result.active) return;
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", probe, { once: true });
      clearTimeout(probeTimer);
      probeTimer = setTimeout(probe, 2500);
    } else {
      probe();
    }
  }

  // --- aplicación ------------------------------------------------------------------

  function apply() {
    clearTimeout(timer);
    result = MO.resolve(settings, host(), context());

    let active = result.active;
    let engine = result.configured;

    if (paused) {
      active = false;
    } else if (active && engine === "auto") {
      if (nativeDark && settings.skipDark) {
        active = false;
      } else {
        engine = "filtro";
      }
    }

    appliedEngine = active ? engine : "apagado";
    const cfg = Object.assign({}, result.cfg, { engine: appliedEngine });
    setStyle(active ? MOCSS.buildCss(cfg, { host: host() }) : "");

    scheduleProbe();
    scheduleTimer();
    report();
  }

  function scheduleTimer() {
    const next = MO.nextFlip(settings.schedule, new Date());
    if (!next) return;
    const delay = Math.min(6 * 60 * 60 * 1000, Math.max(2000, next.getTime() - Date.now() + 1000));
    timer = setTimeout(apply, delay);
  }

  // --- arranque --------------------------------------------------------------------

  async function load() {
    try {
      const data = await chrome.storage.local.get(MO.KEY);
      settings = MO.normalizeSettings(data[MO.KEY]);
    } catch {
      settings = MO.normalizeSettings(null);
    }
    apply();
    listen();
  }

  function listen() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[MO.KEY]) return;
      settings = MO.normalizeSettings(changes[MO.KEY].newValue);
      apply();
    });

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || typeof message.type !== "string") return undefined;
      switch (message.type) {
        case "mo:hello":
          sendResponse(state());
          return undefined;
        case "mo:pause":
          paused = true;
          apply();
          sendResponse(state());
          return undefined;
        case "mo:resume":
          paused = false;
          apply();
          sendResponse(state());
          return undefined;
        case "mo:refresh":
          probed = false;
          nativeDark = false;
          apply();
          sendResponse(state());
          return undefined;
        default:
          return undefined;
      }
    });

    media.addEventListener("change", apply);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) apply();
    });

    window.addEventListener("pageshow", apply);

    if (document.documentElement) {
      observer = new MutationObserver(() => {
        if (appliedEngine !== "apagado" && (!styleEl || !styleEl.isConnected)) {
          lastCss = "";
          apply();
        }
      });
      observer.observe(document.documentElement, { childList: true });
    }
  }

  load();
})();
