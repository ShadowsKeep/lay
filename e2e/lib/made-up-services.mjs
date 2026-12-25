/**
 * OSV, Packagist and CISA, made up, in place of `fetch`: node --import this file. Nothing goes online. What they
 * know is read from the file DEMO_WORLD at every question, and every question is written down beside it.
 *
 *   { "records": { "GHSA-demo-aaaa-0001": { "name": "demo-router", "title": "…", "severity": "HIGH", "fixed": "2.1.4", "aliases": [] } },
 *     "exploited": ["CVE-2026-0001"], "down": ["osv"], "slow": 300 }
 */
import { appendFileSync, readFileSync } from 'node:fs';

const file = process.env.DEMO_WORLD;
const json = (value) => new Response(JSON.stringify(value));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const record = (id, { name, ecosystem = 'npm', title, severity, fixed, aliases = [] }) => ({
  id,
  modified: '2026-12-01T00:00:00Z',
  aliases,
  summary: title,
  affected: [{ package: { ecosystem, name }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, ...(fixed ? [{ fixed }] : [])] }] }],
  ...(severity && { database_specific: { severity } }),
});

const numbers = (version) => version.split('.').map(Number);
const isBefore = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at] < y[at];
};
const affects = ({ name, ecosystem = 'npm', fixed }, q) => name === q.package.name && ecosystem === q.package.ecosystem && (!fixed || isBefore(q.version, fixed));

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const { records = {}, exploited = [], down = [], slow = 0 } = JSON.parse(readFileSync(file, 'utf8'));
  appendFileSync(`${file}.asked`, `${JSON.stringify({ url, body: init.body })}\n`);
  if (slow) await wait(slow);
  const answers = (who) => {
    if (down.includes(who)) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  };
  if (url === 'https://api.osv.dev/v1/querybatch') {
    answers('osv');
    return json({
      results: JSON.parse(init.body).queries.map((q) => {
        const ids = Object.keys(records).filter((id) => affects(records[id], q));
        return ids.length ? { vulns: ids.map((id) => ({ id, modified: '2026-12-01T00:00:00Z' })) } : {};
      }),
    });
  }
  if (url.startsWith('https://api.osv.dev/v1/vulns/')) {
    answers('osv');
    const id = url.split('/').pop();
    return records[id] ? json(record(id, records[id])) : new Response('', { status: 404 });
  }
  if (url === 'https://packagist.org/api/security-advisories/') {
    answers('packagist');
    return json({ advisories: [] });
  }
  if (url === 'https://repo.packagist.org/lists/all/summary.json') {
    answers('packagist');
    return json({ filter: { malware: { 'made-up/filler': '*' } } });
  }
  if (url.startsWith('https://www.cisa.gov/')) {
    answers('cisa');
    const list = ['CVE-1999-0001', ...exploited];
    return json({ dateReleased: '2026-12-23T18:00:00Z', count: list.length, vulnerabilities: list.map((cveID) => ({ cveID, dateAdded: '2026-12-01' })) });
  }
  throw new Error(`nobody should ask ${url}`);
};
