// lay-map/web: records which HTTP requests (fetch and XMLHttpRequest) and screen changes an app makes,
// for lay's live view. Development only. Never import it statically, so it cannot ship to production:
//
//   if (import.meta.env.DEV) import('lay-map/web').then((lay) => lay.installLay({ service: 'web' }));
//   if (__DEV__) require('lay-map/web').installLay({ service: 'mobile', runtime: 'mobile' });
//
// Never recorded: bodies, headers, cookies, query strings, user identifiers. Paths are normalized here,
// before anything leaves the app. No top-level side effects and no imports: it runs in browsers, in React
// Native and, as source text, inside lay's Vite plugin.

const KEY = Symbol.for('lay.live.web');
const DEFAULT_URL = 'http://127.0.0.1:4777';
const INGEST_PATH = '/api/live/ingest';
const TOKEN_HEADER = 'x-lay-token';
const FLUSH_MS = 1000;
const BATCH = 200;
const QUEUE = 1000;
const HEARTBEAT_MS = 60000;
const MAX_BACKOFF_MS = 30000;
/** Browsers cap the bodies of keepalive requests at 64 KiB in total. */
const MAX_BYTES = 60000;

// ---------------------------------------------------------------------------------------------
// Normalization: the same rules as lay's src/live/normalize.ts, which the collector applies again.
// ---------------------------------------------------------------------------------------------

const MAX_SEGMENTS = 16;
const MAX_SEGMENT_LENGTH = 64;
const MAX_ROUTE_LENGTH = 300;
const SECRET_MARKER =
  /^(webhooks?|hooks?|catch|tokens?|reset|(reset|forgot|set|new)[-_]?password|password([-_]?reset)?|invites?|invitations?|verify([-_]?email)?|email[-_]?verification|confirm([-_]?email)?|confirmation|activate|activation|unsubscribe|secrets?|api[-_]?keys?|magic([-_]?link)?)$/i;
const IDENTITY_COLLECTION = /^(u|users?|people|persons?|customers?|members?|contacts?|accounts?|profiles?)$/i;
const KNOWN_SUBRESOURCE =
  /^(me|self|current|search|new|count|login|logout|register|signup|duplicates|groupBy|batch|bulk|export|import|merge|sync|upsert|settings|lookup|validate|verify|invite)$/;
const CAPABILITY_HOSTS = {
  'hooks.slack.com': 1,
  'discord.com': 2,
  'discordapp.com': 2,
  'hooks.zapier.com': 2,
  '*.webhook.office.com': 1,
};
const IGNORED_PATHS = ['/__lay', '/api/live', '/v1/traces', '/_next/', '/@vite/', '/@fs/', '/node_modules/', '/_expo/', '/favicon.ico'];
/** Dev-server traffic on the page's own origin. */
const DEV_PATHS = ['/@id/', '/@react-refresh', '/__vite_ping', '/__nextjs', '/_astro/'];
/** The Metro bundler's own endpoints, on its usual ports. */
const METRO_PORTS = [8081, 19000, 19001];
const METRO_PATHS = ['/symbolicate', '/logs', '/open-stack-frame', '/message', '/status', '/hot', '/assets/', '/onchange', '/inspector/', '/reload', '/launch-editor'];

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const URL_PARTS = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i;
const PLACEHOLDER = /^:(id|date)(\.[a-z]{2,5})?$/;
const SAFE_SEGMENT = /^[A-Za-z0-9_.~:!$*+,=-]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}(T.*)?$/;
const NUMBER = /^\+?\d[\d.-]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const JWT = /^[\w-]{8,}\.[\w-]{4,}\.[\w-]{4,}$/;
const PREFIXED = /^(?:[a-z]{2,8}_){1,2}(?=[A-Za-z0-9]*[0-9A-Z])[A-Za-z0-9]{8,}$/;
/** "api_key=..." in a path is a query value by another name, and so is "token:...". */
const KEY_VALUE =
  /=|^(token|secret|password|passwd|pwd|jwt|sig|signature|api[-_]?key|access[-_]?token|refresh[-_]?token):(?!(reset|refresh|exchange|verify|rotate|revoke|create|generate|check|validate|lookup)$)./i;
