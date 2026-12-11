/**
 * 分组列表：过期置顶、首次读取旧事项按天折叠、「较早」入口、已完成回看。
 */

import React, { useMemo, useState } from 'react';
import type { Bucket, TodoItem } from '../ipc/contract';
import { UI } from '../lib/labels';
import { dayKey, formatDateOnly, parseLocal } from '../lib/format';
import { TodoRow, type TodoRowProps } from './TodoRow';

export interface TodoListProps extends Omit<TodoRowProps, 'item' | 'selected'> {
  items: TodoItem[];
  bucket: Bucket;
  /** 首次读取后是否显示「归档今天之前的」 */
  showArchiveHint: boolean;
  onArchiveBeforeToday: () => void;
  onDismissArchiveHint: () => void;
}

/** 是否属于「今天之前」的旧事项（按创建时间） */
function isBeforeToday(item: TodoItem): boolean {
  const created = parseLocal(item.createdAt);
  if (!created) return false;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return created.getTime() < todayStart;
}

export function TodoList({
  items,
  bucket,
  showArchiveHint,
  onArchiveBeforeToday,
  onDismissArchiveHint,
  ...rowProps
}: TodoListProps): React.ReactElement {
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});

  /** 当前分组：过期置顶在前，其余按天折叠（仅「待我处理」做折叠，避免打断日常处理） */
  const { overdue, todayItems, dayGroups } = useMemo(() => {
    const overdueList = items.filter((t) => (t.overdueMinutes ?? 0) > 0);
    const rest = items.filter((t) => (t.overdueMinutes ?? 0) <= 0);
    if (bucket !== 'mine') {
      return { overdue: overdueList, todayItems: rest, dayGroups: [] as { key: string; items: TodoItem[] }[] };
    }
    const todayKey = dayKey(new Date().toISOString());
    const today: TodoItem[] = [];
    const map = new Map<string, TodoItem[]>();
    rest.forEach((t) => {
      const key = dayKey(t.createdAt);
      if (key === todayKey || !isBeforeToday(t)) {
        today.push(t);
        return;
      }
      const arr = map.get(key);
      if (arr) arr.push(t);
      else map.set(key, [t]);
    });
    const groups = Array.from(map.entries())
      .map(([key, list]) => ({ key, items: list }))
      .sort((a, b) => b.key.localeCompare(a.key));
    return { overdue: overdueList, todayItems: today, dayGroups: groups };
  }, [items, bucket]);

  const hasOld = dayGroups.length > 0;

  return (
    <div className="wp-list">
      {showArchiveHint && hasOld ? (
        <div className="wp-archive-hint">
          <span>首次读取带来了一些旧事项。</span>
          <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={onArchiveBeforeToday}>
            {UI.archiveBeforeToday}
          </button>
          <button
            type="button"
            className="wp-icon-btn wp-icon-btn--close"
            aria-label="关闭提示"
            onClick={onDismissArchiveHint}
          >
            ×
          </button>
        </div>
      ) : null}

      {overdue.length > 0 ? (
        <section className="wp-list-section">
          <h3 className="wp-list-heading wp-list-heading--danger">{UI.overdue}</h3>
          {overdue.map((item) => (
            <TodoRow key={item.id} item={item} {...rowProps} />
          ))}
        </section>
      ) : null}

      {todayItems.length > 0 ? (
        <section className="wp-list-section">
          {overdue.length > 0 ? <h3 className="wp-list-heading">其余</h3> : null}
          {todayItems.map((item) => (
            <TodoRow key={item.id} item={item} {...rowProps} />
          ))}
        </section>
      ) : null}

      {dayGroups.map((group) => {
        const open = expandedDays[group.key] === true;
        return (
          <section className="wp-list-section wp-list-section--old" key={group.key}>
            <button
              type="button"
              className="wp-day-toggle"
              aria-expanded={open}
              onClick={() => setExpandedDays((prev) => ({ ...prev, [group.key]: !open }))}
            >
              <span className="wp-day-arrow" aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
              <span>{formatDateOnly(`${group.key}T00:00:00`)}</span>
              <span className="wp-day-count">{group.items.length} 条</span>
            </button>
            {open ? (
              <div className="wp-day-body">
                {group.items.map((item) => (
                  <TodoRow key={item.id} item={item} {...rowProps} />
                ))}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
