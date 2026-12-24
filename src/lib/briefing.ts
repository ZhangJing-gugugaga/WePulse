/**
 * 下班前进展简报与未核对缺口时长格式化（纯函数，可单测）。
 */

import type { CoverageGap, CoverageView, TodoItem } from '../ipc/contract';
import type { PmStoreData } from './pmMeta';

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function fmtDateTime(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.round((a - b) / 86_400_000);
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diff === 0) return `今天 ${clock}`;
  if (diff === -1) return `昨天 ${clock}`;
  if (diff === 1) return `明天 ${clock}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${clock}`;
}

function fmtDue(iso: string | undefined, hasClock: boolean, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.round((a - b) / 86_400_000);
  const datePart = diff === 0 ? '今天' : diff === 1 ? '明天' : diff === -1 ? '昨天' : diff === 2 ? '后天' : `${d.getMonth() + 1}月${d.getDate()}日`;
  return hasClock ? `${datePart} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : datePart;
}

function fmtOverdue(mins: number | undefined): string {
  if (!mins || mins < 1) return '';
  if (mins < 60) return `逾期 ${Math.floor(mins)} 分钟`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `逾期 ${h} 小时`;
  return `逾期 ${Math.floor(h / 24)} 天`;
}

export function formatGapDuration(fromIso: string, toIso: string): string {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return '一段时间';
  const totalMin = Math.max(1, Math.round((to - from) / 60_000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0 && mins > 0) return `${hours} 小时 ${mins} 分钟`;
  if (hours > 0) return `${hours} 小时`;
  return `${mins} 分钟`;
}

export function formatGapHeadline(cov: CoverageView, gap?: CoverageGap): string {
  const name = cov.groupName || cov.groupId;
  if (gap) {
    return `${name}有 ${formatGapDuration(gap.from, gap.to)}的消息未核对`;
  }
  if (cov.lastError) {
    return `${name}最近一次读取未完成`;
  }
  return `${name}尚有消息未核对`;
}

export interface BriefingSummary {
  text: string;
  tomorrowFirstTarget: string;
  unverifiedCount: number;
  blockedCount: number;
}

export function buildDailyBriefing(
  allTodos: TodoItem[],
  coverages: CoverageView[],
  pm: PmStoreData,
  now: Date = new Date(),
): BriefingSummary {
  const byGroup = new Map<string, TodoItem[]>();
  for (const todo of allTodos) {
    if (todo.status === 'rejected') continue;
    const key = todo.groupName || '本机手工待办';
    const arr = byGroup.get(key);
    if (arr) arr.push(todo);
    else byGroup.set(key, [todo]);
  }

  const gapByGroup = new Map<string, CoverageView>();
  let unverifiedCount = 0;
  for (const cov of coverages) {
    if (cov.gaps.length || cov.lastError || !cov.coveredTo) {
      gapByGroup.set(cov.groupName || cov.groupId, cov);
      unverifiedCount += Math.max(1, cov.gaps.length);
      if (!byGroup.has(cov.groupName || cov.groupId)) {
        byGroup.set(cov.groupName || cov.groupId, []);
      }
    }
  }

  const lines: string[] = [];
  const nextMorningCandidates: { score: number; label: string }[] = [];
  let blockedCount = 0;

  for (const [groupName, items] of byGroup.entries()) {
    const active = items.filter((t) => !['done', 'closed', 'archived'].includes(t.status));
    const confirmedDone = items.filter((t) => t.status === 'done');
    const covGap = gapByGroup.get(groupName);
    const parts: string[] = [];

    if (confirmedDone.length > 0) {
      parts.push(`已完成：${confirmedDone.slice(0, 2).map((t) => t.title).join('、')}`);
    }

    for (const item of active) {
      const meta = pm.todos[item.id];
      const owner = item.ownerName || (item.ownerKind === 'unknown' ? '责任人待确认' : '我');
      if (meta?.blocking?.active) {
        blockedCount += 1;
        parts.push(`${item.title}（阻断：${meta.blocking.reason || '影响下一步交付'}，${owner}负责）`);
        nextMorningCandidates.push({ score: 1, label: `${owner}（${groupName} · ${item.title}，阻断下游）` });
      } else if (item.status === 'suspectDone') {
        parts.push(
          meta?.evidenceUncertain
            ? `${item.title}：${meta.evidenceUncertain}。下一步找${owner}确认版本和收件人`
            : `${item.title}：群里有人提及已发，但交付证据尚待核实，下一步找${owner}确认`,
        );
        nextMorningCandidates.push({ score: 2, label: `${owner}（核实「${item.title}」版本与收件人）` });
      } else if (item.status === 'suspectTransferred') {
        const to = meta?.suggestedAssignee || '接手人';
        parts.push(`${item.title}：${to}提出接手，待确认是否转入跟进`);
        nextMorningCandidates.push({ score: 3, label: `${to}（确认接手「${item.title}」）` });
      } else if (item.status === 'confirmPending' || item.ownerKind === 'unknown') {
        parts.push(`${item.title}（负责人未明，待确认归属）`);
        nextMorningCandidates.push({ score: 4, label: `${groupName}确认「${item.title}」负责人` });
      } else if ((item.overdueMinutes ?? 0) > 0) {
        const overdue = fmtOverdue(item.overdueMinutes);
        const checkTip = meta?.nextCheckAt ? `，下次检查 ${fmtDateTime(meta.nextCheckAt, now)}` : '';
        parts.push(`${item.title}（${owner}，${overdue}${checkTip}）`);
        nextMorningCandidates.push({ score: 1.5, label: `${owner}（跟进已逾期「${item.title}」）` });
      } else if (item.bucket === 'followUp') {
        const due = fmtDue(item.dueAtLocal, item.dueHasClock, now);
        const check = meta?.nextCheckAt ? `，下次检查 ${fmtDateTime(meta.nextCheckAt, now)}` : '';
        const lastLog = meta?.urgeLogs?.[0] ? `，${meta.urgeLogs[0].note}` : '';
        parts.push(`跟进「${item.title}」（${owner}${due ? `，约定 ${due}` : ''}${check}${lastLog}）`);
        nextMorningCandidates.push({ score: 3.5, label: `${owner}（跟进「${item.title}」交付）` });
      } else if (item.dueAtLocal) {
        const due = fmtDue(item.dueAtLocal, item.dueHasClock, now);
        parts.push(`${item.title}（${due}，${owner}）`);
        nextMorningCandidates.push({ score: 4.5, label: `${owner}（${due}「${item.title}」）` });
      }
    }

    if (covGap) {
      const gap = covGap.gaps[0];
      const range = gap ? `（${fmtDateTime(gap.from, now)} 至 ${fmtDateTime(gap.to, now)}）` : '';
      parts.push(`注意：${formatGapHeadline(covGap, gap)}${range}，未核对时段不能视为无新进展，需补查或去微信核对`);
    }

    if (parts.length > 0) {
      lines.push(`${groupName}　${parts.join('；')}。`);
    }
  }

  nextMorningCandidates.sort((a, b) => a.score - b.score);
  const tomorrowFirstTarget = nextMorningCandidates[0]?.label ?? '暂无高优阻塞项，按计划核对跟进清单';

  const header = `【今日项目进展简报 · ${now.getMonth() + 1}月${now.getDate()}日】`;
  const footer = `\n明天第一件事优先找：${tomorrowFirstTarget}`;
  const body = lines.length > 0 ? lines.join('\n') : '当前暂无需要汇报的活跃进展。';

  return {
    text: `${header}\n${body}${footer}`,
    tomorrowFirstTarget,
    unverifiedCount,
    blockedCount,
  };
}
