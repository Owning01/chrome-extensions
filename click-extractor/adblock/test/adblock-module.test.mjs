import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Este archivo vive en adblock/test/ y la extension en adblock/. Cada ruta relativa de abajo
// ('../filters.js', '../manifest.json', ...) se resuelve contra la EXTENSION, no contra la
// raiz del repo, y eso es lo que se comprueba aca y no una suposicion: si el test volviera a
// test/, estas rutas apuntarian a los archivos de la extension del inspector y el fallo
// seria un ENOENT enigmatico en la mitad de la suite. Se verifica antes de que corra un
// solo test para que el motivo salga completo y no como el primer require que se rompe.
const EXTENSION_DIR = fileURLToPath(new URL('..', import.meta.url));
assert.equal(basename(EXTENSION_DIR), 'adblock',
  `la extension se resuelve en adblock/ y no en ${EXTENSION_DIR}`);

// Todo lo que la suite carga o lee de la extension. La lista es explicita a proposito:
// faltan por lo menos el motor y el manifest, asi que un 'no existe' se puede nombrar.
const ARCHIVOS_DE_LA_EXTENSION = [
  'filters.js',          // el parser
  'adblock.js',          // el motor del bloqueador (UMD)
  'background.js',       // el service worker
  'options.js',          // la UI, leida como texto por dos tests de contrato
  'options.html',        // idem
  'manifest.json',       // permisos y minimum_chrome_version
];
const faltan = ARCHIVOS_DE_LA_EXTENSION.filter((nombre) => !existsSync(join(EXTENSION_DIR, nombre)));
assert.deepEqual(faltan, [],
  `faltan en ${EXTENSION_DIR}: ${faltan.join(', ') || 'nada'}`);

const require = createRequire(import.meta.url);
const filters = require('../filters.js');

const SETTINGS_KEY = 'adblockExtract';
const CACHE_KEY = 'adblockExtractFilters';
const COSMETIC_CACHE_KEY = 'adblockExtractCosmetics';
const PREVIOUS_CACHE_KEY = 'adblockExtractFiltersPrevious';
const JOURNAL_KEY = 'adblockExtractDnrTxn';
const PROBE_KEY = 'adblockExtractDnr';
const ALARM_NAME = 'adblockExtractUpdate';

const fixture = `[Adblock Plus 2.0]
! Title: Module Fixture
! Version: 1
||ads.fixture.example^
/tracking/pixel.gif$image,third-party
@@||safe.ads.fixture.example^
/module-script.js$script,domain=trusted.example|~skip.example
||tracker.example^$xmlhttprequest,domain=site.example
##.module-ad
example.com##.module-domain-ad
`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Deja correr la cola de microtasks y timers cortos del modulo. Los tests motorizados
// dependen de que el trabajo asincrono (sincronizacion reactiva, compilaciones) termine
// antes de medir; 12 vueltas cubren el debounce de 250 ms sin volver el suite lento.
async function drain(ticks = 12) {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Respuesta fetch minima con la forma que consume readResponseText: content-length,
// arrayBuffer y body opcional.
function listResponse(text, { lastModified = null, etag = null, status = 200, contentType = 'text/plain; charset=utf-8' } = {}) {
  const bytes = new TextEncoder().encode(text);
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    url: '',
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        if (key === 'content-length') return String(bytes.byteLength);
        if (key === 'last-modified') return lastModified;
        if (key === 'etag') return etag;
        if (key === 'content-type') return contentType;
        return null;
      },
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

function createFakeChrome() {
  // Stub por defecto que FALLA: initialize() dispara el seed solo y un fetch real se
  // escaparia del test (red en vivo + actividad asincrona posterior). Cada test que
  // necesita descargas asigna el suyo (stubLists) despues de crear el fake.
  globalThis.fetch = async (url) => {
    throw new Error(`fetch sin stubear: ${url}`);
  };
  const data = new Map();
  const listeners = { storage: [], alarm: [], startup: [], installed: [], message: [] };
  const dnr = {
    rules: new Map(),
    updateCalls: 0,
    // Falla la proxima escritura con el error real de cuota de Chrome, para probar la
    // degradacion sin LKG.
    failNextUpdate: null,
  };
  const alarms = { created: new Map() };
  const permissions = { granted: new Set(), requested: [], removed: [] };

  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const area = {
    async get(key) {
      if (key === null || key === undefined) {
        return Object.fromEntries([...data.entries()].map(([name, value]) => [name, clone(value)]));
      }
      if (typeof key === 'string') {
        return data.has(key) ? { [key]: clone(data.get(key)) } : {};
      }
      if (Array.isArray(key)) {
        const out = {};
        for (const name of key) if (data.has(name)) out[name] = clone(data.get(name));
        return out;
      }
      return {};
    },
    async set(value) {
      const changes = {};
      for (const [name, next] of Object.entries(value)) {
        changes[name] = { oldValue: clone(data.get(name)), newValue: clone(next) };
        data.set(name, clone(next));
      }
      for (const [name, change] of Object.entries(changes)) {
        for (const listener of listeners.storage) listener({ [name]: change }, 'local');
      }
    },
    async remove(key) {
      const names = Array.isArray(key) ? key : [key];
      const changes = {};
      for (const name of names) {
        if (!data.has(name)) continue;
        changes[name] = { oldValue: clone(data.get(name)) };
        data.delete(name);
      }
      for (const [name, change] of Object.entries(changes)) {
        for (const listener of listeners.storage) listener({ [name]: change }, 'local');
      }
    },
    async getBytesInUse(keys) {
      const names = keys === null || keys === undefined
        ? [...data.keys()]
        : Array.isArray(keys) ? keys : [keys];
      let total = 0;
      for (const name of names) {
        const value = data.get(name);
        if (value === undefined) continue;
        total += new TextEncoder().encode(JSON.stringify(value)).byteLength;
      }
      return total;
    },
  };

  const api = {
    runtime: {
      lastError: null,
      // getURL existe SIEMPRE en una extension real. Sin modelarlo, cualquier chequeo de
      // autorizacion por remitente fallaria en los tests por una reason que no existe en
      // produccion (y la validacion "fallar abierto" pasaria inadvertida).
      getURL: (path = '') => `chrome-extension://cepruebasid/${String(path).replace(/^\/+/, '')}`,
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onStartup: { addListener: (fn) => listeners.startup.push(fn) },
      onInstalled: { addListener: (fn) => listeners.installed.push(fn) },
    },
    storage: {
      // Chrome 114+ expone 10 MB en storage.local. El motor deriva su presupuesto de
      // aca, asi que el fake lo modela en vez de dejarlo indefinido.
      local: { ...area, QUOTA_BYTES: 10 * 1024 * 1024 },
      onChanged: { addListener: (fn) => listeners.storage.push(fn) },
    },
    alarms: {
      async get(name) { return alarms.created.get(name); },
      create(name, info) { alarms.created.set(name, { name, ...info }); },
      onAlarm: { addListener: (fn) => listeners.alarm.push(fn) },
    },
    tabs: {
      async query() { return []; },
    },
    permissions: {
      async contains({ origins = [] } = {}) {
        return origins.every((pattern) => permissions.granted.has(pattern));
      },
      async request({ origins = [] } = {}) {
        permissions.requested.push(origins);
        for (const pattern of origins) permissions.granted.add(pattern);
        return true;
      },
      async remove({ origins = [] } = {}) {
        permissions.removed.push(origins);
        for (const pattern of origins) permissions.granted.delete(pattern);
        return true;
      },
    },
    declarativeNetRequest: {
      async getDynamicRules() {
        return [...dnr.rules.values()].map(clone);
      },
      async updateDynamicRules({ addRules = [], removeRuleIds = [] } = {}) {
        dnr.updateCalls += 1;
        if (dnr.quota) throw new Error(dnr.quota);
        if (dnr.failNextUpdate) {
          const error = dnr.failNextUpdate;
          dnr.failNextUpdate = null;
          throw error;
        }
        for (const id of removeRuleIds) dnr.rules.delete(id);
        for (const rule of addRules) {
          if (typeof rule.id === 'number') dnr.rules.set(rule.id, clone(rule));
        }
      },
    },
  };

  return {
    api,
    data,
    dnr,
    permissions,
    alarms,
    listeners,
    // Vista sincronica para las aserciones (el motor ya awaited antes de medir).
    storage: {
      get: (key) => clone(data.get(key)),
      has: (key) => data.has(key),
      set: (key, value) => data.set(key, clone(value)),
    },
  };
}

// Dispara los onChanged como haria Chrome, para probar la sincronizacion reactiva.
async function withStorageEvents(fn) {
  return fn();
}

// Cierra el turno: deja vencer el debounce reactivo (250 ms) y vacia la cola, para que
// node:test no vea actividad asincrona despues del test.
async function settle() {
  await sleep(320);
  await drain();
}

async function installModule(fake) {
  // Deja terminar el trabajo asíncrono del módulo anterior antes de apuntar chrome al
  // nuevo fake: los "zombies" (updateFilters a medias) escriben snapshots viejos en
  // globalThis.chrome y contaminarían el siguiente test con lecturas perdidas.
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  globalThis.chrome = fake.api;
  globalThis.AdblockExtractFilters = filters;
  delete require.cache[require.resolve('../adblock.js')];
  delete globalThis.AdblockExtract;
  require('../adblock.js');
  return globalThis.AdblockExtract;
}

function rulesByUrlFilter(rules) {
  const map = new Map();
  for (const rule of rules) {
    const key = rule.condition?.urlFilter;
    if (key) map.set(key, rule);
  }
  return map;
}

test('el harness del modulo monta un worker con storage, DNR y permisos', async () => {
  const fake = createFakeChrome();
  const adblock = await installModule(fake);
  assert.ok(adblock, 'el modulo UMD se expone');
  assert.equal(typeof adblock.initialize, 'function');
  assert.equal(typeof adblock.handleMessage, 'function');
  assert.equal(typeof adblock.updateFilters, 'function');
  await adblock.initialize();
  assert.equal(fake.storage.has(SETTINGS_KEY), true, 'initialize deja settings guardados');
  assert.equal(fake.listeners.alarm.length, 1, 'la alarma queda escuchada en top-level');
  assert.equal(fake.listeners.storage.length, 1, 'los cambios de storage tambien');
  await settle();
});

// Stub de red que sirve `fixture` a las tres listas integradas, con overrides por URL.
function stubLists(overrides = {}) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    for (const [needle, response] of Object.entries(overrides)) {
      if (href.includes(needle)) {
        return typeof response === 'function' ? response(href) : response;
      }
    }
    return listResponse(fixture, { lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT' });
  };
  return calls;
}

test('actualiza fuentes, conserva cache y aplica allowlist por initiator', async () => {
  const fake = createFakeChrome();
  const calls = stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  // initialize() puede disparar el seed solo: se mide solo la actualizacion explicita.
  await drain(20);
  calls.length = 0;
  await adblock.updateFilters({ manual: true });

  assert.equal(calls.length, 3, 'descarga las tres listas integradas');
  assert.ok(calls.every((url) => url.startsWith('https://')), 'y todas por https');

  const settings = fake.storage.get(SETTINGS_KEY);
  assert.equal(settings.update.status, 'success');
  assert.equal(settings.update.lastUpdate > 0, true);

  const cache = fake.storage.get(CACHE_KEY);
  const easylist = cache.sources.easylist;
  assert.ok(easylist, 'la cache guarda la entrada de easylist');
  assert.equal(easylist.sourceUrl, 'https://easylist.to/easylist/easylist.txt');
  assert.ok(easylist.networkRules.length >= 3, 'con las reglas de red parseadas');
  assert.ok(easylist.cosmeticRules.length >= 2, 'y las cosmeticas');

  const rules = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.ok(rules.length > 0, 'DNR recibe reglas');
  assert.ok(rules.every((rule) => rule.action.type === 'block'), 'solo block rules');

  // La pausa se implementa por INICIADOR, no por dominio de la peticion.
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://ejemplo.test/pagina' });
  const paused = await fake.api.declarativeNetRequest.getDynamicRules();
  const target = rulesByUrlFilter(paused).get('||ads.fixture.example^');
  assert.ok(target, 'la regla sigue instalada con la pausa puesta');
  assert.deepEqual(target.condition.excludedInitiatorDomains, ['ejemplo.test']);
  assert.equal(target.condition.excludedRequestDomains, undefined,
    'la pausa no se implementa con excludedRequestDomains');
  await settle();
});

test('la allowlist usa hosts exactos y no borra padres al quitar subdominios', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });

  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://a.padre.test/x' });
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://b.padre.test/x' });
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://padre.test/' });
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, ['a.padre.test', 'b.padre.test', 'padre.test'],
    'cada host se guarda por separado, sin jerarquia implicita');

  // Un padre ya pausado cubre a los hijos: no se agrega una excepcion redundante.
  await assert.rejects(
    () => adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://c.padre.test/x' }),
    /ya está en pausa por padre\.test/,
    'y avisa en vez de duplicar cobertura',
  );

  await adblock.handleMessage(
    { type: 'ADBLOCK_REMOVE_ALLOWLIST', domain: 'a.padre.test' },
    { url: 'https://a.padre.test/x' },
  );
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, ['b.padre.test', 'padre.test'],
    'quitar un subdominio no arrastra al padre');
  await settle();
});

test('rechaza pausas con radio de impacto global (TLD y sufijos publicos)', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });
  const before = fake.storage.get(SETTINGS_KEY).allowlist;

  // TLDs de segundo nivel, sufijos publicos multi-tenant y sufijos de pais: ningun
  // owner legitimo de un host concreto podria activation (ej. github.io/alguien).
  for (const host of ['com', 'co.uk', 'com.ar', 'github.io', 'pages.dev', 'workers.dev', 'web.app']) {
    await assert.rejects(
      () => adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: `https://${host}/x` }),
      /No se puede pausar un dominio tan amplio/,
      `pausar ${host} se rechaza con un motivo explicito`,
    );
  }
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, before,
    'y la allowlist queda intacta: no se puede pausar medio internet');
  await settle();
});

// Inyecta una entrada de cache sin pasar por el parser: es el escenario que importa,
// porque una cache envenenada (storage editado a mano o de una version previa) no debe
// poder instalar nada que el parser jamais instalaria.
// Inyecta una entrada de cache sin pasar por el parser: es el escenario que importa,
// porque una cache envenenada (storage editado a mano o de una version previa) no debe
// poder instalar nada que el parser jamais instalaria.
// Se escribe por la API de storage, NO por el helper sincrono: asi dispara onChanged y
// la sincronizacion reactiva recompila de verdad. Con el helper sincrono el poison se
// quedaba en storage sin llegar nunca a DNR y el test pasaba en vacio.
async function poisonCache(fake, sourceId, entry) {
  const cache = fake.storage.get(CACHE_KEY) || { schemaVersion: 1, sources: {}, counts: {} };
  cache.sources = { ...cache.sources, [sourceId]: { ...(cache.sources[sourceId] || {}), ...entry } };
  await fake.api.storage.local.set({ [CACHE_KEY]: cache });
  await settle();
}

test('nunca se compila una action allow aunque la cache traiga allowRules', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });

  await poisonCache(fake, 'easylist', {
    sourceUrl: 'https://easylist.to/easylist/easylist.txt',
    allowRules: [
      { urlFilter: '||permitido.example^', priority: 3 },
      { urlFilter: '*', priority: 3 },
    ],
  });
  await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  await settle();

  const rules = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.equal(rules.some((rule) => rule.action.type === 'allow'), false,
    'ninguna regla allow llega a DNR, aunque la cache las traiga con priority 3');
  assert.equal(rules.some((rule) => (rule.condition?.urlFilter || '') === '*'), false,
    'ni un filtro global');
  assert.ok(rules.length > 0, 'y las reglas de bloqueo legitimas siguen instaladas');
  assert.ok(rules.every((rule) => rule.priority >= 1 && rule.priority <= 2),
    'la prioridad queda acotada: una lista remota no se autoprioriza');
});

test('una cache envenenada con patrones ||* o globales no llega a DNR', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();

  await poisonCache(fake, 'easylist', {
    sourceUrl: 'https://easylist.to/easylist/easylist.txt',
    networkRules: [
      { urlFilter: '||*' },
      { urlFilter: '*' },
      { urlFilter: '||*.example^' },
      { urlFilter: '||ads.fixture.example^' },
    ],
  });
  await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  await settle();

  const rules = await fake.api.declarativeNetRequest.getDynamicRules();
  const filters = rules.map((rule) => rule.condition?.urlFilter).filter(Boolean);
  assert.equal(filters.includes('||*'), false, 'Chrome rechazaria ||*: nunca se intenta instalar');
  assert.equal(filters.includes('*'), false, 'ni un filtro global');
  assert.ok(filters.includes('||ads.fixture.example^'), 'pero la regla concreta si llega');
});

