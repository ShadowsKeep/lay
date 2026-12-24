/** What the Code map shows: check boxes for the kinds of link, and for what is left out. */
import { CheckRow } from '../frame/Check';
import { setMapKinds, store, useStore } from '../state';
import { RELATION_KINDS } from '../util';

const TEXT: Record<(typeof RELATION_KINDS)[number], string> = { imports: 'Imports', exports: 'Exports', calls: 'Calls', references: 'References', renders: 'Renders', extends: 'Extends', implements: 'Implements' };

export function CodeShown() {
  const kinds = useStore((s) => s.mapKinds);
  const externals = useStore((s) => s.externals);
  const hideTests = useStore((s) => s.hideTests);
  const onlyIssues = useStore((s) => s.mapIssuesOnly);
  const hasDiff = useStore((s) => !!s.meta?.hasDiff);
  const diff = useStore((s) => s.diffOverlay);
  return (
    <div class="side-checks">
      <div role="group" aria-label="Links">
        <h3>Links</h3>
        {RELATION_KINDS.map((k) => (
          <CheckRow key={k} text={TEXT[k]} checked={kinds.includes(k)} on={(on) => setMapKinds(on ? [...kinds, k] : kinds.filter((x) => x !== k))} />
        ))}
      </div>
      <div role="group" aria-label="Parts">
        <h3>Parts</h3>
        <CheckRow text="External packages" checked={externals} on={(on) => store.set({ externals: on })} />
        <CheckRow text="Tests" checked={!hideTests} on={(on) => store.set({ hideTests: !on })} />
      </div>
      <div role="group" aria-label="Only">
        <h3>Only</h3>
        <CheckRow text="Parts with problems" hint="The others are dimmed" checked={onlyIssues} on={(on) => store.set({ mapIssuesOnly: on })} />
        {hasDiff ? <CheckRow text="Colour what changed" hint="Against the saved starting point" checked={diff} on={(on) => store.set({ diffOverlay: on })} /> : null}
      </div>
    </div>
  );
}
