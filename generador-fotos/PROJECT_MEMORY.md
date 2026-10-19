# Generador Fotos — bitácora

## 2026-10-19 — Los parámetros de Flow (proporción y modelo)

- **Qué cambió**: `--aspecto` y `--modelo` dejaron de ser decorativos. El panel de
  ajustes de Flow se abre **una vez por pedido**, se lee cómo está todo y se cambia
  solo lo que difiere. Se agregaron las herramientas para ver la página sin tocar la
  pantalla: `POST /flow/dump`, `/flow/menu`, `/flow/cmd` (con `AJUSTES`, `ESCRIBIR`,
  `CLICK`, `EVAL`) y `/flow/abrir`.
- **Por qué**: el código buscaba un botón de ajustes que ya no existe en la app y
  leía la proporción con una expresión que nunca encontraba nada. Se averiguó mirando
  el DOM real de Flow: el panel es `<flow-prompt-box-settings>`, las proporciones son
  `[role=radio]` con `mat-icon crop_*` y `span.toggle-text` (16:9, 4:3, 1:1, 3:4, 9:16),
  y el modelo es `.model-select-trigger-content` (Pro, 2 Lite, 2.1).
- **Evidencia**: con `--aspecto 16:9` la imagen guardada mide **1376x768** (1,79) y con
  `9:16` mide **286x512**; los metadatos de la tanda (`flow-batch-info .metadata-row`)
  confirman la proporción usada.
- **Trampa**: con la caja vacía el botón de ajustes está `hidden`, pero un `.click()`
  de código lo abre igual; y el panel tarda **más de 800 ms** en aparecer, así que hay
  que esperar a que existan los radios, no dormir un tiempo fijo.
- **Trampa**: un `.click()` de código en el desplegable del modelo cambia la etiqueta
  pero **no** el estado de la app (la tanda salió con el modelo anterior). Para eso
  hace falta un clic real por CDP (`Input.dispatchMouseEvent`).
- **Trampa**: el orden del DOM no dice cuál imagen es la nueva. La captura se llevaba
  la vieja y entregaba un archivo idéntico al anterior. Ahora manda el último
  `<flow-batch-info>`.
- **Trampa**: editar el código de la extensión durante una tarea **mata la tarea** (el
  service worker se recarga). Passé por eso dos veces hoy.
- **Pendiente**: el modelo se cambia de etiqueta pero la tanda sigue saliendo con
  "Nano Banana 2.1" en modo Agente. Hipótesis: el agente tiene su propio modelo y el
  desplegable del panel no es el que manda. Probar con el chip de modo directo
  (`Agente` → directo) o con el modelo del panel de sesión.
- **Pendiente 2**: la app **ignora a veces la proporción** del panel. Medido: pidió 1:1
  y salió 16:9 (dos veces), y 4:3 salió 16:9; un 9:16 sí se aplicó (286x512 y el
  metadato del lote decía crop_9_16). La radio queda marcada igual, así que el
  `aria-checked` no es la verdad. Por eso el resultado ahora trae `usado` (el modelo y
  la proporción del metadato del lote nuevo, que se busca **por el prompt** porque el
  orden de los lotes en el DOM no es cronológico) y avisa cuando no coincide con lo
  pedido.
- **El prompt también es un canal** (el agente lo lee): el prompt del usuario
  "App icon, flat vector, 1:1, centered" salió 1:1. Pero "9:16" suelto no lo toma y
  "vertical" no es determinista (una vez 9:16, otra 16:9). El puente compone el
  prompt con una palabra (vertical / horizontal / cuadrado) **sin el número** (con el
  número al lado se pierde el efecto). Se apaga con `--sin-aspecto-en-prompt`.
- **Conclusión**: el ratio final lo decide el agente de Flow, no el panel. El panel
  es una pista, el prompt es un empujón y **la única verdad es el metadato del lote**.
  Por eso el sistema verifica y avisa en vez de callar.
- **La captura se llevaba imágenes viejas** (los mismos archivos de corridas
  anteriores, y el ícono de la app): el orden del DOM no es fiable porque la lista
  del chat es virtualizada. Ahora la espera le pasa a la captura las URLs nuevas que
  ya detectó, y la captura va por esas.
