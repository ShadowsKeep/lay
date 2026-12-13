/** Preact binding of the live controller: polling + SSE /api/live/stream, window and pause state. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { WindowPreset } from '../../../src/live/types';
import { createLiveApi, isWindowPreset } from './api';
import { createLiveController, type EventSourceLike, type LiveController, type LiveState } from './controller';
import { decorateView, type LiveDecorations, type ViewLike } from './decorate';

export type { LiveState, LiveStatus } from './controller';

export interface UseLiveOptions {
  /** false = no requests and no stream (overlay switched off). Default true. */
  enabled?: boolean;
  initialWindow?: WindowPreset;
}

export interface LiveHandle extends LiveState {
  setWindow(window: WindowPreset): void;
  setPaused(paused: boolean): void;
  refresh(): void;
}

const WINDOW_KEY = 'lay.live.window';

function storedWindow(): WindowPreset | undefined {
  try {
    const v = globalThis.localStorage?.getItem(WINDOW_KEY);
    return isWindowPreset(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function useLive(options: UseLiveOptions = {}): LiveHandle {
  const enabled = options.enabled ?? true;
  const ref = useRef<LiveController | null>(null);
  if (!ref.current) {
    ref.current = createLiveController({
      api: createLiveApi(),
      eventSource: typeof EventSource === 'undefined' ? undefined : (url) => new EventSource(url) as unknown as EventSourceLike,
      initialWindow: options.initialWindow ?? storedWindow(),
    });
  }
  const controller = ref.current;
  const [state, setState] = useState<LiveState>(() => controller.get());
  useEffect(() => {
    const off = controller.subscribe(setState);
    setState(controller.get());
    return off;
  }, [controller]);
  useEffect(() => {
    if (!enabled) return;
    controller.start();
    return () => controller.stop();
  }, [controller, enabled]);
  const actions = useMemo(
    () => ({
      setWindow(window: WindowPreset) {
        try {
          globalThis.localStorage?.setItem(WINDOW_KEY, window);
        } catch {
          /* private mode */
        }
        controller.setWindow(window);
      },
      setPaused: (paused: boolean) => controller.setPaused(paused),
      refresh: () => controller.refresh(),
    }),
    [controller],
  );
  return { ...state, ...actions };
}

/** Edge and node decorations for a drawn System graph; undefined while there is no overlay. */
export function useLiveDecorations(view: ViewLike | undefined, live: Pick<LiveState, 'overlay' | 'report' | 'now'> | undefined): LiveDecorations | undefined {
  const overlay = live?.overlay;
  const report = live?.report;
  const now = live?.now;
  return useMemo(() => (view && overlay ? decorateView(view, { overlay, report, now }) : undefined), [view, overlay, report, now]);
}
