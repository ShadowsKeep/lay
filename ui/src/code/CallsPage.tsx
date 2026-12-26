/** What a function calls, or what calls it, as a tree: as "Show Call Hierarchy" in VS Code. */
import { useLayoutEffect, useMemo, useReducer, useState } from 'preact/hooks';
import type { FlowNode } from '../../../src/model/api';
import { api } from '../api';
import { ErrorBox } from '../components/common';
import { Icon } from '../frame/icons';
import { MenuButton } from '../frame/Menu';
import { Rows, rowId } from '../frame/Rows';
import { IconButton } from '../frame/TitleRow';
import { useAsync } from '../hooks';
import { nameOfId } from '../issues';
import { openMenu, selectEntity, startCalls, store, useStore } from '../state';
import { RELATION_KINDS, relationLabel } from '../util';
import { CodeBelow } from './CodeBelow';
import { codeMenu, showOnCodeMap } from './code-menu';
import { CodeIcon, placeOf } from './Thing';
import { callRows, flowFacts, linkTitle, many, sitesOf } from './rows';

/** What holds functions and has seldom calls of its own. */
const INSIDE: ReadonlySet<string> = new Set(['project', 'package', 'chunk', 'file', 'class']);
/** What has no code of its own to show. */
const FOLDERS: ReadonlySet<string> = new Set(['project', 'package', 'chunk', 'external']);
const DEPTHS = [1, 2, 3, 4, 5, 6, 8, 10];

