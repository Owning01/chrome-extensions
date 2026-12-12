/**
 * Controles para Instagram, ajustes compartidos.
 *
 * Se carga como script clásico en el content script y en el popup. En Node
 * se puede requerir para los tests. Todo queda en chrome.storage.local.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.IGC = root.IGC || {};
  root.IGC.Settings = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const KEY = "controles-instagram:v1";
  const VERSION = 1;
  const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  const DEFAULTS = Object.freeze({
    enabled: true,
    alwaysVisible: false,
    volume: 0.6,
    rate: 1,
  });

  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function normalizeVolume(value) {
    if (value == null || value === "") return DEFAULTS.volume;
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULTS.volume;
    return clamp(n, 0, 1);
  }

  function normalizeRate(value) {
    const n = Number(value);
    return RATES.includes(n) ? n : DEFAULTS.rate;
  }

  /**
   * Convierte cualquier cosa guardada en ajustes válidos. Los valores
   * desconocidos no rompen la extensión: caen al default.
   */
  function normalize(raw) {
    const data = raw && typeof raw === "object" ? raw : {};
    return {
      enabled: data.enabled !== false,
      alwaysVisible: data.alwaysVisible === true,
      volume: normalizeVolume(data.volume),
      rate: normalizeRate(data.rate),
    };
  }

  /** Payload que se guarda: los ajustes normalizados más la versión. */
  function payload(settings) {
    const clean = normalize(settings);
    return {
      version: VERSION,
      enabled: clean.enabled,
      alwaysVisible: clean.alwaysVisible,
      volume: clean.volume,
      rate: clean.rate,
    };
  }

  /**
   * Lee los ajustes de un área de storage (chrome.storage.local).
   * Sin chrome o sin datos devuelve los valores por defecto.
   */
  async function load(area) {
    if (!area || typeof area.get !== "function") return normalize(null);
    try {
      const stored = await area.get(KEY);
      return normalize(stored ? stored[KEY] : null);
    } catch (error) {
      return normalize(null);
    }
  }

  /** Guarda los ajustes completos. */
  async function save(area, settings) {
    const clean = normalize(settings);
    if (area && typeof area.set === "function") {
      await area.set({ [KEY]: payload(clean) });
    }
    return clean;
  }

  /** Lee, mezcla un cambio y guarda. Es lo que usa el popup. */
  async function update(area, patch) {
    const current = await load(area);
    return save(area, Object.assign({}, current, patch || {}));
  }

  return {
    KEY,
    VERSION,
    RATES,
    DEFAULTS,
    clamp,
    normalize,
    payload,
    load,
    save,
    update,
  };
});
