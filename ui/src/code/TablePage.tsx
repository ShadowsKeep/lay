/** Every file, class and function in one table. A click on a heading sorts by it. */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { TableSortKey } from '../../../src/model/api';
import type { EntityKind } from '../../../src/model/types';
import { api, type TableQuery } from '../api';
import { ErrorBox } from '../components/common';
import { FilterField } from '../frame/FilterField';
import { Icon } from '../frame/icons';
import { MenuButton, type MenuItem } from '../frame/Menu';
import { IconButton } from '../frame/TitleRow';
import { useAsync, useDebounced } from '../hooks';
import { nameOfId } from '../issues';
import { openMenu, selectEntity, setTable, useStore } from '../state';
import { ENTITY_KINDS, baseName, fmtNum } from '../util';
import { codeMenu, showOnCodeMap } from './code-menu';
import { CodeIcon, placeOf } from './Thing';
import { kindWord, kindsWord } from './rows';

const PAGE = 500;

interface Column {
  key: TableSortKey | null;
  title: string;
  cls?: string;
  hint?: string;
  /** The highest first. */
  down?: true;
}

const COLUMNS: readonly Column[] = [
  { key: 'name', title: 'Name', cls: 'c-name' },
  { key: 'kind', title: 'Kind', cls: 'c-kind' },
  { key: 'file', title: 'File' },
  { key: 'loc', title: 'Lines', cls: 'num c-lines', down: true },
  { key: 'fanIn', title: 'Used by', cls: 'num', hint: 'How many others use it', down: true },
  { key: 'fanOut', title: 'Uses', cls: 'num c-uses', hint: 'How many others it uses', down: true },
  { key: 'exported', title: 'Exported', cls: 'c-exported', down: true },
  { key: null, title: 'Tags', cls: 'c-tags' },
];

const dirOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const GROUPS: Record<string, string> = { all: 'Everything', symbol: 'Functions and Types', structure: 'Files and Folders' };
const kindsTitle = (kind: string) => GROUPS[kind] ?? capital(kindsWord(kind));

