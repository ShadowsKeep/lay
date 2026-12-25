/** One folder, file or class at a glance, or the whole project: what is in it, who uses it and what it needs. */
import type { ComponentChildren } from 'preact';
import type { EntitySummary, Summary } from '../../../src/model/api';
import { api } from '../api';
import { ErrorBox } from '../components/common';
import { Icon } from '../frame/icons';
import { useAsync } from '../hooks';
import { openPage, useStore } from '../state';
import { fmtNum } from '../util';
import { CodeIcon, Some, Thing } from './Thing';
import { contentsText, linksText, many } from './rows';

function Part({ title, hint, count, children }: { title: string; hint?: string; count: number; children: ComponentChildren }) {
  return count ? (
    <section>
      <h2>
        {title} <span class="row-count">{fmtNum(count)}</span>
      </h2>
      {hint ? <p class="dim">{hint}</p> : null}
      {children}
    </section>
  ) : null;
}

function Things<T extends { entity: EntitySummary }>({ title, hint, items, about, count }: { title: string; hint?: string; items: readonly T[] | undefined; about?: (item: T) => string | undefined; count?: (item: T) => number }) {
  return (
    <Part title={title} hint={hint} count={items?.length ?? 0}>
      <Some of={items ?? []} first={12}>
        {(x) => <Thing key={x.entity.id} e={x.entity} about={about?.(x)} count={count?.(x)} />}
      </Some>
    </Part>
  );
}

export function AboutPage() {
  const rev = useStore((s) => s.dataRev);
  const picked = useStore((s) => (s.selection?.type === 'entity' ? s.selection.id : null));
  const id = picked ?? 'project:.';
  const { data, error } = useAsync(() => api.summary(id), id, rev);
  if (error) return <ErrorBox error={error} what="page" />;
  if (!data) return <p class="page-note">Reading the code…</p>;
  const s: Summary = data;
  const only = (list: EntitySummary[] | undefined) => (list ?? []).map((entity) => ({ entity }));
  const inside = contentsText(s.contents ?? {});
  // in a file, all of it is in that file
  const inFile = ({ entity: e }: { entity: EntitySummary }) => (e.file !== s.entity.file ? e.file : e.line ? `line ${e.line}` : undefined);
  return (
    <div class="text-page about-page">
      <h1>
        <CodeIcon kind={s.entity.kind} />
        {s.entity.name}
      </h1>
      {s.entity.file && s.entity.file !== s.entity.name ? <p class="dim">{s.entity.file}</p> : null}
      <p>
        {s.files ? `${many(s.files, 'file')}, ` : ''}
        {many(s.loc, 'line')}
        {inside ? `. Inside: ${inside}.` : '.'}
      </p>
      {picked ? null : <p class="dim">This is the whole project. Pick a folder, a file or a class to read about that.</p>}
      <div class="about-parts">
        <Things title="Used from outside" hint="What others use of this, and how many of them" items={s.publicSurface} about={inFile} count={(x) => x.outsideUsers} />
        <Things title="Used most" hint="With how many others use it" items={s.hotspots} about={inFile} count={(x) => x.fanIn} />
        <Things title="Needs" items={(s.dependsOn ?? []).filter((x) => x.entity.kind !== 'external')} about={(x) => linksText(x.kinds ?? {})} count={(x) => x.weight} />
        <Things title="Needed by" items={s.dependedOnBy} about={(x) => linksText(x.kinds ?? {})} count={(x) => x.weight} />
        <Things title="Outside packages" hint="With how often each is used" items={s.externals} count={(x) => x.weight} />
        <Things title="Where it starts" hint="Files that the outside comes in by, such as pages and commands" items={only(s.entryPoints)} about={inFile} />
        <Things title="Exported but not used" items={only(s.unusedExports)} about={inFile} />
        <Part title="Import cycles" hint="Files that import each other in a circle" count={s.cycles?.length ?? 0}>
          <Some of={s.cycles ?? []} first={6}>
            {(c) => (
              <button key={c.files.map((f) => f.id).join()} class="row thing" title={c.files.map((f) => f.file ?? f.name).join('\n')} onClick={() => openPage({ kind: 'cycles' })}>
                <Icon name="reload" />
                <span class="row-text">{c.files.map((f) => f.name).join(', ')}</span>
                <span class="grow" />
                <span class="row-count">{many(c.files.length, 'file')}</span>
              </button>
            )}
          </Some>
        </Part>
      </div>
    </div>
  );
}
