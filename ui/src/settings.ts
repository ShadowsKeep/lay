/**
 * The settings of this page: what they are, what was saved, and how they are searched. Kept in the browser, or in the
 * desktop app; never in a project. Pure (unit tested).
 */
import type { WindowPreset } from '../../src/live/types';
import { WINDOW_KEYS } from './live/api';
import { DEFAULT_MAP_LIMIT } from './util';

export interface Values {
  'workbench.colorTheme': 'dark' | 'light' | 'system';
  'workbench.startupEditor': 'none' | 'welcomePage';
  'workbench.startPage': 'auto' | 'system' | 'code';
  'workbench.editor.enablePreview': boolean;
  'workbench.panel.openOnPick': boolean;
  'systemMap.startView': 'auto' | 'overview' | 'whole';
  'systemMap.hideWorkedOutLinks': boolean;
  'systemMap.showKey': boolean;
  'codeMap.showOutsidePackages': boolean;
  'codeMap.hideTests': boolean;
  'codeMap.mostParts': number;
  'live.enabled': boolean;
  'live.timeWindow': WindowPreset;
}

export type SettingId = keyof Values;
export type Saved = Partial<Values>;

interface Base {
  id: SettingId;
  category: string;
  name: string;
  about: string;
  /** Only for lay's own window. */
  inApp?: true;
}
export type Setting = Base &
  (
    | { kind: 'check'; normal: boolean }
    | { kind: 'choice'; normal: string; options: ReadonlyArray<{ value: string; label: string }> }
    | { kind: 'number'; normal: number; min: number; max: number }
  );

/** The list at the left. */
export const GROUPS: ReadonlyArray<{ title: string; categories: readonly string[] }> = [
  { title: 'Workbench', categories: ['Workbench', 'Workbench › Editor', 'Workbench › Panel'] },
  { title: 'Maps', categories: ['System Map', 'Code Map'] },
  { title: 'Live Traffic', categories: ['Live'] },
];

const WINDOW_NAMES: Record<WindowPreset, string> = { '15m': '15 minutes', '1h': '1 hour', '24h': '24 hours', '7d': '7 days' };

export const SETTINGS: readonly Setting[] = [
  {
    id: 'workbench.colorTheme', category: 'Workbench', name: 'Color Theme', kind: 'choice', normal: 'system',
    about: 'Specifies the color theme used in the workbench.',
    options: [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'Same as the Computer' }],
  },
  {
    id: 'workbench.startupEditor', category: 'Workbench', name: 'Startup Editor', kind: 'choice', normal: 'welcomePage', inApp: true,
    about: 'Controls which page is shown at startup, when no folder is open.',
    options: [{ value: 'none', label: 'None' }, { value: 'welcomePage', label: 'Welcome Page' }],
  },
  {
    id: 'workbench.startPage', category: 'Workbench', name: 'Start Page', kind: 'choice', normal: 'auto',
    about: 'Controls which map is shown when a folder is opened, when no page was open before.',
    options: [{ value: 'auto', label: 'System Map, or Code Map without parts' }, { value: 'system', label: 'System Map' }, { value: 'code', label: 'Code Map' }],
  },
  {
    id: 'workbench.editor.enablePreview', category: 'Workbench › Editor', name: 'Enable Preview', kind: 'check', normal: true,
    about: 'Controls whether pages open in one preview tab, shown in italics, which the next page takes over. Double click a tab to keep it.',
  },
  {
    id: 'workbench.panel.openOnPick', category: 'Workbench › Panel', name: 'Open On Pick', kind: 'check', normal: true,
    about: 'Controls whether the panel opens with the details when you pick something on the System map. A panel you closed stays closed.',
  },
  {
    id: 'systemMap.startView', category: 'System Map', name: 'Start View', kind: 'choice', normal: 'auto',
    about: 'Controls whether the System map starts with an overview of your apps or with every part at once.',
    options: [{ value: 'auto', label: 'Overview above 60 parts' }, { value: 'overview', label: 'Overview' }, { value: 'whole', label: 'Every Part' }],
  },
  {
    id: 'systemMap.hideWorkedOutLinks', category: 'System Map', name: 'Hide Worked Out Links', kind: 'check', normal: false,
    about: 'Controls whether links that lay worked out from a name or a habit, and did not see in the code, start hidden.',
  },
  {
    id: 'systemMap.showKey', category: 'System Map', name: 'Show Key', kind: 'check', normal: true,
    about: 'Controls whether the map explains its lines in the bottom left corner.',
  },
  {
    id: 'codeMap.showOutsidePackages', category: 'Code Map', name: 'Show Outside Packages', kind: 'check', normal: false,
    about: 'Controls whether the Code map starts with the packages your code uses.',
  },
  {
    id: 'codeMap.hideTests', category: 'Code Map', name: 'Hide Tests', kind: 'check', normal: false,
    about: 'Controls whether the Code map starts without tests.',
  },
  {
    id: 'codeMap.mostParts', category: 'Code Map', name: 'Most Parts', kind: 'number', normal: DEFAULT_MAP_LIMIT, min: 0, max: 100_000,
    about: 'Controls how many boxes the Code map draws at once, to stay quick on a big project. 0 draws all of them.',
  },
  {
    id: 'live.enabled', category: 'Live', name: 'Enabled', kind: 'check', normal: true,
    about: 'Controls whether live traffic is shown on the pages about your parts, when lay receives any.',
  },
  {
    id: 'live.timeWindow', category: 'Live', name: 'Time Window', kind: 'choice', normal: '1h',
    about: 'Controls how far back live traffic is counted.',
    options: WINDOW_KEYS.map((value) => ({ value, label: WINDOW_NAMES[value] })),
  },
];

