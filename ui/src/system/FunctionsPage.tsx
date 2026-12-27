/**
 * Function and route pages: search for one, then see its ripple as a diagram. What starts it, what it
 * reads and changes, what it sets off and sends out, and who else feels that. Every box comes from the
 * scan; where the scan knows nothing the page says so ("nothing in the code", "decided at run time").
 * A click on a box lights up what leads to it and what it leads to, and shows its values, comments and code
 * lines; a double click opens its own page. The same facts are under "Show as a list" for reading without the diagram.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { findFunctions, rippleFor, subjects, type ChangeRow, type RelyRow, type Ripple, type Site, type Use, type WakeRow } from '../../../src/system/ripple';
import type { SystemModel, SystemNode } from '../../../src/system/types';
import { drawing } from '../map/handle';
import { many } from '../util';
import { EditorLink } from './bits';
import { Canvas } from './Canvas';
import { sceneView } from './focus';
import { pathOf } from './graph';
import { rippleLayout } from './ripple-layout';
import { opensTo, rippleScene, type Action } from './ripple-scene';
import { howText, opText, valueText, wakeText, whyText } from './ripple-text';

export interface FunctionsPageProps {
  model: SystemModel;
  /** The function or route whose page is open. */
  selected?: string;
  /** It comes late, and the person went somewhere else meanwhile: the focus stays there. */
  quiet?: boolean;
  onSelect: (id: string | undefined) => void;
  /** Back to the page this one was reached from. */
  onBack?: () => void;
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

