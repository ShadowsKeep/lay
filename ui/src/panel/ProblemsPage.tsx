/** Every problem of the project, narrowed in the side bar. */
import { many } from '../code/rows';
import { ErrorBox } from '../components/common';
import { nameOfId, SEVERITIES } from '../issues';
import { setBroken, useStore } from '../state';
import { fmtNum } from '../util';
import { useNarrowed, useProblems } from './data';
import { ProblemList } from './ProblemList';
import { clearFilters } from './ProblemsSide';
import { countsOf, notChecked } from './problems';

export function ProblemsPage() {
  const b = useStore((s) => s.broken);
  const meta = useStore((s) => s.meta);
  const { list, loading, error, missing, more, rulesErrors } = useProblems();
  const { shown, bySeverity } = useNarrowed();
  if (loading && !list.length) return <p class="page-note">Reading the problems…</p>;
  if (error && !list.length) return <ErrorBox error={error} what="problems" />;
  const n = countsOf(shown);
  const notes = b.severities.includes('info') ? 0 : bySeverity.info;
  const hidden = list.length - shown.length - notes;
  const foot = (
    <div class="page-note">
      {notes ? (
        <p>
          {many(notes, 'note')} {notes === 1 ? 'is' : 'are'} not shown.{' '}
          <button class="text-link" onClick={() => setBroken({ severities: [...SEVERITIES] })}>
            Show Notes
          </button>
        </p>
      ) : null}
      {hidden > 0 ? (
        <p>
          {many(hidden, 'problem')} {hidden === 1 ? 'is' : 'are'} left out by the filters.{' '}
          <button class="text-link" onClick={clearFilters}>
            Clear All Filters
          </button>
        </p>
      ) : null}
      {more ? <p>{fmtNum(more)} more were found in the code and are not listed.</p> : null}
      {notChecked(meta, rulesErrors).map((text) => (
        <p key={text}>{text}</p>
      ))}
    </div>
  );
  return (
    <div class="page-list">
      <header class="page-h">
        <span>{[n.error && many(n.error, 'error'), n.warn && many(n.warn, 'warning'), n.info && many(n.info, 'note')].filter(Boolean).join(', ') || (list.length ? 'Nothing is shown' : 'No problems')}</span>
        {b.scopeId ? <span class="dim">inside {nameOfId(b.scopeId)}</span> : null}
      </header>
      {missing.map((m) => (
        <p key={m} class="page-note" role="status">
          {m}
        </p>
      ))}
      {shown.length ? (
        <ProblemList label="All problems" list={shown} all={list} by={b.groupBy} below>
          {foot}
        </ProblemList>
      ) : (
        <>
          <p class="page-note">{!b.severities.length ? 'Errors, warnings and notes are all switched off.' : hidden > 0 ? 'No results found with the filters.' : 'No errors or warnings have been found.'}</p>
          {foot}
        </>
      )}
    </div>
  );
}
