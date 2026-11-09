# PageFix — spec

Extensión de Chrome (MV3) que guarda cambios por sitio y los vuelve a aplicar en
cada visita. Un cambio puede ser CSS, una operación DOM o un script JS. Cada
cambio tiene nombre, interruptor y orden. El agente puede crear cambios desde la
página abierta. La persona los revisa, prende, apaga, reordena o borra en un
panel lateral.

**Decisiones tomadas:** CSS + DOM + JS en la v1. Integración por `postMessage`,
sin servidor. Permiso para todos los sitios. Almacenamiento local con export.

## 1. Problema

Hoy un cambio hecho por el agente vive hasta que se recarga la página. Si se
quiere conservar, hay que repetirlo o instalar un userscript a mano. PageFix
convierte ese cambio en un dato guardado, visible y reversible.

## 2. Casos de uso

1. "Ocultá la columna de tendencias de X." Cambio CSS. Se aplica al instante y
   queda en cada visita.
2. "Poné YouTube con fondo negro." Un cambio CSS con varias reglas.
3. "Borrá el banner de cookies de este sitio." Cambio DOM: `remove` del nodo.
4. "Cuando entro a X, poné el foco en el buscador." Cambio JS.
5. "Probá ocultar el banner, pero no lo guardes." Prueba en la pestaña, sin
   escribir en storage.
6. "Apagá el cambio de X por un rato." Interruptor por cambio, sin borrar.
7. "Dejá X como estaba." Restablecer el sitio. Todo va a la papelera.
8. "Quiero los mismos cambios en otra máquina." Exportar e importar JSON.

## 3. Tipos de cambio

Un cambio es un objeto con campos comunes y un payload según el tipo.

```json
{
  "id": "c_01J9Z8K4",
  "title": "Ocultar columna de tendencias",
  "type": "css",
  "enabled": true,
  "host": "x.com",
  "includeSubdomains": false,
  "pathPrefix": null,
  "source": "agent",
  "note": "La columna ocupa 350 px y no se usa.",
  "createdAt": "2026-11-05T14:02:11.000Z",
  "updatedAt": "2026-11-05T14:02:11.000Z"
}
```

| Campo | Regla |
|---|---|
| `id` | Lo genera el service worker. No se reutiliza. |
| `title` | Obligatorio. 1 a 80 caracteres. |
| `type` | `css`, `dom` o `js`. |
| `host` | Hostname normalizado: minúsculas, sin `www.`, sin punto final. |
| `includeSubdomains` | Si es `true`, `x.com` cubre `mobile.x.com`. El puente siempre lo fuerza a `false`. |
| `pathPrefix` | Opcional. `"/home"` cubre `/home` y `/home/...`, no `/home2`. |
| `enabled` | Interruptor del cambio. |
| `source` | `agent`, `manual` o `import`. |
| `note` | Opcional. Por qué existe. |

Un cambio apunta a **un solo host**. Para dos dominios se duplica desde el panel.
El orden es el del array `changes`: un cambio posterior gana ante un empate de
especificidad. El panel permite reordenar.

### 3.1 CSS

```json
{
  "type": "css",
  "css": "aside[aria-label='Timeline: Trending now'] { display: none !important; }"
}
```

- 1 a 100 000 caracteres.
- Sin `@import`. Sin `<`. Sin `javascript:`.
- Se aplica tal como se escribe. Para ganarle al sitio hace falta `!important` en
  la mayoría de los casos. El editor lo recuerda.

### 3.2 DOM

Una lista de operaciones de un conjunto cerrado. No hay HTML arbitrario.

```json
{
  "type": "dom",
  "ops": [
    { "op": "hide", "selector": "div[role='dialog']" },
    { "op": "remove", "selector": "#cookie-banner" },
    { "op": "setText", "selector": "h1", "value": "Mi título" },
    { "op": "setAttr", "selector": "body", "name": "data-limpio", "value": "1" },
    { "op": "removeAttr", "selector": "body", "name": "style" },
    { "op": "addClass", "selector": "main", "value": "pf-ancho" },
    { "op": "removeClass", "selector": "main", "value": "con-sidebar" },
    { "op": "insertText", "selector": "header", "value": "Hola", "position": "after" },
    { "op": "move", "selector": ".widget", "target": ".sidebar", "position": "append" }
  ]
}
```

