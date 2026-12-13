import { useState } from 'preact/hooks';
import type { FlowNode } from '../../../src/model/api';
import type { RelationKind } from '../../../src/model/types';
import { api } from '../api';
import { useAsync } from '../hooks';
import { selectEntity, store, useStore } from '../state';
import { RELATION_KINDS, fmtNum } from '../util';
import { Empty, EntityLink, ErrorBox, Loading, RelBadge } from './common';
import { EvidenceLine } from './Evidence';

const DEPTHS = [1, 2, 3, 4, 5, 6, 8, 10];

interface FlowStats {
  nodes: number;
  cycles: number;
  truncated: number;
  maxDepth: number;
}

function stats(root: FlowNode): FlowStats {
  const s: FlowStats = { nodes: 0, cycles: 0, truncated: 0, maxDepth: 0 };
  const walk = (n: FlowNode, d: number) => {
    s.nodes++;
    if (n.cycle) s.cycles++;
    if (n.truncated) s.truncated++;
    s.maxDepth = Math.max(s.maxDepth, d);
    for (const c of n.children ?? []) walk(c, d + 1);
  };
  walk(root, 0);
  return s;
}

export function FlowView() {
  const rev = useStore((s) => s.dataRev);
  const root = useStore((s) => s.flowRoot);
  const selection = useStore((s) => s.selection);
  const direction = useStore((s) => s.flowDirection);
  const kinds = useStore((s) => s.flowKinds);
  const depth = useStore((s) => s.flowDepth);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const key = JSON.stringify([root, direction, kinds, depth]);
  const st = useAsync(() => (root ? api.flow(root, direction, kinds, depth) : null), key, rev);

  const toggleKind = (k: RelationKind) => {
    const cur = store.state.flowKinds;
    const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
    store.set({ flowKinds: RELATION_KINDS.filter((x) => next.includes(x)) });
  };
  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const s = new Set(prev);
      if (s.has(path)) s.delete(path);
      else s.add(path);
      return s;
    });

  const selId = selection?.type === 'entity' ? selection.id : null;
  const s = st.data ? stats(st.data) : null;

  return (
    <div class="flow">
      <div class="tools">
        <span class="seg" role="group" aria-label="direction">
          <button class={`seg-b${direction === 'out' ? ' on' : ''}`} onClick={() => store.set({ flowDirection: 'out' })}>
            callees →
          </button>
          <button class={`seg-b${direction === 'in' ? ' on' : ''}`} onClick={() => store.set({ flowDirection: 'in' })}>
            ← callers
          </button>
        </span>
        <span class="kinds">
          {RELATION_KINDS.map((k) => (
            <label key={k} class={`chk kt-${k}`}>
              <input type="checkbox" checked={kinds.includes(k)} onChange={() => toggleKind(k)} />
              <span class={`rk rk-${k}`}>{k}</span>
            </label>
          ))}
        </span>
        <label class="chk">
          depth
          <select value={String(depth)} onChange={(e) => store.set({ flowDepth: Number(e.currentTarget.value) || 3 })}>
            {DEPTHS.map((d) => (
              <option key={d} value={String(d)}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <button class="btn" onClick={() => setCollapsed(new Set())} title="expand all branches">
          expand all
        </button>
        <span class="grow" />
        {st.loading ? <span class="busy">loading…</span> : null}
        {s ? (
          <span class="dim">
            {fmtNum(s.nodes)} nodes · depth {s.maxDepth}
            {s.cycles ? ` · ${s.cycles} cycle${s.cycles === 1 ? '' : 's'}` : ''}
            {s.truncated ? ` · ${s.truncated} truncated` : ''}
          </span>
        ) : null}
      </div>
      {root && selId && selId !== root ? (
        <div class="scope-note">
          rooted at <code>{root}</code>
          <button class="lnk" onClick={() => store.set({ flowRoot: selId })}>
            re-root at selection
          </button>
        </div>
      ) : null}
      <div class="flow-body">
        {!root ? <Empty>Select a symbol (or file) to see what it {direction === 'out' ? 'calls' : 'is called by'}.</Empty> : null}
        {root && st.error ? <ErrorBox error={st.error} what="flow" /> : null}
        {root && !st.data && !st.error ? <Loading label="flow" /> : null}
        {st.data ? (
          <div class={`flow-tree${st.loading ? ' is-refreshing' : ''}`}>
            <FlowNodeView node={st.data} path="0" depth={0} collapsed={collapsed} toggle={toggle} selId={selId} direction={direction} />
            {!st.data.children?.length ? (
              <Empty>
                No {direction === 'out' ? 'outgoing' : 'incoming'} {kinds.join('/') || '(no kinds selected)'} relations.
              </Empty>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function FlowNodeView({
  node,
  path,
  depth,
  collapsed,
  toggle,
  selId,
  direction,
}: {
  node: FlowNode;
  path: string;
  depth: number;
  collapsed: Set<string>;
  toggle: (p: string) => void;
  selId: string | null;
  direction: 'out' | 'in';
}) {
  const kids = Array.isArray(node.children) ? node.children : [];
  const isOpen = !collapsed.has(path);
  const via = node.via;
  const viaEv = Array.isArray(via?.evidence) ? via!.evidence : [];
  const [allEv, setAllEv] = useState(false);
  const pad = { paddingLeft: `${depth * 16}px` };
  return (
    <div class="fl">
      <div class={`fl-row${node.entity.id === selId ? ' sel' : ''}${depth === 0 ? ' fl-root' : ''}`} style={pad}>
        <span class={`tr-caret${kids.length ? '' : ' none'}`} onClick={() => kids.length && toggle(path)}>
          {kids.length ? (isOpen ? '▾' : '▸') : ''}
        </span>
        {via ? <RelBadge kind={via.kind} direction={direction} /> : <span class="tag">root</span>}
        <EntityLink e={node.entity} showFile onSelect={(id) => selectEntity(id, { keepFlowRoot: true })} />
        {node.cycle ? (
          <span class="flag flag-cycle" title="already appears higher on this branch: not expanded">
            ↻ cycle
          </span>
        ) : null}
        {node.truncated ? (
          <button
            class="flag flag-trunc"
            title="depth limit reached: re-root the flow here"
            onClick={() => store.set({ flowRoot: node.entity.id })}
          >
            … more
          </button>
        ) : null}
        {depth > 0 ? (
          <button class="lnk fl-reroot" title="re-root the flow at this entity" onClick={() => store.set({ flowRoot: node.entity.id })}>
            ⤒
          </button>
        ) : null}
      </div>
      {viaEv.length ? (
        <div class="fl-via" style={{ paddingLeft: `${depth * 16 + 18}px` }}>
          {(allEv ? viaEv : viaEv.slice(0, 1)).map((ev, i) => (
            <EvidenceLine key={`${ev.file}:${ev.line}:${ev.col}:${i}`} ev={ev} />
          ))}
          {viaEv.length > 1 ? (
            <button class="lnk more" onClick={() => setAllEv(!allEv)}>
              {allEv ? 'fewer' : `+${viaEv.length - 1} more sites`}
            </button>
          ) : null}
        </div>
      ) : null}
      {isOpen
        ? kids.map((c, i) => (
            <FlowNodeView
              key={`${c.entity.id}:${i}`}
              node={c}
              path={`${path}/${i}`}
              depth={depth + 1}
              collapsed={collapsed}
              toggle={toggle}
              selId={selId}
              direction={direction}
            />
          ))
        : null}
    </div>
  );
}
