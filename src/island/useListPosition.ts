import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Bucket } from '../ipc/contract';

interface Bookmark { top: number; id?: string; inset?: number }

/** Store the item at the reading edge, so inserting an urgent task above it doesn't move the text. */
export function useListPosition(root: RefObject<HTMLDivElement | null>, bucket: Bucket, active: boolean) {
  const positions = useRef(new Map<Bucket, Bookmark>());
  useLayoutEffect(() => {
    if (!active) return;
    const body = root.current?.querySelector<HTMLElement>('.wp-panel-body');
    if (!body) return;
    const remember = () => {
      if (body.clientHeight < 80) return;
      const edge = body.getBoundingClientRect().top;
      const first = body.scrollTop > 0
        ? [...body.querySelectorAll<HTMLElement>('[data-todo-id]')].find(row => row.getBoundingClientRect().bottom > edge)
        : undefined;
      positions.current.set(bucket, {
        top: body.scrollTop,
        id: first?.dataset.todoId,
        inset: first ? first.getBoundingClientRect().top - edge : undefined,
      });
    };
    const restore = () => {
      if (body.clientHeight < 80) return;
      const mark = positions.current.get(bucket);
      if (!mark) return;
      const row = mark.id && body.querySelector<HTMLElement>(`[data-todo-id="${CSS.escape(mark.id)}"]`);
      if (row && mark.inset != null) {
        const shift = row.getBoundingClientRect().top - body.getBoundingClientRect().top - mark.inset;
        if (Math.abs(shift) >= 1) body.scrollTop += shift;
      } else {
        body.scrollTop = mark.top;
      }
    };
    restore();
    const changes = new MutationObserver(restore);
    const sizes = new ResizeObserver(restore);
    changes.observe(body, { subtree: true, childList: true });
    sizes.observe(body);
    body.addEventListener('scroll', remember, { passive: true });
    return () => {
      body.removeEventListener('scroll', remember);
      changes.disconnect();
      sizes.disconnect();
    };
  }, [root, bucket, active]);
}
