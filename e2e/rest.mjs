/**
 * What the other lists leave out, in the page of a project: Welcome, addresses, what was saved before, answers of the server that
 * are late, wrong or in part, maps that cannot be drawn, the menu key, touch and copying. rest-2.mjs has odd names, odd files,
 * Git folders and the commands of the window without a folder.
 */
import assert from 'node:assert/strict';
import { APPS, MAIN, MONEY, STORE, WEBSITE, at, hash, row as rowOf, shop, still, wait } from './code.mjs';
import * as sys from './system.mjs';
import { asked, box, has, row, shown, tabs } from './window.mjs';

export const title = 'What is left: Welcome, addresses, saved things, answers that are late, wrong or in part, menu key, touch, copying';
export const project = { folder: 'examples/system-demo', prepare: shop };

/**
 * What the page is told in place of what lay's server says. `path`: under /api. `change`: a function (in the page) from
 * the real answer to the one it gets. `status` with `error`: a refusal. `wait`: ms, or 'open' until `window.__open()`.
 * `times`: only so many times.
 */
export const told = (p, path, { change, status, error, wait, times = Infinity } = {}) =>
  p.before(`(() => {
    const rules = (window.__told ??= []);
    rules.push({ path: ${JSON.stringify(path)}, change: ${change ? `(${change})` : 'undefined'}, status: ${JSON.stringify(status)}, error: ${JSON.stringify(error)}, wait: ${JSON.stringify(wait)}, times: ${times === Infinity ? 'Infinity' : times} });
    if (rules.length > 1) return;
    const real = window.fetch.bind(window);
    window.__asked = [];
    window.__gate = new Promise((open) => (window.__open = open));
    window.fetch = async (to, init) => {
      const url = new URL(typeof to === 'string' ? to : to.url, location.href);
      window.__asked.push(url.pathname + url.search);
      const rule = rules.find((r) => url.pathname === '/api' + r.path && r.times > 0);
      if (!rule) return real(to, init);
      rule.times--;
      if (rule.wait === 'open') await window.__gate;
      else if (rule.wait) await new Promise((r) => setTimeout(r, rule.wait));
      const answer = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (rule.status) return answer({ error: rule.error ?? 'out of order' }, rule.status);
      const res = await real(to, init);
      if (!rule.change) return res;
      const data = await res.json();
      return answer(rule.change(data, url) ?? data, res.status);
    };
  })()`);

const many = (n, folder = 'C:\\work\\') => Array.from({ length: n }, (_, i) => `${folder}shop-${i + 1}`);
/** Has this the focus? */
const held = (p, css) => p.js((css) => !!document.activeElement?.matches(css), css);
const focus = (p, css) => p.js((css) => document.querySelector(css).focus(), css);
const card = (p, name) => p.click(`.wel-card b :: ${name}`);

