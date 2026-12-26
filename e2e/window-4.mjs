/** The panel at the bottom, the second side bar, the title row and the path. */
import assert from 'node:assert/strict';
import { asked, box, has, row, shown, tabs } from './window.mjs';

export const title = 'The window: panel, second side bar, title row, path';
export const project = { folder: 'examples/system-demo' };

/** Those of the code and those of the parts come one after the other: until both are in the panel. */
export const allProblems = (p) => p.until(() => document.querySelector('.panel .tree-row') && !document.querySelector('.panel-body .panel-note[role=status]'), { what: 'the problems of the code and of the parts' });

export default function ({ group, check }) {
  group('Tabs', () => {
    const three = async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+K Enter');
      for (const key of ['2', '3']) {
        await p.press(key);
        await p.press('Ctrl+K Enter');
      }
      assert.deepEqual(await tabs(p), ['System map', 'Code map', 'Problems']);
    };
    const to = async (p, from, where) => {
      const [a, b] = await p.js((from, where) => [...document.querySelectorAll('.page-tab')].map((t) => t.getBoundingClientRect()).filter((_, i) => i === from || i === where).map((r) => [r.x, r.width]), from, where);
      const [start, end] = from < where ? [a, b] : [b, a];
      await p.drag('.page-tab', end[0] + end[1] * (from < where ? 0.8 : 0.2) - (start[0] + start[1] / 2), 2, { nth: from });
    };
    check('a tab can be dragged to another place, and the page that is shown stays the same', async (p) => {
      await three(p);
      await to(p, 0, 2);
      assert.deepEqual(await tabs(p), ['Code map', 'Problems', 'System map']);
      assert.equal(await shown(p), 'Problems');
      await to(p, 2, 0);
      assert.deepEqual(await tabs(p), ['System map', 'Code map', 'Problems']);
    });
    check('while a tab is dragged a line shows where it will come, and Escape leaves all as it was', async (p) => {
      await three(p);
      const [first, last] = await p.js(() => [...document.querySelectorAll('.page-tab')].map((t) => { const r = t.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }).filter((_, i) => i !== 1));
      await p.mouse('mousePressed', first.x, first.y, { button: 'left', clickCount: 1 });
      for (const f of [0.3, 0.7, 1.1]) await p.mouse('mouseMoved', first.x + (last.x - first.x) * f, last.y, { button: 'left', buttons: 1 });
      await p.see('.page-tab.drop-after :: Problems');
      await p.press('Escape');
      await p.gone('.drop-after');
      await p.mouse('mouseReleased', last.x, last.y, { button: 'left', clickCount: 1 });
      assert.deepEqual(await tabs(p), ['System map', 'Code map', 'Problems']);
    });
    check('the right-click menu of a tab names the keys', async (p) => {
      // a browser keeps some of these keys for itself, so there they are not named
      await p.app();
      await three(p);
      await p.click('.page-tab :: Problems', { button: 'right' });
      const items = await p.js(() => [...document.querySelectorAll('.menu-free .menu-item')].map((e) => e.innerText.split('\n').map((t) => t.trim()).filter(Boolean).join(' | ')));
      assert.deepEqual(items.slice(0, 4).map((t) => t.replace(/^Close \| Ctrl\+\w+$/, 'Close | a key')), ['Close | a key', 'Close Others', 'Close to the Right', 'Close All | Ctrl+K Ctrl+W']);
    });
    check('a visit to Changes with nothing to compare is no fault in the console', async (p) => {
      await p.goto('#tab=diff');
      await p.see('.page h2, .page h1');
    });
  });
  group('Edges and the icons at the left', () => {
    check('a side bar that is dragged all the way in is closed, and opens again with the size it had', async (p) => {
      await p.goto('#tab=system');
      const before = (await box(p, '.side-bar')).w;
      await p.drag('.edge-side', -before, 0);
      assert.equal(await has(p, '.side-bar'), false);
      await p.press('Ctrl+B');
      assert.equal((await box(p, '.side-bar')).w, before);
    });
    check('the panel too', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      const before = (await box(p, '.panel')).h;
      await p.drag('.edge-panel', 0, before);
      assert.equal(await has(p, '.panel'), false);
      await p.press('Ctrl+J');
      assert.equal((await box(p, '.panel')).h, before);
    });
    check('an edge says how small and how large it can be', async (p) => {
      await p.goto('#tab=system');
      const [least, now, most] = (await p.js(() => ['valuemin', 'valuenow', 'valuemax'].map((k) => document.querySelector('.edge-side').getAttribute(`aria-${k}`)))).map(Number);
      assert.ok(least > 0 && least < now && now < most, `${least} ${now} ${most}`);
    });
    check('no icon is marked while the side bar is hidden', async (p) => {
      await p.goto('#tab=system');
      const marked = () => p.js(() => document.querySelectorAll('.icon-bar .on').length);
      assert.equal(await marked(), 1);
      await p.press('Ctrl+B');
      assert.equal(await marked(), 0);
      await p.press('Ctrl+B');
      assert.equal(await marked(), 1);
    });
  });
  group('Panel', () => {
    check('Ctrl+J, the icon at the top and its x open and close it', async (p) => {
      await p.goto('#tab=system');
      assert.equal(await has(p, '.panel'), false);
      await p.press('Ctrl+J');
      assert.deepEqual([await has(p, '.panel'), await p.attr('[aria-label="Toggle Panel"]', 'aria-pressed')], [true, 'true']);
      await p.click('[aria-label="Hide Panel"]');
      assert.equal(await has(p, '.panel'), false);
      await p.click('[aria-label="Toggle Panel"]');
      assert.equal(await has(p, '.panel'), true);
      await p.click('[aria-label="Toggle Panel"]');
      assert.equal(await has(p, '.panel'), false);
    });
    check('every tab of it shows its list, with a click and with the arrow keys', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      const on = () => p.js(() => document.querySelector('.panel-tab.on').firstChild.textContent);
      await p.click('.panel-tab :: Problems');
      await p.see('.panel .tree-row');
      await p.press('ArrowRight');
      assert.equal(await on(), 'Details');
      await p.until(() => document.querySelector('.panel-body').innerText.includes('20 parts, 21 links'), { what: 'the details of the map' });
      await p.press('ArrowRight');
      assert.equal(await on(), 'Live Calls');
      await p.press('ArrowRight');
      assert.equal(await on(), 'Problems');
      await p.press('ArrowLeft');
      assert.equal(await on(), 'Live Calls');
    });
    check('on the pages about code it has no Details: those have their own column', async (p) => {
      await p.goto('#tab=map');
      await p.press('Ctrl+J');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.panel-tab')].map((t) => t.firstChild.textContent)), ['Problems', 'Live Calls']);
      await p.press('1');
      assert.equal(await p.js(() => document.querySelector('.panel-tab.on').firstChild.textContent), 'Details');
    });
    check('Ctrl+Shift+M shows the problems, and closes the panel when it shows them', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.press('Ctrl+Shift+M');
      assert.equal(await p.js(() => document.querySelector('.panel-tab.on').firstChild.textContent), 'Problems');
      await p.press('Ctrl+Shift+M');
      assert.equal(await has(p, '.panel'), false);
    });
    check('the filter and the three signs narrow the problems, and "Clear Filters" brings them back', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+Shift+M');
      await allProblems(p);
      const rows = () => p.count('.panel .tree-row');
      const all = await rows();
      await p.fill('.panel-filter', 'hooks.slack.com');
      assert.ok((await rows()) < all && (await rows()) > 0);
      await p.fill('.panel-filter', '!hooks.slack.com');
      assert.ok((await rows()) > 0 && !(await p.text('.panel-body')).includes('hooks.slack.com'));
      await p.fill('.panel-filter', 'zzzz');
      await p.see('.panel-note');
      await p.click('.panel .text-link :: Clear Filters');
      assert.deepEqual([await rows(), await p.attr('.panel-filter', '.value')], [all, '']);
      await p.click('.panel [aria-label="Show Notes"]');
      const some = await rows();
      assert.ok(some < all, `${some} of ${all}`);
      await p.click('.panel [aria-label="Show Errors"]');
      await p.click('.panel [aria-label="Show Warnings"]');
      await p.see('.panel .text-link :: Clear Filters');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.panel-h [aria-pressed]')].slice(0, 3).map((b) => b.getAttribute('aria-pressed'))), ['false', 'false', 'false']);
    });
    check('Escape empties the filter of the problems, as in VS Code', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+Shift+M');
      await p.fill('.panel-filter', 'zzzz');
      await p.press('Escape');
      assert.equal(await p.attr('.panel-filter', '.value'), '');
    });
    check('Maximize takes the place of the page, and Restore gives it back', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.click('[aria-label="Maximize Panel Size"]');
      assert.deepEqual([await has(p, '.main'), await has(p, '.edge-panel')], [false, false]);
      assert.ok((await box(p, '.panel')).h > 780);
      await p.click('[aria-label="Restore Panel Size"]');
      assert.deepEqual([await has(p, '.main'), (await box(p, '.panel')).h], [true, 280]);
    });
    check('after Maximize, closing it and opening it again gives back the page', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.click('[aria-label="Maximize Panel Size"]');
      await p.click('[aria-label="Hide Panel"]');
      assert.equal(await has(p, '.main'), true);
      await p.press('Ctrl+J');
      assert.deepEqual([await has(p, '.main'), (await box(p, '.panel')).h], [true, 280]);
    });
    check('with the panel maximized a click on an icon shows its page', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.click('[aria-label="Maximize Panel Size"]');
      await p.click('.icon-item[aria-label=Code]');
      assert.equal(await has(p, '.main'), true, 'the Code map is open, and nothing of it is seen');
    });
    check('with the panel maximized a page from the search is shown', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+Shift+M');
      await p.click('[aria-label="Maximize Panel Size"]');
      await p.press('F1');
      await p.type('Go to Timers');
      await p.press('Enter');
      assert.equal(await has(p, '.main'), true, 'Timers is open, and nothing of it is seen');
    });
    check('Reset Sizes gives a maximized panel its first size, and it is not maximized when it is opened again', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.click('[aria-label="Maximize Panel Size"]');
      await p.press('F1');
      await p.type('Reset Sizes');
      await p.press('Enter');
      assert.deepEqual([await has(p, '.panel'), await has(p, '.main')], [true, true]);
      await p.press('Ctrl+J');
      await p.press('Ctrl+J');
      assert.deepEqual([await has(p, '.panel'), await has(p, '.main')], [true, true]);
    });
    check('its edge drags, stops at the smallest and largest size, and a double click resets it', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      const height = async () => (await box(p, '.panel')).h;
      assert.equal(await height(), 280);
      await p.drag('.edge-panel', 0, -100);
      assert.equal(await height(), 380);
      await p.drag('.edge-panel', 0, -900);
      assert.equal(await height(), 630);
      await p.drag('.edge-panel', 0, (await height()) - 60);
      assert.equal(await height(), 90);
      await p.dblclick('.edge-panel');
      assert.equal(await height(), 280);
    });
    check('its edge moves with the arrow keys', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.js(() => document.querySelector('.edge-panel').focus());
      await p.press('ArrowUp');
      assert.equal((await box(p, '.panel')).h, 296);
      await p.press('ArrowDown', { times: 2 });
      assert.equal((await box(p, '.panel')).h, 264);
    });
    check('a reload remembers that it is open, and how high', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.drag('.edge-panel', 0, -100);
      await p.reload();
      assert.equal((await box(p, '.panel')).h, 380);
    });
    check('a reload remembers which of its tabs was shown, as VS Code does', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+Shift+M');
      await p.reload();
      assert.equal(await p.js(() => document.querySelector('.panel-tab.on').firstChild.textContent), 'Problems');
    });
    check('its list scrolls to the last problem', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+Shift+M');
      await allProblems(p);
      await p.wheel('.panel .list', 9000);
      const [last, end] = await p.js(() => [[...document.querySelectorAll('.panel .tree-row')].at(-1).getBoundingClientRect().bottom, document.querySelector('.panel').getBoundingClientRect().bottom]);
      assert.ok(last <= end + 1, `${last} of ${end}`);
    });
    check('Live Calls can be turned on when live traffic is off', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'live.enabled': false }))`);
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.click('.panel-tab :: Live Calls');
      await p.see('.panel-note');
      await p.click('.panel .text-link :: Turn it on');
      await p.see('.panel-live');
    });
  });

  group('Second side bar', () => {
    check('stands beside the pages about code, and its x, Ctrl+Alt+B and the icon hide and show it', async (p) => {
      await p.goto('#tab=map');
      assert.equal(await p.text('.details h2'), 'Details');
      await p.click('[aria-label="Hide the details"]');
      assert.equal(await has(p, '.details'), false);
      await p.press('Ctrl+Alt+B');
      assert.equal(await has(p, '.details'), true);
      await p.click('[aria-label="Toggle Secondary Side Bar"]');
      assert.equal(await has(p, '.details'), false);
      await p.reload();
      assert.equal(await has(p, '.details'), false);
    });
    check('is not there on the System map, nor its icon', async (p) => {
      await p.goto('#tab=system');
      assert.deepEqual([await has(p, '.details'), await has(p, '[aria-label="Toggle Secondary Side Bar"]')], [false, false]);
    });
    check('its edge drags, stops, resets with a double click, and is remembered', async (p) => {
      await p.goto('#tab=map');
      const width = async () => (await box(p, '.details')).w;
      assert.equal(await width(), 400);
      await p.drag('.edge-second', -40, 0);
      assert.equal(await width(), 440);
      await p.drag('.edge-second', (await width()) - 130, 0);
      assert.equal(await width(), 240);
      assert.deepEqual(await p.cutOff('.details'), []);
      await p.reload();
      assert.equal(await width(), 240);
      await p.dblclick('.edge-second');
      assert.equal(await width(), 400);
      await p.js(() => document.querySelector('.edge-second').focus());
      await p.press('ArrowLeft');
      assert.equal(await width(), 416);
    });
  });

  group('Reset Sizes', () => {
    check('in View > Appearance gives every bar its first size, shows the side bar, and leaves the panel open or closed', async (p) => {
      await p.goto('#tab=map');
      await p.drag('.edge-side', 60, 0);
      await p.drag('.edge-second', -30, 0);
      await p.press('Ctrl+J');
      await p.drag('.edge-panel', 0, -60);
      await p.press('Ctrl+B');
      await p.click('.menu-button :: View');
      await p.click('.menu-text :: Appearance');
      await p.click('.menu-text :: Reset Sizes');
      assert.deepEqual([(await box(p, '.side-bar')).w, (await box(p, '.details')).w, await has(p, '.panel')], [292, 400, true]);
      assert.equal((await box(p, '.panel')).h, 280);
    });
  });

  group('Title row', () => {
    check('the search field names the project and opens the search', async (p) => {
      await p.goto('#tab=system');
      assert.deepEqual([await p.text('.search-field'), await p.attr('.search-field', 'title')], ['system-demo', 'Search parts and code (Ctrl+P)']);
      await p.click('.search-field');
      assert.equal(await p.js(() => document.activeElement.tagName), 'INPUT');
      await p.press('Escape');
      assert.equal(await p.js(() => document.activeElement.className), 'search-field');
    });
    check('in a browser there are no window buttons', async (p) => {
      await p.goto('#tab=system');
      assert.equal(await p.count('.window-buttons button'), 0);
    });
    check('the window buttons ask the window for what they say', async (p) => {
      await p.app({ bare: true });
      await p.goto('#tab=system');
      for (const [label, action] of [['Minimize', 'lay:minimize'], ['Maximize', 'lay:maximize'], ['Close', 'lay:exit']]) {
        assert.equal(await p.attr(`.window-buttons [aria-label=${label}]`, 'title'), label);
        await p.click(`.window-buttons [aria-label=${label}]`);
        assert.equal(asked(p).at(-1), action);
      }
      assert.deepEqual((await box(p, '.window-close')), { x: 1354, y: 0, w: 46, h: 35 });
    });
    check('a maximized window has Restore, and the button follows the window', async (p) => {
      await p.app({ bare: true, maximized: true });
      await p.goto('#tab=system');
      await p.see('.window-buttons [aria-label=Restore]');
      await p.js(() => { window.layDesktop.maximized = false; window.dispatchEvent(new Event('lay-desktop')); });
      await p.see('.window-buttons [aria-label=Maximize]');
      await p.gone('.window-buttons [aria-label=Restore]');
    });
    check('a window with a title bar of its own gets no buttons in the page', async (p) => {
      await p.app({ bare: false });
      await p.goto('#tab=system');
      assert.equal(await p.count('.window-buttons button'), 0);
    });
    check('the free room of the row moves the window, and none of its buttons does', async (p) => {
      await p.app({ bare: true });
      await p.goto('#tab=system');
      const region = (css) => p.js((css) => [...new Set([...document.querySelectorAll(css)].map((e) => getComputedStyle(e).getPropertyValue('app-region') || getComputedStyle(e).getPropertyValue('-webkit-app-region')))], css);
      assert.deepEqual([await region('.title-row'), await region('.title-row button')], [['drag'], ['no-drag']]);
    });
  });

  group('Path', () => {
    check('names the project and the page, and the project leads to the map of its place', async (p) => {
      await p.goto('#tab=table');
      assert.equal(await p.text('.path-bar'), 'system-demo\nAll code');
      await p.click('.path-step :: system-demo');
      assert.equal(await shown(p), 'Code map');
    });
    check('leads through the folders to what is picked in the code', async (p) => {
      await p.goto('#tab=map&sel=file:apps/shipping/src/application-config.ts');
      await p.until(() => document.querySelectorAll('.path-part').length > 1, { what: 'the folders in the path' });
      const steps = await p.texts('.path-part');
      assert.equal(steps.at(-1), 'application-config.ts');
      await p.click('.path-part .path-step');
      await p.until((n) => document.querySelectorAll('.path-part').length < n, { args: [steps.length], what: 'the path to be shorter' });
    });
    check('names the app and the part on a page about a part, and leads to it on the map', async (p) => {
      await p.goto('#tab=system');
      await p.dblclick('.tree-row :: label-on-parcel');
      await p.until(() => document.querySelectorAll('.path-part').length > 1, { what: 'the path of the part' });
      assert.deepEqual([await shown(p), (await p.texts('.path-part')).at(-1)], ['label-on-parcel', 'label-on-parcel']);
      await p.click('.path-part .path-step');
      assert.equal(await shown(p), 'System map');
    });
    check('says that what was picked is no longer in the scan', async (p) => {
      p.expects('404');
      await p.goto('#tab=map&sel=file:gone.ts');
      await p.see('.path-note :: no longer in the scan');
    });
    check('a step that does not fit ends in "..." and has its name as tip', async (p) => {
      await p.size(720, 500);
      await p.goto('#tab=map&sel=file:apps/shipping/src/constants/universal-identifiers.ts');
      await p.until(() => document.querySelectorAll('.path-part').length > 2, { what: 'the path' });
      const wrong = await p.js(() => { const bar = document.querySelector('.path-bar').getBoundingClientRect(); return [...document.querySelectorAll('.path-bar .path-step, .path-bar .path-here')].filter((e) => e.getBoundingClientRect().right > bar.right + 1 || e.getBoundingClientRect().width < 8 || !e.title).map((e) => e.innerText); });
      assert.deepEqual(wrong, []);
    });
  });
}
