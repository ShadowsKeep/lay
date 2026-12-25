/** What the status bar says. Pure (unit tested). */
import type { MetaResponse } from '../../../src/model/api';
import { kindWord, kindsWord, many } from '../code/rows';
import { normCounts, typecheckOffNote } from '../issues';
import type { PageRef } from '../pages';
import type { LiveStatus, Opening } from '../state';

export interface StatusItem {
  id: string;
  text: string;
  hover?: string;
  tone?: 'error' | 'warn';
  /** Drawn as an icon and a number each, as in VS Code; `text` says it in words. */
  found?: Found;
  /** What a click opens. Without it the item is only text. */
  open?: PageRef | 'messages' | 'reload' | 'problems' | 'opening';
  /** With a mark that turns. */
  busy?: true;
  /** At the right end of the bar. */
  right?: true;
}

export interface Found {
  error: number;
  warn: number;
}

/** "5 minutes ago". Undefined when the time makes no sense. */
export function agoText(then: number, now: number): string | undefined {
  if (!Number.isFinite(then)) return undefined;
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${many(minutes, 'minute')} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${many(hours, 'hour')} ago` : `${many(Math.floor(hours / 24), 'day')} ago`;
}

const KINDS = ['file', 'class', 'interface', 'type', 'enum', 'function', 'component', 'hook', 'method', 'property', 'variable', 'external'];
const PACKS_SHOWN = 3;

export function statusItems(meta: MetaResponse | null, live: LiveStatus, now: number, metaError?: string | null, inParts?: Found, /** A page about the code is open. */ code = false): StatusItem[] {
  const items: StatusItem[] = [];
  const add = (item: StatusItem) => items.push(item);
  const offline = live === 'offline' || live === 'reconnecting';
  if (metaError) add({ id: 'error', text: 'Could not load the scan', hover: metaError, tone: 'error', open: 'reload' });
  if (!meta) {
    if (!metaError) add(offline ? { id: 'offline', text: 'Offline', hover: 'lay does not answer', tone: 'warn' } : { id: 'loading', text: 'Loading' });
    return items;
  }

  const inCode = normCounts(meta.issueCounts);
  const found: Found = { error: inCode.error + (inParts?.error ?? 0), warn: inCode.warn + (inParts?.warn ?? 0) };
  const words = [found.error ? many(found.error, 'error') : '', found.warn ? many(found.warn, 'warning') : ''].filter(Boolean).join(', ') || 'No problems';
  add({ id: 'problems', text: words, hover: `${words}. Click to open the list.`, found, open: 'problems' });
  const messages = Array.isArray(meta.diagnostics) ? meta.diagnostics : [];
  if (messages.length) {
    const tone = messages.some((d) => d.level !== 'info') ? { tone: 'warn' as const } : {};
    add({ id: 'messages', text: many(messages.length, 'message'), hover: 'What the scan had to say. Click to read.', ...tone, open: 'messages' });
  }
  const types = typecheckOffNote(meta.typecheck);
  if (types) add({ id: 'types', text: 'Types not checked', hover: `${types}\nNot looked for: names that do not exist, missing members and wrong calls` });
  if (meta.dependenciesInstalled === false)
    add({ id: 'packages', text: 'Packages not installed', hover: 'A package.json has dependencies, but node_modules is missing: the types of outside packages are not known' });
  if (meta.source && meta.source !== 'working tree') add({ id: 'source', text: meta.source, hover: 'The version of the code that was scanned' });

  const { parts } = meta;
  const counts = meta.counts as Record<string, number | undefined>;
  const files = many(counts.file ?? 0, 'file');
  const all = KINDS.filter((k) => counts[k]).map((k) => many(counts[k]!, kindWord(k), kindsWord(k)));
  if (counts.relations) all.push(many(counts.relations, 'link in the code', 'links in the code'));
  const does = (counts.function ?? 0) + (counts.method ?? 0) + (counts.component ?? 0) + (counts.hook ?? 0);
  add({ id: 'counts', text: code ? [files, does && many(does, 'function')].filter(Boolean).join(', ') : parts?.parts ? `${many(parts.parts, 'part')}, ${many(parts.links ?? 0, 'link')}` : files, hover: all.join('\n') });

  const right = { right: true } as const;
  const again = parts?.state === 'pending' && parts.parts !== undefined;
  if (offline) add({ id: 'offline', text: 'Offline', hover: 'lay does not answer: this is what it said last. The page tries again by itself.', tone: 'warn', ...right });
  if (meta.refreshing || again)
    add({ id: 'updating', text: 'Updating', hover: 'This is the scan saved last time. The files are being read again, and this page follows when that is done.', ...right });
  if (meta.refreshFailed)
    add({ id: 'notUpdated', text: 'Not updated', hover: `This is the scan saved last time: the files could not be read again. ${meta.refreshFailed}`, tone: 'warn', ...right });
  if (parts?.state === 'pending' && !again) add({ id: 'parts', text: 'Reading your parts', hover: 'The map of your apps and services comes when this is done', ...right });
  if (parts?.state === 'failed') {
    const old = parts.parts !== undefined;
    const hover = `${old ? 'The parts are from an earlier scan: they could not be read again' : 'Your parts could not be read'}. ${parts.failed ?? 'The reason is where lay was started.'}`;
    add({ id: 'parts', text: old ? 'Old parts' : 'Could not read your parts', hover, tone: 'warn', open: { kind: 'system' }, ...right });
  }
  if (!meta.watching) add({ id: 'reload', text: 'Reload', hover: 'This page does not follow the files. Click to ask lay again; a new scan needs a new start, or --watch.', open: 'reload', ...right });
  else if (live === 'live') add({ id: 'watching', text: 'Watching', hover: 'The page follows the files as you save them', ...right });

  const then = Date.parse(meta.generatedAt);
  const ago = agoText(then, now);
  if (ago) add({ id: 'age', text: `Scanned ${ago}`, hover: `${new Date(then).toLocaleString()}\nrevision ${meta.revision}`, ...right });
  if (parts?.packs?.length) {
    const more = parts.packs.length - PACKS_SHOWN;
    const text = parts.packs.slice(0, PACKS_SHOWN).join(', ') + (more > 0 ? ` +${more}` : '');
    add({ id: 'packs', text, hover: `Packs that read this project: ${parts.packs.join(', ')}`, open: { kind: 'packs' }, ...right });
  }
  add({ id: 'version', text: `lay ${meta.toolVersion}`, ...right });
  return items;
}

/** Without a folder: nothing was found, and how far the one is that is being opened. */
export function statusWithoutFolder(opening: Opening | null): StatusItem[] {
  const none: StatusItem = { id: 'problems', text: 'No problems', hover: 'No problems', found: { error: 0, warn: 0 }, open: 'problems' };
  if (!opening) return [none];
  if (opening.phase === 'failed') return [none, { id: 'opening', text: 'Could not open the folder', hover: opening.error, tone: 'error', open: 'opening' }];
  const text = opening.phase === 'scanning' ? `Scanning ${opening.seconds} s` : 'Opening the map';
  return [none, { id: 'opening', text, hover: `${text}. Click to see how far it is.`, busy: true, open: 'opening' }];
}

/** What a page about the parts says above them when they are older than they look. */
export function oldParts(parts: MetaResponse['parts'], now: number): { text: string; reason?: string } | undefined {
  if (parts?.state !== 'failed' || parts.parts === undefined) return undefined;
  const ago = agoText(Date.parse(parts.generatedAt ?? ''), now);
  return { text: `These parts ${ago ? `were read ${ago}` : 'are from an earlier scan'}, and could not be read again.`, ...(parts.failed ? { reason: parts.failed } : {}) };
}

/** For a page with one row, inside VS Code: the one thing that matters most, and never a count. */
export function stateItem(items: readonly StatusItem[]): StatusItem | undefined {
  for (const id of ['error', 'offline', 'loading', 'updating', 'notUpdated', 'parts', 'types', 'packages', 'reload']) {
    const item = items.find((i) => i.id === id);
    if (item) return item;
  }
  return undefined;
}
