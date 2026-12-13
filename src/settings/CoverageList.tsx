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
    <p className="wp-card-note">本机检查范围仅反映已同步的记录。请在微信核对未确认的时段。</p>
    {!groups.length && <p className="wp-muted">还没有启用的群。选群后可在这里查看检查结果。</p>}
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
              {active ? PHASE_LABEL[entry.phase] : entry?.phase === 'failed' || issue ? '未查完' :
                entry?.phase === 'done' ? entry.inserted ? '新增 ' + entry.inserted + ' 条消息' : '本次没有新增消息' :
                record?.lastOkAt ? '上次检查 ' + formatDateTime(record.lastOkAt) : '尚未确认检查结果'}
            </span>
          </div>
          {issue && <span className="wp-cov-gap">{issue.userMessage}。{issue.nextAction}</span>}
          {record && <span className="wp-cov-range">
            {record.source === 'playback' ? '回放 · ' : record.source === 'import' ? '导入 · ' : ''}
            {record.coveredFrom && record.coveredTo
              ? '本机检查起止 ' + formatDateTime(record.coveredFrom) + ' 至 ' + formatDateTime(record.coveredTo)
              : '连续检查时段未确认'}
          </span>}
          {record?.gaps.map((gap, i) => (
            <div className="wp-cov-gap" key={i}>
              <span>{formatDateTime(gap.from)} 至 {formatDateTime(gap.to)} · {gap.reason || '未核实'}</span>
              {onGap && record.source === 'builtin' &&
                <button type="button" className="wp-btn wp-btn--tiny" onClick={() => onGap(group, gap)}>填入回溯</button>}
            </div>
          ))}
        </li>;
      })}
    </ul>
    {!!read?.pendingAnalysis && <div className="wp-cov-gap" role="status">本机还有 {read.pendingAnalysis} 条记录待分析，清单可能继续更新。</div>}
  </>;
}