| Op | Qué hace |
|---|---|
| `hide` | Pone `data-pf-hidden="ID"` y una regla CSS generada lo oculta con `!important`. |
| `remove` | Quita el nodo del DOM. |
| `setText` | Cambia `textContent`. |
| `setAttr` | Setea un atributo. |
| `removeAttr` | Borra un atributo. |
| `addClass` / `removeClass` | Agrega o quita una clase. |
| `insertText` | Inserta un nodo de texto antes, después, al principio o al final. |
| `move` | Mueve el primer nodo que matchea al destino. |

- Todos los ops actúan sobre **todos** los elementos que matchean, salvo `move`,
  que actúa sobre el primero.
- El content script guarda un diario de lo aplicado. Al apagar un cambio, los ops
  reversibles (`hide`, `setText`, atributos, clases, `insertText`) se deshacen en
  vivo. `remove` y `move` piden recargar: un nodo borrado no se reconstruye.
- Se reaplican con `MutationObserver` cuando el sitio repinta. Debounce 100 ms,
  tope 20 aplicaciones por segundo.
- Los selectores se validan con `querySelectorAll` en la pestaña activa. El panel
  muestra cuántos elementos matchean antes de guardar.

### 3.3 JS

```json
{
  "type": "js",
  "code": "const input = document.querySelector('input[type=search]'); if (input) input.focus();",
  "world": "USER_SCRIPT",
  "runAt": "document_idle"
}
```

- 1 a 200 000 caracteres.
- `world`: `USER_SCRIPT` (por defecto) o `MAIN`.
- `runAt`: `document_start`, `document_end` o `document_idle` (por defecto).
- Se registra con `chrome.userScripts`, no con `eval`.
- `USER_SCRIPT` no tiene APIs de la extensión y no ve las variables del sitio.
  Es el modo seguro. `MAIN` ve el JS del sitio y el sitio puede ver el script.
- El código se envuelve en una función con guarda de ruta:

```js
(() => {
  const prefix = "/home";
  if (prefix && location.pathname !== prefix && !location.pathname.startsWith(prefix + "/")) return;
  // código del usuario
})();
```

- Sin `top-level await`. Si hace falta, usar una función `async` adentro.
- Las reglas JS se registran para las próximas cargas. No se ejecutan solas en la
  pestaña actual, para no duplicar efectos. El panel tiene "Ejecutar una vez"
  (con `chrome.userScripts.execute`) y "Recargar".

Requisito: `chrome.userScripts` necesita el permiso `userScripts` y, en Chrome
138 o posterior, el interruptor **"Permitir scripts de usuario"** en los detalles
de la extensión. Sin eso, CSS y DOM siguen funcionando; JS no.

### 3.4 Plugins

Un plugin es una función empaquetada para un sitio, con interruptor propio. No es
un cambio de usuario: no aparece en la lista, no gasta el cupo del agente y no
necesita **Permitir scripts de usuario**.

```js
{
  id: "youtube-cine",
  name: "Modo cine en YouTube",
  description: "Oscurece todo lo que rodea al video.",
  host: "youtube.com",
  includeSubdomains: false,
  pathPrefix: "/watch",
  style: "style.css",
  script: "script.js"
}
```

- El catálogo vive en `plugins/registry.js`.
- `content/plugins.js` corre en los hosts declarados en el manifest y le pide al
  service worker que inyecte el CSS y el JS del plugin prendido.
- La inyección usa `chrome.scripting.insertCSS` y `chrome.scripting.executeScript`
  con `world: "ISOLATED"`. El service worker valida host y ruta contra el
  catálogo antes de inyectar.
- El CSS se inserta con `origin: "USER"`, así gana ante una regla del sitio de
  igual especificidad.
