import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const MO = require("../lib/settings.js");

test("normaliza con los valores por defecto", () => {
  const settings = MO.normalizeSettings(null);
  assert.equal(settings.enabled, true);
  assert.equal(settings.engine, "auto");
  assert.equal(settings.preset, "equilibrado");
  assert.equal(settings.brightness, 100);
  assert.equal(settings.invertMedia, true);
  assert.deepEqual(settings.sites, {});
  assert.equal(settings.blocker.enabled, true);
  assert.ok(settings.blocker.sites.includes("facebook.com"));
  assert.ok(settings.blocker.sites.includes("youtube.com"));
  assert.deepEqual(settings.blocker.exceptions, []);
});

test("recorta números fuera de rango", () => {
  const settings = MO.normalizeSettings({
    brightness: 999,
    contrast: -20,
    sepia: -5,
    saturation: 500,
    dim: 90,
  });
  assert.equal(settings.brightness, 150);
  assert.equal(settings.contrast, 50);
  assert.equal(settings.sepia, 0);
  assert.equal(settings.saturation, 200);
  assert.equal(settings.dim, 60);
});

test("normaliza el dominio", () => {
  assert.equal(MO.normalizeHost("https://WWW.Ejemplo.com:8080/ruta?x=1"), "ejemplo.com");
  assert.equal(MO.normalizeHost("  sub.ejemplo.com  "), "sub.ejemplo.com");
  assert.equal(MO.normalizeHost(""), "");
  assert.equal(MO.normalizeHost("no vale/"), "");
});

test("extrae la clave de host de una URL, incluida file:", () => {
  assert.equal(MO.hostFromUrl("https://WWW.Ejemplo.com:8080/ruta?x=1"), "ejemplo.com");
  assert.equal(MO.hostFromUrl("file:///E:/Temp/apunte.html"), "file");
  assert.equal(MO.hostFromUrl("file:///C:/index.htm"), "file");
  assert.equal(MO.hostFromUrl("chrome://extensions"), "");
  assert.equal(MO.hostFromUrl(""), "");
});

test("reconoce URLs de PDF para usar el filtro de hoja", () => {
  assert.equal(MO.isPdfUrl("https://ejemplo.com/archivo.PDF?x=1"), true);
  assert.equal(MO.isPdfUrl("file:///E:/Temp/apunte.pdf"), true);
  assert.equal(MO.isPdfUrl("https://ejemplo.com/nota.html"), false);
  assert.equal(MO.isPdfUrl(""), false);
});

test("normaliza y aplica el tema elegido", () => {
  assert.equal(MO.normalizeSettings({ theme: "azul" }).theme, "azul");
  assert.equal(MO.normalizeSettings({ theme: "no-vale" }).theme, "clasico");
  const settings = MO.normalizeSettings({
    theme: "sepia",
    sites: { "ejemplo.com": { theme: "verde" } },
  });
  assert.equal(MO.resolve(settings, "ejemplo.com").cfg.theme, "verde");
  assert.equal(MO.resolve(settings, "otro.com").cfg.theme, "sepia");
});

test("apagado global no se pisa con una regla de sitio", () => {
  const settings = MO.normalizeSettings({
    enabled: false,
    sites: { "ejemplo.com": { engine: "filtro" } },
  });
  const result = MO.resolve(settings, "ejemplo.com", { now: new Date() });
  assert.equal(result.active, false);
  assert.equal(result.reason, "global-off");
});

test("una regla con motor apagado apaga solo ese sitio", () => {
  const settings = MO.normalizeSettings({
    sites: { "ejemplo.com": { engine: "apagado" } },
  });
  const off = MO.resolve(settings, "ejemplo.com", { now: new Date() });
  const on = MO.resolve(settings, "otro.com", { now: new Date() });
  assert.equal(off.active, false);
  assert.equal(off.reason, "site-off");
  assert.equal(on.active, true);
  assert.equal(on.engine, "auto");
});

