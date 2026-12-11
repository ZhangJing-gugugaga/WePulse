/**
 * 设置 · 微信与读取：检测、选群、昵称、回溯、覆盖。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { ConfigView, CoverageView, GroupSelection, GroupView, WxDetect } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI, PATH_SETUP } from '../../lib/labels';
import { daysAgo, formatDateOnly, formatDateTime, fromLocalInput, toIsoLocal } from '../../lib/format';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import { PathSetupGuide } from '../onboarding/PathSetupGuide';
import { needsPathSetup, isNotLoggedInYet } from '../onboarding/needsPathSetup';

export interface WeChatReadProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

export function WeChatRead({ cfg, onChanged }: WeChatReadProps): React.ReactElement {
  const [detect, setDetect] = useState<WxDetect | null>(null);
  const [groups, setGroups] = useState<GroupView[]>(cfg.groups);
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [keyword, setKeyword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');
  const [backfillGroup, setBackfillGroup] = useState('');
  const [backfillFrom, setBackfillFrom] = useState('');
  const [backfillTo, setBackfillTo] = useState('');

  const load = useCallback(async () => {
    try {
      const [d, g, c] = await Promise.all([
        invokeCmd('wx_detect', {}),
        invokeCmd('groups_list', {}),
        invokeCmd('coverage_list', {}),
      ]);
      setDetect(d);
      setGroups(g);
      setCoverages(c);
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const apply = async (selections: GroupSelection[]): Promise<void> => {
    try {
      const res = await invokeCmd('groups_apply', { selections });
      setGroups(res);
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const startBackfill = async (): Promise<void> => {
    setBusy(true);
    setError('');
    setTip('');
    try {
      const args: { trigger: 'backfill'; groupIds?: string[]; from?: string; to?: string } = {
        trigger: 'backfill',
      };
      if (backfillGroup) args.groupIds = [backfillGroup];
      const f = fromLocalInput(backfillFrom);
      if (f) args.from = f;
      const t = fromLocalInput(backfillTo);
      if (t) args.to = t;
      await invokeCmd('read_start', args);
      setTip('回溯已开始，结果会安静进入清单');
      await load();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const filtered = groups.filter((g) =>
    keyword.trim() ? g.name.toLowerCase().includes(keyword.trim().toLowerCase()) : true,
  );

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">微信与读取</h2>

      {error ? <div className="wp-error">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">连接状态</div>
        {detect?.available ? (
          <>
            <div className="wp-card-row">帐号：{detect.accountMasked ?? '—'}</div>
            <div className="wp-card-row">微信版本：{detect.wxVersion ?? '—'}</div>
            {detect.lastOkReadAt ? (
              <div className="wp-card-row">上次成功读取：{formatDateTime(detect.lastOkReadAt)}</div>
            ) : null}
          </>
        ) : needsPathSetup(detect) ? (
          <PathSetupGuide
            hint={detect?.hint}
            reason={detect?.reason}
            onDetect={(res) => setDetect(res)}
            onResolved={(res) => setDetect(res)}
          />
        ) : isNotLoggedInYet(detect) ? (
          <>
            <div className="wp-card-note">{PATH_SETUP.notLoggedIn.userMessage}</div>
            <div className="wp-card-note">下一步：{PATH_SETUP.notLoggedIn.nextAction}</div>
          </>
        ) : (
          <>
            <div className="wp-card-note">{detect?.reason?.userMessage ?? '还没有检测'}</div>
            <div className="wp-card-note">下一步：{detect?.reason?.nextAction ?? '点「重新检测」'}</div>
          </>
        )}
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void load()}>
            重新检测
          </button>
          {!detect?.available && !needsPathSetup(detect) ? <DiagnosticCopy /> : null}
        </div>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">读取节奏</div>
        <label className="wp-field">
          <span className="wp-field-label">方式</span>
          <select
            className="wp-input"
            value={cfg.read.mode}
            onChange={(e) =>
              void invokeCmd('cfg_patch', {
                patch: { read: { mode: e.target.value as ConfigView['read']['mode'] } },
              }).then(() => onChanged())
            }
          >
            <option value="manual">只在点「立即读取」时读</option>
            <option value="scheduled">定时自动读取</option>
          </select>
        </label>
        {cfg.read.mode === 'scheduled' ? (
          <label className="wp-field">
            <span className="wp-field-label">间隔（分钟）</span>
            <input
              className="wp-input"
              type="number"
              min={5}
              max={240}
              value={cfg.read.intervalMinutes}
              onChange={(e) =>
                void invokeCmd('cfg_patch', {
                  patch: { read: { intervalMinutes: Math.max(5, Number(e.target.value) || 15) } },
                }).then(() => onChanged())
              }
            />
            <span className="wp-field-hint">
              当前频率下，临时要答复的事最多会晚 {cfg.read.intervalMinutes} 分钟提醒。
            </span>
          </label>
        ) : null}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">选群与昵称</div>
        <input
          className="wp-input"
          value={keyword}
          placeholder={UI.searchGroupPlaceholder}
          onChange={(e) => setKeyword(e.target.value)}
          aria-label={UI.searchGroupPlaceholder}
        />
        <ul className="wp-group-list">
          {filtered.map((g) => (
            <li key={g.id} className="wp-group-item">
              <label className="wp-group-main">
                <input
                  type="checkbox"
                  checked={g.selected}
                  onChange={(e) => void apply([{ groupId: g.id, selected: e.target.checked }])}
                />
                <span className="wp-group-name">{g.name}</span>
              </label>
              <label className="wp-group-pause">
                <input
                  type="checkbox"
                  checked={g.paused}
                  onChange={(e) => void apply([{ groupId: g.id, paused: e.target.checked }])}
                />
                <span>{UI.paused}</span>
              </label>
              <label className="wp-group-policy">
                <select
                  className="wp-input wp-input--tiny"
                  value={g.policy}
                  onChange={(e) =>
                    void apply([{ groupId: g.id, policy: e.target.value as GroupView['policy'] }])
                  }
                >
                  <option value="all">全部启用</option>
                  <option value="taskOnly">只提任务</option>
                  <option value="intelOnly">只收情报</option>
                  <option value="paused">暂停</option>
                </select>
              </label>
              <input
                className="wp-input wp-input--tiny wp-group-alias"
                value={g.myAliases.join('、')}
                placeholder={UI.myNickname}
                onChange={(e) =>
                  void apply([
                    {
                      groupId: g.id,
                      myAliases: e.target.value
                        .split(/[、,，\s]+/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    },
                  ])
                }
              />
            </li>
          ))}
        </ul>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">覆盖情况</div>
        {coverages.length === 0 ? (
          <div className="wp-muted">还没有读到任何内容</div>
        ) : (
          <ul className="wp-cov-list">
            {coverages.map((c) => (
              <li key={c.groupId} className="wp-cov-item">
                <span className="wp-cov-name">{c.groupName}</span>
                <span className="wp-cov-range">
                  {formatDateOnly(c.coveredFrom)} ~ {formatDateOnly(c.coveredTo)}
                </span>
                {c.gaps.map((g, i) => (
                  <span className="wp-cov-gap" key={i}>
                    缺 {formatDateOnly(g.from)} 至 {formatDateOnly(g.to)}：{g.reason}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">手动回溯</div>
        <p className="wp-card-note">指定群和起止时间，把遗漏的事找出来。已有的待办照常使用。</p>
        <div className="wp-form-row">
          <label className="wp-field">
            <span className="wp-field-label">群</span>
            <select className="wp-input" value={backfillGroup} onChange={(e) => setBackfillGroup(e.target.value)}>
              <option value="">全部已选群</option>
              {groups
                .filter((g) => g.selected)
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="wp-field">
            <span className="wp-field-label">从</span>
            <input
              type="datetime-local"
              className="wp-input"
              value={backfillFrom}
              onChange={(e) => setBackfillFrom(e.target.value)}
            />
          </label>
          <label className="wp-field">
            <span className="wp-field-label">到</span>
            <input
              type="datetime-local"
              className="wp-input"
              value={backfillTo}
              onChange={(e) => setBackfillTo(e.target.value)}
            />
          </label>
        </div>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--ghost" onClick={() => setBackfillFrom(toIsoLocal(daysAgo(3)).slice(0, 16))}>
            填入最近 3 天
          </button>
          <button type="button" className="wp-btn wp-btn--primary" onClick={() => void startBackfill()} disabled={busy}>
            开始回溯
          </button>
        </div>
      </div>
    </section>
  );
}
