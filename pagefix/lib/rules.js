/**
 * PageFix — reglas compartidas.
 *
 * Se carga como script clásico en el content script, el service worker y el
 * panel. En Node se puede requerir con createRequire para los tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.PF = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const KEY = "pagefix:v1";
  const VERSION = 1;
  const MAX_CSS = 100000;
  const MAX_JS = 200000;
  const MAX_NOTE = 500;
  const MAX_OPS = 50;
  const MAX_TITLE = 80;
  const TYPES = ["css", "dom", "js"];
  const WORLDS = ["USER_SCRIPT", "MAIN"];
  const RUN_AT = ["document_start", "document_end", "document_idle"];
  const OP_NAMES = [
    "hide",
    "remove",
    "setText",
    "setAttr",
    "removeAttr",
    "addClass",
    "removeClass",
    "insertText",
    "move",
  ];
  const POSITIONS = ["before", "after", "prepend", "append"];

  const DEFAULT_SETTINGS = {
    globalPause: false,
    agentWrites: true,
    agentScriptWrites: true,
    agentMainWorld: false,
  };

  const isObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const clampString = (value, max) => {
    const text = value === undefined || value === null ? "" : String(value);
    return text.length > max ? text.slice(0, max) : text;
  };

  function normalizeHost(value) {
    let host = String(value || "").trim().toLowerCase();
    if (!host) return "";
    if (host.includes("://")) {
      try {
        const url = new URL(host);
        host = url.hostname;
      } catch {
        return "";
      }
    }
    host = host.replace(/:\d+$/, "").replace(/\.$/, "");
    while (host.startsWith("www.")) host = host.slice(4);
    if (!host || host === "." || host === "..") return "";
    if (host.includes("..")) return "";
    if (host.startsWith(".") || host.endsWith(".")) return "";
    // Dominio normal, localhost o IPv6 entre corchetes.
    if (!/^(localhost|\[[0-9a-f:]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/i.test(host)) {
      return "";
    }
    return host;
  }

  function hostFromUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return normalizeHost(parsed.hostname);
    } catch {
      return "";
    }
  }

  function isHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || ""));
  }

  function normalizePath(value) {
    if (value === undefined || value === null) return null;
    let path = String(value).trim();
    if (!path) return null;
    if (path === "/") return null;
    if (!path.startsWith("/")) path = "/" + path;
    path = path.replace(/\/+$/, "");
    if (/[?#]/.test(path)) return null;
    if (path.length > 300) return null;
    return path || null;
  }

  function pathMatches(pathPrefix, pathname) {
    if (!pathPrefix) return true;
    const prefix = normalizePath(pathPrefix);
    if (!prefix) return true;
    const path = String(pathname || "/");
    return path === prefix || path.startsWith(prefix + "/");
  }

  function hostMatches(change, host) {
    const current = normalizeHost(host);
    const target = normalizeHost(change && change.host);
    if (!current || !target) return false;
    if (current === target) return true;
    return Boolean(change.includeSubdomains) && current.endsWith("." + target);
  }

  function changeMatches(change, host, pathname) {
    return (
      change &&
      change.enabled !== false &&
      hostMatches(change, host) &&
      pathMatches(change.pathPrefix, pathname)
    );
  }

  function isPaused(state, host) {
    const current = normalizeHost(host);
    if (!state) return false;
    if (state.settings && state.settings.globalPause) return true;
    return (state.pausedHosts || []).some((item) => normalizeHost(item) === current);
  }

  function applicableChanges(state, host, pathname) {
    if (!state || isPaused(state, host)) return [];
    return (state.changes || []).filter((change) =>
      changeMatches(change, host, pathname),
    );
  }

  function newId() {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
      return "c_" + cryptoApi.randomUUID().replace(/-/g, "");
    }
    return (
      "c_" +
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 10)
    );
  }

  function validIso(value) {
    return typeof value === "string" && !Number.isNaN(Date.parse(value));
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function bad(error) {
    return { ok: false, error };
  }

  function validSelector(selector) {
    const text = String(selector || "").trim();
    return text.length > 0 && text.length <= 500;
  }

  function validClassTokens(value) {
    const text = String(value || "").trim();
    if (!text || text.length > 200) return false;
    const tokens = text.split(/\s+/);
    return tokens.every((token) => /^[^\s.]+$/.test(token));
  }

  function validateCss(change) {
    const css = String(change.css || "");
    if (!css.trim()) return bad("css-empty");
    if (css.length > MAX_CSS) return bad("css-too-large");
    if (/@import\b/i.test(css)) return bad("css-import");
    if (/javascript\s*:/i.test(css)) return bad("css-javascript");
    if (/expression\s*\(/i.test(css)) return bad("css-expression");
    if (css.includes("<")) return bad("css-angle");
    return { ok: true, css };
  }

  function validateOps(change) {
    const raw = Array.isArray(change.ops) ? change.ops : [];
    if (!raw.length) return bad("dom-empty");
    if (raw.length > MAX_OPS) return bad("dom-too-many");
    const ops = [];
    for (const item of raw) {
      if (!isObject(item)) return bad("dom-op-invalid");
      const name = String(item.op || "");
      if (!OP_NAMES.includes(name)) return bad("dom-op-unknown");
      if (!validSelector(item.selector)) return bad("dom-selector");
      const op = { op: name, selector: String(item.selector).trim() };
      if (name === "setText" || name === "insertText") {
        if (typeof item.value !== "string" || item.value.length > 10000) {
          return bad("dom-value");
        }
        op.value = item.value;
        if (name === "insertText") {
          const position = String(item.position || "after");
          if (!POSITIONS.includes(position)) return bad("dom-position");
          op.position = position;
        }
      }
      if (name === "setAttr" || name === "removeAttr") {
        const attr = String(item.name || "").trim();
        if (!attr || attr.length > 100 || /[\s"'=<>]/.test(attr)) {
          return bad("dom-attr");
        }
        op.name = attr;
        if (name === "setAttr") {
          if (typeof item.value !== "string" || item.value.length > 5000) {
            return bad("dom-attr-value");
          }
          op.value = item.value;
        }
      }
      if (name === "addClass" || name === "removeClass") {
        if (!validClassTokens(item.value)) return bad("dom-class");
        op.value = String(item.value).trim();
      }
      if (name === "move") {
        if (!validSelector(item.target)) return bad("dom-target");
        const position = String(item.position || "append");
        if (!POSITIONS.includes(position)) return bad("dom-position");
        op.target = String(item.target).trim();
        op.position = position;
      }
      ops.push(op);
    }
    return { ok: true, ops };
  }

  function validateJs(change, opts) {
    const code = String(change.code || "");
    if (!code.trim()) return bad("js-empty");
    if (code.length > MAX_JS) return bad("js-too-large");
    const world = String(change.world || "USER_SCRIPT");
    if (!WORLDS.includes(world)) return bad("js-world");
    if (opts.forBridge && world === "MAIN" && !opts.allowMain) {
      return bad("main-world-off");
    }
    const runAt = String(change.runAt || "document_idle");
    if (!RUN_AT.includes(runAt)) return bad("js-run-at");
    return { ok: true, code, world, runAt };
  }

  /**
   * Normaliza y valida un cambio.
   * opts: { forBridge, allowMain, forceHost, forceSource, now, genId, requireId }
   */
  function canonicalChange(input, opts) {
    opts = opts || {};
    if (!isObject(input)) return bad("change-invalid");

    const title = clampString(input.title, MAX_TITLE + 1).trim();
    if (!title) return bad("title-required");
    if (title.length > MAX_TITLE) return bad("title-too-long");

    const type = String(input.type || "css");
    if (!TYPES.includes(type)) return bad("type-invalid");

    let host = normalizeHost(opts.forceHost || input.host);
    if (!host) return bad("host-invalid");

    let includeSubdomains = Boolean(input.includeSubdomains);
    if (opts.forBridge) includeSubdomains = false;

    const rawPath = input.pathPrefix;
    let pathPrefix = normalizePath(rawPath);
    const rawPathText = rawPath === undefined || rawPath === null ? "" : String(rawPath).trim();
    if (rawPathText && rawPathText !== "/" && !pathPrefix) {
      return bad("path-invalid");
    }

    let source = String(input.source || "manual");
    if (!["agent", "manual", "import"].includes(source)) source = "manual";
    if (opts.forceSource) source = opts.forceSource;

    const change = {
      id: "",
      title,
      type,
      enabled: input.enabled === undefined ? true : Boolean(input.enabled),
      host,
      includeSubdomains,
      pathPrefix,
      source,
      note: clampString(input.note, MAX_NOTE),
      createdAt: validIso(input.createdAt) ? input.createdAt : opts.now || nowIso(),
      updatedAt: validIso(input.updatedAt) ? input.updatedAt : opts.now || nowIso(),
    };

    const id = String(input.id || "").trim();
    if (/^c_[a-z0-9_]+$/i.test(id)) {
      change.id = id;
    } else if (opts.requireId) {
      return bad("id-invalid");
    } else {
      change.id = (opts.genId || newId)();
    }

    if (type === "css") {
      const result = validateCss(input);
      if (!result.ok) return result;
      change.css = result.css;
    } else if (type === "dom") {
      const result = validateOps(input);
      if (!result.ok) return result;
      change.ops = result.ops;
    } else {
      const result = validateJs(input, opts);
      if (!result.ok) return result;
      change.code = result.code;
      change.world = result.world;
      change.runAt = result.runAt;
    }

    return { ok: true, change };
  }

  function fingerprint(change) {
    if (!change) return "";
    const base = [
      normalizeHost(change.host),
      Boolean(change.includeSubdomains),
      normalizePath(change.pathPrefix) || "",
      change.type,
    ];
    if (change.type === "css") base.push(change.css || "");
    if (change.type === "dom") base.push(JSON.stringify(change.ops || []));
    if (change.type === "js") {
      base.push(change.code || "", change.world || "USER_SCRIPT", change.runAt || "document_idle");
    }
    return JSON.stringify(base);
  }

  function normalizeSettings(raw) {
    const source = isObject(raw) ? raw : {};
    return {
      globalPause: Boolean(source.globalPause),
      agentWrites: source.agentWrites === undefined ? true : Boolean(source.agentWrites),
      agentScriptWrites:
        source.agentScriptWrites === undefined
          ? true
          : Boolean(source.agentScriptWrites),
      agentMainWorld: Boolean(source.agentMainWorld),
    };
  }

  function normalizeState(raw) {
    const source = isObject(raw) ? raw : {};
    const settings = normalizeSettings(source.settings);
    const pausedHosts = [];
    for (const item of Array.isArray(source.pausedHosts) ? source.pausedHosts : []) {
      const host = normalizeHost(item);
      if (host && !pausedHosts.includes(host)) pausedHosts.push(host);
    }

    const changes = [];
    const seen = new Set();
    for (const item of Array.isArray(source.changes) ? source.changes : []) {
      const result = canonicalChange(item, { requireId: true, now: nowIso() });
      if (!result.ok) continue;
      if (seen.has(result.change.id)) continue;
      seen.add(result.change.id);
      changes.push(result.change);
    }

    const trash = [];
    for (const item of Array.isArray(source.trash) ? source.trash : []) {
      const result = canonicalChange(item, { requireId: true, now: nowIso() });
      if (!result.ok) continue;
      const deletedAt = validIso(item.deletedAt) ? item.deletedAt : nowIso();
      if (trash.some((entry) => entry.id === result.change.id)) continue;
      trash.push({ ...result.change, deletedAt });
    }

    return { version: VERSION, settings, pausedHosts, changes, trash };
  }

  function emptyState() {
    return {
      version: VERSION,
      settings: { ...DEFAULT_SETTINGS },
      pausedHosts: [],
      changes: [],
      trash: [],
    };
  }

  function cssForChange(change) {
    if (!change) return "";
    if (change.type === "css") return change.css || "";
    if (change.type === "dom" && (change.ops || []).some((op) => op.op === "hide")) {
      return `[data-pf-hidden="${change.id}"]{display:none!important;}`;
    }
    return "";
  }

  function changesToCss(changes) {
    return (changes || [])
      .map((change) => {
        const css = cssForChange(change);
        const title = String(change.title || "")
          .replace(/\*\//g, "* /")
          .replace(/[\r\n]+/g, " ");
        return css ? `/* pf:${change.id} ${title} */\n${css}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
  }

  function domNeedsReload(change) {
    return (
      change &&
      change.type === "dom" &&
      (change.ops || []).some((op) => op.op === "remove" || op.op === "move")
    );
  }

  function appliesOn(type) {
    return type === "js" ? "next-load" : "now";
  }

  function summary(change) {
    if (!change) return "";
    if (change.type === "css") {
      const lines = String(change.css || "")
        .split("\n")
        .filter((line) => line.trim()).length;
      return `CSS · ${lines} ${lines === 1 ? "línea" : "líneas"}`;
    }
    if (change.type === "dom") {
      const count = (change.ops || []).length;
      return `DOM · ${count} ${count === 1 ? "operación" : "operaciones"}`;
    }
    return `JS · ${change.world === "MAIN" ? "MAIN" : "aislado"}`;
  }

  function publicChange(change) {
    return {
      id: change.id,
      title: change.title,
      type: change.type,
      enabled: change.enabled,
      host: change.host,
      includeSubdomains: change.includeSubdomains,
      pathPrefix: change.pathPrefix,
      summary: summary(change),
    };
  }

  function exportState(state) {
    return {
      app: "pagefix",
      version: VERSION,
      exportedAt: nowIso(),
      settings: state.settings,
      pausedHosts: state.pausedHosts,
      changes: state.changes,
    };
  }

  function jsMatches(change) {
    const host = normalizeHost(change.host);
    if (!host) return [];
    const isIp =
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || /^\[[0-9a-f:]+\]$/i.test(host);
    const patterns = [`*://${host}/*`];
    // www.127.0.0.1 no es un host válido para Chrome.
    if (!isIp) patterns.push(`*://www.${host}/*`);
    if (change.includeSubdomains) patterns.push(`*://*.${host}/*`);
    return [...new Set(patterns)];
  }

  function jsCode(change) {
    const prefix = normalizePath(change.pathPrefix);
    // Siempre se envuelve: dos reglas no comparten const/let en el mismo mundo.
    const guard = prefix
      ? `const __pfPath = ${JSON.stringify(prefix)};\n` +
        `if (location.pathname !== __pfPath && !location.pathname.startsWith(__pfPath + "/")) return;\n`
      : "";
    return `(function () {\n${guard}${change.code}\n})();`;
  }

  /**
   * Payload listo para chrome.userScripts.register. Solo reglas JS activas y
   * con el sitio sin pausa. El service worker lo usa tal cual.
   */
  function userScriptRegistrations(state) {
    return (state?.changes || [])
      .filter(
        (change) =>
          change.type === "js" &&
          change.enabled &&
          !isPaused(state, change.host),
      )
      .map((change) => ({
        id: "pf_" + change.id.replace(/[^a-zA-Z0-9_]/g, "_"),
        matches: jsMatches(change),
        js: [{ code: jsCode(change) }],
        runAt: change.runAt || "document_idle",
        world: change.world === "MAIN" ? "MAIN" : "USER_SCRIPT",
        allFrames: false,
      }));
  }

  return {
    KEY,
    VERSION,
    MAX_CSS,
    MAX_JS,
    MAX_NOTE,
    MAX_OPS,
    MAX_TITLE,
    TYPES,
    WORLDS,
    RUN_AT,
    OP_NAMES,
    POSITIONS,
    DEFAULT_SETTINGS,
    normalizeHost,
    hostFromUrl,
    isHttpUrl,
    normalizePath,
    pathMatches,
    hostMatches,
    changeMatches,
    isPaused,
    applicableChanges,
    newId,
    canonicalChange,
    fingerprint,
    normalizeSettings,
    normalizeState,
    emptyState,
    cssForChange,
    changesToCss,
    domNeedsReload,
    appliesOn,
    summary,
    publicChange,
    exportState,
    jsMatches,
    jsCode,
    userScriptRegistrations,
    nowIso,
  };
});
