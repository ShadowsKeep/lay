/** A hidden browser and its pages, over the browser's own debugging port. No packages: Node has the WebSocket. */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const PLACES = {
  win32: ['ProgramFiles', 'ProgramFiles(x86)', 'LocalAppData'].flatMap((name) =>
    process.env[name] ? ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe'].map((file) => path.join(process.env[name], file)) : []),
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'],
};

/** CHROME, or the first browser of this kind in its usual place. */
export function findBrowser() {
  const file = [process.env.CHROME, ...(PLACES[process.platform] ?? PLACES.linux)].find((f) => f && existsSync(f));
  if (!file) throw new Error('No Chrome, Edge or Chromium was found. Set CHROME to the full path of one.');
  return file;
}

async function open(address) {
  const socket = new WebSocket(address);
  await new Promise((done, failed) => (socket.addEventListener('open', done), socket.addEventListener('error', failed)));
  return socket;
}

export class Browser {
  static async start() {
    const home = mkdtempSync(path.join(tmpdir(), 'page-test-'));
    const child = spawn(findBrowser(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${home}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
      '--disable-background-networking', '--disable-component-update', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--mute-audio', '--window-size=1400,900', ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
    const file = path.join(home, 'DevToolsActivePort');
    let text = '';
    for (let i = 0; i < 300 && !text.includes('\n'); i++) {
      await sleep(100);
      if (existsSync(file)) text = readFileSync(file, 'utf8');
    }
    if (!text) throw new Error('The browser did not start');
    const [port, where] = text.trim().split('\n');
    return new Browser(child, home, await open(`ws://127.0.0.1:${port}${where}`));
  }

  /** The window of an app that was started with a debugging port. `stop` leaves the app alone. */
  static async connect(port) {
    for (let i = 0; ; i++) {
      try {
        const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
        return new Browser(undefined, undefined, await open(webSocketDebuggerUrl));
      } catch (error) {
        if (i === 100) throw error;
        await sleep(200);
      }
    }
  }

  constructor(child, home, socket) {
    Object.assign(this, { child, home, socket, n: 0, waiting: new Map(), listeners: new Map() });
    socket.addEventListener('message', ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) {
        const { done, failed, method } = this.waiting.get(m.id) ?? {};
        this.waiting.delete(m.id);
        if (m.error) failed?.(new Error(`${method}: ${m.error.message}`));
        else done?.(m.result);
      } else this.listeners.get(m.sessionId)?.(m.method, m.params);
    });
  }

  send(method, params = {}, sessionId = undefined) {
    return new Promise((done, failed) => {
      const id = ++this.n;
      this.waiting.set(id, { done, failed, method });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
      setTimeout(() => this.waiting.delete(id) && failed(new Error(`${method}: no answer from the page`)), 20_000).unref();
    });
  }

  /** A page with a storage of its own. */
  async page(options) {
    const { Page } = await import('./page.mjs');
    const { browserContextId } = await this.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId, width: 1400, height: 900 });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this, sessionId, browserContextId, options);
    this.listeners.set(sessionId, (method, params) => page.heard(method, params));
    await page.begin();
    return page;
  }

  /** The page that is there already. */
  async first(options) {
    const { Page } = await import('./page.mjs');
    const { targetInfos } = await this.send('Target.getTargets');
    const { sessionId } = await this.send('Target.attachToTarget', { targetId: targetInfos.find((t) => t.type === 'page').targetId, flatten: true });
    const page = new Page(this, sessionId, undefined, options);
    this.listeners.set(sessionId, (method, params) => page.heard(method, params));
    await page.listen();
    return page;
  }

  async stop() {
    if (!this.child) return this.socket.close();
    await this.send('Browser.close').catch(() => {});
    this.socket.close();
    for (let i = 0; i < 50 && this.child.exitCode === null; i++) await sleep(100);
    if (this.child.exitCode === null) this.child.kill();
    for (let i = 0; i < 20; i++) {
      try {
        return rmSync(this.home, { recursive: true, force: true });
      } catch {
        await sleep(200); // Windows lets go of the files a moment later
      }
    }
  }
}
