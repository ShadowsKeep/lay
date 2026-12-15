/**
 * Function pages: search for a function, then see its ripple. What it changes (field by field, with what
 * for), who else feels that, what it sends out and what it relies on. Every line comes from the scan;
 * where the scan knows nothing the page says so ("nothing in the scanned code", "decided at run time").
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { findFunctions, rippleFor, type Ripple, type Site } from '../../../src/system/ripple';
import type { SystemModel } from '../../../src/system/types';
import { EditorLink } from './bits';
import { howText, opText, valueText, wakeText, whyText } from './ripple-text';

export interface FunctionsPageProps {
  model: SystemModel;
  /** The function whose page is open. */
  selected?: string;
  onSelect: (id: string | undefined) => void;
  /** Open the field table of an object. */
  onOpenObject: (objectId: string) => void;
}

/** Node id to display name. */
export function nameMap(model: SystemModel): Map<string, string> {
  return new Map(model.nodes.map((n) => [n.id, n.name]));
}

/** A comma separated list of functions; each opens its page when `onOpen` is given. */
export function FnList({ ids, names, onOpen }: { ids: string[]; names: Map<string, string>; onOpen?: (id: string) => void }) {
  if (!ids.length) return <span class="sv-dim">-</span>;
  return (
    <>
      {ids.map((id, i) => (
        <span key={id}>
          {i ? ', ' : ''}
          {onOpen ? (
            <button class="sv-ref rp-fn" onClick={() => onOpen(id)} title={id}>
              {names.get(id) ?? id}
            </button>
          ) : (
            (names.get(id) ?? id)
          )}
        </span>
      ))}
    </>
  );
}

function Sites({ root, sites }: { root: string; sites: Site[] }) {
  if (!sites.length) return null;
  return (
    <span class="rp-sites">
      {sites.map((s) => (
        <span key={`${s.file}:${s.line}`} class="rp-site">
          <code class="sv-mono-s sv-dim">
            {s.file}:{s.line}
          </code>
          <EditorLink root={root} file={s.file} line={s.line} />
        </span>
      ))}
    </span>
  );
}

const MAX_LISTED = 50;

