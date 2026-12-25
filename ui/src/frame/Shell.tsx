/** The window: rows at the top and bottom, and between them the places, the side bar, the page and the panel. What is in them is given. */
import type { ComponentChildren } from 'preact';
import { host, store, useStore } from '../state';
import { HostRow } from './HostRow';
import { IconBar } from './IconBar';
import { gridOf, panelHeight, type Width } from './sizes';
import { StatusBar } from './StatusBar';
import { TitleRow } from './TitleRow';
import { useKeys, useMenuKey, useNoBrowserMenu } from './use';
import './frame.css';

export interface ShellParts {
  width: Width;
  /** `over`: in a narrow window it lies over the page. */
  side: (over: boolean) => ComponentChildren;
  main: ComponentChildren;
  panel: ComponentChildren;
  /** A column at the right of the page. */
  second?: ComponentChildren;
  /** Over everything. */
  children?: ComponentChildren;
}

export function Shell({ width, side, main, panel, second, children }: ShellParts) {
  useKeys();
  useNoBrowserMenu();
  useMenuKey();
  const sizes = useStore((s) => s.sizes);
  const sideOver = useStore((s) => s.sideOver);
  const full = useStore((s) => s.panelFull) && sizes.panelOpen;
  const { columns, overlay } = gridOf(width, sizes, !!second, !host.inEditor);
  const narrow = width === 'narrow';
  return (
    <div class={`frame frame-${width}`}>
      {host.inEditor ? <HostRow narrow={narrow} /> : <TitleRow narrow={narrow} />}
      <div class="frame-body" style={{ gridTemplateColumns: columns }}>
        {host.inEditor ? null : <IconBar />}
        {overlay ? (
          sideOver ? (
            <>
              {side(true)}
              <div class="side-behind" onClick={() => store.set({ sideOver: false })} />
            </>
          ) : null
        ) : sizes.sideOpen ? (
          side(false)
        ) : null}
        <div class="middle">
          <main class={`main${full ? ' hidden' : ''}`}>{main}</main>
          {sizes.panelOpen ? (
            <div class="panel-place" style={full ? { flex: '1 1 0' } : { flex: `0 0 ${panelHeight(sizes)}` }}>
              {panel}
            </div>
          ) : null}
        </div>
        {second}
      </div>
      {host.inEditor ? null : <StatusBar />}
      {children}
    </div>
  );
}
