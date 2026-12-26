/** Settings as in VS Code: a search, the list of groups, and each setting with its own control. Saved at once. */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { COMMANDS, keyDown, keysOf, nameOf, run } from '../commands';
import { desktop } from '../desktop';
import { Icon } from '../frame/icons';
import { MenuButton, type MenuItem } from '../frame/Menu';
import { IconButton } from '../frame/TitleRow';
import { useFocusBack } from '../frame/use';
import { GROUPS, SETTINGS, changedJson, findSettings, settingJson, valueOf, type Setting, type SettingId } from '../settings';
import { host, openPage, setSetting, store, useStore } from '../state';
import { copy } from '../copy';
import { Keys } from './SearchPalette';

const set = (id: SettingId, value: unknown) => setSetting(id, value as never);
const slug = (category: string) => `set-${category.replace(/\W+/g, '-')}`;
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function Control({ s, value, about }: { s: Setting; value: unknown; about: string }) {
  const [bad, setBad] = useState<string | null>(null);
  // what is being typed stays as it is typed, also when it cannot be saved
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => {
    if (typed !== null && !bad && Number(typed) === value) return;
    setTyped(null);
    setBad(null);
  }, [value]);
  if (s.kind === 'choice')
    return (
      <select aria-label={s.name} aria-describedby={about} value={String(value)} onChange={(e) => set(s.id, e.currentTarget.value)}>
        {s.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
            {o.value === s.normal ? ' (default)' : ''}
          </option>
        ))}
      </select>
    );
  if (s.kind === 'number')
    return (
      <>
        <input
          type="text"
          inputMode="numeric"
          aria-label={s.name}
          aria-describedby={about}
          aria-invalid={!!bad}
          value={typed ?? String(value)}
          onBlur={() => !bad && setTyped(null)}
          onInput={(e) => {
            setTyped(e.currentTarget.value);
            const text = e.currentTarget.value.trim();
            const n = Number(text);
            const why = !text || !Number.isInteger(n) ? 'Value must be a whole number.' : n < s.min ? `Value must be greater than or equal to ${s.min}.` : n > s.max ? `Value must be less than or equal to ${s.max}.` : null;
            setBad(why);
            if (!why) set(s.id, n);
          }}
        />
        {bad ? (
          <span class="set-bad" role="alert">
            {bad}
          </span>
        ) : null}
      </>
    );
  return null;
}

function One({ s }: { s: Setting }) {
  const saved = useStore((st) => st.settings);
  const value = valueOf(saved, s.id);
  const changed = saved[s.id] !== undefined;
  const byEditor = s.id === 'workbench.colorTheme' && !!host.theme;
  const about = `about-${s.id}`;
  const menu = {
    label: `More Actions for ${s.name}`,
    face: <Icon name="gear" />,
    items: (): MenuItem[] => [
      { text: 'Reset Setting', off: !changed, on: () => setSetting(s.id, undefined) },
      '-',
      { text: 'Copy Setting ID', on: () => void copy(s.id) },
      { text: 'Copy Setting as JSON', on: () => void copy(settingJson(s.id, value)) },
    ],
  };
  return (
    <div class={`set${changed ? ' changed' : ''}`} data-id={s.id}>
      <MenuButton cls="icon-button set-gear" menu={menu} />
      <h3>
        <span class="set-category">{s.category}: </span>
        {s.name}
        {changed ? <span class="sr"> Modified</span> : null}
      </h3>
      {s.kind === 'check' ? (
        <label class="set-check">
          <input type="checkbox" checked={value === true} onChange={(e) => set(s.id, e.currentTarget.checked)} />
          <span class="tick">
            <Icon name="check" />
          </span>
          <span id={about}>{s.about}</span>
        </label>
      ) : (
        <>
          <p id={about}>{byEditor ? `The page is ${host.theme}, as VS Code was when it opened this page.` : s.about}</p>
          {byEditor ? null : <Control s={s} value={value} about={about} />}
        </>
      )}
    </div>
  );
}

