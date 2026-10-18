const pageStatus = document.querySelector('#page-status');
const sourceList = document.querySelector('#source-list');
const allowlistList = document.querySelector('#allowlist-list');
const sourceForm = document.querySelector('#custom-source-form');
const sourceFormStatus = document.querySelector('#source-form-status');
const updateButton = document.querySelector('#update-filters');
const resetButton = document.querySelector('#reset-filters');
const masterToggle = document.querySelector('#master-toggle');
const cosmeticToggle = document.querySelector('#cosmetic-toggle');
const autoUpdateToggle = document.querySelector('#auto-update-toggle');
const categoryToggles = [...document.querySelectorAll('[data-category]')];
const sourceTitleInput = document.querySelector('#source-title');
const sourceUrlInput = document.querySelector('#source-url');
const sourceCategoryInput = document.querySelector('#source-category');
const diagnosticsDetail = document.querySelector('#diagnostics-detail');

const CATEGORY_LABELS = {
  ads: 'Anuncios',
  privacy: 'Privacidad',
  annoyances: 'Molestias',
};

let currentState = null;
let controlsBusy = false;

function setPageStatus(message, kind = '') {
  pageStatus.textContent = message;
  pageStatus.className = `page-status ${kind}`.trim();
}

function setSourceFormStatus(message, kind = '') {
  sourceFormStatus.textContent = message;
  sourceFormStatus.className = `form-status ${kind}`.trim();
}

