/* Botón dentro de la página: baja el video/audio de la pantalla sin abrir el
   popup. Se inyecta como content script (shadow DOM para no romper el sitio).

   El botón se puede arrastrar a cualquier lado y se puede ocultar. */
(() => {
  "use strict";
  if (window.__dmWidget) return;
  window.__dmWidget = true;
  if (window.top !== window) return; // solo en la ventana principal

  const CSS = `
    :host { all: initial; }
    .fab {
      position: fixed; left: 18px; top: 18px; z-index: 2147483647;
      width: 52px; height: 52px; border-radius: 50%;
      background: linear-gradient(145deg, #2563eb, #1d4ed8);
      color: #fff; border: 0; cursor: grab;
      box-shadow: 0 6px 20px rgba(15, 23, 42, .35);
      font: 700 20px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
      display: grid; place-items: center;
      touch-action: none; user-select: none; -webkit-user-select: none;
    }
    .fab:hover { filter: brightness(1.12); }
    .fab.moviendo { cursor: grabbing; filter: brightness(1.15); box-shadow: 0 10px 28px rgba(15, 23, 42, .45); }
    .fab.oculto { display: none; }
    .fab .n {
      position: absolute; top: -4px; right: -4px; min-width: 20px; height: 20px;
      padding: 0 5px; border-radius: 10px; background: #ef4444; color: #fff;
      font: 700 11px/20px system-ui, sans-serif; text-align: center; pointer-events: none;
    }
    .panel {
      position: fixed; left: 18px; top: 80px; z-index: 2147483647;
      width: 322px; max-height: 68vh; overflow: auto;
      background: #0f172a; color: #e2e8f0; border: 1px solid #1e293b;
      border-radius: 14px; box-shadow: 0 18px 48px rgba(2, 6, 23, .5);
      font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
      display: none;
    }
    .panel.on { display: block; }
    .head {
      position: sticky; top: 0; background: #0f172a; padding: 10px 12px;
      display: flex; align-items: center; gap: 8px; border-bottom: 1px solid #1e293b;
    }
    .head b { font-size: 13px; flex: 1; }
    .x { background: none; border: 0; color: #94a3b8; cursor: pointer; font-size: 16px; padding: 2px 4px; }
    .x:hover { color: #e2e8f0; }
    .sec { padding: 10px 12px; border-bottom: 1px solid #1e293b; }
    .sec:last-child { border-bottom: 0; }
    .titulo { font-weight: 600; color: #f8fafc; margin-bottom: 4px; }
    .sub { color: #94a3b8; font-size: 11.5px; margin-bottom: 8px; word-break: break-word; }
    .btns { display: flex; gap: 6px; flex-wrap: wrap; }
    button.b {
      background: #1d4ed8; color: #fff; border: 0; border-radius: 8px;
      padding: 7px 11px; font: 600 12.5px/1 system-ui, sans-serif; cursor: pointer;
    }
    button.b:hover { background: #2563eb; }
    button.b.ghost { background: #1e293b; color: #cbd5e1; }
    button.b.ghost:hover { background: #334155; }
    button.b:disabled { opacity: .55; cursor: progress; }
    .fila { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
    .fila .u { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #cbd5e1; font-size: 11.5px; }
    details.mas { border-top: 1px solid #1e293b; margin-top: 8px; padding-top: 6px; }
    details.mas summary { cursor: pointer; color: #93c5fd; font-size: 11.5px; list-style: none; }
    details.mas summary::-webkit-details-marker { display: none; }
    details.mas summary::before { content: "▸ "; }
    details.mas[open] summary::before { content: "▾ "; }
    .estado { padding: 8px 12px; color: #93c5fd; font-size: 12px; min-height: 20px; }
    .estado.err { color: #fca5a5; }
    .estado.ok { color: #86efac; }
    .local { border-top: 1px dashed #334155; margin-top: 10px; padding-top: 8px; }
    .local .mini { color: #86efac; font-size: 11px; margin-bottom: 6px; }
    .pill { font-size: 10px; padding: 1px 6px; border-radius: 8px; background: #1e293b; color: #94a3b8; white-space: nowrap; flex-shrink: 0; }
    select.pill { cursor: pointer; }
    .menu {
      position: fixed; z-index: 2147483647; min-width: 190px;
      background: #0f172a; border: 1px solid #1e293b; border-radius: 10px;
      box-shadow: 0 14px 40px rgba(2, 6, 23, .55); padding: 5px; display: none;
      font: 12.5px/1.4 system-ui, sans-serif;
    }
    .menu.on { display: block; }
    .menu button {
      display: block; width: 100%; text-align: left; background: none; border: 0;
      color: #e2e8f0; padding: 7px 9px; border-radius: 7px; cursor: pointer;
      font: 12.5px/1.3 system-ui, sans-serif;
    }
    .menu button:hover { background: #1e293b; }
    .menu .ayuda { color: #64748b; font-size: 10.5px; padding: 3px 9px 5px; }
  `;

  const host = document.createElement("div");
  host.id = "__dm_widget_host";
  host.style.cssText = "all:initial;position:static";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${CSS}</style>
    <button class="fab" title="Descargador (arrastralo para moverlo)" aria-label="Descargador Multimedia">⬇<span class="n" hidden>0</span></button>
    <div class="panel">
      <div class="head">
        <b>⬇ Descargador</b>
        <button class="x" id="ocultar" title="Ocultar el botón de la página">—</button>
        <button class="x" id="cerrar" title="Cerrar el panel">✕</button>
      </div>
      <div id="cuerpo"></div>
      <div class="estado" id="estado">Listo</div>
    </div>
    <div class="menu" id="menu">
      <button data-acc="esquina">Llevar a la esquina</button>
      <button data-acc="ocultar">Ocultar el botón</button>
      <div class="ayuda">Arrastralo para cambiar de lugar</div>
    </div>`;

  const fab = root.querySelector(".fab");
  const badge = root.querySelector(".n");
  const panel = root.querySelector(".panel");
  const cuerpo = root.querySelector("#cuerpo");
  const estado = root.querySelector("#estado");
  const menu = root.querySelector("#menu");

  function add() {
    (document.body || document.documentElement).appendChild(host);
  }
  if (document.body) add();
  else document.addEventListener("DOMContentLoaded", add);

  // ---------- posición ----------
  const TAM = 52;
  const MARGEN = 18;

  function limites() {
    return {
      maxX: Math.max(0, (innerWidth || 800) - TAM),
      maxY: Math.max(0, (innerHeight || 600) - TAM),
    };
  }

  function colocar(x, y) {
    const { maxX, maxY } = limites();
    x = Math.min(Math.max(0, x), maxX);
    y = Math.min(Math.max(0, y), maxY);
    fab.style.left = x + "px";
    fab.style.top = y + "px";
    return { x, y };
  }

  function guardarPos(pos) {
    try {
      chrome.storage.local.set({ dmWidgetPos: pos });
    } catch { /* sin storage: se pierde al recargar */ }
  }

  function leerEstado() {
    return new Promise((res) => {
      try {
        chrome.storage.local.get(["dmWidgetPos", "dmWidgetVisible"], (o) =>
          res({ pos: o?.dmWidgetPos || null, visible: o?.dmWidgetVisible !== false })
        );
      } catch {
        res({ pos: null, visible: true });
      }
    });
  }

  // ---------- panel ----------
  function ubicarPanel() {
    const r = fab.getBoundingClientRect();
    const w = panel.offsetWidth || 322;
    const h = panel.offsetHeight || 320;
    const hueco = 10;
    let left = r.right + hueco;
    if (left + w > innerWidth - 8) left = r.left - w - hueco;
    if (left < 8) left = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - w - 8));
    let top = r.bottom - h;
    if (top < 8) top = Math.min(r.top, innerHeight - h - 8);
    if (top < 8) top = 8;
    panel.style.left = left + "px";
    panel.style.top = top + "px";
  }

  function abrirPanel() {
    menu.classList.remove("on");
    panel.classList.add("on");
    ubicarPanel();
    chrome.storage.local.set({ dmWidgetOpen: true });
    refrescar();
  }

  function cerrarPanel() {
    panel.classList.remove("on");
    menu.classList.remove("on");
    chrome.storage.local.set({ dmWidgetOpen: false });
  }

  function ocultarBoton(oculto) {
    fab.classList.toggle("oculto", !!oculto);
    if (oculto) cerrarPanel();
    try {
      chrome.storage.local.set({ dmWidgetVisible: !oculto });
    } catch { /* sin storage */ }
  }

  // ---------- arrastrar ----------
  let arrastre = null;

  function empezarArrastre(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const r = fab.getBoundingClientRect();
    arrastre = {
      dx: e.clientX - r.left,
      dy: e.clientY - r.top,
      x0: e.clientX,
      y0: e.clientY,
      movido: false,
    };
    // Los movimientos se escuchan en la ventana: así no se pierden si el
    // puntero sale del botón.
    window.addEventListener("pointermove", mover);
    window.addEventListener("pointerup", soltar, true);
    window.addEventListener("pointercancel", soltar, true);
  }

  function mover(e) {
    if (!arrastre) return;
    if (!arrastre.movido && Math.abs(e.clientX - arrastre.x0) + Math.abs(e.clientY - arrastre.y0) < 5) return;
    arrastre.movido = true;
    fab.classList.add("moviendo");
    if (e.cancelable) e.preventDefault();
    const pos = colocar(e.clientX - arrastre.dx, e.clientY - arrastre.dy);
    if (panel.classList.contains("on")) ubicarPanel();
    guardarPosDebounced(pos);
  }

  function soltar(e) {
    window.removeEventListener("pointermove", mover);
    window.removeEventListener("pointerup", soltar, true);
    window.removeEventListener("pointercancel", soltar, true);
    if (!arrastre) return;
    const movido = arrastre.movido;
    arrastre = null;
    fab.classList.remove("moviendo");
    // El clic del mouse viene después: se ignora para no abrir dos veces.
    desdePuntero = true;
    setTimeout(() => { desdePuntero = false; }, 400);
    if (movido) {
      const r = fab.getBoundingClientRect();
      guardarPos({ x: Math.round(r.left), y: Math.round(r.top) });
      if (panel.classList.contains("on")) ubicarPanel();
    } else if (panel.classList.contains("on")) {
      cerrarPanel();
    } else {
      abrirPanel();
    }
  }

  let desdePuntero = false;

  fab.addEventListener("pointerdown", empezarArrastre);
  fab.addEventListener("click", (e) => {
    e.preventDefault();
    if (desdePuntero) return; // ya lo atendió el pointerup
    // Activación con teclado (Enter o Espacio).
    if (panel.classList.contains("on")) cerrarPanel();
    else abrirPanel();
  });

  let temporizadorPos = null;
  function guardarPosDebounced(pos) {
    clearTimeout(temporizadorPos);
    temporizadorPos = setTimeout(() => guardarPos(pos), 200);
  }

  // ---------- menú del clic derecho ----------
  fab.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const r = fab.getBoundingClientRect();
    menu.style.left = Math.min(r.left, innerWidth - 210) + "px";
    menu.style.top = Math.min(r.bottom + 6, innerHeight - 140) + "px";
    menu.classList.toggle("on");
  });

  menu.addEventListener("click", (e) => {
    const acc = e.target?.dataset?.acc;
    menu.classList.remove("on");
    if (acc === "esquina") {
      const pos = colocar(innerWidth - TAM - MARGEN, innerHeight - TAM - MARGEN);
      guardarPos(pos);
      if (panel.classList.contains("on")) ubicarPanel();
    } else if (acc === "ocultar") {
      ocultarBoton(true);
    }
  });

  document.addEventListener("pointerdown", (e) => {
    if (!menu.classList.contains("on")) return;
    if (e.composedPath().includes(menu) || e.composedPath().includes(fab)) return;
    menu.classList.remove("on");
  }, true);

  // ---------- cerrar / ocultar ----------
  root.querySelector("#cerrar").onclick = cerrarPanel;
  root.querySelector("#ocultar").onclick = () => ocultarBoton(true);

  addEventListener("resize", () => {
    const r = fab.getBoundingClientRect();
    colocar(r.left, r.top);
    if (panel.classList.contains("on")) ubicarPanel();
  });

  function decir(texto, clase = "") {
    estado.textContent = texto;
    estado.className = "estado " + clase;
  }

  function sendBg(msg) {
    return new Promise((res) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? null : r));
      } catch {
        res(null);
      }
    });
  }

  // El content script vive en el mismo mundo: se le pregunta directo.
  function sitioInfo() {
    try {
      if (window.__dmSiteInfo) return window.__dmSiteInfo();
    } catch { /* sin content script: se sigue con la lista vacía */ }
    return { items: [], facebook: { items: [] } };
  }

  function el(tag, clase, texto) {
    const n = document.createElement(tag);
    if (clase) n.className = clase;
    if (texto != null) n.textContent = texto;
    return n;
  }

  function boton(texto, fn, fantasma) {
    const b = el("button", "b" + (fantasma ? " ghost" : ""), texto);
    b.onclick = () => fn(b);
    return b;
  }

  function limpiar(txt, max = 80) {
    return String(txt || "archivo").replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, max) || "archivo";
  }

  function duracionTexto(seg) {
    const n = Number(seg) || 0;
    if (!n) return "";
    return n < 60 ? n + " s" : Math.floor(n / 60) + " min";
  }

  function sitioYouTube() {
    const h = location.hostname.replace(/^(www|m|music)\./, "");
    return h === "youtu.be" || /(^|\.)youtube(-nocookie)?\.com$/.test(h);
  }

  function sitioFacebook() {
    const h = location.hostname.replace(/^(www|m|web|mobile)\./, "");
    return h === "facebook.com" || h === "fb.watch" || h.endsWith(".facebook.com");
  }

  // Espera a que termine la conversión y va mostrando el avance.
  async function esperarJob(jobId, boton) {
    for (;;) {
      const st = await sendBg({ kind: "JOB_STATUS", jobId });
      if (!st) return { ok: false, error: "Sin respuesta del fondo" };
      if (st.estado === "listo") return { ok: true, mensaje: st.mensaje };
      if (st.estado === "error") return { ok: false, error: st.mensaje };
      decir(st.mensaje || "Convirtiendo…");
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  async function bajar(url, nombre, boton) {
    // Las URLs blob: son del reproductor (MSE), no un archivo descargable.
    if (/^blob:/i.test(url || "")) {
      decir("✗ Esa URL es interna del reproductor y no se puede bajar aparte.", "err");
      return;
    }
    boton.disabled = true;
    const previo = boton.textContent;
    boton.textContent = "…";
    const r = await sendBg({ kind: "DOWNLOAD_URL", url, filename: nombre });
    boton.disabled = false;
    boton.textContent = previo;
    if (r?.ok) decir("Descargando " + (r.filename || "el archivo") + "…", "ok");
    else decir("✗ " + (r?.error || "no se pudo descargar"), "err");
  }

  async function aMp3(url, nombreBase, bitrate, boton) {
    boton.disabled = true;
    const previo = boton.textContent;
    boton.textContent = "…";
    decir("Preparando el MP3…");
    const nombre = limpiar(nombreBase) + ".mp3";
    const r = await sendBg({ kind: "CONVERT_MP3", url, filename: nombre, bitrate });
    if (!r?.ok) {
      boton.disabled = false;
      boton.textContent = previo;
      decir("✗ " + (r?.error || "no se pudo convertir"), "err");
      return;
    }
    const fin = await esperarJob(r.jobId, boton);
    boton.disabled = false;
    boton.textContent = previo;
    if (fin.ok) decir("✓ " + (fin.mensaje || "MP3 guardado"), "ok");
    else decir("✗ " + (fin.error || "falló la conversión"), "err");
  }

  // ---------- Descarga de HLS: une los segmentos en un archivo ----------
  async function bajarHls(url, nombreBase, boton) {
    boton.disabled = true;
    const previo = boton.textContent;
    boton.textContent = "…";
    decir("Preparando el video…");
    const r = await sendBg({ kind: "HLS_DOWNLOAD", url, filename: limpiar(nombreBase) });
    if (!r?.ok) {
      boton.disabled = false;
      boton.textContent = previo;
      decir("✗ " + (r?.error || "no se pudo preparar"), "err");
      return;
    }
    const fin = await esperarJob(r.jobId, boton);
    boton.disabled = false;
    boton.textContent = previo;
    if (fin.ok) decir("✓ " + (fin.mensaje || "Video guardado"), "ok");
    else decir("✗ " + (fin.error || "falló la descarga"), "err");
  }

  async function bajarVideo(video, nombreBase, boton) {
    if (video.kind === "hls") return bajarHls(video.url, nombreBase, boton);
    return bajar(video.url, limpiar(nombreBase) + ".mp4", boton);
  }

  function selectorKbps() {
    const sel = el("select", "pill");
    sel.style.cssText = "padding:4px 6px;border-radius:8px;background:#1e293b;color:#cbd5e1;border:0";
    for (const k of [128, 192, 320]) {
      const o = document.createElement("option");
      o.value = String(k);
      o.textContent = k + " kbps";
      sel.appendChild(o);
    }
    sel.value = "128";
    return sel;
  }

  function selectorCalidad() {
    const sel = el("select", "pill");
    sel.style.cssText = "padding:4px 6px;border-radius:8px;background:#1e293b;color:#cbd5e1;border:0";
    for (const q of ["360", "720", "1080"]) {
      const o = document.createElement("option");
      o.value = q;
      o.textContent = q + "p";
      sel.appendChild(o);
    }
    sel.value = "720";
    return sel;
  }

  // Baja con el servidor local (yt-dlp): sirve para videos largos y MP3 de
  // cualquier duración. El archivo lo entrega el mismo servidor por loopback.
  async function bajarLocal(url, formato, calidad, boton) {
    boton.disabled = true;
    const previo = boton.textContent;
    boton.textContent = "…";
    decir("Preparando en el servidor local…");
    const r = await sendBg({ kind: "LOCAL_START", url, format: formato, quality: calidad });
    if (!r?.ok) {
      boton.disabled = false;
      boton.textContent = previo;
      decir("✗ " + (r?.error || "servidor local apagado"), "err");
      return;
    }
    let ultimo = -2;
    let aviso = "";
    for (let i = 0; i < 3600; i++) {
      const st = await sendBg({ kind: "LOCAL_POLL", jobId: r.jobId });
      if (!st?.ok) { aviso = "✗ " + (st?.error || "se cortó la conexión"); break; }
      if (st.state === "error") { aviso = "✗ " + (st.error || "falló la descarga"); break; }
      if (st.state === "done") {
        const save = await sendBg({ kind: "LOCAL_SAVE", jobId: r.jobId, filename: st.filename });
        if (save?.ok) decir("Descargando " + (st.filename || "el archivo") + "…", "ok");
        else aviso = "✗ " + (save?.error || "no se pudo guardar");
        break;
      }
      if (st.progress !== ultimo) {
        ultimo = st.progress;
        decir((st.stage || "Descargando") + "… " + (st.progress || 0) + "%");
      }
      await new Promise((res) => setTimeout(res, 1200));
    }
    boton.disabled = false;
    boton.textContent = previo;
    if (aviso) decir(aviso, "err");
  }

  function cortaUrl(u, max = 54) {
    const s = String(u || "");
    return s.length > max ? s.slice(0, max) + "…" : s;
  }

  // Lista plegable con los demás medios de la página, para elegir a mano.
  function listaMedios(items, info) {
    const principal = info?.video?.url || "";
    const vistos = new Set();
    const todos = (items || []).filter((it) => {
      if (!it?.url || it.url === principal) return false;
      // Los segmentos DASH no son archivos: bajar uno da un pedazo de 900 bytes.
      if (/[?&]byte(?:start|end)=/i.test(it.url)) return false;
      // Las URLs blob del reproductor tampoco son archivos.
      if (/^blob:/i.test(it.url)) return false;
      const clave = it.url.split("?")[0];
      if (vistos.has(clave)) return false;
      if (!/video|audio/i.test(it.type || "") && !/\.(mp4|webm|mov|m4v|m3u8|mp3|m4a)(\?|#|$)/i.test(it.url)) return false;
      vistos.add(clave);
      return true;
    });
    if (!todos.length) return null;

    const d = el("details", "mas");
    d.appendChild(el("summary", "", "Todos los medios (" + todos.length + ")"));
    for (const it of todos.slice(0, 8)) {
      const fila = el("div", "fila");
      const etiqueta = it.label ? it.label + " · " : "";
      const u = el("span", "u", etiqueta + cortaUrl(it.url));
      u.title = it.url;
      fila.appendChild(u);
      const esHls = /\.m3u8(\?|#|$)/i.test(it.url);
      if (esHls) {
        fila.appendChild(boton("Video", (b) =>
          bajarHls(it.url, "hls_" + limpiar(document.title || "video", 50), b), true));
      } else {
        fila.appendChild(boton("⬇", (b) =>
          bajar(it.url, "video_" + limpiar(it.url.split("?")[0].split("/").pop(), 60), b)));
        if (/video/i.test(it.type || "") && it.url.startsWith("http")) {
          fila.appendChild(boton("MP3", (b) =>
            aMp3(it.url, "audio_" + limpiar(it.url.split("?")[0].split("/").pop(), 50), 128, b), true));
        }
      }
      d.appendChild(fila);
    }
    return d;
  }

  // ---------- La página actual ----------
  // Bloque del servidor local. Se muestra también cuando la vía normal falla:
  // es justamente el caso de los videos largos de YouTube.
  function agregarLocal(sec, info) {
    if (!localOk) return;
    // yt-dlp no puede abrir Facebook sin las cookies de Chrome (la base está
  // bloqueada mientras el navegador corre). En Facebook manda la vía normal.
  if (info.platform === "facebook") return;
  const loc = el("div", "local");
    loc.appendChild(el("div", "mini", "Servidor local listo: MP4 completo y MP3 de cualquier duración."));
    const fila = el("div", "btns");
    const youtube = info.platform === "youtube";
    if (youtube) {
      const sel = selectorCalidad();
      fila.appendChild(sel);
      fila.appendChild(boton("⬇ MP4 local", (b) => bajarLocal(location.href, "mp4", sel.value, b)));
    } else {
      fila.appendChild(boton("⬇ MP4 local", (b) => bajarLocal(location.href, "mp4", "best", b)));
    }
    fila.appendChild(boton("⬇ MP3 local", (b) => bajarLocal(location.href, "mp3", "192", b)));
    loc.appendChild(fila);
    sec.appendChild(loc);
  }

  function seccionPagina(sitio, info) {
    const sec = el("div", "sec");
    sec.appendChild(el("div", "titulo", info?.platformName || "Esta página"));
    const items = sitio?.items || [];

    if (!info) {
      sec.appendChild(el("div", "sub", "Sin respuesta del fondo. Recargá la página."));
      return sec;
    }
    if (info.title) sec.appendChild(el("div", "sub", info.title));

    const meta = [];
    if (info.duration) meta.push(duracionTexto(info.duration));
    if (info.video?.quality) meta.push(info.video.quality);
    if (meta.length) sec.appendChild(el("div", "sub", meta.join(" · ")));

    if (!info.ok) {
      sec.appendChild(el("div", "sub", info.error || info.note || "No encontré el video. Reproducí el video y reintentá."));
      const listaVacia = listaMedios(items, info);
      if (listaVacia) sec.appendChild(listaVacia);
      agregarLocal(sec, info);
      return sec;
    }

    const prefijo = info.platform && info.platform !== "otro" ? info.platform : "video";
    const base = prefijo + "_" + limpiar(info.title || document.title || "video", 70);
    const btns = el("div", "btns");
    if (info.video) {
      const esHls = info.video.kind === "hls";
      btns.appendChild(boton(esHls ? "⬇ Video (HLS)" : "⬇ MP4", (b) => bajarVideo(info.video, base, b)));
    }
    if (info.altVideo) {
      const etiqueta = info.altVideo.quality || "HD";
      btns.appendChild(boton("⬇ MP4 " + etiqueta + " (sin audio)", (b) =>
        bajarVideo(info.altVideo, base + "_" + limpiar(etiqueta, 12), b)));
    }
    if (info.mp3) {
      const sel = selectorKbps();
      btns.appendChild(sel);
      btns.appendChild(boton("⬇ MP3", (b) => aMp3(info.mp3.url, base, Number(sel.value), b)));
      btns.appendChild(el("span", "pill", info.mp3.fromVideo ? "audio del video" : "audio suelto"));
    }
    if (!info.video && !info.mp3) btns.appendChild(el("span", "pill", "sin archivo directo"));
    sec.appendChild(btns);

    // Servidor local: lo único que baja enteros los videos largos de YouTube.
    agregarLocal(sec, info);

    if (info.note) sec.appendChild(el("div", "sub", info.note));
    const lista = listaMedios(info.sources?.length ? info.sources.concat(items) : items, info);
    if (lista) sec.appendChild(lista);
    return sec;
  }

  let generacion = 0;
  let localOk = false;
  let localSalud = null;

  async function refrescar() {
    const gen = ++generacion;
    decir("Buscando medios…");
    const sitio = sitioInfo();
    const items = sitio?.items || [];

    const [info, salud] = await Promise.all([
      sendBg({
        kind: "PAGE_MEDIA",
        url: location.href,
        title: sitio?.title || document.title,
        items,
        facebook: sitio?.facebook?.items || [],
        video: sitio?.video || null,
      }),
      sendBg({ kind: "LOCAL_HEALTH" }),
    ]);
    localSalud = salud;
    localOk = !!salud?.ok;

    const n = Math.max(items.length, info?.count || 0);
    badge.textContent = String(n);
    badge.hidden = n === 0;

    // Si mientras tanto hubo otra refrescación, esta se descarta.
    if (gen !== generacion) return;
    cuerpo.innerHTML = "";
    cuerpo.appendChild(seccionPagina(sitio, info));
    if (!cuerpo.children.length) cuerpo.appendChild(el("div", "sec", "Nada que descargar aquí"));
    decir("Listo");
  }

  // YouTube es SPA: al cambiar de video hay que releer.
  if (sitioYouTube()) {
    document.addEventListener("yt-navigate-finish", () => {
      if (panel.classList.contains("on")) refrescar();
    });
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && panel.classList.contains("on")) refrescar();
  });

  // ---------- arranque ----------
  (async () => {
    const est = await leerEstado();
    if (est.pos) {
      colocar(est.pos.x, est.pos.y);
    } else {
      colocar(innerWidth - TAM - MARGEN, innerHeight - TAM - MARGEN);
    }
    ocultarBoton(!est.visible);
    if (!est.visible) return; // quedó oculto: no se abre solo
    try {
      chrome.storage.local.get("dmWidgetOpen", (o) => {
        if (o?.dmWidgetOpen) abrirPanel();
      });
    } catch { /* sin storage: arranca cerrado */ }
  })();

  // El fondo o el popup pueden mostrarlo u ocultarlo.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.kind === "DM_DOWNLOAD_DONE") {
      if (msg.ok) decir("✓ " + (msg.filename || "Archivo") + " guardado en Descargas", "ok");
      else decir("✗ La descarga falló: " + (msg.error || "interrumpida"), "err");
      return false;
    }
    if (msg?.kind === "DM_WIDGET") {
      if (msg.accion === "mostrar") ocultarBoton(false);
      else if (msg.accion === "ocultar") ocultarBoton(true);
      else if (msg.accion === "esquina") {
        const pos = colocar(innerWidth - TAM - MARGEN, innerHeight - TAM - MARGEN);
        guardarPos(pos);
      }
    }
    return false;
  });

  // El popup y el menú del navegador cambian la preferencia: el botón
  // reacciona solo en todas las pestañas.
  try {
    chrome.storage.onChanged.addListener((cambios, area) => {
      if (area !== "local") return;
      if ("dmWidgetVisible" in cambios) ocultarBoton(cambios.dmWidgetVisible.newValue === false);
      if ("dmWidgetPos" in cambios && cambios.dmWidgetPos.newValue) {
        const p = cambios.dmWidgetPos.newValue;
        colocar(p.x, p.y);
        if (panel.classList.contains("on")) ubicarPanel();
      }
    });
  } catch { /* sin storage.onChanged */ }
})();
