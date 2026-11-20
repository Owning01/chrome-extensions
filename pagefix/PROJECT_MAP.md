# PageFix — mapa

Extensión Chrome MV3 que guarda cambios CSS, DOM y JS por sitio y los vuelve a
aplicar en cada visita. El agente los crea desde la pestaña con `postMessage`; la
persona los controla desde un panel lateral.

## Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | MV3 0.1.0. Permisos: `storage`, `sidePanel`, `userScripts`, `scripting`. `host_permissions`: `http://*/*`, `https://*/*`. Mínimo Chrome 138. |
| `background.js` | Service worker: cola de escritura, badge, mensajes del panel y del content script, puente `pf:bridge`, registro de user scripts (`chrome.userScripts`), pausas. |
| `content/boot.js` | `document_start` en todas las páginas: `<style>` por sitio, ops DOM con diario de deshacer, `MutationObserver`, toast, puente `postMessage`, reaplicación en SPA. |
| `content/plugins.js` | `document_idle` en los hosts con plugin: lee el interruptor y pide al service worker que inyecte CSS y JS. |
| `plugins/registry.js` | Catálogo de plugins. UMD; también corre en Node. |
| `plugins/youtube-cine/` | Modo cine: oscurece todo menos el video en `/watch`. |
| `lib/rules.js` | Validación y normalización, match de host/ruta, fingerprint, generación de CSS y de user scripts, `publicChange`, `exportState`. UMD; también corre en Node. |
| `lib/store.js` | Estado, cola serializada, papelera (30 días/100), import/export, `importJson`. |
| `panel/` | Panel lateral: lista, editor CSS/DOM/JS, probar, ajustes, papelera, import/export. |
| `panel/opencode-panel.js` | Vista de OpenCode dentro del panel: iframe a la GUI oficial, detección, token y copia del link de la pestaña activa. |
| `icons/` | 16, 32, 48, 128. Generados por `scripts/make-icons.mjs`. |
| `test/rules.test.mjs` | 15 casos: validación, match, CSS, JS, user scripts, estado. |
| `test/store.test.mjs` | 9 casos: upsert, papelera, pausas, orden, import, cola. |
| `test/plugins.test.mjs` | 5 casos: catálogo, archivos, host, ruta. |
| `scripts/check.mjs` | Manifest y archivos referenciados. |
| `scripts/smoke.mjs` | Chrome real: carga la extensión, enciende el toggle de user scripts, prueba CSS/DOM/JS/recarga/puente/panel. |
| `README.md` | Instalación, uso, protocolo del agente, pruebas. |
| `SPEC.md` | Spec aprobada. |

## Decisiones clave

- **Un cambio apunta a un solo host.** `includeSubdomains` es opt-in. El puente
  siempre lo fuerza a `false`.
- **CSS** se arma en un único `<style>` en `document_start` con un comentario por
  cambio. `storage.onChanged` lo rearma en todas las pestañas sin recargar.
- **DOM** usa un conjunto cerrado de ops (`hide`, `remove`, `setText`,
  `setAttr`, `removeAttr`, `addClass`, `removeClass`, `insertText`, `move`). Los
  reversibles se deshacen en vivo; `remove` y `move` piden recargar.
- **JS** se registra con `chrome.userScripts`, una regla por cambio, con guarda de
  `pathPrefix`. Por defecto `USER_SCRIPT`; `MAIN` requiere el ajuste
  `agentMainWorld` o el panel. Se aplica en la próxima carga.
- **Chrome 138+** exige **Permitir scripts de usuario** por extensión. Si falta,
  `chrome.userScripts` no existe: CSS y DOM siguen andando y el panel avisa.
- **El puente** es `window.postMessage({__pagefix:1, requestId, op, ...})`. El
  content script lo reenvía al service worker; el host sale de `sender.tab.url`.
  Ops: `ping`, `list`, `upsert`, `setEnabled`. Tope: 10 escrituras/minuto/pestaña.
