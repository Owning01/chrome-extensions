# Bitácora

## 2026-09-24 - Primera versión funcional

- Se creó la extensión Manifest V3 en `G:\Proyectos\click-extractor` para seleccionar elementos de páginas Chrome con un clic.
- Se agregaron extracción de texto, HTML, selector CSS, estilos calculados, medidas, captura PNG y ocultación temporal con deshacer.
- Se añadió atajo `Alt+Shift+E`, popup, overlay de selección, fixture local y script de validación.
- Se comprobó con `node scripts/check-extension.mjs` y una prueba E2E en Chrome: panel, captura al portapapeles, ocultar, deshacer y modo ocultar por clic pasaron sin excepciones.
- Se detectó que `captureVisibleTab` requiere `<all_urls>` o `activeTab`; se dejó `<all_urls>` para que la captura funcione también después de abrir la página.
- Chrome 153 no cargó la carpeta solo con `--load-extension` en el perfil de prueba; la verificación E2E se hizo cargando la carpeta con `Extensions.loadUnpacked` de CDP. La instalación normal sigue siendo `Cargar descomprimida` desde `chrome://extensions`.

## 2026-09-24 - Ajuste de permisos y auditoría visual

- Se cambió el permiso de hosts a `<all_urls>` porque `captureVisibleTab` lo exige para recortar y copiar PNG incluso después de interactuar con el panel.
- Se endureció `activeTab()` para preferir la pestaña web activa y usar la página más reciente de la ventana cuando el popup aparece como target activo.
- Se corrigió el script de validación para resolver rutas con `fileURLToPath` en Windows.
- Verificación final: `node scripts/check-extension.mjs` pasó; E2E en Chrome pasó selección, panel, texto, captura, ocultar, deshacer y modo de ocultación, sin excepciones de runtime.
- Se revisó una captura real del panel: la jerarquía, contraste, focus y tamaño de botones son utilizables sobre la página.
- Pendiente: cargar la carpeta desde `chrome://extensions` en el perfil normal del usuario y fijarla en la barra.

## 2026-09-24 - Ajuste de ocultación

- El panel conserva la ficha original después de ocultar, en lugar de recalcularla con `display: none`.
- Se bloquea la ocultación directa de `<html>` para evitar que el panel desaparezca junto con la página.
- La suite E2E volvió a pasar después del cambio, incluyendo captura, ocultar y deshacer.

## 2026-09-24 - Logo propio

- Se creó un logo propio de Click Extract: marco cian, bloque naranja y cursor blanco.
- Se exportaron tamaños 16, 32, 48, 128, 256 y 512 px, más una fuente SVG editable.
- El logo quedó en la action de Chrome, el popup y el panel de selección.
- Se agregó `web_accessible_resources` para que el panel pueda mostrar el asset desde la página.
- Se verificó que el PNG carga realmente en el popup y en el panel, y la E2E siguió pasando.

## 2026-09-24 - Bloqueador integrado

- Se añadió un bloqueador estándar dentro del popup de Click Extract, sin técnicas de evasión anti-adblock.
- `declarativeNetRequest` administra 17 reglas locales para redes publicitarias conocidas.
- Se añadieron filtros cosméticos reutilizables, interruptores independientes y pausa por dominio.
- Se detectó y corrigió la normalización de allowlist para dominios sin esquema, incluyendo `127.0.0.1` y `localhost`.
- La E2E del bloqueador pasó: estado inicial, logo, toggles, allowlist, exclusiones DNR y estilo cosmético.
- La E2E original de Click Extract también pasó después de integrar el bloqueador.

## 2026-09-24 - Corrección de estado del bloqueador

- El interruptor principal ahora pausa red y filtros cosméticos juntos, evitando un estado ambiguo de "Pausado" con filtros todavía visibles.
- Al reanudar, el usuario puede volver a activar los cosméticos de forma independiente.
- La E2E ampliada pasó: pausa maestra, reanudación, allowlist, exclusiones DNR y estilo cosmético.

## 2026-09-24 - Colapso de espacios publicitarios

- La evidencia del fixture mostró que el iframe de DoubleClick quedaba en `display:none`, pero su contenedor de 280 px seguía visible.
- Se amplieron los marcadores cosméticos y se añadió un observador para detectar contenedores publicitarios grandes, vacíos, con iframe de anuncio o fondo rayado.
- Los contenedores se colapsan mediante un atributo temporal y se restauran al pausar el filtro cosmético o el sitio.
- La regresión E2E pasó para espacio inicial y para un contenedor agregado dinámicamente; la tarjeta normal siguió visible.

## 2026-09-24 - Ajuste conservador del heurístico

- El colapso por fondo rayado ahora exige un contexto publicitario cercano; un bloque decorativo vacío sin iframe o marcador de anuncio permanece visible.
- La prueba sintética verificó el iframe publicitario colapsado y el bloque visual neutral sin marcar.

## 2026-09-24 - Endurecimiento de filtros y observador

- Se redujeron los selectores cosméticos a vendors, atributos de datos y nombres de slot exactos para no ocultar clases como `ad-free`, `gpt` o `non-sponsored`.
- Las marcas colapsadas ahora guardan motivo y tamaño, y se reconcilian cuando un nodo cambia o deja de ser un slot.
- El observador coalesce raíces, escanea solo el subárbol relevante y cubre antecesores cercanos; la allowlist normaliza URLs y dominios de subdominios.
- El fixture incorpora controles negativos y la E2E verificó anuncio, iframe dinámico, reconciliación, fondo rayado con contexto publicitario y allowlist www/subdominio.

## 2026-09-24 - Corrección del barrido dinámico

- Se detectó que `HTMLCollection.children` no expone `forEach`; el barrido dinámico lanzaba una excepción y dejaba el contenedor vacío visible.
- Se reemplazó por `Array.from(root.children)` y se verificó novamente el colapso inicial, dinámico y la reconciliación.

## 2026-09-24 - Segunda revisión de filtros

- El popup ahora consulta primero la pestaña activa/enfocada y solo usa un fallback reciente si no hay una pestaña web activa.
- Los iframes se validan por hostname real, no por subcadena de `src`, para no ocultar URLs con `doubleclick.net` en query o data URL.
- Se quitaron prefijos genéricos como `anuncio-*`; los marcadores genéricos se reconcilian por motivo y las raíces pendientes conservan ancestros y tienen fallback documental.
- La E2E final verificó controles negativos, iframe legítimo con dominio en query, iframe publicitario, texto/controladores re-clasificados y allowlist con subdominio.

## 2026-09-24 - Bloqueador v2 con listas automáticas

- Se incorporaron EasyList, EasyPrivacy y Fanboy Annoyance con actualización por Alarm cada 12 horas, cuotas por fuente, parser UMD y 61 reglas builtins de respaldo.
- Se añadió la página `options.html` para categorías, allowlist, fuentes HTTPS personalizadas, actualización manual, diagnóstico y estados de carga, vacío y error.
- Se endureció la compilación DNR: límite de 15.000 reglas, initiator correcto para allowlist, rechazo de regex, navegación principal y campos desconocidos; las allow rules de fuentes personalizadas no pueden desactivar protecciones.
- Se añadió cache LKG con generación pendiente/anterior y cache cosmética compacta para que los content scripts no cargan toda la cache de red.
- Verificación: 14 pruebas unitarias pasan, `node scripts/check-extension.mjs` pasa, E2E real confirma 3 listas, 14.185 DNR, pausa, categorías, allowlist, CSS remoto y options responsive.
- Pendiente: recargar la carpeta en el perfil normal de Chrome y validar el sitio real; la captura PNG con CDP depende de una ventana visible y no es una señal fiable del test headless.

## 2026-09-24 - Cierre de seguridad y auditoría visual

- Se corrigió la carga cosmetics para leer solo `clickExtractorAdblockCosmetics`, sin arrastrar la cache de red a cada pestaña.
- Se endurecieron las reglas DNR contra wildcard-only, navegación principal, regex, campos desconocidos y allow rules de fuentes personalizadas.
- Se añadió recuperación LKG para una instalación DNR fallida y un test que verifica que la generación anterior queda intacta.
- Se corrigieron estados de UI, controles que quedaban deshabilitados y tamaños táctiles; la auditoría visual quedó en `anti-slop/audit-001-2026-09-24.md`.
- Verificación final: 15 pruebas unitarias, check-extension, E2E de listas/DNR/allowlist, CSS remoto, options, toggles y responsive pasan.

## 2026-09-24 - Commit DNR por generación

- Se reemplazó la mutación remove+add única por staging: add de una generación libre, `getDynamicRules` de preflight, verificación y solo después remove de la generación anterior.
- Se agregó un rango por slots con 4 generaciones, una cuota safe de 30.000, 1.000 de headroom y un máximo de 14.500 reglas por generación; unsafe y regex quedan en cuotas reservadas de 5.000 y 1.000.
- Un fallo de add o verify limpia el staging y conserva la generación anterior; un fallo de remove intenta limpiar staging y queda marcado como degradado, sin envenenar locks.
- Se agregaron regresiones para fallo de verify y fallo de instalación DNR; la suite queda en 18 pruebas.

## 2026-09-24 - Provenance y runtime hostil

- El updater conserva HTTPS, redirect:error, credentials omit, timeout, streaming cap, origin check y validación de IP/sufijos privados; el mensaje de un content script ya no puede elegir la URL.
- Se agregaron guardas de replay/downgrade por Version, Last-Modified y checksum. Allow, redirect y header actions quedan fuera de la cache compilada.
- Se añadió un listener de storage para reconciliar DNR después de cambios externos y una fixture CSP para probar style-src none y reparación de style removido.
- La firma criptográfica con clave pinneada queda bloqueada hasta disponer de una public key/manifest firmado; no se usa una clave falsa ni se presenta FNV como firma.

## 2026-09-24 - Churn DNR, rulesCount real y aislamiento nucleo/usuario

- La sonda `excludedTopDomains` ahora se persiste en `clickExtractorAdblockDnr` (sello de mayor de Chrome mas inferencia desde las reglas instaladas): `ADBLOCK_GET_STATE` dejo de llamar `updateDynamicRules` al despertar el worker (regresion con 0 llamadas; antes 10 frente a 8). La cache de filtros tampoco se reescribe al leer: `trimCacheToByteBudget` dejo de medir su propio `estimatedBytes` y `updateCacheCounts` preserva la clave `pending`.
- `rulesCount` sale de `getDynamicRules()` (lecturas concurrentes comparten viaje) y `desiredRuleCount` expone el conteo deseado por separado; regresion con regla huerfana: 66 reales frente a 65 deseadas.
- `commitRuleGeneration` instala nucleo (ids 1001-1999) y usuario (slots desde 10.000) en pasos independientes con verificacion y rollback propios; cambiar listas ya no reescribe reglas base (regresion en ambos sentidos: vaciar las tres listas y reencender una).
- `content.js` exige `event.isTrusted` en los tres caminos de ocultar/capturar (botones del panel, `onClick`, `onKeyDown`) y `check-extension.mjs` exige al menos 3 gates ademas de DNR_PROBE_KEY, builtinsChanged/dynamicChanged, resolveInstalledRuleCount y coveringAllowlistEntry.

## 2026-09-25 - P0 de auto-update: transaccion durable, SSRF pinneado y blast radius

- El veredicto del reviewer (NO-GO auto-update) venia sin detalle por P0 y con refs de `background.js:178/206-212` inexistentes (el archivo tiene 174 lineas); se trabajo sobre evidencia real: `background.js:86` (`.catch(() => {})`), `manifest.json:15` (`<all_urls>`), `onAlarm -> performUpdateSafely({}) -> allSources()` (incluia fuentes propias) y `normalizeAllowlist` (aceptaba `com`).
- Transaccion durable: journal `clickExtractorAdblockDnrTxn` (phase/slot/stagedIds) escrito antes de la primera mutacion DNR, confirmado con `clearDnrJournal` tras verificar; `reconcileDnrJournal` corre en `initialize()` antes de compilar y borra solo los ids staged (la generacion vieja sirve de LKG). Regresion: kill en staging deja 2 slots ocupados y el worker nuevo converge a 1.
- SSRF pinneado: `PINNED_UPDATE_HOSTS` exige host exacto para las tres listas integradas; la descarga automatica (alarm/arranque) excluye fuentes propias; las propias requieren `chrome.permissions.contains` y `options.js` pide `chrome.permissions.request` por origen. `host_permissions` bajo a los dos hosts pinneados + `optional_host_permissions: https://*/*` (verificado en docs: DNR da acceso implicito a block y `activeTab` cubre action, commands, captureVisibleTab y executeScript).
- Estado durable: `background.js` ya no se traga el fallo de `initialize`; `recordStartupFailure` persiste `update.reason='startup'` + `startupRetries`, reactiva el alarm a 1 minuto (tope 5, luego 12 h) y `clearStartupFailure` lo sanea al converger. `handleMessage` tambien persiste el fallo si el popup provoke el arranque.
- Blast radius de la allowlist: `allowlistEntryIsScoped` + `OVERBROAD_ALLOWLIST_DOMAINS` rechazan entradas de una sola etiqueta y sufijos publicos; una pausa de `www.com`/`co.uk` habria apagado el bloqueo de todo `.com`/`.co.uk` (no hay PSL en el bundle). Regresion: toggle de `https://com/` rechaza y una allowlist vieja con `com` se purga al siguiente write.
- Verificacion: 29 tests verdes (4 nuevos) y `node scripts/check-extension.mjs` con 8 aserciones nuevas (host_permissions sin `<all_urls>`, pinneado, automatic, journal, startup durable, scope de allowlist).
- Pendiente: la firma criptografica del payload sigue requiriendo public key pinneada; sin E2E de captura PNG (falla en CDP/headless) el estrechado de permisos se valida solo por razonamiento de docs, no en navegador.

## 2026-09-25 - Listeners en top-level: la alarma ya no se pierde al despertar el worker

- Un review con snapshot desactualizado marcaba como P0 "initialize/listeners solo se registran al primer mensaje, la alarma puede no despertar el SW". Era REAL: `chrome.alarms.onAlarm` se registraba dentro de `installListeners()`, invocado solo desde `initialize()` (onStartup/onInstalled/primer mensaje). Con el worker frio, el evento de alarma no tinha receptor -> la revision automatica solo ocurria si el usuario abria popup/options en esa sesion.
- Fix: `installListeners` se exporta en la API congelada y `background.js` lo invoca en top-level (`Adblock?.installListeners?.()`), antes de registrar `chrome.commands`. El handler de la alarma ahora llama `await initialize()` primero (converge journal/cache/DNR) y recien despues chequea `enabled`/`autoUpdate` y descarga; si falla, `recordStartupFailure` reagenda.
- Claims del mismo review que resultaron FALSOS (verificados, no se tocaron): `content.js:107` no rompe `node --check` (es un template literal); los cosmeticos remotos llegan por la cache compacta `clickExtractorAdblockCosmetics` (el content script nunca leyo `clickExtractorAdblockFilters` por diseno: pesa hasta 8 MB); `addSource` acepta `message.source` y `removeAllowlist` acepta `message.domain`; `getState` si expone `lastUpdateAttempt`, `filterVersion`, `source.lastSuccess` y `source.error`; `onAlarm` si respeta `autoUpdate`.
- Se agregaron 2 tests (cache compacta de cosmeticos con selector real descargado; registro top-level + alarma que converge) y 3 aserciones estaticas. Suite: 31 pass / 0 fail; `check-extension.mjs` OK.

## 2026-09-25 - Allow rules fuera de compileRules y cola de actualizaciones

