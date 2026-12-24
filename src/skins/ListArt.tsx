import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TodoItem } from '../ipc/contract';
import { useAppearance } from './appearance';
import { getLook, skins } from './model';
import { motionOff } from './motion';

export function useListLayout(items: TodoItem[], single: boolean) {
  const p = useAppearance();
  const ref = useRef<HTMLDivElement>(null);
  const [vertical, setVertical] = useState(false);

  useLayoutEffect(() => {
    const host = ref.current;
    const body = host?.closest<HTMLElement>('.wp-panel-body');
    if (!host || !body) return;
    const size = skins[p.skin].base + p.size;
    const short =
      single &&
      items.length <= 6 &&
      items.every((t) => Array.from(t.title).length <= 12 && t.status === 'open' && t.ownerKind !== 'unknown');

    const fit = () => {
      const longest = Math.max(0, ...items.slice(0, 6).map((t) => Array.from(t.title).length));
      setVertical(
        p.skin === 'ink' &&
          !getLook(p, 'panel').horizontal &&
          short &&
          !!host.closest('.wp-simple') &&
          body.clientHeight - (host.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop) >=
            longest * size * 1.09 + 96,
      );
    };

    function scroll(e: WheelEvent) {
      if (e.ctrlKey || !e.deltaY || !host?.classList.contains('wp-vertical') || !body || body.scrollWidth <= body.clientWidth) {
        return;
      }
      e.preventDefault();
      body.scrollLeft -= e.deltaY;
    }

    // 取消底部渐隐遮罩与行边缘缩放/倾斜，保证最后一行按钮清晰可点、文字原地稳定不抖动。
    body.style.removeProperty('--sk-top-fade');
    body.style.removeProperty('--sk-bottom-fade');
    for (const row of host.querySelectorAll<HTMLElement>('.wp-row')) {
      row.style.removeProperty('--sk-taper');
      row.style.removeProperty('--sk-tilt');
    }

    fit();
    const resize = new ResizeObserver(fit);
    const view = new MutationObserver(fit);
    const panel = host.closest('.wp-panel');
    if (panel) view.observe(panel, { attributes: true, attributeFilter: ['class'] });
    resize.observe(body);
    resize.observe(host);
    body.addEventListener('wheel', scroll, { passive: false });
    return () => {
      view.disconnect();
      resize.disconnect();
      body.removeEventListener('wheel', scroll);
    };
  }, [items, p, single]);

  return { ref, vertical };
}

export function ListArt({ items, onOpen }: { items: TodoItem[]; onOpen: (id: string) => void }) {
  const p = useAppearance();
  const disc = useRef<HTMLButtonElement>(null);
  const [track, setTrack] = useState('');
  const active = items.find((t) => t.id === track) ?? items[0];

  useEffect(() => {
    const button = disc.current;
    if (!button || !active) return;
    const cue = (e: WheelEvent) => {
      if (e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      const list = button.closest('.wp-list')!;
      const rows = [...list.querySelectorAll<HTMLElement>('.wp-row')];
      const current = rows.findIndex((r) => r.dataset.todoId === active.id);
      const row = rows[(current + rows.length + Math.sign(e.deltaY)) % rows.length];
      if (!row) return;
      setTrack(row.dataset.todoId!);
      row.scrollIntoView({ block: 'nearest' });
      if (!motionOff()) {
        button.animate([{ rotate: '0deg' }, { rotate: 'var(--sk-turn)' }], {
          duration: [345, 310, 238][getLook(p, 'panel').motion],
        });
      }
    };
    button.addEventListener('wheel', cue, { passive: false });
    return () => button.removeEventListener('wheel', cue);
  }, [active, p]);

  useLayoutEffect(() => {
    const list = disc.current?.closest('.wp-list');
    if (!list) return;
    const activeId = active?.id ?? '';
    for (const node of list.querySelectorAll<HTMLElement>('.wp-row')) {
      node.classList.toggle('wp-cued', !!track && node.dataset.todoId === activeId);
    }
    return () => list.querySelector('.wp-cued')?.classList.remove('wp-cued');
  }, [track, active, items, p.skin]);

  if (p.skin !== 'vinyl' || !active) return null;
  return (
    <div className="wp-turntable">
      <div className="wp-player">
        <button
          type="button"
          className="wp-disc"
          ref={disc}
          aria-label={'打开 ' + active.title}
          onClick={() => onOpen(active.id)}
          title={'滚轮选曲 · ' + active.title}
        >
          <b />
        </button>
        <i className="wp-needle" aria-hidden="true" />
        <span className="wp-sr-only" role="status" aria-live="polite">
          {track ? `当前选曲：${active.title}` : ''}
        </span>
      </div>
    </div>
  );
}