test('un commit a medias se revierte a la copia LKG, no deja la cache nueva a medias', async () => {
  // El "previousGeneration" que hace falta para deshacer un commit existe: la clave
  // PREVIOUS_CACHE_KEY, que se escribe EN EL MISMO storageSet que la cache nueva (las tres
  // claves o ninguna, no hay ventana intermedio). Si un worker muere con el commit a medias
  // (metadata.pending), el siguiente tiene que volver a la version buena, no dejar la
  // nueva a medias ni una cache vacia que deje al usuario sin bloqueo.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true, force: true });

  const buena = fake.storage.get(CACHE_KEY);
  const reglasBuenas = (await fake.api.declarativeNetRequest.getDynamicRules())
    .map((rule) => rule.condition?.urlFilter).filter(Boolean).sort();
  assert.ok(reglasBuenas.length > 0, 'hay una version buena instalada');
  assert.equal(fake.storage.has(PREVIOUS_CACHE_KEY), false,
    'tras un commitVerified la copia LKG se suelta (si se quedara, storage guardaria 3 copias para siempre)');

  // Se reproduce la muerte a mitad del commit: la cache nueva esta escrita y marcada
  // pending, y la copia LKG conserva la version buena.
  const nueva = {
    schemaVersion: 1,
    sources: {
      easylist: {
        sourceId: 'easylist',
        sourceUrl: 'https://easylist.to/easylist/easylist.txt',
        revision: 'commit-a-medias',
        networkRules: [{ urlFilter: '||recien-a-medias.example^' }],
        counts: { networkRules: 1 },
      },
    },
    metadata: { pending: true },
  };
  fake.data.set(CACHE_KEY, JSON.parse(JSON.stringify(nueva)));
  fake.data.set(PREVIOUS_CACHE_KEY, JSON.parse(JSON.stringify(buena)));

  const siguiente = await installModule(fake);
  await siguiente.initialize();
  await drain(20);

  assert.equal(fake.storage.has(PREVIOUS_CACHE_KEY), false,
    'la reconciliacion consume la copia LKG y no la deja colgando');
  const restaurada = fake.storage.get(CACHE_KEY);
  assert.notEqual(restaurada.metadata?.pending, true, 'ya no queda un commit pendiente');
  assert.ok(restaurada.sources.easylist, 'la version buena volvio a estar en su lugar');
  assert.equal(restaurada.sources.easylist.revision, buena.sources.easylist.revision,
    'con la revision de la version buena, no la del commit a medias');
  assert.equal(
    JSON.stringify(restaurada.sources.easylist.networkRules?.length),
    JSON.stringify(buena.sources.easylist.networkRules?.length),
    'y con las mismas reglas',
  );
  const trasReconciliar = (await fake.api.declarativeNetRequest.getDynamicRules())
    .map((rule) => rule.condition?.urlFilter).filter(Boolean).sort();
  assert.ok(trasReconciliar.length > 0, 'DNR no quedo vacio');
  assert.equal(trasReconciliar.includes('||recien-a-medias.example^'), false,
    'y la regla del commit a medias no quedo instalada');
  await settle();
});

test('una lista nueva enorme y hostil recorta lo suyo sin comerse las otras fuentes', async () => {
  // Una lista 20x mas grande que cualquier cuota: el motor la recorta y lo declara, pero no
  // puede llevarse por delante la cobertura de las otras fuentes ni el presupuesto de
  // bytes. Y lo que no entra tiene que ser visible, no un recorte silencioso.
  const fake = createFakeChrome();
  // Cada fuente con su propio tag: si las tres sirvieran la misma lista, el dedupe por
  // urlFilter dejaria a las otras dos sin reglas propias y el test no mediria nada. Y la
  // fecha se versiona con `version`, porque en la segunda pasada las tres tienen que
  // actualizarse de verdad: servir lo mismo no es un update, y una fuente que no se
  // actualiza cuenta como fallida y ensucia updateStatus.
  let version = 1;
  const fecha = () => ['Wed, 21 Oct 2026', 'Thu, 22 Oct 2026', 'Fri, 23 Oct 2026'][version - 1];
  const contenido = {
    'easylist.txt': () => bulkyList(400, 100, 'base'),
    'easyprivacy.txt': () => bulkyList(300, 50, 'priv'),
    'fanboy': () => bulkyList(200, 50, 'fanboy'),
  };
  const servir = (parche = {}) => stubLists(Object.fromEntries(
    Object.entries({ ...contenido, ...parche }).map(([needle, cuerpo]) => [needle, () => {
      const texto = cuerpo(version);
      return listResponse(texto, { lastModified: `${fecha()} 07:28:00 GMT` });
    }]),
  ));
  servir();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true, force: true });

  const antes = await fake.api.declarativeNetRequest.getDynamicRules();
  const reglasDe = (tag) => new Set(
    antes.filter((r) => String(r.condition?.urlFilter || '').includes(`.${tag}.`)).map((r) => r.condition.urlFilter),
  );
  const antesPriv = reglasDe('priv');
  const antesFanboy = reglasDe('fanboy');
  assert.ok(antesPriv.size > 0 && antesFanboy.size > 0,
    `las otras dos fuentes tenian reglas propias antes (priv=${antesPriv.size}, fanboy=${antesFanboy.size})`);

  // EasyList pasa a servir una lista enorme. Es un origen pinneado, asi que la unica defensa
  // es el recorte por cuota: ni rechace toda la lista (dejaria el sitio sin bloqueo) ni la
  // instala entera (Chrome rechazaria el lote y dejaria la generacion anterior).
  version = 2;
  servir({ 'easylist.txt': () => bulkyList(20_000, 4_000, 'hostil') });
  const update = await adblock.updateFilters({ manual: true, force: true });
  assert.equal(update.ok, true, `la actualizacion no es un error: ${update.error || ''}`);
  await settle();

  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  const easylist = state.sources.find((source) => source.id === 'easylist');
  assert.equal(easylist.partial, true, 'la lista que no entra queda DECLARADA recortada');
  // La defensa esta en el PARSER, no en la fusion: las 20.000 reglas del origen pinneado
  // nunca llegan a la cache. El tope por fuente es 6.000 y lo que se instalo es
  // exactamente lo que quedo, o sea que no se perdio cobertura por el camino.
  assert.ok(easylist.consideredRuleCount <= 6_000,
    `el tope por fuente se aplico al parsear (consideradas ${easylist.consideredRuleCount} de 20.000 servidas)`);
  assert.equal(easylist.installedRuleCount, easylist.consideredRuleCount,
    'y se instalo exactamente lo que quedo: el recorte es el declarado, no otro');
  assert.equal(state.coverageStatus, 'trimmed', 'con un eje propio, legible por maquina');
  assert.equal(state.updateStatus, 'success', 'recortar no es fallar la descarga');

  const despues = await fake.api.declarativeNetRequest.getDynamicRules();
  const despuesPriv = new Set(despues.filter((r) => String(r.condition?.urlFilter || '').includes('.priv.')).map((r) => r.condition.urlFilter));
  const despuesFanboy = new Set(despues.filter((r) => String(r.condition?.urlFilter || '').includes('.fanboy.')).map((r) => r.condition.urlFilter));
  assert.deepEqual([...despuesPriv].sort(), [...antesPriv].sort(),
    'la fuente de privacidad no perdio ni una regla');
  assert.deepEqual([...despuesFanboy].sort(), [...antesFanboy].sort(),
    'ni la de anuncios molestos');
  assert.equal(despues.some((rule) => !rule.condition?.urlFilter && !rule.condition?.regexFilter), false,
    'y ninguna regla quedo matcheando todo');
  assert.equal(despues.some((rule) => rule.action?.type === 'allow'), false,
    'la lista hostil no introdujo ninguna action allow');

  // El presupuesto de bytes es por commit, con las tres copias (cache, espejo y LKG): una
  // lista 20x mas grande tiene que haber entrado recortada, no reventando el storage.
  const diagnostics = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  const budget = diagnostics.diagnostics.storageBudget;
  const bytesDe = (valor) => new TextEncoder().encode(JSON.stringify(valor ?? null)).length;
  assert.ok(budget.cacheBudgetBytes > 0, 'el presupuesto derivado esta declarado');
  assert.ok(bytesDe(fake.storage.get(CACHE_KEY)) <= budget.cacheBudgetBytes,
    `la cache commitida entra en una copia del presupuesto (${bytesDe(fake.storage.get(CACHE_KEY))} <= ${budget.cacheBudgetBytes})`);
  assert.equal(fake.storage.has(PREVIOUS_CACHE_KEY), false,
    'y la copia LKG se suelta tras el commit verificado: no se acumulan 3 copias por ciclo');
});

test('sin espacio para la copia de rollback, la lista buena se conserva y no queda cache huerfana', async () => {
  // Invariante: una cache pendiente SIEMPRE viene con su copia LKG, porque es lo unico que
  // permite deshacer el commit si el worker muere a mitad. Si el set de tres claves no
  // entra por cuota, escribir la pendiente sin copia deja un estado que, tras un reinicio,
  // restaura una cache VACIA: el usuario se queda sin la cobertura que ya estaba
  // confirmada. Bajo presion de cuota gana la lista buena.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true, force: true });

  const buena = fake.storage.get(CACHE_KEY);
  const reglasBuenas = (await fake.api.declarativeNetRequest.getDynamicRules())
    .map((rule) => rule.condition?.urlFilter).filter(Boolean).sort();
  assert.ok(reglasBuenas.length > 0, 'hay cobertura confirmada antes');
  assert.notEqual(buena.metadata?.pending, true, 'y no hay commit pendiente');

  // Ahora el storage no entra para el set de tres claves, como pasaria en un perfil lleno.
  const setOriginal = fake.api.storage.local.set.bind(fake.api.storage.local);
  let intentos = 0;
  fake.api.storage.local.set = async (value) => {
    if (Object.keys(value).length >= 3) {
      intentos += 1;
      throw new Error('QUOTA_BYTES quota exceeded');
    }
    return setOriginal(value);
  };
  // La version cambia, asi que hay algo real que intentaria escribir.
  stubLists({
    'easylist.txt': () => listResponse(`${fixture}||cuota.example^
`, {
      lastModified: 'Fri, 23 Oct 2026 07:28:00 GMT',
    }),
  });

  // Falla de verdad: la actualizacion se aborta ANTES del commit, con un motivo legible.
  await assert.rejects(
    () => adblock.updateFilters({ manual: true, force: true }),
    /copia de seguridad/i,
    'y el motivo dice que fue por falta de espacio, no un error generico',
  );
  assert.ok(intentos > 0, 'la escritura pendiente se intento de verdad');
  fake.api.storage.local.set = setOriginal;

  const despues = fake.storage.get(CACHE_KEY);
  assert.notEqual(despues.metadata?.pending, true,
    'no queda una cache pendiente sin confirmar (el invariante que importa)');
  assert.ok((despues.sources.easylist?.networkRules || []).length > 0,
    'la cache buena sigue en su lugar, con contenido');
  assert.equal(
    despues.sources.easylist.networkRules.some((rule) => String(rule.urlFilter || '').includes('cuota.example')),
    false,
    'y no se mezclo con la version que no pudo entrar',
  );
  assert.equal(fake.storage.has(PREVIOUS_CACHE_KEY), false, 'sin copia LKG colgando');

  const trasFallo = (await fake.api.declarativeNetRequest.getDynamicRules())
    .map((rule) => rule.condition?.urlFilter).filter(Boolean).sort();
  assert.deepEqual(trasFallo, reglasBuenas, 'DNR no se toco: la buena sigue instalada exactamente igual');

  // Y lo que de verdad importa: un reinicio del worker NO deja al usuario sin cobertura.
  const siguiente = await installModule(fake);
  await siguiente.initialize();
  await drain(20);
  const trasReinicio = (await fake.api.declarativeNetRequest.getDynamicRules())
    .map((rule) => rule.condition?.urlFilter).filter(Boolean).sort();
  assert.ok(trasReinicio.length > 0, 'tras el reinicio sigue habiendo reglas');
  assert.deepEqual(trasReinicio, reglasBuenas, 'y son las buenas: no se restauro una cache vacia');
  await settle();
});

test('una lista valida pero mucho mas chica no reemplaza la cobertura buena', async () => {
  // El resto de las defensas miran el formato o la procedencia (content-type, encabezado de
  // filtros, version, fecha, checksum). Ninguna ve que la lista nueva sea valida y traiga 40
  // reglas donde antes habia miles: eso es un origen comprometido o una publicacion rota, y
  // aceptarla deja al usuario sin bloqueo sin ningun aviso.
  const preparar = async () => {
    const fake = createFakeChrome();
    stubLists({
      'easylist.txt': () => listResponse(bulkyList(3_000, 500, 'gorda'), {
        lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
      }),
    });
    const adblock = await installModule(fake);
    await adblock.initialize();
    await adblock.updateFilters({ manual: true, force: true });
    const before = await fake.api.declarativeNetRequest.getDynamicRules();
    assert.ok(before.length > 0, 'habia cobertura buena antes');
    return { fake, adblock, before };
  };

  // 1) Colapso: lista valida, formato correcto, fecha nueva, pero con 30 reglas.
  {
    const { fake, adblock, before } = await preparar();
    stubLists({
      'easylist.txt': () => listResponse(
        `[Adblock Plus 2.0]\n! Title: Envenenada\n! Version: 1\n${Array.from({ length: 30 }, (unused, i) => `||colapsada${i}.example^`).join('\n')}\n`,
        { lastModified: 'Fri, 23 Oct 2026 07:28:00 GMT' },
      ),
    });
    const update = await adblock.updateFilters({ manual: true, force: true });
    assert.equal(update.ok, true, 'la actualizacion en si termina (la fuente queda marcada como fallida)');

    const stored = fake.storage.get(CACHE_KEY);
    assert.equal(stored.sources.easylist.metadata.lastModified, 'Wed, 21 Oct 2026 07:28:00 GMT',
      'la cache buena no se reescribe con la version colapsada');
    assert.ok((stored.sources.easylist.networkRules || []).length > 1_000,
      `sigue con la lista grande (${(stored.sources.easylist.networkRules || []).length} reglas)`);
    assert.equal(stored.sources.easylist.networkRules.some((rule) => String(rule.urlFilter || '').includes('colapsada')), false,
      'y ninguna regla de la lista envenenada entro');

    const after = await fake.api.declarativeNetRequest.getDynamicRules();
    const previous = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
    const current = new Set(after.map((rule) => rule.condition?.urlFilter).filter(Boolean));
    for (const urlFilter of previous) {
      assert.ok(current.has(urlFilter), `la cobertura previa ${urlFilter} sobrevive al colapso`);
    }

    const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
    assert.notEqual(state.updateStatus, 'success', 'y el intento NO queda como un success');
    const easylist = state.sources.find((source) => source.id === 'easylist');
    assert.match(String(easylist.lastError || state.error || ''), /cobertura|reglas/i,
      'con un motivo legible, no un "success" con basura cacheada');
    await settle();
  }

  // 2) El otro lado: una lista que encoge un poco es una actualizacion legitima y se aplica.
  // Sin esto, la guarda seria un veto disfrazado que congela las listas para siempre.
  {
    const { fake, adblock } = await preparar();
    stubLists({
      'easylist.txt': () => listResponse(bulkyList(2_500, 400, 'menor'), {
        lastModified: 'Fri, 23 Oct 2026 07:28:00 GMT',
      }),
    });
    await adblock.updateFilters({ manual: true, force: true });
    await settle();
    const stored = fake.storage.get(CACHE_KEY);
    assert.equal(stored.sources.easylist.metadata.lastModified, 'Fri, 23 Oct 2026 07:28:00 GMT',
      'una reduccion del 17% si se aplica: la guarda no vetoa cambios legitimos');
    assert.ok((stored.sources.easylist.networkRules || []).length > 2_000,
      'y la lista nueva quedo cacheada');
    const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
    const easylist = state.sources.find((source) => source.id === 'easylist');
    assert.equal(easylist.lastError || '', '', 'sin error que reportar');
    await settle();
  }

  // 3) Una reduccion de ~29% tampoco dispara el veto: el umbral es 75%, no "cayo algo".
  {
    const { fake, adblock } = await preparar();
    stubLists({
      'easylist.txt': () => listResponse(bulkyList(900, 100, 'chica'), {
        lastModified: 'Fri, 23 Oct 2026 07:28:00 GMT',
      }),
    });
    await adblock.updateFilters({ manual: true, force: true });
    await settle();
    const stored = fake.storage.get(CACHE_KEY);
    assert.equal(stored.sources.easylist.metadata.lastModified, 'Fri, 23 Oct 2026 07:28:00 GMT',
      'una lista de 1.000 reglas contra 3.500 no dispara el veto (29% de reduccion)');
    await settle();
  }

  // 4) El piso de 1.000 protege del lado de la lista BUENA: una fuente cuya mejor version
  // tenia menos de 1.000 reglas NO queda protegida, porque esas fluctuan de verdad entre
  // versiones y vetarlas dejaria a esos usuarios congelados con una lista vieja. Aca la
  // reduccion es del 96% y aun asi se aplica: es el trade-off explicito de la guarda.
  {
    const fake = createFakeChrome();
    stubLists({
      'easylist.txt': () => listResponse(bulkyList(400, 100, 'pintita'), {
        lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
      }),
    });
    const adblock = await installModule(fake);
    await adblock.initialize();
    await adblock.updateFilters({ manual: true, force: true });
    const buena = fake.storage.get(CACHE_KEY).sources.easylist;
    assert.ok((buena.networkRules || []).length > 300, `la lista chica buena quedo cacheada (${(buena.networkRules || []).length})`);

    stubLists({
      'easylist.txt': () => listResponse(bulkyList(10, 5, 'diminuta'), {
        lastModified: 'Fri, 23 Oct 2026 07:28:00 GMT',
      }),
    });
    await adblock.updateFilters({ manual: true, force: true });
    await settle();
    const despues = fake.storage.get(CACHE_KEY).sources.easylist;
    assert.equal(despues.metadata.lastModified, 'Fri, 23 Oct 2026 07:28:00 GMT',
      'debajo del piso la lista se aplica aunque caiga un 96%: el veto tiene un limite declarado');
    assert.ok((despues.networkRules || []).length < 100, 'y la version nueva quedo cacheada');
    await settle();
  }
});

