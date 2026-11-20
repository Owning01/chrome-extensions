# MODE:1 — Herramienta de asistencia y mundo de juego

> **Fuente**: `game.7LCERBLR.js` (bundle minificado de Doodle District, 302 KB, Three.js 0.170)
> y el código propio de la herramienta (`web/boteim.js`).
> Los `@índices` son offsets en el bundle minificado, para volver a ubicar cada cosa.
> Los nombres de clases/funciones son los del minificador; se renombran por rol.
> **Alcance**: todo lo recopilado y construido para MODE:1 — la herramienta y el
> mundo de juego que necesita (modelado de personajes, cuerpo físico, cámara y
> apuntado, hitboxes, enemigos, apariciones, constantes).
> La capa de red está en MODE:2.

---

## PARTE A — LA HERRAMIENTA

## 1. Resumen

`boteim` es un script que se inyecta en la página del juego y asiste la puntería:
elige un enemigo, gira la vista hacia él y dispara. Todo con la API interna que el
propio juego expone (`window.__game`), sin tocar memoria ni el binario.

```
player.update(dt)                       ← el juego llama esto cada frame
  └── tick(dt)                          ← lo envuelve la herramienta (antes del original)
        ├── 1. SELECCIÓN: recorre enemigos vivos, filtra
        │      (cono, distancia, paredes) y elige uno por prioridad + memoria
        ├── 2. AIM: gira player.yaw/player.pitch con suavizado exponencial
        └── 3. TRIGGER: si el error angular < cono de disparo → mouseBtns.fire
   (en paralelo) drawEsp() en su propio requestAnimationFrame: cajas/flechas/HUD
```

### 1.1 Cómo se ejecuta

- **Espejo local**: `serve.cmd` sirve `web/` en `http://127.0.0.1:8765/`; en
  `127.0.0.1` el juego expone `window.__game` y `index.html` carga `boteim.js`.
- **Sitio real**: la extensión `ext/` intercepta el `<script>` del bundle, le
  quita el candado de exposición (`f0&&(window.__game=` → `(window.__game=`) y lo
  ejecuta parcheado; luego inyecta `boteim-page.js`.

### 1.2 Estado y API

- `window.__game` da `player`, `enemies`, `input`, `world`, `game`, `ctx`.
- `window.__boteim.state()` → modo, objetivo actual (`id`, `dist`, `errDeg`, `hp`),
  prioridad, cono de disparo, si está disparando.
- Si el script falla, restaura `player.update` original y se detiene solo.
- **Gate de estado**: `tick` solo actúa cuando la partida está en curso, sin menú,
  sin pausa y con el jugador vivo. Fuera de eso no selecciona, no gira ni dispara.

### 1.3 Configuración (`CFG` en `web/boteim.js`)

| opción | default | qué hace |
|---|---|---|
| `fovDeg` | 18 | cono de enganche alrededor del centro de pantalla |
| `maxDist` | 150 | distancia máxima de enganche |
| `smooth` | 20 | suavizado exponencial (1/s); 0 = instantáneo |
| `maxTurnDeg` | 0 | tope de giro por frame (0 = sin tope) |
| `fireConeDeg` | 1.2 | ángulo centro‑objetivo para disparar |
| `smartCone` | true | agranda el cono según `spreadCur` del arma (tope 2.5°) |
| `wallCheck` | true | usa `world.hasLineOfSight` |
| `headAim` | true | apunta a la cabeza si el modelo la tiene |
| `priority` | `angle` | `angle` \| `threat` \| `dist` \| `hp` |
| `stickiness` | 0.6 | memoria: cuesta cambiarse de objetivo |
| `arrows` | true | flechas hacia objetivos fuera de vista |
| `targetPlayers` | true | apunta a jugadores remotos en multijugador (FFA) |
| `espPlayers` | true | muestra ESP de jugadores remotos en multijugador |
| `god` | false | invulnerable: anula el daño y la muerte (solo/FFA) |
| `infAmmo` | true | reserva infinita: recargás normal pero nunca te quedás sin balas |
| `noPause` | true | cambiar de pestaña no abre el menú de pausa |
| `revive` | true | al morir en FFA, revive solo al terminar la cuenta atrás |
| `autosearch` | true | sin objetivo en el cono, gira solo hacia el mejor candidato |
| `autoAds` | true | mantiene click derecho (ADS) mientras hay objetivo |
| `move` | true | strafe lateral + salto continuo mientras hay objetivo |
| `strafeTime` | 0.9 | segundos antes de cambiar de lado (con variación aleatoria) |
| `jumpTime` | 1.1 | segundos entre saltos (con variación aleatoria) |
| `keepDist` | 14 | distancia ideal al objetivo (avanza/retrocede fuera de rango) |
| `hud` | `flash` | `flash` (3 s) \| `on` \| `off` |
| `keys` | V/B/N/J/H/Y/K/L/U/I/O/M | aim / ESP / autofire / god / search / ADS / strafe / no-pause / revive / munición / todo / HUD |

