/**
 * Side panel of the focus views: short lists first (which apps, which records, which services), every
 * evidence line one click away.
 */
import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { SystemLink } from '../../../src/system/types';
import { EditorLink, EvidenceRow, GlyphTag, SevGlyph } from './bits';
import { NodeDetailPanel, Section, type DetailActions } from './Detail';
import {
  contentText,
  isStrong,
  relation,
  relationText,
  relations,
  shortName,
  type Facts,
  type Flow,
  type Place,
  type RecordAccess,
  type Relation,
} from './focus';
import { descendantsOf } from './graph';
import { Turn } from '../frame/icons';

interface Ctx {
  facts: Facts;
  go: (place: Place) => void;
  actions: DetailActions;
}

const nameOf = (f: Facts, id: string) => f.index.byId.get(id)?.name || id;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function Ref({ ctx, id, place, label }: { ctx: Ctx; id: string; place: Place; label?: string }) {
  const node = ctx.facts.index.byId.get(id);
  if (!node) return <code>{id}</code>;
  return (
    <button class="sv-ref" title={node.id} onClick={() => ctx.go(place)}>
      <GlyphTag styles={ctx.facts.model.styles} kind={node.kind} />
      <span class="sv-name">{label ?? node.name}</span>
    </button>
  );
}

const item = (id: string): Place => ({ level: 'item', id });
const unit = (id: string): Place => ({ level: 'unit', id });

function Row({ children, note }: { children: ComponentChildren; note?: ComponentChildren }) {
  return (
    <div class="sv-row">
      {children}
      {note ? <span class="sv-row-note">{note}</span> : null}
    </div>
  );
}

const SHORT = 6;

/** The first few rows of a long list; the rest on request. */
function Some<T>({ items, row }: { items: readonly T[]; row: (item: T) => ComponentChildren }) {
  const [all, setAll] = useState(false);
  const cut = !all && items.length > SHORT + 2;
  return (
    <>
      {(cut ? items.slice(0, SHORT) : items).map(row)}
      {cut ? (
        <button class="sv-more" onClick={() => setAll(true)}>
          show all {items.length}
        </button>
      ) : null}
    </>
  );
}

