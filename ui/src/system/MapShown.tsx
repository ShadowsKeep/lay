/** What the map shows: check boxes for the groups of parts and links, each kind in them, and the packs. */
import { useMemo, useState } from 'preact/hooks';
import { linkGroups, partGroups } from '../../../src/system/groups';
import { Icon, type IconName } from '../frame/icons';
import { partIcon } from '../search';
import { useSystem } from './data';
import { linkStyleOf, nodeStyleOf, type SysFilters } from './graph';
import { screen, useScreen } from './screen';

type Off = 'nodeKindsOff' | 'linkKindsOff' | 'packsOff';

interface Choice {
  key: string;
  title: string;
  count: number;
  icon?: IconName;
  which: Off;
  /** What is switched off with it. */
  values: string[];
  inside?: Choice[];
}

/** A click on the words of a row is a click on its box, not on the arrow before it. */
const idOf = (c: Choice): string => `shown-${encodeURIComponent(c.key)}`;

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const tally = (values: readonly string[]): Map<string, number> => {
  const n = new Map<string, number>();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  return n;
};

/** The groups that were opened, for as long as the page is open. */
const opened = new Set<string>();

export function MapShown() {
  const { model, error } = useSystem(false);
  const onMap = useScreen((s) => !!s?.active);
  const whole = useScreen((s) => s?.whole);
  const filters = useScreen((s) => s?.filters);
  const filtered = useScreen((s) => s?.filtered);
  const [, draw] = useState(0);
  const sections = useMemo(() => {
    if (!model) return [];
    const kindOf = new Map(model.nodes.map((n) => [n.id, n.kind]));
    const linkCount = tally(model.links.map((l) => l.kind));
    const parts: Choice[] = partGroups(model.nodes, model.styles).map((g) => {
      const kinds = tally(g.ids.map((id) => kindOf.get(id)!));
      const inside = [...kinds].map(([k, count]): Choice => ({ key: `n ${k}`, title: capital(nodeStyleOf(model.styles, k).label), count, icon: partIcon(k), which: 'nodeKindsOff', values: [k] }));
      return { key: `n: ${g.id}`, title: g.title, count: g.ids.length, which: 'nodeKindsOff', values: [...kinds.keys()], inside: inside.length > 1 ? inside : undefined };
    });
    const links: Choice[] = linkGroups(model.links, model.styles).map((g) => {
      const inside = g.kinds.map((k): Choice => ({ key: `l ${k}`, title: capital(linkStyleOf(model.styles, k).label), count: linkCount.get(k) ?? 0, which: 'linkKindsOff', values: [k] }));
      return { key: `l: ${g.id}`, title: g.title, count: g.count, which: 'linkKindsOff', values: g.kinds, inside: inside.length > 1 ? inside : undefined };
    });
    const packs = tally([...model.nodes.map((n) => n.pack), ...model.links.map((l) => l.pack)].filter(Boolean));
    const byPack: Choice[] = [...packs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, count]) => ({ key: `p ${name}`, title: name, count, which: 'packsOff', values: [name] }));
    return [
      ['Parts', parts],
      ['Links', links],
      ['Found by', byPack],
    ] as const;
  }, [model]);

  if (!model && error) return <p class="side-note">Your parts could not be read.</p>;
  if (!model && onMap) return <p class="side-note">Your parts are still being read.</p>;
  if (!model || !filters) return <p class="side-note">Open the map to choose what it shows.</p>;
  if (!whole)
    return (
      <div class="side-note">
        <p>The overview shows your apps, one step at a time. Every part at once can be filtered here.</p>
        <button class="btn" onClick={() => screen.get()?.act.toWhole()}>
          Show Every Part
        </button>
      </div>
    );
  const set = (next: SysFilters) => screen.get()?.act.setFilters(next);
  const check = (c: Choice, on: boolean) => {
    const off = new Set(filters[c.which]);
    for (const v of c.values) {
      if (on) off.delete(v);
      else off.add(v);
    }
    set({ ...filters, [c.which]: off });
  };
  const row = (c: Choice, depth: number): preact.JSX.Element[] => {
    const shown = c.values.filter((v) => !filters[c.which].has(v)).length;
    const open = opened.has(c.key);
    const turn = () => {
      if (!opened.delete(c.key)) opened.add(c.key);
      draw((n) => n + 1);
    };
    return [
      <label key={c.key} for={idOf(c)} class="row check-row" style={{ paddingLeft: `${4 + depth * 12}px` }}>
        <span class="tree-turn">
          {c.inside ? (
            <button
              type="button"
              class="turn"
              aria-label={`${open ? 'Fold' : 'Open'} ${c.title}`}
              aria-expanded={open}
              onClick={(e) => {
                e.preventDefault();
                turn();
              }}
            >
              <Icon name={open ? 'down' : 'right'} />
            </button>
          ) : null}
        </span>
        <CheckBox id={idOf(c)} checked={shown > 0} some={shown > 0 && shown < c.values.length} on={(on) => check(c, on)} />
        {c.icon ? (
          <span class={`kind-icon ic-${c.icon}`}>
            <Icon name={c.icon} />
          </span>
        ) : null}
        <span class="row-text">{c.title}</span>
        <span class="grow" />
        <span class="row-count">{c.count}</span>
      </label>,
      ...(open && c.inside ? c.inside.flatMap((x) => row(x, depth + 1)) : []),
    ];
  };
  const worked = model.links.filter((l) => l.confidence === 'inferred').length;
  return (
    <div class="side-checks">
      {sections.map(([title, choices]) =>
        choices.length ? (
          <div key={title} role="group" aria-label={title}>
            <h3>{title}</h3>
            {choices.flatMap((c) => row(c, 0))}
          </div>
        ) : null,
      )}
      <h3>Only</h3>
      <label class="row check-row" style={{ paddingLeft: '4px' }}>
        <span class="tree-turn" />
        <CheckBox checked={filters.onlyIssues} on={(onlyIssues) => set({ ...filters, onlyIssues })} />
        <span class="row-text">Parts with problems</span>
        <span class="grow" />
        <span class="row-count">{model.issues.length}</span>
      </label>
      <label class="row check-row" style={{ paddingLeft: '4px' }} title="Without the links that lay worked out from a name or a habit">
        <span class="tree-turn" />
        <CheckBox checked={filters.hideInferred} on={(hideInferred) => set({ ...filters, hideInferred })} />
        <span class="row-text">Links seen in the code</span>
        <span class="grow" />
        <span class="row-count">{model.links.length - worked}</span>
      </label>
      {filtered ? (
        <button class="btn side-reset" onClick={() => screen.get()?.act.resetFilters()}>
          Clear All Filters
        </button>
      ) : null}
    </div>
  );
}

export function CheckBox({ id, checked, some, off, on }: { id?: string; checked: boolean; some?: boolean; /** It cannot be changed now. */ off?: boolean; on: (checked: boolean) => void }) {
  return (
    <span class="check">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={off}
        ref={(el) => {
          if (el) el.indeterminate = !!some;
        }}
        onChange={(e) => on(e.currentTarget.checked)}
      />
      <span class="tick">{some ? <Icon name="minus" /> : <Icon name="check" />}</span>
    </span>
  );
}
