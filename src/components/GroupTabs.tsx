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
      <span aria-hidden="true" className="wp-tab-rail" style={{ width: `calc((100% - 8px) / ${ORDER.length})`, transform: `translateX(${ORDER.indexOf(active) * 100}%)` }} />
      {ORDER.map((b, index) => {
        const isActive = b === active;
        const count = counts[b] ?? 0;
        return (
          <button
            key={b}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-label={`${BUCKET_LABEL[b]}${count ? ' ' + count : ''}`}
            tabIndex={isActive ? 0 : -1}
            onKeyDown={e => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              const delta = e.key === 'ArrowLeft' ? -1 : 1;
              const index = e.key === 'Home' ? 0 : e.key === 'End' ? ORDER.length - 1 :
                (ORDER.indexOf(b) + delta + ORDER.length) % ORDER.length;
              e.currentTarget.parentElement?.querySelectorAll('button')[index]?.focus();
              onChange(ORDER[index]!);
            }}
            className={`wp-tab ${isActive ? 'wp-tab--active' : ''}`}
            onClick={() => onChange(b)}
          >
            <span>{['待我', '跟进', '确认', '较早', '回看'][index]}</span>
            {count > 0 ? <span className="wp-tab-count" data-wide={count > 9}>{count > 99 ? '99+' : count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
