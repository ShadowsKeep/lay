/**
 * Broken tab: GET /api/issues. Filters (severity, kind, text, pinned scope, grouping) live in the
 * store. Three requests per filter state:
 *   list     — every filter + paging (rows + total)
 *   facetAll — scope + text only (per-severity counts for the severity toggles; also tells
 *              "nothing broken" apart from "filters hide everything")
 *   facetSev — scope + text + severity (per-kind counts for the kind chips)
 * so the counts are right whether the server computes `counts`/`byKind` before or after filtering.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { IssuesResponse, IssueView } from '../../../src/model/api';
import type { IssueKind, IssueSeverity } from '../../../src/model/types';
import { api, type IssuesQuery } from '../api';
import { useAsync, useDebounced } from '../hooks';
import {
  ISSUE_KINDS,
  ISSUE_KIND_HINT,
  SEVERITIES,
  SEVERITY_LABEL,
  TYPECHECK_KINDS,
  cleanIssues,
  countsLabel,
  groupIssues,
  issueScope,
  normCounts,
  severityGlyph,
  toggleIssueKind,
  toggleSeverity,
  totalCounts,
  typecheckOffNote,
} from '../issues';
import { selectEntity, setBroken, useStore } from '../state';
import { fmtNum } from '../util';
import { Empty, ErrorBox, Loading } from './common';
import { EditorLink } from './Evidence';
import { CountsInline, IssueKindTag, IssueRow } from './Issues';

const PAGE = 300;

export function BrokenView() {
  const b = useStore((s) => s.broken);
  const rev = useStore((s) => s.dataRev);
  const meta = useStore((s) => s.meta);
  const selection = useStore((s) => s.selection);
  const selectedId = selection?.type === 'entity' ? selection.id : null;
  const [text, setText] = useState(b.q);
  const dq = useDebounced(text, 220);
  const [cursor, setCursor] = useState<string | null>(null);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (dq !== b.q) setBroken({ q: dq, offset: 0 });
  }, [dq]);

  const scope = b.scopeId ?? undefined;
  const q = b.q.trim() || undefined;
  const listQ: IssuesQuery = {
    severity: b.severities,
    kind: b.kinds.length ? b.kinds : undefined,
    scope,
    q,
    limit: PAGE,
    offset: b.offset,
  };
  // Explicit: never rely on the server's default severity set for the "all" facet.
  const allQ: IssuesQuery = { severity: SEVERITIES, scope, q, limit: 1 };
  const sevQ: IssuesQuery = { severity: b.severities, scope, q, limit: 1 };
  const list = useAsync(() => api.issues(listQ), JSON.stringify(listQ), rev);
  const facetAll = useAsync(() => api.issues(allQ), JSON.stringify(allQ), rev);
  const facetSev = useAsync(() => api.issues(sevQ), JSON.stringify(sevQ), rev);

  const data: IssuesResponse | undefined = list.data;
  const issues = useMemo(() => cleanIssues(data?.issues), [data]);
  const groups = useMemo(() => groupIssues(issues, b.groupBy), [issues, b.groupBy]);
  const total = typeof data?.total === 'number' ? data.total : issues.length;
  const sevCounts = normCounts(facetAll.data?.counts);
  const allTotal = facetAll.data ? (typeof facetAll.data.total === 'number' ? facetAll.data.total : totalCounts(sevCounts)) : null;
  const byKind: Partial<Record<IssueKind, number>> = facetSev.data?.byKind ?? {};

  // Flat visible order for keyboard navigation (collapsed groups skipped).
  const flat = useMemo(() => groups.filter((g) => !collapsed.has(g.key)).flatMap((g) => g.issues), [groups, collapsed]);

  const typecheck = data?.typecheck ?? meta?.typecheck;
  const tcNote = typecheckOffNote(typecheck);
  const depsMissing = (data?.dependenciesInstalled ?? meta?.dependenciesInstalled) === false;
  const rulesErrors = Array.isArray(data?.rulesErrors) ? data!.rulesErrors!.filter((x) => typeof x === 'string') : [];

  const activate = (i: IssueView) => {
    setCursor(i.id);
    setOpenIds((prev) => {
      const s = new Set(prev);
      if (s.has(i.id)) s.delete(i.id);
      else s.add(i.id);
      return s;
    });
    const sc = issueScope(i);
    if (sc) selectEntity(sc.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!flat.length) return;
    const idx = flat.findIndex((i) => i.id === cursor);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const j = e.key === 'ArrowDown' ? Math.min(flat.length - 1, idx + 1) : Math.max(0, idx < 0 ? 0 : idx - 1);
      const it = flat[j];
      setCursor(it.id);
      const sc = issueScope(it);
      if (sc) selectEntity(sc.id);
    } else if ((e.key === 'Enter' || e.key === ' ') && idx >= 0) {
      e.preventDefault();
      activate(flat[idx]);
    }
  };

  useEffect(() => {
    if (!cursor || !bodyRef.current) return;
    for (const el of bodyRef.current.querySelectorAll<HTMLElement>('[data-iid]')) {
      if (el.dataset.iid === cursor) {
        el.scrollIntoView({ block: 'nearest' });
        break;
      }
    }
  }, [cursor]);

  const setSev = (s: IssueSeverity, solo: boolean) =>
    setBroken({ severities: solo ? [s] : toggleSeverity(b.severities, s), offset: 0 });
  const toggleGroup = (key: string) =>
    setCollapsed((prev) => {
      const s = new Set(prev);
      if (s.has(key)) s.delete(key);
      else s.add(key);
      return s;
    });

  const kindChips = ISSUE_KINDS.filter((k) => (byKind[k] ?? 0) > 0 || b.kinds.includes(k));
  const from = total ? b.offset + 1 : 0;
  const to = Math.min(total, b.offset + issues.length);

  // ------------------------------------------------------------ empty / loading states
  let body;
  if (list.error) {
    body = <ErrorBox error={list.error} what="issues" />;
  } else if (!data) {
    body = <Loading label="issues" />;
  } else if (!issues.length) {
    body = (
      <EmptyState
        allTotal={allTotal}
        sevCounts={sevCounts}
        severities={b.severities}
        kinds={b.kinds}
        scope={scope}
        q={q}
        tcNote={tcNote}
        offset={b.offset}
      />
    );
  } else {
    body = (
      <div class={`brk-groups${list.loading ? ' is-refreshing' : ''}`}>
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.key);
          const kindTotal = b.groupBy === 'kind' ? byKind[g.key as IssueKind] : undefined;
          return (
            <section key={`${b.groupBy}:${g.key}`} class="brk-g">
              <header class="brk-gh" onClick={() => toggleGroup(g.key)}>
                <span class="caret">{isCollapsed ? '▸' : '▾'}</span>
                {b.groupBy === 'kind' ? (
                  <>
                    <IssueKindTag kind={g.key} />
                    <span class="dim brk-hint">{(ISSUE_KIND_HINT as Record<string, string>)[g.key] ?? ''}</span>
                  </>
                ) : (
                  <>
                    <span class="brk-file" title={g.key}>
                      <bdi dir="ltr">{g.key}</bdi>
                    </span>
                    <EditorLink file={g.key} line={g.issues[0]?.line ?? 1} />
                  </>
                )}
                <span class="grow" />
                <CountsInline counts={g.counts} />
                {typeof kindTotal === 'number' && kindTotal > g.issues.length ? (
                  <span class="dim" title="issues of this kind across all pages">
                    of {fmtNum(kindTotal)}
                  </span>
                ) : null}
              </header>
              {isCollapsed
                ? null
                : g.issues.map((i) => (
                    <IssueRow
                      key={i.id}
                      issue={i}
                      open={openIds.has(i.id)}
                      active={i.id === cursor}
                      hideFile={b.groupBy === 'file'}
                      onActivate={() => activate(i)}
                    />
                  ))}
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div class="brk">
      <div class="tools">
        <span class="seg" role="group" aria-label="severity filter">
          {SEVERITIES.map((s) => {
            const on = b.severities.includes(s);
            return (
              <button
                key={s}
                class={`seg-b sevb sevb-${s}${on ? ' on' : ''}`}
                aria-pressed={on}
                onClick={(e) => setSev(s, e.shiftKey || e.altKey)}
                title={`${on ? 'hide' : 'show'} ${s} issues (shift-click: only ${s})`}
              >
                <span class={`sev-g sev-${s}`}>{severityGlyph(s)}</span> {SEVERITY_LABEL[s]}{' '}
                <span class="sevb-n">{facetAll.data ? fmtNum(sevCounts[s]) : '…'}</span>
              </button>
            );
          })}
        </span>
        <input
          class="inp"
          type="search"
          placeholder="filter message / file / target…"
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
          spellcheck={false}
        />
        <label class="chk" title={b.scopeId ? `only issues inside ${b.scopeId}` : selectedId ? `only issues inside ${selectedId}` : 'select an entity first'}>
          <input
            type="checkbox"
            checked={!!b.scopeId}
            disabled={!b.scopeId && !selectedId}
            onChange={(e) => setBroken({ scopeId: e.currentTarget.checked ? selectedId : null, offset: 0 })}
          />
          only inside selection
        </label>
        <span class="seg" role="group" aria-label="group by">
          {(['kind', 'file'] as const).map((g) => (
            <button
              key={g}
              class={`seg-b${b.groupBy === g ? ' on' : ''}`}
              onClick={() => setBroken({ groupBy: g })}
              title={`group by ${g}`}
            >
              by {g}
            </button>
          ))}
        </span>
        <span class="grow" />
        {list.loading || facetAll.loading ? <span class="busy">loading…</span> : null}
        <span class="dim">
          {fmtNum(from)}–{fmtNum(to)} of {fmtNum(total)}
        </span>
        <button class="btn" disabled={b.offset <= 0} onClick={() => setBroken({ offset: Math.max(0, b.offset - PAGE) })}>
          ‹ prev
        </button>
        <button class="btn" disabled={b.offset + PAGE >= total} onClick={() => setBroken({ offset: b.offset + PAGE })}>
          next ›
        </button>
      </div>
      {kindChips.length ? (
        <div class="brk-kinds" role="group" aria-label="issue kinds">
          {kindChips.map((k) => {
            const on = b.kinds.includes(k);
            return (
              <button
                key={k}
                class={`ikc${on ? ' on' : ''}${b.kinds.length && !on ? ' off' : ''}`}
                aria-pressed={on}
                onClick={(e) =>
                  setBroken({ kinds: e.shiftKey || e.altKey ? [k] : toggleIssueKind(b.kinds, k), offset: 0 })
                }
                title={`${k}: ${ISSUE_KIND_HINT[k]}\nclick: ${on ? 'remove from' : 'add to'} the kind filter · shift-click: only this kind`}
              >
                {k} <span class="ikc-n">{fmtNum(byKind[k] ?? 0)}</span>
              </button>
            );
          })}
          {b.kinds.length ? (
            <button class="lnk brk-allk" onClick={() => setBroken({ kinds: [], offset: 0 })}>
              all kinds
            </button>
          ) : null}
        </div>
      ) : null}
      {b.scopeId ? (
        <div class="scope-note">
          scope: <code>{b.scopeId}</code>
          {selectedId && selectedId !== b.scopeId ? (
            <button class="btn btn-xs" onClick={() => setBroken({ scopeId: selectedId, offset: 0 })} title={selectedId}>
              use selection
            </button>
          ) : null}
          <button class="btn btn-xs" onClick={() => setBroken({ scopeId: null, offset: 0 })} title="show issues everywhere">
            × clear
          </button>
        </div>
      ) : null}
      {tcNote || depsMissing || rulesErrors.length ? (
        <div class="brk-notes">
          {tcNote ? (
            <div class="brk-note" title={`not checked without typecheck: ${TYPECHECK_KINDS.join(', ')}`}>
              {tcNote} <span class="dim">· {TYPECHECK_KINDS.join(', ')} not checked</span>
            </div>
          ) : null}
          {depsMissing ? (
            <div class="brk-note">deps not installed <span class="dim">· external package types are unknown</span></div>
          ) : null}
          {rulesErrors.map((r, i) => (
            <div key={i} class="brk-note warn">
              lay.rules.json: {r}
            </div>
          ))}
        </div>
      ) : null}
      <div class="brk-body" ref={bodyRef} tabIndex={0} onKeyDown={onKeyDown}>
        {body}
      </div>
    </div>
  );
}

function EmptyState({
  allTotal,
  sevCounts,
  severities,
  kinds,
  scope,
  q,
  tcNote,
  offset,
}: {
  allTotal: number | null;
  sevCounts: { error: number; warn: number; info: number };
  severities: readonly IssueSeverity[];
  kinds: readonly IssueKind[];
  scope?: string;
  q?: string;
  tcNote: string | null;
  offset: number;
}) {
  if (offset > 0) {
    return (
      <Empty>
        Nothing on this page.{' '}
        <button class="lnk" onClick={() => setBroken({ offset: 0 })}>
          back to the first page
        </button>
      </Empty>
    );
  }
  const where = (
    <>
      {scope ? (
        <>
          {' '}
          inside <code>{scope}</code>
        </>
      ) : null}
      {q ? (
        <>
          {' '}
          matching <code>{q}</code>
        </>
      ) : null}
    </>
  );
  const tc = tcNote ? (
    <>
      <br />
      <span class="dim">
        {tcNote} — {TYPECHECK_KINDS.join(', ')} were not checked.
      </span>
    </>
  ) : null;
  const filtersActive = kinds.length > 0 || severities.length < SEVERITIES.length;
  if (allTotal !== null && allTotal > 0 && filtersActive) {
    const selectedSevCount = severities.reduce((a, s) => a + sevCounts[s], 0);
    // Only info-level structure hints exist and info is hidden: nothing is broken.
    if (!kinds.length && selectedSevCount === 0 && !severities.includes('info') && sevCounts.info > 0) {
      return (
        <Empty>
          No broken links found{where}.
          <br />
          <span class="dim">
            {fmtNum(sevCounts.info)} info issue{sevCounts.info === 1 ? '' : 's'} (orphan files, unused exports…) hidden.
          </span>{' '}
          <button class="lnk" onClick={() => setBroken({ severities: [...severities, 'info'], offset: 0 })}>
            show info
          </button>
          {tc}
        </Empty>
      );
    }
    return (
      <Empty>
        No issues{where} match the current severity / kind filters.
        <br />
        <span class="dim">
          {fmtNum(allTotal)} hidden{countsLabel(sevCounts, true) ? ` (${countsLabel(sevCounts, true)})` : ''}.
        </span>{' '}
        <button class="lnk" onClick={() => setBroken({ severities: [...SEVERITIES], kinds: [], offset: 0 })}>
          show everything
        </button>
      </Empty>
    );
  }
  return (
    <Empty>
      No broken links found{where}.{tc}
    </Empty>
  );
}
