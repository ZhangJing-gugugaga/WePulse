/**
 * 一次性快捷推迟：1 小时后 / 今天下班前 / 明天上午 + 自定义。
 *
 * 推迟只改下次提醒，不改截止时间（设计文档 6.2）。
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
      const top = (document.querySelector('.wp-panel-head')?.getBoundingClientRect().bottom ?? 0) + 4;
      const bottom = innerHeight - 8;
      const above = (rect?.top ?? top) - top - 6;
      const below = bottom - (rect?.bottom ?? top) - 6;
      const up = below < node.scrollHeight + 2 && above > below;
      const space = Math.max(above, below);
      node.style.maxHeight = Math.min(bottom - top, Math.max(110, space)) + 'px';
      const y = up ? (rect?.top ?? bottom) - node.offsetHeight - 6 : (rect?.bottom ?? top) + 6;
      const x = Math.max(8, Math.min((rect?.right ?? innerWidth) - node.offsetWidth, innerWidth - node.offsetWidth - 8));
      node.style.left = x + 'px';
      node.style.top = Math.max(top, Math.min(y, bottom - node.offsetHeight)) + 'px';
      const origin = Math.max(0, Math.min(node.offsetWidth, (rect?.left ?? x) - x));
      node.style.transformOrigin = origin + 'px ' + (up ? 'bottom' : 'top');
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
  }, []);

  useEffect(() => {
    void invokeCmd('cfg_get', {}).then(cfg => setHours(cfg.reminders)).catch(() => {});
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const date = new Date(now);
  const time = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
  const afterHours = hours && hours.offWork <= time;
  const valid = Date.parse(value) > now;

  return (
    <dialog ref={dialog} className="wp-postpone" aria-label="推迟提醒"
      onClick={e => {
        e.stopPropagation();
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose();
      }}
      onCancel={e => {e.preventDefault(); onClose();}}
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        e.preventDefault();
        if (customOpen) setCustomOpen(false); else onClose();
      }}>
      <h3>推迟提醒<button type="button" className="wp-icon-btn" onClick={onClose} aria-label="关闭"><X aria-hidden="true" size={16}/></button></h3>
      <span className="wp-muted">只改提醒，截止时间保持不变</span>
      {customOpen ? (
        <form onSubmit={e => {
          e.preventDefault();
          const iso = fromLocalInput(value);
          if (iso && Date.parse(iso) > Date.now()) onCustom(iso);
          else setNow(Date.now());
        }}>
          <input autoFocus type="datetime-local" className="wp-input" value={value}
            onChange={e => setValue(e.target.value)} aria-label={UI.postponeCustom}/>
          <div className="wp-popover-actions">
            {value && !valid && <small>请选择未来时间</small>}
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => setCustomOpen(false)}>返回</button>
            <button type="submit" className="wp-btn wp-btn--primary" disabled={!valid}>确定</button>
          </div>
        </form>
      ) : (
        <>
          <button type="button" className="wp-menu-item" onClick={() => onPreset('1h')}>
            <Clock3 aria-hidden="true" size={16}/>{UI.postpone1h}
          </button>
          <button type="button" className="wp-menu-item" disabled={!hours || afterHours} onClick={() => onPreset('offWork')}>
            <Moon aria-hidden="true" size={16}/>{UI.postponeOffWork}<small>{!hours ? '读取中' : afterHours ? '已过' : hours.offWork}</small>
          </button>
          <button type="button" className="wp-menu-item" disabled={!hours} onClick={() => onPreset('tomorrowMorning')}>
            <Sunrise aria-hidden="true" size={16}/>{UI.postponeTomorrow}<small>{hours?.workStart ?? '读取中'}</small>
          </button>
          <div className="wp-menu-sep" />
          <button type="button" className="wp-menu-item" onClick={() => setCustomOpen(true)}>
            <CalendarClock aria-hidden="true" size={16}/>{UI.postponeCustom}
          </button>
        </>
      )}
    </dialog>
  );
}
