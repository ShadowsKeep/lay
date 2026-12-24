/** The only code of lay that contacts a server on its own. The server here is a local one. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo, getDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADDRESSES, DownloadError, fetchText, type Fetch } from '../src/security/net.js';
import { VERSION } from '../src/version.js';

let server: Server;
let answer: (req: IncomingMessage, res: ServerResponse) => void;
let seen: Array<{ method: string; headers: IncomingMessage['headers']; body: string }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      seen.push({ method: req.method!, headers: req.headers, body });
      answer(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  seen = [];
});

/** The real fetch, sent to the local server whatever the host. */
const local: Fetch = (input, init) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${new URL(String(input)).pathname}`, init);
const URL_ = 'https://lists.example.invalid/all.zip';

async function refused(run: Promise<unknown>, why: RegExp): Promise<void> {
  const err = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DownloadError);
  expect((err as Error).message).toMatch(why);
  expect((err as Error).message).toMatch(/^lists\.example\.invalid /);
}

describe('the addresses', () => {
  it('are all https, on the hosts of the four services', () => {
    const all = Object.values(ADDRESSES).map((a) => (typeof a === 'string' ? a : a('GHSA-aaaa-bbbb-cccc')));
    expect(all.every((a) => a.startsWith('https://'))).toBe(true);
    expect([...new Set(all.map((a) => new URL(a).host))].sort()).toEqual(['api.osv.dev', 'packagist.org', 'repo.packagist.org', 'www.cisa.gov']);
  });

  it('of one record are made only from something that looks like a number', () => {
    expect(ADDRESSES.osvRecord('MAL-2026-3637')).toBe('https://api.osv.dev/v1/vulns/MAL-2026-3637');
    for (const id of ['../x', 'a/b', 'a?b', 'a#b', '', 'a b', '%2e%2e']) expect(() => ADDRESSES.osvRecord(id)).toThrow(/number/);
  });
});

describe('a request', () => {
  const ask = (rest: object = {}) => fetchText(URL_, { fetch: local, maxBytes: 1_000_000, idleMs: 300, retryMs: 0, ...rest });

  it('tells the server only that it is lay', async () => {
    answer = (_req, res) => res.end('x');
    await ask();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'GET', body: '' });
    expect(seen[0].headers['user-agent']).toBe(`lay/${VERSION}`);
    expect(Object.keys(seen[0].headers).sort()).toEqual(['accept', 'accept-encoding', 'accept-language', 'connection', 'host', 'sec-fetch-mode', 'user-agent']);
  });

  it('carries a body as JSON or as a form', async () => {
    answer = (_req, res) => res.end('x');
    await ask({ body: { json: { a: ['é'] } } });
    await ask({ body: { form: [['packages[]', 'acme/a&b'], ['packages[]', 'c']] } });
    expect(seen.map((s) => [s.method, s.headers['content-type'], s.body])).toEqual([
      ['POST', 'application/json', '{"a":["é"]}'],
      ['POST', 'application/x-www-form-urlencoded', 'packages%5B%5D=acme%2Fa%26b&packages%5B%5D=c'],
    ]);
  });

  const twice = 2;
  it.each<[string, RegExp, number, (q: IncomingMessage, r: ServerResponse) => void]>([
    ['a redirect', /redirect/, twice, (_q, r) => r.writeHead(302, { location: 'https://example.invalid/' }).end()],
    ['a server in trouble', /answered 503/, twice, (_q, r) => r.writeHead(503).end('later')],
    ['too many requests', /answered 429/, twice, (_q, r) => r.writeHead(429).end('later')],
    ['another status', /answered 400/, 1, (_q, r) => r.writeHead(400).end('no')],
    ['more than it may be', /larger than/, 1, (_q, r) => r.end(Buffer.alloc(2_000_000))],
    ['a connection that breaks', /stopped|reached/, twice, (_q, r) => {
      r.writeHead(200, { 'content-length': '1000' });
      r.write('half', () => r.destroy());
    }],
    ['a server that stops sending', /stopped sending/, twice, (_q, r) => void r.writeHead(200).write('half')],
    ['a server that never answers', /stopped sending/, twice, () => undefined],
  ])('fails after %s, and is tried again only where that can help', async (_what, why, times, how) => {
    answer = how;
    await refused(ask(), why);
    expect(seen).toHaveLength(times);
  });

  it('that works the second time is a request that worked', async () => {
    answer = (_req, res) => (seen.length === 1 ? res.destroy() : res.end('here'));
    expect(await ask({ body: { json: 1 } })).toEqual({ text: 'here' });
    expect(seen.map((s) => s.body)).toEqual(['1', '1']);
  });

  it('keeps going as long as something arrives', async () => {
    answer = (_req, res) => {
      let left = 6;
      const timer = setInterval(() => (left-- > 0 ? res.write('x') : (clearInterval(timer), res.end())), 100);
    };
    expect(await ask({ idleMs: 400 })).toEqual({ text: 'xxxxxx' });
  });

  it('waits longer for a connection than Node.js does: a quarter of a second is too short for a far server', async () => {
    answer = (_req, res) => res.end('x');
    await ask();
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBeGreaterThanOrEqual(2000);
  });
});

describe('downloading a text', () => {
  it('gives the text and what the server calls this version of it', async () => {
    answer = (_req, res) => res.writeHead(200, { etag: '"one"', 'last-modified': 'Thu, 24 Dec 2026 08:00:00 GMT' }).end('{"é":1}');
    expect(await fetchText(URL_, { fetch: local, maxBytes: 100, retryMs: 0 })).toEqual({ text: '{"é":1}', etag: '"one"' });
    expect(seen[0].headers).not.toHaveProperty('if-none-match');
  });

  it('asks whether that version changed, and believes the server when it did not', async () => {
    answer = (_req, res) => res.writeHead(304).end();
    expect(await fetchText(URL_, { fetch: local, maxBytes: 100, retryMs: 0, etag: '"one"' })).toBe('unchanged');
    expect(seen[0].headers).toMatchObject({ 'if-none-match': '"one"' });
  });

  it('does not take "unchanged" for an answer when it did not ask', async () => {
    answer = (_req, res) => res.writeHead(304).end();
    await refused(fetchText(URL_, { fetch: local, maxBytes: 100, retryMs: 0 }), /answered 304/);
  });

  it('says which status it was, so that a missing record can be told apart', async () => {
    answer = (_req, res) => res.writeHead(404).end();
    await expect(fetchText(URL_, { fetch: local, maxBytes: 100, retryMs: 0 })).rejects.toMatchObject({ status: 404 });
  });

  it('stops at its limit', async () => {
    answer = (_req, res) => res.end('x'.repeat(101));
    await refused(fetchText(URL_, { fetch: local, maxBytes: 100, retryMs: 0 }), /larger than/);
  });
});
