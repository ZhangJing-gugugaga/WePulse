/**
 * 时间显示纯函数单测。
 *
 * 重点：只有日期没有钟点时不得编造钟点；过期时长按分钟/小时/天分级。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatDue,
  formatOverdue,
  isLongTitle,
  LONG_TITLE_LEN,
  parseLocal,
  toIsoLocal,
} from '../../src/lib/format.ts';

const NOW = new Date(2026, 11, 12, 9, 0, 0); // 2026-12-12 09:00 本地时间

test('无钟点时只显示日期，不编造钟点', () => {
  const due = toIsoLocal(new Date(2026, 11, 12, 0, 0, 0));
  assert.equal(formatDue(due, false, NOW), '今天');
  const tomorrow = toIsoLocal(new Date(2026, 11, 13, 0, 0, 0));
  assert.equal(formatDue(tomorrow, false, NOW), '明天');
  const far = toIsoLocal(new Date(2026, 11, 25, 0, 0, 0));
  assert.equal(formatDue(far, false, NOW), '12月25日');
});

test('有钟点时显示日期 + 钟点', () => {
  const due = toIsoLocal(new Date(2026, 11, 12, 10, 0, 0));
  assert.equal(formatDue(due, true, NOW), '今天 10:00');
  const tomorrow = toIsoLocal(new Date(2026, 11, 13, 9, 0, 0));
  assert.equal(formatDue(tomorrow, true, NOW), '明天 09:00');
});

test('缺截止时间时返回空串（界面按「时间未知」处理）', () => {
  assert.equal(formatDue(undefined, true, NOW), '');
  assert.equal(formatDue('不是时间', true, NOW), '');
});

test('过期时长分级显示', () => {
  assert.equal(formatOverdue(undefined), '');
  assert.equal(formatOverdue(0), '');
  assert.equal(formatOverdue(25), '已过期 25 分钟');
  assert.equal(formatOverdue(60), '已过期 1 小时');
  assert.equal(formatOverdue(200), '已过期 3 小时');
  assert.equal(formatOverdue(60 * 24 * 2 + 5), '已过期 2 天');
});

test('长标题判定阈值 40 字', () => {
  assert.equal(LONG_TITLE_LEN, 40);
  assert.equal(isLongTitle('发新版报价'), false);
  assert.equal(isLongTitle('把上周会议提到的三条需求整理成需求清单，并同步给设计同学确认排期后再回复项目经理'), false);
  const long = '把上周会议提到的三条需求整理成需求清单，并同步给设计同学确认排期后再回复项目经理知会';
  assert.equal(long.length, 42);
  assert.equal(isLongTitle(long), true);
});

test('parseLocal 对非法输入返回 null', () => {
  assert.equal(parseLocal(undefined), null);
  assert.equal(parseLocal(''), null);
  assert.equal(parseLocal('乱码'), null);
  assert.ok(parseLocal(toIsoLocal(new Date())) instanceof Date);
});
