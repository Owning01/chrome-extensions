# PROJECT_MAP — Descargador Multimedia Universal

Extensión Chrome MV3. Carpeta: `descargador-multimedia/`. Versión del manifiesto: **1.4.0**.

## Qué es

Detecta y descarga videos, fotos y audios de cualquier web. Desde 1.2.0 también
convierte a MP3 y baja MP4 de YouTube y Facebook, con botón dentro de la página.
Desde 1.4.0 un servidor local en Go (`local/dm-local.exe`, puerto 8790) baja enteros
los videos largos de YouTube con `yt-dlp` + `ffmpeg`.

## Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | Permisos: downloads, tabs, scripting, webRequest, contextMenus, storage, offscreen. Host: `<all_urls>`. Content scripts: `fb.js`, `content.js`, `widget.js` (all_frames). |
| `background.js` | Service worker. Red→medios, badge, descargas, menú contextual, YouTube, Facebook, trabajos MP3. Importa `yt.js` y `fb.js` con `importScripts`. |
| `content.js` | Escaneo DOM (video/img/audio/srcset/css/meta/enlaces/embebidos/performance) y red de la página. Expone `window.__dmScan` y `window.__dmSiteInfo` para el widget. |
| `widget.js` | Botón flotante + panel en la página (shadow DOM). YouTube / Facebook / genérico. |
| `yt.js` | Player de YouTube (InnerTube, clientes ANDROID→IOS→WEB) + prueba de descarga de formatos. |
| `fb.js` | Facebook: `progressive_urls` (MP4 con audio), MPD embebido (`manifest_xml`), `efg` y filtro por duración del `<video>`. |
| `platforms.js` | Detección de plataforma, parsers por sitio (X, Vimeo, Reddit, TikTok, Instagram, Twitch) y HLS (master/media). |
| `resolvers.js` | Resolutores por sitio y respaldo genérico (DOM + red). |
| `offscreen.html` + `offscreen.js` | Documento fuera de pantalla: baja el medio, decodifica (Web Audio), arma el MP3 y une los HLS. |
| `worker-mp3.js` | Codificador MP3 con lamejs en un worker. |
| `vendor/lame.min.js` | lamejs 1.2.7 (breezystack), LGPL. |
| `popup.html/css/js` | Listado, filtros, sección de YouTube/Facebook, botón Probar. |
| `x-helpers.js` | Datos del post de X (API fxtwitter). |
| `local/main.go` | Servidor local Go: `yt-dlp` + `ffmpeg`, trabajos en memoria, progreso y entrega del archivo. |
| `local/build.ps1` | Compila `bin/dm-local.exe` (`-H windowsgui`, sin consola). |
| `local/instalar.ps1` | Compila si falta, crea acceso directo en Inicio y arranca el servidor. |
| `local/desinstalar.ps1` | Borra el acceso directo y el proceso. |
| `local/README.md` | Requisitos (yt-dlp, ffmpeg), puerto, log y límites. |

## Flujos

- **YouTube MP4**: `widget/popup` → `YT_INFO` (fondo: InnerTube + `ytProbe`) → `DOWNLOAD_URL`.
- **YouTube MP3**: `YT_INFO` → `CONVERT_MP3` → offscreen (pide trabajo por mensaje) → worker lamejs → `<a download>`.
- **Facebook**: `content` lee `progressive_urls` + `manifest_xml` → `PAGE_MEDIA` (fondo: `DMFb.elegir` filtra por `video_id` y duración) → `DOWNLOAD_URL` / `CONVERT_MP3`. MP4 = progressive con audio; si no hay, DASH 1080p sin audio + MP3 aparte.
- **Otras plataformas**: `platforms.js` + `resolvers.js` en el fondo; HLS se une en el offscreen.
- **Servidor local (1.4.0)**: `widget` → `LOCAL_HEALTH` (GET `/health`) y, si responde, botones
  `⬇ MP4 local` / `⬇ MP3 local` → `LOCAL_START` (POST `/jobs`) → `LOCAL_POLL` cada 1,2 s →
  `LOCAL_SAVE` (`chrome.downloads.download` a `http://127.0.0.1:8790/jobs/{id}/file`).
  En YouTube se elige la altura (360p/480p/720p/1080p/best); el servidor arma H.264 + AAC.
- **Genérico**: `GET_SITE_MEDIA` (content) → lista con `⬇` y `MP3`.
- **Descarga terminada**: el fondo guarda `downloadId → {tabId, filename}` y avisa a la pestaña con `DM_DOWNLOAD_DONE` desde `downloads.onChanged`.
- **Botón flotante**: se arrastra con el mouse; la posición va en `storage.local` (`dmWidgetPos`).
  Visible/oculto en `dmWidgetVisible`. El popup y el menú del navegador cambian esa preferencia y
  el botón reacciona por `storage.onChanged` (así responde en todas las pestañas).

## Botón flotante: cómo se mueve

