/** The Settings: each one of them, the search, the list of groups, the gear, and the box or tab they are in. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';
import { focus, inside, into, open, panel, parts, rows, shown, tabs, theme } from './menus.mjs';

export const title = 'Settings';
export const project = { folder: 'examples/system-demo' };

const of = (id) => `.set[data-id="${id}"]`;
const saved = (p) => p.js(`JSON.parse(localStorage.getItem('lay.settings') ?? '{}')`);
const settings = async (p, tab) => {
  await open(p, tab);
  await p.press('Ctrl+,');
  await p.see('.box[aria-label=Settings]');
};
const choose = (p, id, value) =>
  p.js((css, v) => { const e = document.querySelector(css); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, `${of(id)} select`, value);
const tick = (p, id) => p.click(`${of(id)} .set-check`);
const ticked = (p, id) => p.js((css) => document.querySelector(css).checked, `${of(id)} input`);
/** Its left edge: the middle of it is a test of its own. */
const gear = async (p, id, ...names) => {
  await p.hover(`${of(id)} h3`);
  await p.click(`${of(id)} .set-gear`, { dx: 6 });
  await into(p, ...names);
};
const list = (p) => p.texts('.set-list h3');
const search = (p, text) => p.fill('.set-search input', text);
const outside = (p, ms = 8000) => p.until(() => [...document.querySelectorAll('.map-svg .n')].some((n) => /twenty-sdk/.test(n.textContent)), { ms, what: 'an outside package on the map' });
const pickPart = (p) => p.click('.sv-svg .sn[data-nid="compose:service:website"]');