export function TablePage() {
  const t = useStore((s) => s.table);
  const rev = useStore((s) => s.dataRev);
  const picked = useStore((s) => (s.selection?.type === 'entity' ? s.selection.id : null));
  const q = useDebounced(t.q, 220);
  const narrow = JSON.stringify([t.kind, t.scopeId, t.sort, t.dir, q]);
  const [page, setPage] = useState({ of: narrow, offset: 0 });
  const offset = page.of === narrow ? page.offset : 0;
  const body = useRef<HTMLDivElement>(null);
  const query: TableQuery = { kind: t.kind === 'all' ? undefined : (t.kind as EntityKind), parent: t.scopeId ?? undefined, sort: t.sort, dir: t.dir, limit: PAGE, offset, q: q || undefined };
  const { data, error } = useAsync(() => api.table(query), JSON.stringify(query), rev);
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;

  useEffect(() => {
    body.current?.scrollTo(0, 0);
  }, [narrow, offset]);
  useEffect(() => {
    body.current?.querySelector('tr.on')?.scrollIntoView({ block: 'nearest' });
  }, [picked, data]);
  /** Which end of the next page the keys go to, once it is read. */
  const then = useRef<'first' | 'last' | undefined>(undefined);
  useEffect(() => {
    const row = then.current === 'last' ? rows.at(-1) : rows[0];
    if (!data || !then.current) return;
    then.current = undefined;
    if (row) selectEntity(row.entity.id);
  }, [data]);

  const choose = (kind: string): MenuItem => ({ text: kindsTitle(kind), checked: t.kind === kind, on: () => setTable({ kind }) });
  const go = (to: number) => setPage({ of: narrow, offset: to });
  // a function or a variable holds nothing: there is no "inside" to look in
  const inside = picked && (/^(chunk|package|file):/.test(picked) || rows.some((r) => r.entity.id === picked && r.entity.kind === 'class')) ? picked : null;
  const kinds = t.kind === 'all' ? 'files, functions or types' : t.kind === 'symbol' ? 'functions or types' : t.kind === 'structure' ? 'files or folders' : kindsWord(t.kind);
  const where = t.scopeId ? ` in ${nameOfId(t.scopeId)}` : '';
  const nothing = q ? `No ${kinds}${where} have “${q}” in their name or file.` : `There are no ${kinds}${where || ' in this project'}.`;
  return (
    <div class="page-list">
      <header class="page-h">
        <div class="page-filter">
          <FilterField label="Filter all code" hint="Filter by name or file" value={t.q} on={(text) => setTable({ q: text })} />
        </div>
        <MenuButton
          cls="menu-field"
          menu={{
            label: 'Kinds in the Table',
            face: (
              <>
                {kindsTitle(t.kind)}
                <Icon name="down" />
              </>
            ),
            items: () => [...['all', 'symbol', 'structure'].map(choose), '-', ...ENTITY_KINDS.filter((k) => k !== 'project').map(choose)],
          }}
        />
        {t.scopeId ? (
          <span class="chosen">
            Inside {nameOfId(t.scopeId)}
            <IconButton name="close" label="Show Everywhere" on={() => setTable({ scopeId: null })} />
          </span>
        ) : inside ? (
          <button class="text-link" title={inside.slice(inside.indexOf(':') + 1)} onClick={() => setTable({ scopeId: inside })}>
            Only inside {nameOfId(inside)}
          </button>
        ) : null}
        <span class="grow" />
        <span class="dim">{!data ? '' : total <= PAGE ? fmtNum(total) : `${fmtNum(offset + 1)}-${fmtNum(offset + rows.length)} of ${fmtNum(total)}`}</span>
        {total > PAGE ? (
          <>
            <IconButton name="back" label="Previous Page" off={!offset} on={() => go(Math.max(0, offset - PAGE))} />
            <IconButton name="forward" label="Next Page" off={offset + PAGE >= total} on={() => go(offset + PAGE)} />
          </>
        ) : null}
      </header>
      <div
        class="code-table"
        ref={body}
        tabIndex={0}
        role="region"
        aria-label="All code"
        onKeyDown={(e) => {
          const at = rows.findIndex((r) => r.entity.id === picked);
          const to: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1, PageDown: at + 20, PageUp: at - 20 };
          if (e.target !== e.currentTarget || !rows.length || e.ctrlKey || e.altKey || e.metaKey) return;
          if ((e.key === 'ArrowDown' || e.key === 'PageDown') && at === rows.length - 1 && offset + PAGE < total) {
            then.current = 'first';
            go(offset + PAGE);
          } else if ((e.key === 'ArrowUp' || e.key === 'PageUp') && at === 0 && offset) {
            then.current = 'last';
            go(Math.max(0, offset - PAGE));
          } else if (Object.hasOwn(to, e.key)) selectEntity(rows[Math.min(rows.length - 1, Math.max(0, to[e.key]))].entity.id);
          else if (e.key === 'Enter' && at >= 0) showOnCodeMap(rows[at].entity.id);
          else return;
          e.preventDefault();
        }}
      >
        <table class={`sort-${t.sort}`}>
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th key={c.title} class={c.cls} title={c.hint} aria-sort={c.key === t.sort ? (t.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.key ? (
                    <button onClick={() => setTable(c.key === t.sort ? { dir: t.dir === 'asc' ? 'desc' : 'asc' } : { sort: c.key!, dir: c.down ? 'desc' : 'asc' })}>
                      {c.title}
                      {c.key === t.sort ? <Icon name={t.dir === 'asc' ? 'up' : 'down'} /> : null}
                    </button>
                  ) : (
                    c.title
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ entity: e, context, loc, fanIn, fanOut, tags }) => (
              <tr key={e.id} class={e.id === picked ? 'on' : undefined} onClick={() => selectEntity(e.id)} onDblClick={() => showOnCodeMap(e.id)} onContextMenu={(ev) => openMenu(ev, codeMenu(e))}>
                <td title={e.name}>
                  <span class="with-icon">
                    <CodeIcon kind={e.kind} />
                    <span class="row-text">{e.name}</span>
                  </span>
                </td>
                <td class="c-kind dim">{kindWord(e.kind)}</td>
                <td title={placeOf(e)}>
                  <span class="file-at">
                    {e.kind === 'file' || !e.line ? null : (
                      <span class="file-name">
                        {baseName(e.file ?? '')}:{e.line}
                      </span>
                    )}
                    <span class={e.kind === 'file' ? 'file-name' : 'dim'}>{e.kind === 'file' ? context : e.line ? dirOf(e.file ?? '') : e.file}</span>
                  </span>
                </td>
                <td class="num c-lines">{loc === undefined ? '' : fmtNum(loc)}</td>
                <td class="num">{fmtNum(fanIn)}</td>
                <td class="num c-uses">{fmtNum(fanOut)}</td>
                <td class="c-exported">{e.exported ? <Icon name="check" /> : null}</td>
                <td class="c-tags dim">{tags?.join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {error ? <ErrorBox error={error} what="table" /> : !data ? <p class="page-note">Reading the code…</p> : rows.length ? null : <p class="page-note">{nothing}</p>}
      </div>
    </div>
  );
}
