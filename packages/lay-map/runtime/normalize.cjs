'use strict';
// Privacy normalization for the Node preload: a CommonJS mirror of lay's src/live/normalize.ts
// (contract: src/live/types.ts, section 2). It runs in your process, before anything leaves it; the
// collector runs the same rules again. Keep the two in step: test/live-collectors-normalize.test.ts.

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
const SAFE_ERROR = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const CALLER_USER_AGENTS = [
  [/^Stripe\//i, 'stripe'],
  [/shippo/i, 'shippo'],
  [/^GitHub-Hookshot\//i, 'github'],
  [/^Svix-Webhooks\//i, 'svix'],
  [/^Shopify-Captain-Hook/i, 'shopify'],
  [/^Slack(bot)?\b/i, 'slack'],
  [/^TwilioProxy\//i, 'twilio'],
  [/^intercom-parsley/i, 'intercom'],
  [/^Zoom\b/i, 'zoom'],
  [/^SendGrid/i, 'sendgrid'],
  [/^curl\//i, 'cli'],
  [/bot\b|crawler|spider/i, 'bot'],
  [/^Mozilla\//, 'browser'],
];
/** Dev-server and collector noise (contract: DEFAULT_IGNORED_PATHS). */
const DEFAULT_IGNORED_PATHS = ['/__lay', '/api/live', '/v1/traces', '/_next/', '/@vite/', '/@fs/', '/node_modules/', '/_expo/', '/favicon.ico'];

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;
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

/** Lowercase host name without userinfo, port, brackets or trailing dot. "" when it is not a host. */
function normalizeHost(host) {
  if (typeof host !== 'string') return '';
  let h = host.trim().toLowerCase();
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
  for (const [pattern, n] of Object.entries(table)) {
    const lower = pattern.toLowerCase();
    const hit = lower.startsWith('*.') ? host.endsWith(lower.slice(1)) : host === lower;
    if (hit && (keep === undefined || n < keep)) keep = n;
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

  // Secret markers: what follows "webhook", "token", "reset"... is likely the secret itself.
  let armed = false;
  segments = segments.map((s) => {
    const secret =
      armed && !s.startsWith(':') && !keep.has(s) && !/^v\d+$/i.test(s) && ((s.length >= 16 && !/[-_.]/.test(s)) || (/\d/.test(s) && s.length >= 6));
    armed = armed || SECRET_MARKER.test(s);
    return secret ? ':id' : s;
  });

  // Identity collections: what follows "users", "customers"... names a person or account.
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

/** Absolute URL or path (with or without a query) => { scheme?, host?, port?, path }. */
function normalizeTarget(raw, options = {}) {
  let path = typeof raw === 'string' ? raw : '';
  const target = { path: '/' };
  if (ABSOLUTE_URL.test(path)) {
    let url;
    try {
      url = new URL(path);
    } catch {
      url = undefined;
    }
    if (url) {
      target.scheme = url.protocol.slice(0, -1).toLowerCase();
      const host = normalizeHost(url.hostname);
      if (host) target.host = host;
      if (url.port) target.port = Number(url.port);
      path = url.pathname;
    } else {
      // Unparseable: drop the authority (it may carry credentials) and keep the path.
      path = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
    }
  }
  const host = target.host || (options.host ? normalizeHost(options.host) : '');
  target.path = normalizeSegments(path, host || undefined, options);
  return target;
}

function normalizePath(raw, options) {
  return normalizeTarget(raw, options).path;
}

/** A parameter is code ("userId"); one named like a key or an id is data that ended up in a template. */
function isSecretName(segment) {
  const name = segment.replace(/\.[a-z0-9]{2,5}$/, '').replace(/^[:*{[.]+|[\]}?*+]+$/g, '');
  return name.split(/[-_.]/).some(isOpaqueWord) || VENDOR_KEY.test(name) || (PREFIXED.test(name) && /\d/.test(name));
}

/** A route TEMPLATE from a trusted source. Parameters are kept; literals shaped like ids are replaced. */
function normalizeRoute(template) {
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

/** An error code or class name only. Never a message. */
/** An error code or class name, and not a key or token that happens to have the same alphabet. */
// Codes become object keys downstream: "constructor" and friends would corrupt the counts.
const isErrorCode = (value) =>
  typeof value === 'string' && SAFE_ERROR.test(value) && !(value in Object.prototype) && identifierShape(value) === undefined;

function scrubError(error) {
  if (error === undefined || error === null) return undefined;
  if (typeof error === 'string') return isErrorCode(error) ? error : 'error';
  if (typeof error === 'object') {
    const { code, name } = error;
    if (isErrorCode(code)) return code;
    if (isErrorCode(name)) return name;
  }
  return 'error';
}

/** Reduce a User-Agent to a sender id. The string is then discarded. */
function callerFromUserAgent(ua) {
  if (typeof ua !== 'string' || !ua) return undefined;
  for (const [pattern, id] of CALLER_USER_AGENTS) if (pattern.test(ua)) return id;
  return undefined;
}

/** Path prefixes matched on segment boundaries, so "/api/live" does not swallow "/api/liveness". */
function isIgnoredPath(path, prefixes = DEFAULT_IGNORED_PATHS) {
  return prefixes.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(p + '/')));
}

module.exports = {
  DEFAULT_IGNORED_PATHS,
  CAPABILITY_HOSTS,
  normalizeHost,
  normalizeTarget,
  normalizePath,
  normalizeRoute,
  scrubError,
  callerFromUserAgent,
  isIgnoredPath,
};