- **Sin red:** no hay requests, telemetría ni nube. Todo vive en
  `chrome.storage.local`, clave `pagefix:v1`.
- **Escrituras serializadas:** todas pasan por una cola en `lib/store.js`; dos
  pestañas no pisan el mismo objeto.
- **Papelera:** borrar mueve a `trash`; se poda a 30 días o 100 entradas.
- **Plugins** son módulos nativos: `plugins/registry.js` los declara, el loader
  pide al service worker y este inyecta con `chrome.scripting`. No pasan por
  `chrome.userScripts`, así que no dependen del toggle de Chrome. Estado aparte
  en `chrome.storage.local["pagefix:plugins"]`.
- **OpenCode** se embebe, no se reimplementa: `panel/opencode-panel.js` muestra la
  GUI oficial en un iframe dentro del panel lateral. Sin CORS ni proxy, porque la
  GUI y la API comparten origen. La API pide Basic auth: la vista guarda
  `{url, token}` en `chrome.storage.local["pagefix:opencode"]` y carga la GUI con
  `?auth_token=base64("opencode:<token>")`. En Chrome no se puede lanzar el
  proceso, así que si no hay servidor se muestra el comando.
- **Link de la página:** el botón de clip lee la pestaña activa con
  `chrome.tabs.query` (funciona por `host_permissions`, sin permiso `tabs`) y
  copia `[título](url)`. No se puede insertar en el iframe: es otro origen.
- **Paleta:** los colores del panel salen de las variables `--v2` de OpenCode
  (grey, blue, red, green). Claro y oscuro siguen `prefers-color-scheme`.
- **Sin bundler:** JS clásico y UMD, igual que el resto del repo.

## Storage

`chrome.storage.local["pagefix:v1"]`:

```json
{
  "version": 1,
  "settings": {
    "globalPause": false,
    "agentWrites": true,
    "agentScriptWrites": true,
    "agentMainWorld": false
  },
  "pausedHosts": [],
  "changes": [],
  "trash": []
}
```

Un cambio: `id`, `title`, `type`, `enabled`, `host`, `includeSubdomains`,
`pathPrefix`, `source`, `note`, `createdAt`, `updatedAt` + payload (`css`, `ops` o
`code`/`world`/`runAt`). Límites: título 80, CSS 100 000, JS 200 000, nota 500,
50 ops.

## Comandos

- Tests: `node --test` (29).
- Manifest: `node scripts/check.mjs`.
- Chrome real: `node scripts/smoke.mjs`.
- Íconos: `node scripts/make-icons.mjs`.

## Trampas conocidas

- `chrome.userScripts` no existe si el toggle por extensión está apagado. No
  alcanza con el permiso del manifest.
- Los user scripts se borran al actualizar la extensión; el service worker los
  vuelve a registrar solo.
- Al recargar la extensión, los content scripts de pestañas abiertas quedan
  huérfanos: hay que recargar esas pestañas.
- El smoke usa un perfil nuevo y enciende el toggle con
  `chrome.developerPrivate.updateExtensionConfiguration({userScriptsAccess:true})`
  desde `chrome://extensions`.
- `www.` no es un host válido delante de una IP. `jsMatches` no agrega
  `www.127.0.0.1` (bug encontrado por el smoke).
- `window.confirm`/`window.prompt` no son confiables en el panel lateral: los
  diálogos son `<dialog>` propios.
- YouTube exige Trusted Types: `innerHTML` lanza error. El icono del plugin se
  arma con `createElementNS`.
- YouTube pisa `background` de un `div` con una regla propia. En el CSS del plugin
  el color va como `background-color: #000 !important`, si no los paneles quedan
  transparentes.
- Cambiar `manifest.json` no recarga la extensión. Hay que tocar **Recargar** en
  `chrome://extensions` o reiniciar Chrome; el content script nuevo no aparece
  solo.
