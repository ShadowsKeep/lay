/** Starts a lay of its own on a copy of a project, with nothing of this computer in it. */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleep } from './browser.mjs';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
/** LAY_CLI: another build than the one of this folder. */
export const CLI = process.env.LAY_CLI || path.join(ROOT, 'dist', 'cli.js');
/** The page is drawn, and lay has said which project it is. */
export const READY = `!!document.querySelector('.icon-bar') && !document.querySelector('.waiting') && !!document.querySelector('.pages') && !document.querySelector('.status-item[data-id=loading]')`;

/** `folder`: under the repo, copied first. `prepare`: changes the copy. `args`, `env`: for `lay serve`. */
export async function serve({ folder = 'examples/system-demo', prepare, args = [], env = {} } = {}) {
  const place = mkdtempSync(path.join(tmpdir(), 'lay-page-'));
  const project = path.join(place, path.basename(folder));
  cpSync(path.resolve(ROOT, folder), project, { recursive: true, filter: (from) => !/[\\/](node_modules|\.git|\.lay)$/.test(from) });
  await prepare?.(project);
  const child = spawn(process.execPath, [CLI, 'serve', project, '--port', '0', ...args], {
    env: { ...process.env, LAY_HOME: path.join(place, 'home'), LAY_EXIT_WITH_PARENT: '1', LAY_NO_RESPAWN: '1', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let said = '';
  child.stdout.on('data', (d) => (said += d));
  child.stderr.on('data', (d) => (said += d));
  const url = () => / serving .* at (http:\/\/127\.0\.0\.1:\d+)/.exec(said)?.[1];
  for (let i = 0; i < 600 && !url() && child.exitCode === null; i++) await sleep(100);
  if (!url()) throw new Error(`lay did not start:\n${said}`);
  return {
    url: `${url()}/`,
    project,
    said: () => said,
    async stop() {
      child.kill();
      for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await sleep(50);
      for (let i = 0; i < 20 && existsSync(place); i++) {
        try {
          rmSync(place, { recursive: true, force: true });
        } catch {
          await sleep(200);
        }
      }
    },
  };
}
