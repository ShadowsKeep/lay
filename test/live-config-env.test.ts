/** A project's own lay.config.json may not choose which secret `lay live` sends to the Twenty server. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLive } from '../src/live/cli.js';
import { loadLiveConfigDetailed } from '../src/live/config.js';
import type { LiveCliDeps, LiveCliIO } from '../src/live/types.js';
import { KEY, startMockTwenty, twentySystem, type Mock } from './fixtures/live-twenty/mock-server.js';

const OTHER = 'unrelated-secret-do-not-send';
const deps: LiveCliDeps = { loadSystem: async () => twentySystem(), now: () => new Date('2026-12-11T12:00:00.000Z') };

let base: string;
let root: string;
let mock: Mock | undefined;
beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'lay config env '));
  root = path.join(base, 'project');
  await mkdir(root);
  for (const name of ['LAY_TWENTY_URL', 'LAY_TWENTY_KEY', 'TWENTY_API_URL', 'TWENTY_API_KEY']) vi.stubEnv(name, '');
  vi.stubEnv('OTHER_SECRET', OTHER);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await mock?.close();
  mock = undefined;
  await rm(base, { recursive: true, force: true, maxRetries: 5 });
});

const write = (file: string, live: object): Promise<void> => writeFile(file, JSON.stringify({ live }));
const projectConfig = (live: object): Promise<void> => write(path.join(root, 'lay.config.json'), live);

/** Both places the "twenty" source takes its options from. */
const forms: Array<[string, (options: object) => object]> = [
  ['live.twenty', (options) => ({ twenty: options })],
  ['live.sources', (options) => ({ sources: [{ use: 'twenty', options }] })],
];

const optionsOf = (live: ReturnType<typeof loadLiveConfigDetailed>['config']): unknown => {
  const entry = live.sources?.[0];
  return live.twenty ?? (typeof entry === 'object' ? entry.options : entry);
};

describe.each(forms)('the variables named for Twenty in %s', (_where, form) => {
  it('are taken from the project file only when they start with LAY_ or TWENTY_', async () => {
    await projectConfig(form({ urlEnv: 'LAY_MY_URL', keyEnv: 'TWENTY_MY_KEY', pageSize: 2 }));
    const kept = loadLiveConfigDetailed(root);
    expect(optionsOf(kept.config)).toEqual({ urlEnv: 'LAY_MY_URL', keyEnv: 'TWENTY_MY_KEY', pageSize: 2 });
    expect(kept.warnings).toEqual([]);

    for (const name of ['OTHER_SECRET', 'MY_LAY_KEY', 'lay_key', 'LAYKEY', '']) {
      await projectConfig(form({ urlEnv: name, keyEnv: name, pageSize: 2 }));
      const dropped = loadLiveConfigDetailed(root);
      expect(optionsOf(dropped.config), name).toEqual({ pageSize: 2 });
      expect(dropped.warnings, name).toHaveLength(2);
      expect(dropped.warnings.join('\n')).toContain('--config');
      // what was written may be a key itself: it is not repeated
      if (name) expect(dropped.warnings.join('\n')).not.toContain(name);
    }
  });

  it('are never lay\'s own token or address, however they are spelled', async () => {
    // Windows finds LAY_TOKEN by "LAY_token" too
    for (const name of ['LAY_TOKEN', 'LAY_token', 'LAY_URL', 'LAY_Url']) {
      await projectConfig(form({ urlEnv: name, keyEnv: name, pageSize: 2 }));
      const dropped = loadLiveConfigDetailed(root);
      expect(optionsOf(dropped.config), name).toEqual({ pageSize: 2 });
      expect(dropped.warnings, name).toHaveLength(2);
    }
  });

  it('may be anything in a file named with --config', async () => {
    const own = path.join(base, 'mine.json');
    await write(own, form({ urlEnv: 'CRM_URL', keyEnv: 'OTHER_SECRET' }));
    const loaded = loadLiveConfigDetailed(root, own);
    expect(optionsOf(loaded.config)).toEqual({ urlEnv: 'CRM_URL', keyEnv: 'OTHER_SECRET' });
    expect(loaded.warnings).toEqual([]);
  });

  it('decides what lay live pull sends to the server', async () => {
    // one object the server has, so both pulls ask it (missing ones are remembered for a URL)
    mock = await startMockTwenty({ jobHeartbeats: { fields: ['functionName', 'lastStatus', 'lastRunAt', 'lastDurationMs'], rows: [] } });
    vi.stubEnv('LAY_TWENTY_URL', mock.url);
    vi.stubEnv('LAY_TWENTY_KEY', KEY);
    const pull = async (code: number, extra: string[] = []): Promise<string> => {
      let err = '';
      const io: LiveCliIO = { cwd: root, stdout: () => undefined, stderr: (t) => void (err += t) };
      const exit = await runLive(['pull', '--source', 'twenty', ...extra], io, deps);
      expect(exit, err).toBe(code);
      return err;
    };
    const sent = (): string[] => [...new Set(mock!.requests.splice(0).map((r) => r.authorization))];

    await projectConfig(form({ keyEnv: 'OTHER_SECRET' }));
    const err = await pull(0);
    expect(err).toContain('keyEnv is ignored');
    expect(err).not.toContain(OTHER);
    expect(sent()).toEqual([`Bearer ${KEY}`]);

    // the user's own file may name it
    const own = path.join(base, 'mine.json');
    await write(own, form({ keyEnv: 'OTHER_SECRET' }));
    // the stand-in refuses it, as it is not its key: what counts is what was sent
    await pull(2, ['--config', own]);
    expect(sent()).toEqual([`Bearer ${OTHER}`]);
  });
});
