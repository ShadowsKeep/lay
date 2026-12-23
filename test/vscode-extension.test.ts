import { afterEach, describe, expect, it, vi } from 'vitest';
import { TouchesView } from '../vscode/src/extension.js';
import type { LayServers } from '../vscode/src/server.js';
import { Uri, workspace } from './helpers/vscode-stub.js';

const editor = (fsPath: string) => ({ document: { uri: Uri.file(fsPath) } }) as never;
const tick = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => vi.unstubAllGlobals());

describe('TouchesView', () => {
  it('keeps listening to the folder on screen when a slower folder finishes afterwards', async () => {
    workspace.workspaceFolders = [{ uri: Uri.file('/a') }, { uri: Uri.file('/b') }];
    const listening: { url: string; signal: AbortSignal }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { signal: AbortSignal }) => {
      if (!url.endsWith('/api/events')) return { status: 404, ok: false };
      listening.push({ url, signal: init!.signal });
      return { body: (async function* () { await new Promise(() => {}); })() };
    });
    const ready: Record<string, (url: string) => void> = {};
    const lay = { url: (folder: string) => new Promise<string>((resolve) => (ready[folder] = resolve)), stopped: () => undefined } as unknown as LayServers;
    const view = new TouchesView(lay);
    view.tree = {} as never;

    view.follow(editor('/a/x.ts'));
    view.getChildren();
    view.follow(editor('/b/y.ts'));
    view.getChildren();
    ready['/b']!('http://b');
    await tick();
    ready['/a']!('http://a');
    await tick();

    expect(listening.filter((l) => !l.signal.aborted).map((l) => l.url)).toEqual(['http://b/api/events']);
  });
});
