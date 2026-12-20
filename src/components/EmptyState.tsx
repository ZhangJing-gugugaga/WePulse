import React from 'react';
import type { Bucket, CoverageView, IslandView } from '../ipc/contract';
import { AlertCircle, Archive, CalendarCheck2, CircleHelp, CloudOff, ListPlus, MessagesSquare, Timer } from 'lucide-react';
import { CONN_TEXT } from '../lib/labels';

export interface EmptyStateProps {
  coverages: CoverageView[];
  bucket: Bucket;
  view: IslandView | null;
  localOnly: boolean;
  onReadNow: () => void;
  onOpenSettings: () => void;
}

const empty = {
  mine: [ListPlus, '记下第一件事', '点右上角 + 新增，或在设置中选择群聊和私聊'],
  followUp: [MessagesSquare, '暂无需要跟进的事', '等同事答复或交付的事项会列在这里'],
  confirm: [CircleHelp, '暂无待确认的事', '归属不确定的任务会留给你判断'],
  earlier: [Timer, '还没有较早的事项', '七天未处理且没有期限的事项会移到这里'],
  archived: [Archive, '还没有可回看的事项', '完成、关闭或移至回看后，可以在这里重新打开'],
} as const;

export function EmptyState({ coverages, bucket, view, localOnly, onOpenSettings, onReadNow }: EmptyStateProps): React.ReactElement {
  const [Icon, title, hint] = empty[bucket];
  const issues = coverages.filter(c => c.gaps.length || c.lastError || !c.coveredTo);
  const error = view && view.conn !== 'ok' ? CONN_TEXT[view.conn] : '';
  const pending = view?.modelPending ?? 0;
  const remote = !localOnly && bucket === 'mine';
  const problem = error || (issues.length ? `${issues.length} 个会话还没查完` : pending ? `${pending} 条消息待分析` : '');
  const Mark = !remote ? Icon : error ? CloudOff : problem ? AlertCircle : coverages.length ? CalendarCheck2 : Timer;
  const hintText = !remote
    ? hint
    : error
      ? '请先在设置中恢复连接，已有本地待办不受影响'
      : issues.length
        ? '可先读取剩余会话，或在设置中查看未完成范围'
        : pending
          ? '消息已读取，等待识别服务完成后自动归类'
          : '读取后，需要你处理的事项会出现在这里';
  return (
    <div className="wp-empty">
      <span className={remote && problem ? 'wp-empty-mark wp-empty-mark--warning' : 'wp-empty-mark'}><Mark aria-hidden="true" size={23} strokeWidth={1.8} /></span>
      <div className="wp-empty-title">
        {remote ? problem || (coverages.length ? '当前清单暂无待办' : '还没有读取记录') : title}
      </div>
      <div className="wp-empty-sub">{hintText}</div>
      {remote && error && <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={onOpenSettings}>打开设置查看处理步骤</button>}
      {remote && !error &&
        <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={onReadNow} disabled={view?.reading}>读取所选会话</button>}
    </div>
  );
}
