import { useEffect, useRef, useState } from 'preact/hooks';
import type { TableRow, TableSortKey } from '../../../src/model/api';
import type { EntityKind } from '../../../src/model/types';
import { api, type TableQuery } from '../api';
import { useAsync, useDebounced } from '../hooks';
import { selectEntity, setTable, useStore } from '../state';
import { ENTITY_KINDS, fmtNum, kindGlyph } from '../util';
import { Empty, ErrorBox, KindBadge, Loading } from './common';

const PAGE = 200;

interface Col {
  key: TableSortKey | null;
  label: string;
  cls: string;
  numeric?: boolean;
  title?: string;
}

const COLUMNS: Col[] = [
  { key: 'kind', label: 'kind', cls: 'c-kind' },
  { key: 'name', label: 'name', cls: 'c-name' },
  { key: 'file', label: 'context', cls: 'c-file', title: 'file path for symbols, directory for files' },
  { key: 'loc', label: 'loc', cls: 'c-num', numeric: true },
  { key: 'fanIn', label: 'in', cls: 'c-num', numeric: true, title: 'fan-in: distinct users' },
  { key: 'fanOut', label: 'out', cls: 'c-num', numeric: true, title: 'fan-out: distinct dependencies' },
  { key: 'exported', label: 'exp', cls: 'c-exp', title: 'exported' },
  { key: null, label: 'tags', cls: 'c-tags' },
];

export function TableView() {
  const t = useStore((s) => s.table);
  const rev = useStore((s) => s.dataRev);
  const selection = useStore((s) => s.selection);
  const selectedId = selection?.type === 'entity' ? selection.id : null;
  const [text, setText] = useState(t.q);
  const dq = useDebounced(text, 220);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (dq !== t.q) setTable({ q: dq, offset: 0 });
  }, [dq]);

  const parent = t.scoped && selectedId ? selectedId : undefined;
  const query: TableQuery = {
    kind: t.kind === 'all' ? undefined : (t.kind as EntityKind | 'symbol' | 'structure'),
    parent,
    sort: t.sort,
    dir: t.dir,
    limit: PAGE,
    offset: t.offset,
    q: t.q || undefined,
  };
  const st = useAsync(() => api.table(query), JSON.stringify(query), rev);
  const rows: TableRow[] = Array.isArray(st.data?.rows) ? st.data!.rows : [];
  const total = st.data?.total ?? 0;

  const sortBy = (c: Col) => {
    if (!c.key) return;
    if (c.key === t.sort) setTable({ dir: t.dir === 'asc' ? 'desc' : 'asc', offset: 0 });
    else setTable({ sort: c.key, dir: c.numeric || c.key === 'exported' ? 'desc' : 'asc', offset: 0 });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (!rows.length) return;
    e.preventDefault();
    const i = rows.findIndex((r) => r.entity.id === selectedId);
    const j = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1);
    selectEntity(rows[j].entity.id);
  };

  useEffect(() => {
    if (!selectedId || !bodyRef.current) return;
    for (const el of bodyRef.current.querySelectorAll<HTMLElement>('[data-id]')) {
      if (el.dataset.id === selectedId) {
        el.scrollIntoView({ block: 'nearest' });
        break;
      }
    }
  }, [selectedId, st.data]);

  const from = total ? t.offset + 1 : 0;
  const to = Math.min(total, t.offset + rows.length);
  return (
    <div class="tbl">
      <div class="tools">
        <select
          value={t.kind}
          onChange={(e) => setTable({ kind: e.currentTarget.value, offset: 0 })}
          title="entity kind filter"
        >
          <option value="all">all kinds</option>
          <option value="symbol">all symbols</option>
          <option value="structure">all structure</option>
          {ENTITY_KINDS.map((k) => (
            <option key={k} value={k}>
              {kindGlyph(k)} · {k}
            </option>
          ))}
        </select>
        <input
          class="inp"
          type="search"
          placeholder="filter name / path…"
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
          spellcheck={false}
        />
        <label class="chk" title={selectedId ? `only inside ${selectedId}` : 'select a structure node first'}>
          <input
            type="checkbox"
            checked={t.scoped}
            disabled={!selectedId && !t.scoped}
            onChange={(e) => setTable({ scoped: e.currentTarget.checked, offset: 0 })}
          />
          within selection
        </label>
        <span class="grow" />
        {st.loading ? <span class="busy">loading…</span> : null}
        <span class="dim">
          {fmtNum(from)}–{fmtNum(to)} of {fmtNum(total)}
        </span>
        <button class="btn" disabled={t.offset <= 0} onClick={() => setTable({ offset: Math.max(0, t.offset - PAGE) })}>
          ‹ prev
        </button>
        <button class="btn" disabled={t.offset + PAGE >= total} onClick={() => setTable({ offset: t.offset + PAGE })}>
          next ›
        </button>
      </div>
      {parent ? (
        <div class="scope-note">
          scope: <code>{parent}</code>
        </div>
      ) : null}
      <div class="tbl-wrap" ref={bodyRef} tabIndex={0} onKeyDown={onKeyDown}>
        <table class="grid">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th
                  key={c.label}
                  class={`${c.cls}${c.key ? ' sortable' : ''}${c.key === t.sort ? ' sorted' : ''}`}
                  onClick={() => sortBy(c)}
                  title={c.title}
                >
                  {c.label}
                  {c.key === t.sort ? <span class="sort-ind">{t.dir === 'asc' ? '▲' : '▼'}</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody class={st.loading && st.data ? 'is-refreshing' : ''}>
            {rows.map((r) => (
              <tr
                key={r.entity.id}
                data-id={r.entity.id}
                class={r.entity.id === selectedId ? 'sel' : ''}
                onClick={() => selectEntity(r.entity.id)}
                title={r.entity.id}
              >
                <td class="c-kind">
                  <KindBadge kind={r.entity.kind} />
                </td>
                <td class="c-name">
                  <span class={r.entity.exported ? 'el-exp' : ''}>{r.entity.name}</span>
                </td>
                <td class="c-file">
                  {r.context}
                  {r.entity.line ? <span class="dim">:{r.entity.line}</span> : null}
                </td>
                <td class="c-num">{fmtNum(r.loc)}</td>
                <td class="c-num">{fmtNum(r.fanIn)}</td>
                <td class="c-num">{fmtNum(r.fanOut)}</td>
                <td class="c-exp">{r.entity.exported ? '●' : ''}</td>
                <td class="c-tags">{r.tags?.join(' ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {st.error ? <ErrorBox error={st.error} what="table" /> : null}
        {!st.data && !st.error ? <Loading label="table" /> : null}
        {st.data && !rows.length ? <Empty>No rows match.</Empty> : null}
      </div>
    </div>
  );
}
