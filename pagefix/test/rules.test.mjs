import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const PF = require("../lib/rules.js");

const css = (overrides = {}) =>
  PF.canonicalChange(
    {
      title: "Ocultar banner",
      type: "css",
      host: "x.com",
      css: "#banner { display: none !important; }",
      ...overrides,
    },
    { genId: () => "c_test1" },
  );

test("normaliza hosts", () => {
  assert.equal(PF.normalizeHost("WWW.X.com."), "x.com");
  assert.equal(PF.normalizeHost("https://www.x.com/home"), "x.com");
  assert.equal(PF.normalizeHost("x.com:443"), "x.com");
  assert.equal(PF.normalizeHost("localhost"), "localhost");
  assert.equal(PF.normalizeHost("127.0.0.1"), "127.0.0.1");
  assert.equal(PF.normalizeHost(""), "");
  assert.equal(PF.normalizeHost("x..com"), "");
  assert.equal(PF.normalizeHost("x.com/foo"), "");
});

test("hostFromUrl solo acepta http y https", () => {
  assert.equal(PF.hostFromUrl("https://www.x.com/a"), "x.com");
  assert.equal(PF.hostFromUrl("http://127.0.0.1:8799/"), "127.0.0.1");
  assert.equal(PF.hostFromUrl("chrome://extensions"), "");
  assert.equal(PF.hostFromUrl("file:///tmp/a.html"), "");
});

test("matchea rutas por prefijo", () => {
  assert.equal(PF.pathMatches(null, "/cualquiera"), true);
  assert.equal(PF.pathMatches("/home", "/home"), true);
  assert.equal(PF.pathMatches("/home", "/home/"), true);
  assert.equal(PF.pathMatches("/home", "/home/abc"), true);
  assert.equal(PF.pathMatches("/home", "/home2"), false);
  assert.equal(PF.pathMatches("/home", "/"), false);
  assert.equal(PF.pathMatches("/", "/x"), true);
});

test("matchea subdominios solo si el cambio lo pide", () => {
  const base = { host: "x.com", includeSubdomains: false };
  assert.equal(PF.hostMatches(base, "x.com"), true);
  assert.equal(PF.hostMatches(base, "www.x.com"), true);
  assert.equal(PF.hostMatches(base, "mobile.x.com"), false);
  assert.equal(PF.hostMatches({ ...base, includeSubdomains: true }, "mobile.x.com"), true);
  assert.equal(PF.hostMatches(base, "no-x.com"), false);
});

test("crea un cambio CSS válido", () => {
  const result = css();
  assert.equal(result.ok, true);
  assert.equal(result.change.id, "c_test1");
  assert.equal(result.change.host, "x.com");
  assert.equal(result.change.type, "css");
  assert.equal(result.change.enabled, true);
});

test("rechaza CSS inválido", () => {
  assert.equal(css({ title: "" }).error, "title-required");
  assert.equal(css({ css: "" }).error, "css-empty");
  assert.equal(css({ css: "@import url(x.css);" }).error, "css-import");
  assert.equal(css({ css: "body { color: javascript:alert(1) }" }).error, "css-javascript");
  assert.equal(css({ css: "body < div" }).error, "css-angle");
  assert.equal(css({ pathPrefix: "/home?x" }).error, "path-invalid");
});

test("normaliza la ruta y el host forzado", () => {
  const result = PF.canonicalChange(
    {
      title: "Ruta",
      type: "css",
      host: "otro.com",
      pathPrefix: "home/",
      includeSubdomains: true,
      css: "body{}",
    },
    { forBridge: true, forceHost: "X.com", genId: () => "c_test2" },
  );
  assert.equal(result.ok, true);
  assert.equal(result.change.host, "x.com");
  assert.equal(result.change.pathPrefix, "/home");
  assert.equal(result.change.includeSubdomains, false);

  const root = PF.canonicalChange(
    { title: "Raíz", type: "css", host: "x.com", pathPrefix: "/", css: "body{}" },
    { genId: () => "c_test3" },
  );
  assert.equal(root.ok, true);
  assert.equal(root.change.pathPrefix, null);
});

