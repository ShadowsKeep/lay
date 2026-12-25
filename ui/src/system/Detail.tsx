/** Side panel "detail" tab: the selected node, link or drawn edge, with every evidence line. */
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { SystemLink, SystemModel, SystemNode, SystemNodeDetail } from '../../../src/system/types';
import { fetchNodeDetail } from './api';
import { EditorLink, EvidenceRow, GlyphTag, LinkKindTag, SevGlyph, likeButton } from './bits';
import {
  KNOWN_LINK_KINDS,
  KNOWN_NODE_KINDS,
  attrLines,
  crossingLinks,
  groupByKind,
  isIntended,
  linkStatus,
  localNodeDetail,
  nodeStyleOf,
  presentKinds,
  type SysIndex,
  type ViewEdge,
} from './graph';
import { Turn } from '../frame/icons';
import { many } from '../util';

export interface DetailActions {
  /** Select a node and bring it into view. */
  goNode: (id: string) => void;
  /** Select one link (shows its evidence). */
  pickLink: (id: string) => void;
  openCode?: (entityId: string) => void;
  /** Open the ripple page of a function. */
  openFunction?: (functionId: string) => void;
  /** Open the field table of an object. */
  openFields?: (objectId: string) => void;
}

interface Ctx {
  model: SystemModel;
  index: SysIndex;
  actions: DetailActions;
}

function NodeRef({ ctx, node }: { ctx: Ctx; node: SystemNode }) {
  return (
    <button
      class="sv-ref"
      title={`${node.id}\nclick: show on the map`}
      onClick={(e) => {
        e.stopPropagation();
        ctx.actions.goNode(node.id);
      }}
    >
      <GlyphTag styles={ctx.model.styles} kind={node.kind} />
      <span class="sv-name">{node.name || node.id}</span>
    </button>
  );
}

function End({ ctx, id }: { ctx: Ctx; id: string }) {
  const node = ctx.index.byId.get(id);
  return node ? <NodeRef ctx={ctx} node={node} /> : <code>{id}</code>;
}

function LinkChips({ link }: { link: SystemLink }) {
  const status = linkStatus(link);
  return (
    <>
      {link.confidence === 'inferred' ? <span class="sv-chip sv-chip-inferred">worked out</span> : null}
      {link.pack === 'live' ? <span class="sv-chip">seen in traffic</span> : null}
      {status === 'missing' ? (
        <span class="sv-chip sv-chip-missing">✗ in your map, not found</span>
      ) : status === 'confirmed' ? (
        <span class="sv-chip sv-chip-ok">✓ in your map, found</span>
      ) : isIntended(link) ? (
        <span class="sv-chip">in your map</span>
      ) : null}
      {link.attrs?.live === true ? <span class="sv-chip">live</span> : null}
    </>
  );
}

