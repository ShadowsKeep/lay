/** An edge that can be dragged: also with the arrow keys. A double click gives the size it had at first. */
import { setSizes, store } from '../state';
import { DEFAULT_SIZES, clampSize } from './sizes';

export function Edge({ which, label }: { which: 'side' | 'second' | 'panel'; label: string }) {
  // the side bar grows to the right, the second column to the left, the panel upwards
  const way = which === 'side' ? 1 : -1;
  const flat = which === 'panel';
  const room = () => (flat ? window.innerHeight : window.innerWidth);
  const [least, most] = [clampSize(which, 0, room()), clampSize(which, room(), room())];
  const now = () => clampSize(which, store.state.sizes[which], room());
  const set = (px: number, save: boolean) => setSizes({ [which]: clampSize(which, px, room()) }, save);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const at = (ev: PointerEvent) => (flat ? ev.clientY : ev.clientX);
    const [from, start] = [now(), at(e)];
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing', ...(flat ? ['flat'] : []));
    let to = from;
    const move = (ev: PointerEvent) => set((to = from + way * (at(ev) - start)), false);
    const end = () => {
      for (const [type, on] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]] as const) el.removeEventListener(type, on as EventListener);
      document.body.classList.remove('resizing', 'flat');
      // dragged all the way in, it is closed, and opens again with the size it had
      setSizes(to < least / 2 ? { [which]: from, [`${which}Open`]: false } : {});
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  return (
    <div
      class={`edge edge-${which}`}
      role="separator"
      aria-orientation={flat ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuenow={now()}
      aria-valuemin={least}
      aria-valuemax={most}
      tabIndex={0}
      title="Drag to change the size, double click to reset it"
      onPointerDown={onPointerDown}
      onDblClick={() => setSizes({ [which]: DEFAULT_SIZES[which] })}
      onKeyDown={(e) => {
        const [more, less] = flat ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
        const by = e.key === more ? 16 : e.key === less ? -16 : 0;
        if (!by) return;
        e.preventDefault();
        set(now() + way * by, true);
      }}
    />
  );
}
