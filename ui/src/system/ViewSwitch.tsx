/** Switch between the topology views and the function and cron pages. */

export type PageView = 'system' | 'functions' | 'crons';

const VIEWS: ReadonlyArray<readonly [PageView, string, string]> = [
  ['system', 'system', 'How the apps and services connect'],
  ['functions', 'functions', 'Pick a function and see what it changes and who feels it'],
  ['crons', 'crons', 'Every scheduled function and when it runs'],
];

export function ViewSwitch({ view, onChange }: { view: PageView; onChange: (next: PageView) => void }) {
  return (
    <div class="sv-tabs sv-views" role="tablist" aria-label="view">
      {VIEWS.map(([id, label, title]) => (
        <button key={id} class={`sv-tab${view === id ? ' sv-on' : ''}`} role="tab" aria-selected={view === id} title={title} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}
