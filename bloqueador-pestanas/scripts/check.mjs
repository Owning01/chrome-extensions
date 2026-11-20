/**
 * Revisa que el manifest apunte a archivos que existen y que las páginas-HTML no
 * referencien scripts o estilos rotos.
 *
 *   node scripts/check.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

const check = (relative) => {
  const full = join(ROOT, relative);
  if (!existsSync(full)) problems.push(`falta el archivo: ${relative}`);
  return relative;
};

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

if (manifest.manifest_version !== 3) problems.push("manifest_version tiene que ser 3");

for (const [size, path] of Object.entries(manifest.icons || {})) {
  check(path);
  if (!Number(size)) problems.push(`tamaño de ícono inválido: ${size}`);
}
for (const [size, path] of Object.entries(manifest.action?.default_icon || {})) {
  check(path);
  if (!Number(size)) problems.push(`tamaño de ícono inválido: ${size}`);
}
check(manifest.background?.service_worker || "background.js");
check(manifest.action?.default_popup || "popup.html");
check(manifest.options_ui?.page || "options.html");

for (const script of manifest.content_scripts || []) {
  for (const file of script.js || []) check(file);
  for (const file of script.css || []) check(file);
}

// Archivos que el service worker registra de forma dinámica.
const background = readFileSync(join(ROOT, manifest.background?.service_worker || "background.js"), "utf8");
for (const match of background.matchAll(/js:\s*\[([^\]]+)\]/g)) {
  for (const raw of match[1].split(",")) {
    const file = raw.trim().replace(/^["']|["']$/g, "");
    if (file.endsWith(".js")) check(file);
  }
}

// Páginas HTML: scripts y estilos referenciados.
for (const page of [manifest.action?.default_popup, manifest.options_ui?.page]) {
  if (!page) continue;
  check(page);
  const html = readFileSync(join(ROOT, page), "utf8");
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const file = match[1];
    if (/^(https?:|data:|#)/.test(file)) continue;
    check(file);
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`✖ ${problem}`);
  process.exit(1);
}

console.log("✔ manifest y páginas están consistentes");
