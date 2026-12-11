/**
 * 引导第 4 步：选群、确认本人昵称、选择首次读取范围（默认最近 3 天）。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { GroupSelection, GroupView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI } from '../../lib/labels';
import { formatDateOnly } from '../../lib/format';

export interface StepGroupsProps {
  groups: GroupView[];
  firstDays: number;
  myAliases: string[];
  onFirstDaysChange: (days: number) => void;
  onMyAliasesChange: (aliases: string[]) => void;
  onNext: () => void;
  onBack: () => void;
}

export function StepGroups({
  groups,
  firstDays,
  myAliases,
  onFirstDaysChange,
  onMyAliasesChange,
  onNext,
  onBack,
}: StepGroupsProps): React.ReactElement {
  const [list, setList] = useState<GroupView[]>(groups);
  const [keyword, setKeyword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [aliasDraft, setAliasDraft] = useState(myAliases.join('、'));

  useEffect(() => {
    setList(groups);
  }, [groups]);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const res = await invokeCmd('groups_discover', {});
      setList(res);
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((g) => g.name.toLowerCase().includes(kw));
  }, [list, keyword]);

  const apply = async (selections: GroupSelection[]): Promise<void> => {
    try {
      const res = await invokeCmd('groups_apply', { selections });
      setList(res);
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const selectedCount = list.filter((g) => g.selected).length;

  return (
    <div className="wp-step">
      <h2 className="wp-step-title">选群并确认昵称</h2>
      <p className="wp-step-desc">
        只处理你勾选的群。确认一下你在群里的称呼，我们靠它判断哪些事是交代给你的。
      </p>

      {error ? <div className="wp-error">{error}</div> : null}

      <div className="wp-step-inline">
        <input
          className="wp-input"
          value={keyword}
          placeholder={UI.searchGroupPlaceholder}
          onChange={(e) => setKeyword(e.target.value)}
          aria-label={UI.searchGroupPlaceholder}
        />
        <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void refresh()} disabled={busy}>
          重新读取群列表
        </button>
      </div>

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
              {g.memberCount ? <span className="wp-group-count">{g.memberCount} 人</span> : null}
            </label>
            <label className="wp-group-pause">
              <input
                type="checkbox"
                checked={g.paused}
                onChange={(e) => void apply([{ groupId: g.id, paused: e.target.checked }])}
              />
              <span>{UI.paused}</span>
            </label>
            {g.coverage ? (
              <span className="wp-group-cov">
                已读到 {formatDateOnly(g.coverage.coveredTo)}
                {g.coverage.gaps.length > 0 ? `，缺 ${g.coverage.gaps.length} 段` : ''}
              </span>
            ) : null}
          </li>
        ))}
      </ul>

      {filtered.length === 0 ? <div className="wp-muted">没有匹配的群</div> : null}

      <label className="wp-field">
        <span className="wp-field-label">{UI.myNickname}（多个称呼用顿号分开）</span>
        <input
          className="wp-input"
          value={aliasDraft}
          onChange={(e) => {
            setAliasDraft(e.target.value);
            const aliases = e.target.value
              .split(/[、,，\s]+/)
              .map((s) => s.trim())
              .filter(Boolean);
            onMyAliasesChange(aliases);
          }}
        />
      </label>

      <label className="wp-field">
        <span className="wp-field-label">{UI.firstReadRange}</span>
        <select
          className="wp-input"
          value={String(firstDays)}
          onChange={(e) => onFirstDaysChange(Number(e.target.value))}
        >
          <option value="1">{UI.firstReadDays.replace('{n}', '1')}</option>
          <option value="3">{UI.firstReadDays.replace('{n}', '3')}（默认）</option>
          <option value="7">{UI.firstReadDays.replace('{n}', '7')}</option>
        </select>
      </label>

      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>
          上一步
        </button>
        <button type="button" className="wp-btn wp-btn--primary" onClick={onNext} disabled={selectedCount === 0}>
          开始读取（已选 {selectedCount} 个群）
        </button>
      </div>
    </div>
  );
}
