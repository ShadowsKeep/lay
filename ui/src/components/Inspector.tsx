import { useEffect, useState } from 'preact/hooks';
import type { EdgeDetail, EntityDetail, EntitySummary, RelationGroup } from '../../../src/model/api';
import type { Evidence, RelationKind } from '../../../src/model/types';
import { api } from '../api';
import { useAsync } from '../hooks';
import {
  openBroken,
  select,
  selectEntity,
  setExpanded,
  setSelAncestors,
  setTab,
  store,
  useStore,
} from '../state';
import { cleanIssues, compareIssueViews, normCounts, totalCounts } from '../issues';
import { RELATION_KINDS, errorMessage, fmtNum } from '../util';
import { Empty, EntityLink, ErrorBox, KindBadge, Loading, RelBadge, Section, useLimit } from './common';
import { EditorLink, EvidenceLine, EvidenceList, SourceExcerptView } from './Evidence';
import { CountsInline, IssueList } from './Issues';

type EvMode = 'first' | 'all' | 'none';

export function Inspector() {
  const sel = useStore((s) => s.selection);
  let body;
  if (!sel) {
    body = (
      <Empty>
        Nothing selected.
        <br />
        Click a node, row or tree item, or press <kbd>/</kbd> to search.
      </Empty>
    );
  } else if (sel.type === 'entity') {
    body = <EntityInspector key={sel.id} id={sel.id} />;
  } else {
    body = <EdgeInspector key={`${sel.from}->${sel.to}`} from={sel.from} to={sel.to} />;
  }
  return <div class="ins">{body}</div>;
}

// ---------------------------------------------------------------- entity

function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const copy = (text: string) => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text) && done());
    } else if (fallbackCopy(text)) done();
  };
  return [copied, copy];
}

function fallbackCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function revealInMap(ancestors: EntitySummary[]): void {
  const ids = ancestors.map((a) => a.id).filter((id) => !id.startsWith('project:'));
  setExpanded([...store.state.expanded, ...ids]);
  setTab('map');
}

