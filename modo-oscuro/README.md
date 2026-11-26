# Modo Oscuro

Extensión Chrome MV3 que oscurece cualquier página, con ajustes por sitio,
horario y atajos. No toca los sitios que ya son oscuros y puede bloquear redes
sociales. No hace red, no tiene telemetría y no lee el historial.

## Qué trae

| Función | Estado | Detalle |
|---|---|---|
| Modo oscuro por sitio | ✅ | El popup crea una regla para el dominio activo. |
| Motor automático | ✅ | Usa filtro solo si la página es clara. Detecta el fondo real. |
| Respetar sitios oscuros | ✅ | No inyecta nada en un sitio que ya tiene tema oscuro, salvo que fijes Filtro o Nativo a mano. |
| Memoria de sitios oscuros | ✅ | 30 días en `chrome.storage.local` y `sessionStorage` para no parpadear al volver. |
| Bloqueo de redes | ✅ | Facebook, X, Instagram, YouTube, TikTok, Reddit, LinkedIn, Twitch, Threads, Pinterest, Snapchat y Discord. Requiere que la extensión esté activa. |
| Lista de bloqueo editable | ✅ | Se activan redes enteras, se agregan dominios propios y se permiten excepciones. |
| Permiso temporal | ✅ | «Permitir 5 minutos» desde la pantalla de bloqueo. |
| Permiso permanente | ✅ | «Permitir siempre» agrega el dominio a las excepciones. |
| Filtro universal | ✅ | Invierte colores y restaura el tono con `hue-rotate`. |
| Motor nativo | ✅ | Solo fondo y controles, para sitios con tema propio. |
| Fotos y videos con su color | ✅ | Vuelve a invertir `img`, `video`, `canvas`, `svg`, `iframe` y fondos con imagen. |
| Temas | ✅ | Clásico, Negro puro, Azul noche, Sepia y Verde. Se eligen en el popup o en ajustes y se pueden fijar por sitio. |
| Brillo, contraste, sepia, saturación | ✅ | Por sitio desde el popup, global desde ajustes. |
| Luz cálida y atenuar | ✅ | Baja el azul y la intensidad sin tocar el monitor. |
| Negro puro OLED | ✅ | `#000000` en el motor nativo. |
| Horario | ✅ | Siempre, seguir al sistema, horario fijo o amanecer y atardecer. |
| Amanecer y atardecer | ✅ | Cálculo local con latitud y longitud. Sin permiso de ubicación. |
| Atajos de teclado | ✅ | `Alt+Shift+D`, `Alt+Shift+O`, `Alt+Shift+,`. |
| Menú contextual | ✅ | Alternar sitio, pausar pestaña y abrir ajustes. |
| Pausa por pestaña | ✅ | Dura hasta recargar. No cambia la regla del sitio. |
| Badge por pestaña | ✅ | Muestra `ON` cuando el sitio está oscurecido. |
| Selectores excluidos | ✅ | Globales y por sitio. Quedan con su color original. |
| CSS propio | ✅ | Global y por sitio, se inyecta al final. |
| Importar y exportar | ✅ | JSON con todos los ajustes y reglas. |
| Sincronización entre equipos | ❌ | Los ajustes viven en `chrome.storage.local`. |
| Archivos `file://` | ✅ | Misma clave `file` para todos los HTML locales. Requiere activar **Permitir acceso a URL de archivos** en los detalles de la extensión. |
| PDF | ✅ | Se oscurece solo la hoja. Los costados gris oscuro del visor quedan como vienen. |
| `chrome://`, Web Store | ❌ | Chrome no permite inyectar ahí. |
| Editor visual de elementos | ❌ | Se usan selectores CSS en el campo de exclusiones. |

## Instalación

1. Abrí `chrome://extensions`.
2. Activá **Modo de desarrollador**.
3. Elegí **Cargar descomprimida** y seleccioná esta carpeta (`modo-oscuro`).
4. Si querés oscurecer archivos locales, abrí **Detalles** de la extensión y
   activá **Permitir acceso a URL de archivos**.
5. Recargá las pestañas que ya estaban abiertas.

Chrome 110 o superior. Permisos: `storage` y `contextMenus`. El acceso a
`http://*/*`, `https://*/*` y `file:///*` es para inyectar el CSS y decidir el
bloqueo. Los archivos locales comparten la regla `file`: no hay una regla por
ruta, porque Chrome no expone un host para `file://`.

## Uso

- **Icono de la barra:** popup con el estado del sitio, motor, ajustes rápidos y
  el interruptor de bloqueo.
