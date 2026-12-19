/**
 * 读取中：已读范围 + 未读完的群。
 */

import React from 'react';
import type { ReadStateView } from '../ipc/contract';
import { UI } from '../lib/labels';

export interface ReadProgressProps {
  read: ReadStateView | null;
  onCancel: (runId: string) => void;
}

export function ReadProgress({ read, onCancel }: ReadProgressProps): React.ReactElement | null {
  if (!read || !read.running) return null;
  const total = read.perGroup.reduce((n, g) => n + (g.totalMessages ?? 0), 0);
  const done = read.perGroup.reduce((n, g) => n + (g.analyzedMessages ?? 0), 0);
  const pct = Math.min(100, 100 * (total ? done / total : read.doneGroups / Math.max(1, read.totalGroups)));
  return (
    <div className="wp-read" role="status" aria-live="polite">
      <div className="wp-read-head">
        <span className="wp-read-title">
          {total ? `已分析 ${done} / ${total} 条消息` : `读取中 · ${read.doneGroups} / ${read.totalGroups} 个会话`}
        </span>
        {read.runId ? (
          <button
            type="button"
            className="wp-btn wp-btn--ghost wp-btn--tiny"
            onClick={() => onCancel(read.runId as string)}
          >
            {UI.cancelRead}
          </button>
        ) : null}
      </div>
      <div className="wp-read-bar" aria-hidden="true">
        <div className="wp-read-bar-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
