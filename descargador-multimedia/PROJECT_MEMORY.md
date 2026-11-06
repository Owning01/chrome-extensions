# PROJECT_MEMORY — Descargador Multimedia Universal

Bitácora: qué pasó y por qué. Append-only (nunca se reescribe ni borra una entrada).

## 2026-10-20 — MP3 y MP4 de YouTube y Facebook, con botón en la página

- Qué se hizo: botón flotante dentro de la página (`widget.js`, shadow DOM) que baja el
  video/audio de la pantalla; sección de YouTube con `⬇ MP4` y `⬇ MP3` (128/192/320 kbps);
  sección de Facebook; conversión real a MP3 con lamejs en un worker, dentro de un
  documento fuera de pantalla (`offscreen.html` + `worker-mp3.js` + `vendor/lame.min.js`).
- Por qué: el pedido era "como y2mate" para YouTube y "alguna forma" para Facebook. YouTube
  no tiene API pública de descarga, así que se usa InnerTube (player) desde el fondo.
- Evidencia: end-to-end en Chrome 155 real (extensión cargada por CDP + Playwright):
  el widget en youtube.com muestra "Me at the zoo · 19 s · 240p (con audio)"; el MP4 se
  descarga; el MP3 sale como `youtube_Me at the zoo.mp3` (303.856 bytes, cabecera `fffb9004`);
  el popup muestra la caja de YouTube. Facebook probado con una página simulada: extrae
  `playable_url`, `browser_native_hd_url` y `dash_manifest`, y del MPD saca audio y video.
- Trampas: (1) el documento fuera de pantalla solo tiene `chrome.runtime`; (2) en el service
  worker no hay `URL.createObjectURL`; (3) el trabajo se entrega "tirando" (`OFFSCREEN_PIDO_TRABAJO`),
  porque empujarlo se perdía o se duplicaba; (4) YouTube recorta a ~1 MB las URL sin token.
- Pendiente: el MP4 de YouTube sale del formato progresivo (360p con audio). Para 1080p con
  audio hace falta token de PO + decipher de la firma: es un proyecto aparte.

## 2026-10-20 — El botón de la página se puede mover y ocultar

- Qué se hizo: el botón flotante ahora se arrastra con el mouse (o el dedo) y queda donde se
  suelta; la posición se guarda y sobrevive al recargar. Clic derecho abre un menú con
  "Llevar a la esquina" y "Ocultar el botón". El panel tiene `—` (ocultar) y `✕` (cerrar).
  Para volver a mostrarlo: la casilla "Botón flotante en la página" del popup o el ítem del
  menú del navegador "Mostrar/ocultar el botón del descargador".
- Por qué: el usuario pidió moverlo y cerrarlo sin perder la función.
- Evidencia: prueba en Chrome real (10 casos, todos verdes): arranca en la esquina, se mueve
  de (1210,730) a (374,274), el panel se abre al lado del botón, la posición se recuerda al
  recargar, el menú del clic derecho abre, oculta, sigue oculta al recargar y el popup la
  vuelve a mostrar. YouTube y Facebook siguen funcionando igual.
- Trampas: (1) con `setPointerCapture` el arrastre se cortaba en el primer movimiento: los
  eventos `pointermove`/`pointerup` se escuchan en `window`; (2) el panel se abre en el
  `pointerup`, no en el `click`, así que la activación por teclado (Enter/Espacio) necesita
  un manejador de `click` aparte, con una bandera para no abrir dos veces; (3) para que el popup
  cambie la visibilidad en todas las pestañas, el widget reacciona a `storage.onChanged`.
- Pendiente: ninguno.

## 2026-11-06 — Universal 1.3.x: más sitios, HLS real y Facebook con el video correcto

- Qué se hizo: `platforms.js` (detección + parsers de X, Vimeo, Reddit, Dailymotion, TikTok,
  Instagram, Twitch + HLS), `resolvers.js` (resolutores y respaldo DOM/red), descarga real de
  HLS (segmentos + AES-128 con WebCrypto + unión en `.ts`/`.mp4`), MP3 desde audio DASH y aviso
  de descarga terminada (`downloads.onChanged` → `DM_DOWNLOAD_DONE`).
