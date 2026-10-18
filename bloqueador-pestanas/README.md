# Bloqueador de Pestañas

Extensión Chrome (Manifest V3) que impide que los sitios que elijas te abran otras pestañas.

- Si el sitio abre una pestaña nueva: **se cierra automáticamente**.
- **No te saca de tu página**: devuelve el foco a la pestaña original.
- Bloqueo preventivo en página: anula `window.open` y clicks con `target=_blank`.

Sitio inicial: `pelispedia.mov`.

## Pasar solo al capítulo siguiente

Cuando termina el video de un sitio de la lista, la extensión pasa al capítulo siguiente sola.

- Detecta el final del video aunque el reproductor lo cambie o lo cree tarde.
- Ignora los `ended` que no son un capítulo (anuncios, errores: duración o avance mínimos).
- Espera a que aparezca el botón de siguiente (algunos sitios solo lo muestran al terminar los créditos).
- **Nunca entra en bucle**: no navega dos veces al mismo URL ni más de una vez cada 30 s.
- Solo se mueve dentro del mismo sitio, y nunca al mismo capítulo.

En el popup:

- **Pasar solo al capítulo siguiente**: activa o desactiva.
- **Selector CSS del botón 'siguiente'**: opcional. Si el sitio no se detecta solo, escribí el selector del botón y pulsá **Enter**: la extensión lo resalta en la página y te dice cuántas coincidencias encontró y si serviría.

Sin selector, se detectan por orden: `rel=next`, etiquetas accesibles (`aria-label`/`title` con "siguiente"), texto del botón ("Siguiente", "Capítulo siguiente") y pistas de `class`/`id` con "next"/"siguiente".

## Instalar

1. Ir a `chrome://extensions`
2. Activar **Modo desarrollador** (arriba derecha).
3. **Cargar descomprimida** → seleccionar carpeta `bloqueador-pestanas`.
4. Listo. Fijar el icono si se quiere.

## Uso

- Click en el icono → ver/agregar/quitar dominios (ej: `pelispedia.mov`).
- El contador muestra cuántos popups se bloquearon.
