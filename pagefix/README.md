# PageFix

Extensión de Chrome (MV3) que guarda cambios por sitio y los vuelve a aplicar en
cada visita. Un cambio puede ser CSS, una operación DOM o un script JS. Cada
cambio tiene nombre, interruptor y orden. Se administra desde un panel lateral.

El agente puede crear cambios desde la pestaña abierta con `window.postMessage`.
No hace falta servidor, API key ni cuenta.

## Qué hace

| Tipo | Ejemplo | Se aplica |
|---|---|---|
| CSS | Ocultar la columna de tendencias de X. | Al instante y en cada carga. |
| DOM | Borrar el banner de cookies o cambiar un texto. | Al instante y en cada carga. |
| JS | Poner el foco en el buscador al entrar. | En la próxima carga. |
| Plugin | Modo cine en YouTube. | Al cargar el sitio, si el interruptor está prendido. |

Los cambios viven en `chrome.storage.local`. No hay requests de red, telemetría
ni sincronización en la nube.

## Instalación

1. Abrí `chrome://extensions`.
2. Encendé **Modo de desarrollador**.
3. Entrá a **Cargar descomprimida** y elegí la carpeta `pagefix`.
4. Abrí el panel con el ícono de PageFix.

### Permitir scripts de usuario

Chrome 138 o posterior exige un interruptor por extensión para ejecutar reglas
JS:

1. En `chrome://extensions`, abrí **Detalles** de PageFix.
2. Encendé **Permitir scripts de usuario**.
3. Si el panel ya estaba abierto, recargalo.

Sin ese interruptor, CSS y DOM siguen funcionando. El panel muestra el aviso y
las reglas JS no se registran.

## Uso

El panel se abre al tocar el ícono de la extensión. Arriba aparece el sitio de la
pestaña activa y un selector con todos los sitios que tienen cambios.

| Acción | Qué hace |
|---|---|
| **Nuevo cambio** | Abre el editor. El host es el de la pestaña activa. |
| **Interruptor** | Prende o apaga un cambio sin borrarlo. |
| **Arrastrar** | Cambia el orden. Un cambio posterior gana ante un empate de CSS. |
| **Recargar** | Recarga la pestaña activa. Hace falta para JS y para deshacer `remove`/`move`. |
| **Pausar** | Apaga todos los cambios de ese sitio hasta que la vuelvas a tocar. |
| **Restablecer sitio** | Manda a la papelera todos los cambios del host. |
| **Papelera** | Restaura o borra definitivamente. Conserva 30 días o 100 cambios. |
| **Exportar / Importar** | Respaldo JSON con cambios y ajustes. |

### Editor CSS

Se aplica tal como se escribe. Para ganarle al sitio, casi siempre hace falta
`!important`. **Probar en esta pestaña** aplica el CSS sin guardarlo; **Quitar
prueba** lo saca.

### Editor DOM

Una lista de operaciones de un conjunto cerrado. No hay HTML arbitrario.

| Op | Qué hace |
|---|---|
| `hide` | Oculta todos los nodos que matchean. |
| `remove` | Quita los nodos del DOM. |
| `setText` | Cambia el `textContent`. |
| `setAttr` / `removeAttr` | Setea o borra un atributo. |
| `addClass` / `removeClass` | Agrega o quita una clase. |
| `insertText` | Inserta texto antes, después, al principio o al final. |
| `move` | Mueve el primer nodo que matchea al destino. |

`hide`, `setText`, los atributos, las clases e `insertText` se deshacen en vivo
al apagar el cambio. `remove` y `move` necesitan recargar: un nodo borrado no se
reconstruye.

**Probar selectores** muestra cuántos elementos matchean cada selector en la
pestaña activa.

### Editor JS

- **USER_SCRIPT** (recomendado): mundo aislado, sin APIs de la extensión y sin
  acceso a las variables del sitio.
- **MAIN**: ve el JS del sitio y el sitio puede ver el script. El CSP de la
  página puede bloquearlo.

**Ejecutar una vez** corre el código en la pestaña sin guardarlo. **Guardar**
registra la regla para la próxima carga.

## Plugins

Un plugin es una función empaquetada para un sitio: su propio CSS y JS, con un
interruptor en el panel. No ocupa la lista de cambios, no gasta el cupo del
agente y no necesita **Permitir scripts de usuario**.

| Plugin | Dónde | Qué hace |
|---|---|---|
| Modo cine en YouTube | `youtube.com/watch` | Oscurece todo lo que rodea al video. Botón flotante y `Shift+D`. |

El interruptor aparece en el panel cuando la pestaña activa es del sitio del
plugin. Apagarlo pide recargar la pestaña.

Para crear uno nuevo, mirá [`plugins/README.md`](plugins/README.md).

## OpenCode

El botón **OpenCode** del panel abre la GUI web oficial dentro del panel lateral.
PageFix no dibuja una interfaz propia: embebe la que sirve `opencode serve`,
igual que la extensión de VS Code. Arriba queda una barra mínima para volver y
para configurar la conexión.

La API de OpenCode pide Basic auth, así que la vista necesita el token del
servicio:

1. Abrí `%USERPROFILE%\.config\opencode\service.json` y copiá el valor de
   `password`.
2. En el panel, tocá **OpenCode**, pegá el token y tocá **Conectar**.

