# doodle-boteim

Asistencia de puntería + triggerbot + ESP para
https://doodleshooter.vercel.app

Es un juego 100% client-side: corriendo el mirror en `127.0.0.1` el propio juego
expone su API de debug (`window.__game`) y este script la usa. No hay inyección
de memoria ni nada raro: es JS corriendo en la página.

## Correr

Doble click a `serve.cmd` → se abre `http://127.0.0.1:8765/` → **START**.

- Teclas: `V` aim on/off · `B` ESP on/off · `N` autofire on/off · `J` god mode
  on/off · `H` auto-search on/off · `Y` auto-ADS on/off · `K` strafe on/off ·
  `L` no-pause on/off · `U` revive on/off · `I` munición on/off · `O` todo off/on ·
  `M` HUD (`flash` → `on` → `off`)
- Botón flotante `boteim ON/OFF` (abajo a la derecha): lo mismo que `O`. Con el
  mouse capturado por el juego usá la tecla.
- El script se carga solo (`web/index.html` referencia `web/boteim.js`).
- Debug en vivo: `window.__boteim.state()` en la consola.

### Config

Todo en `web/boteim.js`, bloque `CFG` al inicio:

| opción        | default | qué hace |
|---------------|---------|----------|
| `fovDeg`      | 18      | cono de enganche alrededor del crosshair |
| `maxDist`     | 150     | distancia máxima de enganche |
| `smooth`      | 20      | suavizado (1/s); 0 = lock instantáneo |
| `maxTurnDeg`  | 0       | tope de giro por frame (0 = sin tope) |
| `fireConeDeg` | 1.2     | ángulo crosshair-objetivo para disparar |
| `smartCone`   | true    | agranda el cono de disparo según el spread real del arma (tope 2.5°) |
| `wallCheck`   | true    | usa el LOS del juego (no apunta a través de paredes) |
| `headAim`     | true    | apunta a la cabeza cuando el modelo la tiene |
| `priority`    | `angle` | cómo elige entre varios enemigos (ver abajo) |
| `stickiness`  | 0.6     | 0..1; alto = mantiene el objetivo actual aunque otro esté un poco mejor |
| `arrows`      | true    | flechas en el borde hacia enemigos fuera de vista |
| `targetPlayers` | true | apunta a jugadores remotos en multijugador (FFA) |
| `espPlayers`  | true    | muestra ESP de jugadores remotos en multijugador |
| `god`         | false   | invulnerable: anula el daño y la muerte (solo/FFA) |
| `infAmmo`     | true    | reserva infinita: recargás normal pero nunca te quedás sin balas |
| `noPause`     | true    | cambiar de pestaña no abre el menú de pausa |
| `revive`      | true    | al morir en FFA, revive solo al terminar la cuenta atrás |
| `autosearch`  | true    | sin objetivo en el cono, gira solo hacia el mejor candidato |
| `autoAds`     | true    | mantiene click derecho (ADS) mientras hay objetivo |
| `move`        | true    | strafe lateral + salto continuo mientras hay objetivo |
| `strafeTime`  | 0.9     | segundos antes de cambiar de lado (con variación aleatoria) |
| `jumpTime`    | 1.1     | segundos entre saltos (con variación aleatoria) |
| `keepDist`    | 14      | distancia ideal al objetivo (avanza/retrocede fuera de rango) |
| `hud`         | `flash` | `flash` (3s al tocar algo) · `on` (siempre) · `off` (nunca) |
| `hudTimeout`  | 3       | segundos del modo `flash` |
| `autofire`    | true    | dispara al enganchar |
| `autoReload`  | true    | recarga sola al vaciar el cargador |
| `keys`        | V/B/N/J/H/Y/K/L/U/I/O/M | aim / ESP / autofire / god / search / ADS / strafe / no-pause / revive / munición / todo / HUD |

### Multi-enemigo

