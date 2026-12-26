/** lay's own window without a folder: the packs, a kit that is imported or saved, Connect AI, and what is said when something goes wrong. */
import assert from 'node:assert/strict';
import { BLOG, BOOKING, MUSEUM, RECENT, SHOP, asked, calls, happens, holdCopied, letGo, menu, open, outOfReach, start, tabs, tell, timeIsUp, waits } from './start.mjs';

export { start };
export const title = "lay's own window: packs, kits, Connect AI and notices";

const rules = (name, more = {}) => ({ name, type: 'rules', active: true, definition: { name, match: 'src/**' }, ...more });
const code = (name, more = {}) => ({ name, type: 'code', active: false, trusted: false, sha256: 'ab12', source: `export default {\n  name: '${name}',\n};\n`, ...more });
const STACK = { name: 'shop-stack', version: '1.2.0', description: 'Finds the pages and jobs of a shop', packs: [rules('shop-pages'), code('shop-jobs')], settings: { exclude: ['old/**'] } };
const PLAIN = { name: 'forms', version: '0.1.0', description: 'Finds forms', packs: [rules('forms')] };
const MUSIC = { name: 'music', version: '2.0.0', description: 'Reads scores', packs: [code('scores'), rules('notes')], settings: { include: ['music/**'] } };
const BASE = { projects: RECENT, kits: [STACK, PLAIN], library: [MUSIC], builtin: ['http', 'compose', 'env'] };

const PACKS = '.icon-item[aria-label="Packs"]';
/** With the packs in the side bar. */
async function packs(p, more = {}, rest = '') {
  await open(p, { ...BASE, ...more }, rest);
  await p.click(PACKS);
  await p.see('.side-pane-h');
}
/** With the page of one of them. */
async function pack(p, name, more = {}) {
  await packs(p, more);
  await p.click(`.pack-name :: ${name}`);
  await p.see('.kit-page h1');
}
const groups = (p) => p.js(() => [...document.querySelectorAll('.side-scroll .side-pane')].map((g) => [g.querySelector('.side-pane-h').textContent, ...[...g.querySelectorAll('.pack-name')].map((e) => e.textContent)]));
const states = (p) => p.js(() => [...document.querySelectorAll('.kit-pack')].map((e) => [...e.querySelectorAll('h3, span:not(.grow), button')].map((x) => x.textContent).filter(Boolean)));

