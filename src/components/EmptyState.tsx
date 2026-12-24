import React from 'react';
import type { Bucket, CoverageView, IslandView } from '../ipc/contract';
import { AlertCircle, Archive, CalendarCheck2, CircleHelp, CloudOff, ListPlus, MessagesSquare, Timer } from 'lucide-react';
import { CONN_TEXT } from '../lib/labels';
import { useAppearance } from '../skins/appearance';
import type { Skin } from '../skins/model';

function SkinEmblem({ skin }: { skin: Skin }): React.ReactElement {
  switch (skin) {
    case 'glass':
      return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8 15 15 8M9.5 8H15v5.5" opacity=".75"/></svg>;
    case 'paper':
      return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 4h12v16l-6-4-6 4V4z"/><path d="M9 9h6" opacity=".65"/></svg>;
    case 'board':
      return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 12h18M9 5v14M15 5v14" opacity=".6"/></svg>;
    case 'vinyl':
      return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="6" opacity=".4" strokeDasharray="3 3"/></svg>;
    case 'ink':
      return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 17c3.5-5 6.5-7 9-4 2.5-3 5.5-2 9 4"/><circle cx="16.5" cy="7.5" r="2"/><path d="M5 20h14" opacity=".5"/></svg>;
    case 'print':
      return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="10" cy="12" r="6"/><circle cx="14.5" cy="12" r="6" opacity=".55"/></svg>;
  }
}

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
  const { skin } = useAppearance();
  const [Icon, title, hint] = empty[bucket];
  const issues = coverages.filter(c => c.gaps.length || c.lastError || !c.coveredTo);
  const error = view && view.conn !== 'ok' ? CONN_TEXT[view.conn] : '';
  const pending = view?.modelPending ?? 0;
  const remote = !localOnly && bucket === 'mine';
  const problem = error || (issues.length ? `${issues.length} 个会话还没查完` : pending ? `${pending} 条消息待分析` : '');
  const Mark = !remote ? Icon : error ? CloudOff : problem ? AlertCircle : coverages.length ? CalendarCheck2 : Timer;
  const useSkinEmblem = !problem && (bucket === 'mine' || bucket === 'archived');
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
      <span className={remote && problem ? 'wp-empty-mark wp-empty-mark--warning' : 'wp-empty-mark'}>
        {useSkinEmblem ? <SkinEmblem skin={skin} /> : <Mark aria-hidden="true" size={23} strokeWidth={1.8} />}
      </span>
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
