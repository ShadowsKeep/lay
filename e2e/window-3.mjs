/** The window while the server reads, stops, comes back or serves something else; its messages; the page inside VS Code; and the keyboard alone. */
import assert from 'node:assert/strict';
import http from 'node:http';
import { sleep } from './lib/browser.mjs';
import { serve } from './lib/start.mjs';
import { PAGES, layout, pagesHigh, reach } from './window-2.mjs';
import { allProblems } from './window-4.mjs';
import { box, row, shown, tabs } from './window.mjs';

export const title = 'The window: the server, messages, inside VS Code, the keyboard';

/** lay behind a door that a line can shut, hold, or let something else say. */
export async function start() {
  const lay = await serve({ folder: 'examples/system-demo' });
  const to = new URL(lay.url);
  const open = new Set();
  const door = { change: undefined, held: undefined, fails: undefined };
  const server = http.createServer((q, a) => {
    if (door.fails?.test(q.url)) return void a.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"The demo server is out of order"}');
    const pass = () => {
      const up = http.request({ host: to.hostname, port: to.port, path: q.url, method: q.method, headers: { ...q.headers, host: to.host, 'accept-encoding': 'identity' } }, (r) => {
        if (!door.change || !q.url.startsWith('/api/meta')) return void (a.writeHead(r.statusCode, r.headers), r.pipe(a));
        let text = '';
        r.on('data', (d) => (text += d)).on('end', () => a.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(door.change(JSON.parse(text)))));
      });
      up.on('error', () => a.destroy());
      a.on('close', () => up.destroy());
      q.pipe(up);
    };
    if (door.held?.test.test(q.url)) door.held.waiting.push(pass);
    else pass();
  });
  server.on('connection', (s) => (open.add(s), s.on('close', () => open.delete(s))));
  const listen = (port) => new Promise((done) => server.listen(port, '127.0.0.1', done));
  await listen(0);
  const { port } = server.address();
  const it = {
    url: `http://127.0.0.1:${port}/`,
    /** What /api/meta says instead. */
    say: (change) => (door.change = change),
    fail: (what) => (door.fails = what),
    hold: (what) => (door.held = { test: what, waiting: [] }),
    release() {
      const waiting = door.held?.waiting ?? [];
      door.held = undefined;
      for (const go of waiting) go();
    },
    down: () => new Promise((done) => (server.close(done), open.forEach((s) => s.destroy()))),
    up: () => (server.listening ? undefined : listen(port)),
    async reset() {
      Object.assign(door, { change: undefined, fails: undefined });
      it.release();
      await it.up();
    },
    async stop() {
      if (server.listening) await it.down();
      await lay.stop();
    },
  };
  return it;
}


const EDITOR = `!!document.querySelector('.host-row') && !document.querySelector('.waiting') && !!document.querySelector('.pages') && !document.querySelector('.status-item[data-id=loading]')`;
const editor = async (p, rest = '#tab=system', theme = 'dark') => ((p.ready = EDITOR), p.goto(`?host=vscode&theme=${theme}${rest}`));

