# MODE:2 — Red y sincronización

> **Fuente**: `game.7LCERBLR.js` (mismo bundle que MODE:1).
> **Alcance**: todo lo recopilado y construido para MODE:2 — la capa de red
> (transporte, salas, mensajes, autoridad, resiliencia), el jugador de red con su
> interpolación y el snapshot de posición/apuntado.
> El modelado, el apuntado local y los enemigos están en MODE:1.

---

## 0. Resumen

No hay servidor de juego: es **P2P con un nodo autoritativo** ("host"). Un peer
simula el mundo, lleva la tabla de puntos y el reloj, valida el daño y reenvía a
los demás. El resto publica su estado 20 veces por segundo. La señalización usa
el servicio público de **PeerJS** + STUN/TURN. Si el host cae, otro peer hereda
la autoridad (migración por generaciones).

```
   señalización (PeerJS cloud)  →  "hola, conectemos"
   host ◄── DataConnection ──► peer A ◄──► peer B     (malla directa opcional)
     │ simula mundo, puntos, reloj, valida daño
     └── si cae → migración: otro peer toma la autoridad (gen+1)
```

| Rol | Símbolo | @índice | Qué es |
|---|---|---|---|
| Clase de red | `Fi` | 217787 | transporte, salas, mensajes, malla, moderación |
| Guard de transporte | `Hs` | 215363 | rate-limit por peer + strikes |
| Jugador de red | `Vi` | 205425 | entidad remota (modelo + interpolación) |
| Filtro de host | `me` | 268716 | solo deja pasar mensajes del host |

---

## 1. Transporte

- **PeerJS 1.5.4** (CDN). Cada peer abre un `Peer` cuyo ID es `Re + código`, con
  `Re = "doodledistrict-"` (o `"doodledev-"`).
- **NAT traversal**: STUN de Google (`stun.l.google.com:19302`, `stun1…`) y
  Cloudflare, más TURN de `openrelay.metered.ca` (puertos 80/443/tcp) con
  credenciales públicas. Si el directo falla, el tráfico pasa por el TURN.
- **Timeouts**: knock `14 s`; apertura de peer `12 s`; pedido de inicio `6 s`.
- `Fi` guarda: `conns`, `isHost`, `hostId`, `code`, `token`, `blocked`, `roster`,
  `direct`/`fast` (malla), `pending`, `linkTries`, `rtt` y `stats {sent, recv}`.

## 2. Identidad y salas

- **Nombre**: `localStorage doodle_name` o `doodleNN` aleatorio.
- **Versión de protocolo** `Qt = 4`: si no coincide, se rechaza la entrada
  (mensaje `refused`).
- **Código de sala privada**: 5 caracteres de `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`.
  El host reclama un **alias** estable (`claimAlias` @228033: abre un segundo Peer
  con el mismo código para que lo encuentren aunque cambie el host real).
- **Salas públicas**: el host ocupa el primer slot libre `PUB+0 … PUB+23`
  (`la = 24`). La búsqueda escanea esa lista en tandas de 24 cada 220 ms.
- **Generaciones**: al unirse se prueban `código, código-1 … código-5` (`Qr`),
  porque tras una migración el nuevo host atiende con la generación siguiente.
- Límite: 10 jugadores.

## 3. Entrar a una sala

1. `join(código)` (@228434): abre un Peer propio y tantea candidatos en paralelo
   (`_knockAny`); gana el primero que responde y se cierran los demás.
2. El host valida en `_incoming` (@8498): metadatos correctos, código correcto si
   la sala es privada, versión igual y peer no bloqueado; si algo falla →
   `refused {reason}` y cierre.
3. El peer "adopta" al host (`_adopt` @15524): guarda `hostId`, marca `connected`;
   si el host es viejo (`v < 2`) entra en modo `legacyHost`.
4. El host suma al nuevo al roster y reemite `lobby` a todos.

## 4. Lobby y roster

- El host emite **`lobby`** con `{players:[{id,name,v}], hostId, isPublic, map,
  shown, next, gen}` cada vez que cambia algo (`Ze` @267592).
- Cada peer: filtra bloqueados, guarda `F.players` y `F.order`, y elige el
  **heredero** `F.next` con `B0()` (@267782): el de más enlaces, luego mejor RTT,
  luego orden de llegada.
- Sincroniza entidades: crea (`Aa`) o destruye (`Gs`) jugadores de red según el roster.

## 5. Inicio de partida y entrada sobre la marcha

- Un peer pide iniciar: **`startreq`** → el host (`lo` @297074) limpia puntos,
  **reparte puntos de aparición al azar**, emite **`start {spawns, map}`** y arranca.
