/** What the other lists leave out, second part: names and texts of files as they come, the commands of the window without a folder, shapes of a Git folder, and another project behind the same address. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { READY } from './lib/start.mjs';
import { RECENT, open as openStart, start as startPage, tabs as startTabs } from './start.mjs';
import { ends, place, saveWithGit } from './terminal.mjs';

export const title = 'What is left: odd names, odd files, Git folders, another project behind the address';
export const ready = READY;

const MARK = '\ufeff';
/** A name that needs care in an address, in a pattern or in a command. */
const ODD = {
  'src/a#b.ts': "export const hash = (): number => 1;\n",
  'src/50%.ts': "export const percent = (): number => 2;\n",
  'src/a&b=c.ts': "export const and = (): number => 3;\n",
  'src/one, two.ts': "export const comma = (): number => 4;\n",
  'src/plus+one.ts': "export const plus = (): number => 5;\n",
  "src/it's.ts": "export const quote = (): number => 6;\n",
  'src/$money.ts': "export const dollar = (): number => 7;\n",
  'src/[id]/page (old).ts': "export const brackets = (): number => 8;\n",
  'src/größe/straße.ts': "export const größe = (): number => 9;\n",
  'src/日本/名前.ts': "export const 名前 = (): number => 10;\n",
};
const NAMES = Object.keys(ODD);
/** What is in each of them. */
const WORD = Object.fromEntries(Object.entries(ODD).map(([file, text]) => [file, /const (\S+)/.exec(text)[1]]));
const FOLDER = "My shop #1 & co (50%), it's new";
const files = {
  'package.json': { name: 'odd', version: '1.0.0' },
  'tsconfig.json': { compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, noEmit: true, allowJs: true }, include: ['src'] },
  ...ODD,
  'src/index.ts': `${NAMES.map((f) => `import { ${WORD[f]} } from './${f.slice(4, -3).replaceAll("'", "\\'")}';`).join('\n')}\n\nexport const all = (): number[] => [${NAMES.map((f) => `${WORD[f]}()`).join(', ')}];\n`,
  'src/empty.ts': '',
  'src/only-comment.ts': '// nothing yet\n',
  'src/windows.ts': "import { all } from './index';\r\n\r\n/** Written on Windows. */\r\nexport function lines(): number {\r\n\treturn all().length;\r\n}\r\n",
  'src/marked.ts': `${MARK}import { all } from './index';\nexport const marked = (): number => all().length;\n`,
  'src/long-line.js': `export const table = [${Array.from({ length: 40_000 }, (_, i) => i).join(',')}];\nexport const after = () => table.length;\n`,
};

const SERVING = /serving (.+) at (http:\/\/[^\s]+?)( · watching for changes)?\n/;
async function serving(t, args, how) {
  const it = t.start(['serve', ...args], how);
  it.base = (await it.says(SERVING))[2];
  return it;
}
const get = (base, address) =>
  new Promise((resolve, reject) => {
    const { hostname, port } = new URL(base);
    http.get({ hostname, port, path: address, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode, body: text, json: () => JSON.parse(text) }));
    }).on('error', reject);
  });

/** A terminal, and lay serve on the project with the odd names. */
export async function start() {
  const t = place();
  t.small(FOLDER, files);
  writeFileSync(t.at(FOLDER, 'src/wide.ts'), Buffer.from(`${MARK}export const wide = (): number => 1;\n`, 'utf16le'));
  writeFileSync(t.at(FOLDER, 'src/picture.ts'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0, 0, 255, 254, 0, 9]));
  mkdirSync(t.at(FOLDER, 'src/folder.ts'));
  const it = await serving(t, [FOLDER, '--port', '0']);
  const stop = t.stop;
  t.stop = async () => {
    await (await t.once('page', () => undefined))?.stop();
    await stop();
  };
  return Object.assign(t, { url: `${it.base}/`, served: it });
}

const id = (file) => `file:${file}`;
const enc = encodeURIComponent;
const address = (tab, sel) => `#tab=${tab}&sel=${enc(sel)}`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=none', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const SHOP = { 'package.json': { name: 'shop' }, 'src/a.ts': "import { two } from './b';\nexport const one = (): number => two();\n", 'src/b.ts': 'export const two = (): number => 2;\n' };

