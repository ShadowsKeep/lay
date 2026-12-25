/** What can be done with a file, a class or a function: the same menu in every list. */
import { api } from '../api';
import { copy } from '../copy';
import { openInEditor } from '../editor';
import type { MenuItem } from '../frame/Menu';
import { openPage, requestShow, setExpanded, startCalls, store } from '../state';

const pick = (id: string) => ({ selection: { type: 'entity' as const, id } });

/** Opens the folders around it, so that it has a box of its own on the map. */
export function showOnCodeMap(id: string): void {
  openPage({ kind: 'map' }, false, pick(id));
  requestShow();
  api.entity(id).then(
    (d) => {
      if (d.test) store.set({ hideTests: false });
      setExpanded([...new Set([...store.state.expanded, ...(d.ancestors ?? []).map((a) => a.id).filter((a) => !a.startsWith('project:'))])]);
      requestShow();
    },
    () => {}, // it is picked all the same, and the details say why it cannot be shown
  );
}

export const showCalls = startCalls;

/** The whole project, and what comes from outside, have no box of their own on the map. */
export const hasBox = (id: string): boolean => !/^(project|ext|group):/.test(id);

export const showAbout = (id: string): void => openPage({ kind: 'summary' }, false, pick(id));

const FOLDERS = ['project', 'package', 'chunk', 'external'];

/** Where something is: in an id is only the file. */
async function placeOf(id: string, file: string): Promise<{ file: string; line: number }> {
  const { entity } = await api.entity(id);
  return { file: entity.file ?? file, line: entity.range?.start.line ?? 1 };
}

function open(e: { id: string; file?: string; line?: number }, file: string): void {
  const root = store.state.meta?.root ?? '';
  if (e.line || e.id.startsWith('file:')) return openInEditor(root, { file, line: e.line ?? 1 });
  placeOf(e.id, file).then((at) => openInEditor(root, at), () => openInEditor(root, { file, line: 1 }));
}

export function codeMenu(e: { id: string; name: string; kind?: string; file?: string; line?: number }): MenuItem[] {
  const file = e.file ?? /^(?:file|sym|chunk|package):([^#]+)/.exec(e.id)?.[1];
  const path = e.line ? `${file}:${e.line}` : file;
  return [
    ...(hasBox(e.id) ? [{ text: 'Show on the Code Map', on: () => showOnCodeMap(e.id) }] : []),
    { text: 'Show Calls', on: () => showCalls(e.id) },
    { text: 'About This', on: () => showAbout(e.id) },
    '-',
    ...(file && !FOLDERS.includes(e.kind ?? '') && !/^(chunk|package|project|ext):/.test(e.id) ? [{ text: 'Open in Editor', on: () => open(e, file) }, '-' as const] : []),
    { text: 'Copy Name', on: () => void copy(e.name) },
    ...(path ? [{ text: 'Copy Path', on: () => void copy(path) }] : []),
  ];
}