function EntityInspector({ id }: { id: string }) {
  const rev = useStore((s) => s.dataRev);
  const st = useAsync(() => api.entity(id), id, rev);
  const [evMode, setEvMode] = useState<EvMode>('first');
  const [copied, copy] = useCopy();
  const [showLoc, setShowLoc] = useState(false);

  useEffect(() => {
    const d = st.data;
    if (d && d.entity && d.entity.id === id) setSelAncestors(id, (d.ancestors ?? []).map((a) => a.id));
  }, [st.data, id]);

  if (st.error) {
    return (
      <div class="ins-body">
        <div class="ins-id">
          <code>{id}</code>
        </div>
        <ErrorBox error={st.error} what="entity" />
        <div class="hint">The entity may have been removed by the latest re-analysis.</div>
      </div>
    );
  }
  if (!st.data) return <Loading label="entity" />;
  const d: EntityDetail = st.data;
  const e = d.entity;
  const ancestors = Array.isArray(d.ancestors) ? d.ancestors : [];
  const children = Array.isArray(d.children) ? d.children : [];
  const groups = Array.isArray(d.relations) ? d.relations : [];
  const line = e.range?.start?.line;
  const col = e.range?.start?.col;
  const isSourceBacked = e.kind !== 'project' && e.kind !== 'package' && e.kind !== 'chunk' && e.kind !== 'external';
  const outTotal = groups.filter((g) => g.direction === 'out').reduce((a, g) => a + (g.total ?? 0), 0);
  const inTotal = groups.filter((g) => g.direction === 'in').reduce((a, g) => a + (g.total ?? 0), 0);

  return (
    <div class={`ins-body${st.loading ? ' is-refreshing' : ''}`}>
      <div class="ins-head">
        <div class="ins-title">
          <KindBadge kind={e.kind} />
          <span class="ins-name">{e.name}</span>
          {e.exported ? <span class="tag tag-exp">exported</span> : null}
        </div>
        <div class="ins-id">
          <code title={e.id}>{e.id}</code>
          <button class="btn btn-xs" onClick={() => copy(e.id)} title="copy id">
            {copied ? 'copied' : 'copy'}
          </button>
        </div>
        {e.file ? (
          <div class="ins-loc">
            {isSourceBacked ? (
              <>
                <button class="lnk" onClick={() => setShowLoc(!showLoc)} title="toggle source excerpt">
                  {showLoc ? '▾ ' : '▸ '}
                  {e.file}
                  {line ? `:${line}` : ''}
                </button>
                <EditorLink file={e.file} line={line ?? 1} col={col} />
              </>
            ) : (
              <span class="dim">dir {e.file || '.'}</span>
            )}
          </div>
        ) : null}
        {showLoc && e.file && isSourceBacked ? <SourceExcerptView file={e.file} line={line ?? 1} col={col} /> : null}
        {ancestors.length ? (
          <div class="crumbs" title="ancestors">
            {[...ancestors].reverse().map((a) => (
              <span key={a.id} class="crumb">
                <button class="lnk" onClick={() => selectEntity(a.id)} title={a.id}>
                  {a.name}
                </button>
                <span class="crumb-sep">›</span>
              </span>
            ))}
            <span class="crumb crumb-cur">{e.name}</span>
          </div>
        ) : null}
        <div class="ins-metrics">
          {e.loc !== undefined ? (
            <span>
              loc <b>{fmtNum(e.loc)}</b>
            </span>
          ) : null}
          <span title="distinct entities using this (calls+references+renders+imports)">
            fan-in <b>{fmtNum(d.fanIn)}</b>
          </span>
          <span title="distinct entities this uses">
            fan-out <b>{fmtNum(d.fanOut)}</b>
          </span>
          {e.hash ? <span class="dim" title="declaration hash">#{e.hash}</span> : null}
        </div>
        {e.route ? (
          <div class="ins-route">
            route <code>{e.route}</code>
          </div>
        ) : null}
        {e.tags?.length ? (
          <div class="tags">
            {e.tags.map((t) => (
              <span key={t} class={`tag tag-${t}`}>
                {t}
              </span>
            ))}
          </div>
        ) : null}
        {e.signature ? <pre class="sig">{e.signature}</pre> : null}
        {e.doc ? <div class="doc">{e.doc}</div> : null}
        <div class="ins-actions">
          {e.kind !== 'external' ? (
            <button class="btn btn-xs" onClick={() => revealInMap(ancestors)} title="expand ancestors on the Map">
              reveal in map
            </button>
          ) : null}
          <button class="btn btn-xs" onClick={() => setTab('flow')}>
            flow
          </button>
          <button class="btn btn-xs" onClick={() => setTab('summary')}>
            summary
          </button>
        </div>
      </div>

      <IssuesSection detail={d} />

      {children.length ? <ChildrenList items={children} /> : null}

      <div class="ins-rel-h">
        <span class="sec-t">relations</span>
        <span class="dim">
          out {fmtNum(outTotal)} · in {fmtNum(inTotal)}
        </span>
        <span class="seg" role="group" aria-label="evidence display">
          {(['none', 'first', 'all'] as EvMode[]).map((m) => (
            <button key={m} class={`seg-b${evMode === m ? ' on' : ''}`} onClick={() => setEvMode(m)} title={`evidence: ${m}`}>
              {m === 'none' ? 'no ev' : m === 'first' ? '1st ev' : 'all ev'}
            </button>
          ))}
        </span>
      </div>
      {groups.length === 0 ? <Empty>No relations.</Empty> : null}
      {groups.map((g) => (
        <RelationGroupView key={`${g.kind}:${g.direction}`} group={g} mode={evMode} />
      ))}
    </div>
  );
}

/** Issues located inside the entity (EntityDetail.issues / issueCounts; missing fields = none). */
function IssuesSection({ detail }: { detail: EntityDetail }) {
  const id = detail.entity.id;
  const issues = cleanIssues(detail.issues).slice().sort(compareIssueViews);
  // issueCounts includes info (unlike Tree / Map badges); fall back to tallying the list.
  const counts = detail.issueCounts ? normCounts(detail.issueCounts) : normCounts(tallyList(issues));
  const total = Math.max(totalCounts(counts), issues.length);
  if (!total) return null;
  const capped = issues.length < total;
  const serious = counts.error + counts.warn > 0;
  return (
    <Section
      title="issues"
      count={undefined}
      className={`ins-iss${counts.error ? ' has-err' : counts.warn ? ' has-warn' : ''}`}
      defaultOpen={serious || issues.length <= 8}
      extra={
        <span class="ins-iss-x">
          <CountsInline counts={counts} />
          <button class="btn btn-xs" onClick={() => openBroken({ scope: id })} title="open the Broken tab scoped to this entity">
            broken ›
          </button>
        </span>
      }
    >
      {issues.length ? <IssueList issues={issues} currentId={id} max={40} /> : null}
      {capped ? (
        <div class="hint">
          showing {fmtNum(issues.length)} of {fmtNum(total)} ·{' '}
          <button class="lnk" onClick={() => openBroken({ scope: id })}>
            open all in Broken
          </button>
        </div>
      ) : null}
    </Section>
  );
}

function tallyList(list: readonly { severity: string }[]): { error: number; warn: number; info: number } {
  const c = { error: 0, warn: 0, info: 0 };
  for (const i of list) if (i.severity === 'error' || i.severity === 'warn' || i.severity === 'info') c[i.severity]++;
  return c;
}

function ChildrenList({ items }: { items: EntitySummary[] }) {
  const { shown, more } = useLimit(items, 40);
  return (
    <Section title="children" count={items.length} defaultOpen={items.length <= 60}>
      <div class="list">
        {shown.map((c) => (
          <div key={c.id} class="list-row">
            <EntityLink e={c} />
            {c.line ? <span class="dim">:{c.line}</span> : null}
          </div>
        ))}
      </div>
      {more}
    </Section>
  );
}

function RelationGroupView({ group, mode }: { group: RelationGroup; mode: EvMode }) {
  const items = Array.isArray(group.items) ? group.items : [];
  const { shown, more } = useLimit(items, 30);
  const title = (
    <>
      <span class="dir">{group.direction === 'out' ? '→' : '←'}</span>
      <RelBadge kind={group.kind} direction={group.direction} />
    </>
  );
  const count = items.length < group.total ? `${items.length}/${group.total}` : group.total;
  return (
    <Section title={title} count={count} defaultOpen={group.total <= 40} className={`relg relg-${group.kind}`}>
      {shown.map((it) => (
        <RelationItem key={it.relationId} item={it} mode={mode} />
      ))}
      {more}
      {items.length < group.total ? (
        <div class="hint">{group.total - items.length} more not listed by the server</div>
      ) : null}
    </Section>
  );
}

function attrFlags(attrs: { typeOnly?: boolean; dynamic?: boolean; reexport?: boolean } | undefined) {
  if (!attrs) return null;
  return (
    <>
      {attrs.typeOnly ? <span class="flag" title="every site is type-only">type</span> : null}
      {attrs.dynamic ? <span class="flag" title="dynamic import() / require()">dyn</span> : null}
      {attrs.reexport ? <span class="flag" title="re-export (export … from)">re-export</span> : null}
    </>
  );
}

function RelationItem({ item, mode }: { item: RelationGroup['items'][number]; mode: EvMode }) {
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState<Evidence[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchErr, setFetchErr] = useState<string | null>(null);
  const evidence = full ?? (Array.isArray(item.evidence) ? item.evidence : []);
  const total = Math.max(item.evidenceCount ?? evidence.length, evidence.length);
  const showAll = expanded || mode === 'all';
  const shown = !expanded && mode === 'none' ? [] : showAll ? evidence : evidence.slice(0, 1);
  const hidden = total - shown.length;

  const more = () => {
    setExpanded(true);
    if (!full && evidence.length < total && !fetching) {
      setFetching(true);
      setFetchErr(null);
      api.relation(item.relationId).then(
        (r) => {
          setFull(Array.isArray(r.relation?.evidence) ? r.relation.evidence : evidence);
          setFetching(false);
        },
        (e: unknown) => {
          setFetchErr(errorMessage(e));
          setFetching(false);
        },
      );
    }
  };

  return (
    <div class="ri">
      <div class="ri-h">
        <EntityLink e={item.other} showFile />
        {attrFlags(item.attrs)}
        <button
          class="ri-n"
          onClick={(e) => {
            e.stopPropagation();
            if (expanded) setExpanded(false);
            else more();
          }}
          title={`${total} evidence site${total === 1 ? '' : 's'}`}
        >
          ×{total}
        </button>
      </div>
      {shown.length ? (
        <div class="ri-ev">
          {shown.map((ev, i) => (
            <EvidenceLine key={`${ev.file}:${ev.line}:${ev.col}:${i}`} ev={ev} />
          ))}
        </div>
      ) : null}
      {hidden > 0 && !(expanded && fetching) ? (
        <button class="lnk more ri-more" onClick={more}>
          +{hidden} more site{hidden === 1 ? '' : 's'}
        </button>
      ) : null}
      {fetching ? <Loading label="evidence" /> : null}
      {fetchErr ? <ErrorBox error={fetchErr} what="relation" /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- edge

function EdgeInspector({ from, to }: { from: string; to: string }) {
  const rev = useStore((s) => s.dataRev);
  const kinds = useStore((s) => s.mapKinds);
  const externals = useStore((s) => s.externals);
  const hideTests = useStore((s) => s.hideTests);
  const mapLimit = useStore((s) => s.mapLimit);
  // Same frontier as the Map that drew the edge, so `total` matches the edge weight.
  const expanded = useStore((s) => s.expanded);
  const root = useStore((s) => s.mapRoot);
  const key = JSON.stringify([from, to, kinds, externals, hideTests, mapLimit, expanded, root]);
  const st = useAsync(
    () => api.edge(from, to, { kinds, externals, hideTests, maxNodes: mapLimit, expanded, root: root ?? undefined }),
    key,
    rev,
  );
  if (st.error) {
    const notFound = st.error && /404/.test(st.error);
    return (
      <div class="ins-body">
        <div class="ins-title">
          <span class="tag">edge</span>
        </div>
        <div class="dim edge-ids">
          {from} → {to}
        </div>
        <ErrorBox error={st.error} what="edge" />
        {notFound ? <div class="hint">The edge may no longer exist with the current filters.</div> : null}
      </div>
    );
  }
  if (!st.data) return <Loading label="edge" />;
  const d: EdgeDetail = st.data;
  const rels = Array.isArray(d.relations) ? d.relations : [];
  const byKind = new Map<RelationKind, EdgeDetail['relations']>();
  let sites = 0;
  for (const r of rels) {
    const k = r.relation.kind;
    const list = byKind.get(k) ?? [];
    list.push(r);
    byKind.set(k, list);
    sites += r.relation.evidence?.length ?? 0;
  }
  return (
    <div class={`ins-body${st.loading ? ' is-refreshing' : ''}`}>
      <div class="ins-head">
        <div class="ins-title">
          <span class="tag">aggregate edge</span>
        </div>
        <div class="edge-ends">
          <EntityLink e={d.from} showFile />
          <span class="arrow">→</span>
          <EntityLink e={d.to} showFile />
        </div>
        <div class="ins-metrics">
          <span>
            relations <b>{fmtNum(d.total)}</b>
          </span>
          <span>
            sites <b>{fmtNum(sites)}</b>
          </span>
          <button
            class="btn btn-xs"
            onClick={() => select({ type: 'edge', from: to, to: from })}
            title="inspect the reverse direction"
          >
            reverse
          </button>
        </div>
        <div class="kinds-row">
          {RELATION_KINDS.filter((k) => byKind.has(k)).map((k) => (
            <RelBadge key={k} kind={k} count={byKind.get(k)!.length} />
          ))}
        </div>
        {rels.length < d.total ? <div class="hint">showing {rels.length} of {d.total} relations (server cap)</div> : null}
      </div>
      {rels.length === 0 ? (
        <Empty>No underlying relations with the current Map filters and expansion (an expanded end lifts onto its children).</Empty>
      ) : null}
      {RELATION_KINDS.filter((k) => byKind.has(k)).map((k) => (
        <Section key={k} title={<RelBadge kind={k} direction="out" />} count={byKind.get(k)!.length} className={`relg relg-${k}`}>
          {byKind.get(k)!.map((r) => (
            <div key={r.relation.id} class="er">
              <div class="er-h">
                <EntityLink e={r.from} />
                <span class="arrow">→</span>
                <EntityLink e={r.to} />
                {attrFlags(r.relation.attrs)}
                <span class="ri-n" title="evidence sites">
                  ×{r.relation.evidence?.length ?? 0}
                </span>
              </div>
              <EvidenceList evidence={r.relation.evidence ?? []} max={3} />
            </div>
          ))}
        </Section>
      ))}
      <div class="hint">Relations between anything inside both ends, lifted onto this edge.</div>
    </div>
  );
}