async function send(message) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('La extensión tardó demasiado en responder')), 90_000);
  });
  try {
    const response = await Promise.race([chrome.runtime.sendMessage(message), timeout]);
    if (!response?.ok) throw new Error(response?.error || 'La extensión no respondió');
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

function formatNumber(value) {
  return new Intl.NumberFormat('es').format(Number(value) || 0);
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value) {
  if (!value) return 'Nunca';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha desconocida';
  return new Intl.DateTimeFormat('es', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date);
}

function renderDiagnostics(state) {
  if (!state?.diagnostics) {
    diagnosticsDetail.textContent = 'El detalle todavía no está disponible.';
    return;
  }
  const detail = {
    updateStatus: state.updateStatus,
    rulesCount: state.rulesCount,
    cosmeticRuleCount: state.cosmeticRuleCount,
    storageBytes: state.storageBytes,
    diagnostics: state.diagnostics,
  };
  diagnosticsDetail.textContent = JSON.stringify(detail, null, 2).slice(0, 12_000);
}

function sourceArray(state) {
  const sources = Array.isArray(state?.sources)
    ? state.sources.map((source) => ({ ...source, id: source?.id }))
    : Object.entries(state?.sources || {}).map(([id, source]) => ({ ...source, id: source?.id || id }));
  const unique = new Map();
  for (const source of [...sources, ...(Array.isArray(state?.customSources) ? state.customSources : [])]) {
    if (source?.id) unique.set(source.id, source);
  }
  return [...unique.values()];
}

// Una lista recortada por cuota no es un fallo de descarga, pero la cobertura es menor que
// la publicada. Se anexa a TODAS las ramas: si solo se dijera en la feliz, el aviso
// desapareceria justo cuando hay otro problema en pantalla.
function withCoverageWarning(presentation, state) {
  const trimmed = state?.coverageStatus === 'trimmed' ? Number(state?.trimmedSources) || 1 : 0;
  const stale = Number(state?.staleSources) || 0;
  let summary = presentation.summary;
  if (trimmed > 0) {
    summary += ` ${trimmed === 1 ? 'Una lista quedó' : `${trimmed} listas quedaron`} recortada${trimmed === 1 ? '' : 's'} por los límites de cuota.`;
  }
  if (stale > 0) {
    const days = Number(state?.staleAfterDays) || 7;
    summary += ` ${stale === 1 ? 'Una lista está' : `${stale} listas están`} sin actualizarse hace más de ${days} días.`;
  }
  if (summary === presentation.summary) return presentation;
  return { ...presentation, summary };
}

function statusPresentation(state) {
  const presentation = rawStatusPresentation(state);
  return withCoverageWarning(presentation, state);
}

function rawStatusPresentation(state) {
  if (state?.updateStatus === 'updating' || (state?.updating && state?.updateStatus !== 'success')) {
    return { label: 'Actualizando', key: 'updating', summary: 'Descargando y compilando listas sin reemplazar la última versión válida.' };
  }
  if (!state?.enabled) {
    return { label: 'Pausado', key: 'paused', summary: 'La red y los filtros cosméticos están detenidos.' };
  }
  if (state?.updateStatus === 'error' || state?.updateStatus === 'degraded') {
    return { label: 'Modo seguro', key: 'error', summary: 'La última actualización falló. Se conserva la cobertura local disponible.' };
  }
  if (state?.updateStatus === 'partial') {
    return { label: 'Parcial', key: 'updating', summary: 'Algunas listas se actualizaron y otras conservan su última versión válida.' };
  }
  return {
    label: state?.siteAllowed ? 'Pausado aquí' : 'Activo',
    key: state?.siteAllowed ? 'paused' : 'ready',
    summary: `La cobertura combina ${formatNumber(state?.sourceCount)} listas activas con reglas locales de respaldo.`,
  };
}

function setControlsDisabled(disabled) {
  masterToggle.disabled = disabled;
  cosmeticToggle.disabled = disabled || !currentState?.enabled;
  updateButton.disabled = disabled || currentState?.updateStatus === 'updating' || (currentState?.updating && currentState?.updateStatus !== 'success');
  resetButton.disabled = disabled;
  for (const input of categoryToggles) input.disabled = disabled || !currentState?.enabled;
  for (const control of document.querySelectorAll('.source-row input, .remove-source, #custom-source-form button')) {
    control.disabled = disabled;
  }
}

function renderSources(state) {
  sourceList.replaceChildren();
  sourceList.setAttribute('aria-busy', 'false');
  const sources = sourceArray(state);
  if (!sources.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No hay listas configuradas.';
    sourceList.append(empty);
    return;
  }

  for (const source of sources) {
    const row = document.createElement('div');
    row.className = 'source-row';

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = source.enabled !== false;
    toggle.disabled = controlsBusy;
    toggle.setAttribute('aria-label', `Activar ${source.title || 'lista'}`);
    toggle.addEventListener('change', () => runSourceToggle(source, toggle.checked));

    const main = document.createElement('div');
    main.className = 'source-main';
    const titleLine = document.createElement('div');
    titleLine.className = 'source-title-line';
    const title = document.createElement('strong');
    title.textContent = source.title || source.id;
    const category = document.createElement('span');
    category.className = 'category-tag';
    category.textContent = CATEGORY_LABELS[source.category] || source.category;
    titleLine.append(title, category);

    const meta = document.createElement('span');
    meta.className = 'source-meta';
    const networkCount = source.networkRuleCount ?? source.ruleCounts?.network ?? source.networkRules?.length ?? 0;
    const cosmeticCount = source.cosmeticRuleCount ?? source.ruleCounts?.cosmetic ?? source.cosmeticRules?.length ?? 0;
    const counts = `${formatNumber(networkCount)} red · ${formatNumber(cosmeticCount)} cosméticos`;
    const lastSuccess = source.lastSuccess ?? source.lastUpdated ?? source.updatedAt;
    const freshness = lastSuccess ? `actualizada ${formatDate(lastSuccess)}` : 'sin datos descargados';
    meta.textContent = `${source.url} · ${counts} · ${freshness}`;
    if (source.partial) {
      // No es un fallo de descarga: la lista se instalo recortada por los limites.
      meta.textContent += ' · recortada por límites';
    }
    if (source.stale && source.hasCache) {
      // Sirve igual, pero la antiguedad se declara: una cache de meses no es "actualizada".
      const days = source.ageMs === null ? null : Math.round(source.ageMs / 86_400_000);
      meta.textContent += days === null
        ? ' · antigüedad desconocida'
        : ` · sin actualizar hace ${Math.max(1, days)} días`;
    }
    if (source.error) {
      meta.classList.add('source-error');
      meta.textContent += ` · ${source.error}`;
    }
    main.append(titleLine, meta);

    const actions = document.createElement('div');
    actions.className = 'source-actions';
    const count = document.createElement('span');
    count.className = 'source-count';
    count.textContent = source.builtin ? 'Incluida' : 'Personalizada';
    actions.append(count);

    if (!source.builtin) {
      const remove = document.createElement('button');
      remove.className = 'remove-source';
      remove.type = 'button';
      remove.textContent = 'Quitar';
      remove.disabled = controlsBusy;
      remove.addEventListener('click', () => runRemoveSource(source));
      actions.append(remove);
    }

    row.append(toggle, main, actions);
    sourceList.append(row);
  }
}

function renderAllowlist(state) {
  allowlistList.replaceChildren();
  const allowlist = Array.isArray(state?.allowlist) ? state.allowlist : [];
  if (!allowlist.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No hay sitios permitidos.';
    allowlistList.append(empty);
    return;
  }

  for (const domain of allowlist) {
    const row = document.createElement('div');
    row.className = 'allowlist-row';
    const name = document.createElement('span');
    name.className = 'allowlist-domain';
    name.textContent = domain;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Quitar';
    remove.disabled = controlsBusy;
    remove.addEventListener('click', () => runAllowlistRemove(domain));
    row.append(name, remove);
    allowlistList.append(row);
  }
}

function applyState(state) {
  currentState = state;
  masterToggle.checked = Boolean(state.enabled);
  cosmeticToggle.checked = Boolean(state.cosmetic);
  autoUpdateToggle.checked = Boolean(state.autoUpdate);
  for (const input of categoryToggles) {
    input.checked = Boolean(state.categories?.[input.dataset.category]);
  }

  document.querySelector('#network-count').textContent = formatNumber(state.rulesCount);
  document.querySelector('#cosmetic-count').textContent = formatNumber(state.cosmeticRuleCount);
  document.querySelector('#source-count').textContent = formatNumber(state.sourceCount);
  document.querySelector('#storage-bytes').textContent = formatBytes(state.storageBytes);
  document.querySelector('#last-attempt').textContent = formatDate(state.lastUpdateAttempt);
  document.querySelector('#last-update').textContent = state.lastUpdate ? `Última actualización: ${formatDate(state.lastUpdate)}` : 'Todavía no se actualizaron listas.';
  document.querySelector('#update-result').textContent = state.updateStatus || 'idle';
  document.querySelector('#filter-version').textContent = formatNumber(state.filterVersion);

  const presentation = statusPresentation(state);
  const stateLabel = document.querySelector('#overall-state');
  const statusTitle = document.querySelector('#status-title');
  stateLabel.textContent = presentation.label;
  stateLabel.dataset.state = presentation.key;
  statusTitle.textContent = state.updateStatus === 'updating'
    ? 'Actualizando cobertura'
    : !state.enabled
      ? 'Bloqueador pausado'
      : state.updateStatus === 'error' || state.updateStatus === 'degraded'
        ? 'Modo seguro activo'
        : state.updateStatus === 'partial'
          ? 'Actualización parcial'
          : state.siteAllowed
            ? state.sitePausedBy && state.sitePausedBy !== state.domain
              ? `En pausa por ${state.sitePausedBy}`
              : 'Sitio en pausa'
            : 'Cobertura activa';
  document.querySelector('#update-summary').textContent = presentation.summary;
  const updating = state.updateStatus === 'updating' || (state.updating && state.updateStatus !== 'success');
  updateButton.textContent = updating ? 'Actualizando…' : 'Actualizar listas';

  setControlsDisabled(controlsBusy);
  renderSources(state);
  renderAllowlist(state);
}

async function refreshDiagnostics() {
  try {
    const diagnosticState = await send({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
    renderDiagnostics(diagnosticState);
    return diagnosticState;
  } catch (error) {
    diagnosticsDetail.textContent = error.message || 'No se pudo leer el diagnóstico.';
  }
}

async function refreshState() {
  try {
    const state = await send({ type: 'ADBLOCK_GET_STATE' });
    applyState(state);
    void refreshDiagnostics();
    return state;
  } catch (error) {
    sourceList.setAttribute('aria-busy', 'false');
    sourceList.replaceChildren();
    const failure = document.createElement('p');
    failure.className = 'empty-state source-error';
    failure.textContent = error.message || 'No se pudo leer la configuración.';
    sourceList.append(failure);
    setPageStatus('La configuración no se pudo cargar.', 'error');
    throw error;
  }
}

async function withBusy(action, successMessage) {
  if (controlsBusy) return;
  controlsBusy = true;
  setControlsDisabled(true);
  setPageStatus('Aplicando cambios…');
  try {
    const response = await action();
    if (response) applyState(response);
    else await refreshState();
    void refreshDiagnostics();
    setPageStatus(successMessage, 'ok');
  } catch (error) {
    setPageStatus(error.message || 'No se pudo aplicar el cambio.', 'error');
    await refreshState().catch(() => {});
  } finally {
    controlsBusy = false;
    setControlsDisabled(false);
  }
}

function runSourceToggle(source, enabled) {
  return withBusy(
    () => send({ type: 'ADBLOCK_TOGGLE_SOURCE', sourceId: source.id, enabled }),
    enabled ? 'Lista activada.' : 'Lista pausada.',
  );
}

function runRemoveSource(source) {
  if (!window.confirm(`Quitar ${source.title || 'esta lista'}?`)) return;
  return withBusy(async () => {
    const state = await send({ type: 'ADBLOCK_REMOVE_SOURCE', sourceId: source.id });
    // Sin revocar, el permiso de host queda en el perfil para siempre: cada origen
    // agregado acumulaba acceso que sobrevive a la lista que lo pidió.
    const pattern = sourcePermissionPattern(source.url || '');
    if (pattern && chrome.permissions?.remove) {
      await chrome.permissions.remove({ origins: [pattern] }).catch(() => {});
    }
    return state;
  }, 'Lista quitada.');
}

function runAllowlistRemove(domain) {
  return withBusy(
    () => send({ type: 'ADBLOCK_REMOVE_ALLOWLIST', domain }),
    'Sitio permitido quitado.',
  );
}

masterToggle.addEventListener('change', () => withBusy(
  () => send({ type: 'ADBLOCK_SET', key: 'enabled', value: masterToggle.checked }),
  'Bloqueador principal actualizado.',
));

cosmeticToggle.addEventListener('change', () => withBusy(
  () => send({ type: 'ADBLOCK_SET', key: 'cosmetic', value: cosmeticToggle.checked }),
  'Filtros cosméticos actualizados.',
));

autoUpdateToggle.addEventListener('change', () => withBusy(
  () => send({ type: 'ADBLOCK_SET', key: 'autoUpdate', value: autoUpdateToggle.checked }),
  'Actualización automática actualizada.',
));

for (const input of categoryToggles) {
  input.addEventListener('change', () => withBusy(
    () => send({ type: 'ADBLOCK_SET_CATEGORY', category: input.dataset.category, value: input.checked }),
    'Categoría actualizada.',
  ));
}

function sourcePermissionPattern(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? `${parsed.origin}/*` : '';
  } catch {
    return '';
  }
}

sourceForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setSourceFormStatus('');
  const title = sourceTitleInput.value.trim();
  const url = sourceUrlInput.value.trim();
  const category = sourceCategoryInput.value;
  if (!url) {
    setSourceFormStatus('Ingresá una URL HTTPS.', 'error');
    sourceUrlInput.focus();
    return;
  }
  if ((currentState?.customSources?.length || 0) >= 8) {
    setSourceFormStatus('Se permiten hasta 8 listas personalizadas.', 'error');
    return;
  }
  // HTTPS sin puerto alternativo: validarlo acá evita pedir un permiso para una URL que el
  // worker va a rechazar después (y el error tardío, confuso, "Falta permiso de acceso").
  if (!sourcePermissionPattern(url)) {
    setSourceFormStatus('Solo se admiten URLs HTTPS en el puerto estándar.', 'error');
    sourceUrlInput.focus();
    return;
  }
  controlsBusy = true;
  setControlsDisabled(true);
  sourceForm.querySelector('button').disabled = true;
  try {
    // El service worker solo puede descargar de hosts con permiso: las listas
    // personalizadas lo piden por origen, en este gesto del usuario.
    const pattern = sourcePermissionPattern(url);
    if (pattern && chrome.permissions?.request) {
      const granted = await chrome.permissions.request({ origins: [pattern] });
      if (!granted) {
        setSourceFormStatus(`Otorgá acceso a ${new URL(pattern).host} para descargar esa lista.`, 'error');
        return;
      }
    }
    const state = await send({ type: 'ADBLOCK_ADD_SOURCE', source: { title, url, category } });
    applyState(state);
    void refreshDiagnostics();
    sourceForm.reset();
    setSourceFormStatus('Lista agregada y descargada.', 'ok');
  } catch (error) {
    setSourceFormStatus(error.message || 'No se pudo agregar la lista.', 'error');
  } finally {
    controlsBusy = false;
    setControlsDisabled(false);
  }
});