export function FunctionsPage({ model, selected, onSelect, onOpenObject }: FunctionsPageProps) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const names = useMemo(() => nameMap(model), [model]);

  useEffect(() => {
    if (!selected) input.current?.focus();
  }, [selected]);

  const found = useMemo(() => {
    if (q.trim()) return findFunctions(model, q, 5000);
    return model.nodes.filter((n) => n.kind === 'function').sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }, [model, q]);

  const onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable;
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (selected) onSelect(undefined);
      else input.current?.focus();
    }
  };

  const ripple = useMemo(() => (selected ? rippleFor(model, selected) : undefined), [model, selected]);

  if (selected) {
    return (
      <div class="sv-page" onKeyDown={onKeyDown}>
        <button class="sv-ref rp-back" onClick={() => onSelect(undefined)}>
          all functions
        </button>
        {ripple ? (
          <RippleView model={model} ripple={ripple} names={names} onSelect={onSelect} onOpenObject={onOpenObject} />
        ) : (
          <p class="sv-dim">This function is not in the scan any more. Re-scan, or pick another.</p>
        )}
      </div>
    );
  }

  const total = found.length;
  const shown = found.slice(0, MAX_LISTED);
  return (
    <div class="sv-page" onKeyDown={onKeyDown}>
      <h2 class="sv-page-h">Functions</h2>
      <p class="sv-dim sv-page-sub">Search by function, app, object or field name. Press / to search from anywhere on this page.</p>
      <input
        ref={input}
        class="rp-search"
        type="text"
        value={q}
        placeholder="function, app, object or field"
        aria-label="search functions"
        onInput={(e) => setQ((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQ('');
          else if (e.key === 'Enter' && shown[0]) onSelect(shown[0].id);
        }}
      />
      {shown.length ? (
        <ul class="rp-results">
          {shown.map((n) => {
            const r = rippleFor(model, n.id);
            return (
              <li key={n.id}>
                <button class="rp-pick" onClick={() => onSelect(n.id)} title={n.id}>
                  <span class="rp-name">{n.name}</span>
                  <span class="sv-dim rp-app">{r?.app?.name ?? ''}</span>
                  <span class="sv-dim rp-when">{r?.wake[0] ? wakeText(r.wake[0]) : ''}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p class="sv-dim">{q.trim() ? `No function, app, object or field matches "${q.trim()}".` : 'No functions found in this scan.'}</p>
      )}
      {total > shown.length ? (
        <p class="sv-dim">
          Showing {shown.length} of {total}. Type to narrow.
        </p>
      ) : null}
    </div>
  );
}

function RippleView({ model, ripple, names, onSelect, onOpenObject }: { model: SystemModel; ripple: Ripple; names: Map<string, string>; onSelect: (id: string) => void; onOpenObject: (id: string) => void }) {
  const { fn, app } = ripple;
  return (
    <div class="rp-page">
      <h2 class="sv-page-h">{fn.name}</h2>
      <div class="sv-dim rp-meta">
        {app ? <span>app: {app.name}</span> : null}
        {fn.file ? (
          <span>
            <code class="sv-mono-s">
              {fn.file}
              {fn.line ? `:${fn.line}` : ''}
            </code>
            <EditorLink root={model.root} file={fn.file} line={fn.line} />
          </span>
        ) : null}
      </div>
      <p class="rp-wake">
        <span class="sv-dim">wakes on: </span>
        {ripple.wake.length ? ripple.wake.map(wakeText).join('; ') : <span class="sv-dim">nothing in the scanned code (only code or the CRM itself can run it)</span>}
      </p>
      {!ripple.hasDetail ? <p class="rp-note">This scan has no field details. Re-scan to see them.</p> : null}

      <h3 class="rp-h">What it changes, and who feels it</h3>
      {ripple.changes.length ? (
        ripple.changes.map((c) => (
          <div class="rp-row" key={`${c.objectId}.${c.field ?? ''}`}>
            <div class="rp-head">
              <button class="sv-ref rp-obj" onClick={() => onOpenObject(c.objectId)} title="open the fields of this object">
                {c.object}
              </button>
              {c.field ? <span class="rp-field">.{c.field}</span> : <span class="sv-dim"> (no field named in the code)</span>}
              {valueText(c) ? <span class="rp-val">{valueText(c)}</span> : null}
              <span class="sv-dim rp-op">{opText(c)}</span>
            </div>
            <div class="sv-dim rp-why">for: {whyText(c.why)}</div>
            {c.others.length ? (
              <ul class="rp-others">
                {c.others.map((u) => (
                  <li key={u.fn}>
                    <span class="rp-how">{howText(u.how)}</span>
                    <FnList ids={[u.fn]} names={names} onOpen={u.fn === ripple.fn.id ? undefined : onSelect} />
                    {u.fn === ripple.fn.id ? <span class="sv-dim"> (itself)</span> : null}
                  </li>
                ))}
              </ul>
            ) : c.field ? (
              <div class="sv-dim rp-none">no other function in the scanned code uses it</div>
            ) : null}
            <Sites root={model.root} sites={c.sites} />
          </div>
        ))
      ) : (
        <p class="sv-dim">No record writes found in the scanned code.</p>
      )}
      {ripple.moreFields.map((m) => (
        <div class="rp-row" key={`more-${m.objectId}`}>
          <div class="rp-head">
            <button class="sv-ref rp-obj" onClick={() => onOpenObject(m.objectId)}>
              {m.object}
            </button>
            <span class="rp-val">more fields decided at run time</span>
            <span class="sv-dim rp-op">spread data or a computed key</span>
          </div>
          <Sites root={model.root} sites={m.sites} />
        </div>
      ))}

      <h3 class="rp-h">What it sends out</h3>
      {ripple.sends.length ? (
        ripple.sends.map((s) => (
          <div class="rp-row" key={`${s.to}|${s.method ?? ''}|${s.via.join('>')}`}>
            <div class="rp-head">
              <span class="rp-field">{s.name}</span>
              {s.method ? <span class="rp-val">{s.method}</span> : null}
              {s.via.length ? <span class="sv-dim rp-op">(through {s.via.join(', ')})</span> : null}
            </div>
            <Sites root={model.root} sites={s.site ? [s.site] : []} />
          </div>
        ))
      ) : (
        <p class="sv-dim">No outbound calls found in the scanned code.</p>
      )}

      <h3 class="rp-h">What it relies on, and where that comes from</h3>
      {ripple.relies.length ? (
        ripple.relies.map((r) => (
          <div class="rp-row" key={`${r.objectId}.${r.field ?? ''}`}>
            <div class="rp-head">
              <button class="sv-ref rp-obj" onClick={() => onOpenObject(r.objectId)} title="open the fields of this object">
                {r.object}
              </button>
              {r.field ? <span class="rp-field">.{r.field}</span> : <span class="sv-dim"> (no field named in the code)</span>}
              {r.field ? (
                <span class="sv-dim rp-op">
                  set by: {r.setBy.length ? <FnList ids={r.setBy} names={names} onOpen={onSelect} /> : 'nothing in the scanned code'}
                </span>
              ) : null}
            </div>
            <Sites root={model.root} sites={r.sites} />
          </div>
        ))
      ) : (
        <p class="sv-dim">No record reads found in the scanned code.</p>
      )}
      {ripple.notFollowed.length ? (
        <p class="rp-note">not followed: {ripple.notFollowed.join(', ')} (the scan could not follow {ripple.notFollowed.length === 1 ? 'this call' : 'these calls'}, so what {ripple.notFollowed.length === 1 ? 'it does' : 'they do'} is not shown)</p>
      ) : null}
      <p class="sv-dim rp-foot">Empty never means unused: a field may be set or read in the CRM itself.</p>
    </div>
  );
}
