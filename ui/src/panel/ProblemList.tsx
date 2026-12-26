/** The list of problems, by file as in VS Code or by kind. A click shows the code, a second one goes there. */
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import type { IssueSeverity } from '../../../src/model/types';
import { CodeBelow } from '../code/CodeBelow';
import { showOnCodeMap } from '../code/code-menu';
import { copy } from '../copy';
import { openInEditor } from '../editor';
import { Rows, rowId } from '../frame/Rows';
import { Icon, type IconName } from '../frame/icons';
import { hasDetailsColumn, openMenu, selectEntity, store, useStore } from '../state';
import { useSystem } from '../system/data';
import { showOnMap } from '../system/PartsTree';
import { screen } from '../system/screen';
import { countsOf, kindName, PART, problemFiles, problemKinds, type Problem } from './problems';

export const TONE: Record<IssueSeverity, IconName> = { error: 'error', warn: 'warn', info: 'note' };

interface Group {
  key: string;
  title: string;
  about: string;
  items: Problem[];
}

const cut = (file: string): number => file.lastIndexOf('/');

const groupsOf = (list: readonly Problem[], by: 'file' | 'kind'): Group[] =>
  by === 'file'
    ? problemFiles(list).map(({ file, items }) => ({ key: file, title: file.slice(cut(file) + 1), about: file.slice(0, Math.max(0, cut(file))), items }))
    : problemKinds(list).map(({ kind, items }) => ({ key: kind, title: kindName(kind), about: kind, items }));

/** The groups that were folded in each list, for as long as the page is open. */
const foldedIn = new Map<string, Set<string>>();
const foldedOf = (label: string): Set<string> => {
  let folded = foldedIn.get(label);
  if (!folded) foldedIn.set(label, (folded = new Set()));
  return folded;
};

const onTheMap = (p: Problem) => p.part && showOnMap(p.part);
const inTheCode = (p: Problem) => p.entity && showOnCodeMap(p.entity);

