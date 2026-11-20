// content script (mundo aislado): inyecta boteim en el contexto de la página,
// donde sí se ve window.__game (expuesto por el bundle redirigido).
(function () {
  var s = document.createElement('script');
  s.src = chrome.runtime.getURL('boteim-page.js');
  s.onload = function () { s.remove(); };
  (document.head || document.documentElement).appendChild(s);
})();
