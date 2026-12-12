/**
 * Controles para Instagram, barra flotante.
 *
 * Cada video tiene su barra en un Shadow DOM abierto. El host lo coloca
 * boot.js sobre un overlay fijo del body: Instagram tiene una capa
 * transparente encima del video que se queda con los clicks, así que una
 * barra dentro del reproductor no recibiría nada.
 *
 * La barra no conoce ajustes ni storage. Pide todo con callbacks.
 */
(function (root) {
  "use strict";

  const IGC = (root.IGC = root.IGC || {});
  const Format = IGC.Format;
  const Settings = IGC.Settings;
  if (!Format || !Settings) return;

  const svg = (body, attrs) =>
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" ' +
    (attrs || "") +
    ">" +
    body +
    "</svg>";

  const ICONS = {
    play: svg('<path d="M8 5.3v13.4L19.2 12z"/>'),
    pause: svg('<path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/>'),
    sound: svg(
      '<path d="M4 9.4h3.7L12 6v12l-4.3-3.4H4z"/>' +
        '<path d="M15.1 8.7a4.7 4.7 0 0 1 0 6.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
    ),
    muted: svg(
      '<path d="M4 9.4h3.7L12 6v12l-4.3-3.4H4z"/>' +
        '<path d="m15.4 9.6 5 4.8m0-4.8-5 4.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
    ),
    expand: svg(
      '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    ),
    shrink: svg(
      '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    ),
  };

  const STYLE =
    ":host{position:absolute;display:block;pointer-events:none;z-index:1}" +
    "*{box-sizing:border-box}" +
    ".scrim{position:absolute;left:0;right:0;bottom:0;height:78px;pointer-events:none;border-radius:0 0 var(--radius,0px) var(--radius,0px);background:linear-gradient(to top,rgba(0,0,0,.74),rgba(0,0,0,.36) 46%,rgba(0,0,0,0));opacity:0;transition:opacity .18s ease}" +
    ":host([data-visible=true]) .scrim{opacity:1}" +
    ".bar{position:absolute;left:0;right:0;bottom:0;height:100%;display:flex;align-items:center;gap:2px;padding:0 8px;color:#fff;font:12px/1.2 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;border-radius:0 0 var(--radius,0px) var(--radius,0px);opacity:0;visibility:hidden;pointer-events:none;transform:translateY(5px);transition:opacity .18s ease,transform .18s ease,visibility 0s linear .18s;container-type:inline-size}" +
    ":host([data-visible=true]) .bar{opacity:1;visibility:visible;pointer-events:auto;transform:none;transition:opacity .18s ease,transform .18s ease}" +
    ".btn{appearance:none;border:0;background:transparent;color:inherit;width:30px;height:30px;padding:0;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none}" +
    ".btn:hover{background:rgba(255,255,255,.16)}" +
    ".btn:active{background:rgba(255,255,255,.24)}" +
    ".btn span{display:inline-flex}" +
    ".btn svg{width:18px;height:18px;display:block;fill:currentColor}" +
    ".btn:focus-visible,.seek:focus-visible,.volume:focus-visible,.menu button:focus-visible{outline:2px solid #fff;outline-offset:1px}" +
    ":host([data-playing=true]) .i-play,:host([data-playing=false]) .i-pause,:host([data-muted=true]) .i-sound,:host([data-muted=false]) .i-muted,:host([data-fullscreen=true]) .i-expand,:host([data-fullscreen=false]) .i-shrink{display:none}" +
    ".time{flex:none;min-width:34px;text-align:center;font-variant-numeric:tabular-nums;text-shadow:0 1px 2px rgba(0,0,0,.7);opacity:.96;white-space:nowrap}" +
    ".time.total{min-width:40px}" +
    ".seek-wrap{position:relative;flex:1 1 auto;min-width:44px;height:100%;display:flex;align-items:center}" +
    ".seek{appearance:none;-webkit-appearance:none;width:100%;height:22px;margin:0;padding:0;background:transparent;cursor:pointer;--p:0%;--b:0%}" +
    ".seek::-webkit-slider-runnable-track{height:3px;border-radius:999px;background:linear-gradient(to right,var(--accent) 0 var(--p),rgba(0,0,0,0) var(--p)),linear-gradient(to right,rgba(255,255,255,.42) 0 var(--b),rgba(0,0,0,0) var(--b)),rgba(255,255,255,.24)}" +
    ".seek::-webkit-slider-thumb{-webkit-appearance:none;width:12px;height:12px;border-radius:50%;background:#fff;border:0;margin-top:-4.5px;box-shadow:0 1px 3px rgba(0,0,0,.55);opacity:0;transition:opacity .12s ease}" +
    ".bar:hover .seek::-webkit-slider-thumb,.seek:focus-visible::-webkit-slider-thumb{opacity:1}" +
    ".seek:disabled{cursor:default}" +
    ".seek:disabled::-webkit-slider-thumb{display:none}" +
    ".tip{position:absolute;bottom:calc(100% + 6px);transform:translateX(-50%);padding:3px 6px;border-radius:5px;background:rgba(17,17,20,.95);border:1px solid rgba(255,255,255,.14);font-size:11px;font-variant-numeric:tabular-nums;pointer-events:none;white-space:nowrap;z-index:3}" +
    ".tip[hidden]{display:none}" +
    ".vol{display:flex;align-items:center;flex:none}" +
    ".volume{width:58px;height:16px;margin:0;accent-color:#fff;cursor:pointer;flex:none}" +
    ".rate{width:auto;min-width:34px;padding:0 6px;font:inherit;font-weight:600;letter-spacing:.1px}" +
    ".menu{position:absolute;right:6px;bottom:calc(100% + 8px);min-width:104px;padding:5px;display:grid;gap:1px;background:#17181b;border:1px solid rgba(255,255,255,.14);border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.5);z-index:4}" +
    ".menu[hidden]{display:none}" +
    ".menu button{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:6px 9px;border:0;border-radius:6px;background:transparent;color:#fff;font:inherit;text-align:left;cursor:pointer}" +
    ".menu button:hover{background:rgba(255,255,255,.12)}" +
    ".menu button[aria-checked=true]{color:var(--accent);font-weight:600}" +
    ".menu button[aria-checked=true]::after{content:'✓';font-size:11px}" +
    "@container (max-width:430px){.volume{width:42px}.time{min-width:30px}.time.total{min-width:36px}}" +
    "@container (max-width:340px){.volume{display:none}}" +
    "@container (max-width:290px){.rate{display:none}.bar{gap:0;padding:0 6px}}" +
    "@media (prefers-reduced-motion:reduce){.bar,.scrim{transition:none!important}}";

  const MARKUP =
    '<div class="scrim" aria-hidden="true"></div>' +
    '<div class="bar">' +
    '<button class="btn play" type="button" aria-label="Reproducir">' +
    '<span class="i-play">' +
    ICONS.play +
    "</span><span class=\"i-pause\">" +
    ICONS.pause +
    "</span></button>" +
    '<span class="time now" aria-hidden="true">0:00</span>' +
    '<div class="seek-wrap">' +
    '<input class="seek" type="range" min="0" max="1000" step="1" value="0" aria-label="Progreso del video">' +
    '<span class="tip" hidden></span>' +
    "</div>" +
    '<span class="time total" aria-hidden="true">--:--</span>' +
    '<div class="vol">' +
    '<button class="btn mute" type="button" aria-label="Silenciar">' +
    '<span class="i-sound">' +
    ICONS.sound +
    "</span><span class=\"i-muted\">" +
    ICONS.muted +
    "</span></button>" +
    '<input class="volume" type="range" min="0" max="100" step="1" value="60" aria-label="Volumen">' +
    "</div>" +
    '<button class="btn rate" type="button" aria-label="Velocidad de reproducción" aria-haspopup="menu" aria-expanded="false">1×</button>' +
    '<button class="btn screen" type="button" aria-label="Pantalla completa">' +
    '<span class="i-expand">' +
    ICONS.expand +
    "</span><span class=\"i-shrink\">" +
    ICONS.shrink +
    "</span></button>" +
    '<div class="menu" role="menu" aria-label="Velocidad de reproducción" hidden></div>' +
    "</div>";

  const VIDEO_EVENTS = [
    "play",
    "pause",
    "timeupdate",
    "durationchange",
    "loadedmetadata",
    "volumechange",
    "ratechange",
    "seeking",
    "seeked",
    "ended",
  ];

  function rangesOf(video) {
    const out = [];
    try {
      const buffered = video.buffered;
      for (let i = 0; i < buffered.length; i += 1) {
        out.push({ start: buffered.start(i), end: buffered.end(i) });
      }
    } catch (error) {
      /* Sin metadata todavía. */
    }
    return out;
  }

  function create(video, options) {
    const opts = options || {};
    const host = document.createElement("div");
    host.className = "igc-host";
    host.dataset.visible = "false";
    host.dataset.playing = "false";
    host.dataset.muted = "true";
    host.dataset.live = "false";
    host.dataset.fullscreen = "false";
    host.style.setProperty("--accent", "#ff3b5c");

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = "<style>" + STYLE + "</style>" + MARKUP;

    const barEl = shadow.querySelector(".bar");
    const playBtn = shadow.querySelector(".play");
    const seekEl = shadow.querySelector(".seek");
    const tipEl = shadow.querySelector(".tip");
    const nowEl = shadow.querySelector(".now");
    const totalEl = shadow.querySelector(".total");
    const muteBtn = shadow.querySelector(".mute");
    const volumeEl = shadow.querySelector(".volume");
    const rateBtn = shadow.querySelector(".rate");
    const screenBtn = shadow.querySelector(".screen");
    const menu = shadow.querySelector(".menu");

    const offs = [];
    const on = (target, type, handler, more) => {
      target.addEventListener(type, handler, more);
      offs.push(() => target.removeEventListener(type, handler, more));
    };

    let pinnedFocus = false;
    let menuOpen = false;
    let seekActive = false;
    let volumeActive = false;
    let lastPin = false;
    let lastVolume = Format.clamp(
      typeof opts.volume === "function" ? opts.volume() : 0.6,
      0,
      1,
    );

    for (const rate of Settings.RATES) {
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      item.dataset.rate = String(rate);
      item.setAttribute("aria-checked", "false");
      item.textContent = Format.rateLabel(rate);
      item.addEventListener("click", () => {
        try {
          video.playbackRate = rate;
        } catch (error) {
          /* El video puede no estar listo. */
        }
        if (typeof opts.onRate === "function") opts.onRate(rate);
        closeMenu();
        paint();
        // Devolver el foco al botón deja seguir con el teclado. Con mouse no
        // pinta :focus-visible, así que no fija la barra.
        rateBtn.focus();
      });
      menu.appendChild(item);
    }

    function syncPin() {
      const pinned = pinnedFocus || menuOpen || seekActive || volumeActive;
      if (pinned === lastPin) return;
      lastPin = pinned;
      if (typeof opts.onPin === "function") opts.onPin(pinned);
    }

    function openMenu() {
      menuOpen = true;
      menu.hidden = false;
      rateBtn.setAttribute("aria-expanded", "true");
      syncPin();
      paint();
      const current = menu.querySelector('button[aria-checked="true"]');
      if (current) current.focus();
    }

    function closeMenu() {
      if (!menuOpen) return;
      menuOpen = false;
      menu.hidden = true;
      rateBtn.setAttribute("aria-expanded", "false");
      syncPin();
    }

    function paint() {
      const duration = video.duration;
      const live = duration === Infinity;
      const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const fraction = Format.seekFraction(current, duration);
      const buffered = Format.bufferedEnd(rangesOf(video), current);
      const bufferFraction =
        Number.isFinite(duration) && duration > 0
          ? Format.clamp(buffered / duration, 0, 1)
          : 0;
      const seekable = Number.isFinite(duration) && duration > 0;
      const muted = video.muted || video.volume === 0;

      host.dataset.playing = String(!video.paused);
      host.dataset.muted = String(muted);
      host.dataset.live = String(live);

      nowEl.textContent = Format.formatTime(current);
      totalEl.textContent = live ? "EN VIVO" : Format.formatTime(duration);
      seekEl.disabled = !seekable;
      if (!seekActive) seekEl.value = String(Math.round(fraction * 1000));
      seekEl.style.setProperty("--p", (fraction * 100).toFixed(2) + "%");
      seekEl.style.setProperty("--b", (bufferFraction * 100).toFixed(2) + "%");
      seekEl.setAttribute(
        "aria-valuetext",
        Format.formatTime(current) +
          " de " +
          (live
            ? "una transmisión en vivo"
            : seekable
              ? Format.formatTime(duration)
              : "un video sin cargar"),
      );

      if (!volumeActive) {
        volumeEl.value = String(Math.round((muted ? 0 : video.volume) * 100));
      }
      muteBtn.setAttribute(
        "aria-label",
        muted ? "Activar sonido" : "Silenciar",
      );
      playBtn.setAttribute(
        "aria-label",
        video.paused ? "Reproducir" : "Pausar",
      );

      const rate = video.playbackRate;
      rateBtn.textContent = Format.rateLabel(rate);
      rateBtn.setAttribute(
        "aria-label",
        "Velocidad de reproducción: " + Format.rateLabel(rate),
      );
      for (const item of menu.querySelectorAll("button[data-rate]")) {
        item.setAttribute(
          "aria-checked",
          String(Number(item.dataset.rate) === rate),
        );
      }
    }

    function togglePlay() {
      if (video.paused) {
        const playing = video.play();
        if (playing && typeof playing.catch === "function") {
          playing.catch(() => {});
        }
      } else {
        video.pause();
      }
    }

    function seekToFraction(fraction) {
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      const target = Format.seekTime(fraction, video.duration);
      const safe = Math.min(target, Math.max(0, video.duration - 0.05));
      try {
        video.currentTime = safe;
      } catch (error) {
        /* Algunos streams no admiten seek. */
      }
    }

    function seekBy(seconds) {
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      const target = Format.clamp(
        (Number.isFinite(video.currentTime) ? video.currentTime : 0) + seconds,
        0,
        Math.max(0, video.duration - 0.05),
      );
      try {
        video.currentTime = target;
      } catch (error) {
        /* Ignorado. */
      }
      paint();
    }

    function applyVolume(level, persist) {
      const clean = Format.clamp(level, 0, 1);
      video.muted = clean === 0;
      video.volume = clean;
      if (clean > 0) lastVolume = clean;
      if (persist && typeof opts.onVolume === "function") {
        opts.onVolume(clean);
      }
      paint();
    }

    function stepVolume(delta) {
      const base = video.muted ? 0 : video.volume;
      applyVolume(base + delta, true);
    }

    function toggleMute() {
      if (video.muted || video.volume === 0) {
        const preferred =
          typeof opts.volume === "function" ? Number(opts.volume()) : 0;
        const level =
          Number.isFinite(preferred) && preferred > 0
            ? preferred
            : lastVolume > 0
              ? lastVolume
              : 0.6;
        video.muted = false;
        video.volume = level;
        lastVolume = level;
        paint();
      } else {
        lastVolume = video.volume;
        video.muted = true;
        paint();
      }
    }

    on(playBtn, "click", togglePlay);
    on(muteBtn, "click", toggleMute);
    on(screenBtn, "click", () => {
      if (typeof opts.onFullscreen === "function") opts.onFullscreen();
    });
    on(rateBtn, "click", () => {
      if (menuOpen) closeMenu();
      else openMenu();
    });

    on(seekEl, "input", () => {
      const fraction = Number(seekEl.value) / 1000;
      seekToFraction(fraction);
      paint();
    });
    on(seekEl, "pointerdown", () => {
      seekActive = true;
      syncPin();
    });
    on(seekEl, "pointermove", (event) => {
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;
      const rect = seekEl.getBoundingClientRect();
      if (!rect.width) return;
      const x = Format.clamp(event.clientX - rect.left, 0, rect.width);
      const fraction = x / rect.width;
      tipEl.hidden = false;
      tipEl.textContent = Format.formatTime(fraction * duration);
      tipEl.style.left = fraction * rect.width + "px";
    });
    on(seekEl, "pointerleave", () => {
      tipEl.hidden = true;
    });

    on(volumeEl, "input", () => {
      volumeActive = true;
      applyVolume(Number(volumeEl.value) / 100, false);
    });
    on(volumeEl, "change", () => {
      volumeActive = false;
      if (typeof opts.onVolume === "function") {
        opts.onVolume(Number(volumeEl.value) / 100);
      }
      syncPin();
    });
    on(volumeEl, "pointerdown", () => {
      volumeActive = true;
      syncPin();
    });

    on(window, "pointerup", () => {
      if (seekActive || volumeActive) {
        seekActive = false;
        volumeActive = false;
        syncPin();
      }
    });

    on(document, "pointerdown", (event) => {
      if (!menuOpen) return;
      if (event.composedPath && event.composedPath().includes(menu)) return;
      closeMenu();
    }, true);

    function focusVisible() {
      const active = shadow.activeElement;
      return Boolean(active && active.matches && active.matches(":focus-visible"));
    }

    on(shadow, "focusin", () => {
      // Un clic de mouse también enfoca el botón. Solo el foco de teclado
      // mantiene la barra visible; si no, nunca se auto-ocultaría.
      pinnedFocus = focusVisible();
      syncPin();
    });
    on(shadow, "focusout", () => {
      queueMicrotask(() => {
        pinnedFocus = focusVisible();
        syncPin();
      });
    });

    on(shadow, "keydown", (event) => {
      if (event.key === "Tab") {
        // Al tabular dentro de la barra, el foco por teclado fija los controles.
        queueMicrotask(() => {
          pinnedFocus = focusVisible();
          if (pinnedFocus) syncPin();
        });
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key;
      const lower = typeof key === "string" ? key.toLowerCase() : "";
      let handled = true;
      if (key === "Escape" && menuOpen) {
        closeMenu();
        rateBtn.focus();
      } else if (key === " " || key === "Spacebar" || lower === "k") {
        togglePlay();
      } else if (key === "ArrowLeft") {
        seekBy(-5);
      } else if (key === "ArrowRight") {
        seekBy(5);
      } else if (key === "ArrowUp") {
        stepVolume(0.05);
      } else if (key === "ArrowDown") {
        stepVolume(-0.05);
      } else if (lower === "m") {
        toggleMute();
      } else if (lower === "f" && typeof opts.onFullscreen === "function") {
        opts.onFullscreen();
      } else {
        handled = false;
      }
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    });

    for (const type of [
      "pointerdown",
      "pointerup",
      "mousedown",
      "mouseup",
      "click",
      "dblclick",
      "keydown",
      "keyup",
    ]) {
      on(shadow, type, (event) => event.stopPropagation());
    }

    for (const type of VIDEO_EVENTS) {
      on(video, type, paint);
    }
    paint();

    return {
      host,
      setBox(box) {
        if (!box) return;
        host.style.left = box.left + "px";
        host.style.top = box.top + "px";
        host.style.width = box.width + "px";
        host.style.height = box.height + "px";
      },
      setRadius(radius) {
        host.style.setProperty("--radius", radius || "0px");
      },
      setFullscreen(active) {
        host.dataset.fullscreen = String(Boolean(active));
        screenBtn.setAttribute(
          "aria-label",
          active ? "Salir de pantalla completa" : "Pantalla completa",
        );
      },
      show() {
        host.dataset.visible = "true";
      },
      hide() {
        host.dataset.visible = "false";
        if (menuOpen) closeMenu();
        if (tipEl) tipEl.hidden = true;
      },
      update: paint,
      isOpen: () => menuOpen,
      destroy() {
        for (const off of offs) off();
        offs.length = 0;
        host.remove();
      },
    };
  }

  IGC.Bar = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