### 1.4 Selección de objetivo

Para cada enemigo vivo y ya aparecido:

```js
dx,dy,dz = puntoDeMira(e) − eye
dist  = |(dx,dy,dz)|
yawT   = atan2(-dx, -dz)          // forward del jugador es -Z
pitchT = atan2(dy, hypot(dx,dz))
err    = hypot(wrapPi(yawT−yaw), pitchT−pitch)
```

Se filtra por `err ≤ fov`, `dist ≤ maxDist` y línea de visión; se puntúa según
`priority`; y **se le aplica memoria al objetivo actual**:

```js
score = scoreOf(e, err, dist)
if (previo === e) score *= 1 − stickiness      // 0.6 → hace falta 60% mejor para cambiar
```

`threat` multiplica el error por 0.55 si el enemigo te ve (`e.los`) y por 0.85 si
está apuntando (`e.aimAmt`); `hp` usa `hp + err*0.05`; `dist` usa la distancia.

### 1.5 Apuntado

```js
k = smooth<=0 ? 1 : 1 − exp(−smooth·dt)
yaw   += wrapPi(yawT − yaw) · k
pitch  = clamp(pitch + (pitchT − pitch)·k, −1.5, 1.5)
```

El suavizado es exponencial y **independiente del framerate**. La dirección de
tiro y el raycast del juego salen de `yaw/pitch` + `forward`; la cámara solo
agrega recoil/shake/bob encima (visual). Por eso escribir `player.yaw/pitch` es
exacto (ver MODE:1 §8).

### 1.6 Disparo automático

Solo con armas de fuego, munición y sin recargar:

```js
if (err ≤ conoDeDisparo && weapon.isGun && !weapon.reloading) {
  if (weapon.mag > 0)
    botFire = weapon.fireT ≤ 0 && weapon.pumpT ≤ 0     // semi: flanco; auto: ritmo
  else if (autoReload && weapon.reserve > 0)
    input.keys.reload = true                            // pulso de recarga
}
input.mouseBtns.fire = physFire || botFire              // nunca pisa el click real
```

El cono es `max(fireConeDeg, min(2.5, spreadCur·0.8))` — se adapta al arma.

**Munición infinita** (`CFG.infAmmo`, tecla `I`): cada frame mantiene la
reserva con al menos un cargador lleno (`reserve = magSize` si está por
debajo). El cargador se vacía tiro a tiro y la recarga ocurre normal —con su
animación y su tiempo, manual con `R` o automática con `autoReload`— pero nunca
te quedás sin balas. Incluido en el botón maestro (`O`).

### 1.7 ESP y HUD

- Canvas overlay transparente (`pointer-events: none`).
- Caja por enemigo proyectando cabeza y pies con `Vector3.project(camera)`; barra
  de vida arriba (verde/amarillo/rojo); el objetivo actual en celeste.
