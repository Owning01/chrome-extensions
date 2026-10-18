import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// El test esta en adblock/test/ y el parser en adblock/filters.js: '..' desde este archivo
// es la carpeta de la extension. Se comprueba en vez de asumirlo, para que un test vuelto a
// test/ falle diciendo cual es la ruta correcta y no con un ENOENT sin contexto.
const EXTENSION_DIR = fileURLToPath(new URL('..', import.meta.url));
assert.equal(basename(EXTENSION_DIR), 'adblock',
  `la extension se resuelve en adblock/ y no en ${EXTENSION_DIR}`);
const PARSER = join(EXTENSION_DIR, 'filters.js');
assert.equal(existsSync(PARSER), true, `el parser no esta en ${PARSER}`);

const require = createRequire(import.meta.url);
const filters = require('../filters.js');
const source = await readFile(new URL('../filters.js', import.meta.url), 'utf8');

test('UMD exposes the same frozen API to CommonJS and worker globals', () => {
  assert.equal(typeof globalThis.AdblockExtractFilters, 'object');
  assert.equal(globalThis.AdblockExtractFilters, filters);

  const scriptContext = vm.createContext({});
  vm.runInContext(source, scriptContext, { filename: 'filters.js' });
  assert.equal(typeof scriptContext.AdblockExtractFilters.parseFilterList, 'function');

  const workerContext = vm.createContext({});
  workerContext.importScripts = () => vm.runInContext(source, workerContext, { filename: 'filters.js' });
  vm.runInContext('importScripts("filters.js")', workerContext);
  assert.equal(typeof workerContext.AdblockExtractFilters.buildCosmeticCss, 'function');
  assert.equal(Object.isFrozen(scriptContext.AdblockExtractFilters), true);
});

test('publishes hard limits and a stable 32-bit FNV-1a checksum', () => {
  assert.equal(filters.LIMITS.MAX_NETWORK_RULES, 30000);
  assert.equal(filters.LIMITS.MAX_NETWORK_RULES_PER_SOURCE, 15000);
  assert.equal(filters.LIMITS.MAX_COSMETIC_RULES_PER_SOURCE, 8000);
  assert.equal(filters.LIMITS.MAX_ALLOW_RULES_PER_SOURCE, 2000);
  assert.equal(filters.checksum(''), '811c9dc5');
  assert.equal(filters.checksum('hello'), '4f9f2cab');
  assert.equal(filters.checksum('hello'), filters.checksum('hello'));
  assert.throws(() => filters.checksum(null), TypeError);
});