- Estado aparte, sin tocar `pagefix:v1`:
  `chrome.storage.local["pagefix:plugins"] = { "youtube-cine": true }`.
- Sin la clave, el plugin está prendido. El panel escribe `false` para apagarlo.
- Apagar no retira lo ya inyectado: hay que recargar la pestaña.

## 4. Almacenamiento

`chrome.storage.local`, clave `pagefix:v1`:

```json
{
  "version": 1,
  "settings": {
    "globalPause": false,
    "agentWrites": true,
    "agentScriptWrites": true,
    "agentMainWorld": false
  },
  "pausedHosts": ["youtube.com"],
  "changes": [],
  "trash": []
}
```

- `globalPause`: apaga todo sin borrar.
- `agentWrites`: permite CSS y DOM del agente.
- `agentScriptWrites`: permite JS del agente.
- `agentMainWorld`: permite que el agente pida `world: "MAIN"`. Apagado por
  defecto.
- `pausedHosts`: pausa por sitio, sin borrar.
- `trash`: cambios borrados con `deletedAt`. Se conservan 30 días o 100 items.

Todas las escrituras pasan por una cola en el service worker. Dos escrituras
simultáneas no se pisan.

Límites: 2 MB por sitio y 8 MB totales. Al 80 % el panel avisa. No se pide
`unlimitedStorage`.

## 5. Aplicación

```
Página
  ├─ content script (document_start, frame superior)
  │    1. lee pagefix:v1
  │    2. filtra por host, ruta, enabled, pausedHosts y globalPause
  │    3. aplica CSS en un <style data-pagefix="HOST">
  │    4. aplica DOM en DOMContentLoaded y observa mutaciones
  │    5. acepta mensajes del panel y del agente
  │
  └─ user scripts (chrome.userScripts)
       una regla JS = un script registrado, con matches del host y guarda de ruta
```

- **CSS:** el `<style>` se arma en `document_start`. `storage.onChanged` lo
  rearma en todas las pestañas sin recargar. Un solo `<style>` por sitio, con un
  comentario por cambio (`/* pf:c_01J9Z8K4 */`).
- **DOM:** se aplica al guardar y en cada carga. Los ops reversibles se deshacen
  al apagar. `remove` y `move` piden recargar.
- **JS:** se registra al guardar y corre en la próxima carga. Apagar o pausar
  desregistra. Los efectos que ya corrieron siguen hasta recargar.
- **SPA:** se revisa `location.href` cada 500 ms, más `popstate` y `hashchange`.
  Si cambia el conjunto aplicable, se rearma el CSS y se reaplican o revierten
  los DOM. Las reglas JS con `pathPrefix` solo se ejecutan si la ruta matchea al
  cargar; después de una navegación SPA siguen corriendo. Límite conocido.
- **CSP:** en Chrome y Edge, el CSP de la página no bloquea el `<style>` que
  inserta un content script. `userScripts` tiene su propio mundo y su propio CSP.
- **Iframes:** no se tocan en v1.
- **Shadow DOM:** el CSS no atraviesa shadow roots. Un cambio puede estilizar el
  host, no el contenido interno. v2.
- **Parpadeo:** la lectura de storage es asíncrona. Puede haber un parpadeo de
  milisegundos con el estilo original. Es el costo de no tener un CSS fijo por
  sitio.

## 6. Panel lateral

Se abre con el ícono. Es panel lateral (`sidePanel`), no popup: el popup se
cierra al tocar la página y no sirve para probar.

```
┌ PageFix ────────────────────────┐
│ x.com              3 activos  ⚙ │
│ [ Pausar en este sitio ]        │
│ [+ Nuevo cambio]                │
│                                 │
│ ≡ Ocultar tendencias      [ON]  │
│   CSS · 1 regla            ⋯    │
│ ≡ Quitar banner           [ON]  │
│   DOM · remove             ⋯    │
│ ≡ Foco en buscador        [ON]  │
│   JS · USER_SCRIPT        ⋯    │
│                                 │
│ [ Recargar pestaña ]            │
│ [ Restablecer sitio ]           │
│ Papelera · Exportar · Importar  │
└─────────────────────────────────┘
```

