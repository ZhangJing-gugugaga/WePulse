/**
 * 空状态：「暂无待办」+ 覆盖到的时间点 + 缺口说明。
 */

import React from 'react';
import type { CoverageView } from '../ipc/contract';
import { CircleCheckBig } from 'lucide-react';
import { formatDateOnly, formatDateTime } from '../lib/format';

export interface EmptyStateProps {
  coverages: CoverageView[];
  bucket?: string;
  onReadNow: () => void;
  onOpenSettings?: () => void;
}

export function EmptyState({ coverages, bucket }: EmptyStateProps): React.ReactElement {
  const withGaps = coverages.filter((c) => c.gaps.length > 0);
  return (
    <div className="wp-empty">
      <CircleCheckBig size={28} strokeWidth={1.7} />
      <div className="wp-empty-title">{bucket === 'archived' ? '还没有已完成的事项' : bucket === 'mine' ? '暂无待办' : '这一组暂时没有事项'}</div>
      {coverages.length > 0 ? (
        <div className="wp-empty-sub">
          已读到：
          {coverages
            .map((c) => `${c.groupName} 到 ${formatDateTime(c.coveredTo)}`)
            .join('；')}
        </div>
      ) : (
        <div className="wp-empty-sub">在下方记一件事，按回车保存</div>
      )}

      {withGaps.map((c) => (
        <div className="wp-empty-gap" key={c.groupId}>
          <strong>{c.groupName}</strong> 缺一段：
          {c.gaps
            .map((g) => `${formatDateOnly(g.from)} 至 ${formatDateOnly(g.to)}（${g.reason}）`)
            .join('；')}
        </div>
      ))}

    </div>
  );
}