export default function ({ group, check }) {
  group('Packs in the side bar', () => {
    check('are in groups with their number, version and what they are for', async (p) => {
      await packs(p);
      assert.deepEqual(await groups(p), [['Installed2', 'forms 0.1.0', 'shop-stack 1.2.0'], ['Library1', 'music 2.0.0'], ['Built In3', 'compose', 'env', 'http']]);
      assert.deepEqual(await p.texts('.pack-about'), ['Finds forms', 'Its code is off until you allow it', 'Reads scores']);
      assert.deepEqual(await p.nameless(), []);
      assert.deepEqual(await p.cutOff(), []);
    });
    check('a group folds and unfolds', async (p) => {
      await packs(p);
      await p.click('.side-pane-h', { nth: 2 });
      assert.equal(await p.attr('.side-pane:last-child .side-pane-h', 'aria-expanded'), 'false');
      assert.equal(await p.count('.pack-name :: http'), 0);
      await p.click('.side-pane-h', { nth: 2 });
      await p.see('.pack-name :: http');
    });
    check('the search finds them by name and by what they are for, and says when there are none', async (p) => {
      await packs(p);
      await p.click('.side-filter input');
      await p.type('score');
      assert.deepEqual(await groups(p), [['Library1', 'music 2.0.0']]);
      await p.fill('.side-filter input', 'finds shop');
      assert.deepEqual(await groups(p), [['Installed1', 'shop-stack 1.2.0']]);
      await p.fill('.side-filter input', 'zebra');
      assert.equal(await p.text('.side-note'), 'No packs found.');
      await p.click('.side-filter button[aria-label="Clear"]');
      assert.equal((await groups(p)).length, 3);
      assert.equal(await p.count('.side-filter button'), 0);
    });
    check('Escape empties the search, as in the packs of a project', async (p) => {
      await packs(p);
      await p.click('.side-filter input');
      await p.type('score');
      await p.press('Escape');
      assert.equal(await p.attr('.side-filter input', '.value'), '');
    });
    check('Clear gives the focus back to the field', async (p) => {
      await packs(p);
      await p.click('.side-filter input');
      await p.type('score');
      await p.click('.side-filter button[aria-label="Clear"]');
      assert.equal(await p.js('document.activeElement === document.querySelector(".side-filter input")'), true);
    });
    check('the search stays when another place is shown for a moment', async (p) => {
      await packs(p);
      await p.click('.side-filter input');
      await p.type('score');
      await p.click('.icon-item[aria-label="Code"]');
      await p.click(PACKS);
      assert.equal(await p.attr('.side-filter input', '.value'), 'score');
    });
    check('while they are read it says so', async (p) => {
      await open(p, { ...BASE, hold: ['packs'] });
      await p.click(PACKS);
      await p.see('.side-note :: Reading the packs…');
      await letGo(p);
      await p.see('.pack-name :: http');
      assert.equal(await p.count('.side-note'), 0);
    });
    check('packs that cannot be read are said, and the note about reading goes away', async (p) => {
      await open(p, { ...BASE, fail: { packs: 'Node.js was not found.', kit_library: 'Node.js was not found.' } });
      await p.click(PACKS);
      await p.see('.notice p :: Node.js was not found.');
      assert.equal(await p.count('.notice'), 1);
      assert.equal(await p.text('.side-note'), 'No packs found.');
    });
    check('what is wrong with a kit on this computer stands above the groups', async (p) => {
      await open(p, { ...BASE, kitProblems: ['The kit "radio" could not be read: kit.json is not JSON.'] });
      await p.click(PACKS);
      assert.equal(await p.text('.side-note.tone-warn'), 'The kit "radio" could not be read: kit.json is not JSON.');
      assert.equal((await groups(p)).length, 3);
    });
    check('a click opens the page of a pack in one tab, a double click keeps it', async (p) => {
      await packs(p);
      await p.click('.pack-name :: http');
      await p.click('.pack-name :: env');
      assert.deepEqual(await tabs(p), ['env']);
      assert.equal(await p.text('.pack-row[aria-current="page"]'), 'env');
      await p.dblclick('.pack-name :: http');
      await p.click('.pack-name :: compose');
      assert.deepEqual(await tabs(p), ['http', 'compose']);
    });
    check('Add takes a kit from the library, and opens its page', async (p) => {
      await packs(p, { hold: ['kit_add'] });
      await p.click('button[aria-label="Add music"]');
      await p.until(() => document.querySelector('button[aria-label="Add music"]')?.disabled, { what: 'the button to be off meanwhile' });
      await letGo(p);
      await p.see('.kit-page h1 :: music 2.0.0');
      assert.deepEqual(await calls(p), [['kit_add', { kit: 'music' }]]);
      assert.deepEqual((await groups(p)).map(([g]) => g), ['Installed3', 'Built In3']);
    });
    check('no to the question of the app adds nothing', async (p) => {
      await packs(p, { no: true });
      await p.click('button[aria-label="Add music"]');
      await waits(p, 100);
      assert.deepEqual((await groups(p)).map(([g]) => g), ['Installed2', 'Library1', 'Built In3']);
      assert.deepEqual(await tabs(p), ['Welcome']);
      assert.equal(await p.attr('button[aria-label="Add music"]', '.disabled'), false);
    });
    check('Add that is refused says why, and can be tried again', async (p) => {
      await packs(p, { fail: { kit_add: 'The kit is not whole.' } });
      await p.click('button[aria-label="Add music"]');
      await p.see('.notice p :: The kit is not whole.');
      assert.equal(await p.attr('button[aria-label="Add music"]', '.disabled'), false);
    });
    check('Update stands at a kit that the library has another version of', async (p) => {
      await packs(p, { library: [MUSIC, { ...PLAIN, version: '0.2.0' }] });
      await p.click('button[aria-label="Update forms"]');
      await p.see('.kit-page h1 :: forms 0.2.0');
      assert.equal(await p.count('button[aria-label="Update forms"]'), 0);
    });
    check('"More Actions..." imports a kit, saves one, and reads the list again', async (p) => {
      await packs(p);
      const more = '.side-title button[aria-label="More Actions..."]';
      await p.click(more);
      assert.deepEqual(await menu(p), ['Import a Kit...', 'Save a Kit from a Folder...', '-', 'Refresh']);
      await tell(p, { builtin: ['http', 'compose', 'env', 'queues'] });
      await p.click('.menu-item :: Refresh');
      await p.see('.pack-name :: queues');
      await p.click(more);
      await p.click('.menu-item :: Save a Kit from a Folder...');
      await p.see('h1 :: Save a Kit');
      await p.click(more);
      await p.click('.menu-item :: Import a Kit...');
      await p.see('h1 :: Import a Kit');
    });
    check('the menu of "More Actions..." is as wide as its rows, and inside the window', async (p) => {
      for (const size of [[1400, 900], [620, 420]]) {
        await p.size(...size);
        await packs(p);
        await p.click('.side-title button[aria-label="More Actions..."]');
        const r = await p.js(() => { const b = document.querySelector('.menu-list').getBoundingClientRect(); return { left: b.left, right: innerWidth - b.right, width: b.width }; });
        assert.ok(r.width > 100 && r.width < 420 && r.left >= 0 && r.right >= 0, `${size[0]} px: ${JSON.stringify(r)}`);
        await p.press('Escape');
      }
    });
    check('a long list and long names: it scrolls, and the buttons stay in sight', async (p) => {
      const many = Array.from({ length: 60 }, (_, i) => ({ ...MUSIC, name: `music-with-a-very-long-name-that-goes-on-and-on-${i}` }));
      await packs(p, { library: many });
      assert.equal(await p.js(() => { const b = document.querySelector('.pack-line .primary').getBoundingClientRect(); return b.right <= document.querySelector('.side-bar').getBoundingClientRect().right && b.width > 20; }), true);
      await p.wheel('.side-scroll', 20_000);
      assert.equal(await p.js(() => { const e = document.querySelector('.side-scroll'); return Math.abs(e.scrollTop + e.clientHeight - e.scrollHeight) < 2; }), true);
      await p.see('.pack-name :: http');
    });
    check('in a narrow window it lies over the page, and a click beside it closes it', async (p) => {
      await open(p, BASE);
      await p.size(620, 900);
      assert.equal(await p.count('.side-bar'), 0);
      await p.click(PACKS);
      await p.see('.side-bar.over .pack-name :: forms 0.1.0');
      await p.click('.pack-name :: forms 0.1.0');
      await p.see('.kit-page h1 :: forms 0.1.0');
      assert.equal(await p.count('.side-bar'), 0);
      await p.click(PACKS);
      await p.click('.side-behind', { dx: 150 });
      assert.equal(await p.count('.side-bar'), 0);
    });
  });

  group('The page of a kit', () => {
    check('says what is in it, what its packs may do, and the settings it changes', async (p) => {
      await pack(p, 'shop-stack 1.2.0');
      assert.equal(await p.text('.kit-page h1'), 'shop-stack 1.2.0');
      assert.equal(await p.text('.kit-head p'), 'Finds the pages and jobs of a shop');
      assert.deepEqual(await states(p), [['shop-pages', 'Rules only. On'], ['shop-jobs', 'Has code. It is off until you allow it', 'Show Code', 'Allow Code...']]);
      assert.deepEqual(await p.texts('.kit-page h2'), ['Packs', 'Settings It Changes']);
      assert.deepEqual(JSON.parse(await p.text('.kit-code')), STACK.settings);
      assert.deepEqual(await p.cutOff(), []);
      assert.deepEqual(await p.nameless(), []);
    });
    check('Show Code and Hide Code: the code can be read before it is allowed', async (p) => {
      await pack(p, 'shop-stack 1.2.0');
      await p.click('.kit-pack button :: Show Code');
      assert.match(await p.text('.kit-pack .kit-code'), /name: 'shop-jobs'/);
      await p.click('.kit-pack button :: Hide Code');
      assert.equal(await p.count('.kit-pack .kit-code'), 0);
    });
    check('signs in the code that cannot be seen are written out', async (p) => {
      const sly = { ...STACK, packs: [code('shop-jobs', { source: 'let a‮ = 1;​' })] };
      await pack(p, 'shop-stack 1.2.0', { kits: [sly] });
      await p.click('.kit-pack button :: Show Code');
      assert.equal(await p.text('.kit-pack .kit-code'), 'let a\\u202e = 1;\\u200b');
    });
    check('code that cannot be read is said, and the button stays "Show Code"', async (p) => {
      await pack(p, 'shop-stack 1.2.0', { fail: { kit_show: 'The kit was changed on the disk.' } });
      await p.click('.kit-pack button :: Show Code');
      await p.see('.notice p :: The kit was changed on the disk.');
      await p.see('.kit-pack button :: Show Code');
    });
    check('long code scrolls in its own box', async (p) => {
      const long = { ...STACK, packs: [code('shop-jobs', { source: Array.from({ length: 400 }, (_, i) => `const line${i} = '${'x'.repeat(200)}';`).join('\n') })] };
      await pack(p, 'shop-stack 1.2.0', { kits: [long] });
      await p.click('.kit-pack button :: Show Code');
      await p.wheel('.kit-pack .kit-code', 30_000);
      assert.equal(await p.js(() => { const e = document.querySelector('.kit-pack .kit-code'); return e.scrollTop > 0 && Math.abs(e.scrollTop + e.clientHeight - e.scrollHeight) < 2; }), true);
      assert.equal(await p.js(() => { const page = document.querySelector('.page:not(.hidden)'); return page.scrollWidth <= page.clientWidth; }), true);
    });
    check('Allow Code... asks the app with the code that was shown, and Switch Off takes it back', async (p) => {
      await pack(p, 'shop-stack 1.2.0');
      await p.click('.kit-pack button :: Allow Code...');
      await p.see('.kit-pack button :: Switch Off');
      assert.deepEqual(await calls(p), [['kit_trust', { kit: 'shop-stack', pack: 'shop-jobs', sha256: 'ab12' }]]);
      assert.deepEqual((await states(p))[1], ['shop-jobs', 'Has code. Allowed', 'Show Code', 'Switch Off']);
      assert.equal(await p.count('.pack-about :: Its code is off until you allow it'), 0);
      await p.click('.kit-pack button :: Switch Off');
      await p.see('.kit-pack button :: Allow Code...');
      assert.deepEqual((await calls(p)).at(-1), ['kit_untrust', { kit: 'shop-stack', pack: 'shop-jobs' }]);
    });
    check('no to the question of the app leaves the code off', async (p) => {
      await pack(p, 'shop-stack 1.2.0', { no: true });
      await p.click('.kit-pack button :: Allow Code...');
      await waits(p, 100);
      assert.equal((await states(p))[1][1], 'Has code. It is off until you allow it');
    });
    check('says of each pack when it is not loaded', async (p) => {
      await pack(p, 'shop-stack 1.2.0', { kits: [{ ...STACK, packs: [rules('shop-pages', { active: false }), code('shop-jobs', { trusted: true })] }] });
      assert.deepEqual((await states(p)).map((s) => s[1]), ['Rules only. Not loaded', 'Has code. Allowed, but not loaded']);
    });
    check('Remove... takes it away, and its page says that it is gone', async (p) => {
      await pack(p, 'forms 0.1.0');
      await p.click('.kit-page button :: Remove...');
      await p.gone('.pack-name :: forms 0.1.0');
      assert.deepEqual(await calls(p), [['kit_remove', { kit: 'forms' }]]);
      assert.equal(await p.count('.kit-page button'), 0);
      assert.equal(await p.text('.kit-head p'), 'This kit is not on this computer any more.');
    });
    check('no to Remove... leaves it', async (p) => {
      await pack(p, 'forms 0.1.0', { no: true });
      await p.click('.kit-page button :: Remove...');
      await waits(p, 100);
      assert.equal(await p.text('.kit-page h1'), 'forms 0.1.0');
      await p.see('.kit-page button :: Remove...');
    });
    check('of the library: what is in it, and Add', async (p) => {
      await pack(p, 'music 2.0.0');
      assert.deepEqual(await p.texts('.kit-page button'), ['Add']);
      assert.equal(await p.text('.kit-page .way-buttons .dim'), 'Adding it does not run it: you allow its code after that.');
      assert.deepEqual(await states(p), [['scores', 'Has code'], ['notes', 'Rules only']]);
      await p.click('.kit-page button :: Add');
      await p.see('.kit-page button :: Allow Code...');
      assert.deepEqual(await tabs(p), ['music']);
    });
    check('with a newer version in the library has Update...', async (p) => {
      await pack(p, 'forms 0.1.0', { library: [{ ...PLAIN, version: '0.2.0' }] });
      assert.deepEqual(await p.texts('.kit-page .way-buttons button'), ['Update...', 'Remove...']);
      await p.click('.kit-page button :: Update...');
      await p.see('.kit-page h1 :: forms 0.2.0');
      assert.deepEqual(await p.texts('.kit-page .way-buttons button'), ['Remove...']);
    });
    check('of a pack that comes with lay says so', async (p) => {
      await pack(p, 'http');
      assert.equal(await p.text('.kit-head p'), 'A pack that is part of lay. It is always on, and used in every folder it fits.');
      assert.equal(await p.count('.kit-page button'), 0);
    });
    check('in a narrow and low window everything can be read', async (p) => {
      const long = { ...STACK, description: 'Finds the pages and jobs of a shop. '.repeat(6), packs: [code('shop-jobs'), rules('a-pack-with-a-very-long-name-that-goes-on-and-on-and-on-and-on')] };
      await pack(p, 'shop-stack 1.2.0', { kits: [long] });
      await p.click('.kit-pack button :: Show Code');
      for (const [w, h] of [[620, 900], [1400, 420], [400, 270]]) {
        await p.size(w, h);
        assert.deepEqual(await outOfReach(p), [], `${w}x${h}`);
        assert.deepEqual(await p.cutOff('.pages'), [], `${w}x${h}`);
        assert.equal(await p.js(() => { const page = document.querySelector('.page:not(.hidden)'); return page.scrollWidth <= page.clientWidth; }), true, `${w}x${h}`);
        await p.click('.kit-pack button :: Allow Code...', { button: 'middle' });
      }
    });
  });

  group('Import a kit', () => {
    const NEW = { name: 'radio', version: '3.1.0', description: 'Reads radio plans', packs: [rules('plans'), code('waves')], settings: { exclude: ['noise/**'] } };
    const importing = async (p, more = {}) => {
      await open(p, { ...BASE, preview: { kit: NEW, replaces: false }, ...more });
      await p.click('.wel-start .text-link :: Import a Kit of Packs...');
    };
    check('asks for the file at once, and shows what is in it before anything is added', async (p) => {
      await importing(p);
      await p.see('h1 :: radio 3.1.0');
      assert.deepEqual(await calls(p), [['kit_preview']]);
      assert.deepEqual(await p.texts('.kit-page button'), ['Import', 'Choose Another File...']);
      assert.deepEqual(await p.texts('.kit-page summary'), ['plans: rules only', 'waves: JavaScript code. It stays off until you allow it.', 'Settings it changes']);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.kit-page details')].map((d) => d.open)), [false, true, true]);
      await p.click('.kit-page summary :: plans: rules only');
      await p.see('.kit-page details[open] .kit-code');
      assert.equal(await p.count('.kit-page details[open]'), 3);
    });
    check('Import adds it, and its page takes the place of this one', async (p) => {
      await importing(p);
      await p.click('.kit-page button :: Import');
      await p.see('.kit-page button :: Allow Code...');
      assert.deepEqual(await tabs(p), ['radio']);
      await p.see('.pack-name :: radio 3.1.0');
    });
    check('no to the question of the app adds nothing', async (p) => {
      await importing(p);
      await p.see('h1 :: radio 3.1.0');
      await tell(p, { no: true });
      await p.click('.kit-page button :: Import');
      await waits(p, 100);
      assert.deepEqual(await tabs(p), ['Import a Kit']);
      assert.equal(await p.count('.pack-name :: radio 3.1.0'), 0);
    });
    check('Import that is refused says why, and the page stays', async (p) => {
      await importing(p, { fail: { kit_import: 'The file was changed after you looked at it.' } });
      await p.click('.kit-page button :: Import');
      await p.see('.notice p :: The file was changed after you looked at it.');
      assert.deepEqual(await tabs(p), ['Import a Kit']);
    });
    check('says when it takes the place of a kit with the same name', async (p) => {
      await importing(p, { preview: { kit: { ...PLAIN, version: '0.3.0' }, replaces: true } });
      assert.equal(await p.text('.kit-page p.tone-warn'), 'This replaces the kit you already have with the same name.');
    });
    check('no file chosen: the page says what a kit is, and asks again', async (p) => {
      await importing(p, { no: true });
      await p.see('h1 :: Import a Kit');
      assert.equal(await p.text('.kit-head p'), 'A pack teaches lay a framework or a language. A kit is one file with packs, made to be shared. You see what is in it before anything is added.');
      await tell(p, { no: false });
      await p.click('.kit-page button :: Choose a File...');
      await p.see('h1 :: radio 3.1.0');
    });
    check('a file that is no kit is refused with the reason', async (p) => {
      await importing(p, { fail: { kit_preview: 'This file is not a kit.' } });
      await p.see('.notice p :: This file is not a kit.');
      await p.see('.kit-page button :: Choose a File...');
    });
    check('"Choose Another File..." shows the other one; none chosen leaves nothing to import', async (p) => {
      await importing(p);
      await p.see('h1 :: radio 3.1.0');
      await tell(p, { preview: { kit: { ...NEW, name: 'sonar' }, replaces: false } });
      await p.click('.kit-page button :: Choose Another File...');
      await p.see('h1 :: sonar 3.1.0');
      await tell(p, { no: true });
      await p.click('.kit-page button :: Choose Another File...');
      await p.see('.kit-page button :: Choose a File...');
    });
    check('"Import a Kit..." once more, while its page is open, asks for a file again', async (p) => {
      await importing(p);
      await p.see('h1 :: radio 3.1.0');
      await p.click('.side-title button[aria-label="More Actions..."]');
      await p.click('.menu-item :: Import a Kit...');
      await waits(p, 100);
      assert.equal((await calls(p)).filter(([c]) => c === 'kit_preview').length, 2);
    });
    check('long code in a kit scrolls, and the page has room for it when it is narrow', async (p) => {
      const long = { ...NEW, packs: [code('waves', { source: Array.from({ length: 300 }, (_, i) => `const wave${i} = '${'~'.repeat(200)}';`).join('\n') })] };
      await importing(p, { preview: { kit: long, replaces: true } });
      await p.see('.kit-code');
      for (const [w, h] of [[620, 900], [1400, 420], [400, 270]]) {
        await p.size(w, h);
        assert.deepEqual(await outOfReach(p), [], `${w}x${h}`);
        assert.equal(await p.js(() => { const page = document.querySelector('.page:not(.hidden)'); return page.scrollWidth <= page.clientWidth; }), true, `${w}x${h}`);
      }
    });
  });

  group('Save a kit', () => {
    const saving = async (p, more = {}) => {
      await packs(p, { projects: [SHOP, BOOKING, BLOG], saves: 'C:\\work\\shop-stack.kit.json', ...more });
      await p.click('.side-title button[aria-label="More Actions..."]');
      await p.click('.menu-item :: Save a Kit from a Folder...');
      await p.see('h1 :: Save a Kit');
    };
    const NAME = '.kit-form input[type=text]';
    check('has the folders, a name and the choice to take the settings along', async (p) => {
      await saving(p);
      assert.equal(await p.text('.kit-head p'), "Makes one file of the packs in a folder's lay-packs, to share them.");
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.kit-form option')].map((o) => o.textContent)), ['shop (C:\\work\\shop)', 'booking (C:\\work\\booking)', 'blog (C:\\work\\blog)']);
      assert.equal(await p.attr(NAME, 'placeholder'), 'my-stack');
      assert.equal(await p.attr('.kit-form button', '.disabled'), true);
      assert.deepEqual(await p.nameless(), []);
      assert.deepEqual(await p.cutOff(), []);
    });
    check('Save... makes the file of the chosen folder, and says where it is', async (p) => {
      await saving(p);
      await p.js(() => { const s = document.querySelector('.kit-form select'); s.value = 'C:\\work\\blog'; s.dispatchEvent(new Event('change', { bubbles: true })); });
      await p.click(NAME);
      await p.type('  blog-stack ');
      await p.click('.kit-check');
      await p.click('.kit-form button :: Save...');
      await p.see('.kit-form [role=status] :: Saved C:\\work\\shop-stack.kit.json');
      assert.deepEqual(await calls(p), [['kit_export', { folder: BLOG.folder, name: 'blog-stack', settings: true }]]);
    });
    check('Enter in the name saves too', async (p) => {
      await saving(p);
      await p.click(NAME);
      await p.type('shop-stack');
      await p.press('Enter');
      await p.see('.kit-form [role=status] :: Saved C:\\work\\shop-stack.kit.json');
      assert.deepEqual(await calls(p), [['kit_export', { folder: SHOP.folder, name: 'shop-stack', settings: false }]]);
    });
    check('a name of only spaces cannot be saved', async (p) => {
      await saving(p);
      await p.click(NAME);
      await p.type('   ');
      assert.equal(await p.attr('.kit-form button', '.disabled'), true);
      await p.press('Enter');
      assert.deepEqual(await calls(p), []);
    });
    check('a name that is not allowed is said, and "Saved" of the time before is gone', async (p) => {
      await saving(p);
      await p.click(NAME);
      await p.type('shop');
      await p.press('Enter');
      await p.see('.kit-form [role=status] :: Saved C:\\work\\shop-stack.kit.json');
      await tell(p, { fail: { kit_export: 'A name is small letters, numbers and dashes, for example my-stack.' } });
      await p.fill(NAME, 'My Stack!');
      await p.press('Enter');
      await p.see('.notice p :: A name is small letters, numbers and dashes, for example my-stack.');
      assert.equal(await p.text('.kit-form [role=status]') || '', '');
    });
    check('without a folder that was opened before it says what to do', async (p) => {
      await saving(p, { projects: [] });
      assert.equal(await p.text('.kit-page > p'), 'Open a folder first: a kit is made of the packs in one.');
      assert.equal(await p.count('.kit-form'), 0);
    });
    check('a folder that is not there any more is not offered', async (p) => {
      await saving(p, { projects: [MUSEUM, SHOP] });
      await waits(p, 100);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.kit-form option')].map((o) => o.value)), [SHOP.folder]);
    });
    check('what was typed is still there after a look at another page', async (p) => {
      await saving(p);
      await p.click(NAME);
      await p.type('shop-stack');
      await p.click('.pack-name :: http');
      await p.press('Alt+ArrowLeft');
      await p.see('h1 :: Save a Kit');
      assert.equal(await p.attr(NAME, '.value'), 'shop-stack');
    });
    check('in a narrow window the form fits', async (p) => {
      await saving(p, { projects: [{ folder: `C:\\work\\${'a-very-long-folder-name-'.repeat(6)}end`, config: null }] });
      for (const [w, h] of [[620, 900], [400, 270]]) {
        await p.size(w, h);
        assert.equal(await p.js(() => { const page = document.querySelector('.page:not(.hidden)'); return page.scrollWidth <= page.clientWidth; }), true, `${w}`);
        assert.deepEqual(await outOfReach(p), []);
      }
    });
  });

  group('Connect AI', () => {
    const AI = '.icon-item[aria-label="Connect AI"]';
    check('has the line for Claude Code and the text for other tools, and each can be copied', async (p) => {
      await holdCopied(p);
      await open(p, BASE);
      await p.click(AI);
      await p.see('.copy-box pre');
      assert.deepEqual(await p.texts('.text-page h2'), ['Claude Code', 'Other tools', 'Skill']);
      const texts = await p.texts('.copy-box pre');
      assert.equal(texts[0], 'claude mcp add lay -- lay mcp');
      assert.equal(JSON.parse(texts[1]).lay.command, 'lay');
      for (const at of [0, 1]) {
        await p.click('.copy-box button', { nth: at });
        await p.until((at) => document.querySelectorAll('.copy-box button')[at].textContent === 'Copied', { args: [at], what: '"Copied" on the button' });
        assert.equal(await p.copied(), texts[at]);
      }
      await timeIsUp(p, 2);
      await p.until(() => [...document.querySelectorAll('.copy-box button')].every((b) => b.textContent === 'Copy'));
      assert.deepEqual(await p.nameless(), []);
      assert.deepEqual(await p.cutOff(), []);
    });
    check('the icon is marked while its page is open', async (p) => {
      await open(p, BASE);
      await p.click(AI);
      assert.equal(await p.attr(AI, 'aria-current'), 'page');
    });
    check('"Save the Skill File..." says where it is; no leaves the page as it was', async (p) => {
      await open(p, { ...BASE, no: true, saves: 'C:\\Users\\me\\.claude\\skills\\lay\\SKILL.md' });
      await p.click(AI);
      await p.click('.text-page button :: Save the Skill File...');
      assert.equal((await p.js('document.querySelector(".text-page [role=status]").textContent')), '');
      await tell(p, { no: false });
      await p.click('.text-page button :: Save the Skill File...');
      await p.see('.text-page [role=status] :: Saved C:\\Users\\me\\.claude\\skills\\lay\\SKILL.md');
    });
    check('a file that cannot be saved is said', async (p) => {
      await open(p, { ...BASE, fail: { save_skill: 'The file could not be written.' } });
      await p.click(AI);
      await p.click('.text-page button :: Save the Skill File...');
      await p.see('.notice p :: The file could not be written.');
    });
    check('when the lines cannot be made the page says so in their place', async (p) => {
      await open(p, { ...BASE, fail: { ai_setup: 'Node.js was not found.' } });
      await p.click(AI);
      await p.see('.notice p :: Node.js was not found.');
      assert.ok((await p.texts('.text-page h2')).includes('Claude Code'));
    });
    check('a long line can be read whole, also in a narrow and low window', async (p) => {
      const command = `claude mcp add lay -- "C:\\Program Files\\lay\\${'deep\\'.repeat(20)}node.exe" cli.js mcp`;
      await open(p, { ...BASE, ai: { command, json: `{\n  "lay": ${JSON.stringify({ command })}\n}` } });
      await p.click(AI);
      await p.see('.copy-box pre');
      for (const [w, h] of [[1400, 900], [620, 900], [400, 270]]) {
        await p.size(w, h);
        assert.equal(await p.js(() => [...document.querySelectorAll('.copy-box pre')].every((e) => e.scrollWidth <= e.clientWidth + 1 || ['auto', 'scroll'].includes(getComputedStyle(e).overflowX))), true, `${w}`);
        assert.equal(await p.js(() => { const page = document.querySelector('.page:not(.hidden)'); return page.scrollWidth <= page.clientWidth; }), true, `${w}`);
        assert.deepEqual(await outOfReach(p), []);
      }
    });
  });

  group('What went wrong, at the bottom right', () => {
    const wrong = { ...BASE, fail: { kit_show: 'The code could not be read.', kit_remove: 'It is in use.\nClose the other window first.' } };
    check('each stays until its x is clicked', async (p) => {
      await pack(p, 'shop-stack 1.2.0', wrong);
      await p.click('.kit-pack button :: Show Code');
      await p.click('.kit-page button :: Remove...');
      assert.deepEqual(await p.texts('.notice p'), ['It is in use.\nClose the other window first.', 'The code could not be read.'], 'the newest first');
      await p.click('.notice button[aria-label="Clear Notification"]');
      assert.deepEqual(await p.texts('.notice p'), ['The code could not be read.']);
      await p.click('.notice button[aria-label="Clear Notification"]');
      assert.equal(await p.count('.notice'), 0);
    });
    check('the same thing twice is said once, and again after it was closed', async (p) => {
      await pack(p, 'shop-stack 1.2.0', wrong);
      await p.click('.kit-pack button :: Show Code');
      await p.click('.kit-pack button :: Show Code');
      assert.equal(await p.count('.notice'), 1);
      await p.click('.notice button');
      await p.click('.kit-pack button :: Show Code');
      assert.equal(await p.count('.notice'), 1);
    });
    check('a long one scrolls and stays in the window, above the status bar', async (p) => {
      const text = Array.from({ length: 60 }, (_, i) => `line ${i + 1} ${'long '.repeat(20)}`).join('\n');
      await pack(p, 'shop-stack 1.2.0', { fail: { kit_show: text } });
      await p.click('.kit-pack button :: Show Code');
      for (const [w, h] of [[1400, 900], [620, 900], [400, 270]]) {
        await p.size(w, h);
        assert.equal(await p.js(() => { const n = document.querySelector('.notice').getBoundingClientRect(); return n.left >= 0 && n.right <= innerWidth && n.top >= 0 && n.bottom <= document.querySelector('.status-bar').getBoundingClientRect().top; }), true, `${w}x${h}`);
      }
      await p.wheel('.notice p', 20_000);
      assert.equal(await p.js(() => { const e = document.querySelector('.notice p'); return e.scrollTop > 0 && Math.abs(e.scrollTop + e.clientHeight - e.scrollHeight) < 2; }), true);
      await p.click('.notice button');
      assert.equal(await p.count('.notice'), 0);
    });
    check('many at once can all be reached and closed', async (p) => {
      await pack(p, 'shop-stack 1.2.0');
      for (let i = 0; i < 14; i++) {
        await tell(p, { fail: { kit_show: `Number ${i + 1} went wrong.` } });
        await p.click('.kit-pack button :: Show Code', { covered: true });
      }
      await p.size(620, 420);
      const top = await p.js(() => document.querySelector('.notice').getBoundingClientRect().top);
      assert.ok(top >= 0, `the first one starts at ${Math.round(top)}, above the window`);
    });
  });

  group('A folder dropped on the window', () => {
    check('while it is held over the window it says what will happen', async (p) => {
      await open(p, BASE);
      await happens(p, 'tauri://drag-enter', { paths: ['C:\\work\\shop'] });
      assert.equal(await p.text('.drop-here'), 'Drop a folder to open it');
      await happens(p, 'tauri://drag-leave');
      assert.equal(await p.count('.drop-here'), 0);
    });
    check('dropped, it goes away, and the folder is on its way', async (p) => {
      await open(p, BASE);
      await happens(p, 'tauri://drag-enter', { paths: ['C:\\work\\shop'] });
      await happens(p, 'tauri://drag-drop', { paths: ['C:\\work\\shop'] });
      assert.equal(await p.count('.drop-here'), 0);
      await tell(p, { status: { state: 'scanning', project: { folder: 'C:\\work\\shop', config: null }, seconds: 0, log: [], error: null } });
      await p.see('h1 :: Opening shop');
      assert.deepEqual(asked(p), []);
    });
    check('a file that is dropped is answered: only folders can be opened', async (p) => {
      await open(p, BASE);
      await happens(p, 'tauri://drag-enter', { paths: ['C:\\work\\photo.png'] });
      await happens(p, 'tauri://drag-drop', { paths: ['C:\\work\\photo.png'] });
      // the app looks at what was dropped, and answers: dropped() in screen.rs
      await happens(p, 'say', 'Only a folder can be opened here.');
      await p.see('.notice p :: Only a folder can be opened here.');
      assert.equal(await p.count('.drop-here'), 0);
    });
  });
}
