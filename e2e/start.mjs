/**
 * lay's own window without a folder: the Welcome page, a folder on its way, and one that could not be opened. The app
 * around the page is played here: it answers as desktop/src-tauri/src does, and keeps what it was asked.
 * LAY_START: another build of that page than desktop/out/start.
 */
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { ROOT } from './lib/start.mjs';

export const title = "lay's own window: Welcome, and opening a folder";

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

/** The page is a few files that come with the app. */
export async function start() {
  const files = path.resolve(process.env.LAY_START || path.join(ROOT, 'desktop', 'out', 'start'));
  if (!existsSync(path.join(files, 'index.html'))) throw new Error(`There is no start page in ${files}: npm run build:ui makes it`);
  const server = createServer((ask, answer) => {
    const { pathname } = new URL(ask.url, 'http://localhost');
    const file = path.join(files, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
    if (pathname === '/favicon.ico') return answer.writeHead(204).end();
    if (!file.startsWith(files) || !existsSync(file)) return answer.writeHead(404).end();
    answer.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(answer);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    stop: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  };
}

/**
 * Runs in the page before its own code. `fail`: what a command is refused with. `slow`: how long one takes.
 * `hold`: the commands without an answer until `letGo`. `no`: the person closes every dialog of the app without a yes.
 */
function playApp(given) {
  const idle = { state: 'idle', project: null, seconds: 0, log: [], error: null };
  const app = { calls: [], on: {}, fail: {}, slow: {}, hold: [], held: [], no: false, status: idle, projects: [], kits: [], library: [], builtin: [], kitProblems: [], config: null, preview: null, saves: null, ...given };
  window.__app = app;
  const told = (more = {}) => (window.layDesktop = { bare: true, maximized: false, ...window.layDesktop, ...more, recent: app.projects.map((p) => p.folder) });
  told(given.window);
  const library = () => app.library.map((k) => { const mine = app.kits.find((x) => x.name === k.name); return { ...k, state: !mine ? 'not-added' : mine.version === k.version ? 'added' : 'differs' }; });
  const put = (kit) => (app.kits = [...app.kits.filter((k) => k.name !== kit.name), kit]);
  const packOf = ({ kit, pack }) => app.kits.find((k) => k.name === kit).packs.find((p) => p.name === pack);
  const answers = {
    status: () => app.status,
    recent: () => app.projects.map(({ folder, config }) => ({ folder, config: config ?? null })),
    projects: () => app.projects,
    forget: ({ folder }) => {
      app.projects = app.projects.filter((p) => p.folder !== folder);
      told();
      window.dispatchEvent(new Event('lay-desktop'));
      return null;
    },
    open: ({ project }) => ((app.status = app.opens ?? { ...idle, state: 'scanning', project }), null),
    cancel: () => ((app.status = { ...app.status, state: 'idle', seconds: 0, error: null }), null),
    pick_config: () => app.config,
    packs: () => ({ kits: app.kits, builtin: app.builtin, problems: app.kitProblems }),
    kit_library: () => ({ kits: library() }),
    kit_add: ({ kit }) => (app.no ? null : (put({ ...app.library.find((k) => k.name === kit) }), { added: kit })),
    kit_remove: ({ kit }) => (app.no || (app.kits = app.kits.filter((k) => k.name !== kit)), null),
    kit_trust: (a) => (app.no || Object.assign(packOf(a), { trusted: true, active: true }), null),
    kit_untrust: (a) => (Object.assign(packOf(a), { trusted: false, active: false }), null),
    kit_show: ({ kit }) => ({ kit: app.kits.find((k) => k.name === kit) }),
    kit_preview: () => (app.no ? null : app.preview),
    kit_import: () => (app.no ? null : (put(app.preview.kit), { imported: app.preview.kit.name })),
    kit_export: () => (app.no ? null : app.saves),
    ai_setup: () => app.ai ?? { command: 'claude mcp add lay -- lay mcp', json: '{\n  "lay": {\n    "command": "lay",\n    "args": ["mcp"]\n  }\n}' },
    save_skill: () => (app.no ? null : app.saves),
  };
  window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        if (command !== 'status') app.calls.push(args ? [command, args] : [command]);
        if (app.slow[command]) await new Promise((done) => setTimeout(done, app.slow[command]));
        if (app.hold.includes(command)) await new Promise((go) => app.held.push(go));
        if (app.fail[command]) throw app.fail[command];
        if (!answers[command]) throw `Command ${command} not found`;
        return structuredClone(answers[command](args ?? {}));
      },
    },
    event: { listen: async (name, on) => ((app.on[name] ??= []).push(on), () => {}) },
  };
}