- `pointerdown` en el botón guarda el offset; `pointermove`/`pointerup` se escuchan en `window`
  (con `setPointerCapture` el arrastre se cortaba al primer paso).
- Un movimiento de menos de 5 px se toma como clic: abre o cierra el panel.
- El panel se ubica al lado del botón (`ubicarPanel`) y se recalcula al mover o redimensionar.
- Clic derecho: menú con "Llevar a la esquina" y "Ocultar el botón".

## Mensajes (fondo ↔ página)

`GET_MEDIA`, `GET_SITE_MEDIA`, `GET_TAB_MEDIA`, `PAGE_MEDIA`, `DOWNLOAD_URL`, `DOWNLOAD_BLOB`,
`YT_INFO`, `FB_RESOLVE`, `CONVERT_MP3`, `JOB_STATUS`, `HLS_DOWNLOAD`, `OFFSCREEN_LISTO`,
`OFFSCREEN_PIDO_TRABAJO`, `CONVERT_PROGRESS`, `CONVERT_DONE`, `DM_DOWNLOAD_DONE`,
`LOCAL_HEALTH`, `LOCAL_START`, `LOCAL_POLL`, `LOCAL_SAVE`.

## Trampas (comprobadas)

- El documento fuera de pantalla **solo ve `chrome.runtime`**: nada de `chrome.storage`
  ni `chrome.downloads`. El trabajo se le entrega con `OFFSCREEN_PIDO_TRABAJO` (tirar, no
  empujar: si no, el mensaje se pierde y el trabajo se duplica).
- En el service worker no existe `URL.createObjectURL`: el blob del MP3 se crea en el
  offscreen y se guarda con `<a download>`.
- YouTube recorta a ~1 MB las URL sin token de PO: hay que probar cada formato con
  `Range: bytes=0-` antes de ofrecerlo.
- El cliente ANDROID de InnerTube devuelve URL planas (sin decipher). IOS y WEB pueden
  devolver `signatureCipher`: esos formatos se descartan.
- El `filename` de `chrome.downloads.download` sí se respeta en Chrome normal; con el
  CDP de Playwright se ignora (artefacto del test, no del código).
- Si el perfil tiene "Preguntar dónde guardar cada archivo", Chrome abre "Guardar como"
  aunque se pase `saveAs: false`; el nombre sugerido sale de la URL, no del `filename`.
  No hay API para saltear esa preferencia.
- Facebook: el `efg` de los segmentos DASH trae `video_id`, pero el de los `progressive_urls`
  no; para esos la única referencia es `duration_s` contra la duración del `<video>` visible.
  Sin ese filtro gana el reel siguiente (suele tener más bitrate).
- Facebook: los `<video>` usan MSE (`src`/`currentSrc` vacíos); el video bueno sale del HTML,
  no del DOM. El feed precarga 2-3 videos a la vez.
- `all_frames: true` en los content scripts: el widget corta con `window.top !== window`.
- Servidor local: escucha solo en `127.0.0.1:8790` y responde con `Access-Control-Allow-Private-Network: true`;
  sin ese encabezado Chrome bloquea la petición desde una página https (PNA).
- `yt-dlp` y `ffmpeg` se lanzan con `HideWindow` + `CREATE_NO_WINDOW`: si no, cada trabajo abre
  una consola negra sobre el navegador.
- El servidor no descarga dentro de la carpeta del repo: usa `%LOCALAPPDATA%\DescargadorMultimedia`
  y borra los trabajos a las 3 h.
- `yt-dlp` es Python y sin `PYTHONIOENCODING=utf-8`/`PYTHONUTF8=1` los títulos con acentos
  llegan en cp1252 y se ven con `�`.
- El MP4 de YouTube sin token PO sigue saliendo truncado por la vía del navegador; el servidor
  local lo evita porque `yt-dlp` usa el cliente VISIONOS con `visitorData`.
- Aunque `chrome.downloads.download` pase `saveAs: false`, si el perfil tiene "Preguntar dónde
  guardar", Chrome abre "Guardar como" también para los archivos del servidor local.
- `yt-dlp` no puede con Facebook: devuelve "Cannot parse data" sin sesión, y
  `--cookies-from-browser chrome` falla con "Could not copy Chrome cookie database" mientras
  Chrome corre. Por eso el panel no muestra el bloque local en Facebook.

## Comandos de prueba (fuera del repo, en temp)

- `node test_dm.mjs`: IDs de YouTube, extracción de Facebook, parseo de MPD, player real.
- Chrome con la extensión: `Extensions.loadUnpacked` por CDP + Playwright para el botón
  de la página, el popup y la conversión MP3.
- Servidor local: `powershell -File local\build.ps1` y `local\instalar.ps1`.
  Prueba rápida: `curl http://127.0.0.1:8790/health`.
  MP3 directo: `curl -X POST http://127.0.0.1:8790/jobs -H "Content-Type: application/json" -d '{"url":"...","format":"mp3","quality":"192"}'`.
  Log: `%LOCALAPPDATA%\DescargadorMultimedia\dm-local.log`.
