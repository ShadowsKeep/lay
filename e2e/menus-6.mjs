/** The second half of the commands, and what some of them do on other pages. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';
import { focus, open, panel, shown, zoom } from './menus.mjs';
import { COMMANDS, HALF, tryOut } from './menus-3.mjs';

export const title = 'Every command, from the command list and with each of its keys: settings, maps, folders and help';
export const project = { folder: 'examples/system-demo' };

const boxes = (p) => p.count('.map-svg .n');

export default function ({ group, check }) {
  group('Commands', () => {
    for (const c of COMMANDS.slice(HALF)) tryOut(check, c);
  });

  group('Keys for the row of menus', () => {
    const at = (p) => p.js(() => [document.activeElement.innerText, document.querySelectorAll('.menu-list').length]);
    check('F10 goes to File, a letter opens its menu, and Escape twice goes back to the page', async (p) => {
      await open(p, 'table');
      await p.press('F10');
      assert.deepEqual(await at(p), ['File', 0]);
      await p.press('v');
      assert.equal(await p.attr('.menu-list', 'aria-label'), 'View');
      await p.press('Escape');
      assert.deepEqual(await at(p), ['View', 0]);
      await p.press('Escape');
      assert.equal(await p.js('document.activeElement === document.body'), true);
      assert.equal(await shown(p), 'All code');
    });
    check('Alt alone goes to File and back in the window of lay, and not after Alt with another key', async (p) => {
      await p.before(`Object.defineProperty(navigator, 'platform', { get: () => 'Win32' })`);
      await p.app();
      await open(p, 'table');
      await p.press('Alt');
      assert.deepEqual(await at(p), ['File', 0]);
      await p.press('Alt');
      assert.equal(await p.js('document.activeElement === document.body'), true);
      await p.press('Alt+ArrowLeft');
      assert.equal(await p.js('document.activeElement === document.body'), true);
    });
  });

  group('What is named', () => {
    const named = async (p) => {
      const out = [];
      for (const name of ['File', 'View', 'Go', 'Help']) {
        await p.click(`.menu-button :: ${name}`);
        out.push(...(await p.texts('.menu-hint')));
        await p.press('Escape');
      }
      await p.press('Ctrl+K Ctrl+S');
      return [...out, ...(await p.js(() => [...document.querySelectorAll('.keys-list .caps')].map((c) => c.getAttribute('aria-label'))))];
    };
    const BROWSERS = /Ctrl\+(Shift\+)?([WTN]|F4|PageUp|PageDown)$/;
    check('no key that a browser keeps for itself, in a browser', async (p) => {
      await open(p, 'map');
      assert.deepEqual((await named(p)).filter((k) => BROWSERS.test(k)), []);
    });
    check('these keys, in the window of lay', async (p) => {
      await p.app();
      await open(p, 'map');
      const all = await named(p);
      for (const key of ['Ctrl+F4', 'Ctrl+W', 'Ctrl+PageDown', 'Ctrl+K Ctrl+T']) assert.ok(all.includes(key), key);
    });
    check('Expand One Level in View on the Code map, and Expand All on the System map', async (p) => {
      for (const [tab, want] of [['map', 'Expand One Level'], ['system', 'Expand All']]) {
        await open(p, tab);
        await p.click('.menu-button :: View');
        const have = (await p.texts('.menu-text')).filter((t) => t.startsWith('Expand'));
        assert.deepEqual(have, [want]);
        await p.press('Escape');
      }
    });
    check('a page has the same name in Go and at its tab', async (p) => {
      const same = [];
      for (const [name, tab] of [['Functions and Routes', 'function'], ['Timers', 'timers'], ['Your Map', 'checks'], ['All Code', 'table'], ['Calls', 'flow'], ['About This Project', 'summary'], ['Import Cycles', 'cycles']]) {
        await open(p, tab);
        same.push([name.toLowerCase(), (await shown(p)).toLowerCase()]);
      }
      assert.deepEqual(same.filter(([a, b]) => a !== b), []);
    });
  });

  group('Things that lie over each other', () => {
    check('the messages of the scan leave the icon bar free, and say no path twice', async (p) => {
      for (const w of [1400, 620, 400]) {
        await p.size(w, 700);
        await open(p, 'table');
        await p.click('.status-item[data-id=messages]');
        const [bar, box] = await p.js(() => ['.icon-bar', '.messages'].map((css) => { const r = document.querySelector(css).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; }));
        assert.ok(box.left >= bar.right && box.right <= w, `${w}: the box goes from ${box.left} to ${box.right}, the icon bar ends at ${bar.right}`);
        const twice = (await p.texts('.message')).filter((t) => (t.match(/\S+tsconfig\S*\.json/g) ?? []).some((name, i, all) => all.indexOf(name) !== i));
        assert.deepEqual(twice, []);
        await p.press('Escape');
      }
    });
    check('what the lines mean leaves the zoom buttons free', async (p) => {
      for (const w of [1400, 620, 420]) {
        await p.size(w, 700);
        await open(p);
        const [zoomed, key] = [await p.box('.sv-zoom'), await p.js(() => [...document.querySelectorAll('.sv-canvas > .sv-legend > *')].filter((e) => { const [a, b] = [e.getBoundingClientRect(), e.parentElement.getBoundingClientRect()]; return a.top < b.bottom - 2; }).map((e) => Math.round(e.getBoundingClientRect().right)))];
        assert.ok(key.length, `${w}: no line is explained`);
        assert.ok(Math.max(...key) < zoomed.left - 4, `${w}: the text goes to ${Math.max(...key)}, the buttons start at ${zoomed.left}`);
      }
    });
  });

  group('Commands on other pages', () => {
    check('Fit to Window and Collapse All on the Code map', async (p) => {
      await open(p, 'map');
      await p.see('.map-svg .n');
      await sleep(300);
      const [fit, first] = [await zoom(p), await boxes(p)];
      await p.click('.sv-zoom [aria-label="Zoom In"]', { times: 3 });
      await p.until((was) => document.querySelector('.sv-zoom-n').innerText !== was, { args: [fit] });
      await p.press('f');
      await p.until((was) => document.querySelector('.sv-zoom-n').innerText === was, { args: [fit] });
      await p.click('.tab-actions [aria-label="Expand One Level"]');
      await p.until((n) => document.querySelectorAll('.map-svg .n').length > n, { args: [first] });
      await p.press('Ctrl+K Ctrl+0');
      await p.until((n) => document.querySelectorAll('.map-svg .n').length === n, { args: [first] });
    });
    check('Find goes to the filter of All Code, and of the Problems page, whose side bar comes back for it', async (p) => {
      await open(p, 'table');
      await p.press('Ctrl+F');
      assert.equal(await focus(p), 'Filter all code');
      await p.goto('#tab=broken');
      await p.press('Ctrl+B');
      await p.press('Ctrl+F');
      assert.equal(await focus(p), 'Filter the problems');
    });
    check('Find on Import Cycles without cycles does not hide the side bar', async (p) => {
      await open(p, 'cycles');
      await p.press('Ctrl+F');
      assert.equal(await p.count('.side-bar'), 1);
    });
    check('Find on the Code map opens something of lay, as on the System map', async (p) => {
      await open(p, 'map');
      await p.see('.map-svg .n');
      await p.press('Ctrl+F');
      assert.match(await focus(p), /find|filter|search/i);
    });
    check('Show Code goes back to the tab of the place that was used last, and a second time to its map', async (p) => {
      await open(p, 'table');
      await p.press('1');
      await p.press('2');
      assert.equal(await shown(p), 'All code');
      await p.press('2');
      assert.equal(await shown(p), 'Code map');
    });
    check('Toggle Problems on a page about code opens and closes them, one press each', async (p) => {
      await open(p, 'map');
      await p.press('Ctrl+J');
      assert.equal(await panel(p), 'Problems');
      await p.press('Ctrl+Shift+M');
      assert.equal(await panel(p), 'closed');
    });
    check('Toggle Details on a page about code shows the details', async (p) => {
      await open(p, 'map');
      await p.press('Ctrl+Alt+B');
      await p.press('Ctrl+Shift+P');
      await p.type('View: Toggle Details');
      await p.press('Enter');
      assert.deepEqual([await p.count('.details'), await panel(p)], [1, 'closed']);
    });
    check('Toggle Secondary Side Bar shows and hides the details in a window of 900 too', async (p) => {
      await p.size(900, 900);
      await open(p, 'map');
      await p.see('.details-under');
      const look = () => p.js(() => document.querySelector('.details-under')?.getBoundingClientRect().height ?? 0);
      const was = await look();
      await p.press('Ctrl+Alt+B');
      await sleep(150);
      assert.notEqual(await look(), was);
    });
  });
}
