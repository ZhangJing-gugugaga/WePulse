import { ChevronDown, ChevronRight } from 'lucide-react';
/**
 * 分组列表：过期置顶、首次读取旧事项按天折叠、「较早」入口、已完成回看。
 */

import React, { useMemo, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Bucket, TodoItem } from '../ipc/contract';
import { UI } from '../lib/labels';
import { dayKey, formatDateOnly, parseLocal } from '../lib/format';
import { TodoRow, type TodoRowProps } from './TodoRow';

export interface TodoListProps extends Omit<TodoRowProps, 'item' | 'selected'> {
  items: TodoItem[];
  searching?: boolean;
  bucket: Bucket;
}

type RowsProps = Omit<TodoListProps, 'bucket' | 'searching'>;

/** 仅长分区需要虚拟化。分组标题、首读核对和其它分区共用一个滚动区域。 */
function WindowedRows({items, ...props}: RowsProps) {
  const container = React.useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  const scrollElement = () => container.current?.closest<HTMLElement>('.wp-panel-body') ?? null;
  React.useLayoutEffect(() => {
    const body = scrollElement();
    const host = container.current;
    if (!host || !body) return;
    const sync = () => {
      const top = host.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
      setMargin(Math.max(0, Math.round(top)));
    };
    sync();
    const sizes = new ResizeObserver(sync);
    sizes.observe(body);
    for (const element of body.querySelectorAll('.wp-review,.wp-list-section')) sizes.observe(element);
    return () => sizes.disconnect();
  }, [items]);
  const key = React.useCallback((i:number) => items[i]!.id, [items]);
  const list = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: items.length, getScrollElement: () => scrollElement() as HTMLDivElement | null,
    getItemKey: key, estimateSize: () => 64, scrollMargin: margin, overscan: 6,
    initialRect: {width: 380, height: 440},
  });
  return <div ref={container} className="wp-windowed" role="list" style={{height: list.getTotalSize()}}>
    {list.getVirtualItems().map(row => (
      <div key={row.key} ref={list.measureElement} data-index={row.index}
        role="presentation"
        style={{transform: `translateY(${row.start-margin}px)`}}>
        <TodoRow item={items[row.index]!} {...props}/>
      </div>
    ))}
  </div>;
}

function Rows({items, ...props}: RowsProps) {
  if (items.length > 60) return <WindowedRows items={items} {...props} />;
  return <div role="list">{items.map(item => <TodoRow key={item.id} item={item} {...props}/>)}</div>;
}

/** 首读和补扫按最新原话的本地日期分组，手记仍按录入时间。 */
function sourceTime(item: TodoItem): string {
  return item.sources?.reduce((latest, source) => source.sentAtUtc && source.sentAtUtc > latest
    ? source.sentAtUtc : latest, '') || item.createdAt;
}

function isBeforeToday(item: TodoItem): boolean {
  const created = parseLocal(sourceTime(item));
  if (!created) return false;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return created.getTime() < todayStart;
}

export function TodoList({
  items,
  searching,
  bucket,
  ...rowProps
}: TodoListProps): React.ReactElement {
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});

  /** 当前分组：过期置顶在前，其余按天折叠（仅「待我处理」做折叠，避免打断日常处理） */
  const { overdue, todayItems, dayGroups } = useMemo(() => {
    const overdueList = items.filter((t) => (t.overdueMinutes ?? 0) > 0);
    const rest = items.filter((t) => (t.overdueMinutes ?? 0) <= 0);
    if (searching || bucket !== 'mine') {
      return { overdue: overdueList, todayItems: rest, dayGroups: [] as { key: string; items: TodoItem[] }[] };
    }
    const todayKey = dayKey(new Date().toISOString());
    const today: TodoItem[] = [];
    const map = new Map<string, TodoItem[]>();
    rest.forEach((t) => {
      const key = dayKey(sourceTime(t));
      const stillDue = t.dueAtLocal && dayKey(t.dueAtLocal) >= todayKey;
      if (t.origin === 'manual' || t.origin === 'rebuilt' || t.urgency === 'high' || stillDue || key === todayKey || !isBeforeToday(t)) {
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
  }, [items, bucket, searching]);


  return (
    <div className="wp-list">
      {overdue.length > 0 ? (
        <section className="wp-list-section">
          <h3 className="wp-list-heading wp-list-heading--danger">{UI.overdue}</h3>
          <Rows items={overdue} {...rowProps}/>
        </section>
      ) : null}

      {todayItems.length > 0 ? (
        <section className="wp-list-section">
          {overdue.length > 0 ? <h3 className="wp-list-heading">其余</h3> : null}
          <Rows items={todayItems} {...rowProps}/>
        </section>
      ) : null}

      {dayGroups.map((group) => {
        const open = expandedDays[group.key] ?? (items.length <= 8 || !!searching);
        return (
          <section className="wp-list-section wp-list-section--old" key={group.key}>
            <button
              type="button"
              className="wp-day-toggle"
              aria-expanded={open}
              onClick={() => setExpandedDays((prev) => ({ ...prev, [group.key]: !open }))}
            >
              <span className="wp-day-arrow" aria-hidden="true">
                {open ? <ChevronDown aria-hidden="true" size={14}/> : <ChevronRight aria-hidden="true" size={14}/>}
              </span>
              <span>{formatDateOnly(`${group.key}T00:00:00`)}</span>
              <span className="wp-day-count">{group.items.length} 条</span>
            </button>
            {open ? (
              <div className="wp-day-body">
                <Rows items={group.items} {...rowProps}/>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
