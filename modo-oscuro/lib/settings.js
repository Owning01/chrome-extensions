/**
 * Modo Oscuro, ajustes compartidos.
 *
 * Se carga como script clásico en el content script, el service worker, el
 * popup y la página de ajustes. En Node se puede requerir para los tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.MO = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const KEY = "modo-oscuro:v1";
  const VERSION = 1;
  const MAX_SITES = 200;
  const MAX_CSS = 20000;
  const MAX_EXCLUDE = 4000;

  const ENGINES = ["auto", "filtro", "nativo", "apagado"];
  const SCHEDULES = ["siempre", "sistema", "horario", "sol"];
  const PRESETS = ["suave", "equilibrado", "intenso", "personalizado"];
  const THEMES = ["clasico", "negro", "azul", "sepia", "verde"];
  const THEME_LABELS = {
    clasico: "Clásico",
    negro: "Negro puro",
    azul: "Azul noche",
    sepia: "Sepia",
    verde: "Verde",
  };

  const PRESET_VALUES = {
    suave: { brightness: 97, contrast: 92, sepia: 8, saturation: 92 },
    equilibrado: { brightness: 100, contrast: 100, sepia: 4, saturation: 100 },
    intenso: { brightness: 104, contrast: 106, sepia: 0, saturation: 104 },
  };

  const KNOB_LIMITS = {
    brightness: [50, 150, 100],
    contrast: [50, 150, 100],
    sepia: [0, 100, 4],
    saturation: [0, 200, 100],
    warm: [0, 100, 0],
    dim: [0, 60, 0],
  };
  const KNOBS = Object.keys(KNOB_LIMITS);

  const DARK_KEY = "modo-oscuro:dark";
  const DARK_TTL = 30 * 24 * 60 * 60 * 1000;
  const MAX_BLOCKED = 300;

  // Redes que se pueden bloquear de una. Cada grupo puede tener varios dominios.
  const SOCIAL_SITES = [
    { label: "Facebook", hosts: ["facebook.com", "fb.com"] },
    { label: "X y Twitter", hosts: ["x.com", "twitter.com"] },
    { label: "Instagram", hosts: ["instagram.com"] },
    { label: "YouTube", hosts: ["youtube.com", "youtu.be"] },
    { label: "TikTok", hosts: ["tiktok.com"] },
    { label: "Reddit", hosts: ["reddit.com"] },
    { label: "LinkedIn", hosts: ["linkedin.com"] },
    { label: "Twitch", hosts: ["twitch.tv"] },
    { label: "Threads", hosts: ["threads.net"] },
    { label: "Pinterest", hosts: ["pinterest.com"] },
    { label: "Snapchat", hosts: ["snapchat.com"] },
    { label: "Discord", hosts: ["discord.com"] },
  ];
  const DEFAULT_BLOCKED = SOCIAL_SITES.flatMap((site) => site.hosts);

  const DEFAULTS = {
    version: VERSION,
    enabled: true,
    engine: "auto",
    theme: "clasico",
    preset: "equilibrado",
    brightness: 100,
    contrast: 100,
    sepia: 4,
    saturation: 100,
    warm: 0,
    dim: 0,
    invertMedia: true,
    oled: false,
    skipDark: true,
    schedule: { mode: "siempre", start: "20:00", end: "07:00", lat: -34.6, lon: -58.4 },
    exclude: "",
    css: "",
    sites: {},
    blocker: {
      enabled: true,
      sites: DEFAULT_BLOCKED.slice(),
      exceptions: [],
    },
  };

  const isObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const clampNumber = (value, min, max, fallback) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number * 10) / 10));
  };

  const clampString = (value, max) => {
    const text = value === undefined || value === null ? "" : String(value);
    return text.length > max ? text.slice(0, max) : text;
  };

  const clone = (value) => JSON.parse(JSON.stringify(value));

  function normalizeHost(value) {
    let host = String(value === undefined || value === null ? "" : value)
      .trim()
      .toLowerCase();
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    host = host.split("/")[0].split("?")[0].split("#")[0];
    host = host.replace(/:\d+$/, "").replace(/\.$/, "");
    host = host.replace(/^www\./, "");
    return /^[a-z0-9][a-z0-9.-]{0,252}$/.test(host) ? host : "";
  }

  /**
   * Clave estable para una pestaña. Los archivos locales comparten la clave
   * «file»: Chrome no expone un host para file:// y la regla se aplica a todos.
   */
  function hostFromUrl(value) {
    try {
      const url = new URL(String(value));
      if (url.protocol === "file:") return "file";
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return normalizeHost(url.hostname);
    } catch {
      return "";
    }
  }

  /**
   * Los PDF los dibuja el visor de Chrome. Oscurecer esa página vuelve blancos
   * los costados, así que se deja intacta.
   */
  function isPdfUrl(value) {
    try {
      return /\.pdf$/i.test(new URL(String(value)).pathname);
    } catch {
      return false;
    }
  }

  /**
   * Lista de dominios sin repetidos y ya normalizados. Un dominio cubre a sus
   * subdominios: facebook.com bloquea m.facebook.com y web.facebook.com.
   */
  function normalizeHostList(value, max) {
    const out = [];
    const seen = new Set();
    if (!Array.isArray(value)) return out;
    for (const item of value) {
      const host = normalizeHost(item);
      if (!host || seen.has(host)) continue;
      seen.add(host);
      out.push(host);
      if (out.length >= (max || MAX_BLOCKED)) break;
    }
    return out;
  }

  function normalizeBlocker(raw) {
    const input = isObject(raw) ? raw : {};
    return {
      enabled:
        typeof input.enabled === "boolean" ? input.enabled : DEFAULTS.blocker.enabled,
      sites: Array.isArray(input.sites)
        ? normalizeHostList(input.sites)
        : DEFAULT_BLOCKED.slice(),
      exceptions: normalizeHostList(input.exceptions),
    };
  }

  function hostMatches(host, list) {
    const key = normalizeHost(host);
    if (!key || !Array.isArray(list)) return false;
    for (const item of list) {
      const pattern = normalizeHost(item);
      if (!pattern) continue;
      if (key === pattern || key.endsWith(`.${pattern}`)) return true;
    }
    return false;
  }

  /**
   * Estado del bloqueo para un dominio. El bloqueo de redes solo cuenta si la
   * extensión entera está encendida y el dominio no está en la lista de exceptuados.
   */
  function blockerState(settings, host) {
    const config = normalizeSettings(settings);
    const key = normalizeHost(host);
    const listed = hostMatches(key, config.blocker.sites);
    const allowed = hostMatches(key, config.blocker.exceptions);
    const enabled = config.enabled && config.blocker.enabled;
    return {
      enabled,
      listed,
      allowed,
      blocked: enabled && listed && !allowed,
      host: key,
    };
  }

  function normalizeTime(value, fallback) {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value || "").trim());
    if (!match) return fallback;
    return `${match[1].padStart(2, "0")}:${match[2]}`;
  }

  function parseTime(value) {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value || ""));
    if (!match) return 0;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  function minutesOf(date) {
    return date.getHours() * 60 + date.getMinutes();
  }

  function normalizeSchedule(raw) {
    const input = isObject(raw) ? raw : {};
    return {
      mode: SCHEDULES.includes(input.mode) ? input.mode : DEFAULTS.schedule.mode,
      start: normalizeTime(input.start, DEFAULTS.schedule.start),
      end: normalizeTime(input.end, DEFAULTS.schedule.end),
      lat: clampNumber(input.lat, -90, 90, DEFAULTS.schedule.lat),
      lon: clampNumber(input.lon, -180, 180, DEFAULTS.schedule.lon),
    };
  }

  function normalizeSiteRule(raw) {
    if (!isObject(raw)) return null;
    const rule = {};
    if (ENGINES.includes(raw.engine)) rule.engine = raw.engine;
    for (const knob of KNOBS) {
      if (raw[knob] === undefined || raw[knob] === null || raw[knob] === "") continue;
      const [min, max, fallback] = KNOB_LIMITS[knob];
      rule[knob] = clampNumber(raw[knob], min, max, fallback);
    }
    if (THEMES.includes(raw.theme)) rule.theme = raw.theme;
    if (typeof raw.invertMedia === "boolean") rule.invertMedia = raw.invertMedia;
    if (typeof raw.oled === "boolean") rule.oled = raw.oled;
    if (typeof raw.exclude === "string" && raw.exclude.trim()) {
      rule.exclude = clampString(raw.exclude, MAX_EXCLUDE);
    }
    if (typeof raw.css === "string" && raw.css.trim()) {
      rule.css = clampString(raw.css, MAX_CSS);
    }
    return Object.keys(rule).length ? rule : null;
  }

  function normalizeSettings(raw) {
    const input = isObject(raw) ? raw : {};
    const settings = {
      version: VERSION,
      enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULTS.enabled,
      engine: ENGINES.includes(input.engine) ? input.engine : DEFAULTS.engine,
      theme: THEMES.includes(input.theme) ? input.theme : DEFAULTS.theme,
      preset: PRESETS.includes(input.preset) ? input.preset : DEFAULTS.preset,
      invertMedia:
        typeof input.invertMedia === "boolean" ? input.invertMedia : DEFAULTS.invertMedia,
      oled: typeof input.oled === "boolean" ? input.oled : DEFAULTS.oled,
      skipDark: typeof input.skipDark === "boolean" ? input.skipDark : DEFAULTS.skipDark,
      schedule: normalizeSchedule(input.schedule),
      exclude: clampString(input.exclude, MAX_EXCLUDE),
      css: clampString(input.css, MAX_CSS),
      blocker: normalizeBlocker(input.blocker),
      sites: {},
    };
    for (const knob of KNOBS) {
      const [min, max, fallback] = KNOB_LIMITS[knob];
      settings[knob] = clampNumber(input[knob], min, max, fallback);
    }
    if (isObject(input.sites)) {
      const entries = Object.entries(input.sites).slice(0, MAX_SITES);
      for (const [host, value] of entries) {
        const key = normalizeHost(host);
        if (!key) continue;
        const rule = normalizeSiteRule(value);
        if (rule) settings.sites[key] = rule;
      }
    }
    return settings;
  }

  function pickKnobs(source) {
    const out = {};
    for (const knob of KNOBS) out[knob] = source[knob];
    return out;
  }

  function applyPreset(settings, presetName) {
    const next = normalizeSettings(settings);
    if (!PRESETS.includes(presetName) || presetName === "personalizado") {
      next.preset = "personalizado";
      return next;
    }
    next.preset = presetName;
    Object.assign(next, PRESET_VALUES[presetName]);
    return next;
  }

  function inWindow(nowMinutes, start, end) {
    if (start === end) return true;
    if (start < end) return nowMinutes >= start && nowMinutes < end;
    return nowMinutes >= start || nowMinutes < end;
  }

  /**
   * Amanecer y atardecer en minutos locales. Fórmula NOAA simplificada.
   * Devuelve null en latitudes polares donde no hay cruce.
   */
  function sunTimes(date, lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const rad = Math.PI / 180;
    const startOfYear = Date.UTC(date.getFullYear(), 0, 0);
    const today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    const dayOfYear = Math.floor((today - startOfYear) / 86400000);
    const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + 0.5);
    const eqtime =
      229.18 *
      (0.000075 +
        0.001868 * Math.cos(gamma) -
        0.032077 * Math.sin(gamma) -
        0.014615 * Math.cos(2 * gamma) -
        0.040849 * Math.sin(2 * gamma));
    const decl =
      0.006918 -
      0.399912 * Math.cos(gamma) +
      0.070257 * Math.sin(gamma) -
      0.006758 * Math.cos(2 * gamma) +
      0.000907 * Math.sin(2 * gamma) -
      0.002697 * Math.cos(3 * gamma) +
      0.00148 * Math.sin(3 * gamma);
    const latRad = lat * rad;
    const cosHourAngle =
      Math.cos(90.833 * rad) / (Math.cos(latRad) * Math.cos(decl)) -
      Math.tan(latRad) * Math.tan(decl);
    if (cosHourAngle > 1 || cosHourAngle < -1) return null;
    const hourAngle = Math.acos(cosHourAngle) / rad;
    const sunriseUtc = 720 - 4 * (lon + hourAngle) - eqtime;
    const sunsetUtc = 720 - 4 * (lon - hourAngle) - eqtime;
    const offset = -date.getTimezoneOffset();
    const toLocal = (value) => ((value + offset) % 1440 + 1440) % 1440;
    return { sunrise: toLocal(sunriseUtc), sunset: toLocal(sunsetUtc) };
  }

  function scheduleActive(schedule, now, prefersDark) {
    const config = normalizeSchedule(schedule);
    const minutes = minutesOf(now);
    if (config.mode === "sistema") return !!prefersDark;
    if (config.mode === "horario") {
      return inWindow(minutes, parseTime(config.start), parseTime(config.end));
    }
    if (config.mode === "sol") {
      const times = sunTimes(now, config.lat, config.lon);
      if (!times) {
        return inWindow(minutes, parseTime(config.start), parseTime(config.end));
      }
      return minutes < times.sunrise || minutes >= times.sunset;
    }
    return true;
  }

  function nextDateAt(now, minutes, dayOffset) {
    const date = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + (dayOffset || 0),
      0,
      0,
      0,
      0,
    );
    date.setMinutes(minutes);
    return date;
  }

  /**
   * Momento en el que el horario cambia de estado, o null si no cambia solo.
   */
  function nextFlip(schedule, now) {
    const config = normalizeSchedule(schedule);
    const current = now instanceof Date ? now : new Date();
    if (config.mode !== "horario" && config.mode !== "sol") return null;
    const candidates = [];

    if (config.mode === "sol") {
      for (let day = 0; day <= 1; day += 1) {
        const base = nextDateAt(current, 0, day);
        const times = sunTimes(base, config.lat, config.lon);
        if (!times) continue;
        candidates.push(nextDateAt(current, times.sunrise, day));
        candidates.push(nextDateAt(current, times.sunset, day));
      }
    }

    // Sin salida de sol (latitudes polares): usa el horario fijo de respaldo.
    if (!candidates.length) {
      const start = parseTime(config.start);
      const end = parseTime(config.end);
      for (let day = 0; day <= 1; day += 1) {
        candidates.push(nextDateAt(current, start, day));
        candidates.push(nextDateAt(current, end, day));
      }
    }

    const future = candidates
      .filter((date) => date.getTime() > current.getTime() + 1000)
      .sort((a, b) => a.getTime() - b.getTime());
    return future.length ? future[0] : null;
  }

  /**
   * Ajustes efectivos para un sitio: globales, pisados por la regla del sitio.
   */
  function resolve(settings, host, context) {
    const config = normalizeSettings(settings);
    const ctx = isObject(context) ? context : {};
    const now = ctx.now instanceof Date ? ctx.now : new Date();
    const key = normalizeHost(host);
    const rule = config.sites[key] || null;
    const effective = {
      engine: config.engine,
      theme: config.theme,
      ...pickKnobs(config),
      invertMedia: config.invertMedia,
      oled: config.oled,
      exclude: config.exclude,
      css: config.css,
    };
    if (rule) {
      if (rule.engine) effective.engine = rule.engine;
      if (rule.theme) effective.theme = rule.theme;
      for (const knob of KNOBS) {
        if (rule[knob] !== undefined) effective[knob] = rule[knob];
      }
      if (rule.invertMedia !== undefined) effective.invertMedia = rule.invertMedia;
      if (rule.oled !== undefined) effective.oled = rule.oled;
      effective.exclude = [config.exclude, rule.exclude || ""].filter(Boolean).join("\n");
      effective.css = [config.css, rule.css || ""].filter(Boolean).join("\n");
    }
    const inSchedule = scheduleActive(config.schedule, now, ctx.prefersDark);
    let active = true;
    let reason = "";
    if (!config.enabled) {
      active = false;
      reason = "global-off";
    } else if (effective.engine === "apagado") {
      active = false;
      reason = rule && rule.engine === "apagado" ? "site-off" : "global-off";
    } else if (!inSchedule) {
      active = false;
      reason = "schedule";
    }
    return {
      active,
      engine: active ? effective.engine : "apagado",
      configured: effective.engine,
      cfg: effective,
      host: key,
      siteRule: rule !== null,
      reason,
      schedule: config.schedule,
    };
  }

  function describeReason(reason) {
    switch (reason) {
      case "global-off":
        return "Apagado en todo el navegador";
      case "site-off":
        return "Apagado en este sitio";
      case "schedule":
        return "Fuera del horario configurado";
      default:
        return "Activo";
    }
  }

  function toJson(settings) {
    return JSON.stringify(normalizeSettings(settings), null, 2);
  }

  function fromJson(text) {
    let parsed;
    try {
      parsed = JSON.parse(String(text || ""));
    } catch {
      throw new Error("El archivo no es JSON válido.");
    }
    if (!isObject(parsed)) throw new Error("El JSON no contiene un objeto de ajustes.");
    return normalizeSettings(parsed);
  }

  return {
    KEY,
    VERSION,
    ENGINES,
    SCHEDULES,
    THEMES,
    THEME_LABELS,
    PRESETS,
    PRESET_VALUES,
    KNOBS,
    KNOB_LIMITS,
    MAX_SITES,
    MAX_CSS,
    DARK_KEY,
    DARK_TTL,
    MAX_BLOCKED,
    SOCIAL_SITES,
    DEFAULT_BLOCKED,
    DEFAULTS,
    normalizeHost,
    hostFromUrl,
    isPdfUrl,
    normalizeHostList,
    normalizeBlocker,
    hostMatches,
    blockerState,
    normalizeSettings,
    normalizeSiteRule,
    normalizeSchedule,
    normalizeTime,
    parseTime,
    minutesOf,
    inWindow,
    sunTimes,
    scheduleActive,
    nextFlip,
    resolve,
    applyPreset,
    describeReason,
    toJson,
    fromJson,
    clone,
  };
});