Con varios enemigos vivos el script elige **uno** por frame (nunca reparte el
aim entre dos):

- `priority: "angle"` (default): el más cercano al crosshair.
- `"threat"`: prioriza a los que te están viendo (`e.los`) o apuntando.
- `"dist"`: el más cercano en distancia.
- `"hp"`: el de menos vida (para terminar bajas).

`stickiness` evita el baile entre dos enemigos a ángulos parecidos: el objetivo
actual recibe un bonus y sólo se cambia si otro es claramente mejor. Los que
quedan fuera de vista se marcan con **flecha + distancia** en el borde de la
pantalla; el objetivo actual va en celeste.

## Cómo funciona (resumen)

- `window.__game` (expuesto por el juego solo en localhost) da `player`,
  `enemies`, `input`, `world`, `game`.
- El script envuelve `player.update(dt)`: elige el objetivo, chequea línea de
  visión con `world.hasLineOfSight` (la misma función que usa la IA) y gira
  `player.yaw/pitch` con suavizado exponencial.
- Autofire: escribe `input.mouseBtns.fire` respetando `fireT / pumpT / mag /
  reloading` del arma (semi-auto y auto), con pulso de `reload` al vaciar.
- ESP: canvas overlay; cajas por proyección `Vector3.project(camera)`, flechas
  en espacio de cámara (`camera.matrixWorldInverse`) para los que no están en
  vista.

## Documentación interna

- [`docs\MODE1.md`](docs/MODE1.md) — **MODE:1**: la herramienta de asistencia
  (features, teclas, config, arquitectura, selección/apuntado/disparo/ESP) y todo
  el mundo de juego que necesita: escena, modelado de personajes (jugador local y
  enemigos), cuerpo físico, animación, cámara y apuntado, hitboxes, apariciones y
  constantes.
- [`docs\MODE2.md`](docs/MODE2.md) — **MODE:2**: la capa de red y sincronización
  (transporte, salas, mensajes, autoridad, interpolación, migración), el jugador
  de red y el snapshot de posición/apuntado.
  Ambos con índices del bundle para ubicar cada parte.

## Opción: jugar en el sitio real (sin mirror) — extensión `ext/` ✅ instalada

En el sitio real el juego no expone `__game`, así que la extensión lo habilita
sola en cada visita, sin DevTools abierto:

- `ext/hook-start.js` (corre antes del parseo) inyecta `ext/page-loader.js`.
- `page-loader.js` intercepta el `<script>` del juego, lo descarga con `fetch`,
  le saca el guard de localhost (`f0&&(window.__game=` → `(window.__game=`) y
  lo ejecuta parcheado. Si el sitio actualiza el bundle y el patrón cambia,
  inserta el original sin tocar (el juego anda, solo sin API) y avisa en consola.
- `ext/inject.js` inyecta `ext/boteim-page.js` (copia de `web/boteim.js`).

Ya está instalada en tu Chrome como "boteim" (chrome://extensions → Load
unpacked, una sola vez). Si algún día la tocás: verificar que siga activada y,
tras cambiar archivos de `ext/`, pulsar el botón recargar de la tarjeta.

> Nota: se probó primero con redirección de red (declarativeNetRequest) pero el
> AdBlock la bloqueaba; el método fetch+patch no interfiere con nada.

## Troubleshooting

- **No pasa nada**: abrí la consola. El script loguea `[boteim] conectado`.
  Si nunca aparece, `window.__game` no existe → revisá que la extensión
  "boteim" siga activada en chrome://extensions.
- **Debug en vivo**: `window.__boteim.state()` → modo, objetivo actual, ángulo
  de error, prioridad, cono de disparo y si está disparando.
- **Salta entre enemigos**: subí `stickiness` (ej. 0.8) o cambiá `priority`.
- **Frena los disparos por paredes**: `wallCheck: true`; pone `false` si querés
  que apunte igual a través de cobertura.
