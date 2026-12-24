/**
 * 前端实时提醒调度（含短时提醒与跟进检查提醒）。
 *
 * - 支持「待我处理」截止/提醒时间，以及开启「跟进提醒」后的「需跟进」交付/下次检查时间。
 * - 到点时触发统一提醒卡载荷，携带明确提醒对象、群名与事项内容，不重复刷屏。
 */

import type { TodoItem } from '../ipc/contract';
import type { PmStoreData } from './pmMeta';

export interface LiveReminderHit {
  key: string;
  todoId: string;
  groupId?: string;
  groupName?: string;
  ownerName?: string;
  title: string;
  dueText?: string;
  kind: 'reminder' | 'followUp' | 'due';
  targetSummary: string;
}

export function collectDueReminders(
  items: TodoItem[],
  pm: PmStoreData,
  nowMs: number,
  firedKeys: Set<string>,
  remindersEnabled: boolean,
): LiveReminderHit[] {
  if (!remindersEnabled) return [];
  const hits: LiveReminderHit[] = [];

  for (const item of items) {
    if (['done', 'closed', 'archived', 'rejected'].includes(item.status)) continue;
    const meta = pm.todos[item.id];
    const isFollow = item.bucket === 'followUp' || item.ownerKind === 'other';
    if (isFollow && !pm.followUpReminders) continue;

    // 优先级：明确设定的下次检查/提醒时间 > 有钟点的近期交付/截止时间
    const candidates: Array<{ iso?: string; kind: LiveReminderHit['kind'] }> = [
      { iso: meta?.nextCheckAt, kind: isFollow ? 'followUp' : 'reminder' },
      { iso: item.postponeUntil, kind: meta?.remindOnly ? 'reminder' : isFollow ? 'followUp' : 'reminder' },
    ];
    if (item.dueAtLocal && item.dueHasClock) {
      candidates.push({ iso: item.dueAtLocal, kind: isFollow ? 'followUp' : 'due' });
    }

    for (const c of candidates) {
      if (!c.iso) continue;
      const ts = Date.parse(c.iso);
      if (!Number.isFinite(ts)) continue;
      // 仅对「刚到达（过去 90 秒内）」的提醒触发弹窗，避免历史过期事项开机刷屏
      if (ts <= nowMs && nowMs - ts <= 90_000) {
        const key = `${item.id}|${c.iso}`;
        if (firedKeys.has(key)) continue;
        const targetSummary =
          c.kind === 'followUp'
            ? `跟进提醒 · 找 ${item.ownerName || '对方'} 核对交付`
            : meta?.remindTarget
              ? `定时提醒 · ${meta.remindTarget}`
              : c.kind === 'reminder'
                ? '定时提醒 · 该你介入处理'
                : '到期提醒';
        hits.push({
          key,
          todoId: item.id,
          groupId: item.groupId,
          groupName: item.groupName,
          ownerName: item.ownerName,
          title: item.title,
          dueText: c.iso,
          kind: c.kind,
          targetSummary,
        });
        break;
      }
    }
  }

  return hits;
}
