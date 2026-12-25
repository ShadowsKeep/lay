/** The details of what is picked in the code: a file, a class, a function, or a line of the code map. */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { EntityDetail, IssueView, RelationGroup } from '../../../src/model/api';
import type { RelationKind } from '../../../src/model/types';
import { api } from '../api';
import { copy } from '../copy';
import { ErrorBox } from '../components/common';
import { openInEditor } from '../editor';
import { Icon } from '../frame/icons';
import { MenuButton } from '../frame/Menu';
import { Pane } from '../frame/Pane';
import { IconButton } from '../frame/TitleRow';
import { useAsync } from '../hooks';
import { cleanIssues, compareIssueViews, isSeverity, issueRelated, nameOfId, normCounts, totalCounts } from '../issues';
import { TONE } from '../panel/ProblemList';
import { openBroken, select, setSelAncestors, useStore } from '../state';
import { Excerpt } from '../system/bits';
import { RELATION_KINDS, fmtNum, pathScopeOfId } from '../util';
import { codeMenu, hasBox, showAbout, showCalls, showOnCodeMap } from './code-menu';
import { Sites, type Lines } from './Sites';
import { CodeIcon, Some, Thing, placeOf } from './Thing';
import { kindWord, linkTitle, linksText, many } from './rows';

export function Details() {
  const picked = useStore((s) => s.selection);
  return (
    <div class="code-details">
      {!picked ? (
        <p class="side-note">Pick a file, a class or a function to see its details here.</p>
      ) : picked.type === 'entity' ? (
        <ThingDetails key={picked.id} id={picked.id} />
      ) : (
        <LinkDetails key={`${picked.from} ${picked.to}`} from={picked.from} to={picked.to} />
      )}
    </div>
  );
}

