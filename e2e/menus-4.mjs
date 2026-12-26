/** Keys: two in a row, while typing, and their page. The themes, the status bar, and the one row inside VS Code. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';
import { serve } from './lib/start.mjs';
import { answers, focus, inside, into, menu, names, open, panel, parts, requests, rows, shown, tabs, theme } from './menus.mjs';

export const title = 'Keys, themes, the status bar, and inside VS Code';
export const project = { folder: 'examples/system-demo' };

const note = (p) => p.js(() => document.querySelector('.status-note')?.innerText ?? '');
const item = (id) => `.status-item[data-id=${id}]`;
const texts = (p) => p.js(() => Object.fromEntries([...document.querySelectorAll('.status-item')].filter((e) => !e.inert).map((e) => [e.dataset.id, e.innerText.trim()])));
const inVsCode = async (p, look = 'dark') => {
  p.ready = `!!document.querySelector('.host-row')`;
  await p.goto(`?host=vscode&theme=${look}#tab=system`, { ready: p.ready });
  await p.see('.sv-svg .sn');
};

export default function ({ group, check }) {
  group('Two keys in a row', () => {
    check('the status bar says that the second one is waited for, and then it is gone', async (p) => {
      await open(p);
      await p.press('Ctrl+K');
      assert.equal(await note(p), '(Ctrl+K) was pressed. Waiting for second key of chord...');
      await p.press('Ctrl+S');
      assert.deepEqual([await note(p), await p.count('.box')], ['', 1]);
    });
    check('a wrong second key says so, and does nothing of its own', async (p) => {
      await open(p);
      await p.press('Ctrl+K');
      await p.press('2');
      assert.deepEqual([await note(p), await shown(p)], ['The key combination (Ctrl+K, 2) is not a command.', 'System map']);
      await p.press('2');
      assert.equal(await shown(p), 'Code map');
      await p.until(() => !document.querySelector('.status-note'), { ms: 4000 });
    });
    check('Escape takes the first one back, and closes nothing', async (p) => {
      await open(p);
      await p.press('Ctrl+J');
      await p.press('Ctrl+K');
      await p.press('Escape');
      assert.deepEqual([await note(p), await panel(p)], ['', 'Details']);
      await p.press('3');
      assert.equal(await shown(p), 'Problems');
    });
    check('after five seconds the first one is forgotten', async (p) => {
      await open(p);
      await p.press('Ctrl+K');
      await p.see('.status-note');
      await p.until(() => !document.querySelector('.status-note'), { what: 'the first key to be forgotten' });
      await p.press('Ctrl+S');
      assert.equal(await p.count('.box'), 0);
    });
    check('the second one may be pressed with Ctrl still down, and works while something is typed', async (p) => {
      await open(p);
      await p.click('.side-filter input');
      await p.press('Ctrl+K Ctrl+T');
      assert.equal(await p.attr('.pal', 'aria-label'), 'Select Color Theme (Up/Down Keys to Preview)');
    });
  });

  group('Keys while typing', () => {
    check('letters, digits and signs are text in a field, and no command', async (p) => {
      await open(p);
      await p.click('.side-filter input');
      for (const key of ['1', '2', '3', '4', '5', 'f', '/', '[', ']']) await p.press(key);
      assert.deepEqual([await p.attr('.side-filter input', '.value'), await tabs(p), await p.count('.pal')], ['12345f/[]', ['System map'], 0]);
    });
    check('letters, digits and signs do nothing over an open box', async (p) => {
      await open(p);
      await p.press('Ctrl+,');
      await p.js(() => document.querySelector('.box .set-tabs').parentElement.querySelector('.set-toc button').focus());
      for (const key of ['1', '2', '3', '4', 'f', '/', '[']) await p.press(key);
      assert.deepEqual([await tabs(p), await p.count('.pal'), await p.count('.box')], [['System map'], 0, 1]);
    });
    check('Shift or Caps Lock does not change a letter, and Alt does', async (p) => {
      await open(p);
      await p.press('Alt+2');
      await p.press('Shift+F');
      assert.equal(await shown(p), 'System map');
      await p.press('2');
      assert.equal(await shown(p), 'Code map');
    });
    check('Ctrl+C and Ctrl+A stay with the browser', async (p) => {
      await open(p);
      await p.js(() => void window.addEventListener('keydown', (e) => ((window.__own ??= []).push(e.defaultPrevented))));
      await p.press('Ctrl+C');
      await p.press('Ctrl+A');
      assert.deepEqual(await p.js('window.__own.filter(Boolean)'), []);
    });
    check('Escape closes one thing at a time: a menu in the box, then the box, and then nothing more', async (p) => {
      await open(p);
      await p.press('Ctrl+,');
      await p.click('.box [aria-label="Filter Settings"]');
      await p.press('Escape');
      assert.deepEqual([await p.count('.menu-list'), await p.count('.box')], [0, 1]);
      await p.press('Escape');
      assert.equal(await p.count('.box'), 0);
      await p.press('Escape');
      assert.deepEqual([await tabs(p), await p.count('.side-bar')], [['System map'], 1]);
    });
  });

  group('One over the other', () => {
    check('the command list and the list of themes take the place of the Settings', async (p) => {
      await open(p);
      for (const key of ['Ctrl+Shift+P', 'Ctrl+K Ctrl+T']) {
        await p.press('Ctrl+,');
        await p.press(key);
        assert.deepEqual([await p.count('.pal'), await p.count('.box')], [1, 0], key);
        await p.press('Escape');
      }
    });
    check('Ctrl+, from the command list closes the list', async (p) => {
      await open(p);
      await p.press('Ctrl+Shift+P');
      await p.press('Ctrl+,');
      assert.deepEqual([await p.count('.pal'), await p.count('.box')], [0, 1]);
    });
    check('Ctrl+K Ctrl+S from the search closes the search', async (p) => {
      await open(p);
      await p.press('Ctrl+P');
      await p.press('Ctrl+K Ctrl+S');
      assert.deepEqual([await p.count('.pal'), await p.count('.box')], [0, 1]);
    });
    check('with the Settings open, Ctrl+W does not close a tab behind them', async (p) => {
      await open(p);
      await p.press('2');
      await p.press('Ctrl+,');
      await p.press('Ctrl+W');
      assert.deepEqual(await tabs(p), ['System map', 'Code map']);
    });
    check('with the Settings open, Ctrl+B and Ctrl+J do not change the window behind them', async (p) => {
      await open(p);
      await p.press('Ctrl+,');
      await p.press('Ctrl+B');
      await p.press('Ctrl+J');
      assert.deepEqual([await p.count('.side-bar'), await panel(p)], [1, 'closed']);
    });
  });

  group('Keyboard Shortcuts', () => {
    const ROWS = '.keys-list tbody tr';
    check('commands with keys come first, each half in the order of the letters', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+S');
      const all = await p.js((css) => [...document.querySelectorAll(css)].map((r) => [r.cells[0].innerText, !!r.cells[1].innerText.trim()]), ROWS);
      const first = all.findIndex(([, keys]) => !keys);
      assert.ok(first > 25 && all.slice(first).every(([, keys]) => !keys));
      for (const half of [all.slice(0, first), all.slice(first)]) assert.deepEqual(half.map(([n]) => n), half.map(([n]) => n).sort((a, b) => a.localeCompare(b)));
      assert.deepEqual([await p.nameless(), await p.cutOff('.box')], [[], []]);
    });
    check('finds by name, by key and by id, says when nothing is found, and the x empties the field', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+S');
      const all = await p.count(ROWS);
      for (const [text, want] of [['side toggle primary', 'View: Toggle Primary Side Bar Visibility'], ['ctrl+k f', 'File: Close Folder'], ['selectTheme', 'Preferences: Color Theme']]) {
        await p.fill('.box input', text);
        assert.equal((await p.texts(`${ROWS} td:first-child`))[0], want, text);
      }
      await p.fill('.box input', 'zzz');
      assert.equal(await p.text('.set-none'), 'No Keybindings Found');
      await p.click('[aria-label="Clear Keybindings Search Input"]');
      assert.deepEqual([await p.count(ROWS), await p.attr('.box input', '.value')], [all, '']);
    });
    check('a wide key is drawn key by key, and two keys of one command with "or"', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+S');
      const of = (id) => p.js((i) => document.querySelector(`.keys-list tr[title="${i}"]`).cells[1].innerText.replace(/\s+/g, ' ').trim(), id);
      assert.match(await of('workbench.action.showCommands'), /^Ctrl ?\+ ?Shift ?\+ ?P or F1$/);
    });
    check('every letter is shown as a capital, as VS Code writes them', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+S');
      const small = await p.js(() => [...document.querySelectorAll('.keys-list .caps')].map((c) => c.getAttribute('aria-label')).filter((k) => /(^|[+ ])[a-z]$/.test(k)));
      assert.deepEqual(small, []);
    });
    check('scrolls to its last row, also in a low window, and stays inside a narrow one', async (p) => {
      await p.size(620, 420);
      await open(p);
      await p.press('Ctrl+K Ctrl+S');
      await p.wheel('.keys-list', 9000);
      const [row, list, box, wide] = await p.js(() => [[...document.querySelectorAll('.keys-list tbody tr')].at(-1).getBoundingClientRect().bottom, document.querySelector('.keys-list').getBoundingClientRect().bottom, document.querySelector('.box').getBoundingClientRect().bottom, document.querySelector('.keys-list').scrollWidth - document.querySelector('.keys-list').clientWidth]);
      assert.ok(row <= list + 1 && box <= 420, `${row} ${list} ${box}`);
      assert.equal(wide, 0);
    });
    check('Maximize, Restore and the x; a click beside the box closes it; the Tab key stays in it', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+S');
      const was = (await p.box('.box')).w;
      await p.click('.box [aria-label=Maximize]');
      assert.ok((await p.box('.box')).w > was + 100);
      await p.click('.box [aria-label=Restore]');
      assert.equal((await p.box('.box')).w, was);
      await p.press('Tab', { times: 12 });
      assert.equal(await p.js(() => !!document.activeElement.closest('.box')), true);
      await p.press('Shift+Tab', { times: 12 });
      assert.equal(await p.js(() => !!document.activeElement.closest('.box')), true);
      await p.click('.box [aria-label=Close]');
      assert.equal(await p.count('.box'), 0);
      await p.press('Ctrl+K Ctrl+S');
      await p.click({ x: 20, y: 450 });
      assert.equal(await p.count('.box'), 0);
    });
  });

  group('Themes', () => {
    const pick = (p) => p.press('Ctrl+K Ctrl+T');
    check('the list has the three, a tick at the one that is on, and shows each while it is marked', async (p) => {
      await open(p);
      await pick(p);
      assert.deepEqual([await names(p), await p.text('.pal-row.on .pal-name')], [['Dark', 'Light', 'Same as the Computer'], 'Same as the Computer']);
      await p.press('ArrowUp');
      assert.equal(await theme(p), 'light');
      await p.press('ArrowUp');
      assert.equal(await theme(p), 'dark');
      await p.press('ArrowDown');
      await p.press('Escape');
      assert.equal(await theme(p), 'dark', 'Escape goes back to the old one');
    });
    check('Enter and a click take it, and it is there after a reload', async (p) => {
      await open(p);
      await pick(p);
      await p.press('ArrowUp');
      await p.press('Enter');
      assert.equal(await theme(p), 'light');
      await p.reload();
      assert.equal(await theme(p), 'light');
      await pick(p);
      await p.click('.pal-row :: Dark');
      await p.reload();
      assert.equal(await theme(p), 'dark');
    });
    check('a click beside the list goes back to the old one', async (p) => {
      await open(p);
      await pick(p);
      await p.press('ArrowUp');
      await p.click({ x: 1300, y: 700 });
      assert.deepEqual([await p.count('.pal'), await theme(p)], [0, 'dark']);
    });
    check('Ctrl+K Ctrl+T a second time, and then Escape, goes back to the old one', async (p) => {
      await open(p);
      await pick(p);
      await p.press('ArrowUp');
      await pick(p);
      await p.press('Escape');
      assert.equal(await theme(p), 'dark');
    });
    check('a theme that is found by its name is shown, as one that is marked with the arrows', async (p) => {
      await open(p);
      await pick(p);
      await p.type('light');
      assert.deepEqual([await names(p), await theme(p)], [['Light'], 'light']);
    });
    check('says when no theme has that name', async (p) => {
      await open(p);
      await pick(p);
      await p.type('zzz');
      assert.match((await p.texts('.pal-hint')).join(), /^No matching/);
      await p.press('Enter');
      assert.equal(await p.count('.pal'), 1);
    });
    check('"Same as the Computer" follows the computer at once, and a chosen one does not', async (p) => {
      await open(p);
      await p.scheme('light');
      await p.until(() => document.documentElement.dataset.theme === 'light');
      await menu(p, 'View', 'Appearance', 'Dark');
      await p.scheme('dark');
      await p.scheme('light');
      await sleep(100);
      assert.equal(await theme(p), 'dark');
      await menu(p, 'View', 'Appearance', 'Same as the Computer');
      assert.equal(await theme(p), 'light');
    });
    check('every text around the page, in a menu and in the Settings can be read in both themes', async (p) => {
      const pale = () => {
        const rgb = (c) => (c.match(/[\d.]+/g) ?? []).map(Number);
        const light = ([r, g, b]) => [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        const back = (e) => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length === 3 || c[3] > 0.9) return c; } return [255, 255, 255]; };
        const found = new Set();
        for (const e of document.querySelectorAll('.title-row *, .side-bar *, .status-bar *, .box *, .menu-list *, .tab-strip *')) {
          const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
          if (!own || !e.checkVisibility({ opacityProperty: true }) || e.closest('[aria-disabled], :disabled')) continue;
          const [a, b] = [light(rgb(getComputedStyle(e).color)), light(back(e))].sort((x, y) => y - x);
          if ((a + 0.05) / (b + 0.05) < 3) found.add(`${e.className || e.tagName}: ${e.innerText.slice(0, 30)} ${((a + 0.05) / (b + 0.05)).toFixed(1)}`);
        }
        return [...found];
      };
      for (const scheme of ['dark', 'light']) {
        await p.scheme(scheme);
        await open(p);
        await menu(p, 'File');
        assert.deepEqual(await p.js(pale), [], `${scheme}, with a menu`);
        await p.press('Escape');
        await p.press('Ctrl+,');
        assert.deepEqual(await p.js(pale), [], `${scheme}, with the settings`);
        await p.press('Escape');
      }
    });
  });

  group('Status bar', () => {
    const META = '/api/meta';
    check('its items, in their order, each with a text that says more under the mouse', async (p) => {
      await open(p);
      const all = await p.js(() => [...document.querySelectorAll('.status-item')].map((e) => [e.dataset.id, e.innerText.trim().replace(/\s+/g, ' '), e.title]));
      assert.deepEqual(all.map(([id, text]) => [id, text.replace(/\d+\.\d+\.\d+/, 'x').replace(/^Scanned .*/, 'Scanned')]), [['problems', '1 0'], ['messages', '2 messages'], ['types', 'Types not checked'], ['packages', 'Packages not installed'], ['counts', '20 parts, 21 links'], ['reload', 'Reload'], ['age', 'Scanned'], ['packs', 'compose, env, http +2'], ['version', 'lay x']]);
      assert.deepEqual(all.filter(([id, , tip]) => !tip && id !== 'version'), []);
      assert.equal(await p.attr(item('problems'), 'aria-label'), '1 error');
      assert.match(await p.attr(item('counts'), 'title'), /^8 files\n5 functions\n/);
    });
    check('a click on the problems opens and closes their list; on the packs, the Packs page; on Reload, it asks again', async (p) => {
      await open(p);
      await p.click(item('problems'));
      assert.equal(await panel(p), 'Problems');
      await p.click(item('problems'));
      assert.equal(await panel(p), 'closed');
      const before = requests(p, META);
      await p.click(item('reload'));
      assert.equal(requests(p, META), before + 1);
      await p.click(item('packs'));
      assert.equal(await shown(p), 'Packs');
    });
    check('a text that is no button does not look like one', async (p) => {
      await open(p);
      for (const id of ['types', 'counts', 'version']) assert.deepEqual([await p.js((c) => document.querySelector(c).tagName, item(id)), await p.js((c) => getComputedStyle(document.querySelector(c)).cursor === 'pointer', item(id))], ['SPAN', false], id);
    });
    check('nothing wrong, no messages, everything installed: then it says just that', async (p) => {
      await answers(p, META, (m) => Object.assign(m, { issueCounts: {}, diagnostics: [], typecheck: { enabled: true }, dependenciesInstalled: true, parts: { state: 'ready', parts: 0, links: 0, packs: [] }, watching: true, generatedAt: 'no date' }));
      await p.goto('#tab=map');
      await p.see(item('watching'));
      const { version, problems, ...rest } = await texts(p);
      assert.deepEqual(rest, { counts: '8 files, 5 functions', watching: 'Watching' });
    });
    check('how old the scan is, in words, and the name of what was scanned', async (p) => {
      await answers(p, META, `(m) => { m.generatedAt = new Date(Date.now() - (sessionStorage.age ?? 0) * 60000 - 5000).toISOString(); m.source = 'v1.2'; }`);
      await open(p, 'map');
      for (const [minutes, text] of [[1, '1 minute ago'], [59, '59 minutes ago'], [60, '1 hour ago'], [60 * 24, '1 day ago'], [60 * 24 * 9, '9 days ago']]) {
        await p.js((n) => void (sessionStorage.age = n), minutes);
        await p.reload();
        await p.see(item('age'));
        assert.equal((await texts(p)).age, `Scanned ${text}`);
      }
      assert.equal((await texts(p)).source, 'v1.2');
    });
    check('parts that are being read, that could not be read, and old ones', async (p) => {
      await answers(p, META, `(m) => { m.parts = JSON.parse(sessionStorage.parts ?? '{"state":"ready"}'); }`);
      await p.goto('#tab=map');
      const [failed, size] = [{ state: 'failed', failed: 'Out of memory' }, { parts: 20, links: 21 }];
      for (const [parts, id, text] of [[{ state: 'pending' }, 'parts', 'Reading your parts'], [{ state: 'pending', ...size }, 'updating', 'Updating'], [failed, 'parts', 'Could not read your parts'], [{ ...failed, ...size }, 'parts', 'Old parts']]) {
        await p.js((v) => void (sessionStorage.parts = v), JSON.stringify(parts));
        await p.reload();
        await p.see(item(id));
        assert.equal((await texts(p))[id], text);
        if (parts.failed) assert.match(await p.attr(item(id), 'title'), /could not be read.*Out of memory/);
      }
      await p.click(item('parts'));
      assert.equal(await shown(p), 'System map');
    });
    check('counts the problems of the parts also when the parts were read after a page about code was opened', async (p) => {
      await answers(p, META, `(m) => { if (!window.__read) m.parts = { state: 'pending' }; }`);
      await p.goto('#tab=map');
      await p.see(item('parts'));
      assert.equal((await texts(p)).parts, 'Reading your parts');
      await sleep(700);
      await p.js('window.__read = true');
      await p.click(item('reload'));
      await p.until(() => !document.querySelector('.status-item[data-id=parts]'), { what: 'the parts to be read' });
      await p.until(() => document.querySelector('.status-item[data-id=problems]').getAttribute('aria-label') === '1 error', { what: '1 error in the status bar, which says "No problems"' });
    });
    check('a new scan that failed: "Not updated", with the reason', async (p) => {
      await answers(p, META, (m) => Object.assign(m, { refreshFailed: 'The folder is gone.' }));
      await open(p, 'map');
      assert.equal((await texts(p)).notUpdated, 'Not updated');
      assert.match(await p.attr(item('notUpdated'), 'title'), /The folder is gone\.$/);
    });
    check('a scan that cannot be loaded: it says so, and a click tries again', async (p) => {
      p.expects('500');
      await p.before(`(() => { const real = window.fetch; window.broken = true; window.fetch = (...a) => window.broken && String(a[0]).includes('${META}') ? Promise.resolve(new Response('{"error":"The scan is gone"}', { status: 500 })) : real(...a); })()`);
      await p.goto('#tab=system');
      await p.see(item('error'));
      assert.deepEqual(await texts(p), { error: 'Could not load the scan' });
      await p.js('window.broken = false');
      await p.click(item('error'));
      await p.see(item('counts'));
      assert.equal(await p.count(item('error')), 0);
    });
    check('watching a folder; then the server stops: "Offline", what was there stays, and the menus work', async (p) => {
      p.expects('net::ERR');
      p.expects('Failed to load resource');
      const own = await serve({ args: ['--watch'] });
      try {
        await p.goto(`${own.url}#tab=system`);
        await p.see(item('watching'));
        await p.see('.sv-svg .sn');
        await own.stop();
        await p.see(item('offline'), { ms: 15000 });
        assert.equal((await texts(p)).offline, 'Offline');
        assert.equal(await parts(p), 20);
        await menu(p, 'Go', 'Timers');
        assert.equal(await shown(p), 'Timers');
        await menu(p, 'File', 'Reload');
        await sleep(300);
        assert.equal(await p.count('.menu-button'), 4);
      } finally {
        await own.stop();
      }
    });
    check('in a narrow window it leaves out what has no room, whole items only, and the Tab key passes them', async (p) => {
      await p.size(620, 900);
      await open(p);
      const seen = await p.js(() => [...document.querySelectorAll('.status-item')].filter((e) => !e.inert && e.getBoundingClientRect().width).map((e) => [e.dataset.id, e.getBoundingClientRect()]).map(([id, r]) => [id, r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight]));
      assert.deepEqual(seen.slice(0, 2), [['problems', true], ['messages', true]]);
      assert.deepEqual(seen.filter(([, whole]) => !whole), []);
    });
  });

  group('The one row inside VS Code', () => {
    check('its menu has the places with their keys, and the rest beside it', async (p) => {
      await inVsCode(p);
      await p.click('.host-row .menu-button');
      const top = await rows(p);
      assert.deepEqual(top.map((r) => r.replace('✓ ', '')), ['System (1)', 'Code (2)', 'Problems (3)', 'Security (4)', 'Changes (5)', 'Packs', '-', 'Command Palette...', 'Settings', 'Reload', '-', 'View >', 'Go >', 'Help >']);
      for (const name of ['View', 'Go', 'Help']) {
        await p.click(`.menu-text :: ${name}`);
        await inside(p);
        assert.deepEqual((await rows(p)).filter((r) => /Ctrl|Alt|F\d/.test(r)), [], `${name} shows keys that are VS Code's own`);
      }
    });
    check('its menu: each row does what it says', async (p) => {
      p.expects('/api/diff');
      await inVsCode(p);
      const pick = async (...n) => (await p.click('.host-row .menu-button'), into(p, ...n));
      for (const [name, tab] of [['Code', 'Code map'], ['Problems', 'Problems'], ['Security', 'Security'], ['Changes', 'Changes'], ['Packs', 'Packs'], ['System', 'System map']]) {
        await pick(name);
        assert.equal(await shown(p), tab);
      }
      await pick('Command Palette...');
      assert.equal(await p.attr('.pal-in input', '.value'), '>');
      await p.press('Escape');
      await pick('Settings');
      await p.see('.box[aria-label=Settings]');
      await p.press('Escape');
      await pick('Go', 'Timers');
      assert.equal(await shown(p), 'Timers');
      const before = requests(p, '/api/meta');
      await pick('Reload');
      assert.equal(requests(p, '/api/meta'), before + 1);
    });
    check('leaves the keys of VS Code alone, and has its own', async (p) => {
      await inVsCode(p);
      await p.js(() => void window.addEventListener('keydown', (e) => ((window.__own ??= []).push(e.defaultPrevented))));
      for (const key of ['Ctrl+P', 'Ctrl+Shift+P', 'Ctrl+B', 'Ctrl+J', 'Ctrl+W', 'Ctrl+,', 'F1', 'Ctrl+K Ctrl+S']) await p.press(key);
      assert.deepEqual([await p.js('window.__own.some(Boolean)'), await p.count('.pal'), await p.count('.box'), await p.count('.side-bar'), await tabs(p)], [false, 0, 0, 1, ['System map']]);
      await p.press('2');
      assert.equal(await shown(p), 'Code map');
      await p.press('/');
      await p.type('>');
      assert.deepEqual((await p.js(() => [...document.querySelectorAll('.pal .caps')].map((c) => c.getAttribute('aria-label')))).filter((k) => /Ctrl|Alt|F\d/.test(k)), []);
    });
    check('has the look of VS Code, and the settings say so instead of a choice', async (p) => {
      await inVsCode(p, 'light');
      assert.equal(await theme(p), 'light');
      await p.click('.host-row .menu-button');
      await into(p, 'Settings');
      assert.equal(await p.count('.set[data-id="workbench.colorTheme"] select'), 0);
      assert.match(await p.text('.set[data-id="workbench.colorTheme"]'), /The page is light, as VS Code was when it opened this page\./);
      assert.equal(await p.text('.set-tabs .dim'), "Kept in VS Code's browser");
    });
    check('says the one thing that matters most, back and forward work, and it fits in a small panel', async (p) => {
      await p.size(420, 420);
      await inVsCode(p);
      assert.deepEqual(await p.texts('.host-row .status-item'), ['Types not checked']);
      await p.press('2');
      await p.click('.host-row [aria-label="Go Back"]');
      assert.equal(await shown(p), 'System map');
      await p.click('.host-row [aria-label="Go Forward"]');
      assert.equal(await shown(p), 'Code map');
      await p.click('.host-row .menu-button');
      await inside(p);
      assert.deepEqual(await p.cutOff('.host-row'), []);
    });
  });
}
