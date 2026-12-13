import type { EntitySummary, IssueView, ModelDiff } from '../../../src/model/api';
import { api } from '../api';
import { useAsync } from '../hooks';
import { cleanIssues, compareIssueViews, countsLabel } from '../issues';
import { useStore } from '../state';
import { fmtNum } from '../util';
import { Empty, EntityLink, ErrorBox, Loading, RelBadge, Section, useLimit } from './common';
import { EvidenceList } from './Evidence';
import { CountsInline, IssueList } from './Issues';

type RelChange = ModelDiff['relations']['added'][number];

export function DiffView() {
  const rev = useStore((s) => s.dataRev);
  const st = useAsync(() => api.diff(), 'diff', rev);
  if (st.error) return <ErrorBox error={st.error} what="diff" />;
  if (st.loading && st.data === undefined) return <Loading label="diff" />;
  const d = st.data;
  if (!d) {
    return (
      <Empty>
        No baseline. Run: <code>lay serve --diff &lt;git-ref&gt;</code>
      </Empty>
    );
  }
  const stats = d.stats ?? ({} as ModelDiff['stats']);
  const ents = d.entities ?? { added: [], removed: [], changed: [] };
  const rels = d.relations ?? { added: [], removed: [] };
  const structure = Array.isArray(d.structureEdges) ? d.structureEdges : [];
  // Older diffs have no issues block: treat as empty (and say so) rather than claiming "nothing broke".
  const hasIssues = !!d.issues && typeof d.issues === 'object';
  const added = cleanIssues(d.issues?.added).slice().sort(compareIssueViews);
  const removed = cleanIssues(d.issues?.removed).slice().sort(compareIssueViews);
  return (
    <div class={`diff${st.loading ? ' is-refreshing' : ''}`}>
      <div class="diff-head">
        <span>
          base <code>{d.base?.source ?? '?'}</code> <span class="dim">{d.base?.generatedAt}</span>
        </span>
        <span class="arrow">→</span>
        <span>
          head <code>{d.head?.source ?? 'working tree'}</code> <span class="dim">{d.head?.generatedAt}</span>
        </span>
      </div>
      <div class="stats">
        <Stat label="entities +" value={stats.entitiesAdded} cls="pos" />
        <Stat label="entities −" value={stats.entitiesRemoved} cls="neg" />
        <Stat label="entities ~" value={stats.entitiesChanged} cls="chg" />
        <Stat label="relations +" value={stats.relationsAdded} cls="pos" />
        <Stat label="relations −" value={stats.relationsRemoved} cls="neg" />
        <Stat label="files touched" value={stats.filesTouched} />
        {hasIssues ? <Stat label="newly broken" value={stats.issuesAdded ?? added.length} cls="neg" /> : null}
        {hasIssues ? <Stat label="fixed" value={stats.issuesRemoved ?? removed.length} cls="pos" /> : null}
      </div>

      {hasIssues ? (
        <>
          <IssueChangeList title="newly broken" items={added} cls="neg" />
          <IssueChangeList title="fixed" items={removed} cls="pos" fixed />
        </>
      ) : (
        <div class="hint diff-noiss">This diff has no broken-link data (baseline from an older lay).</div>
      )}

      <Section title="structure edges" count={structure.length}>
        {structure.length ? (
          <table class="grid diff-se">
            <thead>
              <tr>
                <th>from</th>
                <th />
                <th>to</th>
                <th class="c-num">before</th>
                <th class="c-num">after</th>
                <th class="c-num">Δ</th>
              </tr>
            </thead>
            <tbody>
              {structure.map((s) => {
                const delta = (s.after ?? 0) - (s.before ?? 0);
                const cls = s.before === 0 ? 'pos' : s.after === 0 ? 'neg' : delta > 0 ? 'pos' : delta < 0 ? 'neg' : '';
                return (
                  <tr key={`${s.from.id}->${s.to.id}`} class={cls}>
                    <td>
                      <EntityLink e={s.from} />
                    </td>
                    <td class="arrow">→</td>
                    <td>
                      <EntityLink e={s.to} />
                    </td>
                    <td class="c-num">{fmtNum(s.before)}</td>
                    <td class="c-num">{fmtNum(s.after)}</td>
                    <td class={`c-num ${cls}`}>{delta > 0 ? `+${delta}` : delta}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <Empty>no structure-level dependency changes</Empty>
        )}
      </Section>

      <EntityChangeList title="entities added" items={ents.added ?? []} cls="pos" />
      <EntityChangeList title="entities removed" items={ents.removed ?? []} cls="neg" removed />
      <ChangedList items={ents.changed ?? []} />
      <RelationChangeList title="relations added" items={rels.added ?? []} cls="pos" />
      <RelationChangeList title="relations removed" items={rels.removed ?? []} cls="neg" removed />
    </div>
  );
}

function tally(list: readonly IssueView[]): { error: number; warn: number; info: number } {
  const c = { error: 0, warn: 0, info: 0 };
  for (const i of list) if (i.severity === 'error' || i.severity === 'warn' || i.severity === 'info') c[i.severity]++;
  return c;
}

/**
 * Newly broken (head-only) or fixed (baseline-only) issues. Fixed issues point at baseline
 * source, so they get no working-tree excerpt and their entity links are marked.
 */
function IssueChangeList({ title, items, cls, fixed }: { title: string; items: IssueView[]; cls: string; fixed?: boolean }) {
  const counts = tally(items);
  return (
    <Section
      title={title}
      count={items.length}
      defaultOpen={items.length > 0 && items.length <= 300}
      className={`diff-${cls} diff-iss`}
      extra={items.length ? <span title={countsLabel(counts, true)}><CountsInline counts={counts} /></span> : undefined}
    >
      {items.length ? (
        <IssueList issues={items} selectOnClick={!fixed} noExcerpt={!!fixed} removed={!!fixed} max={100} />
      ) : (
        <Empty>{fixed ? 'nothing fixed' : 'nothing newly broken'}</Empty>
      )}
    </Section>
  );
}

function Stat({ label, value, cls }: { label: string; value: number | undefined; cls?: string }) {
  return (
    <span class={`stat${cls ? ` ${cls}` : ''}`}>
      <b>{fmtNum(value ?? 0)}</b>
      <span class="dim">{label}</span>
    </span>
  );
}

function EntityChangeList({ title, items, cls, removed }: { title: string; items: EntitySummary[]; cls: string; removed?: boolean }) {
  const { shown, more } = useLimit(items, 100);
  return (
    <Section title={title} count={items.length} defaultOpen={items.length > 0 && items.length <= 200} className={`diff-${cls}`}>
      {items.length ? (
        <div class="list">
          {shown.map((e) => (
            <div key={e.id} class={`list-row ${cls}`}>
              <span class="mark">{removed ? '−' : '+'}</span>
              <EntityLink e={e} showFile disabled={removed} title={removed ? `${e.id}\n(removed: not in the current model)` : undefined} />
            </div>
          ))}
          {more}
        </div>
      ) : (
        <Empty>none</Empty>
      )}
    </Section>
  );
}

function ChangedList({ items }: { items: ModelDiff['entities']['changed'] }) {
  const { shown, more } = useLimit(items, 100);
  return (
    <Section title="entities changed" count={items.length} defaultOpen={items.length > 0 && items.length <= 200} className="diff-chg">
      {items.length ? (
        <div class="list">
          {shown.map((c) => (
            <div key={c.entity.id} class="chg-row">
              <div class="list-row chg">
                <span class="mark">~</span>
                <EntityLink e={c.entity} showFile />
                <span class="flags">
                  {(c.fields ?? []).map((f) => (
                    <span key={f} class="flag">
                      {f}
                    </span>
                  ))}
                </span>
              </div>
              {c.before !== undefined || c.after !== undefined ? (
                <div class="sig-diff">
                  {c.before !== undefined ? <pre class="sig neg">− {c.before}</pre> : null}
                  {c.after !== undefined ? <pre class="sig pos">+ {c.after}</pre> : null}
                </div>
              ) : null}
            </div>
          ))}
          {more}
        </div>
      ) : (
        <Empty>none</Empty>
      )}
    </Section>
  );
}

function RelationChangeList({ title, items, cls, removed }: { title: string; items: RelChange[]; cls: string; removed?: boolean }) {
  const { shown, more } = useLimit(items, 60);
  return (
    <Section title={title} count={items.length} defaultOpen={items.length > 0 && items.length <= 60} className={`diff-${cls}`}>
      {items.length ? (
        <div class="list">
          {shown.map((r) => (
            <div key={r.relationId} class={`er ${cls}`}>
              <div class="er-h">
                <span class="mark">{removed ? '−' : '+'}</span>
                <RelBadge kind={r.kind} />
                {removed ? <RemovedRef e={r.from} /> : <EntityLink e={r.from} />}
                <span class="arrow">→</span>
                {removed ? <RemovedRef e={r.to} /> : <EntityLink e={r.to} />}
              </div>
              <EvidenceList evidence={r.evidence ?? []} max={3} noExcerpt={removed} />
            </div>
          ))}
          {more}
        </div>
      ) : (
        <Empty>none</Empty>
      )}
    </Section>
  );
}

/** Ends of removed relations may still exist; keep them clickable but marked. */
function RemovedRef({ e }: { e: EntitySummary }) {
  return (
    <span class="removed-ref">
      <EntityLink e={e} />
    </span>
  );
}

