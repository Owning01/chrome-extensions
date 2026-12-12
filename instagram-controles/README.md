# Controles para Instagram

Extensión Chrome MV3 que pone una barra de video estilo YouTube sobre los
videos de Instagram: duración, progreso con buffer, volumen, velocidad y
pantalla completa. No pide cuenta, no hace red y no guarda nada fuera de
`chrome.storage.local`.

## Qué trae

| Función | Estado | Detalle |
|---|---|---|
| Play y pausa | ✅ | Un botón, como en YouTube. |
| Barra de progreso | ✅ | Muestra lo visto y lo descargado. Se arrastra o se toca. |
| Duración | ✅ | Tiempo actual y total. En vivos muestra `EN VIVO` y desactiva el seek. |
| Volumen | ✅ | Botón de silencio y slider. Recuerda el nivel elegido. |
| Velocidad | ✅ | Menú de 0,5× a 2×. La velocidad elegida se aplica a los videos siguientes. |
| Pantalla completa | ✅ | Pide pantalla completa al contenedor del video para que la barra siga visible. |
| Auto-ocultado | ✅ | Aparece al pasar el mouse y se va a los 2,6 s si el video sigue corriendo. |
| Siempre visible | ✅ | Opcional desde el popup. |
| Teclado | ✅ | Con la barra enfocada: Espacio/K, ←/→, ↑/↓, M y F. |
| Saltos de 5 s | ✅ | Con ←/→ o desde la barra. |
| Reels, feed y visor | ✅ | Cualquier `<video>` de instagram.com. |
| Videos ocultos | ✅ | Ignora los que no tienen metadata o están ocultos por Instagram. |
| Móvil | ❌ | Es una extensión de Chrome de escritorio. |
| Descargar videos | ❌ | Esto solo controla la reproducción. |

## Instalación

1. Abrí `chrome://extensions`.
2. Activá **Modo de desarrollador**.
3. Elegí **Cargar descomprimida** y seleccioná esta carpeta.
4. Recargá las pestañas de Instagram que ya estaban abiertas.

Chrome 110 o superior. Permiso: `storage`. El content script corre solo en
`https://www.instagram.com/*`; no pide `host_permissions` ni acceso amplio.

## Uso

- Pasá el mouse sobre un video: la barra aparece abajo, con un degradado que
  separa los controles de la imagen.
- Mové el mouse o usá los botones y se mantiene. Quieto, se oculta a los 2,6 s.
- Si el video está pausado, la barra queda visible.
- Con la barra visible, `Tab` entra a los controles. El foco de teclado la
  mantiene abierta.

| Tecla | Acción |
|---|---|
| `Espacio` o `K` | Reproducir o pausar |
| `←` / `→` | 5 segundos atrás o adelante |
| `↑` / `↓` | Subir o bajar el volumen |
| `M` | Silenciar |
| `F` | Pantalla completa |

El popup tiene el interruptor general y la opción de mostrar los controles
siempre. Los cambios se aplican al instante en las pestañas abiertas.

## Cómo funciona

Instagram tiene una capa transparente sobre el video que se queda con los
clicks. Una barra dentro del reproductor no recibe ni un click: el primer
prototipo los dejaba pasar a Instagram. Por eso la extensión dibuja un overlay
fijo sobre `document.body`, por encima de esa capa, y apaga `pointer-events` en
todo menos en la barra. Así los clicks del video siguen funcionando (pausa,
doble click, me gusta) y los de la barra llegan.

El overlay contiene una barra por video. Cada una se coloca leyendo el
`getBoundingClientRect()` del video, no las clases de Instagram: esas clases
son generadas y cambian con cada deploy. La barra se apoya en el borde
inferior del video y solo aparece si ese borde está en pantalla. Si hay dos
videos superpuestos gana el más chico, que es el que se está viendo.

La barra vive en un **Shadow DOM abierto**. Instagram no puede pisarle los
estilos y la extensión no depende de los suyos. El video no se envuelve ni se
mueve: React sigue manejándolo como si la extensión no existiera.

Cuando hay pantalla completa, el overlay se muda dentro del elemento en
pantalla completa para seguir visible, y vuelve al body al salir.

## Límites y decisiones

- **La barra tapa el pie del video mientras está visible.** El caption y el
  botón de silencio de Instagram quedan detrás del degradado. Se van al
  ocultarse la barra.
- **No aparece si el borde inferior del video no se ve.** En un post muy alto,
  una barra pegada al borde de la ventana mentiría sobre la posición real.
- **Los carruseles pueden tener slides ocultos.** Se ignoran los videos sin
  metadata; si Instagram mantiene un slide oculto con la misma caja y visible
  para el navegador, el problema es de Instagram. Las clases y el DOM no se
  tocan para evitarlo.
- **El audio arranca silenciado.** Instagram silencia el autoplay; la barra
  refleja el estado real. Al tocar el altavoz se aplica el volumen guardado.
- **La velocidad guardada se aplica a los videos siguientes.** Si elegís 1,5×,
  el próximo reel también arranca a 1,5×. La velocidad 1× no se fuerza, para no
  pelear con otras extensiones de velocidad.
- **Pantalla completa depende del navegador.** Se pide sobre el ancestro más
  cercano que calce con la caja del video. Si Chrome la rechaza, el video sigue
  igual.
- **Instagram cambia seguido.** La extensión no usa clases ni selectores
  internos; si un día la geometría deja de alcanzar, se ajusta `boot.js`.
- **Una pestaña abierta antes de instalar no tiene la barra.** Hay que
  recargarla.

## Estructura

```text
manifest.json          MV3, permiso storage, content script solo en Instagram
lib/format.js          tiempos, fracciones, buffer y etiquetas (sin DOM)
lib/geometry.js        caja de la barra y elección del video bajo el puntero
lib/settings.js        defaults, normalización y chrome.storage.local
content/bar.js         barra en Shadow DOM, eventos y controles
content/boot.js        overlay, registro de videos, auto-ocultado y fullscreen
popup/                 interruptor general y controles siempre visibles
icons/                 generados por scripts/make-icons.mjs
scripts/check.mjs      manifest, íconos y referencias
test/                  28 casos de format, geometry, settings y manifest
```

## Pruebas

```bash
node scripts/check.mjs
node --test "test/*.test.mjs"
```

Sin dependencias. Los tests cubren el formato de tiempo, el recorte de la
fracción, el buffer, la caja de la barra en los bordes de la pantalla, la
elección del video bajo el puntero, la normalización de ajustes y que la
extensión no dependa de las clases de Instagram.

## Ajustes

Se guardan en `chrome.storage.local["controles-instagram:v1"]`:

```json
{ "version": 1, "enabled": true, "alwaysVisible": false, "volume": 0.6, "rate": 1 }
```

Nada sale del equipo.