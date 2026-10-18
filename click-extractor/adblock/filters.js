(function installAdblockExtractFilters(root, factory) {
  'use strict';

  const api = factory();
  if (typeof module === 'object' && module && typeof module.exports === 'object') {
    module.exports = api;
  }
  if (root) root.AdblockExtractFilters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAdblockExtractFilters() {
  'use strict';

  const LIMITS = Object.freeze({
    MAX_NETWORK_RULES: 30000,
    MAX_NETWORK_RULES_PER_SOURCE: 15000,
    MAX_UNSAFE_RULES: 5000,
    MAX_REGEX_RULES: 1000,
    MAX_GENERATION_RULES: 14500,
    RESERVED_RULE_HEADROOM: 1000,
    MAX_COSMETIC_RULES: 8000,
    MAX_COSMETIC_RULES_PER_SOURCE: 8000,
    MAX_ALLOW_RULES: 2000,
    MAX_ALLOW_RULES_PER_SOURCE: 2000,
    MAX_COSMETIC_CSS_RULES: 8000,
    MAX_COSMETIC_CSS_BYTES: 1048576,
    MAX_FILTER_LINE_LENGTH: 8192,
    MAX_URL_FILTER_LENGTH: 2048,
    MAX_SELECTOR_LENGTH: 2048,
    MAX_CSS_LENGTH: 1024,
    MAX_DOMAINS_PER_RULE: 100,
  });

  const DEFAULT_COSMETIC_CSS = 'display:none!important;';
  const SAFE_CSS_PROPERTIES = new Set([
    'clear',
    'display',
    'float',
    'height',
    'left',
    'margin',
    'margin-bottom',
    'margin-left',
    'margin-right',
    'margin-top',
    'max-height',
    'max-width',
    'min-height',
    'min-width',
    'opacity',
    'overflow',
    'overflow-x',
    'overflow-y',
    'padding',
    'padding-bottom',
    'padding-left',
    'padding-right',
    'padding-top',
    'position',
    'right',
    'top',
    'visibility',
    'width',
  ]);
  const RESOURCE_TYPE_BY_FILTER = Object.freeze({
    beacon: 'ping',
    font: 'font',
    image: 'image',
    media: 'media',
    object: 'object',
    'object-subrequest': 'object',
    object_subrequest: 'object',
    other: 'other',
    ping: 'ping',
    script: 'script',
    stylesheet: 'stylesheet',
    sub_frame: 'sub_frame',
    subdocument: 'sub_frame',
    webbundle: 'webbundle',
    websocket: 'websocket',
    webtransport: 'webtransport',
    xhr: 'xmlhttprequest',
    xmlhttprequest: 'xmlhttprequest',
  });
  const UNSUPPORTED_ACTIONS = new Set([
    'badfilter',
    'csp',
    'document',
    'elemhide',
    'extension',
    'genericblock',
    'generichide',
    'popup',
    'redirect',
    'removeparam',
  ]);
  const BOOLEAN_OPTIONS = new Set([
    'first-party',
    'important',
    'match-case',
    'third-party',
  ]);
  const LOCAL_SUFFIXES = ['local', 'internal', 'lan', 'home.arpa'];
  const textEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

  function forEachUtf8Byte(value, visit) {
    for (let index = 0; index < value.length; index += 1) {
      let codePoint = value.charCodeAt(index);
      if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00);
          index += 1;
        } else {
          codePoint = 0xfffd;
        }
      } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
        codePoint = 0xfffd;
      }

      if (codePoint <= 0x7f) {
        visit(codePoint);
      } else if (codePoint <= 0x7ff) {
        visit(0xc0 | (codePoint >> 6));
        visit(0x80 | (codePoint & 0x3f));
      } else if (codePoint <= 0xffff) {
        visit(0xe0 | (codePoint >> 12));
        visit(0x80 | ((codePoint >> 6) & 0x3f));
        visit(0x80 | (codePoint & 0x3f));
      } else {
        visit(0xf0 | (codePoint >> 18));
        visit(0x80 | ((codePoint >> 12) & 0x3f));
        visit(0x80 | ((codePoint >> 6) & 0x3f));
        visit(0x80 | (codePoint & 0x3f));
      }
    }
  }

  function checksum(value) {
    if (typeof value !== 'string') throw new TypeError('checksum expects a string');
    let hash = 0x811c9dc5;
    if (textEncoder) {
      const bytes = textEncoder.encode(value);
      for (let index = 0; index < bytes.length; index += 1) {
        hash ^= bytes[index];
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
    } else {
      forEachUtf8Byte(value, (byte) => {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
      });
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function utf8ByteLength(value) {
    if (textEncoder) return textEncoder.encode(value).length;
    let length = 0;
    forEachUtf8Byte(value, () => { length += 1; });
    return length;
  }

  function boundOption(value, fallback, hardMaximum, name) {
    if (value === undefined) return Math.min(fallback, hardMaximum);
    if (!Number.isInteger(value)) throw new TypeError(`${name} must be an integer`);
    if (value < 0) throw new RangeError(`${name} must not be negative`);
    return Math.min(value, hardMaximum);
  }

  function normalizeSourceId(value) {
    if (value === undefined) throw new TypeError('sourceId is required');
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new TypeError('sourceId must be a string or number');
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new TypeError('sourceId must be finite');
    }
    const sourceId = String(value).trim();
    if (!sourceId) throw new RangeError('sourceId must not be empty');
    if (sourceId.length > 128) throw new RangeError('sourceId is too long');
    return sourceId;
  }

  function parseIPv4(value) {
    const parts = value.split('.');
    if (parts.length !== 4) return null;
    const octets = [];
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const octet = Number(part);
      if (octet > 255) return null;
      octets.push(octet);
    }
    return octets;
  }

  function parseIPv6(value) {
    let address = String(value || '').toLowerCase();
    if (address.startsWith('[') && address.endsWith(']')) {
      address = address.slice(1, -1);
    }
    if (!address || address.includes('%') || (address.match(/:/g) || []).length < 2) return null;

    const doubleColon = address.indexOf('::');
    if (doubleColon !== address.lastIndexOf('::')) return null;

    function parseSide(side) {
      if (!side) return [];
      const pieces = side.split(':');
      const groups = [];
      for (let index = 0; index < pieces.length; index += 1) {
        const piece = pieces[index];
        if (piece.includes('.')) {
          if (index !== pieces.length - 1) return null;
          const octets = parseIPv4(piece);
          if (!octets) return null;
          groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
        } else {
          if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
          groups.push(Number.parseInt(piece, 16));
        }
      }
      return groups;
    }

    let groups;
    if (doubleColon === -1) {
      groups = parseSide(address);
      return groups?.length === 8 ? groups : null;
    }

    const left = parseSide(address.slice(0, doubleColon));
    const right = parseSide(address.slice(doubleColon + 2));
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = left.concat(new Array(missing).fill(0), right);
    return groups.length === 8 ? groups : null;
  }

  function isValidHostname(hostname) {
    if (!hostname || hostname.length > 253) return false;
    const labels = hostname.split('.');
    return labels.every((label) => (
      label.length > 0
      && label.length <= 63
      && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
    ));
  }

  function parseHost(value) {
    if (typeof value !== 'string') return '';
    const raw = value.trim().replace(/^\.+/, '').replace(/\.+$/, '').toLowerCase();
    if (!raw || raw.length > 2048 || /[\u0000-\u0020\u007f]/.test(raw)) return '';

    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      parsed = null;
    }
    if (!parsed?.hostname) {
      try {
        parsed = new URL(`https://${raw}`);
      } catch {
        return '';
      }
    }

    let hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (!hostname) return '';
    if (parseIPv4(hostname)) return hostname;
    if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
    if (parseIPv6(hostname)) return hostname;
    return isValidHostname(hostname) ? hostname : '';
  }

  function normalizeDomain(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return '';
    const hostname = parseHost(String(value));
    return hostname.startsWith('::') ? hostname : hostname.replace(/^www\./, '');
  }

  // Sufijos que NO son un sitio concreto. Como dominio de condicion DNR no sirven: una
  // regla acotada a `co.uk` o `github.io` matchea medio internet en vez de un sitio. Para
  // la allowlist hay otra pregunta ("¿es especifico para pausarlo?") y por eso adblock.js
  // tiene su propio conjunto; esta lista responde a la de DNR.
  const DNR_EXCLUDED_SUFFIXES = new Set([
    ...LOCAL_SUFFIXES,
    'localhost',
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.ar', 'com.br', 'com.mx', 'com.co', 'com.pe',
    'com.au', 'net.au', 'org.au', 'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'or.kr', 'com.cn',
    'com.tw', 'com.hk', 'com.sg', 'com.my', 'com.ph', 'com.vn', 'com.pk', 'co.nz', 'co.za',
    'co.in', 'co.il', 'com.tr', 'com.ua', 'com.pl', 'com.es', 'com.pt', 'com.gr',
    'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com',
  ]);

  // Un dominio de condicion DNR tiene requisitos MAS estrictos que un host de URL o una
  // entrada de allowlist: Chrome quiere ASCII (punycode), un hostname con punto, y NO
  // acepta IP literales ni sufijos publicos. No es un detalle menor: Chrome rechaza la
  // regla invalida y, como el rechazo es a NIVEL DEL LOTE, una sola congela la generacion
  // entera y el usuario se queda sin bloqueo. Por eso esta prediccion vive separada de
  // normalizeDomain, que es la canonicalizacion para URLs y allowlist (donde pausar
  // 127.0.0.1 es legitimo y el E2E lo exercise).
  function isDnrDomain(value) {
    const domain = normalizeDomain(value);
    if (!domain || !domain.includes('.')) return false;
    // normalizeDomain ya devuelve punycode ASCII, pero se comprueba explicito: es la
    // condicion que Chrome impone y no queremos depender de un detalle de la canonicalizacion.
    if (!/^[\x21-\x7e]+$/.test(domain)) return false;
    if (domain.includes(':') || domain.includes('[') || domain.includes(']')) return false;
    // IP literal (v4 o v6) no es un dominio de condicion.
    if (parseIPv4(domain) || parseIPv6(domain)) return false;
    // Sufijo publico: por sufijo, no por igualdad. `co.uk` y tambien `foo.co.uk`.
    for (const suffix of DNR_EXCLUDED_SUFFIXES) {
      if (domain === suffix || domain.endsWith(`.${suffix}`)) return false;
    }
    return true;
  }

  function isQualifiedFilterDomain(value) {
    return isDnrDomain(value);
  }

  function isPrivateIPv4(octets) {
    const [a, b] = octets;
    return a === 0
      || a === 10
      || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 0)
      || (a === 192 && b === 168)
      || (a === 192 && b === 88 && octets[2] === 99)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && octets[2] === 100)
      || (a === 203 && b === 0 && octets[2] === 113)
      || a >= 224;
  }

  function embeddedIPv4(groups, firstIndex) {
    return [groups[firstIndex] >> 8, groups[firstIndex] & 0xff, groups[firstIndex + 1] >> 8, groups[firstIndex + 1] & 0xff];
  }

  function isPrivateIPv6(groups) {
    const zeroPrefix = groups.slice(0, 5).every((group) => group === 0);
    const allZero = groups.every((group) => group === 0);
    const loopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
    if (allZero || loopback) return true;
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    if ((groups[0] & 0xffc0) === 0xfec0) return true;
    if ((groups[0] & 0xff00) === 0xff00) return true;
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
      if (groups[2] === 1) return true;
      if (isPrivateIPv4(embeddedIPv4(groups, 6))) return true;
    }
    if (groups[0] === 0x2002 && isPrivateIPv4(embeddedIPv4(groups, 1))) return true;
    if (zeroPrefix && groups[5] === 0 && isPrivateIPv4(embeddedIPv4(groups, 6))) return true;
    if (zeroPrefix && groups[5] === 0xffff && isPrivateIPv4(embeddedIPv4(groups, 6))) return true;
    return false;
  }

  function validateSourceUrl(value) {
    if (typeof value !== 'string') return false;
    const raw = value.trim();
    if (!raw || raw.length > 2048 || /[\u0000-\u0020\u007f]/.test(raw)) return false;

    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    // Politica de fuentes propias: solo el puerto HTTPS estandar. Un puerto explicito
    // (8443, 9443...) abre la superficie a servicios internos con TLS valido y rompe el
    // pinneado de origen; `https://host:443` se normaliza solo a `https://host`.
    if (parsed.port) return false;

    let hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
    if (!hostname) return false;

    const ipv4 = parseIPv4(hostname);
    if (ipv4) return !isPrivateIPv4(ipv4);
    const ipv6 = parseIPv6(hostname);
    if (ipv6) return !isPrivateIPv6(ipv6);

    if (!isValidHostname(hostname) || !hostname.includes('.')) return false;
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) return false;
    return !LOCAL_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`));
  }

  // Chrome rechaza por esquema los patrones que empiezan con `||*` ("A pattern beginning
  // with ||* is not allowed. Use * instead") y los globales sin ancla util. Sin este filtro
  // una sola linea de una lista remota tumbaria la generacion completa en
  // updateDynamicRules y el worker quedaria en modo degradado con la generacion anterior.
  function isGlobalUrlFilter(value) {
    const body = String(value).replace(/^(\|\|?|\^)+/, '').replace(/[\^|]+$/, '');
    return !body || /^[*\s/]+$/.test(body);
  }

  function isValidUrlFilter(value) {
    if (typeof value !== 'string' || value.length < 2 || value.length > LIMITS.MAX_URL_FILTER_LENGTH) return false;
    // Regla global explicita: `||*`, `||**` y demas no son patrones validos en DNR.
    if (value.startsWith('||*')) return false;
    if (isGlobalUrlFilter(value)) return false;
    const withoutLeadingAnchors = value.replace(/^\|+/, '');
    if (!withoutLeadingAnchors || /^[*^]+$/.test(withoutLeadingAnchors)) return false;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code < 0x21 || code > 0x7e || value[index] === '\\') return false;
    }
    for (let index = 0; index < value.length; index += 1) {
      if (value[index] !== '|') continue;
      if (index === 0 || (index === 1 && value[0] === '|')) continue;
      if (index !== value.length - 1) return false;
    }
    return !(value.startsWith('/') && value.endsWith('/'));
  }

  function isStandaloneOption(value) {
    const separator = value.search(/[=|]/);
    const name = (separator === -1 ? value : value.slice(0, separator)).toLowerCase();
    return BOOLEAN_OPTIONS.has(name)
      || name === 'domain'
      || name === 'resourceTypes'
      || name === '~resourcetypes'
      || RESOURCE_TYPE_BY_FILTER[name] !== undefined;
  }

  function splitOptionTokens(text) {
    if (!text) return [];
    const parts = text.split(/[|,]/);
    const tokens = [];
    let domain = null;
    let resourceOption = null;

    function flushDomain() {
      if (domain === null) return;
      tokens.push(`domain=${domain}`);
      domain = null;
    }

    function flushResourceOption() {
      if (!resourceOption) return;
      tokens.push(`${resourceOption.name}=${resourceOption.value}`);
      resourceOption = null;
    }

    for (const part of parts) {
      if (!part) return null;
      if (domain !== null && !isStandaloneOption(part)) {
        domain += `|${part}`;
        continue;
      }
      flushDomain();

      if (resourceOption) {
        const separator = part.search(/[=|]/);
        const rawName = (separator === -1 ? part : part.slice(0, separator)).toLowerCase();
        const typeName = rawName.startsWith('~') ? rawName.slice(1) : rawName;
        if (separator === -1 && RESOURCE_TYPE_BY_FILTER[typeName] !== undefined) {
          resourceOption.value += `|${part}`;
          continue;
        }
        flushResourceOption();
      }

      const nameMatch = part.match(/^(~?resourcetypes)=([\s\S]*)$/i);
      if (nameMatch) {
        resourceOption = { name: nameMatch[1].toLowerCase(), value: nameMatch[2] };
        continue;
      }
      if (/^domain=/i.test(part)) {
        domain = part.slice(part.indexOf('=') + 1);
        continue;
      }
      tokens.push(part);
    }
    flushResourceOption();
    flushDomain();
    return tokens;
  }

  function parseNetworkOptions(text) {
    const tokens = splitOptionTokens(text);
    if (!tokens) return null;

    const options = {
      resourceTypes: new Set(),
      excludedResourceTypes: new Set(),
      initiatorDomains: new Set(),
      excludedInitiatorDomains: new Set(),
      thirdParty: false,
      firstParty: false,
      important: false,
      matchCase: false,
    };

    for (const token of tokens) {
      const separator = token.indexOf('=');
      const rawName = (separator === -1 ? token : token.slice(0, separator)).trim().toLowerCase();
      if (UNSUPPORTED_ACTIONS.has(rawName)) return null;

      if (rawName === 'domain') {
        if (separator === -1) return null;
        continue;
      }

      if (rawName === 'resourcetypes' || rawName === '~resourcetypes') {
        if (separator === -1 || !token.slice(separator + 1)) return null;
        const target = rawName.startsWith('~') ? options.excludedResourceTypes : options.resourceTypes;
        let validTypes = 0;
        for (const rawType of token.slice(separator + 1).split(/[|,\s]+/)) {
          if (!rawType) continue;
          const excluded = rawType.startsWith('~');
          const type = RESOURCE_TYPE_BY_FILTER[excluded ? rawType.slice(1) : rawType];
          if (!type) continue;
          const destination = excluded ? options.excludedResourceTypes : target;
          destination.add(type);
          validTypes += 1;
          if (destination.size > LIMITS.MAX_DOMAINS_PER_RULE) return null;
        }
        if (!validTypes) return null;
        continue;
      }

      if (rawName === 'third-party' || rawName === 'first-party' || rawName === 'important' || rawName === 'match-case') {
        if (separator !== -1) return null;
        if (rawName === 'third-party') options.thirdParty = true;
        if (rawName === 'first-party') options.firstParty = true;
        if (rawName === 'important') options.important = true;
        if (rawName === 'match-case') options.matchCase = true;
        continue;
      }

      const excluded = rawName.startsWith('~');
      const shorthandType = RESOURCE_TYPE_BY_FILTER[excluded ? rawName.slice(1) : rawName];
      if (shorthandType && separator === -1) {
        (excluded ? options.excludedResourceTypes : options.resourceTypes).add(shorthandType);
        continue;
      }
      return null;
    }

    for (const domainPart of tokens.filter((token) => /^domain=/i.test(token))) {
      const value = domainPart.slice(domainPart.indexOf('=') + 1);
      if (!value.trim()) return null;
      for (const rawDomain of value.split(/[|,\s]+/)) {
        if (!rawDomain) continue;
        const excluded = rawDomain.startsWith('~');
        const domain = normalizeDomain(excluded ? rawDomain.slice(1) : rawDomain);
        if (!isQualifiedFilterDomain(domain)) return null;
        const target = excluded ? options.excludedInitiatorDomains : options.initiatorDomains;
        target.add(domain);
        if (target.size > LIMITS.MAX_DOMAINS_PER_RULE) return null;
      }
    }

    if (options.thirdParty && options.firstParty) return null;
    if (options.resourceTypes.has('main_frame') || options.excludedResourceTypes.has('main_frame')) return null;
    if (options.resourceTypes.size) options.excludedResourceTypes.clear();
    return options;
  }

  function buildNetworkCondition(urlFilter, options) {
    const condition = { urlFilter };
    if (options.resourceTypes.size) condition.resourceTypes = [...options.resourceTypes];
    if (options.excludedResourceTypes.size) condition.excludedResourceTypes = [...options.excludedResourceTypes];
    if (options.thirdParty) condition.domainType = 'thirdParty';
    if (options.firstParty) condition.domainType = 'firstParty';
    if (options.initiatorDomains.size) condition.initiatorDomains = [...options.initiatorDomains];
    if (options.excludedInitiatorDomains.size) {
      condition.excludedInitiatorDomains = [...options.excludedInitiatorDomains];
    }
    if (options.matchCase) condition.isUrlFilterCaseSensitive = true;
    return condition;
  }

  function parseNetworkLine(line) {
    let body = line;
    const isAllow = body.startsWith('@@');
    if (isAllow) body = body.slice(2);
    if (!body) return null;

    const optionStart = body.lastIndexOf('$');
    const urlFilter = optionStart === -1 ? body : body.slice(0, optionStart);
    const optionText = optionStart === -1 ? '' : body.slice(optionStart + 1);
    if (!isValidUrlFilter(urlFilter) || (optionStart !== -1 && !optionText)) return null;

    const options = parseNetworkOptions(optionText);
    if (!options) return null;
    return {
      action: { type: isAllow ? 'allow' : 'block' },
      priority: options.important ? 2 : 1,
      condition: buildNetworkCondition(urlFilter, options),
    };
  }

  function networkRuleKey(rule) {
    const condition = rule.condition;
    const sorted = (value) => (value ? [...value].sort() : []);
    return JSON.stringify([
      rule.action.type,
      rule.priority,
      condition.urlFilter,
      sorted(condition.resourceTypes),
      sorted(condition.excludedResourceTypes),
      condition.domainType || '',
      sorted(condition.initiatorDomains),
      sorted(condition.excludedInitiatorDomains),
      Boolean(condition.isUrlFilterCaseSensitive),
    ]);
  }

  // Etiquetas estructurales: un selector cosmético `##main` o `##section` no apunta a
  // un anuncio, apunta a la pagina entera. uBO y ABP lo tratan como selector generico y lo
  // marcan como no soportado en vez de aplicarlo, porque una lista rota o hostil con
  // `##main` deja la pagina en blanco al instante y sin confirmacion. Se rechaza la parte
  // del selector que es SOLO estructura; si aporta una clase, un id o un atributo, es
  // especifico y se conserva. `html`/`body` son un caso aparte y mas estricto: se rechazan
  // aunque lleven clase, por estar siempre presentes.
  const STRUCTURAL_ELEMENTS = new Set([
    'head', 'main', 'section', 'header', 'footer', 'nav', 'article', 'aside', 'div', 'span',
    'p', 'a', 'img', 'picture', 'svg', 'canvas', 'video', 'audio', 'source', 'track', 'iframe',
    'object', 'embed', 'param', 'map', 'area', 'form', 'input', 'button', 'select', 'option',
    'optgroup', 'textarea', 'label', 'fieldset', 'legend', 'dialog', 'details', 'summary',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'col', 'colgroup',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code',
    'blockquote', 'figure', 'figcaption', 'hr', 'br', 'menu', 'center', 'font', 'small',
    'strong', 'em', 'b', 'i', 'u', 's', 'time', 'mark', 'meter', 'progress', 'output',
  ]);

  function isSafeSelector(value) {
    if (typeof value !== 'string') return false;
    const selector = value.trim();
    if (!selector || selector.length > LIMITS.MAX_SELECTOR_LENGTH) return false;
    const lower = selector.toLowerCase();
    if (/[\u0000-\u001f\u007f{}*\\;@/]/.test(selector)) return false;
    if (lower.includes('url(') || lower.includes('javascript:') || lower.includes('@import')) return false;
    if (lower.includes(':has')) return false;
    if (selector.includes('(') || selector.includes(')') || selector.includes('&')) return false;

    const selectorList = selector.split(',').map((part) => part.trim());
    if (selectorList.some((part) => !part)) return false;
    for (const part of selectorList) {
      const compounds = part.split(/[\s>+~]+/).filter(Boolean);
      if (compounds.some((compound) => /^(?:html|body)(?:$|[.#:[-])/i.test(compound))) return false;
      if (compounds.some((compound) => /(^|[^a-z0-9_-]):root(?![a-z0-9_-])/i.test(compound))) return false;
      // Selector generico: cuando NINGUN compound aporta especificidad (clase, id o
      // atributo), la parte es solo estructura y ocultaria la pagina. `##main`, `##div`,
      // `##main > div` caen aca. En cambio `##main.wrapper`, `##header > .logo` o
      // `##div.ad` tienen algo especifico y se conservan.
      const allStructural = compounds.every((compound) => (
        STRUCTURAL_ELEMENTS.has(compound.toLowerCase()) || /^[a-z][a-z0-9]*$/i.test(compound)
      ));
      const hasSpecificPart = compounds.some((compound) => /[.#[:]/.test(compound));
      if (allStructural && !hasSpecificPart) return false;
    }
    return true;
  }

  function parseCosmeticLine(line, sourceId) {
    const markers = ['##', '#$#', '#?#', '#@#', '#$?#', '#%#', '#@$#', '#?$#'];
    const matches = markers
      .map((marker) => ({ marker, index: line.indexOf(marker) }))
      .filter((entry) => entry.index >= 0)
      .sort((left, right) => left.index - right.index);
    if (!matches.length) {
      const recognized = line.startsWith('#') || markers.some((marker) => line.includes(marker));
      return { recognized, rule: null };
    }
    const selected = matches[0];
    if (selected.marker !== '##' && selected.marker !== '#$#' && selected.marker !== '#?#') {
      return { recognized: true, rule: null };
    }

    const rawDomains = line.slice(0, selected.index).trim();
    const selector = line.slice(selected.index + selected.marker.length).trim();
    if (!isSafeSelector(selector)) return { recognized: true, rule: null };

    const domains = new Set();
    const excludedDomains = new Set();
    if (rawDomains) {
      for (const item of rawDomains.split(',')) {
        const rawDomain = item.trim();
        const excluded = rawDomain.startsWith('~');
        const domain = normalizeDomain(excluded ? rawDomain.slice(1) : rawDomain);
        if (!domain) return { recognized: true, rule: null };
        const target = excluded ? excludedDomains : domains;
        if (target.size >= LIMITS.MAX_DOMAINS_PER_RULE) return { recognized: true, rule: null };
        target.add(domain);
      }
    }

    return {
      recognized: true,
      rule: {
        selector,
        css: DEFAULT_COSMETIC_CSS,
        domains: [...domains],
        excludedDomains: [...excludedDomains],
        sourceId,
      },
    };
  }

  function cosmeticRuleKey(rule) {
    const sorted = (value) => [...value].sort();
    return JSON.stringify([
      rule.selector,
      rule.css,
      sorted(rule.domains),
      sorted(rule.excludedDomains),
    ]);
  }

  function parseFilterList(text, options = {}) {
    if (typeof text !== 'string') throw new TypeError('filter text must be a string');
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('parseFilterList options must be an object');
    }

    const sourceId = normalizeSourceId(options.sourceId);
    const maxNetworkRules = boundOption(
      options.maxNetworkRules,
      LIMITS.MAX_NETWORK_RULES_PER_SOURCE,
      LIMITS.MAX_NETWORK_RULES_PER_SOURCE,
      'maxNetworkRules',
    );
    const maxCosmeticRules = boundOption(
      options.maxCosmeticRules,
      LIMITS.MAX_COSMETIC_RULES_PER_SOURCE,
      LIMITS.MAX_COSMETIC_RULES_PER_SOURCE,
      'maxCosmeticRules',
    );
    const maxAllowRules = LIMITS.MAX_ALLOW_RULES_PER_SOURCE;
    const result = {
      sourceId,
      checksum: checksum(text),
      metadata: {
        version: null,
        title: null,
        lastModified: null,
      },
      networkRules: [],
      allowRules: [],
      cosmeticRules: [],
      rejectedActions: { allow: 0, redirect: 0, header: 0 },
      truncated: false,
    };
    const networkSeen = new Set();
    const allowSeen = new Set();
    const cosmeticSeen = new Set();
    let conditionalDepth = 0;

    for (const sourceLine of text.replace(/^\ufeff/, '').split(/\r\n?|\n/)) {
      const line = sourceLine.trim();
      if (!line) continue;
      if (line.length > LIMITS.MAX_FILTER_LINE_LENGTH) {
        result.truncated = true;
        continue;
      }

      if (/^!#if\b/i.test(line)) {
        conditionalDepth += 1;
        continue;
      }
      if (/^!#endif\b/i.test(line)) {
        conditionalDepth = Math.max(0, conditionalDepth - 1);
        continue;
      }
      if (conditionalDepth > 0) continue;
      if (/^!#(?:else|include)/i.test(line)) continue;
      if (/^\[adblock plus\b/i.test(line) || /^\[adblock_plus\b/i.test(line)) continue;

      const metadataMatch = line.match(/^!\s*(version|title|last modified)\s*:\s*(.*)$/i);
      if (metadataMatch) {
        const value = metadataMatch[2].trim();
        if (!value) continue;
        const key = metadataMatch[1].toLowerCase();
        if (key === 'last modified') result.metadata.lastModified = value;
        else result.metadata[key] = value;
        continue;
      }
      if (line.startsWith('!')) continue;

      const cosmetic = parseCosmeticLine(line, sourceId);
      if (cosmetic.recognized) {
        if (!cosmetic.rule) continue;
        const key = cosmeticRuleKey(cosmetic.rule);
        if (cosmeticSeen.has(key)) continue;
        if (result.cosmeticRules.length >= maxCosmeticRules) {
          result.truncated = true;
          continue;
        }
        cosmeticSeen.add(key);
        result.cosmeticRules.push(cosmetic.rule);
        continue;
      }

      if (line.startsWith('@@')) {
        result.rejectedActions.allow += 1;
        continue;
      }
      const rule = parseNetworkLine(line);
      if (!rule) continue;
      const allow = rule.action.type === 'allow';
      const seen = allow ? allowSeen : networkSeen;
      const key = networkRuleKey(rule);
      if (seen.has(key)) continue;
      if (allow) {
        if (result.allowRules.length >= maxAllowRules) {
          result.truncated = true;
          continue;
        }
        allowSeen.add(key);
        result.allowRules.push(rule);
      } else {
        if (result.networkRules.length >= maxNetworkRules) {
          result.truncated = true;
          continue;
        }
        networkSeen.add(key);
        result.networkRules.push(rule);
      }
    }
    return result;
  }

  function sanitizeCss(value) {
    if (typeof value !== 'string' || !value || value.length > LIMITS.MAX_CSS_LENGTH) return null;
    if (/[{}@\\\/]/.test(value)) return null;
    const lower = value.toLowerCase();
    if (lower.includes('url(') || lower.includes('javascript:') || lower.includes('@import')) return null;
    if (lower.includes('expression(') || lower.includes('image(') || lower.includes('var(')) return null;

    const declarations = [];
    const properties = new Set();
    for (const sourceDeclaration of value.split(';')) {
      const declaration = sourceDeclaration.trim();
      if (!declaration) continue;
      const separator = declaration.indexOf(':');
      if (separator <= 0) return null;
      const property = declaration.slice(0, separator).trim().toLowerCase();
      let propertyValue = declaration.slice(separator + 1).trim();
      if (!SAFE_CSS_PROPERTIES.has(property) || properties.has(property)) return null;
      if (propertyValue.length > 256) return null;

      const lowerValue = propertyValue.toLowerCase();
      const importantAt = lowerValue.lastIndexOf('!important');
      if (importantAt !== -1) {
        if (lowerValue.slice(importantAt + 10).trim()) return null;
        propertyValue = propertyValue.slice(0, importantAt).trim();
      }
      propertyValue = propertyValue.replace(/\s+/g, ' ');
      if (!propertyValue || !/^[a-z0-9\s.,%+#_-]+$/i.test(propertyValue)) return null;
      properties.add(property);
      declarations.push(`${property}:${propertyValue}!important;`);
      if (declarations.length > 8) return null;
    }
    return declarations.length ? declarations.join('') : null;
  }

  function normalizeRuleDomains(rule) {
    let rawDomains = rule.domains;
    let rawExcluded = rule.excludedDomains;
    if (rawDomains === undefined && rule.domain !== undefined) rawDomains = [rule.domain];
    if (rawExcluded === undefined && rule.excludedDomain !== undefined) rawExcluded = [rule.excludedDomain];
    if (rawDomains === undefined) rawDomains = [];
    if (rawExcluded === undefined) rawExcluded = [];
    if (!Array.isArray(rawDomains) || !Array.isArray(rawExcluded)) return null;

    const domains = new Set();
    const excludedDomains = new Set();
    for (const value of rawDomains) {
      if (typeof value !== 'string') return null;
      const domain = normalizeDomain(value);
      if (!domain) return null;
      domains.add(domain);
    }
    for (const value of rawExcluded) {
      if (typeof value !== 'string') return null;
      const domain = normalizeDomain(value);
      if (!domain) return null;
      excludedDomains.add(domain);
    }
    if (domains.size > LIMITS.MAX_DOMAINS_PER_RULE || excludedDomains.size > LIMITS.MAX_DOMAINS_PER_RULE) {
      return null;
    }
    return { domains, excludedDomains };
  }

  function domainMatches(domain, candidate) {
    return domain === candidate || domain.endsWith(`.${candidate}`);
  }

  function buildCosmeticCss(rules, options = {}) {
    if (!Array.isArray(rules)) throw new TypeError('cosmetic rules must be an array');
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('buildCosmeticCss options must be an object');
    }
    const domain = normalizeDomain(options.domain);
    if (!domain) return '';

    const maxRules = boundOption(
      options.maxRules,
      LIMITS.MAX_COSMETIC_CSS_RULES,
      LIMITS.MAX_COSMETIC_CSS_RULES,
      'maxRules',
    );
    const maxBytes = boundOption(
      options.maxBytes,
      LIMITS.MAX_COSMETIC_CSS_BYTES,
      LIMITS.MAX_COSMETIC_CSS_BYTES,
      'maxBytes',
    );
    if (!maxRules || !maxBytes) return '';

    const output = [];
    const seen = new Set();
    let bytes = 0;
    for (const rule of rules) {
      if (output.length >= maxRules) break;
      if (!rule || typeof rule !== 'object' || !isSafeSelector(rule.selector)) continue;
      const ruleDomains = normalizeRuleDomains(rule);
      if (!ruleDomains) continue;
      const positiveMatch = !ruleDomains.domains.size
        || [...ruleDomains.domains].some((candidate) => domainMatches(domain, candidate));
      const excludedMatch = [...ruleDomains.excludedDomains].some((candidate) => domainMatches(domain, candidate));
      if (!positiveMatch || excludedMatch) continue;

      const css = Object.prototype.hasOwnProperty.call(rule, 'css') ? sanitizeCss(rule.css) : DEFAULT_COSMETIC_CSS;
      if (!css) continue;
      const key = JSON.stringify([rule.selector.trim(), css, [...ruleDomains.domains].sort(), [...ruleDomains.excludedDomains].sort()]);
      if (seen.has(key)) continue;
      const declaration = `${rule.selector.trim()}{${css}}`;
      const size = utf8ByteLength(declaration);
      if (bytes + size > maxBytes) continue;
      seen.add(key);
      output.push(declaration);
      bytes += size;
    }
    return output.join('');
  }

  return Object.freeze({
    LIMITS,
    checksum,
    parseFilterList,
    buildCosmeticCss,
    validateSourceUrl,
    normalizeDomain,
    isDnrDomain,
  });
});