function Fact({ name, title, children }: { name: string; title?: string; children: ComponentChildren }) {
  return (
    <div class="fact" title={title}>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

// ------------------------------------------------------------------ one thing

/** How much code is shown under each link, for as long as the page is open. */
let linesNow: Lines = 'first';
const LINES: ReadonlyArray<readonly [Lines, string]> = [
  ['none', 'No Code Lines'],
  ['first', 'First Code Line of Each'],
  ['all', 'All Code Lines'],
];

function ThingDetails({ id }: { id: string }) {
  const rev = useStore((s) => s.dataRev);
  const root = useStore((s) => s.meta?.root) ?? '';
  const refreshing = useStore((s) => s.meta?.refreshing);
  const { data: d, error, status } = useAsync(() => api.entity(id), id, rev);
  const [lines, setLines] = useState(linesNow);
  const [code, setCode] = useState(false);
  useEffect(() => {
    if (d?.entity?.id === id) setSelAncestors(id, (d.ancestors ?? []).map((a) => a.id));
  }, [d, id]);

  if (error)
    return status === 404 ? (
      <p class="side-note">
        <code>{pathScopeOfId(id)?.file ?? nameOfId(id)}</code> {refreshing ? 'is not known yet: the files are being read again.' : 'is no longer in the scan.'}
      </p>
    ) : (
      <ErrorBox error={error} what="details" />
    );
  if (!d) return <p class="side-note">Reading the code…</p>;
  const e = d.entity;
  const line = e.range?.start?.line ?? 1;
  const inFile = !!e.file && !['project', 'package', 'chunk', 'external'].includes(e.kind);
  const isFolder = ['project', 'package', 'chunk'].includes(e.kind);
  const links = d.relations ?? [];
  const total = (direction: 'in' | 'out') => links.filter((g) => g.direction === direction).reduce((n, g) => n + g.total, 0);
  const setMode = (mode: Lines) => {
    linesNow = mode;
    setLines(mode);
  };
  return (
    <>
      <header class="thing-h">
        <h3>
          <CodeIcon kind={e.kind} />
          <span class="row-text" title={e.name}>
            {e.name}
          </span>
          <MenuButton
            cls="icon-button"
            menu={{ label: 'More Actions...', face: <Icon name="more" />, items: () => [...codeMenu({ id, name: e.name, file: e.file, line: inFile ? line : undefined }), { text: 'Copy Id', on: () => void copy(id) }] }}
          />
        </h3>
        <dl>
          <Fact name="Kind">
            {kindWord(e.kind)}
            {e.exported ? ', exported' : ''}
          </Fact>
          {inFile ? (
            <Fact name="File">
              <button class="text-link" aria-expanded={code} title={code ? 'Hide the code' : 'Show the code'} onClick={() => setCode(!code)}>
                {e.file}:{line}
              </button>
              <IconButton name="open" label="Open in Editor" on={() => openInEditor(root, { file: e.file!, line, col: e.range?.start?.col })} />
            </Fact>
          ) : e.file ? (
            <Fact name="Folder">{e.file}</Fact>
          ) : null}
          {e.loc === undefined ? null : <Fact name="Lines">{fmtNum(e.loc)}</Fact>}
          <Fact name="Used by" title={isFolder ? 'How many files outside it use something in it' : 'How many others import, call, render, name or build on it'}>
            {fmtNum(d.fanIn)}
          </Fact>
          <Fact name="Uses" title={isFolder ? 'How many files and packages outside it are used by what is in it' : 'How many others it imports, calls, renders, names or builds on'}>
            {fmtNum(d.fanOut)}
          </Fact>
          {e.route ? <Fact name="Route">{e.route}</Fact> : null}
          {e.tags?.length ? <Fact name="Tags">{e.tags.join(', ')}</Fact> : null}
        </dl>
        {code ? (
          <div class="system-view">
            <Excerpt file={e.file!} line={line} />
          </div>
        ) : null}
        {e.signature ? <pre class="signature">{e.signature}</pre> : null}
        {e.doc ? <p class="doc-text">{e.doc}</p> : null}
        <div class="button-row">
          {!hasBox(id) ? null : (
            <button class="btn" onClick={() => showOnCodeMap(id)}>
              Show on the Code Map
            </button>
          )}
          <button class="btn" onClick={() => showCalls(id)}>
            Show Calls
          </button>
          <button class="btn" onClick={() => showAbout(id)}>
            About This
          </button>
        </div>
      </header>
      <ProblemsIn detail={d} />
      {d.children?.length ? (
        <Pane id="in it" title="Inside" count={d.children.length}>
          <div class="rows">
            <Some of={d.children} first={40}>
              {(c) => <Thing key={c.id} e={c} about={c.line ? `line ${c.line}` : undefined} />}
            </Some>
          </div>
        </Pane>
      ) : null}
      {isFolder ? <FolderLinks id={id} /> : (
      <div class="links-h">
        <h4>Links</h4>
        <span class="dim">{links.length ? `${fmtNum(total('in'))} to it, ${fmtNum(total('out'))} from it` : 'none'}</span>
        <span class="grow" />
        <MenuButton cls="icon-button" menu={{ label: 'Code Lines under Links', face: <Icon name="more" />, items: () => LINES.map(([mode, text]) => ({ text, checked: mode === lines, on: () => setMode(mode) })) }} />
      </div>
      )}
      {links.map((g) => (
        <LinksOf key={`${g.kind} ${g.direction}`} group={g} lines={lines} />
      ))}
    </>
  );
}

/** What the files of a folder have to do with the others: they are drawn between folders on the code map too. */
function FolderLinks({ id }: { id: string }) {
  const rev = useStore((s) => s.dataRev);
  const { data, error } = useAsync(() => api.summary(id), id, rev);
  if (error) return <ErrorBox error={error} what="links" />;
  if (!data) return <p class="side-note">Reading the links…</p>;
  const sides = [['in', 'Used by', data.dependedOnBy ?? []], ['out', 'Uses', data.dependsOn ?? []]] as const;
  const [to, from] = sides.map(([, , items]) => items.reduce((n, x) => n + x.weight, 0));
  return (
    <>
      <div class="links-h">
        <h4>Links</h4>
        <span class="dim">{to || from ? `${fmtNum(to)} to it, ${fmtNum(from)} from it` : 'none'}</span>
      </div>
      {sides.map(([side, title, items]) =>
        items.length ? (
          <Pane key={side} id={`folder ${side}`} title={title} count={items.length}>
            <div class="rows">
              <Some of={items} first={30}>
                {(x) => <Thing key={x.entity.id} e={x.entity} about={linksText(x.kinds ?? {})} count={x.weight} />}
              </Some>
            </div>
          </Pane>
        ) : null,
      )}
    </>
  );
}

const about = (attrs: RelationGroup['items'][number]['attrs']): string => [attrs?.typeOnly && 'types only', attrs?.dynamic && 'when it runs', attrs?.reexport && 'passed on'].filter(Boolean).join(', ');

function LinksOf({ group: g, lines }: { group: RelationGroup; lines: Lines }) {
  return (
    <Pane id={`links ${g.kind} ${g.direction}`} title={linkTitle(g.kind, g.direction)} count={g.total}>
      <div class="rows">
        <Some of={g.items} first={30}>
          {(it) => (
            <div key={it.relationId}>
              <Thing e={it.other} about={[about(it.attrs), placeOf(it.other)].filter(Boolean).join(', ')} />
              <Sites key={lines} link={it.relationId} sites={it.evidence ?? []} total={it.evidenceCount} lines={lines} />
            </div>
          )}
        </Some>
        {g.items.length < g.total ? <p class="dim some-more">{fmtNum(g.total - g.items.length)} more are not listed.</p> : null}
      </div>
    </Pane>
  );
}

function ProblemsIn({ detail }: { detail: EntityDetail }) {
  const issues = cleanIssues(detail.issues).sort(compareIssueViews);
  const total = Math.max(totalCounts(normCounts(detail.issueCounts)), issues.length);
  if (!total) return null;
  return (
    <Pane id="problems in it" title="Problems" count={total}>
      <div class="rows">
        <Some of={issues} first={20}>
          {(i) => <ProblemRow key={i.id} problem={i} />}
        </Some>
        <button class="text-link some-more" onClick={() => openBroken({ scope: detail.entity.id })}>
          Show in the Problems Page
        </button>
      </div>
    </Pane>
  );
}

function ProblemRow({ problem: p }: { problem: IssueView }) {
  const root = useStore((s) => s.meta?.root) ?? '';
  const [open, setOpen] = useState(false);
  const tone = isSeverity(p.severity) ? p.severity : 'info';
  const other = issueRelated(p);
  return (
    <>
      <button class={`row thing tone-${tone}`} aria-expanded={open} title={`${p.message}\n${p.file}:${p.line}`} onClick={() => setOpen(!open)} onDblClick={() => openInEditor(root, p)}>
        <Icon name={TONE[tone]} />
        <span class="row-text">{p.message}</span>
        <span class="grow" />
        <span class="dim">Ln {p.line}</span>
      </button>
      {open ? (
        <div class="system-view site-code">
          <p>{p.message}</p>
          <Excerpt file={p.file} line={p.line} />
          {other ? <Thing e={other} about={placeOf(other)} /> : null}
        </div>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ a line of the code map

function LinkDetails({ from, to }: { from: string; to: string }) {
  const rev = useStore((s) => s.dataRev);
  const kinds = useStore((s) => s.mapKinds);
  const externals = useStore((s) => s.externals);
  const hideTests = useStore((s) => s.hideTests);
  const maxNodes = useStore((s) => s.mapLimit);
  // the same parts as on the map that drew the line, so that the numbers are the same too
  const expanded = useStore((s) => s.expanded);
  const root = useStore((s) => s.mapRoot);
  // another setting of the map is read again, and what is shown stays until then
  const shown = JSON.stringify([rev, kinds, externals, hideTests, maxNodes, expanded, root]);
  const { data: d, error, status } = useAsync(() => api.edge(from, to, { kinds, externals, hideTests, maxNodes, expanded, root: root ?? undefined }), `${from} ${to}`, shown);
  if (error) return status === 404 ? <p class="side-note">This line is not on the map with what is shown now.</p> : <ErrorBox error={error} what="details" />;
  if (!d) return <p class="side-note">Reading the code…</p>;
  const links = d.relations ?? [];
  const byKind = new Map<RelationKind, typeof links>();
  for (const r of links) byKind.set(r.relation.kind, [...(byKind.get(r.relation.kind) ?? []), r]);
  const places = links.reduce((n, r) => n + (r.relation.evidence?.length ?? 0), 0);
  return (
    <>
      <header class="thing-h">
        <Thing e={d.from} about={placeOf(d.from)} />
        <div class="link-down">
          <Icon name="arrowDown" />
          <span class="dim">{linksText(Object.fromEntries([...byKind].map(([k, list]) => [k, list.length]))) || 'no links'}</span>
        </div>
        <Thing e={d.to} about={placeOf(d.to)} />
        <p class="dim">
          {many(d.total, 'link')} in {many(places, 'place')} in the code{links.length < d.total ? `, of which the first ${fmtNum(links.length)} are listed` : ''}. Links between anything in the one and anything in the other are counted.
        </p>
        <div class="button-row">
          <button class="btn" onClick={() => select({ type: 'edge', from: to, to: from })}>
            Show the Other Direction
          </button>
        </div>
      </header>
      {links.length ? null : <p class="side-note">Nothing links the two with what the map shows now. When one of them is open on the map, its links are drawn to what is in it.</p>}
      {RELATION_KINDS.filter((k) => byKind.has(k)).map((k) => (
        <Pane key={k} id={`links ${k} out`} title={linkTitle(k, 'out')} count={byKind.get(k)!.length}>
          <div class="rows">
            <Some of={byKind.get(k)!} first={30}>
              {({ relation: r, from: a, to: b }) => (
                <div key={r.id}>
                  <Thing e={a} about={[`to ${b.name}`, about(r.attrs)].filter(Boolean).join(', ')} title={`${a.name} ${linkTitle(k, 'out').toLowerCase()} ${b.name}\n${placeOf(a)}\n${placeOf(b)}`} />
                  <Sites link={r.id} sites={r.evidence ?? []} total={r.evidence?.length ?? 0} lines="first" first={3} />
                </div>
              )}
            </Some>
          </div>
        </Pane>
      ))}
    </>
  );
}
