// content script (mundo aislado, document_start): mete page-loader.js
// en el contexto de la página lo antes posible.
(function () {
  var s = document.createElement('script');
  s.src = chrome.runtime.getURL('page-loader.js');
  s.onload = function () { s.remove(); };
  (document.head || document.documentElement).appendChild(s);
})();