const byId = new Map<string, Setting>(SETTINGS.map((s) => [s.id, s]));
export const settingOf = (id: SettingId): Setting => byId.get(id)!;

/** Undefined for what makes no sense. */
function cleaned(s: Setting, value: unknown): unknown {
  if (s.kind === 'check') return typeof value === 'boolean' ? value : undefined;
  if (s.kind === 'choice') return s.options.some((o) => o.value === value) ? value : undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value < s.min ? undefined : Math.min(s.max, Math.round(value));
}

export function valueOf<K extends SettingId>(saved: Saved, id: K): Values[K] {
  return (saved[id] ?? settingOf(id).normal) as Values[K];
}

/** `value` undefined: back to the default, which is not saved. */
export function withSetting(saved: Saved, id: SettingId, value: unknown): Saved {
  const { [id]: _, ...rest } = saved;
  const clean = cleaned(settingOf(id), value);
  return clean === undefined || clean === settingOf(id).normal ? rest : { ...rest, [id]: clean };
}

/** `old`: what 0.5.1 kept under names of its own. It counts until something is saved here. */
export function readSettings(text: string | null, old?: { theme: string | null; liveWindow: string | null }): Saved {
  let from: unknown = null;
  try {
    from = JSON.parse(text ?? 'null');
  } catch {
    /* damaged: as if nothing was saved */
  }
  if (text === null && old) from = { 'workbench.colorTheme': old.theme, 'live.timeWindow': old.liveWindow };
  if (!from || typeof from !== 'object') return {};
  let saved: Saved = {};
  for (const { id } of SETTINGS) if (Object.hasOwn(from, id)) saved = withSetting(saved, id, (from as Record<string, unknown>)[id]);
  return saved;
}

/** As in VS Code: every word must be there; `@modified` and `@id:` narrow it. */
export function findSettings(query: string, saved: Saved = {}, inApp = false): Setting[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const modified = words.includes('@modified');
  const id = words.find((w) => w.startsWith('@id:'))?.slice(4);
  const text = words.filter((w) => !w.startsWith('@'));
  return SETTINGS.filter((s) => {
    if (s.inApp && !inApp) return false;
    if (modified && saved[s.id] === undefined) return false;
    if (id !== undefined && s.id.toLowerCase() !== id) return false;
    const all = `${s.id} ${s.category} ${s.name} ${s.about} ${s.kind === 'choice' ? s.options.map((o) => o.label).join(' ') : ''}`.toLowerCase();
    // the name counts before the text: "theme" is about the setting with that name
    const named = text.length > 0 && SETTINGS.some((x) => text.every((w) => `${x.id} ${x.category} ${x.name}`.toLowerCase().includes(w)));
    return text.every((w) => (named ? `${s.id} ${s.category} ${s.name}`.toLowerCase() : all).includes(w));
  });
}

export const settingJson = (id: SettingId, value: unknown): string => `${JSON.stringify(id)}: ${JSON.stringify(value)}`;
export const changedJson = (saved: Saved): string => JSON.stringify(saved, null, 2);
