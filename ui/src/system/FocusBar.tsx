/** The one toolbar row of the focus views: back, where you are, find, and the way to the full map. */
import type { RefObject } from 'preact';
import { useState } from 'preact/hooks';
import { GlyphTag } from './bits';
import { placeString, placeTitle, search, type Facts, type Place } from './focus';

export interface FocusBarProps {
  facts: Facts;
  trail: Place[];
  /** Go to the i-th step of the trail. */
  onStep: (i: number) => void;
  onOpen: (id: string) => void;
  onFit: () => void;
  onFullMap: () => void;
  onReload: () => void;
  loading: boolean;
  findRef: RefObject<HTMLInputElement | null>;
}

export function FocusBar({ facts, trail, onStep, onOpen, onFit, onFullMap, onReload, loading, findRef }: FocusBarProps) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const hits = search(facts, query);
  const pick = (id: string) => {
    setQuery('');
    findRef.current?.blur();
    onOpen(id);
  };
  return (
    <div class="sv-tools sv-focusbar">
      <div class="sv-tools-row">
        <button class="btn" disabled={trail.length < 2} onClick={() => onStep(trail.length - 2)} title="back (Esc)">
          ← back
        </button>
        <nav class="sv-trail" aria-label="where you are">
          {trail.map((p, i) => (
            <span key={`${i}:${placeString(p) ?? ''}`}>
              {i ? <span class="sv-crumb-sep">›</span> : null}
              {i === trail.length - 1 ? (
                <b aria-current="page">{placeTitle(facts, p)}</b>
              ) : (
                <button class="sv-crumb" onClick={() => onStep(i)}>
                  {placeTitle(facts, p)}
                </button>
              )}
            </span>
          ))}
        </nav>
        <span class="sv-grow" />
        <div class="sv-find">
          <input
            ref={findRef}
            class="inp sv-filter"
            type="text"
            spellcheck={false}
            placeholder="find an app, record…  ( / )"
            title="open an app, record, route or function by name"
            value={query}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              setAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hits[at]) {
                e.preventDefault();
                pick(hits[at].id);
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setAt((n) => (hits.length ? (n + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length : 0));
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (query) setQuery('');
                else e.currentTarget.blur();
              }
            }}
          />
          {query.trim() ? (
            <div class="sv-hits" role="listbox">
              {hits.map((h, i) => (
                <button key={h.id} class={`sv-hit${i === at ? ' sv-on' : ''}`} role="option" aria-selected={i === at} onClick={() => pick(h.id)}>
                  <GlyphTag styles={facts.model.styles} kind={h.kind} />
                  <span class="sv-hit-name">{h.title}</span>
                  <span class="sv-dim">{h.sub}</span>
                </button>
              ))}
              {!hits.length ? <div class="sv-none sv-pad">nothing with that name</div> : null}
            </div>
          ) : null}
        </div>
        <button class="btn" onClick={onFit} title="fit to view (f)">
          fit
        </button>
        <button class="btn" onClick={onFullMap} title="every node and link at once, with filters">
          full map
        </button>
        <button class="btn" onClick={onReload} disabled={loading} title="fetch /api/system again">
          {loading ? 'loading…' : 'reload'}
        </button>
      </div>
    </div>
  );
}
