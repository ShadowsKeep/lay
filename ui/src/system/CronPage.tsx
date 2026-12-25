/** Every function a scheduler wakes: when it runs, where it lives, which objects it reads and writes. */
import { useMemo } from 'preact/hooks';
import { type CronPart, cronRows } from '../../../src/system/crons';
import type { SystemModel } from '../../../src/system/types';

export interface CronPageProps {
  model: SystemModel;
  onOpenFunction: (functionId: string) => void;
  onOpenObject: (objectId: string) => void;
  /** Show a part on the map. */
  onMap: (id: string) => void;
}

const Ref = ({ part, hint, go }: { part: CronPart; hint?: string; go: (id: string) => void }) => (
  <button class="sv-ref" title={hint} onClick={() => go(part.id)}>
    {part.name}
  </button>
);

export function CronPage({ model, onOpenFunction, onOpenObject, onMap }: CronPageProps) {
  const rows = useMemo(() => cronRows(model), [model]);
  const list = (parts: CronPart[]) =>
    parts.length ? parts.map((o, i) => [i ? ', ' : '', <Ref key={o.id} part={o} hint="Its fields" go={onOpenObject} />]) : <span class="sv-dim">none found</span>;
  if (!rows.length) {
    return (
      <div class="sv-page">
        <h1 class="sv-page-h">Timers</h1>
        <p class="sv-dim">No scheduled functions found in this scan.</p>
      </div>
    );
  }
  return (
    <div class="sv-page">
      <h1 class="sv-page-h">Timers</h1>
      <p class="sv-dim sv-page-sub">
        {rows.length} {rows.length === 1 ? 'schedule' : 'schedules'}. The pattern is shown as written in the code; objects are what the function reads and writes.
      </p>
      <table class="sv-table sv-timers">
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
                <Ref part={{ id: r.functionId, name: r.name }} go={onOpenFunction} />
              </td>
              <td>{r.appId && r.app ? <Ref part={{ id: r.appId, name: r.app }} hint="Show it on the map" go={onMap} /> : <span class="sv-dim">-</span>}</td>
              <td>{list(r.reads)}</td>
              <td>{list(r.writes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