- Si llega cuando ya empezó, recibe **`start` en modo `late`**: punto de aparición
  lejano, mapa, objetos rompibles ya rotos y estado de props.
- Si el host está ocupado responde **`startack {why}`**; si nadie contesta en
  `6 s`, el peer avisa "no answer from the host".
- Al entrar: 2 s de protección de aparición y mensaje con las reglas.

## 6. Estado durante la partida

- **`ps`** cada **0.05 s (20 Hz)** por el canal "fast": el snapshot `ta()` (§9)
  con posición, apuntado, arma, flags, vida, velocidad y gancho, redondeado a 2
  decimales.
- **`shots`**: posiciones de trazadoras para reproducirlas en las demás pantallas.
- Cada 5 s, los peers envían **`stat {rtt}`** para que el host mida el enlace.
- Un peer sin mensajes durante `9 s` se descarta ("lost connection").

## 7. Jugador de red `Vi` (@205425)

Modelo = el mismo `Os` de MODE:1 §4 con una plantilla fija:

```js
T = { weapon:"rifle", scale:1, hat:"cap", build:{ bodyW:1, headS:1, limbR:0.033 } }
body = { pos:(0,−50,0), vel, halfW:0.35, height:1.75, onGround:true }
mat   = gt({ ink, shadeScale:0, shadeBias:1 })          // cuerpo
solid = gt({ ink:BLACK, fill:true, side:DoubleSide })   // contorno
hit   = qi                                              // tabla de hitboxes (§8)
hitSpheres = qi.map(() => new Vector3)
tagG  = Group en root.y = 2.25 con plano 0.5×0.28 → nombre flotante
```

- **Posición por frame** (`Vi.update`): `eye = (pos.x, pos.y + (crouch?0.88:1.60), pos.z)`,
  `center = (pos.x, pos.y + height·0.55, pos.z)`, `forward/right` desde yaw/pitch.
  `root.position.copy(body.pos)` y **`root.rotation.y = yaw + π`** (el modelo mira
  a +Z; el forward del jugador es −Z).
- **Interpolación de red**: `push(sample)` guarda `snapA/snapB`; `update` interpola
  con **80 ms de buffering**, extrapola por `vel` (tope 0.35 s) y **teleporta si
  quedó a más de 6 m** (`distanceToSquared > 36`). Suavizado exponencial `1 − e^(−22·dt)`.
- **Hitboxes en pose**: tras `_animate()`, `hitSpheres[i]` se recalculan desde
  `parts[hit[i][0]].matrixWorld`.
- **Muerte**: `ragdoll(dir, over)` desprende cabeza/brazos como `debris` con
  velocidad/rotación aleatoria y sangre; `dispose()` limpia root + cuerda + gancho.

## 8. Hitboxes de jugador y detección entre jugadores

`qi` (@204728) — tabla del jugador de red:

```js
[["head", .30], ["torso", .33], ["hips", .20],
 ["armL", .11], ["armR", .11], ["foreL", .10], ["foreR", .10],
 ["legL", .13], ["legR", .13], ["shinL", .11], ["shinR", .11]]
```

- **Balas entre jugadores** — `At.raycastPlayers(origin, dir, maxDist)` @248601:
  esfera por parte, se queda con la más cercana `{player, part, dist, point}`. Si
  el objetivo bloquea, agrega una esfera de katana de radio `0.42` en
  `center + forward·0.5`.
- **Cuerpo a cuerpo** — `At.playersInArc(origin, dir, dist, cosAngle)` para
  katana/lunge.
- **Proyectiles** — `_segHitsPlayer(a, b, target, radius)` @55403: cápsula de radio
  `0.5` (o `0.9` si explota); resuelve bloqueo/parry.
- **Daño recibido** — `pdmg` pasa por rate-limit (`O0`) antes de `takeDamage`.
- `At.canHurt(x) = partidaEnRed && x !== jugadorLocal`.

## 9. Snapshot `ta` (@204872)

Formato plano, decimales a 2 (lo que viaja en `ps`):

```js
[x, y, z, yaw, pitch, weaponIndex, flags, hp, velX, velY, velZ]   (+ hookX,hookY,hookZ si hay gancho)
```

`flags`:

| bit | 1 | 2 | 4 | 8 | 16 | 32 | 64 | 128 | 256 | 512 | 1024 | 2048 | 4096 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| valor | 1 | 2 | 4 | 8 | 16 | 32 | 64 | 128 | 256 | 512 | 1024 | 2048 | 4096 |
| significa | crouch | slide | blocking | aiming | grounded | firing | alive | grappling | parry | idle | untouched | away | shield |

`Vi.push(sample)` reconstruye `pos/yaw/pitch/weapon` y los estados desde esos bits.