/** Vendor keys whose dashes split them into words too short to look opaque. */
const VENDOR_KEY = /^(sk|pk|rk|glpat|sq0[a-z]{3})-(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{16,}/;
const HOSTNAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
const IPV6 = /^[0-9a-f:.]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
const PARAM_SEGMENT =
  /^(:[A-Za-z0-9_.-]+[?*+]?|\{\*?[A-Za-z0-9_.-]+[?*+]?\}|\[{1,2}(\.\.\.)?[A-Za-z0-9_.-]+\]{1,2}|\*[A-Za-z0-9_]*)(\.[a-z0-9]{2,5})?$/;

function normalizeHost(host) {
  let h = String(host).trim().toLowerCase();
  const at = h.lastIndexOf('@');
  if (at >= 0) h = h.slice(at + 1);
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    const inner = end < 0 ? '' : h.slice(1, end).split('%')[0];
    return inner.includes(':') && IPV6.test(inner) ? inner : '';
  }
  const colon = h.indexOf(':');
  if (colon >= 0) {
    if (h.indexOf(':', colon + 1) >= 0) {
      const bare = h.split('%')[0];
      return IPV6.test(bare) ? bare : '';
    }
    h = h.slice(0, colon);
  }
  h = h.replace(/\.+$/, '');
  if (!h || h.length > 253) return '';
  if (HOSTNAME.test(h)) return h;
  if (!/[^\x20-\x7e]/.test(h)) return '';
  try {
    const punycode = new URL('http://' + h).hostname;
    return HOSTNAME.test(punycode) ? punycode : '';
  } catch {
    return '';
  }
}

function isOpaqueWord(word) {
  return (
    (word.length >= 8 && /^[0-9a-f]+$/i.test(word) && /\d/.test(word)) ||
    /^\d{6,}$/.test(word) ||
    (word.length >= 10 && /\d/.test(word) && /[a-z]/.test(word) && /[A-Z]/.test(word)) ||
    (word.length >= 20 && /\d/.test(word) && /[a-z]/i.test(word))
  );
}

function identifierShape(segment) {
  if (DATE.test(segment)) return ':date';
  if (NUMBER.test(segment) || UUID.test(segment) || ULID.test(segment) || PREFIXED.test(segment)) return ':id';
  if (JWT.test(segment) && segment.startsWith('eyJ')) return ':id';
  if (KEY_VALUE.test(segment) || VENDOR_KEY.test(segment)) return ':id';
  const m = /\.[a-z]{2,5}$/.exec(segment);
  const ext = m ? m[0] : '';
  const stem = ext ? segment.slice(0, -ext.length) : segment;
  if (stem.split(/[-_.~]/).some(isOpaqueWord)) return ':id' + ext;
  if (stem.length >= 10 && /[A-Z]/.test(stem) && /[a-z]/.test(stem) && (stem.match(/\d+/g) || []).length >= 2) return ':id' + ext;
  return undefined;
}

function normalizeSegment(raw, keep) {
  if (keep.has(raw) || PLACEHOLDER.test(raw)) return raw;
  let segment;
  try {
    segment = decodeURIComponent(raw);
  } catch {
    return ':id';
  }
  if (segment.length > MAX_SEGMENT_LENGTH || !SAFE_SEGMENT.test(segment)) return ':id';
  return identifierShape(segment) || segment;
}

function capabilityPrefix(host, extra) {
  const table = Object.assign({}, CAPABILITY_HOSTS, extra);
  let keep;
  for (const pattern of Object.keys(table)) {
    const lower = pattern.toLowerCase();
    const hit = lower.startsWith('*.') ? host.endsWith(lower.slice(1)) : host === lower;
    if (hit && (keep === undefined || table[pattern] < keep)) keep = table[pattern];
  }
  return keep;
}

