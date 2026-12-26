/** Security: what is known about the installed packages. The packages, the problems and the services are made up, and nothing goes online. */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sleep } from './lib/browser.mjs';
import { WORLD, lock } from './lib/made-up-packages.mjs';
import { CLI, serve } from './lib/start.mjs';
import { told } from './rest.mjs';

export const title = 'Security: known problems of installed packages';

const STAND_IN = pathToFileURL(path.join(import.meta.dirname, 'lib', 'made-up-services.mjs')).href;

/** A lay whose services are made up. `args`: for `lay serve`. */
export async function made(args = ['--watch']) {
  const place = mkdtempSync(path.join(tmpdir(), 'lay-world-'));
  const file = path.join(place, 'world.json');
  const env = { NODE_OPTIONS: `--import=${STAND_IN}`, DEMO_WORLD: file };
  writeFileSync(file, JSON.stringify(WORLD));
  const server = await serve({ folder: 'examples/system-demo', prepare: (at) => lock(at), args, env });
  const home = path.join(server.project, '..', 'home');
  const say = async (button, body) => {
    const res = await fetch(`${server.url}api/security${button}`, body && { method: 'POST', headers: { 'content-type': 'application/json', origin: server.url.slice(0, -1) }, body: JSON.stringify(body) });
    const answer = await res.json();
    assert.equal(res.status, 200, JSON.stringify(answer));
    return answer;
  };
  const files = () => readdirSync(path.join(home, 'projects'), { recursive: true }).filter((f) => /security[^\\/]*$/.test(f)).map((f) => path.join(home, 'projects', f));
  const t = {
    ...server,
    say,
    /** lay's own files about the check, by the end of their name. */
    file: (name) => files().find((f) => f.endsWith(name)),
    world: (change = {}) => writeFileSync(file, JSON.stringify({ ...WORLD, ...change })),
    /** What was sent, and to whom. */
    asked: () => (existsSync(`${file}.asked`) ? readFileSync(`${file}.asked`, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []),
    lock: (packages) => lock(server.project, packages),
    /** Until no check runs. */
    async rest() {
      for (let i = 0; i < 200; i++) {
        const answer = await say('');
        if (!answer.busy) return answer;
        await sleep(50);
      }
      throw new Error('the check does not end');
    },
    /** As if nobody had been here. `agreed`: with a yes and its first check. */
    async fresh({ agreed = true, packages = {}, world = {} } = {}) {
      await t.rest();
      t.lock(packages);
      t.world(world);
      for (const f of files()) rmSync(f);
      rmSync(path.join(server.project, 'lay.config.json'), { force: true });
      if (agreed) await say('/check', { yes: (await say('')).offer.mark });
      await t.rest();
      if (!agreed) rmSync(`${file}.asked`, { force: true });
    },
    /** The same project in a terminal. */
    terminal: (...args) => new Promise((done) => execFile(process.execPath, [CLI, 'security', server.project, ...args], { env: { ...process.env, ...env, LAY_HOME: home, LAY_NO_RESPAWN: '1' } }, (_, out, err) => done({ out, err }))),
    /** What an AI assistant gets for the same project. */
    async assistant() {
      const child = spawn(process.execPath, [CLI, 'mcp', '--root', server.project], { env: { ...process.env, ...env, LAY_HOME: home, LAY_NO_RESPAWN: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
      const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'demo', version: '1' } } });
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/call', params: { name: 'security', arguments: {} } });
      let out = '';
      try {
        for await (const part of child.stdout) {
          const answer = (out += part).split('\n').slice(0, -1).filter(Boolean).map((line) => JSON.parse(line)).find((a) => a.id === 2);
          if (answer) return JSON.parse(answer.result.content[0].text);
        }
        throw new Error(`no answer: ${out}`);
      } finally {
        child.kill();
      }
    },
    async stop() {
      await server.stop();
      rmSync(place, { recursive: true, force: true });
    },
  };
  return t;
}
export const start = () => made();

const HOME = '#tab=security';
const pageOf = (key) => `${HOME}&row=${key}`;
const ROUTER = 'npm/demo-router@2.1.0';
const active = (p) => p.text('[role=tab][aria-selected=true]');
const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
const page = async (p) => lines(await p.text('.sec-page')).join(' | ');
/** [title of the list, [rows]] of the side bar, each row on one line. */
export const side = (p) => p.js(() => [...document.querySelectorAll('.side-bar .side-pane')].map((s) => [s.querySelector('.side-pane-h').innerText.trim().replace(/\s+/g, ' '), [...s.querySelectorAll('.pack-row')].map((r) => r.innerText.trim().replace(/\s+/g, ' '))]));
const found = (p, text) => p.see(`.side-bar .pack-row .pack-name :: ${text}`);

