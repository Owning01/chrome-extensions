import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const G = require("../lib/geometry.js");

const VIEWPORT = { width: 1000, height: 800 };
const rect = (left, top, width, height) => ({ left, top, width, height });

test("reconoce el mismo rectángulo con tolerancia", () => {
  assert.equal(
    G.sameRect(rect(10, 10, 100, 100), rect(11, 9, 101, 99)),
    true,
  );
  assert.equal(G.sameRect(rect(10, 10, 100, 100), rect(13, 10, 100, 100)), false);
  assert.equal(G.sameRect(rect(10, 10, 100, 100), rect(10, 10, 100, 100), 0), true);
  assert.equal(G.sameRect(null, rect(0, 0, 1, 1)), false);
});

test("contiene puntos, incluidos los bordes", () => {
  const box = rect(10, 10, 100, 50);
  assert.equal(G.rectContains(box, { x: 10, y: 10 }), true);
  assert.equal(G.rectContains(box, { x: 110, y: 60 }), true);
  assert.equal(G.rectContains(box, { x: 111, y: 30 }), false);
  assert.equal(G.rectContains(box, { x: 50, y: 9 }), false);
});

test("elige el video más chico bajo el puntero", () => {
  const big = { id: "grande", rect: rect(0, 0, 500, 500) };
  const small = { id: "chico", rect: rect(100, 100, 200, 200) };
  assert.equal(G.pickAt([big, small], { x: 150, y: 150 }), small);
  assert.equal(G.pickAt([big, small], { x: 20, y: 20 }), big);
  assert.equal(G.pickAt([big], { x: 600, y: 600 }), null);
  assert.equal(
    G.pickAt([{ rect: rect(0, 0, 0, 0) }], { x: 0, y: 0 }),
    null,
  );
  assert.equal(G.pickAt([], { x: 0, y: 0 }), null);
});

test("la barra se apoya en el borde inferior del video", () => {
  const box = G.barBox(rect(100, 100, 400, 600), VIEWPORT);
  assert.deepEqual(box, { left: 100, top: 656, width: 400, height: 44 });
});

test("no hay barra fuera de pantalla ni en videos chicos", () => {
  assert.equal(G.barBox(rect(100, 900, 400, 200), VIEWPORT), null);
  assert.equal(G.barBox(rect(100, -300, 400, 200), VIEWPORT), null);
  assert.equal(G.barBox(rect(100, 100, 150, 300), VIEWPORT), null);
  assert.equal(G.barBox(null, VIEWPORT), null);
  assert.equal(G.barBox(rect(0, 0, 0, 0), VIEWPORT), null);
});

test("un video alto con el borde inferior fuera de la ventana no recibe barra", () => {
  assert.equal(G.barBox(rect(100, 700, 400, 300), VIEWPORT), null);
});

test("si el video es más ancho que la ventana, la barra entra igual", () => {
  const box = G.barBox(rect(-300, 100, 1400, 500), VIEWPORT);
  assert.ok(box);
  assert.equal(box.width, 984);
  assert.equal(box.left, 8);
});

test("un video asomado por arriba mantiene la barra en su borde", () => {
  const box = G.barBox(rect(100, -200, 400, 500), VIEWPORT);
  assert.deepEqual(box, { left: 100, top: 256, width: 400, height: 44 });
});

test("un video con muy poco alto visible no recibe controles", () => {
  assert.equal(G.barBox(rect(100, 750, 400, 50), VIEWPORT), null);
});

test("los márgenes se pueden ajustar", () => {
  const box = G.barBox(rect(100, 100, 400, 600), VIEWPORT, {
    height: 40,
    gap: 8,
    edge: 12,
    minWidth: 500,
  });
  assert.equal(box, null);
  const wide = G.barBox(rect(100, 100, 600, 600), VIEWPORT, {
    height: 40,
    gap: 8,
    edge: 12,
    minWidth: 100,
  });
  assert.deepEqual(wide, { left: 100, top: 652, width: 600, height: 40 });
});
