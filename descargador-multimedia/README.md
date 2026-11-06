# Descargador Multimedia Universal

Extensión de Chrome (Manifest V3) para detectar y descargar videos, fotos y audios de cualquier sitio web.
Convierte a MP3 y baja MP4 de YouTube y Facebook, con un botón dentro de la misma página.

## Qué hace

- Escanea el DOM: `<video>`, `<img>`, `<audio>`, `srcset`, fondos CSS, meta `og:image/og:video`, enlaces directos.
- Escucha la red (`webRequest`): captura MP4/WebM/M3U8/JPG/etc. que no están en el DOM (Instagram, TikTok, X, Pinterest).
- Popup con vista previa, filtros (Videos/Fotos/Audio), buscador y descarga en 1 clic.
- Clic derecho → "Descargar con Descargador Multimedia" en imagen/video/audio/enlace.
- Resuelve `blob:` y `data:` descargando desde la pestaña.
- Badge con la cantidad de medios detectados.

## Lo nuevo (1.4.0)

- **Servidor local para YouTube**: un proceso en Go (`local/dm-local.exe`) usa `yt-dlp` y
  `ffmpeg` para bajar el video completo y unirlo con el audio. La extensión lo detecta en
  `http://127.0.0.1:8790` y muestra los botones **⬇ MP4 local** y **⬇ MP3 local**.
- Sirve para videos de cualquier duración. Probado con uno de 65 min: 186.425.828 bytes,
  640x360, H.264 + AAC, 3953 s. El MP3 salió a 192 kbps.
- Si el servidor no está corriendo, el panel funciona igual que antes y no muestra esa sección.
- El servidor escucha sólo en loopback y no acepta pedidos de páginas web comunes.

## Lo nuevo (1.3.1)

- **Facebook, video correcto**: la página trae varios videos a la vez (el que se reproduce y el
  reel siguiente). Ahora se elige por la **duración del `<video>` en pantalla** y por el `video_id`
  del `efg`; antes ganaba el de más bitrate y bajaba otro video.
- **Facebook, MP4 con audio**: se usa `progressive_urls` (H.264 + AAC, hasta 720p). El DASH queda
  como alternativa: `1080p` sin audio y el audio AAC aparte para el MP3.
- **HLS de verdad**: se bajan los segmentos, se descifra AES-128 con WebCrypto y se unen en un
  `.ts` o `.mp4` (fMP4).
- **Aviso real de descarga**: el panel dice "Descargando…" y recién avisa "✓ … guardado en
  Descargas" cuando Chrome termina (`downloads.onChanged`), no al recibir el id.
- Se descartan las URLs `blob:` y los segmentos con `bytestart/byteend` de la lista manual.

## Lo nuevo (1.2.0)

### Botón dentro de la página

En cualquier página aparece un botón redondo (abajo a la derecha) con la cantidad de medios
detectados. Al abrirlo:

- **YouTube**: el título del video, la calidad disponible y dos botones: `⬇ MP4` y `⬇ MP3`.
- **Facebook**: el video de la página con `⬇ MP4` y `⬇ MP3` (toma el audio del manifiesto DASH).
- **Cualquier otra página**: la lista de videos y audios de la pantalla, con `⬇` (original) y `MP3`.

El botón no rompe el sitio: vive en un *shadow DOM* y se cierra solo.

**Se puede mover y ocultar:**

- **Arrastralo** con el mouse (o el dedo) y queda donde lo dejes. La posición se guarda y
  se mantiene al recargar o cambiar de pestaña.
- **Clic derecho** en el botón: "Llevar a la esquina" u "Ocultar el botón".
- En el panel, el botón `—` lo oculta y el `✕` solo cierra el panel.
- Para volver a mostrarlo: la casilla **"Botón flotante en la página"** del popup, o el
  menú del navegador → "Mostrar/ocultar el botón del descargador".

### MP4 y MP3 de YouTube

- El player de YouTube (InnerTube) se consulta desde el fondo de la extensión: da la lista de formatos.
- Cada formato se **prueba** antes de ofrecerlo (rango abierto `bytes=0-`): YouTube recorta a ~1 MB
  las URL que no tienen token y esas no sirven para bajar el video entero.
- **MP4**: se baja el formato progresivo (video con audio, 360p normalmente). Si no hubiera, se
  ofrece el mejor video sin audio y avisa.
- **MP3**: se baja el audio suelto; si tampoco es descargable, se saca el audio del MP4 con audio.
  Se codifica con `lamejs` (MP3 real, 128/192/320 kbps).

### Facebook

- El HTML de Facebook trae dos fuentes: `progressive_urls` (MP4 H.264 **con audio**) y
  `dash_manifests[].manifest_xml` (MPD embebido, sin pedir otra URL).
- El MPD se desarma en el content script: cada `Representation` ya es un `.mp4` completo
  (video AV1 o audio AAC). El 1080p se ofrece como botón aparte porque no trae audio.
- Los segmentos que el reproductor pide por red llevan `bytestart`/`byteend`; sin esos dos
  parámetros el CDN entrega el archivo entero.
- En un feed hay varios videos cargados: se descartan los del `video_id` que no es el de la
  página y los que no coinciden con la duración del `<video>` visible.

### Conversión a MP3 (cualquier video)