- Fuera de vista: flecha en el borde calculada en espacio de cámara
  (`camera.matrixWorldInverse`, invirtiendo si está detrás) + distancia en metros.
- HUD compacto con `flash/on/off` (tecla `M`).

### 1.8 God mode (invulnerabilidad)

`CFG.god` (tecla `J`, **apagado por defecto**) vuelve al jugador local
invulnerable:

- Se envuelve `player.takeDamage(amount, from)` (@185375): con god activo se
  ignora la llamada, así no baja `hp` y **nunca se dispara `die()`**
  (`this.hp<=0 && (this.hp=0, this.die())`).
- Cada frame, si el jugador está vivo, se fuerza `player.hp = player.maxHp`.
- También se envuelve `player.onFall`: caerse del mapa sigue devolviéndote al
  spawn (el propio `Pi.update` reubica en `level.playerStart`) pero no aplica el
  `takeDamage(20)` ni la penalización de `-1` kill del FFA.

Como el daño entre jugadores se aplica en el receptor (`pdmg` → `O0` →
`takeDamage`), anular `takeDamage` en el cliente basta: al no morir nunca no se
emite `pdead` y el host no contabiliza la baja.

### 1.9 Auto-búsqueda y movimiento de combate

Dos sistemas que lo vuelven mucho más agresivo (teclas `H`, `Y` y `K`):

**Auto-search** (`CFG.autosearch`): la selección es en dos fases. Fase 1, la de
siempre: mejor objetivo dentro del cono `fovDeg`. Fase 2, si la fase 1 no dio
nada: se repite la búsqueda **sin restricción de cono** (360°, mismo `maxDist`,
con LOS y misma `priority` + `stickiness`) y se apunta al mejor candidato. El
HUD marca estos casos con `BUSCANDO`. Respeta el toggle de aim (`V`): con aim
apagado no gira la vista.

**Auto-ADS** (`CFG.autoAds`): mientras hay objetivo con arma de fuego mantiene
el click derecho (`IN.mouseBtns.aim` + `IN.state.aim` del frame, que es lo que
lee `_aiming = down("aim") && weapon.isGun`): menos spread, `adsFov` y mira del
arma → los disparos del autofire agrupan más. Solo suelta lo que él mismo
apretó (`ownAim`; el click físico `physAim`, botón 2, nunca se pisa) y
`resetAim()` también lo libera.

**Movimiento** (`CFG.move`): mientras hay objetivo enganchado escribe directo en
el input del frame (`tick` corre antes de `player.update`):

- `IN.move.x = ±1` (strafe lateral) alternando de lado cada `strafeTime`
  (±30% aleatorio); si el cuerpo choca pared (`body.hitWall`) cambia de lado
  al instante.
- `IN.move.y = ±1` según `keepDist`: avanza si el objetivo está a más de
  `keepDist + 6`, retrocede si está a menos de `keepDist − 6`.
- Salto periódico cada `jumpTime` (±20% aleatorio) con pulso de un frame en
  `IN.keys/state.jump` (con `prev.jump = false` para forzar el flanco que lee
  `pressed("jump")` → `jumpBuffer`). El doble salto del juego sigue disponible.

No pisa al usuario: si estás tocando WASD/flechas no inyecta movimiento, y el
salto físico (Space) nunca se toca (solo se limpia el pulso propio `ownJump`).
Al destruir el script se libera `keys.jump` si quedó en alto.

### 1.10 Sin pausa al cambiar de pestaña

