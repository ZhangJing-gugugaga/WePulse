/**
 * 读取中：已读范围 + 未读完的群。
 */

import React from 'react';
import type { GroupProgress, ReadStateView } from '../ipc/contract';
import { PHASE_LABEL, UI } from '../lib/labels';
import { formatDateTime } from '../lib/format';

export interface ReadProgressProps {
  read: ReadStateView | null;
  onCancel: (runId: string) => void;
}

function phaseText(p: GroupProgress): string {
  if (p.error) return p.error.userMessage;
  return PHASE_LABEL[p.phase] ?? p.phase;
}

export function ReadProgress({ read, onCancel }: ReadProgressProps): React.ReactElement | null {
  if (!read || !read.running) return null;
  const unfinished = read.perGroup.filter((g) => g.phase !== 'done');
  const total = Math.max(1, read.totalGroups);
  const pct = Math.round((read.doneGroups / total) * 100);

  return (
    <div className="wp-read" role="status" aria-live="polite">
      <div className="wp-read-head">
        <span className="wp-read-title">
          {UI.reading}（{read.doneGroups}/{read.totalGroups} 个群）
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
      <ul className="wp-read-list">
        {read.perGroup.map((g) => (
          <li key={g.groupId} className={g.error ? 'wp-read-item wp-read-item--error' : 'wp-read-item'}>
            <span className="wp-read-group">{g.groupName}</span>
            <span className="wp-read-phase">{phaseText(g)}</span>
            {g.readTo ? <span className="wp-read-to">读到 {formatDateTime(g.readTo)}</span> : null}
          </li>
        ))}
      </ul>
      {unfinished.length > 0 ? (
        <div className="wp-read-foot">
          还没读完：{unfinished.map((g) => g.groupName).join('、')}
        </div>
      ) : null}
    </div>
  );
}
