# Modo Oscuro

Extensión Chrome MV3 que oscurece cualquier página, con ajustes por sitio,
horario y atajos. No hace red, no tiene telemetría y no lee el historial.

## Qué trae

| Función | Estado | Detalle |
|---|---|---|
| Modo oscuro por sitio | ✅ | El popup crea una regla para el dominio activo. |
| Motor automático | ✅ | Usa filtro solo si la página es clara. Detecta el fondo real. |
| Filtro universal | ✅ | Invierte colores y restaura el tono con `hue-rotate`. |
| Motor nativo | ✅ | Solo fondo y controles, para sitios con tema propio. |
| Fotos y videos con su color | ✅ | Vuelve a invertir `img`, `video`, `canvas`, `svg`, `iframe` y fondos con imagen. |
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
| PDF, `chrome://`, Web Store | ❌ | Chrome no permite inyectar ahí. |
| Editor visual de elementos | ❌ | Se usan selectores CSS en el campo de exclusiones. |

## Instalación

1. Abrí `chrome://extensions`.
2. Activá **Modo de desarrollador**.
3. Elegí **Cargar descomprimida** y seleccioná esta carpeta (`modo-oscuro`).
4. Recargá las pestañas que ya estaban abiertas.

Chrome 110 o superior. Permisos: `storage` y `contextMenus`. El acceso a
`http://*/*` y `https://*/*` es para inyectar el CSS.

## Uso

- **Icono de la barra:** popup con el estado del sitio, motor y ajustes rápidos.
- **Interruptor de arriba:** apaga o enciende todo el navegador.
- **Este sitio:** crea una regla para el dominio. `Heredar` no existe en el
  popup: si querés volver al valor general, usá **Restablecer este sitio**.
- **Pausar aquí:** quita el modo oscuro de la pestaña hasta que la recargues.
- **Ajustes:** página completa con horario, sitios y opciones avanzadas.

### Motores

- **Automático:** aplica el filtro. Si el fondo real de la página ya es oscuro,
  no hace nada. Es el modo recomendado.
- **Filtro:** invierte la página completa. Funciona en casi cualquier sitio.
- **Nativo:** pone `color-scheme: dark`, fondo oscuro y controles oscuros. No
  cambia el texto. Sirve para sitios que ya traen su propio tema oscuro.
- **Apagado:** no toca el sitio.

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

## Privacidad

- No hay `fetch`, `XMLHttpRequest` ni WebSocket en la extensión.
- No se guarda historial de navegación. Solo la regla por dominio que creaste.
- Todo vive en `chrome.storage.local`, clave `modo-oscuro:v1`.
- Los ajustes sensibles (CSS y exclusiones) se recortan a 20.000 y 4.000
  caracteres.

## Desarrollo

```bash
node --test "test/*.test.mjs"   # 40 casos
node scripts/check.mjs          # manifest y archivos referenciados
node scripts/make-icons.mjs     # regenera icons/*.png
```

### Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | MV3. `storage`, `contextMenus`, content script en `document_start`, solo frame superior. |
| `background.js` | Service worker: defaults, badge por pestaña, atajos, menú contextual. |
| `lib/settings.js` | Ajustes, normalización, reglas por sitio, horario y cálculo solar. UMD, se prueba en Node. |
| `lib/engine-css.js` | Genera el CSS del motor. Función pura, se prueba en Node. |
| `content/boot.js` | Inyecta el estilo, detecta sitios oscuros, reaplica en SPA y programa el horario. |
| `popup/` | Estado del sitio, motor, sliders, pausa y acceso a ajustes. |
| `options/` | General, ajustes finos, programación, sitios y avanzado. |
| `icons/` | 16, 32, 48 y 128. Generados por script. |
| `test/` | `settings`, `engine-css` y `background` con un doble de las APIs. |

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

