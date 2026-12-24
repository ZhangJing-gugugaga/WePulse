/**
 * 设置 · 提醒：提醒节奏、免打扰、下班时间、暂停提醒。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfigView, NotifyStatus } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI } from '../../lib/labels';
import { formatDateTime } from '../../lib/format';
import { setFollowUpReminders, usePmStore } from '../../lib/pmMeta';

export interface RemindersProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

export function Reminders({ cfg, onChanged }: RemindersProps): React.ReactElement {
  const pm = usePmStore();
  const [status, setStatus] = useState<NotifyStatus | null>(null);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');
  const [updating, setUpdating] = useState(false);
  const [statusError, setStatusError] = useState('');
  const latestStatus = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++latestStatus.current;
    setStatusError('');
    try {
      const next = await invokeCmd('notify_status', {});
      if (id === latestStatus.current) setStatus(next);
    } catch (e) {
      if (id === latestStatus.current) setStatusError(toAppError(e).userMessage);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => { setTip(''); void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => { latestStatus.current++; window.removeEventListener('focus', onFocus); };
  }, [refresh]);

  useEffect(() => {
    if (!status?.paused || !status.until) return;
    const delay = Date.parse(status.until) - Date.now();
    if (!Number.isFinite(delay)) return;
    const timer = window.setTimeout(() => { setTip(''); void refresh(); }, Math.max(1000, delay + 200));
    return () => window.clearTimeout(timer);
  }, [status?.paused, status?.until, refresh]);

  const patch = async (p: Partial<ConfigView['reminders']>): Promise<void> => {
    setError('');
    setTip('');
    try {
      await invokeCmd('cfg_patch', { patch: { reminders: p } });
      await onChanged();
      if (p.leadMinutes !== undefined) setTip('提前提醒时间已保存。');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const changePause = async (minutes?: number): Promise<void> => {
    setUpdating(true);
    latestStatus.current++;
    setError('');
    setTip('');
    try {
      if (minutes) await invokeCmd('notify_pause', { minutes });
      else await invokeCmd('notify_resume', {});
      await refresh();
      if (!minutes) setTip(cfg.reminders.enabled ? '已解除临时暂停。免打扰设置仍然生效。' : '已解除临时暂停。到期提醒仍处于关闭状态。');
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally { setUpdating(false); }
  };

  const r = cfg.reminders;

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">提醒</h2>
      <p className="wp-section-sub">到点提醒、免打扰和临时暂停都集中在这里，急事仍以微信本身为准。</p>
      {error ? <div className="wp-error" role="alert">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral" role="status">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">什么时候提醒我</div>
        {status && <p className={status.systemAllowed === false || status.lastFailure ? 'wp-error' : 'wp-card-note'}>
          {status.systemAllowed === false ? 'Windows 已关闭通知。请前往系统设置 → 系统 → 通知，允许 WePulse 发送通知。'
            : status.systemAllowed ? 'Windows 允许通知。系统免打扰或专注模式仍可能隐藏横幅。'
            : '暂时无法确认 Windows 通知权限，可在系统设置 → 系统 → 通知中检查。'}
          {status.lastFailure && <> 最近一次提交失败于 {formatDateTime(status.lastFailure)}，仍在提醒时段内的事项会自动重试。</>}
          <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => void refresh()}>重新检查</button>
        </p>}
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
            max={1440}
            key={r.leadMinutes}
            defaultValue={r.leadMinutes}
            onBlur={e => {
              const leadMinutes = Number(e.target.value);
              if (e.target.value && Number.isInteger(leadMinutes) && leadMinutes >= 0 && leadMinutes <= 1440) {
                if (leadMinutes !== r.leadMinutes) void patch({ leadMinutes });
              } else {
                setError('请填写 0 到 1440 之间的整数，已保留原值。');
                e.target.value = String(r.leadMinutes);
              }
            }}
          />
          <span className="wp-field-hint">对有明确钟点的「待我处理」与已设定时间的提醒生效；过期后只在清单置顶，不重复弹窗。</span>
        </label>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={pm.followUpReminders}
            disabled={!r.enabled}
            onChange={(e) => {
              setFollowUpReminders(e.target.checked);
              setTip(e.target.checked ? '已开启跟进与催办到点提醒（交付时间与下次检查时间各自保留）。' : '已关闭跟进事项到点提醒。');
            }}
          />
          <span>等别人交付的事，到约定时间或下次检查时间也提醒我</span>
        </label>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={r.highUrgencyCard}
            disabled={!r.enabled}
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
        <p className="wp-card-note" role="status">
          {!r.dndFrom || !r.dndTo ? '免打扰未开启。填好起止时间后生效。' :
            r.dndFrom === r.dndTo ? '起止时间相同，免打扰未开启。' :
              '每天 ' + r.dndFrom + ' 至 ' + (r.dndFrom > r.dndTo ? '次日 ' : '') + r.dndTo + ' 不主动提醒，任务照常进入清单。'}
        </p>
        {(r.dndFrom || r.dndTo) && <button type="button" className="wp-btn" onClick={() => void patch({dndFrom:'',dndTo:''})}>清除免打扰时段</button>}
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
        {statusError ? <div role="alert" className="wp-error">{statusError} <button type="button" className="wp-btn" onClick={() => void refresh()}>重新获取提醒状态</button></div>
          : !status ? <p className="wp-muted" role="status">正在获取提醒状态…</p> : status.paused ? (
          <>
            <div className="wp-card-row" role="status">已暂停，到 {formatDateTime(status.until)} 解除暂停</div>
            <div className="wp-card-actions">
              <button type="button" className="wp-btn wp-btn--primary" disabled={updating} onClick={() => void changePause()}>
                {UI.resume}
              </button>
            </div>
          </>
        ) : (
          <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--ghost" disabled={updating} onClick={() => void changePause(30)}>
              暂停 30 分钟
            </button>
            <button type="button" className="wp-btn wp-btn--ghost" disabled={updating} onClick={() => void changePause(120)}>
              暂停 2 小时
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
