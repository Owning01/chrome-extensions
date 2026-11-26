/**
 * Modo Oscuro, generación de CSS.
 *
 * Convierte los ajustes efectivos de un sitio en la hoja de estilos que se
 * inyecta. Es una función pura, así que se prueba en Node sin navegador.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.MOEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Medios y fondos con imagen: se vuelven a invertir para que se vean normales.
  const MEDIA = [
    "img",
    "picture",
    "video",
    "canvas",
    "iframe",
    "embed",
    "object",
    "svg image",
    'input[type="image"]',
    '[style*="background-image"]',
    '[style*="background:url"]',
    '[style*="background: url"]',
  ];

  const NATIVE_BG = "#0f1113";
  const OLED_BG = "#000000";

  // Fondo del motor nativo y matiz añadido al filtro, por tema.
  const THEME_BG = {
    clasico: "#0f1113",
    negro: "#000000",
    azul: "#0b1622",
    sepia: "#1c1712",
    verde: "#0d1a14",
  };
  const THEME_FILTER = {
    clasico: "",
    negro: "",
    azul: " sepia(0.2) hue-rotate(165deg) saturate(1.12)",
    sepia: " sepia(0.38)",
    verde: " sepia(0.2) hue-rotate(75deg) saturate(1.1)",
  };

  /** Color que, al invertirse, deja el fondo del tema elegido. */
  function invertedBg(hex) {
    const value = String(hex || "").replace("#", "");
    if (!/^[0-9a-f]{6}$/i.test(value)) return "#ffffff";
    const parts = [0, 2, 4].map((i) => 255 - parseInt(value.slice(i, i + 2), 16));
    return "#" + parts.map((n) => n.toString(16).padStart(2, "0")).join("");
  }

  const num = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  };

  const short = (value) => String(Math.round(value * 1000) / 1000);

  const background = (cfg) =>
    cfg.oled ? OLED_BG : THEME_BG[cfg.theme] || NATIVE_BG;

  function filterChain(cfg) {
    const brightness = (num(cfg.brightness, 100) / 100) * (1 - num(cfg.dim, 0) / 100);
    const contrast = num(cfg.contrast, 100) / 100;
    const saturation = num(cfg.saturation, 100) / 100;
    const sepia = Math.min(
      1,
      num(cfg.sepia, 0) / 100 + (num(cfg.warm, 0) / 100) * 0.45,
    );
    const parts = ["invert(1)", "hue-rotate(180deg)"];
    if (brightness !== 1) parts.push(`brightness(${short(brightness)})`);
    if (contrast !== 1) parts.push(`contrast(${short(contrast)})`);
    if (sepia > 0) parts.push(`sepia(${short(sepia)})`);
    if (saturation !== 1) parts.push(`saturate(${short(saturation)})`);
    const theme = THEME_FILTER[cfg.theme] || "";
    return parts.join(" ") + theme;
  }

  /**
   * Lista de selectores propios, uno por línea o separados por coma. Se
   * descartan los que apuntan a la raíz y los que no parecen selectores.
   */
  function exclusionList(text) {
    const raw = String(text || "")
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter(Boolean);
    const safe = [];
    for (const item of raw) {
      if (item.length > 300) continue;
      if (/[{}<>;@]/.test(item)) continue;
      if (/^(html|body|:root|\*)$/i.test(item)) continue;
      safe.push(item);
    }
    return safe;
  }

  function buildFilterCss(cfg) {
    const chain = filterChain(cfg);
    const keepMedia = cfg.invertMedia !== false;
    const media = keepMedia ? MEDIA.slice() : [];
    const custom = exclusionList(cfg.exclude);
    const restored = media.concat(custom);
    const rules = [];

    rules.push(
      "html:root {",
      `  background-color: ${invertedBg(background(cfg))} !important;`,
      "  color-scheme: light !important;",
      `  filter: ${chain} !important;`,
      "}",
    );

    if (media.length) {
      rules.push(
        `html:root :is(${media.join(", ")}) { filter: invert(1) hue-rotate(180deg) !important; }`,
      );
    }

    if (custom.length) {
      rules.push(
        `html:root :is(${custom.join(", ")}) { filter: invert(1) hue-rotate(180deg) !important; }`,
      );
    }

    rules.push(
      "@media print {",
      "  html:root { background-color: #ffffff !important; filter: none !important; }",
      restored.length
        ? `  html:root :is(${restored.join(", ")}) { filter: none !important; }`
        : "",
      "}",
    );

    return rules.join("\n");
  }

  function buildNativeCss(cfg) {
    const rules = [];
    rules.push(":root:root { color-scheme: dark !important; }");
    rules.push(
      `html:root, html:root body { background-color: ${background(cfg)} !important; }`,
    );
    rules.push("html:root { scrollbar-color: #4b5158 #15181c; }");
    rules.push("input, textarea, select, button { color-scheme: dark !important; }");
    rules.push("::selection { background-color: #33414d; color: #ffffff; }");

    const dim = num(cfg.dim, 0);
    if (dim > 0) {
      rules.push(
        "html:root::before {",
        '  content: "";',
        "  position: fixed;",
        "  inset: 0;",
        "  z-index: 2147483646;",
        "  pointer-events: none;",
        `  background: rgba(0, 0, 0, ${short(dim / 100)});`,
        "}",
      );
    }

    const warm = num(cfg.warm, 0);
    if (warm > 0) {
      rules.push(
        "html:root::after {",
        '  content: "";',
        "  position: fixed;",
        "  inset: 0;",
        "  z-index: 2147483646;",
        "  pointer-events: none;",
        "  mix-blend-mode: multiply;",
        `  background: rgba(255, 150, 50, ${short((warm / 100) * 0.35)});`,
        "}",
      );
    }

    return rules.join("\n");
  }

  /**
   * CSS final para un sitio. Vacío cuando el motor está apagado.
   */
  function buildCss(cfg, options) {
    const config = cfg && typeof cfg === "object" ? cfg : {};
    const opts = options && typeof options === "object" ? options : {};
    const engine = config.engine;
    if (engine !== "filtro" && engine !== "nativo") return "";

    const header = `/* Modo Oscuro: ${engine}${opts.host ? " en " + opts.host : ""} */`;
    const core = engine === "filtro" ? buildFilterCss(config) : buildNativeCss(config);
    const custom = typeof config.css === "string" ? config.css.trim() : "";
    return custom ? `${header}\n${core}\n\n/* CSS propio */\n${custom}\n` : `${header}\n${core}\n`;
  }

  /**
   * Tablas para el filtro de PDF. Aclara la tinta, tiñe la hoja con el fondo
   * del tema y conserva el gris exacto de los costados del visor.
   * La primera tabla corresponde a rojo, la segunda a verde y la tercera a azul.
   */
  function pdfTables(cfg, sideColor) {
    const hex = background(cfg).replace("#", "");
    const target = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const parsed = Number(sideColor);
    const keep = Number.isFinite(parsed) ? Math.max(0, Math.min(255, Math.round(parsed))) : 40;
    const band = 0;
    return target.map((tone) => {
      const values = [];
      for (let i = 0; i < 256; i += 1) {
        // La hoja blanca toma el fondo del tema y la tinta se aclara. El gris
        // exacto de los costados se conserva para no teñir el visor.
        const value =
          Math.abs(i - keep) <= band
            ? keep
            : 255 + ((tone - 255) * i) / 255;
        values.push(short(value / 255));
      }
      return values.join(" ");
    });
  }

  /**
   * Luminancia relativa (0 a 1) de un color rgb o rgba. Devuelve null si el
   * color es transparente o no se puede leer.
   */
  function luminance(color) {
    const match = /^rgba?\(([^)]+)\)$/i.exec(String(color || "").trim());
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some((value) => !Number.isFinite(value))) return null;
    const alpha = parts.length > 3 ? parts[3] : 1;
    if (alpha === 0) return null;
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return (
      0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
    );
  }

  return {
    MEDIA,
    buildCss,
    filterChain,
    exclusionList,
    luminance,
    NATIVE_BG,
    OLED_BG,
    THEME_BG,
    THEME_FILTER,
    invertedBg,
    pdfTables,
  };
});