/** A row that opens to the source lines behind it. */
function Sites({ ctx, links, children, note }: { ctx: Ctx; links: SystemLink[]; children: ComponentChildren; note?: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const sites = links.flatMap((l) => l.evidence.map((ev) => ({ ev, id: l.id })));
  return (
    <div class="sv-sites">
      <Row note={note}>
        {children}
        <button class="sv-site-n" aria-expanded={open} title="show the source lines" onClick={() => setOpen(!open)}>
          <Turn open={open} /> {sites.length}
        </button>
      </Row>
      {open
        ? sites.map((s, i) => <EvidenceRow key={`${s.id}:${s.ev.file}:${s.ev.line}:${s.ev.col}:${i}`} root={ctx.facts.model.root} ev={s.ev} />)
        : null}
    </div>
  );
}

const verbs = (a: RecordAccess | undefined) =>
  a?.writes.length ? (a.reads.length ? 'reads + writes' : 'writes') : a?.reads.length ? 'reads' : 'defines';

export function OverviewPanel({ facts, go, actions }: Ctx) {
  const ctx: Ctx = { facts, go, actions };
  const rows = useMemo(() => facts.apps.map((id) => ({ id, n: relations(facts, id).filter(isStrong).length })), [facts]);
  const records = [...facts.index.byId.values()].filter((n) => n.kind === 'object').length;
  return (
    <div class="sv-detail">
      <header class="sv-dh">
        <div class="sv-title">
          <span class="sv-title-name">{facts.model.rootName || 'system'}</span>
        </div>
        <div class="sv-sub">
          {count(facts.apps.length, 'app')} · {count(records, 'record type')} · {count(facts.externals.length, 'outside service')}
        </div>
        <p class="sv-hint">Click an app to see what it connects to. Then click a second app to see how the two connect.</p>
      </header>
      <Section title="Apps" count={rows.length}>
        <Some
          items={rows}
          row={(r) => (
            <Row key={r.id} note={r.n ? `connects to ${r.n}` : 'no calls or triggers'}>
              <Ref ctx={ctx} id={r.id} place={unit(r.id)} label={shortName(facts, r.id)} />
            </Row>
          )}
        />
      </Section>
      <Section title="Outside services" count={facts.externals.length} open={false}>
        {facts.externals.map((id) => (
          <Row key={id}>
            <Ref ctx={ctx} id={id} place={item(id)} />
          </Row>
        ))}
      </Section>
    </div>
  );
}

function CompareWith({ ctx, id }: { ctx: Ctx; id: string }) {
  const others = [...ctx.facts.apps, ...ctx.facts.services].filter((x) => x !== id);
  if (!others.length) return null;
  return (
    <label class="sv-compare">
      <span>compare with</span>
      <select
        value=""
        onChange={(e) => {
          const other = e.currentTarget.value;
          if (other) ctx.go({ level: 'pair', a: id, b: other });
        }}
      >
        <option value="">choose an app…</option>
        {others.map((x) => (
          <option key={x} value={x}>
            {shortName(ctx.facts, x)}
            {ctx.facts.hints.has(x) ? ` (${ctx.facts.hints.get(x)})` : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

function Issues({ ctx, ids }: { ctx: Ctx; ids: ReadonlySet<string> }) {
  const issues = (ctx.facts.model.issues ?? []).filter((i) => i.node && ids.has(i.node));
  if (!issues.length) return null;
  return (
    <Section title="Problems" count={issues.length} open={false}>
      {issues.slice(0, 100).map((i) => (
        <div class="sv-issue" key={i.id}>
          <div class="sv-issue-h">
            <SevGlyph severity={i.severity} />
            <span class="sv-issue-msg">{i.message}</span>
          </div>
          <EvidenceRow root={ctx.facts.model.root} ev={{ file: i.file, line: i.line, col: i.col, text: i.text }} />
        </div>
      ))}
    </Section>
  );
}

export function UnitPanel({ facts, go, actions, id }: Ctx & { id: string }) {
  const ctx: Ctx = { facts, go, actions };
  const rels = useMemo(() => relations(facts, id), [facts, id]);
  const node = facts.index.byId.get(id);
  if (!node) return null;
  const platform = facts.type.get(id) === 'platform';
  const strong = rels.filter(isStrong);
  const weak = rels.filter((r) => !isStrong(r));
  const access = facts.access.get(id) ?? new Map<string, RecordAccess>();
  const records = [...access.keys()].sort((a, b) => Number(!access.get(a)!.writes.length) - Number(!access.get(b)!.writes.length) || nameOf(facts, a).localeCompare(nameOf(facts, b)));
  const out = facts.externals.filter((e) => facts.direct.get(id)?.has(e));
  const senders = facts.externals.filter((e) => facts.direct.get(e)?.has(id));
  const inside = new Set([id, ...descendantsOf(facts.index, id), ...(facts.members.get(id) ?? [])]);
  const ofKind = (kind: string) => (facts.members.get(id) ?? []).filter((m) => m !== id && facts.index.byId.get(m)!.kind === kind);
  const changes = [...(facts.starts.get(id) ?? [])];
  const timers = facts.platforms
    .flatMap((p) => facts.direct.get(p)?.get(id) ?? [])
    .filter((l) => l.kind === 'triggers' && facts.index.byId.get(l.from)?.kind === 'scheduler');
  const appRow = (r: Relation) => (
    <Row key={r.other} note={relationText(r)}>
      <Ref ctx={ctx} id={r.other} place={{ level: 'pair', a: id, b: r.other }} label={shortName(facts, r.other)} />
    </Row>
  );

  return (
    <div class="sv-detail">
      <header class="sv-dh">
        <div class="sv-title">
          <GlyphTag styles={facts.model.styles} kind={node.kind} />
          <span class="sv-title-name">{node.name}</span>
        </div>
        <div class="sv-sub">{contentText(facts, id)}</div>
        {node.file ? (
          <div class="sv-where">
            <code>{node.file}</code>
            <EditorLink root={facts.model.root} file={node.file} line={node.line} />
          </div>
        ) : null}
        {!platform ? <CompareWith ctx={ctx} id={id} /> : null}
      </header>

      {!platform ? (
        <Section key={`apps-${id}`} title="Connects to" count={strong.length}>
          <Some items={strong} row={appRow} />
          {!strong.length ? <div class="sv-none">no app calls it or is started by it</div> : null}
        </Section>
      ) : null}
      {weak.length ? (
        <Section key={`weak-${id}`} title="Only shares records with" count={weak.length} open={false}>
          {weak.map(appRow)}
        </Section>
      ) : null}

      {records.length ? (
        <Section key={`rec-${id}`} title="Records" count={records.length}>
          <Some
            items={records}
            row={(r) => (
              <Sites key={r} ctx={ctx} links={[...access.get(r)!.writes, ...access.get(r)!.reads, ...access.get(r)!.schema]} note={verbs(access.get(r))}>
                <Ref ctx={ctx} id={r} place={item(r)} />
              </Sites>
            )}
          />
        </Section>
      ) : null}

      {out.length ? (
        <Section key={`out-${id}`} title="Calls outside" count={out.length}>
          <Some
            items={out}
            row={(e) => (
              <Sites key={e} ctx={ctx} links={facts.direct.get(id)!.get(e)!}>
                <Ref ctx={ctx} id={e} place={item(e)} />
              </Sites>
            )}
          />
        </Section>
      ) : null}

      {senders.length ? (
        <Section key={`in-${id}`} title="Outside senders" count={senders.length} open={false}>
          {senders.map((e) => (
            <Sites key={e} ctx={ctx} links={facts.direct.get(e)!.get(id)!} note="sends webhooks here">
              <Ref ctx={ctx} id={e} place={item(e)} />
            </Sites>
          ))}
        </Section>
      ) : null}

      {timers.length ? (
        <Section key={`timers-${id}`} title="Runs on a timer" count={new Set(timers.map((l) => l.to)).size} open={false}>
          {timers.map((l) => (
            <Row key={l.id} note={String(l.attrs?.schedule ?? l.attrs?.cron ?? '')}>
              <Ref ctx={ctx} id={l.to} place={item(l.to)} />
            </Row>
          ))}
        </Section>
      ) : null}

      {changes.length ? (
        <Section key={`chg-${id}`} title="Runs when a record is saved" count={changes.length} open={false}>
          {changes.map(([record, links]) => (
            <div key={record} class="sv-flow">
              <Row>
                <Ref ctx={ctx} id={record} place={item(record)} />
              </Row>
              {[...new Set(links.map((l) => l.to))].map((fn) => (
                <Row key={fn}>
                  <Ref ctx={ctx} id={fn} place={item(fn)} />
                </Row>
              ))}
            </div>
          ))}
        </Section>
      ) : null}

      {(['endpoint', 'function', 'screen', 'component', 'service', 'datastore'] as const).map((kind) => {
        const list = ofKind(kind);
        if (!list.length) return null;
        const title = { endpoint: 'Routes', function: 'Functions', screen: 'Screens', component: 'Components', service: 'Services', datastore: 'Databases' }[kind];
        return (
          <Section key={`${kind}-${id}`} title={title} count={list.length} open={false}>
            {list.map((m) => (
              <Row key={m}>
                <Ref ctx={ctx} id={m} place={item(m)} />
              </Row>
            ))}
          </Section>
        );
      })}

      <Issues key={`iss-${id}`} ctx={ctx} ids={inside} />
      <Section key={`all-${id}`} title="Every link, with its code" open={false}>
        <NodeDetailPanel model={facts.model} index={facts.index} id={id} actions={actions} />
      </Section>
    </div>
  );
}

function Flows({ ctx, title, flows }: { ctx: Ctx; title: string; flows: Flow[] }) {
  if (!flows.length) return null;
  return (
    <Section title={title} count={flows.length}>
      {flows.map((x) => (
        <div class="sv-flow" key={x.record}>
          <Sites ctx={ctx} links={[...x.writes, ...x.triggers]} note={`starts ${x.functions}`}>
            <Ref ctx={ctx} id={x.record} place={item(x.record)} />
          </Sites>
          {[...new Set(x.triggers.map((t) => t.to))].map((fn) => (
            <div class="sv-flow-fn" key={fn}>
              <span class="sv-dir">→</span>
              <Ref ctx={ctx} id={fn} place={item(fn)} />
            </div>
          ))}
        </div>
      ))}
    </Section>
  );
}

export function PairPanel({ facts, go, actions, a, b }: Ctx & { a: string; b: string }) {
  const ctx: Ctx = { facts, go, actions };
  const r = useMemo(() => relation(facts, a, b), [facts, a, b]);
  const na = shortName(facts, a);
  const nb = shortName(facts, b);
  const calls = [...r.out.map((l) => ({ l, from: na })), ...r.in.map((l) => ({ l, from: nb }))];
  const started = new Set([...r.startsOut, ...r.startsIn].map((x) => x.record));
  const both = facts.externals.filter((e) => facts.direct.get(a)?.has(e) && facts.direct.get(b)?.has(e));
  return (
    <div class="sv-detail">
      <header class="sv-dh">
        <div class="sv-ends">
          <Ref ctx={ctx} id={a} place={unit(a)} label={na} />
          <span class="sv-dir">↔</span>
          <Ref ctx={ctx} id={b} place={unit(b)} label={nb} />
        </div>
        <p class="sv-hint">
          {calls.length} direct call{calls.length === 1 ? '' : 's'} · {started.size} record{started.size === 1 ? '' : 's'} whose saving starts the other · {r.shared.length} shared record
          {r.shared.length === 1 ? '' : 's'}
        </p>
      </header>

      {calls.length ? (
        <Section title="Direct calls" count={calls.length}>
          {calls.map(({ l, from }) => (
            <Sites key={l.id} ctx={ctx} links={[l]} note={`${from} calls it`}>
              <Ref ctx={ctx} id={l.to} place={facts.type.has(l.to) ? unit(l.to) : item(l.to)} />
            </Sites>
          ))}
        </Section>
      ) : null}

      <Flows key={`ab-${a}-${b}`} ctx={ctx} title={`${na} saves, ${nb} runs`} flows={r.startsOut} />
      <Flows key={`ba-${a}-${b}`} ctx={ctx} title={`${nb} saves, ${na} runs`} flows={r.startsIn} />

      {r.shared.length ? (
        <Section key={`shared-${a}-${b}`} title="Records both use" count={r.shared.length} open={!calls.length && !started.size}>
          {r.shared.map((record) => {
            const x = facts.access.get(a)!.get(record)!;
            const y = facts.access.get(b)!.get(record)!;
            return (
              <Sites key={record} ctx={ctx} links={[...x.writes, ...x.reads, ...y.writes, ...y.reads]} note={`${na} ${verbs(x)} · ${nb} ${verbs(y)}`}>
                <Ref ctx={ctx} id={record} place={item(record)} />
              </Sites>
            );
          })}
        </Section>
      ) : null}

      {both.length ? (
        <Section key={`ext-${a}-${b}`} title="Outside services both call" count={both.length} open={false}>
          {both.map((e) => (
            <Row key={e}>
              <Ref ctx={ctx} id={e} place={item(e)} />
            </Row>
          ))}
        </Section>
      ) : null}

      {!isStrong(r) && !r.shared.length ? <div class="sv-none sv-pad">No call, trigger or shared record between these two was found in the code.</div> : null}
    </div>
  );
}

/** The functions behind a "timers" or "record changes" box. */
export function ListPanel({ facts, go, actions, title, ids }: Ctx & { title: string; ids: string[] }) {
  const ctx: Ctx = { facts, go, actions };
  return (
    <div class="sv-detail">
      <header class="sv-dh">
        <div class="sv-title">
          <span class="sv-title-name">{title}</span>
        </div>
        <div class="sv-sub">{ids.length} functions</div>
      </header>
      <div class="sv-sec-b">
        {ids.map((id) => (
          <Row key={id}>
            <Ref ctx={ctx} id={id} place={item(id)} />
          </Row>
        ))}
      </div>
    </div>
  );
}
