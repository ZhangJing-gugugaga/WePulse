/**
 * 拖动贴边的前端配合单测。
 *
 * 分工（与后端对齐）：锚点与偏移的**权威判定在后端**
 * （最近边 + 96 DIP 死区 + 350ms 最小切换间隔 + 平滑移动）。
 * 前端只负责：① 超过阈值才算拖动；② 上报指针在岛窗口内的坐标；③ 松手带 commit。
 *
 * 运行：`npm run test:fe`
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DRAG_THRESHOLD_PX,
  isDragStarted,
  toDragPoint,
} from '../../src/island/dragAnchor.ts';

test('拖动阈值：小于阈值算点击，不算拖动', () => {
  assert.equal(DRAG_THRESHOLD_PX, 8);
  assert.equal(isDragStarted(3, 3), false);
  assert.equal(isDragStarted(7, 0), false);
  assert.equal(isDragStarted(8, 0), true);
  assert.equal(isDragStarted(6, 6), true);
});

test('上报的坐标是指针在岛窗口内的 CSS 坐标（clientX/clientY），取整', () => {
  assert.deepEqual(toDragPoint(12.4, 20.6), { dragX: 12, dragY: 21 });
  assert.deepEqual(toDragPoint(0, 0), { dragX: 0, dragY: 0 });
  assert.deepEqual(toDragPoint(319.9, 39.2), { dragX: 320, dragY: 39 });
});

test('前端不再自行判定锚点（锚点是后端权威）', async () => {
  const mod = await import('../../src/island/dragAnchor.ts');
  const names = Object.keys(mod);
  // 旧的前端选边函数必须已经移除，避免与后端权威值打架
  ['pickAnchorWithHysteresis', 'pickOffset', 'nearestAnchor', 'edgeDistances'].forEach((gone) => {
    assert.ok(!names.includes(gone), `前端不应再有 ${gone}：锚点判定已归后端`);
  });
});

test('46 DIP 胶囊下边缘拖动时保留指针偏移', () => {
  assert.deepEqual(toDragPoint(130, 45.7), { dragX: 130, dragY: 46 });
});
