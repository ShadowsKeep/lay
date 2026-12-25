/** Every command, from the command list and with each of its keys. The second half is in menus-6.mjs. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';
import { RECENT, asked, focus, names, open, panel, parts, requests, shown, tabs, theme, zoom } from './menus.mjs';

export const title = 'Every command, from the command list and with each of its keys: places, bars and tabs';
export const project = { folder: 'examples/system-demo' };

const GUIDE = 'https://github.com/ShadowsKeep/lay#readme';
const pageTab = (kind) => (p) => p.goto(`#tab=${kind}`);
const box = (p) => p.attr('.box', 'aria-label');
const pal = (p) => p.attr('.pal-in input', '.value');
const has = (css) => (p) => p.count(css).then((n) => n > 0);
const saved = (p) => p.js(`JSON.parse(localStorage.getItem('lay.settings') ?? '{}')`);
const italic = (p) => p.js(() => getComputedStyle(document.querySelector('.tab-strip [aria-selected=true] .page-tab-text')).fontStyle === 'italic');
const boxes = (p) => p.count('.map-svg .n');
const whole = async (p) => { await p.until(() => document.querySelectorAll('.sv-svg .sn').length === 20, { what: 'every part' }); };
/** Find with three matches, the first one marked. */
const matches = async (p) => {
  await p.press('Ctrl+F');
  await p.fill('.find-box input', '');
  await p.fill('.find-box input', 'parcel');
  await p.press('Enter');
  await p.until(() => /^1 of 3/.test(document.querySelector('.find-count')?.innerText), { what: 'the first of three matches' });
};
const fitted = async (p) => { await p.until(() => document.querySelector('.sv-zoom-n').innerText !== '100%'); };

/**
 * `on`: the page it is tried on. `from`: before each try. `is`: what is looked at; it becomes `want`.
 * `needs`: the page is in lay's own window. `code`: what the server says that the page does not like.
 */