Acciones:

- **Nuevo cambio:** tipo, título, host actual, subdominios, ruta y payload.
- **CSS:** editor de texto con "Probar" (aplica sin guardar) y "Guardar".
- **DOM:** filas de operación con selector, valor y posición. "Probar selectores"
  muestra cuántos elementos matchean. "Guardar" aplica en vivo.
- **JS:** editor de texto, mundo, momento de ejecución, "Ejecutar una vez" y
  "Guardar". "Guardar" registra para la próxima carga y muestra "Recargá para
  verlo".
- **Interruptor:** CSS en vivo; DOM reversible en vivo; DOM con `remove`/`move`
  pide recargar; JS pide recargar para apagar del todo.
- **Reordenar:** arrastrar, o flechas con el teclado.
- **Eliminar:** va a la papelera.
- **Duplicar en otro dominio:** copia el cambio con otro `host`.
- **Restablecer sitio:** manda a la papelera todos los cambios del host.
- **Papelera:** restaurar o borrar definitivo.
- **Exportar / Importar:** JSON con cambios y ajustes. Importar permite combinar
  (por `id`, gana `updatedAt`) o reemplazar. Un JS importado se muestra antes de
  aceptar, con su `world` y su host.
- **Ajustes:** pausa global, escrituras del agente, escrituras JS, `MAIN` del
  agente, y un botón a los detalles de la extensión para el interruptor de
  scripts de usuario.

El panel muestra el host de la pestaña activa. Si la pestaña no es `http/https` o
el content script no está, dice "Este sitio no se puede modificar".

## 7. Integración con el agente

El agente es el autor; la persona controla. No hace falta servidor ni API key: se
usa la pestaña que ya está abierta.

```
OpenCode → browser-control → page.evaluate → window.postMessage
                                              ↓
                                       content script
                                              ↓
                                     service worker → storage
                                              ↑
                                       ack con el id
```

### Protocolo

```js
window.postMessage({
  __pagefix: 1,
  requestId: "r-8f2c",
  op: "upsert",                 // ping | list | upsert | setEnabled
  change: {
    title: "Foco en el buscador",
    type: "js",
    code: "document.querySelector('input[type=search]')?.focus()",
    world: "USER_SCRIPT",       // el puente no puede pedir MAIN salvo ajuste
    runAt: "document_idle",
    pathPrefix: null,
    note: "Pedido por el usuario."
  }
}, "*")
```

```js
window.postMessage({
  __pagefix: 1,
  requestId: "r-8f2c",
  ok: true,
  result: {
    id: "c_01J9Z8K4",
    created: true,
    host: "x.com",
    appliesOn: "next-load"      // css: "now", dom: "now", js: "next-load"
  }
}, "*")
```

| Op | Qué hace |
|---|---|
| `ping` | Devuelve `{version, host, jsAvailable, canWrite, canWriteJs, canMain}`. |
| `upsert` | Crea o actualiza un cambio del host actual. Deduplica por hash de host + ruta + payload. |
| `list` | Devuelve los cambios aplicables al host actual, sin el código completo. |
| `setEnabled` | Prende o apaga un cambio del host actual por `id`. |

Validaciones:

- El host se fuerza al de la página. `includeSubdomains` se fuerza a `false`.
- `type` permitido: `css`, `dom`, `js`.
- Sin `@import`, sin `<`, sin `javascript:` en CSS.
- DOM: conjunto cerrado de ops, selectores no vacíos.
- JS: `world` solo `USER_SCRIPT`, salvo `agentMainWorld` encendido.
- Máximo 10 escrituras por minuto por pestaña.
- `settings.agentWrites` apagado bloquea CSS y DOM. `agentScriptWrites` apagado
  bloquea JS.
- Si `chrome.userScripts` no está disponible, `upsert` de JS devuelve error y no
  escribe.
- Un cambio guardado por el agente se edita o borra desde el panel como
  cualquier otro.

### Flujo real