export default function ({ group, check }) {
  group('Welcome of an open project', () => {
    check('"Open Now" names the project with its parts and links, and goes back to its map', async (p) => {
      await p.goto('#tab=welcome');
      await p.until(() => /^system-demo\s+\d+ parts, \d+ links$/.test(document.querySelector('.wel-card').innerText), { what: 'the name and the numbers' });
      await card(p, 'system-demo');
      assert.equal(await shown(p), 'System map');
    });
    check('of a project without parts "Open Now" goes to the Code map, and does not count what is not there', async (p) => {
      await told(p, '/meta', { change: (d) => void (d.parts = { ...d.parts, parts: 0, links: 0 }) });
      await p.goto('#tab=welcome');
      await p.until(() => /^system-demo\s+Go back to its map$/.test(document.querySelector('.wel-card').innerText), { what: 'the name, without numbers' });
      await card(p, 'system-demo');
      assert.equal(await shown(p), 'Code map');
    });
    check('one part and one link are said so', async (p) => {
      await told(p, '/meta', { change: (d) => void (d.parts = { ...d.parts, parts: 1, links: 1 }) });
      await p.goto('#tab=welcome');
      await p.until(() => /1 part, 1 link$/.test(document.querySelector('.wel-card').innerText), { what: '1 part, 1 link' });
    });
    check('"Read the Guide" opens the guide outside lay, and the page stays', async (p) => {
      await p.goto('#tab=welcome');
      await card(p, 'Read the Guide');
      assert.deepEqual(p.opened, ['https://github.com/ShadowsKeep/lay#readme']);
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('"Add a Language or Framework" opens Packs, "Connect an AI Assistant" its page', async (p) => {
      await p.goto('#tab=welcome');
      await card(p, 'Add a Language or Framework');
      assert.equal(await shown(p), 'Packs');
      assert.equal(await p.text('.side-title'), 'Packs');
      await p.goto('#tab=welcome');
      await card(p, 'Connect an AI Assistant');
      assert.equal(await shown(p), 'Connect AI');
    });
    check('five other folders are listed, "More..." has all of them in the box at the top', async (p) => {
      await p.app({ recent: many(8) });
      await p.goto('#tab=welcome');
      assert.deepEqual(await p.texts('.wel-recent .text-link'), ['shop-1', 'shop-2', 'shop-3', 'shop-4', 'shop-5', 'More...']);
      await p.click('.wel-recent .text-link :: More...');
      await p.see('.pal');
      assert.equal(await p.count('.pal-row'), 8);
      await p.type('shop-7');
      await p.press('Enter');
      assert.deepEqual(asked(p), ['lay:recent/6']);
    });
    check('the folder that is open is not among the others, however its path is written', async (p, server) => {
      const slashes = server.project.replaceAll('/', '\\');
      await p.app({ recent: [slashes, `${slashes.replaceAll('\\', '/').toUpperCase()}/`, 'C:\\work\\shop'] });
      await p.goto('#tab=welcome');
      // before that the page does not know which folder is open
      await p.until(() => document.querySelector('.wel-card')?.innerText.startsWith('system-demo'), { what: 'the name of the project' });
      const names = await p.texts('.wel-recent .text-link');
      assert.deepEqual(process.platform === 'win32' ? names : names.slice(-1), ['shop']);
      await p.click('.wel-recent .text-link :: shop');
      assert.deepEqual(asked(p), ['lay:recent/2']);
    });
    check('beside the name of a folder stands where it is, and on hover the whole path', async (p) => {
      await p.app({ recent: ['C:\\work\\clients\\shop', '/home/me/site'] });
      await p.goto('#tab=welcome');
      assert.deepEqual(await p.texts('.wel-recent .wel-path'), ['C:\\work\\clients', '/home/me']);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.wel-recent .text-link')].map((e) => e.title)), ['C:\\work\\clients\\shop', '/home/me/site']);
    });
    check('a very long folder name stays inside its column, also in a narrow window', async (p) => {
      await p.app({ recent: [`C:\\work\\${'a-very-long-name-'.repeat(12)}shop`, `C:\\${'deep\\'.repeat(40)}site`] });
      for (const [w, h] of [[1400, 900], [620, 700], [400, 420]]) {
        await p.size(w, h);
        await p.goto('#tab=welcome');
        const out = await p.js(() => { const b = document.querySelector('.welcome').getBoundingClientRect(); return [...document.querySelectorAll('.welcome *')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > b.right + 1 && !e.closest('.wel-recent > *')).map((e) => e.className || e.tagName); });
        assert.deepEqual(out, [], `${w} x ${h}`);
        assert.equal(await p.js(() => document.querySelector('.page.scroll').scrollWidth <= document.querySelector('.page.scroll').clientWidth), true, `${w} x ${h} scrolls sideways`);
        assert.deepEqual(await p.cutOff('.welcome'), [], `${w} x ${h}`);
      }
    });
    check('a folder that is opened meanwhile in the app comes into the list at once', async (p) => {
      await p.app({ recent: [] });
      await p.goto('#tab=welcome');
      assert.equal(await p.count('.wel-recent'), 0);
      await p.js(() => { window.layDesktop = { recent: ['C:\\work\\new'], bare: true, maximized: false }; window.dispatchEvent(new Event('lay-desktop')); });
      await p.see('.wel-recent .text-link :: new');
    });
    check('"Show welcome page on startup" is saved both ways, and is the setting Startup Editor', async (p) => {
      const saved = () => p.js(() => JSON.parse(localStorage.getItem('lay.settings') ?? '{}')['workbench.startupEditor'] ?? 'default');
      await p.app();
      await p.goto('#tab=welcome');
      assert.equal(await p.attr('.wel-again input', '.checked'), true);
      await p.click('.wel-again');
      assert.equal(await saved(), 'none');
      await p.reload();
      assert.equal(await p.attr('.wel-again input', '.checked'), false);
      await p.press('Ctrl+,');
      await p.see('.set select');
      assert.equal(await p.js(() => [...document.querySelectorAll('.set')].find((s) => /Startup Editor/.test(s.innerText)).querySelector('select').selectedOptions[0].textContent), 'None');
      await p.press('Escape');
      await p.click('.wel-again');
      assert.equal(await saved(), 'default');
    });
    check('the tick of "Show welcome page on startup" can be reached with Tab and set with Space', async (p) => {
      await p.app();
      await p.goto('#tab=welcome');
      await p.js(() => [...document.querySelectorAll('.wel-card')].at(-1).focus());
      await p.press('Tab');
      await p.press('Space');
      assert.equal(await p.attr('.wel-again input', '.checked'), false);
    });
    check('is there while the parts are still being read, and its card then has their number', async (p) => {
      await told(p, '/meta', { times: 1, change: (d) => void (d.parts = { state: 'pending' }) });
      await p.goto('#tab=welcome');
      assert.match(await p.text('.wel-card'), /\d+ parts, \d+ links$|Go back to its map$/);
      await p.until(() => /parts, /.test(document.querySelector('.wel-card').innerText), { what: 'the number of parts' });
    });
  });

  group('The empty window, after Welcome itself is closed', () => {
    const empty = async (p) => {
      await p.goto('#tab=welcome');
      await p.click('.page-tab-close');
      await p.see('.empty-keys');
    };
    check('in the app: its rows, each with its key', async (p) => {
      await p.app({ recent: many(2) });
      await empty(p);
      assert.deepEqual(await p.texts('.empty-keys .grow'), ['Show the System Map', 'Show the Code Map', 'Go to Part, File or Code', 'Show All Commands', 'Welcome', 'Close Folder']);
      const keys = await p.js(() => [...document.querySelectorAll('.empty-keys button')].map((b) => b.querySelector('.caps')?.getAttribute('aria-label') ?? ''));
      assert.deepEqual(keys, ['Ctrl+Shift+E', '2', 'Ctrl+P', 'Ctrl+Shift+P', '', 'Ctrl+K F']);
    });
    check('in a browser there is no "Close Folder"', async (p) => {
      await empty(p);
      assert.deepEqual((await p.texts('.empty-keys .grow')).slice(-1), ['Welcome']);
    });
    for (const [text, is, want] of [
      ['Show the Code Map', shown, 'Code map'],
      ['Welcome', shown, 'Welcome'],
      ['Go to Part, File or Code', (p) => p.attr('.pal input', '.value'), ''],
      ['Show All Commands', (p) => p.attr('.pal input', '.value'), '>'],
    ])
      check(`"${text}" does what it says`, async (p) => {
        await empty(p);
        await p.click(`.empty-keys button :: ${text}`);
        assert.equal(await is(p), want);
      });
    check('the panel, the side bar and the status bar still work, and the row of the path is empty', async (p) => {
      await empty(p);
      await p.press('Ctrl+J');
      await p.see('.panel');
      assert.ok(await has(p, '.side-bar'));
      await p.see('.status-bar button');
      assert.equal(((await p.text('.path-bar')) ?? '').trim(), '');
    });
    for (const [w, h] of [[1400, 900], [620, 700], [900, 420], [400, 270]])
      check(`${w} x ${h}: all of it can be read`, async (p) => {
        await p.app({ recent: many(2) });
        await p.size(w, h);
        await empty(p);
        assert.deepEqual(await p.cutOff('.pages'), []);
        assert.deepEqual(await p.nameless(), []);
        await p.click('.empty-keys button :: Close Folder');
        assert.deepEqual(asked(p), ['lay:close-folder']);
      });
  });

  group('Addresses', () => {
    const to = async (p, hash, tab) => {
      await p.goto(hash);
      assert.equal(await shown(p), tab, hash);
    };
    check('one that names no page opens the map that it is about', async (p) => {
      for (const [hash, tab] of [
        ['#sel=file:lay.ts', 'Code map'],
        ['#x=chunk:apps', 'Code map'],
        ['#k=imports', 'Code map'],
        ['#near=2', 'System map'],
        ['', 'System map'],
      ]) {
        await p.send('Page.navigate', { url: 'about:blank' });
        await to(p, hash, tab);
        await p.js(() => sessionStorage.clear());
      }
    });
    check('names of pages that are not there open the nearest one, or the usual one', async (p) => {
      for (const [hash, tab] of [
        ['#tab=source', 'Code map'],
        ['#tab=kitImport', 'Packs'],
        ['#tab=kitExport', 'Packs'],
        ['#tab=fields', 'Functions and routes'],
        ['#tab=security', 'Security'],
        ['#tab=weather', 'System map'],
        ['#tab=nothing', 'System map'],
        ['#tab=', 'System map'],
        ['#', 'System map'],
      ]) {
        await p.send('Page.navigate', { url: 'about:blank' });
        await to(p, hash, tab);
        assert.deepEqual(await tabs(p), [tab], hash);
        await p.js(() => sessionStorage.clear());
      }
    });
    check('with rubbish in it opens the page that it names, and picks nothing', async (p) => {
      for (const hash of ['#tab=map&sel=%E0%A4%A', '#tab=map&edge=chunk:apps', '#tab=map&edge=%ZZ,%ZZ', '#tab=map&&&=&sel=&x=,,%&k=nonsense', '#tab=system&sys=%E0%A4%A&near=9']) {
        await p.send('Page.navigate', { url: 'about:blank' });
        await p.goto(hash);
        assert.equal(await shown(p), hash.startsWith('#tab=map') ? 'Code map' : 'System map', hash);
        await p.js(() => new Promise((r) => setTimeout(r, 250)));
        assert.equal(await p.count('.pages [role=alert]'), 0, hash);
      }
    });
    check('a part, a record or a pack that is not there: the page says so, and offers a way on', async (p) => {
      for (const [hash, says, way] of [
        ['#tab=function&sys=fn:gone', /This is no longer in the scan\./, 'Close the tab'],
        ['#tab=fields&sys=object:gone', /This is no longer in the scan\./, 'Close the tab'],
        ['#tab=packs&pack=gone', /This pack is no longer in the scan\./, undefined],
      ]) {
        await p.send('Page.navigate', { url: 'about:blank' });
        // what it says stands in a ".waiting", so this page never looks ready
        await p.goto(hash, { ready: '' });
        await p.until((says) => new RegExp(says).test(document.querySelector('.pages').innerText), { args: [says.source], what: `${hash} to say ${says}` });
        if (way) {
          await p.click(`.pages button :: ${way}`);
          assert.equal(await shown(p), 'Welcome', hash);
        }
      }
    });
    check('that is changed by hand while the page is open goes there, and Back comes from there', async (p) => {
      await p.goto('#tab=system');
      await p.js(() => (location.hash = '#tab=timers'));
      await p.see('.page-tab.on :: Timers');
      await p.js(() => (location.hash = '#tab=map&sel=file:lay.ts'));
      await p.see('.page-tab.on :: Code map');
      await p.press('Alt+ArrowLeft');
      await p.see('.page-tab.on :: Timers');
    });
    check('is the same again when it is opened in another window: page, choice, open folders and boxes', async (p) => {
      await p.goto('#tab=map');
      await p.goto('#tab=map&sel=file:lay.ts&x=chunk:apps,package:apps/shipping&k=imports&ext=1&nt=1');
      const now = await p.js('location.hash');
      await p.js(() => sessionStorage.clear());
      await p.send('Page.navigate', { url: 'about:blank' });
      await p.goto(now);
      await p.js(() => new Promise((r) => setTimeout(r, 300)));
      assert.equal(await p.js('location.hash'), now);
      for (const part of ['tab=map', 'sel=file:lay.ts', 'k=imports', 'ext=1', 'nt=1']) assert.ok(now.includes(part), `${now} has no ${part}`);
    });
  });

  group('What was saved before', () => {
    const first = (p, code) => p.before(`if (!sessionStorage.getItem('__done')) { sessionStorage.setItem('__done', '1'); ${code} }`);
    const here = (server) => JSON.stringify(server.project.replaceAll('\\', '/'));
    check('the sizes, the theme and the time window of version 0.5.1 still count', async (p) => {
      await first(p, `localStorage.setItem('lay.panes', JSON.stringify({ left: 350, right: 460 })); localStorage.setItem('lay.theme', 'light'); localStorage.setItem('lay.live.window', '3600000');`);
      await p.goto('#tab=map');
      assert.equal(await p.js(() => document.documentElement.dataset.theme), 'light');
      assert.equal((await box(p, '.side-bar')).w, 350);
      assert.equal((await box(p, '.details')).w, 460);
    });
    for (const [what, text] of [
      ['no JSON', '{{{'],
      ['another shape', '[1,2]'],
      ['tabs that are none', '{"root":ROOT,"main":{"tabs":[null,1,{"page":{}},{"page":{"kind":"gone"}},{"page":{"kind":"source"}}],"active":2}}'],
      ['tabs of another project', '{"root":"/other","main":{"tabs":[{"page":{"kind":"timers"},"preview":false}],"active":0,"recent":["timers"]}}'],
    ])
      check(`tabs that were damaged (${what}) count as none: the window starts as new`, async (p, server) => {
        await first(p, `sessionStorage.setItem('lay.tabs', ${JSON.stringify(text)}.replace('ROOT', JSON.stringify(${here(server)})));`);
        await p.goto('');
        assert.deepEqual(await tabs(p), ['System map']);
      });
    check('of tabs that are there twice, or two in italics, only one comes back', async (p) => {
      await p.goto('');
      const real = await p.js(async () => (await (await fetch('/api/meta')).json()).root);
      const saved = { root: real, main: { tabs: [{ page: { kind: 'system' } }, { page: { kind: 'timers' }, preview: true }, { page: { kind: 'timers' } }, { page: { kind: 'checks' }, preview: true }], active: 7, recent: ['nothing', 'checks'] } };
      await p.before(`if (location.hostname && !window.name) { window.name = 'x'; sessionStorage.setItem('lay.tabs', ${JSON.stringify(JSON.stringify(saved))}); }`);
      await p.send('Page.navigate', { url: 'about:blank' });
      await p.goto('');
      assert.deepEqual(await tabs(p), ['System map', 'Timers', 'Your map']);
      assert.equal(await shown(p), 'Your map');
      assert.equal(await p.js(() => [...document.querySelectorAll('.page-tab')].filter((t) => t.classList.contains('preview')).length), 1);
    });
    check('sizes that make no sense count as nothing', async (p) => {
      await first(p, `localStorage.setItem('lay.sizes', JSON.stringify({ side: -5, second: 'x', panel: 1e9, sideOpen: 'yes', panelOpen: 1 }));`);
      await p.goto('#tab=map');
      assert.ok((await box(p, '.side-bar')).w >= 170);
      assert.ok((await box(p, '.page')).w > 300);
      await p.press('Ctrl+J');
      if (await has(p, '.panel')) assert.ok((await box(p, '.panel')).h < 800);
    });
    check('a browser that keeps nothing (its storage is off): every page opens, and settings count until a reload', async (p) => {
      await p.before(`for (const which of ['localStorage', 'sessionStorage']) Object.defineProperty(window, which, { get() { throw new DOMException('off', 'SecurityError'); } });`);
      await p.goto('#tab=system');
      for (const page of ['Timers', 'Your map']) await row(p, page);
      await p.press('Ctrl+K Ctrl+T');
      await p.type('Light');
      await p.press('Enter');
      assert.equal(await p.js(() => document.documentElement.dataset.theme), 'light');
      await p.press('Ctrl+B');
      assert.equal(await has(p, '.side-bar'), false);
      assert.deepEqual(await tabs(p), ['System map', 'Your map']);
    });
    check('two hundred steps later Back still goes one step at a time', async (p) => {
      await p.goto('#tab=system');
      // thirty at a time: the page has 20 seconds for an answer
      for (let part = 0; part < 7; part++) await p.js(async () => { for (let i = 0; i < 30; i++) { location.hash = i % 2 ? '#tab=timers' : '#tab=checks'; await new Promise((r) => setTimeout(r, 4)); } });
      const now = await shown(p);
      await p.press('Alt+ArrowLeft');
      const before = await shown(p);
      assert.deepEqual([now, before].sort(), ['Timers', 'Your map']);
      await p.press('Alt+ArrowRight');
      assert.equal(await shown(p), now);
    });
  });

  group('Answers of the server that are late, wrong or empty', () => {
    const says = (p, css, text) => p.until((css, text) => [...document.querySelectorAll(css)].some((e) => e.getClientRects().length && new RegExp(text).test(e.innerText)), { args: [css, text.source], what: `"${css}" to say ${text}` });
    const picked = async (p, id, tab = 'table') => {
      await p.goto(at(tab, { sel: id }));
      await p.see('.code-details');
    };
    check('Details: the other places of a link could not be read: it says why, and they can be asked for again', async (p) => {
      await told(p, '/relation', { status: 500, error: 'the disk is busy', times: 1 });
      await picked(p, MONEY);
      await p.click('.details .some-more :: Show 59 More Places');
      await says(p, '.details', /The other places could not be read: the disk is busy/);
      await p.click('.details .some-more :: Show 59 More Places');
      await p.gone('.details .some-more :: Show 59 More Places');
    });
    check('Details: while they are being read it says so, and the button is away', async (p) => {
      await told(p, '/relation', { wait: 'open' });
      await picked(p, MONEY);
      await p.click('.details .some-more :: Show 59 More Places');
      await says(p, '.details .some-more', /^Reading…$/);
      assert.equal(await p.count('.details .some-more :: Show 59 More Places'), 0);
      await p.js(() => window.__open());
      await p.until(() => document.querySelectorAll('.details .site').length > 55, { what: 'all places' });
    });
    check('Details: of code that is new while the files are read again it says that it is not known yet', async (p) => {
      p.expects('answer 404');
      await told(p, '/meta', { change: (d) => void (d.refreshing = true) });
      await picked(p, 'file:apps/store/src/brand-new.ts');
      await says(p, '.code-details', /is not known yet: the files are being read again/);
      await says(p, '.path-bar', /not known yet: the files are being read again/);
    });
    check('Details: a signature and a description are whole, and "Show the code" turns into "Hide the code"', async (p) => {
      await picked(p, MAIN);
      await p.see('.signature');
      assert.match(await p.text('.doc-text'), /Starts the store/);
      const place = '.details .fact .text-link';
      assert.equal(await p.attr(place, 'title'), 'Show the code');
      await p.click(place);
      await p.see('.details .sv-src');
      assert.equal(await p.attr(place, 'title'), 'Hide the code');
      await p.click(place);
      await p.gone('.details .sv-src');
    });
    check('Details: a line that is not on the map with what is shown now says so', async (p) => {
      await told(p, '/edge', { status: 404, error: 'no such edge' });
      await p.goto(at('map', { edge: [APPS, WEBSITE] }));
      await says(p, '.code-details', /This line is not on the map with what is shown now/);
    });
    check('Details: more links than are listed: it says how many there are', async (p) => {
      await told(p, '/entity', { change: (d) => void d.relations?.forEach((g) => (g.total = g.items.length + 1200)) });
      await picked(p, MONEY);
      await says(p, '.details .some-more', /1,200 more are not listed\./);
    });
    for (const [page, path, waiting, text] of [
      ['table', '/table', /Reading|Loading/, /The .+ could not be read: the disk is busy/],
      ['flow', '/flow', /Reading the calls…/, /The .+ could not be read: the disk is busy/],
      ['summary', '/summary', /Reading/, /The .+ could not be read: the disk is busy/],
      ['cycles', '/cycles', /Reading the imports…/, /The .+ could not be read: the disk is busy/],
    ]) {
      check(`${page}: while it is read the page says so, and then shows it`, async (p) => {
        await told(p, path, { wait: 'open' });
        await p.goto(at(page, { sel: MAIN }));
        await says(p, '.pages', waiting);
        await p.js(() => window.__open());
        await p.until((text) => !new RegExp(text).test(document.querySelector('.pages').innerText), { args: [waiting.source], what: 'the page' });
      });
      check(`${page}: an answer that says what is wrong is shown, and Reload asks again`, async (p) => {
        await told(p, path, { status: 500, error: 'the disk is busy', times: 1 });
        await p.goto(at(page, { sel: MAIN }));
        await says(p, '.pages', text);
        assert.equal(await p.count('.pages [role=alert]'), 1);
        await p.click('.tab-actions button[aria-label="Reload"]');
        await p.until(() => !/could not be read/.test(document.querySelector('.pages').innerText), { what: 'the page after Reload' });
      });
    }
    check('Files: the list could not be read: it says why, and Reload asks again', async (p) => {
      await told(p, '/tree', { status: 500, error: 'the disk is busy', times: 1 });
      await p.goto(at('table'));
      await says(p, '.tree', /The files could not be read: the disk is busy/);
      await p.click('.tab-actions button[aria-label="Reload"]');
      await p.see('.tr');
    });
    check('Files: and it says so once, not in two rows', async (p) => {
      await told(p, '/tree', { status: 500, error: 'the disk is busy', times: 1 });
      await p.goto(at('table'));
      await says(p, '.tree', /could not be read/i);
      assert.equal((await p.text('.tree')).match(/the disk is busy/g).length, 1, await p.text('.tree'));
    });
    check('Files: a folder that could not be read is read when it is closed and opened again', async (p) => {
      await p.goto(at('table'));
      await p.see(rowOf(APPS));
      await p.js(() => { const real = window.fetch; let bad = 1; window.fetch = (to, init) => (String(to).includes('/api/tree?') && bad-- > 0 ? Promise.resolve(new Response('{"error":"the disk is busy"}', { status: 500 })) : real(to, init)); });
      await p.click(`${rowOf(APPS)} .tr-caret`);
      await says(p, '.tr-status', /Could not be read: the disk is busy/);
      await p.click(`${rowOf(APPS)} .tr-caret`);
      await p.click(`${rowOf(APPS)} .tr-caret`);
      await p.see(rowOf(STORE));
    });
    for (const [what, path, others] of [
      ['those in the code', '/issues', /map\/unknown-node|Unknown node/],
      ['those between the parts', '/system', /Cannot find|not found|missing-file/],
    ]) {
      check(`Problems: when only ${what} could not be read the page says so, and does not count the rest as all there is`, async (p) => {
        await told(p, path, { status: 500, error: 'the disk is busy' });
        await p.goto(at('broken'));
        await p.until((others) => new RegExp(others).test(document.querySelector('.pages').innerText), { args: [others.source], what: 'the other problems' });
        await wait(p, 400);
        await says(p, '.pages', /could not be read: the disk is busy/);
      });
      check(`Problems: while ${what} are still being read the page says so`, async (p) => {
        await told(p, path, { wait: 'open' });
        await p.goto(at('broken'));
        await p.until((others) => new RegExp(others).test(document.querySelector('.pages').innerText), { args: [others.source], what: 'the other problems' });
        await says(p, '.pages', /[Rr]eading/);
      });
    }
    check('Problems: more were found than are listed: it says how many, in the page and in the panel', async (p) => {
      await told(p, '/issues', { change: (d) => void (d.total = (d.total ?? d.items?.length ?? 0) + 7000) });
      await p.goto(at('broken'));
      await says(p, '.pages', /7,000 more were found in the code and are not listed\./);
      await p.goto(at('system'));
      await p.press('Ctrl+Shift+M');
      await says(p, '.panel', /7,000 more are not listed\./);
    });
    check('Problems: types that were checked and packages that are not installed: only what is missing is said', async (p) => {
      await told(p, '/meta', { change: (d) => void Object.assign(d, { dependenciesInstalled: false, typecheck: { enabled: true } }) });
      await p.goto(at('broken'));
      await says(p, '.pages', /The packages are not installed, so what they contain is not known\./);
      assert.ok(!/Types were not checked/.test(await p.text('.pages')));
      await p.see('.status-bar [data-id="packages"]');
      assert.match(await p.attr('.status-bar [data-id="packages"]', 'title'), /node_modules is missing/);
    });
    check('Search: Enter right after another word was typed does not open what was found for the word before', async (p) => {
      await p.goto(at('table'));
      await p.press('Ctrl+P');
      await p.type('emptyCart');
      await p.see('.pal-row :: emptyCart');
      await p.press('Ctrl+A');
      await p.type('nobodyUsesThis');
      await p.press('Enter');
      await wait(p, 900);
      assert.ok(!(await hash(p)).includes('emptyCart'), `it went to ${await hash(p)}`);
    });
    check('Search: a click on a row that is found with a slow answer still opens that row', async (p) => {
      await told(p, '/search', { wait: 'open' });
      await p.goto(at('table'));
      await p.press('/');
      await p.type('emptyCart');
      await p.see('.pal-busy');
      await p.until(() => window.__asked.some((a) => a.startsWith('/api/search')), { what: 'the question' });
      await p.js(() => window.__open());
      await p.click('.pal-row :: emptyCart');
      await p.until(() => decodeURIComponent(location.hash).includes('#emptyCart'));
    });
  });

  group('The pages about the parts, of code that is read only in part', () => {
    const FN = 'twenty:function:shop-shipping/';
    /** Changes the answer about the parts. `change` gets the model. */
    const model = (p, change) => told(p, '/system', { change });
    const page = (p) => p.text('.pages .sv-page');
    const list = async (p, name) => {
      await p.goto(`#tab=function&sys=${encodeURIComponent(FN + name)}`);
      await p.see('.rp-diagram g.sn');
      await p.click('.rp-list summary');
      await p.see('.rp-list .rp-page');
    };

    check('a function whose fields are not read: the note under the drawing, "(whole record)" and why in the list', async (p) => {
      await model(p, '(m) => { for (const l of m.links) if (l.attrs) delete l.attrs.detail; }');
      await list(p, 'label-on-parcel');
      assert.match(await p.text('.rp-note'), /not read for some of this code/);
      assert.match(await p.text('.rp-list'), /parcel\s*\(whole record\)[\s\S]*not read for this code/);
      assert.deepEqual(await p.cutOff('.pages'), []);
    });
    check('and the words on the lines of its drawing do not lie over the boxes', async (p) => {
      await model(p, '(m) => { for (const l of m.links) if (l.attrs) delete l.attrs.detail; }');
      await p.goto(`#tab=function&sys=${encodeURIComponent(`${FN}label-on-parcel`)}`);
      await p.see('.rp-diagram .se-label');
      const over = await p.js(() => {
        const boxes = [...document.querySelectorAll('.rp-diagram g.sn')].map((e) => [e.dataset.nid, e.querySelector('rect').getBoundingClientRect()]);
        return [...document.querySelectorAll('.rp-diagram .se-label')].flatMap((e) => {
          const r = e.getBoundingClientRect();
          return boxes.filter(([, b]) => r.right > b.left + 1 && r.left < b.right - 1 && r.bottom > b.top + 1 && r.top < b.bottom - 1).map(([id, b]) => `"${e.textContent}" covers ${Math.round(r.right - b.left)} px of ${id}`);
        });
      });
      assert.deepEqual(over, []);
    });
    for (const [names, says] of [[['send'], /not followed: send \(the scan could not follow this call, so what it does is not shown\)/], [['send', 'tell'], /not followed: send, tell \(the scan could not follow these calls, so what they do is not shown\)/]])
      check(`a function with ${names.length === 1 ? 'a call' : 'two calls'} that could not be followed says which`, async (p) => {
        await model(p, `(m) => { m.nodes.find((n) => n.id.endsWith('/label-on-parcel')).attrs.notFollowed = ${JSON.stringify(names)}; }`);
        await list(p, 'label-on-parcel');
        assert.match((await page(p)).replace(/\s+/g, ' '), says);
      });
    check('a function that nothing starts and that does nothing: a sentence under each heading, and no empty drawing', async (p) => {
      await model(p, `(m) => { m.links = m.links.filter((l) => ![l.from, l.to].some((id) => id.endsWith('/nightly-sweep'))); }`);
      await list(p, 'nightly-sweep');
      const text = await p.text('.rp-list');
      for (const says of [/started by:\s*nothing in the scanned code/, /No record writes found/, /No outbound calls found/, /No record reads found/]) assert.match(text, says);
      assert.ok((await p.count('.rp-diagram g.sn')) > 0);
    });
    check('a write with fields that are only known when it runs says so', async (p) => {
      await model(p, `(m) => { const l = m.links.find((l) => l.kind === 'writes' && l.from.endsWith('/label-on-parcel')); l.attrs.detail = l.attrs.detail.map((d) => JSON.stringify({ ...JSON.parse(d), dynamic: true })); }`);
      await list(p, 'label-on-parcel');
      assert.match(await p.text('.rp-list'), /more fields decided at run time/);
    });
    check('a click on a function without a known place says that there is no code line, and it can be closed', async (p) => {
      await model(p, `(m) => { const n = m.nodes.find((n) => n.id.endsWith('/label-on-parcel')); delete n.file; delete n.line; }`);
      await p.goto(`#tab=function&sys=${encodeURIComponent(`${FN}label-on-parcel`)}`);
      await p.see('.rp-diagram g.sn');
      await p.click(await p.js((id) => {
        const e = [...document.querySelectorAll('.rp-diagram g.sn')].find((g) => g.dataset.nid === id);
        e.scrollIntoView({ block: 'center', inline: 'center' });
        const r = e.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, `${FN}label-on-parcel`));
      await p.see('.rp-picked p :: No code line for this in the scan.');
      await p.click('.rp-close');
      await p.gone('.rp-picked');
    });
    check('Fields: who touches a record without naming a field stands under the table', async (p) => {
      await model(p, `(m) => { const l = m.links.find((l) => l.kind === 'writes' && l.from.endsWith('/parcel-webhook')); delete l.attrs.detail; }`);
      await p.goto(`#tab=fields&sys=${encodeURIComponent(sys.PARCEL)}`);
      await p.see('.sv-table');
      assert.match((await page(p)).replace(/\s+/g, ' '), /Touched without naming fields written by: parcel-webhook read by: -/);
    });
    check('Timers: a function that reads and writes nothing says "none found"', async (p) => {
      await model(p, `(m) => { m.links = m.links.filter((l) => !(l.from.endsWith('/nightly-sweep') && /reads|writes/.test(l.kind))); }`);
      await p.goto('#tab=timers');
      await p.see('.sv-table');
      assert.equal((await p.text('.sv-table tbody')).match(/none found/g)?.length, 2);
    });
    check('Your map: a lay.ts that cannot be loaded is the first row, with the reason', async (p) => {
      await model(p, `(m) => { const map = m.packs.find((x) => x.name === 'map'); Object.assign(map, { error: 'SyntaxError: Unexpected token (3:7)', origin: 'lay.ts' }); m.nodes = m.nodes.filter((n) => n.pack !== 'map'); m.links = m.links.filter((l) => l.pack !== 'map'); }`);
      await p.goto('#tab=checks');
      await p.see('.sv-check');
      assert.match(await p.text('.sv-check'), /failed|could not/i);
      assert.match(await p.text('.sv-check'), /Unexpected token \(3:7\)/);
    });
    for (const [what, change, says] of [
      ['no links at all', 'm.links = []', 'no connections found'],
      ['only links of structure', 'm.links = m.links.filter((l) => /^(contains|defines)$/.test(l.kind))', 'no runtime connections'],
    ])
      check(`Your map: a project with ${what} says so`, async (p) => {
        await model(p, `(m) => { ${change}; m.issues = []; }`);
        await p.goto('#tab=checks');
        await p.see(`.sv-check-title :: ${says}`);
      });
    check('a link without a place in the code says so in its details', async (p) => {
      await model(p, `(m) => { m.links.find((l) => l.id === 'http|compose:service:website|http:external:stripe').evidence = []; }`);
      await sys.open(p);
      await sys.pickLine(p, 'http|compose:service:website|http:external:stripe');
      await p.see('.sv-none :: No place in the code is known.');
    });
    check('the list of parts of a large project has the parts of no app under "Not in an app"', async (p) => {
      await model(p, `(m) => { for (let i = 0; i < 70; i++) m.nodes.push({ id: 'compose:datastore:extra-' + i, kind: 'datastore', name: 'extra-' + i, pack: 'compose' }); }`);
      await p.goto('#tab=system');
      await p.see('.side-bar .tree-row :: Not in an app');
      await p.click('.side-bar .tree-row :: Not in an app');
      await p.press('ArrowRight');
      await p.see('.side-bar .tree-row :: extra-0');
    });
  });

  group('When the maps cannot be drawn as usual', () => {
    const MAPS = [['the System map', 'system', 'g.sn'], ['the Code map', 'map', '.map .n']];
    /** The code that places the boxes is a file of its own that the page asks for: it never comes, or it is not there. */
    const placer = (p, comes) =>
      p.before(`document.addEventListener('DOMContentLoaded', () => {
        const real = document.head.appendChild.bind(document.head);
        document.head.appendChild = (e) => {
          if (!/elk/.test(e.src ?? '')) return real(e);
          if (${JSON.stringify(comes)} === 'never') return e;
          setTimeout(() => e.onerror?.(), 5);
          return e;
        };
      })`);
    check('the Code map: where the browser allows no worker the page places the boxes itself, and says nothing', async (p) => {
      await p.before('window.Worker = class { constructor() { window.__tried = true; throw new Error("not allowed here"); } }');
      await p.goto('#tab=map');
      await p.see('.map .n');
      await wait(p, 300);
      assert.equal(await p.js('window.__tried'), true);
      assert.equal(await p.count('.map-overlay-msg'), 0);
    });
    for (const [name, tab, box] of MAPS) {
      check(`${name}: while the boxes are placed a line runs, and other pages can be opened`, async (p) => {
        await placer(p, 'never');
        await p.goto(`#tab=${tab}`);
        await p.see('[role="progressbar"][aria-label="Drawing the map"]');
        await wait(p, 400);
        assert.equal(await p.count('[role="progressbar"][aria-label="Drawing the map"]'), 1);
        await p.press('Ctrl+Shift+X');
        await p.see('.side-title :: Packs');
      });
      check(`${name}: when they cannot be placed they stand in rows, all in sight, and a plain sentence says so`, async (p) => {
        await placer(p, 'no');
        await p.goto(`#tab=${tab}`);
        await p.see(box);
        await wait(p, 400);
        const out = await p.js((box) => {
          const page = document.querySelector('.pages').getBoundingClientRect();
          return [...document.querySelectorAll(box)].map((e) => e.getBoundingClientRect()).filter((a) => a.width && (a.left < page.left - 1 || a.right > page.right + 1 || a.top < page.top - 1 || a.bottom > page.bottom + 1)).length;
        }, box);
        assert.equal(out, 0, 'boxes out of sight');
        const text = await p.js(() => document.querySelector('.pages').innerText);
        assert.match(text, /plain grid|in rows/i);
        assert.doesNotMatch(text, /ELK|fallback|elk\./i);
      });
    }
  });

  group('Every kind and every number has plain words', () => {
    const KINDS = ['unresolved-import', 'missing-export', 'unresolved-name', 'missing-member', 'call-mismatch', 'undeclared-dependency', 'rule-violation', 'import-cycle', 'orphan-file', 'unused-export'];
    check('Problems: each kind that lay finds has a name of its own, without dashes, in the list of kinds', async (p) => {
      await told(p, '/issues', { change: `(d) => { const all = ${JSON.stringify(KINDS)}; const one = d.issues[0]; d.issues = all.map((kind, i) => ({ ...one, id: kind + '|' + i, kind, line: i + 1, message: 'Demo ' + i })); d.total = all.length; }` });
      await p.goto('#tab=broken');
      await p.see('.side-bar .check-row');
      const names = (await p.texts('.side-bar .check-row .row-text')).filter((t) => t);
      for (const says of ['Import not found', 'Missing export', 'Unknown name', 'Unknown property', 'Wrong call', 'Package not declared', 'Against your rules', 'Import cycle', 'Unused file', 'Unused export']) assert.ok(names.includes(says), `${says} is not in ${names.join(', ')}`);
      assert.deepEqual(names.filter((n) => /-|\//.test(n)), []);
    });
    check('Problems: a kind of a pack that lay does not know is written as words', async (p) => {
      await told(p, '/issues', { change: `(d) => { d.issues = [{ ...d.issues[0], id: 'x', kind: 'demo/too-many-queues' }]; d.total = 1; }` });
      await p.goto('#tab=broken');
      await p.see('.side-bar .check-row .row-text :: Too many queues');
    });
    check('Calls: with every kind of link and nothing found it says so', async (p) => {
      await told(p, '/flow', { change: '(d) => { d.children = []; }' });
      await p.goto(`#tab=flow&sel=${encodeURIComponent(MAIN)}`);
      await p.see('.page-note');
      for (let i = 0; i < 12; i++) {
        await p.click('.menu-field[aria-label="Kinds of Links"], .menu-field', { nth: 0 });
        await p.see('.menu-list .menu-item');
        const off = await p.js(() => [...document.querySelectorAll('.menu-list [role="menuitemcheckbox"]')].findIndex((e) => e.getAttribute('aria-checked') !== 'true'));
        if (off < 0) {
          await p.press('Escape');
          break;
        }
        await p.click('.menu-list [role="menuitemcheckbox"]', { nth: off });
      }
      await p.see('.menu-field :: All links');
      await p.see('.page-note :: lay found nothing with these kinds of links.');
    });
  });

  group('The System map while its parts are read, and what its overview seldom has to say', () => {
    /** What can be read on a box: "3 addresses / real host unknown · click to list". */
    const words = (p, id) => p.js((id) => [...([...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id)?.querySelectorAll('text') ?? [])].map((e) => e.textContent).join(' / '), id);
    const APP = 'twenty:app:';
    /** Four more apps, records and outside services: enough for the overview, with a shape of their own. */
    const large = `(m) => {
      const app = (id, name) => m.nodes.push({ id: '${APP}' + id, kind: 'app', name, pack: 'twenty', parent: 'twenty:system:runtime' });
      const fn = (of, name) => m.nodes.push({ id: 'twenty:function:' + of + '/' + name, kind: 'function', name, pack: 'twenty', parent: '${APP}' + of, file: 'demo.ts', line: 1 });
      const link = (kind, from, to) => m.links.push({ id: kind + '|' + from + '|' + to, kind, from, to, pack: 'twenty', evidence: [{ file: 'demo.ts', line: 1, col: 1, text: 'demo' }], confidence: 'declared' });
      app('alone', 'Alone'); app('left', 'Left'); app('right', 'Right'); app('hooked', 'Hooked');
      for (const of of ['alone', 'left', 'right', 'hooked']) for (let i = 0; i < 12; i++) fn(of, of + '-' + i);
      for (const name of ['prices', 'cities', 'unused']) m.nodes.push({ id: 'twenty:object:' + name, kind: 'object', name, pack: 'twenty', parent: 'twenty:system:data' });
      for (const of of ['left', 'right']) for (const name of ['prices', 'cities']) link('reads', 'twenty:function:' + of + '/' + of + '-0', 'twenty:object:' + name);
      for (const [i, name] of ['$ORDERS_URL', '$PRICES_URL', '$STOCK_URL'].entries()) {
        m.nodes.push({ id: 'http:external:' + name, kind: 'external', name, pack: 'http' });
        link('http', 'twenty:function:hooked/hooked-' + i, 'http:external:' + name);
      }
      m.nodes.push({ id: 'http:external:pay.example', kind: 'external', name: 'pay.example', pack: 'http' });
      link('webhook', 'http:external:pay.example', 'twenty:function:hooked/hooked-5');
    }`;
    const at = async (p, place = '') => {
      await told(p, '/system', { change: large });
      await sys.open(p, `#tab=system${place && `&sys=${encodeURIComponent(place)}`}`);
    };
    const details = async (p) => {
      await p.press('Ctrl+J');
      await p.see('.panel .sv-detail');
      return (await p.text('.panel')).replace(/\s+/g, ' ');
    };

    for (const [what, rule] of [['are still read', { wait: 'open' }], ['could not be read', { status: 500, error: 'the disk is busy' }]])
      check(`"Shown on the Map", while the parts ${what}: it says that, not "Open the map", which is open`, async (p) => {
        if (rule.status) p.expects('answer 500');
        await told(p, '/system', rule);
        await p.goto('#tab=system');
        await p.see(rule.status ? '.side-note :: Your parts could not be read.' : '.side-bar .side-pane-h, .side-bar button :: Shown on the Map');
        await p.click('.side-bar button :: Shown on the Map');
        await wait(p, 200);
        assert.doesNotMatch(await p.text('.side-bar'), /Open the map to choose/);
      });
    check('Packs: when they could not be read the side bar says so, and is not empty', async (p) => {
      p.expects('answer 500');
      await told(p, '/system', { status: 500, error: 'the disk is busy' });
      await p.goto('#tab=packs');
      await p.see('.side-bar .side-note :: The packs could not be read.');
    });
    check('three addresses that are held in settings are one box, and a click lists them', async (p) => {
      await at(p);
      assert.equal(await words(p, 'focus:more:settings'), '3 addresses / real host unknown · click to list');
      await sys.pick(p, 'focus:more:settings');
      await p.until(() => [...document.querySelectorAll('g.sn')].some((e) => e.dataset.nid === 'http:external:$STOCK_URL'), { what: 'the three addresses' });
    });
    check('one of them says that its address is held in a setting', async (p) => {
      await at(p, 'http:external:$STOCK_URL');
      assert.equal(await words(p, 'http:external:$STOCK_URL'), '$STOCK_URL / address held in a setting');
    });
    check('an app that calls nobody: "no calls or triggers" in the list, and a sentence in its details', async (p) => {
      await at(p);
      assert.match(await details(p), /Alone no calls or triggers/);
      await p.goto(`#tab=system&sys=${encodeURIComponent(`${APP}alone`)}`);
      await p.see('.panel .sv-none :: no app calls it or is started by it');
    });
    check('an app that only shares records with another: one box that opens and folds, and a part of its own in the details', async (p) => {
      await at(p, `${APP}left`);
      assert.equal(await words(p, 'focus:more:shared'), '1 app / only share records · click to list');
      await sys.pick(p, 'focus:more:shared');
      await p.until(() => [...document.querySelectorAll('g.sn')].some((e) => e.dataset.nid === 'twenty:app:right'), { what: 'the other app' });
      assert.match(await words(p, 'focus:more:shared'), /show fewer/i);
      await sys.pick(p, 'focus:more:shared');
      await p.until(() => ![...document.querySelectorAll('g.sn')].some((e) => e.dataset.nid === 'twenty:app:right'), { what: 'one box again' });
      assert.match(await details(p), /Only shares records with 1/);
    });
    check('an app that an outside service calls: "Outside senders", with who and what', async (p) => {
      await at(p, `${APP}hooked`);
      await details(p);
      await p.click('.panel .sv-sec-h :: Outside senders');
      await p.until(() => /pay\.example[\s\S]*sends webhooks here/.test(document.querySelector('.panel').innerText), { what: 'the sender' });
    });
    check('a record type that no app touches says so among those of the platform', async (p) => {
      await at(p, 'twenty:system:runtime');
      assert.equal(await words(p, 'twenty:object:unused'), 'unused / no app touches it');
    });
  });

  group('The menu of a row with the keyboard (Shift+F10)', () => {
    /** The menu stands at the row, and not in a corner of the window. */
    const beside = (p, css) =>
      p.js((css) => {
        const [m, r] = [document.querySelector('.menu-list'), document.querySelector(css)].map((e) => e.getBoundingClientRect());
        return m.top > r.top - 40 - m.height && m.top < r.bottom + 60 && m.left < r.right + 40;
      }, css);
    /** A right click on the row that is marked and Shift+F10 give the same menu, both beside that row. */
    const same = async (p, target, marked) => {
      await p.click(target, { button: 'right' });
      await p.see('.menu-list');
      const mouse = await sys.menu(p);
      await p.press('Escape');
      await p.gone('.menu-list');
      await p.press('Shift+F10');
      await p.see('.menu-list');
      assert.deepEqual(await sys.menu(p), mouse);
      assert.ok(await beside(p, marked), 'the menu is not beside its row');
    };
    check('in the list of files: that of the marked row, beside that row', async (p) => {
      await p.goto(at('table', { sel: STORE }));
      await p.click(rowOf(STORE));
      await same(p, rowOf(STORE), rowOf(STORE));
    });
    check('in the list of parts: that of the marked row', async (p) => {
      await p.goto('#tab=system');
      await p.click('.side-bar .tree-row .row-text :: db');
      await same(p, '.side-bar .tree-row .row-text :: db', '.side-bar .tree-row[title="compose:datastore:db"]');
    });
    check('in the list of problems: that of the marked row', async (p) => {
      await p.goto(at('broken'));
      // those in the code and those between the parts come one after the other, and the second ones move the rows
      await p.until(() => document.querySelector('.pages [role="treeitem"][aria-level="2"]') && !/are not here yet/.test(document.querySelector('.pages').innerText), { what: 'all problems' });
      await p.click('.pages [role="treeitem"][aria-level="2"]');
      await same(p, '.pages [role="treeitem"][aria-level="2"]', '.pages [role="treeitem"][aria-level="2"]');
    });
    check('in Calls: that of the marked row', async (p) => {
      await p.goto(at('flow', { sel: MAIN }));
      await p.click('#Calls-1 .row-name');
      await same(p, '#Calls-1 .row-name', '#Calls-1');
    });
    check('in All code: that of the marked row', async (p) => {
      await p.goto(at('table', { sel: MAIN }));
      await p.see('.code-table tr.on');
      await focus(p, '.code-table');
      await same(p, '.code-table tr.on td', '.code-table tr.on');
    });
    check('on a tab: that of the tab, and after Escape the focus is on the tab again', async (p) => {
      await p.goto('#tab=system');
      await focus(p, '.page-tab.on');
      await p.press('Shift+F10');
      await p.see('.menu-list .menu-text :: Close');
      assert.ok(await beside(p, '.page-tab.on'));
      await p.press('Escape');
      await p.gone('.menu-list');
      assert.ok(await p.js(() => document.activeElement.closest('.page-tab') !== null));
    });
    check('on a part that is picked on the System map: that of the part', async (p) => {
      await sys.open(p, `#tab=system&sys=${sys.DB}`);
      await sys.pick(p, sys.DB);
      // the panel opens a moment after the click, and moves the map
      await p.see('.panel .sv-title-name :: db');
      await sys.still(p);
      await p.click(await sys.part(p, sys.DB), { button: 'right' });
      await p.see('.menu-list');
      const mouse = await sys.menu(p);
      await p.press('Escape');
      await p.press('Shift+F10');
      await p.see('.menu-list');
      assert.deepEqual(await sys.menu(p), mouse);
    });
    check('the menu is used with the keys only: arrows, Enter, and the focus is back in the list', async (p) => {
      await p.goto('#tab=system');
      await focus(p, '.page-tab.on');
      await p.press('Shift+F10');
      await p.see('.menu-list');
      await p.press('ArrowDown');
      assert.ok(await p.js(() => document.activeElement.closest('.menu-list') !== null));
      await p.press('Escape');
      assert.ok(await p.js(() => document.activeElement !== document.body));
    });
    check('the same in a browser that has no right click for these keys, as on a Mac: a row, a tab and a part', async (p) => {
      await p.before(`{ let mouse = false; addEventListener('pointerdown', () => (mouse = true), true); addEventListener('keydown', () => (mouse = false), true); addEventListener('contextmenu', (e) => { if (e.isTrusted && !mouse) e.preventDefault(), e.stopImmediatePropagation(); }, true); }`);
      await p.goto(at('table', { sel: STORE }));
      await p.click(rowOf(STORE));
      await same(p, rowOf(STORE), rowOf(STORE));
      await p.press('Escape');
      await focus(p, '.page-tab.on');
      await p.press('Shift+F10');
      await p.see('.menu-list .menu-text :: Close');
      await p.press('Escape');
      await sys.open(p, `#tab=system&sys=${sys.DB}`);
      await sys.pick(p, sys.DB);
      await p.press('Shift+F10');
      await p.see('.menu-list');
    });
    check('the menu key does the same, and both open it once: closed is closed', async (p) => {
      await p.before(`addEventListener('contextmenu', (e) => e.target.closest?.('.tr') && (window.__menus = (window.__menus ?? 0) + 1), true)`);
      await p.goto(at('table', { sel: STORE }));
      for (const [i, key] of ['ContextMenu', 'Shift+F10'].entries()) {
        await p.click(rowOf(STORE));
        await p.press(key);
        await p.see('.menu-list');
        await p.press('Escape');
        await p.gone('.menu-list');
        await wait(p, 100);
        assert.equal(await p.count('.menu-list'), 0);
        assert.equal(await p.js('window.__menus'), i + 1);
      }
    });
    check("in a field the browser's own menu stays, with Paste in it, also in the search with its rows", async (p) => {
      await p.before(`addEventListener('contextmenu', (e) => { if (!e.isTrusted) setTimeout(() => (window.__kept = !e.defaultPrevented)); })`);
      await p.goto(at('table'));
      await p.click('[aria-label="Filter all code"]');
      await p.press('Shift+F10');
      assert.equal(await p.js('window.__kept'), true);
      assert.equal(await p.count('.menu-list'), 0);
      await p.press('Ctrl+P');
      await p.see('.pal-row');
      await p.js('delete window.__kept');
      await p.press('Shift+F10');
      assert.equal(await p.js('window.__kept'), true);
    });
    check('with something picked on both maps it is that of the map that is shown', async (p) => {
      await p.goto(at('map', { sel: STORE, open: [APPS] }));
      await p.see('.map .n.sel');
      await p.press('1');
      await sys.still(p);
      await sys.pick(p, sys.DB);
      // the panel opens a moment after the click, and moves the map
      await p.see('.panel .sv-title-name :: db');
      await sys.still(p);
      assert.ok(await p.js(() => document.querySelector('.map .n.sel') !== null), 'nothing is picked on the Code map');
      await p.press('Shift+F10');
      await p.see('.menu-list');
      assert.ok(await beside(p, `g.sn[data-nid="${sys.DB}"]`), 'the menu is not beside its part');
    });
  });

  group('A page that is read while the person does something else', () => {
    for (const [name, page] of [['Functions and routes', '#tab=function'], ['the page of a function', '#tab=function&sys=PARCEL']])
      check(`${name}: it leaves an open menu alone`, async (p) => {
        await told(p, '/system', { wait: 'open' });
        await p.goto(page.replace('PARCEL', sys.WEBHOOK), { ready: '' });
        await p.click('.page-tab.on', { button: 'right' });
        await p.see('.menu-free');
        await p.js(() => window.__open());
        await p.see('.pages .sv-page');
        assert.equal(await p.count('.menu-free'), 1);
        await p.press('Escape');
      });
    check('a search that is open keeps the focus when Functions and routes is read', async (p) => {
      await told(p, '/system', { wait: 'open' });
      await p.goto('#tab=function', { ready: '' });
      await p.see('.page-tab.on');
      await p.press('Ctrl+P');
      await p.see('.pal');
      await p.type('par');
      await p.js(() => window.__open());
      await p.see('.pages .sv-page');
      await p.type('cel');
      assert.equal(await p.attr('.pal-in input', '.value'), 'parcel');
    });
    check('the list of problems keeps the arrow keys when Functions and routes is read', async (p) => {
      await told(p, '/system', { wait: 'open' });
      await p.goto('#tab=function', { ready: '' });
      await p.see('.page-tab.on');
      await p.press('Ctrl+Shift+M');
      await p.click('.panel .list .row-text');
      assert.equal(await held(p, '.panel .list'), true);
      await p.js(() => window.__open());
      await p.see('.pages .sv-page');
      assert.equal(await held(p, '.panel .list'), true);
    });
  });

  group('A page that the person opens has the focus', () => {
    const ways = [
      ['from the menu Go', async (p) => { await p.click('.menu-button :: Go'); await p.click('.menu-list .menu-text :: Functions and Routes'); }],
      ['from the search, with the caret in a filter before', async (p) => {
        await p.click('.side-bar input, .pages input');
        await p.press('Ctrl+Shift+P');
        await p.type('functions and routes');
        await p.see('.pal-row.on :: Go to Functions and Routes');
        await p.press('Enter');
      }],
      ['from the side bar', (p) => p.click('.side-bar .rows .row :: Functions and routes')],
    ];
    for (const [how, go] of ways) {
      check(`Functions and routes, ${how}`, async (p) => {
        await p.goto('#tab=system');
        await go(p);
        await p.see('.pages .rp-search');
        assert.equal(await held(p, '.rp-search'), true);
      });
      check(`Functions and routes, ${how}, also when it has to be read first`, async (p) => {
        await told(p, '/system', { wait: 'open' });
        // the code has a filter too, and is there before the parts
        await p.goto('#tab=table', { ready: '' });
        await p.see('.pages input');
        if (how === 'from the side bar') {
          await p.click('.icon-item[aria-label^="System"]');
          await p.see('.page-tab.on');
        }
        await go(p);
        await p.see('.page-tab.on :: Functions and routes');
        await p.js(() => window.__open());
        await p.see('.pages .rp-search');
        assert.equal(await held(p, '.rp-search'), true);
      });
    }
    check('Functions and routes, from the find field of the System map', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+F');
      await p.see('.find-box input');
      await p.press('Ctrl+Shift+P');
      await p.type('functions and routes');
      await p.see('.pal-row.on :: Go to Functions and Routes');
      await p.press('Enter');
      await p.see('.pages .rp-search');
      assert.equal(await held(p, '.rp-search'), true);
    });
    for (const [what, target] of [['a click on its row', '.side-bar .rows .row :: Functions and routes'], ['a click on its tab', '.page-tab.on'], ['a click on the page itself', '.pages .system-view']])
      check(`Functions and routes, after ${what} while it is read`, async (p) => {
        await told(p, '/system', { wait: 'open' });
        await p.goto('#tab=function', { ready: '' });
        await p.see('.page-tab.on');
        await p.click(target);
        await p.js(() => window.__open());
        await p.see('.pages .rp-search');
        assert.equal(await held(p, '.rp-search'), true);
      });
    check('Functions and routes, after a page whose function is gone', async (p) => {
      // it says so with the same box as a page that is on its way
      await p.goto('#tab=function&sys=fn:gone', { ready: '' });
      await p.see('.waiting :: This is no longer in the scan.');
      await p.click('.side-bar .rows .row :: Functions and routes');
      await p.see('.pages .rp-search');
      assert.equal(await held(p, '.rp-search'), true);
    });
    check('a page that waits, or whose function is gone, takes nothing when another tab is closed or its own is kept', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.goto('#tab=function&sys=fn:gone', { ready: '' });
      await p.see('.waiting :: This is no longer in the scan.');
      await p.press('Ctrl+Shift+M');
      await p.click('.panel-filter');
      // the middle button closes a tab and does not move the focus
      await p.click('.page-tab:not(.on)', { button: 'middle' });
      assert.equal(await held(p, '.panel-filter'), true);
      await p.press('Ctrl+K Enter');
      assert.equal(await held(p, '.panel-filter'), true);
    });
    check('a search that is opened before the saved tabs are back keeps the focus', async (p) => {
      await p.goto('#tab=map');
      await p.goto('#tab=function');
      await p.until(() => document.querySelectorAll('.page-tab').length === 2);
      await told(p, '/meta', { wait: 'open' });
      await told(p, '/system', { wait: 600000 });
      p.ready = '';
      await p.reload();
      await p.see('.page-tab.on :: Functions and routes');
      await p.press('Ctrl+P');
      await p.see('.pal');
      await p.js(() => window.__open());
      await p.until(() => document.querySelectorAll('.page-tab').length === 2);
      assert.equal(await held(p, '.pal-in input'), true);
    });
    check('a function that is gone for one scan does not take the focus when it is back', async (p) => {
      await told(p, '/system', { change: (m) => (window.__less ? { ...m, nodes: m.nodes.filter((n) => !n.id.endsWith('/label-on-parcel')) } : m) });
      // without a click: the focus stays in the filter
      const again = (less) => p.js((less) => { window.__less = less; [...document.querySelectorAll('.status-item')].find((e) => e.innerText.trim() === 'Reload').click(); }, less);
      await p.goto(`#tab=function&sys=${encodeURIComponent(sys.LABEL)}`);
      await p.see('.pages .sv-page');
      await p.press('Ctrl+Shift+M');
      await p.click('.panel-filter');
      await again(true);
      await p.see('.waiting :: This is no longer in the scan.');
      await again(false);
      await p.see('.pages .sv-page');
      assert.equal(await held(p, '.panel-filter'), true);
    });
    check('the page of a function, from Go > Back: Escape goes back from it', async (p) => {
      await p.goto('#tab=function');
      await p.click('.rp-pick');
      await p.see('.page-tab.on :: label-on-parcel');
      await p.click('.side-bar .rows .row :: Timers');
      await p.click('.menu-button :: Go');
      await p.click('.menu-list .menu-text :: Back');
      await p.see('.page-tab.on :: label-on-parcel');
      assert.equal(await held(p, '.pages .sv-page'), true);
    });
  });

  group('The keys of a Mac', () => {
    const mac = (p) => p.before(`Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })`);
    check('Option with an arrow goes a word further in a field, and a page back outside of it', async (p) => {
      await mac(p);
      await p.goto('#tab=system');
      await p.press('2');
      const here = (await hash(p)).split('&')[0];
      await p.press('Ctrl+P');
      await p.type('two words');
      await p.press('Alt+ArrowLeft');
      assert.equal((await hash(p)).split('&')[0], here);
      assert.equal(await p.attr('.pal input', '.value'), 'two words');
      await p.press('Escape');
      await p.gone('.pal');
      await p.press('Alt+ArrowLeft');
      await p.see('.page-tab.on :: System map');
    });
    check("Option alone does not go to the menus in lay's window", async (p) => {
      await mac(p);
      await p.app();
      await p.goto('#tab=system');
      await p.press('Alt');
      assert.equal(await p.js(() => document.activeElement.closest('.menu-bar')), null);
      await p.press('F10');
      assert.ok(await p.js(() => document.activeElement.closest('.menu-bar') !== null));
    });
    check('Cmd+Option+B hides the details, though Option makes another sign of the B', async (p) => {
      await mac(p);
      await p.goto(at('table'));
      await p.see('.details');
      await p.js(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '\u222b', code: 'KeyB', metaKey: true, altKey: true, bubbles: true, cancelable: true })));
      await p.gone('.details');
    });
  });

  group('A person who is faster than the computer', () => {
    /** Does something in the page the moment that something is drawn, before anything that is put off. */
    const atOnce = (css, run) => `new MutationObserver((_, me) => { const e = document.querySelector(${JSON.stringify(css)}); if (e) me.disconnect(), (${run})(e); }).observe(document, { childList: true, subtree: true });`;
    const key = (init) => `() => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...${JSON.stringify(init)} }))`;
    check('a key that is pressed the moment the window is drawn is not lost', async (p) => {
      await p.before(atOnce('.frame', key({ key: 'p', ctrlKey: true })));
      await p.goto('#tab=system');
      await p.see('.pal-row');
    });
    for (const [name, tab, open, field] of [
      ['Search', 'system', 'Ctrl+P', '.pal input'],
      ['Find on the map', 'system', 'Ctrl+F', '.find-box input'],
      ['Settings', 'system', 'Ctrl+,', '.box input[type="text"], .box input[type="search"]'],
      ['Keyboard Shortcuts', 'system', 'Ctrl+K Ctrl+S', '.box input[type="text"], .box input[type="search"]'],
    ])
      check(`${name}: what is typed at once comes in its field${name === 'Find on the map' ? '' : ', and closed the focus is back where it was'}`, async (p) => {
        await p.goto(`#tab=${tab}`);
        await sys.still?.(p);
        await focus(p, '.page-tab.on');
        await p.js(atOnce(field, '(e) => (window.__first = document.activeElement === e)'));
        await p.press(open);
        await p.see(field);
        assert.equal(await p.js('window.__first'), true, 'the field had no focus yet when it was drawn');
        await p.press('Escape');
        await p.gone(field);
        if (name !== 'Find on the map') assert.ok(await p.js(() => document.activeElement.matches('.page-tab.on')), 'the focus is lost');
      });
    check('Next Place pressed the moment the code is drawn goes to the second place, and stays there', async (p) => {
      await p.goto(at('flow', { sel: 'sym:apps/store/src/names/often.ts#often' }));
      await p.see('.list .row-name :: money');
      await p.js(atOnce('.list-code [aria-label="Next Place"]', '(e) => e.click()'));
      await p.click('.list .row-name :: money');
      await p.see('.list-code .dim :: 2 of 60');
      await wait(p, 150);
      assert.equal(await p.count('.list-code .dim :: 2 of 60'), 1);
    });
  });

  group('A screen that is touched', () => {
    const finger = async (p, points) => {
      await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      const [from, ...way] = points;
      await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: from });
      for (const to of way) {
        await p.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: to });
        await wait(p, 20);
      }
      await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await wait(p, 150);
    };
    const draw = (p) => p.js(() => { const r = [...document.querySelectorAll('.map .n-box, g.sn')][0].getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y) }; });
    const slide = (dx, dy) => Array.from({ length: 11 }, (_, i) => [{ x: 700 + (dx * i) / 10, y: 780 + (dy * i) / 10, id: 1 }]);
    const maps = [
      ['Code map', async (p) => { await p.goto(at('map')); await still(p); }],
      ['System map', (p) => sys.open(p)],
    ];
    for (const [name, open] of maps) {
      check(`the ${name} moves with one finger`, async (p) => {
        await open(p);
        const before = await draw(p);
        await finger(p, slide(120, -200));
        const after = await draw(p);
        assert.ok(Math.abs(after.x - before.x - 120) < 25 && Math.abs(after.y - before.y + 200) < 25, `it moved ${after.x - before.x}, ${after.y - before.y} and not 120, -200`);
      });
      check(`two fingers that part zoom the ${name}`, async (p) => {
        await open(p);
        const size = () => p.js(() => document.querySelector('.sv-zoom-n').innerText);
        const before = await size();
        await finger(p, Array.from({ length: 11 }, (_, i) => [{ x: 680 - i * 15, y: 700, id: 1 }, { x: 720 + i * 15, y: 700, id: 2 }]));
        const after = await size();
        assert.ok(parseInt(after) > parseInt(before), `${before} became ${after}`);
        assert.equal(await p.js(() => visualViewport.scale), 1, 'the whole window was zoomed instead');
      });
    }
    check('a touch opens a menu, a tab and a row, and a list scrolls', async (p) => {
      await p.goto(at('table'));
      await p.see(rowOf(APPS));
      const middle = (css) => p.js((css) => { const r = document.querySelector(css).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: 1 }; }, css);
      await finger(p, [[await middle(rowOf(APPS))]]);
      await p.see('.details h3 :: apps');
      await finger(p, [[await middle('.menu-bar button, .title-row .menu-button, [role="menubar"] button')]]);
      await p.see('.menu-list');
    });
  });

  group('Copying', () => {
    const NONE = `navigator.clipboard.writeText = async () => { throw new Error('refused'); };`;
    check('the button says "Copied" and soon "Copy" again', async (p) => {
      await p.goto('#tab=ai');
      await sys.listen(p, '.copy-box button');
      await p.click('.copy-box button');
      await sys.said(p, 'Copied');
      assert.match(await p.copied(), /claude plugin/);
      await p.gone('.copy-box button :: Copied');
      assert.equal((await p.text('.copy-box button')).trim(), 'Copy');
    });
    check('a page that may not use the clipboard copies all the same, and the focus stays on the button', async (p) => {
      await p.before(NONE);
      await p.goto('#tab=ai');
      await p.js(() => document.addEventListener('copy', () => (window.__got = String(document.activeElement.value ?? getSelection())), true));
      await sys.listen(p, '.copy-box button');
      await p.click('.copy-box button');
      await sys.said(p, 'Copied');
      assert.match(await p.js(() => window.__got), /claude plugin/);
      assert.ok(await p.js(() => document.activeElement.closest('.copy-box') !== null), 'the focus went away');
    });
    check('when nothing can be copied it says so', async (p) => {
      await p.before(`${NONE} document.execCommand = () => false;`);
      await p.goto('#tab=ai');
      await sys.listen(p, '.copy-box button');
      await p.click('.copy-box button');
      await sys.said(p, 'Could not copy');
    });
    check('a row of a menu that could not copy says so too', async (p) => {
      // else nobody knows that the old text is still there to paste
      await p.before(`${NONE} document.execCommand = () => false;`);
      await p.goto(at('table'));
      await p.click(rowOf(APPS), { button: 'right' });
      await p.click('.menu-list .menu-text :: Copy Name');
      await p.until(() => /not cop/i.test(document.body.innerText), { what: 'a word about the copy that failed' });
    });
    check('every text on Connect AI has a button of its own that copies exactly that text', async (p) => {
      await p.goto('#tab=ai');
      const n = await p.count('.copy-box');
      assert.ok(n >= 4, `${n} texts`);
      for (let i = 0; i < n; i++) {
        await p.click('.copy-box button', { nth: i });
        await p.until((i) => window.__copied.length === i + 1, { args: [i] });
        assert.equal((await p.copied()).trim(), await p.js((i) => document.querySelectorAll('.copy-box pre')[i].textContent.trim(), i));
      }
    });
  });

  group('The Details in the panel, on other pages than the map', () => {
    const tabOf = async (p) => {
      await p.press('Ctrl+J');
      await p.see('.panel');
      await p.click('.panel-tab :: Details');
    };
    check('on the page of a function they are about that function', async (p) => {
      await p.goto(`#tab=function&sys=${sys.LABEL}`);
      await p.see('.system-view h1, .system-view h2');
      await tabOf(p);
      await p.see('.panel .sv-title-name :: label-on-parcel');
    });
    check('on the page of the fields of a record they are about that record', async (p) => {
      await p.goto(`#tab=fields&sys=${sys.PARCEL}`);
      await p.see('.system-view h1, .system-view h2');
      await tabOf(p);
      await p.see('.panel .sv-title-name :: parcel');
    });
    check('a part in them is a way to the map, with that part picked', async (p) => {
      await p.goto(`#tab=function&sys=${sys.LABEL}`);
      await tabOf(p);
      await p.see('.panel .sv-title-name');
      await p.click('.panel .sv-link, .panel .sv-ref');
      await p.see('.page-tab.on :: System map');
    });
    check('of a part that is gone they say that nothing is known about it', async (p) => {
      await p.goto('#tab=function&sys=fn:gone', { ready: '' });
      await p.see('.waiting :: This is no longer in the scan.');
      await tabOf(p);
      await p.see('.panel-note :: Nothing is known about this part now.');
    });
    for (const [tab, name] of [['timers', 'Timers'], ['checks', 'Your map'], ['packs', 'Packs'], ['ai', 'Connect AI']]) {
      check(`on ${name} the panel says where details come from, or has no such tab`, async (p) => {
        await p.goto(`#tab=${tab}`);
        await p.press('Ctrl+J');
        await p.see('.panel');
        if (await p.count('.panel-tab :: Details')) {
          await p.click('.panel-tab :: Details');
          await p.see('.panel-note :: Pick a part or a line on the System map to see its details here.');
        }
        assert.deepEqual(await p.cutOff('.panel'), []);
      });
    }
  });
}