`CFG.noPause` (tecla `L`): envuelve `input.onLockChange` (@299036). El juego
pausa cuando se pierde el pointer lock (`!locked && state play/dying → Wa()`);
el wrapper **difiere la decisión 350ms y re-chequea** (el `pointerlockchange`
puede llegar antes que `visibilitychange`): pestaña oculta o sin foco (cambio
de pestaña, minimizar, otra ventana) = no pausar; pestaña visible con foco
(Esc) = pausa normal (con 350ms de delay, imperceptible). Si el lock se
re-adquiere antes, el pendiente se cancela. La simulación sigue corriendo en
segundo plano por el fallback de `setInterval` del loop principal, así el bot
sigue jugando; al volver hay que clickear para recapturar el mouse.
`destroy()` restaura el handler original y cancela el timeout.

### 1.11 Auto-revive (FFA)

`CFG.revive` (tecla `U`): en FFA, al morir (`game.state === 'dying'`) el juego
muestra la cuenta atrás (`respawnT`, @301164) y revive con **cualquier input**
(`nt.lastActive !== respawnArm`, @301296). El `tick` refresca
`input.lastActive` cada frame cuando ya no queda cuenta atrás
(`!(respawnT > 0)`), así revive en el primer frame posible sin tocar teclas
reales. En solo no hay revive: morir termina el run (`state === 'dead'`).

### 1.12 Botón maestro (panic)

Tecla `O` + botón flotante `boteim ON/OFF` (abajo a la derecha, verde/rojo):
apaga **todo** de una (aim, ESP, autofire, god, search, strafe, no-pause,
revive) y al re-encender restaura exactamente lo que había. Al apagar libera el
disparo (`resetAim`). Ojo: con el mouse capturado por el juego el botón no es
clickeable (el pointer lock se queda los clics) → en partida usá la tecla `O`.
`destroy()` elimina el botón. Estado en `state().allOn`.

### 1.13 Represalia: te disparan, te apuntan

Siempre activo, sin toggle. Se envuelve `player.takeDamage(amount, from)`:
`from` es el centro del atacante (IA: `t.center`; red: `B.center` del `pdmg`).
Se busca la entidad viva más cercana a ese punto (tolerancia 4m por el lag de
interpolación en red; se ignora si el origen está a <2.5m, daño propio de
granada) y se le sella `e._shotUs = now`:

- En `scoreOf`, con sello de menos de 3s el puntaje se multiplica ×0.3 en
  **todos** los modos de prioridad → el bot gira hacia el que te disparó.
- En el ESP su caja se pinta **magenta** mientras dure la marca (salvo que sea
  el objetivo actual, que va en cyan).

La marca se registra aunque god esté activo (el wrapper corre antes del chequeo
de invulnerabilidad), así ves quién te dispara aunque no te duela.

---

## PARTE B — EL MUNDO DE JUEGO

## 2. Jerarquía de escena

```
scene
├── camera                ← la agrega el jugador local
│   └── rig (Group)       ← viewmodel en primera persona: brazos + 4 armas + manos
├── rope (Mesh)           ← cuerda del gancho
├── hookMesh (Group)      ← gancho: toro + barra
├── enemigos: root (Group) × N
└── nivel: meshes, animated, breakables, props…
```

- **Jugador local** (`Pi` @181521): `camera.rotation.order = "YXZ"`, `rig` colgado
  de la cámara, las 4 armas dentro del `rig`. Es un modelo **en primera persona**.
- **Enemigos**: cada uno cuelga su `root` de la escena y se ubica/rota por frame.
- Rotación **YXZ** = yaw (Y) → pitch (X) → roll (Z): la base de todo el apuntado.

## 3. Fábricas de geometría (estilo "doodle")