function normalizeSegments(path, host, options) {
  const keep = new Set(options.keepSegments || []);
  const cut = path.split(/[?#]/)[0];
  let segments = [];
  for (const part of cut.split('/')) {
    const segment = part.split(';')[0];
    if (!segment) continue;
    segments.push(normalizeSegment(segment, keep));
    if (segments.length >= MAX_SEGMENTS) break;
  }
  // What follows "webhook", "token", "reset"... is likely the secret itself.
  let armed = false;
  segments = segments.map((s) => {
    const secret =
      armed && !s.startsWith(':') && !keep.has(s) && !/^v\d+$/i.test(s) && ((s.length >= 16 && !/[-_.]/.test(s)) || (/\d/.test(s) && s.length >= 6));
    armed = armed || SECRET_MARKER.test(s);
    return secret ? ':id' : s;
  });
  // What follows "users", "customers"... names a person or account.
  const before = segments;
  segments = before.map((s, i) =>
    i > 0 && IDENTITY_COLLECTION.test(before[i - 1]) && !s.startsWith(':') && !keep.has(s) && !KNOWN_SUBRESOURCE.test(s) ? ':id' : s,
  );
  if (host) {
    const prefix = capabilityPrefix(host, options.capabilityHosts);
    if (prefix !== undefined) segments = segments.map((s, i) => (i < prefix ? s : ':id'));
  }
  return '/' + segments.join('/');
}

/** Resolve "." and ".." the way a URL parser does. */
function collapseDots(path) {
  if (!/(^|\/)(\.|%2e){1,2}(\/|$)/i.test(path)) return path;
  const parts = path.split('/');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const plain = parts[i].replace(/%2e/gi, '.');
    if (plain === '.' || plain === '..') {
      if (plain === '..' && out.length > 1) out.pop();
      if (i === parts.length - 1) out.push('');
    } else out.push(parts[i]);
  }
  return out.join('/');
}

/** Split an absolute http(s) URL. No URL object: React Native's is incomplete. */
function splitUrl(text) {
  const m = URL_PARTS.exec(text.replace(/\\/g, '/'));
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return null;
  const authority = m[2].slice(m[2].lastIndexOf('@') + 1);
  const port = /^(?:\[[^\]]*\]|[^:]*):(\d{1,5})$/.exec(authority);
  const host = normalizeHost(authority);
  if (!host) return null;
  return { scheme, host, port: port ? Number(port[1]) : scheme === 'https' ? 443 : 80, path: collapseDots(m[3] || '/') };
}

/** An absolute, protocol-relative or relative URL, resolved against the page where there is one. */
function parseUrl(raw) {
  let text = String(raw).trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    const page = globalThis.location;
    if (!page || !/^https?:$/.test(page.protocol)) return null;
    if (text.startsWith('//')) text = page.protocol + text;
    else if (text.startsWith('/')) text = page.protocol + '//' + page.host + text;
    else {
      const path = text.split(/[?#]/)[0];
      const base = page.pathname || '/';
      text = page.protocol + '//' + page.host + (path ? base.slice(0, base.lastIndexOf('/') + 1) + path : base);
    }
  }
  return splitUrl(text);
}

/** Absolute URL or path, with or without a query, to a normalized path. */
export function normalizePath(raw, options = {}) {
  let path = typeof raw === 'string' ? raw : '';
  let host = options.host ? normalizeHost(options.host) : '';
  if (ABSOLUTE_URL.test(path)) {
    const url = splitUrl(path);
    if (url) {
      host = url.host;
      path = url.path;
    } else path = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
  }
  return normalizeSegments(path, host || undefined, options);
}

/** A parameter is code ("userId"); one named like a key or an id is data that ended up in a template. */
function isSecretName(segment) {
  const name = segment.replace(/\.[a-z0-9]{2,5}$/, '').replace(/^[:*{[.]+|[\]}?*+]+$/g, '');
  return name.split(/[-_.]/).some(isOpaqueWord) || VENDOR_KEY.test(name) || (PREFIXED.test(name) && /\d/.test(name));
}

/** A route template: parameters are kept, literals shaped like ids are replaced. */
export function normalizeRoute(template) {
  if (typeof template !== 'string' || !template || template.length > MAX_ROUTE_LENGTH) return undefined;
  if (CONTROL.test(template) || /\s/.test(template) || template.includes('@') || ABSOLUTE_URL.test(template)) return undefined;
  const cut = template
    .replace(/\(\.:format\)$/, '')
    .replace(/#.*$/, '')
    .replace(/\?(?!\/|$)[\s\S]*$/, '');
  const segments = [];
  for (let raw of cut.split('/')) {
    if (!raw || /^\(.*\)$/.test(raw)) continue;
    raw = raw.replace(/^(:[A-Za-z0-9_]+)\(.*\)([?*+]?)$/, '$1$2');
    if (PARAM_SEGMENT.test(raw)) segments.push(isSecretName(raw) ? ':id' : raw);
    else {
      const literal = raw.replace(/\?$/, '');
      if (!literal) continue;
      if (PLACEHOLDER.test(literal)) segments.push(literal);
      else if (literal.length > MAX_SEGMENT_LENGTH || !SAFE_SEGMENT.test(literal)) segments.push(':id');
      else segments.push(identifierShape(literal) || literal);
    }
    if (segments.length >= MAX_SEGMENTS) break;
  }
  return '/' + segments.join('/');
}

/** Path prefixes matched on segment boundaries, so "/api/live" does not swallow "/api/liveness". */
const hasPrefix = (path, prefixes) => prefixes.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(p + '/')));

