/**
 * Preact binding of the live controller: polling + SSE /api/live/stream, window and pause state. One controller for the
 * whole page: the map and the pages about parts show the same traffic over the same connection.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { WindowPreset } from '../../../src/live/types';
import type { SystemModel } from '../../../src/system/types';
import { valueOf } from '../settings';
import { setSetting, store, useStore } from '../state';
import { shared, whileInView } from '../view';
import { createLiveApi } from './api';
import { createLiveController, type EventSourceLike, type LiveController, type LiveState } from './controller';
import { decorateView, liveGraphKey, mergeLiveGraph, type LiveDecorations, type ViewLike } from './decorate';

export type { LiveState, LiveStatus } from './controller';

export interface LiveHandle extends LiveState {
  setWindow(window: WindowPreset): void;
  setPaused(paused: boolean): void;
  refresh(): void;
}

let one: LiveController | undefined;
const theController = (): LiveController =>
  (one ??= createLiveController({
    api: createLiveApi(),
    eventSource: typeof EventSource === 'undefined' ? undefined : (url) => new EventSource(url) as unknown as EventSourceLike,
    initialWindow: valueOf(store.state.settings, 'live.timeWindow'),
  }));

const listen = shared(() =>
  whileInView(() => {
    theController().start();
    return () => theController().stop();
  }),
);

/** With `enabled` false it asks for nothing and stays as it is: the overlay is switched off, or its page is not shown. */
export function useLive(enabled: boolean): LiveHandle {
  const controller = theController();
  const [state, setState] = useState<LiveState>(() => controller.get());
  useEffect(() => {
    setState(controller.get());
    if (!enabled) return;
    const off = controller.subscribe(setState);
    const stop = listen();
    return () => {
      off();
      stop();
    };
  }, [controller, enabled]);
  const window = useStore((s) => valueOf(s.settings, 'live.timeWindow'));
  useEffect(() => {
    if (controller.get().window !== window) controller.setWindow(window);
  }, [controller, window]);
  const actions = useMemo(
    () => ({
      setWindow: (window: WindowPreset) => setSetting('live.timeWindow', window),
      setPaused: (paused: boolean) => controller.setPaused(paused),
      refresh: () => controller.refresh(),
    }),
    [controller],
  );
  return { ...state, ...actions };
}

/**
 * The parts, with those that only traffic knows added to them. `asking`: what the traffic knows is not here yet.
 */
export function useWithTraffic(model: SystemModel | undefined): { model?: SystemModel; asking: boolean } {
  const on = useStore((s) => s.liveOn);
  const live = useLive(on);
  const overlay = on ? live.overlay : undefined;
  const merged = useMemo(() => model && mergeLiveGraph(model, overlay), [model, liveGraphKey(overlay)]);
  return { model: merged, asking: on && !live.overlay && !live.error };
}

/** Edge and node decorations for a drawn System graph; undefined while there is no overlay. */
export function useLiveDecorations(view: ViewLike | undefined, live: Pick<LiveState, 'overlay' | 'report' | 'now'> | undefined): LiveDecorations | undefined {
  const overlay = live?.overlay;
  const report = live?.report;
  const now = live?.now;
  return useMemo(() => (view && overlay ? decorateView(view, { overlay, report, now }) : undefined), [view, overlay, report, now]);
}