export default function ({ group, check }) {
  group('The place', () => {
    check('its icon opens the overview; before a check it has no number, and nothing was sent', async (p, t) => {
      await t.fresh({ agreed: false });
      await p.goto('#tab=system');
      assert.equal(await p.attr('.icon-item[aria-label^=Security]', 'aria-label'), 'Security');
      await p.click('.icon-item[aria-label=Security]');
      await p.see('.sec-ask');
      assert.deepEqual([await active(p), await p.text('.side-title')], ['Security', 'Security']);
      assert.match(await page(p), /^No answer yet\./);
      assert.deepEqual(t.asked(), []);
    });
    check('the key 4 and View, Security open it too', async (p, t) => {
      await t.fresh();
      await p.goto('#tab=system');
      await p.press('4');
      assert.equal(await active(p), 'Security');
      await p.goto('#tab=map');
      await p.click('.menu-button :: View');
      await p.click('.menu-item :: Security');
      assert.equal(await active(p), 'Security');
    });
    check('the number on the icon is that of the packages, on every page of lay, and goes down with a snooze', async (p, t) => {
      await t.fresh();
      await p.goto('#tab=map');
      await p.see('.icon-item[aria-label="Security, 5 packages with a known problem"] .count :: 5');
      const { groups, days } = await t.say('');
      const row = groups.flatMap((g) => g.rows).find((r) => r.key === ROUTER);
      await t.say('/snooze', { row: row.key, mark: row.mark, until: days.last, reason: 'later' });
      await p.see('.icon-item[aria-label="Security, 4 packages with a known problem"] .count :: 4');
    });
  });
  group('The question', () => {
    check('says who gets what, and nothing is sent before its button', async (p, t) => {
      await t.fresh({ agreed: false });
      await p.goto(HOME);
      await p.see('.sec-ask');
      const text = await p.text('.sec-ask');
      for (const part of ['Look up known vulnerabilities online?', 'names and versions of 7 installed packages', 'OSV (api.osv.dev)', 'www.cisa.gov', '1 package is not sent', 'neverSend', 'once a day']) assert.ok(text.includes(part), part);
      assert.equal(await p.count('.page-h .btn[disabled]'), 1);
      assert.deepEqual(t.asked(), []);
    });
    check('its button sends names and versions only, shows that it is checking, and then what was found', async (p, t) => {
      await t.fresh({ agreed: false, world: { slow: 250 } });
      await p.goto(HOME);
      // it may be over before the bench looks: the page itself notes that it was there, with the button off
      await p.js(() => {
        const look = () => {
          const said = document.querySelector('.page-h [role=status]');
          if (said?.innerText === 'Checking…' && said.offsetWidth && document.querySelector('.page-h .btn[disabled]')) window.__checking = true;
        };
        new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      });
      await p.click('.sec-ask .primary :: Ask OSV and CISA');
      await found(p, '@demo/session 1.8.0');
      assert.ok(await p.js(() => window.__checking === true), 'it never said that it was checking');
      await p.gone('.page-h [role=status] :: Checking…');
      assert.equal(await p.count('.sec-ask'), 0);
      const sent = JSON.stringify(t.asked());
      assert.match(sent, /demo-router/);
      assert.doesNotMatch(sent, /shop|demo-forms|package\.json|shipping/);
    });
    check('Ask online leads to it when it is off: the box stays empty until the yes', async (p, t) => {
      await t.fresh({ agreed: false });
      await p.size(1400, 420);
      await p.goto(HOME);
      await p.click('.sec-switch :: Ask online');
      assert.equal(await p.js(() => document.querySelector('.sec-switch input').checked), false);
      assert.equal(await p.js(() => document.activeElement.innerText), 'Ask OSV and CISA');
      assert.deepEqual(t.asked(), []);
    });
    check('that changed after it was read sends nothing, says so and shows the new one', async (p, t) => {
      await t.fresh({ agreed: false });
      // the page hears nothing of it, as when it was asleep
      await p.before('window.EventSource = class { static CLOSED = 2; addEventListener() {} close() {} }');
      await p.goto(HOME);
      await p.see('.sec-ask');
      t.lock({ 'demo-extra': '1.0.0' });
      p.expects('409');
      await p.click('.sec-ask .primary');
      await p.see('.sec-message :: Nothing was sent: the question has changed, so read it again.');
      await p.until(() => document.querySelector('.sec-ask')?.innerText.includes('names and versions of 8 installed packages'));
      assert.deepEqual(t.asked(), []);
    });
    check('that changes while it is read is shown at once, and the first press is still the answer to the old one', async (p, t) => {
      await t.fresh({ agreed: false });
      await p.goto(HOME);
      await p.until(() => document.querySelector('.sec-ask')?.innerText.includes('names and versions of 7 installed packages'));
      t.lock({ 'demo-extra': '1.0.0' });
      await p.until(() => document.querySelector('.sec-ask')?.innerText.includes('names and versions of 8 installed packages'));
      p.expects('409');
      await p.click('.sec-ask .primary');
      await p.see('.sec-message :: Nothing was sent: the question has changed, so read it again.');
      assert.deepEqual(t.asked(), []);
      // it waits for the answer that belongs to the message
      await p.click('.sec-ask .primary:enabled');
      await found(p, 'demo-router 2.1.0');
      assert.match(JSON.stringify(t.asked()), /demo-extra/);
    });
    check('that changes after a press that did not work, or after a refusal, has to be read again before a press counts', async (p, t) => {
      const names = (n) => p.until((all) => document.querySelector('.sec-ask')?.innerText.includes(`names and versions of ${all} installed packages`), { args: [n] });
      await t.fresh({ agreed: false });
      await told(p, '/security/check', { status: 500, error: 'out of order', times: 1 });
      await p.goto(HOME);
      await names(7);
      p.expects('409', '500');
      await p.click('.sec-ask .primary');
      await p.see('.sec-message :: Out of order.');
      t.lock({ 'demo-extra': '1.0.0' });
      await names(8);
      await p.click('.sec-ask .primary:enabled');
      await p.see('.sec-message :: Nothing was sent: the question has changed, so read it again.');
      await p.see('.sec-ask .primary:enabled');
      t.lock({ 'demo-extra': '1.0.0', 'demo-more': '1.0.0' });
      await names(9);
      await p.click('.sec-ask .primary:enabled');
      await p.see('.sec-ask .primary:enabled');
      await p.see('.sec-message :: Nothing was sent: the question has changed, so read it again.');
      await t.rest();
      assert.deepEqual(t.asked(), []);
      await p.click('.sec-ask .primary:enabled');
      await found(p, 'demo-router 2.1.0');
      assert.match(JSON.stringify(t.asked()), /demo-more/);
    });
    check('is answered once by a double click: the second click is no answer to what came after the first', async (p, t) => {
      await t.fresh({ agreed: false });
      // the page hears nothing of the change, as when it was asleep
      await p.before('window.EventSource = class { static CLOSED = 2; addEventListener() {} close() {} }');
      await p.goto(HOME);
      await p.see('.sec-ask');
      t.lock({ 'demo-extra': '1.0.0' });
      p.expects('409');
      await p.dblclick('.sec-ask .primary');
      await p.see('.sec-message :: Nothing was sent: the question has changed, so read it again.');
      await t.rest();
      assert.deepEqual(t.asked(), []);
    });
    check('after a yes of lay 0.6 it asks for the check once a day alone, and No is remembered', async (p, t) => {
      await t.fresh();
      const file = t.file('security-settings.json');
      const { daily, ...before } = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(daily, true);
      writeFileSync(file, JSON.stringify(before));
      await p.goto(HOME);
      await p.see('.sec-ask h2 :: Ask again once a day?');
      await p.click('.sec-ask .second :: No');
      await p.gone('.sec-ask');
      await p.reload();
      await p.see('.sec-first');
      assert.equal(await p.count('.sec-ask'), 0);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.sec-switch input')].map((e) => e.checked)), [true, false]);
    });
  });
  group('What was found', () => {
    check('the side bar, the overview, a terminal and the AI tool have the same packages, in the same order, with the same words', async (p, t) => {
      await t.fresh();
      await p.goto(HOME);
      await found(p, 'demo-router 2.1.0');
      const report = JSON.parse((await t.terminal('--format', 'json')).out);
      const same = (a) => a.toLowerCase();
      assert.deepEqual((await side(p)).map(([head, rows]) => [same(head), rows]), report.groups.map((g) => [same(`${g.title} ${g.rows.length}`), g.rows.map((r) => `${r.package} ${r.version} ${r.head.severity}, ${r.head.fix}`)]));
      const overview = await p.js(() => [...document.querySelectorAll('.sec-rows .row')].map((r) => [...r.children].map((c) => c.textContent.trim().replace(/\s+/g, ' '))));
      assert.deepEqual(overview, report.groups.flatMap((g) => g.rows.map((r) => [r.head.severity, `${r.package} ${r.version}`, r.head.fix, r.lines[0]])));
      const text = await page(p);
      for (const { title, names } of report.missing.groups) assert.ok(text.includes(`${title} | ${names.join(', ')}`), title);
      for (const s of report.services) assert.ok(text.includes(`${s.label} asked on`), s.label);
      assert.ok(text.includes(`Sources: ${report.sources.join(', ')}`));
      const { out } = await t.terminal('--format', 'text');
      const order = report.groups.flatMap((g) => g.rows.map((r) => out.indexOf(`${r.package} ${r.version}`)));
      assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), 'the text has another order');
      const { findings } = await t.assistant();
      assert.deepEqual(findings.map((r) => r.split(' ').slice(0, 4)), report.groups.flatMap((g) => g.rows.map((r) => [g.id, r.severity, r.package, r.version])));
    });
    check('a click opens a package in the tab that is taken over, a double click keeps it, and Overview and the path lead back', async (p, t) => {
      await t.fresh();
      await p.goto(HOME);
      await p.click('.side-bar .pack-name :: demo-router 2.1.0');
      await p.click('.side-bar .pack-name :: demo-markdown 4.0.2');
      assert.deepEqual(await p.texts('[role=tab]'), ['Security', 'demo-markdown 4.0.2']);
      assert.equal(await p.js(() => location.hash), pageOf('npm/demo-markdown@4.0.2'));
      await p.dblclick('.side-bar .pack-name :: @demo/session 1.8.0');
      await p.click('.side-bar .pack-name :: demo-build 7.0.0');
      assert.deepEqual(await p.texts('[role=tab]'), ['Security', '@demo/session 1.8.0', 'demo-build 7.0.0']);
      await p.click('.path-step :: Security');
      assert.equal(await active(p), 'Security');
      await p.click('.sec-rows .row strong :: demo-build');
      assert.equal(await active(p), 'demo-build 7.0.0');
      await p.click('.side-bar .row :: Overview');
      assert.equal(await active(p), 'Security');
    });
    check('a package has its problems with a rating in words, a link for each, the other numbers and the version that fixes all', async (p, t) => {
      await t.fresh();
      await p.goto(pageOf(ROUTER));
      await p.see('.sec-page h1 :: demo-router 2.1.0');
      assert.equal(await p.text('.page-h span'), 'Used in your code, or lay cannot tell');
      const text = await page(p);
      assert.ok(text.includes('high, 2.1.6 fixes both'), text);
      assert.deepEqual((await p.texts('.sec-known li')).map((l) => lines(l).join(' ')), ['high A crafted path reaches files outside the public folder GHSA-demo-0001-aaaa', 'moderate A long address keeps the router busy GHSA-demo-0002-aaaa']);
      assert.ok(text.includes('Also known as CVE-2026-10001, CVE-2026-10002'));
      assert.ok(text.includes('Where your code uses this is not worked out yet.'));
      const link = await p.js(() => { const a = document.querySelector('.sec-known a'); return [a.href, a.target, a.rel]; });
      assert.deepEqual(link, ['https://github.com/advisories/GHSA-demo-0001-aaaa', '_blank', 'noopener noreferrer']);
    });
    check('the place in the lockfile opens under the page, and closes', async (p, t) => {
      await t.fresh();
      await p.goto(pageOf(ROUTER));
      await p.click('.sec-page .rows .row');
      await p.see('.list-code .sv-src-hl');
      assert.match(await p.text('.list-code .sv-src'), /"node_modules\/demo-router"/);
      await p.click('.list-code [aria-label=Close]');
      await p.gone('.list-code');
      await p.click('.sec-page .rows .row');
      await p.see('.list-code');
      await p.click('.sec-page .rows .row');
      await p.gone('.list-code');
    });
    check('what is not checked is there with its reason, and a long list opens', async (p, t) => {
      const lots = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`own-${String(i).padStart(2, '0')}`, '1.0.0']));
      await t.fresh({ agreed: false, packages: lots });
      writeFileSync(path.join(t.project, 'lay.config.json'), JSON.stringify({ security: { neverSend: ['own-*'] } }));
      await p.goto(HOME);
      await p.see('.sec-missing-title :: Named in "neverSend", so not sent');
      await p.click('.sec-missing .text-link :: and 4 more');
      const text = await page(p);
      for (const name of Object.keys(lots)) assert.ok(text.includes(name), name);
      assert.ok(text.includes('From git, a file, a folder or a web address, so not sent | demo-forms'));
      rmSync(path.join(t.project, 'lay.config.json'));
    });
    check('with nothing found it says "None known" with the date, and the word safe is nowhere', async (p, t) => {
      await t.fresh({ world: { records: {} } });
      await p.goto(HOME);
      await p.see('.sec-first');
      assert.match(await page(p), /None known for these packages on \d+ \w+ \d{4}, \d\d:\d\d\./);
      assert.match(await p.text('.side-bar'), /None known for these packages/);
      assert.doesNotMatch(await p.text('body'), /\bsafe\b|\bsecure\b/i);
      assert.equal(await p.count('.icon-item[aria-label^=Security]'), 1);
      assert.equal(await p.count('.icon-item[aria-label^=Security] .count'), 0);
    });
    check('an address leads to a package, and one that lay does not know says so and leads back', async (p, t) => {
      await t.fresh();
      await p.goto(pageOf('npm/@demo/session@1.8.0'));
      await p.see('.sec-page h1 :: @demo/session 1.8.0');
      assert.equal(await p.count('.side-bar .pack-row.on'), 1);
      await p.goto(pageOf('npm/nobody@1.0.0'));
      assert.match(await page(p), /^nobody 1\.0\.0 \| Nothing is known about it now, or it is not installed any more\./);
      await p.click('.sec-page .text-link :: Show the Overview');
      assert.equal(await active(p), 'Security');
    });
  });
  group('What changes', () => {
    check('a new problem has NEW on it after Check Now, in both lists, on its page and in the first lines', async (p, t) => {
      const { 'GHSA-demo-0003-aaaa': late, ...records } = WORLD.records;
      await t.fresh({ world: { records } });
      await p.goto(HOME);
      await found(p, 'demo-router 2.1.0');
      assert.equal(await p.count('.pack-row .badge'), 0);
      t.world();
      await p.click('.page-h .btn :: Check Now');
      await found(p, 'demo-markdown 4.0.2');
      assert.deepEqual([await p.count('.pack-row .badge'), await p.count('.sec-rows .badge')], [1, 1]);
      assert.match(await page(p), /1 package new in the last 7 days\./);
      await p.click('.side-bar .pack-name :: demo-markdown 4.0.2');
      await p.see('.sec-page h1 .badge :: NEW');
      assert.match(await page(p), /New since \d+ \w+ \d{4}: a new advisory\./);
      assert.ok(late);
    });
    check('a package that is updated goes to Gone by itself, with the reason, and its page says so', async (p, t) => {
      await t.fresh();
      await p.goto(pageOf('npm/demo-markdown@4.0.2'));
      await p.see('.sec-known');
      t.lock({ 'demo-markdown': '5.0.0' });
      await p.see('.page-h span :: Gone');
      assert.match(await page(p), /demo-markdown 4\.0\.2: this version is not installed any more.*\(GHSA-demo-0003-aaaa\)/);
      assert.deepEqual((await side(p)).at(-1), ['Gone 1', [(await side(p)).at(-1)[1][0]]]);
      assert.match((await side(p)).at(-1)[1][0], /^demo-markdown 4\.0\.2 this version is not installed any more/);
    });
    check('a lockfile that changes is noticed on an open page also without --watch', async (p) => {
      const other = await made([]);
      try {
        await other.fresh();
        await p.goto(`${other.url}${pageOf('npm/demo-markdown@4.0.2')}`);
        await p.see('.sec-known');
        other.lock({ 'demo-markdown': '5.0.0' });
        await p.see('.page-h span :: Gone');
        // what the page still asks for is broken off here, and not by the server that goes
        await p.send('Page.navigate', { url: 'about:blank' });
      } finally {
        // after a failure the page is still there when its server goes
        p.expects('ERR_CONNECTION_REFUSED');
        await other.stop();
      }
    });
    check('a service that does not answer is named, what it said before stays, and nothing says that there is nothing', async (p, t) => {
      await t.fresh();
      t.world({ records: {}, down: ['osv'] });
      await p.goto(HOME);
      await p.click('.page-h .btn :: Check Now');
      await p.see('.sec-services .tone-warn');
      const text = await page(p);
      assert.match(text, /OSV could not be asked: api\.osv\.dev could not be reached/);
      assert.match(text, /demo-router/);
      assert.doesNotMatch(text, /None known/);
    });
    check('a check made in a terminal shows on the open page', async (p, t) => {
      const { 'GHSA-demo-0003-aaaa': _, ...records } = WORLD.records;
      await t.fresh({ world: { records } });
      await p.goto(HOME);
      await found(p, 'demo-router 2.1.0');
      t.world();
      await t.terminal();
      await found(p, 'demo-markdown 4.0.2');
    });
  });
  group('Snooze', () => {
    check('with a day and a reason puts a package aside; End Snooze brings it back; the focus stays on the button', async (p, t) => {
      await t.fresh();
      await p.goto(pageOf(ROUTER));
      await p.click('.page-h .btn :: Snooze...');
      await p.see('.sec-ask h2 :: Snooze demo-router');
      await p.type('Only in the back office');
      await p.click('.sec-ask .primary :: Snooze');
      await p.see('.page-h .btn :: End Snooze');
      assert.match(await page(p), /Snoozed until \d+ \w+ \d{4}: Only in the back office/);
      assert.equal(await p.js(() => document.activeElement.innerText.trim()), 'End Snooze');
      const last = (await side(p)).at(-1);
      assert.equal(last[0], 'Snoozed 1');
      assert.match(last[1][0], /^demo-router 2\.1\.0 high, until .*: Only in the back office$/);
      await p.click('.page-h .btn :: End Snooze');
      await p.see('.page-h .btn :: Snooze...');
      assert.ok(!(await side(p)).some(([head]) => head.startsWith('Snoozed')));
    });
    check('what is typed at once comes in the reason', async (p, t) => {
      await t.fresh();
      await p.goto(pageOf(ROUTER));
      await p.js(`new MutationObserver((_, me) => { const e = document.querySelector('.sec-ask input[type=text]'); if (e) me.disconnect(), (window.__first = document.activeElement === e); }).observe(document, { childList: true, subtree: true })`);
      await p.click('.page-h .btn :: Snooze...');
      await p.see('.sec-ask');
      assert.equal(await p.js('window.__first'), true, 'the field had no focus yet when it was drawn');
    });
    check('needs a reason and a day from tomorrow to a year ahead; Escape and Cancel close it and keep nothing', async (p, t) => {
      await t.fresh();
      const before = (await t.say('')).days;
      await p.goto(pageOf(ROUTER));
      await p.click('.page-h .btn :: Snooze...');
      await p.see('.sec-ask .primary[disabled]');
      const [first, last, between] = await p.js(() => { const d = document.querySelector('.sec-ask input[type=date]'); return [d.min, d.max, d.value > d.min && d.value < d.max]; });
      // the day may end between two answers
      const after = (await t.say('')).days;
      assert.ok([before, after].some((days) => first === days.first && last === days.last), `${first} to ${last}`);
      assert.equal(between, true);
      await p.type('   ');
      assert.equal(await p.count('.sec-ask .primary[disabled]'), 1);
      await p.type('why');
      assert.equal(await p.count('.sec-ask .primary[disabled]'), 0);
      await p.press('Escape');
      await p.gone('.sec-ask');
      await p.click('.page-h .btn :: Snooze...');
      assert.equal(await p.js(() => document.querySelector('.sec-ask input[type=text]').value), '');
      await p.click('.sec-ask .second :: Cancel');
      await p.gone('.sec-ask');
      assert.equal((await t.say('')).snoozed.rows.length, 0);
    });
    check('is refused when something new is known about the package since it was read, and says so', async (p, t) => {
      const { 'GHSA-demo-0002-aaaa': _, ...records } = WORLD.records;
      await t.fresh({ world: { records } });
      await p.before('window.EventSource = class { static CLOSED = 2; addEventListener() {} close() {} }');
      await p.goto(pageOf(ROUTER));
      await p.click('.page-h .btn :: Snooze...');
      await p.type('why');
      t.world();
      await t.say('/check', {});
      await t.rest();
      p.expects('409');
      await p.press('Enter');
      await p.see('.sec-message :: What is known about this package has changed: read it again first.');
      await p.until(() => document.querySelectorAll('.sec-known li').length === 2);
      assert.equal((await t.say('')).snoozed.rows.length, 0);
    });
    check('puts aside only what was known when its form was opened, and a refusal stays with its package', async (p, t) => {
      const { 'GHSA-demo-0002-aaaa': _, ...records } = WORLD.records;
      await t.fresh({ world: { records } });
      await p.goto(pageOf(ROUTER));
      await p.click('.page-h .btn :: Snooze...');
      await p.type('why');
      t.world();
      await t.say('/check', {});
      // the page has it already, while the form is open
      await p.until(() => document.querySelectorAll('.sec-known li').length === 2);
      p.expects('409');
      await p.press('Enter');
      await p.see('.sec-message :: What is known about this package has changed: read it again first.');
      assert.equal((await t.say('')).snoozed.rows.length, 0);
      await p.click('.side-bar .pack-name :: demo-markdown 4.0.2');
      await p.see('.sec-page h1 :: demo-markdown 4.0.2');
      assert.equal(await p.count('.sec-message'), 0);
      await p.click('.side-bar .row :: Overview');
      await p.see('.sec-first');
      assert.equal(await p.count('.sec-message'), 0);
      await p.goto(pageOf(ROUTER));
      assert.equal(await p.count('.sec-message'), 0);
      await p.click('.page-h .btn :: Snooze...');
      await p.type('why');
      await p.press('Enter');
      await p.see('.page-h .btn :: End Snooze');
    });
    check('that did not work is no answer to what came after it', async (p, t) => {
      const { 'GHSA-demo-0002-aaaa': _, ...records } = WORLD.records;
      await t.fresh({ world: { records } });
      await told(p, '/security/snooze', { status: 500, error: 'out of order', times: 1 });
      await p.goto(pageOf(ROUTER));
      await p.click('.page-h .btn :: Snooze...');
      await p.type('why');
      p.expects('409', '500');
      await p.press('Enter');
      await p.see('.sec-message :: Out of order.');
      t.world();
      await t.say('/check', {});
      await p.until(() => document.querySelectorAll('.sec-known li').length === 2);
      await p.click('.sec-ask .primary:enabled');
      await p.see('.sec-message :: What is known about this package has changed: read it again first.');
      assert.equal((await t.say('')).snoozed.rows.length, 0);
      await p.click('.sec-ask .primary:enabled');
      await p.see('.page-h .btn :: End Snooze');
    });
    check('is not there for a package with malicious code', async (p, t) => {
      await t.fresh({ world: { records: { 'MAL-2026-1': { name: 'demo-colors', title: 'Malicious code in demo-colors' } } } });
      await p.goto(pageOf('npm/demo-colors@1.2.0'));
      await p.see('.page-h span :: Malware');
      assert.equal(await p.count('.page-h .btn'), 0);
      assert.match(await page(p), /published with malicious code\. Removing the package is not enough/);
    });
  });
  group('The switches', () => {
    check('Check once a day is remembered', async (p, t) => {
      await t.fresh();
      await p.goto(HOME);
      await p.see('.sec-switch');
      const boxes = () => p.js(() => [...document.querySelectorAll('.sec-switch input')].map((e) => [e.checked, e.disabled]));
      assert.deepEqual(await boxes(), [[true, false], [true, false]]);
      await p.click('.sec-switch :: Check once a day');
      await p.until(() => !document.querySelectorAll('.sec-switch input')[1].checked);
      await p.reload();
      await p.see('.sec-switch');
      assert.deepEqual(await boxes(), [[true, false], [false, false]]);
      assert.equal((await t.say('')).daily, false);
    });
    check('Ask online off keeps the rows, says that asking is off, and nothing can be sent until the next yes', async (p, t) => {
      await t.fresh();
      await p.goto(HOME);
      await p.click('.sec-switch :: Ask online');
      await p.see('.sec-first p :: Asking online is off for this project.');
      await found(p, 'demo-router 2.1.0');
      assert.equal(await p.count('.page-h .btn[disabled]'), 1);
      const before = t.asked().length;
      await p.click('.sec-ask .primary');
      await p.gone('.sec-first p :: Asking online is off for this project.');
      await t.rest();
      assert.ok(t.asked().length > before);
    });
    check('Security: Check Now is in the list of commands, once there is a yes', async (p, t) => {
      await t.fresh();
      await p.goto(HOME);
      await found(p, 'demo-router 2.1.0');
      const before = t.asked().length;
      await p.press('Ctrl+Shift+P');
      await p.type('check now');
      await p.press('Enter');
      for (let i = 0; i < 100 && t.asked().length === before; i++) await sleep(50);
      await t.rest();
      assert.ok(t.asked().length > before);
    });
    check('Security: Check Now from the list of commands goes to the overview, which says why nothing was sent', async (p, t) => {
      await t.fresh();
      await told(p, '/security/check', { status: 409, error: 'nothing was sent: lay needs your answer to its question first' });
      await p.goto(pageOf(ROUTER));
      await p.see('.sec-known');
      p.expects('409');
      await p.press('Ctrl+Shift+P');
      await p.type('check now');
      await p.press('Enter');
      await p.see('.sec-message :: Nothing was sent: lay needs your answer to its question first.');
      await p.see('.sec-first');
    });
  });
  group('What stands in the way', () => {
    check('a mistake in the settings is named, nothing can be sent, and the last answers stay', async (p, t) => {
      await t.fresh();
      writeFileSync(path.join(t.project, 'lay.config.json'), '{ "security": { "neversend": ["x"] } }');
      await p.goto(HOME);
      await p.see('.sec-message[role=alert]');
      assert.match(await p.text('.sec-message'), /lay\.config\.json[\s\S]*Until that is repaired nothing can be sent/);
      assert.equal(await p.count('.page-h .btn[disabled]'), 1);
      await found(p, 'demo-router 2.1.0');
      rmSync(path.join(t.project, 'lay.config.json'));
    });
    check('while lay listens on the network every button is off, and the page says why', async (p, t) => {
      await t.fresh();
      await told(p, '/security', { change: `(a) => ({ ...a, canChange: false, canCheck: false, offer: undefined, whyNot: 'the buttons are off while lay listens on the network; use "lay security" in a terminal' })` });
      await p.goto(HOME);
      await p.see('.sec-message :: The buttons are off while lay listens on the network; use "lay security" in a terminal.');
      assert.equal(await p.count('.sec-page input:not([disabled]), .page-h .btn:not([disabled])'), 0);
      await p.goto(pageOf(ROUTER));
      await p.see('.sec-page h1 :: demo-router 2.1.0');
      assert.equal(await p.count('.page-h .btn:not([disabled])'), 0);
    });
    check('without a lockfile it says that nothing was checked, and asks nothing', async (p, t) => {
      await t.fresh({ agreed: false });
      rmSync(path.join(t.project, 'package-lock.json'));
      await p.goto(HOME);
      await p.see('.sec-first p :: No lockfile lay can read was found here, so nothing was checked.');
      assert.equal(await p.count('.sec-ask'), 0);
      assert.match(await page(p), /Projects without a lockfile \| /);
    });
    check('an answer that does not come shows why, and Try Again asks again', async (p, t) => {
      await t.fresh();
      await told(p, '/security', { status: 500, error: 'out of order' });
      p.expects('500');
      await p.goto('#tab=system');
      await p.press('4');
      await p.until(() => document.querySelector('.page-note.tone-error')?.innerText.includes('The security check could not be read: out of order'));
      // not once alone: lay may tell the page of a change in between, and then it asks again by itself
      await p.js(() => window.__told.forEach((rule) => (rule.times = 0)));
      await p.click('.page-note .btn :: Try Again');
      await p.see('.sec-first');
    });
  });
  group('How it looks', () => {
    check('no button is without a name, and no text is cut off that has no other way to be read, wide and narrow', async (p, t) => {
      await t.fresh();
      for (const [width, height] of [[1400, 900], [700, 700], [420, 600]]) {
        await p.size(width, height);
        for (const at of [HOME, pageOf(ROUTER)]) {
          await p.goto(at);
          await p.see('.sec-page');
          assert.deepEqual(await p.nameless(), [], `${width} ${at}`);
          assert.deepEqual(await p.cutOff('.sec-page'), [], `${width} ${at}`);
          assert.ok(await p.js(() => { const e = document.querySelector('.sec-page'); return e.scrollWidth <= e.clientWidth; }), `${width} ${at} is wider than its place`);
        }
      }
    });
    check('the arrow keys, Home and End go from package to package, in the side bar and in the overview, also past a title', async (p, t) => {
      await t.fresh();
      await p.goto(HOME);
      await found(p, 'demo-router 2.1.0');
      const at = () => p.js(() => document.activeElement.querySelector('.pack-name, .row-text')?.innerText.trim());
      for (const first of ['.side-bar .pack-row', '.sec-rows .row']) {
        await p.js((css) => document.querySelector(css).focus(), first);
        const seen = [await at()];
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'Home', 'ArrowUp']) {
          await p.press(key);
          seen.push(await at());
        }
        assert.deepEqual(seen, ['@demo/session 1.8.0', 'demo-dates 3.3.1', 'demo-router 2.1.0', 'demo-dates 3.3.1', 'demo-build 7.0.0', 'demo-build 7.0.0', '@demo/session 1.8.0', '@demo/session 1.8.0'], first);
      }
      await p.press('ArrowDown');
      await p.press('Enter');
      assert.equal(await active(p), 'demo-dates 3.3.1');
    });
    check('everything is reached with the Tab key, and Enter opens a package', async (p, t) => {
      await t.fresh();
      await p.goto(HOME);
      await found(p, 'demo-router 2.1.0');
      await p.click('.side-bar .row :: Overview');
      const names = [];
      for (let i = 0; i < 40; i++) {
        await p.press('Tab');
        names.push(await p.js(() => (document.activeElement.innerText || document.activeElement.getAttribute('aria-label') || document.activeElement.closest('label')?.innerText || '').split('\n')[0].trim()));
      }
      for (const name of ['demo-router 2.1.0', 'Check Now', 'Ask online', 'Check once a day']) assert.ok(names.includes(name), `${name} not in ${names.join(' | ')}`);
      await p.click('.side-bar .row :: Overview');
      await p.press('Tab', { times: 2 });
      await p.press('Enter');
      assert.equal(await active(p), '@demo/session 1.8.0');
    });
  });
}
