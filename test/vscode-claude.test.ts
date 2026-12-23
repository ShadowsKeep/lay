import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { type ConnectDeps, PLUGIN, connectClaude, runnable } from '../vscode/src/claude.js';

const ADD = 'plugin marketplace add ShadowsKeep/lay';
const INSTALL = 'plugin install lay@shadowskeep-lay';

/** A machine with everything on it; `answers` says what each command does, by its arguments. */
function machine(answers: Record<string, { code?: number; stdout?: string; stderr?: string }> = {}, over: Partial<ConnectDeps> = {}) {
  const calls: string[] = [];
  const deps: ConnectDeps = {
    find: (name) => `/bin/${name}`,
    bundled: () => undefined,
    run: async (program, args) => {
      const command = args.join(' ');
      calls.push(`${program} ${command}`);
      const usual = command === '--version' ? { stdout: 'v24.1.0\n' } : command === 'plugin list --json' ? { stdout: '[]' } : {};
      return { code: 0, stdout: '', stderr: '', ...usual, ...answers[command] };
    },
    confirm: vi.fn(async () => true),
    ...over,
  };
  return { deps, calls };
}
const listed = (enabled: boolean) => ({ 'plugin list --json': { stdout: JSON.stringify([{ id: PLUGIN, enabled }]) } });
const asked = ['/bin/node --version', '/bin/claude plugin list --json'];

describe('connectClaude', () => {
  it('adds the marketplace and installs, after showing both commands', async () => {
    const { deps, calls } = machine();
    await expect(connectClaude(deps)).resolves.toEqual({ kind: 'installed' });
    expect(deps.confirm).toHaveBeenCalledWith([`claude ${ADD}`, `claude ${INSTALL}`]);
    expect(calls).toEqual([...asked, `/bin/claude ${ADD}`, `/bin/claude ${INSTALL}`]);
  });

  it('changes nothing until the person agrees', async () => {
    const { deps, calls } = machine({}, { confirm: async () => false });
    await expect(connectClaude(deps)).resolves.toEqual({ kind: 'cancelled' });
    expect(calls).toEqual(asked);
  });

  it('says so when it is connected already, and enables a disabled plugin', async () => {
    const on = machine(listed(true));
    await expect(connectClaude(on.deps)).resolves.toEqual({ kind: 'already' });
    expect(on.calls).toEqual(asked);
    const off = machine(listed(false));
    await expect(connectClaude(off.deps)).resolves.toEqual({ kind: 'enabled' });
    expect(off.deps.confirm).toHaveBeenCalledWith([`claude plugin enable ${PLUGIN}`]);
    expect(off.calls).toEqual([...asked, `/bin/claude plugin enable ${PLUGIN}`]);
  });

  it('does not call a plugin connected when Claude says it does not load', async () => {
    const list = (errors: string[]) => ({ 'plugin list --json': { stdout: JSON.stringify([{ id: PLUGIN, enabled: true, errors }]) } });
    await expect(connectClaude(machine(list(['missing start.mjs'])).deps)).resolves.toEqual({
      kind: 'failed',
      command: 'claude plugin list --json',
      output: 'lay’s plugin does not load: missing start.mjs',
    });
    await expect(connectClaude(machine(list([])).deps)).resolves.toEqual({ kind: 'already' });
  });

  it('offers to install when it cannot read the list, never claiming to be connected', async () => {
    for (const stdout of ['not json', '{"plugins":[]}', '[null]']) {
      const { deps } = machine({ 'plugin list --json': { stdout } }, { confirm: async () => false });
      await expect(connectClaude(deps)).resolves.toEqual({ kind: 'cancelled' });
    }
  });

  it('names the command that failed and stops there', async () => {
    const { deps, calls } = machine({ [ADD]: { code: 1, stderr: 'could not reach github.com\n' } });
    await expect(connectClaude(deps)).resolves.toEqual({ kind: 'failed', command: `claude ${ADD}`, output: 'could not reach github.com' });
    expect(calls.at(-1)).toBe(`/bin/claude ${ADD}`);
  });

  it('reports a command that could not be run at all', async () => {
    const { deps } = machine({}, { run: async (_program, args) => (args[0] === '--version' ? { code: 0, stdout: 'v24.1.0', stderr: '' } : Promise.reject(new Error('spawn ENOENT'))) });
    await expect(connectClaude(deps)).resolves.toEqual({ kind: 'failed', command: `claude ${ADD}`, output: 'spawn ENOENT' });
  });

  it('uses the Claude inside the Claude Code extension when there is none on PATH', async () => {
    const { deps, calls } = machine(listed(true), { find: (name) => (name === 'claude' ? undefined : `/bin/${name}`), bundled: () => '/ext/claude' });
    await expect(connectClaude(deps)).resolves.toEqual({ kind: 'already' });
    expect(calls.at(-1)).toBe('/ext/claude plugin list --json');
  });

  it('gives the commands to run by hand when there is no Claude', async () => {
    const { deps, calls } = machine({}, { find: () => undefined });
    await expect(connectClaude(deps)).resolves.toEqual({ kind: 'noClaude', commands: [`claude ${ADD}`, `claude ${INSTALL}`] });
    expect(calls).toEqual([]);
  });

  it('says what the plugin needs that is not there', async () => {
    const none = machine({}, { find: (name) => (name === 'claude' ? '/bin/claude' : undefined) });
    await expect(connectClaude(none.deps)).resolves.toEqual({ kind: 'missing', what: ['Node 22.12 or newer', 'npx', 'git'] });
    for (const version of ['v22.11.0', 'v20.19.0', 'junk']) {
      const old = machine({ '--version': { stdout: version } });
      await expect(connectClaude(old.deps)).resolves.toEqual({ kind: 'missing', what: ['Node 22.12 or newer'] });
    }
    for (const version of ['v22.12.0', 'v26.12.1']) {
      const fine = machine({ '--version': { stdout: version }, ...listed(true) });
      await expect(connectClaude(fine.deps)).resolves.toEqual({ kind: 'already' });
    }
  });
});

describe('runnable', () => {
  const env = { SystemRoot: 'C:\\Windows' };

  it('runs a program as it is, and a batch file through cmd.exe with its path quoted', () => {
    expect(runnable('C:\\a b\\claude.exe', ['plugin', 'list'], 'win32', env)).toEqual({ file: 'C:\\a b\\claude.exe', args: ['plugin', 'list'] });
    expect(runnable('/usr/bin/claude.cmd', ['x'], 'linux', env)).toEqual({ file: '/usr/bin/claude.cmd', args: ['x'] });
    expect(runnable('C:\\a b\\claude.CMD', ['plugin', 'list'], 'win32', env)).toEqual({
      file: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '""C:\\a b\\claude.CMD" plugin list"'],
      windowsVerbatimArguments: true,
    });
  });

  it.skipIf(process.platform !== 'win32')('really runs a batch file in a folder with spaces and &', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'lay-cmd-'));
    const folder = path.join(dir, 'a & b');
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'claude.cmd'), '@echo got %*\r\n');
    const run = runnable(path.join(folder, 'claude.cmd'), ADD.split(' '), 'win32', process.env);
    const { stdout } = await promisify(execFile)(run.file, run.args, { windowsVerbatimArguments: run.windowsVerbatimArguments });
    expect(stdout.trim()).toBe(`got ${ADD}`);
    rmSync(dir, { recursive: true, force: true });
  });
});
