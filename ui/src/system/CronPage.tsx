/** Every function a scheduler wakes: when it runs, where it lives, which objects it reads and writes. */
import { useMemo } from 'preact/hooks';
import { cronRows } from '../../../src/system/crons';
import type { SystemModel } from '../../../src/system/types';

export interface CronPageProps {
  model: SystemModel;
  /** Open the function's page. Rows are plain text when it is not given. */
  onOpenFunction?: (functionId: string) => void;
}

const list = (names: string[]) => (names.length ? names.join(', ') : <span class="sv-dim">none found</span>);

export function CronPage({ model, onOpenFunction }: CronPageProps) {
  const rows = useMemo(() => cronRows(model), [model]);
  if (!rows.length) {
    return (
      <div class="sv-page">
        <h2 class="sv-page-h">Timers</h2>
        <p class="sv-dim">No scheduled functions found in this scan.</p>
      </div>
    );
  }
  return (
    <div class="sv-page">
      <h2 class="sv-page-h">Timers</h2>
      <p class="sv-dim sv-page-sub">
        {rows.length} {rows.length === 1 ? 'schedule' : 'schedules'}. The pattern is shown as written in the code; objects are what the function reads and writes.
      </p>
      <table class="sv-table">
        <thead>
          <tr>
            <th>When</th>
            <th>Function</th>
            <th>App</th>
            <th>Reads</th>
            <th>Writes</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.functionId}|${r.schedule}`}>
              <td>
                <div>{r.words}</div>
                {r.words !== r.schedule ? <div class="sv-dim sv-mono-s">{r.schedule}</div> : null}
              </td>
              <td>
                {onOpenFunction ? (
                  <button class="sv-ref" onClick={() => onOpenFunction(r.functionId)}>
                    {r.name}
                  </button>
                ) : (
                  r.name
                )}
              </td>
              <td>{r.app ?? <span class="sv-dim">-</span>}</td>
              <td>{list(r.reads)}</td>
              <td>{list(r.writes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
