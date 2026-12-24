/**
 * 一次性快捷推迟：1 小时后 / 今天下班前 / 明天上午 + 自定义。
 *
 * - 自动按上下剩余空间选定展开方向，常用选项完整露出，避免菜单内二次滚动条。
 * - 推迟只改下次提醒，不改截止时间。
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarClock, Clock3, Moon, Sunrise, X } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { ReminderSettings } from '../ipc/contract';
import { UI } from '../lib/labels';
import { fromLocalInput } from '../lib/format';

export type PostponePreset = '1h' | 'offWork' | 'tomorrowMorning';

export interface PostponeMenuProps {
  onPreset: (preset: PostponePreset) => void;
  onCustom: (untilLocal: string) => void;
  onClose: () => void;
}

export function PostponeMenu({ onPreset, onCustom, onClose }: PostponeMenuProps): React.ReactElement {
  const [customOpen, setCustomOpen] = useState(false);
  const [value, setValue] = useState('');

  const dialog = useRef<HTMLDialogElement>(null);
  const [hours, setHours] = useState<ReminderSettings>();
  const [now, setNow] = useState(Date.now);

  useLayoutEffect(() => {
    const node = dialog.current!;
    const trigger = document.activeElement;
    const anchor = node.parentElement?.querySelector('button[aria-expanded=true]') ?? trigger;
    node.showModal();
    const position = () => {
      const rect = anchor?.getBoundingClientRect();
      const topLimit = 8;
      const bottomLimit = window.innerHeight - 8;
      const needed = node.scrollHeight + 4;
      const above = (rect?.top ?? topLimit) - topLimit - 6;
      const below = bottomLimit - (rect?.bottom ?? topLimit) - 6;

      // 优先放在能完整容纳菜单且不出现内部滚动条的一侧
      const preferUp = below < needed && above > below;
      let y: number;
      if (preferUp) {
        y = (rect?.top ?? bottomLimit) - node.offsetHeight - 6;
      } else {
        y = (rect?.bottom ?? topLimit) + 6;
      }
      // 若仍靠近边沿，微调使其完整落在可视区内（而非强压 maxHeight 制造双层滚动）
      const clampedY = Math.max(topLimit, Math.min(y, bottomLimit - node.offsetHeight));
      const maxH = bottomLimit - topLimit;
      node.style.maxHeight = `${maxH}px`;
      const x = Math.max(
        8,
        Math.min((rect?.right ?? window.innerWidth) - node.offsetWidth, window.innerWidth - node.offsetWidth - 8),
      );
      node.style.left = `${x}px`;
      node.style.top = `${clampedY}px`;
      const origin = Math.max(0, Math.min(node.offsetWidth, (rect?.left ?? x) - x));
      node.style.transformOrigin = `${origin}px ${preferUp ? 'bottom' : 'top'}`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(node);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      node.close();
      if (anchor instanceof HTMLElement) anchor.focus({ preventScroll: true });
    };
  }, [customOpen]);

  useEffect(() => {
    void invokeCmd('cfg_get', {}).then((cfg) => setHours(cfg.reminders)).catch(() => {});
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const date = new Date(now);
  const time = [date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  const afterHours = hours && hours.offWork <= time;
  const valid = Date.parse(value) > now;

  return (
    <dialog
      ref={dialog}
      className="wp-postpone"
      aria-label="推迟提醒"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          if (customOpen) setCustomOpen(false);
          else onClose();
          return;
        }
        if (!customOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
          const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.wp-menu-item:not(:disabled)')];
          if (!items.length) return;
          e.preventDefault();
          const idx = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(idx + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus();
        }
      }}
    >
      <h3>
        推迟提醒
        <button type="button" className="wp-icon-btn" onClick={onClose} aria-label="关闭">
          <X aria-hidden="true" size={15} />
        </button>
      </h3>
      <span className="wp-muted">只改提醒，截止时间保持不变</span>
      {customOpen ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const iso = fromLocalInput(value);
            if (iso && Date.parse(iso) > Date.now()) onCustom(iso);
            else setNow(Date.now());
          }}
        >
          <input
            autoFocus
            type="datetime-local"
            className="wp-input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={UI.postponeCustom}
          />
          <div className="wp-popover-actions">
            {value && !valid && <small>请选择未来时间</small>}
            <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => setCustomOpen(false)}>
              返回
            </button>
            <button type="submit" className="wp-btn wp-btn--primary wp-btn--tiny" disabled={!valid}>
              确定
            </button>
          </div>
        </form>
      ) : (
        <>
          <button type="button" className="wp-menu-item" onClick={() => onPreset('1h')}>
            <Clock3 aria-hidden="true" size={15} />
            {UI.postpone1h}
          </button>
          <button type="button" className="wp-menu-item" disabled={!hours || afterHours} onClick={() => onPreset('offWork')}>
            <Moon aria-hidden="true" size={15} />
            {UI.postponeOffWork}
            <small>{!hours ? '读取中' : afterHours ? '已过' : hours.offWork}</small>
          </button>
          <button type="button" className="wp-menu-item" disabled={!hours} onClick={() => onPreset('tomorrowMorning')}>
            <Sunrise aria-hidden="true" size={15} />
            {UI.postponeTomorrow}
            <small>{hours?.workStart ?? '读取中'}</small>
          </button>
          <div className="wp-menu-sep" />
          <button type="button" className="wp-menu-item" onClick={() => setCustomOpen(true)}>
            <CalendarClock aria-hidden="true" size={15} />
            {UI.postponeCustom}
          </button>
        </>
      )}
    </dialog>
  );
}