export function SettingsList() {
  const saved = useStore((s) => s.settings);
  const [q, setQ] = useState('');
  const [at, setAt] = useState<string>(GROUPS[0].categories[0]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const found = useMemo(() => findSettings(q, saved, !!desktop()), [q, saved]);
  const searching = !!q.trim();
  const inCategory = (c: string) => found.filter((s) => s.category === c);
  useLayoutEffect(() => field.current?.focus(), []);

  // the last groups cannot come to the top: the one that was asked for is marked until the person scrolls
  const jumped = useRef(-1);
  const jump = (category: string) => {
    setAt(category);
    list.current?.querySelector(`#${slug(category)}`)?.scrollIntoView({ block: 'start' });
    jumped.current = list.current?.scrollTop ?? -1;
  };
  const onScroll = () => {
    if (list.current!.scrollTop === jumped.current) return;
    jumped.current = -1;
    const top = list.current!.getBoundingClientRect().top + 24;
    const heads = [...list.current!.querySelectorAll<HTMLElement>('[data-category]')];
    const now = heads.filter((h) => h.getBoundingClientRect().top <= top).at(-1) ?? heads[0];
    if (now) setAt(now.dataset.category!);
  };
  const short = (c: string) => c.split(' › ').pop()!;
  /** Writes in the search, to be typed on. */
  const ask = (text: string) => {
    setQ(text);
    field.current?.focus();
  };

  return (
    <div
      class="settings"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          e.stopPropagation();
          field.current?.select();
        } else if (e.key === 'Escape' && q) {
          e.preventDefault();
          e.stopPropagation();
          setQ('');
        }
      }}
    >
      <div class="set-search">
        <input ref={field} type="text" value={q} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Search settings" aria-label="Search settings" spellcheck={false} autocomplete="off" />
        {searching ? <span class="set-found" role="status">{found.length ? `${many(found.length, 'Setting')} Found` : 'No Settings Found'}</span> : null}
        {searching ? <IconButton name="close" label="Clear Settings Search Input" on={() => setQ('')} /> : null}
        <MenuButton
          cls="icon-button"
          menu={{
            label: 'Filter Settings',
            face: <Icon name="filter" />,
            items: () => [
              { text: 'Modified', on: () => ask('@modified ') },
              { text: 'Setting ID...', on: () => ask('@id:') },
            ],
          }}
        />
      </div>
      <div class="set-tabs">
        <span class="set-tab">User</span>
        <span class="dim">{host.inEditor ? "Kept in VS Code's browser" : 'Kept on this computer, never in a project'}</span>
      </div>
      <div class="set-body">
        <nav class="set-toc" aria-label="Groups of settings">
          {GROUPS.map((g) => {
            const n = g.categories.reduce((sum, c) => sum + inCategory(c).length, 0);
            if (!n) return null;
            const open = !folded.has(g.title);
            const only = g.categories.length === 1;
            // a group that has settings of its own is a place too, and is not named a second time under itself
            const own = only || g.categories[0] === g.title;
            return (
              <div key={g.title}>
                <button
                  class={`row${own && at === g.categories[0] ? ' on' : ''}`}
                  aria-expanded={only ? undefined : open}
                  onClick={() => {
                    if (!only) {
                      const next = new Set(folded);
                      if (open && at === g.categories[0]) next.add(g.title);
                      else next.delete(g.title);
                      setFolded(next);
                    }
                    jump(g.categories.find((c) => inCategory(c).length)!);
                  }}
                >
                  {only ? <span class="set-space" /> : <Icon name={open ? 'down' : 'right'} />}
                  <span class="row-text">
                    {g.title}
                    {searching ? ` (${n})` : ''}
                  </span>
                </button>
                {open && !only
                  ? g.categories.slice(own ? 1 : 0).map((c) => {
                      const k = inCategory(c).length;
                      return k ? (
                        <button key={c} class={`row deeper${at === c ? ' on' : ''}`} onClick={() => jump(c)}>
                          <span class="row-text">
                            {short(c)}
                            {searching ? ` (${k})` : ''}
                          </span>
                        </button>
                      ) : null;
                    })
                  : null}
              </div>
            );
          })}
        </nav>
        <div class="set-list" ref={list} onScroll={onScroll} tabIndex={-1}>
          {GROUPS.map((g) =>
            g.categories.map((c, i) => {
              const some = inCategory(c);
              return some.length ? (
                <section key={c} id={slug(c)} data-category={c}>
                  {i ? <h2 class="deeper">{short(c)}</h2> : <h2>{g.categories.length > 1 && !c.includes('Map') ? g.title : c === 'Live' ? g.title : c}</h2>}
                  {some.map((s) => (
                    <One key={s.id} s={s} />
                  ))}
                </section>
              ) : null;
            }),
          )}
          {found.length ? null : <p class="set-none">No Settings Found</p>}
        </div>
      </div>
    </div>
  );
}