export default function ({ group, check }) {
  group('Odd names in the page', () => {
    check('the name of the project is whole: in the search field, on Welcome and in the path', async (p) => {
      await p.goto('#tab=welcome');
      await p.until((name) => document.querySelector('.title-row')?.innerText.includes(name), { args: [FOLDER], what: 'the name in the title row' });
      assert.ok((await p.text('.wel-card')).startsWith(FOLDER));
      await p.goto('#tab=map');
      await p.see(`.path-bar :: ${FOLDER}`).catch(async () => assert.ok((await p.text('.path-bar')).startsWith(FOLDER), await p.text('.path-bar')));
    });
    for (const file of NAMES) {
      check(`${file}: is in the list, its details open, its code is read, and its address opens it again`, async (p) => {
        await p.goto(address('table', id(file)));
        await p.see(`.details h3 :: ${path.basename(file)}`);
        await p.until((id) => [...document.querySelectorAll('.tr.sel')].some((e) => e.dataset.id === id), { args: [id(file)], what: 'its row marked in the list' });
        const now = await p.js(() => location.hash);
        await p.send('Page.navigate', { url: 'about:blank' });
        await p.goto(now);
        await p.see(`.details h3 :: ${path.basename(file)}`);
        await p.goto(address('table', `sym:${file}#${WORD[file]}`));
        await p.see(`.details h3 :: ${WORD[file]}`);
        await p.click('.details .fact .text-link');
        await p.until((word) => document.querySelector('.details .sv-src')?.innerText.includes(word), { args: [WORD[file]], what: 'its code' });
      });
    }
    check('the search finds each by its name, and Enter opens it', async (p) => {
      for (const file of NAMES) {
        await p.goto('#tab=table');
        await p.press('Ctrl+P');
        await p.type(path.basename(file));
        await p.until((name) => document.querySelector('.pal-row')?.innerText.includes(name), { args: [path.basename(file)], what: `${file} as the first row` });
        await p.press('Enter');
        await p.until((id) => decodeURIComponent(location.hash).includes(id), { args: [id(file)], what: `the address of ${file}` });
      }
    });
    for (const file of ['src/a#b.ts', 'src/50%.ts', 'src/größe/straße.ts', 'src/[id]/page (old).ts'])
      check(`${file}: "Open in Editor" gives the editor an address that is that file`, async (p) => {
        await p.goto(address('table', id(file)));
        await p.see(`.details h3 :: ${path.basename(file)}`);
        await p.click('.details button[aria-label="Open in Editor"]');
        for (let i = 0; i < 40 && !p.asked.length; i++) await new Promise((done) => setTimeout(done, 50));
        const to = new URL(p.asked[0]);
        assert.equal(to.hash + to.search, '', p.asked[0]);
        assert.ok(decodeURIComponent(to.pathname).replace(/:\d+(:\d+)?$/, '').endsWith(`${FOLDER}/${file}`), p.asked[0]);
      });
    check('on the Code map their boxes can be opened and picked, and the address keeps what is open', async (p) => {
      await p.goto(`#tab=map&x=${enc('chunk:src')},${enc(id('src/one, two.ts'))},${enc(id('src/a#b.ts'))}`);
      await p.until(() => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === 'sym:src/one, two.ts#comma'), { what: 'what is in "one, two.ts"' });
      await p.until(() => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === 'sym:src/a#b.ts#hash'), { what: 'what is in "a#b.ts"' });
      await p.reload();
      await p.until(() => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === 'sym:src/one, two.ts#comma'), { what: 'the same after a reload' });
    });
    check('Calls and About This work for a name with a # and one in another script', async (p) => {
      await p.goto(`#tab=flow&sel=${enc('sym:src/index.ts#all')}`);
      await p.until((words) => words.every((w) => document.querySelector('.pages').innerText.includes(w)), { args: [Object.values(WORD)], what: 'every function that it calls' });
      await p.goto(address('summary', id('src/日本/名前.ts')));
      await p.see('.about-page h1 :: 名前.ts');
    });
  });

  group('Odd texts in the page', () => {
    check('an empty file and one with only a comment have details, and say what is in them', async (p) => {
      for (const file of ['src/empty.ts', 'src/only-comment.ts']) {
        await p.goto(address('table', id(file)));
        await p.see(`.details h3 :: ${path.basename(file)}`);
        await p.goto(address('summary', id(file)));
        await p.until(() => /\d+ lines?\b|empty/i.test(document.querySelector('.about-page')?.innerText ?? ''), { what: 'how long it is' });
        assert.deepEqual(await p.cutOff(), []);
      }
    });
    check('lines that end as on Windows: the place and the text of a function are right, without a sign too many', async (p) => {
      await p.goto(address('table', 'sym:src/windows.ts#lines'));
      await p.see('.details h3 :: lines');
      assert.match(await p.text('.details'), /src\/windows\.ts:4/);
      assert.match(await p.text('.doc-text'), /^Written on Windows\.$/);
      await p.click('.details .fact .text-link');
      await p.until(() => /return all\(\)\.length;/.test(document.querySelector('.details .sv-src')?.innerText ?? ''));
      assert.ok(!/\r|\ufffd/.test(await p.js(() => document.querySelector('.details .sv-src').textContent)));
    });
    check('a file with a mark at its start, and one in UTF-16: the functions in them are found and their code is read', async (p) => {
      for (const [file, name] of [['src/marked.ts', 'marked'], ['src/wide.ts', 'wide']]) {
        await p.goto(address('table', `sym:${file}#${name}`));
        await p.see(`.details h3 :: ${name}`);
        await p.click('.details .fact .text-link');
        await p.until((name) => document.querySelector('.details .sv-src')?.innerText.includes(`export const ${name}`), { args: [name], what: `the code of ${name}` });
      }
    });
    check('a line of 200,000 signs does not break the page: the code is there, it scrolls in its own box, and the page stays quick', async (p) => {
      await p.goto(address('table', 'sym:src/long-line.js#after'));
      await p.see('.details h3 :: after');
      const from = Date.now();
      await p.click('.details .fact .text-link');
      await p.until(() => /export const after/.test(document.querySelector('.details .sv-src')?.innerText ?? ''), { what: 'its code' });
      // GitHub's computers have no speed to count on
      if (!process.env.CI) assert.ok(Date.now() - from < 3000, `${Date.now() - from} ms`);
      await p.goto(address('table', 'sym:src/long-line.js#table'));
      await p.see('.details h3 :: table');
      await p.click('.details .fact .text-link');
      await p.until(() => { const e = document.querySelector('.details .sv-src'); const own = [e, ...(e?.querySelectorAll('*') ?? [])].find((x) => x && x.scrollWidth > x.clientWidth + 50); return own && /auto|scroll/.test(getComputedStyle(own).overflowX); }, { what: 'a box for the code that scrolls sideways' });
      const wide = await p.js(() => document.querySelector('.details').scrollWidth - document.querySelector('.details').clientWidth);
      assert.ok(wide <= 1, `the details are ${wide} px too wide`);
    });
    check('a picture that is called .ts, and a folder that is called .ts, break nothing', async (p, t) => {
      assert.ok((await get(t.served.base, '/api/meta')).json().counts.file > NAMES.length);
      await p.goto(address('table', id('src/picture.ts')));
      await p.see('.details h3 :: picture.ts');
      assert.equal((await get(t.served.base, `/api/source?file=${enc('src/folder.ts')}&line=1`)).status, 404);
    });
  });

  group('Files as Windows writes them: a mark at the start (BOM)', () => {
    const pair = (name, all) => (t) => [t.small(`${name}-plain`, all('')), t.small(`${name}-mark`, all(MARK))];
    check('package.json: the name, the packages and the folders of a workspace are known all the same', async (_, t) => {
      const [plain, mark] = pair('names', (m) => ({
        'package.json': `${m}${JSON.stringify({ name: 'whole-shop', private: true, workspaces: ['packages/*'], dependencies: { express: '4' } })}`,
        'packages/api/package.json': `${m}${JSON.stringify({ name: '@shop/api' })}`,
        'packages/api/index.ts': "import { price } from '@shop/price';\nimport express from 'express';\nexport const start = () => express(price());\n",
        'packages/price/package.json': `${m}${JSON.stringify({ name: '@shop/price', main: 'index.ts' })}`,
        'packages/price/index.ts': 'export const price = (): number => 3;\n',
      }))(t);
      const said = [];
      for (const folder of [plain, mark]) said.push((await t.lay(['check', folder, '--fail-on', 'none', '--typecheck', 'off'])).out);
      assert.equal(said[1], said[0]);
    });
    check('tsconfig.json, lay.config.json and lay.rules.json are read', async (_, t) => {
      const folder = t.small('settings-mark', {
        'package.json': { name: 'shop' },
        'tsconfig.json': `${MARK}{ "compilerOptions": { "module": "ESNext", "moduleResolution": "Bundler", "paths": { "@/*": ["./src/*"] } }, "include": ["src"] }`,
        'lay.config.json': `${MARK}{ "exclude": ["src/left-out.ts"] }`,
        'lay.rules.json': `${MARK}{ "rules": [{ "name": "a knows no b", "from": "src/a.ts", "to": "src/b.ts" }] }`,
        'src/a.ts': "import { two } from '@/b';\nexport const one = (): number => two();\n",
        'src/b.ts': 'export const two = (): number => 2;\n',
        'src/left-out.ts': "import './nowhere';\n",
      });
      const { out } = await t.lay(['check', folder, '--fail-on', 'none']);
      assert.match(out, /a knows no b/);
      assert.ok(!/left-out|unresolved/.test(out), out);
    });
    check('docker-compose.yml, .env.example and lay.ts are read', async (_, t) => {
      const make = (m) => ({
        'package.json': `{ "name": "shop" }`,
        'docker-compose.yml': `${m}services:\n  api:\n    image: node\n    depends_on: [db]\n  db:\n    image: postgres\n`,
        '.env.example': `${m}DATABASE_URL=postgres://db:5432/shop\n`,
        'lay.ts': `${m}import { defineMap } from 'lay-map';\nexport default defineMap({ name: 'shop', links: [{ from: 'api', to: 'db' }] });\n`,
      });
      const said = [];
      for (const [name, m] of [['parts-plain', ''], ['parts-mark', MARK]]) {
        const folder = t.small(name, make(m));
        said.push(ends(await t.lay(['test', folder]), 0).out.replaceAll(name, 'x'));
      }
      assert.equal(said[1], said[0]);
    });
    check('a kit file is taken', async (_, t) => {
      t.small('kit-mark', { 'pack.json': `${MARK}${JSON.stringify({ name: 'mine', title: 'Mine', rules: [] })}`, 'plain.json': JSON.stringify({ name: 'mine', title: 'Mine', rules: [] }) });
      const [mark, plain] = [await t.lay(['kit', 'import', t.at('kit-mark/pack.json'), '--dry-run']), await t.lay(['kit', 'import', t.at('kit-mark/plain.json'), '--dry-run'])];
      assert.equal(mark.code, plain.code, `${mark.out}${mark.err}\nand without the mark:\n${plain.out}${plain.err}`);
    });
  });

  group("The commands that only lay's own window without a folder has", () => {
    /** The start page, in the page of this line. */
    const here = async (p, t) => {
      const page = await t.once('page', startPage);
      p.url = page.url;
      p.ready = undefined;
      await openStart(p, { projects: RECENT });
      await p.see('.icon-bar');
    };
    const run = async (p, name) => {
      await p.press('F1');
      await p.type(name);
      await p.see(`.pal-row .pal-name :: ${name}`);
      await p.press('Enter');
    };
    check('"View: Toggle Output" opens the output under the page, and closes it again; Ctrl+Shift+U too', async (p, t) => {
      await here(p, t);
      for (const go of [() => run(p, 'View: Toggle Output'), () => p.press('Ctrl+Shift+U')]) {
        await go();
        await p.see('.panel');
        assert.equal((await p.text('.panel [role="tab"][aria-selected="true"]')).trim(), 'Output');
        await go();
        await p.gone('.panel');
      }
    });
    check('"Packs: Import a Kit..." and "Packs: Save a Kit from a Folder..." open their page once, however often', async (p, t) => {
      await here(p, t);
      for (const [name, title] of [['Packs: Save a Kit from a Folder...', 'Save a Kit'], ['Packs: Import a Kit...', 'Import a Kit']]) {
        await run(p, name);
        await p.see(`h1 :: ${title}`);
        await run(p, name);
        await p.see(`h1 :: ${title}`);
        assert.equal((await startTabs(p)).filter((x) => x === title).length, 1);
      }
    });
    check('Shift+F10 on a folder of Recent opens the menu of that folder', async (p, t) => {
      await here(p, t);
      await p.see('.wel-recent');
      await p.js(() => [...document.querySelectorAll('.wel-recent button, .wel-recent a')].find((e) => e.innerText.trim() === 'shop').focus());
      await p.press('Shift+F10');
      await p.see('.menu-list .menu-text :: Copy Path');
    });
  });

  group('Shapes of a Git folder', () => {
    /** The shop, saved, and then `change` in it. */
    const shop = (t, name) => {
      const folder = t.small(name, SHOP);
      saveWithGit(folder);
      return folder;
    };
    const diff = (t, folder, ...more) => t.lay(['diff', 'HEAD', folder, ...more]);

    check('a second working tree of the same repository has its own changes', async (_, t) => {
      const folder = shop(t, 'tree-one');
      git(folder, 'worktree', 'add', '-b', 'other', t.at('tree-two'));
      writeFileSync(t.at('tree-two/src/b.ts'), 'export const three = (): number => 3;\n');
      assert.match(ends(await diff(t, t.at('tree-two')), 0).out, /two/);
      assert.ok(!/two/.test(ends(await diff(t, folder), 0).out));
    });
    check('a project that is a folder of a bigger repository is compared for itself', async (_, t) => {
      const whole = t.small('whole', { 'other/x.ts': 'export const x = 1;\n', ...Object.fromEntries(Object.entries(SHOP).map(([f, text]) => [`apps/shop/${f}`, text])) });
      saveWithGit(whole);
      writeFileSync(t.at('whole/other/x.ts'), 'export const y = 1;\n');
      assert.ok(!/other/.test(ends(await diff(t, t.at('whole/apps/shop')), 0).out));
      writeFileSync(t.at('whole/apps/shop/src/b.ts'), 'export const three = (): number => 3;\n');
      const { out } = ends(await diff(t, t.at('whole/apps/shop')), 0);
      assert.match(out, /src\/b\.ts/);
      assert.match(out, /two/);
    });
    check('a repository without a commit yet: a sentence that says so', async (_, t) => {
      const folder = t.small('no-commit', SHOP);
      git(folder, 'init', '--template=', '--initial-branch=main');
      const r = await diff(t, folder);
      assert.ok(r.code, r.out + r.err);
      assert.ok(!/fatal:|ambiguous argument|rev-parse/.test(r.err), r.err);
      assert.match(r.err, /commit/i);
    });
    check('a new file that Git does not know yet, one that is taken away and one with another name are all seen', async (_, t) => {
      const folder = shop(t, 'moved');
      writeFileSync(t.at('moved/src/new.ts'), "import { two } from './gone';\nexport const fresh = (): number => two();\n");
      git(folder, 'mv', 'src/b.ts', 'src/c.ts');
      const { out } = ends(await diff(t, folder), 0);
      for (const name of ['src/new.ts', 'src/b.ts', 'src/c.ts']) assert.ok(out.includes(name), `${name} is not in:\n${out}`);
    });
    check('names with signs and in another script are compared under their own name', async (_, t) => {
      const folder = t.small('odd-names', { 'package.json': { name: 'shop' }, 'src/größe.ts': 'export const eins = 1;\n', 'src/a b#c.ts': 'export const zwei = 2;\n' });
      saveWithGit(folder);
      writeFileSync(t.at('odd-names/src/größe.ts'), 'export const drei = 1;\n');
      writeFileSync(t.at('odd-names/src/a b#c.ts'), 'export const vier = 2;\n');
      const { out } = ends(await diff(t, folder), 0);
      for (const word of ['größe.ts', 'a b#c.ts', 'eins', 'drei', 'zwei', 'vier']) assert.ok(out.includes(word), `${word} is not in:\n${out}`);
    });
    check('only the ends of the lines are other (Windows and Linux): nothing changed', async (_, t) => {
      const folder = shop(t, 'ends');
      for (const f of ['src/a.ts', 'src/b.ts']) writeFileSync(path.join(folder, f), readFileSync(path.join(folder, f), 'utf8').replaceAll('\n', '\r\n'));
      const r = ends(await diff(t, folder, '--json'), 0).json();
      assert.deepEqual([r.addedNodes?.length ?? 0, r.removedNodes?.length ?? 0], [0, 0], JSON.stringify(r).slice(0, 400));
    });
    check('a repository inside the project (a submodule) does not stop it', async (_, t) => {
      const lib = shop(t, 'library');
      const folder = shop(t, 'with-library');
      git(folder, 'submodule', 'add', lib, 'vendor/library');
      git(folder, 'commit', '--message', 'The library');
      writeFileSync(path.join(folder, 'src/b.ts'), 'export const three = (): number => 3;\n');
      assert.match(ends(await diff(t, folder), 0).out, /two/);
    });
    check('a commit without a branch (detached) and a tag are something to compare with', async (_, t) => {
      const folder = shop(t, 'detached');
      git(folder, 'tag', 'v1');
      git(folder, 'checkout', '--quiet', '--detach');
      writeFileSync(path.join(folder, 'src/b.ts'), 'export const three = (): number => 3;\n');
      for (const ref of ['v1', 'HEAD', 'main']) assert.match(ends(await t.lay(['diff', ref, folder]), 0).out, /two/, ref);
    });
  });

  group('lay serve once more', () => {
    check('/api/diff?none=1 without --diff says null and no error: the page asks it to know if there is one', async (_, t) => {
      const r = await get(t.served.base, '/api/diff?none=1');
      assert.equal(r.status, 200);
      assert.equal(r.json(), null);
      assert.equal((await get(t.served.base, '/api/diff?none=maybe')).status, 400);
    });
    check('another project at the same address: its own Welcome or map, and none of the tabs of the one before', async (p, t) => {
      t.small('first', SHOP);
      t.small('second', { 'package.json': { name: 'second' }, 'lib/z.ts': 'export const z = 1;\n' });
      const one = await serving(t, ['first', '--port', '0']);
      const { port } = new URL(one.base);
      const own = p.url;
      p.url = `${one.base}/`;
      await p.goto(address('table', 'file:src/a.ts'));
      await p.see('.details h3 :: a.ts');
      await p.press('Ctrl+Shift+M');
      const tabs = await p.texts('.page-tab');
      await one.stop();
      const two = await serving(t, ['second', '--port', port]);
      assert.equal(new URL(two.base).port, port);
      p.expects('failed');
      p.expects('answer 404');
      await p.send('Page.navigate', { url: 'about:blank' });
      await p.goto('');
      await p.until(() => document.querySelector('.title-row')?.innerText.includes('second'));
      assert.ok(!/a\.ts|first/.test(await p.js(() => document.body.innerText)), await p.js(() => document.body.innerText.slice(0, 600)));
      assert.equal((await p.texts('.page-tab')).length, 1, `${tabs} and then ${await p.texts('.page-tab')}`);
      await two.stop();
      p.url = own;
    });
    check('--host 0.0.0.0 answers on this computer too, and prints an address that can be opened', async (_, t) => {
      t.small('open', SHOP);
      const it = await serving(t, ['open', '--port', '0', '--host', '0.0.0.0']);
      const { port, hostname } = new URL(it.base);
      assert.notEqual(hostname, '0.0.0.0', `it prints ${it.base}, which many browsers cannot open`);
      assert.equal((await get(`http://127.0.0.1:${port}`, '/api/meta')).status, 200);
      await it.stop();
    });
    check('a page of lay that is not there (LAY_UI_DIR on an empty folder) is told, and the answers still come', async (_, t) => {
      mkdirSync(t.at('no-page'), { recursive: true });
      t.small('bare', SHOP);
      const it = await serving(t, ['bare', '--port', '0'], { env: { LAY_UI_DIR: t.at('no-page') } });
      const page = await get(it.base, '/');
      assert.match(page.body, /UI not built/);
      assert.match(it.err, /UI not built/);
      assert.equal((await get(it.base, '/api/meta')).status, 200);
      await it.stop();
    });
    check('the folder of the project is taken away while lay serves it: a sentence, no crash, and it answers again when it is back', async (_, t) => {
      const folder = t.small('taken', SHOP);
      const it = await serving(t, ['taken', '--port', '0']);
      rmSync(folder, { recursive: true });
      const r = await get(it.base, `/api/source?file=${enc('src/a.ts')}&line=1`);
      assert.equal(r.status, 404);
      assert.match(r.json().error, /not found/);
      t.small('taken', SHOP);
      assert.equal((await get(it.base, `/api/source?file=${enc('src/a.ts')}&line=1`)).status, 200);
      await it.stop();
    });
  });
}
