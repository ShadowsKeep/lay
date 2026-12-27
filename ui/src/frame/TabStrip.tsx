import { useEffect, useRef, useState } from 'preact/hooks';
import { keyFor } from '../commands';
import { nameOfId } from '../issues';
import { titleOf } from '../pages';
import { activePage, closePage, closePages, keepPage, movePage, openMenu, openPage, setBroken, useStore } from '../state';
import { useSystem } from '../system/data';
import { useScreen } from '../system/screen';
import { pageKey } from '../tabs';
import { Icon } from './icons';
import { MenuButton, type MenuItem } from './Menu';
import { item } from './menus';
import { CommandButton, IconButton } from './TitleRow';

/** What can be done with the open page, at the right of the tabs. */
export function TabActions() {
  const kind = useStore((s) => activePage(s)?.kind);
  const drawn = useScreen((s) => !!s?.view);
  const whole = useScreen((s) => !!s?.whole);
  const by = useStore((s) => s.broken.groupBy);
  const map = kind === 'system' && drawn;
  const oneFunction = useStore((s) => activePage(s)?.kind === 'function' && activePage(s)?.id !== undefined);
  return (
    <div class="tab-actions" role="toolbar" aria-label="Page actions">
      {map ? (
        <>
          <CommandButton id="actions.find" name="search" label="Find on the Map" />
          {whole ? <CommandButton id="lay.map.unfoldAll" name="expand" /> : null}
          {whole ? <CommandButton id="lay.map.foldAll" name="collapse" /> : null}
          <CommandButton id={whole ? 'lay.map.overview' : 'lay.map.whole'} name={whole ? 'group' : 'system'} />
        </>
      ) : null}
      {kind === 'map' ? (
        <>
          <CommandButton id="lay.codeMap.unfold" name="expand" />
          <CommandButton id="lay.map.foldAll" name="collapse" />
        </>
      ) : null}
      {kind === 'broken' ? (
        <>
          <IconButton name="file" label="Group by File" pressed={by === 'file'} on={() => setBroken({ groupBy: 'file' })} />
          <IconButton name="group" label="Group by Kind" pressed={by === 'kind'} on={() => setBroken({ groupBy: 'kind' })} />
        </>
      ) : null}
      {map || kind === 'map' || oneFunction ? <CommandButton id="lay.map.fit" name="fit" /> : null}
      <CommandButton id="lay.reload" name="reload" />
      <MenuButton
        cls="icon-button"
        menu={{
          label: 'More Actions...',
          face: <Icon name="more" />,
          items: (): MenuItem[] => [
            ...(map ? [item('lay.map.foldAgain'), item('lay.map.onlyProblems'), item('lay.map.hideWorkedOut'), item('lay.map.reset'), item('lay.live.toggle', 'Live Traffic'), '-' as const] : []),
            item('workbench.action.closeAllEditors', 'Close All'),
            '-',
            item('workbench.action.togglePreview', 'Enable Preview Editors'),
          ],
        }}
      />
    </div>
  );
}

/** So far a press may move before it is a drag. */
const DRAG_PX = 5;

export function TabStrip() {
  const main = useStore((s) => s.main);
  const about = useStore((s) => (s.selection?.type === 'entity' && !s.selection.id.startsWith('project:') ? nameOfId(s.selection.id) : ''));
  const active = useStore(activePage);
  const { index } = useSystem(false);
  const strip = useRef<HTMLDivElement>(null);
  const activeKey = active && pageKey(active);
  /** Where the tab that is dragged would come: before the tab with this number. */
  const [gap, setGap] = useState<number | null>(null);

  const onPointerDown = (e: PointerEvent, key: string, from: number) => {
    if (e.button !== 0 || (e.target as Element).closest('.page-tab-close')) return;
    let to: number | null = null;
    const move = (ev: PointerEvent) => {
      const row = strip.current;
      if (!row || (to === null && Math.abs(ev.clientX - e.clientX) < DRAG_PX)) return;
      const r = row.getBoundingClientRect();
      if (ev.clientX < r.left + 20) row.scrollLeft -= 12;
      else if (ev.clientX > r.right - 20) row.scrollLeft += 12;
      const middles = [...row.children].map((t) => t.getBoundingClientRect()).map((b) => b.left + b.width / 2);
      to = middles.filter((x) => x < ev.clientX).length;
      // beside itself it stays where it is
      setGap(to === from || to === from + 1 ? null : to);
    };
    const end = (ev?: Event) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('keydown', onKey, true);
      setGap(null);
      if (ev && to !== null) movePage(key, to > from ? to - 1 : to);
    };
    const stop = () => end();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || to === null) return;
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', onKey, true);
  };

  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeKey, main.tabs.length]);

  const onKeyDown = (e: KeyboardEvent) => {
    const tabs = [...(strip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const at = tabs.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    const page = main.tabs[at].page;
    if (e.key === 'ArrowRight') tabs[(at + 1) % tabs.length].focus();
    else if (e.key === 'ArrowLeft') tabs[(at - 1 + tabs.length) % tabs.length].focus();
    else if (e.key === 'Home') tabs[0].focus();
    else if (e.key === 'End') tabs.at(-1)!.focus();
    else if (e.key === 'Enter' || e.key === ' ') openPage(page);
    else if (e.key === 'Delete') {
      closePage(pageKey(page));
      requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      class="tab-strip"
      role="tablist"
      aria-label="Open pages"
      ref={strip}
      onKeyDown={onKeyDown}
      onWheel={(e) => {
        if (strip.current && !e.deltaX) strip.current.scrollLeft += e.deltaY;
      }}
    >
      {main.tabs.map(({ page, preview }, i) => {
        const key = pageKey(page);
        const on = key === activeKey;
        const title = page.kind === 'summary' && about ? `About ${about}` : titleOf(page, (id) => index?.byId.get(id)?.name);
        return (
          <div
            key={key}
            class={`page-tab${on ? ' on' : ''}${preview ? ' preview' : ''}${gap === i ? ' drop-before' : gap === i + 1 && i === main.tabs.length - 1 ? ' drop-after' : ''}`}
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            title={preview ? `${title}\nThe next page takes this tab over. Double click to keep it.` : title}
            onClick={() => openPage(page)}
            onDblClick={() => keepPage(key)}
            onPointerDown={(e) => onPointerDown(e, key, i)}
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onAuxClick={(e) => e.button === 1 && closePage(key)}
            onContextMenu={(e) =>
              openMenu(e, [
                { text: 'Close', hint: keyFor('workbench.action.closeActiveEditor'), on: () => closePage(key) },
                { text: 'Close Others', off: main.tabs.length < 2, on: () => closePages('others', key) },
                { text: 'Close to the Right', off: main.tabs.at(-1)?.page === page, on: () => closePages('right', key) },
                { text: 'Close All', hint: keyFor('workbench.action.closeAllEditors'), on: () => closePages('all') },
                ...(preview ? (['-', { text: 'Keep Open', hint: keyFor('workbench.action.keepEditor'), on: () => keepPage(key) }] as MenuItem[]) : []),
              ])
            }
          >
            <span class="page-tab-text">{title}</span>
            <button
              class="page-tab-close"
              tabIndex={-1}
              aria-label={`Close ${title}`}
              title="Close"
              onClick={(e) => {
                e.stopPropagation();
                closePage(key);
              }}
              onDblClick={(e) => e.stopPropagation()}
            >
              <Icon name="close" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
