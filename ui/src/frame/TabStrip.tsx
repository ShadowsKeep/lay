import { useEffect, useRef } from 'preact/hooks';
import { titleOf } from '../pages';
import { activePage, closePage, closePages, keepPage, openMenu, openPage, setBroken, useStore } from '../state';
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
      {map || kind === 'map' ? <CommandButton id="lay.map.fit" name="fit" /> : null}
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

export function TabStrip() {
  const main = useStore((s) => s.main);
  const active = useStore(activePage);
  const { index } = useSystem(false);
  const strip = useRef<HTMLDivElement>(null);
  const activeKey = active && pageKey(active);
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
      {main.tabs.map(({ page, preview }) => {
        const key = pageKey(page);
        const on = key === activeKey;
        const title = titleOf(page, (id) => index?.byId.get(id)?.name);
        return (
          <div
            key={key}
            class={`page-tab${on ? ' on' : ''}${preview ? ' preview' : ''}`}
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            title={preview ? `${title}\nThe next page takes this tab over. Double click to keep it.` : title}
            onClick={() => openPage(page)}
            onDblClick={() => keepPage(key)}
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onAuxClick={(e) => e.button === 1 && closePage(key)}
            onContextMenu={(e) =>
              openMenu(e, [
                { text: 'Close', on: () => closePage(key) },
                { text: 'Close Others', off: main.tabs.length < 2, on: () => closePages('others', key) },
                { text: 'Close to the Right', off: main.tabs.at(-1)?.page === page, on: () => closePages('right', key) },
                { text: 'Close All', on: () => closePages('all') },
                ...(preview ? (['-', { text: 'Keep Open', on: () => keepPage(key) }] as MenuItem[]) : []),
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
