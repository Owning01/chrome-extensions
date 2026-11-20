/**
 * Revisa que el manifest apunte a archivos que existen y que las páginas HTML
 * no referencien scripts o estilos rotos.
 *
 *   node scripts/check.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

function check(relative, context) {
  const full = join(ROOT, relative);
  if (!existsSync(full)) {
    problems.push(`falta ${relative}${context ? ` (${context})` : ""}`);
  }
  return relative;
}

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

if (manifest.manifest_version !== 3) problems.push("manifest_version tiene que ser 3");
if (!manifest.name) problems.push("falta el nombre");
if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version))) problems.push("versión inválida");

for (const [size, path] of Object.entries(manifest.icons || {})) {
  check(path, "icono");
  if (!Number(size)) problems.push(`tamaño de ícono inválido: ${size}`);
}
for (const [size, path] of Object.entries(manifest.action?.default_icon || {})) {
  check(path, "icono de acción");
  if (!Number(size)) problems.push(`tamaño de ícono de acción inválido: ${size}`);
}

check(manifest.background?.service_worker || "background.js", "service worker");
check(manifest.action?.default_popup, "popup");
check(manifest.options_ui?.page, "opciones");

for (const script of manifest.content_scripts || []) {
  for (const file of script.js || []) check(file, "content script");
  for (const file of script.css || []) check(file, "estilo de content script");
}

const background = readFileSync(
  join(ROOT, manifest.background?.service_worker || "background.js"),
  "utf8",
);
for (const match of background.matchAll(/importScripts\(([^)]+)\)/g)) {
  for (const raw of match[1].split(",")) {
    const file = raw.trim().replace(/^["']|["']$/g, "");
    if (file.endsWith(".js")) check(file, "importScripts");
  }
}

for (const page of [manifest.action?.default_popup, manifest.options_ui?.page]) {
  if (!page) continue;
  const html = readFileSync(join(ROOT, page), "utf8");
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const file = match[1];
    if (/^(https?:|data:|#|chrome-extension:)/.test(file)) continue;
    check(join(dirname(page), file), `referencia en ${page}`);
  }
}

for (const [name, command] of Object.entries(manifest.commands || {})) {
  if (!command.description) problems.push(`el comando ${name} no tiene descripción`);
  const key = command.suggested_key?.default;
  if (key && !/^[A-Za-z0-9+]+$/.test(key)) problems.push(`atajo inválido en ${name}: ${key}`);
}

if (problems.length) {
  for (const problem of problems) console.error(`✖ ${problem}`);
  process.exit(1);
}

console.log("✔ manifest y páginas están consistentes");