/** Opens the page in an app that knows what is given. */
export async function open(p, given = {}, rest = '') {
  await p.before(`(${playApp})(${JSON.stringify(given)})`);
  await p.goto(rest || '/');
}
/** Changes what the app is: `{ status: … }`. */
export const tell = (p, more) => p.js((more) => void Object.assign(window.__app, more), more);
/** The app answers what it held back, once it was asked, and holds nothing more. */
export async function letGo(p) {
  await p.until(() => window.__app.held.length, { what: 'the question that the app holds back' });
  await p.js(() => { window.__app.hold = []; window.__app.held.splice(0).forEach((go) => go()); });
}
/** What it was asked, without the questions that only read. */
const READS = ['recent', 'projects', 'packs', 'kit_library', 'ai_setup'];
export const calls = async (p) => (await p.js('window.__app.calls')).filter(([command]) => !READS.includes(command));
/** What the page asked by its address, without what it saves. */
export const asked = (p) => p.asked.filter((a) => !a.startsWith('lay:keep'));
/** Something the window says to the page. */
export const happens = (p, name, payload = {}) => p.js((name, payload) => window.__app.on[name].forEach((on) => on({ payload })), name, payload);
export const tabs = (p) => p.texts('.page-tab');

const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const dots = { nodes: [{ x: 0, y: 0, app: true, bad: false }, { x: 1, y: 0.5, app: false, bad: true }, { x: 0.5, y: 1, app: false, bad: false }], links: [[0, 1], [0, 2]] };
export const SHOP = { folder: 'C:\\work\\shop', config: null, scannedAt: ago(3), counts: { nodes: 1240, links: 1, errors: 1, warnings: 4 }, thumb: dots };
export const BOOKING = { folder: 'C:\\work\\booking', config: 'C:\\work\\booking.lay.json', scannedAt: ago(50), counts: { nodes: 1, links: 3, errors: 0, warnings: 2 }, thumb: dots };
export const BLOG = { folder: 'C:\\work\\blog', config: null, get scannedAt() { return ago(0); }, counts: { nodes: 9, links: 8, errors: 0, warnings: 0 }, thumb: dots };
export const MUSEUM = { folder: 'D:\\old\\museum', config: null, missing: true };
export const RECENT = [SHOP, BOOKING, BLOG, MUSEUM];
const MANY = [...RECENT, ...['wiki', 'radio', 'garden', 'library'].map((name) => ({ folder: `C:\\work\\${name}`, config: null, scannedAt: ago(200), counts: { nodes: 2, links: 1, errors: 0, warnings: 0 } }))];
const LONG = { folder: `C:\\work\\${'a-very-long-folder-name-'.repeat(6)}end`, config: null, scannedAt: ago(1), counts: { nodes: 1_000_000, links: 2_000_000, errors: 12_345, warnings: 0 }, thumb: dots };

const LOG = ['discovering programs', 'building 2 programs', 'extracted facts', 'scanned in 4 s'];
export const scanning = (lines = 0, more = {}) => ({ state: 'scanning', project: { folder: SHOP.folder, config: null }, seconds: 3, log: LOG.slice(0, lines), error: null, ...more });
export const failed = (error = 'That folder does not exist: C:\\work\\shop', more = {}) => ({ state: 'idle', project: { folder: SHOP.folder, config: null }, seconds: 0, log: [], error, ...more });
const STAGES = ['Finding files', 'Reading code', 'Finding connections', 'Building the map', 'Opening the map'];

export const waits = (p, ms) => p.js((ms) => new Promise((done) => setTimeout(done, ms)), ms);

/** "Copied" stays until `timeIsUp`: the 1500 ms that it has do not go by while a line looks at it. */
export const holdCopied = (p) =>
  p.before(`{
    const [set, clear] = [setTimeout, clearTimeout].map((f) => f.bind(window));
    const held = (window.__held = new Map());
    let n = 1e9;
    window.setTimeout = (run, ms, ...more) => (ms === 1500 ? (held.set(++n, run), n) : set(run, ms, ...more));
    window.clearTimeout = (id) => void (held.delete(id) || clear(id));
  }`);
/** Ends the time of so many of them, once all of those have begun. */
export async function timeIsUp(p, many = 1) {
  await p.until((many) => window.__held.size === many, { args: [many], what: `the time of ${many} "Copied" to begin` });
  await p.js(() => { const due = [...window.__held.values()]; window.__held.clear(); due.forEach((run) => run()); });
}

/** Is it in the window, whole? */
export const inWindow = (p, css) =>
  p.js((css) => {
    const r = document.querySelector(css).getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }, css);
