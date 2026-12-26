/** One installed package with known problems: what they are, what fixes them, where the lockfiles have it, and putting it off for a while. */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ReportRow, SecurityAnswer } from '../../../src/security/types';
import { CodeBelow } from '../code/CodeBelow';
import { ErrorBox, Loading } from '../components/common';
import { Icon } from '../frame/icons';
import { useFocusBack } from '../frame/use';
import { packageTitle } from '../pages';
import { openPage } from '../state';
import { fmtNum } from '../util';
import { Badge, Messages, Rating } from './bits';
import { isComing, securityData, useForget, useSecurity } from './data';
import { onePress, useRead } from './read';
import { dayAfter, inSentence, packageAt, toneOf } from './view';

/** As long as most people put something off, counted from tomorrow. */
const DAYS = 29;

function SnoozeForm({ row, days, waits, onEnd }: { row: ReportRow; days: SecurityAnswer['days']; waits: boolean; onEnd: () => void }) {
  const [until, setUntil] = useState(() => dayAfter(days.first, DAYS));
  const [reason, setReason] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const why = useRef<HTMLInputElement>(null);
  /** Only what was known when this was opened is put aside. */
  const read = useRead((answer) => packageAt(answer, row.key)?.row?.mark);
  useFocusBack(form);
  useLayoutEffect(() => why.current?.focus(), []);
  // a form whose package goes away does not come back by itself
  useEffect(() => onEnd, []);
  const send = async (e: Event) => {
    e.preventDefault();
    if (await read.press('snooze', (mark) => ({ row: row.key, mark, until, reason: reason.trim() }))) onEnd();
  };
  return (
    <form
      ref={form}
      class="sec-ask"
      aria-labelledby="sec-snooze-title"
      onSubmit={send}
      onKeyDownCapture={onePress}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onEnd();
      }}
    >
      <h2 id="sec-snooze-title">Snooze {row.package}</h2>
      <p>What is known now is put aside until the day you choose. Something new about this package comes up at once.</p>
      <label>
        Until
        <input type="date" value={until} min={days.first} max={days.last} required onInput={(e) => setUntil(e.currentTarget.value)} />
      </label>
      <label>
        Reason
        <input type="text" value={reason} maxLength={500} required autocomplete="off" ref={why} onInput={(e) => setReason(e.currentTarget.value)} />
      </label>
      <div class="sec-ask-buttons" onClickCapture={onePress}>
        <button class="primary" type="submit" disabled={waits || !until || !reason.trim()}>
          Snooze
        </button>
        <button class="second" type="button" onClick={onEnd}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const Outside = ({ href, text }: { href: string; text: string }) => (
  <a class="text-link" href={href} target="_blank" rel="noopener noreferrer">
    {text}
  </a>
);

export function PackagePage({ id }: { id: string }) {
  const data = useSecurity();
  useForget(id);
  const [snoozing, setSnoozing] = useState(false);
  const [site, setSite] = useState<{ file: string; line: number }>();
  const { answer, error, waits } = data;
  if (!answer) return error ? <ErrorBox error={error} what="security check" /> : <Loading text="Reading the lockfiles…" />;

  const found = packageAt(answer, id);
  const { row, snooze, group, gone = [] } = found ?? {};
  const known = new Set(row?.ids.map((i) => i.id));
  const others = row?.numbers.filter((n) => !known.has(n)) ?? [];
  const off = !answer.canChange || !!waits;
  return (
    <div class="page-list">
      <header class="page-h">
        <span>{group ? inSentence(group) : snooze ? inSentence(answer.snoozed.title) : gone.length ? inSentence(answer.gone.title) : ''}</span>
        <span class="grow" />
        {snooze ? (
          <button class="btn" disabled={off} onClick={() => void securityData.press('unsnooze', { row: id })}>
            End Snooze
          </button>
        ) : row && !row.malware ? (
          <button class="btn" disabled={off} aria-expanded={snoozing} title={answer.canChange ? undefined : 'The buttons are off'} onClick={() => setSnoozing(!snoozing)}>
            Snooze...
          </button>
        ) : null}
      </header>
      <div class="with-code below">
        <div class="sec-page list">
          <Messages data={data} row={id} />
          <h1>
            {row ? (
              <>
                {row.package} <span class="dim">{row.version}</span> <Badge text={row.badge} />
              </>
            ) : (
              packageTitle(id)
            )}
          </h1>
          {row ? (
            <>
              <p>
                <Rating word={row.head.severity} tone={toneOf(row.severity)} />, {row.head.fix}
              </p>
              {snooze ? <p>Snoozed {snooze.text}</p> : null}
              {snoozing && !snooze ? <SnoozeForm row={row} days={answer.days} waits={off || isComing(data)} onEnd={() => setSnoozing(false)} /> : null}
              {/* the first line is about the worst problem, which is the first of the list below */}
              {row.lines.slice(1).map((line) => (
                <p key={line}>{line}</p>
              ))}
              <section>
                <h2>
                  Known problems <span class="row-count">{fmtNum(row.ids.length)}</span>
                </h2>
                <ul class="sec-known">
                  {row.ids.map((i) => (
                    <li key={i.id}>
                      <Rating word={i.rating} tone={toneOf(i.severity)} />
                      <span>
                        {i.title} <Outside href={i.url} text={i.id} />
                      </span>
                    </li>
                  ))}
                </ul>
                {others.length ? <p class="dim">Also known as {others.join(', ')}</p> : null}
              </section>
              <section>
                <h2>
                  In your lockfiles <span class="row-count">{fmtNum(row.sites.length)}</span>
                </h2>
                <ul class="rows">
                  {row.sites.map((s) => {
                    const text = `${s.file}:${s.line}`;
                    const on = site?.file === s.file && site.line === s.line;
                    return (
                      <li key={text}>
                        <button class={`row${on ? ' on' : ''}`} aria-expanded={on} onClick={() => setSite(on ? undefined : s)}>
                          <Icon name="file" />
                          <span class="row-text">{text}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
              <p class="dim sec-later">Where your code uses this is not worked out yet.</p>
            </>
          ) : null}
          {gone.length ? (
            <section>
              {row ? <h2>{inSentence(answer.gone.title)}</h2> : null}
              {gone.map((g) => (
                <p key={`${g.why} ${g.at}`}>
                  {g.package} {g.versions.join(', ')}: {g.text} <span class="dim">({g.numbers.join(', ')})</span>
                </p>
              ))}
            </section>
          ) : null}
          {found ? null : (
            <p>
              {answer.ran ? 'Nothing is known about it now, or it is not installed any more.' : answer.first.join(' ')}{' '}
              <button class="text-link" onClick={() => openPage({ kind: 'security' })}>
                Show the Overview
              </button>
            </p>
          )}
        </div>
        {site ? <CodeBelow of={`${site.file}:${site.line}`} sites={[site]} onClose={() => setSite(undefined)} /> : null}
      </div>
    </div>
  );
}
