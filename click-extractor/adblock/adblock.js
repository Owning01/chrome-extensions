(() => {
  'use strict';

  const SETTINGS_KEY = 'adblockExtract';
  const CACHE_KEY = 'adblockExtractFilters';
  const COSMETIC_CACHE_KEY = 'adblockExtractCosmetics';
  const PREVIOUS_CACHE_KEY = 'adblockExtractFiltersPrevious';
  // Resultado de la sonda excludedTopDomains: no es settings/cache, así que su escritura
  // no dispara el listener de sincronización (evita churn en cada lectura de estado).
  const DNR_PROBE_KEY = 'adblockExtractDnr';
  // Intención de commit DNR: si el worker muere entre staging y swap, el siguiente worker
  // la lee al arrancar y deshace la generación parcial antes de recompilar.
  const DNR_JOURNAL_KEY = 'adblockExtractDnrTxn';
  // Hosts permitidos para las listas integradas. El auto-update NUNCA sale de este
  // conjunto; las fuentes personalizadas solo se descargan con acción explícita del usuario.
  const PINNED_UPDATE_HOSTS = Object.freeze({
    easylist: 'easylist.to',
    easyprivacy: 'easylist.to',
    'fanboy-annoyance': 'secure.fanboy.co.nz',
  });
  const STARTUP_RETRY_MINUTES = 1;
  const MAX_STARTUP_RETRIES = 5;
  const SCHEMA_VERSION = 2;
  const CACHE_SCHEMA_VERSION = 1;
  const ALARM_NAME = 'adblockExtractUpdate';
  const ALARM_PERIOD_MINUTES = 12 * 60;
  // Ventana en la que una descarga ya cuenta como reciente. La primera alarma dispara a
  // los 1-12 min de instalar, y el seed de initialize() ya descargó en ese momento: sin
  // esta ventana, cada instalación hacía un request de más a los pocos minutos. Es más
  // corta que el delay máximo inicial, así que un seed fallido igual se reintenta, y
  // muchísimo más corta que las 12 h, así que la cadencia normal no se pierde.
  const STARTUP_RETRY_WINDOW_MS = 20 * 60 * 1000;
  const FALLBACK_FETCH_TIMEOUT_MS = 30_000;
  const FALLBACK_MAX_FETCH_BYTES = 8 * 1024 * 1024;
// Presupuesto TOTAL de una pasada de actualizacion. Es lo que garantiza que el service
// worker no se pase de su ventana: el peor caso deja de ser emergente y pasa a ser este
// numero, exista la cantidad de fuentes que exista.
const UPDATE_BUDGET_MS = 90_000;
// Politica de antiguedad explicita: una lista cacheada hace mas de esto se declara
// vencida. Con la alarma de 12 h, 7 dias son 14 ciclos perdidos: no es ruido, es senal.
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
// Tolerancia de desvio de reloj. Si el timestamp guardado esta MAS adelante que ahora,
// el reloj retrocedio (o el dato esta manipulado): la edad es desconocida y la cache se
// trata como vencida, nunca como fresca. Sin esto, un rollback del reloj volveria
// "fresca" una cache de meses.
const CLOCK_SKEW_TOLERANCE_MS = 6 * 60 * 60 * 1000;
  const FALLBACK_MAX_NETWORK_RULES = 15_000;
  const FALLBACK_MAX_COSMETIC_RULES = 8_000;
  const FALLBACK_MAX_SAFE_RULES = 30_000;
  const FALLBACK_MAX_UNSAFE_RULES = 5_000;
  const FALLBACK_MAX_REGEX_RULES = 1_000;
  const RESERVED_RULE_HEADROOM = 1_000;
  const MAX_GENERATION_RULES = Math.floor((FALLBACK_MAX_SAFE_RULES - RESERVED_RULE_HEADROOM) / 2);
  // Presupuesto de la cache de red. La cuota de storage.local sin `unlimitedStorage` es de
  // 10 MB y la escritura pendiente guarda cache + espejo cosmetico + copia LKG completa:
  // con 8 MB de cache el triple no entra y la actualizacion muere por cuota para siempre.
  // 4 MB deja margen para las tres copias.
  // Techo de la cache serializada. Es un FALLBACK: el presupuesto real se deriva de
  // storage.local.QUOTA_BYTES (ver cacheBudgetBytes), asi que este numero solo aplica si
  // la API no expone la cuota. writeCachePair escribe hasta TRES copias juntas (cache,
  // cosmetica y la anterior de respaldo), y por eso el presupuesto real se deriva con un
  // divisor de 3: 3 x presupuesto <= cuota, con lo que el primer intento entra siempre.
  const CACHE_MAX_BYTES = 4 * 1024 * 1024;
  const STORAGE_COPIES_PER_COMMIT = 3;
  // Presupuesto de las fuentes PROPIAS, que se reparten entre si. Este numero tiene que
//   y el presupuesto que sobra para las propias.
//   easylist 6.000 + easyprivacy 4.500 + fanboy 2.500 = 13.000 reglas de red
//   + ~65 reglas base propias = ~13.065, de un tope de generacion de 14.500.
// Con 4.000 sobraba presupuesto en el papel, pero el compile descartaba ~2.500
// reglas propias en silencio al llegar al tope. El tope de generacion NO se sube a
// proposito: es la mitad del presupuesto de DNR porque el commit hace staging en
// dos slots, asi que subirlo llevaria al limite real de Chrome durante el cambio.
const CUSTOM_CACHE_TARGETS = Object.freeze({ network: 1_200, allow: 400, cosmetic: 2_000 });
  const BUILTIN_RULE_START_ID = 1_001;
  const BUILTIN_RULE_END_ID = 1_999;
  // Regla efímera para detectar si Chrome admite excludedTopDomains (Chrome 145+).
  const TOP_DOMAIN_PROBE_RULE_ID = 1_999;
  const DYNAMIC_RULE_SLOT_SIZE = 40_000;
  const DYNAMIC_RULE_SLOT_COUNT = 4;
  const DYNAMIC_RULE_START_ID = 10_000;
  const DYNAMIC_RULE_SLOT_STARTS = Object.freeze(
    Array.from({ length: DYNAMIC_RULE_SLOT_COUNT }, (_, index) => DYNAMIC_RULE_START_ID + index * DYNAMIC_RULE_SLOT_SIZE),
  );
  const DYNAMIC_RULE_END_ID = DYNAMIC_RULE_START_ID + DYNAMIC_RULE_SLOT_SIZE * DYNAMIC_RULE_SLOT_COUNT - 1;
  const MAX_CUSTOM_SOURCES = 8;
  const MAX_ALLOWLIST_ENTRIES = 100;
  const MAX_ALLOWLIST_BYTES = 16 * 1024;
  // Cuántos ids de fuente se aceptan en un mensaje de actualización. El tope real de
  // fuentes vivas es MAX_CUSTOM_SOURCES + las integradas, así que 64 es holgado para
  // cualquier uso legítimo. Sin tope, un remitente con un array de un millón de entradas
  // hace un millón de cleanText() (tres regex cada uno) y congela el service worker: el
  // array se limpia entero antes de que exista una sola fuente que lo justifique.
  const MAX_REQUESTED_SOURCE_IDS = 64;
  // Una pausa de "com" o "co.uk" en DNR excluye ese dominio en TODAS las reglas: una sola
  // entrada apagaría el bloqueo de miles de sitios. Se rechazan entradas de una sola
  // etiqueta y sufijos públicos multi-etiqueta (no hay PSL en el bundle).
  const OVERBROAD_ALLOWLIST_DOMAINS = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
    'com.ar', 'com.br', 'com.mx', 'com.co', 'com.pe', 'com.ve', 'com.uy',
    'com.au', 'net.au', 'org.au', 'edu.au',
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
    'co.kr', 'or.kr', 'go.kr',
    'com.cn', 'com.tw', 'com.hk', 'com.sg', 'com.my', 'com.ph', 'com.vn', 'com.pk',
    'co.nz', 'co.za', 'co.in', 'co.il', 'co.th', 'co.id', 'co.ug', 'co.ke',
    'com.tr', 'com.ua', 'com.pl', 'com.es', 'com.pt', 'com.gr', 'com.co.il',
    'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com',
  ]);
  const VALID_CATEGORIES = new Set(['ads', 'privacy', 'annoyances']);
  const UTF8_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const VALID_UPDATE_STATUSES = new Set(['idle', 'updating', 'success', 'partial', 'degraded', 'error']);
  const DEFAULT_RESOURCE_TYPES = [
    'script',
    'image',
    'stylesheet',
    'xmlhttprequest',
    'object',
    'sub_frame',
    'media',
    'font',
    'ping',
  ];
  const DNR_RESOURCE_TYPES = new Set([
    'main_frame',
    'sub_frame',
    'stylesheet',
    'script',
    'image',
    'font',
    'object',
    'xmlhttprequest',
    'ping',
    'csp_report',
    'media',
    'websocket',
    'webtransport',
    'webbundle',
    'other',
  ]);
  const RESOURCE_TYPE_ALIASES = {
    document: 'main_frame',
    subdocument: 'sub_frame',
    xhr: 'xmlhttprequest',
    'object-subrequest': 'object',
    object_subrequest: 'object',
  };
  const BUILTIN_SOURCES = [
    {
      id: 'easylist',
      title: 'EasyList',
      category: 'ads',
      url: 'https://easylist.to/easylist/easylist.txt',
    },
    {
      id: 'easyprivacy',
      title: 'EasyPrivacy',
      category: 'privacy',
      url: 'https://easylist.to/easylist/easyprivacy.txt',
    },
    {
      id: 'fanboy-annoyance',
      title: 'Fanboy Annoyance',
      category: 'annoyances',
      url: 'https://secure.fanboy.co.nz/fanboy-annoyance.txt',
    },
  ];
  const SOURCE_QUOTAS = Object.freeze({
    easylist: Object.freeze({ network: 6_000, cosmetic: 2_500, allow: 500 }),
    easyprivacy: Object.freeze({ network: 4_500, cosmetic: 200, allow: 500 }),
    'fanboy-annoyance': Object.freeze({ network: 2_500, cosmetic: 4_500, allow: 500 }),
    custom: Object.freeze({ network: 2_000, cosmetic: 1_000, allow: 200 }),
  });
  const BUILTIN_RULE_DEFINITIONS = [
    ['doubleclick.net', 1_001],
    ['googlesyndication.com', 1_002],
    ['googleadservices.com', 1_003],
    ['adservice.google.com', 1_004],
    ['adnxs.com', 1_005],
    ['adsrvr.org', 1_006],
    ['criteo.com', 1_007],
    ['pubmatic.com', 1_008],
    ['rubiconproject.com', 1_009],
    ['openx.net', 1_010],
    ['casalemedia.com', 1_011],
    ['33across.com', 1_012],
    ['yieldmo.com', 1_013],
    ['smartadserver.com', 1_014],
    ['teads.tv', 1_015],
    ['outbrain.com', 1_016],
    ['taboola.com', 1_017],
    ['adform.net', 1_018],
    ['adkernel.com', 1_019],
    ['adnami.io', 1_020],
    ['aditude.com', 1_021],
    ['admedic.com', 1_022],
    ['adroll.com', 1_023],
    ['adsmoloco.com', 1_024],
    ['adsafeprotected.com', 1_025],
    ['adssw.net', 1_026],
    ['advertising.com', 1_027],
    ['amazon-adsystem.com', 1_028],
    ['amplitude.com', 1_029],
    ['app-measurement.com', 1_030],
    ['branch.io', 1_031],
    ['cdn.branch.io', 1_032],
    ['chartbeat.com', 1_033],
    ['chartbeat.net', 1_034],
    ['clickadu.com', 1_035],
    ['convince.com', 1_036],
    ['criteo.net', 1_037],
    ['demdex.net', 1_038],
    ['doubleverify.net', 1_039],
    ['everesttech.net', 1_040],
    ['flock.com', 1_041],
    ['gumgum.com', 1_042],
    ['hotjar.com', 1_043],
    ['idx.co', 1_044],
    ['indexexchange.com', 1_045],
    ['inspectlet.com', 1_046],
    ['kargo.com', 1_047],
    ['krxd.net', 1_048],
    ['leadlander.com', 1_049],
    ['media.net', 1_050],
    ['mgid.com', 1_051],
    ['moatads.com', 1_052],
    ['mparticle.com', 1_053],
    ['omtrdc.net', 1_054],
    ['quantserve.com', 1_055],
    ['revcontent.com', 1_056],
    ['scorecardresearch.com', 1_057],
    ['serving-sys.com', 1_058],
    ['sharethrough.com', 1_059],
    ['turn.com', 1_060],
    ['zedo.com', 1_061],
  ];

  let initializationPromise = null;
  let updatePromise = null;
  let queuedUpdateOptions = null;
  let queuedUpdatePromise = null;
  let resetPromise = null;
  let sourceMutationPromise = null;
  let listenersInstalled = false;
  let customSourceSequence = 0;
  let syncTail = Promise.resolve();
  let updateTail = Promise.resolve();
  const runtime = {
    lastCompiledRuleCount: 0,
    // Conteo REAL de getDynamicRules (no el deseado), cacheado por worker.
    installedRuleCount: null,
    installedRuleCountAt: 0,
    compilationMode: 'uninitialized',
    compilationError: '',
    // null = sin sondear; true/false según admita excludedTopDomains.
    supportsTopDomains: null,
    // Debounce del sync reactivo (agrupa las ráfagas de escrituras propias).
    reactiveSyncTimer: null,
  };
  // Huella de las entradas con las que se compiló por última vez con éxito. Vive en memoria a
  // propósito: entre despertares initialize() siempre compila entero, así que no hace falta
  // persistirla (y no se suma otra clave de storage que pueda generar churn).
  let lastCompiledFingerprint = null;
  const REACTIVE_SYNC_DEBOUNCE_MS = 250;

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function hasOwn(value, key) {
    return isObject(value) && Object.prototype.hasOwnProperty.call(value, key);
  }

  function clampInteger(value, fallback, minimum, maximum) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(maximum, Math.max(minimum, Math.floor(number)));
  }

  function asBoolean(value, fallback = false) {
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === '1' || value === 'true') return true;
    if (value === 0 || value === '0' || value === 'false') return false;
    return fallback;
  }

  function asTimestamp(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
  }

  function cleanText(value, maximumLength) {
    return String(value ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maximumLength);
  }

  // Ids de fuente pedidos por un mensaje. Devuelve null cuando no se pidió ninguna fuente
  // concreta (eso significa "actualización automática") y un Set acotado cuando sí. El
  // recorte es deliberado: se limpia como mucho MAX_REQUESTED_SOURCE_IDS entradas, así
  // que un payload enorme no puede convertirse en trabajo para el service worker. Todo id
  // que se pierde está fuera de rango de todos modos (no existen tantas fuentes), y los
  // ids desconocidos se rechazan más abajo, así que truncar no cambia ningún resultado
  // legítimo.
  function normalizeRequestedIds(values) {
    if (!Array.isArray(values)) return null;
    const ids = new Set();
    for (const value of values) {
      if (ids.size >= MAX_REQUESTED_SOURCE_IDS) break;
      const id = cleanText(value, 160);
      if (id) ids.add(id);
    }
    return ids;
  }

  function cleanHeader(value, maximumLength) {
    const text = cleanText(value, maximumLength);
    return text && !/[\r\n]/.test(text) ? text : '';
  }

  function firstLimit(limits, names, fallback, minimum, maximum) {
    for (const name of names) {
      if (Number.isFinite(Number(limits?.[name]))) {
        return clampInteger(limits[name], fallback, minimum, maximum);
      }
    }
    return fallback;
  }

  function getLimits() {
    const limits = globalThis.AdblockExtractFilters?.LIMITS || {};
    return Object.freeze({
      maxNetworkRules: firstLimit(
        limits,
        ['MAX_NETWORK_RULES', 'MAX_NETWORK_RULES_PER_SOURCE', 'maxNetworkRules', 'maxNetworkRulesPerSource'],
        FALLBACK_MAX_NETWORK_RULES,
        1,
        FALLBACK_MAX_NETWORK_RULES,
      ),
      maxCosmeticRules: firstLimit(
        limits,
        ['MAX_COSMETIC_RULES', 'MAX_COSMETIC_RULES_PER_SOURCE', 'maxCosmeticRules', 'maxCosmeticRulesPerSource'],
        FALLBACK_MAX_COSMETIC_RULES,
        1,
        FALLBACK_MAX_COSMETIC_RULES,
      ),
      maxFetchBytes: firstLimit(
        limits,
        ['MAX_FETCH_BYTES', 'MAX_RESPONSE_BYTES', 'maxFetchBytes', 'maxResponseBytes'],
        FALLBACK_MAX_FETCH_BYTES,
        1,
        FALLBACK_MAX_FETCH_BYTES,
      ),
      fetchTimeoutMs: firstLimit(
        limits,
        ['FETCH_TIMEOUT_MS', 'fetchTimeoutMs'],
        FALLBACK_FETCH_TIMEOUT_MS,
        1_000,
        FALLBACK_FETCH_TIMEOUT_MS,
      ),
      updateBudgetMs: firstLimit(
        limits,
        ['UPDATE_BUDGET_MS', 'updateBudgetMs'],
        UPDATE_BUDGET_MS,
        5_000,
        UPDATE_BUDGET_MS,
      ),
      maxSafeRules: firstLimit(
        limits,
        ['MAX_SAFE_RULES', 'MAX_TOTAL_SAFE_RULES', 'maxSafeRules', 'maxTotalSafeRules'],
        FALLBACK_MAX_SAFE_RULES,
        BUILTIN_RULE_DEFINITIONS.length,
        FALLBACK_MAX_SAFE_RULES,
      ),
      maxUnsafeRules: firstLimit(
        limits,
        ['MAX_UNSAFE_RULES', 'MAX_TOTAL_UNSAFE_RULES', 'maxUnsafeRules', 'maxTotalUnsafeRules'],
        FALLBACK_MAX_UNSAFE_RULES,
        1,
        FALLBACK_MAX_UNSAFE_RULES,
      ),
      maxRegexRules: firstLimit(
        limits,
        ['MAX_REGEX_RULES', 'MAX_TOTAL_REGEX_RULES', 'maxRegexRules', 'maxTotalRegexRules'],
        FALLBACK_MAX_REGEX_RULES,
        0,
        FALLBACK_MAX_REGEX_RULES,
      ),
      maxGenerationRules: firstLimit(
        limits,
        ['MAX_GENERATION_RULES', 'maxGenerationRules'],
        MAX_GENERATION_RULES,
        BUILTIN_RULE_DEFINITIONS.length,
        MAX_GENERATION_RULES,
      ),
      reservedRuleHeadroom: firstLimit(
        limits,
        ['RESERVED_RULE_HEADROOM', 'reservedRuleHeadroom'],
        RESERVED_RULE_HEADROOM,
        0,
        FALLBACK_MAX_SAFE_RULES,
      ),
      maxCacheBytes: firstLimit(
        limits,
        ['MAX_CACHE_BYTES', 'maxCacheBytes'],
        CACHE_MAX_BYTES,
        256_000,
        CACHE_MAX_BYTES,
      ),
    });
  }

  function getFiltersApi() {
    const api = globalThis.AdblockExtractFilters;
    const required = [
      'parseFilterList',
      'buildCosmeticCss',
      'validateSourceUrl',
      'normalizeDomain',
      'isDnrDomain',
    ];
    if (!isObject(api) || required.some((name) => typeof api[name] !== 'function')) {
      throw new Error('El motor de filtros no está disponible');
    }
    return api;
  }

  // APIs que no devuelven nada y no invocan callback (chrome.alarms.create, clear, etc.).
  // Sin esto, un `invokeChrome(chrome.alarms, 'create', ...)` quedaria colgado para siempre
  // esperando una callback que nunca llega: el initialize no terminaria nunca.
  const VOID_CHROME_METHODS = new Set(['create', 'clear', 'cancel', 'setTitle', 'setBadgeText', 'setBadgeBackgroundColor']);
  const CHROME_API_TIMEOUT_MS = 20_000;

  function invokeChrome(target, method, ...args) {
    return new Promise((resolve, reject) => {
      if (!target || typeof target[method] !== 'function') {
        reject(new Error(`Chrome API no disponible: ${method}`));
        return;
      }

      let settled = false;
      let timer = null;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        callback(value);
      };
      const callback = (value) => {
        const lastError = globalThis.chrome?.runtime?.lastError;
        if (lastError) finish(reject, new Error(lastError.message || 'Error de extensión'));
        else finish(resolve, value);
      };
      // Red de seguridad: una API desconocida que ni devuelve promesa ni llama la callback
      // fallaria visiblemente (recordStartupFailure la persiste) en vez de colgar el worker.
      timer = setTimeout(() => finish(reject, new Error(`Chrome API sin respuesta: ${method}`)), CHROME_API_TIMEOUT_MS);

      try {
        const returned = target[method](...args, callback);
        if (returned && typeof returned.then === 'function') {
          returned.then((value) => finish(resolve, value), (error) => finish(reject, error));
        } else if (returned !== undefined) {
          finish(resolve, returned);
        } else if (VOID_CHROME_METHODS.has(method)) {
          finish(resolve, undefined);
        }
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  function storageGet(key) {
    return invokeChrome(globalThis.chrome?.storage?.local, 'get', key);
  }

  function storageSet(value) {
    return invokeChrome(globalThis.chrome?.storage?.local, 'set', value);
  }

  function storageRemove(key) {
    return invokeChrome(globalThis.chrome?.storage?.local, 'remove', key);
  }

  function storageBytesInUse(keys) {
    return invokeChrome(globalThis.chrome?.storage?.local, 'getBytesInUse', keys);
  }

  function getDynamicRules() {
    return invokeChrome(globalThis.chrome?.declarativeNetRequest, 'getDynamicRules');
  }

  function updateDynamicRules(options) {
    return invokeChrome(globalThis.chrome?.declarativeNetRequest, 'updateDynamicRules', options);
  }

  function canonicalHttpsUrl(value) {
    const input = String(value || '').trim();
    if (!input) return '';
    const api = globalThis.AdblockExtractFilters;
    let validated = input;
    try {
      if (typeof api?.validateSourceUrl === 'function') {
        const result = api.validateSourceUrl(input);
        if (result === false) return '';
        if (typeof result === 'string') validated = result;
        else if (result instanceof URL) validated = result.href;
        else if (isObject(result) && typeof result.url === 'string') validated = result.url;
        else if (result !== true) return '';
      }
      const url = new URL(validated);
      if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) return '';
      return url.href;
    } catch {
      return '';
    }
  }

  async function strictSourceUrl(value) {
    const input = String(value || '').trim();
    if (!input) throw new Error('Falta la URL de la fuente');
    const api = getFiltersApi();
    const result = await Promise.resolve(api.validateSourceUrl(input));
    let candidate = input;
    if (result === false) throw new Error('La fuente debe usar una URL HTTPS válida');
    if (typeof result === 'string') candidate = result;
    else if (result instanceof URL) candidate = result.href;
    else if (isObject(result) && typeof result.url === 'string') candidate = result.url;
    else if (result !== true) throw new Error('La fuente debe usar una URL HTTPS válida');
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) {
      throw new Error('La fuente debe usar una URL HTTPS válida');
    }
    return url.href;
  }

  function normalizeDomain(value) {
    // Solo strings: con `String(value)` un numero suelto se normalizaba a la IP 0.0.0.5 y
    // una entrada de basura terminaba en la allowlist (y en las exclusiones de DNR) con
    // aspecto de dominio legitimo.
    if (typeof value !== 'string') return '';
    const input = value.trim();
    if (!input) return '';
    if (/^[a-z][a-z\d+.-]*:/i.test(input) && !/^https?:\/\//i.test(input)) return '';
    const api = globalThis.AdblockExtractFilters;
    try {
      if (typeof api?.normalizeDomain === 'function') {
        const normalized = String(api.normalizeDomain(input) || '').toLowerCase().replace(/^www\./, '');
        return /^[a-z0-9.:-]+$/i.test(normalized) ? normalized : '';
      }
    } catch {
      return '';
    }
    try {
      const url = new URL(input.includes('://') ? input : `https://${input}`);
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      return url.hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  // Una entrada de pausa se aplica como excludedInitiatorDomains a TODAS las reglas, así
  // que el radio de impacto es el subárbol completo del dominio. Los sufijos públicos
  // abarcan medio internet: se rechazan (ni se guardan, ni sobreviviven a una lectura).
  function allowlistEntryIsScoped(domain) {
    if (!domain || domain.length > 253) return false;
    if (!domain.includes('.')) return false;
    return !OVERBROAD_ALLOWLIST_DOMAINS.has(domain);
  }

  function normalizeAllowlist(value) {
    if (!Array.isArray(value)) return [];
    const domains = [...new Set(value
      .map(normalizeDomain)
      .filter((domain) => allowlistEntryIsScoped(domain)))].sort();
    const result = [];
    let bytes = 0;
    for (const domain of domains) {
      const nextBytes = bytes + domain.length + 1;
      if (result.length >= MAX_ALLOWLIST_ENTRIES || nextBytes > MAX_ALLOWLIST_BYTES) break;
      result.push(domain);
      bytes = nextBytes;
    }
    return result;
  }

  function sourceMetadata(value) {
    const source = isObject(value) ? value : {};
    return {
      enabled: asBoolean(source.enabled, true),
      etag: cleanHeader(source.etag, 512),
      lastModified: cleanHeader(source.lastModified, 512),
      lastFetched: asTimestamp(source.lastFetched),
      lastSuccess: asTimestamp(source.lastSuccess),
      lastError: cleanText(source.lastError, 160),
    };
  }

  function findStoredBuiltin(value) {
    if (!isObject(value)) return null;
    if (hasOwn(value, 'id')) return BUILTIN_SOURCES.find((source) => source.id === value.id) || null;
    const url = canonicalHttpsUrl(value.url);
    return BUILTIN_SOURCES.find((source) => source.url === url || source.url === String(value.url || '')) || null;
  }

  function normalizeCustomSource(value, usedIds, usedUrls) {
    if (!isObject(value)) return null;
    const url = canonicalHttpsUrl(value.url);
    if (!url || usedUrls.has(url)) return null;
    const category = VALID_CATEGORIES.has(value.category) ? value.category : 'ads';
    let id = cleanText(value.id, 80).replace(/[^a-zA-Z0-9_-]/g, '-');
    if (!id || usedIds.has(id)) {
      customSourceSequence += 1;
      id = `custom-${Date.now().toString(36)}-${customSourceSequence.toString(36)}`;
    }
    usedIds.add(id);
    usedUrls.add(url);
    return {
      id,
      title: cleanText(value.title, 80) || 'Lista personalizada',
      category,
      url,
      builtin: false,
      ...sourceMetadata(value),
    };
  }

  function defaultSettings() {
    const sources = {};
    for (const source of BUILTIN_SOURCES) {
      sources[source.id] = {
        ...source,
        builtin: true,
        ...sourceMetadata(),
      };
    }
    return {
      schemaVersion: SCHEMA_VERSION,
      enabled: true,
      cosmetic: true,
      cosmeticHeuristics: false,
      allowlist: [],
      categories: {
        ads: true,
        privacy: true,
        annoyances: true,
      },
      autoUpdate: true,
      sources,
      customSources: [],
      update: {
        status: 'idle',
        lastUpdate: null,
        lastAttempt: null,
        error: '',
      },
    };
  }

  function normalizeSettings(storedValue) {
    const stored = isObject(storedValue) ? storedValue : {};
    const defaults = defaultSettings();
    const sources = {};
    const usedIds = new Set();
    const usedUrls = new Set();
    const storedSources = isObject(stored.sources) ? stored.sources : {};

    for (const definition of BUILTIN_SOURCES) {
      const candidate = isObject(storedSources[definition.id])
        ? storedSources[definition.id]
        : Array.isArray(stored.sources)
          ? stored.sources.find((source) => findStoredBuiltin(source)?.id === definition.id)
          : null;
      const metadata = sourceMetadata(candidate);
      sources[definition.id] = {
        ...definition,
        builtin: true,
        ...metadata,
      };
      usedIds.add(definition.id);
      usedUrls.add(definition.url);
    }

    const customSources = [];
    const storedCustomSources = Array.isArray(stored.customSources) ? stored.customSources : [];
    for (const value of storedCustomSources.slice(0, MAX_CUSTOM_SOURCES)) {
      const source = normalizeCustomSource(value, usedIds, usedUrls);
      if (source) customSources.push(source);
    }

    const categories = {};
    for (const category of VALID_CATEGORIES) {
      categories[category] = asBoolean(stored.categories?.[category], defaults.categories[category]);
    }

    const storedUpdate = isObject(stored.update) ? stored.update : {};
    const status = VALID_UPDATE_STATUSES.has(storedUpdate.status) ? storedUpdate.status : 'idle';
    const update = {
      status,
      lastUpdate: asTimestamp(storedUpdate.lastUpdate),
      lastAttempt: asTimestamp(storedUpdate.lastAttempt),
      error: cleanText(storedUpdate.error, 240),
      // Reintentos de arranque acotados: el service worker registra su fallo y reagenda
      // el alarm en vez de tragárselo (estado durable entre despertares).
      startupRetries: clampInteger(storedUpdate.startupRetries, 0, 0, MAX_STARTUP_RETRIES),
    };
    if (storedUpdate.reason === 'dnr' || storedUpdate.reason === 'startup') update.reason = storedUpdate.reason;

    return {
      schemaVersion: SCHEMA_VERSION,
      enabled: asBoolean(stored.enabled, true),
      cosmetic: asBoolean(stored.cosmetic, true),
      cosmeticHeuristics: asBoolean(stored.cosmeticHeuristics, false),
      allowlist: normalizeAllowlist(stored.allowlist),
      categories,
      autoUpdate: asBoolean(stored.autoUpdate, true),
      sources,
      customSources,
      update,
    };
  }

  async function readSettings() {
    const stored = await storageGet(SETTINGS_KEY);
    return normalizeSettings(stored?.[SETTINGS_KEY]);
  }

  async function readCache() {
    const stored = await storageGet(CACHE_KEY);
    const value = stored?.[CACHE_KEY];
    if (!isObject(value)) return { schemaVersion: CACHE_SCHEMA_VERSION, sources: {} };
    const sources = isObject(value.sources) ? value.sources : value;
    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      sources: isObject(sources) ? sources : {},
      counts: isObject(value.counts) ? value.counts : {},
      metadata: isObject(value.metadata) ? value.metadata : {},
    };
  }

  function cosmeticCacheFromCache(cache) {
    const sources = {};
    let ruleCount = 0;
    for (const [sourceId, entry] of Object.entries(cacheEntries(cache))) {
      if (!isObject(entry)) continue;
      const cosmeticRules = getCollection(entry, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).slice(0, 8_000);
      sources[sourceId] = {
        schemaVersion: CACHE_SCHEMA_VERSION,
        sourceId,
        sourceUrl: cleanText(entry.sourceUrl, 2_048),
        category: cleanText(entry.category, 40),
        // La revision viaja a la cache compacta a proposito: el content script la usa para
        // detectar cambio de contenido con una comparacion de cadena. Sin ella solo podria
        // comparar el conteo de reglas, y una lista remota que cambia selectores sin
        // cambiar la cantidad pasaria desapercibida (el CSS de la pestana quedaria viejo).
        revision: cleanText(entry.revision || entry.checksum, 40),
        cosmeticRules,
        counts: { cosmeticRules: cosmeticRules.length },
      };
      ruleCount += cosmeticRules.length;
    }
    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      sources,
      counts: { sources: Object.keys(sources).length, cosmeticRules: ruleCount },
    };
  }

  async function writeCachePair(cache) {
    await storageSet({
      [CACHE_KEY]: cache,
      [COSMETIC_CACHE_KEY]: cosmeticCacheFromCache(cache),
    });
  }

  function cloneCache(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return { schemaVersion: CACHE_SCHEMA_VERSION, sources: {} };
    }
  }

  async function readPreviousCache() {
    const stored = await storageGet(PREVIOUS_CACHE_KEY);
    return isObject(stored?.[PREVIOUS_CACHE_KEY]) ? stored[PREVIOUS_CACHE_KEY] : null;
  }

  function isQuotaError(error) {
    return /QUOTA|quota|exceeded|storage.*full/i.test(String(error?.message || ''));
  }

  // La escritura pendiente guarda cache + espejo cosmetico + copia LKG completa en un solo
  // set. Sin `unlimitedStorage` la cuota de storage.local es 10 MB: si la cache llega a ~6 MB
  // el set revienta la cuota, Chrome rechaza TODO el set y cada actualizacion posterior falla
  // igual (bloqueo congelado hasta un reset manual). Cascada: con la copia LKG, sin ella si no
  // entra, y como ultimo recurso con la cache recortada a la mitad del presupuesto.
  async function writePendingCache(cache, previous) {
    const cosmetics = cosmeticCacheFromCache(cache);
    try {
      await storageSet({ [CACHE_KEY]: cache, [COSMETIC_CACHE_KEY]: cosmetics, [PREVIOUS_CACHE_KEY]: previous });
      return true;
    } catch (error) {
      if (!isQuotaError(error)) throw error;
    }
    // Sin la copia LKG NO se escribe la cache pendiente, y la actualizacion se aborta
    // antes del commit. Un cache sin confirmar y sin rollback es peor que no tener lista
    // nueva: si el worker muere entre esta escritura y el commit, el siguiente lee
    // `pending`, no encuentra la copia y restaura una cache VACIA, dejando al usuario solo
    // con las reglas base y sin la cobertura que ya estaba confirmada. Antes se caia a
    // escribir la pendiente sin LKG, o recortada (y ademas distinta de la que compila el
    // commit, que usa el objeto en memoria). La lista nueva es una mejora; la buena es lo
    // que protege al usuario, asi que bajo presion de cuota gana la buena.
    throw new Error('Sin espacio para guardar la lista nueva junto a su copia de seguridad; se conserva la lista actual');
  }

  async function writeSettings(settings) {
    await storageSet({ [SETTINGS_KEY]: settings });
  }

  function withSyncLock(task) {
    const result = syncTail.then(task, task);
    syncTail = result.catch(() => {});
    return result;
  }

  function withUpdateLock(task) {
    const result = updateTail.then(task, task);
    updateTail = result.catch(() => {});
    return result;
  }

  async function ensureSettings() {
    const stored = await storageGet(SETTINGS_KEY);
    const settings = normalizeSettings(stored?.[SETTINGS_KEY]);
    if (JSON.stringify(stored?.[SETTINGS_KEY] || null) !== JSON.stringify(settings)) {
      await writeSettings(settings);
    }
    return settings;
  }

  function allSources(settings) {
    return [...Object.values(settings.sources), ...settings.customSources];
  }

  function sourceQuota(source, settings) {
    if (!source.builtin) {
      const customIndex = settings.customSources.findIndex((item) => item.id === source.id);
      const customCount = settings.customSources.length;
      const share = (target) => {
        if (customCount <= 0 || customIndex < 0) return 0;
        const base = Math.floor(target / customCount);
        return base + (customIndex < target % customCount ? 1 : 0);
      };
      return {
        network: Math.min(SOURCE_QUOTAS.custom.network, share(CUSTOM_CACHE_TARGETS.network)),
        allow: Math.min(SOURCE_QUOTAS.custom.allow, share(CUSTOM_CACHE_TARGETS.allow)),
        cosmetic: Math.min(SOURCE_QUOTAS.custom.cosmetic, share(CUSTOM_CACHE_TARGETS.cosmetic)),
      };
    }
    return { ...(SOURCE_QUOTAS[source.id] || SOURCE_QUOTAS.custom) };
  }

  function findSource(settings, identifier) {
    const id = cleanText(identifier, 160);
    return allSources(settings).find((source) => source.id === id) || null;
  }

  function sourceByUrl(settings, value) {
    const url = canonicalHttpsUrl(value);
    return url ? allSources(settings).find((source) => source.url === url) || null : null;
  }

  function categoryEnabled(settings, category) {
    return VALID_CATEGORIES.has(category) && settings.categories[category] !== false;
  }

  function sourceActive(settings, source) {
    return source.enabled && categoryEnabled(settings, source.category);
  }

  function activeSources(settings) {
    return allSources(settings).filter((source) => sourceActive(settings, source));
  }

  function stableValue(value) {
    if (Array.isArray(value)) return value.map(stableValue);
    if (!isObject(value)) return value;
    const result = {};
    for (const key of Object.keys(value).sort()) result[key] = stableValue(value[key]);
    return result;
  }

  function ruleKey(value) {
    try {
      return JSON.stringify(stableValue(value));
    } catch {
      return '';
    }
  }

  function getCollection(container, names) {
    if (!isObject(container)) return [];
    for (const name of names) {
      if (Array.isArray(container[name])) return container[name];
    }
    return [];
  }

  function boundedDedupe(values, maximum) {
    const seen = new Set();
    const result = [];
    for (const value of values || []) {
      if (result.length >= maximum) break;
      if (!value) continue;
      const key = typeof value === 'string' ? `s:${value}` : `j:${ruleKey(value)}`;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(value);
    }
    return result;
  }

  // Ultimo gate antes de dnrRule(): una cache envenenada (o una lista remota maliciosa)
  // no puede colar un patron que Chrome rechace por esquema (`||*`) ni un global sin ancla,
  // porque eso haria fallar updateDynamicRules y dejaria la generacion anterior en pie.
  function isSafeUrlFilter(value) {
    if (typeof value !== 'string' || value.length < 2 || value.length > 2_048) return false;
    if (value.startsWith('||*')) return false;
    const body = value.replace(/^(\|\|?|\^)+/, '').replace(/[\^|]+$/, '');
    if (!body || /^[*\s/]+$/.test(body)) return false;
    return !/[\u0000-\u001f\u007f\\]/.test(value);
  }

  function normalizeResourceTypes(value, fallback = DEFAULT_RESOURCE_TYPES) {
    const values = typeof value === 'string'
      ? value.split(/[,\s]+/)
      : Array.isArray(value)
        ? value
        : isObject(value)
          ? Object.keys(value).filter((key) => asBoolean(value[key], false))
          : [];
    const normalized = values
      .map((item) => String(item || '').trim().toLowerCase())
      .map((item) => RESOURCE_TYPE_ALIASES[item] || item)
      .filter((item) => DNR_RESOURCE_TYPES.has(item));
    const filtered = normalized.filter((item) => item !== 'main_frame');
    // Si la regla DECLARO tipos y ninguno sobrevive a la validacion, su intencion no se
    // puede cumplir y se descarta. Antes caia al conjunto de tipos por defecto: una regla
    // con `resourceTypes: ['basura']` (cache envenenada o tipo que no soportamos) compilaba
    // como regla de 9 tipos, es decir, mas amplia de lo que la lista pedia. El fallback solo
    // aplica cuando la regla no declaro ninguno, que es el caso de las reglas base propias.
    const declared = values.map((item) => String(item || '').trim()).filter(Boolean);
    if (declared.length && !filtered.length) return [];
    return [...new Set(filtered.length ? filtered : fallback)];
  }

  function normalizeDomainList(value) {
    const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\s]+/) : [];
    return [...new Set(values.map(normalizeDomain).filter(Boolean))].sort().slice(0, 1_000);
  }

  function normalizeNetworkEntry(entry, parsed, fallbackAction = 'block') {
    if (typeof entry === 'string') {
      return {
        action: fallbackAction,
        priority: 1,
        urlFilter: entry,
        resourceTypes: normalizeResourceTypes(parsed?.resourceTypes),
      };
    }
    if (!isObject(entry)) return null;

    const condition = isObject(entry.condition) ? entry.condition : entry;
    const actionType = entry.action?.type || fallbackAction;
    if (actionType !== 'block' && actionType !== 'allow') return null;
    const resourceTypesInput = condition.resourceTypes || entry.resourceTypes || parsed?.resourceTypes;
    const excludedResourceTypesInput = condition.excludedResourceTypes || entry.excludedResourceTypes;
    const result = {
      action: actionType,
      priority: clampInteger(entry.priority, 1, 1, 2),
      urlFilter: typeof condition.urlFilter === 'string' ? condition.urlFilter : '',
      resourceTypes: normalizeResourceTypes(resourceTypesInput),
      resourceTypesSpecified: hasOwn(entry, 'resourceTypesSpecified')
        ? Boolean(entry.resourceTypesSpecified)
        : Array.isArray(resourceTypesInput)
          ? resourceTypesInput.length > 0
          : typeof resourceTypesInput === 'string' && Boolean(resourceTypesInput.trim()),
    };
    if (result.urlFilter && !isSafeUrlFilter(result.urlFilter)) return null;
    if (typeof condition.regexFilter === 'string' && condition.regexFilter) return null;
    if (condition.isUrlFilterCaseSensitive === true && result.urlFilter) result.isUrlFilterCaseSensitive = true;
    const excludedResourceTypes = normalizeResourceTypes(excludedResourceTypesInput, []);
    if (excludedResourceTypes.length) {
      result.excludedResourceTypes = excludedResourceTypes;
      result.excludedResourceTypesSpecified = true;
    }
    if (!result.urlFilter) return null;
    if (result.urlFilter.length > 2_048) return null;

    if (condition.domainType === 'firstParty' || condition.domainType === 'thirdParty') {
      result.domainType = condition.domainType;
    }
    for (const [sourceKey, targetKey] of [
      ['initiatorDomains', 'initiatorDomains'],
      ['excludedInitiatorDomains', 'excludedInitiatorDomains'],
      ['requestDomains', 'requestDomains'],
      ['excludedRequestDomains', 'excludedRequestDomains'],
    ]) {
      const domains = normalizeDomainList(condition[sourceKey] || entry[sourceKey]);
      if (domains.length) result[targetKey] = domains;
    }
    return result;
  }

  function revisionForText(text) {
    let hash = 2_166_136_261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16_777_619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function numericRevision(value) {
    const text = cleanText(value, 80);
    const digits = text.match(/\d{8,}/)?.[0];
    if (digits) {
      const number = Number(digits);
      if (Number.isSafeInteger(number)) return number;
    }
    const timestamp = Date.parse(text);
    return Number.isFinite(timestamp) ? timestamp : null;
  }

  // Colapso de cobertura: una lista **valida** pero mucho mas chica que la buena no es una
  // actualizacion, es un origen comprometido o una publicacion rota. El resto de las
  // defensas miran el formato (content-type, encabezado de filtros) o la procedencia
  // (version, fecha, checksum): ninguna de ellas ve que la lista nueva traiga 40 reglas
  // donde antes habia 13.000. Con la cobertura buena en la mano, se conserva la anterior.
  // El piso existe para noubanear listas chico, que fluctuan de verdad entre versiones.
  const COVERAGE_COLLAPSE_MIN_RULES = 1_000;
  const COVERAGE_COLLAPSE_NUMERATOR = 4;

  function entryRuleCount(entry) {
    if (!isObject(entry)) return 0;
    const network = getCollection(entry, ['networkRules', 'blockRules', 'networks', 'networkFilters']).length;
    const nested = isObject(entry.network)
      ? getCollection(entry.network, ['rules', 'blocks', 'blockRules']).length
      : 0;
    const cosmetic = getCollection(entry, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).length;
    return network + nested + cosmetic;
  }

  function provenanceError(previousEntry, parsed, headers = {}) {
    if (!isObject(previousEntry)) return '';
    const previousVersion = numericRevision(previousEntry.metadata?.version);
    const nextVersion = numericRevision(parsed?.metadata?.version);
    if (previousVersion !== null && nextVersion !== null) {
      if (nextVersion < previousVersion) return 'La fuente tiene una versión más antigua';
      if (nextVersion === previousVersion && previousEntry.checksum && parsed?.checksum && previousEntry.checksum !== parsed.checksum) {
        const previousModified = Date.parse(previousEntry.metadata?.lastModified || '');
        const nextModified = Date.parse(headers.lastModified || parsed?.metadata?.lastModified || '');
        if (!Number.isFinite(nextModified) || !Number.isFinite(previousModified) || nextModified <= previousModified) {
          return 'La fuente tiene contenidos contradictorios';
        }
      }
    }
    const previousModified = Date.parse(previousEntry.metadata?.lastModified || '');
    const nextModified = Date.parse(headers.lastModified || parsed?.metadata?.lastModified || '');
    if (Number.isFinite(previousModified) && Number.isFinite(nextModified) && nextModified < previousModified) {
      return 'La fuente tiene una fecha de modificación más antigua';
    }
    // `nextRules > 0` es a proposito: la respuesta 304 entra por esta misma puerta con un
    // objeto sin reglas, y no es un colapso sino una confirmacion.
    const previousRules = entryRuleCount(previousEntry);
    const nextRules = entryRuleCount(parsed);
    if (previousRules >= COVERAGE_COLLAPSE_MIN_RULES && nextRules > 0
      && nextRules * COVERAGE_COLLAPSE_NUMERATOR < previousRules) {
      return `La fuente perdió la cobertura de golpe (${previousRules} -> ${nextRules} reglas): no se aplica`;
    }
    return '';
  }

  function normalizeParsedSource(parsed, source, text, settings, http) {
    if (!isObject(parsed)) throw new Error('Respuesta de parser inválida');
    const limits = getLimits();
    const quota = sourceQuota(source, settings);
    quota.network = Math.min(quota.network, limits.maxNetworkRules);
    quota.cosmetic = Math.min(quota.cosmetic, limits.maxCosmeticRules);
    quota.allow = Math.min(quota.allow, limits.maxNetworkRules);
    const nestedNetwork = isObject(parsed.network) ? parsed.network : {};
    const networkValues = [
      ...getCollection(parsed, ['networkRules', 'blockRules', 'networks', 'networkFilters']),
      ...getCollection(nestedNetwork, ['rules', 'blocks', 'blockRules']),
    ];
    const allowValues = [
      ...getCollection(parsed, ['allowRules', 'allowFilters', 'allows', 'exceptions']),
      ...getCollection(nestedNetwork, ['allowRules', 'allows', 'exceptions']),
    ];
    if (!networkValues.length && !allowValues.length && !getCollection(parsed, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).length) {
      throw new Error('El parser no devolvió reglas utilizables');
    }

    const networkRules = boundedDedupe(
      networkValues.map((entry) => normalizeNetworkEntry(entry, parsed, 'block')).filter(Boolean),
      quota.network,
    );
    const rejectedAllowRules = allowValues.length + clampInteger(parsed.rejectedActions?.allow, 0, 0, getLimits().maxUnsafeRules);
    const allowRules = [];
    const cosmeticRules = boundedDedupe(
      getCollection(parsed, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']),
      quota.cosmetic,
    );

    const checksum = cleanHeader(parsed.checksum, 32) || revisionForText(text);
    const counts = {
      networkRules: networkRules.length,
      allowRules: 0,
      cosmeticRules: cosmeticRules.length,
    };
    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      sourceId: source.id,
      sourceUrl: source.url,
      category: source.category,
      revision: checksum,
      checksum,
      cachedAt: Date.now(),
      metadata: {
        title: cleanText(parsed.metadata?.title, 200),
        version: cleanText(parsed.metadata?.version, 100),
        // La fecha del guardia anti-downgrade es la del HTTP: comparar el
        // "! Last modified:" interno de la lista contra la cabecera HTTP del proximo fetch
        // dejaba la fuente en error permanente si la lista declaraba una fecha futura.
        lastModified: cleanText(http?.lastModified || parsed.metadata?.lastModified, 128),
        listLastModified: cleanText(parsed.metadata?.lastModified, 128),
      },
      quota: { ...quota },
      resourceTypes: normalizeResourceTypes(parsed.resourceTypes),
      networkRules,
      allowRules,
      cosmeticRules,
      counts,
      rejectedActions: {
        allow: rejectedAllowRules,
        redirect: 0,
        header: 0,
      },
      truncated: asBoolean(parsed.truncated, false)
        || networkValues.length > networkRules.length
        || getCollection(parsed, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).length > cosmeticRules.length,
    };
  }

  function cacheEntries(cache) {
    return isObject(cache?.sources) ? cache.sources : {};
  }

  function jsonByteLength(value) {
    try {
      return UTF8_ENCODER ? UTF8_ENCODER.encode(JSON.stringify(value)).byteLength : 0;
    } catch {
      return 0;
    }
  }

  function updateCacheCounts(cache) {
    const counts = { sources: 0, networkRules: 0, allowRules: 0, cosmeticRules: 0 };
    let updatedAt = 0;
    for (const entry of Object.values(cacheEntries(cache))) {
      if (!isObject(entry)) continue;
      const entryCounts = {
        networkRules: getCollection(entry, ['networkRules', 'blockRules', 'networks', 'networkFilters']).length,
        allowRules: getCollection(entry, ['allowRules', 'allows', 'allowFilters', 'exceptions']).length,
        cosmeticRules: getCollection(entry, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).length,
      };
      entry.counts = entryCounts;
      counts.sources += 1;
      counts.networkRules += entryCounts.networkRules;
      counts.allowRules += entryCounts.allowRules;
      counts.cosmeticRules += entryCounts.cosmeticRules;
      updatedAt = Math.max(updatedAt, asTimestamp(entry.cachedAt) || 0);
    }
    cache.counts = counts;
    const metadata = isObject(cache.metadata) ? cache.metadata : {};
    // Se preservan las claves extra (p. ej. `pending` de una actualización interrumpida)
    // y se mantiene el orden: reescribir esto sin más provoca storage churn en cada worker.
    cache.metadata = {
      ...metadata,
      updatedAt: updatedAt || null,
      byteBudget: asTimestamp(metadata.byteBudget) || null,
      estimatedBytes: asTimestamp(metadata.estimatedBytes) || null,
    };
    return counts;
  }

  function trimCacheToByteBudget(cache, maximumBytes) {
    const entries = cacheEntries(cache);
    const queues = [];
    let estimatedBytes = 0;
    for (const [sourceId, entry] of Object.entries(entries)) {
      const withoutRules = {
        ...entry,
        networkRules: [],
        allowRules: [],
        cosmeticRules: [],
        counts: { networkRules: 0, allowRules: 0, cosmeticRules: 0 },
      };
      estimatedBytes += jsonByteLength(withoutRules) + 48;
      for (const key of ['networkRules', 'allowRules', 'cosmeticRules']) {
        const values = Array.isArray(entry[key]) ? entry[key] : [];
        estimatedBytes += values.reduce((total, rule) => total + jsonByteLength(rule) + 1, 0);
        if (values.length) queues.push({ sourceId, key, values });
      }
    }
    // Ni el propio estimatedBytes ni la bandera `pending` (que alterna el commit de cada
    // actualización) se miden: incluirlos hace oscilar el número y rompe la idempotencia
    // de la cache (reescritura + sync en cada arranque de worker).
    const { estimatedBytes: _measure, pending: _pending, ...measuredMetadata } = isObject(cache.metadata) ? cache.metadata : {};
    estimatedBytes += jsonByteLength({
      schemaVersion: cache.schemaVersion,
      counts: cache.counts,
      metadata: measuredMetadata,
    });

    let cursor = 0;
    while (estimatedBytes > maximumBytes && queues.length) {
      let removed = false;
      for (let attempts = 0; attempts < queues.length && estimatedBytes > maximumBytes; attempts += 1) {
        const queue = queues[(cursor + attempts) % queues.length];
        if (!queue.values.length) continue;
        const rule = queue.values.pop();
        estimatedBytes -= jsonByteLength(rule) + 1;
        entries[queue.sourceId][queue.key] = queue.values;
        entries[queue.sourceId].truncated = true;
        removed = true;
      }
      cursor = (cursor + 1) % queues.length;
      if (!removed) break;
    }
    cache.metadata.byteBudget = maximumBytes;
    cache.metadata.estimatedBytes = Math.max(0, estimatedBytes);
    updateCacheCounts(cache);
    return cache;
  }

  function enforceCachePolicy(cacheValue, settings) {
    const cache = isObject(cacheValue) ? cacheValue : {};
    cache.schemaVersion = CACHE_SCHEMA_VERSION;
    const currentEntries = cacheEntries(cache);
    const nextSources = {};
    for (const source of allSources(settings)) {
      const entry = currentEntries[source.id];
      if (!isObject(entry) || (entry.sourceUrl && entry.sourceUrl !== source.url)) continue;
      const quota = sourceQuota(source, settings);
      const networkRules = getCollection(entry, ['networkRules', 'blockRules', 'networks', 'networkFilters']).slice(0, quota.network);
      const rejectedAllowRules = Math.max(
        getCollection(entry, ['allowRules', 'allows', 'allowFilters', 'exceptions']).length,
        clampInteger(entry.rejectedActions?.allow, 0, 0, getLimits().maxUnsafeRules),
      );
      const allowRules = [];
      const cosmeticRules = getCollection(entry, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).slice(0, quota.cosmetic);
      // `truncated` significa "un limite nosicio reglas", NO "la lista traia allow rules".
      // Las allow rules se rechazan por politica (no existe ninguna rama que compile una
      // action allow) y eso no recorta cobertura: contarlas como recorte dejaria a EasyList
      // y similares marcadas como recortadas para siempre, con miles de @@ de excepcion.
      // Lo que si se descarto queda en rejectedActions, que el diagnostico expone aparte.
      const wasTruncated = asBoolean(entry.truncated, false)
        || getCollection(entry, ['networkRules', 'blockRules', 'networks', 'networkFilters']).length > networkRules.length
        || getCollection(entry, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).length > cosmeticRules.length;
      nextSources[source.id] = {
        schemaVersion: CACHE_SCHEMA_VERSION,
        sourceId: source.id,
        sourceUrl: source.url,
        category: source.category,
        revision: cleanHeader(entry.revision || entry.checksum, 32),
        checksum: cleanHeader(entry.checksum || entry.revision, 32),
        cachedAt: asTimestamp(entry.cachedAt) || Date.now(),
        metadata: {
          title: cleanText(entry.metadata?.title, 200),
          version: cleanText(entry.metadata?.version, 100),
          lastModified: cleanText(entry.metadata?.lastModified, 128),
        },
        quota: {
          network: quota.network,
          allow: quota.allow,
          cosmetic: quota.cosmetic,
        },
        resourceTypes: normalizeResourceTypes(entry.resourceTypes),
        networkRules,
        allowRules,
        cosmeticRules,
        counts: {
          networkRules: networkRules.length,
          allowRules: 0,
          cosmeticRules: cosmeticRules.length,
        },
        rejectedActions: {
          allow: rejectedAllowRules,
          redirect: clampInteger(entry.rejectedActions?.redirect, 0, 0, getLimits().maxUnsafeRules),
          header: clampInteger(entry.rejectedActions?.header, 0, 0, getLimits().maxUnsafeRules),
        },
        truncated: wasTruncated,
      };
    }
    cache.sources = nextSources;
    updateCacheCounts(cache);
    return trimCacheToByteBudget(cache, Math.min(getLimits().maxCacheBytes, cacheBudgetBytes()));
  }

  async function enforceStoredCachePolicy() {
    await withSyncLock(async () => {
      const settings = await ensureSettings();
      const cache = await readCache();
      const current = JSON.stringify(cache);
      const next = enforceCachePolicy(cache, settings);
      const storedCosmetics = await storageGet(COSMETIC_CACHE_KEY);
      const expectedCosmetics = cosmeticCacheFromCache(next);
      if (JSON.stringify(next) !== current || JSON.stringify(storedCosmetics?.[COSMETIC_CACHE_KEY] || {}) !== JSON.stringify(expectedCosmetics)) {
        await writeCachePair(next);
      }
    });
  }

  function activeCacheEntries(settings, cache) {
    const entries = cacheEntries(cache);
    return activeSources(settings)
      .map((source) => ({ source, entry: entries[source.id] }))
      .filter(({ source, entry }) => isObject(entry) && (!entry.sourceUrl || entry.sourceUrl === source.url));
  }

  // Las pausas del usuario van PRIMERO: si la regla ya trae 100 dominios excluidos y el
  // merge se recortara al techo, la entrada descartada seria la del usuario y el sitio
  // pausado volveria a bloquear sin avisar.
  function mergeDomains(target, allowlist) {
    return [...new Set([...allowlist, ...(target || [])])].slice(0, MAX_ALLOWLIST_ENTRIES);
  }

  // Devuelve false cuando la restriccion deja a la regla muerta (el positivo quedo dentro
  // del excluido): una regla asi no puede matchear nunca y, si se compilara solo con la
  // exclusion, se volveria un bloqueo global ampliado por la lista remota.
  // Un dominio dentro de una condicion DNR tiene que ser un hostname registrable. Chrome
  // rechaza la regla que no lo es, y como el rechazo es a NIVEL DEL LOTE, una sola regla
  // con un dominio invalido congela la generacion entera y el usuario se queda sin bloqueo.
  // Se filtra en este unico punto para cubrir a la vez el camino del parser y el de una
  // cache envenenada que nunca paso por el. La prediccion vive en filters.js
  // (isDnrDomain) porque es la misma que usa el parser: una sola definicion, no dos.
  function dnrDomainIsValid(domain) {
    if (typeof domain !== 'string') return false;
    try {
      return getFiltersApi().isDnrDomain(domain) === true;
    } catch {
      return false;
    }
  }

  function assignDomainConstraint(condition, rule, positiveKey, excludedKey) {
    const rawPositive = Array.isArray(rule[positiveKey]) ? rule[positiveKey] : [];
    const rawExcluded = Array.isArray(rule[excludedKey]) ? rule[excludedKey] : [];
    const positive = rawPositive.filter(dnrDomainIsValid);
    const excluded = rawExcluded.filter(dnrDomainIsValid);
    // Descartar un dominio NO puede convertir una regla acotada en un bloqueo global: si
    // la regla traia positivo y nada sobrevive al filtro, se descarta entera. Igual si
    // traia exclusiones que no podemos honrar: quitarlas solo Ampliaria el bloqueo.
    if (rawPositive.length && !positive.length) return false;
    if (rawExcluded.length && !excluded.length) return false;
    if (positive.length && excluded.length) {
      const excludedSet = new Set(excluded);
      const remaining = positive.filter((domain) => !excludedSet.has(domain));
      if (!remaining.length) return false;
      condition[positiveKey] = remaining;
      condition[excludedKey] = excluded;
      return true;
    }
    if (positive.length) condition[positiveKey] = positive;
    if (excluded.length) condition[excludedKey] = excluded;
    return true;
  }

  // Chrome rechaza reglas invalidas por esquema y tiene un limite de tamano por regla
  // compilada. Una condicion con 100 excludedInitiatorDomains + 100 excludedTopDomains puede
  // pasar de 2 KB: si una sola regla asi llega a updateDynamicRules, Chrome rechaza el LOTE
  // y la generacion entera queda congelada. Se recortan primero los dominios de la lista
  // (las pausas del usuario van SIEMPRE al frente del array, asi que nunca se tocan).
  const DNR_CONDITION_BYTE_BUDGET = 1_800;
  const CONDITION_DOMAIN_KEYS = [
    'excludedTopDomains',
    'excludedRequestDomains',
    'excludedInitiatorDomains',
    'requestDomains',
    'initiatorDomains',
  ];

  function trimConditionToByteBudget(condition) {
    const size = () => JSON.stringify(condition).length;
    if (size() <= DNR_CONDITION_BYTE_BUDGET) return true;
    for (const key of CONDITION_DOMAIN_KEYS) {
      const list = condition[key];
      while (Array.isArray(list) && list.length && size() > DNR_CONDITION_BYTE_BUDGET) {
        list.pop();
      }
      if (!Array.isArray(list) || !list.length) delete condition[key];
      if (size() <= DNR_CONDITION_BYTE_BUDGET) return true;
    }
    return size() <= DNR_CONDITION_BYTE_BUDGET;
  }

  function dnrRule(condition, action, id, priority) {

    const rule = {
      id,
      priority,
      action: { type: action },
      condition,
    };
    return rule;
  }

  function chromeMajorVersion() {
    const ua = globalThis.navigator?.userAgent || '';
    const match = /(?:Chrome|Chromium|Edg|OPR)\/(\d+)/.exec(ua);
    return match ? match[1] : 'unknown';
  }

  async function readDnrProbe() {
    try {
      const stored = await storageGet(DNR_PROBE_KEY);
      const value = stored?.[DNR_PROBE_KEY];
      return isObject(value) && typeof value.supported === 'boolean' ? value : null;
    } catch {
      return null;
    }
  }

  async function writeDnrProbe(supported) {
    try {
      await storageSet({ [DNR_PROBE_KEY]: { supported, chrome: chromeMajorVersion() } });
    } catch {
      // Sin almacenamiento persistible se reintenta en el próximo worker.
    }
  }

  function isDnrSchemaError(error) {
    const message = String(error?.message || '');
    return /excludedTopDomains|Unexpected property|Invalid value|Error at parameter|unknown property/i.test(message);
  }

  // La sonda destructiva corre como máximo una vez por versión de Chrome; entre medias
  // el resultado vive en storage y en la generación instalada, así que una lectura de
  // estado jamás escribe en DNR.
  async function detectTopDomainsSupport(existingRules) {
    if (runtime.supportsTopDomains !== null) return runtime.supportsTopDomains;

    const cached = await readDnrProbe();
    const cachedFresh = Boolean(cached) && cached.chrome === chromeMajorVersion();

    // Inferencia sin escritura: si la generación instalada ya usa la propiedad, Chrome la aceptó.
    const installed = managedRules(existingRules).some(
      (rule) => Array.isArray(rule.condition?.excludedTopDomains) && rule.condition.excludedTopDomains.length,
    );
    if (installed) {
      runtime.supportsTopDomains = true;
      if (!cachedFresh || cached.supported !== true) await writeDnrProbe(true);
      return true;
    }

    if (cachedFresh) {
      runtime.supportsTopDomains = cached.supported;
      return runtime.supportsTopDomains;
    }

    const probeRule = {
      id: TOP_DOMAIN_PROBE_RULE_ID,
      priority: 1,
      action: { type: 'block' },
      condition: {
        urlFilter: 'click-extract-top-domains-probe',
        excludedTopDomains: ['capability-probe.invalid'],
      },
    };
    try {
      await updateDynamicRules({ removeRuleIds: [TOP_DOMAIN_PROBE_RULE_ID], addRules: [probeRule] });
      runtime.supportsTopDomains = true;
      await writeDnrProbe(true);
    } catch (error) {
      // Chrome viejo rechaza la propiedad por esquema: pausamos solo por iniciador.
      runtime.supportsTopDomains = false;
      // Solo el rechazo de esquema es definitivo; un fallo transitorio se reintenta.
      if (isDnrSchemaError(error)) await writeDnrProbe(false);
    }
    try {
      await updateDynamicRules({ removeRuleIds: [TOP_DOMAIN_PROBE_RULE_ID], addRules: [] });
    } catch {
      // Un residuo se elimina en la próxima reconciliación de reglas base.
    }
    return runtime.supportsTopDomains;
  }

  // La sonda se agrega y se quita en dos updateDynamicRules no atomicos. Si el worker muere
  // entre ambos, queda una regla bloqueante (id 1999, sin resourceTypes) que infla rulesCount
  // y fuerza un recompilado completo en cada sincronizacion. Se limpia en cada arranque.
  async function removeProbeResidue() {
    try {
      const installed = await getDynamicRules();
      if (installed.some((rule) => Number(rule?.id) === TOP_DOMAIN_PROBE_RULE_ID)) {
        await removeRuleIds([TOP_DOMAIN_PROBE_RULE_ID]);
        runtime.probeResidueRemoved = true;
      }
    } catch {
      // Sin lectura de DNR no hay nada que limpiar; la próxima sincronización lo hace.
    }
  }

  function applySitePauseExclusions(condition, allowlist) {
    if (!allowlist.length) return condition;
    condition.excludedInitiatorDomains = mergeDomains(condition.excludedInitiatorDomains, allowlist);
    // excludedTopDomains cubre peticiones iniciadas dentro de iframes del sitio pausado.
    if (runtime.supportsTopDomains === true) {
      condition.excludedTopDomains = mergeDomains(condition.excludedTopDomains, allowlist);
    }
    return condition;
  }

  function compileRules(settings, cache, dynamicStartId = DYNAMIC_RULE_START_ID) {
    if (!settings.enabled) return [];
    const allowlist = normalizeAllowlist(settings.allowlist);
    const builtinDefinitions = settings.categories.ads === false ? [] : BUILTIN_RULE_DEFINITIONS;
    const builtins = builtinDefinitions.map(([domain, id]) => {
      const condition = {
        urlFilter: `||${domain}^`,
        resourceTypes: [...DEFAULT_RESOURCE_TYPES],
      };
      applySitePauseExclusions(condition, allowlist);
      return dnrRule(condition, 'block', id, 1);
    });
    if (!activeCacheEntries(settings, cache).length) return builtins;

    const maxRules = getLimits().maxGenerationRules;
    const dynamicRules = [];
    const seen = new Set(builtins.map(ruleKey));
    // Las allow rules de listas remotas están estructuralmente prohibidas: el parser las
    // rechaza, normalizeParsedSource las vacía (const allowRules = []) y acá no existe
    // ninguna rama que compila una action 'allow'. No reintroducirla.
    const append = (entry) => {
      if (dynamicRules.length + builtins.length >= maxRules) return;
      const normalized = normalizeNetworkEntry(entry, {}, 'block');
      if (!normalized) return;
      if (normalized.resourceTypesSpecified && !normalized.resourceTypes.length && !normalized.excludedResourceTypes?.length) return;
      const condition = {};
      if (normalized.urlFilter) condition.urlFilter = normalized.urlFilter;
      if (normalized.isUrlFilterCaseSensitive) condition.isUrlFilterCaseSensitive = true;
      const excludedResourceTypes = normalized.excludedResourceTypes || [];
      if (excludedResourceTypes.length) {
        if (normalized.resourceTypesSpecified) {
          const excludedTypes = new Set(excludedResourceTypes);
          const includedResourceTypes = normalized.resourceTypes.filter((type) => !excludedTypes.has(type));
          if (includedResourceTypes.length) condition.resourceTypes = includedResourceTypes;
          else condition.excludedResourceTypes = excludedResourceTypes;
        } else {
          condition.excludedResourceTypes = excludedResourceTypes;
        }
      } else {
        condition.resourceTypes = normalizeResourceTypes(normalized.resourceTypes);
      }
      if (normalized.domainType) condition.domainType = normalized.domainType;
      // Una restriccion que deja la regla muerta se descarta: compilarla sin su positivo
      // la convertiria en un bloqueo global controlado por la lista remota.
      if (!assignDomainConstraint(condition, normalized, 'initiatorDomains', 'excludedInitiatorDomains')) return;
      if (!assignDomainConstraint(condition, normalized, 'requestDomains', 'excludedRequestDomains')) return;
      applySitePauseExclusions(condition, allowlist);
      // Una regla acotada por initiatorDomains que se cruza con la pausa del usuario queda
      // insatisfacible (DNR combina ambas condiciones con AND): no puede matchear nunca. Se
      // descarta en vez de gastar id y cuota; si el usuario saca la pausa, la recompilacion
      // la vuelve a instalar.
      const paused = condition.excludedInitiatorDomains;
      if (Array.isArray(paused) && Array.isArray(condition.initiatorDomains)
        && condition.initiatorDomains.some((domain) => paused.includes(domain))) return;
      // Ultimo filtro antes de DNR: si la condicion no entra en el presupuesto de bytes se
      // recortan los dominios de la lista (las pausas van primero y nunca se tocan).
      if (!trimConditionToByteBudget(condition)) return;
      const priority = normalized.priority === 2 ? 2 : 1;
      const candidate = dnrRule(condition, 'block', dynamicStartId + dynamicRules.length, priority);
      const key = ruleKey({ action: 'block', condition, priority });
      if (seen.has(key)) return;
      seen.add(key);
      dynamicRules.push(candidate);
    };

    const sourceQueues = activeCacheEntries(settings, cache).map(({ source, entry }) => ({
      sourceId: source.id,
      networkRules: getCollection(entry, ['networkRules', 'blockRules', 'networks', 'networkFilters']),
      networkIndex: 0,
      applied: 0,
    }));
    let madeProgress = true;
    while (dynamicRules.length + builtins.length < maxRules && madeProgress) {
      madeProgress = false;
      for (const queue of sourceQueues) {
        if (queue.networkIndex < queue.networkRules.length && dynamicRules.length + builtins.length < maxRules) {
          const before = dynamicRules.length;
          append(queue.networkRules[queue.networkIndex]);
          if (dynamicRules.length > before) queue.applied += 1;
          queue.networkIndex += 1;
          madeProgress = true;
        }
      }
    }
    // Cuantas reglas quedaron REALMENTE instaladas por fuente, y cuantas se siquiera
    // intentaron. La diferencia entre ambas es el recorte por tope de generacion, que
    // antes era silencioso: la UI mostraba el conteo de la cache y decia "cobertura
    // completa" con miles de reglas sin instalar. Ojo con la diferencia de applied a
    // cached: esa NO es un recorte, son reglas rechazadas por calidad (muertas,
    // duplicadas, fuera de presupuesto de bytes) y ya se cuentan en rejectedActions.
    const applied = {};
    for (const queue of sourceQueues) {
      applied[queue.sourceId] = {
        installed: queue.applied,
        considered: queue.networkIndex,
      };
    }
    runtime.appliedRuleCounts = applied;
    return [...builtins, ...dynamicRules];
  }

  function isManagedRule(rule) {
    const id = Number(rule?.id);
    if (!Number.isInteger(id)) return false;
    return (id >= BUILTIN_RULE_START_ID && id <= BUILTIN_RULE_END_ID)
      || (id >= DYNAMIC_RULE_START_ID && id <= DYNAMIC_RULE_END_ID);
  }

  function isDynamicRuleId(id) {
    return Number.isInteger(id) && id >= DYNAMIC_RULE_START_ID && id <= DYNAMIC_RULE_END_ID;
  }

  function dynamicSlotForId(id) {
    if (!isDynamicRuleId(id)) return -1;
    return DYNAMIC_RULE_SLOT_STARTS.findIndex((start) => id >= start && id < start + DYNAMIC_RULE_SLOT_SIZE);
  }

  function occupiedDynamicSlots(rules) {
    const slots = new Set();
    for (const rule of Array.isArray(rules) ? rules : []) {
      const slot = dynamicSlotForId(Number(rule?.id));
      if (slot >= 0) slots.add(slot);
    }
    return slots;
  }

  function nextFreeDynamicSlot(rules) {
    const occupied = occupiedDynamicSlots(rules);
    return DYNAMIC_RULE_SLOT_STARTS.findIndex((_, index) => !occupied.has(index));
  }

  // Solo persiste el estado de compilacion, y SIEMPRE releyendo los settings justo antes de
  // escribir: el snapshot con el que entro la sincronizacion puede estar viejo (otra pagina
  // o un mensaje escribio allowlist/categorias/fuentes en medio) y escribirlo entero
  // revertia esos cambios.
  async function persistCompilationStatus(result) {
    const current = await readSettings();
    if (result.mode === 'degraded') {
      const update = {
        ...current.update,
        status: 'degraded',
        error: result.error,
        reason: 'dnr',
      };
      const next = { ...current, update };
      if (JSON.stringify(current.update) !== JSON.stringify(update)) await writeSettings(next);
      return next;
    }
    if (current.update.reason === 'dnr' && current.update.status !== 'updating') {
      const update = {
        status: 'success',
        error: '',
        lastUpdate: current.update.lastUpdate,
        lastAttempt: current.update.lastAttempt,
        startupRetries: current.update.startupRetries,
      };
      const next = { ...current, update };
      await writeSettings(next);
      return next;
    }
    return current;
  }

  function managedRules(rules) {
    return (Array.isArray(rules) ? rules : []).filter(isManagedRule);
  }

  // Lleva la cuenta desde lecturas reales de getDynamicRules (nunca desde el conteo deseado).
  function noteInstalledRuleCount(rules) {
    runtime.installedRuleCount = managedRules(rules).length;
    runtime.installedRuleCountAt = Date.now();
    return runtime.installedRuleCount;
  }

  let installedCountRead = null;

  // rulesCount sale SIEMPRE de getDynamicRules (lecturas concurrentes comparten viaje).
  async function resolveInstalledRuleCount() {
    if (installedCountRead) return installedCountRead;
    installedCountRead = (async () => {
      try {
        return noteInstalledRuleCount(await getDynamicRules());
      } catch {
        return runtime.installedRuleCount ?? 0;
      } finally {
        installedCountRead = null;
      }
    })();
    return installedCountRead;
  }

  function semanticRuleKey(rule) {
    return ruleKey({
      action: rule?.action || { type: 'block' },
      priority: Number(rule?.priority) || 1,
      condition: rule?.condition || {},
    });
  }

  function semanticRuleSetKey(rules) {
    return managedRules(rules).map(semanticRuleKey).sort();
  }

  function sameRuleSet(left, right) {
    const leftKeys = semanticRuleSetKey(left);
    const rightKeys = semanticRuleSetKey(right);
    return leftKeys.length === rightKeys.length && leftKeys.every((value, index) => value === rightKeys[index]);
  }

  function expectedRuleMatches(actual, expected) {
    if (!actual || Number(actual.id) !== Number(expected.id)) return false;
    if ((actual.action?.type || 'block') !== (expected.action?.type || 'block')) return false;
    const actualCondition = actual.condition || {};
    const expectedCondition = expected.condition || {};
    for (const [key, expectedValue] of Object.entries(expectedCondition)) {
      const actualValue = actualCondition[key];
      if (Array.isArray(expectedValue)) {
        if (!Array.isArray(actualValue) || expectedValue.length !== actualValue.length || expectedValue.some((value) => !actualValue.includes(value))) return false;
      } else if (actualValue !== expectedValue) {
        return false;
      }
    }
    return true;
  }

  async function verifyRuleInstallation(expectedRules, actualRules) {
    const actual = Array.isArray(actualRules) ? actualRules : [];
    return expectedRules.every((expected) => actual.some((rule) => expectedRuleMatches(rule, expected)));
  }

  async function removeRuleIds(ruleIds) {
    const ids = [...new Set((ruleIds || []).filter((id) => Number.isInteger(id)))];
    if (ids.length) await updateDynamicRules({ removeRuleIds: ids, addRules: [] });
  }

  // --- Transacción DNR durable -------------------------------------------------
  // El commit mueve dos generaciones (staging + swap) en varias llamadas no atómicas.
  // Antes de tocar DNR se persiste la intención; si el worker muere, el siguiente
  // worker la lee al arrancar y deshace la generación parcial en vez de heredarla.
  async function readDnrJournal() {
    try {
      const stored = await storageGet(DNR_JOURNAL_KEY);
      const value = stored?.[DNR_JOURNAL_KEY];
      return isObject(value) ? value : null;
    } catch {
      return null;
    }
  }

  async function writeDnrJournal(entry) {
    await storageSet({
      [DNR_JOURNAL_KEY]: {
        phase: cleanText(entry?.phase, 32) || 'staging',
        slot: Number.isInteger(entry?.slot) ? entry.slot : -1,
        stagedIds: [...new Set((entry?.stagedIds || []).filter((id) => Number.isInteger(id)))].slice(0, MAX_GENERATION_RULES),
        at: asTimestamp(entry?.at) || Date.now(),
      },
    });
  }

  async function clearDnrJournal() {
    try {
      await storageRemove(DNR_JOURNAL_KEY);
    } catch {
      // Sin storage no hay journal que reconciliar: la recompilación global lo resuelve.
    }
  }

  // Reconciliación de arranque: una entrada de journal significa que una transacción
  // murió a mitad. Se borran SOLO los ids staged (la generación vieja sigue sirviendo como
  // LKG) y luego la recompilación normal instala la generación deseada.
  async function reconcileDnrJournal() {
    const journal = await readDnrJournal();
    if (!journal) return null;
    runtime.dnrRecoveredTransaction = { phase: journal.phase, stagedRules: journal.stagedIds.length, at: journal.at };
    try {
      const installed = await getDynamicRules();
      const present = new Set(installed.map((rule) => Number(rule.id)));
      const orphan = journal.stagedIds.filter((id) => present.has(id));
      if (orphan.length) await removeRuleIds(orphan);
      await clearDnrJournal();
    } catch (error) {
      // Se deja el journal para el próximo worker: es preferible reintentar la reparación
      // a perder la traza de la transacción rota.
      runtime.compilationError = runtime.compilationError || 'No se pudo reconciliar una transacción DNR interrumpida';
      return journal;
    }
    return journal;
  }

  async function commitRuleGeneration(settings, cache, existingRules) {
    const currentManaged = managedRules(existingRules);
    const currentDynamic = currentManaged.filter((rule) => isDynamicRuleId(Number(rule.id)));
    const currentBuiltins = currentManaged.filter((rule) => !isDynamicRuleId(Number(rule.id)));
    const activeCache = activeCacheEntries(settings, cache);
    const needsDynamic = settings.enabled && activeCache.length > 0;
    const slot = needsDynamic ? nextFreeDynamicSlot(existingRules) : 0;
    if (needsDynamic && slot < 0) throw new Error('No hay una generación DNR libre para staging');
    const dynamicStart = slot >= 0 ? DYNAMIC_RULE_SLOT_STARTS[slot] : DYNAMIC_RULE_START_ID;
    const desiredRules = compileRules(settings, cache, dynamicStart);
    const desiredDynamic = desiredRules.filter((rule) => isDynamicRuleId(Number(rule.id)));
    const desiredBuiltins = desiredRules.filter((rule) => !isDynamicRuleId(Number(rule.id)));

    if (sameRuleSet(existingRules, desiredRules)) {
      noteInstalledRuleCount(existingRules);
      return desiredRules;
    }

    // Núcleo (reglas base) y usuario (listas + pausas) se compilan y se instalan por
    // separado: un fallo en la generación de usuario jamás toca las reglas base.
    const dynamicChanged = !sameRuleSet(currentDynamic, desiredDynamic);
    const builtinsChanged = !sameRuleSet(currentBuiltins, desiredBuiltins);
    const oldDynamicIds = currentDynamic.map((rule) => Number(rule.id));
    const oldBuiltinIds = currentBuiltins.map((rule) => Number(rule.id));
    const stagedIds = [];
    let oldDynamicRemoved = false;
    try {
      if (builtinsChanged && (desiredBuiltins.length || oldBuiltinIds.length)) {
        await updateDynamicRules({ removeRuleIds: oldBuiltinIds, addRules: desiredBuiltins });
        const afterBuiltins = await getDynamicRules();
        if (!await verifyRuleInstallation(desiredBuiltins, afterBuiltins)) {
          throw new Error('La verificación de reglas base falló');
        }
      }

      if (dynamicChanged) {
        // Intención durable ANTES de la primera escritura: sin journal no hay commit.
        try {
          await writeDnrJournal({
            phase: 'staging',
            slot,
            stagedIds: desiredDynamic.map((rule) => Number(rule.id)),
          });
        } catch {
          throw new Error('No se pudo registrar la transacción DNR: sin registro durable no se reemplaza la generación activa');
        }
        if (desiredDynamic.length) {
          await updateDynamicRules({ addRules: desiredDynamic, removeRuleIds: [] });
          stagedIds.push(...desiredDynamic.map((rule) => Number(rule.id)));
          const afterAdd = await getDynamicRules();
          if (!await verifyRuleInstallation(desiredDynamic, afterAdd)) throw new Error('La nueva generación no coincide con getDynamicRules');
        }

        if (oldDynamicIds.length) {
          await writeDnrJournal({ phase: 'swapping', slot, stagedIds });
          await removeRuleIds(oldDynamicIds);
          oldDynamicRemoved = true;
        }
      }

      const finalRules = await getDynamicRules();
      noteInstalledRuleCount(finalRules);
      // Si no recompilamos dinámicas, su generación vieja sigue en su slot: se valida
      // semánticamente (los IDs del slot viejo son intencionales).
      const finalOk = dynamicChanged
        ? await verifyRuleInstallation(desiredRules, finalRules)
        : sameRuleSet(finalRules, desiredRules);
      if (!finalOk) throw new Error('La generación final no coincide con getDynamicRules');
      // Transacción confirmada: la siguiente escritura al storage no vuelve a dispararla.
      await clearDnrJournal();
      return desiredRules;
    } catch (error) {
      if (!oldDynamicRemoved && stagedIds.length) {
        try {
          await removeRuleIds(stagedIds);
          await clearDnrJournal();
        } catch {
          // La generación anterior sigue activa; se deja el journal para que el próximo
          // worker deshaga la parcial y se marca degradado sin borrar la regla buena.
        }
      }
      throw error;
    }
  }

  // Huella de las ENTRADAS que alimentan compileRules (ajustes + revisiones de la cache).
  // Es barata a proposito: no serializa las ~14.500 reglas, solo ids, revisiones, toggles y
  // el resultado de la sonda de excludedTopDomains.
  function ruleInputsFingerprint(settings, cache) {
    const sources = activeCacheEntries(settings, cache)
      .map(({ source, entry }) => [
        source.id,
        cleanText(entry?.revision || entry?.checksum, 40),
        Array.isArray(entry?.networkRules) ? entry.networkRules.length : 0,
      ])
      .sort();
    const toggles = [...Object.values(settings.sources), ...settings.customSources]
      .map((source) => `${source.id}:${source.enabled ? 1 : 0}`)
      .sort();
    return revisionForText(stableValue({
      enabled: settings.enabled,
      categories: settings.categories,
      allowlist: settings.allowlist,
      topDomains: runtime.supportsTopDomains,
      toggles,
      sources,
    }));
  }

  // Sync reactivo (por escritura de settings/cache desde cualquier contexto). Antes cada
  // escritura re-leia DNR y recompilara la generacion completa; una sola actualizacion hace
  // 4-5 escrituras y eso son 4-5 recompilaciones para el mismo conjunto de reglas. Ahora:
  // (1) se agrupan las rafagas con un debounce y (2) si la huella de entradas no cambio, no
  // se toca DNR. Las rutas explicitas (init, popup, options, alarm) siempre compilan entero.
  function scheduleReactiveSync() {
    if (runtime.reactiveSyncTimer !== null) return;
    runtime.reactiveSyncTimer = setTimeout(() => {
      runtime.reactiveSyncTimer = null;
      void synchronizeFromStorageChange().catch(() => {});
    }, REACTIVE_SYNC_DEBOUNCE_MS);
  }

  function synchronizeFromStorageChange() {
    return withSyncLock(async () => {
      const settings = await ensureSettings();
      const cache = await readCache();
      const fingerprint = ruleInputsFingerprint(settings, cache);
      if (lastCompiledFingerprint && fingerprint === lastCompiledFingerprint) return settings;
      return synchronizeRulesUnsafe({ settings, cache });
    });
  }

  async function synchronizeRulesUnsafe(preloaded) {
    const settings = preloaded?.settings || await ensureSettings();
    const cache = preloaded?.cache || await readCache();
    const fingerprint = ruleInputsFingerprint(settings, cache);

    let existingRules = [];
    try {
      existingRules = await getDynamicRules();
      noteInstalledRuleCount(existingRules);
    } catch {
      lastCompiledFingerprint = null;
      runtime.lastCompiledRuleCount = 0;
      runtime.compilationMode = 'degraded';
      runtime.compilationError = 'No se pudieron leer las reglas dinámicas';
      await persistCompilationStatus({ mode: 'degraded', error: runtime.compilationError });
      return settings;
    }

    if (settings.allowlist.length && runtime.supportsTopDomains === null) {
      await detectTopDomainsSupport(existingRules);
    }

    try {
      const desiredRules = await commitRuleGeneration(settings, cache, existingRules);
      runtime.lastCompiledRuleCount = desiredRules.length;
      const builtinRuleCount = desiredRules.filter((rule) => !isDynamicRuleId(Number(rule.id))).length;
      runtime.compilationMode = settings.enabled
        ? (desiredRules.length > builtinRuleCount ? 'dynamic' : builtinRuleCount ? 'builtins' : 'disabled')
        : 'disabled';
      runtime.compilationError = '';
      // Solo cacheamos la huella si la compilacion termino bien: en degradado el proximo
      // sync reactivo tiene que reintentar el camino completo.
      lastCompiledFingerprint = fingerprint;
      return await persistCompilationStatus({ mode: runtime.compilationMode });
    } catch (error) {
      lastCompiledFingerprint = null;
      let activeRules = managedRules(existingRules);
      try {
        activeRules = managedRules(await getDynamicRules());
      } catch {
        // Conservamos el conteo leído antes del fallo.
      }
      runtime.lastCompiledRuleCount = activeRules.length;
      runtime.compilationMode = 'degraded';
      runtime.compilationError = error.message || 'No se pudo instalar la generación DNR';
      noteInstalledRuleCount(activeRules);
      await persistCompilationStatus({ mode: 'degraded', error: runtime.compilationError });
      return settings;
    }
  }

  function synchronizeRules() {
    return withSyncLock(synchronizeRulesUnsafe);
  }

  function compiledErrorIfNeeded(settings) {
    if (runtime.compilationMode === 'degraded') {
      return runtime.compilationError || settings.update.error || 'El bloqueo está en modo degradado';
    }
    return settings.update.error || '';
  }

  function createAlarm(name, alarmInfo) {
    return invokeChrome(globalThis.chrome?.alarms, 'create', name, alarmInfo)
      .then(() => true);
  }

  async function ensureAlarm() {
    if (!globalThis.chrome?.alarms) throw new Error('El permiso alarms no está disponible');
    const existing = await invokeChrome(globalThis.chrome.alarms, 'get', ALARM_NAME);
    if (existing?.periodInMinutes === ALARM_PERIOD_MINUTES) return true;
    await createAlarm(ALARM_NAME, {
      // Jitter en la primera ejecucion: sin esto todas las instalaciones se despiertan a
      // la misma hora y golpean easylist.to en el mismo minuto. Solo afecta al delay
      // inicial, asi que la comprobacion de idempotencia (periodInMinutes) sigue valiendo.
      delayInMinutes: existing ? ALARM_PERIOD_MINUTES : 1 + Math.random() * 11,
      periodInMinutes: ALARM_PERIOD_MINUTES,
    });
    return true;
  }

  async function approximateStorageBytes(settings, cache) {
    try {
      const bytes = await storageBytesInUse([SETTINGS_KEY, CACHE_KEY, COSMETIC_CACHE_KEY, PREVIOUS_CACHE_KEY]);
      if (Number.isFinite(Number(bytes))) return Number(bytes);
    } catch {
      // El cálculo local sirve para navegadores o mocks sin getBytesInUse.
    }
    try {
      return UTF8_ENCODER ? UTF8_ENCODER.encode(JSON.stringify({ settings, cache })).byteLength : 0;
    } catch {
      return 0;
    }
  }

  function contextUrl(context) {
    if (typeof context === 'string') return context;
    return context?.url || context?.origin || context?.sender?.url || context?.tab?.url || '';
  }

  async function activeTabUrl() {
    if (!globalThis.chrome?.tabs?.query) return '';
    try {
      const tabs = await invokeChrome(globalThis.chrome.tabs, 'query', { active: true, currentWindow: true });
      const tab = Array.isArray(tabs)
        ? tabs.find((candidate) => /^https?:\/\//i.test(candidate?.url || ''))
        : null;
      return tab?.url || '';
    } catch {
      return '';
    }
  }

  function siteAllowed(domain, allowlist) {
    if (!domain) return false;
    // Coincide con la semántica real de DNR: una excepción cubre el host y sus subdominios.
    return allowlist.some((entry) => domain === entry || domain.endsWith(`.${entry}`));
  }

  function coveringAllowlistEntry(domain, allowlist) {
    if (!domain) return '';
    return allowlist.find((entry) => domain !== entry && domain.endsWith(`.${entry}`)) || '';
  }

  // Que entrada deja este sitio en pausa: la exacta si existe, si no la padre que lo
  // cubre. Sin esto la UI solo sabe "esta pausado" y, con padre+hijo, quitar el hijo
  // parece no hacer nada (el padre sigue pausando) sin explicacion.
  function pauseOwner(domain, allowlist) {
    if (!domain) return '';
    if (allowlist.includes(domain)) return domain;
    return coveringAllowlistEntry(domain, allowlist);
  }

  function cosmeticRuleCount(settings, cache) {
    if (!settings.enabled || !settings.cosmetic) return 0;
    const seen = new Set();
    for (const { entry } of activeCacheEntries(settings, cache)) {
      for (const rule of getCollection(entry, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding'])) {
        seen.add(typeof rule === 'string' ? `s:${rule}` : `j:${ruleKey(rule)}`);
      }
    }
    return seen.size;
  }

  // Presupuesto de la cache derivado de la cuota REAL de storage.local, no del supuesto.
  // Chrome subio storage.local de 5 MB (Chrome 112) a 10 MB (Chrome 114); el manifest exige
  // 120, asi que hoy siempre hay 10 MB, pero depender del numero en vez de la API es
  // depender de una constante que puede quedar viejo. Con un divisor de 3 el primer
  // intento de escritura (cache + cosmetica + copia anterior) entra siempre; y el tope de
  // 4 MB sigue mandando, asi que la derivacion solo puede REDUCIR el presupuesto.
  function storageQuotaBytes() {
    const quota = Number(globalThis.chrome?.storage?.local?.QUOTA_BYTES);
    return Number.isFinite(quota) && quota > 0 ? quota : 0;
  }

  function cacheBudgetBytes() {
    const quota = storageQuotaBytes();
    if (!quota) return CACHE_MAX_BYTES;
    return Math.min(CACHE_MAX_BYTES, Math.floor(quota / STORAGE_COPIES_PER_COMMIT));
  }

  function sourceStates(settings, cache) {
    const now = Date.now();
    const appliedCounts = runtime.appliedRuleCounts || {};
    return allSources(settings).map((source) => {
      const entry = cacheEntries(cache)[source.id];
      const ageMs = cacheAgeMs(source.lastSuccess || entry?.cachedAt, now);
      const networkRuleCount = getCollection(entry, ['networkRules', 'blockRules', 'networks', 'networkFilters']).length;
      // installed/considered = lo que quedo en DNR / lo que se llego a intentar. null =
      // todavia no se compilo en este worker, y entonces no se inventa nada: se usa solo
      // el truncado de la entrada de cache.
      const counts = appliedCounts[source.id] || null;
      const installedRuleCount = counts ? counts.installed : null;
      const consideredRuleCount = counts ? counts.considered : null;
      // Recortada por el tope de generacion = habia reglas que ni se intentaron.
      const cutByBudget = consideredRuleCount !== null && consideredRuleCount < networkRuleCount;
      return {
        id: source.id,
        title: source.title,
        category: source.category,
        url: source.url,
        builtin: source.builtin,
        enabled: source.enabled,
        active: sourceActive(settings, source),
        hasCache: isObject(entry),
        // Recortada por limites: por el parser o el presupuesto de bytes (truncated en la
        // entrada de cache), o porque el tope de generacion impidio instalar parte de las
        // reglas. Antes ese segundo caso era invisible y la UI decia cobertura completa.
        partial: isObject(entry) && (entry.truncated === true || cutByBudget),
        // Vencida: hay cache pero su antiguedad supera la politica, o no es confiable
        // (nunca se descargó, o el reloj local retrocedió). Un rollback del reloj NUNCA
        // puede volver fresca una cache vieja.
        stale: isObject(entry) && isCacheStale(source.lastSuccess || entry.cachedAt, now),
        ageMs,
        networkRuleCount,
        // installedRuleCount es lo que quedo en DNR de verdad; consideredRuleCount es lo
        // que se llego a intentar. installed < considered = rechazos de calidad (ya
        // contados en rejectedActions); considered < networkRuleCount = recorte por tope.
        installedRuleCount,
        consideredRuleCount,
        allowRuleCount: getCollection(entry, ['allowRules', 'allows', 'allowFilters', 'exceptions']).length,
        cosmeticRuleCount: getCollection(entry, ['cosmeticRules', 'cosmetic', 'cosmeticFilters', 'elementHiding']).length,
        rejectedActions: entry?.rejectedActions || { allow: 0, redirect: 0, header: 0 },
        lastFetched: source.lastFetched,
        lastSuccess: source.lastSuccess,
        lastError: source.lastError,
        error: source.lastError,
      };
    });
  }

  // Edad de un timestamp guardado, a prueba de rollback del reloj. Devuelve null cuando
  // la edad NO es confiable: nunca se descargado, o el reloj local esta atras.
  function cacheAgeMs(timestamp, now = Date.now()) {
    const value = asTimestamp(timestamp) || 0;
    if (!value) return null;
    if (value > now + CLOCK_SKEW_TOLERANCE_MS) return null;
    return Math.max(0, now - value);
  }

  // Vencida = la cache existe pero su edad no es confiable, o excede la politica. Se
  // declara en la UI en vez de seguir presentando "Cobertura activa" como si nada.
  function isCacheStale(timestamp, now = Date.now()) {
    const age = cacheAgeMs(timestamp, now);
    return age === null || age > STALE_AFTER_MS;
  }

  function filterVersion(cache) {
    let latest = 0;
    for (const entry of Object.values(cacheEntries(cache))) {
      latest = Math.max(latest, asTimestamp(entry?.cachedAt) || 0);
    }
    return latest;
  }

  async function getState(context = {}) {
    const settings = await readSettings();
    const cache = await readCache();
    const url = contextUrl(context) || await activeTabUrl();
    const domain = normalizeDomain(url);
    const storageBytes = await approximateStorageBytes(settings, cache);
    const updateStatus = runtime.compilationMode === 'degraded' ? 'degraded' : settings.update.status;
    const sourceList = sourceStates(settings, cache);
    const trimmedSources = sourceList.filter((source) => source.partial && source.hasCache).length;
    const staleSources = sourceList.filter((source) => source.stale && source.active).length;
    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      enabled: settings.enabled,
      cosmetic: settings.cosmetic,
      autoUpdate: settings.autoUpdate,
      allowlist: [...settings.allowlist],
      categories: { ...settings.categories },
      sources: sourceList,
      // Cuantas listas quedaron recortadas por los limites (cuota por fuente o presupuesto
      // de bytes). No es un fallo de actualizacion, es cobertura menor que la publicada:
      // se informa aparte para no mentir ni generar un aviso permanente.
      trimmedSources: trimmedSources,
      // Eje propio, explicito y legible por maquina: "la cobertura esta recortada" es un
      // hecho distinto de "la actualizacion fallo". Sin esto la UI tiene que deducirlo de
      // trimmedSources y el aviso se pierde en cuanto hay otro problema que mostrar.
      coverageStatus: trimmedSources > 0 ? 'trimmed' : 'complete',
      // Cuantas listas servidas estan vencidas. Es un eje aparte del recorte: una lista
      // puede estar completa y al mismo tiempo tener semanas sin actualizarse.
      staleSources: staleSources,
      staleAfterDays: Math.round(STALE_AFTER_MS / 86_400_000),
      customSources: settings.customSources.map((source) => ({
        id: source.id,
        title: source.title,
        category: source.category,
        url: source.url,
        enabled: source.enabled,
      })),
      siteAllowed: siteAllowed(domain, settings.allowlist),
      // Que entrada es la responsable de la pausa (exacta o padre). Permite decir
      // "en pausa por ejemplo.com" en vez de un booleano opaco.
      sitePausedBy: pauseOwner(domain, settings.allowlist),
      sitePauseTopFrame: runtime.supportsTopDomains === true,
      domain,
      rulesCount: settings.enabled ? await resolveInstalledRuleCount() : 0,
      desiredRuleCount: runtime.lastCompiledRuleCount,
      cosmeticRuleCount: cosmeticRuleCount(settings, cache),
      // `sourceCount` es el conteo de fuentes ACTIVAS (la UI lo rotula así); no se expone
      // un "total" separado para no invitar a mezclar ambos números.
      sourceCount: activeSources(settings).length,
      lastUpdate: settings.update.lastUpdate,
      lastUpdateAttempt: settings.update.lastAttempt,
      filterVersion: filterVersion(cache),
      updateStatus,
      updating: Boolean(updatePromise || queuedUpdatePromise || resetPromise || sourceMutationPromise),
      error: compiledErrorIfNeeded(settings),
      storageBytes,
    };
  }

  async function diagnostics() {
    const state = await getState();
    const settings = await readSettings();
    const cache = await readCache();
    let alarm = null;
    try {
      alarm = await invokeChrome(globalThis.chrome?.alarms, 'get', ALARM_NAME);
    } catch {
      alarm = null;
    }
    return {
      ...state,
      diagnostics: {
        storageKeys: [SETTINGS_KEY, CACHE_KEY, COSMETIC_CACHE_KEY, PREVIOUS_CACHE_KEY, DNR_PROBE_KEY, DNR_JOURNAL_KEY],
        schemaVersion: SCHEMA_VERSION,
        cacheSchemaVersion: CACHE_SCHEMA_VERSION,
        limits: {
          ...getLimits(),
          sourceQuotas: SOURCE_QUOTAS,
          customCacheTargets: CUSTOM_CACHE_TARGETS,
          maxCustomSources: MAX_CUSTOM_SOURCES,
        },
        // La aritmetica del presupuesto de compilacion, auditable sin calcular nada a mano.
        // Si builtinNetworkQuota + customCacheTargets.network supera generationBudget, las
        // ultimas fuentes del round-robin se quedan sin instalar y ahora eso se declara.
        // La cuota real observada y el presupuesto que se deriva de ella. Con las tres
        // copias que escribe un commit, budget x 3 tiene que entrar en la cuota.
        storageBudget: {
          quotaBytes: storageQuotaBytes() || null,
          cacheBudgetBytes: Math.min(getLimits().maxCacheBytes, cacheBudgetBytes()),
          fallbackCacheBytes: CACHE_MAX_BYTES,
          copiesPerCommit: STORAGE_COPIES_PER_COMMIT,
        },
        ruleBudget: {
          builtinNetworkQuota: BUILTIN_SOURCES.reduce((total, source) => (
            total + (SOURCE_QUOTAS[source.id]?.network || 0)
          ), 0),
          customNetworkTarget: CUSTOM_CACHE_TARGETS.network,
          generationBudget: getLimits().maxGenerationRules,
          appliedBySource: { ...(runtime.appliedRuleCounts || {}) },
        },
        staleness: {
          staleAfterDays: Math.round(STALE_AFTER_MS / 86_400_000),
          clockSkewToleranceHours: Math.round(CLOCK_SKEW_TOLERANCE_MS / 3_600_000),
          staleSources: state.staleSources,
          alarmPeriodMinutes: ALARM_PERIOD_MINUTES,
          alarmJitterMinutes: 11,
        },
        alarm: alarm
          ? {
              name: alarm.name,
              periodInMinutes: alarm.periodInMinutes,
              scheduled: Number.isFinite(Number(alarm.scheduledTime)),
            }
          : null,
        compilation: {
          mode: runtime.compilationMode,
          ruleCount: runtime.lastCompiledRuleCount,
          installedRuleCount: await resolveInstalledRuleCount(),
          managedDynamicRange: [DYNAMIC_RULE_START_ID, DYNAMIC_RULE_END_ID],
          dynamicSlots: DYNAMIC_RULE_SLOT_STARTS,
          generationRuleLimit: getLimits().maxGenerationRules,
          reservedRuleHeadroom: RESERVED_RULE_HEADROOM,
        },
        security: {
          pinnedUpdateHosts: { ...PINNED_UPDATE_HOSTS },
          automaticUpdates: 'builtins-only',
          customSourcesRequirePermission: true,
          recoveredTransaction: runtime.dnrRecoveredTransaction || null,
          startupRetries: settings.update.startupRetries,
          startupReason: settings.update.reason === 'startup' ? 'startup-error' : '',
        },
        update: {
          status: state.updateStatus,
          lastUpdate: settings.update.lastUpdate,
          lastAttempt: settings.update.lastAttempt,
          error: settings.update.error,
        },
        filterCapabilities: {
          parser: true,
          cosmeticCss: true,
          sourceValidation: true,          domainNormalization: true,
        },
        sources: sourceStates(settings, cache).map((source) => ({
          ...source,
          validatorsPresent: {
            etag: Boolean(findSource(settings, source.id)?.etag),
            lastModified: Boolean(findSource(settings, source.id)?.lastModified),
          },
        })),
      },
    };
  }

  async function updateSourceMetadata(settings, results, lastUpdate) {
    const now = Date.now();
    const next = JSON.parse(JSON.stringify(settings));
    const successes = results.filter((result) => result.ok).length;
    const failures = results.length - successes;
    // El recorte de una lista NO se mezcla en el estado de la actualizacion. Con las
    // cuotas por fuente (easylist tops en 6.000 reglas de red) las listas reales se
    // recortan siempre, asi que reportarlo como "partial" dejaria un aviso permanente
    // sin informacion. Se informa como capacidad de la cache: sources[].partial.
    for (const result of results) {
      const source = findSource(next, result.sourceId);
      if (!source || (result.sourceUrl && source.url !== result.sourceUrl)) continue;
      source.lastFetched = now;
      source.lastSuccess = result.ok ? now : source.lastSuccess;
      source.lastError = result.ok ? '' : result.error;
      if (result.ok && result.notModified) {
        source.etag = result.etag || source.etag;
        source.lastModified = result.lastModified || source.lastModified;
      } else if (result.ok) {
        source.etag = result.etag || '';
        source.lastModified = result.lastModified || '';
      }
    }
    next.update.lastAttempt = now;
    if (lastUpdate) next.update.lastUpdate = lastUpdate;
    if (!results.length || !failures) {
      next.update.status = 'success';
      next.update.error = '';
    } else if (successes) {
      next.update.status = 'partial';
      next.update.error = `${failures} fuente${failures === 1 ? '' : 's'} no se pudo actualizar`;
    } else {
      const entries = cacheEntries(await readCache());
      const hasCache = results.some((result) => isObject(entries[result.sourceId]));
      next.update.status = hasCache ? 'degraded' : 'error';
      next.update.error = `${failures} fuente${failures === 1 ? '' : 's'} no se pudo actualizar`;
    }
    delete next.update.reason;
    return next;
  }

  async function readResponseText(response, maximumBytes) {
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > maximumBytes) {
      await response.body?.cancel?.().catch(() => {});
      throw new Error('La respuesta supera el límite permitido');
    }
    if (!response.body?.getReader) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > maximumBytes) throw new Error('La respuesta supera el límite permitido');
      return new TextDecoder().decode(buffer);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('La respuesta supera el límite permitido');
      }
      chunks.push(value);
    }
    let text = '';
    for (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
    return text + decoder.decode();
  }

  // El permiso de host es lo único que impide que el service worker pida cualquier
  // origen (CORS no es una frontera de seguridad). Las listas integradas están pinneadas
  // a un host exacto; las personalizadas solo se descargan con permiso concedido.
  function hostPermissionPattern(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') return null;
      return `${parsed.origin}/*`;
    } catch {
      return null;
    }
  }

  async function hasHostPermission(url) {
    const api = globalThis.chrome?.permissions;
    // Sin API de permisos (tests, navegadores sin support) no se bloquea el download.
    if (!api || typeof api.contains !== 'function') return true;
    const pattern = hostPermissionPattern(url);
    if (!pattern) return false;
    try {
      return await api.contains({ origins: [pattern] }) === true;
    } catch {
      return false;
    }
  }

  async function assertPinnedSourceUrl(source, url) {
    if (source.builtin) {
      // Se pinnea el origen completo (esquema + host + puerto), no solo el hostname.
      const pinned = PINNED_UPDATE_HOSTS[source.id];
      const origin = new URL(url).origin.toLowerCase();
      if (!pinned || origin !== `https://${pinned}`) {
        throw new Error(`La fuente integrada ${source.id} apunta a un origen no permitido (${origin || 'desconocido'})`);
      }
      return;
    }
    if (!await hasHostPermission(url)) {
      const host = new URL(url).hostname;
      throw new Error(`Falta permiso de acceso a ${host}. Otorgalo desde la página de opciones para usar esa lista.`);
    }
  }

  async function fetchAndParseSource(source, previousEntry, options, settings, deadlineAt = 0) {
    // El presupuesto restante acota el timeout de este fetch: si no queda tiempo, no se
    // intenta. Se reporta como fallo con motivo propio para que el estado sea honesto.
    const remaining = Number.isFinite(deadlineAt) ? deadlineAt - Date.now() : Infinity;
    if (remaining <= 0) {
      return {
        ok: false,
        sourceId: source.id,
        sourceUrl: source.url,
        error: 'Se agotó el tiempo de la actualización',
      };
    }
    try {
      const url = await strictSourceUrl(source.url);
      await assertPinnedSourceUrl(source, url);
      const controller = new AbortController();
      // min(timeout por fetch, presupuesto restante): el deadline total manda.
      const budgetMs = Math.max(1, Math.min(getLimits().fetchTimeoutMs, remaining));
      const timeout = setTimeout(() => controller.abort(), budgetMs);
      const headers = { Accept: 'text/plain, text/*;q=0.9' };
      if (!options.force) {
        if (source.etag) headers['If-None-Match'] = source.etag;
        if (source.lastModified) headers['If-Modified-Since'] = source.lastModified;
      }
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers,
          redirect: 'error',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        const contentType = String(response.headers.get('content-type') || '').toLowerCase();
        if (/(?:text\/html|application\/xhtml|application\/json)/.test(contentType)) {
          throw new Error('La fuente devolvió un formato inesperado');
        }
        // Para las integradas el origen esta pinneado y es nuestro: exigimos text/plain en
        // vez de solo rechazar html/json. Una lista que llega como otra cosa (pagina de
        // error, portal cautivo, home del host) no es una lista. Las personalizadas siguen
        // con la lista de rechazo: de un origen arbitrario no se puede exigir mas.
        if (source.builtin && !/^text\/plain\b/.test(contentType)) {
          throw new Error(`La fuente integrada ${source.id} no devolvió una lista de filtros (${contentType || 'sin content-type'})`);
        }
        if (response.url) {
          const requestedUrl = new URL(url);
          const finalUrl = new URL(response.url);
          if (finalUrl.origin !== requestedUrl.origin) throw new Error('La fuente cambió de origen');
        }
        const etag = cleanHeader(response.headers.get('etag'), 512);
        const lastModified = cleanHeader(response.headers.get('last-modified'), 512);
        if (response.status === 304) {
          if (!isObject(previousEntry)) throw new Error('La fuente confirmó una versión sin caché local');
          const replayError = provenanceError(previousEntry, { metadata: { lastModified } }, { lastModified });
          if (replayError) throw new Error(replayError);
          return { ok: true, notModified: true, sourceId: source.id, sourceUrl: source.url, etag, lastModified };
        }
        if (!response.ok) throw new Error('El servidor no devolvió la lista de filtros');
        const text = await readResponseText(response, getLimits().maxFetchBytes);
        const quota = sourceQuota(source, settings);
        const parsed = await Promise.resolve(getFiltersApi().parseFilterList(text, {
          sourceId: source.id,
          sourceUrl: source.url,
          title: source.title,
          category: source.category,
          maxNetworkRules: Math.min(quota.network, getLimits().maxNetworkRules),
          maxCosmeticRules: Math.min(quota.cosmetic, getLimits().maxCosmeticRules),
        }));
        const replayError = provenanceError(previousEntry, parsed, { lastModified });
        if (replayError) throw new Error(replayError);
        return {
          ok: true,
          sourceId: source.id,
          sourceUrl: source.url,
          etag,
          lastModified,
          entry: normalizeParsedSource(parsed, source, text, settings, { lastModified }),
        };
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      return {
        ok: false,
        sourceId: source.id,
        sourceUrl: source.url,
        error: cleanText(error?.message || 'No se pudo descargar o procesar la fuente', 160),
      };
    }
  }

  async function mapWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const run = async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    };
    const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, run);
    await Promise.all(workers);
    return results;
  }

  async function performUpdate(options = {}) {
    getFiltersApi();
    const settings = await readSettings();
    if (!settings.enabled && !options.force) return synchronizeRules().then(() => getState(options));

    const requestedIds = normalizeRequestedIds(
      Array.isArray(options.sourceIds) ? options.sourceIds : options.sources,
    );
    // Descarga automática = la que dispara el alarm o el arranque, sin que el usuario
    // pulse nada: ahí solo se tocan las listas integradas (hosts pinneados). Las fuentes
    // personalizadas exigen una acción explícita (botón "Actualizar" o addSource).
    const automatic = !requestedIds && options.manual !== true && options.force !== true;
    const candidates = allSources(settings).filter((source) => {
      if (requestedIds) return requestedIds.has(source.id);
      if (automatic && !source.builtin) return false;
      return sourceActive(settings, source);
    });
    if (requestedIds) {
      for (const id of requestedIds) {
        if (!findSource(settings, id)) throw new Error('La fuente indicada no existe');
      }
    }
    if (!candidates.length) return synchronizeRules().then(() => getState(options));

    const startedAt = Date.now();
    await withSyncLock(async () => {
      const current = await readSettings();
      await writeSettings({
        ...current,
        update: {
          ...current.update,
          status: 'updating',
          lastAttempt: startedAt,
          error: '',
        },
      });
    });

    const cache = await readCache();
    // Deadline TOTAL de la pasada, no solo timeout por fetch. Sin esto el peor caso era
    // emergente (ceil(candidatos / 3) x 30 s) y dependia de dos topes que pueden cambiar:
    // si MAX_CUSTOM_SOURCES o fetchTimeoutMs suben, el budget del service worker se
    // rompe sin que nadie lo note. Con el deadline, cada fetch toma como timeout lo que
    // queda del presupuesto y nadie puede pasarse.
    const deadlineAt = Date.now() + getLimits().updateBudgetMs;
    const results = await mapWithConcurrency(candidates, 3, (source) => (
      fetchAndParseSource(source, cacheEntries(cache)[source.id], options, settings, deadlineAt)
    ));
    const settingsBeforeCacheWrite = await readSettings();
    const applicableResults = results.filter((result) => {
      const currentSource = findSource(settingsBeforeCacheWrite, result.sourceId);
      return currentSource && currentSource.url === result.sourceUrl;
    });
    const successfulNewEntries = applicableResults.filter((result) => result.ok && result.entry);
    const applicableEntries = successfulNewEntries;
    const currentCache = await readCache();
    const previousCache = cloneCache(currentCache);
    const candidateCache = cloneCache(currentCache);
    for (const result of applicableEntries) candidateCache.sources[result.sourceId] = result.entry;
    const beforePolicy = JSON.stringify(candidateCache);
    const nextCache = enforceCachePolicy(candidateCache, settingsBeforeCacheWrite);
    const cacheChanged = applicableEntries.length > 0 || JSON.stringify(nextCache) !== beforePolicy;
    if (cacheChanged) {
      nextCache.metadata = {
        ...(nextCache.metadata || {}),
        pending: true,
        generation: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      };
      await writePendingCache(nextCache, previousCache);
    }

    const lastUpdate = applicableEntries.length ? Date.now() : null;
    let compilationFailed = false;
    try {
      await synchronizeRules();
      compilationFailed = runtime.compilationMode === 'degraded';
    } catch {
      compilationFailed = true;
    }

    if (compilationFailed && cacheChanged) {
      await writeCachePair(previousCache);
      await storageRemove(PREVIOUS_CACHE_KEY);
      try {
        await synchronizeRules();
      } catch {
        // El estado de fallback ya queda marcado como degradado.
      }
    } else if (cacheChanged) {
      const committedCache = await readCache();
      committedCache.metadata = { ...(committedCache.metadata || {}), pending: false };
      delete committedCache.metadata.generation;
      await writeCachePair(committedCache);
      await storageRemove(PREVIOUS_CACHE_KEY);
    }

    await withSyncLock(async () => {
      const current = await readSettings();
      const merged = await updateSourceMetadata(current, applicableResults, lastUpdate);
      if (compilationFailed) {
        merged.update.status = 'degraded';
        merged.update.error = 'Las reglas extensas no se pudieron instalar; se conserva la última versión válida';
        merged.update.reason = 'dnr';
      }
      await writeSettings(merged);
    });
    return getState(options);
  }

  async function performUpdateSafely(options = {}) {
    try {
      return await performUpdate(options);
    } catch (error) {
      await withSyncLock(async () => {
        try {
          const settings = await readSettings();
          if (settings.update.status === 'updating') {
            await writeSettings({
              ...settings,
              update: {
                ...settings.update,
                status: 'error',
                error: 'La actualización no se pudo completar',
              },
            });
          }
        } catch {
          // El error original se propaga aunque storage siga unavailable.
        }
      });
      throw error;
    }
  }

  // Single-flight con cola: si ya hay una descarga corriendo, un pedido explícito del
  // usuario NO se descarta ni se diluye en el vuelo anterior. Se encola, espera su turno y
  // devuelve el estado de SU propia actualización. Solo se encadenan pedidos explícitos:
  // una revisión automática encima de otra automática es redundante (la próxima alarma la
  // cubre) y costaría una descarga completa de más.
  function updateFilters(options = {}) {
    const explicit = options.manual === true || options.force === true || Array.isArray(options.sourceIds);
    if (updatePromise) {
      if (!explicit) return updatePromise;
      queuedUpdateOptions = { ...queuedUpdateOptions, ...options };
      if (!queuedUpdatePromise) {
        // Sin este segundo handler, un fallo de la descarga en vuelo se llevaba por delante
        // el pedido explicito que el usuario habia encolado (y le devolvia su error).
        queuedUpdatePromise = updatePromise.then(() => {
          const next = queuedUpdateOptions;
          queuedUpdateOptions = null;
          queuedUpdatePromise = null;
          return next ? updateFilters(next) : undefined;
        }, () => {
          const next = queuedUpdateOptions;
          queuedUpdateOptions = null;
          queuedUpdatePromise = null;
          return next ? updateFilters(next) : undefined;
        });
      }
      return queuedUpdatePromise;
    }
    updatePromise = withUpdateLock(() => performUpdateSafely(options))
      .finally(() => {
        updatePromise = null;
      });
    return updatePromise;
  }

  function resetFilters() {
    if (resetPromise) return resetPromise;
    resetPromise = withUpdateLock(async () => {
      await withSyncLock(async () => {
        await storageRemove(CACHE_KEY);
        await storageRemove(COSMETIC_CACHE_KEY);
        await storageRemove(PREVIOUS_CACHE_KEY);
        await writeSettings(defaultSettings());
        await synchronizeRulesUnsafe();
      });
      return performUpdateSafely({});
    }).finally(() => {
      resetPromise = null;
    });
    return resetPromise;
  }

  async function setBooleanSetting(message) {
    const key = message.key
      || message.setting
      || ['enabled', 'cosmetic', 'autoUpdate', 'cosmeticHeuristics'].find((name) => hasOwn(message, name));
    if (!['enabled', 'cosmetic', 'autoUpdate', 'cosmeticHeuristics'].includes(key)) {
      throw new Error('Ajuste de bloqueo inválido');
    }
    const rawValue = hasOwn(message, 'value') ? message.value : message[key];
    if (rawValue === undefined) throw new Error('Falta el valor del ajuste');
    const value = asBoolean(rawValue, Boolean(key === 'enabled' || key === 'cosmetic' || key === 'autoUpdate'));
    await withSyncLock(async () => {
      const settings = await ensureSettings();
      const next = { ...settings, [key]: value };
      if (key === 'enabled' && value === false) next.cosmetic = false;
      await writeSettings(next);
      await synchronizeRulesUnsafe();
    });
  }

  async function setCategory(message) {
    const category = cleanText(message.category || message.name, 40).toLowerCase();
    if (!VALID_CATEGORIES.has(category)) throw new Error('Categoría inválida');
    const value = asBoolean(message.enabled, asBoolean(message.value, true));
    await withSyncLock(async () => {
      const settings = await ensureSettings();
      await writeSettings({
        ...settings,
        categories: { ...settings.categories, [category]: value },
      });
      await synchronizeRulesUnsafe();
    });
  }

  async function toggleSite(context, message) {
    const url = contextUrl(context);
    const domain = normalizeDomain(url);
    if (!domain) throw new Error('Este sitio no admite una pausa por dominio');
    // Radio de impacto: pausar un TLD o un sufijo público dejaría sin bloqueo a todo el
    // internet; se informa en vez de guardar una entrada que apagaría todo.
    if (!allowlistEntryIsScoped(domain)) {
      throw new Error(`No se puede pausar un dominio tan amplio (${domain}): no es un sitio concreto. Pausá un host como example.com.`);
    }
    await withSyncLock(async () => {
      const settings = await ensureSettings();
      const hasExact = settings.allowlist.includes(domain);
      if (hasExact) {
        // La baja es SIEMPRE por host exacto: jamás se borra una entrada padre.
        await writeSettings({
          ...settings,
          allowlist: settings.allowlist.filter((allowed) => allowed !== domain),
        });
      } else {
        const covering = coveringAllowlistEntry(domain, settings.allowlist);
        if (covering) {
          throw new Error(`Este sitio ya está en pausa por ${covering}. Quitá esa excepción para reanudarlo.`);
        }
        await writeSettings({ ...settings, allowlist: normalizeAllowlist([...settings.allowlist, domain]) });
      }
      await synchronizeRulesUnsafe();
    });
  }

  async function toggleSource(message) {
    const sourceInput = isObject(message.source) ? message.source : message;
    // La lectura de la fuente y el calculo del nuevo valor ocurren DENTRO del lock: dos
    // toggles rapidos leian el mismo snapshot y el segundo se perdia en silencio.
    await withSyncLock(async () => {
      const current = await ensureSettings();
      const source = findSource(current, sourceInput.sourceId || sourceInput.id)
        || sourceByUrl(current, sourceInput.url);
      if (!source) throw new Error('La fuente indicada no existe');
      const enabled = asBoolean(sourceInput.enabled, asBoolean(sourceInput.value, !source.enabled));
      const next = { ...current };
      if (source.builtin) next.sources[source.id] = { ...next.sources[source.id], enabled };
      else {
        next.customSources = next.customSources.map((item) => item.id === source.id ? { ...item, enabled } : item);
      }
      await writeSettings(next);
      await synchronizeRulesUnsafe();
    });
  }

  async function addSource(message) {
    const sourceInput = isObject(message.source) ? message.source : message;
    const title = cleanText(sourceInput.title, 80) || 'Lista personalizada';
    const category = cleanText(sourceInput.category, 40).toLowerCase();
    if (!VALID_CATEGORIES.has(category)) throw new Error('Categoría inválida');
    const url = await strictSourceUrl(sourceInput.url);
    const mutation = withUpdateLock(async () => {
      const sourceId = await withSyncLock(async () => {
        const settings = await ensureSettings();
        if (sourceByUrl(settings, url)) throw new Error('Esa fuente ya está agregada');
        if (settings.customSources.length >= MAX_CUSTOM_SOURCES) throw new Error('Se alcanzó el límite de fuentes personalizadas');
        customSourceSequence += 1;
        const id = `custom-${Date.now().toString(36)}-${customSourceSequence.toString(36)}`;
        await writeSettings({
          ...settings,
          customSources: [
            ...settings.customSources,
            {
              id,
              title,
              category,
              url,
              builtin: false,
              ...sourceMetadata({ enabled: asBoolean(sourceInput.enabled, true) }),
            },
          ],
        });
        await synchronizeRulesUnsafe();
        return id;
      });
      return performUpdateSafely({ sourceIds: [sourceId], force: true });
    });
    const trackedMutation = mutation.finally(() => {
      if (sourceMutationPromise === trackedMutation) sourceMutationPromise = null;
    });
    sourceMutationPromise = trackedMutation;
    return trackedMutation;
  }

  async function removeSource(message) {
    const sourceInput = isObject(message.source) ? message.source : message;
    // Igual que toggleSource: validar y resolver la fuente dentro del lock.
    await withSyncLock(async () => {
      const current = await ensureSettings();
      const source = findSource(current, sourceInput.sourceId || sourceInput.id)
        || sourceByUrl(current, sourceInput.url);
      if (!source) throw new Error('La fuente indicada no existe');
      if (source.builtin) throw new Error('Las fuentes integradas no se pueden quitar');
      const next = { ...current, customSources: current.customSources.filter((item) => item.id !== source.id) };
      await writeSettings(next);
      const cache = await readCache();
      delete cache.sources[source.id];
      await writeCachePair(cache);
      await synchronizeRulesUnsafe();
    });
  }

  async function removeAllowlist(context, message) {
    const target = cleanText(message.domain, 2_048) || contextUrl(context);
    const domain = normalizeDomain(target);
    if (!domain) throw new Error('Este sitio no está en la lista de excepciones');
    await withSyncLock(async () => {
      const settings = await ensureSettings();
      if (!settings.allowlist.includes(domain)) throw new Error('Este sitio no está en la lista de excepciones');
      await writeSettings({
        ...settings,
        allowlist: settings.allowlist.filter((item) => item !== domain),
      });
      await synchronizeRulesUnsafe();
    });
  }

  async function handleMessage(message, context = {}) {
    if (!isObject(message) || typeof message.type !== 'string') throw new Error('Mensaje de bloqueo inválido');
    // Un arranque fallido se persiste aunque lo haya provocado un mensaje del popup: el
    // estado del worker no puede depender de quién tocó initialize().
    await initialize().catch(async (error) => {
      await recordStartupFailure(error);
      throw error;
    });
    const responseContext = {
      ...(isObject(context) ? context : {}),
      url: contextUrl(context),
    };

    switch (message.type) {
      case 'ADBLOCK_GET_STATE':
        return getState(responseContext);
      case 'ADBLOCK_SET':
        await setBooleanSetting(message);
        return getState(responseContext);
      case 'ADBLOCK_SET_CATEGORY':
        await setCategory(message);
        return getState(responseContext);
      case 'ADBLOCK_TOGGLE_SITE':
        await toggleSite(responseContext, message);
        return getState(responseContext);
      case 'ADBLOCK_UPDATE_FILTERS':
        return updateFilters({
          ...message,
          force: message.force === true || message.manual === true,
          url: responseContext.url,
        });
      case 'ADBLOCK_TOGGLE_SOURCE':
        await toggleSource(message);
        return getState(responseContext);
      case 'ADBLOCK_ADD_SOURCE':
        return addSource(message);
      case 'ADBLOCK_REMOVE_SOURCE':
        await removeSource(message);
        return getState(responseContext);
      case 'ADBLOCK_REMOVE_ALLOWLIST':
        await removeAllowlist(responseContext, message);
        return getState(responseContext);
      case 'ADBLOCK_RESET_FILTERS':
        return resetFilters();
      case 'ADBLOCK_GET_DIAGNOSTICS':
        return diagnostics();
      default:
        throw new Error('Mensaje de bloqueo desconocido');
    }
  }

  async function recoverInterruptedUpdate() {
    await withSyncLock(async () => {
      const settings = await ensureSettings();
      const cache = await readCache();
      const pending = Boolean(cache.metadata?.pending);
      if (pending) {
        const previous = await readPreviousCache();
        await writeCachePair(previous || { schemaVersion: CACHE_SCHEMA_VERSION, sources: {} });
        await storageRemove(PREVIOUS_CACHE_KEY);
      } else {
        await storageRemove(PREVIOUS_CACHE_KEY);
      }
      if (!pending && settings.update.status !== 'updating') return;
      const restored = await readCache();
      await writeSettings({
        ...settings,
        update: {
          ...settings.update,
          status: Object.keys(cacheEntries(restored)).length ? 'degraded' : 'error',
          error: pending
            ? 'Se restauró la última versión válida después de una actualización interrumpida'
            : 'La actualización anterior se interrumpió',
          reason: pending ? 'recovery' : settings.update.reason,
        },
      });
    });
  }

  // --- Estado durable del service worker ---------------------------------------
  // El worker puede morir en cualquier punto. Un fallo de arranque no se traga: queda
  // escrito en settings.update (visible en popup/diagnóstico) y el alarm se reagenda a
  // 1 minuto para reconverger pronto, con un tope de reintentos.
  async function recordStartupFailure(error) {
    const message = cleanText(error?.message || 'El bloqueador no pudo iniciar', 240) || 'El bloqueador no pudo iniciar';
    const retries = await withSyncLock(async () => {
      const settings = await readSettings();
      const alreadyReported = settings.update.status === 'error'
        && settings.update.reason === 'startup'
        && settings.update.error === message;
      const startupRetries = alreadyReported
        ? settings.update.startupRetries
        : Math.min(settings.update.startupRetries + 1, MAX_STARTUP_RETRIES);
      if (alreadyReported) return startupRetries;
      await writeSettings({
        ...settings,
        update: { ...settings.update, status: 'error', error: message, reason: 'startup', startupRetries },
      });
      return startupRetries;
    }).catch(() => MAX_STARTUP_RETRIES);
    if (retries < MAX_STARTUP_RETRIES) {
      try {
        await createAlarm(ALARM_NAME, {
          delayInMinutes: STARTUP_RETRY_MINUTES,
          periodInMinutes: ALARM_PERIOD_MINUTES,
        });
      } catch {
        // Sin alarms no hay reintento programado; el próximo wake vuelve a intentarlo.
      }
    } else {
      // Reintentos agotados: el alarm vuelve a la cadencia normal (sin loop de 1 minuto).
      try {
        await createAlarm(ALARM_NAME, {
          delayInMinutes: ALARM_PERIOD_MINUTES,
          periodInMinutes: ALARM_PERIOD_MINUTES,
        });
      } catch {
        // Sin alarms no hay reintento programado.
      }
    }
    return message;
  }

  // Sana el error de arranque recién cuando la reconciliación terminó bien. Solo escribe
  // si estaba sucio: el camino sano no toca storage (sin churn en cada lectura de estado).
  async function clearStartupFailure() {
    const settings = await readSettings();
    if (settings.update.reason !== 'startup' && !settings.update.startupRetries) return false;
    await writeSettings({
      ...settings,
      update: {
        ...settings.update,
        status: 'idle',
        error: '',
        startupRetries: 0,
        reason: undefined,
      },
    });
    return true;
  }

  function installListeners() {
    if (listenersInstalled) return;
    listenersInstalled = true;
    globalThis.chrome?.alarms?.onAlarm?.addListener?.((alarm) => {
      if (alarm?.name !== ALARM_NAME) return;
      void (async () => {
        // Una alarma puede ser lo único que despierte al worker: primero convergemos
        // (journal, cache, DNR) y recién después descargamos.
        await initialize();
        const settings = await readSettings();
        if (!settings.enabled || !settings.autoUpdate) return undefined;
        // La PRIMERA alarma (delay de 1-12 min al instalar) existe como reintento por si el
        // seed de initialize() no llego a descargar. Sin este filtro, cada instalacion
        // golpeaba easylist.to una segunda vez a los pocos minutos aunque el seed ya
        // hubiera funcionado. Con el, la alarma solo descarga si no hay una descarga reciente, y
        // la cadencia de 12 h queda intacta porque la ventana es mucho mas corta.
        const lastUpdate = asTimestamp(settings.update.lastUpdate) || 0;
        if (lastUpdate && Date.now() - lastUpdate < STARTUP_RETRY_WINDOW_MS) return undefined;
        return updateFilters();
      })().catch((error) => {
        void recordStartupFailure(error);
      });
    });
    globalThis.chrome?.storage?.onChanged?.addListener?.((changes, areaName) => {
      if (areaName !== 'local') return;
      if (!changes?.[SETTINGS_KEY] && !changes?.[CACHE_KEY]) return;
      // Reactivo: una actualizacion propia escribe status, cache, metadata y status final.
      // Con debounce + huella eso colapsa en una compilacion en vez de cuatro.
      scheduleReactiveSync();
    });
  }

  function initialize() {
    if (initializationPromise) return initializationPromise;
    initializationPromise = (async () => {
      getFiltersApi();
      installListeners();
      const settings = await ensureSettings();
      const initialCache = await readCache();
      const shouldSeed = Object.keys(cacheEntries(initialCache)).length === 0;
      await ensureAlarm();
      // Un worker previo pudo morir a mitad de un commit: la intención durable se repara
      // antes de compilar, así ninguna generación parcial llega a las reglas instaladas.
      await reconcileDnrJournal();
      await removeProbeResidue();
      await recoverInterruptedUpdate();
      await enforceStoredCachePolicy();
      await synchronizeRules();
      await clearStartupFailure();
      if (shouldSeed && settings.autoUpdate) void updateFilters().catch(() => {});
      return getState();
    })().catch((error) => {
      initializationPromise = null;
      throw error;
    });
    return initializationPromise;
  }

  globalThis.AdblockExtract = Object.freeze({
    initialize,
    // Registro de listeners: debe invocarse mientras Chrome evalúa el worker (top-level
    // en background.js). Si solo se llamara dentro de initialize(), una alarma que
    // despierte el service worker no tendría receptor y la revisión automática no ocurriría.
    installListeners,
    handleMessage,
    getState,
    ensureAlarm,
    updateFilters,
    resetFilters,
    recordStartupFailure,
  });
})();
