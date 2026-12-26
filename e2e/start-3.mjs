/** lay's own window without a folder: what is around the page. The side bar, the panel, the menus, the commands, the keys, the settings and the window itself. */
import assert from 'node:assert/strict';
import { RECENT, SHOP, asked, happens, menu, open, outOfReach, start, tabs, tell, waits } from './start.mjs';

export { start };
export const title = "lay's own window: side bar, panel, menus, keys and settings";

const BASE = { projects: RECENT, builtin: ['http'] };
const place = (name) => `.icon-item[aria-label="${name}"]`;
const openMenu = (p, name) => p.click(`.menu-button :: ${name}`);

export default function ({ group, check }) {
  group('Side bar', () => {
    check('each place says that no folder is open, and what it would have', async (p) => {
      await open(p, BASE);
      for (const [name, text] of [['System', 'You have not yet opened a folder.'], ['Code', 'You have not yet opened a folder.'], ['Problems', 'Open a folder to see the problems in its code.'], ['Security', 'Open a folder to look for known problems in the packages it uses.'], ['Changes', 'Open a folder to compare two scans of it.']]) {
        if (name !== 'System') await p.click(place(name));
        assert.equal(await p.text('.side-title'), name);
        assert.equal(await p.text('.side-pane-h'), 'No Folder Opened');
        assert.equal(await p.text('.side-welcome p'), text, name);
        assert.equal(await p.attr(place(name), 'aria-current'), 'page');
        assert.equal(await p.count('.icon-item[aria-current]'), 1);
        assert.deepEqual(await tabs(p), ['Welcome']);
      }
      assert.deepEqual(await p.cutOff(), []);
      assert.deepEqual(await p.nameless(), []);
    });
    check('Open Folder asks the app, Open Recent lists the folders', async (p) => {
      await open(p, BASE);
      await p.click('.side-welcome button :: Open Folder');
      assert.deepEqual(asked(p), ['lay:open']);
      await p.click('.side-welcome button :: Open Recent');
      assert.deepEqual(await p.texts('.pal-row .pal-name'), ['shop', 'booking', 'blog', 'museum']);
      await p.click('.pal-row :: booking', { covered: true }).catch(() => p.click('.pal-row', { nth: 1 }));
      assert.deepEqual(asked(p), ['lay:open', 'lay:recent/1']);
    });
    check('without folders opened before there is only Open Folder', async (p) => {
      await open(p);
      assert.deepEqual(await p.texts('.side-welcome button'), ['Open Folder']);
      assert.deepEqual(await p.texts('.side-welcome p'), ['You have not yet opened a folder.']);
    });
    check('"No Folder Opened" folds and unfolds', async (p) => {
      await open(p, BASE);
      await p.click('.side-pane-h');
      assert.equal(await p.count('.side-welcome'), 0);
      await p.click('.side-pane-h');
      await p.see('.side-welcome');
    });
    check('a click on the place that is shown hides the side bar, and one more brings it back', async (p) => {
      await open(p, BASE);
      await p.click(place('System'));
      assert.equal(await p.count('.side-bar'), 0);
      await p.click(place('System'));
      await p.see('.side-bar');
      await p.click(place('Code'));
      assert.equal(await p.text('.side-title'), 'Code');
    });
    check('its edge can be dragged, and a double click gives the first size back', async (p) => {
      await open(p, BASE);
      const wide = () => p.js(() => Math.round(document.querySelector('.side-bar').getBoundingClientRect().width));
      const was = await wide();
      await p.drag('.edge-side', 90, 0);
      assert.ok(Math.abs((await wide()) - was - 90) < 3, `${was} -> ${await wide()}`);
      await p.reload();
      assert.ok(Math.abs((await wide()) - was - 90) < 3, 'also after a new start');
      await p.dblclick('.edge-side');
      assert.equal(await wide(), was);
    });
    check('the places and Connect AI have their keys on hover, and the keys work', async (p) => {
      await open(p, BASE);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.icon-item')].map((e) => e.title)), ['System (Ctrl+Shift+E)', 'Code (2)', 'Problems (3)', 'Security (4)', 'Changes (Ctrl+Shift+G)', 'Packs (Ctrl+Shift+X)', 'Connect AI', 'Manage']);
      for (const [keys, name] of [['2', 'Code'], ['3', 'Problems'], ['4', 'Security'], ['Ctrl+Shift+G', 'Changes'], ['Ctrl+Shift+X', 'Packs'], ['Ctrl+Shift+E', 'System'], ['5', 'Changes'], ['1', 'System']]) {
        await p.press(keys);
        assert.equal(await p.text('.side-title .grow'), name, keys);
      }
      await p.press('Ctrl+B');
      assert.equal(await p.count('.side-bar'), 0);
      await p.press('2');
      assert.equal(await p.text('.side-title .grow'), 'Code');
    });
  });

  group('Panel', () => {
    check('is closed at first, and has two lists: Problems and Output', async (p) => {
      await open(p, BASE);
      assert.equal(await p.count('.panel'), 0);
      await p.press('Ctrl+J');
      assert.deepEqual(await p.texts('.panel-tab'), ['Problems', 'Output']);
      assert.equal(await p.text('.panel-note'), 'No problems have been found.');
      await p.click('.panel-tab :: Output');
      assert.equal(await p.text('.panel-note'), 'What lay says while it reads a folder comes here.');
      assert.equal(await p.attr('.panel-tab :: Output', 'aria-selected'), 'true');
      assert.deepEqual(await p.nameless(), []);
      assert.deepEqual(await p.cutOff(), []);
    });
    check('the counts in the status bar open it at the problems, and close it again', async (p) => {
      await open(p, BASE);
      assert.equal(await p.attr('.status-item[data-id="problems"]', 'aria-label'), 'No problems');
      await p.click('.status-item[data-id="problems"]');
      await p.see('.panel-tab.on :: Problems');
      await p.click('.status-item[data-id="problems"]');
      assert.equal(await p.count('.panel'), 0);
    });
    check('Ctrl+Shift+M and Ctrl+Shift+U show the problems and the output, and hide them when pressed again', async (p) => {
      await open(p, BASE);
      for (const [keys, name] of [['Ctrl+Shift+U', 'Output'], ['Ctrl+Shift+M', 'Problems']]) {
        await p.press(keys);
        await p.see(`.panel-tab.on :: ${name}`);
      }
      await p.press('Ctrl+Shift+M');
      assert.equal(await p.count('.panel'), 0);
    });
    check('it can fill the place of the page, and be hidden', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+J');
      const high = () => p.js(() => Math.round(document.querySelector('.panel').getBoundingClientRect().height));
      const was = await high();
      await p.click('.panel button[aria-label="Maximize Panel Size"]');
      assert.ok((await high()) > was + 200);
      assert.equal(await p.count('.welcome'), 0);
      await p.click('.panel button[aria-label="Restore Panel Size"]');
      assert.equal(await high(), was);
      await p.click('.panel button[aria-label="Hide Panel"]');
      assert.equal(await p.count('.panel'), 0);
    });
    check('its edge can be dragged up and down', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+J');
      const high = () => p.js(() => Math.round(document.querySelector('.panel').getBoundingClientRect().height));
      const was = await high();
      await p.drag('.edge-panel', 0, -120);
      assert.ok(Math.abs((await high()) - was - 120) < 3);
    });
    check('the arrow keys go from Problems to Output, as in the panel of a project', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+J');
      await p.js(() => document.querySelector('.panel-tab').focus());
      await p.press('ArrowRight');
      assert.equal(await p.js('document.activeElement.textContent'), 'Output');
    });
    check('what lay said is still in the output after the folder was left', async (p) => {
      await open(p, { ...BASE, status: { state: 'scanning', project: SHOP, seconds: 2, log: ['discovering programs', 'building 2 programs'], error: null } });
      await p.press('Ctrl+Shift+U');
      assert.equal(await p.text('.output'), 'discovering programs\nbuilding 2 programs');
      await tell(p, { status: { state: 'idle', project: null, seconds: 0, log: ['discovering programs', 'building 2 programs'], error: null } });
      await p.see('.welcome h1');
      assert.equal(await p.text('.output'), 'discovering programs\nbuilding 2 programs');
    });
    check('a very long line in the output is read whole', async (p) => {
      await open(p, { ...BASE, status: { state: 'scanning', project: SHOP, seconds: 2, log: [`reading C:\\work\\${'deep\\'.repeat(90)}file.ts`], error: null } });
      await p.press('Ctrl+Shift+U');
      assert.equal(await p.js(() => { const e = document.querySelector('.panel-scroll'); return e.scrollWidth <= e.clientWidth; }), true);
    });
  });

  group('Menus', () => {
    check('File has what works without a folder, and the rest is off', async (p) => {
      await open(p, BASE);
      await openMenu(p, 'File');
      assert.deepEqual((await menu(p)).map((r) => r.replace(/(Ctrl|Alt)\+.*?( off)?$/, '$2').trim()), [
        'Open Folder...', 'Open Recent', '-', 'Open Folder with a Settings File...', 'Scan Again off', 'Open in Browser off', '-', 'Preferences', '-', 'Close Editor', 'Close All Editors', 'Close Folder off', '-', 'Exit',
      ]);
    });
    check('File > Open Recent lists the folders with their whole path, and opens one', async (p) => {
      await open(p, BASE);
      await openMenu(p, 'File');
      await p.click('.menu-item :: Open Recent');
      await p.see('.menu-item :: C:\\work\\shop');
      await p.click('.menu-item :: C:\\work\\blog');
      assert.deepEqual(asked(p), ['lay:recent/2']);
    });
    check('File > Open Recent is off when no folder was opened before', async (p) => {
      await open(p);
      await openMenu(p, 'File');
      assert.equal(await p.attr('.menu-item :: Open Recent', 'aria-disabled'), 'true');
    });
    check('File > Exit and the three buttons of the window ask the app', async (p) => {
      await open(p, BASE);
      await openMenu(p, 'File');
      await p.click('.menu-item :: Exit');
      for (const name of ['Minimize', 'Maximize', 'Close']) await p.click(`.window-buttons button[aria-label="${name}"]`);
      assert.deepEqual(asked(p), ['lay:exit', 'lay:minimize', 'lay:maximize', 'lay:exit']);
      await p.js(() => { window.layDesktop = { ...window.layDesktop, maximized: true }; window.dispatchEvent(new Event('lay-desktop')); });
      await p.see('.window-buttons button[aria-label="Restore"]');
    });
    check('a window with a title bar of its own has no such buttons', async (p) => {
      await open(p, { ...BASE, window: { bare: false } });
      await p.see('.title-row');
      assert.equal(await p.count('.window-buttons'), 0);
    });
    check('View has the places, Problems and Output, and nothing about a map', async (p) => {
      await open(p, BASE);
      await openMenu(p, 'View');
      const names = (await menu(p)).map((r) => r.replace(/\s*(Ctrl|Alt)\+.*$/, '').replace(/\d$/, '').trim());
      assert.deepEqual(names, ['Command Palette...', '-', 'Appearance', '-', 'System', 'Code', 'Problems Page', 'Security', 'Changes', 'Packs', '-', 'Problems', 'Output']);
      await p.click('.menu-item', { nth: names.filter((n) => n !== '-').indexOf('Output') });
      await p.see('.panel-tab.on :: Output');
    });
    check('Go has back, forward and the search; what needs a folder is off', async (p) => {
      await open(p, BASE);
      await p.click(place('Connect AI'));
      await openMenu(p, 'Go');
      const on = (await menu(p)).filter((r) => r !== '-' && !r.endsWith(' off')).map((r) => r.replace(/(Ctrl|Alt)\+.*$/, ''));
      assert.equal(on.length, 2, on.join(', '));
      assert.equal(on[0], 'Back');
    });
    check('Go names what the search finds here: folders, not parts and code', async (p) => {
      await open(p, BASE);
      await openMenu(p, 'Go');
      assert.ok(!(await menu(p)).some((r) => r.startsWith('Go to Part, File or Code')), 'the row says "Go to Part, File or Code..."');
    });
    check('Help > Welcome and Help > Connect AI open their pages', async (p) => {
      await open(p, BASE);
      await openMenu(p, 'Help');
      await p.click('.menu-item :: Connect AI');
      assert.deepEqual(await tabs(p), ['Connect AI']);
      await openMenu(p, 'Help');
      await p.click('.menu-item :: Welcome');
      await p.see('.welcome h1');
    });
    check('the tabs have their menus: Close, Close Others, Close All, Keep Open', async (p) => {
      await open(p, BASE);
      await p.dblclick('.page-tab :: Welcome');
      await p.click(place('Connect AI'));
      await p.click('.page-tab :: Connect AI', { button: 'right' });
      assert.deepEqual(await menu(p), ['Close', 'Close Others', 'Close to the Right off', 'Close All', '-', 'Keep Open']);
      await p.click('.menu-item :: Close Others');
      assert.deepEqual(await tabs(p), ['Connect AI']);
      await p.click('.page-tab :: Connect AI', { button: 'right' });
      await p.click('.menu-item :: Close All');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
  });

  group('The box at the top', () => {
    check('finds the folders opened before, by name and by path', async (p) => {
      await open(p, BASE);
      assert.equal(await p.attr('.search-field', 'title'), 'Search folders and commands (Ctrl+P)');
      await p.click('.search-field');
      assert.equal(await p.attr('.pal input', 'placeholder'), 'Search folders by name (type > for commands)');
      assert.deepEqual(await p.texts('.pal-row .pal-name'), ['Show and Run Commands', 'shop', 'booking', 'blog', 'museum']);
      await p.type('old');
      assert.deepEqual(await p.texts('.pal-row .pal-name'), ['museum']);
      await p.press('Enter');
      assert.deepEqual(asked(p), ['lay:recent/3']);
    });
    check('says when nothing is found, and Escape closes it', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+P');
      await p.type('zebra');
      assert.equal(await p.text('.pal-hint'), 'No matching results');
      await p.press('Enter');
      await p.press('Escape');
      assert.equal(await p.count('.pal'), 0);
      assert.deepEqual(asked(p), []);
    });
    check('has only commands that do something without a folder', async (p) => {
      await open(p, BASE);
      await p.press('F1');
      const names = await p.texts('.pal-row .pal-name');
      for (const name of ['File: Open Folder...', 'File: Open Folder with a Settings File...', 'File: Open Recent...', 'File: Exit', 'Packs: Import a Kit...', 'Packs: Save a Kit from a Folder...', 'View: Toggle Output', 'Help: Welcome', 'Go to Connect AI']) assert.ok(names.some((n) => n.endsWith(name)), name);
      for (const name of ['Go to Timers', 'Go to Functions and Routes', 'Live: Toggle Live Traffic', 'lay: Reload', 'View: Toggle Live Calls', 'View: Toggle Details', 'File: Scan Again', 'File: Close Folder', 'File: Open in Browser']) assert.ok(!names.some((n) => n.endsWith(name)), name);
    });
    check('every one of those commands can be run, and none goes wrong', async (p) => {
      await open(p, BASE);
      const list = async () => {
        for (let i = 0; i < 4 && (await p.count('.pal, .box, .menu-list')); i++) await p.press('Escape');
        await p.press('F1');
        return p.texts('.pal-row .pal-name');
      };
      const names = await list();
      assert.ok(names.length > 25, `${names.length}`);
      for (const [i, name] of names.entries()) {
        // what an earlier one closed or switched off comes back with a new page
        if (!(await list()).includes(name)) await p.js('localStorage.clear()').then(() => p.goto(`/?${i}`));
        await p.js('window.open = () => null');
        const at = (await list()).indexOf(name);
        assert.ok(at >= 0, `${name} is not in the list any more`);
        await p.click('.pal-row', { nth: at });
      }
      await p.see('.icon-bar');
    }, { most: 240_000 });
  });

  group('Settings and keys', () => {
    check('the menu in the search field of Settings is as wide as its rows, and inside the window', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+,');
      await p.click('.set-search button[aria-label^="Filter Settings"]');
      const r = await p.js(() => { const b = document.querySelector('.menu-list').getBoundingClientRect(); return { left: b.left, right: innerWidth - b.right, width: b.width }; });
      assert.ok(r.width > 60 && r.width < 320 && r.left >= 0 && r.right >= 0, JSON.stringify(r));
    });
    check('Settings has the startup page, which is only for this window, and it does what it says', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+,');
      await p.type('startup');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.set')].map((e) => e.dataset.id)), ['workbench.startupEditor']);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.set select option')].map((o) => o.textContent)), ['None', 'Welcome Page (default)']);
      await p.js(() => { const s = document.querySelector('.set select'); s.value = 'none'; s.dispatchEvent(new Event('change', { bubbles: true })); });
      await p.press('Escape');
      assert.equal(await p.attr('.wel-again input', '.checked'), false);
      await p.reload();
      await p.see('.empty-mark');
    });
    check('light and dark: chosen here, it is also so after a new start', async (p) => {
      await open(p, BASE);
      assert.equal(await p.js('document.documentElement.dataset.theme'), 'dark');
      await p.press('Ctrl+K Ctrl+T');
      assert.deepEqual(await p.texts('.pal-row .pal-name'), ['Dark', 'Light', 'Same as the Computer']);
      await p.fill('.pal input', 'light');
      await p.press('Enter');
      assert.equal(await p.js('document.documentElement.dataset.theme'), 'light');
      await p.reload();
      assert.equal(await p.js('document.documentElement.dataset.theme'), 'light');
    });
    check('follows the computer from dark to light while it is open', async (p) => {
      await open(p, BASE);
      await p.scheme('light');
      await p.until('document.documentElement.dataset.theme === "light"');
    });
    check('what was saved on the page of a project comes along when the window comes back here', async (p) => {
      const kept = JSON.stringify({ 'lay.settings': JSON.stringify({ 'workbench.colorTheme': 'light', 'workbench.startupEditor': 'none' }), 'lay.sizes': JSON.stringify({ side: 400 }) });
      await open(p, BASE, `/?kept=${encodeURIComponent(kept)}`);
      assert.equal(await p.js('document.documentElement.dataset.theme'), 'light');
      await p.see('.empty-mark');
      assert.equal(await p.js(() => Math.round(document.querySelector('.side-bar').getBoundingClientRect().width)), 400);
      assert.equal(await p.js('location.search'), '');
    });
    check('Keyboard Shortcuts lists the keys that work here', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+K Ctrl+S');
      await p.type('open folder');
      await p.see(':: File: Open Folder...');
    });
    check('Ctrl+K waits for a second key and says so, and a wrong one is said too', async (p) => {
      await open(p, BASE);
      await p.press('Ctrl+K');
      await p.see('.status-note :: (Ctrl+K) was pressed. Waiting for second key of chord...');
      await p.press('q');
      await p.see('.status-note :: The key combination (Ctrl+K, Q) is not a command.');
      await p.press('Ctrl+K Ctrl+O');
      assert.deepEqual(asked(p), ['lay:open']);
    });
    check('the wheel at the bottom left has the settings, the packs, the keys, the theme and the guide', async (p) => {
      await open(p, BASE);
      await p.click('.icon-bar button[aria-label="Manage"]');
      const names = (await menu(p)).map((r) => r.replace(/\s*(Ctrl|Alt)\+.*$/, ''));
      assert.deepEqual(names, ['Command Palette...', '-', 'Settings', 'Packs', 'Keyboard Shortcuts', 'Theme', '-', 'Guide on GitHub']);
      await p.click('.menu-item', { nth: 1 });
      await p.see('.set');
    });
    check('Back and Forward go through the pages that were open', async (p) => {
      await open(p, BASE);
      assert.equal(await p.attr('.title-mid button[aria-label="Go Back"]', '.disabled'), true);
      await p.click(place('Connect AI'));
      await p.click('.title-mid button[aria-label="Go Back"]');
      await p.see('.welcome h1');
      await p.press('Alt+ArrowRight');
      await p.see('h1 :: Connect AI');
    });
  });

  group('The window', () => {
    const seen = '.title-row button, .icon-bar button';
    check('the smallest it can be: every place and button is in it', async (p) => {
      await open(p, BASE);
      await p.size(400, 270);
      const end = "document.querySelector('.status-bar').getBoundingClientRect().top";
      const lost = await p.js(`[...document.querySelectorAll('${seen}')].filter((b) => { const r = b.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > ${end}); }).map((b) => b.title || b.textContent)`);
      assert.deepEqual(lost, []);
      assert.deepEqual(await outOfReach(p), []);
    });
    check('the smallest it can be: no button lies over another', async (p) => {
      await open(p, BASE);
      for (const width of [620, 500, 400]) {
        await p.size(width, 600);
        const over = await p.js((seen) => {
          const all = [...document.querySelectorAll(seen)].filter((b) => b.getClientRects().length).map((b) => [b.title || b.textContent, b.getBoundingClientRect()]);
          return all.flatMap(([a, x], i) => all.slice(i + 1).filter(([, y]) => x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1).map(([b]) => `${a} / ${b}`));
        }, seen);
        assert.deepEqual(over, [], `${width}`);
      }
    });
    check('a right click does not open the menu of a browser', async (p) => {
      await open(p, BASE);
      await p.js(() => window.addEventListener('contextmenu', (e) => (window.__stopped = e.defaultPrevented)));
      await p.click('.welcome h1', { button: 'right' });
      assert.equal(await p.js('window.__stopped'), true);
    });
    check('without an answer of the app the page stays as it is', async (p) => {
      await open(p, BASE);
      await tell(p, { fail: { status: 'gone' } });
      await waits(p, 900);
      await p.see('.welcome h1');
      assert.equal(await p.count('.notice'), 0);
      await happens(p, 'tauri://drag-leave');
    });
  });
}
