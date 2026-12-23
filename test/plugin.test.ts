import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins', 'lay');
const read = (...parts: string[]): string => readFileSync(path.join(ROOT, ...parts), 'utf8');
const json = (...parts: string[]): any => JSON.parse(read(...parts));

describe('the Claude Code plugin', () => {
  it('is listed by the marketplace at the root of the repository', () => {
    const market = json('.claude-plugin', 'marketplace.json');
    expect(market.name).toBe('shadowskeep-lay'); // 'shadowskeep' is already the marketplace of another repository
    expect(market.owner.name).toBe('Shadows Keep');
    expect(market.plugins).toEqual([expect.objectContaining({ name: 'lay', source: './plugins/lay' })]);
  });

  it('has the version of lay and starts its server with node', () => {
    const plugin = json('plugins', 'lay', '.claude-plugin', 'plugin.json');
    expect(plugin).toMatchObject({ name: 'lay', version: VERSION, license: 'MIT' });
    expect(plugin.mcpServers).toEqual({ lay: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/start.mjs'] } });
  });

  it('carries the same skill as the repository', () => {
    const clean = (s: string) => s.replace(/\r\n/g, '\n');
    expect(clean(read('plugins', 'lay', 'skills', 'lay', 'SKILL.md'))).toBe(clean(read('skills', 'lay', 'SKILL.md')));
  });
});

describe('start.mjs', () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'lay-plugin-')));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const folder = (name: string): string => {
    const dir = path.join(base, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  /** An `npx` that only says who it is, where it runs and what it was asked. */
  const fakeNpx = (dir: string, who: string): void => {
    const script = path.join(dir, 'who.cjs');
    // FAKE_STALE: what npm says when its cached list of versions is old. FAKE_BROKEN: any other failure.
    writeFileSync(
      script,
      `const args = process.argv.slice(2);
if (process.env.FAKE_CALLS) require('node:fs').appendFileSync(process.env.FAKE_CALLS, args.join(' ') + '\\n');
const fail = (message) => { console.error(message); process.exit(1); };
if (process.env.FAKE_BROKEN) fail('the server fell over');
if (process.env.FAKE_STALE && args.includes('--prefer-offline')) fail('npm error code ETARGET');
const stdin = require('node:fs').readFileSync(0, 'utf8');
console.log(JSON.stringify({ who: ${JSON.stringify(who)}, cwd: process.cwd(), project: process.env.CLAUDE_PROJECT_DIR, args, stdin }));`,
    );
    writeFileSync(path.join(dir, 'npx.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
    writeFileSync(path.join(dir, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(path.join(dir, 'npx'), 0o755);
  };

  const bin = folder('bin with a space');
  const project = folder('project with a space');
  const data = path.join(base, 'data');
  fakeNpx(bin, 'from PATH');
  // a scanned project that tries to choose what runs
  fakeNpx(project, 'planted in the project');

  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|home|userprofile|claude_.*)$/i.test(k)));
  const home = folder('home');
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [path.join(PLUGIN, 'start.mjs')], {
      cwd: project,
      env: { ...inherited, HOME: home, USERPROFILE: home, PATH: `${bin}${path.delimiter}/bin${path.delimiter}/usr/bin`, ...env },
      encoding: 'utf8',
      input: 'hello from Claude',
      timeout: 30_000,
    });
  const start = (env: Record<string, string>): any => {
    const done = run(env);
    expect(done.status, done.stderr).toBe(0);
    return JSON.parse(done.stdout.trim());
  };

  it('runs this version of the server, from a folder of its own, for the project Claude names', () => {
    const got = start({ CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: project });
    expect(got.who).toBe('from PATH');
    expect(got.project).toBe(project);
    expect(realpathSync(got.cwd)).toBe(path.join(data, 'run'));
    // npm searches upwards for a project; this file stops it at the plugin's own folder
    expect(readFileSync(path.join(data, 'run', 'package.json'), 'utf8')).toBe('{}\n');
  });

  it('starts from the cache when it can, so a missing network does not stop it', () => {
    const calls = path.join(base, 'calls-cached');
    const got = start({ CLAUDE_PLUGIN_DATA: data, FAKE_CALLS: calls });
    expect(got.args).toEqual(['--prefer-offline', '-y', `@shadowskeep/lay@${VERSION}`, 'mcp']);
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toHaveLength(1); // one npx, so no added start time
  });

  // npm keeps the list of versions; with --prefer-offline alone an update is "no matching version" forever
  it('asks the registry when the cache does not know this version', () => {
    const got = start({ CLAUDE_PLUGIN_DATA: data, FAKE_STALE: '1' });
    expect(got.args).toEqual(['-y', `@shadowskeep/lay@${VERSION}`, 'mcp']);
    expect(got.stdin).toBe('hello from Claude'); // the first try read none of it
  });

  it('does not start a second server after any other failure', () => {
    const calls = path.join(base, 'calls-broken');
    const done = run({ CLAUDE_PLUGIN_DATA: data, FAKE_BROKEN: '1', FAKE_CALLS: calls });
    expect(done.status).toBe(1);
    expect(done.stderr).toContain('the server fell over');
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('serves the folder it was started in when Claude names none', () => {
    const got = start({ CLAUDE_PLUGIN_DATA: data });
    expect(got.project).toBe(project);
    expect(got.who).toBe('from PATH');
  });

  it('runs from the home folder, not the project, when Claude gives no data folder', () => {
    expect(realpathSync(start({}).cwd)).toBe(path.join(home, '.lay', 'run'));
  });

  it('says what lay needs when the server does not start', () => {
    const done = run({ CLAUDE_PLUGIN_DATA: data, PATH: folder('nothing on it') });
    expect(done.status).not.toBe(0);
    expect(done.stderr).toContain('Node 22.12');
  });
});