export function CallsPage() {
  const rev = useStore((s) => s.dataRev);
  const root = useStore((s) => s.flowRoot);
  const picked = useStore((s) => (s.selection?.type === 'entity' ? s.selection.id : null));
  const direction = useStore((s) => s.flowDirection);
  const kinds = useStore((s) => s.flowKinds);
  const depth = useStore((s) => s.flowDepth);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const key = JSON.stringify([root, direction, kinds, depth]);
  // the rows that were folded, and the one that is picked, are those of this tree
  const view = useMemo(() => ({ closed: new Set<string>() }), [key]);
  const [at, setAt] = useState(0);
  const [showCode, setShowCode] = useState(true);
  useLayoutEffect(() => setAt(0), [key]);
  const { data, error } = useAsync(() => (root && kinds.length ? api.flow(root, direction, kinds, depth) : null), key, rev);
  const rows = data ? callRows(data, view.closed) : [];
  const facts = data && flowFacts(data);
  const row = rows[at];

  const turn = (path: string) => {
    if (!view.closed.delete(path)) view.closed.add(path);
    draw(0);
  };
  const pick = (i: number) => {
    setAt(i);
    setShowCode(true);
    if (rows[i]) selectEntity(rows[i].node.entity.id, { keepFlowRoot: true });
  };
  // more places than came with the calls are asked for when such a row is picked
  const longer = row?.node.via?.total ? row.node.via.relationId : undefined;
  const rest = useAsync(() => (longer ? api.relation(longer) : null), longer ?? '', rev);
  const sitesFor = (n: FlowNode) => (n.via ? sitesOf(rest.data?.relation?.id === n.via.relationId ? rest.data.relation.evidence : n.via.evidence) : FOLDERS.has(n.entity.kind) ? [] : sitesOf([n.entity]));
  const name = root ? (data?.entity.name ?? nameOfId(root)) : '';
  // a component that renders another calls it, in a way
  const only = kinds.every((k) => k === 'calls' || k === 'renders');
  return (
    <div class="page-list">
      <header class="page-h">
        <IconButton name="forward" label="Show What It Calls" pressed={direction === 'out'} on={() => store.set({ flowDirection: 'out' })} />
        <IconButton name="back" label="Show What Calls It" pressed={direction === 'in'} on={() => store.set({ flowDirection: 'in' })} />
        <span class="page-h-text">{!root ? 'Calls' : direction === 'out' ? `What ${name} ${only ? 'calls' : 'uses'}` : `What ${only ? 'calls' : 'uses'} ${name}`}</span>
        {root && picked && picked !== root && picked !== row?.node.entity.id ? (
          <button class="text-link" onClick={() => startCalls(picked)}>
            Start at {nameOfId(picked)}
          </button>
        ) : null}
        <span class="grow" />
        {facts ? (
          <span class="dim">
            {[many(facts.found, 'found', 'found'), facts.again && `${facts.again} in a loop`, facts.more && `${facts.more} with more`].filter(Boolean).join(', ')}
          </span>
        ) : null}
        <MenuButton
          cls="menu-field"
          menu={{
            label: 'Kinds of Links',
            face: (
              <>
                {kinds.length === RELATION_KINDS.length ? 'All links' : kinds.length ? kinds.map((k) => relationLabel(k, 'out')).join(', ') : 'No links'}
                <Icon name="down" />
              </>
            ),
            items: () => RELATION_KINDS.map((k) => ({ text: linkTitle(k, 'out'), checked: kinds.includes(k), on: () => store.set({ flowKinds: RELATION_KINDS.filter((x) => (x === k ? !kinds.includes(k) : kinds.includes(x))) }) })),
          }}
        />
        <MenuButton
          cls="menu-field"
          menu={{
            label: 'How Many Steps',
            face: (
              <>
                {many(depth, 'step')}
                <Icon name="down" />
              </>
            ),
            items: () => DEPTHS.map((d) => ({ text: many(d, 'step'), checked: d === depth, on: () => store.set({ flowDepth: d }) })),
          }}
        />
        <IconButton
          name="expand"
          label="Expand All"
          off={!view.closed.size}
          on={() => {
            view.closed.clear();
            draw(0);
          }}
        />
        <IconButton
          name="collapse"
          label="Collapse All"
          off={!rows.some((r) => r.depth === 1 && r.open)}
          on={() => {
            for (const r of rows) if (r.depth === 1 && r.open) view.closed.add(r.path);
            setAt(0);
            draw(0);
          }}
        />
      </header>
      {!root ? (
        <p class="page-note">Pick a function, a class or a file, in the list of files or with the search, to see {direction === 'out' ? 'what it calls' : 'what calls it'}.</p>
      ) : error ? (
        <ErrorBox error={error} what="calls" />
      ) : !kinds.length ? (
        <p class="page-note">Every kind of link is switched off.</p>
      ) : !data ? (
        <p class="page-note">Reading the calls…</p>
      ) : (
        <div class="with-code below">
          <Rows
            label="Calls"
            count={rows.length}
            at={at}
            onAt={pick}
            names={() => rows.map((r) => r.node.entity.name)}
            onKey={(e) => {
              if (!row) return false;
              if (e.key === 'Enter') showOnCodeMap(row.node.entity.id);
              else if (e.key === 'ArrowRight' && row.open === false) turn(row.path);
              else if (e.key === 'ArrowRight' && row.open) pick(at + 1);
              else if (e.key === 'ArrowLeft' && row.open) turn(row.path);
              else if (e.key === 'ArrowLeft' && row.depth) pick(rows.findIndex((r) => r.path === row.path.slice(0, row.path.lastIndexOf('/'))));
              else return false;
              return true;
            }}
            render={(i) => {
              const { path, depth: deep, node, open } = rows[i];
              const { entity: e, via } = node;
              return (
                <div
                  key={path}
                  id={rowId('Calls', i)}
                  class={`row tree-row${e.id === picked ? ' on' : ''}${i === at ? ' at' : ''}`}
                  style={{ paddingLeft: `${6 + deep * 16}px` }}
                  role="treeitem"
                  aria-level={deep + 1}
                  aria-expanded={open}
                  title={[e.name, placeOf(e)].filter(Boolean).join('\n')}
                  onClick={() => pick(i)}
                  onDblClick={() => showOnCodeMap(e.id)}
                  onContextMenu={(ev) => {
                    pick(i);
                    openMenu(ev, [...(e.id === root ? [] : [{ text: 'Start Again from Here', on: () => startCalls(e.id) }, '-' as const]), ...codeMenu(e)]);
                  }}
                >
                  <span
                    class="tree-turn"
                    onClick={(ev) => {
                      if (open === undefined) return;
                      ev.stopPropagation();
                      turn(path);
                    }}
                  >
                    {open === undefined ? null : <Icon name={open ? 'down' : 'right'} />}
                  </span>
                  <CodeIcon kind={e.kind} />
                  <span class="row-name">{e.name}</span>
                  {via && via.kind !== 'calls' ? <span class="dim">{relationLabel(via.kind, direction)}</span> : null}
                  <span class="row-text dim">{placeOf(e)}</span>
                  {node.cycle ? (
                    <span class="row-mark" title="It is already above in this branch, so it is not opened again">
                      <Icon name="reload" /> loop
                    </span>
                  ) : null}
                  {node.truncated ? (
                    <button
                      class="text-link"
                      title="There are more steps than are shown. This starts again from here."
                      onClick={(ev) => {
                        ev.stopPropagation();
                        startCalls(e.id);
                      }}
                    >
                      Show More
                    </button>
                  ) : null}
                </div>
              );
            }}
          >
            {rows.length < 2 && !view.closed.size ? (
            <p class="page-note">
              {!only ? 'lay found nothing with these kinds of links.' : direction === 'out' ? `lay found no calls from ${name} to anything else.` : `lay found no calls to ${name} from anything else.`}
              {only && INSIDE.has(data.entity.kind) ? ' Calls go from function to function: pick one that is inside it.' : ''}
            </p>
          ) : null}
          </Rows>
          {row && showCode && sitesFor(row.node).length ? <CodeBelow of={`${key} ${row.path}`} sites={sitesFor(row.node)} onClose={() => setShowCode(false)} /> : null}
        </div>
      )}
    </div>
  );
}
