/**
 * Revisa que el manifest apunte a archivos que existen y que el popup no
 * referencie scripts rotos.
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
    problems.push("falta " + relative + (context ? " (" + context + ")" : ""));
  }
  return relative;
}

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

if (manifest.manifest_version !== 3) problems.push("manifest_version tiene que ser 3");
if (!manifest.name) problems.push("falta el nombre");
if (!manifest.description) problems.push("falta la descripción");
if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version))) problems.push("versión inválida");
if (!manifest.minimum_chrome_version) problems.push("falta minimum_chrome_version");

for (const [size, path] of Object.entries(manifest.icons || {})) {
  check(path, "icono");
  if (!Number(size)) problems.push("tamaño de ícono inválido: " + size);
}
for (const [size, path] of Object.entries(manifest.action?.default_icon || {})) {
  check(path, "icono de acción");
  if (!Number(size)) problems.push("tamaño de ícono de acción inválido: " + size);
}

const allowed = new Set(["storage"]);
for (const permission of manifest.permissions || []) {
  if (!allowed.has(permission)) problems.push("permiso inesperado: " + permission);
}
if (manifest.host_permissions) {
  problems.push("no hacen falta host_permissions: alcanza con matches");
}

check(manifest.action?.default_popup, "popup");
if (manifest.background?.service_worker) {
  check(manifest.background.service_worker, "service worker");
}

for (const script of manifest.content_scripts || []) {
  for (const file of script.js || []) check(file, "content script");
  for (const file of script.css || []) check(file, "estilo de content script");
  for (const pattern of script.matches || []) {
    if (!/^https:\/\/(www\.)?instagram\.com\/\*$/.test(pattern)) {
      problems.push("match fuera de Instagram: " + pattern);
    }
  }
}

for (const page of [manifest.action?.default_popup, manifest.options_ui?.page]) {
  if (!page) continue;
  const html = readFileSync(join(ROOT, page), "utf8");
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const file = match[1];
    if (/^(https?:|data:|#|chrome-extension:)/.test(file)) continue;
    check(join(dirname(page), file), "referencia en " + page);
  }
}

if (problems.length) {
  for (const problem of problems) console.error("✖ " + problem);
  process.exit(1);
}

console.log("✔ manifest y páginas están consistentes");
