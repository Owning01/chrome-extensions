import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ENGINE = require("../lib/engine-css.js");

const base = {
  engine: "filtro",
  brightness: 100,
  contrast: 100,
  sepia: 0,
  saturation: 100,
  warm: 0,
  dim: 0,
  invertMedia: true,
  oled: false,
  exclude: "",
  css: "",
};

test("un motor apagado no genera CSS", () => {
  assert.equal(ENGINE.buildCss({ ...base, engine: "apagado" }), "");
  assert.equal(ENGINE.buildCss({}), "");
});

test("el filtro invierte la página y respeta los medios", () => {
  const css = ENGINE.buildCss(base, { host: "ejemplo.com" });
  assert.match(css, /filter: invert\(1\) hue-rotate\(180deg\)/);
  assert.match(css, /img, picture, video/);
  assert.match(css, /iframe/);
  assert.match(css, /hue-rotate/);
  assert.match(css, /color-scheme: light/);
});

test("invertMedia en false deja los medios invertidos", () => {
  const css = ENGINE.buildCss({ ...base, invertMedia: false });
  assert.doesNotMatch(css, /html:root :is\(img/);
  assert.match(css, /invert\(1\)/);
});

test("suma brillo, contraste, sepia y saturación", () => {
  const css = ENGINE.buildCss({
    ...base,
    brightness: 120,
    contrast: 90,
    sepia: 10,
    saturation: 80,
    warm: 50,
    dim: 20,
  });
  assert.match(css, /brightness\(0\.96\)/);
  assert.match(css, /contrast\(0\.9\)/);
  assert.match(css, /sepia\(0\.325\)/);
  assert.match(css, /saturate\(0\.8\)/);
});

test("el motor nativo no invierte", () => {
  const css = ENGINE.buildCss({ ...base, engine: "nativo" });
  assert.match(css, /color-scheme: dark/);
  assert.match(css, /#0f1113/);
  assert.doesNotMatch(css, /invert\(1\)/);
});

test("OLED usa negro puro", () => {
  const css = ENGINE.buildCss({ ...base, engine: "nativo", oled: true });
  assert.match(css, /#000000/);
  assert.doesNotMatch(css, /#0f1113/);
});

test("el modo nativo dibuja las capas de luz y atenuación", () => {
  const css = ENGINE.buildCss({ ...base, engine: "nativo", warm: 40, dim: 25 });
  assert.match(css, /html:root::before/);
  assert.match(css, /html:root::after/);
  assert.match(css, /rgba\(0, 0, 0, 0\.25\)/);
  assert.match(css, /mix-blend-mode: multiply/);
});

test("cada tema cambia el fondo y el matiz", () => {
  const azul = ENGINE.buildCss({ ...base, engine: "nativo", theme: "azul" });
  assert.match(azul, /#0b1622/);
  const sepia = ENGINE.buildCss({ ...base, engine: "nativo", theme: "sepia" });
  assert.match(sepia, /#1c1712/);
  const filtrado = ENGINE.buildCss({ ...base, theme: "azul" });
  assert.match(filtrado, /hue-rotate\(165deg\)/);
  assert.match(filtrado, /#f4e9dd/);
  assert.equal(ENGINE.buildCss(base).includes("hue-rotate(165deg)"), false);
});

test("la tabla del PDF conserva el gris de los costados", () => {
  const tables = ENGINE.pdfTables(base, 40);
  assert.equal(tables.length, 3);
  const tones = [15, 17, 19];
  const mapped = (tone, input) =>
    Number(((255 + ((tone - 255) * input) / 255) / 255).toFixed(3));
  tables.forEach((table, index) => {
    const values = table.split(" ").map(Number);
    assert.equal(values.length, 256);
    assert.equal(values[0], 1);
    assert.equal(values[40], 0.157);
    assert.equal(values[20], mapped(tones[index], 20));
    assert.equal(values[255], mapped(tones[index], 255));
  });
  const azul = ENGINE.pdfTables({ ...base, theme: "azul" }, 40);
  assert.equal(azul[2].split(" ")[255], "0.133");
  // El texto gris medio tiene que quedar claro, no casi negro.
  assert.ok(Number(azul[0].split(" ")[100]) > 0.6);
});

test("el CSS propio se inyecta al final", () => {
  const css = ENGINE.buildCss({ ...base, css: ".tarjeta { color: red; }" });
  assert.ok(css.trimEnd().endsWith(".tarjeta { color: red; }"));
});

test("los selectores excluidos se reinvierten y se limpian", () => {
  assert.deepEqual(ENGINE.exclusionList(".logo\n#banner, body\n*"), [".logo", "#banner"]);
  assert.deepEqual(ENGINE.exclusionList("a { }"), []);
  assert.deepEqual(ENGINE.exclusionList(""), []);
  const css = ENGINE.buildCss({ ...base, exclude: ".logo" });
  assert.match(css, /html:root :is\(\.logo\) \{ filter: invert/);
});

test("la luminancia va de 0 a 1 y descarta lo transparente", () => {
  assert.equal(ENGINE.luminance("rgb(255, 255, 255)"), 1);
  assert.equal(ENGINE.luminance("rgba(0, 0, 0, 1)"), 0);
  assert.equal(ENGINE.luminance("rgba(0, 0, 0, 0)"), null);
  assert.equal(ENGINE.luminance("transparent"), null);
  assert.ok(ENGINE.luminance("rgb(128, 128, 128)") > 0.2);
});

test("el CSS de impresión neutraliza el filtro", () => {
  const css = ENGINE.buildCss(base);
  assert.match(css, /@media print/);
  assert.match(css, /filter: none !important/);
});