## 10. Daño, muertes y puntos

1. El atacante detecta el impacto y envía **`pdmg {from, crit, amount, src}`** al
   agraviado.
2. El agraviado lo pasa por un **rate-limiter** (`O0`: tabla por arma + tope global
   ~560/s) y recién ahí aplica el daño. Evita muerte instantánea por paquetes.
3. Al morir, emite **`pdead {killer, dir, over, how, crit}`**: todos muestran
   ragdoll + línea de kill. El asesino suma local; **el host es la autoridad**:
   actualiza la tabla (`Sa` @265318), la reemite como `score` (que pisa la copia
   local) y publica el feed (`feed`).
4. Caerse del mapa descuenta un punto (`fell`, lo aplica el host).
5. Fin: al alcanzar **20 bajas** o al agotarse **10 minutos**, el host emite
   **`end`** con el ganador y se muestra la tabla.

## 11. Reloj e inactividad

- El host emite **`clock {left, on}`**; los peers solo lo muestran.
- Inactividad (`U0` @278040): a los **30 s** se marca "idle", a los **130 s** se
  avisa, y a los **150 s** se expulsa (`kick {reason}`). Si todos están idle, el
  host cierra la sala.

## 12. Malla directa entre peers

- Además de la estrella (todos ↔ host), cada peer abre **DataConnections entre sí**
  (`_linkTo`); el host elige los mejores enlaces por cantidad y RTT.
- `sendFast` manda el estado por esos enlaces directos con **número de secuencia**
  (descarta duplicados/viejos); el host reenvía (`relay`/`fwd`).
- Hosts viejos (`v < 2`) quedan en modo `legacy`: todo pasa por el host.

## 13. Anti-abuso y moderación

- `Hs` (@215363): tope de mensajes por segundo por peer + contador de "strikes".
- `O0` / `I0`: rate-limit de daño y de eventos (muertes, etc.).
- `validate` / `onViolation`: hooks para descartar conexiones inválidas.
- Versión obligatoria, códigos de sala, lista de bloqueados, expulsión con motivo
  (`kick`) y bloqueo local de peers.

## 14. Migración de autoridad

1. Si el host deja de responder (`9 s`), un peer intenta **tomar la autoridad** con
   `gen+1` (`D0` @270059, ventana de hasta `45 s`); si no lo logra, se une a las
   generaciones siguientes.
2. El nuevo host reclama el alias del código anterior y los demás vuelven solos.
3. La tabla de puntos y el orden viajan con `F.gen`/`F.order`/`F.token`, así la
   partida continúa sin perder datos.

## 15. Constantes y mensajes

`20 bajas` para ganar · `10 min` de partida · reaparición `2.5 s` con `2 s` de
protección · estado a `20 Hz` · timeout `9 s` · inactividad `150 s` · 10
jugadores · 24 salas públicas.

| Mensaje | Dirección | Contenido |
|---|---|---|
| `ps` | todos→todos (fast) | snapshot `ta()` a 20 Hz |
| `shots` | todos→todos (fast) | trazadoras |
| `pdmg` | atacante→agraviado | `{from, crit, amount, src}` |
| `pdead` | agraviado→todos | `{killer, dir, over, how, crit}` |
| `lobby` | host→todos | roster + mapa + gen + heredero |
| `start` | host→todos | puntos de aparición, mapa, late-join |
| `startreq` / `startack` | peer→host / host→peer | pedir / responder inicio |
| `score` | host→todos | tabla `{id, name, kills, deaths}` |
| `clock` | host→todos | tiempo restante |
| `end` / `backtolobby` | host→todos | ganador / volver al lobby |
| `feed` | host→todos | texto del killfeed |
| `fell` | peer→host | caída al vacío (−1) |
| `take` / `taken` | peer→host→todos | recoger objetos |
| `pickup` | host→todos | aparición de objetos |
| `nade` / `brk` / `parry` / `cut` | todos→todos | granada, rompibles, katana |
| `pk` / `pr` | todos→todos | props físicos |
| `stat` | peer→host | `{links, rtt}` |
| `kick` / `refused` | host→peer | expulsión / rechazo con motivo |
| `leave` | cualquiera→todos | "me fui" |
| `peerblocked` | host→todos | propagación de bloqueos (visto; handler no inspeccionado a fondo) |

## 16. Notas de fidelidad

- Índices y nombres corresponden al bundle con hash `7LCERBLR`; si el sitio
  republica, cambian.
- `peerblocked` lo vi emitirse pero no le tracé el handler completo.
- Los sonidos/música de eventos de red quedan fuera de este documento.
- El modelado del jugador local, cámara/apuntado, enemigos y apariciones están en MODE:1.
