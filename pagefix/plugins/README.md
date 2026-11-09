# Plugins de PageFix

Un plugin es una carpeta con un CSS y un JS que se cargan en un sitio cuando el
interruptor del panel está prendido. Corre como content script inyectado con
`chrome.scripting`, no como regla JS de usuario: **no necesita el permiso
"Permitir scripts de usuario"**.

## Contrato

| Campo | Obligatorio | Qué es |
|---|---|---|
| `id` | Sí | Nombre de la carpeta y clave del interruptor. |
| `name` | Sí | Título que muestra el panel. |
| `description` | Sí | Una línea que explica qué hace. |
| `host` | Sí | Dominio donde corre, sin `www`. |
| `includeSubdomains` | No | `true` si también corre en subdominios. |
| `pathPrefix` | No | Ruta mínima, por ejemplo `/watch`. Sin valor corre en todo el host. |
| `style` | Sí | Archivo CSS dentro de la carpeta. |
| `script` | Sí | Archivo JS dentro de la carpeta. |

El catálogo vive en `plugins/registry.js`. El loader es
`content/plugins.js` y se declara en el manifest para los hosts con plugin.

## Cómo agregar uno

1. Creá `plugins/<id>/style.css` y `plugins/<id>/script.js`.
2. Agregá la entrada al array de `plugins/registry.js`.
3. Agregá el host a `matches` del content script `content/plugins.js` en
   `manifest.json`, si todavía no está.
4. Corré `node --test` y `node scripts/check.mjs`.

El JS se ejecuta una vez por carga de página, en el mundo aislado de la
extensión. Tiene acceso al DOM y a `localStorage` del sitio, y no a las
variables del sitio. Si el plugin necesita sobrevivir a la navegación SPA, se
encarga él mismo.

El CSS se inserta con `origin: "USER"`: gana ante una regla del sitio de igual
especificidad.

## Estado

`chrome.storage.local["pagefix:plugins"]` guarda un objeto con el interruptor de
cada plugin:

```json
{ "youtube-cine": true }
```

Si la clave falta, el plugin está prendido. El panel escribe `false` para
apagarlo. Sin recargar la pestaña, el cambio no se nota: el CSS y el JS ya
inyectados no se retiran.

## Plugins incluidos

| Plugin | Host | Qué hace |
|---|---|---|
| [`youtube-cine`](youtube-cine/README.md) | `youtube.com/watch` | Oscurece todo lo que rodea al video. |