- **Interruptor de arriba:** apaga o enciende todo el navegador, incluido el
  bloqueo de redes.
- **Este sitio:** crea una regla para el dominio. `Heredar` no existe en el
  popup: si querés volver al valor general, usá **Restablecer este sitio**.
- **Pausar aquí:** quita el modo oscuro de la pestaña hasta que la recargues.
- **Redes sociales:** activa o apaga el bloqueo, permite el sitio actual o abre
  la lista completa en ajustes.
- **Ajustes:** página completa con horario, sitios, bloqueo y opciones
  avanzadas.

### Motores

- **Automático:** aplica el filtro. Si el fondo real de la página ya es oscuro,
  no hace nada. Es el modo recomendado.
- **Filtro:** invierte la página completa. Funciona en casi cualquier sitio.
- **Nativo:** pone `color-scheme: dark`, fondo oscuro y controles oscuros. No
  cambia el texto. Sirve para sitios que ya traen su propio tema oscuro.
- **Apagado:** no toca el sitio.

### Temas

El selector **Tema** cambia el fondo del motor nativo y añade un matiz al
motor filtro. Los temas son Clásico (el de siempre), Negro puro, Azul noche,
Sepia y Verde. El valor general se elige en Ajustes. En el popup se guarda como
regla del sitio, así que podés tener un tema distinto por dominio. **Restablecer
este sitio** vuelve al tema general.

En los PDF se oscurece solo la hoja. El visor de Chrome dibuja la hoja y los
costados en una superficie única, así que un filtro común volvía blancos los
costados. La extensión pone un overlay con una tabla de colores que invierte el
papel y conserva el gris del visor. La barra de herramientas no se toca.

### Sitios que ya son oscuros

Con **No tocar sitios que ya son oscuros** activo, la extensión no inyecta CSS
si el sitio ya trae un tema oscuro. Vale también para los motores generales
Filtro y Nativo. La única excepción es una regla manual del sitio con motor
Filtro o Nativo: si la fijaste a mano, se aplica igual.

La detección mira el fondo que se ve en varios puntos de la ventana, el
`color-scheme`, el `meta theme-color` y el color del texto. Antes de medir,
desconecta su propio `<style>` un instante para leer los colores reales del
sitio. El resultado se guarda 30 días: la segunda visita no parpadea. Si un
sitio cambió de tema, usá **Revisar si el sitio es oscuro** en el popup o
**Olvidar sitios detectados como oscuros** en los ajustes.

### Bloqueo de redes

La lista arranca con Facebook, X/Twitter, Instagram, YouTube, TikTok, Reddit,
LinkedIn, Twitch, Threads, Pinterest, Snapchat y Discord. Un dominio cubre a sus
subdominios: `facebook.com` bloquea `m.facebook.com`.

- **Interruptor del popup o de ajustes:** el bloqueo también necesita que la
  extensión esté activa. Si apagás la extensión entera, no bloquea nada.
- **Editar la lista:** en **Ajustes → Bloqueo de redes**. Las casillas activan
  una red entera; la lista de dominios permite quitar uno por uno y agregar
  dominios propios.
- **Siempre permitidos:** los dominios de esa lista se abren normal.
- **Pantalla de bloqueo:** corta la carga, borra el contenido que el navegador
  alcanzó a parsear y ofrece **Volver**, **Permitir 5 minutos**, **Permitir
  siempre**, **Editar la lista** y **Desactivar el bloqueo**.
- **Permitir 5 minutos:** vive en `sessionStorage` de esa pestaña. Al vencer, la
  pantalla de bloqueo vuelve sin recargar.
- **Permitir siempre:** agrega el dominio a las excepciones. Se deshace desde el
  popup con **Volver a bloquear este sitio** o desde ajustes.

El bloqueo corre en el content script, a `document_start`, no en
`declarativeNetRequest`. Así la pantalla puede decir qué sitio es y ofrecer
permisos sin pedir un permiso nuevo. Alcance: es un bloqueo de la página, no de
la red. La pestaña no navega ni muestra el contenido, pero el navegador pudo
haber iniciado alguna conexión antes de que el script decidiera. Corre solo en
el frame superior: un widget embebido de una red no se reemplaza.

### Horario

- **Siempre:** activo en todo momento.
- **Seguir el tema del sistema:** usa `prefers-color-scheme`.
- **Horario fijo:** desde y hasta una hora. Cruza la medianoche sin problema.
- **Amanecer y atardecer:** calcula con latitud y longitud. Copiá las
  coordenadas desde Google Maps. Sin coordenadas usa el horario fijo.

