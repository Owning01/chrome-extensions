/**
 * Controles para Instagram, arranque y coordinación.
 *
 * Un solo overlay fijo sobre el body contiene una barra por video. Se elige
 * el video bajo el puntero por geometría, nunca por clases de Instagram: esas
 * clases cambian con cada deploy. Cuando hay varios videos, gana el más chico
 * que contiene el punto (el que se está viendo).
 *
 * El overlay se mueve dentro del elemento en pantalla completa para que los
 * controles sigan visibles.
 */
(function (root) {
  "use strict";

  const IGC = root.IGC;
  if (!IGC || IGC.booted) return;
  if (!IGC.Format || !IGC.Geometry || !IGC.Settings || !IGC.Bar) return;
  IGC.booted = true;

  const { Geometry, Settings, Bar } = IGC;

  const KEY = Settings.KEY;
  const BOX_OPTIONS = { height: 44, gap: 0, edge: 8, minWidth: 220 };

  const HIDE_DELAY = 2600;
  const LEAVE_DELAY = 180;
  const SCAN_DELAY = 200;
  const SWEEP_DELAY = 900;
  const RESIZE_DELAY = 120;
  const SAVE_DELAY = 350;
  const SWEEP_INTERVAL = 5000;

  const state = {
    settings: Settings.normalize(null),
    enabled: false,
    layer: null,
    controllers: new Map(),
    active: null,
    pointer: null,
    pointerRaf: 0,
    loopRaf: 0,
    hideTimer: 0,
    leaveTimer: 0,
    scanTimer: 0,
    sweepTimer: 0,
    resizeTimer: 0,
    saveTimer: 0,
    sweepInterval: 0,
    observer: null,
    cleanups: [],
  };

  // --- utilidades -----------------------------------------------------------------

  function getStorage() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        return chrome.storage.local;
      }
    } catch (error) {
      /* Sin permisos o fuera de la extensión. */
    }
    return null;
  }

  function listen(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    state.cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  function rectOf(video) {
    try {
      return video.getBoundingClientRect();
    } catch (error) {
      return null;
    }
  }

  function viewport() {
    return { width: window.innerWidth, height: window.innerHeight };
  }

  function computeBox(controller) {
    const video = controller.video;
    // Un video sin metadata (solo poster) no tiene duración que mostrar, y
    // uno oculto por Instagram (slides de carrusel, precargas) no debería
    // recibir controles aunque su caja siga existiendo.
    if (!(video.videoWidth > 0) || video.controls) return null;
    if (typeof video.checkVisibility === "function") {
      try {
        const visible = video.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
          opacityProperty: true,
          visibilityProperty: true,
          contentVisibilityAuto: true,
        });
        if (!visible) return null;
      } catch (error) {
        /* Navegador sin la opción: se sigue con la geometría. */
      }
    }
    const rect = rectOf(video);
    if (!rect) return null;
    return Geometry.barBox(rect, viewport(), BOX_OPTIONS);
  }

  /** Radio inferior del reproductor, para que la barra no corte las esquinas. */
  function mediaRadius(video) {
    let node = video;
    for (let i = 0; node && i < 5; i += 1) {
      try {
        const style = getComputedStyle(node);
        const radius = style.borderBottomLeftRadius;
        if (radius && radius !== "0px" && /px$/.test(radius) && parseFloat(radius) > 0) {
          return radius;
        }
      } catch (error) {
        /* Nodo en transición. */
      }
      node = node.parentElement;
    }
    return "0px";
  }

  // --- persistencia ---------------------------------------------------------------

  function saveNow() {
    state.saveTimer = 0;
    const storage = getStorage();
    if (!storage) return;
    Settings.save(storage, state.settings).catch(() => {});
  }

  function persist(patch) {
    state.settings = Settings.normalize(Object.assign({}, state.settings, patch));
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(saveNow, SAVE_DELAY);
  }

  function setRate(rate) {
    state.settings = Settings.normalize(
      Object.assign({}, state.settings, { rate }),
    );
    for (const controller of state.controllers.values()) {
      try {
        controller.video.playbackRate = state.settings.rate;
      } catch (error) {
        /* Video sin metadata. */
      }
    }
    persist({ rate: state.settings.rate });
  }

  // --- capa y videos --------------------------------------------------------------

  function createLayer() {
    const layer = document.createElement("div");
    layer.id = "igc-layer";
    layer.setAttribute("data-igc", "layer");
    layer.style.cssText =
      "position:fixed;inset:0;z-index:2147483640;pointer-events:none;";
    document.body.appendChild(layer);
    return layer;
  }

  function controllerAt(point) {
    const candidates = [];
    for (const controller of state.controllers.values()) {
      if (controller.destroyed || !controller.video.isConnected) continue;
      const rect = rectOf(controller.video);
      if (!rect) continue;
      candidates.push({ controller, rect });
    }
    const picked = Geometry.pickAt(candidates, point);
    return picked ? picked.controller : null;
  }

  function attach(video) {
    if (!state.layer || state.controllers.has(video)) return;
    const controller = {
      video,
      bar: null,
      visible: false,
      box: null,
      pinned: false,
      destroyed: false,
      cleanup: null,
    };

    try {
      controller.bar = Bar.create(video, {
        volume: () => state.settings.volume,
        onPin(pinned) {
          controller.pinned = Boolean(pinned);
          if (pinned) show(controller);
          else scheduleHide();
        },
        onRate(rate) {
          setRate(rate);
        },
        onVolume(level) {
          persist({ volume: level });
        },
        onFullscreen() {
          toggleFullscreen(controller);
        },
      });
    } catch (error) {
      return;
    }

    state.layer.appendChild(controller.bar.host);
    state.controllers.set(video, controller);

    const applyPreferredRate = () => {
      if (state.settings.rate === 1) return;
      try {
        video.playbackRate = state.settings.rate;
      } catch (error) {
        /* Ignorado. */
      }
    };
    const onPlay = () => {
      if (controller.visible) scheduleHide();
    };
    const onPause = () => {
      clearTimeout(state.hideTimer);
    };

    video.addEventListener("loadedmetadata", applyPreferredRate);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    controller.cleanup = () => {
      video.removeEventListener("loadedmetadata", applyPreferredRate);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
    };

    if (video.readyState >= 1) applyPreferredRate();
    if (state.settings.alwaysVisible) refreshAlways();
  }

  function destroyController(controller) {
    if (!controller || controller.destroyed) return;
    controller.destroyed = true;
    if (typeof controller.cleanup === "function") controller.cleanup();
    if (controller.bar) controller.bar.destroy();
    controller.bar = null;
    controller.visible = false;
    if (state.active === controller) state.active = null;
  }

  function scan() {
    if (!state.enabled) return;
    for (const video of document.querySelectorAll("video")) {
      if (state.controllers.has(video) || !video.isConnected) continue;
      attach(video);
    }
    for (const [video, controller] of [...state.controllers]) {
      if (video.isConnected) continue;
      destroyController(controller);
      state.controllers.delete(video);
    }
    if (state.settings.alwaysVisible) refreshAlways();
  }

  function scheduleScan() {
    clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(() => {
      state.scanTimer = 0;
      scan();
    }, SCAN_DELAY);
  }

  function scheduleSweep() {
    clearTimeout(state.sweepTimer);
    state.sweepTimer = setTimeout(() => {
      state.sweepTimer = 0;
      scan();
    }, SWEEP_DELAY);
  }

  // --- visibilidad ----------------------------------------------------------------

  function showBar(controller) {
    if (!state.enabled || controller.destroyed) return;
    if (!controller.box) return;
    if (!controller.visible) {
      controller.bar.setRadius(
        document.fullscreenElement ? "0px" : mediaRadius(controller.video),
      );
      controller.bar.show();
      controller.visible = true;
    }
    controller.bar.update();
    ensureLoop();
  }

  function hideBar(controller) {
    if (!controller || !controller.visible) return;
    controller.visible = false;
    controller.bar.hide();
    if (state.active === controller) state.active = null;
  }

  function syncController(controller) {
    if (!state.enabled || controller.destroyed) return;
    if (!controller.video.isConnected) {
      if (controller.visible) hideBar(controller);
      return;
    }
    controller.box = computeBox(controller);
    if (!controller.box) {
      if (controller.visible) hideBar(controller);
      return;
    }
    controller.bar.setBox(controller.box);
  }

  function scheduleHide() {
    clearTimeout(state.hideTimer);
    if (state.settings.alwaysVisible) return;
    const controller = state.active;
    if (!controller || controller.pinned) return;
    if (controller.video.paused) return;
    state.hideTimer = setTimeout(() => {
      const active = state.active;
      if (!active || active.pinned || state.settings.alwaysVisible) return;
      if (active.video.paused) return;
      hideBar(active);
    }, HIDE_DELAY);
  }

  function show(controller) {
    if (!state.enabled || !controller || controller.destroyed) return;
    clearTimeout(state.leaveTimer);
    state.leaveTimer = 0;
    if (state.active && state.active !== controller && !state.settings.alwaysVisible) {
      hideBar(state.active);
    }
    state.active = controller;
    syncController(controller);
    if (!controller.box) return;
    showBar(controller);
    scheduleHide();
  }

  function scheduleLeave(controller) {
    if (state.settings.alwaysVisible) {
      state.active = null;
      return;
    }
    clearTimeout(state.leaveTimer);
    state.leaveTimer = setTimeout(() => {
      state.leaveTimer = 0;
      if (state.active === controller) hideBar(controller);
    }, LEAVE_DELAY);
  }

  function refreshAlways() {
    if (!state.enabled) return;
    if (!state.settings.alwaysVisible) {
      for (const controller of state.controllers.values()) {
        if (controller.visible && controller !== state.active) hideBar(controller);
      }
      return;
    }
    for (const controller of state.controllers.values()) {
      syncController(controller);
      if (controller.box) showBar(controller);
      else if (controller.visible) hideBar(controller);
    }
  }

  function syncAll() {
    for (const controller of state.controllers.values()) {
      if (controller.visible || state.settings.alwaysVisible) {
        syncController(controller);
      }
    }
    if (state.settings.alwaysVisible) refreshAlways();
    ensureLoop();
  }

  // --- loop de geometría y tiempo -------------------------------------------------

  function ensureLoop() {
    if (state.loopRaf || !state.enabled) return;
    state.loopRaf = requestAnimationFrame(tick);
  }

  function tick() {
    state.loopRaf = 0;
    if (!state.enabled) return;
    let visible = false;
    for (const controller of state.controllers.values()) {
      if (!controller.visible) continue;
      syncController(controller);
      if (!controller.visible) continue;
      visible = true;
      controller.bar.update();
    }
    if (visible) state.loopRaf = requestAnimationFrame(tick);
  }

  // --- puntero, scroll y ventana --------------------------------------------------

  function processPointer() {
    state.pointerRaf = 0;
    const point = state.pointer;
    if (!point || !state.enabled) return;
    const controller = controllerAt(point);
    if (controller) {
      clearTimeout(state.leaveTimer);
      state.leaveTimer = 0;
      if (state.active === controller && controller.visible) scheduleHide();
      else show(controller);
    } else if (state.active) {
      scheduleLeave(state.active);
    }
  }

  function onPointerMove(event) {
    if (!state.enabled || event.pointerType === "touch") return;
    state.pointer = { x: event.clientX, y: event.clientY };
    if (state.pointerRaf) return;
    state.pointerRaf = requestAnimationFrame(processPointer);
  }

  function onPointerDown(event) {
    if (!state.enabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const controller = controllerAt({ x: event.clientX, y: event.clientY });
    if (controller) show(controller);
  }

  function onScroll() {
    if (!state.enabled) return;
    if (state.settings.alwaysVisible) {
      refreshAlways();
      return;
    }
    if (state.active && state.active.visible) syncController(state.active);
  }

  function onResize() {
    clearTimeout(state.resizeTimer);
    state.resizeTimer = setTimeout(() => {
      state.resizeTimer = 0;
      if (!state.enabled) return;
      syncAll();
    }, RESIZE_DELAY);
  }

  function onLeaveWindow() {
    clearTimeout(state.hideTimer);
    clearTimeout(state.leaveTimer);
    if (state.settings.alwaysVisible) {
      state.active = null;
      return;
    }
    for (const controller of state.controllers.values()) hideBar(controller);
    state.active = null;
  }

  function onMutations(mutations) {
    if (!state.enabled) return;
    let added = false;
    let removed = false;
    for (const mutation of mutations) {
      if (mutation.type !== "childList") continue;
      if (state.layer && state.layer.contains(mutation.target)) continue;
      if (mutation.removedNodes.length > 0) removed = true;
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        const element = node;
        if (
          element.tagName === "VIDEO" ||
          (element.querySelector && element.querySelector("video"))
        ) {
          added = true;
          break;
        }
      }
    }
    if (added) scheduleScan();
    if (removed) scheduleSweep();
  }

  // --- pantalla completa ----------------------------------------------------------

  /** El ancestro más cercano que calza con la caja del video. */
  function mediaBox(video) {
    const rect = rectOf(video);
    if (!rect) return null;
    let node = video.parentElement;
    for (let i = 0; node && i < 8; i += 1, node = node.parentElement) {
      if (node === document.body || node === document.documentElement) break;
      const box = rectOf(node);
      if (box && Geometry.sameRect(box, rect, 1)) return node;
    }
    return null;
  }

  function toggleFullscreen(controller) {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    const target = mediaBox(controller.video) || controller.video;
    if (!target || typeof target.requestFullscreen !== "function") return;
    const request = target.requestFullscreen({ navigationUI: "hide" });
    if (request && typeof request.catch === "function") request.catch(() => {});
  }

  function onFullscreenChange() {
    if (!state.enabled || !state.layer) return;
    const fullscreen = document.fullscreenElement;
    let hostsVideo = false;
    let fullController = null;
    if (fullscreen) {
      for (const controller of state.controllers.values()) {
        if (fullscreen.contains(controller.video)) {
          hostsVideo = true;
          fullController = controller;
          break;
        }
      }
    }
    if (fullscreen && hostsVideo) {
      if (state.layer.parentNode !== fullscreen) fullscreen.appendChild(state.layer);
    } else if (state.layer.parentNode !== document.body) {
      document.body.appendChild(state.layer);
    }
    for (const controller of state.controllers.values()) {
      controller.bar.setFullscreen(
        Boolean(fullscreen && fullscreen.contains(controller.video)),
      );
    }
    if (fullController) show(fullController);
    syncAll();
    requestAnimationFrame(() => {
      if (state.enabled) syncAll();
    });
  }

  // --- ciclo de vida --------------------------------------------------------------

  function install() {
    if (state.enabled) return;
    state.enabled = true;
    state.layer = createLayer();
    listen(window, "pointermove", onPointerMove, { capture: true, passive: true });
    listen(window, "pointerdown", onPointerDown, { capture: true, passive: true });
    listen(window, "scroll", onScroll, { capture: true, passive: true });
    listen(window, "resize", onResize);
    listen(window, "blur", onLeaveWindow);
    listen(document.documentElement, "mouseleave", onLeaveWindow);
    listen(document, "fullscreenchange", onFullscreenChange);
    state.observer = new MutationObserver(onMutations);
    state.observer.observe(document.body, { childList: true, subtree: true });
    state.sweepInterval = setInterval(scan, SWEEP_INTERVAL);
    scan();
    if (state.settings.alwaysVisible) refreshAlways();
  }

  function uninstall() {
    if (!state.enabled) return;
    state.enabled = false;
    for (const off of state.cleanups.splice(0)) off();
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    clearInterval(state.sweepInterval);
    state.sweepInterval = 0;
    for (const timer of [
      "hideTimer",
      "leaveTimer",
      "scanTimer",
      "sweepTimer",
      "resizeTimer",
      "saveTimer",
    ]) {
      clearTimeout(state[timer]);
      state[timer] = 0;
    }
    if (state.loopRaf) cancelAnimationFrame(state.loopRaf);
    if (state.pointerRaf) cancelAnimationFrame(state.pointerRaf);
    state.loopRaf = 0;
    state.pointerRaf = 0;
    for (const controller of state.controllers.values()) destroyController(controller);
    state.controllers.clear();
    state.active = null;
    if (state.layer) {
      state.layer.remove();
      state.layer = null;
    }
  }

  function applySettings() {
    if (!state.settings.enabled) {
      uninstall();
      return;
    }
    if (!state.enabled) {
      install();
      return;
    }
    refreshAlways();
    syncAll();
  }

  function watchStorage() {
    try {
      if (
        typeof chrome === "undefined" ||
        !chrome.storage ||
        !chrome.storage.onChanged
      ) {
        return;
      }
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes || !changes[KEY]) return;
        state.settings = Settings.normalize(changes[KEY].newValue);
        applySettings();
      });
    } catch (error) {
      /* Fuera de la extensión. */
    }
  }

  function boot() {
    watchStorage();
    const storage = getStorage();
    if (!storage) {
      state.settings = Settings.normalize(null);
      applySettings();
      return;
    }
    Settings.load(storage)
      .then((settings) => {
        state.settings = settings;
        applySettings();
      })
      .catch(() => {
        state.settings = Settings.normalize(null);
        applySettings();
      });
  }

  if (document.body) boot();
  else document.addEventListener("DOMContentLoaded", boot, { once: true });
})(typeof globalThis !== "undefined" ? globalThis : this);
