import type { TodoItem } from '../ipc/contract';
import type { PmStoreData } from './pmMeta';

const INACTIVE = new Set(['done', 'closed', 'archived', 'rejected']);

function weight(item: TodoItem, pm: PmStoreData): number {
  const overdue = item.overdueMinutes ?? 0;
  if (overdue > 0) return 1000 + Math.min(overdue, 500);
  const meta = pm.todos[item.id];
  if (item.status === 'suspectDone' || item.status === 'confirmPending') return 820;
  if (item.pinnedTop || meta?.blocking?.active || item.urgency === 'high') return 760;
  if (item.dueAtLocal && Number.isFinite(Date.parse(item.dueAtLocal))) {
    const diff = Date.parse(item.dueAtLocal) - Date.now();
    if (diff <= 24 * 3600 * 1000) return 600;
  }
  return 100;
}

/**
 * 极简视图「现在最该做的 N 件事」：
 * - 只看未完成事项；优先我自己的（待我/待确认），不够 N 条再拿等别人交付的补齐；
 * - 同一梯队按逾期时长、待确认、置顶/阻断、到期时间先后排。
 */
export function pickFocusItems(items: TodoItem[], pm: PmStoreData, limit = 6): TodoItem[] {
  const active = items.filter((t) => !INACTIVE.has(t.status));
  const score = (a: TodoItem) => weight(a, pm);
  const byPriority = (a: TodoItem, b: TodoItem) => {
    const s = score(b) - score(a);
    if (s !== 0) return s;
    const da = a.dueAtLocal ? Date.parse(a.dueAtLocal) : Infinity;
    const db = b.dueAtLocal ? Date.parse(b.dueAtLocal) : Infinity;
    return da - db;
  };
  const mine = active.filter((t) => t.bucket === 'mine' || t.bucket === 'confirm').sort(byPriority);
  const rest = active.filter((t) => t.bucket !== 'mine' && t.bucket !== 'confirm').sort(byPriority);
  return [...mine, ...rest].slice(0, limit);
}

/** 极简视图候选总数（用于显示「还有 N 条」）。 */
export function activeCount(items: TodoItem[]): number {
  return items.filter((t) => !INACTIVE.has(t.status)).length;
}