test('la cache cosmetica compacta lleva la revision de cada fuente', async () => {
  // El content script corre en cada pestaña y decide con una huella si reconstruye su CSS.
  // Si la cache compacta no lleva la revision, esa huella solo puede comparar conteos: una
  // lista que cambia selectores sin cambiar la cantidad dejaria el CSS viejo en todas las
  // pestañas, en silencio. La revision es la misma que ya usa la huella del worker.
  let version = 1;
  const fake = createFakeChrome();
  // Misma cantidad de reglas, contenido distinto: la revision es un checksum del contenido,
  // asi que esta es la forma minima de que cambie sin que el conteo la delate.
  const fixtureV2 = fixture.replace('||ads.fixture.example^', '||otro.fixture.example^');
  assert.notEqual(fixtureV2, fixture, 'la v2 cambia una regla');
  assert.equal(
    fixtureV2.split('\n').filter((line) => line && !line.startsWith('!') && !line.startsWith('[')).length,
    fixture.split('\n').filter((line) => line && !line.startsWith('!') && !line.startsWith('[')).length,
    'y mantiene la cantidad de reglas',
  );
  stubLists({
    'easylist.txt': () => listResponse(version === 1 ? fixture : fixtureV2, {
      lastModified: `Wed, 21 Oct 2026 07:0${version}:00 GMT`,
    }),
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });

  const compact = fake.storage.get(COSMETIC_CACHE_KEY);
  const ids = Object.keys(compact?.sources || {});
  assert.ok(ids.length > 0, `la cache compacta tiene fuentes (${ids.join(', ')})`);
  for (const id of ids) {
    const source = compact.sources[id];
    assert.equal(typeof source.revision, 'string', `${id}: la revision es una cadena comparable`);
    const deRed = fake.storage.get(CACHE_KEY)?.sources?.[id];
    assert.equal(source.revision, String(deRed?.revision ?? deRed?.checksum ?? ''),
      `${id}: es la misma revision que la cache de red, no una inventada`);
    assert.equal(source.sourceUrl, deRed?.sourceUrl, `${id}: y la URL es la de la fuente configurada`);
  }
  const antes = compact.sources.easylist.revision;
  assert.ok(antes && antes.length > 0, `easylist trae revision (${antes})`);

  // La lista remota publica otra version, con la MISMA cantidad de reglas: es el caso que
  // comparar solo conteos no detectaria. La nueva revision tiene que llegar a la cache
  // compacta, que es lo que leen las pestanas.
  version = 2;
  const conteoAntes = fake.storage.get(CACHE_KEY).sources.easylist.networkRules.length;
  await adblock.updateFilters({ manual: true, force: true });
  await settle();
  const despues = fake.storage.get(COSMETIC_CACHE_KEY).sources.easylist.revision;
  assert.equal(fake.storage.get(CACHE_KEY).sources.easylist.networkRules.length, conteoAntes,
    'la cantidad de reglas no cambio (el caso que el conteo no ve)');
  assert.notEqual(despues, antes, 'pero la revision nueva si se propaga a la cache compacta');
  assert.equal(despues, String(fake.storage.get(CACHE_KEY).sources.easylist.revision
    ?? fake.storage.get(CACHE_KEY).sources.easylist.checksum), 'y coincide con la de la cache de red');
});

test('una entrada sin matcher nunca se compila: en DNR matchearia TODO', async () => {
  // Una condicion de DNR sin urlFilter ni regexFilter matchea cualquier URL: instalarla
  // seria un bloqueo global. Las formas de quedarse sin matcher (urlFilter nulo, vacio o
  // de otro tipo, o una condicion con el booleano isUrlFilter) tienen que morir en el
  // compilador, no en el navegador: el rechazo por lote de Chrome dejaria al usuario sin
  // bloqueo y el efecto del bloqueo total seria invisible en el estado.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });
  const before = await fake.api.declarativeNetRequest.getDynamicRules();

  await poisonCache(fake, 'easylist', {
    sourceUrl: 'https://easylist.to/easylist/easylist.txt',
    networkRules: [
      { urlFilter: null },
      { urlFilter: '' },
      { urlFilter: 42 },
      {},
      { condition: { isUrlFilter: true } },
      { condition: { isUrlFilter: true, urlFilter: '||matcher.example^' } },
      { urlFilter: '||sana.example^' },
    ],
  });
  // El sync reactivo (storage.onChanged) no recompila despues de una actualizacion: es un
  // bug abierto, asi que este test NO puede depender de el. Se fuerza la recompilacion por
  // una ruta explicita (apagar y volver a encender la fuente), que si compila entero.
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SOURCE', sourceId: 'easylist' });
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SOURCE', sourceId: 'easylist' });
  await settle();

  const after = await fake.api.declarativeNetRequest.getDynamicRules();
  const sinMatcher = after.filter((rule) => !rule.condition?.urlFilter && !rule.condition?.regexFilter);
  assert.deepEqual(sinMatcher.map((rule) => rule.id), [],
    'ninguna regla instalada puede matchear todas las URLs');
  assert.equal(after.some((rule) => rule.condition?.isUrlFilter === true), false,
    'ni el atajo isUrlFilter, que es un match-everything disfrazado');
  assert.ok(after.some((rule) => rule.condition?.urlFilter === '||sana.example^'),
    'y la entrada con matcher si se instala');
  assert.ok(after.length >= before.length, 'el resto del bloqueo sigue en pie');
  const previous = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  for (const urlFilter of previous) {
    assert.ok(after.some((rule) => rule.condition?.urlFilter === urlFilter),
      `la cobertura previa ${urlFilter} sobrevive a una entrada sin matcher`);
  }
});

test('quitar una fuente borra su cache y sus reglas, no solo su ajuste', async () => {
  // Quitar una fuente propia tiene que limpiar las tres cosas: el ajuste, las reglas de
  // DNR que instalo y la entrada de cache. Si la cache se queda, al volver a activarla
  // aparecen reglas viejas sin haber descargado nada.
  const fake = createFakeChrome();
  // La fuente propia tiene que traer reglas DISTINTAS: si descargara la misma fixture que
  // easylist, el dedupe por urlFilter le daria 0 reglas y el test no probaria nada.
  stubLists({
    'ejemplo.test': listResponse('[Adblock Plus 2.0]\n! Title: Propia\n! Version: 1\n||marca-propia.example^\n'),
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  // Sin permiso de origen la fuente propia no se descarga (y por lo tanto no instala nada):
  // hay que concederlo explicitamente, como hace options.js.
  fake.permissions.granted.add('https://ejemplo.test/*');
  const added = await adblock.handleMessage({
    type: 'ADBLOCK_ADD_SOURCE',
    source: { title: 'Propia', url: 'https://ejemplo.test/lista.txt', category: 'privacy' },
  });
  assert.equal(added.ok, true, `se agrego la fuente propia: ${added.error || ''}`);
  const sourceId = added.sources?.find((source) => source.url === 'https://ejemplo.test/lista.txt')?.id;
  assert.ok(sourceId, 'la fuente propia tiene id');

  const before = await fake.api.declarativeNetRequest.getDynamicRules();
  const beforeFilters = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  assert.ok(beforeFilters.has('||marca-propia.example^'),
    `la fuente propia instalo su regla (${[...beforeFilters].slice(-3).join(', ')})`);

  const removed = await adblock.handleMessage({ type: 'ADBLOCK_REMOVE_SOURCE', sourceId });
  assert.equal(removed.ok, true, `se quito: ${removed.error || ''}`);
  await settle();

  const settings = fake.storage.get(SETTINGS_KEY);
  assert.equal((settings.customSources || []).some((source) => source.id === sourceId), false,
    'el ajuste de la fuente desaparece');
  const cache = fake.storage.get(CACHE_KEY);
  assert.equal(cache?.sources?.[sourceId], undefined,
    'y su entrada de cache tambien (no queda lista vieja resurrecta)');

  const after = await fake.api.declarativeNetRequest.getDynamicRules();
  const afterFilters = new Set(after.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  assert.equal(afterFilters.has('||marca-propia.example^'), false,
    'la regla de la fuente quitada se desinstalo de DNR');
  for (const urlFilter of beforeFilters) {
    if (urlFilter === '||marca-propia.example^') continue;
    assert.ok(afterFilters.has(urlFilter), `el resto del bloqueo sigue: ${urlFilter}`);
  }

  // El cupo quedo libre: se puede volver a agregar una fuente propia.
  const readded = await adblock.handleMessage({
    type: 'ADBLOCK_ADD_SOURCE',
    source: { title: 'Propia', url: 'https://ejemplo.test/lista.txt', category: 'privacy' },
  });
  assert.equal(readded.ok, true, `se puede volver a agregar: ${readded.error || ''}`);
});


test('una lista remota maliciosa no puede neutralizar nada de lo que ya esta instalado', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });
  const before = await fake.api.declarativeNetRequest.getDynamicRules();

  // Una lista que intenta: excepcion global, regex, urlFilter de 4000 caracteres y una
  // accion de redireccion.
  fake.permissions.granted.add('https://listas.example/*');
  await adblock.handleMessage({
    type: 'ADBLOCK_ADD_SOURCE',
    source: { title: 'Mala', url: 'https://listas.example/mala.txt', category: 'ads' },
  });
  stubLists({
    'mala.txt': () => listResponse([
      '@@||*',
      '@@||anuncios.ejemplo^',
      '/regex.*/',
      `||largo.example^$domain=${'a'.repeat(4000)}`,
      '||ads.fixture.example^$redirect=noopjs',
      '||dobleclick.net^$removeparam=tracker',
    ].join('\n'), { lastModified: 'Wed, 21 Oct 2026 09:00:00 GMT' }),
  });
  await adblock.updateFilters({ manual: true, force: true });
  await settle();

  const after = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.equal(after.some((rule) => rule.action.type === 'allow'), false, 'ninguna excepcion se compila');
  assert.equal(after.some((rule) => rule.action.type === 'redirect'), false, 'ni redirecciones');
  assert.equal(after.some((rule) => rule.action.type === 'modifyHeaders'), false, 'ni cambios de headers');
  assert.equal(after.some((rule) => rule.condition?.regexFilter), false, 'ni regexFilter');
  assert.equal(
    after.some((rule) => (rule.condition?.urlFilter || '').length > 2048),
    false,
    'ningun urlFilter fuera de presupuesto',
  );
  // Y lo que ya estaba instalado sigue en pie.
  const previous = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  const current = new Set(after.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  for (const urlFilter of previous) {
    assert.ok(current.has(urlFilter), `la lista previa ${urlFilter} no se pierde`);
  }
});

test('rechaza fuentes inseguras y conserva el estado si falla una operacion', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });
  const before = fake.storage.get(SETTINGS_KEY);

  for (const url of [
    'http://listas.example/mia.txt',
    'https://127.0.0.1/mia.txt',
    'https://localhost/mia.txt',
    'https://192.168.1.10/mia.txt',
    'https://user:pass@listas.example/mia.txt',
    'file:///etc/passwd',
  ]) {
    await assert.rejects(
      () => adblock.handleMessage({ type: 'ADBLOCK_ADD_SOURCE', source: { title: 'Mala', url } }),
      () => true,
      `rechaza ${url}`,
    );
  }
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).customSources, before.customSources,
    'y ninguna fuente insegura queda registrada');
  assert.equal(fake.storage.get(CACHE_KEY).sources.easylist.sourceUrl,
    'https://easylist.to/easylist/easylist.txt', 'la cache buena sigue intacta');
  await settle();
});

test('rechaza replay o downgrade de una version remota', async () => {
  const fake = createFakeChrome();
  let remote = 'Wed, 21 Oct 2026 07:28:00 GMT';
  stubLists({
    'easyprivacy.txt': () => listResponse(fixture, { lastModified: remote }),
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });
  assert.equal(fake.storage.get(SETTINGS_KEY).update.status, 'success');

  // El servidor responde con una fecha ANTERIOR a la guardada: es un replay o un
  // downgrade, no una version nueva. La cache buena debe sobrevivir.
  const good = fake.storage.get(CACHE_KEY).sources.easyprivacy;
  remote = 'Wed, 21 Oct 2025 07:28:00 GMT';
  await adblock.updateFilters({ manual: true, force: true });
  assert.deepEqual(fake.storage.get(CACHE_KEY).sources.easyprivacy.networkRules, good.networkRules,
    'la cache no se reemplaza por la version vieja');
  assert.notEqual(fake.storage.get(SETTINGS_KEY).update.status, 'success',
    'y el intento queda registrado como fallo, no como actualizacion exitosa');
  await settle();
});

test('un worker muerto a mitad del commit se repara con el journal durable', async () => {
  const fake = createFakeChrome();
  stubLists();
  const first = await installModule(fake);
  await first.initialize();
  await first.updateFilters({ manual: true });
  const good = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.ok(good.length > 0, 'hay una generacion sana instalada');

  // Simula la muerte: el worker dejo un journal con reglas ya aplicadas a medio commit y
  // un residuo en DNR que no pertenece a ninguna generacion valida.
  const orphans = [900_001, 900_002, 900_003];
  for (const id of orphans) {
    fake.dnr.rules.set(id, { id, priority: 1, action: { type: 'block' }, condition: { urlFilter: `||huerfano${id}.test^` } });
  }
  fake.data.set(JOURNAL_KEY, { phase: 'staging', slot: 1, stagedIds: orphans, at: Date.now() });

  // Worker nuevo: el arranque tiene que reconciliar antes de seguir.
  const second = await installModule(fake);
  const state = await second.initialize();
  assert.equal(state.ok, true, 'initialize sigue funcionando tras la reparacion');
  assert.equal(fake.storage.has(JOURNAL_KEY), false, 'el journal se limpia al reconciliar');

  const after = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.equal(
    after.some((rule) => orphans.includes(rule.id)),
    false,
    'los ids staged del commit muerto se eliminan',
  );
  const diagnostics = await second.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  assert.ok(diagnostics.diagnostics.security.recoveredTransaction, 'y la traza queda en el diagnostico');
  assert.equal(diagnostics.diagnostics.security.recoveredTransaction.stagedRules, 3);
  await settle();
});

test('un worker muerto con status updating se recupera aunque no haya cache pendiente', async () => {
  const fake = createFakeChrome();
  stubLists();
  const first = await installModule(fake);
  await first.initialize();

  // El worker murio justo despues de marcar "updating": no hay journal ni cache pending.
  const settings = fake.storage.get(SETTINGS_KEY);
  fake.data.set(SETTINGS_KEY, {
    ...settings,
    update: { ...settings.update, status: 'updating', error: '' },
  });

  const second = await installModule(fake);
  const state = await second.initialize();
  assert.notEqual(state.updateStatus, 'updating', 'el estado colgado no sobrevive al arranque');
  await settle();
});

test('un error de cuota degrada a la copia sin LKG y la actualizacion sigue', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });
  const before = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.ok(before.length > 0);

  // Chrome puede rechazar la escritura por cuota de forma persistente. La regla es: no
  // perder la cobertura buena y decirlo, en vez de dejar el sitio sin bloqueo.
  // Se sirve contenido nuevo (version y fecha posteriores) para que la generacion que
  // instala de verdad sea distinta: si no, no habria nada que escribir.
  stubLists({
    'easyprivacy.txt': () => listResponse(`${fixture}||nuevo.example^\n`, {
      lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT',
    }),
  });
  fake.dnr.quota = 'MAX_NUMBER_OF_DYNAMIC_RULES exceeded';
  await adblock.updateFilters({ manual: true, force: true });

  const after = await fake.api.declarativeNetRequest.getDynamicRules();
  const previous = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  const current = new Set(after.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  assert.ok(previous.size > 0, 'habia cobertura instalada antes del fallo');
  for (const urlFilter of previous) {
    assert.ok(current.has(urlFilter), `la cobertura previa ${urlFilter} sobrevive al error de cuota`);
  }
  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(state.updateStatus, 'degraded', 'y el estado queda marcado como degradado');
  assert.ok(String(state.error || '').length > 0, 'con un motivo legible');

  // La transaccion fallida deja journal a proposito: es la traza para el proximo worker.
  // Ese worker debe reconciliarla y dejarse en estado limpio.
  assert.equal(fake.storage.has(JOURNAL_KEY), true, 'queda journal de la transaccion rota');
  const next = await installModule(fake);
  await next.initialize();
  assert.equal(fake.storage.has(JOURNAL_KEY), false, 'y el siguiente worker lo reconcilia');
  const healed = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.ok(healed.length > 0, 'sin dejar el sitio sin cobertura');
  await settle();
});

