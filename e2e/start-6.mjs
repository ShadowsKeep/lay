/** Live traffic when little, much or nothing comes in, and when lay itself is gone. start-4.mjs has the calls themselves. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, serve } from './lib/start.mjs';
import { call, choice, instead, list, live, PAY, send, traffic } from './start-4.mjs';
import { WEBSITE, line, open, part, still } from './system.mjs';

export const title = 'Live traffic: little, much or nothing';
export { project } from './start-4.mjs';

export default function ({ group, check }) {
  group('When little, much or nothing comes in', () => {
    check('before the first call it says how to begin, with a command that works in every shell', async (p) => {
      const own = await serve({ folder: 'examples/system-demo' });
      try {
        await p.goto(`${own.url}#tab=system`);
        await still(p);
        await p.press('Ctrl+J');
        await p.click('.panel-tab :: Live Calls');
        const said = await p.text('.live-scroll .live-empty');
        assert.match(said, /^No traffic received yet\. Start your app with/);
        await choice(p, 'Unmatched');
        await p.see('.live-empty :: Every call in this time has its place on the map.');
        assert.match(said, /lay live run "--" /, 'PowerShell takes a bare -- away (docs/LIVE.md)');
      } finally {
        p.serverStops();
        await own.stop();
      }
    });
    check('live tests without a lay.ts, and with one that marks nothing, say what to do', async (p) => {
      for (const [map, says] of [[undefined, /no lay\.ts/], ["import { defineMap } from 'lay-map';\nexport default defineMap({ name: 'shop', links: [{ from: 'website', to: 'Stripe' }] });\n", /live: true/]]) {
        const own = await serve({ folder: 'examples/system-demo', prepare: (at) => (map ? writeFileSync(path.join(at, 'lay.ts'), map) : rmSync(path.join(at, 'lay.ts'))) });
        try {
          await p.goto(`${own.url}#tab=system`);
          await still(p);
          await p.press('Ctrl+J');
          await p.click('.panel-tab :: Live Calls');
          await choice(p, 'Tests');
          await p.see('.live-result-fail :: Nothing tested');
          assert.match(await p.text('.live-tests'), says);
        } finally {
          p.serverStops();
          await own.stop();
        }
      }
    });
    check('a real program with the collector of lay in it: its calls come in by themselves', async (p, server) => {
      await live(p, server);
      const code = `const http = require('node:http');
        const s = http.createServer((q, a) => a.end('ok')).listen(0, '127.0.0.1', async () => {
          await fetch('http://127.0.0.1:' + s.address().port + '/orders/12345?token=secret').then((r) => r.text());
          s.close();
          setTimeout(() => {}, 60_000);
        });`;
      // it lives until it is stopped below: what it saw goes out once a second
      const child = spawn(process.execPath, ['--require', path.join(ROOT, 'packages/lay-map/runtime/register.cjs').replaceAll('\\', '/'), '-e', code], {
        env: { ...process.env, LAY_URL: server.url.slice(0, -1), LAY_SERVICE: 'website', LAY_HOME: path.join(path.dirname(server.project), 'home') },
        stdio: 'ignore',
      });
      try {
        await p.until(() => [...document.querySelectorAll('.live-c-what')].filter((e) => e.innerText.includes('/orders/:id')).length === 2, { ms: 12_000, what: 'both sides of the call' });
        assert.doesNotMatch(await p.text('.live-scroll'), /12345|secret/);
      } finally {
        child.kill();
      }
    });
    check('very many calls: the list stays quick, and its end can be reached', async (p) => {
      const own = await serve({ folder: 'examples/system-demo' });
      try {
        for (let n = 0; n < 6; n++) await send(own, 'website', Array.from({ length: 200 }, (_, i) => call(1300 - n * 200 - i, 'api.stripe.com', `/v1/thing-${'abcdefghij'[i % 10]}`, 200, i)));
        await p.goto(`${own.url}#tab=system`);
        await still(p);
        await p.press('Ctrl+J');
        await p.click('.panel-tab :: Live Calls');
        await p.see('.live-row');
        await p.see(':: 1.2k calls');
        assert.ok((await p.count('.live-row')) < 40);
        const first = (await list(p))[0][0];
        await p.wheel('.live-scroll', 100_000);
        await p.until((t) => ![...document.querySelectorAll('.live-c-time')].some((e) => e.innerText === t), { args: [first], what: 'other rows' });
        await p.until(() => {
          const [box, all, last] = [document.querySelector('.live-scroll'), document.querySelector('.live-spacer'), [...document.querySelectorAll('.live-row')].at(-1)].map((e) => e.getBoundingClientRect().bottom);
          return Math.abs(last - all) <= 2 && last <= box + 2;
        }, { what: 'the last call at the end of the list' });
      } finally {
        p.serverStops();
        await own.stop();
      }
    });
    check('a very long address is cut off with dots, and whole on hover', async (p, server) => {
      const long = `/reports${'/of-the-shop/in-the-north'.repeat(5)}`;
      await live(p, server);
      await send(server, 'website', [call(1, 'api.weather.example', long, 200, 20, 'GET')]);
      await p.until(() => /reports/.test(document.querySelector('.live-row')?.innerText ?? ''));
      await p.size(620, 900);
      const at = await p.js(() => { const e = document.querySelector('.live-c-what'); const c = getComputedStyle(e); return { cut: e.scrollWidth > e.clientWidth, dots: c.textOverflow, title: document.querySelector('.live-row').title, wide: document.querySelector('.live-scroll').scrollWidth <= document.querySelector('.live-scroll').clientWidth + 1 }; });
      assert.deepEqual([at.cut, at.dots, at.wide], [true, 'ellipsis', true]);
      assert.match(at.title, /reports\//);
    });
    check('when lay is stopped it says so in plain words and keeps what was there', async (p) => {
      const own = await serve({ folder: 'examples/system-demo' });
      let stopped = false;
      try {
        p.expects('ERR_CONNECTION', 'Failed to load resource', 'ERR_');
        await send(own, 'website', [call(9, 'api.stripe.com', '/v1/payment_intents', 200, 120)]);
        await p.goto(`${own.url}#tab=system`);
        await still(p);
        await p.press('Ctrl+J');
        await p.click('.panel-tab :: Live Calls');
        await p.see('.live-row');
        await own.stop();
        stopped = true;
        await p.see('.live-status :: Reconnecting…', { ms: 12_000 });
        assert.equal((await list(p)).length, 1);
        await p.click('.live-seg-b :: 24h');
        const said = await p.until(() => document.querySelector('.live-error')?.innerText, { what: 'what is wrong' });
        assert.doesNotMatch(said, /Failed to fetch|network error/, said);
      } finally {
        if (!stopped) await own.stop();
      }
    });
    check('when lay is stopped it says what is wrong by itself, without a click', async (p) => {
      const own = await serve({ folder: 'examples/system-demo' });
      let stopped = false;
      try {
        p.expects('ERR_CONNECTION', 'Failed to load resource', 'ERR_');
        await send(own, 'website', [call(9, 'api.stripe.com', '/v1/payment_intents', 200, 120)]);
        await p.goto(`${own.url}#tab=system`);
        await still(p);
        await p.press('Ctrl+J');
        await p.click('.panel-tab :: Live Calls');
        await p.see('.live-row');
        await own.stop();
        stopped = true;
        await p.see('.live-status :: Reconnecting…', { ms: 12_000 });
        assert.equal((await list(p)).length, 1);
        const said = await p.until(() => document.querySelector('.live-error')?.innerText, { ms: 12_000, what: 'what is wrong' });
        assert.ok(said);
      } finally {
        if (!stopped) await own.stop();
      }
    });
    check('when only the stream is cut, the calls still come: they are asked for every few seconds', async (p, server) => {
      // as a browser does it: it tries again every three seconds, and says each time that it did not work
      await p.before(`window.EventSource = class { constructor() { this.readyState = 0; this.timer = setInterval(() => this.onerror?.(), 3000); } addEventListener() {} close() { clearInterval(this.timer); } };`);
      await traffic(server);
      await open(p);
      await p.press('Ctrl+J');
      await p.click('.panel-tab :: Live Calls');
      await p.see('.live-row');
      await p.see('.live-status :: Reconnecting…');
      await send(server, 'website', [call(1, 'api.weather.example', '/without-stream', 200, 20, 'GET')]);
      await p.until(() => /without-stream/.test(document.querySelector('.live-row')?.innerText ?? ''), { ms: 14_000, what: 'the new call' });
    });
    check('a lay that does not serve live traffic says that', async (p, server) => {
      await instead(p, '/api/live/overlay', 404, { error: 'not found' });
      await traffic(server);
      await open(p);
      await p.press('Ctrl+J');
      await p.click('.panel-tab :: Live Calls');
      await p.see('.live-status :: Not served');
      await p.see('.live-error :: this lay server does not serve live traffic (run "lay live")');
      assert.equal(await p.count('.live-badge'), 0);
      assert.ok(await part(p, WEBSITE));
      assert.ok(await line(p, PAY));
    });
  });
}