1. El usuario pide el cambio.
2. El agente inspecciona la página y prueba el cambio en vivo con
   `browser-control`: CSS, ops DOM o un script en `page.evaluate`.
3. Verifica con captura o con una consulta al DOM.
4. Si el usuario quiere conservarlo, manda `upsert`.
5. Espera el `ack`. Si no llega en 2 s, dice que la extensión no está instalada
   o deshabilitada. No afirma que quedó guardado.
6. Para CSS y DOM, el cambio ya está aplicado. Para JS, avisa que se aplica en la
   próxima carga; si el usuario quiere, recarga la pestaña.

Un `ack` confirma que el dato se guardó. La verificación visual sigue siendo una
captura después de recargar, cuando el usuario lo pide.

### Por qué no un servidor local

El puente de `openher` ya existe para eventos reales y CDP. PageFix no lo
necesita: el content script está en todas las páginas y `postMessage` cruza el
mundo aislado sin permisos extra. Menos piezas, menos instalación.

## 8. Reversión y respaldo

| Quiero | Acción |
|---|---|
| Apagar un cambio CSS | Interruptor. Vuelve al instante. |
| Apagar un cambio DOM reversible | Interruptor. Se deshace en vivo. |
| Apagar un DOM con `remove`/`move` | Interruptor + recargar. |
| Apagar un JS | Interruptor + recargar. |
| Borrar un cambio | Eliminar → papelera. |
| Volver atrás un borrado | Papelera → Restaurar. |
| Dejar el sitio como estaba | "Restablecer sitio" → papelera. |
| Ver la página sin cambios | "Pausar en este sitio" + recargar. |
| Mover los cambios a otra máquina | Exportar JSON → Importar. |

No hay historial de versiones por cambio en v1. El historial es la papelera más
el export. Si se edita y se guarda, la versión anterior se pierde. v2 puede
guardar las últimas 5 versiones.

## 9. Permisos y seguridad

```json
"permissions": ["storage", "sidePanel", "userScripts"],
"host_permissions": ["http://*/*", "https://*/*"],
"minimum_chrome_version": "138"
```

- `storage`: los cambios.
- `sidePanel`: la interfaz.
- `userScripts`: reglas JS sin `eval` y sin código empaquetado.
- `host_permissions`: inyectar el content script, ejecutar user scripts y leer la
  pestaña actual.
- No se piden `tabs`, `scripting`, `webNavigation` ni `unlimitedStorage`.

- La extensión **no hace requests de red**. No hay telemetría, cuenta ni nube.
- El content script solo acepta mensajes para **su propio host**. Una página no
  puede leer ni escribir cambios de otro sitio.
- El puente no puede activar `MAIN` ni `includeSubdomains`. Para eso hace falta
  el panel o el ajuste `agentMainWorld`.
- Las reglas JS corren en `USER_SCRIPT`, sin APIs de la extensión. No pueden leer
  `chrome.storage`. En `MAIN` ven lo mismo que el sitio; el sitio las puede ver.
- Una página maliciosa puede emitir `upsert` para sí misma: puede ocultarse sus
  banners o romper su propio diseño. No gana acceso a otros sitios. El límite de
  escrituras y los interruptores de agente acotan el daño.
- Importar un JSON es una acción manual. El panel valida el esquema y muestra las
  reglas JS antes de aceptar. `@import` está bloqueado.
- El código JS se guarda en texto plano en `storage.local` y en el export. No
  pongas secretos ahí.

## 10. Límites conocidos

- Si el sitio cambia su HTML, el selector deja de matchear y el cambio no hace
  nada. v1 no detecta selectores muertos.
- Un parpadeo de milisegundos es posible antes de que se lea storage.
- No atraviesa iframes ni shadow roots cerrados.
- CSS no mueve ni inserta nodos. Para eso están los ops DOM.
- `remove` y `move` no se deshacen sin recargar.
- Las reglas JS con `pathPrefix` siguen corriendo después de una navegación SPA.
- `USER_SCRIPT` no ve las variables del sitio. Si el cambio las necesita, hay que
  usar `MAIN` desde el panel. En `MAIN`, el CSP del sitio puede bloquear el
  script; `USER_SCRIPT` no está sujeto al CSP de la página.