- Por qué: el pedido era bajar de YouTube y Facebook sin depender de una lista fija de URLs y
  sin que el MP4 de Facebook fuera basura o el video de al lado.
- Evidencia: en el Chrome real (perfil Default, extensión 1.3.1) el reel
  `facebook.com/reel/1792888955342098` mostró "38 min · MP4 con audio (720p)"; el MP4 bajado
  mide 199.729.531 bytes, 1280x720 H.264 + AAC, 2314,93 s. YouTube `jNQXAC9IVRw` bajó 320x240
  H.264 + AAC, 18,95 s. 10 pruebas unitarias de `fb.js` y 19 de `platforms.js` en verde.
- Trampas: (1) el campo `"src"` del JSON de Facebook metía 652 `.js`/`.css`; (2) el MP4
  "progressive" se elige por duración del `<video>`, no por bitrate (el reel siguiente suele
  tener más); (3) los segmentos DASH traen `bytestart`/`byteend`: sin esos parámetros el CDN
  devuelve el archivo entero; (4) el MPD viene embebido en `manifest_xml`, no hace falta pedirlo;
  (5) `chrome.runtime.reload()` desde la consola del service worker recarga la extensión sin
  tocar la UI de `chrome://extensions`.
- Pendiente: el MP4 de YouTube sigue saliendo del formato progresivo (240p/360p con audio);
  1080p con audio requiere PO token + decipher. Si el perfil tiene "Preguntar dónde guardar",
  Chrome abre "Guardar como" aunque `saveAs: false` y sugiere el nombre de la URL.

## 2026-11-06 — 1.4.0: servidor local en Go para los videos largos

- Qué se hizo: `local/main.go` (Go, puerto 8790) con `/health`, `POST /jobs`, `GET /jobs/{id}`,
  `GET /jobs/{id}/file` y `DELETE`; usa `yt-dlp` + `ffmpeg`, selector H.264 + AAC, MP3 192 kbps,
  progreso, título, cabeceo PNA y limpieza a las 3 h. La extensión detecta el servidor por
  `LOCAL_HEALTH` y suma `⬇ MP4 local` / `⬇ MP3 local` al panel, incluso cuando la vía normal falla.
  Instalador con acceso directo en Inicio (`local/instalar.ps1`).
- Por qué: YouTube sin token PO solo entrega un MP4 progresivo truncado (1,8 MB de un video de
  65 min); los formatos adaptativos devuelven 403. `yt-dlp` ya resuelve el cliente VISIONOS.
- Evidencia (Chrome real, perfil Default, extensión 1.4.0): video `jAZw-vfKMIc` (65 min) desde
  el botón del panel → MP4 186.425.828 bytes, H.264 640x360 + AAC, 3953,1 s; MP3 local →
  94.874.732 bytes, 192 kbps, 48 kHz estéreo, 3953,0 s. MP3 corto `jNQXAC9IVRw` → 457.388 bytes.
- Trampas: (1) `yt-dlp`/`ffmpeg` sin `HideWindow` + `CREATE_NO_WINDOW` abren una consola negra
  por trabajo; (2) sin `PYTHONIOENCODING=utf-8` los títulos con acentos llegan en cp1252;
  (3) sin `Access-Control-Allow-Private-Network: true` Chrome bloquea la llamada desde https;
  (4) el clic real del mouse en el panel depende del DPI: para probar botones usé UIA
  (`InvokePattern`) con el nombre `MP3 local`; (5) el perfil pregunta dónde guardar, así que el
  archivo del servidor también pasa por "Guardar como".
- Pendiente: nada. El bloque local queda oculto en Facebook a propósito: `yt-dlp` devuelve
  "Cannot parse data" y con `--cookies-from-browser chrome` no puede copiar la base de cookies
  mientras Chrome está abierto. En Facebook sigue mandando la vía del navegador.