- Otro lote del mismo review (P0/P1) mezclaba claims reales con falsos. Reales: (a) `updateFilters` era single-flight puro: un pedido manual (o con `sourceIds`) que llegaba durante una descarga en vuelo se perdia en silencio y el llamador recibia el estado del vuelo anterior; (b) `compileRules` tenia la maquinaria de allow rules (rama `append(entry,'allow')`, `priority === 3`, cola `allowRules: []`) aunque hoy estaba vacia: ruta latente a reglas `allow` de prioridad 3 desde una lista remota.
- Fix (a): `queuedUpdateOptions` + `queuedUpdatePromise`. Un pedido explicito se encola, espera turno y devuelve el estado de SU propia corrida; los automaticos no se encadenan (la proxima alarma los cubre). El seed de `initialize()` y un clic en "Actualizar" ya no se pisan.
- Fix (b): se elimino la rama allow de `compileRules` (queda `dnrRule(condition, 'block', ...)`, prioridad 1-2 sola) y la cola `allowRules`/`allowIndex`. El parser ya rechazaba `@@` y `normalizeParsedSource` ya hacia `const allowRules = []`: la prohibicion queda ahora en las tres capas, con test que inyecta `allowRules` en la cache y verifica que ninguna regla instalada sea `allow` ni contenga esos hosts.
- Claims de este lote que resultaron FALSOS (verificados): `content.js` lee `clickExtractorAdblockCosmetics` ademas de settings y su `onChanged` mira ambas claves (el CSS remoto si llega y se actualiza); `activeCosmeticRules` ya exige fuente configurada + `sourceUrl` coincidente + `schemaVersion` + enabled + categoria; hay budget TOTAL de cache (`CACHE_MAX_BYTES` 8 MB con `trimCacheToByteBudget`), no 50x8 MB; el timeout del `AbortController` se limpia en el `finally` del `try` que incluye `readResponseText`, asi que cubre la lectura del body (no hay slowloris); la pausa usa `excludedInitiatorDomains`/`excludedTopDomains` (el `excludedRequestDomains` que se ve en `compileRules` viene de la opcion `~domain=` del filtro, que es lo correcto); `performUpdate` usa `mapWithConcurrency(candidates, 3)`, no `Promise.all`; las allow rules remotas no se aceptan (doble bloqueo); regex no se compila nunca (`normalizeNetworkEntry` devuelve null) y `urlFilter` esta limitado a 2048 chars.
- Tests afectados por el encadenado: dos tests simulaban "worker muerto" esperando un drain fijo; ahora esperan quiescencia por la API publica (`getState().updating === false`) antes de inyectar el estado interrupted, que es la simulacion honesta (un worker muerto no arrastra escrituras). Suite: 33 pass / 0 fail, estable en 3 corridas; `check-extension.mjs` OK con 2 aserciones nuevas.

## 2026-09-25 - Matriz options<->adblock y E2E real (18/18)

- Lote del review sobre el contrato de la UI: los "mismatches" (ADD_SOURCE con `message.source`, REMOVE_ALLOWLIST con `domain`, `lastUpdateAttempt`/`filterVersion`/`lastSuccess`/`error`, `ADBLOCK_GET_DIAGNOSTICS`) ya estaban soportados; ahora hay un test que lo prueba contra el modulo real en ambas formas de mensaje, mas el payload de diagnostico. Unico cambio de API: se elimino el duplicado `activeSourceCount` (identico a `sourceCount`, que la UI rotula "listas activas": el duplicado era lo que generaba la confusion del claim).
- Se escribio `test/e2e-options.mjs`: E2E de options.html en un Chromium real, talking CDP crudo (fetch + WebSocket nativo, sin dependencias ni Playwright). 18/18 verificaciones: render, `#source-count`/`#last-attempt`/`#filter-version`/`#source-list`, `ADBLOCK_GET_DIAGNOSTICS` con el bloque de seguridad, baja de la allowlist desde el boton de la UI (contrato `{domain}`) y consola/carga limpias.
- Trampas discovered al escribir ese E2E (importantes para cualquier E2E de extension en esta maquina): (a) Chrome estable 153 ignora `--load-extension` salvo `--disable-features=DisableLoadExtensionCommandLineSwitch` y aun asi la pagina responde `ERR_BLOCKED_BY_CLIENT`; el Chromium de Playwright (`D:/UserData/ms-playwright/chromium-*`) si lo carga; (b) el id de una extension desempaquetada NO es un SHA-256 del path (se descubre por targets o por el WebUI `chrome://extensions`); (c) el service worker MV3 es perezoso y puede no listar target alguno; (d) el estado llega despues del DOM (hay que esperar filas, no un sleep fijo); (e) `ADBLOCK_TOGGLE_SITE` necesita `activeTab` (concesion por gesto), asi que una pagina abierta por CDP no ve la URL de la pestaña: el E2E siembra la allowlist por storage y valida la baja desde la UI; (f) la baja recompila DNR y tarda mas de 1s, hay que pollar.
- Verificacion final: 34 tests node en verde, `check-extension.mjs` OK y E2E 18/18 reproducible. Sigue pendiente la firma criptografica y la validacion manual de la captura PNG (no automatizable en headless).

## 2026-09-25 - Patrones ||* y politica de puertos

- Probe del reviewer confirmado: `parseFilterList('||*=x')` devolvia una networkRule block con `urlFilter: '||*=x'`, que Chrome rechaza por esquema ("A pattern beginning with ||* is not allowed"): una sola linea de una lista remota (o una cache envenenada) hacia fallar `updateDynamicRules` y dejaba el worker en degradado con la generacion anterior.
- Fix en las dos capas: `filters.js:isValidUrlFilter` y `adblock.js:isSafeUrlFilter` rechazan `||*` (y todo `||*...`) y ahora tienen una regla global EXPLICITA (`isGlobalUrlFilter`: cuerpo sin ancla util o solo de comodines/separadores) en vez de depender solo de la longitud. `|banner|`, `||a*`, `*ads=` y `||ads.example^$script` siguen compilando (verificado: el test de parser lista ambos lados).
- Politica de fuentes propias decidida y aplicada: `validateSourceUrl` rechaza cualquier puerto explicito (`if (parsed.port) return false`); `https://host:443` se normaliza y se acepta, `8443`/`9443` se rechazan. Razon: un puerto alternativo abre superficie a servicios internos con TLS valido y rompe el pinneado de origen. En consecuencia `assertPinnedSourceUrl` ahora compara el ORIGEN completo de las listas integradas (`https://<host>`), no solo el hostname.
- Nota: un test existente de `filter-parser` daba por valido `https://sub.example.com:8443/`; se movio al lado de los rechazos (el cambio de politica es explicito, no un accident).
- El E2E gano la invariante DNR en Chrome real (desde la pagina de opciones con `chrome.declarativeNetRequest.getDynamicRules`): 13.045 reglas instaladas, todas `block`, cero `||*`, cero filtros globales, cero `regexFilter`. Eso prueba en el navegador lo que el fake no puede (el fake no valida esquema DNR).
- Verificacion: 36 tests node en verde (2 nuevos: matriz de patrones + cache envenenada), `check-extension.mjs` con 2 aserciones nuevas (doble gate `||*` y puerto), E2E 23/23.

## 2026-09-25 - Storage vacio (falso P0) e invokeChrome a prueba de APIs void

- Claim "P0 probado con mock": `normalizeSettings` pasaria `candidate=null` a `sourceMetadata` y `value.enabled` lanzaria TypeError, rompiendo la primera ejecucion. **Falso**: `sourceMetadata` arranca con `const source = isObject(value) ? value : {};` e `isObject` exige `Boolean(value)`, asi que `null` se convierte en `{}`; `candidate` solo puede ser `null` y nunca un objeto invalido. Los 37 tests de la suite arrancan con storage vacio (el fake no trae nada) y el E2E corre contra un perfil recien creado: `initialize()` responde con 3 fuentes y 13.045 reglas. Se agrego el test explicito "un storage recien instalado inicializa sin settings guardados" para que el escenario quede documentado.
- Claim 2 (este si era ENDURECIMIENTO real): `invokeChrome` resolvia por callback, promesa o valor sincrono, pero si una API no devolvia nada **y** no llamaba la callback, la promesa quedaba colgada para siempre. Hoy no es alcanzable (`invokeChrome` solo se usa con `alarms.get`, `storage.*`, `declarativeNetRequest.*` y `tabs.query`, todas con promesa en MV3) y `createAlarm` tenia su propio wrapper que ya cubria el caso void: era exactamente la trampa que el reviewer describia, a un wrapper de distancia.
- Fix: `VOID_CHROME_METHODS` (create, clear, cancel, setTitle, setBadgeText, setBadgeBackgroundColor) resuelve al instante cuando el retorno es `undefined`, mas un timeout de 20 s que rechaza con `Chrome API sin respuesta: <metodo>` en vez de dejar el worker colgado (queda persistido por `recordStartupFailure`). `createAlarm` se unifico sobre `invokeChrome` (un solo wrapper), con lo que la rama void queda ejercitada por todos los tests que crean alarma.
- El E2E subio el timeout de CDP a 30 s: con 39 procesos de Chrome en la maquina, una corrida dio `timeout en Runtime.enable` y la siguiente dio 23/23. Es flakiness del entorno, no del E2E.
- Verificacion: 37 tests node, `check-extension.mjs` con 1 asercion nueva (VOID_CHROME_METHODS + timeout), E2E 23/23.

## 2026-09-25 - Fuzz de settings sembradas: claims falsos, un defecto real de calidad

- El review insistio con que `sourceMetadata` crea `const source = isObject(value) ? value : {}` pero luego lee `value.enabled`/`value.etag` (eso es el estado de un fix anterior suyo, no del archivo actual: las seis lineas usan `source.*`) y que su mock con settings sembradas rompia `ADBLOCK_GET_STATE`. Para no repetir el ida-y-vida, arme un fuzz de 24 formas corruptas de settings sembradas (sources null/string/array, customSources con null/url null, allowlist con null/5/{}, categories string, update con status invalido, schemaVersion string, valor primitivo) ejecutando `initialize()` + `GET_STATE` en cada una.
- Resultado: **24/24 sin crash**. `sourceMetadata`, `normalizeCustomSource` (`if (!isObject(value)) return null`) y `normalizeAllowlist` son null-safe.
- El fuzz si destapo un defecto real: `normalizeDomain` hacia `String(value)`, asi que una entrada **no-string** en la allowlist se normalizaba a una IP con aspecto de dominio (`5` -> `0.0.0.5`) y llegaba a `excludedInitiatorDomains` de todas las reglas. Fix: `normalizeDomain` exige `typeof value === 'string'` en `adblock.js` y en la copia de `content.js` (mismo criterio, evita el mismo desajuste de comparacion).
- El fuzz quedo como test permanente ("settings sembradas hostiles nunca rompen initialize ni GET_STATE", 14 formas) con la asercion de que ninguna entrada de allowlist sea no-string ni una IP de la normalizacion. Suite: 38 tests, checker OK, E2E 23/23.
- La allowlist quedo consciente de ancestros: `siteAllowed`/`isDomainAllowed` cubren subdominios como DNR y `toggleSite` rechaza alternar un subdominio cubierto con un mensaje que indica que excepcion quitar; jamas borra la entrada padre. Suite en 24 pruebas y check OK.
- Trampa: los tests drenan 12 ticks antes de instanciar un modulo nuevo (`installModule` async) porque los modulos viejos escribian snapshots en `globalThis.chrome` y contaminaban el test siguiente. Pendiente: firma con clave pinneada y E2E OOPIF (puerto 9284).## 2026-09-25 - Auditoría fresca (dos agentes) sobre el snapshot actual: 6 bugs reales corregidos

Reauditoría con dos subagentes críticos (motor: adblock.js/background.js; superficies: content.js/options.js/popup.js/manifest/checker) instruidos explícitamente a no arrastrar hallazgos viejos. Cada hallazgo fue VERIFICADO en el código actual antes de tocar nada.

Corregidos (con test de regresión):
- **P1 · la pausa del usuario se perdía al fusionar exclusiones**: `mergeDomains` ordenaba alfabéticamente y recortaba a 100; con una regla que ya traía 100 `excludedInitiatorDomains`, la entrada del usuario (p. ej. un host que ordena al final) era la descartada y el sitio pausado volvía a bloquear. Ahora las pausas van primero en el merge. Regresión: regla con 100 exclusiones + pausa `zzz-pausado.example` → la pausa sigue presente.
- **P1 · una regla muerta se convertía en bloqueo global**: si `initiatorDomains ⊆ excludedInitiatorDomains` (p. ej. `$domain=a.com|~a.com`), `assignDomainConstraint` ponía solo la exclusión y compilaba la regla como bloqueo en todo internet menos a.com — ampliación de radio controlada por la lista remota. Ahora la función devuelve `false` y `compileRules` descarta la regla.
- **P1 · `storage.local` reventaba la cuota de 10 MB y dejaba las actualizaciones MUERTAS**: la escritura pendiente guarda cache + espejo cosmético + copia LKG completa en un solo `set`; con la cache en 8 MB el triple no entra, Chrome rechaza el set entero y cada actualización posterior fallaba igual (bloqueo congelado hasta un reset). `CACHE_MAX_BYTES` bajó a 4 MB y `writePendingCache` tiene cascada: con LKG → sin LKG → cache recortada a la mitad.
- **P2 · procedencia**: el guardia anti-downgrade comparaba el `! Last modified:` interno de la lista contra la cabecera HTTP del fetch siguiente; una lista con fecha futura quedaba en error permanente (incluso con `force`). Ahora `metadata.lastModified` guarda la fecha HTTP y la interna queda en `listLastModified`.
- **P2 · `toggleSource`/`removeSource` leían settings fuera del lock**: dos toggles encimados leían el mismo snapshot y el segundo se perdía. Toda la resolución de la fuente pasó dentro de `withSyncLock`.
- **P2 · la cola de actualizaciones moría con la corrida en vuelo**: `updatePromise.then(...)` sin handler de rechazo descartaba el pedido explícito encolado si la descarga anterior fallaba (y le devolvía su error). Ahora se ejecuta igual; `updating` también incluye `queuedUpdatePromise`.
- **P2 · residuo de la sonda `excludedTopDomains`**: si el worker moría entre agregar y quitar la sonda (id 1999, sin `resourceTypes`), quedaba una regla bloqueante que inflaba `rulesCount` y forzaba un recompilado en cada sincronización. `removeProbeResidue()` la limpia en cada arranque.
- **content.js**: `elementText` copiaba el `value` de un `input[type=password]` al portapapales del sistema (fuga de datos) → ahora enmascara; el atajo Delete/Backspace pedía `state.active && state.selected`, imposible a la vez (`selectElement` deja `active=false`), o sea nunca ocultaba nada → corregido; `undoHide` hacía `pop()` antes de validar y se quedaba atascado si el elemento superior se había desconectado → ahora recorre la pila; `onMouseDown` sin `isTrusted` dejaba que un `dispatchEvent` de la página le robara sus handlers → gate agregado.
- **options.js**: al quitar una fuente el permiso de host quedaba en el perfil para siempre → ahora se revoca; una URL no-HTTPS o con puerto alternativo pedía permiso antes de ser rechazada → se valida antes de pedirlo.
- **check-extension.mjs**: allowlist exacta de permisos (agregar `tabs`/`cookies`/`webRequest` pasaba el check), orden de `content_scripts` (`filters.js` primero: el `.includes` anterior dejaba pasar el orden invertido, que rompe los cosméticos remotos en silencio), `all_frames`/`matches` abiertos, `web_accessible_resources` limitado a `assets/*` (y el manifest ahora expone solo el logo de 32 px, el único que usa el content script), gates de `isTrusted` **atados a cada handler** en vez de contar, prohibición de `storage.local.get()` sin array en content.js, y aserciones de máscara de contraseña y del recorrido de `undoHide`.
- `web_accessible_resources`: `assets/*` → `assets/click-extract-logo-32.png` (menos superficie de fingerprinting; `use_dynamic_url` se descartó porque rompería `chrome.runtime.getURL` del panel).

Hallazgos revisados y NO corregidos (con motivo):
- Cache hasta 17.000 reglas mientras la generación compila 14.500: desperdicio de quota, pero con el presupuesto en 4 MB ya no arriesga la cuota; recortarlo requiere cambiar el reparto round-robin (riesgo de regresión de cobertura).
- `isWebTab` depende de `tab.url`, que sin permiso `tabs` viene `undefined`: es el artefacto que ya vimos en el E2E (página abierta por CDP, sin `activeTab`). El flujo real (clic en la action o atajo) sí tiene el grant. Agregar `tabs` daría warning de "leer tu historial"; no lo agrego sin tu decisión.
- `enabled: false` deja `cosmetic: false` sin restaurar: es una decisión de producto coherente (bloqueo apagado ⇒ cosméticos apagados) y el usuario lo vuelve a prender desde el panel.
- Falta de permiso en una fuente propia durante un update manual se muestra como error: el mensaje es accionable ("Falta permiso de acceso a X"); ocultarlo escondería la configuración.
- Barrido profundo del observer (P1 de performance) y a11y (toast sin `role="status"`, foco perdido al re-renderizar options, `outerHTML` sin cota): requieren perf profiling y un E2E de accesibilidad; quedan anotados, no tocados a ciegas en este lote.

