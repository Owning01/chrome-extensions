/* Content script para Google Flow (flow.google.com).
   El texto y la tecla Enter llegan por CDP desde el fondo (eventos reales):
   Flow ignora los eventos sintéticos. Acá solo se lee estado y se capturan imágenes. */
(() => {
  "use strict";
  const FLOW_SCRIPT_VERSION = 46;
  // Si ya está cargada la versión correcta, no hago nada.
  if (window.__flowbridgeVersion === FLOW_SCRIPT_VERSION) return;
  window.__flowbridgeVersion = FLOW_SCRIPT_VERSION;
  window.__flowbridge = true;

  // Si ya había una versión corriendo, se le saca el listener: si no, el viejo
  // contesta primero con un contexto muerto (la extensión se recargó y su
  // sendResponse nunca llega) y todo lo demás espera un timeout al pedo.
  if (typeof window.__flowbridgeListener === "function") {
    try { chrome.runtime.onMessage.removeListener(window.__flowbridgeListener); } catch { /* ya no está */ }
  }
  window.__flowbridgeListener = null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const btn = (label) =>
    [...document.querySelectorAll("button,[role='button']")].find((b) =>
      new RegExp(label, "i").test(b.getAttribute("aria-label") || "")
    ) || null;

  // La interfaz de Flow cambia de idioma sola (medido: pasó de español a inglés
  // en la misma cuenta y la misma sesión). Un label en un solo idioma se rompe
  // callado: submitDisponible queda false, el sistema cree que el texto no entró
  // y la generación nunca arranca. Siempre las dos formas.
  const RE_ENVIAR = /iniciar generación|generar|enviar|start generation|generate|submit|send/i;
  const RE_DETENER = /detener|^stop|stop generating/i;
  const RE_AJUSTES = /activador de ajustes|ajustes de generación|settings trigger|^settings$/i;
  const RE_INGREDIENTES = /a\u00f1adir ingredientes|agregar ingredientes|add ingredients|ingredients|agregar contenido multimedia|agregar men\u00fa de contenido multimedia|add media/i;

  // Busca un botón por su aria-label con la expresión ya armada.
  const porAria = (re) =>
    [...document.querySelectorAll("button,[role='button']")]
      .find((b) => re.test((b.getAttribute("aria-label") || "").trim())) || null;

  // Texto de un elemento, sirva o no el layout: innerText devuelve "" si el elemento
  // no se está dibujando (pestaña oculta) y ahí no se puede leer nada.
  const texto = (el) => {
    if (!el) return "";
    const t = (el.innerText || "").trim();
    return t || (el.textContent || "").replace(/\s+/g, " ").trim();
  };

  const composer = () => document.querySelector('div[role="textbox"][contenteditable="true"]');
  const generating = () => !!porAria(RE_DETENER);
  const projectId = () => (location.href.match(/\/project\/([0-9a-f-]{36})/i) || [])[1] || null;

  // --- Imágenes generadas ---
  // TODAS las URLs candidatas, sin mirar el tamaño. Es la señal para saber si hay
  // una imagen NUEVA: en una pestaña oculta las <img loading=lazy> no se descargan,
  // naturalWidth queda en 0, y mirar el tamaño hacía perder generaciones que SÍ
  // habían salido (el error costaba 150 s de espera y un falso fracaso).
  function flowUrls() {
    const out = [];
    document.querySelectorAll("img").forEach((i) => {
      const src = i.currentSrc || i.src || i.getAttribute("data-src") || "";
      if (!/flow-content\.google|flow\.google\.com\/asb|lh3\.googleusercontent|googleusercontent/.test(src)) return;
      // Avatares e íconos (la foto de perfil de 64 px): no son resultados y hacen
      // ruido en la cuenta de "imagen nueva".
      const r = i.getBoundingClientRect();
      if (r.width <= 64 && r.height <= 64) return;
      if (out.includes(src)) return;
      out.push(src);
    });
    return out.slice(-80);
  }

  // Las que se pueden capturar. Si el tamaño no se conoce (0) se deja pasar: el
  // archivo se baja igual por red, que no depende de que la pestaña se vea.
  // Las imagenes ORDENADAS de la mas nueva a la mas vieja.
  // El orden del DOM no sirve: medido, la imagen de 9:16 estaba PRIMERA y la
  // vieja detras, y como la captura se llevaba las ultimas entregaba el
  // archivo viejo (33 KB identico al anterior). Lo que no falla es el
  // <flow-batch-info>: es el bloque de metadatos (modelo y proporcion) de CADA
  // tanda, y el ultimo es el nuevo.
  function flowImages() {
    const out = [];
    const agregar = (i) => {
      const src = i.currentSrc || i.src || "";
      if (!/flow-content\.google|flow\.google\.com\/asb|lh3\.googleusercontent|googleusercontent/.test(src)) return;
      const nat = i.naturalWidth || 0;
      if (nat && nat < 300) return;
      const r = i.getBoundingClientRect();
      if (nat === 0 && r.width > 1 && r.height > 1 && r.width < 120 && r.height < 120) return;
      if (out.some((o) => o.url === src)) return;
      out.push({ url: src, w: nat, h: i.naturalHeight || 0 });
    };
    const lotes = [...document.querySelectorAll("flow-batch-info")];
    for (let k = lotes.length - 1; k >= 0; k--) lotes[k].querySelectorAll("img").forEach(agregar);
    document.querySelectorAll("img").forEach(agregar);
    return out;
  }

  async function fetchAsset(url) {
    // Para CDNs externos (flow-content.google, lh3.googleusercontent) con Access-Control-Allow-Origin: *,
    // usar credentials: "include" está PROHIBIDO por la especificación Fetch y lanza TypeError: Failed to fetch.
    // fetch(url) usa same-origin para cookies por defecto, y CORS anónimo para orígenes externos.
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch { /* reintento con include si hiciera falta */ }
    return await fetch(url, { credentials: "include" });
  }

  async function toBase64(url) {
    const res = await fetchAsset(url);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const blob = await res.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error("no pude leer la imagen"));
      fr.readAsDataURL(blob);
    });
    const m = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    if (!m) throw new Error("formato inesperado");
    return { mime: m[1], base64: m[2] };
  }

  // Huella de la imagen más nueva (por CONTENIDO, no por URL): Flow reusa la misma
  // URL para el resultado más reciente, así que comparar direcciones no alcanza.
  async function huellaUltima() {
    const found = flowImages();
    if (!found.length) return { ok: false, error: "no hay imágenes para medir" };
    const url = found[0].url;
    try {
      const res = await fetchAsset(url);
      if (!res.ok) return { ok: false, error: "HTTP " + res.status, url };
      const bytes = new Uint8Array(await res.arrayBuffer());
      // FNV-1a salteando bytes: alcanza para detectar un cambio y es baratísimo.
      let h = 2166136261;
      for (let i = 0; i < bytes.length; i += 61) {
        h ^= bytes[i];
        h = Math.imul(h, 16777619) >>> 0;
      }
      return { ok: true, url, largo: bytes.length, huella: h >>> 0, imagenes: found.length, urls: flowUrls().length };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), url };
    }
  }

  function ajustarResolucion(url, calidad) {
    if (!calidad) return url;
    const q = String(calidad).trim().toLowerCase();
    // 2k = s2048 o s0 (tamaño completo), 1k = s1024 o s1600 estándar
    const sParam = (q === "2k" || q === "2" || q === "alta" || q === "max") ? "=s2048-rw" : "=s1024-rw";
    if (/=s\d+[^?&]*/.test(url)) {
      return url.replace(/=s\d+[^?&]*/, sParam);
    }
    // Si la URL no tiene parámetro =s (como flow-content.google/image/uuid), se mantiene limpia con sus tokens
    return url;
  }

  async function captureImages(max = 4, calidad = "2k", nuevas = null) {
    const found = flowImages();
    // Si la espera ya sabe cuales son las URLs NUEVAS, se van por esas: el orden
    // del DOM no es fiable (la lista del chat es virtualizada) y antes la
    // captura se llevaba imagenes de corridas viejas.
    const lista = [];
    const vistas = new Set();
    for (const u of (Array.isArray(nuevas) ? nuevas : [])) {
      if (!u || vistas.has(u)) continue;
      vistas.add(u);
      const f = found.find((x) => x.url === u);
      lista.push(f || { url: u, w: 0, h: 0 });
    }
    for (const f of found) {
      if (lista.length >= max) break;
      if (vistas.has(f.url)) continue;
      vistas.add(f.url);
      lista.push(f);
    }
    if (!lista.length) return { ok: false, error: "no encontré imágenes en el proyecto", images: [] };
    const images = [];
    for (const f of lista.slice(0, max)) {
      try {
        const urlFinal = ajustarResolucion(f.url, calidad);
        const { mime, base64 } = await toBase64(urlFinal);
        images.push({ mime, base64, url: urlFinal, w: f.w, h: f.h, calidad: calidad || "2k", bytes: Math.floor(base64.length * 0.75) });
      } catch (e) {
        images.push({ error: String((e && e.message) || e), url: f.url });
      }
    }
    if (!images.length) return { ok: false, error: "no pude leer ninguna imagen", images: [] };
    return { ok: true, images };
  }

  // --- Preparación del composer (el texto lo inserta el fondo por CDP) ---
  function focusComposer() {
    const c = composer();
    if (!c) return { ok: false, error: "no encontré la caja de texto de Flow" };
    c.focus();
    return { ok: true, focused: document.activeElement === c };
  }

  function clearComposer() {
    const c = composer();
    if (!c) return { ok: false, error: "sin composer" };
    c.focus();
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(c);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand("delete", false, null);
    } catch {
      c.innerHTML = "<p><br></p>";
    }
    return { ok: true, text: texto(c) };
  }

  // --- Ajustes: modelo y relación de aspecto ---
  // (el panel se abre y se cierra dentro de aplicarAjustesEnPagina: hay que
  //  esperar a que aparezcan los radios, y el cierre tiene que的中 ir con Escape
  //  y con el clic, porque si queda abierto tapa el botón de enviar)

  // Cierra el panel de ajustes. OJO: es el mismo botón que lo abre (alterna), así
  // que primero se comprueba que haya algo abierto. Si no, el clic lo ABRÍA y su
  // capa tapaba el botón de enviar: el Enter y el clic se perdían ahí.
  // Un panel tiene que ser GRANDE para tapar algo: un tooltip o una lista de
  // autocompletado son chicos y permanentes, y contarlos daba falsos positivos que
  // disparaban el bucle de "cerrar el panel" (Escape + clic + 600 ms) al pedo.
  function overlayAbierto() {
    return [...document.querySelectorAll('[role="menu"],[role="listbox"],.cdk-overlay-pane,.mat-mdc-menu-panel')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width >= 200 && r.height >= 80; }).length > 0;
  }

  // ¿Hay algo TAPANDO el botón de enviar? Es la única pregunta que importa: un
  // panel abierto se come el Enter. Se mide de verdad, con elementFromPoint, en vez
  // de suponer por selectores.
  function tapaBoton() {
    const b = porAria(RE_ENVIAR);
    if (!b) return { hay: false, motivo: "sin botón" };
    const r = b.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return { hay: false, motivo: "botón no visible" };
    const el = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    if (!el) return { hay: false, motivo: "sin punto" };
    const dentro = el === b || b.contains(el) || el.contains(b);
    return { hay: !dentro, quien: dentro ? null : String(el.getAttribute?.("class") || el.tagName || "").slice(0, 70) };
  }

  // --- Ajustes de generacion: modelo y proporcion --------------------------------
  // El panel es <flow-prompt-box-settings class="settings-content-overlay">:
  //   PROPORCION: botones [role=radio] (mat-button-toggle-button) con
  //     <mat-icon>crop_16_9</mat-icon> y <span class="toggle-text">16:9</span>.
  //     Hay cinco: 16:9, 4:3, 1:1, 3:4, 9:16. El activo: aria-checked="true".
  //   MODELO: el desplegable .model-select-trigger-content (🍌 Nano Banana Pro)
  //     que abre un menu con menuitems (Nano Banana Pro, 2 Lite, 2.1).
  function radioProporcion() {
    return [...document.querySelectorAll('[role="radio"]')].filter((r) => {
      const ic = r.querySelector("mat-icon");
      return !!ic && /crop_/.test(ic.textContent || "");
    });
  }

  function listaProporciones() {
    return radioProporcion().map((r) => {
      const ic = r.querySelector("mat-icon");
      const tx = r.querySelector(".toggle-text");
      return {
        token: (ic ? ic.textContent : "").trim(),
        etiqueta: (tx ? tx.textContent : "").replace(/\s+/g, " ").trim(),
        sel: r.getAttribute("aria-checked") === "true",
      };
    });
  }

  function modeloActual() {
    const t = document.querySelector(".model-select-trigger-content");
    if (!t) return "";
    // El texto del elemento incluye el mat-icon ("arrow_drop_down"): se saca.
    const copia = t.cloneNode(true);
    copia.querySelectorAll("mat-icon").forEach((i) => i.remove());
    return (copia.textContent || "").replace(/\s+/g, " ").trim();
  }

  // "9:16", "9x16" y "crop_9_16" son la misma proporcion.
  function normProporcion(v) {
    const s = String(v || "").trim().toLowerCase();
    const m = s.match(/crop_(\d+)_(\d+)/);
    if (m) return m[1] + ":" + m[2];
    const n = s.match(/(\d+)\s*[:x\u00d7/]\s*(\d+)/);
    return n ? n[1] + ":" + n[2] : s;
  }

  // Abre el panel de ajustes. Con la caja vacia el boton esta `hidden`, pero un
  // .click() de codigo lo abre igual. Se espera a que aparezcan los radios: la
  // primera vez tardo mas de 800 ms y por eso el codigo viejo nunca los encontraba.
  async function abrirPanelAjustes() {
    const b = porAria(RE_AJUSTES);
    if (!b) return { ok: false, error: "no encontré el botón de ajustes" };
    // Si ya estaba abierto (alguien lo dejo a la mano), se cierra primero: el
    // ciclo tiene que ser siempre el mismo (cerrado -> abrir -> leer -> cambiar
    // -> cerrar). Con el panel viejo, la app no tomaba el cambio.
    if (radioProporcion().length) {
      cerrarPanelAjustes();
      await sleep(600);
    }
    for (let i = 0; i < 12; i++) {
      if (radioProporcion().length) return { ok: true };
      try { b.click(); } catch { /* sigue */ }
      await sleep(350);
    }
    return { ok: radioProporcion().length > 0, error: "el panel de ajustes no abrió" };
  }

  function cerrarPanelAjustes() {
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
    } catch { /* sigue */ }
    const b = porAria(RE_AJUSTES);
    if (b) { try { b.click(); } catch { /* sigue */ } }
  }

  // Aplica modelo y proporcion con UNA sola apertura del panel, y solo toca lo
  // que de verdad difiere de lo que ya esta puesto.
  // La UI nueva (modo agente) no tiene panel de ajustes: el modelo y la
  // proporcion los decide la configuracion de la cuenta/proyecto y el agente los
  // lee del prompt. Tocar el panel ahi es imposible: se saltea en silencio (antes
  // respondia "el panel de ajustes no abrio" en CADA generacion).
  function uiAgente() {
    const s = document.querySelector("flow-agent-mode-switch button, button[aria-label='Agente de Flow']");
    if (s && (s.getAttribute("aria-pressed") === "true" || /(^|\\s)checked(\\s|$)/.test(String(s.className)))) return true;
    // El switch solo existe con el composer montado y enfocado. Lo que no engana
    // es el panel clasico: si su boton no esta visible y tampoco esta el boton por
    // aria-label, no hay panel que abrir y es la UI nueva.
    const trigger = document.querySelector(".settings-trigger-button");
    const hayTrigger = trigger && !trigger.hasAttribute("hidden") && trigger.getBoundingClientRect().width > 0;
    // OJO: porAria(RE_AJUSTES) encuentra el MISMO boton aunque este hidden (su
    // aria-label es "Settings trigger"), asi que aca solo cuenta si se ve.
    const botonClasicoVisible = [...document.querySelectorAll("[aria-label]")].some(
      (el) => RE_AJUSTES.test(el.getAttribute("aria-label") || "") && el.getBoundingClientRect().width > 0
    );
    return !hayTrigger && !botonClasicoVisible;
  }

  async function aplicarAjustesEnPagina(modelo, aspecto) {
    const avisos = [];
    if (uiAgente()) return { ok: true, salteado: true, uiAgente: true, avisos };
    const abierto = await abrirPanelAjustes();
    if (!abierto.ok) return { ok: false, error: abierto.error || "no se pudo abrir el panel de ajustes", avisos };
    try {
      const propsAntes = listaProporciones();
      const aspectAntes = (propsAntes.find((p) => p.sel) || {}).etiqueta || null;
      const modeloAntes = modeloActual();

      let aspectDespues = aspectAntes;
      if (aspecto) {
        const quiero = normProporcion(aspecto);
        const els = radioProporcion();
        const idx = propsAntes.findIndex(
          (p) => normProporcion(p.etiqueta) === quiero || normProporcion(p.token) === quiero
        );
        if (idx < 0) {
          avisos.push(
            "proporción " + aspecto + " no está disponible (hay: " +
            propsAntes.map((p) => p.etiqueta).join(", ") + ")"
          );
        } else if (!propsAntes[idx].sel) {
          els[idx].click();
          await sleep(600);
          aspectDespues = (listaProporciones().find((p) => p.sel) || {}).etiqueta || aspectAntes;
        }
      }

      let modeloDespues = modeloAntes;
      if (modelo) {
        const quiero = String(modelo).trim().toLowerCase();
        if (!modeloAntes.toLowerCase().includes(quiero)) {
          const trig = document.querySelector(".model-select-trigger-content");
          if (!trig) {
            avisos.push("no encontré el desplegable del modelo");
          } else {
            trig.click();
            await sleep(900);
            const items = [...document.querySelectorAll('[role="menuitem"],mat-option,[role="option"]')].filter(vis);
            const destino = items.find((i) => (i.textContent || "").replace(/\s+/g, " ").trim().toLowerCase().includes(quiero));
            if (!destino) {
              avisos.push(
                "modelo " + modelo + " no está disponible (hay: " +
                items.map((i) => (i.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 6).join(", ") + ")"
              );
            } else {
              destino.click();
              // El modelo NO se asienta al instante: medido, se aplico "Nano Banana
              // Pro" y un segundo despues la tanda salio con "Nano Banana 2.1".
              await sleep(2000);
              modeloDespues = modeloActual() || (destino.textContent || "").replace(/\s+/g, " ").trim();
            }
          }
        }
      }

      const propsDespues = listaProporciones();
      return {
        ok: avisos.length === 0,
        avisos,
        aspecto: aspectDespues,
        modelo: modeloDespues,
        aspectoAntes: aspectAntes,
        modeloAntes,
        proporciones: propsDespues.map((p) => p.etiqueta),
        cambioAspecto: aspectDespues !== aspectAntes,
        cambioModelo: modeloDespues !== modeloAntes,
      };
    } finally {
      cerrarPanelAjustes();
      await sleep(250);
    }
  }

  async function setAspect(ratio) {
    const r = await aplicarAjustesEnPagina(null, ratio);
    return { ok: r.ok, aspect: r.aspecto, error: (r.avisos || []).join("; ") || r.error, proporciones: r.proporciones };
  }

  async function setModel(name) {
    const r = await aplicarAjustesEnPagina(name, null);
    return { ok: r.ok, model: r.modelo, error: (r.avisos || []).join("; ") || r.error };
  }

  // Que modelo y que proporcion USO de verdad el ultimo lote: sale de los
  // metadatos de la imagen (flow-batch-info .metadata-row -> "🍌 Nano Banana 2.1"
  // y "1:1"). Sirve para confirmar que lo que pedimos fue lo que se genero.
  // El lote NUEVO es el bloque de metadatos que tiene el prompt del pedido.
  // El orden de los lotes en el DOM no es cronologico (la app virtualiza la
  // lista), asi que buscar por el prompt es lo unico fiable.
  function loteDelPrompt(prompt) {
    const p = String(prompt || "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!p) return null;
    // 1) el mensaje del PROMPT
    const nodos = [...document.querySelectorAll(
      "flow-structured-prompt-text .prompt-text, .structured-prompt-text .prompt-text, .prompt-text"
    )];
    const nodo = nodos.find((n) => (n.textContent || "").replace(/\s+/g, " ").indexOf(p) >= 0);
    // 2) la PRIMERA tanda que viene despues de ese mensaje en el DOM (la de este
    //    pedido). Antes se tomaba cualquier batch-info que compartiera
    //    contenedor con el prompt, y salia el de la corrida anterior.
    const todos = [...document.querySelectorAll("flow-batch-info")];
    const despues = nodo
      ? todos.filter((b) => (b.compareDocumentPosition(nodo) & Node.DOCUMENT_POSITION_PRECEDING) !== 0)
      : todos;
    const lista = despues.length ? despues : todos;
    for (const b of lista) {
      const filas = [...b.querySelectorAll(".metadata-row")]
        .map((r) => (r.innerText || r.textContent || "").replace(/\s+/g, " ").trim());
      // El modelo y la proporcion estan en la MISMA fila ("🍌 Nano Banana 2.1
      // crop_16_9 16:9"); las otras filas son la fecha y no van.
      const fila = filas.find((f) => /\d+:\d+/.test(f)) || "";
      const ratio = (fila.match(/(\d+):(\d+)/) || [])[0] || null;
      const modelo = (fila
        .replace(/🍌/g, "")
        .replace(/crop_[a-z0-9_]+/g, "")
        .replace(/\d+:\d+/g, "")
        .replace(/\s+/g, " ")
        .trim()) || null;
      return { modelo, aspecto: ratio, filas };
    }
    return null;
  }

  function ultimoLote() {
    const filas = [...document.querySelectorAll("flow-batch-info .metadata-row")]
      .map((r) => (r.innerText || r.textContent || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    for (let i = filas.length - 1; i >= 0; i--) {
      const a = filas[i].match(/(\d+):(\d+)/);
      if (a) {
        return {
          modelo: filas[i].replace(a[0], "").replace(/🍌/, "").trim() || null,
          aspecto: a[0],
          filas,
        };
      }
    }
    return { modelo: null, aspecto: null, filas };
  }

  // El modelo que se va a usar está en el chip del composer ("🍌 Nano Banana Pro",
  // "Veo 3.1", "Imagen 4"...). El botón "Seleccionar familia de modelos" devuelve
  // vacío, así que leer de ahí no servía para nada.
  function modeloDelChip() {
    const b = [...document.querySelectorAll("button,[role='button']")]
      .find((x) => /banana|nano|imagen\s*\d|veo\s*\d/i.test(x.textContent || ""));
    return b ? (b.textContent || "").replace(/\s+/g, " ").trim() : "";
  }

  // Los PARAMETROS del composer estan todos en el chip, pero con el token interno
  // de Flow: la proporcion es "crop_16_9" y no "16:9", y la cantidad es "x1".
  // Leerlos asi permite saltear el panel de ajustes (que cuesta 7-12 s y roba el
  // foco) y saber si hay que abrirlo.
  function parametrosDelComposer() {
    const modelo = [...document.querySelectorAll("button,[role='button']")]
      .find((x) => /banana|nano|veo\s*\d|imagen\s*\d/i.test(x.textContent || ""));
    if (!modelo) return { ok: false, error: "no encontré el chip del composer" };
    // El chip son varios botones pegados (modelo, proporcion, cantidad): se sube
    // hasta el contenedor que los agrupa.
    let caja = modelo;
    for (let i = 0; i < 4 && caja.parentElement; i++) {
      caja = caja.parentElement;
      const n = caja.querySelectorAll("button,[role='button']").length;
      if (n >= 2 && n <= 12) break;
    }
    const botones = [...caja.querySelectorAll("button,[role='button']")]
      .map((b) => ({
        texto: (b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
        aria: b.getAttribute("aria-label") || "",
      }))
      .filter((b) => b.texto || b.aria);
    const todo = botones.map((b) => b.texto).join(" ");
    const m = todo.match(/crop_(\d+)_(\d+)/);
    const c = todo.match(/\bx(\d+)\b/);
    return {
      ok: true,
      modelo: (modelo.textContent || "").replace(/\s+/g, " ").trim(),
      aspecto: m ? m[1] + ":" + m[2] : null,
      tokenAspecto: m ? m[0] : null,
      cantidad: c ? Number(c[1]) : null,
      botones,
    };
  }

  // Vuelca lo que hay en la pagina: sirve para ver la UI real de Flow (el chip,
  // los menus, los enlaces a los proyectos) sin tocar la pantalla del usuario.
  function dumpFlow() {
    const enlaces = [...document.querySelectorAll("a[href]")]
      .map((a) => ({ t: (a.innerText || a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 70), href: a.getAttribute("href") }))
      .filter((x) => x.t)
      .slice(0, 80);
    const c = composer();
    return {
      ok: true,
      url: location.href,
      titulo: document.title,
      parametros: parametrosDelComposer(),
      enlaces,
      toolbar: c ? (c.parentElement ? c.parentElement.parentElement : c).outerHTML.slice(0, 40000) : null,
      html: document.body ? document.body.innerHTML.slice(0, 150000) : "",
    };
  }

  // Hace clic en el boton de la PROPORCION y lista lo que aparece: asi se
  // descubre de verdad como se elige 1:1, 9:16, etc.
  // El boton de los PARAMETROS. En modo Agente es el "Ajustes" de la barra inferior:
  // el "Activador de ajustes" existe pero queda `hidden` mientras la caja esta
  // vacia, y por eso el panel nunca abria.
  function botonAjustes() {
    const todos = [...document.querySelectorAll("button,[role='button']")];
    const porNombre = todos.find((b) => {
      const a = (b.getAttribute("aria-label") || "").trim().toLowerCase();
      const t = (b.textContent || "").trim().toLowerCase();
      return a === "ajustes" || t === "ajustes" || a === "ver ajustes" || a === "settings" ||
        /ajustes de generaci|settings/.test(a);
    });
    if (porNombre && vis(porNombre)) return porNombre;
    const oculto = todos.find((b) => RE_AJUSTES.test((b.getAttribute("aria-label") || "").trim()));
    return oculto || porNombre || null;
  }

  // Abre el panel de parametros y devuelve TODO lo que hay adentro: asi se
  // descubren las opciones de verdad (proporcion, cantidad, modelo) en vez de
  // adivinarlas.
  async function abrirMenuParametros() {
    const p = parametrosDelComposer();
    const b = botonAjustes();
    if (!b) return { ok: false, error: "no encontré el botón de ajustes", chip: p };
    b.click();
    await sleep(900);
    const items = [...document.querySelectorAll('[role="menuitem"],[role="option"],[role="menuitemradio"],[role="radio"],mat-option,[role="switch"],mat-select')]
      .filter(vis)
      .map((e) => ({
        texto: (e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
        role: e.getAttribute("role") || e.tagName.toLowerCase(),
        sel: e.getAttribute("aria-checked") || e.getAttribute("aria-selected") || e.getAttribute("aria-pressed") || "",
        aria: e.getAttribute("aria-label") || "",
      }))
      .filter((x) => x.texto || x.aria);
    const grupos = [...document.querySelectorAll('[role="radiogroup"]')].map((g) => ({
      etiqueta: (g.getAttribute("aria-label") || g.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
      opciones: [...g.querySelectorAll('[role="radio"]')].map((r) => ({
        texto: (r.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40),
        sel: r.getAttribute("aria-checked") === "true",
        aria: r.getAttribute("aria-label") || "",
      })),
    }));
    // Texto del panel: sirve para leer los nombres de las opciones (proporciones).
    const paneles = [...document.querySelectorAll(".mat-mdc-menu-panel,.cdk-overlay-pane,flow-settings-panel,[role='dialog'],[role='menu']")]
      .filter(vis)
      .map((e) => (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 1200));
    return { ok: true, chip: p, boton: b.getAttribute("aria-label") || "", items: items.slice(0, 60), grupos, paneles };
  }

  // Escribe un borrador en la caja SIN enviarlo. El editor es un ProseMirror:
  // insertText por execCommand es lo que el propio Flow usa.
  function escribirComposer(texto) {
    const c = composer();
    if (!c) return { ok: false, error: "no hay caja de texto" };
    try { c.focus(); } catch { /* sigue */ }
    try {
      document.execCommand("insertText", false, String(texto || ""));
    } catch {
      try { c.textContent = String(texto || ""); } catch { /* nada */ }
    }
    return { ok: true, texto: (c.innerText || c.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120) };
  }

  function readSettings() {
    const groups = [...document.querySelectorAll('[role="radiogroup"]')].map((g) =>
      [...g.querySelectorAll('[role="radio"]')].map((r) => ({ t: texto(r), sel: r.getAttribute("aria-checked") === "true" }))
    );
    const model = btn("Seleccionar familia de modelos");
    const delChip = modeloDelChip();
    // textContent y no innerText: innerText devuelve "" cuando el elemento no tiene
    // layout, y con la pestaña oculta (el caso normal) el modelo se leía vacío.
    return {
      grupos: groups,
      parametros: parametrosDelComposer(),
      modelo: delChip || modeloActual() || (model ? texto(model) : null),
      chip: delChip || null,
      // La proporcion esta en el radio marcado del panel (si el panel esta
      // abierto): "crop_square 1:1" -> "1:1".
      aspecto: (() => {
        const sel = radioProporcion().find((r) => r.getAttribute("aria-checked") === "true");
        if (sel) {
          const tx = sel.querySelector(".toggle-text");
          return ((tx ? tx.textContent : sel.textContent) || "").replace(/\s+/g, " ").trim() || null;
        }
        const c = [...document.querySelectorAll("button,[role='button'],[role='radio']")]
          .map((x) => (x.textContent || "").replace(/\s+/g, " ").trim())
          .find((t) => /\b\d{1,2}:\d{1,2}\b/.test(t));
        return c || null;
      })(),
    };
  }

  // --- Entrar a un proyecto ---
  async function ensureProject() {
    if (projectId()) return { ok: true, projectId: projectId(), creando: false };
    // Con la pestaña oculta innerText devuelve "" (no hay layout): hay que usar
    // texto(), que cae a textContent, y mirar también el aria-label.
    const etiqueta = (b) =>
      ((b.getAttribute("aria-label") || "") + " " + texto(b)).replace(/\s+/g, " ").trim();
    const RE_NUEVO = /nuevo proyecto|proyecto nuevo|new project|crear proyecto|create project/i;
    // La SPA tarda en dibujar la portada: esperar antes de rendirse.
    let cta = null;
    for (let i = 0; i < 24; i++) {
      cta = [...document.querySelectorAll("button,[role='button'],a")].find((b) =>
        RE_NUEVO.test(etiqueta(b))
      );
      if (cta) break;
      await sleep(500);
      if (projectId()) return { ok: true, projectId: projectId(), creando: false };
    }
    if (!cta) return { ok: false, error: "no estoy en un proyecto y no encontré 'Nuevo proyecto'" };
    cta.click();
    for (let i = 0; i < 24; i++) {
      await sleep(700);
      if (projectId()) return { ok: true, projectId: projectId(), creando: true };
    }
    return { ok: false, error: "el proyecto no abrió a tiempo" };
  }

  // Caja del composer, en píxeles del viewport. Sirve para un clic REAL, que es lo
  // único que le da el foco de verdad al documento: focus() por código no alcanza
  // cuando la ventana no tiene el foco del sistema.
  function composerBox() {
    const c = composer();
    if (!c) return { ok: false, error: "no hay caja de texto" };
    const r = c.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return { ok: false, error: "la caja de texto no está visible" };
    return {
      ok: true,
      box: {
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + Math.max(8, Math.min(r.height - 8, r.height * 0.3))),
        w: Math.round(r.width),
        h: Math.round(r.height),
      },
    };
  }

  // Inspección: todos los botones visibles, los indicadores de progreso y las
  // imágenes. Es lo que permite elegir los selectores correctos sin adivinar.
  async function inspeccionar() {
    const botones = [...document.querySelectorAll("button,[role='button']")]
      .filter(vis)
      .map((b) => ({
        label: (b.getAttribute("aria-label") || "").slice(0, 60),
        texto: texto(b).slice(0, 40),
        disabled: !!b.disabled,
        ariaDisabled: b.getAttribute("aria-disabled"),
        box: (() => { const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) }; })(),
      }))
      .filter((b) => b.label || b.texto);
    const progreso = [...document.querySelectorAll('[role="progressbar"],mat-progress-spinner,mat-spinner,.mat-mdc-progress-spinner')]
      .map((e) => ({ tag: e.tagName, aria: e.getAttribute("aria-label"), vis: vis(e) }));
    const imgs = flowImages().map((i) => ({ w: i.w, h: i.h, src: (i.url || "").slice(0, 80) }));
    const todasLasImg = [...document.querySelectorAll("img")].map((i) => ({
      src: (i.currentSrc || i.src || i.getAttribute("src") || i.getAttribute("data-src") || "").slice(0, 100),
      w: i.width, h: i.height, natW: i.naturalWidth, natH: i.naturalHeight, vis: vis(i)
    }));
    const editables = [...document.querySelectorAll('[contenteditable="true"],textarea,input[type="text"]')]
      .map((e) => ({
        tag: e.tagName, role: e.getAttribute("role"), ph: e.getAttribute("placeholder") || e.getAttribute("aria-placeholder"),
        vis: vis(e), x: Math.round(e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2),
        y: Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2),
      }));
    return { ok: true, botones: botones.slice(0, 30), progreso, imgs, todasLasImg, editables, focoEn: (document.activeElement && (document.activeElement.getAttribute("aria-label") || document.activeElement.tagName)) || null };
  }

  // Centro del botón de enviar, en píxeles del viewport. Sirve para el clic real
  // por CDP cuando la tecla Enter no alcanza.
  function submitBox() {
    const b = porAria(RE_ENVIAR);
    if (!b) return { ok: false, error: "no encontré el botón de enviar" };
    const r = b.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return { ok: false, error: "el botón de enviar no está visible" };
    // Con la pestaña oculta el composer puede quedar por encima del viewport
    // (medido: y = -41). Un clic con coordenadas negativas no cae en ningún
    // lado: mejor decirlo y que el llamador use el Enter.
    if (r.top + r.height / 2 < 0 || r.left + r.width / 2 < 0) {
      return { ok: false, error: "el botón de enviar quedó fuera del viewport" };
    }
    const habilitado = !b.disabled && b.getAttribute("aria-disabled") !== "true";
    return {
      ok: true,
      habilitado,
      box: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) },
    };
  }

  // Abre el menú de "Añadir ingredientes" para poder adjuntar una imagen.
  function openIngredients() {
    const b = porAria(RE_INGREDIENTES);
    if (!b) return { ok: false, error: "no encontré el botón de ingredientes" };
    b.click();
    return { ok: true };
  }

  // Lo que Flow ESCRIBE en la tarjeta de cada resultado. Cuando rechaza o falla una
  // generación, el motivo está ahí y no en un role=alert: sin leer esto, un fracaso
  // se ve exactamente igual que "todavía generando" (pasó: 7 minutos sin señal).
  function tarjetas() {
    const out = [];
    // 1. Tarjetas con imagen ya renderizada
    document.querySelectorAll("img").forEach((i) => {
      const src = i.currentSrc || i.src || "";
      if (!/flow-content\.google|flow\.google\.com\/asb|lh3\.googleusercontent/.test(src)) return;
      let p = i.parentElement;
      for (let k = 0; k < 4 && p; k++) p = p.parentElement;
      if (!p) return;
      const t = (p.textContent || "").replace(/\s+/g, " ").trim();
      if (t) out.push(t.slice(0, 220));
    });
    // 2. Tarjetas en progreso (placeholders con spinner o porcentaje que aún no tienen <img>)
    document.querySelectorAll("[role='progressbar'],mat-progress-spinner,mat-spinner,.mat-mdc-progress-spinner").forEach((sp) => {
      let p = sp.parentElement;
      for (let k = 0; k < 5 && p; k++) p = p.parentElement;
      if (!p) return;
      const t = (p.textContent || "").replace(/\s+/g, " ").trim();
      if (t) out.push("progreso:" + t.slice(0, 180));
    });
    // 3. Bloques de texto en el tablero que contengan porcentajes o prompts
    document.querySelectorAll("button,[role='button'],div,span").forEach((el) => {
      const txt = (el.textContent || "").trim();
      if (/^\d{1,2}\s*%$/.test(txt)) {
        let p = el.parentElement;
        for (let k = 0; k < 3 && p; k++) p = p.parentElement;
        if (p) out.push("progreso:" + (p.textContent || "").replace(/\s+/g, " ").trim().slice(0, 180));
      }
    });
    return [...new Set(out)].slice(-8);
  }

  function panelTexto() {
    const main = document.querySelector("main") || document.body;
    const t = (main ? main.textContent || "" : "").replace(/\s+/g, " ").trim();
    return { largo: t.length, inicio: t.slice(0, 300), fin: t.slice(-300) };
  }

  function getState(prompt) {
    const c = composer();
    return {
      ok: true,
      state: {
        url: location.href,
        projectId: projectId(),
        ultimoLote: loteDelPrompt(prompt) || ultimoLote(),
        hasComposer: !!c,
        composerText: texto(c).slice(0, 80),
        generating: generating(),
        canSubmit: !!porAria(RE_ENVIAR),
        submitDisponible: (() => { const b = porAria(RE_ENVIAR); return b ? !b.disabled && b.getAttribute("aria-disabled") !== "true" : false; })(),
        // Un panel abierto tapa el botón de enviar: Enter y clic se pierden ahí.
        overlayAbierto: overlayAbierto(),
        // Mientras carga, Flow muestra un "Cargando" animado y el composer no sirve:
        // escribir en ese momento se pierde y obliga a reintentar (perdiendo minutos).
        // OJO: el texto "Cargando" de la interfaz está SIEMPRE en la página (es
        // fijo, no un spinner). Mirarlo por texto hacía esperar 90 s al pepe.
        cargando: [...document.querySelectorAll('[role="progressbar"],mat-progress-spinner,mat-spinner,.mat-mdc-progress-spinner')].filter(vis).length > 0,
        // Mensajes que muestra la app (errores, límites, avisos). Sin esto no hay
        // forma de saber POR QUÉ rechaza una petición.
        avisos: [...document.querySelectorAll('[role="alert"],.mat-mdc-snack-bar-container,.toast,[role="status"],[role="dialog"]')]
          .filter(vis).map((e) => texto(e).slice(0, 250)).filter(Boolean).slice(0, 4),
        // Qué dice el panel abierto: si Flow muestra un error o un aviso, acá se ve.
        overlayTexto: (() => {
          const paneles = [...document.querySelectorAll('[role="menu"],[role="listbox"],.cdk-overlay-pane,.mat-mdc-menu-panel,[role="dialog"],.cdk-overlay-container > *')]
            .filter(vis)
            .map((p) => texto(p).slice(0, 300))
            .filter(Boolean);
          return paneles.slice(0, 4);
        })(),
        focoEnComposer: document.activeElement === c,
        focoEn: (document.activeElement && (document.activeElement.getAttribute("aria-label") || document.activeElement.tagName)) || null,
        images: flowUrls().length,
        urls: flowUrls(),
        tapa: tapaBoton(),
        tarjetas: tarjetas(),
        panel: panelTexto(),
        settings: readSettings(),
        // Huellas de automatización: si algo acá sale mal, el sitio podría notarlo.
        // Con el Chrome real del usuario tiene que dar: webdriver=false, plugins>0,
        // chromeObj=true y un user agent normal.
        huellas: {
          webdriver: navigator.webdriver === true,
          chromeObj: typeof window.chrome !== "undefined",
          plugins: navigator.plugins ? navigator.plugins.length : -1,
          idiomas: (navigator.languages || []).join(","),
          ua: (navigator.userAgent || "").slice(0, 110),
          foco: document.hasFocus(),
          visible: document.visibilityState,
        },
      },
    };
  }

  // Consulta LIVIANA. `getState` arma huellas, ajustes, avisos y textos de overlay:
  // se llama 20 veces por envío y ese trabajo se paga. Para el bucle de espera solo
  // hace falta esto.
  function quickState() {
    const c = composer();
    const t = texto(c);
    return {
      ok: true,
      state: {
        hasComposer: !!c,
        text: t.slice(0, 80),
        vacio: !t,
        submitDisponible: (() => { const b = porAria(RE_ENVIAR); return b ? !b.disabled && b.getAttribute("aria-disabled") !== "true" : false; })(),
        generating: generating(),
        cargando: [...document.querySelectorAll('[role="progressbar"],mat-progress-spinner,mat-spinner,.mat-mdc-progress-spinner')].filter(vis).length > 0,
        tapa: tapaBoton(),
        urls: flowUrls(),
        tarjetas: tarjetas(),
        panelInicio: (document.querySelector("main") || document.body)?.textContent?.slice(0, 300) || "",
        avisos: [...document.querySelectorAll('[role="alert"],.mat-mdc-snack-bar-container,.toast')]
          .filter(vis).map((e) => texto(e).slice(0, 200)).filter(Boolean).slice(0, 3),
        visible: document.visibilityState,
        conFoco: document.hasFocus(),
        focoEnComposer: document.activeElement === c,
        projectId: projectId(),
      },
    };
  }

  // Espera a que la generación termine. La señal confiable es que APAREZCA UNA
  // IMAGEN NUEVA (por URL, no por tamaño: ver flowUrls).
  async function waitDone(timeoutMs, urlsAntes) {
    const t0 = Date.now();
    const antes = new Set(Array.isArray(urlsAntes) ? urlsAntes : []);
    let vioDetener = false;
    while (Date.now() - t0 < timeoutMs) {
      await sleep(1000);
      if (generating()) vioDetener = true;
      const nuevas = flowUrls().filter((u) => !antes.has(u));
      if (nuevas.length) {
        return { ok: true, nuevas, vioDetener, segundos: Math.round((Date.now() - t0) / 1000) };
      }
    }
    return {
      ok: false,
      error: "no apareció ninguna imagen nueva en " + Math.round(timeoutMs / 1000) + " s",
      vioDetener,
      urls: flowUrls().length,
      visible: document.visibilityState,
      hasComposer: !!composer(),
      avisos: [...document.querySelectorAll('[role="alert"],.mat-mdc-snack-bar-container,.toast')]
        .filter(vis).map((e) => texto(e).slice(0, 200)).filter(Boolean).slice(0, 3),
    };
  }

  const listener = (msg, _sender, sendResponse) => {
    (async () => {
      switch (msg?.kind) {
        case "PING": sendResponse({ ok: true, site: "flow", at: Date.now() }); break;
        case "VERSION": sendResponse({ ok: true, version: FLOW_SCRIPT_VERSION }); break;
        case "OPEN_INGREDIENTS": sendResponse(openIngredients()); break;
        case "SUBMIT_BOX": sendResponse(submitBox()); break;
        case "COMPOSER_BOX": sendResponse(composerBox()); break;
        case "INSPECCIONAR": sendResponse(await inspeccionar()); break;
        case "GET_STATE": sendResponse(getState(msg.prompt)); break;
        case "QUICK_STATE": sendResponse(quickState()); break;
        case "FOCUS_COMPOSER": sendResponse(focusComposer()); break;
        case "CLEAR_PROMPT": sendResponse(clearComposer()); break;
        case "SET_MODEL": sendResponse(await setModel(msg.name)); break;
        case "SET_ASPECT": sendResponse(await setAspect(msg.ratio)); break;
        case "AJUSTES": sendResponse(await aplicarAjustesEnPagina(msg.modelo || null, msg.aspecto || null)); break;
        case "DUMP": sendResponse(dumpFlow()); break;
        case "ESCRIBIR": sendResponse(escribirComposer(msg.texto)); break;
        case "MENU_PARAMS": sendResponse(await abrirMenuParametros()); break;
        case "ENSURE_PROJECT": sendResponse(await ensureProject()); break;
        case "WAIT_DONE": sendResponse(await waitDone(msg.timeoutMs || 180000, msg.imagenesAntes)); break;
        case "CAPTURE_IMAGES": sendResponse(await captureImages(msg.max || 4, msg.calidad || msg.quality || "2k", msg.nuevas || null)); break;
        case "HUELLA": sendResponse(await huellaUltima()); break;
        default: sendResponse({ ok: false, error: "comando desconocido: " + msg?.kind });
      }
    })();
    return true;
  };
  window.__flowbridgeListener = listener;
  chrome.runtime.onMessage.addListener(listener);
})();
