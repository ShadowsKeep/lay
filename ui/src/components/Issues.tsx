/**
 * Broken-link (issue) display pieces shared by the Broken tab, Tree, Inspector, Diff and header.
 * Severity colours (error red / warn amber / info muted blue-grey) come from --sev-* CSS variables.
 */
import { useState } from 'preact/hooks';
import type { IssueCounts, IssueView } from '../../../src/model/api';
import {
  ISSUE_KIND_HINT,
  badgeFor,
  countsLabel,
  isIssueKind,
  isSeverity,
  issueEvidence,
  issueRelated,
  issueScope,
  normCounts,
  severityGlyph,
} from '../issues';
import { selectEntity } from '../state';
import { fmtCompact, fmtNum } from '../util';
import { EntityLink } from './common';
import { EditorLink, SourceExcerptView } from './Evidence';

export function SevGlyph({ sev, title }: { sev: string; title?: string }) {
  const s = isSeverity(sev) ? sev : 'info';
  return (
    <span class={`sev-g sev-${s}`} title={title ?? s} aria-label={s}>
      {severityGlyph(s)}
    </span>
  );
}

export function IssueKindTag({ kind }: { kind: string }) {
  const hint = isIssueKind(kind) ? ISSUE_KIND_HINT[kind] : '';
  return (
    <span class="ik" title={hint ? `${kind}: ${hint}` : kind}>
      {kind}
    </span>
  );
}

/**
 * Error / warn count badge (red when there are errors, amber when only warnings, nothing otherwise).
 * Info issues are never badged. Missing counts render nothing.
 */
export function IssueBadge({
  counts,
  onClick,
  title,
}: {
  counts: Partial<IssueCounts> | null | undefined;
  onClick?: (e: MouseEvent) => void;
  title?: string;
}) {
  const b = badgeFor(counts);
  if (!b) return null;
  const label = countsLabel(counts);
  return (
    <span
      class={`ib ib-${b.level}${onClick ? ' ib-click' : ''}`}
      title={title ?? `${label}${onClick ? '\nclick: open in Broken' : ''}`}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
    >
      {fmtCompact(b.count)}
    </span>
  );
}

/** "● 3  ▲ 1  ○ 2" (zero severities omitted unless `all`). */
export function CountsInline({ counts, all = false }: { counts: Partial<IssueCounts> | null | undefined; all?: boolean }) {
  const c = normCounts(counts);
  const parts = (['error', 'warn', 'info'] as const).filter((s) => all || c[s] > 0);
  if (!parts.length) return <span class="dim">none</span>;
  return (
    <span class="cnts">
      {parts.map((s) => (
        <span key={s} class={`cnt sev-${s}${c[s] ? '' : ' zero'}`} title={`${c[s]} ${s}`}>
          {severityGlyph(s)} {fmtNum(c[s])}
        </span>
      ))}
    </span>
  );
}

/**
 * One issue: severity glyph, kind tag, file:line:col (+ editor link), message, the evidence line in
 * code style, scope / related entity links. `open` shows the inline source excerpt (same component
 * as Inspector evidence). `noExcerpt` for baseline issues that may not exist in the working tree.
 */
export function IssueRow({
  issue,
  open,
  onActivate,
  active = false,
  hideFile = false,
  noExcerpt = false,
  currentId,
  removed = false,
}: {
  issue: IssueView;
  open: boolean;
  onActivate?: () => void;
  active?: boolean;
  hideFile?: boolean;
  noExcerpt?: boolean;
  /** Entity being inspected: its own scope link is not repeated. */
  currentId?: string;
  /** Issue from the diff baseline (fixed): entity links are marked as possibly gone. */
  removed?: boolean;
}) {
  const ev = issueEvidence(issue);
  const sev = isSeverity(issue.severity) ? issue.severity : 'info';
  const scope = issueScope(issue);
  const related = issueRelated(issue);
  const showScope = !!scope && scope.id !== currentId && scope.kind !== 'file' && scope.kind !== 'project';
  const loc = `${ev.file}:${ev.line}:${ev.col}`;
  const tip = [
    `${sev} · ${issue.kind}${typeof issue.code === 'number' ? ` · TS${issue.code}` : ''}${issue.source ? ` · ${issue.source}` : ''}`,
    loc,
    issue.target ? `target: ${issue.target}` : '',
    noExcerpt ? '(baseline: no excerpt)' : 'click: select scope + source excerpt',
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <div class={`iss iss-${sev}${open ? ' iss-open' : ''}${active ? ' iss-act' : ''}`} data-iid={issue.id}>
      <div class="iss-h" onClick={onActivate} title={tip}>
        <span class="iss-caret">{noExcerpt ? '·' : open ? '▾' : '▸'}</span>
        <SevGlyph sev={sev} />
        <span class="iss-main">
          <IssueKindTag kind={issue.kind} />
          <span class="iss-loc" title={loc}>
            <bdi dir="ltr">
              {hideFile ? '' : ev.file}
              <span class="ev-ln">
                :{ev.line}:{ev.col}
              </span>
            </bdi>
          </span>
          {!noExcerpt && ev.file ? <EditorLink file={ev.file} line={ev.line} col={ev.col} /> : null}
          <span class="iss-msg">{issue.message || issue.target || issue.kind}</span>
        </span>
      </div>
      {ev.text || showScope || related ? (
        <div class="iss-b">
          {ev.text ? <code class="iss-text">{ev.text}</code> : <span class="grow" />}
          {showScope || related ? (
            <span class={`iss-refs${removed ? ' removed-ref' : ''}`}>
              {showScope && scope ? (
                <span class="iss-ref">
                  <span class="dim">in</span>
                  <EntityLink e={scope} />
                </span>
              ) : null}
              {related ? (
                <span class="iss-ref" title="the entity this broken link points at">
                  <span class="dim">→</span>
                  <EntityLink e={related} />
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
      {open && !noExcerpt && ev.file ? <SourceExcerptView file={ev.file} line={ev.line} col={ev.col} /> : null}
    </div>
  );
}

/**
 * A plain list of issues with per-row excerpt toggles (Inspector, Diff).
 * `selectOnClick`: clicking a row also selects the issue's scope entity.
 */
export function IssueList({
  issues,
  currentId,
  selectOnClick = false,
  noExcerpt = false,
  removed = false,
  max = 50,
}: {
  issues: readonly IssueView[];
  currentId?: string;
  selectOnClick?: boolean;
  noExcerpt?: boolean;
  removed?: boolean;
  max?: number;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [all, setAll] = useState(false);
  const shown = all ? issues : issues.slice(0, max);
  const toggle = (i: IssueView) => {
    if (selectOnClick) {
      const scope = issueScope(i);
      if (scope) selectEntity(scope.id);
    }
    if (noExcerpt) return;
    setOpen((prev) => {
      const s = new Set(prev);
      if (s.has(i.id)) s.delete(i.id);
      else s.add(i.id);
      return s;
    });
  };
  return (
    <div class="iss-list">
      {shown.map((i) => (
        <IssueRow
          key={i.id}
          issue={i}
          open={open.has(i.id)}
          onActivate={() => toggle(i)}
          currentId={currentId}
          noExcerpt={noExcerpt}
          removed={removed}
        />
      ))}
      {issues.length > max ? (
        <button class="lnk more" onClick={() => setAll(!all)}>
          {all ? 'show fewer' : `show all ${issues.length} (+${issues.length - max})`}
        </button>
      ) : null}
    </div>
  );
}
