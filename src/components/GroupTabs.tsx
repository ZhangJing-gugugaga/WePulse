/**
 * 分组标签：待我处理 / 需跟进 / 待确认 / 较早 / 已完成。
 */

import React from 'react';
import type { Bucket } from '../ipc/contract';
import { BUCKET_LABEL } from '../lib/labels';

export interface GroupTabsProps {
  active: Bucket;
  counts: Record<Bucket, number>;
  onChange: (bucket: Bucket) => void;
}

const ORDER: readonly Bucket[] = ['mine', 'followUp', 'confirm', 'earlier', 'archived'];

export function GroupTabs({ active, counts, onChange }: GroupTabsProps): React.ReactElement {
  return (
    <div className="wp-tabs" role="tablist" aria-label="待办分组">
      {ORDER.map((b) => {
        const isActive = b === active;
        const count = counts[b] ?? 0;
        return (
          <button
            key={b}
            type="button"
            role="tab"
            aria-selected={isActive}
            className={`wp-tab ${isActive ? 'wp-tab--active' : ''}`}
            onClick={() => onChange(b)}
          >
            <span>{BUCKET_LABEL[b]}</span>
            {count > 0 ? <span className="wp-tab-count">{count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