test("valida operaciones DOM", () => {
  const valid = PF.canonicalChange(
    {
      title: "Banner",
      type: "dom",
      host: "x.com",
      ops: [
        { op: "hide", selector: "#banner" },
        { op: "setText", selector: "h1", value: "Hola" },
        { op: "setAttr", selector: "body", name: "data-x", value: "1" },
        { op: "addClass", selector: "main", value: "ancho extra" },
        { op: "insertText", selector: "h1", value: "!", position: "after" },
        { op: "move", selector: ".a", target: ".b", position: "append" },
      ],
    },
    { genId: () => "c_dom1" },
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.change.ops.length, 6);

  const unknown = PF.canonicalChange(
    { title: "X", type: "dom", host: "x.com", ops: [{ op: "explode", selector: "x" }] },
    { genId: () => "c_dom2" },
  );
  assert.equal(unknown.error, "dom-op-unknown");

  const noSelector = PF.canonicalChange(
    { title: "X", type: "dom", host: "x.com", ops: [{ op: "hide", selector: "" }] },
    { genId: () => "c_dom3" },
  );
  assert.equal(noSelector.error, "dom-selector");

  const empty = PF.canonicalChange(
    { title: "X", type: "dom", host: "x.com", ops: [] },
    { genId: () => "c_dom4" },
  );
  assert.equal(empty.error, "dom-empty");
});

test("valida JS y el mundo MAIN del puente", () => {
  const base = {
    title: "Foco",
    type: "js",
    host: "x.com",
    code: "document.body.focus()",
    world: "USER_SCRIPT",
    runAt: "document_idle",
  };
  const ok = PF.canonicalChange(base, { genId: () => "c_js1" });
  assert.equal(ok.ok, true);
  assert.equal(ok.change.world, "USER_SCRIPT");

  const blocked = PF.canonicalChange(
    { ...base, world: "MAIN" },
    { forBridge: true, genId: () => "c_js2" },
  );
  assert.equal(blocked.error, "main-world-off");

  const allowed = PF.canonicalChange(
    { ...base, world: "MAIN" },
    { forBridge: true, allowMain: true, genId: () => "c_js3" },
  );
  assert.equal(allowed.ok, true);
  assert.equal(allowed.change.world, "MAIN");

  assert.equal(
    PF.canonicalChange({ ...base, world: "OTRO" }, { genId: () => "c_js4" }).error,
    "js-world",
  );
  assert.equal(
    PF.canonicalChange({ ...base, runAt: "cuando" }, { genId: () => "c_js5" }).error,
    "js-run-at",
  );
  assert.equal(
    PF.canonicalChange({ ...base, code: "" }, { genId: () => "c_js6" }).error,
    "js-empty",
  );
});

test("fingerprint distingue host, ruta y payload", () => {
  const a = css().change;
  const b = { ...a };
  assert.equal(PF.fingerprint(a), PF.fingerprint(b));
  assert.notEqual(PF.fingerprint(a), PF.fingerprint({ ...a, host: "y.com" }));
  assert.notEqual(PF.fingerprint(a), PF.fingerprint({ ...a, pathPrefix: "/home" }));
  assert.notEqual(PF.fingerprint(a), PF.fingerprint({ ...a, css: "body{color:red}" }));
});

