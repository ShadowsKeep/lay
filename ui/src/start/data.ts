/** What the page without a folder knows, and what it asks of the app. Every command is one of desktop/src-tauri/src. */
import { useEffect, useReducer } from 'preact/hooks';
import { NO_TABS, pageKey } from '../tabs';
import { openPage, store } from '../state';
import { valueOf } from '../settings';
import { openingOf, type Kit, type Known, type LibraryKit, type Project, type Status } from './model';

export interface Notice {
  id: number;
  tone: 'error' | 'note';
  text: string;
}

export interface StartData {
  projects: readonly Known[];
  /** Undefined until they were read. */
  kits?: readonly Kit[];
  library: readonly LibraryKit[];
  builtin: readonly string[];
  /** What is wrong with kits on this computer. */
  problems: readonly string[];
  /** What lay said while it read the last folder. */
  log: readonly string[];
  /** At the bottom right, until they are closed. */
  notices: readonly Notice[];
}

let data: StartData = { projects: [], library: [], builtin: [], problems: [], log: [], notices: [] };
const listeners = new Set<() => void>();
const set = (patch: Partial<StartData>) => {
  data = { ...data, ...patch };
  for (const on of [...listeners]) on();
};

export const start = {
  get: () => data,
  subscribe(on: () => void) {
    listeners.add(on);
    return () => void listeners.delete(on);
  },
};

export function useStart(): StartData {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const shown = start.get();
  useEffect(() => {
    const off = start.subscribe(() => draw(0));
    if (start.get() !== shown) draw(0);
    return off;
  }, []);
  return start.get();
}

// ------------------------------------------------------------------ the app

declare global {
  interface Window {
    __TAURI__?: {
      core: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> };
      event: { listen(event: string, on: (e: { payload: unknown }) => void): Promise<() => void> };
    };
  }
}

const invoke = <T,>(command: string, args?: Record<string, unknown>) => window.__TAURI__!.core.invoke(command, args) as Promise<T>;
export const listen = (event: string, on: (payload: unknown) => void): void => void window.__TAURI__?.event.listen(event, (e) => on(e.payload));

let notices = 0;
export function say(text: string, tone: Notice['tone'] = 'error'): void {
  if (!data.notices.some((n) => n.text === text)) set({ notices: [...data.notices, { id: ++notices, tone, text }] });
}
export const dismiss = (id: number): void => set({ notices: data.notices.filter((n) => n.id !== id) });

/** Undefined when it was refused: a notice says why. Null is an answer too: a dialog that was closed. */
async function ask<T>(command: string, args?: Record<string, unknown>): Promise<T | undefined> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
    return undefined;
  }
}

// ------------------------------------------------------------------ opening a folder

function welcome(): void {
  if (valueOf(store.state.settings, 'workbench.startupEditor') === 'welcomePage' && !store.state.main.tabs.length) openPage({ kind: 'welcome' });
}

/** What the app is doing: asked again and again while the page is open. */
export async function look(): Promise<void> {
  const status = await invoke<Status>('status').catch(() => null);
  if (!status) return;
  const before = store.state.opening;
  const opening = openingOf(status);
  // a new folder begins with an empty log; when it was left, what was said stays to be read
  if ((opening || status.log.length) && status.log.join('\n') !== data.log.join('\n')) set({ log: status.log });
  if (!opening && !before) return;
  store.set({ opening });
  // a folder takes the place of what was open, and gives it back when it was stopped
  if (opening && (!before || (before.phase === 'failed' && opening.phase !== 'failed'))) store.set({ main: NO_TABS });
  if (before && !opening) {
    const { tabs, active, recent } = store.state.main;
    if (tabs.length && active < 0) openPage((tabs.find((t) => pageKey(t.page) === recent[0]) ?? tabs[0]).page);
    welcome();
    void readProjects();
  }
}

export async function begin(): Promise<void> {
  await look();
  if (!store.state.opening) welcome();
}

const onTheirWay = new Set<string>();
/** What goes wrong is in the next status. A second click on the same folder adds nothing. */
export async function openFolder({ folder, config }: Project): Promise<void> {
  const which = JSON.stringify([folder, config]);
  if (onTheirWay.has(which)) return;
  onTheirWay.add(which);
  await ask('open', { project: { folder, config } });
  await look();
  onTheirWay.delete(which);
}

export async function openWithSettings(folder: string): Promise<void> {
  const config = await ask<string | null>('pick_config');
  if (config) await openFolder({ folder, config });
}

export async function stop(): Promise<void> {
  await ask('cancel');
  await look();
}

let readings = 0;
export async function readProjects(): Promise<void> {
  const mine = ++readings;
  const recent = (await ask<Known[] | null>('recent')) ?? [];
  if (mine !== readings) return;
  const known = new Map(data.projects.map((p) => [p.folder, p]));
  set({ projects: recent.map((p) => ({ ...known.get(p.folder), ...p })) });
  if (!recent.length) return;
  // the counts come from the saved scans, a moment later; without them the list is still of use
  const more = await invoke<Known[] | null>('projects').catch(() => null);
  if (more && mine === readings) set({ projects: more });
}

export async function forget(folder: string): Promise<void> {
  await ask('forget', { folder });
  await readProjects();
}

// ------------------------------------------------------------------ kits

export async function readKits(): Promise<void> {
  const [packs, library] = await Promise.all([ask<{ kits?: Kit[]; builtin?: string[]; problems?: string[] } | null>('packs'), ask<{ kits?: LibraryKit[] } | null>('kit_library')]);
  set({ kits: packs?.kits ?? data.kits ?? [], builtin: packs?.builtin ?? data.builtin, problems: packs?.problems ?? [], library: library?.kits ?? data.library });
}

/** True when it was done: null means the person said no in the app's own dialog. */
async function change(command: string, args?: Record<string, unknown>): Promise<boolean> {
  const answer = await ask(command, args);
  if (answer === undefined) return false;
  await readKits();
  return answer !== null;
}

export const addKit = (kit: string): Promise<boolean> => change('kit_add', { kit });
export const removeKit = (kit: string): Promise<boolean> => change('kit_remove', { kit });
export const allowCode = (kit: string, pack: string, sha256: string): Promise<boolean> => change('kit_trust', { kit, pack, sha256 });
export const switchOff = (kit: string, pack: string): Promise<boolean> => change('kit_untrust', { kit, pack });
export const importKit = (): Promise<boolean> => change('kit_import');
export const pickKit = () => ask<{ kit: Kit; replaces: boolean } | null>('kit_preview');
export const saveKit = (folder: string, name: string, settings: boolean) => ask<string | null>('kit_export', { folder, name, settings });

/** The text of a pack's code. Nothing in it is run. */
export async function codeOf(kit: string, pack: string): Promise<string | undefined> {
  const shown = await ask<{ kit?: Kit }>('kit_show', { kit });
  return shown?.kit?.packs.find((p) => p.name === pack)?.source;
}

export const aiSetup = () => ask<{ command: string; json: string }>('ai_setup');
export const saveSkill = () => ask<string | null>('save_skill');
