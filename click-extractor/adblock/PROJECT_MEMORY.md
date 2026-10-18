# PROJECT_MEMORY — bitácora (append-only)

## 2026-09-29 - El bloqueador se separa a su propia extensión (Adblock Extract)
- **Qué cambió:** el bloqueador de Click Extract pasó a `adblock/` como extensión independiente.
  Se movieron con `git mv` (historia preservada) `adblock.js`, `filters.js`, `popup.*`,
  `options.*`, `assets/` y `test/` (8 archivos, incluidos los fixtures). Se escribieron nuevos
  `adblock/manifest.json`, `adblock/background.js` y `adblock/content.js`, extraídos por rangos
  de línea del `content.js`/`background.js` originales.
- **Por qué:** el usuario pidió separar el click extractor del adbloquer. Antes eran una sola
  extensión y el inspector arrastraba permisos de `declarativeNetRequest`, `alarms` y
  `host_permissions` que no usa, más 3.700 líneas de código ajeno.
- **Cómo se hizo:** scripts de extracción por rangos verificados (`ce-extrae-content.mjs`,
  `ce-poda-content.mjs`), no empalme manual — la lección de haber roto los tests a mano ya está
  en la bitácora. Cada paso termina con `node --check` sobre el archivo tocado.
- **Renombres:** `clickExtractorAdblock*` → `adblockExtract*` (7 claves), atributos
  `data-click-extractor-ad-*` → `data-adblock-extract-*`, id del `<style>` → `__adblock_extract_styles__`,
  globales UMD `ClickExtractAdblock`/`ClickExtractFilters` → `AdblockExtract`/`AdblockExtractFilters`,
  y textos visibles "Click Extract" → "Adblock Extract". Sin migración: es una extensión nueva.
- **Evidencia:** ambos checkers estáticos pasan (`node scripts/check-extension.mjs` = 14 archivos /
  4 scripts; `node adblock/scripts/check-extension.mjs` = 16 archivos / 6 scripts), y
  `node --check` pasa en los 4 .js/.mjs nuevos. **No se corrieron los tests ni el E2E**: el
  usuario pidió separar sin pruebas de navegador ni tests. Queda pendiente correrlos.
- **Dos bugs propios que la verificación estática destapó** (importan porque no los cazó ningún
  test al no correrlos):
  1. El rango de extracción cortaba en la línea 17 y dejaba afuera
     `ADBLOCK_COSMETIC_STORAGE_KEY` (línea 18), que se usa en la 350: ReferenceError en runtime.
  2. El listener de `chrome.storage.onChanged` (líneas 1349-1354 del original) no estaba en
     ningún rango, así que el bloqueo se quedaba viejo si cambiaban los ajustes sin recargar.
  Los dos se detectaron cruzando "constantes usadas" contra "constantes definidas".
- **Trampas del checker al separarlo:** `installListeners` ya no puede compararse contra
  `chrome.commands` (ese listener no existe en este SW) y los checks de `isTrusted`/sinks del panel
  son del inspector. Se ajustaron en vez de dejarlos falsos.
- **Pendiente:** icono propio (se reutiliza el logo original); correr la suite y el E2E del
  adblocker; decidir qué pasa con la preferencia de "lado del panel" que se agrego a Click Extract.
