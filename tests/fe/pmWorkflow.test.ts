import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickAdd } from '../../src/lib/quickAddParser.ts';
import { buildDailyBriefing, formatGapDuration, formatGapHeadline } from '../../src/lib/briefing.ts';
import { collectDueReminders } from '../../src/lib/reminderTicker.ts';
import { DEFAULT_PM_STORE } from '../../src/lib/pmMeta.ts';
import type { CoverageView, TodoItem } from '../../src/ipc/contract.ts';

test('快速新增正确解析「明天下午三点提醒我…」且不误写成对方交付截止', () => {
  const now = new Date(2026, 11, 22, 14, 0, 0);
  const parsed = parseQuickAdd('明天下午三点提醒我找小林要开发群的测试数据', now);
  assert.equal(parsed.kind, 'reminder');
  assert.equal(parsed.needsTimeClarification, false);
  assert.equal(parsed.dueAtLocal, undefined);
  assert.ok(parsed.remindAt?.includes('2026-12-23T15:00:00'));
  assert.equal(parsed.title, '找小林要开发群的测试数据');
});

test('快速新增支持短时相对提醒与模糊提醒的诚实兜底', () => {
  const now = new Date(2026, 11, 22, 14, 0, 0);
  const short = parseQuickAdd('10秒后提醒我找小林确认数据', now);
  assert.equal(short.kind, 'reminder');
  assert.ok(short.remindAt);
  assert.equal(Date.parse(short.remindAt) - now.getTime(), 10_000);
  assert.equal(short.title, '找小林确认数据');

  const vague = parseQuickAdd('过几天提醒我问一下客户进度', now);
  assert.equal(vague.kind, 'none');
  assert.equal(vague.needsTimeClarification, true);
  assert.ok(vague.clarificationHint && vague.clarificationHint.length > 0);
});

test('快速新增区分明确截止时间', () => {
  const now = new Date(2026, 11, 22, 10, 0, 0);
  const parsed = parseQuickAdd('今天 18:00 前发客户报价', now);
  assert.equal(parsed.kind, 'due');
  assert.equal(parsed.dueHasClock, true);
  assert.ok(parsed.dueAtLocal?.includes('2026-12-22T18:00:00'));
});

test('缺口时长格式化与每日进展简报如实呈现未核实事项与缺口', () => {
  const from = '2026-12-19T14:00:00+08:00';
  const to = '2026-12-19T16:30:00+08:00';
  assert.equal(formatGapDuration(from, to), '2 小时 30 分钟');

  const cov: CoverageView = {
    groupId: 'g-dev',
    groupName: '开发群',
    source: 'builtin',
    gaps: [{ from, to, reason: '这段时间本机没有同步到消息' }],
  };
  assert.equal(formatGapHeadline(cov, cov.gaps[0]), '开发群有 2 小时 30 分钟的消息未核对');

  const items: TodoItem[] = [
    {
      id: 't-suspect-done',
      title: '发新版报价（客户版）',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      status: 'suspectDone',
      bucket: 'mine',
      dueHasClock: true,
      urgency: 'normal',
      mustRead: false,
      modelConfirmed: true,
      pinnedNote: false,
      createdAt: '2026-12-21T08:00:00Z',
      updatedAt: '2026-12-22T01:30:00Z',
      sources: [],
    },
    {
      id: 't-contract',
      title: '华东大客户合同盖章',
      groupId: 'g-contract',
      groupName: '大客户华东合同群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      status: 'open',
      bucket: 'mine',
      dueHasClock: true,
      urgency: 'high',
      mustRead: true,
      modelConfirmed: true,
      pinnedNote: false,
      createdAt: '2026-12-22T02:00:00Z',
      updatedAt: '2026-12-22T02:00:00Z',
      sources: [],
    },
  ];

  const pm = {
    ...DEFAULT_PM_STORE,
    todos: {
      't-suspect-done': { evidenceUncertain: '老周说报价已发，客户版待核实' },
      't-contract': { blocking: { active: true, reason: '挡住下周正式签约' } },
    },
  };

  const summary = buildDailyBriefing(items, [cov], pm, new Date(2026, 11, 22, 18, 0, 0));
  assert.equal(summary.unverifiedCount, 1);
  assert.equal(summary.blockedCount, 1);
  assert.ok(summary.text.includes('客户版待核实'));
  assert.ok(summary.text.includes('开发群有 2 小时 30 分钟的消息未核对'));
  assert.ok(summary.text.includes('未核对时段不能视为无新进展'));
  assert.ok(summary.tomorrowFirstTarget.includes('华东大客户合同盖章'));
});

test('实时提醒支持跟进事项独立开关并去重不刷屏', () => {
  const nowMs = Date.parse('2026-12-22T15:00:05+08:00');
  const followItem: TodoItem = {
    id: 't-follow',
    title: '等小林给数据',
    groupId: 'g-dev',
    groupName: '开发群',
    origin: 'followUp',
    ownerKind: 'other',
    ownerName: '小林',
    status: 'open',
    bucket: 'followUp',
    dueAtLocal: '2026-12-22T15:00:00+08:00',
    dueHasClock: true,
    urgency: 'normal',
    mustRead: false,
    modelConfirmed: true,
    pinnedNote: false,
    createdAt: '2026-12-22T00:00:00Z',
    updatedAt: '2026-12-22T00:00:00Z',
    sources: [],
  };

  const fired = new Set<string>();
  const pmOff = { ...DEFAULT_PM_STORE, followUpReminders: false };
  assert.equal(collectDueReminders([followItem], pmOff, nowMs, fired, true).length, 0);

  const pmOn = { ...DEFAULT_PM_STORE, followUpReminders: true };
  const hits = collectDueReminders([followItem], pmOn, nowMs, fired, true);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.kind, 'followUp');
  assert.ok(hits[0]!.targetSummary.includes('小林'));

  fired.add(hits[0]!.key);
  assert.equal(collectDueReminders([followItem], pmOn, nowMs + 1000, fired, true).length, 0);
});
