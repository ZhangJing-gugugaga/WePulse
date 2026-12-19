import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DETACH_HOLD_MS, TOAST_TTL_MS, CAPSULE_LEAVE_DWELL_MS, HOVER_DELAY_MS, dwellTime } from '../../src/island/dwell.ts';
import { SNAP_ZONE_DIP, outsideSnapZone } from '../../src/island/dragAnchor.ts';
import { nextTool } from '../../src/island/panelTools.ts';
import { filterChats } from '../../src/lib/conversations.ts';
import { articleSamples, listArticles } from '../../src/ipc/articleSamples.ts';

test('独立窗口权限与默认权限相同，启动隐藏', () => {
  const json = path => JSON.parse(readFileSync(new URL('../../src-tauri/' + path, import.meta.url), 'utf8'));
  const { app } = json('tauri.conf.json');
  const panel = app.windows.find(w => w.label === 'panel');
  const island = app.windows.find(w => w.label === 'island');
  assert.notEqual(panel.url, island.url);
  for (const w of [panel, island]) {
    assert.equal(w.visible, false);
    assert.equal(w.transparent, true);
    assert.equal(w.focus, false);
    assert.equal(w.url, 'index.html?win=' + w.label);
  }
  const cap = app.security.capabilities.find(c => c.windows?.includes('panel'));
  assert.deepEqual(cap.permissions, json('capabilities/default.json').permissions);
});

test('悬停停止计时，离开后重新获得完整 20 秒，固定不影响通知', () => {
  assert.equal(HOVER_DELAY_MS, 180);
  for (const ms of [DETACH_HOLD_MS, TOAST_TTL_MS, CAPSULE_LEAVE_DWELL_MS]) assert.ok(ms >= 20_000);
  for (const kind of ['toast', 'floating', 'preview'] as const) {
    assert.equal(dwellTime(kind, true, false), null);
    assert.equal(dwellTime(kind, false, false), 20_000);
  }
  assert.equal(dwellTime('floating', false, true), null);
  assert.equal(dwellTime('toast', false, true), 20_000);
  assert.equal(dwellTime('brush', false, false), 1800);
});

test('任一边在 48 DIP 内就吸附，含混合 DPI 临界点', () => {
  assert.equal(SNAP_ZONE_DIP, 48);
  assert.equal(outsideSnapZone([200, 60, 120, 500], 1.25), false);
  assert.equal(outsideSnapZone([200, 61, 120, 500], 1.25), true);
  assert.equal(outsideSnapZone([48, 100]), false);
});

test('新增按钮切换，快捷键始终打开，搜索与新增互斥', () => {
  assert.equal(nextTool(null, 'add'), 'add');
  assert.equal(nextTool('add', 'add'), null);
  assert.equal(nextTool('add', 'add', true), 'add');
  assert.equal(nextTool('search', 'add'), 'add');
  assert.equal(nextTool('add', null), null);
});

test('群聊私聊筛选先尊重显式类型，再兼容旧 ID，筛选不改变勾选', () => {
  const records = [{ id: 'a@chatroom', name: '项目' }, { id: 'a', name: '小林', selected: false },
    { id: 'legacy', name: '林业', kind: 'group' }];
  assert.deepEqual(filterChats(records, 'private', ''), [records[1]]);
  assert.deepEqual(filterChats(records, 'group', '林'), [records[2]]);
  assert.equal(filterChats(records, 'all', '').length, 3);
  assert.equal(records[1]?.selected, false);
});

test('文章样例按状态、来源、关键词和分页返回冻结契约字段', () => {
  const items = articleSamples('2026-12-20T01:00:00Z');
  assert.equal(listArticles(items, { limit: 1 }).total, 3);
  assert.equal(listArticles(items, { offset: 1, limit: 1 }).items[0]?.fetchStatus, 'pending');
  assert.equal(listArticles(items, { status: 'blocked' }).total, 1);
  assert.equal(listArticles(items, { groupId: 'unknown' }).total, 0);
  assert.ok(listArticles(items, { keyword: '评审' }).items[0]?.summary?.actionItems.length);
});