El MP3 no se arma con una API de YouTube: se arma en el navegador.

1. Se baja el archivo (el fondo no puede; lo hace el documento fuera de pantalla).
2. Se decodifica con Web Audio (`decodeAudioData`) a PCM 44100 Hz.
3. Se codifica a MP3 con `lamejs`, en un *worker* para no congelar nada.
4. Se guarda con el nombre elegido (`youtube_<titulo>.mp3`).

## Instalación

1. Abrí `chrome://extensions`.
2. Activá "Modo de desarrollador".
3. "Cargar descomprimida" → elegí la carpeta `descargador-multimedia`.
4. Abrí cualquier página con fotos/videos, reproducí el video y hacé clic en el ícono.
5. Si instalaste con la pestaña ya abierta y sale vacío, apretá "Re-escanear" (el panel inyecta el detector solo) o recargá la página.
6. El buscador filtra por URL de archivo. No pegues ahí el link del post: eso filtra todo a 0.

### Servidor local (opcional, para YouTube completo)

```powershell
cd local
.\instalar.ps1
```

Eso compila `bin/dm-local.exe`, lo arranca y deja un acceso directo en Inicio.
La extensión lo detecta sola. Para sacarlo: `.\desinstalar.ps1`.

Necesita `yt-dlp` y `ffmpeg` en el PATH (o pasar `--ytdlp` y `--ffmpeg`).

Los botones locales aparecen en YouTube y en el resto de los sitios que `yt-dlp`
entiende. En Facebook no se muestran: `yt-dlp` no puede abrir la página sin las
cookies de Chrome, y Chrome bloquea su base mientras está abierto. Ahí funciona la
vía normal del panel.

## Videos de X

En un post de X el panel muestra una sección dedicada:
**"⬇ Descargar video del post"**. Usa 2 vías en orden:

1. Video del post (dato autoritativo: nunca un comentario).
2. Si el post no trae video, mejor MP4 capturado (avisa que puede ser de comentarios).
3. Las fotos del post también se agregan a la lista.
4. Lista "Elegí cuál descargar": el video del post (★) y los MP4 capturados, cada uno con su botón ⬇.

El estado dice qué hizo: "Descargando…", "✓ Guardado en Descargas" o el motivo del fallo.

## Si no descarga

1. Apretá **Probar** (abajo del panel). Descarga un PNG de 1px.
   - Si marca ✓ OK: el pipeline funciona. El problema es esa URL/fuente (elegí otra tarjeta, mejor un MP4 directo que un STREAM o un blob).
   - Si marca ✗ con motivo: ese es el error real de Chrome (pasá el mouse por el botón para el texto completo).
2. En X: el video del reproductor es un blob indescargable. Buscá la tarjeta MP4 de `video.twimg.com` (fuente "red" o "embebido"), la más pesada va primero.
3. Tras actualizar archivos: `chrome://extensions` → ⟳ en la extensión → recargá la página.

## Límites honestos

- **YouTube y calidad**: sin token de PO, YouTube deja bajar el formato progresivo (360p con audio).
  Los formatos de solo video (1080p y superiores) a veces se pueden bajar, pero sin audio:
  en ese caso el MP4 va aparte del MP3. Para el video completo con audio, usá el servidor local.
- **Servidor local**: usa `yt-dlp`, así que hereda sus límites. No baja contenido con DRM ni
  videos privados sin sesión. Ocupa disco mientras descarga y borra los temporales a las 3 horas.
- **MP3**: tarda. El codificador puro JS va a ~12x el tiempo real (10 min de audio ≈ 50 s).
- **HLS (.m3u8)**: se unen los segmentos en el navegador (`.ts`, o `.mp4` si es fMP4). El resultado
  es un archivo que la mayoría de los reproductores abre; para remuxearlo a MP4 usa
  `ffmpeg -i salida.ts -c copy salida.mp4`.
- **DRM (Netflix, Spotify, Disney+, YouTube con cifrado)**: no se puede descargar. Es protección anticopia.
- **Facebook**: si el video es privado o la sesión no está iniciada, la página no trae la URL y no hay nada que bajar.

## Estructura

| Archivo | Función |
|---|---|
| `manifest.json` | Permisos, popup, content, background |
| `content.js` | Escaneo DOM + descarga de blob: + datos del sitio |
| `widget.js` | Botón y panel dentro de la página (shadow DOM) |
| `background.js` | Captura de red, badge, descargas, YouTube/Facebook, trabajos MP3 |
| `yt.js` | Player de YouTube (InnerTube) y elección de formatos |
| `local/` | Servidor en Go: `yt-dlp` + `ffmpeg` para videos completos |
| `fb.js` | Facebook: `progressive_urls`, MPD embebido, filtro por `efg`/duración |
| `platforms.js` | Detección de sitio, parsers (X, Vimeo, Reddit, TikTok, Instagram, Twitch) y HLS |
| `resolvers.js` | Resolutores por sitio y respaldo genérico (DOM + red) |
| `offscreen.html/js` | Documento oculto: baja, decodifica y arma el MP3, y une los HLS |
| `worker-mp3.js` | Codificador MP3 (lamejs) en un worker |
| `vendor/lame.min.js` | lamejs 1.2.7 (LGPL) |
| `popup.html/css/js` | Lista, filtros, botones, sección de YouTube/Facebook |
