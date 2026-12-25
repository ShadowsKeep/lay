/** Files that import each other in a circle. A click on a step shows the import. */
import { useReducer, useState } from 'preact/hooks';
import { api } from '../api';
import { ErrorBox } from '../components/common';
import { copy } from '../copy';
import { FilterField } from '../frame/FilterField';
import { Icon } from '../frame/icons';
import { Rows, rowId } from '../frame/Rows';
import { useAsync } from '../hooks';
import { openMenu, selectEntity, useStore } from '../state';
import { relationLabel } from '../util';
import type { RelationKind } from '../../../src/model/types';
import { CodeBelow } from './CodeBelow';
import { codeMenu, showOnCodeMap } from './code-menu';
import { CodeIcon } from './Thing';
import { cycleRows, many, sitesOf, type CycleStep } from './rows';

const closed = new Set<number>();

export function CyclesPage() {
  const rev = useStore((s) => s.dataRev);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const [filter, setFilter] = useState('');
  const [at, setAt] = useState(-1);
  const [picked, setPicked] = useState<CycleStep | undefined>(undefined);
  const { data, error } = useAsync(() => api.cycles(), 'cycles', rev);
  const link = useAsync(() => (picked ? api.relation(picked.id) : null), picked?.id ?? '', rev);
  if (error) return <ErrorBox error={error} what="import cycles" />;
  if (!data) return <p class="page-note">Reading the imports…</p>;
  if (!data.length) return <p class="page-note">No files import each other in a circle.</p>;
  const rows = cycleRows(data, filter, closed);
  const found = rows.filter((r) => 'number' in r).length;
  const files = new Set(data.flatMap((c) => c.files.map((f) => f.id))).size;

  const turn = (number: number) => {
    if (!closed.delete(number)) closed.add(number);
    draw(0);
  };
  const pick = (i: number) => {
    const r = rows[i];
    setAt(i);
    const step = r && 'step' in r ? r.step : undefined;
    setPicked(step);
    if (step) selectEntity(step.from.id);
  };
  const sites = sitesOf(link.data?.relation?.evidence);
  return (
    <div class="page-list">
      <header class="page-h">
        <div class="page-filter">
          <FilterField label="Filter the cycles" hint="Filter by file" value={filter} on={(text) => (setFilter(text), setAt(-1), setPicked(undefined))} />
        </div>
        <span class="grow" />
        <span class="dim">{filter ? `${found} of ${many(data.length, 'cycle')}` : `${many(data.length, 'cycle')}, ${many(files, 'file')}`}</span>
      </header>
      <div class="with-code below">
        <Rows
          label="Import cycles"
          count={rows.length}
          at={at}
          onAt={pick}
          onKey={(e) => {
            const r = rows[at];
            if (!r) return false;
            if ('step' in r) {
              if (e.key === 'Enter') showOnCodeMap(r.step.from.id);
              else if (e.key === 'ArrowLeft') setAt(rows.indexOf(rows.slice(0, at).reverse().find((x) => 'number' in x)!));
              else return false;
            } else if (e.key === 'ArrowRight' && r.open) pick(at + 1);
            else if (e.key === 'Enter' || (e.key === 'ArrowRight' && !r.open) || (e.key === 'ArrowLeft' && r.open)) turn(r.number);
            else return false;
            return true;
          }}
          render={(i) => {
            const r = rows[i];
            if ('number' in r)
              return (
                <div
                  key={r.number}
                  id={rowId('Import cycles', i)}
                  class={`row tree-row${i === at ? ' at' : ''}`}
                  style={{ paddingLeft: '6px' }}
                  role="treeitem"
                  aria-level={1}
                  aria-expanded={r.open}
                  title={r.names}
                  onClick={() => {
                    setAt(i);
                    turn(r.number);
                  }}
                  onContextMenu={(e) => {
                    setAt(i);
                    openMenu(e, [{ text: r.open ? 'Collapse' : 'Expand', on: () => turn(r.number) }, '-', { text: 'Copy Names', on: () => void copy(r.names) }]);
                  }}
                >
                  <span class="tree-turn">
                    <Icon name={r.open ? 'down' : 'right'} />
                  </span>
                  <span>Cycle {r.number}</span>
                  <span class="row-text dim">{r.names}</span>
                  <span class="badge" title={many(r.files, 'file')}>
                    {r.files}
                  </span>
                </div>
              );
            const { from, to, kind, id } = r.step;
            return (
              <div
                key={`${i} ${id}`}
                id={rowId('Import cycles', i)}
                class={`row tree-row${i === at ? ' at on' : ''}`}
                style={{ paddingLeft: '30px' }}
                role="treeitem"
                aria-level={2}
                title={`${from.file ?? from.name}\n${relationLabel(kind as RelationKind, 'out')} ${to.file ?? to.name}`}
                onClick={() => pick(i)}
                onDblClick={() => showOnCodeMap(from.id)}
                onContextMenu={(e) => {
                  pick(i);
                  openMenu(e, codeMenu(from));
                }}
              >
                <CodeIcon kind={from.kind} />
                <span class="row-name">{from.name}</span>
                <span class="dim">{relationLabel(kind as RelationKind, 'out')}</span>
                <span class="row-name">{to.name}</span>
                <span class="row-text dim">{from.file}</span>
              </div>
            );
          }}
        >
          {rows.length ? null : <p class="page-note">No cycle has a file with this in its name.</p>}
        </Rows>
        {picked && sites.length ? <CodeBelow of={picked.id} sites={sites} onClose={() => setPicked(undefined)} /> : null}
      </div>
    </div>
  );
}