El content script programa un `setTimeout` hasta el próximo cambio. No hay
`alarms` ni sondeo cada segundo.

## Limitaciones conocidas

1. **El filtro rompe `position: fixed`.** Un elemento con `filter` se vuelve
   bloque contenedor de sus descendientes fijos. Algunas barras de navegación
   dejan de quedar pegadas. Se arregla con CSS propio para ese sitio o usando
   el motor nativo.
2. **Los iframes se invierten desde la página principal.** El content script
   corre solo en el frame superior. Si corriera en todos, la inversión se
   aplicaría dos veces y el iframe volvería a verse claro. La lista de medios
   reinvierte el iframe completo, así que un reproductor embebido conserva su
   color.
3. **El motor nativo no cambia el texto.** Si el sitio es claro y elegís nativo,
   el texto oscuro queda sobre fondo oscuro. Es para sitios con tema propio.
4. **El CSS del sitio puede ganar.** El motor usa `!important`, pero una regla
   más específica del sitio puede imponerse. Ahí entra el CSS propio.
5. **Sin sincronización.** Cada equipo tiene sus ajustes. Se pasan con
   exportar e importar.
6. **La detección de oscuro puede fallar en casos raros.** Si el sitio pinta el
   fondo con una imagen, un canvas o un `box-shadow` enorme, las muestras pueden
   no verlo. Forzá Filtro o Nativo en el popup, o usá **Revisar** después de
   cambiar el tema del sitio.
7. **El bloqueo es de página, no de red.** El content script corta la carga al
   empezar, pero una conexión que el navegador ya había iniciado puede seguir.
   No reemplaza un bloqueador de DNS ni de red.

## Privacidad

- No hay `fetch`, `XMLHttpRequest` ni WebSocket en la extensión.
- No se guarda historial de navegación. Solo la regla por dominio que creaste,
  la lista de bloqueo y los sitios detectados como oscuros.
- Todo vive en `chrome.storage.local`, claves `modo-oscuro:v1` y
  `modo-oscuro:dark`.
- La caché de sitios oscuros guarda el dominio y la fecha de la última
  detección. Se descarta sola a los 30 días.
- Los ajustes sensibles (CSS y exclusiones) se recortan a 20.000 y 4.000
  caracteres.

## Desarrollo

```bash
node --test "test/*.test.mjs"   # 49 casos
node scripts/check.mjs          # manifest y archivos referenciados
node scripts/smoke.mjs          # Chrome real, perfil temporal
node scripts/make-icons.mjs     # regenera icons/*.png
```

`smoke.mjs` carga la extensión con el dominio CDP `Extensions.loadUnpacked` en
un perfil temporal. No toca el Chrome de la persona. Comprueba el sitio oscuro,
la caché, el sitio claro, la regla manual, la pantalla de bloqueo, los permisos
temporal y permanente, las opciones y el popup.

### Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | MV3. `storage`, `contextMenus`, content script en `document_start`, solo frame superior. |
| `background.js` | Service worker: defaults, badge por pestaña, atajos, menú contextual y permisos de bloqueo. |
| `lib/settings.js` | Ajustes, normalización, reglas por sitio, lista de bloqueo, horario y cálculo solar. UMD, se prueba en Node. |
| `lib/engine-css.js` | Genera el CSS del motor. Función pura, se prueba en Node. |
| `content/boot.js` | Bloqueo, detección de sitios oscuros, CSS del motor, reaplicación en SPA y horario. |
| `popup/` | Estado del sitio, motor, sliders, pausa, bloqueo y acceso a ajustes. |
| `options/` | General, ajustes finos, programación, sitios, bloqueo y avanzado. |
| `icons/` | 16, 32, 48 y 128. Generados por script. |
| `test/` | `settings`, `engine-css` y `background` con un doble de las APIs. |
| `scripts/smoke.mjs` | Prueba de punta a punta en un Chrome real y aislado. |

### Decisiones de diseño

- **Paleta grafito y ámbar.** El ámbar es el color de la luz nocturna. Se usa
  solo en el estado activo y en la acción principal, no como decoración.
- **Tipografía del sistema.** Es una superficie de navegador: tiene que
  parecer parte de Chrome, no una marca aparte.
- **Icono de luna creciente.** Es el objeto del producto y se lee a 16 px.
- **Un solo acento y sin vidrio esmerilado.** La interfaz no compite con la
  página que estás mirando.
- **Movimiento mínimo.** Solo el interruptor y los sliders, 160 ms, para
  confirmar el cambio de estado.
- **Popover de 340 px.** Es el ancho natural de un popup de Chrome y evita
  scroll horizontal.