test("arma el CSS del sitio y escapa el comentario", () => {
  const a = css({ title: "Cierre */ body{display:none}" }).change;
  const dom = PF.canonicalChange(
    {
      title: "Ocultar",
      type: "dom",
      host: "x.com",
      ops: [{ op: "hide", selector: "#banner" }],
    },
    { genId: () => "c_dom9" },
  ).change;
  const text = PF.changesToCss([a, dom]);
  assert.match(text, /#banner/);
  assert.match(text, /data-pf-hidden="c_dom9"/);
  assert.equal(text.includes("*/ body"), false);
});

test("arma matches y código de user script", () => {
  const change = PF.canonicalChange(
    {
      title: "JS",
      type: "js",
      host: "x.com",
      includeSubdomains: true,
      pathPrefix: "/home",
      code: "document.body.dataset.x = '1';",
    },
    { genId: () => "c_js9" },
  ).change;
  const matches = PF.jsMatches(change);
  assert.ok(matches.includes("*://x.com/*"));
  assert.ok(matches.includes("*://www.x.com/*"));
  assert.ok(matches.includes("*://*.x.com/*"));

  const ipChange = PF.canonicalChange(
    {
      title: "JS en IP",
      type: "js",
      host: "127.0.0.1",
      code: "document.body.dataset.ip = '1';",
    },
    { genId: () => "c_js_ip" },
  ).change;
  assert.deepEqual(PF.jsMatches(ipChange), ["*://127.0.0.1/*"]);

  const code = PF.jsCode(change);
  assert.match(code, /^\(function \(\) \{/);
  assert.match(code, /location\.pathname/);
  assert.match(code, /dataset\.x/);
});

test("arma el payload de los user scripts", () => {
  const active = PF.canonicalChange(
    {
      title: "JS activo",
      type: "js",
      host: "x.com",
      includeSubdomains: true,
      pathPrefix: "/home",
      code: "document.body.dataset.x = '1';",
      world: "MAIN",
      runAt: "document_start",
    },
    { genId: () => "c_js_active" },
  ).change;
  const off = { ...active, id: "c_js_off", enabled: false };
  const paused = { ...active, id: "c_js_paused", host: "y.com" };
  const state = {
    ...PF.emptyState(),
    pausedHosts: ["y.com"],
    changes: [active, off, paused],
  };
  const scripts = PF.userScriptRegistrations(state);
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].id, "pf_c_js_active");
  assert.equal(scripts[0].world, "MAIN");
  assert.equal(scripts[0].runAt, "document_start");
  assert.ok(scripts[0].matches.includes("*://x.com/*"));
  assert.match(scripts[0].js[0].code, /^\(function \(\) \{/);
  assert.match(scripts[0].js[0].code, /__pfPath/);

  const pausedAll = PF.userScriptRegistrations({
    ...state,
    settings: { ...state.settings, globalPause: true },
  });
  assert.equal(pausedAll.length, 0);
});

test("normaliza el estado y descarta cambios inválidos", () => {
  const raw = {
    settings: { globalPause: true },
    pausedHosts: ["WWW.X.com", "x.com", "con espacio"],
    changes: [
      {
        id: "c_ok",
        title: "Bien",
        type: "css",
        host: "x.com",
        css: "body{}",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      { id: "c_bad", title: "", type: "css", host: "x.com", css: "body{}" },
      { id: "c_ok", title: "Duplicado", type: "css", host: "x.com", css: "body{}" },
    ],
    trash: [
      {
        id: "c_trash",
        title: "Viejo",
        type: "css",
        host: "x.com",
        css: "body{}",
        deletedAt: "2026-01-02T00:00:00.000Z",
      },
    ],
  };
  const state = PF.normalizeState(raw);
  assert.equal(state.settings.globalPause, true);
  assert.deepEqual(state.pausedHosts, ["x.com"]);
  assert.equal(state.changes.length, 1);
  assert.equal(state.trash.length, 1);
});

test("marca los DOM que necesitan recargar", () => {
  const hide = PF.canonicalChange(
    { title: "H", type: "dom", host: "x.com", ops: [{ op: "hide", selector: "#x" }] },
    { genId: () => "c_d1" },
  ).change;
  const remove = PF.canonicalChange(
    { title: "R", type: "dom", host: "x.com", ops: [{ op: "remove", selector: "#x" }] },
    { genId: () => "c_d2" },
  ).change;
  assert.equal(PF.domNeedsReload(hide), false);
  assert.equal(PF.domNeedsReload(remove), true);
  assert.equal(PF.appliesOn("css"), "now");
  assert.equal(PF.appliesOn("js"), "next-load");
});