/** The texts of the open page that lie above or left of where it can be scrolled to. */
export const outOfReach = (p) =>
  p.js(() => {
    const page = [...document.querySelectorAll('.page')].find((e) => e.getClientRects().length);
    page.scrollTo(0, 0);
    const at = page.getBoundingClientRect();
    const texts = [...page.querySelectorAll('*')].filter((e) => !e.closest('.sr') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
    return texts.filter((e) => { const r = e.getBoundingClientRect(); return r.height && (r.top < at.top - 1 || r.left < at.left - 1); }).map((e) => e.textContent.trim().slice(0, 40));
  });
/** The rows of the menu that is open: "Copy Path", "Open off". */
export const menu = (p) => p.js(() => [...[...document.querySelectorAll('.menu-list')].at(-1).children].map((e) => (e.matches('.menu-rule') ? '-' : `${e.querySelector('.menu-item span:not(.menu-check), .menu-text')?.textContent ?? e.textContent}`.trim() + (e.querySelector('[aria-disabled]') ? ' off' : ''))));

export default function ({ group, check }) {
  group('Welcome', () => {
    check('comes when the window opens, with the ways to start, the folders opened before and the last scans', async (p) => {
      await open(p, { projects: RECENT });
      await p.see('.wel-card b :: shop');
      assert.deepEqual(await tabs(p), ['Welcome']);
      assert.equal(await p.text('.welcome h1'), 'lay');
      assert.equal(await p.text('.welcome header p'), 'See how your apps and code connect');
      assert.deepEqual(await p.texts('.welcome h2'), ['Start', 'Recent', 'Last Scans', 'Get to Know lay']);
      assert.deepEqual(await p.texts('.wel-start .text-link'), ['Open Folder...', 'Open Folder with a Settings File...', 'Import a Kit of Packs...', 'Connect an AI Assistant...']);
      assert.deepEqual(await p.nameless(), []);
      assert.deepEqual(await p.cutOff(), []);
    });
    check('"Open Folder..." and "Open Folder with a Settings File..." ask the app for a folder', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-start .text-link :: Open Folder...');
      await p.click('.wel-start .text-link :: Open Folder with a Settings File...');
      assert.deepEqual(asked(p), ['lay:open', 'lay:open-with']);
    });
    check('"Import a Kit of Packs..." opens its page, with the packs in the side bar', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-start .text-link :: Import a Kit of Packs...');
      await p.see('h1 :: Import a Kit');
      await p.see('.side-title :: Packs');
      assert.deepEqual(await tabs(p), ['Import a Kit']);
    });
    check('"Connect an AI Assistant..." opens its page in the same tab, or beside Welcome when that is kept', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-start .text-link :: Connect an AI Assistant...');
      await p.see('h1 :: Connect AI');
      assert.deepEqual(await tabs(p), ['Connect AI']);
      await p.press('Alt+ArrowLeft');
      await p.dblclick('.page-tab :: Welcome');
      await p.click('.wel-start .text-link :: Connect an AI Assistant...');
      assert.deepEqual(await tabs(p), ['Welcome', 'Connect AI']);
    });
    check('a folder opened before has its name, where it is, and on hover what the last scan found', async (p) => {
      await open(p, { projects: RECENT });
      await p.see('.wel-path :: The folder is not there');
      assert.deepEqual(await p.texts('.wel-recent .text-link'), ['shop', 'booking', 'blog', 'museum']);
      assert.deepEqual(await p.texts('.wel-path'), ['C:\\work', 'C:\\work', 'C:\\work', 'The folder is not there']);
      assert.equal(await p.attr('.wel-recent .text-link :: shop', 'title'), 'C:\\work\\shop\n1,240 parts, 1 link. 1 error\nScanned 3 hours ago');
      assert.equal(await p.attr('.wel-recent .text-link :: booking', 'title'), 'C:\\work\\booking\n1 part, 3 links. 2 warnings\nScanned 2 days ago\nSettings file: C:\\work\\booking.lay.json');
      assert.equal(await p.attr('.wel-recent .text-link :: blog', 'title'), 'C:\\work\\blog\n9 parts, 8 links. No problems\nScanned just now');
    });
    check('a click on one opens it, with the settings file it had', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-recent .text-link :: booking');
      await p.see('h1 :: Opening booking');
      assert.deepEqual(await calls(p), [['open', { project: { folder: BOOKING.folder, config: BOOKING.config } }]]);
      assert.deepEqual(await tabs(p), []);
    });
    check('two clicks quickly after each other open it once', async (p) => {
      await open(p, { projects: RECENT, slow: { open: 300 } });
      await p.dblclick('.wel-recent .text-link :: shop');
      await p.see('h1 :: Opening shop');
      assert.equal((await calls(p)).length, 1);
    });
    check('one that is not there any more cannot be opened, only removed', async (p) => {
      await open(p, { projects: RECENT });
      await p.see('.wel-recent .text-link[disabled] :: museum');
      await p.click('.wel-recent .text-link :: museum');
      assert.deepEqual(await calls(p), []);
      await p.click('.wel-recent .text-link :: museum', { button: 'right' });
      assert.deepEqual(await menu(p), ['Open off', 'Open with a Settings File... off', '-', 'Copy Path', 'Remove from Recently Opened']);
    });
    check('the x removes one folder, and it is gone from File > Open Recent too', async (p) => {
      await open(p, { projects: RECENT });
      await p.see('.wel-card b :: shop');
      await p.hover('.wel-recent .text-link :: shop');
      await p.click('button[aria-label="Remove shop from Recently Opened"]');
      await p.gone('.wel-recent .text-link :: shop');
      assert.deepEqual(await calls(p), [['forget', { folder: SHOP.folder }]]);
      assert.deepEqual(await p.texts('.wel-recent .text-link'), ['booking', 'blog', 'museum']);
      assert.equal(await p.count('.wel-card b :: shop'), 0);
      await p.press('Ctrl+R');
      assert.deepEqual(await p.texts('.pal-row .pal-name'), ['booking', 'blog', 'museum']);
    });
    check('the x of the last one leaves the words for no recent folders', async (p) => {
      await open(p, { projects: [BLOG] });
      await p.click('button[aria-label="Remove blog from Recently Opened"]');
      await p.see('.wel-none');
      assert.equal(await p.text('.wel-none'), 'You have no recent folders, open a folder to start. You can also drop one on this window.');
      assert.deepEqual(await p.texts('.welcome h2'), ['Start', 'Recent', 'Get to Know lay']);
      await p.click('.wel-none .text-link');
      assert.deepEqual(asked(p), ['lay:open']);
    });
    check('a right click on a folder shows what can be done with it', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-recent .text-link :: shop', { button: 'right' });
      assert.deepEqual(await menu(p), ['Open', 'Open with a Settings File...', '-', 'Copy Path', 'Remove from Recently Opened']);
      await p.press('Escape');
      await p.click('.wel-recent .text-link :: booking', { button: 'right' });
      assert.deepEqual(await menu(p), ['Open', 'Open with a Settings File...', 'Open without Its Settings File', '-', 'Copy Path', 'Remove from Recently Opened']);
    });
    check('that menu opens it, with another settings file or without its own', async (p) => {
      for (const [row, config] of [['Open', BOOKING.config], ['Open with a Settings File...', 'C:\\work\\less.json'], ['Open without Its Settings File', null]]) {
        await open(p, { projects: RECENT, config: 'C:\\work\\less.json' }, `/?${row.length}`);
        await p.click('.wel-recent .text-link :: booking', { button: 'right' });
        await p.click(`.menu-item :: ${row}`);
        await p.see('h1 :: Opening booking');
        assert.deepEqual((await calls(p)).at(-1), ['open', { project: { folder: BOOKING.folder, config } }], row);
      }
    });
    check('no settings file chosen: nothing is opened', async (p) => {
      await open(p, { projects: RECENT, config: null });
      await p.click('.wel-recent .text-link :: shop', { button: 'right' });
      await p.click('.menu-item :: Open with a Settings File...');
      assert.deepEqual(await calls(p), [['pick_config']]);
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('that menu copies the path, and removes the folder from the list', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-recent .text-link :: blog', { button: 'right' });
      await p.click('.menu-item :: Copy Path');
      assert.equal(await p.copied(), BLOG.folder);
      await p.click('.wel-recent .text-link :: blog', { button: 'right' });
      await p.click('.menu-item :: Remove from Recently Opened');
      await p.gone('.wel-recent .text-link :: blog');
    });
    check('five folders are listed, and "More..." has all of them in the box at the top', async (p) => {
      await open(p, { projects: MANY });
      assert.deepEqual(await p.texts('.wel-recent .text-link'), ['shop', 'booking', 'blog', 'museum', 'wiki', 'More...']);
      await p.click('.wel-recent .text-link :: More...');
      assert.equal(await p.attr('.pal input', 'placeholder'), 'Select to open');
      assert.deepEqual(await p.texts('.pal-row .pal-name'), ['shop', 'booking', 'blog', 'museum', 'wiki', 'radio', 'garden', 'library']);
      await p.type('gard');
      assert.deepEqual(await p.texts('.pal-row .pal-name'), ['garden']);
      await p.press('Enter');
      assert.deepEqual(asked(p), ['lay:recent/6']);
    });
    check('the last three scans have a picture, the size and what is wrong; a click opens one', async (p) => {
      await open(p, { projects: MANY });
      await p.see('.wel-card b :: shop');
      assert.deepEqual(await p.texts('.wel-card .wel-found'), ['1 error', '2 warnings', 'No problems']);
      assert.deepEqual(await p.texts('.wel-card .wel-found + .dim'), ['1,240 parts, 1 link', '1 part, 3 links', '9 parts, 8 links']);
      assert.deepEqual(await p.js(() => { const s = document.querySelector('.wel-picture'); return [s.querySelectorAll('circle').length, s.querySelectorAll('line').length, s.querySelectorAll('.bad').length]; }), [3, 2, 1]);
      await p.click('.wel-card b :: blog');
      await p.see('h1 :: Opening blog');
    });
    check('a right click on a scan has the same menu', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-card b :: booking', { button: 'right' });
      assert.deepEqual(await menu(p), ['Open', 'Open with a Settings File...', 'Open without Its Settings File', '-', 'Copy Path', 'Remove from Recently Opened']);
    });
    check('the folders are there before their counts are read', async (p) => {
      await open(p, { projects: RECENT, hold: ['projects'] });
      await p.see('.wel-recent .text-link :: shop');
      assert.equal(await p.count('.wel-picture'), 0);
      await letGo(p);
      await p.see('.wel-picture');
    });
    check('without the counts the folders are still listed, and nothing is said about it', async (p) => {
      await open(p, { projects: RECENT, fail: { projects: 'Node.js was not found.' } });
      await p.see('.wel-recent .text-link :: shop');
      assert.equal(await p.count('.notice'), 0);
      assert.equal(await p.count('.wel-picture'), 0);
    });
    check('a list that cannot be read is said at the bottom right', async (p) => {
      await open(p, { projects: RECENT, fail: { recent: 'The list of folders could not be read.' } });
      assert.equal(await p.text('.notice p'), 'The list of folders could not be read.');
    });
    check('"Read the Guide" opens it in the browser', async (p) => {
      await open(p, { projects: RECENT });
      await p.js('window.open = (url) => void (window.__opened = url)');
      await p.click('.wel-card b :: Read the Guide');
      assert.equal(await p.js('window.__opened'), 'https://github.com/ShadowsKeep/lay#readme');
    });
    check('"Add a Language or Framework" shows the packs in the side bar', async (p) => {
      await open(p, { projects: RECENT, builtin: ['http'] });
      await p.press('Ctrl+B');
      await p.click('.wel-card b :: Add a Language or Framework');
      await p.see('.side-title :: Packs');
      await p.see('.pack-name :: http');
    });
    check('"Show welcome page on startup" is saved: without it the next start has an empty window', async (p) => {
      await open(p, { projects: RECENT });
      assert.equal(await p.attr('.wel-again input', '.checked'), true);
      await p.click('.wel-again');
      assert.equal(await p.attr('.wel-again input', '.checked'), false);
      await waits(p, 400);
      assert.ok(p.asked.some((a) => a.startsWith('lay:keep?') && decodeURIComponent(a).includes('startupEditor')), 'the app keeps it');
      await p.reload();
      await p.see('.empty-mark');
      assert.deepEqual(await tabs(p), []);
      await p.press('F1');
      await p.type('Help: Welcome');
      await p.press('Enter');
      await p.click('.wel-again');
      await p.reload();
      await p.see('h1 :: lay');
    });
    check('the keyboard goes from row to row, and Enter opens one', async (p) => {
      await open(p, { projects: RECENT });
      await p.js(() => [...document.querySelectorAll('.wel-start .text-link')].at(-1).focus());
      await p.press('Tab');
      assert.equal(await p.js('document.activeElement.textContent'), 'shop');
      await p.press('Tab');
      assert.equal(await p.js('document.activeElement.getAttribute("aria-label")'), 'Remove shop from Recently Opened');
      assert.equal(await p.js('getComputedStyle(document.activeElement).opacity'), '1');
      await p.press('Tab');
      await p.press('Enter');
      await p.see('h1 :: Opening booking');
    });
    check('a very long folder name does not push anything out of the page', async (p) => {
      await open(p, { projects: [LONG, SHOP] });
      await p.see('.wel-picture');
      for (const width of [1400, 620, 400]) {
        await p.size(width, 800);
        assert.deepEqual(await p.js(() => { const page = document.querySelector('.page:not(.hidden)'); return [page.scrollWidth <= page.clientWidth, document.documentElement.scrollWidth <= innerWidth]; }), [true, true], `${width}`);
        assert.ok(await p.js(() => { const x = document.querySelector('.wel-recent .icon-button').getBoundingClientRect(); return x.right <= innerWidth && x.width > 10; }), `the x at ${width}`);
      }
    });
    check('in a narrow and low window everything can be scrolled to', async (p) => {
      for (const [w, h] of [[620, 900], [1400, 420], [400, 270]]) {
        await open(p, { projects: RECENT }, `/?${w}`);
        await p.size(w, h);
        await p.see('.wel-card b :: shop');
        assert.deepEqual(await p.cutOff('.pages'), [], `${w}x${h}`);
        assert.deepEqual(await outOfReach(p), [], `${w}x${h}`);
        await p.click('.wel-again');
        assert.equal(await p.attr('.wel-again input', '.checked'), false, `${w}x${h}`);
        await p.click('.wel-again');
      }
    });
  });

  group('Closing tabs', () => {
    check('the x of the last tab goes to Welcome, and the x of Welcome leaves an empty window', async (p) => {
      await open(p, { projects: RECENT });
      await p.dblclick('.page-tab :: Welcome');
      await p.click('.icon-item[aria-label="Connect AI"]');
      await p.click('button[aria-label="Close Welcome"]');
      assert.deepEqual(await tabs(p), ['Connect AI']);
      await p.click('button[aria-label="Close Connect AI"]');
      assert.deepEqual(await tabs(p), ['Welcome']);
      await p.click('button[aria-label="Close Welcome"]');
      await p.see('.empty-mark');
      assert.deepEqual(await tabs(p), []);
    });
    check('the empty window has the ways on, with their keys, and each works', async (p) => {
      await open(p, { projects: RECENT });
      await p.press('Ctrl+W');
      assert.deepEqual(await p.texts('.empty-keys .grow'), ['Show All Commands', 'Open Folder', 'Open Recent', 'Show Packs']);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.empty-keys .caps')].map((e) => e.getAttribute('aria-label'))), ['Ctrl+Shift+P', 'Ctrl+K Ctrl+O', 'Ctrl+R', 'Ctrl+Shift+X']);
      await p.click('.empty-keys button :: Open Folder');
      assert.deepEqual(asked(p), ['lay:open']);
      await p.click('.empty-keys button :: Show Packs');
      await p.see('.side-title :: Packs');
      await p.click('.empty-keys button :: Open Recent');
      assert.equal(await p.attr('.pal input', 'placeholder'), 'Select to open');
      await p.press('Escape');
      await p.click('.empty-keys button :: Show All Commands');
      assert.equal(await p.attr('.pal input', '.value'), '>');
    });
    check('without folders opened before, the empty window has no "Open Recent"', async (p) => {
      await open(p);
      await p.press('Ctrl+W');
      assert.deepEqual(await p.texts('.empty-keys .grow'), ['Show All Commands', 'Open Folder', 'Show Packs']);
      await p.size(400, 270);
      assert.deepEqual(await outOfReach(p), []);
      assert.deepEqual(await p.cutOff('.pages'), []);
    });
  });

  group('Opening a folder', () => {
    check('says how far it is: each step, the seconds, the folder, and what helps', async (p) => {
      await open(p, { projects: RECENT, status: scanning(0) });
      assert.equal(await p.text('.way h1'), 'Opening shop');
      assert.equal(await p.text('.way-path'), 'C:\\work\\shop');
      assert.deepEqual(await p.texts('.way-steps li'), STAGES);
      for (let lines = 0; lines <= 4; lines++) {
        // what the first line of the log says is the first step
        const now = Math.max(0, lines - 1);
        await tell(p, { status: scanning(lines, { seconds: 10 + lines }) });
        await p.see(`.status-item :: Scanning ${10 + lines} s`);
        assert.equal(await p.text('.way-steps .now'), STAGES[now]);
        assert.equal(await p.count('.way-steps .done'), now);
        assert.match(await p.text('.way > p.dim:not(.way-path)'), new RegExp(`^${10 + lines} s\\. A large folder can take many minutes\\.`));
      }
      await tell(p, { status: scanning(4, { state: 'opening', seconds: 20 }) });
      await p.see('.status-item :: Opening the map');
      assert.equal(await p.text('.way-steps .now'), 'Opening the map');
      assert.equal(await p.text('.way > p.dim:not(.way-path)'), '20 s. lay is ready and is getting its page ready. A large project can take a minute or more.');
      assert.deepEqual(await p.cutOff(), []);
      assert.deepEqual(await p.nameless(), []);
    });
    check('the name of the folder is in the search field and in the side bar, and a line moves under the top', async (p) => {
      await open(p, { projects: RECENT, status: scanning(1) });
      assert.equal(await p.text('.search-field-text'), 'shop');
      assert.equal(await p.text('.side-pane-h'), 'shop');
      assert.equal(await p.text('.side-note'), 'What is in it comes here when lay has read it.');
      assert.equal(await p.js('document.querySelectorAll(".moving-line").length'), 1);
    });
    check('Stop leaves it, and Welcome is back', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-recent .text-link :: shop');
      await p.click('.way button :: Stop');
      await p.see('.welcome h1');
      assert.deepEqual((await calls(p)).at(-1), ['cancel']);
      assert.deepEqual(await tabs(p), ['Welcome']);
      assert.equal(await p.count('.status-item[data-id="opening"]'), 0);
      assert.equal(await p.text('.search-field-text'), 'Search');
      assert.equal(await p.js('document.querySelectorAll(".moving-line").length'), 0);
    });
    check('Stop that is refused says why, and it goes on', async (p) => {
      await open(p, { status: scanning(1), fail: { cancel: 'It could not be stopped.' } });
      await p.click('.way button :: Stop');
      await p.see('.notice :: It could not be stopped.');
      assert.equal(await p.text('.way h1'), 'Opening shop');
    });
    check('"Show Output" opens the panel with what lay says, always at its last line', async (p) => {
      const log = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of what lay says while it reads`);
      await open(p, { status: scanning(0, { log }) });
      await p.click('.way .text-link :: Show Output');
      await p.see('.panel-tab.on :: Output');
      const end = () => p.js(() => { const e = document.querySelector('.panel-scroll'); return [e.scrollHeight > e.clientHeight, Math.abs(e.scrollTop + e.clientHeight - e.scrollHeight) < 14]; });
      assert.deepEqual(await end(), [true, true]);
      await tell(p, { status: scanning(0, { log: [...log.slice(1), 'the last line'] }) });
      await p.until(() => document.querySelector('.output').textContent.includes('the last line'));
      assert.deepEqual(await end(), [true, true]);
    });
    check('"Show Output" once more leaves the output there', async (p) => {
      await open(p, { status: scanning(2) });
      await p.click('.way .text-link :: Show Output');
      await p.see('.output');
      await p.click('.way .text-link :: Show Output');
      assert.equal(await p.count('.output'), 1);
    });
    check('what somebody scrolled up to in the output stays in sight while more comes', async (p) => {
      const log = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of what lay says while it reads`);
      await open(p, { status: scanning(0, { log }) });
      await p.click('.way .text-link :: Show Output');
      await p.wheel('.panel-scroll', -5000);
      assert.equal(await p.js('document.querySelector(".panel-scroll").scrollTop'), 0);
      await tell(p, { status: scanning(0, { log: [...log, 'the last line'] }) });
      await p.until(() => document.querySelector('.output').textContent.includes('the last line'));
      await waits(p, 300);
      assert.equal(await p.js('document.querySelector(".panel-scroll").scrollTop'), 0);
    });
    check('other pages can be opened meanwhile, and the status bar leads back to how far it is', async (p) => {
      await open(p, { projects: RECENT, status: scanning(1) });
      await p.click('.icon-item[aria-label="Connect AI"]');
      await p.see('h1 :: Connect AI');
      assert.equal(await p.attr('.status-item[data-id="opening"]', 'title'), 'Scanning 3 s. Click to see how far it is.');
      await p.click('.status-item[data-id="opening"]');
      await p.see('h1 :: Opening shop', { ms: 1500 });
    });
    check('the last of those pages closed goes to Welcome, as everywhere, and the folder goes on being opened', async (p) => {
      await open(p, { projects: RECENT, status: scanning(1) });
      await p.click('.icon-item[aria-label="Connect AI"]');
      await p.click('button[aria-label="Close Connect AI"]');
      assert.deepEqual(await tabs(p), ['Welcome']);
      await p.see('.status-item :: Scanning 3 s');
      await p.click('button[aria-label="Close Welcome"]');
      await p.see('h1 :: Opening shop');
    });
    check('File > Close Folder and "Scan Again" work while it is opened', async (p) => {
      await open(p, { projects: RECENT, status: scanning(1) });
      await p.click('.menu-button :: File');
      await p.click('.menu-item :: Scan Again');
      await p.click('.menu-button :: File');
      await p.click('.menu-item :: Close Folder');
      assert.deepEqual(asked(p), ['lay:rescan', 'lay:close-folder']);
    });
    check('when the app closes the folder Welcome comes back', async (p) => {
      await open(p, { projects: RECENT, status: scanning(1) });
      await tell(p, { status: { state: 'idle', project: null, seconds: 0, log: [], error: null } });
      await p.see('.welcome h1');
    });
    check('in a narrow and in a low window it can all be read and used', async (p) => {
      for (const [w, h] of [[620, 900], [1400, 420], [400, 270]]) {
        await open(p, { projects: RECENT, status: scanning(2, { project: { folder: LONG.folder, config: null } }) }, `/?${w}`);
        await p.size(w, h);
        assert.deepEqual(await p.cutOff('.pages'), [], `${w}x${h}`);
        assert.deepEqual(await outOfReach(p), [], `${w}x${h}`);
        await p.click('.way button :: Stop');
        assert.deepEqual((await calls(p)).at(-1), ['cancel'], `${w}x${h}`);
      }
    });
  });

  group('A folder that could not be opened', () => {
    check('says which one and why, with the ways on', async (p) => {
      await open(p, { projects: RECENT, status: failed() });
      assert.equal(await p.text('.way h1'), 'Could not open shop');
      assert.equal(await p.text('.way-path'), 'C:\\work\\shop');
      assert.equal(await p.text('.way-error'), 'That folder does not exist: C:\\work\\shop');
      assert.deepEqual(await p.texts('.way button'), ['Try Again', 'Open with a Settings File...', 'Open Folder...', 'Close Folder']);
      assert.equal(await p.attr('.status-item[data-id="opening"]', 'title'), 'That folder does not exist: C:\\work\\shop');
      assert.equal(await p.text('.status-item[data-id="opening"]'), 'Could not open the folder');
      assert.equal(await p.text('.side-pane-h'), 'No Folder Opened');
      assert.equal(await p.text('.search-field-text'), 'Search');
      assert.equal(await p.js('document.querySelectorAll(".moving-line").length'), 0);
      assert.deepEqual(await p.cutOff(), []);
    });
    check('Try Again, Open Folder... and Close Folder ask the app', async (p) => {
      await open(p, { projects: RECENT, status: failed() });
      for (const name of ['Try Again', 'Open Folder...', 'Close Folder']) await p.click(`.way button :: ${name}`);
      assert.deepEqual(asked(p), ['lay:rescan', 'lay:open', 'lay:close-folder']);
    });
    check('"Open with a Settings File..." asks for the file and tries again with it', async (p) => {
      await open(p, { projects: RECENT, status: failed(), config: 'C:\\work\\less.json' });
      await p.click('.way button :: Open with a Settings File...');
      await p.see('h1 :: Opening shop');
      assert.deepEqual(await calls(p), [['pick_config'], ['open', { project: { folder: SHOP.folder, config: 'C:\\work\\less.json' } }]]);
    });
    check('a long reason is shown whole and scrolls, with what lay said in the output', async (p) => {
      const error = Array.from({ length: 40 }, (_, i) => `at step ${i + 1} it went wrong in a file with a rather long name`).join('\n');
      await open(p, { projects: RECENT, status: failed(error, { log: ['discovering programs', 'it stopped'] }) });
      await p.size(620, 420);
      await p.click('.way .text-link :: Show Output');
      assert.equal(await p.text('.output'), 'discovering programs\nit stopped');
      assert.deepEqual(await p.cutOff('.pages'), []);
      assert.deepEqual(await outOfReach(p), []);
    });
    check('no folder was named: it still says what went wrong', async (p) => {
      await open(p, { status: failed('Node.js was not found. Install Node 22.12 or newer, then open lay again.', { project: null }) });
      assert.equal(await p.text('.way h1'), 'Could not open the folder');
      assert.deepEqual(await p.texts('.way button'), ['Open Folder...', 'Close Folder']);
    });
    check('one that goes wrong on its way: the reason takes the place of the steps', async (p) => {
      await open(p, { projects: RECENT });
      await p.click('.wel-recent .text-link :: shop');
      await p.see('h1 :: Opening shop');
      await tell(p, { status: failed('lay ran out of memory scanning this folder. Add a settings file that limits what is scanned.', { log: ['discovering programs'] }) });
      await p.see('h1 :: Could not open shop');
      assert.equal(await p.count('.way-steps'), 0);
    });
    check('Close Folder after it goes back to Welcome', async (p) => {
      await open(p, { projects: RECENT, status: failed() });
      await tell(p, { status: { state: 'idle', project: null, seconds: 0, log: [], error: null } });
      await p.see('.welcome h1');
      assert.equal(await p.count('.status-item[data-id="opening"]'), 0);
    });
    check('another folder is opened from Welcome after it: how far that one is comes in sight', async (p) => {
      await open(p, { projects: RECENT, status: failed() });
      await p.click('.menu-button :: Help');
      await p.click('.menu-item :: Welcome');
      await p.click('.wel-recent .text-link :: blog');
      await p.see('h1 :: Opening blog', { ms: 1500 });
    });
    check('the status bar leads back to the reason from another page', async (p) => {
      await open(p, { projects: RECENT, status: failed() });
      await p.click('.icon-item[aria-label="Connect AI"]');
      await p.click('.status-item[data-id="opening"]');
      await p.see('h1 :: Could not open shop', { ms: 1500 });
    });
    check('a folder that is refused at once is said on the page', async (p) => {
      await open(p, { projects: RECENT, opens: failed('That folder does not exist: C:\\work\\blog', { project: { folder: BLOG.folder, config: null } }) });
      await p.click('.wel-recent .text-link :: blog');
      await p.see('h1 :: Could not open blog');
      assert.deepEqual(await tabs(p), []);
    });
  });
}
