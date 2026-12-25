/** "Your map" and "Packs": what the System place says about itself. */
import { openPage } from '../state';
import { useSystem } from '../system/data';
import { ChecksPanel, PackList } from '../system/Panels';
import { PartsState } from '../system/PartsState';
import '../system/system.css';

const onMap = (id: string) => openPage({ kind: 'system' }, false, { system: id });

export function ChecksPage() {
  const { model, report, error } = useSystem();
  return (
    <div class="system-view">
      {model && report ? (
        <div class="sv-page">
          <h1 class="sv-page-h">Your map</h1>
          <p class="sv-dim sv-page-sub">What a lay.ts says about your system, next to what the scan found.</p>
          <ChecksPanel model={model} report={report} onNode={onMap} onLink={onMap} />
        </div>
      ) : (
        <PartsState error={error} />
      )}
    </div>
  );
}

export function PacksPage({ id }: { id?: string }) {
  const { model, error } = useSystem();
  const one = id === undefined ? undefined : model?.packs.filter((p) => p.name === id);
  if (one)
    return (
      <div class="system-view">
        <div class="sv-page">
          <h1 class="sv-page-h">{id}</h1>
          {one.length ? <PackList packs={one} root={model!.root} one /> : <p>This pack is no longer in the scan.</p>}
        </div>
      </div>
    );
  return (
    <div class="system-view">
      {model ? (
        <div class="sv-page">
          <h1 class="sv-page-h">Packs</h1>
          <p class="sv-dim sv-page-sub">
            A pack knows one framework, library or platform. This page only shows them: add one, or allow its code, in the desktop app or with <code>lay kit</code>.
          </p>
          <PackList packs={model.packs} root={model.root} />
        </div>
      ) : (
        <PartsState error={error} />
      )}
    </div>
  );
}
