/**
 * 分组列表：
 * - 支持默认排序 / 阻断与截止优先排序。
 * - 支持全量逾期聚合、多视角筛选、同名交付物并排对比，以及「按项目扫描」视图。
 * - 项目视图按「已确认进展 / 还差什么 / 谁在等谁」组织，并显式标出未核对时段警示。
 */

import React, { useMemo, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronRight } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Bucket, CoverageView, TodoItem } from '../ipc/contract';
import type { TriageLens } from '../island/focusBridge';
import { UI } from '../lib/labels';
import { dayKey, formatDateOnly, formatDateTime, formatDue, formatOverdueCompact, parseLocal } from '../lib/format';
import { formatGapHeadline } from '../lib/briefing';
import { usePmStore, type PmStoreData } from '../lib/pmMeta';
import { ListArt, useListLayout } from '../skins/ListArt';
import { useAppearance } from '../skins/appearance';
import { TodoRow, type TodoRowProps } from './TodoRow';

export interface TodoListProps extends Omit<TodoRowProps, 'item' | 'selected'> {
  items: TodoItem[];
  searching?: boolean;
  bucket: Bucket;
  lens?: TriageLens;
  coverages?: CoverageView[];
  onInspectGap?: (cov: CoverageView) => void;
}

type RowsProps = Omit<TodoListProps, 'bucket' | 'searching' | 'lens' | 'coverages' | 'onInspectGap'>;

function WindowedRows({ items, ...props }: RowsProps) {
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
  const key = React.useCallback((i: number) => items[i]!.id, [items]);
  const list = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: items.length,
    getScrollElement: () => scrollElement() as HTMLDivElement | null,
    getItemKey: key,
    estimateSize: () => 68,
    scrollMargin: margin,
    overscan: 6,
    initialRect: { width: 380, height: 440 },
  });
  return (
    <div ref={container} className="wp-windowed" role="list" style={{ height: list.getTotalSize() }}>
      {list.getVirtualItems().map((row) => (
        <div
          key={row.key}
          ref={list.measureElement}
          data-index={row.index}
          role="presentation"
          style={{ transform: `translateY(${row.start - margin}px)` }}
        >
          <TodoRow item={items[row.index]!} {...props} />
        </div>
      ))}
    </div>
  );
}

function Rows({ items, ...props }: RowsProps) {
  if (items.length > 60) return <WindowedRows items={items} {...props} />;
  return (
    <div role="list">
      {items.map((item) => (
        <TodoRow key={item.id} item={item} {...props} />
      ))}
    </div>
  );
}

function sourceTime(item: TodoItem): string {
  return (
    item.sources?.reduce(
      (latest, source) => (source.sentAtUtc && source.sentAtUtc > latest ? source.sentAtUtc : latest),
      '',
    ) || item.createdAt
  );
}

function isBeforeToday(item: TodoItem): boolean {
  const created = parseLocal(sourceTime(item));
  if (!created) return false;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return created.getTime() < todayStart;
}

/** 检测同群内易混淆的同名交付物（如两份「新版报价」），并排对照版本、负责人与核实状态 */
function findSimilarDeliverables(items: TodoItem[]): Array<{ groupName: string; items: TodoItem[] }> {
  const byGroup = new Map<string, TodoItem[]>();
  for (const item of items) {
    if (!item.groupName || item.status === 'rejected') continue;
    const arr = byGroup.get(item.groupName);
    if (arr) arr.push(item);
    else byGroup.set(item.groupName, [item]);
  }
  const pairs: Array<{ groupName: string; items: TodoItem[] }> = [];
  for (const [groupName, list] of byGroup.entries()) {
    if (list.length < 2) continue;
    const quotes = list.filter((t) => /报价|合同|方案|修订图/.test(t.title));
    if (quotes.length >= 2) {
      pairs.push({ groupName, items: quotes });
    }
  }
  return pairs;
}

function sortItems(items: TodoItem[], pm: PmStoreData): TodoItem[] {
  if (pm.sortMode !== 'blockingFirst') return items;
  return [...items].sort((a, b) => {
    const aBlock = pm.todos[a.id]?.blocking?.active ? 1 : 0;
    const bBlock = pm.todos[b.id]?.blocking?.active ? 1 : 0;
    if (aBlock !== bBlock) return bBlock - aBlock;
    const aPin = a.pinnedTop ? 1 : 0;
    const bPin = b.pinnedTop ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;
    const aDue = a.dueAtLocal ? Date.parse(a.dueAtLocal) : Infinity;
    const bDue = b.dueAtLocal ? Date.parse(b.dueAtLocal) : Infinity;
    return aDue - bDue;
  });
}