/** Every command with its keys, and a search over both. */
export function KeysList() {
  const [q, setQ] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => field.current?.focus(), []);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = COMMANDS.filter((c) => !c.hidden || c.keys)
    .map((c) => ({ id: c.id, name: nameOf(c), keys: keysOf(c) }))
    .filter((r) => words.every((w) => `${r.name} ${r.id} ${r.keys.join(' ')}`.toLowerCase().includes(w)))
    .sort((a, b) => Number(!a.keys.length) - Number(!b.keys.length) || a.name.localeCompare(b.name));
  return (
    <div class="settings">
      <div class="set-search">
        <input ref={field} type="text" value={q} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Type to search in keybindings" aria-label="Search in keybindings" spellcheck={false} autocomplete="off" />
        {q ? <IconButton name="close" label="Clear Keybindings Search Input" on={() => setQ('')} /> : null}
      </div>
      {host.inEditor ? <p class="set-note dim">Keys with Ctrl, Alt or F are VS Code's own here. Every command is in the menu at the top left.</p> : null}
      <div class="set-list keys-list" tabIndex={-1}>
        <table>
          <thead>
            <tr>
              <th>Command</th>
              <th>Keybinding</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} title={r.id}>
                <td>{r.name}</td>
                <td>
                  {r.keys.map((k, i) => (
                    <span key={k}>
                      {i ? <span class="dim"> or </span> : null}
                      <Keys text={k} />
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length ? null : <p class="set-none">No Keybindings Found</p>}
      </div>
    </div>
  );
}

/** Over the dimmed page, as VS Code opens its settings. */
export function SettingsBox() {
  const which = useStore((s) => s.box);
  return which ? <Box key={which} which={which} /> : null;
}

function Box({ which }: { which: 'settings' | 'keys' }) {
  const [large, setLarge] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const saved = useStore((s) => s.settings);
  useFocusBack(box);
  const close = () => store.set({ box: null });
  const title = which === 'settings' ? 'Settings' : 'Keyboard Shortcuts';
  let extra: ComponentChildren = null;
  if (which === 'settings')
    extra = (
      <>
        <IconButton name="copy" label="Copy the Changed Settings as JSON" off={!SETTINGS.some((s) => saved[s.id] !== undefined)} on={() => void copy(changedJson(saved))} />
        <IconButton
          name="open"
          label="Move into a Tab"
          on={() => {
            close();
            openPage({ kind: 'settings' }, true);
          }}
        />
      </>
    );
  return (
    <div class="box-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        class={`box${large ? ' large' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={box}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === 'Tab') stayInside(e, box.current!);
          else if (e.key === 'Escape' && keyDown(e, {})) e.preventDefault(), e.stopPropagation();
        }}
      >
        <header class="box-h">
          <h1>{title}</h1>
          {which === 'settings' ? <IconButton name="keyboard" label="Open Keyboard Shortcuts" on={() => run('workbench.action.openGlobalKeybindings')} /> : null}
          {extra}
          <IconButton name={large ? 'winRestore' : 'winMax'} label={large ? 'Restore' : 'Maximize'} on={() => setLarge(!large)} />
          <IconButton name="close" label="Close" hint="Escape" on={close} />
        </header>
        {which === 'settings' ? <SettingsList /> : <KeysList />}
      </div>
    </div>
  );
}

function stayInside(e: KeyboardEvent, box: HTMLElement): void {
  const all = [...box.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, a[href]')].filter((el) => el.offsetParent);
  const [first, last] = [all[0], all.at(-1)];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) last?.focus();
  else if (!e.shiftKey && document.activeElement === last) first?.focus();
  else return;
  e.preventDefault();
}

/** In a tab: the same. */
export const SettingsPage = SettingsList;