test('los cosmeticos remotos llegan al content script por la cache compacta', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true });

  const cosmetics = fake.storage.get('adblockExtractCosmetics');
  assert.ok(cosmetics, 'hay una cache de cosmeticos separada de la de red');
  assert.equal(cosmetics.schemaVersion >= 1, true, 'con su propio schema');
  const easylist = cosmetics.sources.easylist;
  assert.ok(easylist, 'la cache de cosmeticos es por fuente');
  assert.equal(easylist.sourceUrl, 'https://easylist.to/easylist/easylist.txt',
    'y conserva el origen: el content script lo exige para no aplicar una cache huerfana');
  const selectors = easylist.cosmeticRules.map((rule) => JSON.stringify(rule));
  assert.ok(selectors.some((rule) => rule.includes('.module-ad')), 'el selector de la lista llega');
  assert.ok(selectors.some((rule) => rule.includes('module-domain-ad')),
    'incluido el selector acotado por dominio');
  assert.ok(cosmetics.counts.cosmeticRules > 0, 'y el conteo total');

  // Y el content script recibe esa cache por el contrato de estado.
  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(state.cosmeticRuleCount > 0, true, 'el estado expone el conteo cosmetico');
  assert.equal(state.sources.find((source) => source.id === 'easylist').cosmeticRuleCount > 0, true,
    'y tambien por fuente');
  await settle();
});

test('una lista recortada por limites se informa como cobertura menor, no como error', async () => {
  // El recorte (tope del parser o presupuesto de bytes) no es un fallo de descarga: con las
  // cuotas por fuente las listas reales se recortan siempre, asi que el estado de la
  // actualizacion sigue en "success" y el recorte se informa aparte y con nombre.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();

  // Tope de 1 regla de red: el parser descarta el resto y marca la entrada como truncada.
  globalThis.AdblockExtractFilters = { ...filters, LIMITS: { ...filters.LIMITS, MAX_NETWORK_RULES: 1 } };
  await adblock.updateFilters({ manual: true });

  const stored = fake.storage.get(SETTINGS_KEY);
  assert.equal(stored.update.status, 'success', 'una descarga exitosa no se degrada por capacidad');
  assert.equal(stored.update.error, '');

  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  const trimmed = state.sources.filter((source) => source.partial === true);
  assert.ok(trimmed.length >= 1, 'las fuentes recortadas se marcan en el estado que ve la UI');
  for (const source of trimmed) {
    assert.equal(source.hasCache, true);
    assert.ok(source.networkRuleCount <= 1, 'y su conteo refleja lo instalado, no lo publicado');
  }
  assert.equal(state.trimmedSources, trimmed.length, 'ademas se expone cuantas listas quedaron recortadas');

  const diagnostics = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  assert.equal(
    diagnostics.diagnostics.sources.some((source) => source.partial === true),
    true,
    'y el detalle de fuentes del diagnostico lo expone',
  );

  // Sin recorte la señal se apaga: no es un flag pegajoso. Las tres listas llegan con
  // fecha posterior y una regla nueva, como haria una publicacion real (misma version con
  // contenido distinto la rechaza la guarda de procedencia, a proposito).
  globalThis.AdblockExtractFilters = filters;
  stubLists({
    'easylist.to': () => listResponse(`${fixture}||nuevo.example^\n`, {
      lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT',
    }),
  });
  await adblock.updateFilters({ manual: true, force: true });
  const complete = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(complete.trimmedSources, 0);
  assert.equal(complete.sources.some((source) => source.partial === true), false);
  await settle();
});

// Listas grandes pero DENTRO del tope de respuesta (8 MB): red de 700 B, cosmetica de
// 120 B. Las cuotas por conteo las dejarian pasar y por eso hay que mirar los bytes.
function bulkyList(network, cosmetics, tag) {
  const lines = ['[Adblock Plus 2.0]', `! Title: ${tag}`, '! Version: 1'];
  // Host largo y VALIDO (muchos labels): alarga el urlFilter sin inventar sintaxis de
  // opcion, que el parser rechaza.
  const tail = Array.from({ length: 60 }, (unused, index) => `s${index}`).join('.');
  for (let index = 0; index < network; index += 1) {
    lines.push(`||h${index}.${tail}.${tag}.example^`);
  }
  for (let index = 0; index < cosmetics; index += 1) {
    lines.push(`##.c${index}-${tag}`);
  }
  return lines.join('\n');
}

function jsonBytes(value) {
  return new TextEncoder().encode(JSON.stringify(value === undefined ? null : value)).byteLength;
}

