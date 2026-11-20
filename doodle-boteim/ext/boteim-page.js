// ==UserScript==
// @name         doodle-boteim
// @namespace    doodle.boteim
// @version      1.4.2
// @description  Asistencia de puntería + ESP para Doodle District.
// @match        http://127.0.0.1/*
// @match        http://localhost/*
// @match        https://doodleshooter.vercel.app/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==
//
// Uso rapido:
//   - localhost / 127.0.0.1 : se carga solo desde index.html (mirror local).
//   - sitio real           : lo carga la extensión ext/ (ver README).
// Teclas:
//   V = aim   B = ESP   N = autofire   J = god   H = auto-search   Y = auto-ADS   K = strafe   L = no-pause   U = revive   I = munición   O = todo off/on   M = HUD

(function () {
  'use strict';

  // ------------------------------------------------------------------ config
  const CFG = {
    aim: true,          // aim assist activo al arrancar
    esp: true,          // cajas + vida + flechas
    autofire: true,     // dispara cuando el crosshair está sobre el objetivo
    autoReload: true,   // recarga sola cuando el cargador queda vacío
    fovDeg: 18,         // cono de enganche alrededor del crosshair
    maxDist: 150,       // distancia máxima de enganche (m)
    smooth: 20,         // suavizado (1/s). 0 = lock instantáneo
    maxTurnDeg: 0,      // tope de giro por frame (0 = sin tope)
    fireConeDeg: 1.2,   // ángulo crosshair-objetivo para disparar
    smartCone: true,    // agranda el cono de disparo según el spread del arma
    wallCheck: true,    // usa el LOS del juego (no apunta a través de paredes)
    headAim: true,      // apunta a la cabeza cuando el modelo la tiene

    // --- multi-enemigo ---
    priority: 'angle',  // angle (más cerca del crosshair) | threat (los que te ven)
                        // dist (más cerca) | hp (menos vida)
    stickiness: 0.6,    // 0..1; alto = mantiene el objetivo actual aunque otro
                        // esté un poco mejor (evita saltar entre enemigos)
    arrows: true,       // flechas hacia enemigos fuera de vista

    // --- modo multijugador (MODE 2) ---
    targetPlayers: true,  // apunta a jugadores remotos en multijugador (FFA)
    espPlayers: true,     // muestra ESP de jugadores remotos en multijugador

    // --- auto-búsqueda + movimiento de combate ---
    autosearch: true, // sin objetivo en el cono, gira solo hacia el mejor candidato
    autoAds: true,    // mantiene click derecho (ADS) mientras hay objetivo
    move: true,       // strafe lateral + salto continuo mientras hay objetivo
    strafeTime: 0.9,  // segundos antes de cambiar de lado (con variación aleatoria)
    jumpTime: 1.1,    // segundos entre saltos (con variación aleatoria)
    keepDist: 14,     // distancia ideal al objetivo (avanza/retrocede fuera de rango)

    // --- god mode ---
    god: false,         // invulnerable: no recibes daño ni mueres (solo/FFA)

    // --- munición ---
    infAmmo: true,      // reserva infinita: el cargador se vacía y recarga normal,
                        // pero nunca te quedás sin balas (solo/FFA)

    // --- sin pausa ---
    noPause: true,      // cambiar de pestaña no abre el menú de pausa

    // --- auto-revive (FFA) ---
    revive: true,       // al morir, revive solo cuando termina la cuenta atrás

    // --- HUD ---
    hud: 'flash',       // flash (3s al tocar algo) | on (siempre) | off (nunca)
    hudTimeout: 3,      // segundos que dura el modo flash

    keys: { aim: 'KeyV', esp: 'KeyB', fire: 'KeyN', hud: 'KeyM', god: 'KeyJ', search: 'KeyH', move: 'KeyK', npause: 'KeyL', revive: 'KeyU', panic: 'KeyO', ads: 'KeyY', ammo: 'KeyI' },
  };

  const TAU = Math.PI * 2, DEG = Math.PI / 180, RAD = 180 / Math.PI;
  const wrapPi = (a) => ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ------------------------------------------------------------------ estado
  let G = null;           // window.__game
  let P = null;           // player
  let EN = null;          // enemy manager
  let REMOTE = null;      // remote players Map (network)
  let IN = null;          // input
  let CAM = null;         // camera
  let WORLD = null;       // world (hasLineOfSight)
  let booted = false, dead = false;

  let aimOn = CFG.aim, espOn = CFG.esp, fireOn = CFG.autofire, godOn = CFG.god;
  let searchOn = CFG.autosearch, adsOn = CFG.autoAds, moveOn = CFG.move, noPauseOn = CFG.noPause;
  let reviveOn = CFG.revive, infAmmoOn = CFG.infAmmo;
  let allOn = true, savedToggles = null;   // interruptor maestro (botón + tecla O)
  let physAim = false, ownAim = false;     // click derecho físico vs. auto-ADS del bot
  let hudMode = CFG.hud, statusUntil = 0;
  let physFire = false;   // botón izquierdo físico (para no pisar el disparo del usuario)
  let botFire = false;
  let ownReload = false, ownJump = false;
  let target = null;      // {e, yawT, pitchT, dist}
  let targetErr = Infinity, searching = false;
  let lastCone = CFG.fireConeDeg;
  let strafeDir = 1, strafeT = 0, jumpT = 0.5;

  const losCache = new Map();  // enemyId -> {t, ok}
  const el = {};

  // ------------------------------------------------------------------ util
  function log(...a) { console.log('%c[boteim]', 'color:#e90', ...a); }
  function fail(err) {
    dead = true;
    console.error('[boteim] error, script detenido:', err);
    try { destroy(); } catch (_) {}
  }
  function flash() { statusUntil = performance.now() + CFG.hudTimeout * 1000; }

  // Itera todas las entidades targeteables (AI enemies + remote players)
  function forEachTarget(fn) {
    if (EN && EN.enemies) {
      for (let i = 0; i < EN.enemies.length; i++) fn(EN.enemies[i]);
    }
    if (REMOTE && CFG.targetPlayers) {
      for (const rp of REMOTE.values()) fn(rp);
    }
  }
  function forEachEspTarget(fn) {
    if (EN && EN.enemies) {
      for (let i = 0; i < EN.enemies.length; i++) fn(EN.enemies[i]);
    }
    if (REMOTE && CFG.espPlayers) {
      for (const rp of REMOTE.values()) fn(rp);
    }
  }

  // punto de mira del enemigo (cabeza si existe, si no torso)
  function aimXYZ(e, out) {
    const parts = e.parts;
    if (CFG.headAim && parts && parts.head && parts.head !== parts.torso) {
      const m = parts.head.matrixWorld.elements;
      out[0] = m[12]; out[1] = m[13]; out[2] = m[14];
      return true;
    }
    if (e.center) { out[0] = e.center.x; out[1] = e.center.y; out[2] = e.center.z; return true; }
    return false;
  }

  // determina si una entidad sigue viva (AI vs red)
  function isAlive(e) {
    if (!e.alive) return false;
    // AI enemies usan 'state' para spawn/dead
    if (e.state === 'spawn' || e.state === 'dead') return false;
    return true;
  }

  // LOS con la misma función que usa la IA del juego (mundo estático)
  function losOk(e, x, y, z, now) {
    if (!CFG.wallCheck || !WORLD || !WORLD.hasLineOfSight) return true;
    const c = losCache.get(e.id);
    if (c && now - c.t < 120) return c.ok;
    let ok = true;
    try { ok = WORLD.hasLineOfSight(P.eye, { x, y, z }) !== false; } catch (_) { ok = true; }
    if (losCache.size > 512) losCache.clear();
    losCache.set(e.id, { t: now, ok });
    return ok;
  }

  // represalia: marca 3s al que te acaba de dañar (from = su centro) para
  // priorizarlo en el puntaje y pintarlo en el ESP
  function markShooter(pos) {
    if (!pos || typeof pos.x !== 'number') return;
    if (P && P.center) {
      const sd = Math.hypot(P.center.x - pos.x, P.center.y - pos.y, P.center.z - pos.z);
      if (sd < 2.5) return;   // daño propio (granada): no marcar
    }
    const now = performance.now();
    let hit = null, hitD = 16;   // hasta 4m (tolerancia por interpolación en red)
    forEachTarget(function (e) {
      if (!isAlive(e)) return;
      let ax, ay, az;
      if (e.center) { ax = e.center.x; ay = e.center.y; az = e.center.z; }
      else if (e.body && e.body.pos) { ax = e.body.pos.x; ay = e.body.pos.y + 1; az = e.body.pos.z; }
      else return;
      const d = Math.hypot(ax - pos.x, ay - pos.y, az - pos.z);
      if (d < hitD) { hitD = d; hit = e; }
    });
    if (hit) hit._shotUs = now;
  }

  // puntaje del enemigo según la prioridad elegida (menor = mejor)
  function scoreOf(e, err, dist) {
    let s;
    switch (CFG.priority) {
      case 'dist': s = dist; break;
      case 'hp': s = (e.hp || 0) + err * 0.05; break;      // desempata por ángulo
      case 'threat': s = err * (e.los ? 0.55 : 1.15) * ((e.aimAmt || 0) > 0.25 ? 0.85 : 1); break;
      default: s = err;                                     // 'angle'
    }
    if (performance.now() - (e._shotUs || 0) < 3000) s *= 0.3;   // represalia: el que te disparó, primero
    return s;
  }

  // ------------------------------------------------------------------ tick (enganchado al update del player)
  function tick(dt) {
    if (dead || !G) return;
    const now = performance.now();

    const st = G.game;
    const playing = st && (st.mode === 'solo' || st.mode === 'ffa')
      && st.state === 'play' && !st.menu && P.alive;

    // god mode: vida siempre al máximo (el daño se anula en takeDamage)
    if (godOn && P && P.alive && P.hp < P.maxHp) P.hp = P.maxHp;

    // munición infinita: reserva siempre con al menos un cargador lleno, así
    // el mag se vacía y la recarga (con su animación/tiempo) ocurre normal,
    // pero nunca te quedás sin balas
    if (infAmmoOn && P && P.alive) {
      const ws = P.weapons || (P.weapon ? [P.weapon] : null);
      if (ws) for (let i = 0; i < ws.length; i++) {
        const w = ws[i];
        if (w && w.isGun && typeof w.magSize === 'number' && (w.reserve | 0) < w.magSize) w.reserve = w.magSize;
      }
    }

    // auto-revive (FFA): muriendo y sin cuenta atrás → "toca" input para revivir
    // (el juego revive con cualquier input: lastActive !== respawnArm)
    if (reviveOn && IN && st && st.mode === 'ffa' && st.state === 'dying' && !(st.respawnT > 0)) {
      IN.lastActive = performance.now();
    }

    // elige el mejor objetivo vivo dentro del cono (con memoria anti-salto)
    const prev = target && target.e ? target.e : null;   // ojo: capturar ANTES del reset
    target = null; targetErr = Infinity; searching = false;
    if (playing) {
      const eye = P.eye;
      const fov = CFG.fovDeg * DEG;
      const turn = CFG.maxTurnDeg * DEG;
      const p = [0, 0, 0];
      let best = null, bestScore = Infinity;
      forEachTarget(function(e) {
        if (!isAlive(e)) return;
        if (!aimXYZ(e, p)) return;
        const dx = p[0] - eye.x, dy = p[1] - eye.y, dz = p[2] - eye.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist > CFG.maxDist || dist < 0.01) return;
        const yawT = Math.atan2(-dx, -dz);
        const pitchT = Math.atan2(dy, Math.hypot(dx, dz));
        const err = Math.hypot(wrapPi(yawT - P.yaw), pitchT - P.pitch);
        if (err > fov) return;
        if (!losOk(e, p[0], p[1], p[2], now)) return;
        let score = scoreOf(e, err, dist);
        if (prev === e) score *= 1 - clamp(CFG.stickiness, 0, 0.98);  // bonus al actual
        if (score < bestScore) { bestScore = score; best = { e, yawT, pitchT, dist }; }
      });
      // fase 2: auto-búsqueda — nada en el cono, el mejor visible a 360°
      if (!best && searchOn) {
        let sBest = null, sScore = Infinity;
        forEachTarget(function(e) {
          if (!isAlive(e)) return;
          if (!aimXYZ(e, p)) return;
          const dx = p[0] - eye.x, dy = p[1] - eye.y, dz = p[2] - eye.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist > CFG.maxDist || dist < 0.01) return;
          const yawT = Math.atan2(-dx, -dz);
          const pitchT = Math.atan2(dy, Math.hypot(dx, dz));
          const err = Math.hypot(wrapPi(yawT - P.yaw), pitchT - P.pitch);
          if (!losOk(e, p[0], p[1], p[2], now)) return;
          let score = scoreOf(e, err, dist);
          if (prev === e) score *= 1 - clamp(CFG.stickiness, 0, 0.98);
          if (score < sScore) { sScore = score; sBest = { e, yawT, pitchT, dist, err }; }
        });
        if (sBest) { best = sBest; searching = true; }
      }
      target = best;
      if (best) targetErr = best.err !== undefined
        ? best.err
        : Math.hypot(wrapPi(best.yawT - P.yaw), best.pitchT - P.pitch);

      // aim
      if (target && aimOn) {
        const k = CFG.smooth <= 0 ? 1 : 1 - Math.exp(-CFG.smooth * Math.max(dt, 0));
        let dyaw = wrapPi(target.yawT - P.yaw) * k;
        let dpit = (target.pitchT - P.pitch) * k;
        if (turn > 0) {
          const m = Math.hypot(dyaw, dpit);
          if (m > turn) { const s = turn / m; dyaw *= s; dpit *= s; }
        }
        P.yaw += dyaw;
        P.pitch = clamp(P.pitch + dpit, -1.5, 1.5);
      }

      // movimiento de combate: strafe + salto mientras hay objetivo
      // (tick corre antes del update del jugador: se escribe IN.state/IN.move del frame)
      if (moveOn && target && IN) {
        const manual = IN.state.forward || IN.state.back || IN.state.left || IN.state.right;
        if (!manual && IN.move) {
          if (P.body && P.body.hitWall) strafeDir *= -1;   // chocó: cambia de lado
          strafeT -= Math.max(dt, 0);
          if (strafeT <= 0) { strafeT = CFG.strafeTime * (0.7 + Math.random() * 0.6); strafeDir *= -1; }
          const mx = strafeDir;
          let my = 0;
          if (target.dist > CFG.keepDist + 6) my = 1;        // lejos: acerca
          else if (target.dist < CFG.keepDist - 6) my = -1;  // encima: retrocede
          IN.state.left = mx < 0; IN.state.right = mx > 0;
          IN.state.forward = my > 0; IN.state.back = my < 0;
          IN.move.x = mx; IN.move.y = my;
          // salto periódico: pulso de un frame => pressed("jump") lo agarra
          jumpT -= Math.max(dt, 0);
          if (jumpT <= 0) {
            jumpT = CFG.jumpTime * (0.8 + Math.random() * 0.4);
            IN.keys.jump = true; IN.state.jump = true; IN.prev.jump = false; ownJump = true;
          } else if (ownJump) {
            IN.keys.jump = false; IN.state.jump = false; ownJump = false;
          }
        }
      } else if (ownJump && IN) {
        IN.keys.jump = false; if (IN.state) IN.state.jump = false; ownJump = false;
      }

      // auto-ADS (click derecho) mientras hay objetivo con arma de fuego:
      // menos spread + mira del arma (el juego lo lee de state.aim + mouseBtns.aim)
      if (adsOn && target && IN && P.weapon && P.weapon.isGun) {
        IN.mouseBtns.aim = true; if (IN.state) IN.state.aim = true; ownAim = true;
      } else if (ownAim && IN) {
        if (!physAim) { IN.mouseBtns.aim = false; if (IN.state) IN.state.aim = false; }
        ownAim = false;
      }
    }
    if (ownJump && !playing && IN) { IN.keys.jump = false; ownJump = false; }
    if (ownAim && !playing && IN) {
      if (!physAim) { IN.mouseBtns.aim = false; if (IN.state) IN.state.aim = false; }
      ownAim = false;
    }

    // autofire (solo armas de fuego, con munición y sin recargar)
    botFire = false;
    if (playing && fireOn && target) {
      const w = P.weapon;
      if (w && w.isGun && !w.reloading) {
        // cono: el cfg, agrandado por el spread real del arma (con tope)
        lastCone = CFG.fireConeDeg;
        if (CFG.smartCone && w.spreadCur > 0) {
          lastCone = Math.max(lastCone, Math.min(2.5, w.spreadCur * RAD * 0.8));
        }
        if (w.mag > 0) {
          if (targetErr <= lastCone * DEG) {
            // semi: fireT>0 corta el flanco; auto: fireT<=0 marca el ritmo del arma
            botFire = (w.fireT || 0) <= 0 && (w.pumpT || 0) <= 0;
          }
        } else if (CFG.autoReload && (w.reserve | 0) > 0) {
          IN.keys.reload = true; ownReload = true;
        }
      }
    }
    if (ownReload) { IN.keys.reload = false; ownReload = false; }

    IN.mouseBtns.fire = physFire || botFire;
  }

  // ------------------------------------------------------------------ ESP overlay
  function makeOverlay() {
    const c = document.createElement('canvas');
    c.id = 'boteim-overlay';
    Object.assign(c.style, {
      position: 'fixed', inset: '0', width: '100%', height: '100%',
      pointerEvents: 'none', zIndex: '99999',
    });
    document.body.appendChild(c);
    el.cv = c; el.cx = c.getContext('2d');
    el.v = P.center.clone();   // Vector3 reutilizable para project()
    el.v2 = P.center.clone();  // Vector3 reutilizable para camera-space
  }

  function resizeOverlay() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    el.cv.width = Math.floor(innerWidth * dpr);
    el.cv.height = Math.floor(innerHeight * dpr);
    el.cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // flecha en el borde de la pantalla hacia un enemigo fuera de vista
  function drawArrow(cx, W, H, wx, wy, wz, dist, color) {
    const cs = el.v2.set(wx, wy, wz).applyMatrix4(CAM.matrixWorldInverse);
    let sx = cs.x, sy = -cs.y;
    if (cs.z > 0) { sx = -sx; sy = -sy; }        // está detrás: invertir
    const len = Math.hypot(sx, sy);
    if (len < 1e-4) { sx = 0; sy = -1; } else { sx /= len; sy /= len; }
    const t = Math.min(
      (W * 0.5 - 22) / Math.max(Math.abs(sx), 1e-6),
      (H * 0.5 - 22) / Math.max(Math.abs(sy), 1e-6)
    );
    const ex = W * 0.5 + sx * t, ey = H * 0.5 + sy * t;
    cx.save();
    cx.translate(ex, ey);
    cx.rotate(Math.atan2(sy, sx));
    cx.fillStyle = color;
    cx.globalAlpha = 0.9;
    cx.beginPath();
    cx.moveTo(9, 0); cx.lineTo(-6, -6); cx.lineTo(-6, 6); cx.closePath();
    cx.fill();
    cx.restore();
    cx.globalAlpha = 1;
    cx.font = '10px monospace';
    cx.fillStyle = color;
    cx.textAlign = sx < 0 ? 'right' : 'left';
    cx.fillText(Math.round(dist) + 'm', ex + (sx < 0 ? -10 : 10), ey + 3);
    cx.textAlign = 'left';
  }

  function drawEsp() {
    if (!el.cx) return;
    const cx = el.cx, W = innerWidth, H = innerHeight;
    cx.clearRect(0, 0, W, H);
    if (!G) return;
    const now = performance.now();

    const st = G.game;
    const isSolo = st && st.mode === 'solo';
    const isFfa = st && st.mode === 'ffa';
    const inMatch = isSolo || isFfa;

    if (espOn && inMatch && st && st.state === 'play') {
      const v = el.v, cam = CAM;
      cx.lineWidth = 1.4;
      forEachEspTarget(function(e) {
        if (!isAlive(e)) return;
        const px = [0, 0, 0];
        if (!aimXYZ(e, px)) return;
        const bp = e.body.pos;
        const dist = Math.hypot(px[0] - bp.x, px[1] - bp.y, px[2] - bp.z) || 1;
        v.set(px[0], px[1], px[2]).project(cam);
        const onS = v.z < 1 && v.z > -1 && Math.abs(v.x) <= 0.99 && Math.abs(v.y) <= 0.99;
        const isTarget = target && target.e === e;
        // jugadores remotos en naranja, el que te disparó en magenta, AI en rojo, target en cyan
        let color;
        if (isTarget) color = '#00e5ff';
        else if (now - (e._shotUs || 0) < 3000) color = '#c724b1';   // represalia
        else if (REMOTE && REMOTE.has(e.id)) color = '#ff9500';   // jugador remoto: naranja
        else if (e.state === 'stunned') color = '#ffb020';
        else color = '#ff3b30';
        if (!onS) { if (CFG.arrows) drawArrow(cx, W, H, px[0], px[1], px[2], dist, color); return; }
        const hx = (v.x * 0.5 + 0.5) * W, hy = (-v.y * 0.5 + 0.5) * H;
        v.set(bp.x, bp.y, bp.z).project(cam);
        if (v.z > 1 || v.z < -1) return;
        const fy = (-v.y * 0.5 + 0.5) * H;
        const h = fy - hy;
        if (h < 6) return;
        const w = Math.max(h * 0.55, 10);
        const x = hx - w / 2;
        cx.strokeStyle = color;
        cx.strokeRect(x, hy, w, h);
        const hp = clamp((e.hp || 0) / (e.maxHp || 1), 0, 1);
        cx.fillStyle = 'rgba(0,0,0,0.55)';
        cx.fillRect(x, hy - 7, w, 4);
        cx.fillStyle = hp > 0.5 ? '#39d353' : hp > 0.25 ? '#ffb020' : '#ff3b30';
        cx.fillRect(x, hy - 7, w * hp, 4);
        // nombre del jugador remoto
        if (REMOTE && REMOTE.has(e.id) && e.name) {
          cx.font = '10px monospace';
          cx.fillStyle = '#ff9500';
          cx.textAlign = 'center';
          cx.fillText(e.name, hx, hy - 10);
          cx.textAlign = 'left';
        }
      });
    }

    // status (según modo de HUD)
    const show = hudMode === 'on' || (hudMode === 'flash' && performance.now() < statusUntil);
    if (!show) return;
    cx.font = '12px monospace';
    cx.textBaseline = 'top';
    const lines = [
      ['aim[V] ' + (aimOn ? 'on' : 'off') + '   esp[B] ' + (espOn ? 'on' : 'off') + '   fire[N] ' + (fireOn ? 'on' : 'off') + '   god[J] ' + (godOn ? 'on' : 'off') + '   ads[Y] ' + (adsOn ? 'on' : 'off') + '   ammo[I] ' + (infAmmoOn ? 'on' : 'off') + '   hud[M] ' + hudMode,
        '#9ad'],
      ['all[O] ' + (allOn ? 'on' : 'off') + '   search[H] ' + (searchOn ? 'on' : 'off') + '   move[K] ' + (moveOn ? 'on' : 'off') + '   nopause[L] ' + (noPauseOn ? 'on' : 'off') + '   revive[U] ' + (reviveOn ? 'on' : 'off') + '   ' + (target
        ? ('obj #' + target.e.id + ' ' + (targetErr * RAD).toFixed(1) + '° ' + target.dist.toFixed(0) + 'm' + (searching ? ' BUSCANDO' : ''))
        : 'sin objetivo'),
        target ? '#00e5ff' : '#888'],
    ];
    let y = 10;
    for (const [txt, col] of lines) {
      cx.fillStyle = 'rgba(0,0,0,0.5)';
      cx.fillText(txt, 11, y + 1);
      cx.fillStyle = col;
      cx.fillText(txt, 10, y);
      y += 16;
    }
  }

  // ------------------------------------------------------------------ atajos
  function cycleHud() {
    hudMode = hudMode === 'flash' ? 'on' : hudMode === 'on' ? 'off' : 'flash';
  }
  // interruptor maestro: apaga todo de una (y al re-encender restaura lo previo)
  function setAll(on) {
    if (on) {
      if (savedToggles) {
        aimOn = savedToggles.aim; espOn = savedToggles.esp; fireOn = savedToggles.fire;
        godOn = savedToggles.god; searchOn = savedToggles.search; adsOn = savedToggles.ads;
        moveOn = savedToggles.move; noPauseOn = savedToggles.noPause; reviveOn = savedToggles.revive;
        infAmmoOn = savedToggles.infAmmo;
        savedToggles = null;
      }
      allOn = true;
    } else {
      if (allOn) {
        savedToggles = { aim: aimOn, esp: espOn, fire: fireOn, god: godOn, search: searchOn, ads: adsOn, move: moveOn, noPause: noPauseOn, revive: reviveOn, infAmmo: infAmmoOn };
        aimOn = espOn = fireOn = godOn = searchOn = adsOn = moveOn = noPauseOn = reviveOn = infAmmoOn = false;
      }
      allOn = false;
      resetAim();
    }
    paintPanic();
    flash();
    log('todo', on ? 'on' : 'off');
  }
  function paintPanic() {
    if (!el.panic) return;
    el.panic.textContent = allOn ? 'boteim ON' : 'boteim OFF';
    el.panic.style.color = allOn ? '#39d353' : '#ff3b30';
    el.panic.style.borderColor = allOn ? '#39d353' : '#ff3b30';
  }
  function makePanicBtn() {
    const b = document.createElement('button');
    b.id = 'boteim-panic';
    Object.assign(b.style, {
      position: 'fixed', right: '10px', bottom: '10px', zIndex: '100000',
      font: '11px monospace', padding: '4px 8px', background: 'rgba(0,0,0,0.55)',
      border: '1px solid #39d353', borderRadius: '4px', cursor: 'pointer',
    });
    b.addEventListener('click', function (ev) { ev.stopPropagation(); setAll(!allOn); });
    document.body.appendChild(b);
    el.panic = b;
    paintPanic();
  }
  function onKey(e) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if (e.repeat) return;
    if (e.code === CFG.keys.aim) { aimOn = !aimOn; if (!aimOn) resetAim(); log('aim', aimOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.esp) { espOn = !espOn; log('esp', espOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.fire) { fireOn = !fireOn; if (!fireOn) botFire = false; log('fire', fireOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.hud) { cycleHud(); log('hud', hudMode); flash(); }
    else if (e.code === CFG.keys.god) { godOn = !godOn; if (godOn && P) P.hp = P.maxHp; log('god', godOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.search) { searchOn = !searchOn; log('search', searchOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.move) { moveOn = !moveOn; log('move', moveOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.npause) { noPauseOn = !noPauseOn; log('nopause', noPauseOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.revive) { reviveOn = !reviveOn; log('revive', reviveOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.panic) { setAll(!allOn); }
    else if (e.code === CFG.keys.ads) { adsOn = !adsOn; log('ads', adsOn ? 'on' : 'off'); flash(); }
    else if (e.code === CFG.keys.ammo) { infAmmoOn = !infAmmoOn; log('ammo', infAmmoOn ? 'on' : 'off'); flash(); }
  }
  function onMouseDown(e) {
    if (e.button === 0) physFire = true;
    if (e.button === 2) physAim = true;
  }
  function onMouseUp(e) {
    if (e.button === 0) physFire = false;
    if (e.button === 2) physAim = false;
  }
  function onBlur() { physFire = false; physAim = false; }

  function resetAim() {
    botFire = false;
    if (IN) {
      IN.mouseBtns.fire = physFire;
      if (!physAim) { IN.mouseBtns.aim = false; if (IN.state) IN.state.aim = false; }
      ownAim = false;
      if (ownReload) { IN.keys.reload = false; ownReload = false; }
    }
  }

  // ------------------------------------------------------------------ boot / destroy
  function findGame() {
    if (dead) return;
    G = window.__game;
    if (G && G.player && G.enemies && G.input && G.ctx && G.ctx.camera) {
      P = G.player; EN = G.enemies; REMOTE = G.remote; IN = G.input; CAM = G.ctx.camera; WORLD = G.world;
      try { boot(); } catch (err) { fail(err); }
    } else {
      setTimeout(findGame, 300);
    }
  }

  function boot() {
    if (booted) return;
    booted = true;
    statusUntil = performance.now() + 5000;   // mostrar HUD al conectar (modo flash)
    log('conectado. modo:', G.game.mode, '| V=aim B=esp N=fire J=god H=search Y=ads K=move L=nopause U=revive I=ammo O=todo M=hud');

    const origUpdate = P.update;
    P.update = function (dt) {
      try { tick(dt); } catch (err) { fail(err); }
      return origUpdate.call(this, dt);
    };
    el.origUpdate = origUpdate;

    // god mode: anula el daño al jugador local y la penalización de caída
    el.origTake = P.takeDamage;
    P.takeDamage = function (amount, from) {
      if (from) markShooter(from);   // represalia aunque god esté activo
      if (godOn || typeof el.origTake !== 'function') return;
      return el.origTake.call(this, amount, from);
    };
    el.origFall = P.onFall;
    P.onFall = function () {
      if (godOn) return;
      if (el.origFall) return el.origFall.apply(this, arguments);
    };

    // sin pausa: al perder el pointer lock se difiere la decisión 350ms y se
    // re-chequea (el evento puede llegar antes que visibilitychange): pestaña
    // oculta/sin foco (cambio de pestaña/minimizar) = no pausar; pestaña
    // visible con foco (Esc) = pausa normal. Si se re-adquiere el lock, se cancela.
    el.origLock = IN.onLockChange;
    el.lockT = 0;
    IN.onLockChange = function (locked) {
      if (locked) {
        if (el.lockT) { clearTimeout(el.lockT); el.lockT = 0; }
      } else if (noPauseOn) {
        if (el.lockT) clearTimeout(el.lockT);
        const self = this, orig = el.origLock;
        el.lockT = setTimeout(function () {
          el.lockT = 0;
          if (typeof document !== 'undefined' && (document.hidden || !document.hasFocus())) return;
          if (typeof orig === 'function') return orig.call(self, false);
        }, 350);
        return;
      }
      if (typeof el.origLock === 'function') return el.origLock.call(this, locked);
    };

    makeOverlay();
    resizeOverlay();
    makePanicBtn();
    addEventListener('resize', resizeOverlay);
    addEventListener('keydown', onKey, true);
    addEventListener('mousedown', onMouseDown, true);
    addEventListener('mouseup', onMouseUp, true);
    addEventListener('blur', onBlur);

    // el overlay se redibuja en su propio rAF (independiente del frame del juego)
    (function loop() { if (dead) return; try { drawEsp(); } catch (_) {} requestAnimationFrame(loop); })();
  }

  function destroy() {
    if (!booted) { dead = true; return; }
    booted = false; dead = true;
    try { P.update = el.origUpdate; } catch (_) {}
    try { P.takeDamage = el.origTake; } catch (_) {}
    try { P.onFall = el.origFall; } catch (_) {}
    try { if (IN) IN.onLockChange = el.origLock; } catch (_) {}
    try { if (el.lockT) clearTimeout(el.lockT); } catch (_) {}
    try { if (el.panic) el.panic.remove(); } catch (_) {}
    try { if (ownJump && IN) IN.keys.jump = false; } catch (_) {}
    try { el.cv.remove(); } catch (_) {}
    removeEventListener('resize', resizeOverlay);
    removeEventListener('keydown', onKey, true);
    removeEventListener('mousedown', onMouseDown, true);
    removeEventListener('mouseup', onMouseUp, true);
    removeEventListener('blur', onBlur);
    resetAim();
    log('detenido');
  }

  // api de debug: window.__boteim.state() -> qué está haciendo ahora
  function state() {
    return {
      version: '1.4.2',
      mode: G && G.game ? G.game.mode : null,
      gameState: G && G.game ? G.game.state : null,
      aimOn, espOn, fireOn, godOn, searchOn, adsOn, moveOn, noPauseOn, reviveOn, infAmmoOn, allOn, hudMode,
      searching,
      hp: P ? Math.round(P.hp) : null,
      maxHp: P ? Math.round(P.maxHp) : null,
      targetPlayers: CFG.targetPlayers, espPlayers: CFG.espPlayers,
      priority: CFG.priority, stickiness: CFG.stickiness, coneDeg: +lastCone.toFixed(2),
      botFire, physFire,
      remoteCount: REMOTE ? REMOTE.size : 0,
      target: target
        ? { id: target.e.id, dist: +target.dist.toFixed(1), errDeg: +(targetErr * RAD).toFixed(2), hp: Math.round(target.e.hp || 0) }
        : null,
      effectiveFire: IN ? !!IN.mouseBtns.fire : null,
    };
  }

  if (window.__boteim) { log('ya estaba cargado'); return; }
  window.__boteim = { CFG, destroy, state, version: '1.4.2' };

  findGame();
})();
