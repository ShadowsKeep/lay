/** The one row at the top: menus, back and forward, the search field, what is open around the page and, in lay's own window, its buttons. */
import { useEffect, useReducer } from 'preact/hooks';
import { commandOf, keyFor, nameOf, run, secondShown } from '../commands';
import { askDesktop, desktop, folderName, onDesktop, type Desktop } from '../desktop';
import { canGoBack, canGoForward, hasDetailsColumn, openSearch, useStore } from '../state';
import { Icon, type IconName } from './icons';
import { MenuBar } from './Menu';
import { menuBar } from './menus';

export function IconButton({ name, label, hint, on, off, pressed }: { name: IconName; label: string; hint?: string; on: () => void; off?: boolean; pressed?: boolean }) {
  return (
    <button class="icon-button" aria-label={label} title={hint ? `${label} (${hint})` : label} aria-pressed={pressed} disabled={off} onClick={on}>
      <Icon name={name} />
    </button>
  );
}

/** A command as an icon. */
export function CommandButton({ id, name, label, off, pressed }: { id: string; name: IconName; label?: string; off?: boolean; pressed?: boolean }) {
  return <IconButton name={name} label={label ?? nameOf(commandOf(id)).replace(/^[^:]+: /, '')} hint={keyFor(id)} off={off} pressed={pressed} on={() => run(id)} />;
}

export function BackForward() {
  const canBack = useStore(canGoBack);
  const canForward = useStore(canGoForward);
  return (
    <>
      <CommandButton id="workbench.action.navigateBack" name="back" off={!canBack} />
      <CommandButton id="workbench.action.navigateForward" name="forward" off={!canForward} />
    </>
  );
}

export function SearchField() {
  const root = useStore((s) => s.meta?.rootName ?? (s.opening && s.opening.phase !== 'failed' && folderName(s.opening.folder)));
  const without = useStore((s) => s.noFolder);
  const key = keyFor('workbench.action.quickOpen');
  return (
    <button class="search-field" onClick={() => openSearch()} title={`${without ? 'Search folders and commands' : 'Search parts and code'} (${key})`}>
      <Icon name="search" />
      <span class="search-field-text">{root || (without ? 'Search' : 'lay')}</span>
    </button>
  );
}

/** What is around the page: each can be shown and hidden. */
export function LayoutButtons({ over }: { over: boolean }) {
  const side = useStore((s) => (over ? s.sideOver : s.sizes.sideOpen));
  const panel = useStore((s) => s.sizes.panelOpen);
  const second = useStore((s) => secondShown(s));
  const has = useStore(hasDetailsColumn);
  return (
    <span class="layout-buttons">
      <CommandButton id="workbench.action.toggleSidebarVisibility" name={side ? 'sideOn' : 'side'} label="Toggle Primary Side Bar" pressed={side} />
      <CommandButton id="workbench.action.togglePanel" name={panel ? 'panelOn' : 'panel'} label="Toggle Panel" pressed={panel} />
      {over || !has ? null : <CommandButton id="workbench.action.toggleAuxiliaryBar" name={second ? 'secondOn' : 'second'} label="Toggle Secondary Side Bar" pressed={second} />}
    </span>
  );
}

function Mark() {
  return (
    <span class="lay-mark" title="lay">
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24">
        <rect x="3" y="3" width="7" height="6" rx="1" />
        <rect x="14" y="15" width="7" height="6" rx="1" />
        <rect x="3" y="15" width="7" height="6" rx="1" />
        <path d="M6.5 9V15M10 6H17.5V15" />
      </svg>
    </span>
  );
}

export function useDesktop(): Desktop | undefined {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onDesktop(() => draw(0)), []);
  return desktop();
}

function WindowButtons({ maximized }: { maximized: boolean }) {
  return (
    <span class="window-buttons">
      <button aria-label="Minimize" title="Minimize" onClick={() => askDesktop('minimize')}>
        <Icon name="winMin" />
      </button>
      <button aria-label={maximized ? 'Restore' : 'Maximize'} title={maximized ? 'Restore' : 'Maximize'} onClick={() => askDesktop('maximize')}>
        <Icon name={maximized ? 'winRestore' : 'winMax'} />
      </button>
      <button class="window-close" aria-label="Close" title="Close" onClick={() => askDesktop('exit')}>
        <Icon name="close" />
      </button>
    </span>
  );
}

export function TitleRow({ narrow }: { narrow: boolean }) {
  const app = useDesktop();
  return (
    <header class={`title-row${app?.bare ? ' bare' : ''}`}>
      <span class="title-start">
        <Mark />
        <MenuBar label="Menus" menus={menuBar()} />
      </span>
      <span class="title-mid">
        <BackForward />
        <SearchField />
      </span>
      <span class="title-end">
        <LayoutButtons over={narrow} />
        {app?.bare ? <WindowButtons maximized={app.maximized} /> : null}
      </span>
    </header>
  );
}
