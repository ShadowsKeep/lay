/** What can be done with a file, a class or a function: the same menu in every list. */
import { api } from '../api';
import { copyText } from '../components/CopyButton';
import { openInEditor } from '../editor';
import type { MenuItem } from '../frame/Menu';
import { openPage, setExpanded, store } from '../state';

const pick = (id: string) => ({ selection: { type: 'entity' as const, id } });

/** Opens the folders around it, so that it has a box of its own on the map. */
export function showOnCodeMap(id: string): void {
  openPage({ kind: 'map' }, false, pick(id));
  api.entity(id).then(
    (d) => setExpanded([...new Set([...store.state.expanded, ...(d.ancestors ?? []).map((a) => a.id).filter((a) => !a.startsWith('project:'))])]),
    () => {}, // it is picked all the same, and the details say why it cannot be shown
  );
}

export function showCalls(id: string): void {
  openPage({ kind: 'flow' }, false, pick(id));
  store.set({ flowRoot: id });
}

export const showAbout = (id: string): void => openPage({ kind: 'summary' }, false, pick(id));

export function codeMenu(e: { id: string; name: string; file?: string; line?: number }): MenuItem[] {
  const { file } = e;
  const path = e.line ? `${file}:${e.line}` : file;
  return [
    { text: 'Show on the Code Map', on: () => showOnCodeMap(e.id) },
    { text: 'Show Calls', on: () => showCalls(e.id) },
    { text: 'About This', on: () => showAbout(e.id) },
    '-',
    ...(file ? [{ text: 'Open in Editor', on: () => openInEditor(store.state.meta?.root ?? '', { file, line: e.line ?? 1 }) }, '-' as const] : []),
    { text: 'Copy Name', on: () => void copyText(e.name) },
    ...(path ? [{ text: 'Copy Path', on: () => void copyText(path) }] : []),
  ];
}
