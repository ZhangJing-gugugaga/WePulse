import React from 'react';
import type { CommandResult, Bucket, CoverageView, IslandView } from '../ipc/contract';
import { Archive, CalendarCheck2, CircleHelp, CloudOff, ListPlus, MessagesSquare, Timer } from 'lucide-react';
import { formatDateTime } from '../lib/format';
import { CONN_TEXT } from '../lib/labels';

export interface EmptyStateProps {
  coverages: CoverageView[];
  sync?: CommandResult<'flow_watch'> | null;
  bucket: Bucket;
  view: IslandView | null;
  localOnly: boolean;
  onReadNow: () => void;
  onOpenSettings: () => void;
}

const empty = {
  mine: [ListPlus, '记下第一件事', '在下方输入，按回车保存'],
  followUp: [MessagesSquare, '暂无需要跟进的事', '等同事答复或交付的事项会列在这里'],
  confirm: [CircleHelp, '暂无待确认的事', '归属不确定的任务会留给你判断'],
  earlier: [Timer, '还没有较早的事项', '七天未处理且没有期限的事项会移到这里'],
  archived: [Archive, '还没有可回看的事项', '完成、关闭或归档后，可以在这里重新打开'],
} as const;

export function EmptyState({ sync, coverages, bucket, view, localOnly, onOpenSettings, onReadNow }: EmptyStateProps): React.ReactElement {
  const [Icon, title, hint] = empty[bucket];
  if (sync && bucket === 'mine') {
    return <div className="wp-empty">
      <div className="wp-empty-title">当前清单暂无待办</div>
      <div className="wp-empty-sub">{sync.name} · {sync.paused ? '已暂停' : sync.problem || (sync.checked ? '查询至 ' + sync.through : '尚未完成首次检查')}</div>
      <div className="wp-empty-sub">{sync.copy ? '只检查本机副本，副本停止更新时无法收到新消息' : '查询进度不代表微信已同步完整'}</div>
    </div>;
  }
  const issues = coverages.filter(c => c.gaps.length || c.lastError || !c.coveredTo);
  const error = view && view.conn !== 'ok' ? CONN_TEXT[view.conn] : '';
  const pending = view?.modelPending ?? 0;
  const remote = !localOnly && bucket === 'mine';
  const problem = error || (issues.length ? `${issues.length} 个群还没查完` : pending ? `${pending} 条消息待分析` : '');
  const Mark = !remote ? Icon : problem ? CloudOff : coverages.length ? CalendarCheck2 : Timer;
  return (
    <div className="wp-empty">
      <span className={remote && problem ? 'wp-empty-mark wp-empty-mark--warning' : 'wp-empty-mark'}><Mark size={23} strokeWidth={1.8} /></span>
      <div className="wp-empty-title">
        {remote ? problem || (coverages.length ? '当前清单暂无待办' : '还没有读取记录') : title}
      </div>
      {!remote && <div className="wp-empty-sub">{hint}</div>}
      {remote && error && <button type="button" className="wp-btn wp-btn--tiny" onClick={onOpenSettings}>打开设置查看处理步骤</button>}
      {remote && !error && !coverages.length && !pending &&
        <button type="button" className="wp-btn wp-btn--tiny" onClick={onReadNow} disabled={view?.reading}>读取已选群</button>}
      {remote && coverages.map(c => (
        <div key={c.groupId} className="wp-empty-sub">
          {c.groupName} · {c.lastError?.userMessage || (c.coveredTo ? '记录到 ' + formatDateTime(c.coveredTo) : '尚未检查')}
          {c.gaps.map((g, i) => <div key={i} className="wp-empty-gap">待核对 {formatDateTime(g.from)} 至 {formatDateTime(g.to)}</div>)}
        </div>
      ))}
    </div>
  );
}
