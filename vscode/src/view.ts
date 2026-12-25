/** What the sidebar lists, from what /api/touches answers. */
import path from 'node:path';
import type { TouchGroup, TouchSite, TouchesResponse } from '../../src/model/api.js';
import { OUT_OF_MEMORY } from './server.js';

export interface Row {
  label: string;
  detail?: string;
  at?: TouchSite;
  children?: Row[];
  /** Run when the row is clicked, instead of opening a file. */
  command?: string;
}

const where = (at: TouchSite): string => `${path.posix.basename(at.file)}:${at.line}`;

const row = (label: string, relation: string, at: TouchSite | undefined): Row => ({
  label,
  detail: at ? `${relation}  ${where(at)}` : relation,
  ...(at ? { at } : {}),
});

function side(title: string, groups: TouchGroup[], total: number): Row {
  const children = groups.map((g) => {
    const children = g.items.map((i) => row(i.name, i.relation, i.at));
    return { ...row(g.name, g.relation, g.at), ...(children.length > 1 ? { children } : {}) };
  });
  if (total > groups.length) children.push({ label: `… and ${total - groups.length} more, on the map`, command: 'lay.showOnMap' });
  return { label: `${title} (${total})`, children };
}

export function touchRows(response: TouchesResponse): Row[] {
  const rows = [side('Uses', response.uses, response.usesTotal), side('Used by', response.usedBy, response.usedByTotal)];
  if (response.issueTotal) {
    const children: Row[] = response.issues.map((i) => {
      const at = { file: response.file, line: i.line };
      return { label: i.message, detail: where(at), at };
    });
    if (response.issueTotal > children.length) children.push({ label: `… and ${response.issueTotal - children.length} more, on the map`, command: 'lay.showOnMap' });
    rows.push({ label: `Problems (${response.issueTotal})`, children });
  }
  if (response.system === 'pending') rows.push({ label: 'Database and service links: still scanning' });
  if (response.system === 'failed') rows.push({ label: 'Database and service links: the scan failed', command: 'lay.showLog' });
  if (response.refreshFailed) {
    // a restart would only run out of memory again
    const tooBig = OUT_OF_MEMORY.test(response.refreshFailed);
    rows.push({
      label: tooBig ? 'Out of date: too big for VS Code’s Node. This is the saved scan' : 'Out of date: reading the files again failed. Restart lay',
      detail: response.refreshFailed,
      command: tooBig ? 'lay.showLog' : 'lay.restart',
    });
  }
  return rows;
}

/** `fsPath` as the scan names it: '/'-separated from the folder. Undefined outside it. */
export function relativeFile(folder: string, fsPath: string, paths: typeof path = path): string | undefined {
  const rel = paths.relative(folder, fsPath);
  if (!rel || rel === '..' || rel.startsWith(`..${paths.sep}`) || paths.isAbsolute(rel)) return undefined;
  return rel.split(paths.sep).join('/');
}

/** The file the sidebar is about: focus moving to something that is not a file keeps the last one. */
export function nextFile(previous: string | undefined, editor: { scheme: string; fsPath: string } | undefined): string | undefined {
  return editor?.scheme === 'file' ? editor.fsPath : previous;
}

/** Text read from /api/events: whether it says the scan changed, and the unfinished event at its end. */
export function modelEvents(buffer: string): { changed: boolean; rest: string } {
  const events = buffer.split('\n\n');
  const rest = events.pop()!;
  return { changed: events.some((e) => e.split('\n').includes('event: model')), rest };
}
