/** Filters and view actions above the topology map. */
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { SystemModel } from '../../../src/system/types';
import { GlyphTag, tint } from './bits';
import { KNOWN_LINK_KINDS, KNOWN_NODE_KINDS, linkStyleOf, nodeStyleOf, presentKinds, toggled, type SysFilters } from './graph';

function Menu({ label, off, title, children }: { label: string; off: boolean; title: string; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [open]);
  return (
    <div
      class="sv-menu"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button class={`btn${off ? ' warn' : ''}`} title={title} aria-expanded={open} onClick={() => setOpen(!open)}>
        {label} ▾
      </button>
      {open ? <div class="sv-menu-pop">{children}</div> : null}
    </div>
  );
}

interface Option {
  value: string;
  count: number;
  label: ComponentChildren;
}

function CheckList({ options, off, onChange }: { options: Option[]; off: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  return (
    <>
      <div class="sv-menu-acts">
        <button class="btn btn-xs" onClick={() => onChange(new Set())}>
          all
        </button>
        <button class="btn btn-xs" onClick={() => onChange(new Set(options.map((o) => o.value)))}>
          none
        </button>
      </div>
      {options.map((o) => (
        <label class="chk sv-menu-row" key={o.value}>
          <input type="checkbox" checked={!off.has(o.value)} onChange={() => onChange(toggled(off, o.value))} />
          {o.label}
          <span class="sv-grow" />
          <span class="sv-count">{o.count}</span>
        </label>
      ))}
    </>
  );
}

export interface ToolbarProps {
  model: SystemModel;
  filters: SysFilters;
  setFilters: (next: SysFilters) => void;
  matchCount: number;
  onNextMatch: (step: 1 | -1) => void;
  filterRef: RefObject<HTMLInputElement | null>;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onAutoCollapse: () => void;
  onFit: () => void;
  onReload: () => void;
  onReset: () => void;
  loading: boolean;
  /** Back to the focus views (large models open there). */
  onOverview?: () => void;
}

function tally(values: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return m;
}

export function Toolbar(p: ToolbarProps) {
  const { model, filters, setFilters } = p;
  const nodeKinds = tally(model.nodes.map((n) => n.kind));
  const linkKinds = tally(model.links.map((l) => l.kind));
  const packNodes = tally(model.nodes.map((n) => n.pack));
  const packLinks = tally(model.links.map((l) => l.pack));
  // Applied packs, plus any pack name that appears on the graph.
  const packNames = [...new Set([...model.packs.filter((x) => x.applied).map((x) => x.name), ...packNodes.keys(), ...packLinks.keys()])]
    .filter(Boolean)
    .sort();
  const kinds = presentKinds([...nodeKinds.keys()], KNOWN_NODE_KINDS);
  const lkinds = presentKinds([...linkKinds.keys()], KNOWN_LINK_KINDS);
  const on = (all: string[], off: ReadonlySet<string>) => all.filter((x) => !off.has(x)).length;
  const inferred = model.links.filter((l) => l.confidence === 'inferred').length;
  const active =
    filters.packsOff.size + filters.nodeKindsOff.size + filters.linkKindsOff.size > 0 || filters.hideInferred || filters.onlyIssues || !!filters.text;

  return (
    <div class="sv-tools">
      <div class="sv-tools-row">
        {p.onOverview ? (
          <button class="btn" onClick={p.onOverview} title="apps and how they connect, one step at a time">
            ← overview
          </button>
        ) : null}
        <input
          ref={p.filterRef}
          class="inp sv-filter"
          type="text"
          spellcheck={false}
          placeholder="filter nodes  ( / )"
          title="highlight matching nodes (name, id, kind, file, attrs) · Enter: next match"
          value={filters.text}
          onInput={(e) => setFilters({ ...filters, text: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              p.onNextMatch(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              if (filters.text) setFilters({ ...filters, text: '' });
              else e.currentTarget.blur();
            }
          }}
        />
        {filters.text.trim() ? (
          <span class="sv-dim">
            {p.matchCount} match{p.matchCount === 1 ? '' : 'es'}
          </span>
        ) : null}
        <Menu label={`packs ${on(packNames, filters.packsOff)}/${packNames.length}`} off={filters.packsOff.size > 0} title="show / hide what each pack found">
          <CheckList
            options={packNames.map((n) => ({ value: n, count: (packNodes.get(n) ?? 0) + (packLinks.get(n) ?? 0), label: <span>{n}</span> }))}
            off={filters.packsOff}
            onChange={(packsOff) => setFilters({ ...filters, packsOff })}
          />
        </Menu>
        <Menu label={`nodes ${on(kinds, filters.nodeKindsOff)}/${kinds.length}`} off={filters.nodeKindsOff.size > 0} title="show / hide node kinds">
          <CheckList
            options={kinds.map((k) => ({
              value: k,
              count: nodeKinds.get(k) ?? 0,
              label: (
                <>
                  <GlyphTag styles={model.styles} kind={k} />
                  <span>{nodeStyleOf(model.styles, k).label}</span>
                </>
              ),
            }))}
            off={filters.nodeKindsOff}
            onChange={(nodeKindsOff) => setFilters({ ...filters, nodeKindsOff })}
          />
        </Menu>
        <label class="chk" title="hide links found by naming convention or heuristic">
          <input type="checkbox" checked={filters.hideInferred} onChange={(e) => setFilters({ ...filters, hideInferred: e.currentTarget.checked })} />
          hide inferred{inferred ? <span class="sv-dim"> ({inferred})</span> : null}
        </label>
        <label class="chk" title="keep only nodes with issues or failed checks (and their containers)">
          <input type="checkbox" checked={filters.onlyIssues} onChange={(e) => setFilters({ ...filters, onlyIssues: e.currentTarget.checked })} />
          only issues{model.issues.length ? <span class="sv-dim"> ({model.issues.length})</span> : null}
        </label>
        <span class="sep" />
        <button class="btn" onClick={p.onAutoCollapse} title="default expansion">
          auto
        </button>
        <button class="btn" onClick={p.onExpandAll} title="expand every box">
          expand
        </button>
        <button class="btn" onClick={p.onCollapseAll} title="collapse to the top level">
          collapse
        </button>
        <button class="btn" onClick={p.onFit} title="fit to view (f)">
          fit
        </button>
        <span class="sv-grow" />
        {active ? (
          <button class="btn warn" onClick={p.onReset} title="clear every filter">
            reset
          </button>
        ) : null}
        <button class="btn" onClick={p.onReload} disabled={p.loading} title="fetch /api/system again">
          {p.loading ? 'loading…' : 'reload'}
        </button>
      </div>
      {lkinds.length ? (
        <div class="sv-tools-row sv-links-row">
          <span class="sv-dim">links</span>
          <span class="sv-kinds" role="group" aria-label="link kinds">
            {lkinds.map((k) => {
              const enabled = !filters.linkKindsOff.has(k);
              const style = linkStyleOf(model.styles, k);
              return (
                <button
                  key={k}
                  class={`sv-kt${enabled ? ' sv-on' : ''}`}
                  aria-pressed={enabled}
                  title={`${enabled ? 'hide' : 'show'} ${k} links`}
                  onClick={() => setFilters({ ...filters, linkKindsOff: toggled(filters.linkKindsOff, k) })}
                >
                  <span class="sv-sw" style={{ background: tint(style.color) }} />
                  {style.label}
                  <span class="sv-count">{linkKinds.get(k)}</span>
                </button>
              );
            })}
          </span>
        </div>
      ) : null}
    </div>
  );
}
