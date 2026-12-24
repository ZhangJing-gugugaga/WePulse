/**
 * 一次性快捷推迟：1 小时后 / 今天下班前 / 明天上午 + 自定义。
 *
 * - 自动按上下剩余空间选定展开方向，常用选项完整露出，避免菜单内二次滚动条。
 * - 推迟只改下次提醒，不改截止时间。
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  /** 从右键菜单等任意位置打开时传入鼠标坐标，菜单原地展开而非跳到行尾闹钟按钮 */
  anchorPoint?: { x: number; y: number } | null;
}

export function PostponeMenu({ onPreset, onCustom, onClose, anchorPoint }: PostponeMenuProps): React.ReactElement {
  const [customOpen, setCustomOpen] = useState(false);
  const [value, setValue] = useState('');

  const dialog = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const prevCustom = useRef(false);
  const customOpenRef = useRef(false);
  customOpenRef.current = customOpen;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const anchorRef = useRef<HTMLElement | null>(null);
  const [hours, setHours] = useState<ReminderSettings>();
  const [now, setNow] = useState(Date.now);

  // 只挂载一次 showModal，绝不因 customOpen 切换 close/reopen 弹窗（防闪烁与焦点丢失）
  useLayoutEffect(() => {
    const node = dialog.current!;
    const trigger = document.activeElement;
    const fallback = node.parentElement?.querySelector<HTMLElement>('button[aria-expanded=true]') ?? (trigger instanceof HTMLElement ? trigger : null);
    anchorRef.current = fallback;
    if (!node.open) node.showModal();
    const position = () => {
      if (!node.open) return;
      const rect = anchorPoint
        ? { left: anchorPoint.x, right: anchorPoint.x, top: anchorPoint.y, bottom: anchorPoint.y, width: 0, height: 0 }
        : anchorRef.current?.getBoundingClientRect();
      const topLimit = 8;
      const bottomLimit = window.innerHeight - 8;
      const needed = node.scrollHeight + 4;
      const above = (rect?.top ?? topLimit) - topLimit - 6;
      const below = bottomLimit - (rect?.bottom ?? topLimit) - 6;

      const preferUp = below < needed && above > below;
      const y = preferUp
        ? (rect?.top ?? bottomLimit) - node.offsetHeight - 6
        : (rect?.bottom ?? topLimit) + 6;
      const clampedY = Math.max(topLimit, Math.min(y, bottomLimit - node.offsetHeight));
      node.style.maxHeight = `${bottomLimit - topLimit}px`;
      const rawX = anchorPoint ? anchorPoint.x - 24 : (rect?.right ?? window.innerWidth) - node.offsetWidth;
      const x = Math.max(8, Math.min(rawX, window.innerWidth - node.offsetWidth - 8));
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
      if (node.open) node.close();
      if (anchorRef.current?.isConnected) anchorRef.current.focus({ preventScroll: true });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 切换「自定义时间」只挪菜单位置并聚焦输入框，不关闭重开 dialog
  useLayoutEffect(() => {
    if (prevCustom.current !== customOpen) {
      prevCustom.current = customOpen;
      window.dispatchEvent(new Event('resize'));
      if (customOpen) {
        requestAnimationFrame(() => {
          inputRef.current?.focus({ preventScroll: true });
          inputRef.current?.select();
        });
      }
    }
  }, [customOpen]);

  useEffect(() => {
    const onEscCapture = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (customOpenRef.current) setCustomOpen(false);
      else onCloseRef.current();
    };
    window.addEventListener('keydown', onEscCapture, true);
    return () => window.removeEventListener('keydown', onEscCapture, true);
  }, []);

  useEffect(() => {
    void invokeCmd('cfg_get', {}).then((cfg) => setHours(cfg.reminders)).catch(() => {});
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const date = new Date(now);
  const time = [date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  const afterHours = hours && hours.offWork <= time;
  const valid = Date.parse(value) > now;

  return createPortal(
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
            ref={inputRef}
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
    </dialog>,
    document.body,
  );
}