function isObjectish(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Un dominio de condicion DNR tiene que parecer un hostname: con punto, sin dos puntos
// (IPv6) ni corchetes, y con etiqueta valida.
function dnrHostLike(domain) {
  if (typeof domain !== 'string' || !domain || domain.length > 253) return false;
  if (/[[\]:]/.test(domain)) return false;
  if (!domain.includes('.')) return false;
  return domain.split('.').every((label) => /^[a-z0-9-]+$/i.test(label) && !label.startsWith('-'));
}

// Las fuentes viven en un objeto o en un array segun como se haya sembrado el storage.
function allSourceEntries(settings) {
  const out = [];
  if (Array.isArray(settings?.sources)) out.push(...settings.sources);
  else if (settings?.sources && typeof settings.sources === 'object') out.push(...Object.values(settings.sources));
  if (Array.isArray(settings?.customSources)) out.push(...settings.customSources);
  return out.filter((source) => source && typeof source === 'object');
}

const STORAGE_BUDGET = 4 * 1024 * 1024;
const STORAGE_LOCAL_LIMIT = 10 * 1024 * 1024;

test('el presupuesto de bytes aguanta el peor caso de las cuotas antes de tocar storage', async () => {
  const fake = createFakeChrome();
  stubLists({
    'easylist.txt': () => listResponse(bulkyList(2_000, 2_500, 'easy'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
    'easyprivacy.txt': () => listResponse(bulkyList(1_500, 200, 'priv'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
    'fanboy': () => listResponse(bulkyList(800, 1_500, 'fanboy'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  // 1) La cache de red serializada cabe en el presupuesto, por muchas reglas que traiga.
  const cache = fake.storage.get(CACHE_KEY);
  assert.ok(cache, 'hay cache escrita');
  assert.ok(
    jsonBytes(cache) <= STORAGE_BUDGET,
    `la cache de red cabe en 4 MB: ${jsonBytes(cache)} B`,
  );

  // 2) Y lo que ocupa storage de verdad (red + cosmetica + copia de respaldo) tambien:
  //    el limite de storage.local es 10 MB y las tres copias se escriben juntas.
  const used = await fake.api.storage.local.getBytesInUse(null);
  assert.ok(
    used <= STORAGE_LOCAL_LIMIT,
    `el conjunto de claves cabe en los 10 MB de storage.local: ${used} B`,
  );

  // 3) El recorte por bytes se reporta como cobertura menor, no como fallo.
  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(
    fake.storage.get(SETTINGS_KEY).update.status,
    'success',
    'un recorte por capacidad no degrada el estado de la actualizacion',
  );
  await settle();
});

test('bajo presion de bytes ninguna lista acapara el presupuesto: el reparto es por fuente', async () => {
  // Sin presion cada lista guardaria lo que pidio, asi que la unica invariante que importa
  // es la de BAJO PRESION: cuando el total no entra, el recorte reparte y no deja a una
  // fuente en cero mientras otra conserva todo.
  const fake = createFakeChrome();
  stubLists({
    'easylist.txt': () => listResponse(bulkyList(4_000, 2_500, 'easy'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
    'easyprivacy.txt': () => listResponse(bulkyList(4_000, 200, 'priv'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
    'fanboy': () => listResponse(bulkyList(4_000, 4_500, 'fanboy'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  const cache = fake.storage.get(CACHE_KEY);
  const total = jsonBytes(cache);
  const perSource = Object.entries(cache.sources).map(([id, entry]) => [id, jsonBytes(entry)]);

  // El presupuesto tiene que estar apretado de verdad, o el test no probaria nada.
  assert.ok(
    Object.values(cache.sources).some((entry) => entry.truncated === true),
    'el escenario realmente presiona el presupuesto (alguien quedo recortado)',
  );
  assert.ok(total <= STORAGE_BUDGET, `el total se respeta: ${total} B de ${STORAGE_BUDGET}`);

  // Reparto: ninguna fuente se queda sin cobertura y el desbalance es acotado.
  for (const [id, bytes] of perSource) {
    assert.ok(bytes > 0, `${id} conserva cobertura (${bytes} B)`);
  }
  const biggest = Math.max(...perSource.map(([, bytes]) => bytes));
  const smallest = Math.min(...perSource.map(([, bytes]) => bytes));
  assert.ok(
    biggest <= smallest * 4,
    `el reparto es parejo: mayor=${biggest} B, menor=${smallest} B`,
  );
  await settle();
});

test('un origen compromise que sirve otra cosa no reemplaza la cache buena', async () => {
  // El host pinneado ES el origen: si ese origen se compromete (o devuelve la home, una
  // pagina de error o un portal cautivo), la cobertura previa tiene que sobrevivir intacta
  // y el aviso tiene que ser legible, no un "success" con basura cacheada.
  const scenarios = [
    { name: 'pagina de error en html', type: 'text/html; charset=utf-8' },
    { name: 'captive portal json', type: 'application/json' },
    { name: 'binario sin tipo', type: 'application/octet-stream' },
    { name: 'sin content-type', type: null },
  ];

  for (const scenario of scenarios) {
    const fake = createFakeChrome();
    stubLists();
    const adblock = await installModule(fake);
    await adblock.initialize();
    await drain(20);
    await adblock.updateFilters({ manual: true, force: true });
    const before = await fake.api.declarativeNetRequest.getDynamicRules();
    assert.ok(before.length > 0, `antes de compromising: hay cobertura (${scenario.name})`);

    // Ahora el origen pinneado sirve otra cosa, con fecha nueva para que no sea un 304.
    stubLists({
      'easylist.to': () => listResponse('<html><body>maintenance</body></html>', {
        lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT',
        contentType: scenario.type,
      }),
    });
    await adblock.updateFilters({ manual: true, force: true });

    const settings = fake.storage.get(SETTINGS_KEY);
    const stored = fake.storage.get(CACHE_KEY);
    assert.ok(
      Array.isArray(stored.sources.easylist?.networkRules) && stored.sources.easylist.networkRules.length > 0,
      `la cache buena de easylist sobrevive a ${scenario.name}`,
    );
    assert.equal(
      stored.sources.easylist.metadata.lastModified,
      'Wed, 21 Oct 2026 07:28:00 GMT',
      'y no se reescribe con la version del origen compromise',
    );
    const after = await fake.api.declarativeNetRequest.getDynamicRules();
    const previous = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
    const current = new Set(after.map((rule) => rule.condition?.urlFilter).filter(Boolean));
    for (const urlFilter of previous) {
      assert.ok(current.has(urlFilter), `${urlFilter} sigue instalado tras ${scenario.name}`);
    }
    assert.notEqual(settings.update.status, 'success', `el intento queda marcado como fallo (${scenario.name})`);
    await settle();
  }
});

test('una lista servida por el propio origen pinneado no puede neutralizar lo instalado', async () => {
  // El host es legitimo y el content-type es correcto: el contenido es el hostil. Es el
  // escenario realista de supply-chain, y no depende de que el parser tenga un fallo.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });
  const before = await fake.api.declarativeNetRequest.getDynamicRules();

  stubLists({
    'easylist.to': () => listResponse([
      '! Version: 1',
      '@@||*',
      '@@||doubleclick.net^',
      '@@||ads.fixture.example^',
      '/.*/',
      '||exfiltrate.example^$redirect=https://evil.example/',
      '||ads.fixture.example^$removeparam=id',
      '||campaing.example^$xmlhttprequest,domain=*',
    ].join('\n'), { lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT' }),
  });
  await adblock.updateFilters({ manual: true, force: true });
  await settle();

  const after = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.equal(after.some((rule) => rule.action.type === 'allow'), false, 'ninguna excepcion global se instala');
  assert.equal(after.some((rule) => rule.action.type === 'redirect'), false, 'ni redirecciones a otro origen');
  assert.equal(after.some((rule) => rule.action.type === 'modifyHeaders'), false, 'ni modifyHeaders');
  assert.equal(after.some((rule) => rule.condition?.regexFilter), false, 'ni regex');
  const previous = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  const current = new Set(after.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  for (const urlFilter of previous) {
    assert.ok(current.has(urlFilter), `${urlFilter} no se pierde por una lista hostil`);
  }
  await settle();
});

// Carga background.js (el service worker) con un chrome falso. Devuelve los listeners
// registrados para poder disparar los eventos de ciclo de vida de la extension.
async function loadBackground(fake, adblock, { importScripts } = {}) {
  const previous = globalThis.AdblockExtract;
  globalThis.AdblockExtract = adblock;
  const previousChrome = globalThis.chrome;
  globalThis.chrome = {
    ...fake.api,
    commands: { onCommand: { addListener() {} } },
    scripting: { async executeScript() { return []; } },
    windows: { WINDOW_ID_CURRENT: -2 },
    tabs: {
      ...fake.api.tabs,
      async get() { return {}; },
      async sendMessage() { throw new Error('sin receptor'); },
      async captureVisibleTab() { return ''; },
    },
  };
  const path = require.resolve('../background.js');
  delete require.cache[path];
  // background.js arranca con importScripts (API de service worker, no existe en Node).
  // Los modulos ya estan instalados por installModule, asi que no hay que importar nada.
  const previousImportScripts = globalThis.importScripts;
  globalThis.importScripts = importScripts || (() => {});
  try {
    require(path);
  } finally {
    delete require.cache[path];
    globalThis.chrome = previousChrome;
    globalThis.AdblockExtract = previous;
    if (previousImportScripts === undefined) delete globalThis.importScripts;
    else globalThis.importScripts = previousImportScripts;
  }
  return fake.listeners;
}

test('el arranque de la extension y su actualizacion reconcilian sin esperar un mensaje', async () => {
  // Un service worker solo corre cuando algo lo despierta. Si onStartup/onInstalled no
  // estuvieran registrados en top-level, una actualizacion de la extension o un arranque
  // de perfil dejarian journal, cache y DNR sin reconciliar hasta el proximo mensaje o
  // alarma. Esto prueba el despertar, no la logica de reconciliación (que va aparte).
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);

  // Residuo de una transaccion muerta: hay que repararlo al despertar.
  const orphans = [910_001, 910_002];
  for (const id of orphans) {
    fake.dnr.rules.set(id, { id, priority: 1, action: { type: 'block' }, condition: { urlFilter: `||sobra${id}.test^` } });
  }
  fake.data.set(JOURNAL_KEY, { phase: 'staging', slot: 1, stagedIds: orphans, at: Date.now() });

  // Se carga el service worker: los listeners tienen que existir SIN que ocurra ningun evento.
  const listeners = await loadBackground(fake, adblock);
  assert.equal(listeners.startup.length, 1, 'onStartup queda registrado al cargar el worker');
  assert.equal(listeners.installed.length, 1, 'onInstalled tambien');
  assert.equal(listeners.alarm.length, 1, 'y la alarma del bloqueador');

  // Arranque del perfil: dispara la reconciliación sin ningún mensaje de por medio.
  for (const listener of listeners.startup) await listener();
  await drain(20);
  assert.equal(fake.storage.has(JOURNAL_KEY), false, 'onStartup reconcilia el journal pendiente');
  const afterStartup = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.equal(
    afterStartup.some((rule) => orphans.includes(rule.id)),
    false,
    'y borra las reglas huerfanas del commit muerto',
  );
  await settle();
});

test('una actualizacion de la extension reconcilia y un fallo de arranque queda persistido', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);

  const orphans = [920_001];
  fake.dnr.rules.set(920_001, {
    id: 920_001, priority: 1, action: { type: 'block' }, condition: { urlFilter: '||vieja.test^' },
  });
  fake.data.set(JOURNAL_KEY, { phase: 'staging', slot: 1, stagedIds: orphans, at: Date.now() });

  const listeners = await loadBackground(fake, adblock);
  for (const listener of listeners.installed) await listener({ reason: 'update' });
  await drain(20);
  assert.equal(fake.storage.has(JOURNAL_KEY), false, 'onInstalled reconcilia al actualizar la extension');
  await settle();

  // Si la inicializacion falla, el fallo tiene que quedar persistido (no tragado): asi el
  // estado sobrevive a la muerte del worker y hay reintento programado. La API real esta
  // congelada a proposito, asi que el wiring se prueba con un stub y la persistencia con
  // el modulo de verdad.
  const recorded = [];
  const stubApi = {
    installListeners() {},
    async initialize() { throw new Error('DNR no disponible'); },
    async recordStartupFailure(error) { recorded.push(error); },
  };
  const wiring = createFakeChrome();
  const wiringListeners = await loadBackground(wiring, stubApi);
  await drain(20);
  const onLoad = recorded.length;
  for (const listener of wiringListeners.startup) await listener();
  for (const listener of wiringListeners.installed) await listener({ reason: 'update' });
  await drain(20);
  // Tres despertares: al cargar el worker, onStartup y onInstalled. Los tres pasan por el
  // mismo catch, asi que ninguno se traga el fallo.
  assert.equal(onLoad, 1, 'la carga del worker ya intenta inicializar');
  assert.equal(recorded.length, 3, 'y ningun despertar se traga un fallo de arranque');
  assert.match(String(recorded[0]?.message || ''), /DNR no disponible/);

  // Y la persistencia real: reason + motivo + alarma de reintento.
  const broken = createFakeChrome();
  stubLists();
  const realApi = await installModule(broken);
  await realApi.initialize();
  // initialize() dispara el seed solo: se deja terminar, porque una actualizacion exitosa
  // BORRA el fallo de arranque (updateSourceMetadata hace delete next.update.reason). Sin
  // esta espera el test mide una carrera, no el comportamiento.
  await settle();
  await realApi.recordStartupFailure(new Error('DNR no disponible'));
  await drain(20);
  const settings = broken.storage.get(SETTINGS_KEY);
  assert.equal(settings.update.reason, 'startup', 'el fallo de arranque queda registrado');
  assert.equal(settings.update.status, 'error', 'y el estado queda en error, no en success');
  assert.ok(String(settings.update.error || '').includes('DNR no disponible'), 'con su motivo');
  assert.equal(settings.update.startupRetries >= 1, true, 'y cuenta el reintento');
  assert.ok(broken.alarms.created.has(ALARM_NAME), 'con alarma de reintento programada');
  await settle();
});

test('un rollback del reloj nunca vuelve fresca una cache vieja', async () => {
  // Es el ataque clasico de reloj: se adelanta la maquina, se descargan listas viejas
  // "nuevas", y despues se corrige la hora. Con un lastSuccess en el futuro, la edad es
  // INCERTIDA y la cache se declara vencida: nunca fresca por error.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  const fresh = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(fresh.staleSources, 0, 'recien descargada no esta vencida');
  assert.equal(fresh.staleAfterDays, 7, 'la politica de antiguedad es explicita');

  // Se simula el rollback: el timestamp guardado queda 30 dias en el futuro.
  const settings = fake.storage.get(SETTINGS_KEY);
  const future = Date.now() + 30 * 86_400_000;
  const rewritten = JSON.parse(JSON.stringify(settings));
  for (const source of allSourceEntries(rewritten)) {
    source.lastSuccess = future;
    source.lastFetched = future;
  }
  fake.data.set(SETTINGS_KEY, rewritten);
  const cache = fake.storage.get(CACHE_KEY);
  for (const entry of Object.values(cache.sources)) entry.cachedAt = future;
  fake.data.set(CACHE_KEY, cache);

  const rolled = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.ok(rolled.staleSources > 0, 'con el reloj atrasado la cache se declara vencida');
  assert.ok(
    rolled.sources.every((source) => source.ageMs === null || source.stale === true),
    'y ninguna fuente con edad incierta se presenta como fresca',
  );
  // El diagnostico declara la politica para que sea auditable.
  const diagnostics = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  assert.equal(diagnostics.diagnostics.staleness.staleAfterDays, 7);
  assert.equal(diagnostics.diagnostics.staleness.clockSkewToleranceHours, 6);
  assert.ok(diagnostics.diagnostics.staleness.staleSources > 0);
  await settle();
});

test('una cache vieja se declara vencida sin tocar la cobertura instalada', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });
  const rulesBefore = await fake.api.declarativeNetRequest.getDynamicRules();

  // 10 dias despues, sin descarga posible: la cache sigue sirviendo, pero vencida.
  const stale = Date.now() - 10 * 86_400_000;
  const settings = fake.storage.get(SETTINGS_KEY);
  const rewritten = JSON.parse(JSON.stringify(settings));
  for (const source of allSourceEntries(rewritten)) {
    source.lastSuccess = stale;
    source.lastFetched = stale;
  }
  fake.data.set(SETTINGS_KEY, rewritten);
  const cache = fake.storage.get(CACHE_KEY);
  for (const entry of Object.values(cache.sources)) entry.cachedAt = stale;
  fake.data.set(CACHE_KEY, cache);

  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(state.staleSources, 3, 'las tres listas quedan vencidas');
  assert.ok(state.sources.every((source) => source.stale === true));
  assert.ok(
    state.sources.every((source) => source.ageMs >= 10 * 86_400_000 - 1000),
    'y la edad reportada es la real, no cero',
  );
  assert.equal(state.coverageStatus, 'complete', 'vencida no es lo mismo que recortada');

  // Vencida no significa inutil: la cobertura sigue instalada.
  const rulesAfter = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.equal(rulesAfter.length, rulesBefore.length, 'no se desinstala nada por estar vencida');
  await settle();
});

test('la alarma de actualizacion no sincroniza a todas las instalaciones', async () => {
  // Sin jitter, cada instalacion nueva dispara su primer update en el mismo minuto y
  // golpea easylist.to a la vez. Se comprueba que el delay inicial varia.
  const delays = [];
  for (let round = 0; round < 6; round += 1) {
    const fake = createFakeChrome();
    stubLists();
    const adblock = await installModule(fake);
    await adblock.initialize();
    await drain(20);
    await adblock.ensureAlarm();
    const alarm = fake.alarms.created.get(ALARM_NAME);
    assert.equal(alarm.periodInMinutes, 720, 'el periodo de 12 h no se toca');
    assert.ok(
      alarm.delayInMinutes >= 1 && alarm.delayInMinutes <= 12,
      `el primer disparo cae dentro de la ventana con jitter (${alarm.delayInMinutes})`,
    );
    delays.push(Number(alarm.delayInMinutes.toFixed(3)));
    await settle();
  }
  assert.ok(new Set(delays).size > 1, `las instalaciones no se sincronizan (${delays.join(', ')})`);
});

test('con padre e hijo en pausa, quitar el hijo no borra el padre y la UI lo dice', async () => {
  // Padre + hijo a la vez: la baja es por host exacto, el padre sobrevive y el sitio
  // sigue pausado. Antes de `sitePausedBy` eso era un no-op silencioso: el boton de
  // reanudar no hacia nada visible y no habia forma de saber por que.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  // Se pausan los dos: el hijo primero, el padre despues.
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://sub.example.com/a' });
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://example.com/' });
  assert.deepEqual(
    fake.storage.get(SETTINGS_KEY).allowlist,
    ['example.com', 'sub.example.com'],
    'padre e hijo conviven en la allowlist',
  );

  // Con ambos, el sitio se declara pausado por su entrada exacta.
  const bothPaused = await adblock.handleMessage(
    { type: 'ADBLOCK_GET_STATE' },
    { url: 'https://sub.example.com/a' },
  );
  assert.equal(bothPaused.siteAllowed, true);
  assert.equal(bothPaused.sitePausedBy, 'sub.example.com', 'con entrada exacta, esa es la responsable');

  // Quitar el hijo: se borra SOLO el hijo, el padre sobrevive.
  const resumed = await adblock.handleMessage(
    { type: 'ADBLOCK_TOGGLE_SITE' },
    { url: 'https://sub.example.com/a' },
  );
  assert.deepEqual(
    fake.storage.get(SETTINGS_KEY).allowlist,
    ['example.com'],
    'quitar el subdominio NO borra la entrada padre',
  );
  assert.equal(resumed.siteAllowed, true, 'el sitio sigue en pausa, por el padre');
  assert.equal(resumed.sitePausedBy, 'example.com',
    'y el estado nombra al padre responsable, para que no parezca un no-op');

  // Y los hermanos del padre siguen cubiertos por el, no quedan sueltos.
  const sibling = await adblock.handleMessage(
    { type: 'ADBLOCK_GET_STATE' },
    { url: 'https://otro.example.com/x' },
  );
  assert.equal(sibling.siteAllowed, true, 'los subdominios del padre siguen pausados');
  assert.equal(sibling.sitePausedBy, 'example.com');

  // Quitar el padre, ahora si, reanuda a todos sus subdominios.
  await adblock.handleMessage({ type: 'ADBLOCK_TOGGLE_SITE' }, { url: 'https://example.com/' });
  const afterParent = await adblock.handleMessage(
    { type: 'ADBLOCK_GET_STATE' },
    { url: 'https://sub.example.com/a' },
  );
  assert.equal(afterParent.siteAllowed, false, 'sin padre ni hijo, el sitio se reanuda');
  assert.equal(afterParent.sitePausedBy, '');
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, []);
  await settle();
});

test('una cache envenenada con dominios invalidos no puede congelar la generacion', async () => {
  // Chrome rechaza a NIVEL DEL LOTE una regla con un dominio invalido: si una sola regla
  // envenenada llegara a updateDynamicRules, se pierde la generacion entera y el usuario
  // se queda sin bloqueo. Este es el unico camino que no pasa por el parser.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });
  const before = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.ok(before.length > 0);

  await poisonCache(fake, 'easylist', {
    sourceUrl: 'https://easylist.to/easylist/easylist.txt',
    networkRules: [
      // IPv6: normalizeDomain('[::1]') devuelve '::1', o sea un "dominio" con dos puntos.
      { urlFilter: '||ipv6.example^', initiatorDomains: ['[::1]', 'ok.test'] },
      { urlFilter: '||sufijo.example^', initiatorDomains: ['com', 'co.uk'] },
      { urlFilter: '||largo.example^', initiatorDomains: [`${'x'.repeat(300)}.test`] },
      { urlFilter: '||espacios.example^', initiatorDomains: ['no es un dominio'] },
      // Excluidas igual: una exclusion invalida tambien envenena la condicion.
      { urlFilter: '||excl.example^', excludedInitiatorDomains: ['::1', 'ok.test'] },
      { urlFilter: '||sana.example^', initiatorDomains: ['sana.example'] },
    ],
  });
  await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  for (let round = 0; round < 3; round += 1) await settle();
  // Ruta explicita: por contrato compila entero, sin depender del debounce reactivo.
  await adblock.handleMessage({ type: 'ADBLOCK_SET_CATEGORY', category: 'privacy', enabled: false });
  await adblock.handleMessage({ type: 'ADBLOCK_SET_CATEGORY', category: 'privacy', enabled: true });
  await settle();

  const after = await fake.api.declarativeNetRequest.getDynamicRules();
  const st = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(st.updateStatus, 'success', 'una cache envenenada no degrada el estado');
  const conditionDomains = after.flatMap((rule) => [
    ...(rule.condition?.initiatorDomains || []),
    ...(rule.condition?.initiatorDomains || []),
    ...(rule.condition?.excludedInitiatorDomains || []),
    ...(rule.condition?.requestDomains || []),
    ...(rule.condition?.excludedRequestDomains || []),
    ...(rule.condition?.excludedTopDomains || []),
  ]);
  assert.ok(conditionDomains.length > 0, 'hay dominios en las condiciones');
  for (const domain of conditionDomains) {
    assert.equal(
      dnrHostLike(domain),
      true,
      `ningun dominio invalido llega a DNR (${JSON.stringify(domain)})`,
    );
  }
  // Un dominio invalido NO puede volver global una regla que era acotada: si se descarta
  // el positivo, la regla se descarta, no se compila como bloqueo global.
  const suffix = after.find((rule) => (rule.condition?.urlFilter || '') === '||sufijo.example^');
  assert.equal(suffix, undefined,
    'una regla cuyo positivo era solo sufijos publicos no se instala como bloqueo global');
  const ipv6 = after.find((rule) => (rule.condition?.urlFilter || '') === '||ipv6.example^');
  assert.deepEqual(ipv6?.condition.initiatorDomains, ['ok.test'],
    'del positivo mixto sobrevive solo la parte valida');
  // Y la cobertura sana sigue instalada.
  const previous = new Set(before.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  const current = new Set(after.map((rule) => rule.condition?.urlFilter).filter(Boolean));
  for (const urlFilter of previous) {
    assert.ok(current.has(urlFilter), `la cobertura previa ${urlFilter} sobrevive`);
  }
  assert.ok(after.some((rule) => (rule.condition?.urlFilter || '') === '||sana.example^'));
});

test('la allowlist tiene tope de entradas y de bytes', async () => {
  // El cap existe (100 entradas / 16 KB) y ademas rechaza sufijos publicos, hosts sin
  // punto y basura. Se prueba sembrando storage hostile, que es el camino que no pasa por
  // toggleSite.
  const fake = createFakeChrome();
  stubLists();
  const hostile = [];
  for (let index = 0; index < 400; index += 1) hostile.push(`s${index}.ejemplo${index}.test`);
  for (const bad of ['com', 'co.uk', 'github.io', 'localhost', 'no-es-un-dominio', '', '::1', 'a'.repeat(300)]) {
    hostile.push(bad);
  }
  fake.data.set(SETTINGS_KEY, { ...(fake.storage.get(SETTINGS_KEY) || {}), allowlist: hostile });
  const adblock = await installModule(fake);
  const state = await adblock.initialize();

  assert.ok(state.allowlist.length <= 100, `tope de entradas respetado (${state.allowlist.length})`);
  const bytes = state.allowlist.reduce((total, domain) => total + domain.length + 1, 0);
  assert.ok(bytes <= 16 * 1024, `tope de bytes respetado (${bytes})`);
  for (const bad of ['com', 'co.uk', 'github.io', 'localhost', '::1']) {
    assert.equal(state.allowlist.includes(bad), false, `rechaza ${JSON.stringify(bad)}`);
  }
  assert.equal(state.allowlist.includes('s0.ejemplo0.test'), true, 'pero conserva las validas');
  await settle();
});

test('un worker sin memoria sigue reportando el updating persistido, y la UI lo usa', async () => {
  // El escenario: el worker murio a mitad de una actualizacion. El estado en memoria se
  // perdio con el, asi que `state.updating` es false; lo unico que dice "hay algo en
  // curso" es el status persistido. Por eso la UI no puede derivar el boton solo de
  // `state.updating`.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  // Se simula la muerte: queda el status persistido, no hay proceso vivo.
  const settings = fake.storage.get(SETTINGS_KEY);
  fake.data.set(SETTINGS_KEY, {
    ...settings,
    update: { ...settings.update, status: 'updating' },
  });
  const orphan = await adblock.getState({ url: 'https://ejemplo.test/' });
  assert.equal(orphan.updateStatus, 'updating', 'el status persistido sobrevive al worker');
  assert.equal(orphan.updating, false, 'pero la memoria del worker no: updating es false');

  // Por eso las tres derivaciones de la UI tienen que mirar el status, no solo la memoria.
  const source = readFileSync(new URL('../options.js', import.meta.url), 'utf8');
  const busyChecks = source.match(/updateStatus === 'updating'/g) || [];
  assert.ok(busyChecks.length >= 3,
    `la UI consulta updateStatus en etiqueta, boton y disabled (${busyChecks.length} usos)`);
  assert.match(source, /const updating = state\.updateStatus === 'updating'/,
    'la etiqueta del boton no depende solo de state.updating');
  assert.match(
    source,
    /updateButton\.disabled = disabled \|\| currentState\?\.updateStatus === 'updating'/,
    'ni el disabled',
  );
  // Y al volver a la pestana se reconsulta, que es lo que despierta al worker.
  assert.match(source, /window\.addEventListener\('focus', refreshWhenVisible\)/,
    'options reconsulta al volver a la pestana');
  assert.match(source, /visibilitychange/, 'y al volver a ser visible');

  // Con initialize() corriendo, la recuperacion lo resuelve.
  const healed = await installModule(fake);
  await healed.initialize();
  const after = await healed.getState({ url: 'https://ejemplo.test/' });
  assert.notEqual(after.updateStatus, 'updating', 'initialize despeja el estado colgado');
  await settle();
});

test('el tope de generacion declara lo que no entra, en vez de recortar en silencio', async () => {
  // El caso: las cuotas declaradas suman mas que el tope de compilacion, y el recorte
  // era invisible. Con el tope bajo a proposito, la ultima fuente se queda sin instalar y
  // TIENE que quedar marcada como recortada, con los conteos a la vista.
  const fake = createFakeChrome();
  // El fixture chico no alcanza: hacen falta listas con volumen para presionar el tope.
  stubLists({
    'easylist.txt': () => listResponse(bulkyList(600, 50, 'easy'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
    'easyprivacy.txt': () => listResponse(bulkyList(600, 50, 'priv'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
    'fanboy': () => listResponse(bulkyList(600, 50, 'fanboy'), {
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);

  // Tope de generacion muy bajo: no entra ni la primera lista completa.
  globalThis.AdblockExtractFilters = {
    ...filters,
    LIMITS: { ...filters.LIMITS, MAX_GENERATION_RULES: 300 },
  };
  await adblock.updateFilters({ manual: true, force: true });
  await settle();

  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  const cut = state.sources.filter((source) => source.hasCache && source.consideredRuleCount !== null
    && source.consideredRuleCount < source.networkRuleCount);
  assert.ok(cut.length > 0, 'alguna fuente quedo con reglas sin intentar');
  for (const source of cut) {
    assert.equal(source.partial, true, `${source.id} se declara recortada, no "completa"`);
    assert.ok(source.installedRuleCount <= source.consideredRuleCount,
      'installed no puede superar considered');
    assert.ok(source.consideredRuleCount < source.networkRuleCount,
      'considered es menor que lo que hay en cache: eso es el recorte');
  }
  assert.equal(state.coverageStatus, 'trimmed', 'y el estado global lo refleja');
  assert.ok(state.trimmedSources > 0);

  // installed < considered NO es un recorte: son rechazos de calidad, ya contados aparte.
  const quality = state.sources.filter((source) => source.installedRuleCount !== null
    && source.installedRuleCount < source.consideredRuleCount);
  for (const source of quality) {
    assert.ok(source.installedRuleCount <= source.consideredRuleCount);
  }

  // La aritmetica del presupuesto es auditable desde el diagnostico.
  const diagnostics = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  const budget = diagnostics.diagnostics.ruleBudget;
  assert.equal(budget.builtinNetworkQuota, 13_000, 'las tres integradas declaran 13.000 de red');
  assert.equal(budget.generationBudget, 300, 'el tope forzado del test');
  assert.ok(
    budget.builtinNetworkQuota + budget.customNetworkTarget > budget.generationBudget,
    'las cuotas declaradas superan el tope: por eso hace falta reservar y declarar',
  );
  assert.ok(Object.keys(budget.appliedBySource).length > 0, 'y el applied por fuente es auditable');
  // El presupuesto propio tiene que caber en lo que sobra de las integradas.
  const limits = diagnostics.diagnostics.limits;
  assert.equal(limits.customCacheTargets.network, 1_200);
  assert.ok(
    budget.builtinNetworkQuota + limits.customCacheTargets.network <= 14_500,
    'integradas + propias caben en el tope de generacion por defecto',
  );
  await settle();
});

test('una etiqueta estructural desnuda no se aplica: solo el selector especifico', async () => {
  // ##main o ##section no apuntan a un anuncio: apuntan a la pagina. uBO/ABP los marcan
  // como no soportados en vez de aplicarlos. Lo que si entra es el selector ya especifico.
  const bare = [
    'main', 'section', 'header', 'footer', 'nav', 'article', 'aside', 'div', 'span', 'p',
    'a', 'img', 'iframe', 'form', 'input', 'button', 'table', 'li', 'ul', 'h1', 'h3',
  ];
  const specific = [
    '.ad-banner', '#ad-slot', 'div.ad', 'main.wrapper', 'header > .logo', 'section .promo',
    'a[href^="http"]', '[data-ad]', 'div#sponsor', '.a, .b', 'MAIN.ad', 'div[class~="ad"]',
  ];

  for (const selector of bare) {
    const parsed = filters.parseFilterList(`##${selector}\n`, { sourceId: 't' });
    assert.equal(
      parsed.cosmeticRules.length,
      0,
      `##${selector} se rechaza: ocultaria la pagina entera`,
    );
  }
  for (const selector of specific) {
    const parsed = filters.parseFilterList(`##${selector}\n`, { sourceId: 't' });
    assert.equal(
      parsed.cosmeticRules.length,
      1,
      `##${selector} se conserva: ya es especifico`,
    );
  }
  // Una lista donde SOLO una parte es genérica se rechaza entera: no se aplica a medias.
  // (En ABP el marcador va una vez: `##.ad, main`, no `##.ad, ##main`.)
  const mixed = filters.parseFilterList('##.ad, main\n', { sourceId: 't' });
  assert.equal(mixed.cosmeticRules.length, 0, 'una parte generica invalida la regla completa');
  const allSpecific = filters.parseFilterList('##.ad, .promo\n', { sourceId: 't' });
  assert.equal(allSpecific.cosmeticRules.length, 1, 'una lista de selectores especificos se conserva');
  // Y `main > div` tampoco: dos compounds estructurales, nada especifico.
  assert.equal(
    filters.parseFilterList('##main > div\n', { sourceId: 't' }).cosmeticRules.length,
    0,
    'un selector de dos niveles estructurales tambien es generico',
  );
  // Y html/body/:root siguen como estaban, ahora con la regla mas estricta.
  for (const selector of ['html', 'body', 'html.app', 'body.foo', ':root']) {
    assert.equal(
      filters.parseFilterList(`##${selector}\n`, { sourceId: 't' }).cosmeticRules.length,
      0,
      `##${selector} se rechaza`,
    );
  }
});

test('un dominio de DNR es mas estricto que un host de URL, y la cache no guarda basura', async () => {
  // Dos preguntas distintas que antes compartian normalizacion:
  //  - URL/allowlist: "normalizar este host" -> acepta IPs (pausar 127.0.0.1 es legitimo)
  //  - condicion DNR: "esto es un hostname registrable" -> NO acepta IPs ni sufijos
  // Lo que no entra a una condicion DNR no debe entrar a la cache, porque Chrome rechaza
  // la regla a NIVEL DEL LOTE y una sola congelaria la generacion entera.
  const rejected = [
    '127.0.0.1', '192.168.1.1', '10.0.0.1', '0x7f.0.0.1',
    '[::1]', '[2001:db8::1]', '::1', '2001:db8::1',
    'localhost', 'com', 'co.uk', 'github.io', 'pages.dev', 'router.local',
  ];
  const accepted = [
    'ok.test', 'sub.ok.test', 'deep.sub.ok.test',
    'ñandú.example', 'xn--and-6ma2c.example',
  ];
  // El chequeo de sufijo es por sufijo, no por igualdad: estos tambien tienen que caer.
  for (const domain of ['foo.co.uk', 'proyecto.github.io', 'app.pages.dev', 'nodo.lan']) {
    rejected.push(domain);
  }

  for (const domain of rejected) {
    assert.equal(filters.isDnrDomain(domain), false, `${domain} no es dominio de DNR`);
    const parsed = filters.parseFilterList(`||a.example^$domain=${domain}\n`, { sourceId: 't' });
    assert.equal(parsed.networkRules.length, 0,
      `${domain} no debe generar ninguna regla: chrome la rechazaria`);
  }
  for (const domain of accepted) {
    assert.equal(filters.isDnrDomain(domain), true, `${domain} si es dominio de DNR`);
    const parsed = filters.parseFilterList(`||a.example^$domain=${domain}\n`, { sourceId: 't' });
    assert.equal(parsed.networkRules.length, 1, `${domain} genera regla`);
  }
  // El IDN entra como punycode ASCII, que es lo que Chrome exige.
  const idn = filters.parseFilterList('||a.example^$domain=ñandú.example\n', { sourceId: 't' });
  assert.deepEqual(idn.networkRules[0].condition.initiatorDomains, ['xn--and-6ma2c.example']);

  // Y la SEPARACION: la allowlist sigue aceptando un IP, porque pausar un sitio por su
  // direccion es una accion valida del usuario (el E2E siembra 127.0.0.1).
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  const paused = await adblock.handleMessage(
    { type: 'ADBLOCK_TOGGLE_SITE' },
    { url: 'https://127.0.0.1:8080/pagina' },
  );
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, ['127.0.0.1'],
    'la allowlist acepta IPs: es otra pregunta');
  assert.equal(paused.siteAllowed, true);
  // Y esa pausa llega a DNR como excludedInitiatorDomains sin romper la generacion.
  const rules = await fake.api.declarativeNetRequest.getDynamicRules();
  assert.ok(rules.length > 0, 'la generacion se instala entera');
  assert.ok(
    rules.some((rule) => (rule.condition?.excludedInitiatorDomains || []).includes('127.0.0.1')),
    'y la exclusion por IP se aplica',
  );
  await settle();
});

test('el presupuesto de cache se deriva de la cuota real de storage.local', async () => {
  // No se asume el numero de MB: se lee QUOTA_BYTES. Un commit escribe hasta tres copias
  // (cache, cosmetica y la anterior), asi que el presupuesto tiene que ser cuota/3 para
  // que el primer intento entre siempre.
  const scenarios = [
    { quota: 10 * 1024 * 1024, expected: Math.floor((10 * 1024 * 1024) / 3) },
    { quota: 5 * 1024 * 1024, expected: Math.floor((5 * 1024 * 1024) / 3) },
    { quota: 8 * 1024 * 1024, expected: Math.min(4 * 1024 * 1024, Math.floor((8 * 1024 * 1024) / 3)) },
    { quota: 0, expected: 4 * 1024 * 1024 },
  ];
  for (const scenario of scenarios) {
    const fake = createFakeChrome();
    stubLists();
    const adblock = await installModule(fake);
    fake.api.storage.local.QUOTA_BYTES = scenario.quota;
    await adblock.initialize();
    await drain(20);
    const diagnostics = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
    const budget = diagnostics.diagnostics.storageBudget;
    assert.equal(budget.cacheBudgetBytes, scenario.expected,
      `cuota ${scenario.quota} -> presupuesto ${scenario.expected}`);
    assert.equal(budget.copiesPerCommit, 3);
    assert.equal(budget.fallbackCacheBytes, 4 * 1024 * 1024);
    if (scenario.quota > 0) {
      assert.equal(budget.quotaBytes, scenario.quota);
      assert.ok(
        budget.cacheBudgetBytes * budget.copiesPerCommit <= budget.quotaBytes,
        `3 x ${budget.cacheBudgetBytes} tiene que entrar en ${budget.quotaBytes}`,
      );
    } else {
      assert.equal(budget.quotaBytes, null, 'sin cuota declarada se usa el fallback y se dice');
    }
    await settle();
  }
  // El manifest tiene que garantizar la cuota moderna de forma explicita, no de rebote.
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(Number(manifest.minimum_chrome_version) >= 114,
    'minimum_chrome_version >= 114, que es donde storage.local pasa a 10 MB');
});

test('main_frame nunca llega a DNR, y una lista de tipos invalida no se amplia', async () => {
  // Bloquear la navegacion (main_frame) deja el sitio inalcanzable, y una cache
  // envenenada es el unico camino que no pasa por el parser. Se fijan las dos guardas.
  // 1. El parser rechaza $document / main_frame.
  assert.equal(
    filters.parseFilterList('||a.example^$document\n', { sourceId: 't' }).networkRules.length,
    0,
    'el parser descarta $document',
  );
  assert.equal(
    filters.parseFilterList('||a.example^$main_frame\n', { sourceId: 't' }).networkRules.length,
    0,
    'y $main_frame',
  );

  // 2. Una cache envenenada con main_frame tampoco pasa, sola ni mezclada.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  await poisonCache(fake, 'easylist', {
    sourceUrl: 'https://easylist.to/easylist/easylist.txt',
    checksum: 'veneno-1',
    networkRules: [
      { urlFilter: '||nav.example^', resourceTypes: ['main_frame'] },
      { urlFilter: '||nav2.example^', resourceTypes: ['main_frame', 'script'] },      // Y una lista de tipos que no soportamos: antes compilaba como regla de 9 tipos,
      // mas amplia de lo que la lista declaraba.
      { urlFilter: '||basura.example^', resourceTypes: ['tipo-inventado'] },
      { urlFilter: '||sana.example^', resourceTypes: ['script', 'image'] },
    ],
  });
  // Ruta explicita: por contrato compila entero. Asi el test mide lo que dice medir (que
  // main_frame no llega a DNR) y no depende de que el debounce reactivo se haya disparado.
  await adblock.handleMessage({ type: 'ADBLOCK_SET_CATEGORY', category: 'privacy', enabled: false });
  await adblock.handleMessage({ type: 'ADBLOCK_SET_CATEGORY', category: 'privacy', enabled: true });
  await settle();

  const rules = await fake.api.declarativeNetRequest.getDynamicRules();
  for (const rule of rules) {
    assert.equal(
      (rule.condition?.resourceTypes || []).includes('main_frame'),
      false,
      `ninguna regla instalada puede bloquear navegacion (${rule.condition?.urlFilter})`,
    );
  }
  assert.equal(
    rules.some((rule) => (rule.condition?.urlFilter || '') === '||nav.example^'),
    false,
    'una regla solo de navegacion no se instala',
  );
  const nav2 = rules.find((rule) => (rule.condition?.urlFilter || '') === '||nav2.example^');
  assert.deepEqual(nav2?.condition?.resourceTypes, ['script'],
    'mezclada con script, se queda solo con lo que se puede cumplir');
  assert.equal(
    rules.some((rule) => (rule.condition?.urlFilter || '') === '||basura.example^'),
    false,
    'y una lista de tipos invalida se descarta en vez de ampliarse a los tipos por defecto',
  );
  const sana = rules.find((rule) => (rule.condition?.urlFilter || '') === '||sana.example^');
  assert.deepEqual(sana?.condition?.resourceTypes, ['script', 'image'],
    'una lista valida se respeta tal cual, en el orden declarado');
  // El veneno tiene el MISMO numero de reglas que el fixture que reemplaza: si la huella
  // no mirara el contenido, nada se recompilaria y estas aserciones pasarian en vacio.
  await settle();
});

test('la primera alarma no duplica la descarga del seed, pero reintenta si fallo', async () => {
  // initialize() ya siembra la descarga al instalar. La primera alarma dispara a los
  // 1-12 min: sin filtro, cada instalacion hacia un request de mas a los pocos minutos
  // aunque el seed hubiera funcionado. Con el, solo descarga si no hay una reciente.
  const fake = createFakeChrome();
  const calls = stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(30);
  assert.ok(calls.length > 0, 'el seed descargo al instalar');

  // Caso 1: la descarga es reciente -> la alarma no vuelve a pedir nada.
  const afterSeed = calls.length;
  for (const listener of fake.listeners.alarm) await listener({ name: ALARM_NAME });
  await drain(20);
  assert.equal(calls.length, afterSeed,
    'con una descarga reciente, la primera alarma no golpea el origen otra vez');

  // Caso 2: el seed fallo (no hay lastUpdate) -> la alarma si reintenta.
  const stale = createFakeChrome();
  const staleCalls = stubLists();
  const retry = await installModule(stale);
  await retry.initialize();
  await drain(20);
  const settings = stale.storage.get(SETTINGS_KEY);
  stale.data.set(SETTINGS_KEY, {
    ...settings,
    autoUpdate: true,
    update: { ...settings.update, lastUpdate: 0, status: 'error' },
  });
  for (const listener of stale.listeners.alarm) await listener({ name: ALARM_NAME });
  await drain(30);
  assert.ok(staleCalls.length > 0, 'si el seed no descargo, la primera alarma reintenta');

  // Caso 3: la cadencia normal de 12 h no se pierde: una descarga vieja dispara la alarma.
  const old = createFakeChrome();
  const oldCalls = stubLists();
  const later = await installModule(old);
  await later.initialize();
  await drain(30);
  const current = old.storage.get(SETTINGS_KEY);
  old.data.set(SETTINGS_KEY, {
    ...current,
    update: { ...current.update, lastUpdate: Date.now() - 13 * 60 * 60 * 1000 },
  });
  const before = oldCalls.length;
  for (const listener of old.listeners.alarm) await listener({ name: ALARM_NAME });
  await drain(30);
  assert.ok(oldCalls.length > before, 'con 13 h de antiguedad, la alarma descarga como siempre');
  await settle();
});

test('invokeChrome normaliza void, promesa, valor sync y API ausente', async () => {
  // La duda de fondo: chrome.alarms.create puede devolver undefined (estilo callback) o
  // una promesa (Chrome 111+), y segun eso la llamada puede quedar colgada. invokeChrome
  // tiene las tres ramas mas un timeout de 20 s. Este test las fija para que nadie la
  // "simplifique" y deje la alarma sin programar en silencio.
  const cases = [
    { name: 'devuelve undefined y no llama callback (void)', api: () => undefined, expect: 'resolve' },
    { name: 'devuelve una promesa', api: () => Promise.resolve('ok'), expect: 'resolve' },
    { name: 'devuelve un valor sincrono', api: () => 'sync', expect: 'resolve' },
    { name: 'devuelve una promesa rechazada', api: () => Promise.reject(new Error('boom')), expect: 'reject' },
    { name: 'lanza de forma sincrona', api: () => { throw new Error('sync-boom'); }, expect: 'reject' },
    { name: 'no existe la API', api: null, expect: 'reject' },
  ];

  for (const scenario of cases) {
    const fake = createFakeChrome();
    const adblock = await installModule(fake);
    fake.api.alarms = scenario.api ? { create: scenario.api, get: async () => undefined } : undefined;

    const started = Date.now();
    const result = await adblock.ensureAlarm().then(() => 'resolve', () => 'reject');
    const elapsed = Date.now() - started;
    assert.equal(result, scenario.expect, `${scenario.name}: resuelve como corresponde`);
    // Lo importante: ninguna rama puede colgarse hasta el timeout de 20 s.
    assert.ok(elapsed < 2_000, `${scenario.name}: no cuelga (${elapsed} ms, timeout es 20.000)`);
  }
  await settle();
});

test('la URL del mensaje no elige el sitio: manda la pestana confirmada', async () => {
  // resolveWebTab ignora message.url por completo y resuelve en este orden: sender.tab
  // (content script), message.tabId VALIDADO con chrome.tabs.get, y por ultimo la
  // pestana activa. Con el permiso activeTab (sin "tabs"), una URL de otra pestana ni
  // siquiera es legible, asi que un mensaje no puede redirigir la pausa.
  const fake = createFakeChrome();
  stubLists();
  // Dos pestanas: la activa es una pagina web, la otra tambien pero NO es la activa.
  fake.api.tabs.query = async (query) => {
    if (query?.active) {
      return [{ id: 1, active: true, url: 'https://activa.example/articulo' }];
    }
    return [{ id: 2, active: false, url: 'https://otra.example/privada' }];
  };
  fake.api.tabs.get = async (id) => (id === 1
    ? { id: 1, active: true, url: 'https://activa.example/articulo' }
    : { id: 2, active: false, url: 'https://otra.example/privada' });
  const adblock = await installModule(fake);
  const listeners = await loadBackground(fake, adblock);

  const call = (message) => new Promise((resolve) => {
    listeners.message[0](message, { id: 'popup' }, resolve);
  });

  // El cuerpo del mensaje trae otra URL: se ignora.
  const state = await call({ type: 'ADBLOCK_GET_STATE', url: 'https://atacante.example/' });
  assert.equal(state.domain, 'activa.example', 'la url del cuerpo no mueve el objetivo');

  // Un tabId de otra pestana: se valida con tabs.get y, sin permiso "tabs", cae a la activa.
  const spoofed = await call({ type: 'ADBLOCK_GET_STATE', tabId: 2 });
  assert.equal(spoofed.domain, 'activa.example', 'un tabId ajeno tampoco redirige la accion');

  // Y la pausa se aplica a la pestana activa, no a la del mensaje.
  await call({ type: 'ADBLOCK_TOGGLE_SITE', url: 'https://atacante.example/' });
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, ['activa.example'],
    'la pausa se aplica al sitio de la pestana confirmada');
  await settle();
});

// Un content script corre dentro de una pagina cuyo contenido controla el sitio. Hoy no
// hay puente entre el mundo de la pagina y el nuestro, asi que el riesgo es teorico; pero
// un content script comprometido (un bug propio, un conflicto con otra extension) no
// deberia poder agregar una fuente, disparar una actualizacion, tocar ajustes ni leer el
// diagnostico. Estos tests fijan esa frontera en las dos direcciones: se rechaza lo
// privilegiado desde un content script, y se sigue aceptando desde las paginas propias.
const CONTENT_SCRIPT_SENDER = {
  id: 'cepruebasid',
  url: 'https://activa.example/articulo',
  tab: { id: 1, active: true, url: 'https://activa.example/articulo' },
};
const EXTENSION_PAGE_SENDER = { id: 'cepruebasid', url: 'chrome-extension://cepruebasid/options.html' };
const PRIVILEGED_ADBLOCK_TYPES = [
  'ADBLOCK_ADD_SOURCE',
  'ADBLOCK_TOGGLE_SOURCE',
  'ADBLOCK_REMOVE_SOURCE',
  'ADBLOCK_UPDATE_FILTERS',
  'ADBLOCK_RESET_FILTERS',
  'ADBLOCK_SET',
  'ADBLOCK_SET_CATEGORY',
  'ADBLOCK_REMOVE_ALLOWLIST',
  'ADBLOCK_GET_DIAGNOSTICS',
];

async function mountMessaging(fake) {
  const adblock = await installModule(fake);
  await adblock.initialize();
  fake.api.tabs.query = async () => [{ id: 1, active: true, url: 'https://activa.example/articulo' }];
  const listeners = await loadBackground(fake, adblock);
  await settle();
  return (message, sender) => new Promise((resolve) => {
    listeners.message[0](message, sender, resolve);
  });
}

test('las mutaciones del bloqueador solo se aceptan desde las paginas de la extension', async () => {
  const fake = createFakeChrome();
  stubLists();
  const call = await mountMessaging(fake);
  const before = JSON.stringify(fake.storage.get(SETTINGS_KEY));
  // El seed ya instalo reglas: lo que importa es que NO se sumen ninguna.
  const rulesBefore = (await fake.api.declarativeNetRequest.getDynamicRules()).length;
  const writesBefore = fake.dnr.updateCalls;

  for (const type of PRIVILEGED_ADBLOCK_TYPES) {
    const response = await call({
      type,
      url: 'https://atacante.example/lista.txt',
      key: 'enabled',
      value: false,
      sourceId: 'ejemplo',
    }, CONTENT_SCRIPT_SENDER);
    assert.equal(response.ok, false, `${type} se rechaza a un content script`);
    assert.match(String(response.error), /solo se acepta desde las p/i,
      `${type}: el error dice quien puede pedirlo`);
  }

  assert.equal(JSON.stringify(fake.storage.get(SETTINGS_KEY)), before,
    'ningun mensaje rechazado toco los ajustes');
  assert.equal((await fake.api.declarativeNetRequest.getDynamicRules()).length, rulesBefore,
    'DNR quedo intacto');
  assert.equal(fake.dnr.updateCalls, writesBefore, 'ni se intento escribir en DNR');
  await settle();
});

test('un remitente sin url o de otra extension no pasa el filtro de origen', async () => {
  const fake = createFakeChrome();
  stubLists();
  const call = await mountMessaging(fake);

  for (const sender of [
    { id: 'cepruebasid' },
    { id: 'cepruebasid', url: '' },
    { id: 'cepruebasid', url: 'chrome-extension://otraextensionid/options.html' },
    { id: 'cepruebasid', url: 'https://cepruebasid.evil.example/options.html' },
    undefined,
  ]) {
    const response = await call({ type: 'ADBLOCK_SET', key: 'enabled', value: false }, sender);
    assert.equal(response.ok, false, `remitente ${JSON.stringify(sender?.url)} rechazado`);
  }
  assert.equal(fake.storage.get(SETTINGS_KEY).enabled, true,
    'el interruptor principal sigue como estaba');
  await settle();
});

test('las paginas de la extension siguen pudiendo mutar (el filtro tiene dientes)', async () => {
  const fake = createFakeChrome();
  stubLists();
  const call = await mountMessaging(fake);
  assert.equal(fake.storage.get(SETTINGS_KEY).enabled, true, 'punto de partida');

  const off = await call({ type: 'ADBLOCK_SET', key: 'enabled', value: false }, EXTENSION_PAGE_SENDER);
  assert.equal(off.ok, true, 'options puede apagar el bloqueador');
  assert.equal(fake.storage.get(SETTINGS_KEY).enabled, false, 'y el cambio se guardo');

  const on = await call({ type: 'ADBLOCK_SET', key: 'enabled', value: true }, EXTENSION_PAGE_SENDER);
  assert.equal(on.ok, true, 'y volverlo a encender');
  assert.equal(fake.storage.get(SETTINGS_KEY).enabled, true, 'con el ajuste persistido');
  await settle();
});

test('los mensajes de solo lectura si se aceptan desde un content script', async () => {
  // Son los unicos dos que una pagina necesita: preguntar el estado del sitio y pausarlo.
  const fake = createFakeChrome();
  stubLists();
  const call = await mountMessaging(fake);

  const state = await call({ type: 'ADBLOCK_GET_STATE' }, CONTENT_SCRIPT_SENDER);
  assert.equal(state.ok, true, 'el estado se puede leer desde la pagina');
  assert.equal(state.domain, 'activa.example', 'y corresponde a la pestana, no al mensaje');

  const paused = await call({ type: 'ADBLOCK_TOGGLE_SITE' }, CONTENT_SCRIPT_SENDER);
  assert.equal(paused.ok, true, 'pausar el sitio se acepta desde la pagina');
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, ['activa.example'],
    'la pausa se aplico al sitio de la pestana');
  await settle();
});

test('un payload de sourceIds enorme se recorta en vez de procesarse entero', async () => {
  // Sin tope, cada id pasa por cleanText (tres regex) antes de que exista una sola fuente
  // que lo justifique: un remitente con un array grande congela el service worker. El
  // recorte no cambia resultados (no hay tantas fuentes) asi que se mide el trabajo: un
  // array con un iterador que cuenta cuantas entradas se leen.
  const fake = createFakeChrome();
  stubLists();
  const call = await mountMessaging(fake);

  let pulled = 0;
  const originalIterator = Array.prototype[Symbol.iterator];
  const sourceIds = Array.from({ length: 1_000_000 }, (unused, index) => `fantasma-${index}`);
  // El iterador delega en el del prototipo: iterar `this` volveria a entrar en este mismo
  // generador (recursion infinita) y el RangeError taparia la asercion.
  sourceIds[Symbol.iterator] = function* counted() {
    for (const value of originalIterator.call(this)) {
      pulled += 1;
      yield value;
    }
  };

  // Desde una pagina de la extension: si viniera de un content script lo pararia antes el
  // filtro de remitente y este test no mediria nada.
  const response = await call({ type: 'ADBLOCK_UPDATE_FILTERS', manual: true, sourceIds }, EXTENSION_PAGE_SENDER);
  assert.ok(pulled > 0, 'el array si se recorre (el recorte no lo ignora en bloque)');
  // 64 ids se guardan y el for..of lee el que dispara el corte: 65. Lo que se fija es que
  // el trabajo es una constante chica, no los 1.000.000 de entradas enviados.
  assert.ok(pulled <= 65, `se leyeron ${pulled} entradas de 1000000: el tope se respeta`);
  assert.equal(response.ok, false, 'y el id fantasma se rechaza como antes');
  assert.match(String(response.error), /no existe/i, 'el error sigue siendo el de fuente inexistente');
  await settle();
});

test('la politica de antiguedad es de 7 dias exactos, con el borde fijado', async () => {
  // El limite esta en `age > STALE_AFTER_MS`. Un dia de mas ya no avergüenza al usuario si
  // la politica es "mas de 7 dias", asi que el borde (7 dias exactos todavia no vence, un
  // milisegundo mas si) queda fijado aqui para que un > por >= no pase inadvertido.
  const fresh = createFakeChrome();
  stubLists();
  const adblock = await installModule(fresh);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true, force: true });

  const idade = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(idade.staleAfterDays, 7, 'la politica son 7 dias');
  assert.equal(idade.staleSources, 0, 'recien descargada no esta vencida');

  // Al pie del limite sigue vigente; un milisegundo mas, vencida. El reloj va CONGELADO:
  // con Date.now() en vivo, los milisegundos entre que el test calcula la edad y que el
  // motor la calcula empujan el caso "exactamente 7 dias" por encima del limite. Asi este
  // test era flaky por construccion (y fallo una vez de cada dos).
  const relojReal = Date.now;
  const congelado = relojReal();
  globalThis.Date.now = () => congelado;
  try {
    for (const caso of [
      { edad: 7 * 86_400_000, vencida: false, nombre: 'exactamente 7 dias' },
      { edad: 7 * 86_400_000 + 1, vencida: true, nombre: '7 dias + 1 ms' },
      { edad: 7 * 86_400_000 - 1, vencida: false, nombre: '7 dias - 1 ms' },
    ]) {
      const fake = createFakeChrome();
      stubLists();
      const mod = await installModule(fake);
      await mod.initialize();
      await mod.updateFilters({ manual: true, force: true });
      const cuando = congelado - caso.edad;
      const settings = fake.storage.get(SETTINGS_KEY);
      const reescrito = JSON.parse(JSON.stringify(settings));
      for (const source of allSourceEntries(reescrito)) {
        source.lastSuccess = cuando;
        source.lastFetched = cuando;
      }
      fake.data.set(SETTINGS_KEY, reescrito);
      const cache = fake.storage.get(CACHE_KEY);
      for (const entry of Object.values(cache.sources)) entry.cachedAt = cuando;
      fake.data.set(CACHE_KEY, cache);

      const state = await mod.handleMessage({ type: 'ADBLOCK_GET_STATE' });
      assert.equal(state.sources.every((source) => source.stale === caso.vencida), true,
        `${caso.nombre}: vencida=${caso.vencida} (stale=${state.sources.map((s) => s.stale).join(',')})`);
      await settle();
    }
  } finally {
    globalThis.Date.now = relojReal;
  }
});

test('la politica de antiguedad es propia: el max-age del proveedor no la extiende', async () => {
  // Un proveedor (o un intermediario) podria mandar `max-age=31536000` para que su lista
  //older jams se declare vencida. Obedecerlo convierte al proveedor en el dueño de la
  // politica de frescura y, si la lista ya venia manipulada, la deja anclada para siempre.
  // Decision: el motor ignora Cache-Control/Expires y manda STALE_AFTER_MS.
  const fake = createFakeChrome();
  const futuro = new Date(Date.now() + 365 * 86_400_000).toUTCString();
  stubLists({
    'easylist.txt': () => {
      const respuesta = listResponse(fixture, { lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT' });
      const headersOriginal = respuesta.headers.get;
      respuesta.headers = {
        get(nombre) {
          const clave = String(nombre).toLowerCase();
          if (clave === 'cache-control') return 'public, max-age=31536000';
          if (clave === 'expires') return futuro;
          return headersOriginal(nombre);
        },
      };
      return respuesta;
    },
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true, force: true });

  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(state.staleAfterDays, 7, 'la politica sigue siendo de 7 dias, no la del proveedor');
  assert.equal(state.sources.every((source) => source.stale === false), true, 'recien descargada: vigente');
  // La edad reportada se mide contra nuestro reloj, no contra el header del proveedor.
  for (const source of state.sources) {
    assert.ok(source.ageMs !== null && source.ageMs < 60_000,
      `${source.id}: la edad reportada sale del reloj propio (ageMs=${source.ageMs}), no del max-age`);
  }

  // Y 8 dias despues esta vencida, aunque el proveedor diga que su lista vive un ano.
  const cuando = Date.now() - 8 * 86_400_000;
  const settings = fake.storage.get(SETTINGS_KEY);
  const reescrito = JSON.parse(JSON.stringify(settings));
  for (const source of allSourceEntries(reescrito)) {
    source.lastSuccess = cuando;
    source.lastFetched = cuando;
  }
  fake.data.set(SETTINGS_KEY, reescrito);
  const cache = fake.storage.get(CACHE_KEY);
  for (const entry of Object.values(cache.sources)) entry.cachedAt = cuando;
  fake.data.set(CACHE_KEY, cache);

  const viejo = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(viejo.staleSources, 3, 'a los 8 dias las tres estan vencidas, pese al max-age del proveedor');
  await settle();
});

test('diagnostics es una ruta aparte, no parte del estado normal', async () => {
  // El contrato: getState NO lleva diagnostics. Meterlo ahi costaria un getDynamicRules
  // async en cada lectura de estado (popup, options, sync reactivo) y meteria detalle
  // interno en el camino caliente. La UI tiene su propio panel y su propio refresh.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal('diagnostics' in state, false,
    'el estado normal no incluye diagnostics: es una lectura caliente');
  assert.equal(state.rulesCount > 0, true, 'pero sí trae lo que la UI necesita');

  const full = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  assert.ok(full.diagnostics, 'la ruta dedicada sí lo trae');
  for (const block of ['storageKeys', 'limits', 'compilation', 'security', 'staleness', 'sources', 'update']) {
    assert.ok(full.diagnostics[block] !== undefined, `diagnostics.${block} presente`);
  }
  // La ruta es un superconjunto del estado normal: por eso el panel puede leer de una.
  // Se comparan los nombres de campo y los valores estables; `ageMs` y `storageBytes` se
  // miden en el instante de cada llamada y vary entre si (1 ms), asi que no se comparan.
  const volatile = new Set(['ageMs', 'storageBytes']);
  // `sources` trae un ageMs por fuente, asi que se compara sin ese campo volatil.
  const stable = (value) => JSON.parse(JSON.stringify(
    Array.isArray(value)
      ? value.map((item) => (isObjectish(item) ? { ...item, ageMs: undefined } : item))
      : value,
  ));
  for (const key of Object.keys(state)) {
    assert.ok(key in full, `el superconjunto incluye ${key}`);
    if (volatile.has(key)) continue;
    assert.deepEqual(stable(full[key]), stable(state[key]), `diagnostics conserva el valor de ${key}`);
  }
  assert.equal(full.diagnostics.limits.maxCustomSources, 8, 'y agrega los topes que no van al estado');

  // Y la UI consume la ruta dedicada con su propio panel y refresh, no state.diagnostics.
  const source = readFileSync(new URL('../options.js', import.meta.url), 'utf8');
  assert.match(source, /type: 'ADBLOCK_GET_DIAGNOSTICS'/, 'options.js pide la ruta dedicada');
  assert.match(source, /refreshDiagnostics/, 'y tiene su propio refresh, aparte del render normal');
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  assert.match(html, /id="diagnostics-detail"/, 'con su propio panel en la pagina');
  await settle();
});

test('un mensaje no puede mover el sitio objetivo: manda el contexto de la pestana', async () => {
  // La superficie que se reviso (message.source / message.domain) es justo la que protege
  // este test. ADBLOCK_TOGGLE_SITE usa el contexto del remitente, NO una URL del cuerpo:
  // un mensaje con url incrustada no puede pausar otro sitio que el que se esta viendo.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  await adblock.handleMessage(
    { type: 'ADBLOCK_TOGGLE_SITE', url: 'https://atacante.example/' },
    { url: 'https://pestana.example/articulo' },
  );
  const allowlist = fake.storage.get(SETTINGS_KEY).allowlist;
  assert.deepEqual(allowlist, ['pestana.example'],
    'la pausa se aplica a la pestana; la url del cuerpo del mensaje se ignora');

  // Y el estado refleja el contexto, no el mensaje.
  const state = await adblock.handleMessage(
    { type: 'ADBLOCK_GET_STATE', url: 'https://atacante.example/' },
    { url: 'https://pestana.example/articulo' },
  );
  assert.equal(state.domain, 'pestana.example');
  assert.equal(state.siteAllowed, true);
  assert.equal(state.sitePausedBy, 'pestana.example');

  // REMOVE_ALLOWLIST si acepta un dominio del mensaje, pero acotado a lo que ya existe.
  await adblock.handleMessage(
    { type: 'ADBLOCK_REMOVE_ALLOWLIST', domain: 'pestana.example' },
    { url: 'https://pestana.example/articulo' },
  );
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, [], 'quita exactamente esa entrada');
  await assert.rejects(
    () => adblock.handleMessage(
      { type: 'ADBLOCK_REMOVE_ALLOWLIST', domain: 'nunca-pausada.example' },
      { url: 'https://pestana.example/' },
    ),
    /no est[aá] en la lista/,
    'y no puede quitar algo que nunca se pausó',
  );
  // Un dominio del mensaje nunca amplia la pausa: solo puede quitar una existente.
  assert.deepEqual(fake.storage.get(SETTINGS_KEY).allowlist, []);

  // El alcance del permiso de messaging: sin externally_connectable, solo los contextos
  // de la extension pueden hablar con el worker. Se verifica que el manifest lo omite.
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.externally_connectable, undefined,
    'sin externally_connectable, una pagina web no puede enviar mensajes al bloqueador');
  await settle();
});

test('SSRF: lo que el validador puede y no puede cerrar, queda fijado', async () => {
  // NO es un test que "cierre" el DNS rebinding: desde una extension no se puede. No hay
  // API para resolver un nombre ni para leer la IP remota de una respuesta. Lo que este
  // test hace es FIJAR el contrato: que un nombre publico se acepte (porque no se puede
  // saber a que IP resuelve) y que todos los controles compensatorios esten de verdad.
  // Si alguno se afloja, el test falla; el riesgo residual queda documentado, no oculto.
  assert.equal(filters.validateSourceUrl('https://attacker.example/lista.txt'), true,
    'un nombre publico se acepta: el validador no puede saber a que IP resuelve');

  // Todo lo que SI se puede cerrar, y es lo que evita el ataque pratico.
  for (const url of [
    'http://attacker.example/lista.txt',            // sin TLS
    'https://attacker.example:8443/lista.txt',      // puerto explicito
    'https://user:pass@attacker.example/lista.txt',  // credenciales en la URL
    'https://169.254.169.254/latest/meta-data/',     // metadata de nube, literal
    'https://127.0.0.1/lista.txt',
    'https://[::1]/lista.txt',
    'https://10.0.0.5/lista.txt',
    'https://192.168.1.1/lista.txt',
    'https://172.16.0.1/lista.txt',
    'https://metadata.google.internal/x',           // metadata por nombre
    'https://box.local/lista.txt',
    'https://servidor.lan/lista.txt',
    'https://nodo.home.arpa/lista.txt',
    'https://localhost/lista.txt',
    'https://sub.localhost/lista.txt',
  ]) {
    assert.equal(filters.validateSourceUrl(url), false, `rechaza ${url}`);
  }

  // Y el camino real de una fuente propia exige permiso explicito de ese origen.
  const fake = createFakeChrome();
  const calls = stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  calls.length = 0;
  await adblock.handleMessage({
    type: 'ADBLOCK_ADD_SOURCE',
    source: { title: 'Rebind', url: 'https://attacker.example/lista.txt', category: 'ads' },
  });
  await drain(20);
  assert.equal(calls.some((url) => url.includes('attacker.example')), false,
    'sin permiso de origen no se descarga, aunque el host sea publico');

  // Con el permiso, la descarga sale con las banderas que anulan credenciales y referer.
  fake.permissions.granted.add('https://attacker.example/*');
  let sentInit = null;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('attacker.example')) {
      sentInit = init;
      return listResponse(fixture, { lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT' });
    }
    return listResponse(fixture, { lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT' });
  };
  await adblock.updateFilters({ manual: true, force: true });
  assert.ok(sentInit, 'la fuente propia se descarga con el permiso otorgado');
  assert.equal(sentInit.credentials, 'omit', 'sin credenciales: no reenvia cookies ni auth');
  assert.equal(sentInit.referrerPolicy, 'no-referrer');
  assert.equal(sentInit.redirect, 'error', 'sin seguir redirecciones');
  await settle();
});

test('el presupuesto total de la pasada acota el peor caso con muchas fuentes lentas', async () => {
  // Escenario de aceptacion: el tope de fuentes propias (8) + las 3 integradas = 11
  // candidatos, con 5 que nunca responden. El peor caso emergente seria
  // ceil(11/3) x 30 s = 120 s; con el deadline total la pasada no puede pasarse del
  // presupuesto, y ademas las rapidas se cachean igual.
  const fake = createFakeChrome();
  // Las fuentes que quedan colgadas se activan DESPUES de registrar todas: addSource
  // dispara su propia actualizacion, y con el budget por defecto (90 s) el registro
  // entero se hangueaba.
  const hanging = new Set();
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    for (const name of hanging) {
      if (!href.includes(name)) continue;
      // Colgada de verdad, pero el fetch real rechaza al abortar: el stub tiene que
      // respetar la senal o el deadline no puede cortar nada.
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return listResponse(fixture, { lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT' });
  };
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);

  // Se llenan las 8 fuentes propias (el maximo) y 5 quedan colgadas.
  for (let index = 0; index < 8; index += 1) {
    fake.permissions.granted.add(`https://lista${index}.example/*`);
    await adblock.handleMessage({
      type: 'ADBLOCK_ADD_SOURCE',
      source: { title: `Lista ${index}`, url: `https://lista${index}.example/l.txt`, category: 'ads' },
    });
  }
  await drain(20);
  const diagnostics = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  assert.equal(diagnostics.diagnostics.limits.maxCustomSources, 8, 'el tope de fuentes propias es 8');
  assert.equal(diagnostics.diagnostics.limits.updateBudgetMs, 90_000, 'y el presupuesto total esta declarado');

  // Ahora si: 5 de las 8 quedan colgadas y el presupuesto baja al minimo admitido (5 s,
  // el clamp de firstLimit) para que el test no tarde 90 s.
  for (const index of [0, 1, 2, 3, 4]) hanging.add(`lista${index}.example`);
  globalThis.AdblockExtractFilters = { ...filters, LIMITS: { ...filters.LIMITS, UPDATE_BUDGET_MS: 5_000 } };
  const started = Date.now();
  await adblock.updateFilters({ manual: true, force: true });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 20_000, `la pasada respeta el presupuesto (${elapsed} ms, no 5 x 30 s)`);

  const settings = fake.storage.get(SETTINGS_KEY);
  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(state.ok, true, 'la pasada termina con un estado coherente');
  // Las 3 integradas responden: la concurrencia y el deadline no matan la pasada entera.
  assert.equal(state.sources.filter((source) => source.id.startsWith('easy') || source.id === 'fanboy-annoyance')
    .every((source) => source.hasCache), true, 'las listas integradas se cachearon');
  // Y las colgadas quedan declaradas, no en silencio.
  const failed = state.sources.filter((source) => source.lastError);
  assert.ok(failed.length > 0, 'las fuentes que no respondieron quedan con error visible');
  assert.ok(
    failed.some((source) => /tiempo de la actualizaci[oó]n/.test(String(source.lastError))),
    'con el motivo del deadline, no un error generico',
  );
  assert.notEqual(settings.update.status, 'updating', 'el estado no queda colgado en updating');
  assert.equal(fake.storage.has(JOURNAL_KEY), false, 'y no queda journal pendiente');
  await settle();
});

test('si el motor no carga, el worker sigue vivo y responde con un error legible', async () => {
  // importScripts puede fallar (archivo ausente o corrupto tras una actualizacion). Sin
  // guarda, el throw mataba el worker en la linea 1: sin onMessage, sin onStartup, y el
  // popup se quedaba sin respuesta sin decir por que.
  const fake = createFakeChrome();
  stubLists();
  const listeners = await loadBackground(fake, undefined, {
    importScripts: () => {
      throw new Error('No se pudo cargar adblock.js');
    },
  });

  // El worker registro sus listeners pese al fallo de carga.
  assert.equal(listeners.message.length, 1, 'onMessage sigue registrado');
  assert.equal(listeners.startup.length, 1, 'onStartup tambien');
  assert.equal(listeners.installed.length, 1, 'y onInstalled');

  // Un mensaje del bloqueador responde con un error accionable, no con un TypeError.
  const response = await new Promise((resolve) => {
    const returned = listeners.message[0](
      { type: 'ADBLOCK_GET_STATE' },
      { id: 1 },
      resolve,
    );
    assert.equal(returned, true, 'el listener declara respuesta asíncrona');
  });
  assert.equal(response.ok, false);
  assert.match(
    String(response.error || ''),
    /motor de bloqueo no est[aá] disponible/i,
    'el mensaje dice que el motor no esta, en vez de un TypeError interno',
  );
  assert.match(String(response.error || ''), /No se pudo cargar adblock\.js/,
    'e incluye la causa real del fallo de carga');

  // Y los despertares de ciclo de vida no rompen con el motor ausente.
  for (const listener of listeners.startup) await listener();
  for (const listener of listeners.installed) await listener({ reason: 'update' });
  await drain(20);
  assert.equal(fake.storage.has(SETTINGS_KEY), false, 'sin motor no hay settings que escribir');
  await settle();
});

test('el recorte de cobertura sobrevive aunque la actualizacion tambien falle', async () => {
  // Dos hechos distintos al mismo tiempo: una lista quedo recortada por cuota y otra no
  // se pudo descargar. El recorte tiene que seguir visible: si el aviso solo viviera en la
  // rama "todo fue bien", desapareceria justo cuando hay otro problema.
  const fake = createFakeChrome();
  let failing = false;
  stubLists({
    'easyprivacy.txt': () => {
      if (failing) throw new Error('sin red');
      return listResponse(fixture, { lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT' });
    },
  });
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);

  globalThis.AdblockExtractFilters = { ...filters, LIMITS: { ...filters.LIMITS, MAX_NETWORK_RULES: 1 } };
  await adblock.updateFilters({ manual: true, force: true });
  failing = true;
  await adblock.updateFilters({ manual: true, force: true });

  const state = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(state.updateStatus, 'partial', 'la descarga fallida se reporta como tal');
  assert.ok(state.trimmedSources > 0, 'y el recorte sigue contabilizado');
  assert.equal(state.coverageStatus, 'trimmed', 'con un eje propio, legible por maquina');

  const diagnostics = await adblock.handleMessage({ type: 'ADBLOCK_GET_DIAGNOSTICS' });
  assert.equal(diagnostics.coverageStatus, 'trimmed', 'el diagnostico tambien lo expone');
  const failingSource = diagnostics.diagnostics.sources.find((source) => source.lastError);
  assert.ok(failingSource, 'la fuente que fallo se distingue de la que quedo recortada');
  await settle();
});

test('coverageStatus distingue recorte de cobertura completa', async () => {
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await drain(20);
  await adblock.updateFilters({ manual: true, force: true });

  const complete = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(complete.coverageStatus, 'complete', 'una lista chica instala completa');
  assert.equal(complete.trimmedSources, 0);

  globalThis.AdblockExtractFilters = { ...filters, LIMITS: { ...filters.LIMITS, MAX_NETWORK_RULES: 1 } };
  await adblock.updateFilters({ manual: true, force: true, forceFresh: true });
  stubLists({
    'easylist.to': () => listResponse(`${fixture}||nuevo.example^\n`, {
      lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT',
    }),
  });
  await adblock.updateFilters({ manual: true, force: true });
  const trimmed = await adblock.handleMessage({ type: 'ADBLOCK_GET_STATE' });
  assert.equal(trimmed.coverageStatus, 'trimmed', 'con tope de reglas, la cobertura se marca');
  assert.ok(trimmed.trimmedSources > 0);
  assert.equal(
    trimmed.updateStatus,
    'success',
    'pero el estado de la actualizacion no se degrada por capacidad',
  );
  await settle();
});

test('una cache con nombres de clave viejos se migra al esquema actual sin perder reglas', async () => {
  // Migracion real: no hay un schemaVersion anterior, pero si hay nombres de clave legacy
  // (blockRules/networks/cosmetic) que enforceCachePolicy debe normalizar en el arranque,
  // sin tirar la cobertura ya descargada.
  const fake = createFakeChrome();
  stubLists();
  fake.data.set(CACHE_KEY, {
    schemaVersion: 0,
    sources: {
      easylist: {
        sourceUrl: 'https://easylist.to/easylist/easylist.txt',
        category: 'ads',
        blockRules: [{ urlFilter: '||legacy-uno.example^' }, { urlFilter: '||legacy-dos.example^' }],
        cosmetic: [{ selector: '.legacy-ad' }],
      },
    },
  });

  const adblock = await installModule(fake);
  const state = await adblock.initialize();
  assert.equal(state.ok, true, 'el arranque migra en vez de fallar');

  const cache = fake.storage.get(CACHE_KEY);
  assert.equal(cache.schemaVersion, 1, 'la cache queda en el schema actual');
  const entry = cache.sources.easylist;
  assert.equal(entry.networkRules.length, 2, 'los nombres legacy de red pasan a networkRules');
  assert.equal(entry.networkRules[0].urlFilter, '||legacy-uno.example^', 'sin perder reglas');
  assert.equal(entry.cosmeticRules.length, 1, 'y los cosmeticos tambien');
  assert.equal(entry.allowRules.length, 0, 'las allow rules siguen prohibidas tras migrar');

  // La migracion no es solo de storage: la cobertura llega a DNR.
  const rules = await fake.api.declarativeNetRequest.getDynamicRules();
  const filters = rules.map((rule) => rule.condition?.urlFilter).filter(Boolean);
  assert.ok(filters.includes('||legacy-uno.example^'), 'la regla migrada queda instalada');
  assert.equal(rules.every((rule) => rule.action.type === 'block'), true);
  await settle();
});

test('una cache corrupta no rompe el arranque: se descarta y el bloqueo sigue con las base', async () => {
  // Formas de corrupcion que un storage viejo puede dejar: no-objeto, array, sources
  // invalido y entradas con tipos imposibles. Ninguna puede romper initialize.
  const shapes = [
    'no soy un objeto',
    ['array', 'corrupto'],
    { sources: 'tampoco soy un objeto' },
    { sources: { easylist: 'soy un string' } },
    { sources: { easylist: { networkRules: 'no soy un array', cosmeticRules: 42 } } },
    { schemaVersion: 1, sources: { fanboy: { networkRules: [{ urlFilter: null }, 7, null] } } },
  ];

  for (const shape of shapes) {
    const fake = createFakeChrome();
    stubLists();
    fake.data.set(CACHE_KEY, JSON.parse(JSON.stringify(shape, (key, value) => value)));
    const adblock = await installModule(fake);
    const state = await adblock.initialize();
    assert.equal(state.ok, true, `initialize sobrevive a ${JSON.stringify(shape).slice(0, 60)}`);

    // Aunque la cache sea basura, las reglas base propias deben quedar instaladas: el
    // usuario no se queda sin bloqueo por un storage danado.
    const rules = await fake.api.declarativeNetRequest.getDynamicRules();
    assert.ok(rules.length > 0, 'hay reglas base instaladas');
    assert.ok(
      rules.every((rule) => typeof rule.id === 'number' && rule.action?.type === 'block'
        && typeof rule.condition?.urlFilter === 'string' && rule.condition.urlFilter.length > 0),
      'y ninguna regla sale corrupta hacia DNR',
    );

    // Y una actualizacion posterior debe poder reparar la cache desde cero.
    await adblock.updateFilters({ manual: true, force: true });
    const repaired = fake.storage.get(CACHE_KEY);
    assert.equal(repaired.schemaVersion, 1, 'la cache se reconstruye con schema valido');
    assert.ok(repaired.sources.easylist, 'con las fuentes integradas bajadas de nuevo');
    await settle();
  }
});

test('una rafaga de escrituras propias no recompila DNR en loop', async () => {
  // El riesgo real del sync reactivo: escribir settings/cache dispara onChanged, que
  // vuelve a sincronizar, que escribe otra vez. Con huella + debounce tiene que quedar en
  // un numero acotado de compilaciones y asentar.
  const fake = createFakeChrome();
  stubLists();
  const adblock = await installModule(fake);
  await adblock.initialize();
  await adblock.updateFilters({ manual: true, force: true });
  await settle();

  const baseline = fake.dnr.updateCalls;
  for (let index = 0; index < 5; index += 1) {
    await adblock.handleMessage({ type: 'ADBLOCK_SET', key: 'cosmetic', value: index % 2 === 0 });
  }
  await settle();
  const afterBurst = fake.dnr.updateCalls;
  assert.ok(
    afterBurst - baseline <= 2,
    `cinco escrituras no disparan cinco compilaciones (${afterBurst - baseline})`,
  );

  // Y no queda un bucle vivo: despues de asentar, el conteo se congela.
  await sleep(600);
  await drain(20);
  assert.equal(
    fake.dnr.updateCalls,
    afterBurst,
    'y ningun bucle sigue compilando despues de asentar',
  );
  assert.equal(fake.storage.has(JOURNAL_KEY), false, 'sin transacciones colgadas');
  await settle();
});