Verificación: 44 tests node (6 nuevos), `check-extension.mjs` con 15 aserciones nuevas, E2E 23/23 en Chromium real.


## 2026-09-25 - Seed inicial: ya existia, no se duplica

- El review propuso agregar un seed en background onInstalled/onStartup. **Ya existe dentro de initialize()** (dblock.js: if (shouldSeed && settings.autoUpdate) void updateFilters().catch(() => {})), con las dos condiciones exactas que se pedian (sin cache + autoUpdate) y sin bloquear el arranque. ackground.js llama initializeAdblock() en top-level, en onStartup y en onInstalled: agregar updateFilters() ahi duplicaria la descarga en cada despertar del worker.
- Verificado con 2 tests nuevos: con storage vacio y autoUpdate on, initialize() devuelve **antes** de que termine la descarga (la cache sigue vacia al volver, las 61 reglas base ya estan instaladas) y despues la cache queda con las tres listas y la generacion recompilada; con autoUpdate off no se descarga nada; con cache previa un worker nuevo no vuelve a sembrar.
- check-extension.mjs ahora lo blinda: exige la forma if (shouldSeed && settings.autoUpdate) void updateFilters() dentro de initialize(), prohibe updateFilters dentro de los bloques onStartup/onInstalled de background, y exige la inicializacion top-level. Suite: 46 tests, checker OK, E2E 23/23.

## 2026-09-25 - Presupuesto de bytes por regla y cosmeticos verificados en Chrome

- Lote de review con siete puntos; verificados uno por uno contra el archivo actual. Falsos (stale): compileRules ya no tiene rama allow ni priority = 3 (dblock.js compila dnrRule(condition, 'block', ...) con prioridad 1-2 y hay test que inyecta llowRules en la cache); no existe un campo isUrlFilter (solo isUrlFilterCaseSensitive, que es el valido de DNR); ||* y los filtros globales se rechazan en los DOS gates; la allowlist ya se capea y las pausas van al frente del merge; MAX_CUSTOM_SOURCES = 8 (no 50) y CACHE_MAX_BYTES = 4 MB con cascada de cuota; todos los storageRemove estan awaitados.
- Real y nuevo (P1, preventivo): una condicion con 100 excludedInitiatorDomains + 100 excludedTopDomains puede pasar de 2 KB, y una sola regla asi haria que Chrome rechace el LOTE en updateDynamicRules, congelando la generacion. 	rimConditionToByteBudget recorta por el final de los arrays (las pausas del usuario van SIEMPRE al frente, asi que nunca se tocan) y descarta la regla solo si ni asi entra. Regresion actualizada: la regla con 100 exclusiones largas se sigue instalando, la pausa sigue presente y en indice 0, y ninguna condicion instalada supera 2.048 bytes.
- Endurecimiento en content.js: ctiveCosmeticRules comparaba data.sourceUrl solo si venia presente (data.sourceUrl && data.sourceUrl !== source.url), asi que una entrada de cache huerfana sin URL pasaba. Ahora exige igualdad estricta con la fuente configurada.
- E2E，现实链 completo: el servidor local ahora sirve /ads con un slot class="ad-container" y el E2E abre esa pagina en Chromium real y verifica que el CSS cosmetico se aplica (status ctive), que el selector builtin queda display:none y que el contenido legitimo no se toca. E2E 26/26 (antes 23): la cadena settings -> cache compacta -> content script -> CSS queda probada en navegador, no solo la presence de reglas en la cache.
- Pendiente sin cambio (conocido): la firma criptografica del payload. Las guardas de procedencia (Version/checksum/Last-Modified, ahora comparando fecha HTTP contra fecha HTTP) cubren replay y downgrade, pero no autenticidad: hace falta la public key pinneada. Suite: 46 tests, checker OK, E2E 26/26.

## 2026-09-25 - Compatibilidad: el piso de Chrome ya estaba; el checker ahora lo vigila

- Claim: "manifest no fija minimum_chrome_version" y "README/manifest no lo documentan". **Falso**: manifest.json:5 tiene "minimum_chrome_version": "120" y el README lo dice en la seccion de instalacion ("La extension requiere Chrome 120 o posterior"). El motor usa excludedInitiatorDomains (Chrome 101+), cubierto por ese piso; la unica propiedad sensible a la version es excludedTopDomains (145+), que ya tiene sonda persistida y fallback explicito a solo-iniciador con test.
- Claim: "ensureAlarm envuelve alarms.create como Promise (Chrome 111+)". **Engañoso**: createAlarm delega en invokeChrome, que resuelve por promesa, por callback o por retorno void (VOID_CHROME_METHODS incluye create), mas un timeout de 20 s. No exige soporte de promesas de alarms.
- Unico hueco real: el checker solo exigia que minimum_chrome_version estuviera presente, no su valor (bajarlo a 100 habria roto excludedInitiatorDomains sin que nada lo notara). Ahora valida >= 120, verificado con prueba negativa (piso 100 -> el checker falla; restaurado -> OK).
- Trampa recordada: la prueba negativa inicial escribio el manifest con Set-Content -Encoding UTF8, que en Windows PowerShell 5.1 mete BOM y rompio JSON.parse. Reparado con File.WriteAllText(..., UTF8Encoding(False)); manifest.json quedo sin BOM y el E2E sigue en 26/26.

## 2026-09-25 - Lista maliciosa end-to-end: que puede y que no puede hacer una lista comprometida

