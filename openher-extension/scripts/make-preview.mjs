/**
 * Genera `.preview.html`: el panel real con la API de la extensión simulada,
 * para revisarlo en el navegador (`npm run preview`).
 *   node scripts/make-preview.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const STUB = `<script>
// Stub SOLO para el preview: simula las APIs de la extensión.
const PNG = "${PNG}";
// Con estado, no con literales: un stub que siempre responde lo mismo miente
// sobre lo que hace el código real (ya me hizo creer que el interruptor de
// acceso no guardaba).
let globalAccess = true;
window.chrome = {
  runtime: {
    sendMessage: async (msg) => {
      if (msg.type === "preview" || msg.type === "page:pin") return { context: { title: "Servidor VPS — auth de la API", url: "https://ejemplo.com/docs/auth", selection: "x-client-transaction-id", tabId: 7 } };
      if (msg.type === "capture") return { imageDataUrl: PNG, captureError: null };
      if (msg.type === "page:status") return { ok: true, granted: globalAccess, globalAccess, title: "Ejemplo", url: "https://ejemplo.com" };
      if (msg.type === "agent:status") return { ok: true, running: false, browser: false };
      if (msg.type === "bridge:status") return { ok: true, connected: true, enabled: true, url: "ws://127.0.0.1:7332", lastError: "" };
      if (msg.type === "bridge:set") return { ok: true, connected: msg.payload?.enabled !== false, enabled: msg.payload?.enabled !== false, url: msg.payload?.url ?? "ws://127.0.0.1:7332" };
      if (msg.type === "access:set") { globalAccess = msg.payload?.enabled !== false; return { ok: true, globalAccess }; }
      if (msg.type === "page:apply" || msg.type === "page:action" || msg.type === "page:inspect") {
        return { ok: true, result: { applied: 1, log: ["ok"], canRevert: true, elements: [], text: "hola" } };
      }
      if (msg.type === "page:captions") {
        return { ok: true, result: { found: true, platform: "youtube", lang: "es", auto: false, tracks: [], text: "[00:01] hola", truncated: false, pageUrl: "https://ejemplo.com", pageTitle: "Ejemplo" } };
      }
      if (msg.type === "page:media") {
        return { ok: true, result: { mediaUrl: null, pageUrl: "https://ejemplo.com", pageTitle: "Ejemplo" } };
      }
      if (msg.type === "page:persist") return { ok: true, persisted: true, ops: 3 };
      return { ok: true };
    },
    onMessage: { addListener: () => {} },
    getManifest: () => ({ version: "2.0.0" }),
  },
  storage: {
    sync: { get: async () => ({}), set: async () => {} },
    local: { get: async (defaults) => ({ ...(defaults ?? {}), bridgeEnabled: true, bridgeUrl: "ws://127.0.0.1:7332" }), set: async () => {} },
  },
  tabs: { query: async () => [], update: async () => {} }, windows: { update: async () => {} },
  scripting: { executeScript: async () => [] }, sidePanel: {},
};
</script>`;

const html = await readFile(join(ROOT, 'panel.html'), 'utf8');
const out = html
  .replace('<script type="module" src="panel.js"></script>', `${STUB}\n<script type="module" src="/panel.js"></script>`)
  .replace('href="panel.css"', 'href="/panel.css"')
  .replaceAll('src="icons/', 'src="/icons/');
await writeFile(join(ROOT, '.preview.html'), out, 'utf8');
process.stdout.write('.preview.html generado\n');