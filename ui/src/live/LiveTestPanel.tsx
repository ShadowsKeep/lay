/** Results of `lay test --live` (GET /api/live/test): every assertion with its reason. */
import { useState } from 'preact/hooks';
import { At } from '../system/bits';
import type { LiveAssertionResult, LiveAssertionStatus, LiveTestReport } from '../../../src/live/types';
import { formatAgo, formatCount, formatSpan, localTimes, windowMs } from './format';
import './live.css';

export const RESULT_GLYPH: Record<LiveAssertionStatus, string> = { pass: '✓', fail: '✗', unobservable: '–', skip: '○' };
export const RESULT_TEXT: Record<LiveAssertionStatus, string> = { pass: 'passed', fail: 'failed', unobservable: 'not observable', skip: 'skipped' };

export interface LiveTestPanelProps {
  report?: LiveTestReport;
  loading?: boolean;
  error?: string;
  now: number;
  onPickLink?: (linkId: string) => void;
}

function Assertion({ a, now, onPickLink }: { a: LiveAssertionResult; now: number; onPickLink?: (id: string) => void }) {
  const facts = [
    a.observed !== undefined ? `${formatCount(a.observed)} seen` : '',
    a.errors ? `${formatCount(a.errors)} failed` : '',
    a.lastSeen ? formatAgo(a.lastSeen, now) : '',
    a.basis === 'derived' ? 'worked out' : a.basis === 'shared' ? 'shared' : '',
    a.within ? `within ${a.within}` : '',
    a.minCount !== undefined ? `at least ${a.minCount}` : '',
    a.correlated ? 'one trace' : '',
  ].filter(Boolean);
  const pick = a.linkId && onPickLink ? () => onPickLink(a.linkId!) : undefined;
  return (
    <div
      class={`live-assert live-result-${a.status}${pick ? ' live-clickable' : ''}`}
      role={pick ? 'button' : 'listitem'}
      tabIndex={pick ? 0 : undefined}
      onClick={pick}
      onKeyDown={(e) => {
        if (pick && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          pick();
        }
      }}
    >
      <span class="live-glyph" title={RESULT_TEXT[a.status]}>
        {RESULT_GLYPH[a.status] ?? '?'}
      </span>
      <div class="live-assert-b">
        <div class="live-assert-label">
          {a.type === 'flow' ? <span class="live-chip">flow</span> : null}
          {a.label}
        </div>
        <div class="live-assert-msg">{localTimes(a.message)}</div>
        <div class="live-dim">
          <At file={a.file} line={a.line} />
          {facts.length ? `, ${facts.join(', ')}` : ''}
        </div>
      </div>
    </div>
  );
}

export function LiveTestPanel({ report, loading, error, now, onPickLink }: LiveTestPanelProps) {
  const [problemsOnly, setProblemsOnly] = useState(false);
  if (!report) return <div class="live-tests live-empty">{error ?? (loading ? 'Looking at the live tests…' : 'The live tests could not be read.')}</div>;
  const total = report.passed + report.failed + report.unobservable + report.skipped;
  const problems = report.problems ?? [];
  return (
    <div class="live-tests">
      <div class="live-head">
        <b class={report.ok ? 'live-result-pass' : 'live-result-fail'}>{report.ok ? 'No failures' : total ? 'Failing' : 'Nothing tested'}</b>
        <span class="live-result-pass" title="Passed">
          ✓ {report.passed}
        </span>
        <span class="live-result-fail" title="Failed">
          ✗ {report.failed}
        </span>
        <span class="live-result-unobservable" title="Not observable: lay could not have known">
          – {report.unobservable}
        </span>
        <span class="live-result-skip" title="Skipped">
          ○ {report.skipped}
        </span>
        <span class="live-dim">Last {formatSpan(windowMs(report.window))}</span>
        <label class="live-switch">
          <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly((e.target as HTMLInputElement).checked)} />
          Problems only
        </label>
      </div>
      {!total && !problems.length ? (
        <div class="live-empty">
          No live tests. In lay.ts, add <code>live: true</code> to a link or flow.
        </div>
      ) : null}
      {problems.length ? (
        <section class="live-file" role="list">
          <div class="live-sub">Problems in your map (the test fails because of them)</div>
          {problems.map((p, i) => (
            <div key={i} class="live-assert live-result-fail" role="listitem">
              <span class="live-glyph" title="failed">
                {RESULT_GLYPH.fail}
              </span>
              <div class="live-assert-b">
                <div class="live-assert-label">{p.label}</div>
                <div class="live-assert-msg">{localTimes(p.message)}</div>
                {p.file === '.' ? null : (
                  <div class="live-dim">
                    <At file={p.file} line={p.line} />
                  </div>
                )}
              </div>
            </div>
          ))}
        </section>
      ) : null}
      {problemsOnly && total && !problems.length && !report.failed && !report.unobservable ? <div class="live-empty">No problems: every live test passed or was skipped.</div> : null}
      {report.files.map((f) => {
        const shown = problemsOnly ? f.assertions.filter((a) => a.status === 'fail' || a.status === 'unobservable') : f.assertions;
        if (!shown.length) return null;
        return (
          <section key={f.file} class="live-file" role="list">
            <div class="live-sub">{f.file}</div>
            {shown.map((a, i) => (
              <Assertion key={`${a.line}:${a.label}:${i}`} a={a} now={now} onPickLink={onPickLink} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
