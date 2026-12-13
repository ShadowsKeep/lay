// lay-map/vite: adds lay's web client to a Vite (or Astro) dev server, with no change to the app's source.
//
//   // vite.config.ts                                 // astro.config.mjs
//   plugins: [layVite({ service: 'web' })]            vite: { plugins: [layVite({ service: 'site' })] }
//
// apply: 'serve' keeps it out of every build. The browser posts to its own origin ("/__lay/ingest") and the
// dev server forwards that to the collector, so no CORS setup is needed and a token never reaches the page.

import { readFileSync } from 'node:fs';

const CLIENT = '__lay/client.js';
const INGEST = '__lay/ingest';
const MARKER = 'data-lay-live';
const DEFAULT_URL = 'http://127.0.0.1:4777';
const INGEST_PATH = '/api/live/ingest';
const MAX_BODY = 1_048_576;
const FORWARD_TIMEOUT_MS = 2000;
/** Stop looking for <head> after this much of a page. */
const MAX_SCAN = 65536;

function reply(res, status, text = '') {
  res.statusCode = status;
  res.setHeader('content-type', 'text/plain');
  res.end(text);
}

/** Forward one envelope. Only same-origin pages may use the dev server's way to the collector. */
function proxy(req, res, endpoint, token) {
  if (req.method !== 'POST') return reply(res, 405);
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reply(res, 415);
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let host;
    try {
      host = new URL(origin).host;
    } catch {
      host = undefined;
    }
    if (host !== (req.headers.host || req.headers[':authority'])) return reply(res, 403);
  }
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  });
  req.on('end', async () => {
    if (size > MAX_BODY) return reply(res, 413);
    const headers = { 'content-type': 'application/json' };
    if (token) headers['x-lay-token'] = token;
    try {
      const upstream = await fetch(endpoint, { method: 'POST', headers, body: Buffer.concat(chunks), signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS) });
      await upstream.arrayBuffer();
      reply(res, upstream.status);
    } catch {
      reply(res, 502, 'the lay collector is not reachable');
    }
  });
  req.on('error', () => {});
}

/**
 * Add the script to HTML a framework renders itself (Astro never calls transformIndexHtml), buffering only
 * until <head> has been seen so streamed pages keep streaming.
 */
function injectIntoHtml(res, tag) {
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  const writeHead = res.writeHead.bind(res);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true }); // the bytes must come out unchanged
  let scanning; // undefined until the first chunk
  let buffered = '';

  const isHtml = () => {
    const type = String(res.getHeader('content-type') || '');
    return /text\/html/i.test(type) && !/charset=(?!"?utf-?8)/i.test(type) && !res.getHeader('content-encoding');
  };
  const text = (chunk, encoding) => (typeof chunk === 'string' ? Buffer.from(chunk, encoding || 'utf8') : chunk);
  const take = (chunk, encoding) => {
    buffered += decoder.decode(text(chunk, encoding), { stream: true });
  };
  const decide = () => {
    if (scanning === undefined) {
      // A length already on the wire cannot be changed, so such a response is left alone.
      scanning = isHtml() && !(res.headersSent && res.getHeader('content-length'));
      if (scanning && !res.headersSent) res.removeHeader('content-length');
    }
    return scanning;
  };
  /** The text to send now, or null to keep buffering. */
  const inject = (final) => {
    const head = /<head(\s[^>]*)?>/i.exec(buffered);
    if (!head && !final && buffered.length < MAX_SCAN) return null;
    scanning = false;
    let out = buffered;
    buffered = '';
    if (head && !out.includes(MARKER)) {
      const at = head.index + head[0].length;
      out = out.slice(0, at) + tag + out.slice(at);
    }
    return out;
  };

  res.writeHead = function (status, ...rest) {
    const message = typeof rest[0] === 'string' ? rest.shift() : undefined;
    const headers = rest[0];
    if (headers && !Array.isArray(headers)) {
      for (const [name, value] of Object.entries(headers)) if (value !== undefined) res.setHeader(name, value);
    }
    if (isHtml()) res.removeHeader('content-length');
    const extra = Array.isArray(headers) ? [headers] : [];
    return message === undefined ? writeHead(status, ...extra) : writeHead(status, message, ...extra);
  };

  res.write = function (chunk, encoding, callback) {
    if (typeof encoding === 'function') {
      callback = encoding;
      encoding = undefined;
    }
    if (!decide()) return write(chunk, encoding, callback);
    take(chunk, encoding);
    const out = inject(false);
    if (out !== null) return write(out, 'utf8', callback);
    if (callback) process.nextTick(callback);
    return true;
  };

  res.end = function (chunk, encoding, callback) {
    if (typeof chunk === 'function') {
      callback = chunk;
      chunk = undefined;
    } else if (typeof encoding === 'function') {
      callback = encoding;
      encoding = undefined;
    }
    if (!decide()) return end(chunk, encoding, callback);
    if (chunk !== undefined && chunk !== null) take(chunk, encoding);
    buffered += decoder.decode();
    return end(inject(true), 'utf8', callback);
  };
}

/** @param {import('./vite.d.ts').LayViteOptions} options */
export function layVite(options) {
  const settings = options || {};
  if (typeof settings.service !== 'string' || !settings.service) throw new Error('layVite needs a service name: layVite({ service: "web" })');
  let base = '/';
  let source;

  const clientSource = () => {
    source ??= readFileSync(new URL('./web.mjs', import.meta.url), 'utf8');
    const install = { service: settings.service, url: base + INGEST };
    for (const key of ['captureNavigation', 'flushMs', 'ignore']) if (settings[key] !== undefined) install[key] = settings[key];
    return `${source}\ninstallLay(${JSON.stringify(install)});\n`;
  };

  return {
    name: 'lay-live',
    apply: 'serve',

    configResolved(config) {
      try {
        base = new URL(config.base || '/', 'http://localhost').pathname;
      } catch {
        base = '/';
      }
      if (!base.endsWith('/')) base += '/';
    },

    configureServer(server) {
      let url = String(settings.url || process.env.LAY_URL || DEFAULT_URL).replace(/\/+$/, '');
      if (!url.endsWith('/ingest')) url += INGEST_PATH;
      const token = settings.token || process.env.LAY_TOKEN;

      server.middlewares.use((req, res, next) => {
        const path = String(req.url || '').split('?')[0];
        if (path.endsWith(`/${CLIENT}`)) {
          res.setHeader('content-type', 'text/javascript; charset=utf-8');
          res.setHeader('cache-control', 'no-cache');
          return res.end(clientSource());
        }
        if (path.endsWith(`/${INGEST}`)) return proxy(req, res, url, token);
        if (req.method === 'GET' && /text\/html/i.test(req.headers.accept || '')) {
          injectIntoHtml(res, `<script type="module" src="${base}${CLIENT}" ${MARKER}></script>`);
        }
        next();
      });
    },

    transformIndexHtml() {
      return [{ tag: 'script', attrs: { type: 'module', src: base + CLIENT, [MARKER]: true }, injectTo: 'head-prepend' }];
    },
  };
}

export default layVite;