export default function ({ group, check }) {
  group('Settings', () => {
    check('all of them, in their groups, each with a text; the desktop app has one more', async (p) => {
      await settings(p);
      const all = ['Workbench: Color Theme', 'Workbench: Start Page', 'Workbench › Editor: Enable Preview', 'Workbench › Panel: Open On Pick', 'System Map: Start View', 'System Map: Hide Worked Out Links', 'System Map: Show Key', 'Code Map: Show Outside Packages', 'Code Map: Hide Tests', 'Code Map: Most Parts', 'Live: Enabled', 'Live: Time Window'];
      assert.deepEqual(await list(p), all);
      assert.deepEqual(await p.texts('.set-list h2'), ['Workbench', 'Editor', 'Panel', 'System Map', 'Code Map', 'Live Traffic']);
      assert.equal((await p.texts('.set-list .set p, .set-list .set-check')).filter((t) => t.trim().length > 20).length, 12);
      assert.deepEqual(await p.nameless(), []);
      await p.app({ recent: [] });
      await p.reload();
      await p.press('Ctrl+,');
      assert.deepEqual(await list(p), [all[0], 'Workbench: Startup Editor', ...all.slice(1)]);
      await choose(p, 'workbench.startupEditor', 'none');
      assert.deepEqual(await saved(p), { 'workbench.startupEditor': 'none' });
    });
    check('Color Theme: at once, and after a reload', async (p) => {
      await settings(p);
      assert.deepEqual(await p.js((css) => [...document.querySelectorAll(css)].map((o) => o.innerText.trim()), `${of('workbench.colorTheme')} option`), ['Dark', 'Light', 'Same as the Computer (default)']);
      await choose(p, 'workbench.colorTheme', 'light');
      assert.equal(await theme(p), 'light');
      await p.reload();
      assert.equal(await theme(p), 'light');
    });
    check('Start Page: which map a new window starts with', async (p) => {
      await settings(p);
      for (const [value, tab] of [['code', 'Code map'], ['system', 'System map'], ['auto', 'System map']]) {
        await choose(p, 'workbench.startPage', value);
        await p.js(() => { sessionStorage.clear(); for (const k of Object.keys(localStorage)) if (k !== 'lay.settings') localStorage.removeItem(k); history.replaceState(null, '', location.pathname); });
        await p.reload();
        assert.equal(await shown(p), tab, value);
        await p.press('Ctrl+,');
      }
    });
    check('Editor: Enable Preview off gives every page a tab of its own', async (p) => {
      await settings(p);
      await tick(p, 'workbench.editor.enablePreview');
      await p.press('Escape');
      for (const name of ['Functions and routes', 'Timers', 'Your map']) await p.click(`.side-bar .row :: ${name}`);
      assert.deepEqual(await tabs(p), ['System map', 'Functions and routes', 'Timers', 'Your map']);
    });
    check('Panel: Open On Pick off leaves the panel closed', async (p) => {
      await settings(p);
      await tick(p, 'workbench.panel.openOnPick');
      await p.press('Escape');
      await pickPart(p);
      await sleep(700);
      assert.equal(await panel(p), 'closed');
      await p.press('Ctrl+,');
      await tick(p, 'workbench.panel.openOnPick');
      await p.press('Escape');
      await p.click('.sv-svg .sn[data-nid="http:external:stripe"]');
      await p.see('.panel');
      assert.equal(await panel(p), 'Details');
    });
    check('System Map: Start View', async (p) => {
      await settings(p);
      await choose(p, 'systemMap.startView', 'overview');
      await p.reload();
      await p.see('.sv-svg .sn');
      const overview = await parts(p);
      assert.ok(overview < 20, String(overview));
      await p.press('Ctrl+,');
      await choose(p, 'systemMap.startView', 'whole');
      await p.reload();
      await p.see('.sv-svg .sn');
      assert.equal(await parts(p), 20);
    });
    check('System Map: Hide Worked Out Links, and Show Key', async (p) => {
      await settings(p);
      assert.equal(await p.count('.sv-legend'), 1);
      await tick(p, 'systemMap.showKey');
      await p.until(() => !document.querySelector('.sv-legend'));
      await tick(p, 'systemMap.hideWorkedOutLinks');
      await p.reload();
      await p.see('.sv-svg .sn');
      assert.deepEqual([await p.count('.sv-legend'), await p.count('.sv-svg .se-inferred')], [0, 0]);
    });
    check('System Map: Hide Worked Out Links works on the map that is open, as Show Key does', async (p) => {
      await settings(p);
      await p.until(() => document.querySelectorAll('.sv-svg .se-inferred').length === 1);
      await tick(p, 'systemMap.hideWorkedOutLinks');
      await p.until(() => !document.querySelector('.sv-svg .se-inferred'), { what: 'the worked out link to go' });
    });
    check('Code Map: Show Outside Packages, Hide Tests and Most Parts: at once, and in a new window', async (p) => {
      const shownThere = () => p.js(() => [...document.querySelectorAll('.side-checks [role=checkbox], .side-checks input')].map((e) => [(e.closest('label') ?? e).innerText.trim(), e.checked ?? e.getAttribute('aria-checked') === 'true']).filter(([name]) => /Outside|Tests/.test(name)));
      await settings(p, 'map');
      await tick(p, 'codeMap.showOutsidePackages');
      await tick(p, 'codeMap.hideTests');
      await p.fill(`${of('codeMap.mostParts')} input`, '40');
      await p.press('Escape');
      await outside(p);
      await p.click('.side-bar button :: Shown on the Map');
      assert.deepEqual(await shownThere(), [['Outside packages', true], ['Tests', false]]);
      await p.js(() => history.replaceState(null, '', '#tab=map'));
      await p.reload();
      await outside(p);
      assert.deepEqual(await saved(p), { 'codeMap.showOutsidePackages': true, 'codeMap.hideTests': true, 'codeMap.mostParts': 40 });
    });
    check('Code Map: Most Parts of 1 draws less, and says so', async (p) => {
      await settings(p, 'map');
      await p.until(() => document.querySelectorAll('.map-svg .n').length >= 3, { what: 'the whole map' });
      await p.fill(`${of('codeMap.mostParts')} input`, '1');
      await p.press('Escape');
      await p.until(() => { const n = document.querySelectorAll('.map-svg .n').length; return n > 0 && n < 3 && /^2 more parts are not drawn/.test(document.querySelector('.pages').innerText); }, { what: 'the smaller map, which says so' });
      assert.match(await p.text('.pages'), /^2 more parts are not drawn, so a big project stays quick\./);
      await p.click('.pages button :: Show All');
      await p.until(() => document.querySelectorAll('.map-svg .n').length >= 3);
    });
    check('a link to the Code map keeps the settings it starts with', async (p) => {
      await settings(p, 'map');
      await tick(p, 'codeMap.showOutsidePackages');
      await p.press('Escape');
      await outside(p);
      await p.goto('#tab=table');
      await p.goto('#tab=map');
      await outside(p, 2000);
    });
    check('Live: Enabled off takes the traffic away, and Time Window is kept', async (p) => {
      await settings(p);
      await p.until(() => !!document.querySelector('.sv-svg .live-edge'));
      await tick(p, 'live.enabled');
      await p.until(() => !document.querySelector('.sv-svg .live-edge'));
      await choose(p, 'live.timeWindow', '24h');
      await p.reload();
      await p.press('Ctrl+,');
      assert.deepEqual([await ticked(p, 'live.enabled'), await p.attr(`${of('live.timeWindow')} select`, '.value')], [false, '24h']);
    });
    check('damaged memory, and values that make no sense, count as nothing', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', '{"workbench.colorTheme":"purple","codeMap.mostParts":"many","live.enabled":0,"systemMap.showKey":false,"made.up":1}')`);
      await settings(p);
      assert.deepEqual([await theme(p), await p.attr(`${of('codeMap.mostParts')} input`, '.value'), await ticked(p, 'live.enabled'), await ticked(p, 'systemMap.showKey')], ['dark', '250', true, false]);
    });
  });

  group('The field for a number', () => {
    const field = `${of('codeMap.mostParts')} input`;
    const bad = (p) => p.js(() => document.querySelector('.set-bad')?.innerText ?? '');
    check('takes whole numbers in every writing, and saves them', async (p) => {
      await settings(p);
      for (const [text, n] of [['40', 40], [' 60 ', 60], ['1e3', 1000], ['0', 0], ['100000', 100000]]) {
        await p.fill(field, text);
        assert.deepEqual([await bad(p), (await saved(p))['codeMap.mostParts']], ['', n], text);
      }
      await p.fill(field, '250');
      assert.deepEqual(await saved(p), {}, 'the default is not saved');
    });
    check('says what is wrong, and does not save it', async (p) => {
      await settings(p);
      for (const [text, why] of [['abc', 'Value must be a whole number.'], ['2.5', 'Value must be a whole number.'], ['-1', 'Value must be greater than or equal to 0.'], ['100001', 'Value must be less than or equal to 100000.']]) {
        await p.fill(field, text);
        assert.equal(await bad(p), why, text);
        assert.equal((await saved(p))['codeMap.mostParts'], undefined);
        await p.fill(field, '250');
      }
    });
    check('keeps what was typed beside the message', async (p) => {
      await settings(p);
      const kept = [];
      for (const text of ['abc', '2.5', '-1', '100001']) {
        await p.fill(field, '250');
        await p.fill(field, text);
        kept.push(await p.attr(field, '.value'));
      }
      assert.deepEqual(kept, ['abc', '2.5', '-1', '100001']);
    });
    check('can be emptied key by key, and typed anew', async (p) => {
      await settings(p);
      await p.click(field);
      await p.press('End');
      await p.press('Backspace', { times: 3 });
      assert.equal(await p.attr(field, '.value'), '');
      await p.type('75');
      assert.equal(await p.attr(field, '.value'), '75');
    });
  });

  group('The gear of a setting', () => {
    check('its menu: reset, copy the id, copy as JSON', async (p) => {
      await settings(p);
      await gear(p, 'live.enabled');
      assert.deepEqual(await rows(p), ['Reset Setting off', '-', 'Copy Setting ID', 'Copy Setting as JSON']);
      await into(p, 'Copy Setting ID');
      assert.equal(await p.copied(), 'live.enabled');
      await gear(p, 'live.enabled', 'Copy Setting as JSON');
      assert.equal(await p.copied(), '"live.enabled": true');
      await tick(p, 'live.enabled');
      assert.equal(await p.count(`${of('live.enabled')}.changed`), 1);
      await gear(p, 'live.enabled', 'Reset Setting');
      assert.deepEqual([await ticked(p, 'live.enabled'), await p.count('.set.changed'), await saved(p)], [true, 0, {}]);
    });
    check('every kind of setting is reset', async (p) => {
      await settings(p);
      await choose(p, 'live.timeWindow', '7d');
      await p.fill(`${of('codeMap.mostParts')} input`, '9');
      await gear(p, 'live.timeWindow', 'Reset Setting');
      await gear(p, 'codeMap.mostParts', 'Reset Setting');
      assert.deepEqual([await saved(p), await p.attr(`${of('live.timeWindow')} select`, '.value'), await p.attr(`${of('codeMap.mostParts')} input`, '.value')], [{}, '1h', '250']);
    });
    check('is seen whole, and a click on its middle opens the menu', async (p) => {
      await settings(p);
      const [button, around] = [await p.box('.set-gear'), await p.box('.set-list')];
      await p.click('.set-gear', { covered: true });
      assert.deepEqual([button.left >= around.left, await p.count('.menu-list')], [true, 1], `the button starts at ${button.left}, the list cuts at ${around.left}`);
    });
    for (const [id, which] of [['workbench.colorTheme', 'the first'], ['live.timeWindow', 'the last']])
      check(`its menu is seen whole at ${which} setting`, async (p) => {
        await settings(p);
        await gear(p, id);
        const cut = await p.js(() => { const [m, l] = [document.querySelector('.menu-list'), document.querySelector('.set-list')].map((e) => e.getBoundingClientRect()); const at = [[m.left + 2, m.top + 8], [m.right - 3, m.bottom - 3], [m.left + 2, m.bottom - 3]].map(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.menu-list')); return at.includes(false) ? `the menu ends at ${m.left},${m.bottom}, the list at ${l.left},${l.bottom}` : ''; });
        assert.equal(cut, '');
      });
  });

  group('Finding a setting', () => {
    check('by its name first, then by its text; words in any order; says how many', async (p) => {
      await settings(p);
      for (const [text, want] of [['theme', ['Workbench: Color Theme']], ['PARTS most', ['Code Map: Most Parts']], ['italics', ['Workbench › Editor: Enable Preview']], ['codemap.hidetests', ['Code Map: Hide Tests']], ['24 hours', ['Live: Time Window']]]) {
        await search(p, text);
        assert.deepEqual([await list(p), await p.text('.set-found')], [want, '1 Setting Found'], text);
      }
      await search(p, 'map');
      assert.match(await p.text('.set-found'), /^\d Settings Found$/);
    });
    check('every setting is found by its own name', async (p) => {
      await settings(p);
      for (const name of await list(p)) {
        await search(p, name.replace(/[›:]/g, ' '));
        assert.ok((await list(p)).includes(name), name);
      }
    });
    check('nothing found says so; the x and Escape empty the field, and a second Escape closes the box', async (p) => {
      await settings(p);
      await search(p, 'zzz');
      assert.deepEqual([await p.text('.set-found'), await p.text('.set-none'), await p.count('.set-toc button')], ['No Settings Found', 'No Settings Found', 0]);
      await p.click('[aria-label="Clear Settings Search Input"]');
      assert.deepEqual([(await list(p)).length, await p.count('.set-found')], [12, 0]);
      await search(p, 'zzz');
      await p.press('Escape');
      assert.deepEqual([await p.attr('.set-search input', '.value'), await p.count('.box')], ['', 1]);
      await p.press('Escape');
      assert.equal(await p.count('.box'), 0);
    });
    check('the filter: Modified shows what was changed, Setting ID one by its id', async (p) => {
      await settings(p);
      await tick(p, 'codeMap.hideTests');
      await p.click('[aria-label="Filter Settings"]');
      assert.deepEqual(await rows(p), ['Modified', 'Setting ID...']);
      await inside(p);
      await into(p, 'Modified');
      assert.deepEqual([await p.attr('.set-search input', '.value'), await list(p)], ['@modified ', ['Code Map: Hide Tests\nModified']]);
      await p.click('[aria-label="Filter Settings"]');
      await into(p, 'Setting ID...');
      assert.equal(await p.attr('.set-search input', '.value'), '@id:');
    });
    check('after "Setting ID..." the focus is in the field, to type the id', async (p) => {
      await settings(p);
      await p.click('[aria-label="Filter Settings"]');
      await into(p, 'Setting ID...');
      assert.equal(await focus(p), 'Search settings');
      await p.type('live.enabled');
      assert.deepEqual(await list(p), ['Live: Enabled']);
    });
    check('the groups at the left count what was found', async (p) => {
      await settings(p);
      await search(p, 'hide');
      assert.deepEqual(await p.texts('.set-toc button'), ['Maps (2)', 'System Map (1)', 'Code Map (1)']);
    });
    check('Ctrl+F goes to the search', async (p) => {
      await settings(p);
      await p.click(`${of('live.enabled')} h3`);
      await p.press('Ctrl+F');
      assert.equal(await focus(p), 'Search settings');
    });
  });

  group('The groups at the left', () => {
    const at = (p) => p.text('.set-toc .row.on');
    check('a click goes to the group, and marks it', async (p) => {
      await settings(p);
      for (const name of ['Editor', 'Panel', 'System Map']) {
        await p.click(`.set-toc button :: ${name}`);
        await sleep(80);
        assert.equal(await at(p), name);
      }
      await p.click('.set-toc button :: Editor');
      await p.click('.set-toc button :: Maps');
      await sleep(80);
      assert.equal(await at(p), 'System Map');
    });
    check('a click on one of the last groups marks that one', async (p) => {
      await settings(p);
      const marked = [];
      for (const name of ['Code Map', 'Live Traffic']) {
        await p.click(`.set-toc button :: ${name}`);
        await sleep(80);
        marked.push(await at(p));
      }
      assert.deepEqual(marked, ['Code Map', 'Live Traffic']);
    });
    check('no name is there twice', async (p) => {
      await settings(p);
      const all = await p.texts('.set-toc button');
      assert.deepEqual(all, [...new Set(all)]);
    });
    check('a group folds and unfolds, and the mark follows the wheel', async (p) => {
      await settings(p);
      await p.click('.set-toc button[aria-expanded]');
      assert.equal(await p.count('.set-toc button'), 5);
      await p.click('.set-toc button[aria-expanded]');
      assert.equal(await p.count('.set-toc button'), 7);
      await p.wheel('.set-list', 500);
      await p.until(() => document.querySelector('.set-toc .row.on').innerText.trim() !== 'Workbench');
    });
  });

  group('The box of the settings', () => {
    check('its buttons: the keys, copy the changed ones, a tab, larger, close', async (p) => {
      await settings(p);
      const button = (name) => `.box-h [aria-label="${name}"]`;
      assert.equal(await p.js((c) => document.querySelector(c).disabled || document.querySelector(c).getAttribute('aria-disabled') === 'true', button('Copy the Changed Settings as JSON')), true);
      await tick(p, 'live.enabled');
      await p.click(button('Copy the Changed Settings as JSON'));
      assert.deepEqual(JSON.parse(await p.copied()), { 'live.enabled': false });
      const was = await p.box('.box');
      await p.click(button('Maximize'));
      assert.ok((await p.box('.box')).h > was.h);
      await p.click(button('Restore'));
      assert.deepEqual(await p.box('.box'), was);
      await p.click(button('Open Keyboard Shortcuts'));
      assert.equal(await p.attr('.box', 'aria-label'), 'Keyboard Shortcuts');
      await p.press('Ctrl+,');
      await p.click(button('Close'));
      assert.equal(await p.count('.box'), 0);
    });
    check('Move into a Tab: the same page there, also after a reload', async (p) => {
      await settings(p);
      await p.click('.box [aria-label="Move into a Tab"]');
      assert.deepEqual([await p.count('.box'), await tabs(p), await shown(p)], [0, ['System map', 'Settings'], 'Settings']);
      await p.reload();
      assert.deepEqual([await shown(p), await p.count('.set')], ['Settings', 12]);
      await tick(p, 'live.enabled');
      assert.deepEqual(await saved(p), { 'live.enabled': false });
      assert.deepEqual([await p.nameless(), await p.cutOff('.pages')], [[], []]);
    });
    check('a click beside it closes it, one in it does not; after Escape the focus is back where it was', async (p) => {
      await open(p);
      await p.click('.side-filter input');
      await p.press('Ctrl+,');
      await p.click('.set-list h2');
      await p.press('Escape');
      assert.deepEqual([await p.count('.box'), await focus(p)], [0, 'Filter the parts']);
      await p.press('Ctrl+,');
      await p.click('.set-list h2');
      assert.equal(await p.count('.box'), 1);
      await p.click({ x: 20, y: 450 });
      assert.equal(await p.count('.box'), 0);
    });
    check('Tab and Shift+Tab stay in it', async (p) => {
      await settings(p);
      for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
        await p.press(key);
        assert.equal(await p.js(() => !!document.activeElement.closest('.box')), true, key);
      }
    });
    check('fits a narrow window and a low one, and scrolls to the last setting', async (p) => {
      for (const [w, h] of [[620, 900], [1400, 420], [620, 420]]) {
        await p.size(w, h);
        await settings(p);
        const box = await p.box('.box');
        assert.ok(box.left >= 0 && box.top >= 0 && box.left + box.w <= w && box.top + box.h <= h, `${w} by ${h}: ${JSON.stringify(box)}`);
        assert.deepEqual(await p.cutOff('.box'), []);
        await p.wheel('.set-list', 5000);
        const [last, end] = await p.js(() => [[...document.querySelectorAll('.set')].at(-1).getBoundingClientRect().bottom, document.querySelector('.set-list').getBoundingClientRect().bottom]);
        assert.ok(last <= end + 1, `${w} by ${h}: the last setting ends at ${last}, the list at ${end}`);
        await p.press('Escape');
      }
    });
    check('two windows: a setting that is changed in one is there in the other after a reload', async (p) => {
      await open(p);
      await p.js(() => localStorage.setItem('lay.settings', '{"workbench.colorTheme":"light"}'));
      await p.reload();
      assert.equal(await theme(p), 'light');
    });
  });
}
