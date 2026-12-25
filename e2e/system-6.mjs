/** The tree of parts, and what the System map shows when something is missing, slow or very long. */
import assert from 'node:assert/strict';
import { ALL, answer, choose, drawn, having, LABEL, lines, link, menu, open, pick, pickLine, REDIS, SERVER, still, STRIPE, view, wait, WEBHOOK, WEBSITE } from './system.mjs';

export const title = 'The tree of parts, and the rare states of the map';
export const project = { folder: 'examples/system-demo' };

export default function ({ group, check }) {
  group('The tree of parts', () => {
    const row = (name) => `.tree-row :: ${name}`;
    check('a click shows the part on the map and picks it, and its row stays marked', async (p) => {
      await open(p);
      await p.click(row('redis'));
      await p.until((id) => [...document.querySelectorAll('g.sn-sel')].some((e) => e.dataset.nid === id), { args: [REDIS], what: 'redis picked' });
      assert.equal(await p.attr(row('redis'), 'aria-selected'), 'true');
    });
    check('a click on the map marks the row in the tree', async (p) => {
      await open(p);
      await pick(p, STRIPE);
      await p.until(() => document.querySelector('.tree-row.on .row-text')?.innerText === 'Stripe', { what: 'the row of Stripe marked' });
    });
    check('a double click opens the page of a function and of a record', async (p) => {
      await open(p);
      await p.dblclick(row('nightly-sweep'));
      await p.see('h1 :: nightly-sweep');
      await p.dblclick(row('parcel'));
      await p.see('h1 :: Fields of parcel');
    });
    check('a click on a group folds it, and again opens it', async (p) => {
      await open(p);
      await p.click(row('Stores'));
      await p.gone(row('redis'));
      assert.equal(await p.attr(row('Stores'), 'aria-expanded'), 'false');
      await p.click(row('Stores'));
      await p.see(row('redis'));
    });
    check('a right click: what can be done with the part', async (p) => {
      await open(p);
      await p.click(row('label-on-parcel'), { button: 'right' });
      assert.deepEqual(await menu(p), ['Open', 'Show on the Map', 'Show Details', '-', 'Show on the Code Map', 'Open in Editor', '-', 'Copy Name', 'Copy Relative Path']);
      await choose(p, 'Show on the Map');
      await p.until((id) => [...document.querySelectorAll('g.sn-sel')].some((e) => e.dataset.nid === id), { args: [LABEL], what: 'it is picked' });
    });
    check('Show Details of a right click shows the details of that part', async (p) => {
      await open(p);
      await p.click(row('redis'), { button: 'right' });
      await choose(p, 'Show Details');
      await p.see('.panel .sv-title-name :: redis', { ms: 2000 });
    });
    check('Open, Copy Name and Copy Relative Path of a right click', async (p) => {
      await open(p);
      await p.click(row('parcel-webhook'), { button: 'right' });
      await choose(p, 'Copy Name');
      assert.equal(await p.copied(), 'parcel-webhook');
      await p.click(row('parcel-webhook'), { button: 'right' });
      await choose(p, 'Copy Relative Path');
      assert.equal(await p.copied(), 'apps/shipping/src/logic-functions/parcel-webhook.ts');
      await p.click(row('parcel-webhook'), { button: 'right' });
      await choose(p, 'Open');
      await p.see('h1 :: parcel-webhook');
    });
    check('the filter keeps the parts with that text, and Enter shows the first', async (p) => {
      await open(p);
      await p.click('[aria-label="Filter the parts"]');
      await p.type('webhook');
      assert.deepEqual(await p.texts('.tree-row.hit'), ['parcel-webhook', 'POST /s/shippo/webhook']);
      await p.press('Enter');
      await p.until((id) => [...document.querySelectorAll('g.sn-sel')].some((e) => e.dataset.nid === id), { args: [WEBHOOK], what: 'it is picked' });
      await p.press('Escape');
      assert.equal(await p.attr('[aria-label="Filter the parts"]', '.value'), '');
    });
    check('Enter with nothing found does nothing', async (p) => {
      await open(p);
      await p.click('[aria-label="Filter the parts"]');
      await p.type('zebra');
      await p.see('.side-note :: No part has this in its name.');
      await p.press('Enter');
      assert.deepEqual(await having(p, 'sn-sel'), []);
    });
  });

  group('Something is missing, slow or very long', () => {
    const none = `(m) => ({ ...m, nodes: [], links: [], issues: [], packs: m.packs.filter((k) => k.name !== 'map').map((k) => ({ ...k, applied: false })) })`;
    check('a project without parts says so, why, and what can be done', async (p) => {
      await answer(p, none);
      await p.goto('#tab=system');
      await p.see('.sv-empty h2');
      assert.match(await p.text('.sv-empty'), /packs?/);
      assert.ok(await p.count('.sv-empty .sv-pack'));
      await p.see('.side-note :: No parts were found.');
      assert.equal(await p.count('.tab-actions [aria-label="Expand All"]'), 0);
    });
    check('a way it names there can be clicked: no file name of a page that the project does not have', async (p) => {
      await answer(p, none);
      await p.goto('#tab=system');
      await p.see('.sv-empty h2');
      const names = await p.js(() => [...document.querySelectorAll('.sv-empty > p code')].filter((e) => /\.md$/.test(e.innerText) && !e.closest('a')).map((e) => e.innerText));
      assert.deepEqual(names, []);
    });
    check('packs that ran and found nothing are told apart from packs that do not fit', async (p) => {
      await answer(p, `(m) => ({ ...m, nodes: [], links: [], issues: [] })`);
      await p.goto('#tab=system');
      await p.see('.sv-empty h2 :: The packs found nothing to draw');
    });
    check('the keys of the map do nothing on a map without parts, and break nothing', async (p) => {
      await answer(p, none);
      await p.goto('#tab=system');
      await p.see('.sv-empty h2');
      await p.press('f Ctrl+F Escape Ctrl+K Ctrl+0 Ctrl+K Ctrl+J');
      assert.equal(await p.count('.find-box'), 0);
      await p.see('.sv-empty h2');
    });
    check('parts without any link: the map has no key, and the parts are there', async (p) => {
      await answer(p, `(m) => ({ ...m, links: [] })`);
      await open(p);
      assert.equal((await drawn(p)).length, ALL.length);
      assert.equal(await p.count('g.se'), 0);
      assert.equal(await p.count('.sv-legend > span'), 0);
    });
    check('one single part stands in the window, not blown up', async (p) => {
      await answer(p, `(m) => ({ ...m, links: [], issues: [], nodes: m.nodes.filter((n) => n.id === 'compose:service:website').map((n) => ({ ...n, parent: undefined })) })`);
      await open(p);
      assert.deepEqual(await drawn(p), [WEBSITE]);
      assert.ok((await view(p)).k <= 1.5);
    });
    check('they cannot be read: it says why, and "Try again" reads them', async (p) => {
      await answer(p, `(m) => (window.n = (window.n ?? 0) + 1, window.n === 1 ? { status: 500, error: 'The demo server is out of order.' } : m)`);
      await p.goto('#tab=system');
      await p.see('.pages b :: Could not read your parts');
      assert.match(await p.text('.pages'), /The demo server is out of order\./);
      await p.click('.pages .btn :: Try again');
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
    });
    check('reading them again fails: the map stays, with a line that says so, and goes after the next good one', async (p) => {
      await answer(p, `(m) => (window.n = (window.n ?? 0) + 1, window.n === 2 ? { status: 500, error: 'The demo server is out of order.' } : m)`);
      await open(p);
      await p.click('.tab-actions [aria-label="Reload"]');
      await p.see('.sv-banner');
      assert.match(await p.text('.sv-banner'), /^Reading your parts again failed: The demo server is out of order\. This is what was read before\.$/);
      assert.equal((await drawn(p)).length, ALL.length);
      await p.click('.tab-actions [aria-label="Reload"]');
      await p.gone('.sv-banner');
    });
    check('while they are read again the map stays and can be used', async (p) => {
      await answer(p, `(m) => (window.n = (window.n ?? 0) + 1, window.n > 1 ? new Promise((done) => setTimeout(() => done(m), 1500)) : m)`);
      await open(p);
      await p.click('.tab-actions [aria-label="Reload"]');
      await pick(p, STRIPE);
      await p.see('.panel .sv-title-name :: Stripe');
      await wait(p, 1700);
      assert.deepEqual(await having(p, 'sn-sel'), [STRIPE]);
    });
    check('a picked part that is gone after a new reading leaves no dim map and no old details', async (p) => {
      await answer(p, `(m) => (window.n = (window.n ?? 0) + 1, window.n > 1 ? { ...m, nodes: m.nodes.filter((n) => n.name !== 'Stripe'), links: m.links.filter((l) => l.to !== 'http:external:stripe') } : m)`);
      await open(p);
      await pick(p, STRIPE);
      await p.see('.panel .sv-title-name :: Stripe');
      await p.click('.tab-actions [aria-label="Reload"]');
      await p.gone('.tree-row :: Stripe');
      await still(p);
      assert.deepEqual(await having(p, 'sn-dim'), []);
      assert.equal(await p.count('.panel .sv-title-name :: Stripe'), 0);
    });
    check('an address with a part that is not there opens the map as it is', async (p) => {
      await open(p, '#tab=system&sys=compose:service:gone');
      assert.equal((await drawn(p)).length, ALL.length);
      assert.deepEqual(await having(p, 'sn-dim'), []);
    });
    check('the details still come when the server has no answer about one part', async (p) => {
      p.expects('500');
      await p.before(`{ const real = window.fetch; window.fetch = (input, init) => /\\/api\\/system\\/node/.test(String(input?.url ?? input)) ? Promise.resolve(new Response('{"error":"out of order"}', { status: 500 })) : real(input, init); }`);
      await open(p);
      await pick(p, LABEL);
      await p.see('.panel .sv-title-name :: label-on-parcel');
      await p.see('.panel .sv-sec-h :: Outgoing');
    });
    check('a piece of code that cannot be read says so in its place', async (p) => {
      await p.before(`{ const real = window.fetch; window.fetch = (input, init) => /\\/api\\/source/.test(String(input?.url ?? input)) ? Promise.resolve(new Response('{"error":"The file is gone."}', { status: 404, headers: { 'content-type': 'application/json' } })) : real(input, init); }`);
      await open(p);
      await pick(p, LABEL);
      await p.click('.panel .sv-ev-row .sv-loc');
      await p.until(() => /The file is gone\./.test(document.querySelector('.panel').innerText), { what: 'why' });
    });
    check('a connection of lay.ts that was not found has a cross, and the key and the details say it in the same words', async (p) => {
      await answer(p, `(m) => { m.links.push({ id: 'demo:missing', kind: 'http', from: 'compose:service:server', to: 'http:external:stripe', pack: 'map', confidence: 'declared', attrs: { status: 'missing', intended: true }, tags: ['map', 'missing'], evidence: [{ file: 'lay.ts', line: 7 }] }); return m; }`);
      await open(p);
      await p.see('g.se-missing');
      assert.ok((await p.texts('.sv-legend > span')).some((t) => /In your map, not found/.test(t)));
      const at = await p.js(() => { const e = document.querySelector('g.se-missing'); return e.dataset.ekey; });
      await pickLine(p, at);
      await p.see('.panel .sv-chips');
      assert.match(await p.text('.panel .sv-chips'), /not found/);
    });
    check('very long names end in dots on the map and do not leave their boxes', async (p) => {
      await answer(p, `(m) => { for (const n of m.nodes) n.name += ' with a very long name that goes on and on and on and on and on'; return m; }`);
      await open(p);
      const over = await p.js(() => [...document.querySelectorAll('g.sn')].filter((g) => { const box = g.querySelector('.sn-box').getBoundingClientRect(); return [...g.querySelectorAll('text')].some((t) => t.getBoundingClientRect().right > box.right + 1); }).map((g) => g.dataset.nid));
      assert.deepEqual(over, []);
      await pick(p, LABEL);
      await p.see('.panel .sv-title-name');
      const wide = await p.js(() => { const e = document.querySelector('.path-here').parentElement; return [e.scrollWidth - e.clientWidth, document.documentElement.scrollWidth - innerWidth]; });
      assert.ok(wide.every((n) => n <= 1), String(wide));
    });
    check('names in other letters, and with signs of HTML, are shown as they are', async (p) => {
      await answer(p, `(m) => { m.nodes.find((n) => n.name === 'Stripe').name = '<b>Zahlung</b> 支払い & Co'; return m; }`);
      // and in the answer about this part alone, which comes after the click
      await p.before(`{ const real = window.fetch; window.fetch = async (...a) => { const res = await real(...a); if (!/\\/api\\/system\\/node\\?/.test(String(a[0]))) return res; window.__alone = true; return new Response((await res.text()).replaceAll('"name":"Stripe"', '"name":"<b>Zahlung</b> 支払い & Co"'), { status: res.status, headers: { 'content-type': 'application/json' } }); }; }`);
      await open(p);
      await p.see('.tree-row :: <b>Zahlung</b> 支払い & Co');
      await pick(p, STRIPE);
      await p.until('window.__alone');
      await wait(p, 200);
      assert.equal(await p.text('.panel .sv-title-name'), '<b>Zahlung</b> 支払い & Co');
    });
    check('a part of a kind that lay does not know has the sign and the name that its pack gave', async (p) => {
      await answer(p, `(m) => { m.nodes.push({ id: 'demo:robot', name: 'picker', kind: 'robot', pack: 'warehouse' }); m.styles.nodes.robot = { glyph: 'RB', label: 'robot', color: '#e0a030' }; return m; }`);
      await open(p);
      assert.equal(await p.js(() => [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === 'demo:robot').querySelector('.sn-glyph')?.textContent), 'RB');
      await p.see('.tree-row :: picker');
    });
    check('two parts that call each other, and one that calls itself, are drawn', async (p) => {
      await answer(p, `(m) => { const one = m.links.find((l) => l.kind === 'connects' && /website$/.test(l.from) && /server$/.test(l.to)); m.links.push({ ...one, id: 'demo:back', from: one.to, to: one.from }, { ...one, id: 'demo:self', from: one.from, to: one.from }); return m; }`);
      await open(p);
      const keys = await lines(p);
      assert.ok(keys.includes(link('connects', SERVER, WEBSITE)) && keys.includes(link('connects', WEBSITE, SERVER)));
    });
    check('a map of 600 parts is drawn within 20 seconds, says meanwhile that it is busy, and can be left', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'systemMap.startView': 'whole' }))`);
      await answer(p, `(m) => { const one = m.nodes.find((n) => n.name === 'nightly-sweep'); for (let i = 0; i < 600; i++) { m.nodes.push({ ...one, id: 'demo:' + i, name: 'demo-' + i }); if (i) m.links.push({ ...m.links[0], id: 'demo:l' + i, kind: 'http', from: 'demo:' + i, to: 'demo:' + (i >> 1) }); } return m; }`);
      await p.goto('#tab=system');
      await p.until(() => document.querySelectorAll('g.sn').length > 10 || document.querySelector('.sv-progress, .sv-state'), { what: 'a sign that it is busy' });
      await p.click('.icon-item[aria-label="Code"]');
      await p.click('.icon-item[aria-label="System"]');
      await p.until(() => document.querySelectorAll('g.sn').length > 5 && !document.querySelector('.sv-progress'), { ms: 20_000, what: 'the map' });
    });
  });
}
