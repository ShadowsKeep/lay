import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Status } from './model';

type All = { S: typeof import('../state'); D: typeof import('./data') };
let all: All;
let asked: Array<[string, unknown]>;
let answers: Record<string, unknown>;
const shop = { folder: 'C:\\work\\shop', config: null };
const idle: Status = { state: 'idle', project: null, seconds: 0, log: [], error: null };
const tabs = () => all.S.store.state.main.tabs.map((t) => t.page.kind);

async function load(settings = '{}'): Promise<void> {
  vi.resetModules();
  const kept = new Map([['lay.settings', settings]]);
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  const invoke = async (command: string, args?: unknown) => {
    asked.push([command, args]);
    const answer = answers[command];
    if (answer instanceof Error) throw answer.message;
    return answer ?? null;
  };
  vi.stubGlobal('window', { innerWidth: 1400, matchMedia: () => ({ matches: true, addEventListener: () => {} }), localStorage: storage, sessionStorage: storage, addEventListener: () => {}, layDesktop: { recent: [] }, __TAURI__: { core: { invoke }, event: { listen: async () => () => {} } } });
  vi.stubGlobal('location', { hash: '', search: '', pathname: '/' });
  all = { S: await import('../state'), D: await import('./data') };
  all.S.withoutFolder();
}
beforeEach(async () => {
  asked = [];
  answers = { status: idle };
  await load();
});
afterEach(() => vi.unstubAllGlobals());

describe('the start', () => {
  it('is the Welcome page', async () => {
    await all.D.begin();
    expect(tabs()).toEqual(['welcome']);
    await all.D.look();
    all.S.closePages('all');
    await all.D.look();
    expect(tabs()).toEqual([]);
  });

  it('is empty when the setting says so', async () => {
    await load('{"workbench.startupEditor":"none"}');
    await all.D.begin();
    expect(tabs()).toEqual([]);
  });

  it('shows how far a scan is that runs already', async () => {
    answers.status = { ...idle, state: 'scanning', project: shop, seconds: 3 };
    await all.D.begin();
    expect(tabs()).toEqual([]);
    expect(all.S.store.state.opening).toMatchObject({ folder: shop.folder, phase: 'scanning', seconds: 3 });
  });
});

describe('a scan', () => {
  it('takes the place of what was open, and gives it back when it is stopped', async () => {
    await all.D.begin();
    answers.status = { ...idle, state: 'scanning', project: shop };
    await all.D.look();
    expect([tabs(), all.S.store.state.opening?.phase]).toEqual([[], 'scanning']);
    all.S.openPage({ kind: 'ai' });
    answers.status = { ...idle, state: 'opening', project: shop };
    await all.D.look();
    expect(tabs()).toEqual(['ai']);
    all.S.closePages('all');
    answers.status = { ...idle, project: shop };
    await all.D.look();
    expect([tabs(), all.S.store.state.opening]).toEqual([['welcome'], null]);
  });

  it('that failed says why, until something else is opened', async () => {
    await all.D.begin();
    answers.status = { ...idle, state: 'scanning', project: shop };
    await all.D.look();
    answers.status = { ...idle, project: shop, error: 'Node.js was not found.' };
    await all.D.look();
    await all.D.look();
    expect([tabs(), all.S.store.state.opening]).toMatchObject([[], { phase: 'failed', error: 'Node.js was not found.' }]);
  });
});

describe('what was asked for', () => {
  it('and refused is said in a notice, once', async () => {
    answers.kit_remove = new Error('kit "x" is not there');
    await all.D.removeKit('x');
    await all.D.removeKit('x');
    expect(all.D.start.get().notices.map((n) => n.text)).toEqual(['kit "x" is not there']);
    all.D.dismiss(all.D.start.get().notices[0].id);
    expect(all.D.start.get().notices).toEqual([]);
  });

  it('is followed by the lists again when it changed them', async () => {
    answers.packs = { kits: [{ name: 'php', packs: [] }], builtin: ['env'], problems: ['kit "old" is damaged'] };
    answers.kit_library = { kits: [] };
    answers.kit_add = { kit: { name: 'php' } };
    await all.D.addKit('php');
    expect(asked.map(([command]) => command)).toEqual(['kit_add', 'packs', 'kit_library']);
    expect(all.D.start.get()).toMatchObject({ kits: [{ name: 'php' }], builtin: ['env'], problems: ['kit "old" is damaged'] });
  });

  it('shows the plain list of folders first, and then what is known of them', async () => {
    answers.recent = [shop];
    answers.projects = [{ ...shop, counts: { nodes: 1, links: 0, errors: 0, warnings: 0 } }];
    const seen: number[] = [];
    all.D.start.subscribe(() => void seen.push(all.D.start.get().projects.filter((p) => p.counts).length));
    await all.D.readProjects();
    expect(seen).toEqual([0, 1]);
    answers.projects = new Error('no node');
    await all.D.readProjects();
    expect(all.D.start.get().projects).toHaveLength(1);
    expect(all.D.start.get().notices).toEqual([]);
  });
});