| Fn | Firma | Qué genera |
|---|---|---|
| `qt` @44829 | `(w,h,d, x,y,z, mat, parent)` | caja — detalles duros |
| `yr` | `(r, x,y,z, mat, parent, seg=8)` | esfera simple |
| `zo` @45074 | `(sx,sy,sz, x,y,z, mat, parent)` | esfera escalada — cuerpo/cabeza |
| `de` @45211 | `(len, r, mat, parent, x,y,z, wob=.05)` | **extremidad**: tubo sobre curva Bézier cuadrática; deja `userData.mid` (articulación a `−len·0.55`) y `userData.len` |
| `pi` @45525 | `(r, mat, parent, y)` | esfera `(1,1.15,0.8)` — mano/pie |
| `ui` @45650 | `(mat, parent, y, s=1)` | esfera `(1,0.62,1.9)` — hocico/visera |
| `Ao` @45791 | `(parent, mat, {ex,ey,ez,er,smile})` | **cara**: ojos, cejas rotadas, boca y ojos‑X ocultos |
| `br` @46405 | `(parent, mat, mat2, def)` | **sombrero**: `cap`, `band`, `helmet`, `hood`, `crown` |

## 4. Modelo humanoide `Os` (@48873)

`Os(bodyMat, solidMat, def)`, con `def = {weapon, scale, hat, build:{bodyW, headS, limbR}}`.
Devuelve `{root, parts, J, tip, face, hit}`.

| Pieza / hueso | Posición local | Medida |
|---|---|---|
| `hips` | `y = 0.86` | pivote de cadera |
| torso (grupo) | `y = 0.04` bajo hips | — |
| `torso` | `y = 0.26` | panza `(0.3·bodyW, 0.3, 0.19·bodyW)` |
| cuello | `y = 0.56` | cilindro `r 0.045–0.05`, alto `0.12` |
| `head` | grupo `y = 0.62`, hueso `y = 0.26` | esfera `(0.275·headS·h, 0.3·headS, 0.25·headS)` |
| cara | `y = 0.26`, escala `headS` | ojos `ez = 0.2·headS + 0.06` |
| sombrero | `y = 0.26`, escala `headS` | según `def.hat` |
| hombros | `y = 0.46` | `±0.26·bodyW` |
| brazo | desde hombro | `de(0.3, limbR)` |
| antebrazo | `(0,−0.3,0)` del brazo | `de(0.28, limbR·0.92)` |
| mano | punta del antebrazo | `pi(r = limbR·2.3)` |
| pierna | `±0.26·bodyW`, `y = 0.46` | `de(0.46)` |
| espinilla | continuación | `de(…)` |

- `h = random(0.95, 1.06)` → variación de altura entre individuos.
- `parts` = huesos de hitbox (`hips, torso, head, armL/R, foreL/R, legL/R, shinL/R`).
- `J` = grupos de articulación para animar. `root.scale = def.scale`.
- `Lo` @47730 arma el arma en tercera persona (`blade`, `shotgun`, `sniper`, `pistol`, `boss`, resto rifle).

## 5. Jugador local `Pi` (@181521)

```js
body = ws(playerStart, 0.35, Ci=1.75, step=0.55)
yaw = pitch = 0
eye, center, forward=(0,0,-1), right=(1,0,0)
eyeH = 1.60            // de pie   (agachado: 0.88)
height = 1.75          // de pie   (agachado: 1.05)
fov = 82
recoilPitch = recoilYaw = ss(190,17); fovKick = ss(220,14); landDip = ss(170,15)
```

- **Viewmodel**: `rig` con 4 armas; cada arma tiene `root`, `isGun`, `handL/handR`,
  `muzzle` (`y≈0.05, z≈−1.09`), `ejectPt`, `flash`, `sight`, `scope`, `mag`,
  `reserve`, `spreadCur`.
- **Gancho**: `rope` + `hookMesh` (toro `0.16/0.05` + barra), visibles al usar.
- **`reset(pos)`**: cuerpo en `pos`, vel 0, altura 1.75, hp lleno, `yaw=pitch=roll=0`.
- **`idleCam(t)`**: órbita `(sin(t·.08)·70, 30+sin(t·.23)·4, cos(t·.08)·70)`, `fov=70`.

## 6. Cuerpo físico `ws` (@16399)

