/**
 * Controles para Instagram, geometría de la barra.
 *
 * La barra vive en un overlay fijo sobre el body (Instagram tiene una capa
 * transparente encima del video que se come los clicks). Estas funciones
 * convierten el rectángulo del video en la caja de la barra, sin tocar el DOM.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.IGC = root.IGC || {};
  root.IGC.Geometry = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const BASE = { height: 44, gap: 0, edge: 8, minWidth: 220 };

  /** Dos rectángulos del mismo tamaño, con tolerancia por subpíxeles. */
  function sameRect(a, b, tolerance) {
    const t = tolerance == null ? 2 : tolerance;
    if (!a || !b) return false;
    return (
      Math.abs(a.left - b.left) <= t &&
      Math.abs(a.top - b.top) <= t &&
      Math.abs(a.width - b.width) <= t &&
      Math.abs(a.height - b.height) <= t
    );
  }

  function rectContains(rect, point) {
    if (!rect || !point) return false;
    return (
      point.x >= rect.left &&
      point.x <= rect.left + rect.width &&
      point.y >= rect.top &&
      point.y <= rect.top + rect.height
    );
  }

  /**
   * El video bajo el puntero. Si dos se superponen gana el más chico: es el
   * que se está viendo y el que debería responder.
   */
  function pickAt(candidates, point) {
    let winner = null;
    let winnerArea = Infinity;
    for (const candidate of candidates || []) {
      if (!candidate || !candidate.rect) continue;
      const rect = candidate.rect;
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (!rectContains(rect, point)) continue;
      const area = rect.width * rect.height;
      if (area < winnerArea) {
        winner = candidate;
        winnerArea = area;
      }
    }
    return winner;
  }

  /**
   * Caja de la barra en coordenadas de viewport, apoyada en el borde inferior
   * del video.
   *
   * Devuelve null cuando no corresponde mostrar controles: el video es muy
   * chico, está fuera de pantalla o su borde inferior no se ve (en un post
   * largo, una barra pegada al borde de la ventana mentiría sobre la posición).
   */
  function barBox(rect, viewport, options) {
    if (!rect || !viewport) return null;
    const opts = Object.assign({}, BASE, options || {});
    const { height, gap, edge, minWidth } = opts;

    if (!(rect.width > 0) || !(rect.height > 0)) return null;
    if (rect.left + rect.width <= 0 || rect.left >= viewport.width) return null;
    if (rect.top + rect.height <= 0 || rect.top >= viewport.height) return null;

    const visibleTop = Math.max(rect.top, 0);
    const visibleBottom = Math.min(rect.top + rect.height, viewport.height);
    const visibleWidth = Math.min(rect.left + rect.width, viewport.width) - Math.max(rect.left, 0);
    if (visibleWidth < minWidth) return null;
    if (visibleBottom - visibleTop < height + 12) return null;

    // Con el borde inferior fuera de la ventana no se ancla: en un video
    // alto del feed parecería que la barra flota sobre otro contenido.
    if (rect.top + rect.height > viewport.height + 2) return null;

    const width = Math.min(rect.width, visibleWidth, viewport.width - edge * 2);
    const left = Math.min(
      Math.max(rect.left, edge),
      viewport.width - width - edge,
    );
    const top = visibleBottom - height - gap;
    if (top < visibleTop) return null;

    return { left, top, width, height };
  }

  return { BASE, sameRect, rectContains, pickAt, barBox };
});
