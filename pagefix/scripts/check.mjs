/**
 * Revisa que el manifest apunte a archivos existentes y que el panel no tenga
 * referencias rotas.
 *
 *   node scripts/check.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

function check(relativePath, label) {
  const full = join(ROOT, relativePath);
  if (!existsSync(full)) {
    problems.push(`falta ${label || "el archivo"}: ${relativePath}`);
  }
}

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

if (manifest.manifest_version !== 3) problems.push("manifest_version tiene que ser 3");
if (!manifest.name) problems.push("falta name");
if (!manifest.version) problems.push("falta version");
if (!manifest.description) problems.push("falta description");

for (const [size, path] of Object.entries(manifest.icons || {})) {
  check(path, `el ícono ${size}`);
  if (!Number(size)) problems.push(`tamaño de ícono inválido: ${size}`);
}
for (const [size, path] of Object.entries(manifest.action?.default_icon || {})) {
  check(path, `el ícono de acción ${size}`);
  if (!Number(size)) problems.push(`tamaño de ícono de acción inválido: ${size}`);
}

check(manifest.background?.service_worker || "background.js", "el service worker");
check(manifest.side_panel?.default_path, "el panel lateral");

for (const script of manifest.content_scripts || []) {
  for (const file of script.js || []) check(file, "un content script");
  for (const file of script.css || []) check(file, "un CSS de content script");
}

const background = readFileSync(
  join(ROOT, manifest.background?.service_worker || "background.js"),
  "utf8",
);
for (const match of background.matchAll(/importScripts\(([^)]+)\)/g)) {
  for (const raw of match[1].split(",")) {
    const file = raw.trim().replace(/^["']|["']$/g, "");
    if (file.endsWith(".js") || file.endsWith(".css")) check(file, "un importScripts");
  }
}

const pages = [manifest.side_panel?.default_path].filter(Boolean);
for (const page of pages) {
  check(page, "una página");
  if (!existsSync(join(ROOT, page))) continue;
  const html = readFileSync(join(ROOT, page), "utf8");
  const pageDir = dirname(page);
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const file = match[1];
    if (/^(https?:|data:|#|chrome-extension:)/.test(file)) continue;
    const full = resolve(ROOT, pageDir, file);
    const rel = relative(ROOT, full);
    if (!existsSync(full)) problems.push(`referencia rota en ${page}: ${file}`);
    if (rel.startsWith("..")) problems.push(`referencia fuera de la extensión en ${page}: ${file}`);
  }
}

// plugins: el catálogo tiene que apuntar a archivos existentes y a un loader
// que corra en el host declarado.
check("plugins/registry.js", "el catálogo de plugins");
const registryFile = join(ROOT, "plugins", "registry.js");
if (existsSync(registryFile)) {
  const source = readFileSync(registryFile, "utf8");
  let registry = null;
  try {
    registry = new Function(
      "globalThis",
      "self",
      `${source}\n;return globalThis.PFPlugins;`,
    )({}, {});
  } catch (error) {
    problems.push(`el catálogo de plugins no se puede evaluar: ${error.message}`);
  }

  if (!registry) {
    problems.push("el catálogo de plugins no expone PFPlugins");
  } else {
    const ids = new Set();
    for (const plugin of registry.list()) {
      if (!plugin.id) problems.push("un plugin no tiene id");
      if (ids.has(plugin.id)) problems.push(`id de plugin repetido: ${plugin.id}`);
      ids.add(plugin.id);
      check(`plugins/${plugin.id}/${plugin.style}`, `el CSS del plugin ${plugin.id}`);
      check(`plugins/${plugin.id}/${plugin.script}`, `el JS del plugin ${plugin.id}`);
      const pattern = `https://www.${plugin.host}/*`;
      const covered = (manifest.content_scripts || []).some(
        (entry) =>
          (entry.js || []).includes("content/plugins.js") &&
          (entry.matches || []).includes(pattern),
      );
      if (!covered) {
        problems.push(`ningún content script corre el loader de plugins en ${pattern}`);
      }
    }
  }
}

// Los scripts del panel tienen que referenciar ids que existan en panel.html.
const panelHtmlPath = join(ROOT, "panel", "panel.html");
if (existsSync(panelHtmlPath)) {
  const panelHtml = readFileSync(panelHtmlPath, "utf8");
  for (const file of ["panel.js", "opencode-panel.js"]) {
    const full = join(ROOT, "panel", file);
    if (!existsSync(full)) continue;
    const source = readFileSync(full, "utf8");
    const ids = new Set();
    for (const match of source.matchAll(/(?<!\$)\$\("#?([a-zA-Z][a-zA-Z0-9_-]*)"\)/g)) {
      ids.add(match[1]);
    }
    for (const match of source.matchAll(/getElementById\("([a-zA-Z][a-zA-Z0-9_-]*)"\)/g)) {
      ids.add(match[1]);
    }
    for (const id of ids) {
      if (!new RegExp(`id="${id}"`).test(panelHtml)) {
        problems.push(`panel/${file} usa #${id}, que no existe en panel.html`);
      }
    }
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`✖ ${problem}`);
  process.exit(1);
}

console.log("✔ manifest y archivos consistentes");
