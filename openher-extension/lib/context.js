/**
 * Utilidades compartidas entre el panel lateral y el service worker.
 * Todo local: no hay telemetría ni requests a terceros.
 *
 * Acá vivía la configuración de la app web de OpenHer Chat (`DEFAULT_APP_URL`,
 * `getSettings`, `saveSettings`) y el armado del mensaje que se le mandaba. Se
 * fue con el iframe: la extensión ya no habla con ninguna web.
 */

export const MAX_SELECTION_CHARS = 4000;

/** Recorta texto con elipsis y marca el corte. */
export function truncate(text, max) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Arma el texto que se copia al portapapeles para pegarlo en OpenCode.
 *
 * Lo seleccionado primero (es lo que le importa al usuario) y al final la
 * referencia de dónde salió, que es lo que el agente necesita para saber sobre
 * qué página está trabajando. Cuando hay captura se lo dice explícitamente.
 */
export function composeClipboard({ selection, title, url, attached }) {
  const parts = [];
  const picked = (selection ?? '').trim();
  parts.push(picked === '' ? '(sin selección)' : picked.slice(0, MAX_SELECTION_CHARS));
  parts.push('', `Fuente: ${title ?? ''}`.trimEnd(), `${url ?? ''}`.trim());
  if (attached === true) parts.push('(captura de pantalla adjunta)');
  return parts.join('\n');
}

/** Extrae el texto seleccionado de la pestaña (mundo aislado: devuelve string). */
export async function readSelection(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const selection = window.getSelection();
        return selection === null ? '' : selection.toString();
      },
    });
    return typeof result?.result === 'string' ? result.result : '';
  } catch {
    return '';
  }
}