export function ProblemList({ label, list, all, by, below, children }: { label: string; list: readonly Problem[]; /** Also what the filters leave out. */ all: readonly Problem[]; by: 'file' | 'kind'; /** The code goes under the list, not beside it. */ below?: boolean; /** After the last row. */ children?: ComponentChildren }) {
  const root = useStore((s) => s.meta?.root) ?? '';
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const folded = foldedOf(label);
  /** The row the keys are on, by its name: it stays the same one when the list gets shorter. */
  const [mark, setMark] = useState('');
  const [picked, setPicked] = useState<Problem | undefined>(undefined);
  const groups = useMemo(() => groupsOf(list, by), [list, by]);
  const rows: Array<{ group: Group; problem?: Problem }> = groups.flatMap((group) => [{ group }, ...(folded.has(group.key) ? [] : group.items.map((problem) => ({ group, problem })))]);
  const n = countsOf(list);
  // each scan makes the list anew: the problem in it now, for as long as it is there
  const shown = picked && list.find((p) => p.id === picked.id);
  // one that is gone does not open again by itself when it comes back; one that a filter hides does
  const gone = !!picked && !shown && !all.some((p) => p.id === picked.id);
  useLayoutEffect(() => {
    if (gone) setPicked(undefined);
  }, [gone]);
  // Its code is read again when it is found anew. One between the parts comes after those in the code, and its line is only
  // right from then on: what counts is a new scan of the parts, or a new answer, once it is here.
  const { model, loading } = useSystem(false);
  const scanned = useStore((s) => s.meta?.parts?.generatedAt);
  const read = useMemo(() => ({}), [model, scanned]);
  const parts = useRef(read);
  if (!loading) parts.current = read;
  const keyOf = (row: (typeof rows)[number] | undefined): string => (row ? (row.problem ? `problem ${row.problem.id}` : `group ${row.group.key}`) : '');
  const at = mark ? rows.findIndex((r) => keyOf(r) === mark) : -1;
  const setAt = (i: number) => setMark(keyOf(rows[i]));

  const turn = (key: string) => {
    if (!folded.delete(key)) folded.add(key);
    draw(0);
  };
  const go = (i: number) => {
    const p = rows[i]?.problem;
    setAt(i);
    setPicked(p);
    // the page that is open shows it, when it can; the tree of calls stays what it is
    if (p?.entity && hasDetailsColumn(store.state)) selectEntity(p.entity, { keepFlowRoot: true });
    else if (p?.part && screen.get()?.active) onTheMap(p);
  };
  const pick = (i: number) => {
    const row = rows[i];
    if (!row) return;
    if (row.problem) return go(i);
    setAt(i);
    turn(row.group.key);
  };
  const open = (p: Problem) => (p.part && !(p.entity && hasDetailsColumn(store.state)) ? onTheMap(p) : p.entity ? inTheCode(p) : openInEditor(root, p));

  return (
    <div class={`with-code${below ? ' below' : ''}`}>
      <Rows
        label={label}
        count={rows.length}
        at={at}
        onAt={go}
        names={() => rows.map((r) => (r.problem ? '' : r.group.title))}
        onKey={(e) => {
          const row = rows[at];
          if (!row) return false;
          const isFolded = folded.has(row.group.key);
          if (e.key === 'Enter') {
            if (row.problem) open(row.problem);
            else turn(row.group.key);
          } else if (!row.problem && e.key === 'ArrowRight' && !isFolded) go(at + 1);
          else if (!row.problem && ((e.key === 'ArrowRight' && isFolded) || (e.key === 'ArrowLeft' && !isFolded))) turn(row.group.key);
          else if (e.key === 'ArrowLeft' && row.problem) setAt(rows.findIndex((r) => r.group === row.group));
          else return false;
          return true;
        }}
        render={(i) => {
          const { group, problem: p } = rows[i];
          if (!p)
            return (
              <div key={group.key} id={rowId(label, i)} class={`row tree-row${i === at ? ' at' : ''}`} style={{ paddingLeft: '6px' }} role="treeitem" aria-level={1} aria-expanded={!folded.has(group.key)} title={group.key} onClick={() => pick(i)} onContextMenu={(e) => {
                  setAt(i);
                  const file = group.items[0];
                  openMenu(e, [
                    { text: folded.has(group.key) ? 'Expand' : 'Collapse', on: () => turn(group.key) },
                    ...(by === 'file' && group.key ? ['-' as const, { text: 'Show on the Code Map', on: () => showOnCodeMap(`file:${group.key}`) }, { text: 'Open in Editor', on: () => openInEditor(root, { file: file.file, line: 1 }) }, { text: 'Copy Path', on: () => void copy(group.key) }] : []),
                  ]);
                }}>
                <span class="tree-turn">
                  <Icon name={folded.has(group.key) ? 'right' : 'down'} />
                </span>
                <span>{group.title}</span>
                <span class="row-text dim">{group.about}</span>
                <span class="badge">{group.items.length}</span>
              </div>
            );
          return (
            <div
              key={p.id}
              id={rowId(label, i)}
              class={`row tree-row tone-${p.severity}${i === at ? ' at on' : ''}`}
              style={{ paddingLeft: '30px' }}
              role="treeitem"
              aria-level={2}
              title={`${p.message}\n${p.file}:${p.line}`}
              onClick={() => pick(i)}
              onDblClick={() => open(p)}
              onContextMenu={(e) => {
                setAt(i);
                setPicked(p);
                openMenu(e, [
                  ...(p.part ? [{ text: 'Show on the System Map', on: () => void onTheMap(p) }] : []),
                  ...(p.entity ? [{ text: 'Show on the Code Map', on: () => void inTheCode(p) }] : []),
                  ...(p.other ? [{ text: `Show ${p.other.name} on the Code Map`, on: () => showOnCodeMap(p.other!.id) }] : []),
                  { text: 'Open in Editor', on: () => openInEditor(root, p) },
                  '-',
                  { text: 'Copy', on: () => void copy(`${p.file}:${p.line}:${p.col} ${p.source}: ${p.message}`) },
                  { text: 'Copy Message', on: () => void copy(p.message) },
                ]);
              }}
            >
              <Icon name={TONE[p.severity]} />
              <span class="row-text">{p.message}</span>
              {by === 'file' ? (
                <>
                  <span class="dim">
                    {p.source}
                    {p.code ? `(${p.code})` : ''}
                  </span>
                  <span class="dim">
                    [Ln {p.line}, Col {p.col}]
                  </span>
                </>
              ) : (
                <span class="row-text dim">
                  {p.file}:{p.line}
                </span>
              )}
            </div>
          );
        }}
      >
        {children}
      </Rows>
      {shown ? <CodeBelow of={shown.id} sites={[shown]} from={shown.id.startsWith(PART) ? parts.current : shown} onClose={() => setPicked(undefined)} /> : null}
      <p class="sr" role="status">
        {n.error} errors, {n.warn} warnings, {n.info} notes
      </p>
    </div>
  );
}
