import React from 'react';
import type { CoverageGap, CoverageView, GroupView, ReadStateView } from '../ipc/contract';
import { formatDateTime } from '../lib/format';
import { PHASE_LABEL } from '../lib/labels';
import { groupLabels } from './onboarding/groupRules';

interface Props {
  groups: GroupView[];
  records: CoverageView[];
  read: ReadStateView | null;
  onGap?: (group: GroupView, gap: CoverageGap) => void;
}

/** 逐群显示检查与识别两层证据，空批不能把旧缺段覆盖掉。 */
export function CoverageList({ groups, records, read, onGap }: Props): React.ReactElement {
  const names = groupLabels(groups);
  const byId = new Map(records.map(row => [row.groupId, row]));
  const progress = new Map(read?.perGroup.map(row => [row.groupId, row]));
  return <>
    <p className="wp-card-note">这里只统计已经同步到电脑上的聊天记录；下面列出的时间段表示本机可能还没看到，可以顺手补读一次。</p>
    {!groups.length && <p className="wp-muted">还没有勾选的会话。</p>}
    <ul className="wp-cov-list">
      {groups.map(group => {
        const record = byId.get(group.id);
        const entry = progress.get(group.id);
        const issue = entry?.error ?? record?.lastError;
        const active = read?.running && entry && !['done', 'failed'].includes(entry.phase);
        return <li key={group.id} className="wp-cov-item">
          <div className="wp-cov-heading">
            <span className="wp-cov-name">{names.get(group.id)}</span>
            <span className={issue || record?.gaps.length ? 'wp-cov-gap' : 'wp-cov-range'}>
              {active ? PHASE_LABEL[entry.phase] : entry?.phase === 'failed' || issue ? '这次没读完' :
                entry?.phase === 'done' ? entry.inserted ? '新读到 ' + entry.inserted + ' 条' : '没有新消息' :
                record?.lastOkAt ? '上次整理 ' + formatDateTime(record.lastOkAt) : '还没整理过'}
            </span>
          </div>
          {issue && <span className="wp-cov-gap">{issue.userMessage}。{issue.nextAction}</span>}
          {record && <span className="wp-cov-range">
            {record.source === 'playback' ? '回放 · ' : record.source === 'import' ? '导入 · ' : ''}
            {record.coveredFrom && record.coveredTo
              ? '已读到 ' + formatDateTime(record.coveredFrom) + ' 至 ' + formatDateTime(record.coveredTo)
              : '已读时间段还没确认'}
          </span>}
          {record?.gaps.map((gap, i) => (
            <div className="wp-cov-gap" key={i}>
              <span>可能有遗漏：{formatDateTime(gap.from)} 至 {formatDateTime(gap.to)}</span>
              {onGap && record.source === 'builtin' &&
                <button type="button" className="wp-btn wp-btn--tiny" onClick={() => onGap(group, gap)}>填到下方补读</button>}
            </div>
          ))}
        </li>;
      })}
    </ul>
    {!!read?.pendingAnalysis && <div className="wp-cov-gap" role="status">还有 {read.pendingAnalysis} 条消息在排队等 AI 整理，清单会继续更新。</div>}
  </>;
}