const loopback = (host) => (host === '127.0.0.1' || host === '::1' ? 'localhost' : host);
const sameOrigin = (a, b) => a.scheme === b.scheme && loopback(a.host) === loopback(b.host) && a.port === b.port;
const clock = () => (globalThis.performance && globalThis.performance.now ? globalThis.performance.now() : Date.now());
const randomHex = () => Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, '0');

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

function createClient(settings, runtime) {
  const originalFetch = globalThis.fetch;
  if (typeof originalFetch !== 'function') return null;

  let endpoint = String(settings.url || DEFAULT_URL).replace(/\/+$/, '');
  if (!/\/ingest$/.test(endpoint)) endpoint += INGEST_PATH;
  const collector = parseUrl(endpoint);
  if (!collector) return null;
  const page = globalThis.location ? parseUrl('/') : null;
  const extraIgnore = Array.isArray(settings.ignore) ? settings.ignore.filter((p) => typeof p === 'string' && p) : [];
  const ignored = IGNORED_PATHS.concat(extraIgnore);

  const instance = randomHex() + randomHex();
  const startedAt = new Date().toISOString();
  const source = { collector: 'web', service: settings.service, instance, runtime };
  const sees = new Set(['http-out']);
  const flushMs = settings.flushMs > 0 ? settings.flushMs : FLUSH_MS;

  let active = true;
  let depth = 0; // above 0 inside fetch (or our own send): an XHR made there is the same call
  let queue = [];
  let dropped = 0;
  let lossyUntil = 0;
  let pending = null;
  let inflight = false;
  let failures = 0;
  let retryAt = 0;
  let lastSend = 0;
  let sequence = 0;
  let lastRoute;
  let manualRoutes = false;

  function push(event) {
    if (!active) return;
    queue.push(event);
    if (queue.length > QUEUE) {
      queue.shift();
      dropped++;
      lossyUntil = Date.now() + HEARTBEAT_MS;
    }
    if (queue.length >= BATCH) tick();
  }

  // ----- sending

  function take() {
    let bytes = 0;
    let n = 0;
    while (n < queue.length && n < BATCH) {
      bytes += JSON.stringify(queue[n]).length + 1;
      if (n > 0 && bytes > MAX_BYTES - 1000) break;
      n++;
    }
    const batch = { batchId: 'web-' + instance + '-' + ++sequence, events: queue.splice(0, n), dropped };
    dropped = 0;
    return batch;
  }

  function body(batch) {
    const envelope = {
      v: 1,
      sentAt: new Date().toISOString(),
      batchId: batch.batchId,
      reporter: {
        collector: 'web',
        service: source.service,
        instance,
        runtime,
        sees: Array.from(sees),
        completeness: Date.now() < lossyUntil ? 'lower-bound' : 'exact',
        intervalMs: HEARTBEAT_MS,
        startedAt,
      },
      events: batch.events,
    };
    if (batch.dropped) envelope.dropped = batch.dropped;
    return JSON.stringify(envelope);
  }

  function post(text, keepalive) {
    const headers = { 'content-type': 'application/json' };
    if (settings.token) headers[TOKEN_HEADER] = settings.token;
    depth++;
    try {
      return Promise.resolve(originalFetch.call(globalThis, endpoint, { method: 'POST', headers, body: text, keepalive, credentials: 'omit' }));
    } catch (error) {
      return Promise.reject(error);
    } finally {
      depth--;
    }
  }

  function failed() {
    failures++;
    retryAt = Date.now() + Math.min(MAX_BACKOFF_MS, flushMs * 2 ** Math.min(failures, 6));
  }

  function tick() {
    if (!active || inflight || Date.now() < retryAt) return;
    if (!pending || (!pending.events.length && queue.length)) {
      if (!queue.length && Date.now() - lastSend < HEARTBEAT_MS) return;
      pending = take();
    }
    const batch = pending;
    inflight = true;
    post(body(batch), false).then(
      (response) => {
        inflight = false;
        lastSend = Date.now();
        // A refused batch (bad token, too big) would be refused again: give it up.
        if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
          failures = 0;
          retryAt = 0;
          if (pending === batch) pending = null;
          if (queue.length >= BATCH) tick();
        } else failed();
      },
      () => {
        inflight = false;
        lastSend = Date.now();
        failed();
      },
    );
  }

  /** Leaving the page: hand what is left to the browser. The collector drops a batch it already has. */
  function flush() {
    if (!active) return;
    let budget = MAX_BYTES;
    let batch = pending || (queue.length ? take() : null);
    while (batch) {
      const text = body(batch);
      if (text.length > budget) break;
      budget -= text.length;
      post(text, true).then(
        () => {},
        () => {},
      );
      if (pending === batch) pending = null;
      batch = queue.length ? take() : null;
    }
    if (batch) pending = batch;
  }

  // ----- requests

  function describe(method, raw) {
    const url = parseUrl(raw);
    if (!url) return null;
    if (sameOrigin(url, collector) && (url.path === collector.path || !page || !sameOrigin(collector, page))) return null;
    const path = normalizeSegments(url.path, url.host, {});
    if (hasPrefix(url.path, ignored) || hasPrefix(path, extraIgnore)) return null;
    if (page && sameOrigin(url, page) && hasPrefix(url.path, DEV_PATHS)) return null;
    if (runtime === 'mobile' && METRO_PORTS.includes(url.port) && (hasPrefix(url.path, METRO_PATHS) || /\.(bundle|map)$/.test(url.path))) return null;
    const verb = String(method || 'GET').toUpperCase();
    return {
      ts: new Date().toISOString(),
      start: clock(),
      method: /^[A-Z]{1,16}$/.test(verb) ? verb : undefined,
      scheme: url.scheme,
      host: url.host,
      port: url.port,
      path,
    };
  }

  function finish(info, status, error) {
    const event = {
      ts: info.ts,
      source,
      kind: 'http-out',
      scheme: info.scheme,
      host: info.host,
      port: info.port,
      path: info.path,
      durationMs: Math.max(0, Math.round((clock() - info.start) * 100) / 100),
      ok: !error && !(status >= 400),
      count: 1,
    };
    if (info.method) event.method = info.method;
    if (status >= 100 && status <= 599) event.status = status;
    if (error) event.error = error;
    push(event);
  }

  const safely = (fn) => {
    try {
      fn();
    } catch {
      /* never disturb the app */
    }
  };

  function layFetch(input, init) {
    let info = null;
    if (active && depth === 0) {
      safely(() => {
        const request = input && typeof input === 'object' && typeof input.url === 'string';
        info = describe((init && init.method) || (request && input.method), request ? input.url : input);
      });
    }
    let result;
    depth++;
    try {
      result = originalFetch.apply(this === undefined ? globalThis : this, arguments);
    } finally {
      depth--;
    }
    if (!info) return result;
    return result.then(
      (response) => {
        safely(() => finish(info, response.status));
        return response;
      },
      (error) => {
        const name = error && error.name;
        safely(() => finish(info, undefined, name === 'AbortError' || name === 'TimeoutError' ? name : 'NetworkError'));
        throw error;
      },
    );
  }
  globalThis.fetch = layFetch;

  const restore = [
    () => {
      if (globalThis.fetch === layFetch) globalThis.fetch = originalFetch;
    },
  ];

  // ----- XMLHttpRequest

  const proto = typeof globalThis.XMLHttpRequest === 'function' ? globalThis.XMLHttpRequest.prototype : undefined;
  if (proto && typeof proto.open === 'function' && typeof proto.send === 'function') {
    const { open, send } = proto;
    const opened = new WeakMap();

    const watch = (xhr, info) => {
      let done = false;
      let failure = 'NetworkError';
      const listeners = {
        // Headers have arrived.
        readystatechange: () => {
          if (xhr.readyState >= 2 && xhr.status > 0) settle(xhr.status);
        },
        abort: () => {
          failure = 'AbortError';
        },
        timeout: () => {
          failure = 'TimeoutError';
        },
        loadend: () => (xhr.status > 0 ? settle(xhr.status) : settle(undefined, failure)),
      };
      function settle(status, error) {
        if (done) return;
        done = true;
        for (const name of Object.keys(listeners)) xhr.removeEventListener(name, listeners[name]);
        safely(() => finish(info, status, error));
      }
      for (const name of Object.keys(listeners)) xhr.addEventListener(name, listeners[name]);
    };

    const layOpen = function (method, url) {
      if (active && depth === 0) opened.set(this, [method, url]);
      else opened.delete(this);
      return open.apply(this, arguments);
    };
    const laySend = function () {
      const call = active && depth === 0 ? opened.get(this) : undefined;
      if (call) {
        safely(() => {
          const info = describe(call[0], call[1]);
          if (info) watch(this, info);
        });
      }
      return send.apply(this, arguments);
    };
    proto.open = layOpen;
    proto.send = laySend;
    restore.push(() => {
      if (proto.open === layOpen) proto.open = open;
      if (proto.send === laySend) proto.send = send;
    });
  }

  // ----- navigation

  function screen(event, route) {
    sees.add('navigation');
    if (route === lastRoute) return;
    if (lastRoute !== undefined) event.attrs = { from: lastRoute };
    lastRoute = route;
    push(event);
  }

  function navigate(route) {
    const template = normalizeRoute(route);
    if (!template) return;
    manualRoutes = true; // the app names its screens: stop guessing them from the URL
    screen({ ts: new Date().toISOString(), source, kind: 'navigation', route: template, ok: true, count: 1 }, template);
  }

  const history = globalThis.history;
  if (runtime === 'browser' && settings.captureNavigation !== false && globalThis.location && history && typeof history.pushState === 'function') {
    const changed = () => {
      if (!active || manualRoutes) return;
      safely(() => {
        const path = normalizeSegments(String(globalThis.location.pathname || '/'), undefined, {});
        screen({ ts: new Date().toISOString(), source, kind: 'navigation', path, ok: true, count: 1 }, path);
      });
    };
    for (const name of ['pushState', 'replaceState']) {
      const original = history[name];
      if (typeof original !== 'function') continue;
      const wrapper = function () {
        const result = original.apply(this, arguments);
        changed();
        return result;
      };
      history[name] = wrapper;
      restore.push(() => {
        if (history[name] === wrapper) history[name] = original;
      });
    }
    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('popstate', changed);
      restore.push(() => globalThis.removeEventListener('popstate', changed));
    }
    changed();
  }

  // ----- lifecycle

  const doc = globalThis.document;
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', flush);
    restore.push(() => globalThis.removeEventListener('pagehide', flush));
  }
  if (doc && typeof doc.addEventListener === 'function') {
    const hidden = () => {
      if (doc.visibilityState === 'hidden') flush();
    };
    doc.addEventListener('visibilitychange', hidden);
    restore.push(() => doc.removeEventListener('visibilitychange', hidden));
  }

  const timer = setInterval(tick, flushMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  // Announce the reporter at once, so a quiet app still counts as watched.
  const first = setTimeout(tick, 0);
  if (first && typeof first.unref === 'function') first.unref();

  const client = {
    navigate,
    uninstall() {
      if (!active) return;
      flush();
      active = false;
      clearInterval(timer);
      clearTimeout(first);
      for (const undo of restore) safely(undo);
      if (globalThis[KEY] === client) delete globalThis[KEY];
    },
  };
  return client;
}

/**
 * Start recording. Returns a function that stops it. Installing again replaces the previous install, so
 * hot reloading never stacks patches. Does nothing while server rendering (use lay-map/register there).
 */
export function installLay(options) {
  const settings = options || {};
  const reactNative = !!(globalThis.navigator && globalThis.navigator.product === 'ReactNative');
  const runtime = settings.runtime || (reactNative ? 'mobile' : 'browser');
  if (runtime !== 'mobile' && (typeof globalThis.window === 'undefined' || typeof globalThis.document === 'undefined')) return () => {};
  if (typeof settings.service !== 'string' || !settings.service) {
    console.warn('[lay] installLay needs a service name');
    return () => {};
  }
  try {
    if (globalThis[KEY]) globalThis[KEY].uninstall();
    const client = createClient(settings, runtime);
    if (!client) return () => {};
    globalThis[KEY] = client;
    return client.uninstall;
  } catch {
    return () => {};
  }
}

/**
 * A screen change, as a route template ("/orders/[id]"), for routers that expose one. The previous route
 * is remembered and sent with it.
 */
export function recordNavigation(route) {
  try {
    if (globalThis[KEY]) globalThis[KEY].navigate(route);
  } catch {
    /* never disturb the app */
  }
}
