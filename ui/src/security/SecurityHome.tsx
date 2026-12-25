/** The overview of Security: what was asked and found, what was not checked and why, the question before anything is sent, and the switches. */
import { useReducer, useRef, useState } from 'preact/hooks';
import type { Offer, SecurityAnswer } from '../../../src/security/types';
import { ErrorBox, Loading } from '../components/common';
import { Icon } from '../frame/icons';
import { onListKey } from '../frame/use';
import { openPage } from '../state';
import { CheckBox } from '../system/MapShown';
import { fmtNum } from '../util';
import { Badge, Messages, Rating } from './bits';
import { isComing, securityData, useForget, useSecurity } from './data';
import { onePress, useRead, type Read } from './read';
import { firstNames, inSentence, sideLists, type SideList } from './view';

/** Of the names under one reason. */
const FIRST = 10;

const Title = ({ text, count }: { text: string; count?: number }) => (
  <h2>
    {text}
    {count === undefined ? null : <span class="row-count"> {fmtNum(count)}</span>}
  </h2>
);

function Question({ offer, read, waits, yes }: { offer: Offer; read: Read; waits: boolean; yes: preact.RefObject<HTMLButtonElement | null> }) {
  return (
    <section class="sec-ask" aria-labelledby="sec-ask-title" onKeyDownCapture={onePress}>
      <h2 id="sec-ask-title">{offer.title}</h2>
      {offer.lines.map((line, i) => (
        <p key={i} class={line ? undefined : 'gap'}>
          {line}
        </p>
      ))}
      <div class="sec-ask-buttons" onClickCapture={onePress}>
        <button ref={yes} class="primary" disabled={waits} onClick={() => void read.press('check', (mark) => ({ yes: mark }))}>
          {offer.button}
        </button>
        {offer.no ? (
          <button class="second" disabled={waits} onClick={() => void read.press('settings', () => ({ daily: false }))}>
            {offer.no}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** One row for each package and version, with the first line about it. What was put off or is gone has a longer text instead. */
function Found({ list, lines }: { list: SideList; lines?: ReadonlyMap<string, string> }) {
  return (
    <section>
      <Title text={list.title} count={list.rows.length} />
      <ul class="rows sec-rows">
        {list.rows.map((row, i) => (
          <li key={`${row.key} ${i}`}>
            <button class="row" title={`${row.name} ${row.version}`} onClick={() => openPage({ kind: 'security', ...(row.key && { id: row.key }) })}>
              {row.severity ? <Rating word={row.severity} tone={row.tone} /> : <span />}
              <span class="row-text">
                <strong>{row.name}</strong> <span class="dim">{row.version}</span> <Badge text={row.badge} />
              </span>
              <span class={`row-text${lines ? '' : ' wide'}`} title={row.text}>
                {row.text}
              </span>
              {lines ? <span class="row-text dim">{lines.get(row.key ?? '')}</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Missing({ title, names }: { title: string; names: readonly string[] }) {
  const [all, setAll] = useState(false);
  const { shown, more } = all ? { shown: names, more: 0 } : firstNames(names, FIRST);
  return (
    <li>
      <span class="sec-missing-title">{title}</span>
      <span class="dim">
        {shown.join(', ')}{' '}
        {more ? (
          <button class="text-link" onClick={() => setAll(true)}>
            and {fmtNum(more)} more
          </button>
        ) : null}
      </span>
    </li>
  );
}

function Switch({ text, about, checked, off, on }: { text: string; about: string; checked: boolean; off: boolean; on: (checked: boolean) => void }) {
  return (
    <label class={`sec-switch${off ? ' off' : ''}`}>
      <CheckBox checked={checked} off={off} on={on} />
      <span>
        {text}
        <span class="dim">{about}</span>
      </span>
    </label>
  );
}

function Body({ answer, read, waits, yes }: { answer: SecurityAnswer; read: Read; waits: boolean; yes: preact.RefObject<HTMLButtonElement | null> }) {
  const { first, offer, notes, groups, missing, notChecked, services, sources, online, daily, canChange } = answer;
  const lines = new Map(groups.flatMap((g) => g.rows).map((row) => [row.key, row.lines[0]]));
  const lists = sideLists(answer);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  /** The yes is always the answer to the question, which says what goes to whom. */
  const setOnline = (on: boolean) => {
    if (!on) return void securityData.press('settings', { online: false });
    yes.current?.scrollIntoView({ block: 'center' });
    yes.current?.focus();
    // the box stays empty until then
    draw(0);
  };
  return (
    <>
      <div class="sec-first">
        {first.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {offer ? <Question offer={offer} read={read} waits={waits || isComing(securityData.get())} yes={yes} /> : null}
      {lists.map((list) => (
        <Found key={list.id} list={list} lines={list.id === 'snoozed' || list.id === 'gone' ? undefined : lines} />
      ))}
      {notChecked.length ? (
        <section>
          <Title text={inSentence(missing.title)} count={notChecked.length} />
          <ul class="sec-missing">
            {missing.groups.map(({ reason, title, names }) => (
              <Missing key={reason} title={title} names={names} />
            ))}
          </ul>
        </section>
      ) : null}
      {services.length ? (
        <section>
          <Title text="Services" />
          <ul class="sec-services">
            {services.map(({ id, label, state, text }) => (
              <li key={id} class={state === 'ok' ? 'tone-ok' : online === 'never' ? undefined : 'tone-warn'}>
                <Icon name={state === 'ok' ? 'ok' : online === 'never' ? 'note' : 'warn'} />
                <span>
                  {label} <span class="dim">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <Title text="Settings of this project" />
        <Switch text="Ask online" about="Sends names and versions of public packages to the services, after your yes. Off: nothing is sent, and the last answers stay." checked={online === 'on'} off={!canChange || waits || (online !== 'on' && !offer)} on={setOnline} />
        <Switch text="Check once a day" about="While a page of lay is open. It needs asking online." checked={daily} off={!canChange || waits || online !== 'on'} on={(on) => void securityData.press('settings', { daily: on })} />
      </section>
      {notes.length || sources.length ? (
        <div class="sec-foot">
          {notes.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {sources.length ? <p>Sources: {sources.join(', ')}</p> : null}
        </div>
      ) : null}
    </>
  );
}

export function SecurityHome() {
  const data = useSecurity();
  useForget();
  const yes = useRef<HTMLButtonElement>(null);
  // here and not in the question itself, which is gone for a moment while a lockfile is being written
  const read = useRead((answer) => answer.offer?.mark);
  const { answer, error, waits } = data;
  if (!answer) return error ? <ErrorBox error={error} what="security check" /> : <Loading text="Reading the lockfiles…" />;
  const why = answer.canCheck ? undefined : answer.whyNot ? 'The buttons are off' : answer.offer ? 'It needs your answer to the question first' : answer.problem ? 'Something has to be repaired first' : 'There is nothing to ask';
  return (
    <div class="page-list">
      <header class="page-h">
        <span>Known problems of installed packages</span>
        <span class="grow" />
        <span role="status">{answer.busy ? 'Checking…' : ''}</span>
        <button class="btn" title={why} disabled={!answer.canCheck || !!answer.busy || !!waits} onClick={() => void securityData.press('check', {})}>
          <Icon name="reload" />
          Check Now
        </button>
      </header>
      <div class="sec-page" onKeyDown={onListKey}>
        <Messages data={data} />
        <Body answer={answer} read={read} waits={!!waits} yes={yes} />
      </div>
    </div>
  );
}
