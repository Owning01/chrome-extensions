# Descargador Multimedia Universal

Extensión de Chrome (Manifest V3) para detectar y descargar videos, fotos y audios de cualquier sitio web.

## Qué hace

- Escanea el DOM: `<video>`, `<img>`, `<audio>`, `srcset`, fondos CSS, meta `og:image/og:video`, enlaces directos.
- Escucha la red (`webRequest`): captura MP4/WebM/M3U8/JPG/etc. que no están en el DOM (Instagram, TikTok, X, Pinterest).
- Popup con vista previa, filtros (Videos/Fotos/Audio), buscador y descarga en 1 clic.
- Clic derecho → "Descargar con Descargador Multimedia" en imagen/video/audio/enlace.
- Resuelve `blob:` y `data:` descargando desde la pestaña.
- Badge con la cantidad de medios detectados.

## Instalación

1. Abrí `chrome://extensions`.
2. Activá "Modo de desarrollador".
3. "Cargar descomprimida" → elegí la carpeta `descargador-multimedia`.
4. Abrí cualquier página con fotos/videos, reproducí el video y hacé clic en el ícono.
5. Si instalaste con la pestaña ya abierta y sale vacío, apretá "Re-escanear" (el panel inyecta el detector solo) o recargá la página.
6. El buscador filtra por URL de archivo. No pegues ahí el link del post: eso filtra todo a 0.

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
2. En X: el video del reproductor es un blob indescargable. Buscá la tarjeta MP4 de `video.twimg.com` (fuente "red" o "embebido"), la más pesada va primera.
3. Tras actualizar archivos: `chrome://extensions` → ⟳ en la extensión → recargá la página.

## Límites honestos

- **HLS (.m3u8) y DASH (.mpd)**: descarga la lista de reproducción, no el MP4 final. Para unirlos necesitás `ffmpeg -i lista.m3u8 salida.mp4`.
- **DRM (Netflix, Spotify, Disney+, YouTube con cifrado)**: no se puede descargar. Es protección anticopia.
- **YouTube**: el `<video>` es un blob cifrado por DASH. La extensión captura la miniatura y algún recurso directo, no el video completo.

## Estructura

| Archivo | Función |
|---|---|
| `manifest.json` | Permisos, popup, content, background |
| `content.js` | Escaneo DOM + descarga de blob: |
| `background.js` | Captura de red, badge, descargas, menú contextual |
| `popup.html/css/js` | Lista, filtros, botones |
