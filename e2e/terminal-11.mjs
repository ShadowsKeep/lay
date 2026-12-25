/** lay security, with a stand-in for the services it asks. Nothing here goes online. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ends, place } from './terminal.mjs';

export const title = 'The command line: the security check';
export const start = place;

/** Answers as OSV and CISA do, writes down what it was asked, and lets nothing else out. */
const STAND_IN = `import { appendFileSync } from 'node:fs';
const json = (value) => new Response(JSON.stringify(value));
const record = { id: 'GHSA-demo', modified: '2026-12-01T00:00:00Z', aliases: ['CVE-2026-1111'], summary: 'Something about left-pad', affected: [{ package: { ecosystem: 'npm', name: 'left-pad' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.3.0' }] }] }], database_specific: { severity: 'HIGH' } };
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  appendFileSync(process.env.DEMO_ASKED, JSON.stringify({ url, body: init.body }) + '\\n');
  if (process.env.DEMO_DOWN) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  if (url === 'https://api.osv.dev/v1/querybatch') return json({ results: JSON.parse(init.body).queries.map((q) => (q.package.name === 'left-pad' && q.version === '1.0.0' ? { vulns: [{ id: record.id, modified: record.modified }] } : {})) });
  if (url === 'https://api.osv.dev/v1/vulns/GHSA-demo') return json(record);
  if (url.startsWith('https://www.cisa.gov/')) return json({ dateReleased: '2026-12-23T18:00:00Z', count: 1, vulnerabilities: [{ cveID: 'CVE-1999-0001', dateAdded: '2026-12-01' }] });
  throw new Error('nobody should ask ' + url);
};
`;
const locked = (names) => ({ name: 'shop', lockfileVersion: 3, packages: { '': { name: 'shop' }, ...Object.fromEntries(names.map((n) => [`node_modules/${n}`, { version: '1.0.0', resolved: `https://registry.npmjs.org/${n}/-/x-1.0.0.tgz` }])) } });
/** A project with a lockfile, and `lay security` on it: safe(...args) → { code, out, err, asked }. */
export const shop = (t, name, { names = ['left-pad', 'right-pad'], files = {}, env = {} } = {}) => {
  t.small(name, { 'package.json': { name: 'shop', dependencies: Object.fromEntries(names.map((n) => [n, '*'])) }, 'package-lock.json': locked(names), ...files });
  const standIn = pathToFileURL(t.put('stand-in.mjs', STAND_IN)).href;
  const log = t.at(`${name}.asked`);
  return async (...args) => {
    writeFileSync(log, '');
    const r = await t.lay(['security', name, ...args], { node: ['--import', standIn], env: { DEMO_ASKED: log, ...env } });
    return { ...r, asked: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
  };
};

export default function ({ group, check }) {
  group('Security check', () => {
    check('without a lockfile it says that nothing was checked, and ends with 2', async (_, t) => {
      t.small('no-lock', { 'package.json': { name: 'shop', dependencies: { 'left-pad': '*' } } });
      const { out } = ends(await t.lay(['security', 'no-lock']), 2);
      assert.match(out, /^No lockfile lay can read was found here, so nothing was checked\./);
      assert.match(out, /Projects without a lockfile: package\.json/);
    });
    check('without a terminal it sends nothing, says how to agree, and ends with 2', async (_, t) => {
      const r = ends(await shop(t, 'asks')(), 2);
      assert.equal(r.out, '');
      assert.equal(r.err, 'lay: nothing was sent: lay asks first, and there is no terminal here. To agree for this project, run: lay security asks --online on\n');
      assert.deepEqual(r.asked, []);
    });
    check('--online on says what goes to whom, sends names and versions only, and shows the finding with its fix', async (_, t) => {
      const r = ends(await shop(t, 'agrees')('--online', 'on'), 0);
      assert.match(r.err, /names and versions of 2 installed packages[\s\S]*OSV \(api\.osv\.dev\): 2 names with their versions[\s\S]*CISA/);
      assert.match(r.out, /high +left-pad 1\.0\.0 +-> 1\.3\.0 fixes it\n +Something about left-pad \(GHSA-demo, CVE-2026-1111\)\n +at package-lock\.json:\d+/);
      assert.ok(r.asked.length > 0);
      assert.doesNotMatch(JSON.stringify(r.asked), /shop|agrees|package\.json/);
    });
    check('--fail-on ends with 1 at that level or above, and with 0 below it', async (_, t) => {
      const safe = shop(t, 'gate');
      assert.match(ends(await safe('--online', 'on', '--fail-on', 'high'), 1).err, /1 finding at or above "high"/);
      ends(await safe('--fail-on', 'critical'), 0);
    });
    check('--online off takes the yes back and shows the last answer without asking', async (_, t) => {
      const safe = shop(t, 'takes-back');
      ends(await safe('--online', 'on'), 0);
      const off = ends(await safe('--online', 'off'), 0);
      assert.match(off.out, /left-pad 1\.0\.0/);
      const next = await safe();
      assert.deepEqual([off.asked, next.asked], [[], []]);
      assert.match(next.out, /left-pad 1\.0\.0/);
      assert.match(next.out, /Asking online is off for this project\.\n(?:.*\n)*To ask online again, run: lay security takes-back --online on\n/);
    });
    check('after --online off without an answer it does not send you to a command that does not ask', async (_, t) => {
      const safe = shop(t, 'never-asked');
      ends(await safe('--online', 'off'), 2);
      assert.doesNotMatch((await safe()).out, /To ask, run/);
    });
    check('--format json and md print the same finding, for a program and for a page', async (_, t) => {
      const safe = shop(t, 'formats');
      ends(await safe('--online', 'on'), 0);
      const report = ends(await safe('--online', 'off', '--format', 'json'), 0).json();
      assert.deepEqual([report.v, report.ran, report.totals.installed], [1, true, 2]);
      assert.match(JSON.stringify(report.groups), /left-pad/);
      assert.match(ends(await safe('--format', 'md'), 0).out, /^# Security check[\s\S]*\| high \| left-pad \| 1\.0\.0 \| 1\.3\.0 fixes it \|/);
    });
    check('--json is short for --format json, as in the other commands', async (_, t) => {
      t.small('no-lock-two', { 'package.json': { name: 'shop' } });
      assert.doesNotThrow((await t.lay(['security', 'no-lock-two', '--json'])).json);
    });
    check('a service that does not answer is named, and a check that must be complete then ends with 2', async (_, t) => {
      const r = await shop(t, 'down', { env: { DEMO_DOWN: '1' } })('--online', 'on', '--fail-on', 'high');
      assert.match(r.out, /OSV could not be asked: api\.osv\.dev could not be reached/);
      ends(r, 2);
    });
    check('neverSend keeps a name on this computer, and --accept-unchecked accepts it', async (_, t) => {
      const safe = shop(t, 'private', { names: ['left-pad', '@acme/own'], files: { 'lay.config.json': { security: { neverSend: ['@acme/*'] } } } });
      const r = await safe('--online', 'on', '--fail-on', 'critical');
      assert.doesNotMatch(JSON.stringify(r.asked), /acme/);
      assert.match(r.out, /NOT CHECKED[\s\S]*@acme\/own/);
      ends(r, 2);
      ends(await safe('--fail-on', 'critical', '--accept-unchecked', '@acme/own'), 0);
    });
    check('a package of a registry of your own is not sent, and is listed as not checked', async (_, t) => {
      const lock = locked(['left-pad']);
      lock.packages['node_modules/@acme/own'] = { version: '1.0.0', resolved: 'https://npm.example.com/@acme/own/-/own-1.0.0.tgz' };
      lock.packages['node_modules/from-git'] = { version: '1.0.0', resolved: 'git+ssh://git@example.com/demo/from-git.git#0123456789012345678901234567890123456789' };
      const r = await shop(t, 'own-registry', { names: ['left-pad', '@acme/own', 'from-git'], files: { 'package-lock.json': lock, '.npmrc': '@acme:registry=https://npm.example.com/\n//npm.example.com/:_authToken=secret-token\n' } })('--online', 'on');
      assert.doesNotMatch(JSON.stringify(r.asked), /acme|from-git|secret-token/);
      assert.match(r.out, /NOT CHECKED[\s\S]*@acme\/own/);
      assert.match(r.out, /NOT CHECKED[\s\S]*from-git/);
      assert.doesNotMatch(r.out + r.err, /secret-token/);
    });
    check('a mistake in the security settings sends nothing and ends with 2', async (_, t) => {
      for (const [name, text] of [['wrong-one', { security: { neversend: ['x'] } }], ['wrong-two', { neverSend: ['x'] }], ['wrong-three', '{ "security": ']]) {
        const r = ends(await shop(t, name, { files: { 'lay.config.json': text } })('--online', 'on'), 2);
        assert.match(r.err, /lay\.config\.json/, name);
        assert.deepEqual(r.asked, [], name);
      }
    });
    check('--out and --config are used, and --exclude leaves a lockfile out', async (_, t) => {
      const safe = shop(t, 'elsewhere', { files: { 'old/package.json': { name: 'old' }, 'old/package-lock.json': locked(['right-pad']) } });
      ends(await safe('--online', 'on', '--out', 'security-out', '--exclude', 'old'), 0);
      assert.ok(existsSync(t.at('security-out/security.json')));
      assert.match(ends(await safe('--config', 'not-here.json'), 2).err, /not-here\.json/);
      assert.match(ends(await safe('--out', 'elsewhere/out'), 2).err, /refused/);
    });
    check('wrong values are named with the right ones', async (_, t) => {
      const [online, format, fail] = await t.all([['security', '.', '--online', 'maybe'], ['security', '.', '--format', 'xml'], ['security', '.', '--fail-on', 'low']]);
      assert.match(ends(online, 2).err, /--online must be one of on, off \(got "maybe"\)/);
      assert.match(ends(format, 2).err, /--format must be one of text, md, json \(got "xml"\)/);
      assert.match(ends(fail, 2).err, /--fail-on must be one of malware, exploited, critical, high \(got "low"\)/);
    });
  });
}
