const statusNode = document.querySelector('#status');
const adblockStateNode = document.querySelector('#adblock-state');
const adblockToggle = document.querySelector('#adblock-toggle');
const cosmeticToggle = document.querySelector('#cosmetic-toggle');
const adblockSiteButton = document.querySelector('#adblock-site');
const manageFiltersButton = document.querySelector('#manage-filters');
const adblockRulesNode = document.querySelector('#adblock-rules');
const adblockUpdateNode = document.querySelector('#adblock-update');

function setStatus(message, kind = '') {
  statusNode.textContent = message;
  statusNode.className = `status ${kind}`.trim();
}

async function sendToExtension(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || 'No se pudo completar la acción');
  return response;
}

function isWebUrl(url) {
  return /^https?:\/\//i.test(url || '');
}

async function webTab() {
  const queries = [
    { active: true, lastFocusedWindow: true },
    { active: true, currentWindow: true },
  ];
  for (const query of queries) {
    try {
      const tabs = await chrome.tabs.query(query);
      const tab = tabs.find((item) => isWebUrl(item.url));
      if (tab?.url) return tab;
    } catch {
      // La siguiente consulta usa un fallback más amplio.
    }
  }
  const tabs = await chrome.tabs.query({});
  const webTabs = tabs
    .filter((item) => isWebUrl(item.url))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return webTabs[0] || null;
}

async function sendAdblock(message) {
  const tab = await webTab();
  return sendToExtension({ ...message, url: tab?.url || '', tabId: tab?.id });
}

function formatUpdateDate(value) {
  if (!value) return 'Sin actualizar';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha desconocida';
  return new Intl.DateTimeFormat('es', { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

function applyAdblockState(state) {
  adblockToggle.checked = Boolean(state.enabled);
  cosmeticToggle.checked = Boolean(state.cosmetic);
  cosmeticToggle.disabled = !state.enabled;
  adblockStateNode.textContent = state.enabled ? (state.cosmetic ? 'Activo' : 'Solo red') : 'Pausado';
  adblockStateNode.classList.toggle('off', !state.enabled);
  adblockSiteButton.disabled = !state.domain;
  // El boton nombra el dominio: la accion siempre se resuelve contra una pestana
  // confirmada, pero si esa pestana no es la que el usuario tiene delante (pestana activa
  // en chrome://, por ejemplo) el texto tiene que decir a que sitio se aplica.
  adblockSiteButton.textContent = !state.domain
    ? 'Sitio no compatible'
    : state.siteAllowed
      // Con padre+hijo, reanudar quita la entrada exacta pero el padre sigue pausando:
      // sin decirlo, el boton parece no hacer nada.
      ? state.sitePausedBy && state.sitePausedBy !== state.domain
        ? `Reanudar ${state.domain} (pausado por ${state.sitePausedBy})`
        : `Reanudar en ${state.domain}`
      : `Pausar en ${state.domain}`;
  const networkCount = Number(state.rulesCount) || 0;
  const cosmeticCount = Number(state.cosmeticRuleCount) || 0;
  adblockRulesNode.textContent = `${networkCount} red · ${cosmeticCount} cosméticos`;
  adblockUpdateNode.textContent = state.updating
    ? 'Actualizando listas…'
    : `${Number(state.sourceCount) || 0} listas · ${formatUpdateDate(state.lastUpdate)}`;
}

async function refreshAdblock() {
  try {
    applyAdblockState(await sendAdblock({ type: 'ADBLOCK_GET_STATE' }));
  } catch (error) {
    setStatus(error.message || 'No se pudo leer el bloqueo', 'error');
  }
}

async function setAdblock(key, value) {
  try {
    applyAdblockState(await sendAdblock({ type: 'ADBLOCK_SET', key, value }));
    setStatus('Bloqueo actualizado', 'ok');
  } catch (error) {
    setStatus(error.message || 'No se pudo actualizar el bloqueo', 'error');
  }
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
adblockToggle.addEventListener('change', () => setAdblock('enabled', adblockToggle.checked));
cosmeticToggle.addEventListener('change', () => setAdblock('cosmetic', cosmeticToggle.checked));
adblockSiteButton.addEventListener('click', async () => {
  try {
    const state = await sendAdblock({ type: 'ADBLOCK_TOGGLE_SITE' });
    applyAdblockState(state);
    setStatus(
      state.siteAllowed
        ? 'Sitio pausado · recarga la página para aplicarlo en la red'
        : 'Sitio reanudado · recarga la página para aplicarlo en la red',
      'ok',
    );
  } catch (error) {
    setStatus(error.message || 'No se pudo actualizar el sitio', 'error');
  }
});

manageFiltersButton.addEventListener('click', async () => {
  // chrome.runtime.openOptionsPage() devuelve Promise desde Chrome 99 y el manifest exige
  // 120, asi que la forma con await es segura. Aun asi, si la API no estuviera (politica
  // del navegador, build recortado) un `await undefined` cerraria el popup sin abrir nada
  // y el usuario se quedaria sin explicacion. Por eso hay fallback explicito, y el popup
  // SOLO se cierra cuando la apertura se intento de verdad.
  try {
    const opened = typeof chrome.runtime.openOptionsPage === 'function'
      ? chrome.runtime.openOptionsPage()
      : chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
    await opened;
    window.close();
  } catch (error) {
    setStatus(error.message || 'No se pudo abrir la configuración', 'error');
  }
});

document.querySelector('#undo').addEventListener('click', async () => {
  try {
    await sendToExtension({ type: 'UNDO_HIDE' });
    window.close();
  } catch (error) {
    setStatus(error.message || 'No se pudo deshacer', 'error');
  }
});

setStatus('Listo para usar');
void refreshAdblock();
