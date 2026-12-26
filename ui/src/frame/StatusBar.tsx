import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { usePartProblems } from '../panel/data';
import { hasDetailsColumn, openPage, showOpening, showPanel, store, useStore } from '../state';
import { reload } from '../commands';
import { Icon } from './icons';
import { statusItems, statusWithoutFolder, type StatusItem } from './status';
import { useFocusBack, useNow } from './use';

export function useStatus(): StatusItem[] {
  const meta = useStore((s) => s.meta);
  const live = useStore((s) => s.live);
  const error = useStore((s) => s.metaError);
  const inParts = usePartProblems();
  const now = useNow();
  const without = useStore((s) => s.noFolder);
  const opening = useStore((s) => s.opening);
  const code = useStore(hasDetailsColumn);
  return without ? statusWithoutFolder(opening) : statusItems(meta, live, now, error, inParts, code);
}

export function open(item: StatusItem): void {
  if (item.open === 'reload') reload();
  else if (item.open === 'messages') store.set((s) => ({ messagesOpen: !s.messagesOpen }));
  else if (item.open === 'problems') showPanel('problems', true);
  else if (item.open === 'opening') showOpening();
  else if (item.open) openPage(item.open);
}

export function StatusText({ item }: { item: StatusItem }) {
  const inside = item.found ? (
    <>
      <Icon name="error" /> {item.found.error} <Icon name="warn" /> {item.found.warn}
    </>
  ) : (
    <>
      {item.busy ? <Icon name="reload" /> : item.tone ? <Icon name={item.tone} /> : null}
      <span class="status-text">{item.text}</span>
    </>
  );
  const cls = `status-item${item.tone ? ` tone-${item.tone}` : ''}${item.busy ? ' busy' : ''}`;
  return item.open ? (
    <button class={cls} title={item.hover} aria-label={item.found ? item.text : undefined} data-id={item.id} onClick={() => open(item)}>
      {inside}
    </button>
  ) : (
    <span class={cls} title={item.hover} data-id={item.id}>
      {inside}
    </span>
  );
}

/** What the scan had to say: read once, from the count in the status bar. */
export function Messages() {
  const shown = useStore((s) => s.messagesOpen);
  const list = useStore((s) => s.meta?.diagnostics);
  const ref = useRef<HTMLDivElement>(null);
  useFocusBack(ref, shown);
  useLayoutEffect(() => {
    if (!shown) return;
    ref.current?.focus();
    const outside = (e: Event) => {
      const t = e.target as Element;
      // its item in the bar and its row in the View menu close it themselves
      if (!ref.current?.contains(t) && !t.closest?.('[data-id="messages"], .menu')) store.set({ messagesOpen: false });
    };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [shown]);
  if (!shown || !Array.isArray(list) || !list.length) return null;
  return (
    <div class="messages" role="dialog" aria-label="Messages of the scan" tabIndex={-1} ref={ref}>
      {list.slice(0, 300).map((d, i) => (
        <div key={i} class="message">
          <span class={`message-level tone-${d.level}`}>{d.level === 'info' ? 'note' : d.level === 'warn' ? 'warning' : d.level}</span>
          <span>
            {d.file ? (
              <code>
                {d.file}
                {d.line ? `:${d.line}` : ''}{' '}
              </code>
            ) : null}
            {d.message}
          </span>
        </div>
      ))}
      {list.length > 300 ? <div class="dim">and {list.length - 300} more</div> : null}
    </div>
  );
}

/** What does not fit is on a second line, out of sight: the Tab key must not go there. */
function leaveOutHidden(bar: HTMLElement): void {
  const { bottom } = bar.getBoundingClientRect();
  for (const item of bar.querySelectorAll<HTMLElement>('.status-item')) item.inert = item.getBoundingClientRect().top >= bottom - 4;
}

export function StatusBar() {
  const items = useStatus();
  const keyNote = useStore((s) => s.keyNote);
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => leaveOutHidden(bar.current!));
  useEffect(() => {
    const sizes = new ResizeObserver(() => bar.current && leaveOutHidden(bar.current));
    sizes.observe(bar.current!);
    return () => sizes.disconnect();
  }, []);
  // the counts of problems and messages are always there; of the rest, what there is room for
  const groups = { always: items.filter((i) => !i.right && i.open), left: items.filter((i) => !i.right && !i.open), right: items.filter((i) => i.right) };
  return (
    <footer class="status-bar" ref={bar}>
      {keyNote ? <span class="status-note" role="status">{keyNote}</span> : null}
      {Object.entries(groups).map(([name, group]) => (
        <span key={name} class={`status-group ${name}`}>
          {group.map((i) => (
            <StatusText key={i.id} item={i} />
          ))}
        </span>
      ))}
    </footer>
  );
}
