/* Click Extract - popup (solo el inspector).
 * El bloqueador paso a su propia extension (Adblock Extract) con su propio popup. Aca quedan
 * las tres acciones del inspector y el acceso a las preferencias.
 */
const statusNode = document.querySelector('#status');

function setStatus(message, kind = '') {
  statusNode.textContent = message;
  statusNode.className = `status ${kind}`.trim();
}

async function sendToExtension(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || 'No se pudo completar la acción');
  return response;
}

async function start(mode) {
  try {
    await sendToExtension({ type: 'START_SELECTION', mode });
    window.close();
  } catch (error) {
    setStatus(error.message || 'No se pudo activar el modo', 'error');
  }
}

document.querySelector('#inspect').addEventListener('click', () => start('inspect'));
document.querySelector('#hide').addEventListener('click', () => start('hide'));
document.querySelector('#undo').addEventListener('click', async () => {
  try {
    await sendToExtension({ type: 'UNDO_HIDE' });
    window.close();
  } catch (error) {
    setStatus(error.message || 'No se pudo deshacer', 'error');
  }
});
document.querySelector('#options').addEventListener('click', async () => {
  // openOptionsPage() devuelve Promise desde Chrome 99 y el manifest exige 120, pero se pide el
  // fallback explicito: sin el, un `await undefined` cerraria el popup sin abrir nada.
  try {
    const opened = typeof chrome.runtime.openOptionsPage === 'function'
      ? await chrome.runtime.openOptionsPage()
      : null;
    if (opened !== undefined) { window.close(); return; }
  } catch {
    // Se cae al tabs.create de abajo.
  }
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
  window.close();
});

setStatus('Listo para usar');
