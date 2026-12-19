import { ChatFilters } from '../../components/ChatFilters';
import { chatKind, filterChats, type ChatFilter } from '../../lib/conversations';
/**
 * 引导第 4 步：选群、确认本人昵称、选择首次读取范围（默认最近 3 天）。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GroupSelection, GroupView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI } from '../../lib/labels';
import { formatDateOnly } from '../../lib/format';
import { enabledForTasks, groupLabels, selectionChanges, splitAliases } from './groupRules';

export interface StepGroupsProps {
  groups: GroupView[];
  firstDays: number;
  myAliases: string[];
  onNext: (aliases: string[], days: number) => Promise<void>;
  onBack: () => void;
}

export function StepGroups({
  groups,
  firstDays,
  myAliases,
  onNext,
  onBack,
}: StepGroupsProps): React.ReactElement {
  const [saved, setSaved] = useState<GroupView[]>(groups);
  const [days, setDays] = useState(firstDays);
  const [edits, setEdits] = useState(new Map<string, GroupSelection>());
  const [verified, setVerified] = useState(false);
  const request = useRef(0);
  const list = useMemo(() => saved.map(group => ({ ...group, ...edits.get(group.id) })), [saved, edits]);
  const names = useMemo(() => groupLabels(list), [list]);
  const [keyword, setKeyword] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [aliasDraft, setAliasDraft] = useState(myAliases.join('、'));
  const [aliasByGroup, setAliasByGroup] = useState(new Map<string, string>());

  const refresh = useCallback(async () => {
    const id = ++request.current;
    setVerified(false);
    setBusy(true);
    setError('');
    try {
      // 首次发现要在真机内存里定位密钥并逐库解密，发行构建也可能超过 15 秒。
      const res = await invokeCmd('groups_discover', {}, 180_000);
      if (id !== request.current) return;
      setSaved(res);
      setVerified(true);
    } catch (e) {
      if (id === request.current) setError(toAppError(e).userMessage + '。请返回连接微信，重新检测后再选择会话。');
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh]);

  const [filter, setFilter] = useState<ChatFilter>('all');
  const filtered = filterChats(list, filter, keyword);

  const editGroup = (groupId: string, change: Omit<GroupSelection, 'groupId'>) => {
    setError('');
    setEdits(prev => new Map(prev).set(groupId, { ...prev.get(groupId), ...change, groupId }));
  };

  const selectedCount = list.filter(enabledForTasks).length;
  const submit = async () => {
    if (!verified || !selectedCount || busy) return;
    setBusy(true);
    setError('');
    try {
      const changes = selectionChanges(saved, edits);
      if (changes.length) setSaved(await invokeCmd('groups_apply', { selections: changes }));
      await onNext(splitAliases(aliasDraft), days);
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wp-step wp-step-groups">
      <h2 className="wp-step-title">选择群聊或私聊，确认昵称</h2>
      <p className="wp-step-desc">
        确认范围后才保存勾选和昵称。同名群请核对人数和尾号，无法区分时先不要勾选。
      </p>

      {error ? <div className="wp-error" role="alert">{error}</div> : null}

      <div className="wp-step-inline">
        <input
          className="wp-input"
          value={keyword}
          placeholder="搜索群聊或私聊"
          onChange={(e) => setKeyword(e.target.value)}
          aria-label="搜索群聊或私聊"
        />
        <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void refresh()} disabled={busy}>
          重新读取会话列表
        </button>
      </div>

      <ChatFilters value={filter} onChange={setFilter} />
        <ul className="wp-group-list">
        {verified && filtered.map((g) => (
          <li key={g.id} className="wp-group-item">
            <label className="wp-group-main">
              <input
                type="checkbox"
                checked={g.selected} disabled={busy}
                onChange={e => editGroup(g.id, { selected: e.target.checked })}
              />
              <small className="wp-kind">{chatKind(g) === 'private' ? '私聊' : '群聊'}</small>
                <span className="wp-group-name">{names.get(g.id)}</span>
              {g.memberCount ? <span className="wp-group-count">{g.memberCount} 人</span> : null}
            </label>
            <label className="wp-group-pause">
              <input
                type="checkbox"
                checked={g.paused || g.policy === 'paused'} disabled={busy || !g.selected}
                onChange={e => editGroup(g.id, { paused: e.target.checked, policy: !e.target.checked && g.policy === 'paused' ? 'all' : g.policy })}
              />
              <span>暂停</span>
            </label>
            {enabledForTasks(g) && (
              <input className="wp-input wp-input--tiny wp-group-alias" placeholder="昵称（可选）"
                aria-label={names.get(g.id) + ' 中我的昵称'} disabled={busy}
                value={aliasByGroup.get(g.id) ?? g.myAliases.join('、')}
                onChange={e => {
                  const value = e.target.value;
                  setAliasByGroup(prev => new Map(prev).set(g.id, value));
                  editGroup(g.id, { myAliases: splitAliases(value) });
                }}/>
            )}
            {g.coverage?.coveredTo ? (
              <span className="wp-group-cov">
                本机检查至 {formatDateOnly(g.coverage.coveredTo)}
                {g.coverage.gaps.length > 0 ? `，缺 ${g.coverage.gaps.length} 段` : ''}
              </span>
            ) : null}
          </li>
        ))}
      </ul>

      {busy ? <p className="wp-muted" role="status">正在更新会话列表…</p> : verified && !filtered.length && (
        <p className="wp-muted">{keyword ? '没有匹配的会话，请换个关键词。' : '暂未找到可选会话。请确认登录账号，等待微信同步后重新读取会话列表。'}</p>
      )}

      <label className="wp-field">
        <span className="wp-field-label">{UI.myNickname}（多个称呼用顿号分开）</span>
        <input
          className="wp-input"
          value={aliasDraft}
          disabled={busy}
          onChange={e => setAliasDraft(e.target.value)}
        />
      </label>

      <label className="wp-field">
        <span className="wp-field-label">{UI.firstReadRange}</span>
        <select
          className="wp-input"
          value={String(days)} disabled={busy}
          onChange={e => setDays(Number(e.target.value))}
        >
          <option value="1">{UI.firstReadDays.replace('{n}', '1')}</option>
          <option value="3">{UI.firstReadDays.replace('{n}', '3')}（默认）</option>
          <option value="7">{UI.firstReadDays.replace('{n}', '7')}</option>
        </select>
      </label>

      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack} disabled={busy && verified}>
          上一步
        </button>
        <button type="button" className="wp-btn wp-btn--primary" onClick={() => void submit()} disabled={!verified || busy || selectedCount === 0}>
          确认范围（{verified ? selectedCount : 0} 个会话）
        </button>
      </div>
    </div>
  );
}