function Attrs({ attrs }: { attrs: SystemNode['attrs'] | SystemLink['attrs'] }) {
  const keys = Object.keys(attrs ?? {}).sort();
  if (!keys.length) return null;
  return (
    <table class="sv-attrs">
      <tbody>
        {keys.map((k) => (
          <tr key={k}>
            <th>{k}</th>
            <td>
              {attrLines(attrs![k]).map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Section({ title, count, open = true, children }: { title: string; count?: number; open?: boolean; children: ComponentChildren }) {
  const [isOpen, setOpen] = useState(open);
  return (
    <section class="sv-sec">
      <button class="sv-sec-h" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Turn open={isOpen} />
        <span>{title}</span>
        {count !== undefined ? <span class="sv-count">{count}</span> : null}
      </button>
      {isOpen ? <div class="sv-sec-b">{children}</div> : null}
    </section>
  );
}

/** One link: the other end (or both ends), then every evidence line. */
function LinkRow({ ctx, link, ends }: { ctx: Ctx; link: SystemLink; ends: ComponentChildren }) {
  return (
    <div class="sv-lr">
      <div class="sv-lr-h" title={`${link.id}\nclick: select this link`} {...likeButton(() => ctx.actions.pickLink(link.id))}>
        {ends}
        <LinkChips link={link} />
      </div>
      {link.evidence.map((ev, i) => (
        <EvidenceRow key={`${ev.file}:${ev.line}:${ev.col}:${i}`} root={ctx.model.root} ev={ev} />
      ))}
    </div>
  );
}

function LinkSection({ ctx, title, items, dir }: { ctx: Ctx; title: string; items: SystemNodeDetail['outgoing']; dir: 'out' | 'in' }) {
  return (
    <Section title={title} count={items.length}>
      {groupByKind(items).map((g) => (
        <div class="sv-lg" key={g.kind}>
          <div class="sv-lg-h">
            <LinkKindTag styles={ctx.model.styles} kind={g.kind} />
            <span class="sv-count">{g.items.length}</span>
          </div>
          {g.items.map((it) => (
            <LinkRow
              key={it.link.id}
              ctx={ctx}
              link={it.link}
              ends={
                <>
                  <span class="sv-dir">{dir === 'out' ? '→' : '←'}</span>
                  <NodeRef ctx={ctx} node={it.other} />
                </>
              }
            />
          ))}
        </div>
      ))}
      {!items.length ? <div class="sv-none">none</div> : null}
    </Section>
  );
}

const VIA_CAP = 40;

export function NodeDetailPanel({ model, index, id, actions }: Ctx & { id: string }) {
  const ctx: Ctx = { model, index, actions };
  // Derived from the loaded model at once; replaced by GET /api/system/node when the server answers.
  const local = useMemo(() => localNodeDetail(model, id, index), [model, id]);
  const [remote, setRemote] = useState<{ model: SystemModel; id: string; detail: SystemNodeDetail } | null>(null);
  const [allVia, setAllVia] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    setAllVia(false);
    // only this page knows the parts that came from traffic
    if (index.byId.get(id)?.pack === 'live') return;
    fetchNodeDetail(model, id, ac.signal).then(
      (r) => {
        if (!ac.signal.aborted && !r.local && r.detail) setRemote({ model, id, detail: r.detail });
      },
      () => {},
    );
    return () => ac.abort();
  }, [model, id]);
  const detail = remote && remote.id === id && remote.model === model ? remote.detail : local;
  if (!detail) return <div class="sv-none sv-pad">node not found: {id}</div>;

  const node = detail.node;
  const style = nodeStyleOf(model.styles, node.kind);
  const ancestors = [...(detail.ancestors ?? [])].reverse();
  const children = detail.children ?? [];
  const issues = detail.issues ?? [];
  const outgoing = detail.outgoing ?? [];
  const incoming = detail.incoming ?? [];
  const via = crossingLinks(index, id);
  const viaShown = allVia ? via : via.slice(0, VIA_CAP);

  return (
    <div class="sv-detail">
      <header class="sv-dh">
        {ancestors.length ? (
          <div class="sv-crumbs">
            {ancestors.map((a) => (
              <span key={a.id}>
                <button class="sv-crumb" onClick={() => actions.goNode(a.id)} title={a.id}>
                  {a.name || a.id}
                </button>
                <span class="sv-crumb-sep">/</span>
              </span>
            ))}
          </div>
        ) : null}
        <div class="sv-title">
          <GlyphTag styles={model.styles} kind={node.kind} />
          <span class="sv-title-name">{node.name || node.id}</span>
        </div>
        <div class="sv-sub">
          {style.label} · pack {node.pack}
          {node.tags?.length ? ` · ${node.tags.join(', ')}` : ''}
        </div>
        <code class="sv-id">{node.id}</code>
        <div class="sv-where">
          {node.file ? (
            <>
              <code>
                {node.file}
                {node.line ? `:${node.line}` : ''}
              </code>
              <EditorLink root={model.root} file={node.file} line={node.line} />
            </>
          ) : (
            <span class="sv-none">not declared in a file</span>
          )}
          {node.entity && actions.openCode ? (
            <button class="btn btn-xs" title={node.entity} onClick={() => actions.openCode!(node.entity!)}>
              Go to Code
            </button>
          ) : null}
          {(node.kind === 'function' || node.kind === 'endpoint') && actions.openFunction ? (
            <button class="btn btn-xs" title="what it changes, who feels it, what it sends out" onClick={() => actions.openFunction!(node.id)}>
              Open Its Page
            </button>
          ) : null}
          {node.kind === 'object' && actions.openFields ? (
            <button class="btn btn-xs" title="who writes, reads and is woken by each field" onClick={() => actions.openFields!(node.id)}>
              Open Its Fields
            </button>
          ) : null}
        </div>
      </header>

      <Attrs attrs={node.attrs} />

      {issues.length ? (
        <Section title="Problems" count={issues.length}>
          {issues.map((i) => (
            <div class="sv-issue" key={i.id}>
              <div class="sv-issue-h">
                <SevGlyph severity={i.severity} />
                <span class="sv-issue-msg">{i.message}</span>
              </div>
              {i.node && i.node !== id ? <div class="sv-issue-on">on {index.byId.get(i.node)?.name ?? i.node}</div> : null}
              <EvidenceRow root={model.root} ev={{ file: i.file, line: i.line, col: i.col, text: i.text }} />
            </div>
          ))}
        </Section>
      ) : null}

      <LinkSection key={`out-${id}`} ctx={ctx} title="Outgoing" items={outgoing} dir="out" />
      <LinkSection key={`in-${id}`} ctx={ctx} title="Incoming" items={incoming} dir="in" />

      {via.length ? (
        <Section key={`via-${id}`} title="Through children" count={via.length} open={!(outgoing.length || incoming.length)}>
          {viaShown.map((v) => (
            <LinkRow
              key={v.link.id}
              ctx={ctx}
              link={v.link}
              ends={
                <>
                  <LinkKindTag styles={model.styles} kind={v.link.kind} />
                  <NodeRef ctx={ctx} node={v.inside} />
                  <span class="sv-dir">{v.out ? '→' : '←'}</span>
                  <NodeRef ctx={ctx} node={v.other} />
                </>
              }
            />
          ))}
          {via.length > VIA_CAP ? (
            <button class="sv-more" onClick={() => setAllVia(!allVia)}>
              {allVia ? 'Show fewer' : `+ ${many(via.length - VIA_CAP, 'more link')}`}
            </button>
          ) : null}
        </Section>
      ) : null}

      {children.length ? (
        <Section key={`kids-${id}`} title="Contains" count={children.length} open={children.length <= 30}>
          {children.map((c) => (
            <div key={c.id}>
              <NodeRef ctx={ctx} node={c} />
            </div>
          ))}
        </Section>
      ) : null}
    </div>
  );
}

export function LinkDetailPanel({ model, index, id, actions, onBack }: Ctx & { id: string; onBack?: () => void }) {
  const ctx: Ctx = { model, index, actions };
  const link = index.linkById.get(id);
  if (!link) return <div class="sv-none sv-pad">link not found: {id}</div>;
  return (
    <div class="sv-detail">
      <header class="sv-dh">
        {onBack ? (
          <button class="sv-crumb" onClick={onBack}>
            Back
          </button>
        ) : null}
        <div class="sv-title">
          <LinkKindTag styles={model.styles} kind={link.kind} />
          <span class="sv-sub">link · pack {link.pack}</span>
        </div>
        <div class="sv-ends">
          <End ctx={ctx} id={link.from} />
          <span class="sv-dir">→</span>
          <End ctx={ctx} id={link.to} />
        </div>
        <div class="sv-chips">
          {link.confidence === 'declared' ? <span class="sv-chip">seen in the code</span> : null}
          <LinkChips link={link} />
        </div>
        <code class="sv-id">{link.id}</code>
      </header>
      <Attrs attrs={link.attrs} />
      <Section title="Places in the code" count={link.evidence.length}>
        {link.evidence.map((ev, i) => (
          <EvidenceRow key={`${link.id}:${ev.file}:${ev.line}:${ev.col}:${i}`} root={model.root} ev={ev} />
        ))}
        {!link.evidence.length ? <div class="sv-none">No place in the code is known.</div> : null}
      </Section>
    </div>
  );
}

/** A drawn edge that stands for several links (lifted onto collapsed containers, or parallel). */
export function EdgeDetailPanel({ model, index, edge, actions }: Ctx & { edge: ViewEdge }) {
  const ctx: Ctx = { model, index, actions };
  return (
    <div class="sv-detail">
      <header class="sv-dh">
        <div class="sv-title">
          <LinkKindTag styles={model.styles} kind={edge.kind} />
          <span class="sv-sub">{many(edge.links.length, 'link')}</span>
        </div>
        {index.byId.has(edge.from) && index.byId.has(edge.to) ? (
          <div class="sv-ends">
            <End ctx={ctx} id={edge.from} />
            <span class="sv-dir">→</span>
            <End ctx={ctx} id={edge.to} />
          </div>
        ) : null}
      </header>
      <div class="sv-sec-b">
        {edge.links.map((l) => (
          <LinkRow
            key={l.id}
            ctx={ctx}
            link={l}
            ends={
              <>
                <End ctx={ctx} id={l.from} />
                <span class="sv-dir">→</span>
                <End ctx={ctx} id={l.to} />
              </>
            }
          />
        ))}
      </div>
    </div>
  );
}

/** Shown when nothing is selected. */
export function Overview({ model }: { model: SystemModel }) {
  const nodeKinds = presentKinds(model.nodes.map((n) => n.kind), KNOWN_NODE_KINDS);
  const linkKinds = presentKinds(model.links.map((l) => l.kind), KNOWN_LINK_KINDS);
  const inferred = model.links.filter((l) => l.confidence === 'inferred').length;
  return (
    <div class="sv-detail">
      <header class="sv-dh">
        <div class="sv-title">
          <span class="sv-title-name">{model.rootName || 'system'}</span>
        </div>
        <div class="sv-sub">
          {many(model.nodes.length, 'part')}, {many(model.links.length, 'link')}{inferred ? ` (${inferred} worked out)` : ''}
        </div>
        <div class="sv-none">Click a part or a line to see where it is in the code. Double click a part to open it.</div>
      </header>
      <Section title="Parts" count={model.nodes.length}>
        {nodeKinds.map((k) => (
          <div class="sv-kv" key={k}>
            <GlyphTag styles={model.styles} kind={k} />
            <span>{nodeStyleOf(model.styles, k).label}</span>
            <span class="sv-count">{model.nodes.filter((n) => n.kind === k).length}</span>
          </div>
        ))}
      </Section>
      <Section title="Links" count={model.links.length}>
        {linkKinds.map((k) => (
          <div class="sv-kv" key={k}>
            <LinkKindTag styles={model.styles} kind={k} />
            <span class="sv-count">{model.links.filter((l) => l.kind === k).length}</span>
          </div>
        ))}
        {!linkKinds.length ? <div class="sv-none">no links</div> : null}
      </Section>
    </div>
  );
}
