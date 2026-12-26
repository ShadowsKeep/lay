/** Right clicks, the command list and the search. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';
import { focus, inside, into, marked, names, open, panel, parts, rows, runCommand, shown, tabs } from './menus.mjs';
import { told } from './rest.mjs';

export const title = 'Right clicks, the command list and the search';
export const project = { folder: 'examples/system-demo' };

/** Types a text in the search, and waits for what it finds. */
const search = async (p, text) => {
  await p.press('Ctrl+P');
  await p.type(text);
  await p.see('.pal-row');
  await p.gone('.pal-busy');
};

export default function ({ group, check }) {
  group('Right click', () => {
    const NODE = '.sv-svg .sn[data-nid="compose:service:website"]';
    const right = async (p, target, ...names) => (await p.click(target, { button: 'right' }), into(p, ...names));
    check('a part on the map: its rows', async (p) => {
      await open(p);
      await right(p, NODE);
      assert.deepEqual(await rows(p), ['Show Details', '-', 'Show on the Code Map', 'Open in Editor', '-', 'Copy Name', 'Copy Relative Path']);
      await inside(p);
    });
    check('a part on the map: what each row does', async (p) => {
      await open(p);
      await right(p, NODE, 'Copy Name');
      assert.equal(await p.copied(), 'website');
      await right(p, NODE, 'Copy Relative Path');
      assert.equal(await p.copied(), 'docker-compose.yml');
      await right(p, NODE, 'Show Details');
      assert.equal(await panel(p), 'Details');
      await right(p, NODE, 'Show on the Code Map');
      assert.equal(await shown(p), 'Code map');
      await p.press('1');
      // the last one: the browser may ask about another program, and then hears nothing else
      await right(p, NODE, 'Open in Editor');
      assert.match(p.asked.at(-1), /^vscode:\/\/file\/.*\/docker-compose\.yml:\d+/);
    });
    check('a right click alone opens no panel, as in VS Code', async (p) => {
      await open(p);
      await right(p, NODE);
      await p.press('Escape');
      assert.equal(await panel(p), 'closed');
    });
    check('a part with parts in it folds and unfolds', async (p) => {
      await open(p);
      const all = await parts(p);
      const at = async () => { const b = await p.box('.sv-svg .sn[data-nid="twenty:system:runtime"]'); return { x: b.left + 30, y: b.top + 6 }; };
      await p.until(() => document.querySelector('.sv-zoom-n').innerText !== '100%');
      await sleep(400);
      await right(p, await at());
      assert.equal((await rows(p))[0], 'Collapse');
      await into(p, 'Collapse');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length < n, { args: [all] });
      await sleep(400);
      await right(p, await at());
      assert.equal((await rows(p))[0], 'Expand');
      await into(p, 'Expand');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length === n, { args: [all] });
    });
    check('the empty map: its rows, at the edge of the window too', async (p) => {
      await open(p);
      const b = await p.box('.sv-svg');
      await right(p, { x: b.left + 40, y: b.top + 40 });
      const same = ['Fit to Window (F)', 'Find (Ctrl+F)', '-', 'Show Overview', 'Expand All (Ctrl+K Ctrl+J)', 'Collapse All (Ctrl+K Ctrl+0)', '-', 'Reload'];
      assert.deepEqual(await rows(p), same);
      await right(p, { x: b.left + b.w - 4, y: b.top + b.h - 4 });
      assert.deepEqual(await rows(p), same);
      await inside(p);
      await into(p, 'Find');
      await p.see('.find-box');
    });
    check('a line of the map: Show Details', async (p) => {
      await open(p);
      await p.until(() => document.querySelector('.sv-zoom-n').innerText !== '100%');
      await sleep(400);
      const at = await p.js(() => { const e = document.querySelector('.se-hit'); const q = e.getPointAtLength(e.getTotalLength() / 2); const m = e.getScreenCTM(); return { x: q.x * m.a + m.e, y: q.y * m.d + m.f }; });
      await right(p, at);
      assert.deepEqual(await rows(p), ['Show Details']);
      await into(p, 'Show Details');
      assert.equal(await panel(p), 'Details');
    });
    check('a box on the Code map has a menu, as a part on the System map has', async (p) => {
      await open(p, 'map');
      await p.see('.map-svg .n');
      await right(p, '.map-svg .n');
      assert.ok((await rows(p)).includes('Copy Name'), 'lay has no menu there');
    });
    check('a part in the list: its rows, and Open, Show on the Map', async (p) => {
      await open(p, 'function');
      const at = '.side-bar .tree-row :: parcel-webhook';
      await right(p, at);
      assert.deepEqual(await rows(p), ['Open', 'Show on the Map', 'Show Details', '-', 'Show on the Code Map', 'Open in Editor', '-', 'Copy Name', 'Copy Relative Path']);
      await into(p, 'Show on the Map');
      assert.equal(await shown(p), 'System map');
      await right(p, at, 'Open');
      assert.equal(await shown(p), 'parcel-webhook');
    });
    check('a group of parts in the list has no menu of the browser either', async (p) => {
      await open(p, 'function');
      await p.js(() => void window.addEventListener('contextmenu', (e) => (window.__own = e.defaultPrevented)));
      await right(p, '.side-bar .tree-row :: Runs');
      assert.deepEqual([await p.count('.menu-list'), await p.js('window.__own')], [0, true]);
    });
    check('a file in the list: its rows, and what each does', async (p) => {
      await open(p, 'map');
      const at = '.side-bar .tr[title^="lay.ts"]';
      await p.see(at);
      await right(p, at);
      const has = await rows(p);
      assert.deepEqual(has.slice(0, 4), ['Show on the Code Map', 'Show Calls', 'About This', '-']);
      await into(p, 'Show Calls');
      assert.equal(await shown(p), 'Calls');
      await right(p, at, 'About This');
      assert.equal(await shown(p), 'About lay.ts');
      await right(p, at, 'Show on the Code Map');
      assert.equal(await shown(p), 'Code map');
      await right(p, at, 'Copy Name');
      assert.equal(await p.copied(), 'lay.ts');
    });
    check('a file in the list can be opened in the editor and its path copied, as in every other list', async (p) => {
      await open(p, 'map');
      await p.see('.side-bar .tr[title^="lay.ts"]');
      await right(p, '.side-bar .tr[title^="lay.ts"]');
      assert.deepEqual((await rows(p)).slice(4), ['Open in Editor', '-', 'Copy Name', 'Copy Path']);
    });
    check('a row of All Code: its rows, Open in Editor and Copy Path', async (p) => {
      await open(p, 'table');
      await p.see('table tbody tr');
      await right(p, 'table tbody tr');
      assert.deepEqual(await rows(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path']);
      await into(p, 'Copy Path');
      assert.match(await p.copied(), /^[\w./-]+\.tsx?:\d+$/);
      await right(p, 'table tbody tr', 'Open in Editor');
      assert.match(p.asked.at(-1), /^vscode:\/\/file\//);
    });
    check('a row of Calls: its rows, and Start Again from Here on all but the first', async (p) => {
      await open(p, 'table');
      await p.fill('input[data-find]', 'handler');
      await p.until(() => document.querySelector('table tbody tr')?.innerText.startsWith('handler'));
      await right(p, 'table tbody tr', 'Show Calls');
      const at = '.pages .tree-row';
      await p.see(`${at}[aria-level="2"]`);
      await right(p, at);
      assert.deepEqual(await rows(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path']);
      await p.press('Escape');
      const name = (await p.text(`${at}[aria-level="2"]`)).split('\n')[0];
      await right(p, `${at}[aria-level="2"]`);
      assert.deepEqual(await rows(p), ['Start Again from Here', '-', 'Show Calls', 'About This', '-', 'Copy Name']);
      await into(p, 'Start Again from Here');
      await p.until((n) => document.querySelector('.pages .tree-row').innerText.startsWith(n), { args: [name] });
    });
    check('a line of code in the details, and a row of About This: their rows', async (p) => {
      await open(p, 'table');
      await p.fill('input[data-find]', 'APP_ID');
      // it is the first row without the filter too: the filter has worked when it is the only one
      await p.until(() => { const all = [...document.querySelectorAll('table tbody tr')]; return all.length === 1 && all[0].innerText.startsWith('APP_ID'); });
      await p.click('table tbody tr');
      await right(p, '.details .site-line');
      assert.deepEqual(await rows(p), ['Open in Editor', 'Copy Path']);
      await into(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/shipping/src/constants/universal-identifiers.ts:1');
      await p.goto('#tab=summary');
      await right(p, '.pages .row :: announceParcel');
      assert.deepEqual(await rows(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path']);
      await into(p, 'Copy Name');
      assert.equal(await p.copied(), 'announceParcel');
    });
    check('a problem: its rows, and what each does', async (p) => {
      await open(p, 'broken');
      const at = '.pages .tree-row[aria-level="2"]';
      await p.see(at);
      await right(p, at);
      assert.deepEqual(await rows(p), ['Show on the System Map', 'Show on the Code Map', 'Open in Editor', '-', 'Copy', 'Copy Message']);
      await into(p, 'Copy Message');
      assert.match(await p.copied(), /^Unknown node "hooks\.slack\.com"/);
      await right(p, at, 'Copy');
      assert.match(await p.copied(), /^lay\.ts:9:34 .*: Unknown node/);
      await right(p, at, 'Show on the Code Map');
      await p.until(() => document.querySelector('.tab-strip [aria-selected=true]').innerText.trim() === 'Code map');
      await p.press('3');
      await right(p, at, 'Show on the System Map');
      await p.until(() => document.querySelector('.tab-strip [aria-selected=true]').innerText.trim() === 'System map');
      await p.press('3');
      await right(p, at, 'Open in Editor');
      assert.match(p.asked.at(-1), /lay\.ts:9(:34)?$/);
    });
    check('Escape, a click beside it and another right click close the menu, and the arrows move in it', async (p) => {
      await open(p);
      await right(p, NODE);
      await p.press('ArrowDown');
      assert.equal(await focus(p), 'Show Details');
      await p.press('ArrowUp');
      assert.equal(await focus(p), 'Copy Relative Path');
      await p.press('Escape');
      assert.equal(await p.count('.menu-list'), 0);
      await right(p, NODE);
      await p.click('.side-title');
      assert.equal(await p.count('.menu-list'), 0);
      await right(p, NODE);
      await right(p, '.side-bar .tree-row :: Stripe');
      assert.equal(await p.count('.menu-list'), 1);
      assert.ok((await rows(p)).includes('Show on the Map'));
    });
    check('a right click on the bars around the page never shows the menu of the browser; in a field it does', async (p) => {
      await open(p);
      await p.js(() => void window.addEventListener('contextmenu', (e) => (window.__own = e.defaultPrevented)));
      const foreign = [];
      for (const at of ['.title-row .search-field', '.side-title', '.status-item[data-id=problems]', '.path-bar', '.side-filter input']) {
        await p.js('window.__own = undefined');
        await p.click(at, { button: 'right' });
        if ((await p.js('window.__own')) === false) foreign.push(at);
      }
      assert.deepEqual(foreign, ['.side-filter input']);
    });
  });

  group('Command list', () => {
    check('opens with ">" and the first row marked; the field has the focus', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      assert.deepEqual([await p.attr('.pal-in input', '.value'), await marked(p), await p.attr('.pal', 'aria-label')], ['>', (await names(p))[0], 'Commands']);
      assert.equal(await p.js(() => document.activeElement === document.querySelector('.pal-in input')), true);
      assert.deepEqual([await p.nameless(), await p.cutOff('.pal')], [[], []]);
    });
    check('is in the order of the letters, and shows the key of each', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      const all = await names(p);
      assert.deepEqual(all, [...all].sort((a, b) => a.localeCompare(b)));
      assert.equal(await p.js(() => [...document.querySelectorAll('.pal-row')].find((r) => r.innerText.startsWith('View: Toggle Panel Vis')).querySelector('.caps').getAttribute('aria-label')), 'Ctrl+J');
    });
    check('finds by parts of words in any order, and marks what was typed', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      await p.type('THEME col');
      assert.deepEqual(await names(p), ['Preferences: Color Theme']);
      assert.deepEqual(await p.texts('.pal-row mark'), ['Col', 'Theme']);
    });
    check('says when nothing has that name, and Enter then does nothing', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      await p.type('no such command');
      assert.deepEqual(await p.texts('.pal-hint'), ['No matching commands']);
      await p.press('Enter');
      assert.equal(await p.count('.pal'), 1);
      await p.press('ArrowDown');
      await p.press('Escape');
      assert.equal(await p.count('.pal'), 0);
    });
    check('no name says a word twice', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      assert.deepEqual((await names(p)).filter((n) => /^(\w+): \1 /.test(n)), []);
    });
    check('up and down go round, Page Down and Page Up go ten rows, and the marked row is in sight', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      const all = await names(p);
      const go = async (key) => (await p.press(key), marked(p));
      assert.equal(await go('ArrowUp'), all.at(-1));
      const seen = await p.js(() => { const [row, list] = ['.pal-row.on', '.pal-list'].map((c) => document.querySelector(c).getBoundingClientRect()); return row.bottom <= list.bottom + 1 && row.top >= list.top - 1; });
      assert.ok(seen, 'the last row is out of sight');
      assert.equal(await go('ArrowDown'), all[0]);
      assert.equal(await go('PageDown'), all[10]);
      assert.equal(await go('PageUp'), all[0]);
    });
    check('scrolls with the wheel to its last row', async (p) => {
      await p.size(1400, 420);
      await open(p);
      await p.press('Ctrl+Shift+P');
      await p.wheel('.pal-list', 5000);
      const [end, list, high] = await p.js(() => [[...document.querySelectorAll('.pal-row')].at(-1).getBoundingClientRect().bottom, document.querySelector('.pal-list').getBoundingClientRect().bottom, innerHeight]);
      assert.ok(end <= list + 1 && list <= high, `the last row ends at ${end}, the list at ${list}`);
    });
    check('a click runs a command; those used last come first, with the names of both groups, also after a reload', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      assert.equal(await p.count('.pal-group'), 0);
      await p.type('Toggle Panel');
      await p.click('.pal-row');
      assert.equal(await panel(p), 'Details');
      await runCommand(p, 'Help: Welcome');
      assert.equal(await shown(p), 'Welcome');
      const first = async () => (await p.press('Ctrl+Shift+P'), [(await names(p)).slice(0, 2), await p.texts('.pal-group')]);
      const want = [['Help: Welcome', 'View: Toggle Panel Visibility'], ['recently used', 'other commands']];
      assert.deepEqual(await first(), want);
      await p.reload();
      assert.deepEqual(await first(), want);
    });
    check('remembers eight, and damaged memory does no harm', async (p) => {
      await p.before(`localStorage.setItem('lay.commands', '{"no list"')`);
      await open(p);
      for (const name of ['Go to Timers', 'Go to Your Map', 'Go to All Code', 'Go to Calls', 'Go to About', 'Go to Import', 'Go to Functions', 'Go to Connect', 'Help: Welcome']) {
        await p.press('Ctrl+Shift+P');
        await p.type(name);
        await p.press('Enter');
      }
      assert.equal(JSON.parse(await p.js(`localStorage.getItem('lay.commands')`)).length, 8);
    });
    check('has only what applies now', async (p) => {
      await open(p, 'map');
      const has = async (word) => { await p.press('Ctrl+Shift+P'); await p.type(word); const n = await names(p); await p.press('Escape'); return n; };
      assert.deepEqual(await has('Show Overview'), []);
      assert.deepEqual(await has('Open Folder'), []);
      assert.deepEqual(await has('Kit'), []);
      assert.deepEqual(await has('Output'), []);
      assert.deepEqual(await has('Close What Is Open'), []);
      assert.deepEqual(await has('Secondary'), ['View: Toggle Secondary Side Bar Visibility']);
    });
    check('Escape and a click beside it close it, and the focus goes back', async (p) => {
      await open(p);
      await p.click('.side-filter input');
      await p.press('Ctrl+Shift+P');
      await p.press('Escape');
      assert.equal(await focus(p), 'Filter the parts');
      await p.press('Ctrl+Shift+P');
      await p.click({ x: 1300, y: 700 });
      assert.equal(await p.count('.pal'), 0);
    });
    check('without the ">" it is the search, and with it the commands again', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      await p.press('Backspace');
      assert.deepEqual([await p.attr('.pal', 'aria-label'), await names(p)], ['Search', ['Show and Run Commands']]);
      await p.type('>panel');
      assert.ok((await names(p)).includes('View: Toggle Panel Visibility'));
    });
    check('is inside a narrow and low window', async (p) => {
      await p.size(620, 420);
      await open(p);
      await p.press('Ctrl+Shift+P');
      const [left, right, bottom] = await p.js(() => { const r = document.querySelector('.pal').getBoundingClientRect(); return [r.left, r.right, r.bottom]; });
      assert.ok(left >= 0 && right <= 620 && bottom <= 420, `${left} ${right} ${bottom}`);
    });
  });

  group('Search', () => {
    check('opens empty with Ctrl+P, "/" and a click on the field, and says what it can do', async (p) => {
      await open(p);
      for (const how of [() => p.press('Ctrl+P'), () => p.press('/'), () => p.click('.search-field')]) {
        await how();
        assert.deepEqual([await p.attr('.pal-in input', '.value'), await names(p)], ['', ['Show and Run Commands']]);
        await p.press('Escape');
      }
      await p.press('Ctrl+P');
      assert.equal(await p.attr('.pal-in input', 'placeholder'), 'Search parts and code by name (type > for commands)');
    });
    check('"Show and Run Commands" shows the commands with a click', async (p) => {
      await open(p);
      await p.press('Ctrl+P');
      await p.click('.pal-row');
      assert.ok((await names(p)).length > 20);
    });
    check('"Show and Run Commands" is marked, and Enter takes it', async (p) => {
      await open(p);
      await p.press('Ctrl+P');
      assert.equal(await marked(p), 'Show and Run Commands');
      await p.press('Enter');
      assert.ok((await names(p)).length > 20, 'nothing happened');
    });
    check('Ctrl+P goes from the commands back to the search', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      await p.press('Ctrl+P');
      assert.equal(await p.attr('.pal-in input', '.value'), '');
      await p.type('>');
      await p.press('Ctrl+P');
      assert.equal(await p.attr('.pal-in input', '.value'), '', 'after a typed ">"');
    });
    check('finds parts first and then code, each with its place, and marks what was typed', async (p) => {
      await open(p);
      await search(p, 'parcel');
      await p.until(() => document.querySelectorAll('.pal-row').length > 4);
      const found = await p.texts('.pal-row');
      assert.deepEqual(found.slice(0, 2), ['parcel\nobject · Twenty', 'parcel-webhook\nfunction · Shipping']);
      assert.ok(found.includes('parcel.object.ts\napps/shipping/src/objects/parcel.object.ts'), found.join('\n'));
      assert.equal((await p.texts('.pal-row mark')).filter((m) => m.toLowerCase() !== 'parcel').length, 0);
      assert.equal(await p.count('.pal-row .icon'), found.length);
    });
    check('opens a function, a table, an outside service and a file each on its page', async (p) => {
      await open(p, 'timers');
      for (const [name, tab] of [['parcel-webhook', 'parcel-webhook'], ['parcel', 'parcel'], ['Stripe', 'System map'], ['checkout.ts', 'Code map']]) {
        await search(p, name);
        await p.click(`.pal-row .pal-name :: ${name}`);
        await p.until((t) => document.querySelector('.tab-strip [aria-selected=true]').innerText.trim() === t, { args: [tab], what: tab });
        assert.equal(await p.count('.pal'), 0);
      }
    });
    check('a click shows it in the preview tab, Enter keeps the tab', async (p) => {
      await open(p);
      const kept = () => p.js(() => getComputedStyle(document.querySelector('.page-tab.on .page-tab-text, [aria-selected=true] .page-tab-text')).fontStyle);
      await search(p, 'parcel-webhook');
      await p.click('.pal-row');
      assert.equal(await kept(), 'italic');
      await search(p, 'nightly-sweep');
      await p.press('Enter');
      assert.deepEqual([await shown(p), await kept()], ['nightly-sweep', 'normal']);
    });
    check('says when nothing has that name', async (p) => {
      await open(p);
      await p.press('Ctrl+P');
      await p.type('zzzz');
      await p.see('.pal-hint :: No matching results');
      await p.press('Enter');
      assert.equal(await p.count('.pal'), 1);
    });
    check('finds "parcel-webhook" with two words, as VS Code finds a file', async (p) => {
      await open(p);
      await p.press('Ctrl+P');
      await p.type('parcel webhook');
      await sleep(500);
      assert.ok((await names(p)).includes('parcel-webhook'), (await p.texts('.pal-hint')).join());
    });
    check('takes signs, spaces around and a very long text as text', async (p) => {
      await open(p);
      await search(p, '  stripe ');
      assert.equal((await names(p))[0], 'Stripe');
      for (const text of ['<b>x</b>', '\\ [ ( * ? %', 'x'.repeat(600)]) {
        await p.fill('.pal-in input', text);
        await p.see('.pal-hint :: No matching results');
      }
      const wide = await p.js(() => [document.querySelector('.pal').scrollWidth - document.querySelector('.pal').clientWidth, document.documentElement.scrollWidth - innerWidth]);
      assert.deepEqual(wide, [0, 0]);
    });
    check('says why when the code cannot be searched', async (p) => {
      await p.before(`(() => { const real = window.fetch; window.fetch = (...a) => String(a[0]).includes('/api/search') ? Promise.resolve(new Response('{"error":"The scan is gone"}', { status: 200 })).then(() => new Response('{"error":"The scan is gone"}', { status: 500 })) : real(...a); })()`);
      await open(p);
      await p.press('Ctrl+P');
      await p.type('checkout');
      await p.until(() => /could not be searched: The scan is gone/.test(document.querySelector('.pal-hint')?.innerText ?? ''));
    });
    check('says that parts are still being read, and finds code meanwhile', async (p) => {
      await p.before(`(() => { const real = window.fetch; window.fetch = (...a) => /\\/api\\/system(\\?|$)/.test(String(a[0])) ? new Promise(() => {}) : real(...a); })()`);
      await p.goto('#tab=map');
      await p.press('Ctrl+P');
      assert.deepEqual(await p.texts('.pal-hint'), ['Your parts are still being read: this finds code only']);
      await p.type('checkout');
      await p.see('.pal-row .pal-name :: checkout.ts');
    });
    check('closed while it is still searching, it stays closed and nothing opens', async (p) => {
      await told(p, '/search', { wait: 'open' });
      await open(p);
      await p.press('Ctrl+P');
      await p.type('checkout');
      await p.until(() => window.__asked.some((a) => a.includes('/api/search')), { what: 'the search to be asked' });
      await p.press('Enter');
      await p.press('Escape');
      await p.js(() => window.__open());
      await sleep(500);
      assert.deepEqual([await p.count('.pal'), await tabs(p)], [0, ['System map']]);
    });
    check('shows the last thing typed, not a late answer to an older one', async (p) => {
      await p.before(`(() => { const real = window.fetch; window.fetch = async (...a) => { const url = String(a[0]); if (url.includes('/api/search') && !url.includes('checkout')) await new Promise((r) => setTimeout(r, 600)); return real(...a); }; })()`);
      await open(p);
      await p.press('Ctrl+P');
      await p.type('parcel');
      await sleep(200);
      await p.fill('.pal-in input', 'checkout');
      await p.see('.pal-row .pal-name :: checkout.ts');
      await sleep(900);
      assert.ok((await names(p)).every((n) => /checkout/i.test(n)), (await names(p)).join());
    });
  });
}
