/**
 * 一次性快捷推迟：1 小时后 / 今天下班前 / 明天上午 + 自定义。
 *
 * 推迟只改下次提醒，不改截止时间（设计文档 6.2）。
 */

import React, { useEffect, useState } from 'react';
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

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose(); }
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [onClose]);

  return (
    <div className="wp-scrim" onClick={e => {e.stopPropagation(); onClose();}}>
    <div className="wp-popover wp-postpone" onClick={(e) => e.stopPropagation()}>
      <div className="wp-popover-title">{UI.postpone}</div>
      <button type="button" className="wp-menu-item" onClick={() => onPreset('1h')}>
        {UI.postpone1h}
      </button>
      <button type="button" className="wp-menu-item" onClick={() => onPreset('offWork')}>
        {UI.postponeOffWork}
      </button>
      <button type="button" className="wp-menu-item" onClick={() => onPreset('tomorrowMorning')}>
        {UI.postponeTomorrow}
      </button>
      <div className="wp-menu-sep" />
      {customOpen ? (
        <div className="wp-postpone-custom">
          <input
            type="datetime-local"
            className="wp-input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={UI.postponeCustom}
          />
          <div className="wp-popover-actions">
            <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="wp-btn wp-btn--primary wp-btn--tiny"
              onClick={() => {
                const iso = fromLocalInput(value);
                if (iso) onCustom(iso);
              }}
              disabled={!value || Date.parse(value) <= Date.now()}
            >
              确定
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="wp-menu-item" onClick={() => setCustomOpen(true)}>
          {UI.postponeCustom}
        </button>
      )}
    </div>
    </div>
  );
}
