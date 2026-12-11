/**
 * 空状态：「暂无待办」+ 覆盖到的时间点 + 缺口说明。
 */

import React from 'react';
import type { CoverageView } from '../ipc/contract';
import { UI } from '../lib/labels';
import { formatDateOnly, formatDateTime } from '../lib/format';

export interface EmptyStateProps {
  coverages: CoverageView[];
  onReadNow: () => void;
  onOpenSettings?: () => void;
}

export function EmptyState({ coverages, onReadNow, onOpenSettings }: EmptyStateProps): React.ReactElement {
  const withGaps = coverages.filter((c) => c.gaps.length > 0);
  return (
    <div className="wp-empty">
      <div className="wp-empty-title">{UI.noTodo}</div>
      {coverages.length > 0 ? (
        <div className="wp-empty-sub">
          已读到：
          {coverages
            .map((c) => `${c.groupName} 到 ${formatDateTime(c.coveredTo)}`)
            .join('；')}
        </div>
      ) : (
        <div className="wp-empty-sub">还没有读取过任何群</div>
      )}

      {withGaps.map((c) => (
        <div className="wp-empty-gap" key={c.groupId}>
          <strong>{c.groupName}</strong> 缺一段：
          {c.gaps
            .map((g) => `${formatDateOnly(g.from)} 至 ${formatDateOnly(g.to)}（${g.reason}）`)
            .join('；')}
        </div>
      ))}

      <div className="wp-empty-actions">
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={onReadNow}>
          {UI.readNow}
        </button>
        {onOpenSettings ? (
          <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={onOpenSettings}>
            {UI.settings}
          </button>
        ) : null}
      </div>
    </div>
  );
}
