# Bloqueador de Pestañas

Extensión Chrome (Manifest V3) que impide que los sitios que elijas te saquen de la página.

## La regla

**Si lo pidió el sitio, se corta. Si lo pediste vos, se permite.**

| Acción | Resultado |
|---|---|
| Botón "+" de Chrome o `Ctrl+T` | Se abre normal. Nadie la cierra. |
| `Ctrl+click` o click medio sobre un link | Se abre en otra pestaña y **no** se cierra. |
| Click normal sobre un link con `target="_blank"` | Se abre en otra pestaña y **no** se cierra. |
| El sitio abre un popup (`window.open`) | **La pestaña ni se crea**: el sitio no puede abrirla. |
| El sitio simula un click (`element.click()`) | Se corta y se avisa. |

Una extensión no puede interceptar la interfaz del navegador, así que la pestaña del botón
"+" nunca pasa por el bloqueo: el sitio no tiene cómo abrirla.

Ojo con un detalle de Chrome: la pestaña del botón "+" **sí** lleva como origen la pestaña
que estaba activa. Por eso la extensión reconoce las páginas de nueva pestaña
(`chrome://newtab` y familia) y nunca las cierra, aunque el sitio de al lado esté bloqueado.

### Por qué hay dos scripts

Chrome corre los content scripts en un **mundo aislado**: desde ahí no se puede tocar el
`window.open` de la página. Por eso la extensión registra dos scripts para cada sitio:

- `content.js` (mundo aislado): corta los clicks falsos del sitio y distingue el clic real
  de la persona.
- `page-guard.js` (mundo principal): tapa el `window.open` de la página, que es el que usan
  los sitios para abrir sus popups.

Sin el segundo, los popups se abrían igual y había que cerrarlos desde el service worker,
que tarda (la pestaña queda a la vista un momento).

## Qué hace, por capas

1. **Cierre de pestañas** (siempre activo, sin permisos extra): cuando una pestaña nueva
   tiene como origen un sitio bloqueado, se cierra y el foco vuelve a tu página.
2. **Protección preventiva** (pide permiso por sitio): anula `window.open` dentro del sitio,
   corta los clicks falsos del sitio y frena los anuncios que se cargan en la misma pestaña.
3. **Avisos**: cuando el sitio intenta algo, sale un aviso en la página y queda en el
   historial.

## Permisos

| Permiso | Para qué |
|---|---|
| `tabs` | Saber qué pestaña abrió a cuál y abrir pestañas sin "origen". |
| `storage` | Guardar la lista de sitios, los contadores y el historial. |
| `scripting` | Registrar el content script solo en los sitios que vos marcaste. |
| `declarativeNetRequest` | Frenar los anuncios y rastreadores dentro de los sitios bloqueados. |
| `host_permissions` | `pelispedia.mov`, el sitio que viene por defecto. |
| `optional_host_permissions` | Los sitios que agregues después: te pide permiso al agregarlos. |

**El bloqueo de pestañas funciona siempre**, aunque no des permiso de host. Lo que necesita
permiso es la protección preventiva dentro de la página. Chrome no inyecta el content script
en un origen sin permiso: por eso el popup marca cada sitio como **protegido** o **sin
permiso**, y tiene un botón **Activar** para darlo.

Un permiso amplio también sirve: si en `chrome://extensions` la extensión tiene "acceso a
todos los sitios", queda protegida en todos los sitios de la lista. La extensión mira qué
orígenes tiene concedidos, no qué patrones exactos.

## Uso

- Click en el icono → lista de sitios, contadores, pausa y auto-avance.
- **Opciones** (o el atajo `Alt+Shift+B`) → página completa con el historial, las pausas y la
  espera del auto-avance.

En la lista, cada sitio muestra en qué estado está:

- **activo**: el content script está corriendo ahí y la protección preventiva funciona.
- **recargá la pestaña**: tiene permiso, pero la pestaña que tenías abierta se había cargado
  antes de activarse. Recargala y queda activa.
- **sin permiso**: falta darle permiso de host (botón **Activar**). Sin permiso, el sitio
  igual bloquea las pestañas que abre, pero no hay protección preventiva dentro de la página.

### Pausa

Con **Pausar 5 min** (o `Alt+Shift+B`) el sitio actual deja de bloquearse: no se cierra
ninguna pestaña ni se avanza de capítulo durante 5 minutos. El ícono muestra `II` mientras
está en pausa.

### Pasar solo al capítulo siguiente

Cuando termina el video de un sitio de la lista, la extensión pasa al capítulo siguiente sola.

- Detecta el final del video aunque el reproductor lo cambie o lo cree tarde.
- Ignora los `ended` que no son un capítulo (anuncios, errores: duración o avance mínimos).
- Espera a que aparezca el botón de siguiente (algunos sitios solo lo muestran al terminar los créditos).
- **Nunca entra en bucle**: no navega dos veces al mismo URL ni más de una vez cada 30 s.
- Solo se mueve dentro del mismo sitio, y nunca al mismo capítulo.

En las opciones:

- **Pasar solo al capítulo siguiente**: activa o desactiva.
- **Espera antes de pasar (ms)**: cuánto tiempo se espera a que aparezca el botón.
- **Selector CSS del botón "siguiente"**: opcional. Si el sitio no se detecta solo, escribí el
  selector del botón y pulsá **Probar selector**: la extensión lo resalta en la página y te
  dice cuántas coincidencias encontró y si serviría.

Sin selector, se detectan por orden: `rel=next`, etiquetas accesibles (`aria-label`/`title`
con "siguiente"), texto del botón ("Siguiente", "Capítulo siguiente") y pistas de `class`/`id`
con "next"/"siguiente".

## Instalar

1. Ir a `chrome://extensions`
2. Activar **Modo desarrollador** (arriba derecha).
3. **Cargar descomprimida** → seleccionar carpeta `bloqueador-pestanas`.
4. Listo. Fijar el ícono si se quiere.

Desde Chrome 137 el flag `--load-extension` ya no existe en las versiones oficiales: hay que
cargar la extensión desde `chrome://extensions`.

## Desarrollo

| Comando | Qué hace |
|---|---|
| `node --test` | Corre los tests (26 casos, sin dependencias). |
| `node scripts/check.mjs` | Revisa que el manifest y las páginas apunten a archivos que existen. |
| `node scripts/smoke.mjs` | Levanta un Chrome real, carga la extensión y prueba el cierre de pestañas. |
| `node scripts/smoke-content.mjs` | Chrome real: prueba que el click del sitio se corta y el de la persona se permite. |
| `python scripts/make-icons.py` | Regenera los íconos (16, 32, 48, 128). |

Los dos `smoke` levantan un Chrome aparte con un perfil temporal: no tocan tu Chrome.