test("la regla del sitio pisa motor y perillas", () => {
  const settings = MO.normalizeSettings({
    brightness: 100,
    engine: "auto",
    sites: { "ejemplo.com": { engine: "nativo", brightness: 80, oled: true } },
  });
  const result = MO.resolve(settings, "ejemplo.com", { now: new Date() });
  assert.equal(result.engine, "nativo");
  assert.equal(result.cfg.brightness, 80);
  assert.equal(result.cfg.contrast, 100);
  assert.equal(result.cfg.oled, true);
  assert.equal(result.siteRule, true);
});

test("combina el CSS global y el del sitio", () => {
  const settings = MO.normalizeSettings({
    css: ".global{}",
    exclude: ".logo",
    sites: { "ejemplo.com": { css: ".local{}", exclude: "#banner" } },
  });
  const result = MO.resolve(settings, "ejemplo.com", { now: new Date() });
  assert.match(result.cfg.css, /\.global/);
  assert.match(result.cfg.css, /\.local/);
  assert.match(result.cfg.exclude, /\.logo/);
  assert.match(result.cfg.exclude, /#banner/);
});

test("el horario nocturno cruza la medianoche", () => {
  const schedule = { mode: "horario", start: "20:00", end: "07:00" };
  const at = (hour, minute) => new Date(2026, 10, 20, hour, minute);
  assert.equal(MO.scheduleActive(schedule, at(21, 0), false), true);
  assert.equal(MO.scheduleActive(schedule, at(3, 0), false), true);
  assert.equal(MO.scheduleActive(schedule, at(12, 0), false), false);
  assert.equal(MO.scheduleActive(schedule, at(7, 0), false), false);
});

test("el horario diurno no cruza la medianoche", () => {
  const schedule = { mode: "horario", start: "09:00", end: "18:00" };
  const at = (hour) => new Date(2026, 10, 20, hour, 0);
  assert.equal(MO.scheduleActive(schedule, at(10), false), true);
  assert.equal(MO.scheduleActive(schedule, at(8), false), false);
  assert.equal(MO.scheduleActive(schedule, at(18), false), false);
});

test("el modo sistema sigue la preferencia del navegador", () => {
  const schedule = { mode: "sistema" };
  const now = new Date(2026, 10, 20, 12, 0);
  assert.equal(MO.scheduleActive(schedule, now, true), true);
  assert.equal(MO.scheduleActive(schedule, now, false), false);
});

test("calcula amanecer y atardecer de Buenos Aires", () => {
  const november = MO.sunTimes(new Date(2026, 10, 20, 12, 0), -34.6, -58.4);
  const june = MO.sunTimes(new Date(2026, 5, 21, 12, 0), -34.6, -58.4);
  assert.ok(november.sunrise > 300 && november.sunrise < 420);
  assert.ok(november.sunset > 1080 && november.sunset < 1260);
  assert.ok(june.sunrise > november.sunrise);
  assert.equal(MO.sunTimes(new Date(2026, 10, 20), 80, 0), null);
});

test("el próximo cambio está en el futuro", () => {
  const now = new Date(2026, 10, 20, 21, 30);
  const next = MO.nextFlip({ mode: "horario", start: "20:00", end: "07:00" }, now);
  assert.ok(next instanceof Date);
  assert.ok(next.getTime() > now.getTime());
  assert.ok(next.getTime() - now.getTime() <= 24 * 60 * 60 * 1000);
  assert.equal(MO.nextFlip({ mode: "siempre" }, now), null);
});

test("el modo sol usa el horario si faltan coordenadas", () => {
  const schedule = { mode: "sol", lat: 0, lon: 0, start: "20:00", end: "07:00" };
  assert.equal(typeof MO.scheduleActive(schedule, new Date(2026, 10, 20, 23, 0), false), "boolean");
  const invalid = MO.normalizeSettings({ schedule: { mode: "sol", lat: "x" } });
  assert.equal(typeof invalid.schedule.lat, "number");
});

test("el modo sol cae al horario fijo en latitudes polares", () => {
  const schedule = { mode: "sol", lat: 80, lon: 0, start: "20:00", end: "07:00" };
  const now = new Date(2026, 10, 20, 21, 30);
  assert.equal(MO.scheduleActive(schedule, now, false), true);
  const next = MO.nextFlip(schedule, now);
  assert.ok(next instanceof Date);
  assert.ok(next.getTime() > now.getTime());
});

test("aplica presets sin perder reglas de sitio", () => {
  const base = MO.normalizeSettings({ sites: { "ejemplo.com": { engine: "filtro" } } });
  const next = MO.applyPreset(base, "intenso");
  assert.equal(next.preset, "intenso");
  assert.equal(next.contrast, 106);
  assert.equal(next.sites["ejemplo.com"].engine, "filtro");
});

test("importa y exporta JSON", () => {
  const exported = MO.toJson({ brightness: 120, sites: { "ejemplo.com": { engine: "nativo" } } });
  const imported = MO.fromJson(exported);
  assert.equal(imported.brightness, 120);
  assert.equal(imported.sites["ejemplo.com"].engine, "nativo");
  assert.throws(() => MO.fromJson("{"), /JSON/);
  assert.throws(() => MO.fromJson("[]"), /objeto/);
});

test("descarta reglas de sitio inválidas", () => {
  const settings = MO.normalizeSettings({
    sites: { "": { engine: "filtro" }, "ok.com": { engine: "inventado" } },
  });
  assert.deepEqual(Object.keys(settings.sites), []);
});

test("normaliza la lista de bloqueo y sus exceptiones", () => {
  const settings = MO.normalizeSettings({
    blocker: {
      enabled: false,
      sites: ["https://WWW.Facebook.com/x", "facebook.com", "  X.com ", "", "no vale/"],
      exceptions: ["docs.google.com", null, "docs.google.com"],
    },
  });
  assert.equal(settings.blocker.enabled, false);
  assert.deepEqual(settings.blocker.sites, ["facebook.com", "x.com"]);
  assert.deepEqual(settings.blocker.exceptions, ["docs.google.com"]);
});

test("una lista de bloqueo vacía se respeta", () => {
  const settings = MO.normalizeSettings({ blocker: { sites: [] } });
  assert.deepEqual(settings.blocker.sites, []);
  assert.equal(settings.blocker.enabled, true);
});

test("el dominio cubre a sus subdominios y no a los parecidos", () => {
  assert.equal(MO.hostMatches("facebook.com", ["facebook.com"]), true);
  assert.equal(MO.hostMatches("m.facebook.com", ["facebook.com"]), true);
  assert.equal(MO.hostMatches("web.facebook.com", ["facebook.com"]), true);
  assert.equal(MO.hostMatches("notfacebook.com", ["facebook.com"]), false);
  assert.equal(MO.hostMatches("facebook.com.ejemplo.com", ["facebook.com"]), false);
  assert.equal(MO.hostMatches("x.com", ["facebook.com", "twitter.com"]), false);
});

test("bloquea solo si la extensión y el bloqueo están encendidos", () => {
  const base = MO.normalizeSettings({
    blocker: { enabled: true, sites: ["facebook.com"], exceptions: [] },
  });
  const blocked = MO.blockerState(base, "m.facebook.com");
  assert.deepEqual(blocked, {
    enabled: true,
    listed: true,
    allowed: false,
    blocked: true,
    host: "m.facebook.com",
  });

  const blockerOff = MO.normalizeSettings({ ...base, blocker: { ...base.blocker, enabled: false } });
  assert.equal(MO.blockerState(blockerOff, "facebook.com").blocked, false);

  const globalOff = MO.normalizeSettings({ ...base, enabled: false });
  assert.equal(MO.blockerState(globalOff, "facebook.com").blocked, false);

  const allowed = MO.normalizeSettings({
    ...base,
    blocker: { ...base.blocker, exceptions: ["m.facebook.com"] },
  });
  assert.equal(MO.blockerState(allowed, "m.facebook.com").blocked, false);
  assert.equal(MO.blockerState(allowed, "facebook.com").blocked, true);

  assert.equal(MO.blockerState(base, "ejemplo.com").blocked, false);
});