- El review pedia rechazar **, |*/, ||** y agregar un test de lista maliciosa. Matriz medida sobre el binario actual: las 20 formas salvajes (*, **, ***, ||*, ||**, |*/, |*|*, |*|, ||^, ^|, ||, |, ^, ||*, *, |*, ^*, ||*||*, /*, /, ||*ads.example^) ya dan **0 reglas de red**; las legitimas (*ads=, ||a*, |banner|, ds/*, ||ads.example^=...|~...) siguen compilando. El rechazo venia de isGlobalUrlFilter + el prefijo ||*, en los DOS gates. Lo que faltaba era la prueba, no el codigo.
- Nuevo test "una lista remota maliciosa no puede neutralizar nada de lo que ya esta instalado": la lista viaja por fetch -> parser -> cache -> compile -> DNR (no se inyecta la cache a mano como en otros tests) e incluye allow rules de hosts protegidos, redirect, header, removeparam, document, los 6 patrones globales, una regla muerta (domain=solo|~solo), un filtro de 2.000 caracteres y dos reglas legitimas. Verifica las 6 propiedades: solo block rules; las protecciones base de doubleclick y googlesyndication siguen instaladas; los globales y la regla muerta no llegan a DNR; el filtro gigante se descarta; las reglas legitimas SI se instalan (envenenamiento parcial, no total); la pausa del usuario sobrevive en cada regla con exclusiones; y la generacion no queda degradada.
- Matriz de comodines fijada tambien en 	est/filter-parser.test.mjs (24 patrones) y nueva asercion del checker que exige el rechazo de solo-comodines en ambos gates. Suite: 47 tests, checker OK, E2E 26/26.
- Limite honesto de esta defensa: contiene, no autentica. Una lista comprometida puede agregar bloqueos propios (su trabajo) pero no desactivar protecciones, redirigir, tocar cabeceras ni romper la generacion. Para que una lista comprometida no pueda inyectar contenido arbitrario hace falta la firma con clave pinneada, que sigue pendiente.

## 2026-09-25 - Sync reactivo (huella+debounce), legacy cosmetico y lost-update de settings

- P1 del review: el listener de storage.onChanged llamaba synchronizeRules() en cada escritura, y una actualizacion escribe status -> cache -> metadata -> status final, es decir 4-5 recompilaciones de la generacion completa (cada una relee hasta 30k reglas de DNR y compila ~14.500) para el mismo conjunto de reglas. Ahora: (1) debounce de 250 ms que agrupa la rafaga y (2) huella de las ENTRADAS de compileRules (ids+revision+longitud de las fuentes, toggles, allowlist, categorias, resultado de la sonda) que se cachea en memoria solo al compilar con exito; si coincide, el sync reactivo no toca DNR. La huella es en memoria a proposito: entre despertares initialize() compila entero, asi que no hace falta persistirla ni sumar una clave de storage. Las rutas explicitas (init, popup, options, alarm) siempre compilan entero; en degradado la huella se invalida para que el proximo sync reactivo reintente. Test: rafaga de 6 escrituras propias -> 0 lecturas de DNR; y un cambio real de reglas si recompila.
- El segundo claim del lote (worker muerto con status='updating' sin cache pendiente) era **falso**: ecoverInterruptedUpdate ya lo cubre (if (!pending && settings.update.status !== 'updating') return;). Faltaba el test: agregado.
- Queja de usuario: "no funciona para algunos sitios (adblock.turtlecute.org)". Ese sitio es un **test de bloqueador** y su propia documentacion dice que falla salvo que tus listas incluyan reglas para ese dominio puntual. Medido en Chromium real con una pagina propia que ejercita las tres capas: red a un host de la lista base **bloqueada**, cosmético estatico moderno oculto, anuncio inyectado por JS oculto, contenido legitimo intacto. El unico gap real: las clases legacy dsbox/dbox/anner_ads/	extads/dSocial no estaban en la lista builtin. Agregadas (con punto: son clases, no nombres de etiqueta) y tambien al regex de marcadores para la capa heuristica. E2E 31/31 con esa comprobacion.
- El E2E destapo ademas un **lost-update real**: persistCompilationStatus escribia entero el snapshot de settings con el que entro la sincronizacion, pisando cambios externos (allowlist, categorias, fuentes) que habian ocurrido durante la compilacion. Ahora relee los settings justo antes de escribir y solo pisa el bloque update; firma persistCompilationStatus(result) para que quede explicito que nunca escribe un snapshot. Test: una "otra pagina" pausa un sitio mientras se instalan reglas y la pausa sobrevive.
- Errores propios en el camino: agregue primero los selectores legacy sin punto (no matcheaban nada) y rompi el servidor del E2E con un writeHead duplicado. Ambos corregidos y verificados.
- Estado: 50 tests node, checker OK, E2E 31/31 (estable en dos corridas).

## 2026-09-25 - Pausa vs reglas acotadas: el caveat no aplica, y las reglas que cruzan se descartan

- Confirmado: la pausa se aplica con excludedInitiatorDomains (+ excludedTopDomains en Chrome 145+) y NO con excludedRequestDomains (ese ultimo viene de la opcion ~dominio= de la lista, que es otra cosa). No queda como pendiente.
- El caveat de turno ("reglas de lista con initiatorDomains se omiten de la pausa global") **no describe el comportamiento actual**: la pausa se fusiona en excludedInitiatorDomains de TODAS las reglas, incluidas las acotadas por $domain=, y como DNR combina ambas condiciones con AND la regla queda insatisfacible en el sitio pausado. Verificado con un test que instala una lista con ||ads.scoped.example^=pausado.example, pausa el sitio y comprueba: sin pausa la regla se instala con su positivo; con la pausa desaparece; al quitar la pausa vuelve (no se pierde cobertura por la optimizacion).
- Aproveche para cerrar el detalle que si era real: una regla cuyo positivo cruza con la pausa quedaba instalada como peso muerto (gasta id y cuota sin poder matchear nunca). Ahora compileRules la descarta en el paso de compilacion. Sin estado: si el usuario saca la pausa, la recompilacion la reinstala.
- E2E: tres fallos que parecian producto eran mios. (a) Agregue primero los selectores legacy sin punto (no matcheaban). (b) Rompi el servidor con un writeHead duplicado. (c) Lei chrome.storage desde una pagina http normal, donde no existe. (d) El probe media antes de que disparara el setTimeout de 400 ms del anuncio inyectado, porque la sonda de red falla al instante. Ahora el autotest espera cosmeticos activos **y** el nodo inyectado, y reporta el status para que un fallo sea diagnosticable. 31/31 estable en dos corridas, con red bloqueada, estatico moderno y legacy ocultos, inyectado por JS oculto y contenido legitimo intacto.
- Suite: 51 tests node, checker OK, E2E 31/31.

## 2026-09-25 - Perdida de test/adblock-module.test.mjs y reconstruccion del suite

- **Incidente**: un [regex]::Replace con patron mal formado en PowerShell tiro excepcion NO TERMINAL; la ejecucion continuo y [System.IO.File]::WriteAllText recibio $null, truncando 	est/adblock-module.test.mjs a 0 bytes (1600 lineas, 41 tests). Recuperacion imposible: ast-find en todas las unidades, historial de VS Code ausente, snapshots de opencode de otro proyecto, storage/message sin el archivo, ssadmin sin admin. **Regla: en PowerShell una excepcion de metodo no detiene el script; todo WriteAllText debe ir precedido de una verificacion explicita del resultado.**
- **Decision del usuario**: inicializar git ya. Commit inicial 1d92f62 con el estado del proyecto; desde ahi cada lote es reversible. Volcado de respaldo en C:\Users\perca\AppData\Local\Temp\opencode\click-extractor-2026-09-25-1745.zip.
- **Suite reconstruida desde cero** (no es el archivo original): harness con createFakeChrome (storage con vista sincrona, DNR con error de cuota, permisos, alarmas), stubLists para la red, settle() para vaciar el debounce reactivo de 250 ms y installModule con 12 vueltas de drenaje. El stub de etch falla por defecto en createFakeChrome para que ningun test alcance la red real.
- **Dos bugs reales encontrados al reconstruir** (no por el reviewer): (a) yo introduce ReferenceError: sourceList is not defined en diagnostics() por usar una local de getState(); (b) 	runcated se activaba tambien por allow rules rechazados por politica, no por un limite: con los miles de @@ de EasyList, TODA lista real quedaria marcada como recortada para siempre. Ahora 	runcated = solo limite; lo descartado por politica queda en ejectedActions.
- **Diseño de la senal de recorte**: no se mete en update.status. Con cuotas por fuente (easylist tops en 6.000 reglas de red) las listas reales se recortan siempre, asi que un partial permanente no informaria nada. Va como capacidad: sources[].partial + state.trimmedSources + nota en la fila de options + diagnostics.update y diagnostics.sources.
- Comportamientos correctos que los tests revelaron, no yo: la pausa de un host ya cubierto por un padre lanza error explicito; un TLD o sufijo publico lanza "No se puede pausar un dominio tan amplio"; misma "! Version:" con contenido distinto y fecha no mayor se rechaza como "contenidos contradictorios".
- Estado: 25 tests verdes (14 del modulo + 10 del parser + 1 de contrato), checker OK, E2E 31/31. **Pendiente: faltan ~27 de los 41 tests originales** (reactivo, contrato options, toggleSource concurrente, cola de pedidos, seed/alarma, sondas).

## 2026-09-25 - Presupuesto de bytes: refutado con medicion, no por lectura

- Claim recibido: "las cuotas por conteo ya estan pero siguen sin budget de bytes; 6k filtros x 2KB ~12 MB". **Falso por partida triple**, verificado en codigo y medido en ejecucion:
  1. FALLBACK_MAX_FETCH_BYTES = 8 MB (dblock.js:28) rejeita la descarga COMPLETA si la respuesta lo pasa. Los 12 MB de la aritmetica nunca llegan a existir: el error es "La respuesta supera el limite permitido".
  2. CACHE_MAX_BYTES = 4 MB (dblock.js:40) se aplica en 	rimCacheToByteBudget ANTES de escribir en storage (enforceCachePolicy, dblock.js:1205), con metadata.byteBudget registrado.
  3. DNR_CONDITION_BYTE_BUDGET = 1800 B (dblock.js:1260) por condicion, recortando dominios antes de instalar.
  Mas la cascada por isQuotaError en writeCachePair como red de seguridad.
- **El gap real era el reparto por fuente**, no el total. Medido bajo presion deliberada (3 listas de 4000 reglas de red + cosmetica, host largo y valido): total 4.194.160 B contra presupuesto 4.194.304 B (99,997% usado) y reparto 1.591.198 / 1.397.045 / 1.205.659 B -> max/min = 1,32. El trimmer rota el cursor entre colas (dblock.js:1124-1138), asi que **ya reparte por fuente**: ninguna queda en cero. NO se agrego un tope por fuente: seria estado redundante que pelea con las cuotas por conteo.
- Dos trampas al escribir esos tests: (a) un filler |xxx en el filtro NO es sintaxis valida de opcion y el parser descarta la regla entera, asi que el test pasaba en vacio con 
etworkRules: 0; hay que alargar el HOST con muchos labels. (b) sin verificar que el presupuesto este apretado, el test no prueba nada: primero se paso con 2,37 MB de 4 MB.
- Suite: 27 tests verdes (16 del modulo + 10 del parser + 1 de contrato), checker OK, E2E 31/31.

## 2026-09-25 - Aceptacion de migracion, cache corrupta y no-bucle de DNR

- Confirmado como ya implementado y por tanto bajado de prioridad: CACHE_MAX_BYTES + enforceStoredCachePolicy (dblock.js:1208, invocado en initialize() linea 2800), cuotas por fuente, ecoverInterruptedUpdate e initialize/listeners en top-level.
- Tres tests de aceptacion nuevos, todos verdes a la primera:
  - **Migracion**: no existe un CACHE_SCHEMA_VERSION anterior (es 1), pero si hay aliases legacy de clave (lockRules/
etworks/cosmetic). Se siembran y se verifica que enforceCachePolicy los normaliza en el arranque, conserva las reglas, prohibe allow rules y que la migracion llega a DNR (no es solo de storage).
  - **Cache corrupta**: seis formas (string, array, sources invalido, entrada string, tipos imposibles por campo, reglas nulas). En todas initialize sobrevive, quedan reglas base instaladas y ninguna regla corrupta llega a DNR, y una actualizacion posterior reconstruye la cache. El usuario no se queda sin bloqueo por un storage danado.
  - **No-bucle DNR**: 5 escrituras propias de settings dan como maximo 2 compilaciones, y despues de asentar el conteo de updateDynamicRules se congela (si hubiera bucle, seguiria creciendo). Sin journal colgado.
- Estado: 30 tests verdes (19 del modulo + 10 del parser + 1 de contrato), checker OK, E2E 31/31.

## 2026-09-25 - Eje explicito coverageStatus: el aviso de recorte no depende de updateStatus

- Reclamacion repetida: "una lista recortada se presenta como success/cobertura completa". **Parcialmente falsa**: entry.truncated ya se exponia en sourceStates (dblock.js:1949, campo partial) y como state.trimmedSources, con la nota por fila en options. Lo que faltaba era un aviso *garantizado*.
- **Agujero real encontrado al implementarlo**: el texto "N listas recortadas por los limites de cuota" vivia solo en la rama feliz de statusPresentation. Con una descarga fallida (updateStatus: partial/degraded/error) el aviso del recorte desaparecia de la pantalla, justo cuando hay dos problemas. Ahora withCoverageWarning() lo anexa a TODAS las ramas.
- **Nuevo eje explicito**: state.coverageStatus = 'trimmed' | 'complete' (dblock.js:1992). Antes la UI tenia que deducirlo de 	rimmedSources > 0; ahora es legible por maquina y testeable. Aparece tambien en el diagnostico (via el spread de state).
- **Se mantiene la decision de no tocar update.status**, con el mismo argumento: las cuotas por fuente (easylist 6.000) hacen que las listas reales se recorten SIEMPRE, asi que partial por recorte seria un aviso permanente sin informacion. Ahora hay dos ejes honestos: updateStatus = frescura/transporte, coverageStatus = cobertura. Un recorte de cuota NO degrada la actualizacion y SI se declara como cobertura incompleta.
- Dos tests nuevos: el combinado (recorte + descarga fallida simultaneos, el aviso sobrevive) y la transicion complete -> trimmed. **32 tests verdes**, checker OK, E2E 31/31.

## 2026-09-25 - Supply chain: transporte ya cerrado, autenticacion sigue abierta

- Claim: "no hay crypto.verify/public key; fetch no exige Content-Type ni comprueba response.url". **Dos de tres son falsos**:
  - Content-Type: ya existia una lista de rechazo para 	ext/html, pplication/xhtml y pplication/json (dblock.js:2223, 'La fuente devolvio un formato inesperado').
  - URL final: ya se comparaba el origen final con el pedido (dblock.js:2227-2231, 'La fuente cambio de origen'), ademas de edirect: 'error' en la linea 2218.
  - **Firma: si es el gap real.** No hay crypto.subtle en ningun archivo; el checksum es FNV-1a de 32 bits (ilters.js:137), sin clave y con colisiones triviales. Cubre corrupcion y downgrade, NO autenticidad.
- **Endurecimiento aplicado**: para las fuentes INTEGRADAS (origen pinneado y nuestro) ahora se EXIGE 	ext/plain en vez de solo rechazar html/json. Medido primero contra los hosts reales: easylist.to sirve 	ext/plain; charset=utf-8 y secure.fanboy.co.nz 	ext/plain. Las personalizadas siguen con la lista de rechazo: de un origen arbitrario no se puede exigir mas.
- **Tests de origen compromise** (los queFaltaban):
  - Cuatro formas de contenido no-lista desde el host pinneado (html, json, octet-stream, sin content-type): la cache buena sobrevive, metadata.lastModified no se reescribe, las reglas instaladas siguen ahi y el intento queda como fallo, nunca como success.
  - Contenido hostil servido con content-type correcto desde el origen legitimo (el escenario real de supply-chain): @@||*, allow sobre las reglas propias, regex, redirect a otro origen y removeparam. Nada se compila y nada de lo instalado se pierde.
- Lo que un digest NO puede hacer, dicho sin venderlo: SHA-256 sin clave mejora deteccion de corrupcion, pero un atacante que cambia el payload recalcula el digest. **Solo una firma con public key pinneada da autenticidad**, y eso sigue bloqueado esperando la key del usuario.
- 34 tests verdes, checker OK, E2E 31/31 (el E2E descarga la lista real, asi que valida el Content-Type nuevo contra easylist.to de verdad).

## 2026-09-25 - Ciclo de vida del service worker: el claim era falso, el test no existia

- Claim: "background.js ya no registra onStartup/onInstalled (solo top-level initialize linea 141)". **Falso**: ackground.js:98-100 registra chrome.runtime.onStartup y :102-104 chrome.runtime.onInstalled, ambos con oid initializeAdblock(). La linea 141 citada es el listener de onMessage. Ademas ackground.js:8 llama Adblock.installListeners() en top-level (que registra alarms Y storage.onChanged) y :183 hace oid initializeAdblock() al cargar. initializeAdblock (:92-96) envuelve en catch y delega a ecordStartupFailure.
- Lo que si faltaba era la cobertura. Dos tests nuevos con loadBackground() (stub de importScripts + chrome minimo):
  - Los listeners existen SIN que ocurra ningun evento (top-level de verdad) y onStartup reconcilia un journal pendiente: borra las reglas huerfanas del commit muerto sin ningun mensaje de por medio.
  - onInstalled tambien reconcilia; y un fallo de inicializacion no se traga en ninguno de los tres despertares (carga, onStartup, onInstalled). Ademas se verifica la persistencia real: update.reason='startup', status='error', startupRetries>=1 y alarma de reintento.
- Dos trampas al escribir esos tests: (a) la API de adblock esta Object.freeze, asi que para el wiring hace falta un stub y la persistencia se prueba con el modulo real; (b) initialize() dispara el seed solo y una actualizacion exitosa BORRA el fallo de arranque (delete next.update.reason), asi que hay que dejar terminar el seed antes de assertar.
- 36 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Guard de importScripts: el TypeError no estaba donde se reporto

- Claim: "background.js:141 Promise.resolve(Adblock.initialize()) evalua Adblock antes de Promise; si importScripts falla, worker muere con TypeError". **El mecanismo es incorrecto**: la linea citada es el listener de onMessage, y initializeAdblock ya usaba Adblock?.initialize?.() con optional chaining en los dos niveles, asi que no habia TypeError ahi.
- **El agujero real estaba una linea mas arriba**: importScripts('filters.js','adblock.js') sin guarda en la linea 1. Si un archivo falta o esta corrupto (tipico tras una actualizacion), el throw mataba el worker ANTES de registrar listener alguno: sin onMessage, sin onStartup, sin onInstalled, y el popup se quedaba sin respuesta sin decir por que.
- Arreglo: importScripts en try/catch con dblockLoadError; si el motor no expones handleMessage se marca igual; handleAdblockMessage valida el motor ANTES de resolver la pestaña y responde El motor de bloqueo no esta disponible: <causa> en vez de un TypeError; initializeAdblock corta limpio si no hay motor.
- Test: se carga background.js con un importScripts que tira y sin ClickExtractAdblock. Se verifica que onMessage/onStartup/onInstalled quedan registrados, que un ADBLOCK_GET_STATE responde {ok:false} con mensaje accionable que incluye la causa, y que los despertares de ciclo de vida no rompen. **37 tests verdes**, checker OK, E2E 31/31.

## 2026-09-25 - Presupuesto total de la pasada (el claim de concurrencia era falso)

- Claim: "performUpdate aun hace Promise.all de todos los candidates (hasta 50 custom); cada fetch 30 s". **Falso en los tres datos**: la concurrencia ya estaba limitada a 3 (dblock.js:2345 llama mapWithConcurrency(candidates, 3, ...); el Promise.all de la linea 2293 espera los 3 workers del pool, no todos los candidatos), y el tope de fuentes propias es **8** (MAX_CUSTOM_SOURCES, dblock.js:53), o sea 11 candidatos como maximo, no 50. Peor caso emergente: ceil(11/3) x 30 s = 120 s, por debajo de la ventana del service worker.
- **Lo que si era un hueco**: el peor caso era emergente, producto de dos topes que pueden cambiar. Si MAX_CUSTOM_SOURCES o etchTimeoutMs suben, el budget se rompe sin que nadie lo note. Ahora hay UPDATE_BUDGET_MS = 90_000 como deadline TOTAL: cada fetch toma min(fetchTimeoutMs, presupuesto restante) y si no queda tiempo no se intenta, con motivo propio ('Se agoto el tiempo de la actualizacion'). Expuesto en diagnostics.limits.updateBudgetMs junto a maxCustomSources.
- Test de aceptacion pedido: 8 fuentes propias + 3 integradas, 5 colgadas. Con el deadline la pasada cierra en **5,5 s** (sin el, 60-90 s), las 3 integradas se cachean igual, las colgadas quedan con error visible y motivo propio, y no queda journal ni estado colgado en updating.
- Dos trampas del test: (a) el stub de fetch tiene que rechazar al abortar, si no ignora la senal y el deadline no corta nada (el primer run colgo 120 s); (b) ddSource dispara su propia actualizacion, asi que las fuentes se注册an primero y se cuelgan DESPUES, o el registro se hanguea con el budget de 90 s.
- 38 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Reloj, antiguedad y jitter de alarma

- Claim: "ETag/Last-Modified, Date.now()/filterVersion y la alarma de 12 h no tienen secuencia firmada, expiry ni anti-rollback". **Desglosado**:
  - Anti-rollback del servidor **existe** (provenanceError, dblock.js:970-988): rechaza version menor y Last-Modified anterior al guardado. Un replay de una respuesta vieja y coherente cae ahi. Lo que NO cubre es contenido nuevo con fecha nueva desde un origen compromise: eso es el gap de la firma, ya reportado y bloqueado esperando la public key.
  - ilterVersion es un Math.max sobre cachedAt: un rollback lo hace menor o igual, nunca mayor, asi que no puede hacer pasar cache vieja por nueva.
  - **Lo que faltaba de verdad**: (a) no existia politica de antiguedad/expiry, (b) el reloj local no estaba protegido, (c) la alarma no tenia jitter.
- Implementado:
  - STALE_AFTER_MS = 7 dias (con alarma de 12 h son 14 ciclos perdidos: señal, no ruido) y CLOCK_SKEW_TOLERANCE_MS = 6 h.
  - cacheAgeMs() devuelve **null** cuando la edad no es confiable (nunca descargado, o timestamp en el futuro por rollback del reloj). isCacheStale() trata null como vencida: **un rollback del reloj NUNCA vuelve fresca una cache vieja**.
  - sourceStates[].stale + .ageMs, state.staleSources + staleAfterDays, visible en la fila de options ('sin actualizar hace N días' o 'antiguedad desconocida') y en el resumen de las 4 ramas.
  - diagnostics.staleness expone la politica completa (dias, tolerancia de reloj, fuentes vencidas, periodo y jitter de la alarma).
  - Jitter en la primera ejecucion de la alarma: delayInMinutes: 1 + Math.random() * 11 (era 1 exacto, todas las instalaciones pegaban a easylist.to en el mismo minuto). Solo toca el delay inicial, asi que la idempotencia por periodInMinutes sigue valiendo.
- Vencida NO desinstala nada: la cache sigue sirviendo, solo se declara la antiguedad. Vencida y recortada son ejes separados (coverageStatus sigue siendo complete/trimmed).
- Tests: rollback del reloj (timestamp 30 dias en el futuro -> vencida, ninguna fresca), cache de 10 dias (3 fuentes vencidas, cobertura intacta) y no-sincronizacion de la alarma (6 instalaciones, delays distintos).
- **Repeticí el mismo error de scope por segunda vez** (staleSources local de getState usado en diagnostics, ReferenceError). El suite lo caza en el acto, pero convieneOSE: al agregar un campo al estado, derivarlo en sourceStates/getState y leerlo en diagnostics via state. o settings., nunca con el nombre suelto.
- 41 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Padre e hijo en pausa: la relacion exacta-vs-padre era invisible

- Claim: "toggleSite al quitar sub.example.com borra cualquier allowlist padre example.com; los siblings quedan despausados de golpe". **Falso**: la baja es por host exacto, llowlist.filter((allowed) => allowed !== domain) (dblock.js:~2600), con el comentario explicito "La baja es SIEMPRE por host exacto: jamas se borra una entrada padre", y ya habia un test que lo prueba. Ademas, si el hijo no tiene entrada propia pero un padre lo cubre, 	oggleSite **lanza** 'Este sitio ya esta en pausa por <padre>' en vez de duplicar cobertura.
- **El defecto real era el espejo, y era de UXhonesto**: con padre E hijo en la lista a la vez, getState solo exponia el booleano siteAllowed. Quitar el hijo lo borra (correcto) pero el padre sigue pausando, asi que el sitio sigue pausado: el boton de reanudar no hacia nada visible y no habia forma de saber por que. Un no-op silencioso.
- Arreglo: pauseOwner(domain, allowlist) + state.sitePausedBy (la entrada exacta si existe, si no la padre que cubre). Popup: Reanudar (pausado por example.com). Options: En pausa por example.com en #status-title. Con eso la relacion exacta-vs-padre queda explicita sin pedir confirmacion, que habria sido peor UX.
- Test de padre+hijo en las cuatro direcciones: ambos en pausa -> el sitio declara su entrada exacta; quitar el hijo -> el padre sobrevive, el sitio sigue pausado y sitePausedBy nombra al padre; los hermanos siguen cubiertos; quitar el padre -> se reanuda todo. **42 tests verdes**, checker OK, E2E 31/31.

## 2026-09-25 - Dominios invalidos en condiciones DNR: el hallazgo que casi me lo provocaba

- Claim: "normalizeDomain acepta host sin dot/public suffix como com; siteAllowed hace match global y compile lo mete en DNR; cap de entradas ausente". **Dos de tres falsos**:
  - El cap existe: MAX_ALLOWLIST_ENTRIES = 100 y MAX_ALLOWLIST_BYTES = 16 KB aplicados en 
ormalizeAllowlist, que ademas filtra con llowlistEntryIsScoped (punto, longitud y OVERBROAD_ALLOWLIST_DOMAINS). com no entra: 	oggleSite lanza y el storage sembrado tambien se filtra.
  - El camino del parser es seguro: ||a.example^=[::1], $domain=com y $domain=no es un dominio **se descartan en el parser** (comprobado: no aparecen en la salida de parseFilterList).
- **Lo real, y grave**: ssignDomainConstraint copiaba los dominios **sin validar**, y el camino que no pasa por el parser es una cache envenenada. Se agrego dnrDomainIsValid (rechaza IPv6, corchetes y sufijos publicos) en ese unico punto.
- **Bug que mi propio fix creo y el test cazó**: al filtrar, una regla cuyo positivo era solo sufijos publicos quedaba con la lista VACIA, y la funcion devolvia 	rue: la regla se instalaba como **bloqueo global sin restriccion** (||sufijo.example^ con com,co.uk termino global). Escalar una regla acotada a global es exactamente el riesgo que el codigo pretende evitar. Arreglo: si la regla traia positivo y nada sobrevive al filtro, se descarta entera; idem si traia exclusiones que no se pueden honrar (quitarlas solo amplia el bloqueo).
- Nota: 
ormalizeDomain('[::1]') devuelve '::1' (le saca los corchetes y devuelve un literal IPv6 como dominio). No se cambia porque la allowlist por IP es legitima (el E2E pausa 127.0.0.1); el filtro es del lado DNR, donde un IP no tiene sentido.
- **Trampa de test importante**: poisonCache escribia por el helper sincrono del fake, que NO dispara onChanged -> la cache envenenada nunca llegaba a compilar y los dos tests de cache envenenada pasaban en vacio. Ahora escribe por la API y ademas fuerza una ruta explicita. Con eso los tests de poisoning son reales por primera vez.
- **Hallazgo secundario, sin arreglar**: el sync reactivo **no recompila ante un cambio de cache que no altera evision/checksum ni la cantidad de reglas** (la huella de uleInputsFingerprint es [id, revision||checksum, networkRules.length]). Una cache editada a mano con el mismo numero de reglas deja DNR con la generacion vieja hasta la proxima ruta explicita. No es un problema del mundo real (las descargas cambian la cantidad) pero el contrato de la red de convergencia tiene un hole. **Queda reportado, no tocado.**
- 44 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - SSRF: lo cerrable esta cerrado, el DNS rebinding no se puede cerrar desde la extension

- Claim: "validateSourceUrl bloquea IPs privadas/local por sintaxis pero no DNS rebinding ni redirect final; custom source sigue siendo fetch con <all_urls>". **Correcto en lo del DNS rebinding, el resto ya estaba resuelto**:
  - alidateSourceUrl ya rechazaba: no-https, credenciales, **cualquier puerto explicito** (solo el 443 estandar), IP literales privadas en v4 y v6, localhost/*.localhost, y los sufijos local, internal, lan, home.arpa (que cubren metadata.google.internal).
  - La redirect final ya se controla por partida doble: edirect: 'error' en el fetch y la comparacion de origen final (La fuente cambio de origen).
  - El permiso de <all_urls> es **opcional** (optional_host_permissions: ['https://*/*']) y por origen: host_permissions solo tiene los dos hosts pinneados. Sin permiso no hay descarga de una fuente propia.
- **Lo que no se puede cerrar**: desde una extension no hay API para resolver un nombre ni para leer la IP remota de la respuesta. Un host publico que resuelve a 127.0.0.1 o 169.254.169.254 pasa la validacion, y un atacante necesitaria ademas controlar el DNS y tener certificado valido para ese host.
- Test nuevo: SSRF: lo que el validador puede y no puede cerrar, queda fijado. Fija el contrato en las dos direcciones: un nombre publico SE ACEPTA (porque no se puede saber) y los 14 vectores que SI se cierran siguen cerrados, mas las banderas del fetch real (credentials: 'omit', eferrerPolicy: 'no-referrer', edirect: 'error') y el permiso por origen. Si alguien afloja cualquiera, el test falla.
- **Riesgo residual documentado en el README** (seccion nueva, 'Riesgo residual conocido: DNS rebinding en fuentes propias'): que esta cubierto, que no, y que el control para un despliegue es proxy de egress o filtrado de DNS. No implementado y no disfrazado.
- 45 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Contrato de diagnostics: el claim era falso, faltaba fijarlo

- Claim: "adblock.js solo añade diagnostics en ADBLOCK_GET_DIAGNOSTICS; getState normal no lo incluye y options.js no llama esa ruta ni lee state.diagnostics". **Falso en dos de tres partes**:
  - options.js:306 SI llama la ruta: send({ type: 'ADBLOCK_GET_DIAGNOSTICS' }) dentro de efreshDiagnostics(), invocado en la carga (:318) y despues de acciones (:341, :449).
  - options.js:72-83 SI lee state.diagnostics (el parametro se llama state y es la respuesta de la ruta dedicada, que hace {...state, diagnostics}).
  - Y el panel separado con su refresh **ya existe**: options.html:181-183 (<details> + <pre id="diagnostics-detail">). O sea, la alternativa que proponia el claim es el diseno implementado.
- Unica parte cierta: getState no incluye diagnostics. Y es lo correcto: diagnostics() llama getDynamicRules() (async, golpea al navegador) y ocurre en cada lectura de estado (popup, options, sync reactivo). Meterlo ahi seria costo en el camino caliente.
- **Lo que faltaba era explicitud**, no diseno. Test nuevo que fija el contrato: 'diagnostics' in state === false; la ruta dedicada trae los 8 bloques; la respuesta es **superconjunto** del estado normal (campo por campo), que es lo que hace que el panel pueda leer de una; y options.js/options.html consumen la ruta dedicada con su panel y su refresh. Si alguien "simplifica" mergeando diagnostics en getState, el test falla aunque el E2E pasaria.
- 47 tests verdes (36 del modulo + 10 del parser + 1 compartido), checker OK, E2E 31/31.

## 2026-09-25 - La URL del mensaje no elige el sitio: tabId smear y tabId ajeno

- Claim: "popup tiene fallback webTabUrl() y puede mandar URL de otra pestana; background.handleAdblockMessage acepta message.url sin validar sender/tab". **La parte de message.url es falsa**: esolveWebTab no lee message.url en ningun momento; resuelve sender.tab -> message.tabId validado con chrome.tabs.get -> ctiveTab(), y handleAdblockMessage pasa url: isWebTab(tab) ? tab.url : '', o sea la URL sale SIEMPRE del objeto de pestana resuelto.
- **Lo que si era real, y mas grave de lo reportado**: un 	abId de otra pestana **si** redirigia la accion. En un navegador real el permiso ctiveTab (y NO 	abs) impide leer la URL de una pestana inactiva, asi que isWebTab la rechazaria: la proteccion existia, pero dependia de un detalle del modelo de permisos de Chrome. Se cerro en el codigo: esolveWebTab ahora resuelve primero la pestana activa y solo acepta el 	abId del mensaje si **coincide con ella**.
- UX: el boton del popup ahora nombra el dominio (Pausar en activa.example, Reanudar en x (pausado por y)). Antes decia "Pausar en este sitio" sin decir cual, que es la ambiguedad real cuando la pestana activa es una pagina interna.
- Test nuevo la URL del mensaje no elige el sitio: manda la pestana confirmada, que carga background.js con dos pestanas y verifica las tres vias: url en el cuerpo, tabId ajeno, y la pausa efectiva. Tambien se corrigio el test de diagnostics, que era flaky por construccion (comparaba geMs, que difiere 1 ms entre llamadas).
- 48 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Recuperacion de UI: la derivacion ya existia, el hueco era la reconsulta

- Claim: "options.js usa state.updating (memoria del SW) para el boton, y el status puede quedar 'updating' tras suspension". **La derivacion ya estaba**: updateStatus === 'updating' aparece en las cuatro ramas (options.js:121 en la presentacion, :143 en el disabled, :282 en el titulo, :296 en la etiqueta). La forma implementada es incluso mas precisa que la propuesta: updating || (updateStatus !== 'success').
- **Lo que si era un hueco, y es de recuperacion**: si el worker muere a mitad de una actualizacion queda con status 'updating' persistido y **no vuelve a escribir nada**, asi que no hay onChanged que despierte la pagina de opciones: el boton se queda en "Actualizando..." hasta la proxima accion del usuario o la alarma de 12 h. options.js ahora reconsulta en ocus y en isibilitychange (visible), y esa consulta es la que despierta al worker y deja que ecoverInterruptedUpdate() resuelva.
- Test nuevo: se siembra update.status = 'updating' con un worker sin memoria y se demuestra el escenario exacto (updateStatus === 'updating' mientras updating === false), se fija que la UI consulta el status en sus tres lugares, y que al correr initialize() el estado colgado se despeja. Dos errores mios al escribirlo: no esperaba initialize() antes de getState, y el filtro de campos volatiles no cubria el geMs anidado dentro de sources.
- 49 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Presupuesto de compilacion: las cuotas no caben y el recorte era invisible

- Claim: "las cuotas de las integradas suman ~14.500; el rango DNR es 15.000; CUSTOM_CACHE_TARGETS agrega 4.400 y despues del recorte las propias quedan sin espacio; no se reporta cuantas reglas se aplicaron". **Confirmed en lo sustancial, con dos correcciones de numero**:
  - Suma real de red de las integradas: 6.000 + 4.500 + 2.500 = **13.000** (las 1.500 allow nunca se compilan: no existe rama que compile una action allow). El "~14.500 network+allow" cuenta allow que no cuentan.
  - El "rango DNR = 15.000" no es el rango: DYNAMIC_RULE_START_ID = 10.000, 4 slots de 40.000 (rango 10.000..169.999). El limite real es MAX_GENERATION_RULES = (30.000 - 1.000)/2 = 14.500, la mitad del presupuesto porque el commit hace staging en dos slots.
  - La conclusion es correcta y peor de lo dicho: 13.000 + ~65 base + 4.000 propias = **17.065 contra 14.500**, o sea ~2.500 reglas propias descartadas, y dblock.js:1458 lo hacia **en silencio** (if (dynamicRules.length + builtins.length >= maxRules) return;). La cache de la fuente conservaba las 4.000 y la UI decia cobertura completa.
- Arreglo, dos partes:
  1. CUSTOM_CACHE_TARGETS.network 4.000 -> **1.200**: 13.065 + 1.200 = 14.265 <= 14.500. Con la aritmetica escrita al lado para que el numero no se reinflame. El tope de generacion NO se sube a proposito.
  2. Conteo por fuente: installedRuleCount (lo que quedo en DNR) y consideredRuleCount (lo que se llego a intentar). considered < networkRuleCount = recorte por tope y marca partial. **Ojo con la distincion**: installed < considered NO es recorte, son rechazos de calidad (muertas, duplicadas, fuera de presupuesto de bytes) que ya se cuentan en ejectedActions. La primera version confundia las dos y rompia dos tests; el test las separa.
- diagnostics.ruleBudget deja la aritmetica auditable: builtinNetworkQuota, customNetworkTarget, generationBudget y appliedBySource.
- Test: con el tope forzado a 300 y listas de 600 reglas, la fuente cortada queda partial, y se verifica que las cuotas mas el target propio caben en 14.500.
- 50 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - alarms.create: no habia fix pendiente, el mecanismo ya estaba

- Reporte: "FIX: alarms.create ya no usa invokeChrome; helper void resuelve con undefined o Promise". **No se aplico ningun cambio**: git status limpio y createAlarm (dblock.js:1929) sigue..
  eturn invokeChrome(globalThis.chrome?.alarms, 'create', name, alarmInfo).then(() => true);
- **El mecanismo que preocupaba ya existe y es correcto**: invokeChrome tiene tres ramas mas un timeout de 20 s (CHROME_API_TIMEOUT_MS):
  - devuelve una promesa -> resuelve/rechaza desde ella
  - devuelve un valor sincrono no-undefined -> resuelve con el valor
  - devuelve undefined y el metodo esta en VOID_CHROME_METHODS -> resuelve al instante
  - y si ninguna aplica, el timeout rechaza en vez de colgar el worker
  Y **'create' ya esta en VOID_CHROME_METHODS** (dblock.js), que es exactamente el caso de larms.create en la API sin promesas. O sea: no puede colgarse.
- **Quitar invokeChrome seria una regresion, no un fix**: larms.create devuelve undefined en la API sin promesas, asi que sin el helper no hay forma de distinguir "se creo" de "no paso nada", ni de detectar una API ausente (que hoy rechaza de inmediato con Chrome API no disponible).
- Test nuevo invokeChrome normaliza void, promesa, valor sync y API ausente: seis escenarios (undefined sin callback, promesa, valor sync, promesa rechazada, throw sincrono, API inexistente) y, en todos, que **no cuelga**: cada caso resuelve en < 2 s, muy por debajo del timeout de 20 s. Fijado para que nadie "simplifique" el helper.
- **Sobre los numeros de DNR del reporte**: "15.000 total, IDs 10000..24982" no corresponde a los limites por defecto del codigo commiteado. El tope por generacion es 14.500 (y las allow nunca se compilan), asi que 10000..24982 implicaria ~14.983 reglas dinamicas, por encima del tope. El E2E real instala 13.044 (o 26.027 cuando coexisten dos generaciones). Sale de una reproduccion que sobrescribio MAX_GENERATION_RULES o de contar los dos slots.
- 51 tests verdes, checker OK.

## 2026-09-25 - Selectores cosmeticos genericos: ##main dejaba la pagina en blanco

- Probe: "buildCosmeticCss acepta main, section, header". **Confirmado**: isSafeSelector (filters.js) solo rechazaba html, ody (incluso con clase), :root y los vectores de inyeccion CSS. ##main compelia a CSS y se aplicaba al instante: una lista rota u hostil dejaba la pagina en blanco, sin confirmacion y sin red de contacto (a diferencia de una regla de red).
- Arreglo con precedente (uBO/ABP lo tratan como selector generico no soportado): se rechaza la parte del selector que es SOLO estructura. El criterio no es "la etiqueta es estructural" sino **"ningún compound aporta especificidad"**:
  - se rechazan ##main, ##div, ##main > div, ##.ad, main (una parte genérica invalida la regla entera)
  - se conservan ##main.wrapper, ##header > .logo, ##div.ad, ##a[href^=http], ##.ad, .promo
  - html/ody siguen con la regla mas estricta de siempre
- Mi primera version era demasiado estricta (rechazaba ##header > .logo porque header aparecia como compound suelto) y otra vez por test, no por razon. La regla final pregunta por la especificidad de la parte completa.
- **Trampa de sintaxis ABP**: el marcador va una vez. ##.ad, ##main NO es una lista de selectores, es .ad mas un selector literalmente llamado ##main, que la regla de especificidad da por valido. El test usa ##.ad, main.
- 52 tests verdes, checker OK, E2E 31/31 (los cosmeticos del E2E siguen ocultando lo que deben).

## 2026-09-25 - Presupuesto de cache derivado de storage.local.QUOTA_BYTES

- Claim: "CACHE_MAX_BYTES=8MB, manifest no minimum_chrome_version; en Chrome viejo la cache puede pasar quota; derivar de QUOTA_BYTES o fijar minimum >= 113/114". **Dos datos incorrectos, un gap real**:
  - CACHE_MAX_BYTES es **4 MB** (dblock.js), no 8. El 8 MB que existe es FALLBACK_MAX_FETCH_BYTES, el tope por respuesta.
  - minimum_chrome_version **esta** en el manifest y vale **120**, y el checker ya exige >= 120 de forma estatica. O sea que la cuota de 10 MB (Chrome 114+) ya estaba garantizada: el escenario "instalada en Chrome viejo" es inalcanzable.
  - **El gap real**: QUOTA_BYTES no se leia nunca. El presupuesto era una constante asumida, no observada.
- Implementado: storageQuotaBytes() + cacheBudgetBytes() = min(4 MB, cuota / 3). El divisor 3 viene de que writeCachePair escribe **tres copias juntas** (cache, cosmetica y la anterior de respaldo), asi que 3 x presupuesto <= cuota garantiza que el primer intento entra. Sin cuota declarada se usa el fallback de 4 MB y se dice en el diagnostico.
- La derivacion solo puede REDUCIR el presupuesto (min con el tope de 4 MB), nunca aumentarlo.
- diagnostics.storageBudget expone cuota observada, presupuesto derivado, fallback y copias por commit. Test con cuatro escenarios (10 MB, 5 MB, 8 MB, sin cuota) verificando el invariante 3 x presupuesto <= cuota, mas el piso de 114 en el manifest.
- **Costo honesto y medido**: con la lista real, el E2E paso de 13.044 a **12.846** reglas instaladas (~1,5% menos), porque el presupuesto derivation es mas conservador. Es el precio de que el numero venga de la API en vez de de un supuesto.
- 53 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Dominio de DNR separado de la canonicalizacion de host

- Claim: "los dominios de condicion DNR deben ser ASCII/punycode; normalizeDomain acepta IPv6 2001:... y quiza localhost/IP, que no son validos como initiatorDomains". **Medido con probe, la mayor parte es falsa**:
  - Punycode/ASCII ya estaba bien: 
ormalizeDomain('nandu.example') -> xn--and-6ma2c.example, munchen.de -> xn--mnchen-3ya.de, mnchen.de con puntos Unicode -> ASCII, mayusculas a minusculas, punto final quitado.
  - IPv6 ya se rechazaba en TODAS las formas: [::1], [2001:db8::1], ::1 y 2001:db8::1 llegaban a descartado en el parser.
  - localhost y com tambien se rechazaban (sin punto no pasan).
- **El hueco real eran los IP LITERALES y los sufijos publicos**: 127.0.0.1, 192.168.1.1 y  x7f.0.0.1 (normalizado a 127.0.0.1) entraban como initiatorDomains desde una **lista remota**, no solo de una cache envenenada. Chrome no acepta IPs como dominio de condicion y, como el rechazo es a NIVEL DEL LOTE, una sola regla podia congelar la generacion entera. Tambien entraban co.uk y github.io, que son reglas sin sentido.
- La peticion de fondo era correcta y quedo implementada como separacion de verdad:
  - ilters.isDnrDomain(value) es la unica definicion de "valido como dominio de DNR": ASCII, con punto, sin IP literal, sin sufijo publico ni local. Vive en filters.js porque es el parser el que no debe dejar entrar basura a la cache ("rechazar antes de compile").
  - isQualifiedFilterDomain ahora delega en isDnrDomain.
  - dblock.js ya no tiene su propia prediccion: dnrDomainIsValid delega en la del parser. Una sola definicion, no dos.
  - La allowlist **sigue aceptando IPs** a proposito: es otra pregunta ("¿es especifico para pausarlo?") y pausar 127.0.0.1 es valido. El test lo verifica.
- Dos errores mios al implementarlo: (a) el chequeo de sufijo era por igualdad y no por terminacion, asi que oo.co.uk y outer.local pasaban; (b) meti 	est/example/invalid/localdomain en la lista de excluidos y rompi **todo** el suite, porque el corpus de tests usa .test a proposito. Esos TLDs reservados no son sufijos publicos y no aportan: se quitaron.
- 54 tests verdes, checker OK, E2E 31/31.

## 2026-09-25 - Checks del checker y prueba E2E de popup -> opciones

- Claim: "check-extension pasa aunque background no registra onStartup/onInstalled y no valida importScripts". **La primera mitad es falsa**: el checker ya validaba untime.onStartup y untime.onInstalled (linea 84) y tiene un segundo invariante sobre ambos (linea 192, que les prohibe llamar updateFilters). Tambien valida manifest.options_ui.page === 'options.html' (linea 44). Y popup.js:132 ya llamaba chrome.runtime.openOptionsPage().
- **Checks que si faltaban y se agregaron**:
  1. importScripts('filters.js', 'adblock.js'): que ambos esten, que existan en disco, que **filters.js se importe antes** que adblock.js (que lo consume al evaluarse) y que background lea globalThis.ClickExtractAdblock. Un archivo renombrado mataba el worker en la linea 1 sin dejar rastro.
  2. **Paridad de rutas de mensajes** en tres vias: los case 'ADBLOCK_*' de adblock.js (11) deben estar en ADBLOCK_MESSAGE_TYPES de background.js (11) y viceversa, y todo 	ype: 'ADBLOCK_*' que manden popup.js/options.js (15 usos, 11 distintos) debe existir como caso. Un caso nuevo sin agregar al Set caia en default y fallaba en silencio.
  3. Los archivos declarados existen: content_scripts[].js/css, ackground.service_worker, options_ui.page e iconos. Un typo en el manifest no falla hasta runtime.
- **E2E popup -> opciones**: abre popup.html, verifica el boton, lo pulsa y comprueba que aparece options.html renderizando el formulario. Va **al final** y cierra la pestana de opciones antes, porque openOptionsPage() **reutiliza** la pestana ya abierta en vez de crear otra: sin eso el check pasa por el target viejo y no prueba nada. Captura la URL real de la extension.
- **Flake real encontrado y corregido**: el sembrado de la allowlist hacia un sleep(400) fijo y una sola lectura del estado, asi que si el worker tardaba en despertar, leia el estado viejo. Ahora **sondea** hasta 8 s. Con initialize() haciendo mas trabajo, ese margen hacia falta. **35/35 en dos corridas consecutivas.**
- 54 tests verdes, checker OK, E2E 35/35 (subió de 31 con los 4 checks nuevos).

## 2026-09-25 - Apertura de opciones desde el popup: fallback explicito

- Claim: "await chrome.runtime.openOptionsPage() (Promise) requiere Chrome 99; manifest no minimum; en Chrome viejo await undefined cierra el popup sin abrir". **El Manifest SI tiene minimum_chrome_version = 120** (tercera vez que este claim no se sostiene) y el checker lo exige en la linea 81. Con 120 > 99, la forma con Promise esta garantizada: el escenario es inalcanzable.
- **Lo que si era una fragilidad real, por otro motivo**: el handler hacia wait chrome.runtime.openOptionsPage(); window.close();. Si la API no estuviera (politica del navegador, build recortado), el wait undefined resolveria y el popup se cerraria SIN abrir nada y SIN mensaje: el peor resultado para el usuario, porque el mensaje de error vive en el popup que se acaba de cerrar. Ahora comprueba 	ypeof chrome.runtime.openOptionsPage === 'function' y cae a chrome.tabs.create({url: getURL('options.html')}), y solo cierra si la apertura se intento de verdad.
- Dos checks nuevos en el checker, y **verifique que tienen dientes** con cuatro escenarios (codigo actual, sin el guard, sin el fallback, con espacios distintos en el objeto literal).
- **Mi primer regex estaba mal y el checker lo habia detectado a si mismo**: fallaba porque el objeto literal es { url: ... } con espacio antes de la llave y mi patron no lo toleraba. Leido como "el codigo de popup esta mal" cuando el error era mio. Corregido a \s* en los tres puntos de separacion.
- E2E: nuevo check de que el popup NO reporta error al abrir la configuracion (detecta el fallo silencioso). **36/36**, 54 tests verdes, checker OK.

## 2026-09-25 - La primera alarma deja de duplicar la descarga del seed

- Claim: "createAlarm ya no usa invokeChrome y fija persistAcrossSessions; bien. Background sigue sin onStartup/onInstalled". **Las tres partes verificables son falsas**:
  - createAlarm **sigue** usando invokeChrome (dblock.js:1929). No se aplico ningun fix; esto ya se reporto en un turno anterior con el mismo contenido.
  - persistAcrossSeconds/persistAcrossSessions **no existe** en adblock.js ni background.js: nunca estuvo, no se "arreglo".
  - ackground.js:98 y :102 **sí** registran onStartup y onInstalled, y el checker lo exige en la linea 84. Segunda vez que este claim se repite.
- **La pregunta de diseño sí era real y tiene respuesta con datos**: la primera alarma dispara a los 1-12 min de instalar (jitter) y el handler no miraba si ya se habia descargado. Pero initialize() YA siembra la descarga al instalar (dblock.js:3019). O sea: cada instalacion hacia **un request de mas** a los pocos minutos, sin motivo.
- Arreglo: STARTUP_RETRY_WINDOW_MS = 20 min. La alarma solo descarga si no hay una descarga reciente; asi el primer disparo es un reintento real cuando el seed fallo, y no una descarga duplicada cuando funciono. La ventana es mas corta que el delay maximo inicial (12 min) y muchisimo mas corta que la cadencia de 12 h, asi que ningun caso legitimo se pierde.
- Test con los tres casos: descarga reciente -> la alarma no pide nada; seed fallido (lastUpdate 0) -> reintenta; 13 h de antiguedad -> descarga como siempre (la cadencia no se perdio).
- **Flake observado una vez**: una corrida dio 29/36 con fallos en "options.html completa la carga del DOM" y las que dependen del primer render. Dos corridas siguientes dieron 36/36. Es la fase de carga inicial de la pagina, distinta del flake del sembrado que ya se-arreglo con sondeo. **No lo inflé con timeouts sin causa**: si vuelve a aparecer, el arreglo es esperar al target con mas margen, no subir el poll a ciegas.
- 55 tests verdes, checker OK, E2E 36/36.

## 2026-09-27 - Autorizacion por remitente en el worker + tope de sourceIds

- Claim del reviewer: "background route permite todos ADBLOCK_* desde cualquier sender; ADD/UPDATE/RESET/DIAGNOSTICS deberian restringirse a sender.url de extension, TOGGLE_SITE/selection pueden aceptar content scripts; defenderse de content script comprometido y de payload sourceIds enorme". **Verificado y TRUE**: `handleAdblockMessage` usaba `sender` solo para resolver la pestana, sin ninguna autorizacion; y `options.sourceIds` se mapeaba entero con `cleanText` (3 regex por entrada) sin tope.
- Arreglo 1 (background.js): `READ_ONLY_ADBLOCK_TYPES = {ADBLOCK_GET_STATE, ADBLOCK_TOGGLE_SITE}` + `senderIsExtensionPage()` (exige `chrome-extension://` **y** que sea nuestra extension, con `getURL('')`; fail-closed si la API no esta) + `assertAdblockSenderAllowed()` que se llama antes de resolver la pestana. Los otros 9 tipos son solo de paginas propias.
- Arreglo 2 (adblock.js): `MAX_REQUESTED_SOURCE_IDS = 64` + `normalizeRequestedIds()`, que corta el recorrido. Sin tope, un array de 1.000.000 de entradas hacia 1.000.000 de `cleanText` antes de que exista una sola fuente que lo justifique. Truncar no cambia resultados: no hay tantas fuentes y los ids desconocidos ya se rechazan.
- **Trampa de herramientas**: al escribir `'\u0000'` en el `newString` de un edit, el JSON lo decodifica a un byte NUL **real** dentro de background.js (por eso el lector lo decía "binary file"). Se ve con un barrido de bytes de control; `node --check` pasa igual porque un NUL en un literal es JS valido. Corregido con fail-closed, sin el centinela.
- El fake de `createFakeChrome` no modelaba `chrome.runtime.getURL`, que en una extension real **siempre** existe: sin el, cualquier chequeo de autorizacion fallaria en los tests por una razon que no existe en produccion. Agregado (y documentado en el fake).
- 5 tests nuevos con dientes en las dos direcciones: los 9 tipos privilegiados se rechazan desde un content script y **no tocan ajustes ni DNR** (comparo snapshot de reglas y updateCalls); remitente sin url / vacio / de otra extension / con url que *parece* extension se rechazan; desde options si se puede mutar (si no, el filtro no filtraria nada); GET_STATE y TOGGLE_SITE se aceptan desde la pagina; y el recorte de sourceIds se mide con un array de 1e6 con iterador que cuenta (se leen 65, no 1000000).
- **Dos bugs de mis tests, no del producto** (los dosSSA me costaron una vuelta): (a) mi iterador contador recursaba (`for..of this` re-entra en el mismo generador) y el RangeError tapaba la asercion -> delegar en `Array.prototype[Symbol.iterator]`; (b) el recorte retiene 64 ids pero `for..of` **lee** el que dispara el corte, o sea 65: la asercion va sobre el invariante (trabajo constante), no sobre el numero exacto.
- El harness de test es un repo sin git: use `Set-Content` para borrar el andamiaje de sondeo y **metio BOM** (trampa conocida). Lo detecte y lo quite a nivel de bytes, verificando largo, UTF-8 y que el primer byte no fuera EF BB BF. No volver a escribir archivos del proyecto con Set-Content: usar `edit`.
- Checker: invariante nuevo de que `READ_ONLY_ADBLOCK_TYPES` es subconjunto de los tipos que el dispatcher reenvia, no esta vacia, **no cubre todos** (si no, no protegeria nada) y que el filtro se sigue aplicando. Verifique la logica del regex sobre strings mutados: extrae las 2, detecta tipo inexistente y detecta declaracion ausente.
- 63 tests verdes (52 en adblock-module + 11 en filter-parser), checker OK, E2E 36/36.

## 2026-09-27 - Superficie web accesible: una sola ruta, y dinamica

- Claim: "manifest web_accessible_resources assets/* para todo http/https; enumeracion/fingerprinting y superficie innecesaria. Restringir a assets exactos y use_dynamic_url; test que pagina no pueda enumerar recursos extras". **La primera mitad es falsa, la segunda es real**:
  - `assets/*` **no existe**: el manifest declara un unico archivo exacto, `assets/click-extract-logo-32.png`. Y el logo de 128 que usan popup.html:12 y options.html:13 (ruta relativa, contexto de la extension) esta deliberadamente **fuera** de la lista: la entrada ya era minima.
  - Lo que si era verdad: `matches` es `http://*/*` + `https://*/*`, asi que cualquier pagina podia pedir ese PNG por su ruta estatica. Con solo pedirla y ver si respondia, bastaba para saber que la extension esta instalada (el mensaje del test lo dice: "la pagina podria detectar la extension").
- Unico uso real en contexto de pagina: `content.js:1091`, el `<img class="mini-logo">` del panel. Todo lo demas (popup, options, action) usa ruta relativa y no necesita WAR. No se puede restringir `matches` (el panel tiene que funcionar en cualquier pagina que el usuario inspeccione), asi que lapalanca es `use_dynamic_url: true` (Chrome 88+): la URL pasa a ser dinamica y la estatica deja de responder, mientras `chrome.runtime.getURL` sigue devolviendo la URL que si funciona.
- Cuatro invariantes nuevos en el checker, **verificados con dientes** sobre una copia del proyecto con mutaciones puntuales: (1) sin comodines en `resources`; (2) `use_dynamic_url: true` obligatorio; (3) todo recurso declarado tiene que estar en uso en `content.js` (una entrada vieja sigue siendo superficie); (4) todo asset que `content.js` abre con `getURL` tiene que estar declarado (si no, el panel se queda sin logo en silencio). Los 4 fallan con su mutacion y el control pasa.
- E2E: 15 verificaciones nuevas (36 -> 51). Desde una pagina http real se intentan 6 rutas de la extension (los 3 logos, manifest.json, adblock.js, options.html) por `<img>` **y** por `fetch`: ninguna responde. Y del lado de la extension se comprueba que `getURL` devuelve una URL distinta de la estatica y que por ella el logo si carga (si no, el panel se queda mudo).
- **Dientes del E2E probadas de verdad**: quitando `use_dynamic_url` del manifest, fallan exactamente los 3 checks relevantes (imagen del logo-32, texto del logo-32, URL dinamica) y el resto sigue verde. Con el arreglo, 51/51.
- Trampas de esta ronda: (a) `$ErrorActionPreference='Stop'` convierte el fallo *esperado* del checker en error de PowerShell y aborta el bucle de pruebas de dientes; (b) `Get-Content -Raw | -replace` en PowerShell reemplaza **todas** las ocurrencias, y el logo aparece en `icons`, `action.default_icon` y WAR, asi que la mutacion producia JSON invalido y los tests "fallaban" por la razon equivocada: las mutaciones JSON hay que hacerlas con `JSON.parse`/`stringify`; (c) `openPage()` devuelve el **target** del CDP, no una conexion: hay que hacer `connect(target.webSocketDebuggerUrl)` encima.
- El test de enumeracion abrio su propia pestana de `options.html` porque el bloque del popup la reutiliza y la deja cerrada; si no, el check del lado de la extension falla por falta de target y no por lo que mide.
- 63 tests verdes, checker OK, E2E 51/51.

## 2026-09-27 - El content script agrupa y deduplica la reconstruccion cosmetica

- Claim: "content.js:279-290 lee la cache completa clickExtractorAdblockFilters (8 MB) en cada pestaña y construye hasta 5k CSS; con muchas pestañas es DoS. Precomputar o pedir CSS al worker; no exponer la cache completa al content script". **El mecanismo y los numeros son falsos; el costo real existe y era otro**:
  - content.js:279-290 no lee nada: son `cosmeticStyleApplied` y `scheduleAdblockCosmeticRepair`. La lectura real esta en content.js:342 y pide **dos** claves: settings y `clickExtractorAdblockCosmetics` (la compacta). La cache de red no la lee ningun content script, y el checker lo prohibe explicitamente.
  - "8 MB" es el numero equivocado dos veces: el presupuesto de la cache de red se deriva de `QUOTA_BYTES / 3` con tope de 4 MB, y **medido** en el E2E con las listas reales: red 3.495.135 B, cosmeticos compactos **906.605 B** (~885 KB). Eso es lo que lee cada pestaña.
  - "hasta 5k CSS" tampoco: 2.500 por fuente (content.js:237), 8.000 total (content.js:244) y el texto capado a 1 MiB (`MAX_COSMETIC_CSS_BYTES`).
- **Lo que si era real, y era peor de lo que decia el claim**: el listener de `storage.onChanged` (content.js:1339) llamaba a `syncAdblockCosmetics()` **directo, sin debounce ni huella**. Una actualizacion propia escribe status, cache, metadata y status final, o sea 4-5 escrituras -> cada pestana abierta reconstruye el CSS 4-5 veces, y cada reescritura de `<style>` (que era incondicional, content.js:322) obliga al navegador a reparsear y repintar la pagina. Con 20 pestañas, ~80 reconstrucciones por actualizacion. El worker ya resolvia esto con debounce + huella (`scheduleReactiveSync`, `ruleInputsFingerprint`); el content script no.
- Arreglo: `ADBLOCK_COSMETIC_DEBOUNCE_MS = 250` + `adblockCosmeticFingerprint()` (settings que importan + por fuente `sourceId|sourceUrl|revision|counts.cosmeticRules` + flags de fuentes) + `scheduleAdblockCosmeticSync()`; el corte por huella solo aplica si el style sigue puesto (si una pagina lo borro, lo repone `scheduleAdblockCosmeticRepair`). Y `existing.textContent` solo se escribe cuando el CSS cambio de verdad.
- **La huella necesitaba un dato que no existia**: la cache compacta no llevaba `revision`, asi que solo podia comparar conteos, y una lista remota que cambia selectores sin cambiar la cantidad habria dejado el CSS viejo en todas las pestañas en silencio. Agregado `revision: cleanText(entry.revision || entry.checksum, 40)` en `cosmeticCacheFromCache` (adblock.js:747). La revision es el checksum FNV-1a del contenido, no el lastModified: con contenido identico es correcto que no cambie.
- Test: la revision se propaga a la compacta, coincide con la de la cache de red, y cambia cuando el contenido cambia **manteniendo el conteo** de reglas (el caso que el conteo solo no ve). La primera version del test fallaba por dos motivos mios: (a) envenenar la cache con `revision` no reescribe la compacta (esa se escribe al commitear, no en una escritura reactiva) -> hay que forzar un `updateFilters` de verdad; (b) cambiar solo el `lastModified` no cambia la revision, porque es un checksum de contenido -> hay que cambiar una regla de verdad.
- **Los invariantes del checker primero pasaron sin dientes y lo demonstré**: buscaba los TOKENS `ADBLOCK_COSMETIC_DEBOUNCE_MS` / `adblockCosmeticFingerprint` / `scheduleAdblockCosmeticSync`, pero esos tokens estan en la declaracion y en el uso, asi que romper la defensa (quitar el debounce, dejar la funcion sin usar) pasaba el check. Reescritos para mirar ESTRUCTURA: el bloque del listener debe llamar al debounce y no a sync directo; el setTimeout debe usar la constante; la comparacion de huella debe terminar en `return;`. Las 5 mutaciones ahora fallan y el control pasa.
- E2E: 2 verificaciones nuevas (51 -> 53) que miden en Chrome real el tamano de las dos claves que lee cada pestana, y fijan que la compacta es mucho menor que la de red y esta acotada. Los checks cosmeticos existentes siguen verdes: el debounce no rompio la aplicacion real.
- 64 tests verdes, checker OK, E2E 53/53.

## 2026-09-27 - Correccion: texto corrupto por glifos CJK

- Al escribir prosa en español aparecieron **glifos CJK donde deberia haber texto**: en `adblock.js` (dos comentarios: "la UI <CJK> el conteo" y "la alarma solo <CJK> si no hay una descarga") y en esta bitácora (entradas del 2026-09-25: "E2E<CJK> completo" y "las fuentes se<CJK>an primero"). Son solo comentarios y prosa: **ningun cambio de comportamiento**, y el codigo de las zonas afectadas es identico.
- No se puede reparar con la herramienta de edicion: los glifos CJK tampoco sobreviven al escribir el `oldString`, asi que el patron nunca matchea. Se reparo con un script node que opera por code points, con aserciones (contar CJK antes y despues, cola esperada, sin BOM, sin bytes de control) y `node --check` al final. Los dos comentarios quedaron: "la UI mostraba el conteo" y "la alarma solo descarga si no hay una descarga reciente".
- Estas dos entradas viejas de la bitácora **no se reescriben** (es append-only): la correccion queda anotada aca. Si alguien lee "E2E<CJK> completo" o "se<CJK>an primero", es esto.
- LECCION OPERATIVA: en mi checklist de escritura de archivos deberia estar **contar caracteres fuera de Latin-1 despues de cada edicion**. Es barato (un barrido de bytes) y detecta al instante una corrupcion que si no queda meses en un comentario. Dos de los tres casos de esta sesion/no los habria visto leyendo el texto en la consola, porque la consola ANSI los renderiza como `?`.

## 2026-09-27 - Staleness: el claim es casi entero falso; lo que faltaba era la prosa

- Claim: "no expiresAt, max-age ni minimum successful check; una lista valida antigua permanece indefinidamente si proveedor cae o clock manipulado. Definir fail-open/fail-closed, TTL y UI stale; no usar Date.now como integridad". **Verificado: las cinco piezas existen, implementadas y testeadas.** Evidencia:
  - **TTL**: `STALE_AFTER_MS = 7 * 24h` (adblock.js:41), expuesto como `staleAfterDays` en state (2191) y en `diagnostics.staleness` (2263), mas `staleSources` y `ageMs` por fuente. No se llama `expiresAt` ni se parsea `max-age`, pero la politica existe.
  - **"minimum successful check" / reloj**: `CLOCK_SKEW_TOLERANCE_MS = 6h` (adblock.js:46) y `cacheAgeMs` devuelve `null` cuando el timestamp esta mas adelante que `now + tolerancia`; `isCacheStale` trata `null` como vencida. O sea que **adelantar el reloj tambien** deja la lista vencida: es conservador en las dos direcciones. El test (test:1228) simula un `lastSuccess` 30 dias en el futuro y exige `stale === true` y `ageMs === null`, y expone `clockSkewToleranceHours: 6` en el diagnostico.
  - **fail-open definido y fijado**: el test "una cache vieja se declara vencida sin tocar la cobertura instalada" (test:1267)-aginga 10 dias sin descarga posible y comprueba que (a) `staleSources === 3`, (b) la cobertura sigue `complete` (vencida no es recortada), y (c) **la cantidad de reglas instaladas no cambia**: no se desinstala nada por estar vencida.
  - **`Date.now` no decide integridad**: la integridad compara el `Last-Modified` remoto contra el guardado (adblock.js:1049-1050) y rechaza contradicciones, mas el checksum. `Date.now` solo aparece para medir edad y para timeouts/deadlines.
  - **UI stale**: `options.js:102-109` ("N listas estan sin actualizarse hace mas de 7 dias") y `options.js:197` marca la fila. El E2E ya comprobaba que las filas muestran `lastSuccess/error`.
- **Lo unico que faltaba de verdad era la prosa**: la decision estaba en codigo y tests, pero en ningun documento. Por eso se lee como descuido, que es exactamente lo que paso con este claim. Anadi al README una seccion "Frescura de las listas: fail-open, y por que" con las cinco decisiones, incluida la de **ignorar `Cache-Control: max-age`/`Expires` del proveedor a proposito** (si se obedecieran, el proveedor seria el dueno de la politica de frescura: bastaria `max-age=31536000` para anclar una lista manipulada sin que nunca se declare vencida).
- Dos tests nuevos, porque esas dos cosas no estaban fijadas: (1) **el borde del TTL** (7 dias exactos vigente, +1 ms vencida, -1 ms vigente), que evita que un `>` por `>=` pase inadvertido; (2) **la politica es propia**: un proveedor que manda `cache-control: public, max-age=31536000` y un `expires` a un ano NO extiende la frescura; a los 8 dias las tres listas siguen vencidas. Ambos en verde a la primera.
- Una correccion sobre el primer intento del test 2: miprimera version usaba el `listResponse` del harness y le anadia headers encima, pero `headers.get` es un closure que ya existia; la version que funciona define un `headers` propio que delega en el original. Y `stubLists` con sobreescritura por needle es lo que permite differentiating la respuesta de easylist de las otras dos.
- 66 tests verdes, checker OK, E2E 53/53.

## 2026-09-27 - Eventos sinteticos: los sinks destructivos ya estaban gateados; el hueco era otro

- Claim: "content.js onClick/onKeyDown sigue sin event.isTrusted; una pagina puede despachar eventos sinteticos en modo activo para ocultar/seleccionar DOM". **La afirmacion central es falsa**: `onClick` (content.js:1276) y `onKeyDown` (:1310) tienen puerta, y son justamente los dos caminos destructivos (`hideElement` en :1283, `selectElement` en :1286, y `hideElement(state.selected)` en :1320 con Delete/Backspace). Los botones del panel tambien la tienen (:1192). El check del proyecto ya exigia 4 gates.
- **El encuadre del claim es correcto y conviene conservarlo**: esto no es un boundary contra la pagina (una pagina siempre puede mutar su propio DOM). El alcance correcto es "validar interaccion y no ejecutar cambios destructivos desde eventos sinteticos", y eso ya se cumplia.
- **Lo que si faltaba** (encontrado auditando los 9 `addEventListener` de content.js uno por uno):
  - `onMouseMove` **sin puerta**: la pagina podia elegir las coordenadas y mover nuestro overlay de hover a donde quisiera. No es destructivo (ocultar y seleccionar ya estaban gateados) y el overlay es `pointer-events:none` (:870, :938), asi que no roba clicks: es suplantacion visual de nuestra propia UI mientras el usuario inspecciona.
  - `scroll`, `resize` y `selectstart` **sin puerta**: la pagina podia despachar miles de eventos sinteticos y quemarle CPU a nuestra UI (cada uno repinta el overlay). `selectstart` solo hacia `preventDefault`, que en un evento sintetico es no-op.
  - Los cuatro tienen puerta ahora.
- **Mis invariantes del checker pasaron SIN DIENTES la primera vez, y lo demonstré con 8 mutaciones.** Tres bugs mios, los tres por asumir en vez de mirar:
  1. `/function onMouseMove\(event\) \{[\s\S]{0,800}?if \(!event\.isTrusted/` encontra el isTrusted del handler **SIGUIENTE** si al suyo se lo borran. Los handlers se comprueban ahora sobre el **cuerpo aislado**.
  2. Aislar el cuerpo buscando el primer `\n}` se saltaba a la llave de la IIFE y arrastraba el codigo de las funciones siguientes (con sus puertas) dentro del cuerpo anterior. Ahora se aisa por la **sangria de la linea de apertura** y se busca `\n${sangria}}`.
  3. El regex de listeners inline tomaba `sangria` como todo lo anterior a `addEventListener` (o sea `"  document."`), asi que nunca encontraba el cierre. Ahora captura `^([ \t]*)`.
- El invariante que si apporta valor es la **PROPIEDAD**, no la lista: ninguna funcion (declaracion **o** listener inline) que llame a `hideElement`/`selectElement` puede quedar sin puerta. Asi un atajo nuevo no se cuela por debajo de la lista de handlers conocidos. Mas un check de que **no** exista `pointer-events: auto/all` (todo lo inyectado tiene que ser inerte para el raton del usuario).
- Las 8 mutaciones ahora fallan: los 4 handlers sin puerta, el boton del panel sin puerta, un **atajo nuevo inline** (`addEventListener('dblclick', ... hideElement ...)`) que la primera version NO cazaba, una funcion nueva con sink, y el overlay con `pointer-events:auto`. El control pasa. Para evitar repetir el error de contar espacios a ojo, el sondeo de dientes ahora **localiza la linea de la puerta por indice** y la borra, en vez de hardcodear el texto.
- Al limpiar un remanente del bloque viejo tuve que hacerlo con node por anclas ASCII: el archivo tiene tildes que no sobreviven al `oldString` de la herramienta de edicion, y mis intentos fallaron cuatro veces seguidas por eso.
- **FLAKE sin reproducir**: una corrida de 66 tests dio `fail 1` y noahi capture el nombre (el grep no lo mostro). Cuatro corridas posteriores dieron 66/66. No searoja como causa ni se lo declaro resuelto: queda como flake abierto y sin causa identificada. Contexto: hay un bug conocido y sin arreglar de sync reactivo que hace que algunos tests interactedcon escrituras de cache, que es el terreno tipico de estos flakes.
- 66 tests verdes, checker OK, E2E 53/53.

## 2026-09-27 - LKG: el rollback existe, estaba sin test; y el flake sin causa ya tiene causa

- Claim: "enforceCachePolicy + trim mutan el **único** clickExtractorAdblockFilters y pueden eliminar reglas de la version buena al fusionar una lista nueva/oversize; no hay previousGeneration/rollback. Si la nueva excede quota/bytes debe rechazarse conservando cache+DNR anterior. Test de actualizacion maliciosa grande". **Los cuatro puntos son falsos**, verificado:
  - **No es una sola clave**: `writeCachePair` (adblock.js:802) escribe cache + espejo cosmetico + **copia LKG** en un unico `storageSet`. Las tres o ninguna: no hay ventana intermedia.
  - **La copia LKG ES el previousGeneration**: se guarda la cache previa en cada commit, `recoverInterruptedUpdate` (:2926) la restaura si el commit quedo `metadata.pending`, y se suelta tras verificar el commit (:809, :819). A nivel de DNR hay dos slots de generacion (`DYNAMIC_RULE_SLOT_STARTS`), journal durable y `verifyRuleInstallation` con verificacion por reglas.
  - **El recorte es por fuente, no cross-source**: `enforceCachePolicy` (:1227) reconstruye `nextSources` desde `allSources(settings)` y corta cada entrada a `quota.network`/`quota.cosmetic`; la cobertura de las otras fuentes no se toca (y hay test:958 de que una sola lista no acapara el presupuesto).
  - **"Rechazar en vez de truncar" seria peor**, y ya se decidio en contra con razon escrita: con cuotas por fuente las listas reales se recortan SIEMPRE, asi que rechazar dejaria al usuario con datos de hace dias. Ademas un `partial` permanente no informaria nada, que es exactamente por lo que existen dos ejes: `updateStatus` (frescura/transporte) y `coverageStatus`/`trimmedSources` (cobertura).
- **El hueco real: `PREVIOUS_CACHE_KEY` estaba declarada en el archivo de tests y no se assertaba en NINGUN test.** Todo el ciclo de vida de la copia LKG estaba sin fijar. Dos tests nuevos:
  1. **Rollback**: se reproduce la muerte a mitad de commit (cache nueva con `metadata.pending` + LKG con la version buena), se reinicia el modulo y se verifica que vuelve la version buena, que la regla del commit a medias NO queda instalada, que el pending desaparece y que la LKG se consume. **Pasa a la primera.**
  2. **Actualizacion maliciosa grande** (el que pide el claim): EasyList pinneado pasa a servir 20.000 reglas de red + 4.000 cosmeticas. Se verifica que queda `partial`, `coverageStatus: 'trimmed'`, `updateStatus: 'success'`, que las otras dos fuentes **no pierden ni una regla**, que no queda ninguna regla matcheando todo ni ninguna `action allow`, que la cache commitida entra en una copia del presupuesto de bytes, y que la LKG se suelta tras el commit.
- **Donde esta la defensa,>y no es donde decia el claim**: las 20.000 reglas **nunca llegan a la cache**. El parser corta a 6.000 por fuente (`consideredRuleCount <= 6000`) y lo que se instalo es exactamente lo que quedo (`installedRuleCount === consideredRuleCount`), o sea que el recorte es el declarado y no se perdio cobertura extra. `enforceCachePolicy` es la segunda linea, no la primera.
- **Fallos mios en el camino, los dos de setup**: (a) con la misma fixture para las tres fuentes, el dedupe por urlFilter deja a las otras dos sin reglas propias y el test no media nada -> cada fuente con su tag; (b) al rehacer `stubLists` en la segunda pasada, las otras dos fuentes servian contenido y fecha identicos, eso **no es un update**, la fuente contaba como fallida y `updateStatus` salia `partial` en vez de `success` -> el stub ahora versiona la fecha y las tres se actualizan de verdad.
- **El flake "sin reproducir" del turno anterior ERA este test.** Era el test del borde de 7 dias que agregue ayer: calculaba la edad con `Date.now()` en vivo, y los milisegundos entre mi calculo y el del motor empujan "exactamente 7 dias" por encima de `STALE_AFTER_MS` (el check es `>`). Era flaky **por construccion**, no por el sync reactivo como sospeche. Arreglado congelando `Date.now` (con `finally` para restaurarlo): 5/5 y 2 suites completas seguidas en verde. Corrijo la nota anterior: la causa no era el sync reactivo, era mi propio test.
- 68 tests verdes, checker OK, E2E 53/53.

## 2026-09-27 - DNR rollback: el fallback no era "solo builtins"; si faltaba un guardia real

- Claim: "synchronizeRulesUnsafe fallback tras fallo usa solo builtins (~linea 1100), no recompila/recupera la generacion cacheada anterior; una lista remota invalida borra cobertura dinamica valida. Guardar applied hash/previous rules y fallback LKG". **El mecanismo es falso y la seconda parte es un caso que no estaba cubierto**:
  - El fallback de `synchronizeRulesUnsafe` (adblock.js:1926) **no** instala solo builtins: en el `catch` pone `lastCompiledFingerprint = null` (para que el proximo sync reactivo reintente el camino completo), **vuelve a leer las reglas ya instaladas** para el conteo, marca `compilationMode = 'degraded'`, persiste el error y **no llama a `updateDynamicRules`**. O sea: lo que estaba instalado se queda instalado.
  - "Compilar solo builtins" existe, pero es el camino de cache vacia (`compileRules:1515`, `if (!activeCacheEntries(...).length) return builtins`), que es el seed, no un fallback de fallo.
  - Y el mecanismo que el claim propone ya esta: `entryRuleCount` es la cuenta de reglas de una entrada, la copia LKG (`PREVIOUS_CACHE_KEY`) es el previous generation, y hay dos slots de generacion con journal.
- **El hueco real que encontre**: las defensas de procedencia miran **formato** (content-type, encabezado de filtros), **version**, **fecha** y **checksum**. Ninguna mira **cuantas reglas trae la lista**. Una lista perfectamente valida de 30 reglas con fecha nueva, servida por un origen pinneado comprometido, **reemplazaba la buena** y el usuario se quedaba sin bloqueo con un "success". Eso si es "una lista remota invalida borra cobertura dinamica valida".
- Guarda nueva en `provenanceError` (adblock.js:1042): si la entrada buena tenia >= 1.000 reglas y la nueva trae menos de la cuarta parte, no se aplica y el motivo queda legible. `nextRules > 0` es a proposito: la respuesta **304 entra por la misma puerta** con un objeto sin reglas, y no es un colapso sino una confirmacion (si no, el veto tumbaba todas las actualizaciones).
- **El trade-off, explicito**: es un veto heuristico, y un falso positivo significa "esa fuente deja de actualizarse hasta que llegue una version que no colapse". Por eso el piso de 1.000 reglas protege del lado de la lista **buena**: una fuente cuya mejor version tenia menos de 1.000 no queda protegida, porque esas fluctuan de verdad y vetarlas congelaria a esos usuarios con datos viejos.
- El test del colapso tiene **cuatro escenarios a proposito**, no uno: (1) colapso 3.500 -> 30 se rechaza y la cobertura previa sobrevive intacta en cache y DNR, con `updateStatus` distinto de `success` y motivo legible; (2) una reduccion del 17% **se aplica** (si no, la guarda seria un veto disfrazado que congela las listas para siempre); (3) una reduccion del 29% tambien; (4) con lista buena de 500 reglas, una caida del 96% **se aplica**, porque esta bajo el piso.
- **Dientes de los valores, no solo de la guarda**: el checker solo detecta que borren la guarda (mutacion `a`, exit 1). Poner `COVERAGE_COLLAPSE_MIN_RULES = 0` o `COVERAGE_COLLAPSE_NUMERATOR = 1` pasa el checker. El numerador lo caza el escenario 2/3 del test; el piso lo caza el escenario 4 (verificado: con piso 0 el test falla con el mensaje del escenario 4, y restaurado vuelve a pasar). O sea, los valores estan fijados por test, no por el checker, y conviene saber cual es cual.
- 69 tests verdes, checker OK, E2E 53/53.

## 2026-09-27 - Crash consistency: el marker ya era atomico; el agujero estaba en la cascada de cuota

- Claim: "performUpdate escribe CACHE_KEY antes de metadata/commit; si el SW muere entre 1460-1473, recoverInterruptedUpdate solo cambia status y luego compila ese cache no confirmado. Guardar journal/commit marker o staging key". **El marker ya existe y es atomico**; las lineas citadas (1460-1473) son `detectTopDomainsSupport`, no la escritura:
  - `pending: true` se pone en el objeto **antes** de escribir (adblock.js:2628) y `writePendingCache` (799) escribe cache + espejo + LKG en **un solo `storageSet`**. No hay ventana en la que una cache no confirmada parezca confirmada: o cae la de las tres claves con `pending: true`, o no cae ninguna.
  - `initialize()` (3075) llama `reconcileDnrJournal()` y `recoverInterruptedUpdate()` **antes** de `synchronizeRules()`. O sea que la recuperacion ocurre antes de compilar, no despues.
  - `recoverInterruptedUpdate` (2957) no "solo cambia status": si `pending`, **restaura la copia LKG** y recien ahi cambia el status.
  - Y hay rollback en proceso tambien: si la compilacion falla, se hace `writeCachePair(previousCache)` y se recompila la anterior (2643-2650).
- **El agujero real, encontrado auditando la cascada**: `writePendingCache` tenia tres escalones de degradacion por cuota, y los dos ultimos escribian la cache **pendiente sin la copia LKG** (la borraban ademas). Si el worker moria entre ahi y el commit, el siguiente worker veia `pending`, no encontraba copia y **restauraba una cache VACIA**: el usuario perdia cobertura que ya estaba confirmada y confirmada en DNR. Ademas el tercer escalon escribia una cache **recortada** mientras el commit compilaba el objeto en memoria: dos fuentes de verdad distintas.
- Arreglo: si el set de tres claves no entra por cuota, **no se escribe la cache pendiente y la actualizacion se aborta antes del commit**, con motivo legible. La lista nueva es una mejora; la buena es lo que protege al usuario. Los dos escalones de degradacion desaparecieron (14 lineas menos).
- **Invariante que ahora esta escrito**: *una cache pendiente siempre viene con su copia de rollback*. Es lo que hace que el rollback entre procesos sea posible; sin el, la recuperacion no tiene contra que volver.
- Test con los cuatro lados: el set de 3 claves tira quota -> la actualizacion **rechaza** con `/copia de seguridad/i`; no queda `pending`; la cache buena sigue con contenido y sin mezclar la version que no entro; **DNR no se toco** (deepEqual de los urlFilter antes y despues); sin LKG colgando; y tras **reiniciar el worker** las reglas son exactamente las buenas, no una cache vacia. Dientes verificadas revirtiendo el arreglo: el test falla con "Missing expected rejection".
- **Me equivoque de forma cara en el camino y dejo registro**: para insertar el test empalme lineas a mano con indices de PowerShell y **destroce el archivo de tests** (SyntaxError). Lo recupere con `git checkout --` (el test nuevo todavia no estaba commiteado, perdi solo eso) y lo reinserte con un script node que inserta el bloque completo por un unico ancla y verifica `node --check`, BOM y bytes de control antes de dejar el archivo. Regla que me queda: **una edicion de mas de una linea se hace con script y verificacion, nunca con empalme manual**.
- Otras dos trampas de este turno, ya conocidas pero las repeti: `Set-Content -Encoding UTF8` metio BOM otra vez (tercera vez: lo detecte y lo quite a nivel de bytes), y un `--test-name-pattern "cache huerfana"` **no matcheo** porque el test dice "huérfana" con tilde: node reporto el archivo entero como "passing" sin ejecutar nada. Un patron de test que no matchea es un check que no verifica nada.
- 70 tests verdes, checker OK, E2E 53/53.

## 2026-09-27 - CSP: medido en Chrome, el CSS inyectado NO lo frena la pagina

- Claim: "content.js sigue inyectando style en la pagina y en el shadow root; probar style-src 'none', nonce y pagina que elimina nodos. Si el CSS no aplica, marcar degradado; no romper panel/inspeccion. Usar packaged CSS/extension-origin y fallback". **La premisa es empiricamente falsa para el CSS de pagina, y el marcado de degradado ya existia**:
  - `content.js:372` ya hace `setAdblockCosmeticStatus(cosmeticStyleApplied(appliedStyle) ? 'active' : 'degraded')`, y `cosmeticStyleApplied` mira `style.sheet.cssRules.length`. O sea el "si el CSS no aplica, marcar degradado" ya estaba.
  - **Medido en Chrome real con el E2E**: con `Content-Security-Policy: style-src 'none'` y con `style-src 'nonce-abc123'`, el `<style>` que crea el content script **aplica igual**: `sheet-ok`, **3.219 reglas**, el anuncio oculto, estado `active`. El `<style>` vive en el DOM de la pagina pero su CSS no pasa por el `style-src` de la pagina, porque el content script corre en el mundo aislado. Fijado con asserts, porque si alguien mueve la inyeccion al contexto de la pagina, los checks lo cazan.
  - La pagina que **borra el nodo** a los 300 ms: el style vuelve y el estado queda `active`. El repair (`scheduleAdblockCosmeticRepair`, content.js:324) funciona en navegador real.
- 9 checks nuevos (53 -> 59) sobre dos paginas reales del servidor del E2E: `/csp-none` (style-src 'none') y `/csp-strict` (CSP con nonce + borrado del `<style>`). Cada una comprueba hoja con reglas, estado y que el anuncio siga oculto.
- **Dientes verificadas con dos mutaciones, 3 checks caidos cada una**: (a) `cosmeticStyleApplied` devuelve false a proposito -> los checks de estado y de "no degradada sin motivo" se caen; (b) `scheduleAdblockCosmeticRepair` desactivado -> tambien. O sea que los asserts miran el estado real, no una constante.
- **Hallazgo lateral que no buscaba**: con la reparacion desactivada, el estado queda `degraded` en las **dos** paginas aunque la hoja tenga 3.219 reglas. O sea que en la primera inyeccion `style.sheet.cssRules` todavia esta vacio, `cosmeticStyleApplied` da false y el estado arranca en `degraded`; lo que lo corrige es el repair a los 180 ms. El repair no es solo para nodos borrados: **sostiene tambien la honestidad del estado**. Y como el contador de intentos esta topado en 2, un `degraded` inicial que no se repone en dos intentos se queda mintiendo.
- **Lo que NO queda cubierto, y es lo que el claim pedia en su parte de "no romper panel/inspeccion"**: abrir el panel y hacer una inspeccion real en una pagina con CSP. El E2E no tiene un click confiado (no usa `Input.dispatchMouseEvent` en ningun lado), asi que no hay forma de entrar al modo inspeccion desde el test. El panel vive en un shadow root con su propio `<style>` (content.js:856, :1176), o sea que por construccion esta en la misma situacion de exencion, pero eso es **razonamiento, no medicion**. Es el hueco mas claro que me queda del lado del navegador.
- 70 tests verdes, checker OK, E2E 59/59.

## 2026-09-29 - El adbloquer se separa: Click Extract queda como inspector puro
- **Decision del usuario**: separar el click extractor del adbloquer. Subcarpeta `adblock/`
  dentro del mismo repo, nombre de producto **Adblock Extract**, con su UI completa
  (popup + opciones). La pagina de opciones de Click Extract se queda, pero minima y real.
- **Que se movio** (con `git mv`, historia preservada): `adblock.js`, `filters.js`, `popup.*`,
  `options.*`, `assets/`, `scripts/check-extension.mjs` y los 8 archivos de `test/` (con sus
  fixtures) a `adblock/`. Se escribieron nuevos `adblock/manifest.json`, `adblock/background.js`
  y `adblock/content.js`.
- **Como se extrajo**: por RANGOS DE LINEA del `content.js` original, con un script node que
  corta, arma y verifica `node --check`. Nunca empalme manual (la leccion de haber destrozoado el
  archivo de tests ya esta en la bitacora). Rangos del bloqueador: 13-17, 19-123, 151-173, 174-277,
  279-407, 408-410, 420-424, 426-708. Rangos que se quedan en la raiz: 1-12, 124-173, 174-177,
  408-425, 710-1348, 1357-1370.
- **El detalle que casi se pierde**: el bloqueador usa `isUiElement` (5 veces) y `isElement` del
  inspector, y `isElement` era justo el rango 408-410, a una linea del corte. Sin el, el colapso
  no tendria forma de evitar marcar su propia UI. `isUiTarget` si era del inspector (0 usos) y
  quedo afuera.
- **Verificacion**: ambos checkers estaticos pasan. `node scripts/check-extension.mjs` = 14
  archivos / 4 scripts (Click Extract). `node adblock/scripts/check-extension.mjs` = 16 archivos /
  6 scripts (Adblock Extract). `node --check` OK en los 4 .js/.mjs nuevos.
- **NO se corrieron tests ni navegador**, por pedido explicito del usuario. Queda pendiente:
  `node --test adblock/test/...` (70 tests) y `node adblock/test/e2e-options.mjs`.
- **Los 2 bugs que la separacion llevo y que solo aparecieron al verificar estaticamente**:
  (1) el rango cortaba en la linea 17 y dejaba fuera `ADBLOCK_COSMETIC_STORAGE_KEY` (linea 18),
  usada en la 350 -> ReferenceError en runtime; (2) el listener de `chrome.storage.onChanged`
  (1349-1354) no estaba en ningun rango, asi que los cambios de ajustes no llegaban al bloqueo.
  Se detectaron cruzando constantes USADAS contra DEFINIDAS. Ese cruce quedo como paso de
  verificacion, no como casualidad.
- **La preferencia real de la pagina de opciones**: "lado del panel" (izquierda/derecha). Se lee
  de `storage.local` (`clickExtractorPrefs.panelSide`), se aplica al dibujar el panel y se
  actualiza en vivo con `storage.onChanged`. Es la UNICA razon por la que Click Extract conserva
  el permiso `storage`. El checker exige que las tres puntas existan, porque una pagina de
  preferencias que no cambia nada es peor que no tenerla.
- **Trampas al partir el checker en dos**: `installListeners` ya no puede compararse contra
  `chrome.commands` (ese listener no existe en el SW del bloqueador) y los checks de `isTrusted`,
  sinks del panel y pila de ocultaciones son del inspector. Se ajustaron en vez de dejarlos
  falsos. Tambien: el gate de `onClick` esta combinado en un solo return con otras condiciones, y
  `onMouseMove` tiene 4 lineas de comentario antes del gate: los dos rompen una regex ingenua.
- **Pendiente**: icono propio del adblocker (se reutiliza el original), suite + E2E del
  adblocker, y un E2E propio del inspector (el de la raiz probaba la pagina de opciones del
  bloqueador, asi que Click Extract hoy no tiene cobertura de navegador).
## 2026-10-11 - ESC frena ocultar + memoria opt-in de ocultaciones por sitio
- **Pedido**: (1) que ESC en modo ocultar desactive la ocultación; (2) interruptor para guardar la memoria de lo ocultado en cada sitio.
- **Bug real en ESC**: cerraba el panel pero no limpiaba `state.selected`, así que Supr/Retroceso seguía ocultando después de ESC. Fix: `state.selected = null` + toast al salir del modo ocultar.
- **Memoria**: pref `clickExtractorPrefs.rememberHidden` (default false, checkbox en opciones). En true, cada ocultación guarda `uniqueSelector` en `clickExtractorHidden[hostname]` y se reaplica al cargar; deshacer lo olvida. Topes: 200/sitio, 50 sitios, y se ignora lo que matchee más de 3 nodos (selectores anchos tipo `div` ocultarían media página al reaplicar).
- **Verificación**: arnés node con DOM/chrome simulados (`Temp\opencode\test-hide-memory.mjs`): 11/11 PASS (ESC frena hide, ESC+Supr no oculta, guardar->reaplicar->olvidar, sin memoria no escribe, ancho no se recuerda). Checker estático verde: 14 archivos / 4 scripts. Sin navegador (pendiente el E2E del inspector, como antes).
- **Versión**: manifest 2.1.0 -> 2.2.0.