updateButton.addEventListener('click', () => withBusy(
  () => send({ type: 'ADBLOCK_UPDATE_FILTERS', manual: true }),
  'Listas actualizadas.',
));

resetButton.addEventListener('click', () => {
  if (!window.confirm('Restablecer el bloqueador y volver a descargar las listas incluidas?')) return;
  return withBusy(
    () => send({ type: 'ADBLOCK_RESET_FILTERS' }),
    'Bloqueador restablecido.',
  );
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.adblockExtract || changes.adblockExtractFilters) {
    refreshState().catch(() => {});
  }
});

// Recuperacion de UI: si el worker muere a mitad de una actualizacion, queda con
// status 'updating' persistido y sin escribir nada mas, asi que no hay onChanged que
// despierte esta pagina: el boton se queda en "Actualizando..." hasta la proxima
// accion. Al volver a la pestana se reconsulta, y esa consulta es la que dispara
// initialize() en el worker y deja que recoverInterruptedUpdate() resuelva.
function refreshWhenVisible() {
  if (document.visibilityState === 'hidden') return;
  refreshState().catch(() => {});
}
window.addEventListener('focus', refreshWhenVisible);
document.addEventListener('visibilitychange', refreshWhenVisible);

sourceList.setAttribute('aria-busy', 'true');
refreshState().catch(() => {});
