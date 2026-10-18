# Click Extract

Extensión de Chrome para inspeccionar y extraer elementos de una página con un clic.

> **El bloqueador de anuncios ya no está acá.** Vive en la extensión hermana
> [`adblock/`](./adblock) (**Adblock Extract**), que no comparte código con ésta.

## Funciones

- **Inspeccionar y copiar:** selecciona un elemento y muestra texto, HTML, selector CSS, medidas y estilos calculados.
- **Captura:** recorta la parte visible del elemento y lo copia como PNG al portapapeles. Si el navegador no permite la copia, lo descarga.
- **Ocultar con un clic:** activa un modo separado para ocultar visualmente elementos sin modificar el código de la página. Ocultar, capturar y copiar solo responden a eventos reales del navegador (`isTrusted`), nunca a eventos sintéticos de la web.
- **Deshacer ocultación:** recupera el último elemento oculto durante la sesión actual.
- **Preferencias:** elegir en qué lado se dibuja el panel (izquierda o derecha). Se aplica al instante, sin recargar.
- **Atajo:** `Alt + Shift + E` activa la inspección.

## Instalar

```
chrome://extensions  →  Modo de desarrollador  →  Cargar descomprimida  →  esta carpeta
```

## Verificación

```powershell
node scripts/check-extension.mjs
```

Valida el manifest, los permisos justos, que no quede nada del bloqueador, y que las defensas
del inspector sigan en pie (gates `isTrusted`, `web_accessible_resources` exacta, no leer
`storage.local` completo, overlay inerte, enmascarar contraseñas).

**Pendiente:** un E2E propio del inspector. El E2E que había en la raíz probaba la página de
opciones del bloqueador, así que se mudó con él a `adblock/test/e2e-options.mjs`.

## Permisos

| Permiso | Para qué |
|---|---|
| `activeTab`, `scripting` | Capturar y activar el modo selección en la pestaña activa. |
| `clipboardWrite` | Copiar HTML/texto del elemento. |
| `storage` | La preferencia del lado del panel. Nada más. |

No está `declarativeNetRequest`, ni `alarms`, ni `host_permissions`: son del bloqueador.

## Adblock Extract

Extensión aparte con el bloqueador completo: reglas de red, cosméticos, colapso de publicidad,
EasyList / EasyPrivacy / Fanboy, pausa por sitio, gestión de fuentes y diagnóstico. Ver
[`adblock/PROJECT_MAP.md`](./adblock/PROJECT_MAP.md).