```js
ws(pos, halfW, height, stepHeight = 0.55) => {
  pos, vel, halfW, height, stepHeight,
  onGround, hitWall, hitCeiling, wallNormal, landVel,
  noSnap, alwaysStep, _bx, _bz
}
```

- Caja AABB de radio `halfW` y alto `height`; `moveBody` resuelve por ejes y deja
  `onGround/hitWall/hitCeiling/wallNormal/landVel`.
- `stepHeight` = subir escalones; `alwaysStep` (enemigos) fuerza el paso; `noSnap`
  (voladores) evita el pegado al piso.
- Fuera de límites (`bounds ± 8` o `y > 150`) → `y = −100`; enemigo con `y < −6` muere.

## 7. Animación procedural (sin clips)

```js
walk = lerpExp(walk, clamp(velHoriz/4, 0, 1), 10, t)
phase += t · (velHoriz·2.2 + (velHoriz > 0.4 ? 3 : 0))
a = sin(phase); l = cos(phase)

legL.rotation.x  =  a·0.9·walk
legR.rotation.x  = −a·0.9·walk
shinL.rotation.x = max(0,  l)·1.1·walk
shinR.rotation.x = max(0, −l)·1.1·walk
// en el aire: piernas −0.5 / 0.6 y espinillas 1 / 0.5
```

- Muerto: `hips.parent.rotation.x → π/2` (cae de espaldas) y la cara cambia a ojos‑X.
- Brazos: con arma siguen `clamp(pitch, −1.1, 1.1)`; con katana hacen el gesto de
  bloqueo; al correr rápido bajan el arma.
- `walk` también alimenta el bob del viewmodel (`bobAmt`, ver §8).

## 8. Cámara y apuntado (`Pi._updateCamera` @203216)

```js
eyeH = lerpExp(eyeH, crouch ? 0.88 : 1.60, 14, t)
roll = lerpExp(roll, −strafe.x·0.022 + (sliding ? −0.08 : 0), 9, t)
// springs
recoilPitch.update(t); recoilYaw.update(t); fovKick.update(t); landDip.update(t)
shake = efectos.shakeAmt; efectos.shakeAmt = lerpExp(shake, 0, 7, t)

bobY = |sin(bobPhase)|·0.03·bobAmt
bobX = cos(bobPhase/2)·0.018·bobAmt

eye    = (pos.x, pos.y + eyeH + landDip·0.07 + bobY, pos.z)
center = (pos.x, pos.y + height·0.55, pos.z)          // torso

camera.position = eye + right·(bobX + jitter) ; y += jitter
camera.rotation.set(
  pitch + recoilPitch.value + jitter,
  yaw   + recoilYaw.value   + jitter,
  roll  + sin(bobPhase/2)·0.004·bobAmt
)                                                     // orden YXZ
```

**FOV dinámico**:

```js
base = 82 + clamp((speed−7)/16, 0, 1)·8 + (sprint?3) + (slide?4) + (grapple?3) + fovKick
fov  = aiming ? weapon.adsFov : base
fov  = lerpExp(fov, destino, aiming ? 16 : 8, t)
```

**Spring `ss`** (@16902): `value/vel/target/k/d`; `update(dt)` integra en sub‑pasos
(3 si `dt > 0.02`); `kick(v)` suma impulso; `set(v)` fija. `Ds` es la versión vectorial.

**Recoil** (`Pi.recoil` @184569):

```js
pitch = clamp(pitch + kPitch·0.55, −1.5, 1.5)   // ±1.5 rad ≈ ±86°
recoilPitch.kick(kPitch·22)
recoilYaw.kick(kYaw·30)
```

> El recoil, el shake y el bob afectan **solo a `camera.rotation`**; la dirección
> de tiro sale de `yaw/pitch` + `forward`. Ese es el motivo por el que la
> asistencia escribe `yaw/pitch` y el disparo queda exacto.

## 9. Input de apuntado y ADS

