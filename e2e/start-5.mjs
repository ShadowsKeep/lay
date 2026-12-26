/** Following the files: the page keeps up with a folder that is watched. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CLI, serve } from './lib/start.mjs';
import { STRIPE, WEBSITE, heading, open, part, pick, still, wait } from './system.mjs';

export const title = 'Following the files';
export const project = { folder: 'examples/system-demo', args: ['--watch'] };

const COMPOSE = 'docker-compose.yml';
const BASKET = 'website/src/basket.ts';
const basket = (name = 'fillBasket', more = '') => `import { pay } from './checkout';\n${more}\nexport function ${name}(): void {\n  void pay(1);\n}\n`;
const mailer = (was) => `${was.trimEnd()}\n  mailer:\n    image: axllent/mailpit\n`;

const status = (id) => `.status-item[data-id=${id}]`;
const pause = () => new Promise((done) => setTimeout(done, 100));
/** What lay knows of the folder now, as one text to compare, and whether it is done with reading. */
async function known(server) {
  const { revision, counts, issueCounts, parts } = await (await fetch(`${server.url}api/meta`)).json();
  return { revision, ready: parts.state === 'ready', all: JSON.stringify([counts, issueCounts, parts.parts, parts.links]) };
}
/** Until lay is done with reading, and knows what is asked. */
async function hasRead(server, is = () => true) {
  for (const end = Date.now() + 30_000; Date.now() < end; await pause()) {
    const now = await known(server);
    if (now.ready && is(now)) return now;
  }
  throw new Error('Waited 30 s for lay to read the files that were put back');
}
/** Changes files for as long as `what` takes, and puts them back. */
async function changing(server, files, what) {
  const at = files.map((file) => path.join(server.project, file));
  const textOf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);
  const was = at.map(textOf);
  const before = await hasRead(server);
  let wrong;
  try {
    await what({
      write: (text, i = 0) => writeFileSync(at[i], typeof text === 'function' ? text(was[i]) : text),
      remove: (i = 0) => rmSync(at[i]),
    });
  } catch (e) {
    wrong = e;
  }
  try {
    const { revision } = await known(server);
    const other = at.filter((file, i) => textOf(file) !== was[i]);
    at.forEach((file, i) => other.includes(file) && (was[i] === undefined ? rmSync(file) : writeFileSync(file, was[i])));
    // the next line starts when this is read. The counts alone do not say so: a link in lay.ts that is another one leaves them as they are
    await hasRead(server, (now) => now.all === before.all && (!other.length || now.revision > revision));
  } catch (e) {
    // what went wrong in the line itself says more
    wrong ??= e;
  }
  if (wrong) throw wrong;
}
/** A lay on a folder that is there already, so that it can be stopped and started again. */
async function again(folder, port = '0') {
  const child = spawn(process.execPath, [CLI, 'serve', folder, '--watch', '--port', port], {
    env: { ...process.env, LAY_HOME: path.join(path.dirname(folder), 'home-2'), LAY_EXIT_WITH_PARENT: '1', LAY_NO_RESPAWN: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let said = '';
  child.stdout.on('data', (d) => (said += d));
  child.stderr.on('data', (d) => (said += d));
  const url = () => / serving .* at (http:\/\/127\.0\.0\.1:\d+)/.exec(said)?.[1];
  for (let i = 0; i < 300 && !url() && child.exitCode === null; i++) await pause();
  assert.ok(url(), said);
  return {
    url: `${url()}/`,
    async stop() {
      child.kill();
      for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await pause();
    },
  };
}
const row = (name) => `.side-bar .tr :: ${name}`;
const rows = (p) => p.js(() => [...document.querySelectorAll('.side-bar .tr[data-id]')].map((e) => e.dataset.id));
const unfold = (p, id) =>
  p.until(
    (id) => {
      const e = [...document.querySelectorAll('.side-bar .tr[data-id]')].find((e) => e.dataset.id === id);
      if (e?.getAttribute('aria-expanded') === 'false') e.querySelector('.tr-caret').click();
      return e?.getAttribute('aria-expanded') === 'true';
    },
    { args: [id], what: `${id} unfolded` },
  );
/** The Code map with the files of the website in sight. */
async function files(p) {
  await p.goto('#tab=map');
  await p.see(status('watching'));
  await unfold(p, 'package:website');
  await unfold(p, 'chunk:website/src');
  await p.until(() => /checkout\.ts/.test(document.querySelector('.side-bar').innerText));
}
const onMap = (p, name, there = true, ms = 8000) => p.until((name, there) => [...document.querySelectorAll('g.sn')].some((g) => g.textContent.includes(name)) === there, { ms, args: [name, there], what: `${name} ${there ? 'on' : 'off'} the map` });

export default function ({ group, check }) {
  group('Following the files', () => {
    check('the status bar says that the folder is watched, and what that means', async (p) => {
      await open(p);
      await p.see(status('watching'));
      assert.equal(await p.text(status('watching')), 'Watching');
      assert.equal(await p.attr(status('watching'), 'title'), 'The page follows the files as you save them');
      assert.equal(await p.count(status('reload')), 0);
    });
    check('a new file comes in by itself, and lights up for a moment', async (p, server) => {
      await files(p);
      await changing(server, [BASKET], async ({ write }) => {
        await p.js(() => {
          window.__lit = [];
          new MutationObserver(() => document.querySelectorAll('.tr.flash').forEach((e) => window.__lit.push(e.dataset.id))).observe(document.querySelector('.side-bar'), { subtree: true, childList: true, attributes: true });
        });
        write(basket());
        await p.see(row('basket.ts'));
        await p.until((id) => window.__lit.includes(id), { args: [`file:${BASKET}`], what: 'the light on the row' });
        await p.until(() => !document.querySelector('.tr.flash'), { what: 'the end of the light' });
        assert.match(await p.text(status('age')), /^Scanned just now$/);
      });
    });
    check('a folder that is closed over the change lights up in its place', async (p, server) => {
      await p.goto('#tab=map');
      await p.see(row('shop-website'));
      await p.see(status('watching'));
      await changing(server, [BASKET], async ({ write }) => {
        write(basket());
        await p.until(() => [...document.querySelectorAll('.tr.flash')].some((e) => e.dataset.id === 'package:website'), { what: 'the light on the folder' });
      });
    });
    check('a function that gets another name has that name in the files and in the search', async (p, server) => {
      p.expects('404');
      await files(p);
      await changing(server, [BASKET], async ({ write }) => {
        write(basket('fillBasket'));
        await p.see(row('basket.ts'));
        await unfold(p, `file:${BASKET}`);
        await p.see(row('fillBasket'));
        write(basket('emptyBasket'));
        await p.see(row('emptyBasket'));
        assert.equal(await p.count(row('fillBasket')), 0);
        await p.press('Ctrl+P');
        await p.type('emptyBasket');
        await p.until(() => /emptyBasket/.test(document.querySelector('.palette-list, [role=listbox]')?.innerText ?? ''), { what: 'the new name in the search' });
        await p.press('Escape');
      });
    });
    check('what is unfolded, picked and typed stays when a file changes', async (p, server) => {
      await files(p);
      await p.click(row('checkout.ts'));
      const hash = await p.js('location.hash');
      await changing(server, [BASKET], async ({ write }) => {
        const before = await rows(p);
        write(basket());
        await p.see(row('basket.ts'));
        assert.deepEqual((await rows(p)).filter((id) => id !== `file:${BASKET}`), before);
        assert.equal(await p.js('location.hash'), hash);
        assert.equal(await p.js(() => document.querySelector('.tr.sel')?.dataset.id), 'file:website/src/checkout.ts');
      });
    });
    check('a file that is removed goes, and the page that was at it says so', async (p, server) => {
      await files(p);
      await changing(server, [BASKET], async ({ write, remove }) => {
        write(basket());
        await p.click(row('basket.ts'));
        await p.until(() => /basket\.ts/.test(document.querySelector('.path-bar').innerText));
        p.expects('404');
        remove();
        await p.see('.path-note :: no longer in the scan');
        await p.gone(row('basket.ts'));
        await p.click(row('checkout.ts'));
        await p.gone('.path-note');
      });
    });
    check('a file that was unfolded and is removed is not asked for any more', async (p, server) => {
      await files(p);
      await changing(server, [BASKET], async ({ write, remove }) => {
        write(basket());
        await p.see(row('basket.ts'));
        await unfold(p, `file:${BASKET}`);
        await p.see(row('fillBasket'));
        remove();
        await p.gone(row('basket.ts'));
        await wait(p, 500);
      });
    });
    check('a new mistake is counted and listed, and gone when it is repaired', async (p, server) => {
      await p.goto('#tab=broken');
      await p.see(status('watching'));
      await p.until((at) => document.querySelector(at)?.innerText.replace(/\s+/g, ' ') === '1 0', { args: [status('problems')], what: 'one error at the start' });
      await changing(server, [BASKET], async ({ write }) => {
        write(basket('fillBasket', "import { gone } from './not-there';\n"));
        await p.until((at) => document.querySelector(at)?.innerText.replace(/\s+/g, ' ') === '2 0', { args: [status('problems')], what: 'two errors' });
        await p.until(() => /not-there/.test(document.querySelector('.pages').innerText), { what: 'the new mistake in the list' });
        write(basket());
        await p.until((at) => document.querySelector(at)?.innerText.replace(/\s+/g, ' ') === '1 0', { args: [status('problems')], what: 'one error again' });
        await p.until(() => !/not-there/.test(document.querySelector('.pages').innerText), { what: 'the mistake to go from the list' });
      });
    });
    check('a new service comes onto the map and goes from it, and the count in the status bar follows', async (p, server) => {
      await open(p);
      const count = async () => Number((await p.text(status('counts'))).match(/^(\d+) parts/)[1]);
      const before = await count();
      await changing(server, [COMPOSE], async ({ write }) => {
        write(mailer);
        await onMap(p, 'mailer');
        await p.until((at, n) => document.querySelector(at).innerText.startsWith(`${n} parts`), { args: [status('counts'), before + 1] });
        await p.until(() => /mailer/.test(document.querySelector('.side-bar').innerText), { what: 'mailer in the list of parts' });
        write((was) => was);
        await onMap(p, 'mailer', false);
      });
    });
    check('what is picked on the map stays picked when a part comes in', async (p, server) => {
      await open(p);
      await pick(p, STRIPE);
      await p.see('.panel');
      await changing(server, [COMPOSE], async ({ write }) => {
        write(mailer);
        await onMap(p, 'mailer');
        await still(p);
        assert.equal(await heading(p), 'Stripe');
        assert.match(await p.js('location.hash'), /sys=http:external:stripe/);
        await part(p, WEBSITE);
      });
    });
    check('your map follows lay.ts: a new link is tested at once', async (p, server) => {
      await p.goto('#tab=checks');
      await p.see(status('watching'));
      await p.until(() => /hooks\.slack\.com/.test(document.querySelector('.pages').innerText));
      await changing(server, ['lay.ts'], async ({ write }) => {
        write((was) => was.replace(/ {4}\/\/ planned[\s\S]*?\},\n/, "    { from: 'website', to: 'Stripe', kind: 'http' },\n"));
        await p.until(() => !/hooks\.slack\.com/.test(document.querySelector('.pages').innerText) && /Stripe/.test(document.querySelector('.pages').innerText), { what: 'the new link on the page' });
        await p.until((at) => document.querySelector(at)?.innerText.replace(/\s+/g, ' ') === '0 0', { args: [status('problems')], what: 'no problems' });
      });
    });
    check('a settings file that was saved half way: its parts do not go without a word', async (p, server) => {
      await open(p);
      await changing(server, [COMPOSE], async ({ write }) => {
        write((was) => `${was.trimEnd()}\n  : [ half\n   way\n`);
        await p.until((at) => !document.querySelector(at).innerText.startsWith('20 parts'), { args: [status('counts')], what: 'the new scan' });
        await p.goto('#tab=broken');
        // the map has the name of the file too
        await p.see('.page-tab.on :: Problems');
        await p.until(() => /docker-compose\.yml/.test([document.querySelector('.pages').innerText, ...[...document.querySelectorAll('.status-item')].map((e) => e.title)].join('\n')), { what: 'a word about the file that could not be read' });
      });
    });
    check('a file that is no code and no settings changes nothing', async (p, server) => {
      await open(p);
      const seen = server.said().length;
      const at = path.join(server.project, 'notes.txt');
      writeFileSync(at, 'milk, bread');
      await wait(p, 900);
      rmSync(at);
      await wait(p, 400);
      assert.doesNotMatch(server.said().slice(seen), / r\d+ · /);
    });
    check('many saves in a row end at the last one', async (p, server) => {
      p.expects('404');
      await files(p);
      await changing(server, [BASKET], async ({ write }) => {
        for (let i = 1; i <= 12; i++) {
          write(basket(`fillBasket${i}`));
          await wait(p, 40);
        }
        await p.see(row('basket.ts'));
        await unfold(p, `file:${BASKET}`);
        await p.see(row('fillBasket12'));
        assert.equal((await rows(p)).filter((id) => id.includes('fillBasket')).length, 1);
      });
    });
    check('the last tab leads to Welcome here too, and a file that changes then opens nothing', async (p, server) => {
      await p.app({ recent: ['C:\\work\\shop'] });
      await open(p);
      await p.click('.page-tab-close');
      await p.see('h1 :: lay');
      assert.deepEqual(await p.texts('[role=tab]'), ['Welcome']);
      assert.equal(await p.text('.wel-card b'), 'system-demo');
      await changing(server, [COMPOSE], async ({ write }) => {
        write(mailer);
        await p.until((at) => document.querySelector(at)?.innerText.startsWith('21 parts'), { args: [status('counts')] });
        assert.deepEqual(await p.texts('[role=tab]'), ['Welcome']);
        await p.see('.side-title :: System');
      });
    });
    check('lay stops and starts again: "Offline", then everything as it is now, without a reload', async (p, server) => {
      p.expects('net::ERR');
      p.expects('Failed to load resource');
      await changing(server, [COMPOSE], async ({ write }) => {
        const first = await again(server.project);
        let second;
        try {
          await open(p, `${first.url}#tab=system`);
          await p.see(status('watching'));
          await pick(p, STRIPE);
          await p.js('window.__same = true');
          await first.stop();
          await p.see(status('offline'), { ms: 15_000 });
          assert.equal(await p.count(status('watching')), 0);
          write(mailer);
          second = await again(server.project, new URL(first.url).port);
          // the browser itself tries again only every few seconds
          await onMap(p, 'mailer', true, 30_000);
          await p.see(status('watching'), { ms: 15_000 });
          assert.equal(await p.count(status('offline')), 0);
          assert.equal(await p.js('window.__same'), true);
          assert.equal(await heading(p), 'Stripe');
        } finally {
          p.serverStops();
          await first.stop();
          await second?.stop();
        }
      });
    });
    check('"Offline" is in sight in a narrow window too', async (p, server) => {
      p.expects('net::ERR');
      p.expects('Failed to load resource');
      await p.size(620, 900);
      const own = await again(server.project);
      try {
        await open(p, `${own.url}#tab=system`);
        await own.stop();
        await p.see(status('offline'), { ms: 15_000 });
        await wait(p, 300);
        assert.equal(await p.js((at) => { const e = document.querySelector(at); const r = e.getBoundingClientRect(); return !e.inert && r.width > 0 && r.right <= innerWidth && r.bottom <= innerHeight; }, status('offline')), true);
      } finally {
        p.serverStops();
        await own.stop();
      }
    });
    check('another folder comes to the same address: the page starts over with that one', async (p) => {
      p.expects('net::ERR');
      p.expects('Failed to load resource');
      const first = await serve(project);
      let second;
      try {
        await open(p, `${first.url}#tab=system`);
        await p.see(status('watching'));
        await p.js('window.__same = true');
        await first.stop();
        await p.see(status('offline'), { ms: 15_000 });
        second = await serve({ ...project, args: ['--watch', '--port', new URL(first.url).port], prepare: (at) => writeFileSync(path.join(at, COMPOSE), mailer(readFileSync(path.join(at, COMPOSE), 'utf8'))) });
        assert.equal(second.url, first.url);
        await onMap(p, 'mailer', true, 30_000);
        assert.equal(await p.js('window.__same'), undefined);
      } finally {
        p.serverStops();
        await first.stop();
        await second?.stop();
      }
    });
    check('opened while the parts are still being read: the problems in them are counted when they are there', async (p) => {
      const own = await serve(project);
      try {
        await p.goto(`${own.url}#tab=map`);
        await p.see(row('shop-website'));
        await p.until((at) => document.querySelector(at)?.innerText.replace(/\s+/g, ' ') === '1 0', { args: [status('problems')], what: 'the error in lay.ts' });
      } finally {
        p.serverStops();
        await own.stop();
      }
    });
    for (const [name, size] of [['narrow', [620, 900]], ['low', [1400, 420]]])
      check(`in a ${name} window the page follows and nothing is cut off`, async (p, server) => {
        await p.size(...size);
        await open(p);
        await changing(server, [COMPOSE], async ({ write }) => {
          write(mailer);
          await onMap(p, 'mailer');
          assert.deepEqual(await p.cutOff(), []);
          assert.deepEqual(await p.nameless(), []);
        });
      });
  });
}
