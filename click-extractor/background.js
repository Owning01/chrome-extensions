/* Click Extract - service worker (solo el inspector).
 * El bloqueador se separo a su propia extension (Adblock Extract). Aca quedan: el atajo
 * Alt+Shift+E, la activacion del modo seleccion, la captura de pestana y el despacho de
 * mensajes. El codigo es el del background.js original sin la mitad del bloqueador.
 */
'use strict';

function captureVisibleTab(windowId, attempt = 0) {
  return new Promise((resolve, reject) => {
    chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
      const error = chrome.runtime.lastError;
      if (error) {
        if (attempt < 1) {
          setTimeout(() => {
            captureVisibleTab(windowId, attempt + 1).then(resolve, reject);
          }, 90);
          return;
        }
        reject(new Error(error.message || 'No se pudo capturar la pestaña'));
        return;
      }
      if (!dataUrl) {
        reject(new Error('Chrome devolvió una captura vacía'));
        return;
      }
      resolve(dataUrl);
    });
  });
}

function isWebTab(tab) {
  return /^https?:\/\//i.test(tab?.url || '');
}

async function activeTab() {
  const current = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentPage = current.find(isWebTab);
  if (currentPage) return currentPage;

  // El popup puede aparecer como target activo en algunos perfiles de
  // depuración. Buscamos la página web más reciente de la misma ventana.
  const allTabs = await chrome.tabs.query({});
  const webTabs = allTabs.filter(isWebTab);
  const windowId = current[0]?.windowId;
  const sameWindow = webTabs
    .filter((tab) => tab.windowId === windowId)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return sameWindow[0] || webTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
}

async function startSelection(tabId, mode = 'inspect') {
  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      type: 'START_SELECTION',
      mode,
    });
    if (response?.ok) return response;
  } catch {
    // La página se abrió antes de instalar la extensión o aún no inyectó el script.
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js'],
  });
  const response = await chrome.tabs.sendMessage(tabId, {
    type: 'START_SELECTION',
    mode,
  });
  if (!response?.ok) throw new Error('No se pudo activar el modo de selección');
  return response;
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'select-element') return;
  try {
    const tab = await activeTab();
    if (!tab?.id) return;
    await startSelection(tab.id, 'inspect');
  } catch {
    // Las páginas internas de Chrome no admiten extensiones de contenido.
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'START_SELECTION' && message?.type !== 'UNDO_HIDE') return false;

  (async () => {
    try {
      const tab = sender.tab || await activeTab();
      if (!tab?.id) throw new Error('No se encontró una pestaña activa');
      if (message.type === 'START_SELECTION') {
        const response = await startSelection(tab.id, message.mode || 'inspect');
        sendResponse(response);
      } else {
        let response;
        try {
          response = await chrome.tabs.sendMessage(tab.id, { type: 'UNDO_HIDE' });
        } catch {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
          response = await chrome.tabs.sendMessage(tab.id, { type: 'UNDO_HIDE' });
        }
        sendResponse(response?.ok ? response : { ok: false, error: 'No se pudo deshacer' });
      }
    } catch (error) {
      sendResponse({ ok: false, error: error.message || 'No se pudo activar la extensión' });
    }
  })();
  return true;
});