- El mouse acumula `mx/my`; por frame `look.x = −mx·sens`, `look.y = −my·sens`
  (`mouseSens = 0.0022`) y se resetean. `invertY` opcional.
- En `Pi.update`:

```js
sensMul = aiming ? (weapon.scope ? 0.38 : 0.62) : 1
yaw    += look.x · sensMul
pitch   = clamp(pitch + look.y·sensMul, −1.5, 1.5)
forward = (−sin(yaw)·cos(pitch), sin(pitch), −cos(yaw)·cos(pitch))
right   = ( cos(yaw), 0, −sin(yaw))
```

- **ADS**: `_aiming = down("aim") && weapon.isGun` → menos sensibilidad, menor
  spread, `adsFov` y animación de mira.
- **Dispersión**: `aimDir(spread)` (@184449) = `forward` + desvío aleatorio `±spread`
  en `right` y en `y`, normalizado.

## 10. Enemigos

### 10.1 Tipos `mr` (@42912)

| tipo | hp | vel | arma | escala | sombrero | build | notas |
|---|---|---|---|---|---|---|---|
| `grunt` | 100 | 5.2 | rifle | 1.0 | cap | bodyW 1, limbR .032 | ráfaga 3, dmg 6, rango 28 |
| `rusher` | 70 | 7.6 | blade | 0.95 | band | bodyW .82 | lunge 2.9, dmg 15 |
| `heavy` | 320 | 3.0 | shotgun | 1.25 | helmet | bodyW 1.55, limbR .05 | 7 perdigones |
| `sniper` | 60 | 3.6 | sniper | 1.05 | hood | bodyW .78 | fijo, apunta 1.7 s |
| `shield` | 150 | 3.8 | pistol | 1.05 | helmet | bodyW 1.2 | `shield:true` |
| `bomber` | 26 | 6.5 | bomb | 0.9 | — | — | `model:"bomber"`, se autoexplota |
| `flyer` | 40 | 6.2 | dive | 1.5 | — | — | `flying:true`, `model:"flyer"` |
| `boss` | 2600 | 3.2 | boss | 2.7 | crown | bodyW 1.35 | "THE DOODLER" |

### 10.2 Construcción (`mi.spawn` @57549)

```js
inkBody  = gt({ ink, shadeScale:0, shadeBias:1 })
inkSolid = gt({ ink: ink===BLACK ? RED : BLACK, fill:true, side:DoubleSide })
modelo   = bomber/blob ? Vn(...) : flyer ? gr(...) : Os(...)
halfW    = flying ? 0.45 : min(0.33·scale, 0.9)
height   = (flying ? 0.8 : 1.85) · scale
step     = boss ? 1.2 : 0.6
root.scale = 0.001        // animación de aparición (crece hasta scale)
```

- `Vn` @50826 (bomber/blob): torso esfera `0.44` a `y=0.32`, cara con ojos grandes;
  el jefe "inkblot" agrega 9 conos radiales. `parts.head = parts.torso`.
- `gr` @52320 (flyer): cuerpo cono de 3 caras + dos alas box + cara reducida;
  hit `[["torso", 0.48]]`.

### 10.3 Apuntado de la IA

- `yawT = atan2(dx, dz)` (los modelos miran a **+Z**, a diferencia del jugador).
- `aimAmt` sube 0→1 (rate ~5–8/s) al apuntar; dispara con `aimAmt = 1` y cooldown
  cumplido, en ráfagas `burst × burstInt`. Proyectil con `pspeed` (36–95) y `spread`.
- El sniper telegrafía `aimTime = 1.7 s`.
- **Visibilidad** desde la cabeza: `eye(enemy) = parts.head.matrixWorld`
  (`eye` @64684); `world.hasLineOfSight(eye, target)` con throttle `losT = 0.12 + rand(0.1)` s.

## 11. Hitboxes y detección

### 11.1 Tablas de partes

