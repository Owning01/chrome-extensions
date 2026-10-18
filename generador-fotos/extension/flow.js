/* Content script para Google Flow (flow.google.com).
   El texto y la tecla Enter llegan por CDP desde el fondo (eventos reales):
   Flow ignora los eventos sintéticos. Acá solo se lee estado y se capturan imágenes. */
(() => {
  "use strict";
  const FLOW_SCRIPT_VERSION = 27;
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

  // Texto de un elemento, sirva o no el layout: innerText devuelve "" si el elemento
  // no se está dibujando (pestaña oculta) y ahí no se puede leer nada.
  const texto = (el) => {
    if (!el) return "";
    const t = (el.innerText || "").trim();
    return t || (el.textContent || "").replace(/\s+/g, " ").trim();
  };

  const composer = () => document.querySelector('div[role="textbox"][contenteditable="true"]');
  const generating = () => !!document.querySelector('button[aria-label="Detener"]');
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
  function flowImages() {
    const out = [];
    document.querySelectorAll("img").forEach((i) => {
      const src = i.currentSrc || i.src || "";
      if (!/flow-content\.google|flow\.google\.com\/asb|lh3\.googleusercontent|googleusercontent/.test(src)) return;
      const nat = i.naturalWidth || 0;
      if (nat && nat < 300) return;
      const r = i.getBoundingClientRect();
      if (nat === 0 && r.width > 1 && r.height > 1 && r.width < 120 && r.height < 120) return;
      if (out.some((o) => o.url === src)) return;
      out.push({ url: src, w: nat, h: i.naturalHeight || 0 });
    });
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
    const url = found[found.length - 1].url;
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

  async function captureImages(max = 4, calidad = "2k") {
    const found = flowImages();
    if (!found.length) return { ok: false, error: "no encontré imágenes en el proyecto", images: [] };
    const images = [];
    for (const f of found.slice(-max)) {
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
    return { ok: true, text: (c.innerText || "").trim() };
  }

  // --- Ajustes: modelo y relación de aspecto ---
  function openGenSettings() {
    const t = btn("Activador de ajustes");
    if (t) t.click();
    return !!t;
  }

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
    const b = [...document.querySelectorAll("button,[role='button']")]
      .find((x) => /iniciar generación|generar|enviar|send/i.test(x.getAttribute("aria-label") || ""));
    if (!b) return { hay: false, motivo: "sin botón" };
    const r = b.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return { hay: false, motivo: "botón no visible" };
    const el = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    if (!el) return { hay: false, motivo: "sin punto" };
    const dentro = el === b || b.contains(el) || el.contains(b);
    return { hay: !dentro, quien: dentro ? null : String(el.getAttribute?.("class") || el.tagName || "").slice(0, 70) };
  }

  function closeGenSettings() {
    if (!overlayAbierto()) return { ok: true, yaCerrado: true };
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
    } catch { /* sigue */ }
    const t = btn("Activador de ajustes");
    if (t) { try { t.click(); } catch { /* sigue */ } }
    return { ok: true };
  }

  async function setModel(name) {
    const c = composer();
    if (c) c.focus();
    if (!openGenSettings()) return { ok: false, error: "no pude abrir los ajustes de generación" };
    try {
      await sleep(700);
      const trigger = btn("Seleccionar familia de modelos");
      if (!trigger) return { ok: false, error: "no encontré el selector de modelos" };
      trigger.click();
      await sleep(700);
      const items = [...document.querySelectorAll('[role="menuitem"],mat-option,[role="option"]')].filter(vis);
      const wanted = items.find((i) => (i.innerText || "").toLowerCase().includes(String(name).toLowerCase()));
      if (!wanted) {
        return { ok: false, error: "no encontré el modelo " + name, disponibles: items.map((i) => (i.innerText || "").trim()).slice(0, 12) };
      }
      wanted.click();
      await sleep(400);
      return { ok: true, model: (wanted.innerText || "").trim() };
    } finally {
      closeGenSettings();   // pase lo que pase, el panel se cierra
      await sleep(250);
      if (c) c.focus();
    }
  }

  async function setAspect(ratio) {
    const c = composer();
    if (c) c.focus();
    if (!openGenSettings()) return { ok: false, error: "no pude abrir los ajustes de generación" };
    try {
      await sleep(800);
      const radios = [...document.querySelectorAll('[role="radio"]')].filter(vis);
      const wanted = radios.find((r) => (r.innerText || "").includes(ratio));
      if (!wanted) {
        return { ok: false, error: "no encontré la relación " + ratio, disponibles: radios.map((r) => (r.innerText || "").trim()).slice(0, 12) };
      }
      wanted.click();
      await sleep(300);
      return { ok: true, aspect: ratio };
    } finally {
      closeGenSettings();   // sin esto el overlay tapa el botón de enviar
      await sleep(250);
      if (c) c.focus();
    }
  }

  // El modelo que se va a usar está en el chip del composer ("🍌 Nano Banana Pro",
  // "Veo 3.1", "Imagen 4"...). El botón "Seleccionar familia de modelos" devuelve
  // vacío, así que leer de ahí no servía para nada.
  function modeloDelChip() {
    const b = [...document.querySelectorAll("button,[role='button']")]
      .find((x) => /banana|nano|imagen\s*\d|veo\s*\d/i.test(x.textContent || ""));
    return b ? (b.textContent || "").replace(/\s+/g, " ").trim() : "";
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
      modelo: delChip || (model ? texto(model) : null),
      chip: delChip || null,
      aspecto: (() => {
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
    const cta = [...document.querySelectorAll("button,[role='button'],a")].find((b) =>
      /nuevo proyecto|new project/i.test((b.innerText || "") + (b.getAttribute("aria-label") || ""))
    );
    if (!cta) return { ok: false, error: "no estoy en un proyecto y no encontré 'Nuevo proyecto'" };
    cta.click();
    for (let i = 0; i < 20; i++) {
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
        texto: (b.innerText || "").replace(/\s+/g, " ").trim().slice(0, 40),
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
    const b = [...document.querySelectorAll("button,[role='button']")]
      .find((x) => /iniciar generación|generar|enviar|send/i.test(x.getAttribute("aria-label") || ""));
    if (!b) return { ok: false, error: "no encontré el botón de enviar" };
    const r = b.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return { ok: false, error: "el botón de enviar no está visible" };
    const habilitado = !b.disabled && b.getAttribute("aria-disabled") !== "true";
    return {
      ok: true,
      habilitado,
      box: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) },
    };
  }

  // Abre el menú de "Añadir ingredientes" para poder adjuntar una imagen.
  function openIngredients() {
    const b = btn("Añadir ingredientes");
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

  function getState() {
    const c = composer();
    return {
      ok: true,
      state: {
        url: location.href,
        projectId: projectId(),
        hasComposer: !!c,
        composerText: (c ? c.innerText : "").trim().slice(0, 80),
        generating: generating(),
        canSubmit: !!btn("Iniciar generación"),
        submitDisponible: (() => { const b = btn("Iniciar generación"); return b ? !b.disabled && b.getAttribute("aria-disabled") !== "true" : false; })(),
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
          .filter(vis).map((e) => (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 250)).filter(Boolean).slice(0, 4),
        // Qué dice el panel abierto: si Flow muestra un error o un aviso, acá se ve.
        overlayTexto: (() => {
          const paneles = [...document.querySelectorAll('[role="menu"],[role="listbox"],.cdk-overlay-pane,.mat-mdc-menu-panel,[role="dialog"],.cdk-overlay-container > *')]
            .filter(vis)
            .map((p) => (p.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300))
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
    const t = (c ? c.innerText : "").trim();
    return {
      ok: true,
      state: {
        hasComposer: !!c,
        text: t.slice(0, 80),
        vacio: !t,
        submitDisponible: (() => { const b = btn("Iniciar generación"); return b ? !b.disabled && b.getAttribute("aria-disabled") !== "true" : false; })(),
        generating: generating(),
        cargando: [...document.querySelectorAll('[role="progressbar"],mat-progress-spinner,mat-spinner,.mat-mdc-progress-spinner')].filter(vis).length > 0,
        tapa: tapaBoton(),
        urls: flowUrls(),
        tarjetas: tarjetas(),
        panelInicio: (document.querySelector("main") || document.body)?.textContent?.slice(0, 300) || "",
        avisos: [...document.querySelectorAll('[role="alert"],.mat-mdc-snack-bar-container,.toast')]
          .filter(vis).map((e) => (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean).slice(0, 3),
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
        .filter(vis).map((e) => (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean).slice(0, 3),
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
        case "GET_STATE": sendResponse(getState()); break;
        case "QUICK_STATE": sendResponse(quickState()); break;
        case "FOCUS_COMPOSER": sendResponse(focusComposer()); break;
        case "CLEAR_PROMPT": sendResponse(clearComposer()); break;
        case "SET_MODEL": sendResponse(await setModel(msg.name)); break;
        case "SET_ASPECT": sendResponse(await setAspect(msg.ratio)); break;
        case "ENSURE_PROJECT": sendResponse(await ensureProject()); break;
        case "WAIT_DONE": sendResponse(await waitDone(msg.timeoutMs || 180000, msg.imagenesAntes)); break;
        case "CAPTURE_IMAGES": sendResponse(await captureImages(msg.max || 4, msg.calidad || msg.quality || "2k")); break;
        case "HUELLA": sendResponse(await huellaUltima()); break;
        default: sendResponse({ ok: false, error: "comando desconocido: " + msg?.kind });
      }
    })();
    return true;
  };
  window.__flowbridgeListener = listener;
  chrome.runtime.onMessage.addListener(listener);
})();
