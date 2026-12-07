# facebook-sin-reels

Oculta Reels y publicidad en Facebook.

## Qué oculta

| Parte | Cómo |
|---|---|
| Entrada **Reels** del menú lateral | CSS |
| Pestañas *Para ti / Siguiendo / Perfil* del feed de reels | CSS |
| Posts y tarjetas de reel en el feed | CSS con `:has()` |
| Carrusel **Reels y videos cortos** | JS marca la tarjeta con `.pf-fb-hide` |
| Anuncios con etiqueta **Publicidad** o **Patrocinado** | JS marca el post o la ficha de Marketplace |
| Panel lateral izquierdo (menú de Facebook) | CSS: `div[role="navigation"]:has(~ div[role="main"]):not(:has(input[aria-label*="Marketplace"]))` |
| Columna derecha vacía | JS marca `.pf-fb-rail-empty` y centra la fila con `.pf-fb-centered` |
| Bloque **Publicidad** de la columna derecha (ficha de Marketplace) | JS oculta el contenedor con la imagen del anuncio |
| Links `/reel/…` | El script vuelve al inicio |

## Detalles

- El CSS llega con `origin: "USER"`, sin depender del permiso "Permitir scripts
  de usuario".
- El script corre en el mundo aislado. No toca el JS del sitio.
- Antes de ocultar el carrusel mide el feed; si la tarjeta se lleva el feed
  entero, deshace el cambio.
- Facebook cambia sus clases cada semana: los selectores usan roles y
  `aria-label`, no clases.
- En Facebook los comentarios son `div[role="article"]`. El plugin nunca los
  toca: el post de reel se oculta solo si el link está en el post y no dentro de
  un comentario. Cualquier regla `:has(a[href*="/reel/"])` sobre articles oculta
  comentarios; no usarla.
- El panel de Marketplace se excluye de la regla del menú lateral: ahí están el
  buscador y los filtros. Sin esa exclusión, el buscador de Marketplace
  desaparece.
- La etiqueta de anuncio llega como `\u200bPublicidad` (espacio de ancho cero
  adelante). Toda comparación de texto pasa por `cleanLabel()`; sin eso el
  filtro no matchea nada.