PageFix prueba `/api/info` en `4098`, `4096`, `4097`, `4099` y `4100`. Si pegás
una URL con `?auth_token=`, extrae el token solo.

La URL y el token se guardan en `chrome.storage.local["pagefix:opencode"]`, solo
en esta máquina. La vista necesita `host_permissions` sobre `http://*/*`, que la
extensión ya tiene.

El botón de clip de la barra copia `[título](url)` de la pestaña activa. Después
se pega en el chat con `Ctrl+V`. No se puede escribir dentro del iframe: la GUI
es otro origen y no expone una API para insertar texto.

## Integración con el agente

El agente prueba el cambio en vivo y, si el usuario lo quiere conservar, lo
guarda desde la misma página:

```js
window.postMessage({
  __pagefix: 1,
  requestId: "r-8f2c",
  op: "upsert",
  change: {
    title: "Foco en el buscador",
    type: "js",
    code: "document.querySelector('input[type=search]')?.focus()",
    world: "USER_SCRIPT",
    runAt: "document_idle",
    pathPrefix: null,
    note: "Pedido por el usuario."
  }
}, "*");
```

La respuesta repite el `requestId`:

```js
{
  __pagefix: 1,
  requestId: "r-8f2c",
  ok: true,
  result: {
    id: "c_01J9Z8K4",
    created: true,
    host: "x.com",
    type: "js",
    appliesOn: "next-load"
  }
}
```

| Op | Qué hace |
|---|---|
| `ping` | Devuelve `{version, host, jsAvailable, canWrite, canWriteJs, canMain}`. |
| `list` | Devuelve los cambios del host, sin el código completo. |
| `upsert` | Crea o actualiza un cambio del host actual. Deduplica por contenido. |
| `setEnabled` | Prende o apaga un cambio del host actual. |

Reglas del puente:

- El host se fuerza al de la página. `includeSubdomains` se fuerza a `false`.
- `world: "MAIN"` solo se acepta con el ajuste **Permitir que el agente cree
  reglas JS en MAIN**.
- Máximo 10 escrituras por minuto por pestaña.
- Los ajustes **Permitir que el agente guarde CSS y DOM** y **Permitir que el
  agente guarde reglas JS** pueden bloquear la escritura.
- Un `ack` confirma que el dato se guardó. No confirma que el sitio se vea bien:
  para eso hay que recargar y mirar.
- Si no llega respuesta en 2 segundos, la extensión no está instalada,
  deshabilitada o el content script no está en esa página.

Para CSS y DOM el cambio queda aplicado al guardar. Para JS se aplica en la
próxima carga.

## Permisos

```json
"permissions": ["storage", "sidePanel", "userScripts", "scripting"],
"host_permissions": ["http://*/*", "https://*/*"],
"minimum_chrome_version": "138"
```

| Permiso | Para qué |
|---|---|
| `storage` | Guardar cambios, ajustes y papelera. |
| `sidePanel` | La interfaz. |
| `userScripts` | Registrar reglas JS sin `eval`. |
| `scripting` | Inyectar el CSS y el JS de cada plugin. |
| `host_permissions` | Inyectar el content script y correr las reglas JS. |

No se piden `tabs`, `scripting`, `webNavigation` ni `unlimitedStorage`. El
content script solo acepta mensajes para su propio host: una página no puede
leer ni escribir cambios de otro sitio.

El código JS y el export se guardan en texto plano. No pongas secretos ahí.

## Límites conocidos

- Si el sitio cambia su HTML, el selector deja de matchear. No hay detección de
  selectores muertos.
- Puede haber un parpadeo de milisegundos antes de que se lea el storage.
- No atraviesa iframes ni shadow roots cerrados.
- Las reglas JS con `pathPrefix` siguen corriendo después de una navegación SPA.
- Apagar un JS no revierte lo que ya hizo: hay que recargar.
- Al actualizar la extensión hay que recargar las pestañas abiertas.
- Solo Chrome y Edge 138 o posterior.

## Pruebas

```powershell
cd pagefix
node --test
node scripts/check.mjs
node scripts/smoke.mjs
```

- `node --test`: 29 pruebas de validación, almacenamiento, papelera, import/export,
  user scripts y plugins.
- `node scripts/check.mjs`: revisa el manifest y los archivos que referencia.
- `node scripts/smoke.mjs`: abre Chrome real con un perfil nuevo, carga la
  extensión, enciende **Permitir scripts de usuario**, y prueba CSS, DOM, JS,
  recarga, apagado, el puente del agente y el panel.

## Estructura

```
pagefix/
  manifest.json
  background.js          service worker: storage, cola, badge, puente,
                         registro de user scripts
  content/boot.js        document_start: CSS, DOM, toast, puente
  content/plugins.js     document_idle: pide inyectar los plugins prendidos
  lib/rules.js           validación, host, rutas, fingerprint, user scripts
  lib/store.js           estado, cola de escritura, papelera, import/export
  panel/                 panel lateral (HTML, CSS, JS)
  plugins/registry.js    catálogo de plugins
  plugins/youtube-cine/  modo cine: oscurece alrededor del video
  icons/                 16, 32, 48, 128
  test/                  node:test, sin dependencias
  scripts/check.mjs      manifest y archivos
  scripts/smoke.mjs      Chrome real
  scripts/make-icons.mjs generador de íconos
  SPEC.md                spec completa
```