test('parses real network, exception, metadata, option, and cosmetic lines', () => {
  const text = [
    '[Adblock Plus 2.0]',
    '! Title: Tiny Safe List',
    '! Version: 20260924.1',
    '! Last modified: 2026-09-24 12:00 UTC',
    '! ordinary comment',
    '||ads.example^$script,image,third-party,domain=tracker.example|~skip.example,important',
    '||ads.example^$image,script,third-party,domain=tracker.example|~skip.example,important',
    '||plain.example^',
    '||frame.example^$subdocument',
    '@@||safe.example^$~image,first-party,match-case',
    '||main.example^$document',
    '||popup.example^$popup',
    '||bad.example^$badfilter',
    '||params.example^$removeparam=p',
    '||redirect.example^$redirect=noopjs',
    '||csp.example^$csp=default-src none',
    '||both.example^$third-party,first-party',
    '||unknown.example^$denyallow=tracker.example',
    '!#if adguard',
    '||conditional.example^$script',
    '!#endif',
    'example.com##.ad',
    'example.com##.ad',
    'example.com,sub.example.com##.banner',
    '~skip.example.com##.excluded',
    '##.global',
    'example.com#$#.slot',
    'example.com#?#.advanced',
    '##html',
    '##body .ad',
    '##:root',
    '##*',
    '##.x:has(.y)',
    '##[data-style="url(javascript:alert(1))"]',
    '##.brace{color:red}',
    'example.com##@import "outside.css"',
    'example.com#@#.unsupported',
    'example.com##+js(ads.js)',
  ].join('\n');

  const parsed = filters.parseFilterList(text, { sourceId: 'tiny-list' });
  assert.equal(parsed.sourceId, 'tiny-list');
  assert.equal(parsed.checksum, filters.checksum(text));
  assert.deepEqual(parsed.metadata, {
    version: '20260924.1',
    title: 'Tiny Safe List',
    lastModified: '2026-09-24 12:00 UTC',
  });
  assert.equal(parsed.networkRules.length, 3);
  assert.equal(parsed.allowRules.length, 0);
  assert.equal(parsed.rejectedActions.allow, 1);
  assert.equal(parsed.cosmeticRules.length, 6);

  assert.deepEqual(parsed.networkRules[0], {
    action: { type: 'block' },
    priority: 2,
    condition: {
      urlFilter: '||ads.example^',
      resourceTypes: ['script', 'image'],
      domainType: 'thirdParty',
      initiatorDomains: ['tracker.example'],
      excludedInitiatorDomains: ['skip.example'],
    },
  });
  assert.deepEqual(parsed.networkRules[1], {
    action: { type: 'block' },
    priority: 1,
    condition: { urlFilter: '||plain.example^' },
  });
  assert.deepEqual(parsed.networkRules[2].condition.resourceTypes, ['sub_frame']);
  assert.deepEqual(parsed.cosmeticRules[0], {
    selector: '.ad',
    css: 'display:none!important;',
    domains: ['example.com'],
    excludedDomains: [],
    sourceId: 'tiny-list',
  });
  assert.deepEqual(parsed.cosmeticRules[1].domains, ['example.com', 'sub.example.com']);
  assert.deepEqual(parsed.cosmeticRules[2].excludedDomains, ['skip.example.com']);
  assert.deepEqual(parsed.cosmeticRules.map((rule) => rule.selector), [
    '.ad',
    '.banner',
    '.excluded',
    '.global',
    '.slot',
    '.advanced',
  ]);

  const css = filters.buildCosmeticCss(parsed.cosmeticRules, { domain: 'www.example.com' });
  assert.equal(css, '.ad{display:none!important;}.banner{display:none!important;}.excluded{display:none!important;}.global{display:none!important;}.slot{display:none!important;}.advanced{display:none!important;}');
  assert.doesNotMatch(css, /html|body|:root|has\(|javascript|url\(/i);
});

test('maps supported DNR options and rejects unsupported or contradictory ones', () => {
  const text = [
    '||mixed.example^$resourceTypes=script|~image,~resourceTypes=font,match-case',
    '||types.example^$resourceTypes=script,image',
    '||excluded-types.example^$~resourceTypes=image,font',
    '||short.example^$script,~image,important',
    '||init.example^$domain=one.example|two.example|~skip.example,first-party,important',
    '@@||allow.example^$domain=~skip.example,important',
    '||conflict.example^$third-party,first-party',
    '||bad-domain.example^$domain=one.example|~skip.example,unknown-option',
    '||empty-domain.example^$domain=',
    '||all-omitted.example^$resourceTypes=document,popup',
    '/ads\\d+/$script',
    '||middle|anchor.example^',
    '||*',
    '||**',
    '**',
    '*',
    '||', 
  ].join('\n');
  const parsed = filters.parseFilterList(text, { sourceId: 'options' });
  assert.equal(parsed.networkRules.length, 5);
  assert.equal(parsed.allowRules.length, 0);
  assert.equal(parsed.rejectedActions.allow, 1);

  assert.deepEqual(parsed.networkRules[0].condition, {
    urlFilter: '||mixed.example^',
    resourceTypes: ['script'],
    isUrlFilterCaseSensitive: true,
  });
  assert.deepEqual(parsed.networkRules[1].condition.resourceTypes, ['script', 'image']);
  assert.deepEqual(parsed.networkRules[2].condition.excludedResourceTypes, ['image', 'font']);
  assert.deepEqual(parsed.networkRules[3].condition, {
    urlFilter: '||short.example^',
    resourceTypes: ['script'],
  });
  assert.equal(parsed.networkRules[3].priority, 2);
  assert.deepEqual(parsed.networkRules[4], {
    action: { type: 'block' },
    priority: 2,
    condition: {
      urlFilter: '||init.example^',
      domainType: 'firstParty',
      initiatorDomains: ['one.example', 'two.example'],
      excludedInitiatorDomains: ['skip.example'],
    },
  });
});

test('enforces per-source limits after semantic deduplication', () => {
  const allowText = Array.from(
    { length: filters.LIMITS.MAX_ALLOW_RULES_PER_SOURCE + 5 },
    (_, index) => `@@||safe-${index}.example^`,
  ).join('\n');
  const text = [
    allowText,
    '||one.example^$script,image',
    '||one.example^$image,script',
    '||two.example^',
    '||three.example^',
    'example.com##.ad',
    'example.com##.ad',
    'other.example##.other',
  ].join('\n');
  const parsed = filters.parseFilterList(text, {
    sourceId: 'limited',
    maxNetworkRules: 2,
    maxCosmeticRules: 1,
  });
  assert.deepEqual(parsed.networkRules.map((rule) => rule.condition.urlFilter), [
    '||one.example^',
    '||two.example^',
  ]);
  assert.equal(parsed.allowRules.length, 0);
  assert.equal(parsed.rejectedActions.allow, filters.LIMITS.MAX_ALLOW_RULES_PER_SOURCE + 5);
  assert.deepEqual(parsed.cosmeticRules.map((rule) => rule.selector), ['.ad']);
  assert.equal(parsed.truncated, true);
});

test('revalidates cosmetic selectors and declarations at CSS build time', () => {
  const rules = [
    { selector: '.safe', css: 'height: 0 !important; opacity: 0', domains: [] },
    { selector: '.default' },
    { selector: '.also-safe', css: 'display:none!important;max-height:0!important' },
    { selector: '.unsafe-property', css: 'background:url(https://tracker.invalid/x)' },
    { selector: '.unsafe-function', css: 'width:calc(100%)' },
    { selector: '.comment', css: 'display:none!important;/*x*/' },
    { selector: 'body' },
    { selector: 'HTML.dark' },
    { selector: ':root' },
    { selector: '*' },
    { selector: '.parent:has(.child)' },
    { selector: '[data-style="url(javascript:alert(1))"]' },
    { selector: '.brace', css: 'display:none!important;}' },
    { selector: '@import "outside.css"' },
  ];
  const css = filters.buildCosmeticCss(rules, { domain: 'example.com' });
  assert.equal(
    css,
    '.safe{height:0!important;opacity:0!important;}.default{display:none!important;}.also-safe{display:none!important;max-height:0!important;}',
  );
});

test('builds domain-aware cosmetic CSS with rule, byte, and duplicate limits', () => {
  const rules = [
    { selector: '.global', css: 'display:none!important;' },
    { selector: '.ad', css: 'display:none!important;', domains: ['example.com'] },
    { selector: '.ad', css: 'display:none!important;', domains: ['EXAMPLE.COM'] },
    { selector: '.other', css: 'display:none!important;', domains: ['other.example'] },
    { selector: '.excluded', css: 'display:none!important;', domains: ['example.com'], excludedDomains: ['skip.example.com'] },
    { selector: '.later', css: 'display:none!important;', domains: ['example.com'] },
  ];
  assert.equal(
    filters.buildCosmeticCss(rules, { domain: 'sub.example.com', maxRules: 2 }),
    '.global{display:none!important;}.ad{display:none!important;}',
  );
  const adRuleBytes = new TextEncoder().encode('.ad{display:none!important;}').length;
  assert.equal(
    filters.buildCosmeticCss(rules, { domain: 'sub.example.com', maxBytes: adRuleBytes }),
    '.ad{display:none!important;}',
  );
  assert.equal(
    filters.buildCosmeticCss(rules, { domain: 'example.com' }),
    '.global{display:none!important;}.ad{display:none!important;}.excluded{display:none!important;}.later{display:none!important;}',
  );
  assert.equal(
    filters.buildCosmeticCss(rules, { domain: 'skip.example.com' }),
    '.global{display:none!important;}.ad{display:none!important;}.later{display:none!important;}',
  );
  assert.equal(filters.buildCosmeticCss(rules, { domain: 'example.com', maxRules: 0 }), '');
  assert.equal(filters.buildCosmeticCss(rules, { domain: '' }), '');
});

test('normalizes domains and rejects invalid host syntax', () => {
  assert.equal(filters.normalizeDomain('HTTPS://WWW.Example.COM:8443/path?q=1'), 'example.com');
  assert.equal(filters.normalizeDomain('.example.com.'), 'example.com');
  assert.equal(filters.normalizeDomain('localhost:3000/path'), 'localhost');
  assert.equal(filters.normalizeDomain('http://127.0.0.1:8080/x'), '127.0.0.1');
  assert.equal(filters.normalizeDomain('https://[2001:db8::1]'), '2001:db8::1');
  assert.equal(filters.normalizeDomain('bad_host.example'), '');
  assert.equal(filters.normalizeDomain(''), '');
  assert.equal(filters.normalizeDomain({}), '');
});

test('validates HTTPS source URLs and blocks local, private, and credentialed targets', () => {
  for (const url of [
    'https://example.com/path?q=1',
    'https://sub.example.com/',
    'https://example.com:443/list.txt',
    'https://8.8.8.8/',
    'https://[2606:4700:4700::1111]/',
    'https://[::ffff:8.8.8.8]/',
  ]) {
    assert.equal(filters.validateSourceUrl(url), true, url);
  }

  for (const url of [
    'http://example.com/',
    'ftp://example.com/',
    '/relative/list.txt',
    'https://user:secret@example.com/list.txt',
    'https://localhost/list.txt',
    'https://sub.localhost/list.txt',
    'https://intranet/list.txt',
    'https://0.0.0.0/',
    'https://10.0.0.1/',
    'https://100.64.0.1/',
    'https://127.0.0.1/',
    'https://127.1/',
    'https://2130706433/',
    'https://169.254.169.254/latest/meta-data',
    'https://172.16.0.1/',
    'https://192.168.1.1/',
    'https://192.0.2.1/',
    'https://198.18.0.1/',
    'https://224.0.0.1/',
    'https://[::1]/',
    'https://[::]/',
    'https://[fd00::1]/',
    'https://[fe80::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[2001:db8::1]/',
    'https://service.internal/list.txt',
    'https://router.lan/list.txt',
    'https://thing.home.arpa/list.txt',
    'https://printer.local/list.txt',
    'https://bad_host.example/list.txt',
    // Política de puertos: solo el HTTPS estándar (el 443 explícito se normaliza).
    'https://example.com:8443/list.txt',
    'https://sub.example.com:9443/',
    'https://8.8.8.8:8443/',
    '',
    null,
  ]) {
    assert.equal(filters.validateSourceUrl(url), false, String(url));
  }
});

test('rechaza patrones que Chrome rechaza por esquema (||*) y filtros globales', () => {
  const options = { sourceId: 'x', sourceUrl: 'https://easylist.to/easylist/easylist.txt', category: 'ads' };
  for (const line of ['||*=x', '||*', '||**', '||*ads', '*', '**', '***', '|*/', '|*|*', '|*|',
    '||^', '^|', '||', '|', '^', '||*$script', '*$script', '|*', '^*', '||*||*', '/*', '/',
    '||*ads.example^', '||*evil.example^']) {
    const parsed = filters.parseFilterList(`${line}\n`, options);
    assert.equal(parsed.networkRules.length, 0, `debe rechazar ${JSON.stringify(line)}`);
  }

  // Los filtros válidos que comparten forma siguen compilando (anclas inicio/fin, comodines).
  for (const line of ['||ads.example^', '*ads=', '||a*', '|banner|', '||ads.example^$script']) {
    const parsed = filters.parseFilterList(`${line}\n`, options);
    assert.equal(parsed.networkRules.length, 1, `debe aceptar ${JSON.stringify(line)}`);
  }
});

test('throws only for programmer contract violations', () => {
  assert.throws(() => filters.parseFilterList(null, { sourceId: 'x' }), TypeError);
  assert.throws(() => filters.parseFilterList('||ads^', {}), TypeError);
  assert.throws(() => filters.parseFilterList('||ads^', { sourceId: '' }), RangeError);
  assert.throws(() => filters.parseFilterList('||ads^', { sourceId: 'x', maxNetworkRules: -1 }), RangeError);
  assert.throws(() => filters.parseFilterList('||ads^', { sourceId: 'x', maxCosmeticRules: 1.5 }), TypeError);
  assert.throws(() => filters.buildCosmeticCss(null, { domain: 'example.com' }), TypeError);
  assert.throws(() => filters.buildCosmeticCss([], null), TypeError);
  assert.throws(
    () => filters.buildCosmeticCss([], { domain: 'example.com', maxBytes: -1 }),
    RangeError,
  );
});
