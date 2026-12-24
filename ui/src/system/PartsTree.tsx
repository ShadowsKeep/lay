/** The tree of parts in the side bar: a click shows a part on the map, a double click opens its page. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Rows, rowId } from '../frame/Rows';
import { Icon } from '../frame/icons';
import { IconButton } from '../frame/TitleRow';
import { partIcon } from '../search';
import { activePage, keepPage, openMenu, openPage, useStore } from '../state';
import { opens } from './clicks';
import { useSystem } from './data';
import { factsOf } from './focus';
import { partMenu } from './part-menu';
import { hitsIn, treeRows, type TreeRow } from './parts-tree';
import { screen, useScreen } from './screen';

/** What was folded and typed stays when the side bar shows something else. */
const kept = { turned: new Set<string>() as ReadonlySet<string>, filter: '' };

/** Takes the map to a part. */
export function showOnMap(id: string): void {
  const now = screen.get();
  if (now?.active && now.view) now.act.goNode(id);
  else openPage({ kind: 'system' }, false, { system: id });
}

export const openCode = (id: string): void => openPage({ kind: 'map' }, false, { selection: { type: 'entity', id } });

export function PartsTree() {
  const { model, index, error } = useSystem();
  const [turned, setTurned] = useState(kept.turned);
  const [filter, setFilter] = useState(kept.filter);
  const [at, setAt] = useState(-1);
  kept.turned = turned;
  kept.filter = filter;
  const data = useMemo(() => model && index && { model, index, facts: factsOf(model, index) }, [model, index]);
  const rows = useMemo(() => (data ? treeRows(data, turned, filter) : []), [data, turned, filter]);
  const onPage = useStore((s) => {
    const page = activePage(s);
    return page && (page.kind === 'function' || page.kind === 'fields') ? page.id : undefined;
  });
  const onMap = useScreen((s) => (s?.active && s.picked?.type === 'node' ? s.picked.id : undefined));
  const picked = onPage ?? onMap;

  // what was picked elsewhere is opened and shown here too
  const turnedNow = useRef(turned);
  turnedNow.current = turned;
  useEffect(() => {
    if (!picked || !data || filter) return;
    let list = treeRows(data, turnedNow.current, '');
    if (!list.some((r) => r.part === picked)) {
      const unit = data.facts.unitOf.get(picked);
      const above = list.find((r) => r.depth === 0 && r.open === false && (r.part ? r.part === unit : !unit || !list.some((x) => x.part === unit)));
      if (!above) return;
      const next = new Set(turnedNow.current);
      if (!next.delete(above.key)) next.add(above.key);
      setTurned(next);
      list = treeRows(data, next, '');
    }
    setAt(list.findIndex((r) => r.part === picked));
  }, [picked, data]);

  if (!data) return <p class="side-note">{error ? 'Your parts could not be read.' : 'Reading your parts…'}</p>;

  const turn = (row: TreeRow) => {
    const next = new Set(turned);
    if (!next.delete(row.key)) next.add(row.key);
    setTurned(next);
  };
  const foldAll = () => {
    const next = new Set(turned);
    for (const r of rows) if (r.depth === 0 && r.open && !next.delete(r.key)) next.add(r.key);
    setTurned(next);
    setAt(-1);
  };
  const open = (row: TreeRow) => {
    const node = row.part ? data.index.byId.get(row.part) : undefined;
    const does = node && opens(node);
    if (does && 'page' in does) openPage(does.page, true);
    else if (row.part) keepPage('system');
  };
  const click = (i: number, e?: MouseEvent) => {
    const row = rows[i];
    if (!row) return;
    setAt(i);
    if (row.open !== undefined && !filter && (!e || e.detail < 2)) turn(row);
    if (row.part && (!e || e.detail < 2)) showOnMap(row.part);
  };
  const onKey = (e: KeyboardEvent): boolean => {
    const row = rows[at];
    if (e.key === 'Enter') {
      if (row) click(at);
    } else if (e.key === ' ' && row?.open !== undefined) turn(row);
    else if (e.key === 'ArrowRight' && row) {
      if (row.open === false) turn(row);
      else if (row.open) setAt(at + 1);
    } else if (e.key === 'ArrowLeft' && row) {
      if (row.open && !filter) turn(row);
      else {
        for (let i = at - 1; i >= 0; i--)
          if (rows[i].depth < row.depth) {
            setAt(i);
            break;
          }
      }
    } else return false;
    return true;
  };

  const hits = filter ? hitsIn(rows).length : 0;
  return (
    <div class="side-tree">
      <div class="side-filter">
        <input
          type="text"
          value={filter}
          placeholder="Type to filter"
          aria-label="Filter the parts"
          spellcheck={false}
          autocomplete="off"
          onInput={(e) => {
            setFilter(e.currentTarget.value);
            setAt(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && filter) setFilter('');
            else if (e.key === 'Enter') click(rows.findIndex((r) => r.hit));
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        {filter ? <IconButton name="close" label="Clear" on={() => setFilter('')} /> : <IconButton name="collapse" label="Collapse All" on={foldAll} />}
      </div>
      <Rows
        label="Parts"
        count={rows.length}
        at={at}
        onAt={setAt}
        onKey={onKey}
        render={(i) => {
          const row = rows[i];
          return (
            <div
              key={row.key}
              id={rowId('Parts', i)}
              class={`row tree-row${row.part && row.part === picked ? ' on' : ''}${i === at ? ' at' : ''}${row.hit ? ' hit' : ''}`}
              style={{ paddingLeft: `${4 + row.depth * 12}px` }}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-expanded={row.open}
              aria-selected={!!row.part && row.part === picked}
              title={row.part}
              onClick={(e) => click(i, e)}
              onDblClick={() => open(row)}
              onContextMenu={(e) => {
                const node = row.part ? data.index.byId.get(row.part) : undefined;
                if (!node) return e.preventDefault();
                const does = opens(node);
                setAt(i);
                openMenu(e, partMenu(data.model.root, node, { open: does && { text: 'Open', on: () => open(row) }, onMap: () => showOnMap(node.id), openCode }));
              }}
            >
              <span
                class="tree-turn"
                onClick={(e) => {
                  if (row.open === undefined || filter) return;
                  e.stopPropagation();
                  turn(row);
                }}
              >
                {row.open === undefined ? null : <Icon name={row.open ? 'down' : 'right'} />}
              </span>
              {row.kind ? (
                <span class={`kind-icon ic-${partIcon(row.kind)}`}>
                  <Icon name={partIcon(row.kind)} />
                </span>
              ) : null}
              <span class="row-text">{row.title}</span>
              <span class="grow" />
              {row.count !== undefined ? <span class="row-count">{row.count}</span> : null}
            </div>
          );
        }}
      >
        {rows.length ? null : <p class="side-note">{filter ? 'No part has this in its name.' : 'No parts were found.'}</p>}
      </Rows>
      {filter ? (
        <p class="sr" role="status">
          {hits} found
        </p>
      ) : null}
    </div>
  );
}
