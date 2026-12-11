/**
 * 状态优先级与四态尺寸的纯函数单测。
 *
 * 运行：`npm run test:fe`（或 `node --test tests/fe/`）
 * 断言来源：DESIGN.md 第 2 节「轻胶囊单一主信息优先级」与实现设计 3.5「四态与尺寸」。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRIORITY_ORDER,
  clampPanelHeight,
  deriveRestState,
  pickTopPriority,
  stripNeedsTint,
  stripTone,
  ISLAND_SIZES,
  PANEL_MAX_RATIO,
  type PriorityInput,
} from '../../src/island/statusPriority.ts';

function input(over: Partial<PriorityInput> = {}): PriorityInput {
  return {
    conn: 'ok',
    overdueCount: 0,
    reading: false,
    pendingCount: 0,
    paused: false,
    ...over,
  };
}

test('优先级顺序：异常 > 过期 > 读取中 > 待办数 > 已暂停', () => {
  assert.deepEqual([...PRIORITY_ORDER], ['error', 'overdue', 'reading', 'todo', 'paused', 'empty']);

  // 同时存在全部状态时，只取最高优先级的一项
  const all = input({
    conn: 'disconnected',
    overdueCount: 3,
    reading: true,
    pendingCount: 9,
    paused: true,
  });
  assert.equal(pickTopPriority(all).kind, 'error');

  // 去掉异常 → 过期
  assert.equal(pickTopPriority({ ...all, conn: 'ok' }).kind, 'overdue');
  // 去掉过期 → 读取中
  assert.equal(pickTopPriority({ ...all, conn: 'ok', overdueCount: 0 }).kind, 'reading');
  // 去掉读取中 → 待办数
  assert.equal(
    pickTopPriority({ ...all, conn: 'ok', overdueCount: 0, reading: false }).kind,
    'todo',
  );
  // 去掉待办 → 已暂停
  assert.equal(
    pickTopPriority({ ...all, conn: 'ok', overdueCount: 0, reading: false, pendingCount: 0 }).kind,
    'paused',
  );
  // 全部去掉 → 空闲
  assert.equal(
    pickTopPriority({
      conn: 'ok',
      overdueCount: 0,
      reading: false,
      pendingCount: 0,
      paused: false,
    }).kind,
    'empty',
  );
});

test('异常连接态各自有独立文案与语气', () => {
  const disconnected = pickTopPriority(input({ conn: 'disconnected' }));
  assert.equal(disconnected.kind, 'error');
  assert.equal(disconnected.tone, 'danger');
  assert.match(disconnected.text, /微信已断开/);

  const unsupported = pickTopPriority(input({ conn: 'unsupported' }));
  assert.equal(unsupported.tone, 'danger');
  assert.match(unsupported.text, /不支持/);

  const noKey = pickTopPriority(input({ conn: 'noKey' }));
  assert.equal(noKey.tone, 'warn');
  assert.match(noKey.text, /密钥/);

  const balance = pickTopPriority(input({ conn: 'balance' }));
  assert.equal(balance.tone, 'warn');
  assert.match(balance.text, /余额/);
});

test('过期文案带条数', () => {
  assert.equal(pickTopPriority(input({ overdueCount: 1 })).text, '1 条已过期');
  assert.equal(pickTopPriority(input({ overdueCount: 4 })).text, '4 条已过期');
});

test('待办数：有标题时带标题，没有标题时只给条数', () => {
  const withTitle = pickTopPriority(input({ pendingCount: 3, topTitle: '发新版报价' }));
  assert.equal(withTitle.kind, 'todo');
  assert.equal(withTitle.text, '3 条 · 发新版报价');

  const noTitle = pickTopPriority(input({ pendingCount: 1 }));
  assert.equal(noTitle.text, '1 条待办');
});

test('0 条且无异常 → 静默细条；其余情况 → 轻胶囊', () => {
  assert.equal(deriveRestState(input()), 'strip');
  assert.equal(deriveRestState(input({ pendingCount: 1 })), 'capsule');
  assert.equal(deriveRestState(input({ conn: 'noKey' })), 'capsule');
  // 读取中但 0 条：静息态仍是细条（读取中由胶囊主信息表达，不改变静息态判定）
  assert.equal(deriveRestState(input({ reading: true })), 'strip');
});

test('细条只在有异常或过期时透出状态色', () => {
  assert.equal(stripNeedsTint(input()), false);
  assert.equal(stripTone(input()), 'neutral');
  assert.equal(stripNeedsTint(input({ overdueCount: 2 })), true);
  assert.equal(stripTone(input({ overdueCount: 2 })), 'danger');
  assert.equal(stripNeedsTint(input({ conn: 'noKey' })), true);
  assert.equal(stripTone(input({ conn: 'noKey' })), 'warn');
});

test('四态逻辑尺寸与设计文档 3.5 一致', () => {
  assert.deepEqual(ISLAND_SIZES.strip, { width: 120, height: 6 });
  assert.deepEqual(ISLAND_SIZES.capsule, { width: 320, height: 40 });
  assert.equal(ISLAND_SIZES.panel.width, 380);
  assert.deepEqual(ISLAND_SIZES.toast, { width: 340, height: 112 });
});

test('面板高度钳制在 [最小高度, 屏高 55%]', () => {
  assert.equal(PANEL_MAX_RATIO, 0.55);
  // 内容很矮时不低于最小高度
  assert.equal(clampPanelHeight(80, 1000), 220);
  // 内容很高时不超过屏高 55%
  assert.equal(clampPanelHeight(5000, 1000), 550);
  // 中间值原样取整
  assert.equal(clampPanelHeight(333.4, 1000), 333);
});
