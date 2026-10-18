# Adblock Extract

## Qué es

Extensión Manifest V3 para Chrome que bloquea anuncios con listas de filtros locales y
actualizables: bloqueo de red con `declarativeNetRequest`, cosméticos y colapso de publicidad.

**Origen:** se separó de Click Extract (que hoy es solo el inspector de elementos). No comparte
código con esa extensión: cada una tiene su manifest, su service worker, su content script y sus
tests.

## Carpeta

```
adblock/
├── manifest.json              # permisos: declarativeNetRequest, storage, alarms + host_permissions
├── background.js               # arranque, alarmas, autorización de mensajes ADBLOCK_*
├── content.js                  # cosméticos, colapso, observer, sincronización de storage
├── adblock.js                  # motor: listas, cuotas, cache LKG, commit DNR por generación
├── filters.js                  # parser ABP seguro, saneamiento DNS, cuotas, CSS cosmético
├── popup.html / .css / .js     # estado resumido y pausas por sitio
├── options.html / .css / .js   # gestión de fuentes, categorías, allowlist, diagnóstico
├── assets/                     # logo (reutilizado del proyecto original; falta uno propio)
├── scripts/check-extension.mjs # validación estática
├── test/                       # 70 tests + E2E en Chromium real
├── PROJECT_MAP.md
└── PROJECT_MEMORY.md
```

## Cargar en Chrome

`chrome://extensions` → activar "Modo de desarrollador" → "Cargar descomprimida" → esta carpeta.

## Verificación

- `node --test test/adblock-module.test.mjs test/filter-parser.test.mjs` → 70 pass / 0 fail
- `node scripts/check-extension.mjs` → 16 archivos, 6 scripts
- `node test/e2e-options.mjs` → E2E sobre Chromium real vía CDP, sin dependencias

## Nombres de storage

`adblockExtract`, `adblockExtractFilters`, `adblockExtractCosmetics`,
`adblockExtractFiltersPrevious`, `adblockExtractDnr`, `adblockExtractDnrTxn`.
Atributos del DOM: `data-adblock-extract-*`. Id del `<style>`: `__adblock_extract_styles__`.
Globales: `AdblockExtract` (motor) y `AdblockExtractFilters` (parser).

Renombrados desde `clickExtractorAdblock*` al separarse. **No hay migración**: es una extensión
nueva, con su propio perfil de storage, así que empieza vacía y descarga todo en el primer arranque.

## Trampas conocidas

- El service worker **no** registra `chrome.commands`: el atajo `Alt+Shift+E` quedó en Click
  Extract. Por eso el checker verifica que `installListeners` esté antes de cualquier listener de
  `chrome.*`, y no antes de uno concreto.
- Los checks de `isTrusted`, sinks del panel y pila de ocultaciones **no** viven acá: son del
  inspector y están en `../scripts/check-extension.mjs`.
- El content script usa `isElement`, `isUiTarget` e `isUiElement` aunque acá no haya panel: son
  las cuatro referencias que usa el colapso para no marcar su propia UI.
- El logo es el del proyecto original. Pendiente: uno propio.
- Detalle: `../click-extractor/PROJECT_MEMORY.md` tiene el historial de cuando el bloqueador vivía
  junto al inspector.
