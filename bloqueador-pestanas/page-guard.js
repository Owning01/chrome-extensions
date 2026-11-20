// Corre en el MUNDO PRINCIPAL de la página (world: "MAIN").
// El content script normal vive en un mundo aislado: desde ahí no se puede tocar el
// window.open de la página, que es el que usa el sitio para abrir sus popups.
// Este archivo es el que de verdad tapa la puerta.
(() => {
  try {
    Object.defineProperty(window, "open", {
      value: () => null,
      writable: false,
      // Con configurable: false el sitio no puede volver a definir window.open
      // y reabrir la puerta.
      configurable: false,
    });
  } catch {
    try {
      window.open = () => null;
    } catch {
      // no se pudo: el service worker sigue cerrando las pestañas
    }
  }
})();
