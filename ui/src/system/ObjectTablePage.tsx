/** One object seen from its fields: who writes each, who reads it, who filters on it, who it wakes. */
import { useMemo } from 'preact/hooks';
import { objectTable } from '../../../src/system/ripple';
import type { SystemModel } from '../../../src/system/types';
import { FnList, PageNav, nameMap } from './FunctionsPage';

export interface ObjectTablePageProps {
  model: SystemModel;
  objectId: string;
  /** Back to the page this one was reached from. */
  onBack?: () => void;
  /** Open the list of functions and routes. */
  onAll: () => void;
  /** Open a function's page. */
  onOpenFunction: (functionId: string) => void;
}

export function ObjectTablePage({ model, objectId, onBack, onAll, onOpenFunction }: ObjectTablePageProps) {
  const table = useMemo(() => objectTable(model, objectId), [model, objectId]);
  const names = useMemo(() => nameMap(model), [model]);
  if (!table) {
    return (
      <div class="sv-page">
        <PageNav onBack={onBack} onAll={onAll} />
        <p class="sv-dim">This object is not in the scan any more. Scan again, or pick another.</p>
      </div>
    );
  }
  const { object, fields, unnamed } = table;
  return (
    <div class="sv-page">
      <PageNav onBack={onBack} onAll={onAll} />
      <h1 class="sv-page-h">Fields of {object.name}</h1>
      <p class="sv-dim sv-page-sub">
        What the scanned code does with each field. A dash means nothing in the scanned code, not that the field is unused: the CRM or the database itself may set or read it.
      </p>
      {fields.length ? (
        <table class="sv-table">
          <thead>
            <tr>
              <th>Field</th>
              <th>Written by</th>
              <th>Read by</th>
              <th>Selected on by</th>
              <th>Wakes when updated</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f.field}>
                <td class="rp-field">{f.field}</td>
                <td>
                  <FnList ids={f.writes} names={names} onOpen={onOpenFunction} />
                </td>
                <td>
                  <FnList ids={f.reads} names={names} onOpen={onOpenFunction} />
                </td>
                <td>
                  <FnList ids={f.selects} names={names} onOpen={onOpenFunction} />
                </td>
                <td>
                  <FnList ids={f.wakes} names={names} onOpen={onOpenFunction} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="sv-dim">
          No field of this object is named in the scanned code.
          {object.pack === 'twenty' ? ' If this scan is older than field details, scan again.' : ' lay does not read field names for this code, so it is listed as a whole record.'}
        </p>
      )}
      {unnamed.reads.length || unnamed.writes.length ? (
        <>
          <h3 class="rp-h">Touched without naming fields</h3>
          <p class="rp-line">
            <span class="sv-dim">written by: </span>
            <FnList ids={unnamed.writes} names={names} onOpen={onOpenFunction} />
          </p>
          <p class="rp-line">
            <span class="sv-dim">read by: </span>
            <FnList ids={unnamed.reads} names={names} onOpen={onOpenFunction} />
          </p>
        </>
      ) : null}
    </div>
  );
}