`Y` @50572 — humanoides enemigos: `["head", .30], ["torso", .33], ["hips", .20],
["armL", .11], ["armR", .11], ["foreL", .10], ["foreR", .10], ["legL", .13],
["legR", .13], ["shinL", .11], ["shinR", .11]`, con `["shield", .66]` prependido
si el tipo lleva escudo.
Variantes: `Vn` blob → `[["torso", .5]]`; `gr` flyer → `[["torso", .48]]`.
Los radios se multiplican por `T.scale` al usarse.

### 11.2 Cálculo y raycast

- **Posiciones**: `hitSpheres[i].setFromMatrixPosition(parts[hit[i][0]].matrixWorld)`
  cada frame → hitboxes siempre en pose animada.
- **Balas vs enemigos** — `mi.raycast(origin, dir, maxDist, ignore)` @59233: esfera
  por parte, devuelve la más cercana `{enemy, part, dist, point}`; `part === "head"`
  aplica el multiplicador de cabeza.
- **Proyectiles enemigos** — `_segHitsPlayer(a, b, target, radius)` @55403: cápsula
  de radio `0.5` (o `0.9` si explota) entre la posición previa y la actual.
- **Daño**: `takeDamage(amount, from)` resta vida y calcula el ángulo del indicador
  (`atan2(dot(right), dot(forward))` @185801).

## 12. Posiciones y apariciones

**Estructura de nivel** (`wr` @86701):
`{playerStart, bounds:{minX,maxX,minZ,maxZ}, spawns[], snipers[], pickups[],
arenaSpawns[], grappleMovers[], breakables[], props[], animated[], meshes[], rings[], style, key}`.

| mapa | playerStart | bounds |
|---|---|---|
| `district` (default) | `(0, 0, 42)` | ±55 |
| `mexico` | `(0, 0, 16)` | ±62 |
| `jungle` | `(0, 0, 50)` | ±100 |

- **`po()`** (@264099): puntos de aparición = `arenaSpawns` si existen, si no `spawns`.
- **`Ma()`** (@264169): aparición segura — elige al azar entre los 3 puntos más
  lejanos a cualquier jugador vivo.
- **`Ha()`** (@264410): el punto más lejano de todos (para entrar sobre la marcha).
- **`ka(type)`** (@258383): aparición de enemigos —
  `sniper` → `snipers`; `flyer` → anillo de radio 22–32 m y altura 12–18; resto →
  `spawns` evitando solape con un AABB `(±1.1, +0.1 … +5.2)` vía `overlapsAABB`.
- Reaparición: `B.reset(pos)` + 2 s de protección.

## 13. Constantes (@181357)

| Const | Valor | Uso |
|---|---|---|
| `Ci` | 1.75 | altura de pie |
| `Jn` | 1.05 | altura agachado |
| `Oo` | 1.60 | ojos de pie |
| `Kr` | 0.88 | ojos agachado |
| `Fo` | 26 | gravedad |
| `Pr` | 6.6 | velocidad caminando |
| `qr` | 10.6 | velocidad sprint |
| `Vr` | 3.6 | velocidad agachado |
| `Nr/Fr/Or/Xn` | 8/36/7.5/9.6 | aceleración, aire, escalada, slide (inferido por uso) |
| `Ar/Lr/Gr/Cr/Br/Yn/Ir` | .09/.08/.4/.2/.18/.5/.55 | fricciones e impulsos (inferido) |
| `vt` | 2π | vuelta completa |

## 14. Notas de fidelidad

- Nombres (`Pi`, `mi`, `Os`, `mr`, `ws`…) son del minificador; los roles salen del uso.
- `@índices` corresponden al bundle con hash `7LCERBLR`; si el sitio republica, cambian.
- Las constantes del bloque de movimiento marcadas "inferido" se agrupan por uso
  cercano en `Pi.update`, no por verificación línea a línea.
- La persistencia de red del jugador (interpolación, snapshot) está en MODE:2.