/** The links above a page about one part. */
export function PageNav({ onBack, onAll }: { onBack?: () => void; onAll: () => void }) {
  return (
    <div class="rp-nav">
      {onBack ? (
        <button class="sv-ref rp-back" onClick={onBack}>
          Back
        </button>
      ) : null}
      <button class="sv-ref rp-back" onClick={onAll}>
        All functions
      </button>
    </div>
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

/** "GET /a" sorts by its path, then its method. */
const routeKey = (n: SystemNode) => {
  const gap = n.name.indexOf(' ');
  return `${n.name.slice(gap + 1)} ${n.name.slice(0, gap)}`;
};
/** "job-2" before "job-10". */
const compare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

export function FunctionsPage({ model, selected, quiet, onSelect, onBack, onOpenObject }: FunctionsPageProps) {
  const [q, setText] = useState('');
  /** The row that the arrow keys are at. */
  const [at, setAt] = useState(-1);
  const setQ = (text: string) => {
    setText(text);
    setAt(-1);
  };
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => list.current?.querySelector('.rp-pick.on')?.scrollIntoView({ block: 'nearest' }), [at]);
  const names = useMemo(() => nameMap(model), [model]);

  useLayoutEffect(() => {
    if (!selected && !quiet) input.current?.focus();
  }, [selected]);

  const found = useMemo(() => {
    if (q.trim()) return findFunctions(model, q, 5000);
    const route = (n: SystemNode) => Number(n.kind === 'endpoint');
    return subjects(model).sort((a, b) => route(a) - route(b) || (a.kind === 'endpoint' ? compare(routeKey(a), routeKey(b)) : compare(a.name, b.name)));
  }, [model, q]);

  const ripple = useMemo(() => (selected ? rippleFor(model, selected) : undefined), [model, selected]);

  if (selected) {
    return ripple ? (
      // keyed: scroll, the open lists and the panel start fresh on every page
      <RipplePage key={selected} model={model} ripple={ripple} names={names} quiet={quiet} onSelect={onSelect} onBack={onBack} onOpenObject={onOpenObject} />
    ) : (
      <div class="sv-page">
        <PageNav onBack={onBack} onAll={() => onSelect(undefined)} />
        <p class="sv-dim">This function is not in the scan any more. Scan again, or pick another.</p>
      </div>
    );
  }

  const groups = [
    { key: 'functions', title: 'Functions', all: found.filter((n) => n.kind !== 'endpoint') },
    { key: 'routes', title: 'Routes', all: found.filter((n) => n.kind === 'endpoint') },
  ].filter((g) => g.all.length);
  // the best match's group goes first, so it is the top row and what Enter opens
  if (q.trim() && found[0]?.kind === 'endpoint') groups.reverse();
  const rows = groups.flatMap((g) => g.all.slice(0, MAX_LISTED));
  return (
    <div class="sv-page" ref={list}>
      <h1 class="sv-page-h">Functions and routes</h1>
      <p class="sv-dim sv-page-sub">Search by function, route path, app, object or field name.</p>
      <input
        ref={input}
        class="rp-search"
        type="text"
        value={q}
        placeholder="function, route, app, object or field"
        aria-label="search functions and routes"
        onInput={(e) => setQ((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQ('');
          else if (e.key === 'Enter' && rows.length) onSelect(rows[Math.max(at, 0)].id);
          else if (e.key === 'ArrowDown') setAt(Math.min(at + 1, rows.length - 1));
          else if (e.key === 'ArrowUp') setAt(Math.max(at - 1, 0));
          else return;
          e.preventDefault();
        }}
      />
      {groups.map((g) => (
        <div key={g.key} class="rp-group">
          {groups.length > 1 ? <h3 class="rp-h">{g.title}</h3> : null}
          <ul class="rp-results">
            {g.all.slice(0, MAX_LISTED).map((n) => {
              const r = rippleFor(model, n.id);
              return (
                <li key={n.id}>
                  <button class={`rp-pick${rows[at] === n ? ' on' : ''}`} onClick={() => onSelect(n.id)} title={n.id}>
                    <span class="rp-name">{n.name}</span>
                    <span class="sv-dim rp-app">{r?.app?.name ?? ''}</span>
                    <span class="sv-dim rp-when">{r?.wake[0] ? wakeText(r.wake[0]) : ''}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {g.all.length > MAX_LISTED ? (
            <p class="sv-dim">
              Showing {MAX_LISTED} of {g.all.length}. Type to narrow.
            </p>
          ) : null}
        </div>
      ))}
      {groups.length ? null : <p class="sv-dim">{q.trim() ? `No function, route, app, object or field matches "${q.trim()}".` : 'No functions or routes found in this scan.'}</p>}
    </div>
  );
}

interface RowProps {
  model: SystemModel;
  ripple: Ripple;
  names: Map<string, string>;
  onSelect: (id: string) => void;
  onOpenObject: (id: string) => void;
}

const NOT_READ = 'fields, values and comments are not read for this code';

function ObjectButton({ id, name, onOpen }: { id: string; name: string; onOpen: (id: string) => void }) {
  return (
    <button class="sv-ref rp-obj" onClick={() => onOpen(id)} title="open the fields of this object">
      {name}
    </button>
  );
}

function FieldName({ field, unread }: { field?: string; unread: boolean }) {
  if (field) return <span class="rp-field">.{field}</span>;
  return <span class="sv-dim">{unread ? ' (whole record)' : ' (no field named in the code)'}</span>;
}

function UseList({ uses, self, names, onSelect }: { uses: Use[]; self: string; names: Map<string, string>; onSelect: (id: string) => void }) {
  return (
    <ul class="rp-others">
      {uses.map((u) => (
        <li key={u.fn}>
          <span class="rp-how">{howText(u.how)}</span>
          <FnList ids={[u.fn]} names={names} onOpen={u.fn === self ? undefined : onSelect} />
          {u.fn === self ? <span class="sv-dim"> (itself)</span> : null}
        </li>
      ))}
    </ul>
  );
}

function ChangeView({ c, model, ripple, names, onSelect, onOpenObject }: RowProps & { c: ChangeRow }) {
  const unread = !c.why.length && ripple.undetailed.includes(c.objectId);
  const whole = ripple.sameRecord.some((s) => s.objectId === c.objectId);
  return (
    <div class="rp-row">
      <div class="rp-head">
        <ObjectButton id={c.objectId} name={c.object} onOpen={onOpenObject} />
        <FieldName field={c.field} unread={unread} />
        {valueText(c) ? <span class="rp-val">{valueText(c)}</span> : null}
        <span class="sv-dim rp-op">{opText(c)}</span>
      </div>
      <div class="sv-dim rp-why">{unread ? NOT_READ : `for: ${whyText(c.why)}`}</div>
      {c.others.length ? (
        <UseList uses={c.others} self={ripple.fn.id} names={names} onSelect={onSelect} />
      ) : c.field ? (
        <div class="sv-dim rp-none">
          {whole ? 'no other use of this field was found; the same-record list has others that may be affected' : 'no other function or route in the scanned code uses it'}
        </div>
      ) : null}
      <Sites root={model.root} sites={c.sites} />
    </div>
  );
}

function RelyView({ r, model, ripple, names, onSelect, onOpenObject }: RowProps & { r: RelyRow }) {
  return (
    <div class="rp-row">
      <div class="rp-head">
        <ObjectButton id={r.objectId} name={r.object} onOpen={onOpenObject} />
        <FieldName field={r.field} unread={ripple.undetailed.includes(r.objectId)} />
        <span class="sv-dim rp-op">
          {r.field ? 'set by: ' : 'written by: '}
          {r.setBy.length ? <FnList ids={r.setBy} names={names} onOpen={onSelect} /> : 'nothing in the scanned code'}
          {r.alsoWrittenBy ? (
            <>
              ; fields not known for: <FnList ids={r.alsoWrittenBy} names={names} onOpen={onSelect} />
            </>
          ) : null}
        </span>
      </div>
      <Sites root={model.root} sites={r.sites} />
    </div>
  );
}

function RipplePage(props: RowProps & { quiet?: boolean; onBack?: () => void; onSelect: (id: string | undefined) => void }) {
  const { model, ripple, names, quiet, onSelect, onOpenObject, onBack } = props;
  const { fn, app } = ripple;
  const page = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  /** The box that is picked. */
  const [sel, setSel] = useState<string | undefined>(undefined);
  const [fitToken, setFitToken] = useState(0);
  useEffect(() => {
    if (!quiet) page.current?.focus({ preventScroll: true });
  }, []);

  const { scene, actions } = useMemo(() => rippleScene(model, ripple, open), [model, ripple, open]);
  const view = useMemo(() => sceneView(scene), [scene]);
  const layout = useMemo(() => rippleLayout(scene, view), [scene, view]);
  const picked = sel === undefined ? undefined : actions.get(sel);
  const path = useMemo(() => (sel === undefined || !actions.has(sel) ? undefined : pathOf(view, sel)), [view, actions, sel]);
  useLayoutEffect(() => {
    drawing.fit = () => setFitToken((n) => n + 1);
    return () => {
      drawing.fit = undefined;
    };
  }, []);

  /** How far the page was scrolled when a box was picked, and what is left free at its end to keep that. */
  const scrolled = useRef(0);
  const rest = useRef<HTMLDivElement>(null);
  const choose = (id: string | undefined) => {
    scrolled.current = page.current?.scrollTop ?? 0;
    setSel(id);
  };
  // A shorter panel makes the page shorter, and the browser moves it: the second click of a double click would come down
  // on another box. The page keeps its place.
  useLayoutEffect(() => {
    const [el, end] = [page.current, rest.current];
    if (!el || !end) return;
    end.style.height = '0';
    const long = end.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop + Number.parseFloat(getComputedStyle(el).paddingBottom);
    end.style.height = `${Math.max(0, scrolled.current ? scrolled.current + el.clientHeight - long : 0)}px`;
    if (el.scrollTop !== scrolled.current) el.scrollTop = scrolled.current;
  }, [sel]);

  // the panel takes the focus with it when it goes: put it back, so Escape still works
  const closePanel = () => {
    if (document.activeElement?.closest('.rp-picked')) page.current?.focus({ preventScroll: true });
    choose(undefined);
  };
  // its list was folded, or a new scan does not have it any more
  useLayoutEffect(() => {
    if (sel !== undefined && !actions.has(sel)) closePanel();
  }, [actions]);

  /** Shows the rest of a long list, or hides it again. */
  const turn = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    setOpen(next);
  };
  /** One click. "+ 4 more" is no part, but a way to see four. */
  const pick = (id: string | undefined) => {
    const action = id === undefined ? undefined : actions.get(id);
    if (action?.type === 'more') turn(action.key);
    else choose(action && id);
  };
  const openBox = (id: string) => {
    const action = actions.get(id);
    if (action?.type === 'more') return turn(action.key);
    const to = opensTo(action, fn.id);
    if (to) (to.page === 'function' ? onSelect : onOpenObject)(to.id);
  };
  const box = path && scene.boxes.find((b) => b.id === sel);

  const rows: RowProps = { model, ripple, names, onSelect, onOpenObject };
  const twentyRescan = !ripple.hasDetail && fn.pack === 'twenty';

  return (
    <div
      class="sv-page rp-one"
      tabIndex={-1}
      ref={page}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (sel !== undefined) closePanel();
        else if (onBack) onBack();
        else onSelect(undefined);
      }}
    >
      <PageNav onBack={onBack} onAll={() => onSelect(undefined)} />
      <h1 class="sv-page-h">{fn.name}</h1>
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

      <div class="rp-diagram" style={{ '--drawing': `${layout.height + 64}px` }}>
        <Canvas
          page
          label={`what ${fn.name} starts from, changes and affects`}
          view={view}
          styles={model.styles}
          highlight={path}
          textActive={false}
          fitToken={fitToken}
          columns={() => layout}
          onSelect={(s) => pick(s?.type === 'node' ? s.id : undefined)}
          onStep={choose}
          onOpen={openBox}
          onToggle={() => {}}
          onEdge={() => true}
        />
      </div>

      <p class="sr" role="status">
        {box ? `${box.title}, ${box.sub}. ${many(path.before, 'box', 'boxes')} before it, ${path.after} after it.` : ''}
      </p>
      {picked && picked.type !== 'more' ? (
        <Picked {...rows} action={picked} onClose={closePanel} />
      ) : (
        <p class="sv-dim rp-hint">Click a box to light up what comes before and after it. Double-click a function, route or record to open it.</p>
      )}

      {ripple.undetailed.length ? (
        <p class="rp-note">
          Fields, values and comments are not read for some of this code, so those records are matched as a whole.{twentyRescan ? ' Scan again to see them.' : ''}
        </p>
      ) : null}
      {ripple.notFollowed.length ? (
        <p class="rp-note">not followed: {ripple.notFollowed.join(', ')} (the scan could not follow {ripple.notFollowed.length === 1 ? 'this call' : 'these calls'}, so what {ripple.notFollowed.length === 1 ? 'it does' : 'they do'} is not shown)</p>
      ) : null}
      <p class="sv-dim rp-foot">Empty never means unused: a field may be set or read in the CRM or the database itself.</p>

      <details class="rp-list">
        <summary>Show as a list</summary>
        <RippleList {...rows} />
      </details>
      <div ref={rest} />
    </div>
  );
}

function SameList({ uses, self, names, onSelect }: { uses: Use[]; self: string; names: Map<string, string>; onSelect: (id: string) => void }) {
  return (
    <>
      <p class="sv-dim">These use the same record, or may be started when it is saved. Which fields overlap is not known.</p>
      <UseList uses={uses} self={self} names={names} onSelect={onSelect} />
    </>
  );
}

/** What the clicked box stands for. */
function Picked(props: RowProps & { action: Action; onClose: () => void }) {
  const { model, ripple, names, onSelect, onOpenObject, action, onClose } = props;
  const id = action.type === 'record' || action.type === 'same' ? action.objectId : action.type === 'info' || action.type === 'open' ? action.id : '';
  const name = names.get(id);
  const same = ripple.sameRecord.find((s) => s.objectId === id)?.uses;
  const another = action.type === 'open' && id !== ripple.fn.id;
  let body = null;
  if (action.type === 'record' && action.side === 'change') {
    body = (
      <>
        {ripple.changes.filter((c) => c.objectId === id).map((c) => (
          <ChangeView key={c.field ?? ''} c={c} {...props} />
        ))}
        {same ? <SameList uses={same} self={ripple.fn.id} names={names} onSelect={onSelect} /> : null}
      </>
    );
  } else if (action.type === 'record' && action.side === 'read') {
    body = ripple.relies.filter((r) => r.objectId === id).map((r) => <RelyView key={r.field ?? ''} r={r} {...props} />);
  } else if (action.type === 'record') {
    body = (
      <p>
        <span class="sv-dim">changed by: </span>
        <FnList ids={ripple.setsOff.filter((s) => s.changes.some((c) => c.objectId === id)).map((s) => s.fn)} names={names} onOpen={onSelect} />
      </p>
    );
  } else if (action.type === 'same') {
    body = <SameList uses={same ?? []} self={ripple.fn.id} names={names} onSelect={onSelect} />;
  } else if (!another) {
    // a box brings the lines of its own link; the subject's box has the place it is declared
    const sites = (action.type === 'info' ? action.sites : undefined) ?? (id === ripple.fn.id && ripple.fn.file ? [{ file: ripple.fn.file, line: ripple.fn.line ?? 1 }] : []);
    body = sites.length ? <Sites root={model.root} sites={sites} /> : <p class="sv-dim">No code line for this in the scan.</p>;
  }
  return (
    <section class="rp-picked" aria-label="What is picked">
      <div class="rp-head">
        {action.type === 'record' || action.type === 'same' ? <ObjectButton id={id} name={`fields of ${name ?? id}`} onOpen={onOpenObject} /> : <span class="rp-field">{(action.type === 'info' ? action.title : undefined) ?? name}</span>}
        {/* for a finger, and for a person who does not know of the double click */}
        {another ? (
          <button class="btn" aria-label={`Open ${name ?? id}`} onClick={() => onSelect(id)}>
            Open
          </button>
        ) : null}
        <button class="sv-ref rp-close" onClick={onClose}>
          Close
        </button>
      </div>
      {body}
    </section>
  );
}

const STARTED: Partial<Record<WakeRow['kind'], string>> = { sent: 'sent by', call: 'called by', route: 'a call to' };

function RippleList(props: RowProps) {
  const { model, ripple, names, onSelect, onOpenObject } = props;
  const kinds = new Map(model.nodes.map((n) => [n.id, n.kind]));
  const hasPage = (id: string) => kinds.get(id) === 'function' || kinds.get(id) === 'endpoint';
  return (
    <div class="rp-page">
      <p class="rp-wake">
        <span class="sv-dim">started by: </span>
        {ripple.wake.length ? null : <span class="sv-dim">{ripple.fn.kind === 'endpoint' ? 'a web request' : 'nothing in the scanned code'}</span>}
      </p>
      {ripple.wake.map((w, i) => (
        <div class="rp-row" key={i}>
          <div class="rp-head">
            {w.from && hasPage(w.from) ? (
              <span>
                <span class="sv-dim">{STARTED[w.kind]} </span>
                <FnList ids={[w.from]} names={names} onOpen={onSelect} />
              </span>
            ) : (
              <span>{wakeText(w)}</span>
            )}
          </div>
          <Sites root={model.root} sites={w.sites ?? []} />
        </div>
      ))}

      <h3 class="rp-h">What it changes, and who feels it</h3>
      {ripple.changes.length ? (
        ripple.changes.map((c) => <ChangeView key={`${c.objectId}.${c.field ?? ''}`} c={c} {...props} />)
      ) : (
        <p class="sv-dim">No record writes found in the scanned code.</p>
      )}
      {ripple.moreFields.map((m) => (
        <div class="rp-row" key={`more-${m.objectId}`}>
          <div class="rp-head">
            <ObjectButton id={m.objectId} name={m.object} onOpen={onOpenObject} />
            <span class="rp-val">more fields decided at run time</span>
            <span class="sv-dim rp-op">spread data or a computed key</span>
          </div>
          <Sites root={model.root} sites={m.sites} />
        </div>
      ))}
      {ripple.sameRecord.map((s) => (
        <div class="rp-row" key={`same-${s.objectId}`}>
          <div class="rp-head">
            <ObjectButton id={s.objectId} name={s.object} onOpen={onOpenObject} />
            <span class="sv-dim rp-op">same record, fields not known</span>
          </div>
          <UseList uses={s.uses} self={ripple.fn.id} names={names} onSelect={onSelect} />
        </div>
      ))}

      {ripple.setsOff.length ? (
        <>
          <h3 class="rp-h">What it sets off</h3>
          {ripple.setsOff.map((s) => (
            <div class="rp-row" key={s.fn}>
              <div class="rp-head">
                <FnList ids={[s.fn]} names={names} onOpen={onSelect} />
                <span class="sv-dim rp-op">
                  {s.how}
                  {s.more ? ', goes further' : ''}
                </span>
              </div>
              {s.changes.length ? <div class="sv-dim rp-why">changes: {s.changes.map((c) => c.object).join(', ')}</div> : null}
              {s.sends.length ? <div class="sv-dim rp-why">calls: {s.sends.join(', ')}</div> : null}
            </div>
          ))}
        </>
      ) : null}

      <h3 class="rp-h">What it sends out</h3>
      {ripple.sends.length ? (
        ripple.sends.map((s) => (
          <div class="rp-row" key={`${s.to}|${s.method ?? ''}|${s.via.join('>')}`}>
            <div class="rp-head">
              {hasPage(s.to) ? (
                <FnList ids={[s.to]} names={names} onOpen={onSelect} />
              ) : (
                <span class="rp-field">{s.name}</span>
              )}
              {s.method ? <span class="rp-val">{s.method}</span> : null}
              {s.via.length ? <span class="sv-dim rp-op">(through {s.via.join(', ')})</span> : null}
            </div>
            <Sites root={model.root} sites={s.sites} />
          </div>
        ))
      ) : (
        <p class="sv-dim">No outbound calls found in the scanned code.</p>
      )}
      {ripple.shows.map((s) => (
        <div class="rp-row" key={s.to}>
          <div class="rp-head">
            <span class="sv-dim">shows</span>
            <span class="rp-field">{s.name}</span>
          </div>
          <Sites root={model.root} sites={s.sites} />
        </div>
      ))}

      <h3 class="rp-h">What it relies on, and where that comes from</h3>
      {ripple.relies.length ? (
        ripple.relies.map((r) => <RelyView key={`${r.objectId}.${r.field ?? ''}`} r={r} {...props} />)
      ) : (
        <p class="sv-dim">No record reads found in the scanned code.</p>
      )}
    </div>
  );
}
