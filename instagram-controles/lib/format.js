/**
 * Controles para Instagram, formato y matemática del reproductor.
 *
 * Sin DOM: lo usa el content script y lo importan los tests con
 * createRequire. Todo lo que se pueda probar sin navegador vive acá.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.IGC = root.IGC || {};
  root.IGC.Format = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** Recorta un número. Un valor no numérico cae al mínimo. */
  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  /**
   * Segundos a "0:07", "1:23" o "1:02:03". Un valor que no es un tiempo
   * real (NaN, negativo, sin metadata) se muestra como "--:--".
   */
  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;
    const ss = String(rest).padStart(2, "0");
    if (hours > 0) return hours + ":" + String(minutes).padStart(2, "0") + ":" + ss;
    return minutes + ":" + ss;
  }

  /** La duración total, con el caso de las transmisiones en vivo. */
  function durationLabel(duration) {
    if (duration === Infinity) return "EN VIVO";
    if (!Number.isFinite(duration) || duration <= 0) return "--:--";
    return formatTime(duration);
  }

  /** Posición del video de 0 a 1. */
  function seekFraction(current, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    return clamp(Number(current) / duration, 0, 1);
  }

  /** Segundo al que corresponde una fracción de la barra. */
  function seekTime(fraction, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    return clamp(fraction, 0, 1) * duration;
  }

  /**
   * Hasta dónde hay video descargado desde la posición actual. Recibe los
   * rangos ya convertidos desde TimeRanges ({start, end}).
   */
  function bufferedEnd(ranges, current) {
    const now = Number.isFinite(current) ? current : 0;
    let end = 0;
    for (const range of ranges || []) {
      if (!range) continue;
      if (range.start <= now + 0.25 && range.end > end) end = range.end;
    }
    return end;
  }

  /** "1×", "1,5×": la etiqueta del botón de velocidad. */
  function rateLabel(rate) {
    const n = Number(rate);
    if (!Number.isFinite(n) || n <= 0) return "1×";
    return String(n).replace(".", ",") + "×";
  }

  return {
    clamp,
    formatTime,
    durationLabel,
    seekFraction,
    seekTime,
    bufferedEnd,
    rateLabel,
  };
});