function DeliverableCompare({
  pairs,
  pm,
  onOpen,
}: {
  pairs: Array<{ groupName: string; items: TodoItem[] }>;
  pm: PmStoreData;
  onOpen: (id: string) => void;
}) {
  if (!pairs.length) return null;
  return (
    <section className="wp-compare-strip" aria-label="易混淆交付物对照">
      {pairs.map((pair) => (
        <div key={pair.groupName} className="wp-compare-group">
          <div className="wp-compare-head">
            <span>{pair.groupName} · 同名交付物对照（{pair.items.length} 份）</span>
          </div>
          <div className="wp-compare-grid">
            {pair.items.map((item) => {
              const meta = pm.todos[item.id];
              const lastQuote = item.sources[item.sources.length - 1]?.quoteText;
              const overdue = formatOverdueCompact(item.overdueMinutes);
              const due = formatDue(item.dueAtLocal, item.dueHasClock);
              const stateLabel =
                item.status === 'done'
                  ? '已确认交付'
                  : item.status === 'suspectDone'
                    ? '有人说已发，待核实（不计入已交付）'
                    : overdue || (due ? `约定 ${due}` : '进行中');
              return (
                <button
                  key={item.id}
                  type="button"
                  className="wp-compare-col"
                  onClick={() => onOpen(item.id)}
                >
                  <div className="wp-compare-title">
                    <span>{item.title}</span>
                    {meta?.versionTag && <em className="wp-compare-ver">{meta.versionTag}</em>}
                  </div>
                  <div className="wp-compare-meta">
                    <span>负责人：{item.ownerName || '待确认'}</span>
                    <span className={item.status === 'suspectDone' || overdue ? 'wp-compare-warn' : ''}>
                      {stateLabel}
                    </span>
                  </div>
                  {lastQuote && <div className="wp-compare-quote">最近原话：{lastQuote}</div>}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

export function TodoList({
  items,
  searching,
  bucket,
  lens = 'all',
  coverages = [],
  onInspectGap,
  ...rowProps
}: TodoListProps): React.ReactElement {
  const pm = usePmStore();
  const prefs = useAppearance();
  const simple = !prefs.detailed;
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});

  const ordered = useMemo(() => sortItems(items, pm), [items, pm]);
  const comparePairs = useMemo(
    () => (searching || lens === 'projects' ? findSimilarDeliverables(ordered) : []),
    [ordered, searching, lens],
  );

  // 按项目视图：把同一项目的进展拆成「已确认进展 / 还差什么 / 谁在等谁」+ 未核对时段提示
  const projectGroups = useMemo(() => {
    if (lens !== 'projects') return [];
    const map = new Map<string, TodoItem[]>();
    for (const item of ordered) {
      if (item.status === 'rejected') continue;
      const key = item.groupName || '本机手工待办';
      const arr = map.get(key);
      if (arr) arr.push(item);
      else map.set(key, [item]);
    }
    for (const cov of coverages) {
      const key = cov.groupName || cov.groupId;
      if (!map.has(key) && (cov.gaps.length || cov.lastError)) {
        map.set(key, []);
      }
    }
    return Array.from(map.entries()).map(([groupName, list]) => {
      const cov = coverages.find((c) => (c.groupName || c.groupId) === groupName);
      const hasGap = Boolean(cov && (cov.gaps.length || cov.lastError));
      const confirmed = list.filter((t) => t.status === 'done');
      const waiting = list.filter((t) => !['done', 'closed', 'archived'].includes(t.status) && (t.bucket === 'followUp' || t.ownerKind === 'other'));
      const pending = list.filter(
        (t) => !['done', 'closed', 'archived'].includes(t.status) && t.bucket !== 'followUp' && t.ownerKind !== 'other',
      );
      return { groupName, cov, hasGap, confirmed, pending, waiting, all: list };
    });
  }, [lens, ordered, coverages]);

  const { overdue, todayItems, dayGroups } = useMemo(() => {
    const overdueList = ordered.filter((t) => (t.overdueMinutes ?? 0) > 0 && !['done', 'closed', 'archived'].includes(t.status));
    const rest = ordered.filter((t) => !((t.overdueMinutes ?? 0) > 0 && !['done', 'closed', 'archived'].includes(t.status)));
    if (searching || bucket !== 'mine' || lens !== 'all' || pm.sortMode === 'blockingFirst') {
      return { overdue: pm.sortMode === 'blockingFirst' ? [] : overdueList, todayItems: pm.sortMode === 'blockingFirst' ? ordered : rest, dayGroups: [] as { key: string; items: TodoItem[] }[] };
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
  }, [ordered, bucket, searching, lens, pm.sortMode]);

  const layout = useListLayout(ordered, !dayGroups.length && !overdue.length && lens === 'all' && !searching);
  const nearest = useMemo(() => {
    let earliest = Infinity;
    let id: string | undefined;
    for (const t of ordered) {
      if (!t.dueAtLocal || ['done', 'closed', 'archived'].includes(t.status)) continue;
      const time = Date.parse(t.dueAtLocal);
      if (time < earliest) {
        earliest = time;
        id = t.id;
      }
    }
    return id;
  }, [ordered]);

  // 极简视图：纯净单段列表，无分组标题、无日期折叠、无同名对照卡，跨分组只给最要紧的几条
  if (simple) {
    return (
      <div className="wp-list wp-list--simple" ref={layout.ref}>
        <ListArt onOpen={rowProps.onOpen} items={ordered} />
        <div role="list">
          {ordered.map((item) => (
            <TodoRow key={item.id} item={item} {...rowProps} nearest={nearest} showBucketBadge={false} />
          ))}
        </div>
      </div>
    );
  }

  if (lens === 'projects') {
    return (
      <div className="wp-list wp-list--projects" ref={layout.ref}>
        <DeliverableCompare pairs={comparePairs} pm={pm} onOpen={rowProps.onOpen} />
        {projectGroups.map((pg) => (
          <section key={pg.groupName} className="wp-project-group">
            <header className="wp-project-head">
              <h3>{pg.groupName}</h3>
              <span className="wp-project-counts">
                {pg.pending.length > 0 && <span>待办 {pg.pending.length}</span>}
                {pg.waiting.length > 0 && <span>跟进 {pg.waiting.length}</span>}
                {pg.confirmed.length > 0 && <span>已确认 {pg.confirmed.length}</span>}
              </span>
            </header>
            {pg.hasGap && pg.cov && (
              <button
                type="button"
                className="wp-project-gap"
                onClick={() => onInspectGap?.(pg.cov!)}
              >
                <AlertCircle aria-hidden="true" size={13} />
                <span>
                  {formatGapHeadline(pg.cov, pg.cov.gaps[0])}
                  {pg.cov.gaps[0]
                    ? `（${formatDateTime(pg.cov.gaps[0].from)}–${formatDateTime(pg.cov.gaps[0].to)}），未核对时段不能视为无新进展`
                    : ''}
                </span>
              </button>
            )}
            {pg.pending.length > 0 && (
              <div className="wp-project-sub">
                <div className="wp-project-sub-title">还差什么 / 待核实</div>
                <Rows items={pg.pending} {...rowProps} nearest={nearest} showBucketBadge />
              </div>
            )}
            {pg.waiting.length > 0 && (
              <div className="wp-project-sub">
                <div className="wp-project-sub-title">谁在等谁（跟进中）</div>
                <Rows items={pg.waiting} {...rowProps} nearest={nearest} showBucketBadge />
              </div>
            )}
            {pg.confirmed.length > 0 && (
              <div className="wp-project-sub">
                <div className="wp-project-sub-title">已确认进展</div>
                <Rows items={pg.confirmed} {...rowProps} nearest={nearest} showBucketBadge />
              </div>
            )}
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className={layout.vertical ? 'wp-list wp-vertical' : 'wp-list'} ref={layout.ref}>
      <ListArt onOpen={rowProps.onOpen} items={ordered} />
      {searching && <DeliverableCompare pairs={comparePairs} pm={pm} onOpen={rowProps.onOpen} />}
      {overdue.length > 0 ? (
        <section className="wp-list-section">
          <h3 className="wp-list-heading wp-list-heading--danger">
            {lens === 'overdue' ? `全部已过期（跨分组共 ${overdue.length} 条）` : UI.overdue}
          </h3>
          <Rows items={overdue} {...rowProps} nearest={nearest} showBucketBadge={rowProps.showBucketBadge || lens === 'overdue'} />
        </section>
      ) : null}

      {todayItems.length > 0 ? (
        <section className="wp-list-section">
          {overdue.length > 0 ? <h3 className="wp-list-heading">其余</h3> : null}
          <Rows items={todayItems} {...rowProps} nearest={nearest} />
        </section>
      ) : null}

      {dayGroups.map((group) => {
        const open = expandedDays[group.key] ?? (ordered.length <= 8 || !!searching);
        return (
          <section className="wp-list-section wp-list-section--old" key={group.key}>
            <button
              type="button"
              className="wp-day-toggle"
              aria-expanded={open}
              onClick={() => setExpandedDays((prev) => ({ ...prev, [group.key]: !open }))}
            >
              <span className="wp-day-arrow" aria-hidden="true">
                {open ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
              </span>
              <span>{formatDateOnly(`${group.key}T00:00:00`)}</span>
              <span className="wp-day-count">{group.items.length} 条</span>
            </button>
            {open ? (
              <div className="wp-day-body">
                <Rows items={group.items} {...rowProps} nearest={nearest} />
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
