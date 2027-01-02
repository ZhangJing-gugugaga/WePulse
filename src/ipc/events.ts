/**
 * 事件订阅封装：统一 `listen` 与取消，mock 与真实后端同构。
 */

import type { EventMap, EventName } from './contract';
import { USE_MOCK } from './client';

export type EventHandler<K extends EventName> = (payload: EventMap[K]) => void;
export type Unlisten = () => void;

/**
 * 订阅一个事件。返回取消函数。
 * 真实后端下 `listen` 是异步的，这里返回的取消函数会等订阅完成后再解绑。
 */
export function listenEvent<K extends EventName>(
  name: K,
  handler: EventHandler<K>,
  ready?: () => void,
): Unlisten {
  let cancelled = false;
  let dispose: Unlisten | null = null;

  if (USE_MOCK) {
    void import('./mock').then((mod) => {
      if (cancelled) return;
      dispose = mod.mockListen(name, handler as (payload: unknown) => void);
      ready?.();
    });
  } else {
    void import('@tauri-apps/api/event').then(async (mod) => {
      if (cancelled) return;
      const un = await mod.listen<EventMap[K]>(name, (e) => { if (!cancelled) handler(e.payload); });
      if (cancelled) {
        un();
        return;
      }
      dispose = un;
      ready?.();
    });
  }

  return () => {
    cancelled = true;
    if (dispose) {
      dispose();
      dispose = null;
    }
  };
}

/** 订阅多个事件，返回统一的取消函数 */
export function listenAll(
  bindings: { [K in EventName]?: EventHandler<K> },
): Unlisten {
  const uns: Unlisten[] = [];
  (Object.keys(bindings) as EventName[]).forEach((name) => {
    const handler = bindings[name] as EventHandler<EventName> | undefined;
    if (handler) {
      uns.push(listenEvent(name, handler as EventHandler<typeof name>));
    }
  });
  return () => {
    uns.forEach((u) => u());
    uns.length = 0;
  };
}