export const COMMANDS = [
  { id: 'workbench.action.showCommands', name: 'Show All Commands', keys: ['Ctrl+Shift+P', 'F1'], from: (p) => p.press('Escape'), is: pal, want: '>' },
  { id: 'workbench.action.quickOpen', name: 'Go to Part, File or Code...', keys: ['Ctrl+P', '/'], from: (p) => p.press('Escape'), is: pal, want: '' },
  { id: 'workbench.action.navigateBack', name: 'Go Back', keys: ['Alt+LeftArrow', '['], from: async (p) => { await pageTab('timers')(p); await p.press('1'); }, is: shown, want: 'Timers' },
  { id: 'workbench.action.navigateForward', name: 'Go Forward', keys: ['Alt+RightArrow', ']'], from: async (p) => { await p.press('2'); await pageTab('timers')(p); await p.press('['); }, is: shown, want: 'Timers' },

  { id: 'workbench.view.system', name: 'View: Show System', keys: ['Ctrl+Shift+E', '1'], from: pageTab('ai'), is: shown, want: 'System map' },
  { id: 'workbench.view.code', name: 'View: Show Code', keys: ['2'], from: pageTab('ai'), is: shown, want: 'Code map' },
  { id: 'workbench.view.problems', name: 'View: Show Problems Page', keys: ['3'], from: pageTab('ai'), is: shown, want: 'Problems' },
  { id: 'lay.view.security', name: 'View: Show Security', keys: ['4'], from: pageTab('ai'), is: shown, want: 'Security' },
  { id: 'workbench.view.scm', name: 'View: Show Changes', keys: ['Ctrl+Shift+G', '5'], from: pageTab('ai'), is: shown, want: 'Changes', code: '/api/diff' },
  { id: 'workbench.view.extensions', name: 'View: Show Packs', keys: ['Ctrl+Shift+X'], from: pageTab('ai'), is: shown, want: 'Packs' },
  { id: 'lay.page.function', name: 'Go to Functions and Routes', is: shown, want: 'Functions and routes' },
  { id: 'lay.page.timers', name: 'Go to Timers', is: shown, want: 'Timers' },
  { id: 'lay.page.checks', name: 'Go to Your Map', is: shown, want: 'Your map' },
  { id: 'lay.page.table', name: 'Go to All Code', is: shown, want: 'All code' },
  { id: 'lay.page.flow', name: 'Go to Calls', is: shown, want: 'Calls' },
  { id: 'lay.page.summary', name: 'Go to About This Project', is: shown, want: 'About this project' },
  { id: 'lay.page.cycles', name: 'Go to Import Cycles', is: shown, want: 'Import cycles' },
  { id: 'lay.page.ai', name: 'Go to Connect AI', is: shown, want: 'Connect AI' },

  { id: 'workbench.action.toggleSidebarVisibility', name: 'View: Toggle Primary Side Bar Visibility', keys: ['Ctrl+B'], is: has('.side-bar'), want: 'other' },
  { id: 'workbench.action.toggleAuxiliaryBar', name: 'View: Toggle Secondary Side Bar Visibility', keys: ['Ctrl+Alt+B'], on: 'map', is: has('.details'), want: 'other' },
  { id: 'workbench.action.togglePanel', name: 'View: Toggle Panel Visibility', keys: ['Ctrl+J'], is: has('.panel'), want: 'other' },
  { id: 'workbench.action.toggleMaximizedPanel', name: 'View: Toggle Maximized Panel', from: async (p) => { if (!(await p.count('.panel'))) await p.press('Ctrl+J'); }, is: async (p) => (await p.box('.panel')).h > 600, want: 'other' },
  { id: 'lay.panel.details', name: 'View: Toggle Details', is: panel, want: 'Details' },
  { id: 'workbench.actions.view.problems', name: 'View: Toggle Problems', keys: ['Ctrl+Shift+M'], from: async (p) => { if ((await panel(p)) === 'Problems') await p.press('Ctrl+J'); }, is: panel, want: 'Problems' },
  { id: 'lay.panel.live', name: 'View: Toggle Live Calls', is: panel, want: 'Live Calls' },
  { id: 'lay.resetSizes', name: 'View: Reset Sizes of the Side Bars and the Panel', from: (p) => p.press('Ctrl+B'), is: has('.side-bar'), want: true },
  { id: 'lay.messages', name: 'View: Toggle Messages of the Scan', is: has('.messages'), want: true },

  { id: 'workbench.action.closeActiveEditor', name: 'View: Close Editor', keys: ['Ctrl+F4', 'Ctrl+W'], from: async (p) => { await p.press('1'); await p.press('Ctrl+K Enter'); await p.press('2'); }, is: async (p) => (await tabs(p)).includes('Code map'), want: false },
  { id: 'workbench.action.closeOtherEditors', name: 'View: Close Other Editors', from: (p) => p.press('2'), is: tabs, want: ['Code map'] },
  { id: 'workbench.action.closeAllEditors', name: 'View: Close All Editors', keys: ['Ctrl+K Ctrl+W'], from: (p) => p.press('2'), is: tabs, want: ['Welcome'] },
  { id: 'workbench.action.keepEditor', name: 'View: Keep Editor', keys: ['Ctrl+K Enter'], from: async (p) => { await p.press('Ctrl+K Ctrl+W'); await p.click('.side-bar .row :: Timers'); assert.equal(await italic(p), true); }, is: italic, want: false },
  { id: 'workbench.action.nextEditor', name: 'View: Open Next Editor', keys: ['Ctrl+PageDown'], from: async (p) => { await p.press('2'); await p.press('1'); }, is: shown, want: 'Code map' },
  { id: 'workbench.action.previousEditor', name: 'View: Open Previous Editor', keys: ['Ctrl+PageUp'], from: async (p) => { await p.press('1'); await p.press('2'); }, is: shown, want: 'System map' },

  { id: 'workbench.action.openSettings', name: 'Preferences: Open Settings', keys: ['Ctrl+,'], from: (p) => p.press('Escape'), is: box, want: 'Settings' },
  { id: 'workbench.action.openGlobalKeybindings', name: 'Preferences: Open Keyboard Shortcuts', keys: ['Ctrl+K Ctrl+S'], from: (p) => p.press('Escape'), is: box, want: 'Keyboard Shortcuts' },
  { id: 'workbench.action.selectTheme', name: 'Preferences: Color Theme', keys: ['Ctrl+K Ctrl+T'], from: (p) => p.press('Escape'), is: (p) => p.attr('.pal', 'aria-label'), want: 'Select Color Theme (Up/Down Keys to Preview)' },
  { id: 'workbench.action.toggleLightDarkThemes', name: 'Preferences: Toggle between Light/Dark Themes', is: theme, want: 'light' },
  { id: 'workbench.action.togglePreview', name: 'Preferences: Toggle Preview Editors', is: saved, want: { 'workbench.editor.enablePreview': false } },

  { id: 'lay.map.fit', name: 'Map: Fit to Window', keys: ['F'], from: async (p) => { await fitted(p); await p.click('.sv-zoom [aria-label="Zoom In"]', { times: 3 }); await sleep(250); p.kept = Number.parseInt(await zoom(p)); }, is: async (p) => { await sleep(350); return Number.parseInt(await zoom(p)) < p.kept; }, want: true },
  { id: 'lay.map.zoomIn', name: 'Map: Zoom In', keys: ['=', '+'], from: async (p) => { await fitted(p); await sleep(250); p.kept = Number.parseInt(await zoom(p)); }, is: async (p) => { await sleep(350); return Number.parseInt(await zoom(p)) > p.kept; }, want: true },
  { id: 'lay.map.zoomOut', name: 'Map: Zoom Out', keys: ['-'], from: async (p) => { await fitted(p); await sleep(250); p.kept = Number.parseInt(await zoom(p)); }, is: async (p) => { await sleep(350); return Number.parseInt(await zoom(p)) < p.kept; }, want: true },
  { id: 'actions.find', name: 'Find', keys: ['Ctrl+F'], from: async (p) => { if (await p.count('.find-box')) await p.press('Escape'); }, is: focus, want: 'Find on the map' },
  { id: 'editor.action.nextMatchFindAction', name: 'Find Next', keys: ['F3'], from: matches, is: (p) => p.text('.find-count'), want: '2 of 3' },
  { id: 'editor.action.previousMatchFindAction', name: 'Find Previous', keys: ['Shift+F3'], from: matches, is: (p) => p.text('.find-count'), want: '3 of 3' },
  { id: 'lay.map.whole', name: 'Map: Show Every Part', from: async (p) => { await p.click('.tab-actions [aria-label="Show Overview"]'); await p.until(() => document.querySelectorAll('.sv-svg .sn').length < 20); }, is: async (p) => (await whole(p), parts(p)), want: 20 },
  { id: 'lay.map.overview', name: 'Map: Show Overview', from: whole, is: async (p) => (await p.until(() => document.querySelectorAll('.sv-svg .sn').length < 20), true), want: true },
  { id: 'lay.map.unfoldAll', name: 'Map: Expand All', keys: ['Ctrl+K Ctrl+J'], from: async (p) => { await p.press('Ctrl+K Ctrl+0'); await p.until(() => document.querySelectorAll('.sv-svg .sn').length < 20); }, is: async (p) => (await whole(p), parts(p)), want: 20 },
  { id: 'lay.map.foldAll', name: 'Map: Collapse All', keys: ['Ctrl+K Ctrl+0'], from: async (p) => { await p.press('Ctrl+K Ctrl+J'); await whole(p); }, is: async (p) => (await p.until(() => document.querySelectorAll('.sv-svg .sn').length < 20), true), want: true },
  { id: 'lay.codeMap.unfold', name: 'Map: Expand One Level', on: 'map', from: async (p) => { await p.see('.map-svg .n'); await sleep(200); p.kept = await boxes(p); }, is: async (p) => (await p.until((n) => document.querySelectorAll('.map-svg .n').length > n, { args: [p.kept] }), true), want: true },
  { id: 'lay.map.foldAgain', name: 'Map: Fold as at the Start', from: async (p) => { await p.press('Ctrl+K Ctrl+0'); await p.until(() => document.querySelectorAll('.sv-svg .sn').length < 20); }, is: async (p) => (await whole(p), parts(p)), want: 20 },
  { id: 'lay.map.onlyProblems', name: 'Map: Show Only Parts with Problems', from: whole, is: async (p) => (await p.until(() => document.querySelectorAll('.sv-svg .sn').length < 20), true), want: true },
  { id: 'lay.map.hideWorkedOut', name: 'Map: Hide Worked Out Links', from: (p) => p.until(() => document.querySelectorAll('.sv-svg .se-inferred').length === 1), is: async (p) => (await p.until(() => !document.querySelector('.sv-svg .se-inferred')), 0), want: 0 },
  { id: 'lay.map.reset', name: 'Map: Clear All Filters', from: async (p) => { await p.click('.tab-actions [aria-label="More Actions..."]'); await p.click('.menu-text :: Show Only Parts with Problems'); await p.until(() => document.querySelectorAll('.sv-svg .sn').length < 20); }, is: async (p) => (await whole(p), parts(p)), want: 20 },
  { id: 'lay.live.toggle', name: 'Live: Toggle Live Traffic', from: (p) => p.until(() => !!document.querySelector('.sv-svg .live-edge')), is: async (p) => (await p.until(() => !document.querySelector('.sv-svg .live-edge')), 0), want: 0 },
  { id: 'lay.reload', name: 'lay: Reload', from: (p) => { p.kept = requests(p, '/api/meta'); }, is: (p) => requests(p, '/api/meta') - p.kept, want: 1 },

  { id: 'workbench.action.files.openFolder', name: 'File: Open Folder...', keys: ['Ctrl+K Ctrl+O'], app: 'lay:open' },
  { id: 'lay.openWith', name: 'File: Open Folder with a Settings File...', app: 'lay:open-with' },
  { id: 'workbench.action.openRecent', name: 'File: Open Recent...', keys: ['Ctrl+R'], app: true, from: (p) => p.press('Escape'), is: (p) => p.texts('.pal-row'), want: ['shop\nC:\\work\\shop', 'old\nC:\\work\\old'] },
  { id: 'lay.rescan', name: 'File: Scan Again', app: 'lay:rescan' },
  { id: 'lay.inBrowser', name: 'File: Open in Browser', app: 'lay:browser' },
  { id: 'workbench.action.closeFolder', name: 'File: Close Folder', keys: ['Ctrl+K F'], app: 'lay:close-folder' },
  { id: 'workbench.action.quit', name: 'File: Exit', app: 'lay:exit' },

  { id: 'workbench.action.openWalkthrough', name: 'Help: Welcome', is: shown, want: 'Welcome' },
  { id: 'workbench.action.keybindingsReference', name: 'Help: Keyboard Shortcuts Reference', is: box, want: 'Keyboard Shortcuts' },
  { id: 'workbench.action.openDocumentationUrl', name: 'Help: Guide on GitHub', is: (p) => p.js('window.__opened'), want: GUIDE },
  { id: 'workbench.actions.menubar.focus', name: 'View: Focus Application Menu', keys: ['F10', 'Alt+F10'], from: (p) => p.js('document.activeElement.blur()'), is: focus, want: 'File' },
];
/** Only without a folder: they are on the start page. */
const WITHOUT = ['workbench.action.output.toggleOutput', 'lay.kit.import', 'lay.kit.export'];
/** Only once a person has agreed to it: it is tried in security.mjs. */
const AGREED = ['lay.security.check'];

