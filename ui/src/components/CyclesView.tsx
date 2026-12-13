import { useState } from 'preact/hooks';
import type { Cycle, EntitySummary } from '../../../src/model/api';
import { api } from '../api';
import { useAsync } from '../hooks';
import { useStore } from '../state';
import { baseName, fmtNum, parseRelationId } from '../util';
import { Empty, EntityLink, ErrorBox, Loading } from './common';
import { EvidenceList } from './Evidence';

export function CyclesView() {
  const rev = useStore((s) => s.dataRev);
  const st = useAsync(() => api.cycles(), 'cycles', rev);
  const [filter, setFilter] = useState('');
  if (st.error) return <ErrorBox error={st.error} what="cycles" />;
  if (!st.data) return <Loading label="cycles" />;
  const all = Array.isArray(st.data) ? st.data : [];
  const f = filter.trim().toLowerCase();
  const list = f ? all.filter((c) => (c.files ?? []).some((x) => (x.file ?? x.name).toLowerCase().includes(f))) : all;
  const fileCount = new Set(all.flatMap((c) => (c.files ?? []).map((x) => x.id))).size;
  return (
    <div class="cyc">
      <div class="tools">
        <span>
          <b>{fmtNum(all.length)}</b> import cycle{all.length === 1 ? '' : 's'} · {fmtNum(fileCount)} files involved
        </span>
        <input
          class="inp"
          type="search"
          placeholder="filter by file…"
          value={filter}
          onInput={(e) => setFilter(e.currentTarget.value)}
          spellcheck={false}
        />
        <span class="grow" />
        {st.loading ? <span class="busy">loading…</span> : null}
      </div>
      <div class="cyc-body">
        {all.length === 0 ? <Empty>No file-level import cycles.</Empty> : null}
        {list.map((c, i) => (
          <section key={i} class="cyc-card">
            <header class="card-h">
              <span class="sec-t">cycle {all.indexOf(c) + 1}</span>
              <span class="sec-n">{(c.files ?? []).length} files</span>
            </header>
            <div class="cyc-files">
              {(c.files ?? []).map((x) => (
                <EntityLink key={x.id} e={x} showFile={false} title={x.file ?? x.id} />
              ))}
            </div>
            <CycleChain cycle={c} />
          </section>
        ))}
      </div>
    </div>
  );
}

/** The concrete loop as a chain: a.ts -imports-> b.ts -imports-> a.ts; arrows expand evidence. */
export function CycleChain({ cycle }: { cycle: Cycle }) {
  const [openRel, setOpenRel] = useState<string | null>(null);
  const files = Array.isArray(cycle.files) ? cycle.files : [];
  const byId = new Map<string, EntitySummary>(files.map((f) => [f.id, f]));
  const known = new Set(byId.keys());
  const loop = Array.isArray(cycle.loop) ? cycle.loop : [];
  const steps = loop.map((rid) => ({ rid, parsed: parseRelationId(rid, known) }));
  if (!steps.length) return null;
  const summary = (id: string): EntitySummary =>
    byId.get(id) ?? { id, kind: id.startsWith('file:') ? 'file' : 'external', name: baseName(id.replace(/^[a-z]+:/, '')) };
  const first = steps[0].parsed;
  return (
    <div class="chain">
      <div class="chain-row">
        {first ? <EntityLink e={summary(first.from)} /> : null}
        {steps.map(({ rid, parsed }) => (
          <span key={rid} class="chain-step">
            <button
              class={`chain-arrow${openRel === rid ? ' on' : ''}`}
              onClick={() => setOpenRel(openRel === rid ? null : rid)}
              title={`${rid}\nclick: evidence`}
            >
              ─{parsed?.kind ?? 'imports'}→
            </button>
            {parsed ? <EntityLink e={summary(parsed.to)} /> : <span class="dim">{rid}</span>}
          </span>
        ))}
      </div>
      {openRel ? <RelationEvidence id={openRel} /> : null}
    </div>
  );
}

function RelationEvidence({ id }: { id: string }) {
  const rev = useStore((s) => s.dataRev);
  const st = useAsync(() => api.relation(id), id, rev);
  if (st.error) return <ErrorBox error={st.error} what="relation" />;
  if (!st.data) return <Loading label="evidence" />;
  return (
    <div class="chain-ev">
      <EvidenceList evidence={st.data.relation?.evidence ?? []} max={6} />
    </div>
  );
}
