import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const F = require("../lib/format.js");

test("formatea segundos como YouTube", () => {
  assert.equal(F.formatTime(0), "0:00");
  assert.equal(F.formatTime(7.9), "0:07");
  assert.equal(F.formatTime(59.9), "0:59");
  assert.equal(F.formatTime(60), "1:00");
  assert.equal(F.formatTime(3599), "59:59");
  assert.equal(F.formatTime(3600), "1:00:00");
  assert.equal(F.formatTime(3661), "1:01:01");
});

test("lo que no es un tiempo real se muestra en guiones", () => {
  assert.equal(F.formatTime(NaN), "--:--");
  assert.equal(F.formatTime(-1), "--:--");
  assert.equal(F.formatTime(Infinity), "--:--");
});

test("la duración distingue un vivo de una espera", () => {
  assert.equal(F.durationLabel(Infinity), "EN VIVO");
  assert.equal(F.durationLabel(NaN), "--:--");
  assert.equal(F.durationLabel(0), "--:--");
  assert.equal(F.durationLabel(125), "2:05");
});

test("la fracción de la barra se limita a 0 y 1", () => {
  assert.equal(F.seekFraction(5, 10), 0.5);
  assert.equal(F.seekFraction(20, 10), 1);
  assert.equal(F.seekFraction(-3, 10), 0);
  assert.equal(F.seekFraction(5, Infinity), 0);
  assert.equal(F.seekFraction(5, NaN), 0);
});

test("el segundo se calcula desde la fracción", () => {
  assert.equal(F.seekTime(0.5, 10), 5);
  assert.equal(F.seekTime(-1, 10), 0);
  assert.equal(F.seekTime(5, 10), 10);
  assert.equal(F.seekTime(0.5, Infinity), 0);
});

test("el buffer se corta en el rango continuo actual", () => {
  const ranges = [
    { start: 0, end: 3 },
    { start: 6, end: 9 },
  ];
  assert.equal(F.bufferedEnd(ranges, 2), 3);
  assert.equal(F.bufferedEnd(ranges, 7), 9);
  assert.equal(F.bufferedEnd([], 2), 0);
  assert.equal(F.bufferedEnd(null, 2), 0);
});

test("la etiqueta de velocidad usa coma", () => {
  assert.equal(F.rateLabel(1), "1×");
  assert.equal(F.rateLabel(1.5), "1,5×");
  assert.equal(F.rateLabel(0.75), "0,75×");
  assert.equal(F.rateLabel(NaN), "1×");
});

test("clamp ignora lo que no es número", () => {
  assert.equal(F.clamp("x", 2, 8), 2);
  assert.equal(F.clamp(9, 2, 8), 8);
  assert.equal(F.clamp("3.5", 2, 8), 3.5);
});