/** The first ones are tried out here, the others in menus-6.mjs. */
export const HALF = COMMANDS.findIndex((c) => c.id === 'workbench.action.openSettings');

/** From the command list, and then with each of its keys. */
export function tryOut(check, c) {
  check(`${c.name}${c.keys ? ` (${c.keys.join(', ')})` : ''}`, async (p) => {
    if (c.code) p.expects(c.code);
    if (c.app) await p.app({ recent: RECENT });
    await p.before('window.open = (url) => void (window.__opened = url)');
    const is = c.is ?? ((page) => asked(page).at(-1));
    const want = c.is ? c.want : c.app;
    await open(p, c.on);
    const fromList = async () => {
      await p.press('Ctrl+Shift+P');
      await p.type(c.name);
      const at = (await names(p)).findIndex((n) => n.endsWith(c.name));
      assert.ok(at >= 0, `the command list does not have "${c.name}"`);
      await p.click('.pal-row', { nth: at });
    };
    for (const [how, go] of [['the command list', fromList], ...(c.keys ?? []).map((k) => [k, () => p.press(k.replace(/(Left|Right)Arrow/, 'Arrow$1'))])]) {
      await c.from?.(p);
      p.asked.length = 0;
      const was = want === 'other' ? await is(p) : undefined;
      await go();
      assert.deepEqual(await is(p), want === 'other' ? !was : want, `with ${how}`);
    }
  });
}

export default function ({ group, check }) {
  group('Commands', () => {
    check('this list has all of them, with the keys that the page of the keys shows in the window of lay', async (p) => {
      await p.app();
      await open(p);
      await p.press('Ctrl+K Ctrl+S');
      const rows = await p.js(() => Object.fromEntries([...document.querySelectorAll('.keys-list tbody tr')].map((r) => [r.title, [...r.querySelectorAll('.caps')].map((c) => c.getAttribute('aria-label'))])));
      assert.deepEqual(rows['lay.escape'], ['Escape']);
      for (const id of [...WITHOUT, ...AGREED, 'lay.escape']) {
        assert.ok(id in rows, id);
        delete rows[id];
      }
      assert.deepEqual(rows, Object.fromEntries(COMMANDS.map((c) => [c.id, c.keys ?? []])));
    });
    for (const c of COMMANDS.slice(0, HALF)) tryOut(check, c);
  });
}
