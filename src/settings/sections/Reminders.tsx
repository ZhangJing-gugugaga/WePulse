/**
 * 设置 · 提醒：提醒节奏、免打扰、下班时间、暂停提醒。
 */

import React, { useEffect, useState } from 'react';
import type { ConfigView, NotifyStatus } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI } from '../../lib/labels';
import { formatDateTime } from '../../lib/format';

export interface RemindersProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

export function Reminders({ cfg, onChanged }: RemindersProps): React.ReactElement {
  const [status, setStatus] = useState<NotifyStatus | null>(null);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');

  useEffect(() => {
    void invokeCmd('notify_status', {})
      .then(setStatus)
      .catch(() => {
        /* 拿不到状态时按未暂停处理 */
      });
  }, []);

  const patch = async (p: Partial<ConfigView['reminders']>): Promise<void> => {
    try {
      await invokeCmd('cfg_patch', { patch: { reminders: p } });
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const pause = async (minutes: number): Promise<void> => {
    try {
      await invokeCmd('notify_pause', { minutes });
      const s = await invokeCmd('notify_status', {});
      setStatus(s);
      setTip(`已暂停提醒，到 ${formatDateTime(s.until)} 恢复`);
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const resume = async (): Promise<void> => {
    try {
      await invokeCmd('notify_resume', {});
      const s = await invokeCmd('notify_status', {});
      setStatus(s);
      setTip('已恢复提醒');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const r = cfg.reminders;

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">提醒</h2>
      {error ? <div className="wp-error">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">提醒节奏</div>
        <label className="wp-switch">
          <input type="checkbox" checked={r.enabled} onChange={(e) => void patch({ enabled: e.target.checked })} />
          <span>开启到期提醒</span>
        </label>
        <label className="wp-field">
          <span className="wp-field-label">提前多久提醒（分钟）</span>
          <input
            className="wp-input"
            type="number"
            min={0}
            max={240}
            value={r.leadMinutes}
            onChange={(e) => void patch({ leadMinutes: Math.max(0, Number(e.target.value) || 0) })}
          />
          <span className="wp-field-hint">只对有明确钟点的「待我处理」生效；过期后只在清单置顶，不重复弹窗。</span>
        </label>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={r.highUrgencyCard}
            onChange={(e) => void patch({ highUrgencyCard: e.target.checked })}
          />
          <span>临时要答复的事，用桌面小卡片提醒我</span>
        </label>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">免打扰</div>
        <div className="wp-form-row">
          <label className="wp-field">
            <span className="wp-field-label">从</span>
            <input
              className="wp-input"
              type="time"
              value={r.dndFrom ?? ''}
              onChange={(e) => void patch({ dndFrom: e.target.value })}
            />
          </label>
          <label className="wp-field">
            <span className="wp-field-label">到</span>
            <input
              className="wp-input"
              type="time"
              value={r.dndTo ?? ''}
              onChange={(e) => void patch({ dndTo: e.target.value })}
            />
          </label>
        </div>
        <p className="wp-card-note">免打扰期间消息照常进清单，只是不弹提醒。</p>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">作息时间</div>
        <div className="wp-form-row">
          <label className="wp-field">
            <span className="wp-field-label">上班时间</span>
            <input
              className="wp-input"
              type="time"
              value={r.workStart}
              onChange={(e) => void patch({ workStart: e.target.value })}
            />
          </label>
          <label className="wp-field">
            <span className="wp-field-label">下班时间</span>
            <input
              className="wp-input"
              type="time"
              value={r.offWork}
              onChange={(e) => void patch({ offWork: e.target.value })}
            />
          </label>
        </div>
        <p className="wp-card-note">「上班前」「下班前」这类说法按这里的时间换算。</p>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">临时暂停</div>
        {status?.paused ? (
          <>
            <div className="wp-card-row">已暂停，到 {formatDateTime(status.until)} 恢复</div>
            <div className="wp-card-actions">
              <button type="button" className="wp-btn wp-btn--primary" onClick={() => void resume()}>
                {UI.resume}
              </button>
            </div>
          </>
        ) : (
          <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void pause(30)}>
              暂停 30 分钟
            </button>
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void pause(120)}>
              暂停 2 小时
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
