import type { ComponentChildren } from 'preact';
import type { EntitySummary, Summary } from '../../../src/model/api';
import type { RelationKind } from '../../../src/model/types';
import { api } from '../api';
import { useAsync } from '../hooks';
import { useStore } from '../state';
import { ENTITY_KINDS, RELATION_KINDS, fmtNum, kindsSummary } from '../util';
import { CycleChain } from './CyclesView';
import { Bar, Empty, EntityLink, ErrorBox, KindBadge, Loading, useLimit } from './common';

export function SummaryView() {
  const rev = useStore((s) => s.dataRev);
  const selection = useStore((s) => s.selection);
  const id = selection?.type === 'entity' ? selection.id : 'project:.';
  const st = useAsync(() => api.summary(id), id, rev);
  if (st.error) return <ErrorBox error={st.error} what="summary" />;
  if (!st.data) return <Loading label="summary" />;
  const s: Summary = st.data;
  const contents = s.contents ?? {};
  const contentKinds = ENTITY_KINDS.filter((k) => (contents[k] ?? 0) > 0);
  return (
    <div class={`sum${st.loading ? ' is-refreshing' : ''}`}>
      <div class="sum-head">
        <EntityLink e={s.entity} showFile />
        <span class="dim">
          {fmtNum(s.files)} files · {fmtNum(s.loc)} loc
        </span>
        {selection?.type !== 'entity' ? <span class="hint">(project: select something to summarise it)</span> : null}
      </div>
      <div class="sum-grid">
        <Card title="contents" count={contentKinds.reduce((a, k) => a + (contents[k] ?? 0), 0)}>
          {contentKinds.length ? (
            <div class="chips">
              {contentKinds.map((k) => (
                <span key={k} class="chip">
                  <KindBadge kind={k} />
                  <b>{fmtNum(contents[k])}</b>
                  <span class="dim">{k}</span>
                </span>
              ))}
            </div>
          ) : (
            <Empty>nothing inside</Empty>
          )}
        </Card>

        <WeightedCard
          title="public surface"
          hint="exported, used from outside: distinct outside users"
          items={(s.publicSurface ?? []).map((p) => ({ entity: p.entity, value: p.outsideUsers }))}
        />

        <EntityListCard title="unused exports" hint="exported, never used" items={s.unusedExports ?? []} />

        <KindWeightCard title="depends on" items={s.dependsOn ?? []} />
        <KindWeightCard title="depended on by" items={s.dependedOnBy ?? []} />

        <WeightedCard
          title="hotspots"
          hint="symbols with the most distinct users (fan-in)"
          items={(s.hotspots ?? []).map((h) => ({ entity: h.entity, value: h.fanIn }))}
        />

        <EntityListCard title="entry points" hint="files tagged route / entry" items={s.entryPoints ?? []} showFile />

        <Card title="cycles" count={(s.cycles ?? []).length} hint="file-level import cycles touching this node">
          {(s.cycles ?? []).length ? (
            (s.cycles ?? []).map((c, i) => (
              <div key={i} class="cyc-mini">
                <CycleChain cycle={c} />
              </div>
            ))
          ) : (
            <Empty>none</Empty>
          )}
        </Card>

        <WeightedCard
          title="externals"
          hint="packages used, by relation count"
          items={(s.externals ?? []).map((x) => ({ entity: x.entity, value: x.weight }))}
        />
      </div>
    </div>
  );
}

function Card({ title, count, hint, children }: { title: string; count?: number; hint?: string; children: ComponentChildren }) {
  return (
    <section class="card">
      <header class="card-h" title={hint}>
        <span class="sec-t">{title}</span>
        {count !== undefined ? <span class="sec-n">{fmtNum(count)}</span> : null}
      </header>
      <div class="card-b">{children}</div>
    </section>
  );
}

function WeightedCard({ title, hint, items }: { title: string; hint?: string; items: Array<{ entity: EntitySummary; value: number }> }) {
  const max = items.reduce((a, x) => Math.max(a, x.value || 0), 0);
  const { shown, more } = useLimit(items, 15);
  return (
    <Card title={title} count={items.length} hint={hint}>
      {items.length ? (
        <div class="wlist">
          {shown.map((x) => (
            <div key={x.entity.id} class="wrow">
              <EntityLink e={x.entity} />
              <Bar value={x.value} max={max} />
              <span class="wnum">{fmtNum(x.value)}</span>
            </div>
          ))}
          {more}
        </div>
      ) : (
        <Empty>none</Empty>
      )}
    </Card>
  );
}

function EntityListCard({ title, hint, items, showFile }: { title: string; hint?: string; items: EntitySummary[]; showFile?: boolean }) {
  const { shown, more } = useLimit(items, 20);
  return (
    <Card title={title} count={items.length} hint={hint}>
      {items.length ? (
        <div class="list">
          {shown.map((e) => (
            <div key={e.id} class="list-row">
              <EntityLink e={e} showFile={showFile ?? true} />
            </div>
          ))}
          {more}
        </div>
      ) : (
        <Empty>none</Empty>
      )}
    </Card>
  );
}

function KindWeightCard({
  title,
  items,
}: {
  title: string;
  items: Array<{ entity: EntitySummary; weight: number; kinds: Partial<Record<RelationKind, number>> }>;
}) {
  const max = items.reduce((a, x) => Math.max(a, x.weight || 0), 0);
  const { shown, more } = useLimit(items, 15);
  return (
    <Card title={title} count={items.length} hint="lifted to sibling-level nodes and externals, by relation count">
      {items.length ? (
        <div class="wlist">
          {shown.map((x) => (
            <div key={x.entity.id} class="wrow" title={kindsSummary(x.kinds ?? {})}>
              <EntityLink e={x.entity} />
              <StackBar kinds={x.kinds ?? {}} total={x.weight} max={max} />
              <span class="wnum">{fmtNum(x.weight)}</span>
            </div>
          ))}
          {more}
        </div>
      ) : (
        <Empty>none</Empty>
      )}
    </Card>
  );
}

/** Weight bar split into per-relation-kind segments (kind colours). */
function StackBar({ kinds, total, max }: { kinds: Partial<Record<RelationKind, number>>; total: number; max: number }) {
  const width = max > 0 ? Math.max(2, (total / max) * 100) : 0;
  const sum = RELATION_KINDS.reduce((a, k) => a + (kinds[k] ?? 0), 0) || 1;
  return (
    <span class="bar">
      <span class="bar-stack" style={{ width: `${width}%` }}>
        {RELATION_KINDS.filter((k) => (kinds[k] ?? 0) > 0).map((k) => (
          <span key={k} class={`seg-${k}`} style={{ width: `${((kinds[k] ?? 0) / sum) * 100}%` }} title={`${k} ${kinds[k]}`} />
        ))}
      </span>
    </span>
  );
}