- Actualizar la extensión con "Recargar" deja huérfanos los content scripts de
  las pestañas abiertas: hay que recargar esas pestañas. Los user scripts se
  borran al actualizar y se vuelven a registrar solos.
- Solo Chrome y Edge 138 o posterior. Firefox no es objetivo.

## 11. Estructura propuesta

```
pagefix/
  manifest.json
  background.js          service worker: storage, cola, badge, puente,
                         registro de user scripts, pausas
  content/boot.js        document_start: CSS, DOM, toast, puente
  lib/rules.js           validar, normalizar host, matchear ruta, hash, ops
  lib/store.js           esquema, cola de escritura, papelera, import/export
  panel/panel.html
  panel/panel.css
  panel/panel.js         lista, editores, probar, papelera, ajustes
  icons/                 16, 32, 48, 128
  test/rules.test.mjs    node:test, sin dependencias
  test/store.test.mjs    cola, papelera, import/export, user scripts
  scripts/check.mjs      manifest y archivos referenciados
  scripts/smoke.mjs      Chrome real: CSS, DOM, JS, recarga y apagado
  README.md
  SPEC.md
```

Sin bundler. JavaScript clásico, como el resto de las extensiones del repo.
`lib/rules.js` se comparte con un patrón UMD simple. Los tests cargan el archivo
real en un sandbox, igual que `bloqueador-pestanas`.

## 12. Fases

**v1 (este spec):** CSS, DOM, JS, panel lateral, interruptores, orden, papelera,
export/import, puente del agente, pruebas y smoke.

**v1.1:** más ops DOM (`replaceText` con regex, `click`, `waitFor`), detección de
selectores muertos, iframes.

**v2:** shadow DOM abierto, historial de versiones, sync opcional, compartir un
cambio por link, `allFrames`.

## 13. Criterios de aceptación (v1)

1. Crear un cambio CSS y recargar: el estilo se aplica.
2. Apagar el CSS: desaparece sin recargar. Recargar: sigue apagado.
3. Crear un cambio DOM con `hide`: se aplica al guardar. Apagarlo: se revierte.
4. Crear un cambio DOM con `remove`: se aplica. Apagarlo pide recargar y, tras
   recargar, el nodo vuelve.
5. Crear un cambio JS: se registra. Tras recargar, corre una vez. Apagarlo y
   recargar: no corre.
6. `pathPrefix` aplica en `/home` y no en `/explore`.
7. Navegar dentro de una SPA rearma CSS y DOM sin recargar.
8. `upsert` CSS desde la página devuelve `ack` en menos de 1 s y no duplica.
9. `upsert` JS con `world: "MAIN"` se rechaza si `agentMainWorld` está apagado.
10. Con `agentWrites` apagado, `upsert` CSS/DOM devuelve error y no escribe.
11. Con `agentScriptWrites` apagado, `upsert` JS devuelve error y no escribe.
12. Sin "Permitir scripts de usuario", CSS y DOM funcionan y JS muestra el aviso.
13. Exportar, borrar todo, importar: quedan los mismos cambios, ids y estados.
14. Un cambio inválido (sin título, CSS vacío, op desconocida, JS de 300 KB) se
    rechaza y no se escribe.
15. La extensión no genera requests de red (verificado en DevTools).
16. `node --test` pasa. `node scripts/check.mjs` pasa. El smoke de Chrome pasa.

## 14. Instalación y prerrequisitos

1. `chrome://extensions` → Modo de desarrollador → Cargar descomprimida →
   carpeta `pagefix`.
2. Abrir el panel. Chrome pide confirmar el permiso de todos los sitios.
3. Para reglas JS: detalles de la extensión → **Permitir scripts de usuario**.
   El panel detecta si falta y muestra el aviso.

Los cambios viven en el perfil de Chrome. Para backup o para otra máquina:
Exportar / Importar.