export default function ({ group, check }) {
  group('Messages of the scan', () => {
    check('open from the status bar, with every message in full, and take the focus', async (p) => {
      await p.goto('#tab=system');
      await p.click('.status-item[data-id=messages]');
      assert.deepEqual([await p.count('.message'), await p.text('.status-item[data-id=messages]')], [2, '2 messages']);
      assert.equal(await p.js('document.activeElement.className'), 'messages');
    });
    for (const [how, close] of Object.entries({ Escape: (p) => p.press('Escape'), 'a second click': (p) => p.click('.status-item[data-id=messages]'), 'a click beside them': (p) => p.click({ x: 1000, y: 300 }) }))
      check(`${how} closes them`, async (p) => {
        await p.goto('#tab=system');
        await p.click('.status-item[data-id=messages]');
        await p.see('.messages');
        await close(p);
        assert.equal(await p.count('.messages'), 0);
      });
    check('Escape gives the focus back to the count', async (p) => {
      await p.goto('#tab=system');
      await p.js(() => document.querySelector('.status-item[data-id=messages]').focus());
      await p.press('Enter');
      await p.see('.messages');
      await p.press('Escape');
      assert.equal(await p.js('document.activeElement.dataset.id'), 'messages');
    });
    check('340 long ones scroll inside a window of 400 x 270, and it says how many are not shown', async (p, server) => {
      server.say((m) => ({ ...m, diagnostics: Array.from({ length: 340 }, (_, i) => ({ level: ['info', 'warn', 'error'][i % 3], message: `Demo message ${i} `.repeat((i % 7) + 1), file: `src/a-folder/with-a-long-name/file-${i}.ts`, line: 3 })) }));
      try {
        await p.size(400, 270);
        await p.goto('#tab=system');
        await p.click('.status-item[data-id=messages]');
        const r = await box(p, '.messages');
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 400 && r.y + r.h <= 270, JSON.stringify(r));
        await p.wheel('.messages', 100000);
        assert.ok(await p.js(() => { const e = document.querySelector('.messages'); return e.scrollTop + e.clientHeight >= e.scrollHeight - 2 && e.scrollWidth <= e.clientWidth; }));
        assert.match(await p.text('.messages'), /and 40 more$/);
      } finally {
        await server.reset();
      }
    });
    check('no messages: no count of them', async (p, server) => {
      server.say((m) => ({ ...m, diagnostics: [] }));
      try {
        await p.goto('#tab=system');
        assert.equal(await p.count('.status-item[data-id=messages]'), 0);
      } finally {
        await server.reset();
      }
    });
  });

  group('Status bar', () => {
    check('the count of problems opens and closes the panel with them', async (p) => {
      await p.goto('#tab=system');
      await p.click('.status-item[data-id=problems]');
      await p.see('.panel');
      // in one look: the count in its text may change
      assert.ok(await p.js(() => document.querySelector('.panel-tab.on') === document.querySelector('.panel-tab[aria-selected=true]')));
      assert.match(await p.text('.panel-tab.on'), /^Problems/);
      await p.click('.status-item[data-id=problems]');
      assert.equal(await p.count('.panel'), 0);
    });
    check('the names of the packs open the page about them', async (p) => {
      await p.goto('#tab=system');
      await p.click('.status-item[data-id=packs]');
      assert.equal(await shown(p), 'Packs');
    });
    check('every item has a tip that says more than its text', async (p) => {
      await p.goto('#tab=system');
      const items = await p.js(() => [...document.querySelectorAll('.status-item')].map((e) => [e.dataset.id, e.title]));
      assert.deepEqual(items.filter(([id, tip]) => !tip && id !== 'version'), []);
    });
    check('Reload asks the server again', async (p) => {
      await p.goto('#tab=system');
      await p.js(() => { window.asks = 0; const real = window.fetch; window.fetch = (...a) => (String(a[0]).includes('/api/meta') && window.asks++, real(...a)); });
      await p.click('.status-item[data-id=reload]');
      await p.until(() => window.asks > 0, { what: 'a question to the server' });
    });
  });

  group('While lay reads', () => {
    check('"Loading…" stands where the page comes, the rest of the window is there, and an icon can be clicked already', async (p, server) => {
      server.hold(/^\/api\/meta/);
      try {
        await p.goto('', { ready: '' });
        await p.see('.waiting :: Loading…');
        assert.deepEqual([await p.text('.status-item'), await p.count('.icon-item'), await layout(p)], ['Loading', 8, []]);
        await p.click('.icon-item[aria-label="Code"]');
        assert.deepEqual(await tabs(p), ['Code map']);
        server.release();
        await p.see('.search-field :: system-demo');
        assert.deepEqual(await tabs(p), ['Code map']);
      } finally {
        await server.reset();
      }
    });
    check('the parts are still being read: it says so, and the code map can be opened meanwhile', async (p, server) => {
      server.say((m) => ({ ...m, parts: { state: 'pending' } }));
      try {
        await p.goto('', { ready: '' });
        await p.see('.waiting :: Reading your parts…');
        await p.see('.status-item :: Reading your parts');
        await p.click('.btn :: Open the code map meanwhile');
        assert.equal(await shown(p), 'Code map');
      } finally {
        await server.reset();
      }
    });
    check('an answer that says the server is out of order is shown, and "Try again" goes on', async (p, server) => {
      p.expects('answer 500');
      server.fail(/^\/api\/meta/);
      try {
        await p.goto('', { ready: '' });
        await p.see('.waiting .btn :: Try again');
        assert.match(await p.text('.waiting'), /The demo server is out of order/);
        await p.see('.status-item :: Could not load the scan');
        await server.reset();
        await p.click('.btn :: Try again');
        await p.see('.page-tab :: System map');
      } finally {
        await server.reset();
      }
    });
    check('a scan of last time that is read again, or could not be, is said in the status bar and above the map', async (p, server) => {
      server.say((m) => ({ ...m, refreshing: true, refreshFailed: 'The demo ran out of memory.', parts: { ...m.parts, state: 'failed', failed: 'lay.ts could not be read.' } }));
      try {
        await p.goto('#tab=system');
        for (const text of ['Updating', 'Not updated', 'Old parts']) await p.see(`.status-item :: ${text}`);
        assert.match(await p.text('.old-parts'), /^These parts were read (just now|\d+ minutes? ago), and could not be read again\. lay\.ts could not be read\.$/);
        await p.size(400, 270);
        assert.deepEqual(await layout(p), []);
        assert.ok((await pagesHigh(p)) > 60, `the page is ${await pagesHigh(p)} high`);
      } finally {
        await server.reset();
      }
    });
    check('a very long project name ends in "…" in the search field and the path, and the name of the page stays whole', async (p, server) => {
      server.say((m) => ({ ...m, rootName: 'a-very-long-demo-project-name-'.repeat(5) }));
      try {
        await p.app({ bare: true });
        for (const w of [1400, 900, 620]) {
          await p.size(w, 600);
          await p.goto('#tab=table');
          assert.deepEqual([...(await layout(p)), ...(await reach(p, '.title-row', '.path-bar'))], []);
          const cut = await p.js(() => { const e = document.querySelector('.path-here'); return e.scrollWidth - e.clientWidth; });
          assert.ok(cut <= 1, `${w}: "All code" is cut by ${cut} px`);
        }
      } finally {
        await server.reset();
      }
    });
  });

  group('The server stops', () => {
    check('"Offline" is in the status bar, the page stays, and both are over when it is back', async (p, server) => {
      p.expects(/ERR_|failed/);
      try {
        await p.goto('#tab=system');
        await p.see('.tree-row :: parcel-webhook');
        await sleep(300);
        await server.down();
        await p.see('.status-item :: Offline');
        assert.deepEqual([await tabs(p), await p.count('.tree-row :: parcel-webhook')], [['System map'], 1]);
        await server.up();
        await p.gone('.status-item :: Offline', { ms: 20_000 });
        assert.equal(await p.count('.tree-row :: parcel-webhook'), 1);
      } finally {
        await server.reset();
      }
    });
    check('Reload meanwhile says that it failed, in whole sentences', async (p, server) => {
      p.expects(/ERR_|failed/);
      try {
        await p.goto('#tab=system');
        await p.see('.tree-row :: parcel-webhook');
        await sleep(300);
        await server.down();
        await p.see('.status-item :: Offline');
        await p.click('.main-top [aria-label="Reload"]');
        const said = await p.until(() => [...document.querySelectorAll('.main *')].find((e) => e.children.length === 0 && /^Reading your parts again failed/.test(e.textContent))?.textContent, { what: 'what went wrong' });
        assert.doesNotMatch(said, /[a-z] This is/, 'two sentences without a full stop between them');
      } finally {
        await server.reset();
      }
    });
    check('a page that is opened meanwhile says why it is empty, once, and fills itself when the server is back', async (p, server) => {
      p.expects(/ERR_|failed/);
      try {
        await p.goto('#tab=system');
        await p.see('.tree-row :: parcel-webhook');
        await server.down();
        await p.see('.status-item :: Offline');
        await p.click('.icon-item[aria-label="Code"]');
        await row(p, 'All code');
        await p.until(() => /could not be read/.test(document.querySelector('.pages').innerText), { what: 'the reason on the page' });
        const side = (await p.text('.side-bar')).match(/could not be read/gi) ?? [];
        await server.up();
        await p.see('.pages * :: APP_ID', { ms: 20_000 });
        await p.see('.side-bar .tree-list * :: shop-shipping');
        assert.equal(side.length, 1, 'the side bar says it more than once');
      } finally {
        await server.reset();
      }
    });
    check('what went wrong is said in words a person knows, not as "Failed to fetch"', async (p, server) => {
      p.expects(/ERR_|failed/);
      try {
        await p.goto('#tab=system');
        await p.see('.tree-row :: parcel-webhook');
        await server.down();
        await p.see('.status-item :: Offline');
        await p.click('.icon-item[aria-label="Code"]');
        await row(p, 'All code');
        await p.until(() => /could not be read/.test(document.querySelector('.pages').innerText), { what: 'the reason on the page' });
        assert.doesNotMatch(await p.text('.pages'), /Failed to fetch/);
      } finally {
        await server.reset();
      }
    });
    check('the search still finds the parts, and says that the code could not be searched', async (p, server) => {
      p.expects(/ERR_|failed/);
      try {
        await p.goto('#tab=system');
        await p.see('.tree-row :: parcel-webhook');
        await sleep(300);
        await server.down();
        await p.press('Ctrl+P');
        await p.type('server');
        await p.see('.pal-hint');
        assert.match(await p.text('.pal-hint'), /^The code could not be searched/);
        assert.ok(await p.count('.pal-row'));
      } finally {
        await server.reset();
      }
    });
  });

  group('Another project', () => {
    check('is served at the same address: its name is shown and the tabs of the first one are gone', async (p, server) => {
      try {
        await p.goto('#tab=system');
        // when the parts are read the page asks again by itself: it is to be Reload that brings the other project
        await p.gone('.status-item[data-id=parts]');
        await p.press('2');
        await p.press('3');
        server.say((m) => ({ ...m, root: 'C:/work/other-shop', rootName: 'other-shop' }));
        await p.click('.status-item[data-id=reload]');
        await p.see('.search-field :: other-shop');
        await p.see('.page-tab');
        assert.deepEqual(await tabs(p), ['System map']);
      } finally {
        await server.reset();
      }
    });
    check('the name of the browser tab says which project it is, so that two of them can be told apart', async (p) => {
      await p.goto('#tab=system');
      assert.match(await p.js('document.title'), /system-demo/);
    });
    check('sizes of the window are the same for every project', async (p, server) => {
      try {
        await p.goto('#tab=system');
        await p.drag('.edge-side', 60, 0);
        const { w } = await box(p, '.side-bar');
        server.say((m) => ({ ...m, root: 'C:/work/other-shop', rootName: 'other-shop' }));
        await p.reload();
        await p.see('.search-field :: other-shop');
        assert.equal((await box(p, '.side-bar')).w, w);
      } finally {
        await server.reset();
      }
    });
  });

  group('Inside VS Code', () => {
    check('one row at the top, and no icon bar, status bar or window buttons of its own', async (p) => {
      await editor(p);
      assert.deepEqual([await p.count('.title-row'), await p.count('.icon-bar'), await p.count('.status-bar'), await p.count('.window-buttons')], [1, 0, 0, 0]);
      assert.equal(await p.text('.menu-button'), 'System');
    });
    for (const theme of ['dark', 'light'])
      check(`it has the ${theme} colours of the editor, whatever the computer has, and offers no theme of its own`, async (p) => {
        await p.scheme(theme === 'dark' ? 'light' : 'dark');
        await editor(p, '#tab=system', theme);
        assert.equal(await p.js('document.documentElement.dataset.theme'), theme);
        await p.click('.menu-button');
        await p.hover('.menu-item :: View');
        await p.see('.menu-text :: Appearance');
        await p.hover('.menu-text :: Appearance');
        await p.see('.menu-text :: Reset Sizes');
        assert.equal(await p.count('.menu-text :: Dark'), 0);
      });
    check('its menu opens every place', async (p) => {
      p.expects('/api/diff');
      await editor(p);
      for (const [place, page] of [['Code', 'Code map'], ['Problems', 'Problems'], ['Security', 'Security'], ['Changes', 'Changes'], ['Packs', 'Packs'], ['System', 'System map']]) {
        await p.click('.menu-button');
        await p.click(`.menu-text :: ${place}`);
        assert.deepEqual([await shown(p), await p.text('.menu-button')], [page, place]);
      }
    });
    check('its menu has View, Go and Help inside it, and Settings', async (p) => {
      await editor(p);
      for (const [name, one] of [['View', 'Appearance'], ['Go', 'Timers'], ['Help', 'Connect AI']]) {
        await p.click('.menu-button');
        await p.hover(`.menu-text :: ${name}`);
        await p.see(`.menu-text :: ${one}`);
        await p.press('Escape', { times: 2 });
      }
      await p.click('.menu-button');
      await p.click('.menu-text :: Settings');
      await p.see('.box :: Settings');
    });
    check('the keys 1, 2, 3 and / work, and those with Ctrl and the F keys are left to the editor', async (p) => {
      await editor(p);
      await p.press('2');
      await p.press('3');
      assert.deepEqual(await tabs(p), ['System map', 'Code map', 'Problems']);
      for (const key of ['Ctrl+B', 'Ctrl+J', 'Ctrl+P', 'Ctrl+W', 'Ctrl+Shift+P', 'F1']) await p.press(key);
      assert.deepEqual([await p.count('.side-bar'), await p.count('.panel'), await p.count('.pal'), (await tabs(p)).length], [1, 0, 0, 3]);
      await p.press('/');
      await p.see('.pal');
    });
    check('no tip or menu names a key that does not work there', async (p) => {
      await editor(p);
      await p.click('.menu-button');
      await p.hover('.menu-text :: View');
      await sleep(200);
      const named = await p.js(() => [...document.querySelectorAll('[title], .menu-item')].map((e) => e.title || e.innerText).filter((t) => /Ctrl\+|Alt\+|\bF\d+\b/.test(t)));
      assert.deepEqual(named, []);
    });
    check('the icons show and hide the side bar, the panel and the details', async (p) => {
      await editor(p, '#tab=map');
      for (const [label, css] of [['Toggle Primary Side Bar', '.side-bar'], ['Toggle Panel', '.panel'], ['Toggle Secondary Side Bar', '.details']]) {
        const before = await p.count(css);
        await p.click(`[aria-label="${label}"]`);
        assert.equal(await p.count(css), 1 - before, css);
        await p.click(`[aria-label="${label}"]`);
        assert.equal(await p.count(css), before, css);
      }
    });
    check('what matters most of the state is said in the row: here that the types were not checked', async (p) => {
      await editor(p);
      // that the parts are still being read matters more
      await p.see('.host-row .status-item :: Types not checked');
      assert.deepEqual(await p.texts('.host-row .status-item'), ['Types not checked']);
    });
    check('closing the last tab goes to Welcome there too', async (p) => {
      await editor(p);
      await p.click('.page-tab-close');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('a tab opened on a page about one thing shows that page', async (p) => {
      await editor(p, '#tab=function&sys=twenty:function:shop-shipping/parcel-webhook');
      assert.equal(await shown(p), 'parcel-webhook');
    });
    for (const [w, h] of [[1400, 800], [900, 500], [620, 420], [400, 420], [300, 300]])
      check(`${w} x ${h}: the row and the bars fit in the tab of the editor`, async (p) => {
        await p.size(w, h);
        await editor(p, '#tab=map');
        assert.deepEqual([...(await layout(p)), ...(await reach(p, '.title-row', '.main-top', '.side-bar'))], []);
      });
  });

  group('With the keyboard only', () => {
    /** What has the focus after each Tab, until it leaves the page, and whether that can be seen. */
    const walk = async (p) => {
      const stops = [];
      for (let i = 0; i < 90; i++) {
        await p.press('Tab');
        const stop = await p.js(() => {
          const e = document.activeElement;
          if (!e || e === document.body) return undefined;
          const ring = (x) => { const c = x && getComputedStyle(x); return !!c && ((c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0) || c.boxShadow !== 'none' || (x.matches('input') && c.borderTopColor === getComputedStyle(document.documentElement).getPropertyValue('--focus').trim())); };
          const r = e.getBoundingClientRect();
          const bars = { title: '.title-row', icons: '.icon-bar', side: '.side-bar', tabs: '.main-top', path: '.path-bar', page: '.pages', panel: '.panel-place', details: '.details', status: '.status-bar' };
          return {
            in: Object.keys(bars).find((k) => e.closest(bars[k])),
            name: e.getAttribute('aria-label') || e.title || e.innerText.trim() || e.placeholder,
            field: e.matches('input'),
            ring: ring(e) || ring(e.querySelector('.at')),
            inSight: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1,
          };
        });
        if (!stop) break;
        stops.push(stop);
      }
      return stops;
    };
    for (const kind of ['system', 'map'])
      check(`Tab goes through the bars in the order they stand, on the ${PAGES[kind]}`, async (p) => {
        await p.goto(`#tab=${kind}`);
        await p.press('Ctrl+J');
        // a bar that is still empty has nothing to stop at
        for (const css of ['.panel', '.status-item[data-id=problems]', '.path-step', '.side-bar .tree-row, .side-bar .tr']) await p.see(css);
        await p.until(() => document.querySelector('.pages g.sn, .map-svg .n') && !document.querySelector('.sv-progress'), { what: 'the map' });
        if (kind === 'map') await allProblems(p);
        await p.js('document.activeElement.blur()');
        const stops = await walk(p);
        assert.deepEqual([...new Set(stops.map((s) => s.in))], ['title', 'icons', 'side', 'tabs', 'path', 'page', 'panel', ...(kind === 'map' ? ['details'] : []), 'status']);
        assert.equal(stops.map((s) => s.in).filter((x, i, all) => x !== all[i - 1]).length, kind === 'map' ? 9 : 8, 'it goes back to a bar it has left');
        assert.deepEqual(stops.filter((s) => !s.name || !s.inSight), []);
      });
    check('whatever has the focus shows it', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.js('document.activeElement.blur()');
      // a field shows it with its edge
      assert.deepEqual((await walk(p)).filter((s) => !s.ring && !s.field).map((s) => `${s.in}: ${s.name}`), []);
    });
    check('a field that has the focus has another edge than one that has not', async (p) => {
      await p.goto('#tab=system');
      await p.see('.tree-row');
      const edge = () => p.js(() => getComputedStyle(document.querySelector('[aria-label="Filter the parts"]')).borderTopColor);
      const before = await edge();
      await p.js(() => document.querySelector('[aria-label="Filter the parts"]').focus());
      await sleep(200);
      assert.notEqual(await edge(), before);
    });
    check('the parts: arrows move, Right and Left open and fold, Home and End, Enter picks one', async (p) => {
      await p.goto('#tab=system');
      await p.see('.tree-row');
      await p.js(() => document.querySelector('.side-bar .list').focus());
      const at = () => p.text('.tree-row.at');
      await p.press('Home');
      assert.match(await at(), /^Runs/);
      await p.press('ArrowDown');
      assert.equal(await at(), 'cron');
      await p.press('ArrowLeft');
      assert.match(await at(), /^Runs/);
      const all = await p.count('.tree-row');
      await p.press('ArrowLeft');
      assert.equal(await p.count('.tree-row'), all - 7);
      await p.press('ArrowRight');
      assert.equal(await p.count('.tree-row'), all);
      await p.press('End');
      assert.equal(await at(), 'Twenty data');
      await p.press('Home');
      await p.press('ArrowDown', { times: 2 });
      await p.press('Enter');
      await p.until(() => location.hash.includes('label-on-parcel'), { what: 'the part in the address' });
    });
    check('the first Tab goes to the menus, the arrows from one to the next, and Escape closes an open one', async (p) => {
      await p.goto('#tab=system');
      await p.js('document.activeElement.blur()');
      await p.press('Tab');
      assert.equal(await p.js('document.activeElement.innerText'), 'File');
      await p.press('ArrowRight');
      assert.equal(await p.js('document.activeElement.innerText'), 'View');
      await p.press('Enter');
      await p.see('.menu-list');
      await p.press('Escape');
      assert.equal(await p.js('document.activeElement.innerText'), 'View');
    });
    check('every button, field and tab has a name, and the bars are named landmarks', async (p) => {
      await p.goto('#tab=map');
      await p.press('Ctrl+J');
      assert.deepEqual(await p.nameless(), []);
      const roles = await p.js(() => ({ main: document.querySelectorAll('main').length, nav: document.querySelector('nav.icon-bar')?.getAttribute('aria-label'), unnamed: [...document.querySelectorAll('nav, aside, [role=tablist], [role=tree], [role=separator], [role=dialog]')].filter((e) => e.getClientRects().length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')).map((e) => `${e.tagName.toLowerCase()}.${e.className}`) }));
      assert.deepEqual(roles, { main: 1, nav: 'Places', unnamed: [] });
    });
    check('a tab says that it is the shown one, and what it shows is its panel', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.tab-strip [role=tab]')].map((e) => [e.getAttribute('aria-selected'), e.tabIndex])), [['false', -1], ['true', 0]]);
      assert.equal(await p.attr('.pages', 'aria-label'), 'Code map');
    });
  });
}
