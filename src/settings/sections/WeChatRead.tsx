import { SkinSelect } from '../../components/SkinSelect';
import { AlertTriangle } from 'lucide-react';
import { ChatFilters } from '../../components/ChatFilters';
import { chatKind, filterChats, type ChatFilter } from '../../lib/conversations';
/**
 * 设置 · 微信与读取：检测、选群、昵称、回溯、覆盖。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConfigView, CoverageView, GroupSelection, GroupView, ReadStateView, WxDetect } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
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
      setTip('已自动带入漏读的时间段，核对后点「开始补读」即可。');
      requestAnimationFrame(() => {
        const details = fromInput.current?.closest('details');
        if (details) details.open = true;
        fromInput.current?.focus();
      });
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
      <h2 className="wp-section-title">微信与群聊</h2>
      <p className="wp-section-sub">选择要整理的群聊和私聊，设置多久检查一次。未勾选的会话不参与整理。</p>

      {error ? <div className="wp-error">{error}</div> : null}
      <WeChatConnection onDetect={setDetect}/>
      {groupError && <div className="wp-error" role="alert">{groupError} <button type="button" className="wp-btn" onClick={() => void load()}>重新加载会话列表</button></div>}
      {detect?.available && !readable && <div className="wp-access-note" role="status">
        <span className="wp-access-note-msg">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{!cfg.onboardDone ? '完成首次引导后才会按计划自动整理。' :
            !connected ? '本机读取开关已关闭。' : 'AI 自动整理尚未开启，目前只保留手动待办。'}</span>
        </span>
        <button type="button" className="wp-btn" onClick={onAuthorize}>{cfg.onboardDone ? '去开启' : '去首次引导'}</button>
      </div>}

      <div className="wp-card">
        <div className="wp-card-title">自动整理</div>
        <label className="wp-field">
          <span className="wp-field-label">什么时候整理</span>
          <SkinSelect
            className="wp-input"
            aria-label="什么时候整理"
            value={cfg.read.mode}
            onChange={(v) => void patchRead({ mode: v as ConfigView['read']['mode'] })}
            options={[
              { value: 'manual', label: '手动整理（点按钮才读取）' },
              { value: 'scheduled', label: '定时自动整理', disabled: !readable },
            ]}
          />
        </label>
        {cfg.read.mode === 'scheduled' ? (
          <label className="wp-field">
            <span className="wp-field-label">每隔多久看一次</span>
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
                    setError('间隔请填 5 到 1440 之间的整数，已保留原数值。');
                  }
                }}
              />
              <span className="wp-interval-unit">分钟</span>{saved === 'interval' && <small role="status">✓ 已保存</small>}
            </span>
            <span className="wp-field-hint">
              {!readable || !eligible.length ? '完成连接、开启 AI 整理并勾选会话后，定时整理才会开始。' :
                '目前每 ' + cfg.read.intervalMinutes + ' 分钟看一次新消息。紧急消息请以微信本身为准。'}
            </span>
          </label>
        ) : null}
      </div>

      <div className="wp-card">
        <div className="wp-settings-row"><div className="wp-card-title">选择要整理的会话</div>
          <button type="button" className="wp-btn wp-btn--ghost" disabled={!connected || discovering || changing || read?.running}
            onClick={() => void discover()}>{discovering ? '正在刷新…' : '刷新列表'}</button>
        </div>
        <p className="wp-card-note">勾选的群聊和私聊共用 AI 整理授权，必要文字会发给所选服务。填写群昵称有助于识别点名找你的消息。</p>
        <input
          className="wp-input"
          value={keyword}
          placeholder="搜索群名或联系人"
          onChange={(e) => setKeyword(e.target.value)}
          aria-label="搜索群名或联系人"
        />
        {filtered.length === 0 && <p className="wp-muted">{keyword ? '没找到匹配的会话，换个词试试。' : '还没有会话列表。连接微信后刷新即可看到。'}</p>}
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
                <SkinSelect
                  className="wp-input wp-input--tiny"
                  aria-label={names.get(g.id) + ' 的整理方式'}
                  value={g.paused ? 'paused' : g.policy}
                  disabled={changing || discovering || !g.selected || (!readable && (g.paused || g.policy === 'paused'))}
                  onChange={(v) =>
                    void apply([{ groupId: g.id, paused: v === 'paused', policy: v as GroupView['policy'] }])
                  }
                  options={[
                    { value: 'all', label: '自动整理', disabled: !readable },
                    { value: 'taskOnly', label: '只挑明确的任务', disabled: !readable },
                    { value: 'paused', label: '暂停整理' },
                  ]}
                />
              </label>
              <input
                className="wp-input wp-input--tiny wp-group-alias"
                key={g.myAliases.join('、')}
                defaultValue={g.myAliases.join('、')}
                placeholder={chatKind(g) === 'private' ? '对方叫我…' : '群里叫我…'}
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

      <details className="wp-card wp-collapsible-card">
        <summary className="wp-card-title">最近整理情况与漏读补查</summary>
        <CoverageList groups={eligible} records={coverages} read={read}
          onGap={readable && !read?.running ? (group, gap) => {
            setBackfillGroups([group.id]);
            setBackfillFrom(toLocalInput(gap.from));
            const end = Math.min(Date.now(), Math.ceil(Date.parse(gap.to) / 60_000) * 60_000);
            setBackfillTo(toLocalInput(toIsoLocal(new Date(end))));
            setTip('已选好这个会话漏读的时间段，核对后点开始补读即可。');
            const details = fromInput.current?.closest('details');
            if (details) details.open = true;
            fromInput.current?.focus();
          } : undefined} />
        {!!read?.pendingAnalysis && <button type="button" className="wp-btn" onClick={onUsage}>查看 AI 密钥与用量</button>}

        <div className="wp-subblock">
          <div className="wp-card-title">补读漏掉的记录</div>
          <p className="wp-card-note">担心某段时间漏了重要安排？选好会话和时间段即可补读。</p>
          {eligible.length ? <fieldset className="wp-backfill-groups">
            <legend>补读范围 · {selectedIds.length} 个会话</legend>
            <label><input type="checkbox" checked={selectedIds.length === eligible.length}
              onChange={e => setBackfillGroups(e.target.checked ? null : [])}/>全部已勾选的会话</label>
            {eligible.map(group => <label key={group.id}>
              <input type="checkbox" checked={selectedIds.includes(group.id)}
                onChange={e => setBackfillGroups(e.target.checked ? [...selectedIds, group.id] : selectedIds.filter(id => id !== group.id))}/>
              {names.get(group.id)}
            </label>)}
          </fieldset> : <p className="wp-muted">请先在上面勾选至少一个会话。</p>}
          <div className="wp-form-row">
            <label className="wp-field">
              <span className="wp-field-label">开始时间</span>
              <input
                type="datetime-local"
                className="wp-input"
                ref={fromInput} value={backfillFrom}
                onChange={(e) => setBackfillFrom(e.target.value)}
              />
            </label>
            <label className="wp-field">
              <span className="wp-field-label">结束时间</span>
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
              选最近 3 天
            </button>
            <button type="button" className="wp-btn wp-btn--primary" onClick={() => void startBackfill()} disabled={busy || changing || discovering || !!groupError || !read || read.running || !readable || !selectedIds.length}>
              开始补读
            </button>
            {!!failedIds.length && <button type="button" className="wp-btn" disabled={busy || changing || discovering || !!groupError || !readable}
              onClick={() => void startBackfill(true)}>重试上次没读到的 {failedIds.length} 个会话</button>}
            {runningId && <button type="button" className="wp-btn" onClick={() => void invokeCmd('read_cancel', {runId: runningId})
              .then(() => {setTip('已请求停止补读。'); return load();})
              .catch(e => setTip(toAppError(e).userMessage))}>停止补读</button>}
          </div>
          {!readable && <p className="wp-card-note">连接微信并开启 AI 整理后才能补读。</p>}
          {read?.running && <p role="status" className="wp-card-note">
            正在整理 · 已看 {read.doneGroups} / {read.totalGroups} 个会话，关掉设置也会继续在后台跑。
          </p>}
          {tip && <div role="status" className="wp-card-note">{tip}</div>}
          {!tip && !read?.running && lastRun && read?.runId === lastRun.id && <div role="status" className="wp-card-note">
            {lastRun.ids.every(id => read.perGroup.some(g => g.groupId === id && g.phase === 'done'))
              ? '这次补读已完成。'
              : '这次补读有一部分没读完，可以点上方重试按钮再来一次。'}
          </div>}
        </div>
      </details>
    </section>
  );
}
