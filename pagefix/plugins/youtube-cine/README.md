# Modo cine en YouTube

Oscurece todo lo que rodea al video: cabecera, título, comentarios y
recomendaciones. Queda solo el reproductor sobre fondo negro.

## Uso

- Botón flotante abajo a la derecha de la página, en cualquier `/watch`.
- Atajo `Shift+D`.
- Un clic sobre la zona negra también sale del modo.

El modo recuerda el estado: si lo dejaste prendido, vuelve a entrar al recargar
o al abrir otro video. Se guarda en `localStorage["pagefix:youtube-cine"]`.

Al entrar, si el reproductor no está en modo teatro, lo activa. Al salir, vuelve
al modo que tenía antes.

## Cómo funciona

Cuatro paneles negros `position: fixed` cubren el viewport alrededor del
rectángulo de `#movie_player`. Un `requestAnimationFrame` recalcula el
rectángulo mientras el modo está activo, así que sigue al video en modo teatro,
en pantalla completa y al cambiar el tamaño de la ventana.

El botón y los paneles viven en `<html>`, no dentro del reproductor: YouTube
reemplaza ese subárbol y se perderían. El botón tiene `z-index` mayor que los
paneles y los paneles capturan el clic para salir.

No usa `innerHTML`: YouTube exige Trusted Types y esa asignación falla. El icono
se arma con `createElementNS`.

## Archivos

| Archivo | Rol |
|---|---|
| `style.css` | Paneles, botón, tema y transición. |
| `script.js` | Estado, geometría, atajo, persistencia y modo teatro. |
