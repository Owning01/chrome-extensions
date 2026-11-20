// se inyecta en el contexto de la página ANTES del parseo (document_start).
// Intercepta el <script> del juego, lo baja con fetch, le saca el guard
// de localhost (f0&&...) que oculta window.__game, y lo ejecuta parcheado.
// Si el patrón no existe (el sitio actualizó el bundle), inserta el
// original sin tocar: el juego anda igual, solo sin API de debug.
(function () {
  'use strict';
  var GUARD = 'f0&&(window.__game=';
  var done = false;

  function patch(src) {
    var i = src.indexOf(GUARD);
    if (i < 0) {
      console.warn('[boteim-loader] patrón no encontrado, inserto original sin API');
      return { code: src, patched: false };
    }
    return { code: src.slice(0, i) + '(window.__game=' + src.slice(i + GUARD.length), patched: true };
  }

  function upgrade(el) {
    if (done) return;
    var src = el.getAttribute('src') || '';
    if (src.indexOf('/game.') < 0 || src.slice(-3) !== '.js') return;
    done = true;
    el.remove();   // es module (deferred): sacarlo antes del fin del parseo cancela su ejecución
    var url = new URL(src, document.baseURI).href;
    fetch(url).then(function (r) { return r.text(); }).then(function (txt) {
      var out = patch(txt);
      var s = document.createElement('script');
      s.type = 'module';
      s.textContent = out.code;
      (document.head || document.documentElement).appendChild(s);
      console.log('[boteim-loader] bundle ' + (out.patched ? 'parcheado (__game expuesto)' : 'original'));
    }).catch(function (err) {
      console.error('[boteim-loader] fetch falló, re-inserto original', err);
      var s = document.createElement('script');
      s.type = 'module';
      s.src = url;
      (document.head || document.documentElement).appendChild(s);
    });
  }

  // por si el script ya está en el DOM cuando corremos
  var existing = document.querySelectorAll('script[src]');
  for (var i = 0; i < existing.length; i++) upgrade(existing[i]);

  new MutationObserver(function (muts) {
    for (var i = 0; i < muts.length; i++) {
      var nodes = muts[i].addedNodes;
      for (var j = 0; j < nodes.length; j++) {
        if (nodes[j] && nodes[j].tagName === 'SCRIPT') upgrade(nodes[j]);
      }
    }
    if (done) this.disconnect();
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
