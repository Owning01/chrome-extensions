/* Click Extract - preferencias.
 * El bloqueador tiene su propia pagina de opciones (Adblock Extract). Aca viven las dos
 * preferencias del inspector: el lado en que se dibuja el panel y la memoria de
 * ocultaciones por sitio. Se guardan en storage.local bajo PREFS_KEY, que es la misma
 * clave que lee content.js.
 */
'use strict';

const PREFS_KEY = 'clickExtractorPrefs';
const PANEL_SIDES = ['right', 'left'];
const DEFAULT_SIDE = 'right';

const statusNode = document.querySelector('#status');
const radios = [...document.querySelectorAll('input[name="panel-side"]')];
const rememberBox = document.querySelector('#remember-hidden');

function setStatus(message, kind = '') {
  statusNode.textContent = message;
  statusNode.className = `status ${kind}`.trim();
}

function normalizeSide(value) {
  return PANEL_SIDES.includes(value) ? value : DEFAULT_SIDE;
}

function paint(side) {
  for (const radio of radios) radio.checked = radio.value === side;
}

async function readPrefs() {
  try {
    const stored = await chrome.storage.local.get([PREFS_KEY]);
    const prefs = stored?.[PREFS_KEY];
    paint(normalizeSide(typeof prefs === 'object' && prefs ? prefs.panelSide : null));
  } catch {
    setStatus('No se pudieron leer las preferencias guardadas.', 'error');
    paint(DEFAULT_SIDE);
  }
}

async function writeSide(side) {
  try {
    const stored = await chrome.storage.local.get([PREFS_KEY]);
    const previous = stored?.[PREFS_KEY];
    const prefs = typeof previous === 'object' && previous ? { ...previous } : {};
    prefs.panelSide = normalizeSide(side);
    await chrome.storage.local.set({ [PREFS_KEY]: prefs });
    setStatus('Guardado. El panel se mueve en la próxima inspección.');
  } catch (error) {
    setStatus(error?.message || 'No se pudo guardar la preferencia.', 'error');
  }
}

for (const radio of radios) {
  radio.addEventListener('change', () => {
    if (radio.checked) void writeSide(radio.value);
  });
}

async function readRemember() {
  try {
    const stored = await chrome.storage.local.get([PREFS_KEY]);
    const prefs = stored?.[PREFS_KEY];
    rememberBox.checked = typeof prefs === 'object' && prefs ? prefs.rememberHidden === true : false;
  } catch {
    rememberBox.checked = false;
  }
}

async function writeRemember(enabled) {
  try {
    const stored = await chrome.storage.local.get([PREFS_KEY]);
    const previous = stored?.[PREFS_KEY];
    const prefs = typeof previous === 'object' && previous ? { ...previous } : {};
    prefs.rememberHidden = enabled === true;
    await chrome.storage.local.set({ [PREFS_KEY]: prefs });
    setStatus(enabled
      ? 'Memoria activada. Lo que ocultes se recuerda por sitio.'
      : 'Memoria desactivada. No se guarda nada nuevo.');
  } catch (error) {
    setStatus(error?.message || 'No se pudo guardar la preferencia.', 'error');
  }
}

rememberBox.addEventListener('change', () => void writeRemember(rememberBox.checked));

void readPrefs();
void readRemember();
