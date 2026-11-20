<p align="center">
  <img src="docs/banner.svg" alt="Extensiones y herramientas" width="100%">
</p>

Diez proyectos para Chrome y el escritorio. Cada uno vive en su carpeta, con su
README, sus permisos y sus pruebas. La mayoría son extensiones Manifest V3;
también hay un userscript, un script de juego, un puente local y una app Android.

Las extensiones no incluyen SDKs de analítica. Lo que guardan queda en el equipo,
en `chrome.storage.local`.

## Extensiones

| | Extensión | Qué hace | Versión |
|:--:|---|---|:--:|
| <img src="modo-oscuro/icons/icon48.png" width="32" height="32" alt=""> | **[Modo Oscuro](modo-oscuro/)** | Oscurece cualquier página por sitio, con horario, luz cálida y CSS propio. | `1.0.0` |
| <img src="pagefix/icons/icon48.png" width="32" height="32" alt=""> | **[PageFix](pagefix/)** | Guarda cambios CSS, DOM y JS por sitio y los vuelve a aplicar en cada visita. | `0.1.0` |
| <img src="bloqueador-pestanas/icons/icon48.png" width="32" height="32" alt=""> | **[Bloqueador de Pestañas](bloqueador-pestanas/)** | Cierra las pestañas que abren los sitios bloqueados y deja pasar las tuyas. Pasa de capítulo solo. | `2.1.0` |
| <img src="descargador-multimedia/icons/icon48.png" width="32" height="32" alt=""> | **[Descargador Multimedia](descargador-multimedia/)** | Detecta y baja videos, fotos y audio de cualquier web. Convierte a MP3 y une HLS. | `1.4.0` |
| <img src="click-extractor/assets/click-extract-logo-48.png" width="32" height="32" alt=""> | **[Click Extract](click-extractor/)** | Inspecciona un elemento con un clic: selector, medidas, estilos y captura. | `2.2.0` |
| <img src="openher-extension/icons/icon48.png" width="32" height="32" alt=""> | **[OpenHer](openher-extension/)** | Deja que un agente de OpenCode lea, modifique y maneje la pestaña abierta. | `2.0.0` |

Cada extensión se instala desde su carpeta. Los permisos están explicados en su
README y ninguna necesita una cuenta.

## Otras herramientas

| Proyecto | Qué hace | Cómo se usa |
|---|---|---|
| **[Generador Fotos](generador-fotos/)** | Genera y edita imágenes con tu propia sesión de Gemini y Google Flow, sin API key. | Extensión más puente local en Python. |
| **[Cine Gbro](bloqueador-app/)** | Navegador Android con bloqueo de pestañas y popups. | App Flutter. |
| **[Doodle BoTeIM](doodle-boteim/)** | Asistencia de puntería, triggerbot y ESP para Doodle Shooter. | `serve.cmd` y jugar en local. |
| **[X periódico](x-periodico/)** | Convierte X en un timeline horizontal de tarjetas, con descarte rápido. | Userscript para tu gestor. |

## Instalar una extensión

1. Abrí `chrome://extensions`.
2. Activá **Modo de desarrollador**.
3. Elegí **Cargar descomprimida** y seleccioná la carpeta del proyecto.
4. Recargá las pestañas que ya estaban abiertas.

Las herramientas con proceso local, como Generador Fotos, explican el arranque en
su propio README.

## Probar

Cada proyecto trae sus pruebas sin dependencias externas. Ejemplos:

```bash
cd modo-oscuro        && node --test "test/*.test.mjs"
cd bloqueador-pestanas && node --test "test/*.test.mjs"
cd pagefix            && node --test "test/*.test.mjs"
```

Y cada extensión tiene un chequeo del manifest y de los archivos referenciados:

```bash
cd modo-oscuro && node scripts/check.mjs
```

## Mapa

```text
.
├── modo-oscuro/            Oscurece cualquier sitio, por dominio
├── pagefix/                Cambios CSS, DOM y JS por sitio
├── bloqueador-pestanas/    Corta las pestañas que abren los sitios
├── descargador-multimedia/ Videos, fotos y audio de cualquier web
├── click-extractor/        Selector, medidas y estilos de un clic
├── openher-extension/      Un agente maneja la pestaña
├── generador-fotos/        Imágenes con Gemini y Flow, sin API key
├── doodle-boteim/          Asistencia para Doodle Shooter
├── x-periodico/            X como timeline horizontal
├── bloqueador-app/         Navegador Android en Flutter
└── docs/                   Portada de este README
```

## Criterios del repositorio

- Una carpeta por proyecto. Nada de builds ni binarios versionados: los APK y
  ejecutables se generan con los scripts de cada carpeta.
- Cada extensión documenta sus permisos, sus decisiones y sus trampas en
  `README.md` y `PROJECT_MAP.md`.
- Sin servidores propios ni telemetría. Lo que se guarda queda en el navegador
  del equipo.
- Las pruebas son `node --test`, sin frameworks ni servicios externos.

## Permisos

Ninguna extensión pide permisos "por las dudas". Modo Oscuro usa `storage` y
`contextMenus`; Bloqueador de Pestañas pide los sitios de a uno; PageFix y
OpenHer explican en su README por qué necesitan acceso amplio. Si algo no se
usa, no se pide.

---

<p align="center">
  <sub>Uso personal. Los proyectos se actualizan cuando una web cambia.</sub>
</p>
