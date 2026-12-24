import { AlertTriangle } from 'lucide-react';
import { ChatFilters } from '../../components/ChatFilters';
import { chatKind, filterChats, type ChatFilter } from '../../lib/conversations';
/**
 * 设置 · 微信与读取：检测、选群、昵称、回溯、覆盖。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConfigView, CoverageView, GroupSelection, GroupView, ReadStateView, WxDetect } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI } from '../../lib/labels';
import { daysAgo, fromLocalInput, toIsoLocal, toLocalInput } from '../../lib/format';
import { WeChatConnection } from '../onboarding/WeChatConnection';
import { listenEvent } from '../../ipc/events';
import { backfillGroupIds, enabledForTasks, groupLabels, retryGroupIds, splitAliases } from '../onboarding/groupRules';
import { CoverageList } from '../CoverageList';
import { EVT } from '../../ipc/contract';
import { consumeSettingsGap } from '../../island/focusBridge';

export interface WeChatReadProps {
  cfg: ConfigView;
  onAuthorize: () => void;
  onUsage: () => void;
  onChanged: () => Promise<void>;
}

export function WeChatRead({ cfg, onChanged, onAuthorize, onUsage }: WeChatReadProps): React.ReactElement {
  const [detect, setDetect] = useState<WxDetect | null>(null);
  const [groups, setGroups] = useState<GroupView[]>(cfg.groups);
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [keyword, setKeyword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');
  const [backfillGroups, setBackfillGroups] = useState<string[] | null>(null);
  const [read, setRead] = useState<ReadStateView | null>(null);
  const [lastRun, setLastRun] = useState<{ id: string; from: string; to: string; ids: string[] }>();
  const [changing, setChanging] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const request = useRef(0);
  const statusRequest = useRef(0);
  const fromInput = useRef<HTMLInputElement>(null);
  const runningId = read?.running && read.trigger === 'backfill' ? read.runId : undefined;
  const names = useMemo(() => groupLabels(groups), [groups]);
  const [groupError, setGroupError] = useState('');
  const connected = !!detect?.available && cfg.privacy.wxRiskAccepted;
  const readable = connected && cfg.onboardDone && cfg.privacy.modelNoticeAccepted;
  const failedIds = retryGroupIds(read, lastRun?.id, lastRun?.ids ?? [], groups);
  const eligible = groups.filter(enabledForTasks);
  const selectedIds = backfillGroupIds(groups, backfillGroups);
  const [backfillFrom, setBackfillFrom] = useState('');
  const [backfillTo, setBackfillTo] = useState('');

  const load = useCallback(async () => {
    const id = ++request.current;
    const statusId = ++statusRequest.current;
    try {
      const [g, c, status] = await Promise.all([
        invokeCmd('groups_list', {}),
        invokeCmd('coverage_list', {}),
        invokeCmd('read_state', {}),
      ]);
      if (id !== request.current) return;
      setGroupError('');
      setGroups(g);
      setCoverages(c);
      if (statusId === statusRequest.current) setRead(status);
    } catch (e) {
      if (id === request.current) setGroupError(toAppError(e).userMessage);
    }
  }, []);

  useEffect(() => {
    void load();
    const pendingGap = consumeSettingsGap();
    if (pendingGap) {
      setBackfillGroups([pendingGap.groupId]);
      setBackfillFrom(toLocalInput(pendingGap.from));
      const end = Math.min(Date.now(), Math.ceil(Date.parse(pendingGap.to) / 60_000) * 60_000);
      setBackfillTo(toLocalInput(toIsoLocal(new Date(end))));
      setTip('已自动带入未核对会话与起止时间，可直接点「开始回溯」补查。');
      requestAnimationFrame(() => fromInput.current?.focus());
    }
    const refresh = () => void load();
    const progress = listenEvent(EVT.readProgress, () => {
      const id = ++statusRequest.current;
      void invokeCmd('read_state', {}).then(snapshot => {
        if (id === statusRequest.current) setRead(snapshot);
      }).catch(() => {
        if (id === statusRequest.current) void load();
      });
    });
    const done = listenEvent(EVT.readFinished, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      request.current++;
      statusRequest.current++;
      progress();
      done();
      window.removeEventListener('focus', refresh);
    };
  }, [load]);

  useEffect(() => {
    if (!read?.running) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [read?.running, load]);

  const discover = async () => {
    if (!connected || discovering) return;
    setDiscovering(true);
    setError('');
    try {
      const fresh = await invokeCmd('groups_discover', {}, 180_000);
      setGroups(fresh);
      await Promise.all([onChanged(), load()]);
    } catch (e) {
      const issue = toAppError(e);
      setError(issue.userMessage + '。' + issue.nextAction + '。下方保留上次会话列表。');
    } finally { setDiscovering(false); }
  };

  const [saved, setSaved] = useState('');
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(''), 1800);
    return () => clearTimeout(timer);
  }, [saved]);
  const patchRead = async (read: Partial<ConfigView['read']>) => {
    setError('');
    try {
      await invokeCmd('cfg_patch', { patch: { read } });
      await onChanged();
      if (read.intervalMinutes) setSaved('interval');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const apply = async (selections: GroupSelection[]): Promise<void> => {
    setError('');
    setChanging(true);
    try {
      const res = await invokeCmd('groups_apply', { selections });
      setGroups(res);
      await Promise.all([onChanged(), load()]);
      if (selections[0]?.myAliases) setSaved(selections[0].groupId);
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally { setChanging(false); }
  };

  const startBackfill = async (retry = false): Promise<void> => {
    setBusy(true);
    setError('');
    setTip('');
    try {
      const from = retry ? lastRun?.from : fromLocalInput(backfillFrom);
      const to = retry ? lastRun?.to : fromLocalInput(backfillTo);
      const ids = retry ? failedIds : selectedIds;
      if (!from || !to || Date.parse(from) >= Date.parse(to)) {
        setTip('请填写起止时间，结束时间要晚于开始时间。');
        return;
      }
      if (Date.parse(to) > Date.now()) {
        setTip('结束时间不能晚于现在，请核对后重试。');
        return;
      }
      if (!readable || !ids.length || read?.running) return;
      const result = await invokeCmd('read_start', { trigger: 'backfill', from, to, groupIds: ids });
      setLastRun({id: result.runId, from, to, ids});
      await load();
    } catch (e) {
      const issue = toAppError(e);
      setTip(issue.userMessage + '。' + issue.nextAction);
    } finally {
      setBusy(false);
    }
  };

  const [filter, setFilter] = useState<ChatFilter>('all');
  const filtered = filterChats(groups, filter, keyword);

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">微信与读取</h2>

      {error ? <div className="wp-error">{error}</div> : null}
      <WeChatConnection onDetect={setDetect}/>
      {groupError && <div className="wp-error" role="alert">{groupError} <button type="button" className="wp-btn" onClick={() => void load()}>重新加载会话列表</button></div>}
      {detect?.available && !readable && <div className="wp-access-note" role="status">
        <span className="wp-access-note-msg">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{!cfg.onboardDone ? '完成首次设置后才会按计划检查所选会话。' :
            !connected ? '本机读取授权已关闭。' : '会话内容外发已关闭，识别暂停。'}</span>
        </span>
        <button type="button" className="wp-btn" onClick={onAuthorize}>{cfg.onboardDone ? '核对授权' : '前往首次设置'}</button>
      </div>}

      <div className="wp-card">
        <div className="wp-card-title">读取节奏</div>
        <label className="wp-field">
          <span className="wp-field-label">方式</span>
          <select
            className="wp-input"
            value={cfg.read.mode}
            onChange={(e) => void patchRead({mode: e.target.value as ConfigView['read']['mode']})}
          >
            <option value="manual">只在点「立即读取」时读</option>
            <option value="scheduled" disabled={!readable}>定时自动读取</option>
          </select>
        </label>
        {cfg.read.mode === 'scheduled' ? (
          <label className="wp-field">
            <span className="wp-field-label">检查间隔</span>
            <span className="wp-interval-row">
              <input
                className="wp-input wp-interval-input" inputMode="numeric"
                type="number"
                min={5}
                max={1440}
                aria-label="间隔（分钟）"
                key={cfg.read.intervalMinutes}
                defaultValue={cfg.read.intervalMinutes}
                onBlur={e => {
                  const minutes = Number(e.target.value);
                  if (Number.isInteger(minutes) && minutes >= 5 && minutes <= 1440) {
                    if (minutes !== cfg.read.intervalMinutes) void patchRead({intervalMinutes: minutes});
                  } else {
                    e.target.value = String(cfg.read.intervalMinutes);
                    setError('间隔应为 5 至 1440 分钟的整数，已保留原设置。');
                  }
                }}
              />
              <span className="wp-interval-unit">分钟</span>{saved === 'interval' && <small role="status">✓ 已保存</small>}
            </span>
            <span className="wp-field-hint">
              {!readable || !eligible.length ? '已保留间隔偏好。需先完成连接、确认授权、完成首次设置并启用会话，才能定时检查。' :
                '计划每 ' + cfg.read.intervalMinutes + ' 分钟检查一次。微信同步和识别也需要时间，急事请留意微信。'}
            </span>
          </label>
        ) : null}
      </div>

      <div className="wp-card">
        <div className="wp-settings-row"><div className="wp-card-title">群聊、私聊与昵称</div>
          <button type="button" className="wp-btn" disabled={!connected || discovering || changing || read?.running}
            onClick={() => void discover()}>{discovering ? '正在更新…' : '刷新会话列表'}</button>
        </div>
        <p className="wp-card-note">勾选后立即生效。同名群请核对尾号，不确定时先不要勾选。暂停或取消勾选后，保留已有待办，停止该会话的读取和提醒。</p>
        <input
          className="wp-input"
          value={keyword}
          placeholder="搜索群聊或私聊"
          onChange={(e) => setKeyword(e.target.value)}
          aria-label="搜索群聊或私聊"
        />
        {filtered.length === 0 && <p className="wp-muted">{keyword ? '没有匹配的会话，请换个关键词。' : '暂无可选会话。连接微信后，继续首次设置以获取会话列表。'}</p>}
        <ChatFilters value={filter} onChange={setFilter} />
        <ul className="wp-group-list">
          {filtered.map((g) => (
            <li key={g.id} className="wp-group-item">
              <label className="wp-group-main">
                <input
                  type="checkbox"
                  checked={g.selected}
                  disabled={changing || discovering || (!g.selected && !readable)}
                  onChange={(e) => void apply([{ groupId: g.id, selected: e.target.checked }])}
                />
                <small className="wp-kind">{chatKind(g) === 'private' ? '私聊' : '群聊'}</small>
                <span className="wp-group-name">{names.get(g.id)}</span>
              </label>
              <label className="wp-group-policy">
                <select
                  className="wp-input wp-input--tiny"
                  aria-label={names.get(g.id) + " 的读取方式"}
                  value={g.paused ? 'paused' : g.policy} disabled={changing || discovering || !g.selected || (!readable && (g.paused || g.policy === 'paused'))}
                  onChange={(e) =>
                    void apply([{ groupId: g.id, paused: e.target.value === 'paused', policy: e.target.value as GroupView['policy'] }])
                  }
                >
                  <option disabled={!readable} value="all">全部启用</option>
                  <option disabled={!readable} value="taskOnly">只提任务</option>
                  <option value="paused">暂停</option>
                </select>
              </label>
              <input
                className="wp-input wp-input--tiny wp-group-alias"
                key={g.myAliases.join('、')}
                defaultValue={g.myAliases.join('、')}
                placeholder={UI.myNickname}
                aria-label={names.get(g.id) + ' 中我的昵称'}
                onBlur={e => {
                  const myAliases = splitAliases(e.target.value);
                  if (myAliases.join('、') !== g.myAliases.join('、')) void apply([{ groupId: g.id, myAliases }]);
                }}
              />
              {saved === g.id && <small className="wp-group-saved" role="status">✓ 已保存</small>}
            </li>
          ))}
        </ul>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">各会话读取记录</div>
        <CoverageList groups={eligible} records={coverages} read={read}
          onGap={readable && !read?.running ? (group, gap) => {
            setBackfillGroups([group.id]);
            setBackfillFrom(toLocalInput(gap.from));
            const end = Math.min(Date.now(), Math.ceil(Date.parse(gap.to) / 60_000) * 60_000);
            setBackfillTo(toLocalInput(toIsoLocal(new Date(end))));
            setTip('已填入一个会话的待核实时间，按分钟取整。请核对后开始回溯。');
            fromInput.current?.focus();
          } : undefined} />
        {!!read?.pendingAnalysis && <button type="button" className="wp-btn" onClick={onUsage}>检查密钥与用量</button>}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">手动回溯</div>
        <p className="wp-card-note">指定会话和起止时间，把遗漏的事找出来。已有的待办照常使用。</p>
        {eligible.length ? <fieldset className="wp-backfill-groups">
          <legend>检查范围 · {selectedIds.length} 个会话</legend>
          <label><input type="checkbox" checked={selectedIds.length === eligible.length}
            onChange={e => setBackfillGroups(e.target.checked ? null : [])}/>全部启用会话</label>
          {eligible.map(group => <label key={group.id}>
            <input type="checkbox" checked={selectedIds.includes(group.id)}
              onChange={e => setBackfillGroups(e.target.checked ? [...selectedIds, group.id] : selectedIds.filter(id => id !== group.id))}/>
            {names.get(group.id)}
          </label>)}
        </fieldset> : <p className="wp-muted">请先选择至少一个启用中的会话。</p>}
        <div className="wp-form-row">
          <label className="wp-field">
            <span className="wp-field-label">从</span>
            <input
              type="datetime-local"
              className="wp-input"
              ref={fromInput} value={backfillFrom}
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
          <button type="button" className="wp-btn wp-btn--ghost" onClick={() => { setBackfillFrom(toIsoLocal(daysAgo(3)).slice(0, 16)); setBackfillTo(toIsoLocal(new Date()).slice(0, 16)); }}>
            填入最近 3 天
          </button>
          <button type="button" className="wp-btn wp-btn--primary" onClick={() => void startBackfill()} disabled={busy || changing || discovering || !!groupError || !read || read.running || !readable || !selectedIds.length}>
            开始回溯
          </button>
          {!!failedIds.length && <button type="button" className="wp-btn" disabled={busy || changing || discovering || !!groupError || !readable}
            onClick={() => void startBackfill(true)}>按原时段重试 {failedIds.length} 个失败会话</button>}
          {runningId && <button type="button" className="wp-btn" onClick={() => void invokeCmd('read_cancel', {runId: runningId})
            .then(() => {setTip('已请求停止回溯。'); return load();})
            .catch(e => setTip(toAppError(e).userMessage))}>停止回溯</button>}
        </div>
        {!readable && <p className="wp-card-note">连接并确认读取范围后才能回溯。</p>}
        {read?.running && <p role="status" className="wp-card-note">
          {runningId ? '正在回溯' : '已有读取任务进行中'} · 已处理 {read.doneGroups} / {read.totalGroups} 个会话，关闭设置可以继续。
        </p>}
        {tip && <div role="status" className="wp-card-note">{tip}</div>}
        {!tip && !read?.running && lastRun && read?.runId === lastRun.id && <div role="status" className="wp-card-note">
          {lastRun.ids.every(id => read.perGroup.some(g => g.groupId === id && g.phase === 'done'))
            ? '本机回溯已结束，请核对各会话记录和未核实的时段。'
            : '本次回溯未全部完成，请核对上方各会话记录。'}
        </div>}
      </div>
    </section>
  );
}
