/**
 * 拖动贴边锚点判定的纯函数单测。
 *
 * 断言来源：真机反馈「稍微移动就从上面吸附到下面，抽搐瞬移」。
 * 回归口径：
 * 1. 判定必须基于**屏幕坐标**，而不是灵动岛自己的窗口坐标；
 * 2. 换边必须带迟滞，微小位移不切 anchor；
 * 3. 明确拖到另一边时必须能换边（迟滞不能把正常拖动卡死）。
 *
 * 运行：`npm run test:fe`
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DRAG_THRESHOLD_PX,
  SWITCH_MARGIN_PX,
  edgeDistances,
  isDragStarted,
  nearestAnchor,
  pickAnchorWithHysteresis,
  pickOffset,
} from '../../src/island/dragAnchor.ts';

/** 1920×1080 的屏幕 */
const SCREEN = { width: 1920, height: 1080 };

test('距离按屏幕四条边计算，不受灵动岛窗口尺寸影响', () => {
  const d = edgeDistances({ x: 960, y: 540 }, SCREEN);
  assert.deepEqual(d, { top: 540, bottom: 540, left: 960, right: 960 });

  // 靠近上边：top 最小
  const nearTop = edgeDistances({ x: 960, y: 40 }, SCREEN);
  assert.equal(nearestAnchor(nearTop), 'top');
  // 靠近下边：bottom 最小
  const nearBottom = edgeDistances({ x: 960, y: 1040 }, SCREEN);
  assert.equal(nearestAnchor(nearBottom), 'bottom');
  // 靠近左边 / 右边
  assert.equal(nearestAnchor(edgeDistances({ x: 30, y: 540 }, SCREEN)), 'left');
  assert.equal(nearestAnchor(edgeDistances({ x: 1890, y: 540 }, SCREEN)), 'right');
});

test('越界坐标被钳到 0，不会算出负距离', () => {
  const d = edgeDistances({ x: -50, y: -20 }, SCREEN);
  assert.equal(d.left, 0);
  assert.equal(d.top, 0);
  assert.ok(d.right > 0 && d.bottom > 0);
});

test('旧 bug 复现口径：窗口内坐标不再被误判成贴底', () => {
  // 旧实现用 innerWidth/innerHeight（灵动岛只有 320×40），
  // 手指在窗口里稍微往下一动，distBottom 就小于 distTop，anchor 从 top 跳到 bottom。
  // 现在用屏幕坐标：同样的屏幕位置依然稳稳贴着上边。
  const screenPoint = { x: 960, y: 30 };
  assert.equal(pickAnchorWithHysteresis(screenPoint, SCREEN, 'top'), 'top');
  // 即便贴近屏幕中线，只要没近过迟滞也不换边
  assert.equal(pickAnchorWithHysteresis({ x: 960, y: 520 }, SCREEN, 'top'), 'top');
});

test('微小位移不切 anchor（迟滞生效）', () => {
  // 当前贴上边，指针在上边附近抖动：始终保持 top
  [8, 20, 40, 100, 300, 480].forEach((y) => {
    assert.equal(
      pickAnchorWithHysteresis({ x: 960, y }, SCREEN, 'top'),
      'top',
      `y=${y} 时不应从 top 切走`,
    );
  });
  // 迟滞边界：过中线 δ 时，top 与 bottom 的距离差是 2δ（对称）。
  // 差值不足 SWITCH_MARGIN_PX 时不换边。
  const justUnder = 540 + SWITCH_MARGIN_PX / 2 - 1;
  const dist = edgeDistances({ x: 960, y: justUnder }, SCREEN);
  assert.equal(dist.top - dist.bottom, SWITCH_MARGIN_PX - 2);
  assert.equal(pickAnchorWithHysteresis({ x: 960, y: justUnder }, SCREEN, 'top'), 'top');
  // 差值刚好达到 SWITCH_MARGIN_PX 时才换边（边界取等号，避免「差一点永远不换」）
  const exact = 540 + SWITCH_MARGIN_PX / 2;
  assert.equal(edgeDistances({ x: 960, y: exact }, SCREEN).top - edgeDistances({ x: 960, y: exact }, SCREEN).bottom, SWITCH_MARGIN_PX);
  assert.equal(pickAnchorWithHysteresis({ x: 960, y: exact }, SCREEN, 'top'), 'bottom');
});

test('明确拖到另一边时能换边（迟滞不卡死正常拖动）', () => {
  // 从上边一路拖到屏幕底部
  assert.equal(pickAnchorWithHysteresis({ x: 960, y: 1000 }, SCREEN, 'top'), 'bottom');
  // 从上边拖到最左
  assert.equal(pickAnchorWithHysteresis({ x: 20, y: 60 }, SCREEN, 'top'), 'left');
  // 从上边拖到最右
  assert.equal(pickAnchorWithHysteresis({ x: 1900, y: 60 }, SCREEN, 'top'), 'right');
  // 从底部拖回顶部
  assert.equal(pickAnchorWithHysteresis({ x: 960, y: 20 }, SCREEN, 'bottom'), 'top');
});

test('等距时结果稳定，不随机换边', () => {
  // 正中心：四边等距，nearestAnchor 固定返回 top（顺序稳定）
  const center = edgeDistances({ x: 960, y: 540 }, SCREEN);
  assert.equal(nearestAnchor(center), 'top');
  // 反复调用结果一致
  for (let i = 0; i < 5; i += 1) {
    assert.equal(nearestAnchor(center), 'top');
  }
});

test('offset：上下贴边按水平偏移，左右贴边按垂直偏移', () => {
  assert.equal(pickOffset('top', { x: 960, y: 20 }, SCREEN), 0);
  assert.equal(pickOffset('top', { x: 1160, y: 20 }, SCREEN), 200);
  assert.equal(pickOffset('bottom', { x: 760, y: 1060 }, SCREEN), -200);
  assert.equal(pickOffset('left', { x: 20, y: 640 }, SCREEN), 100);
  assert.equal(pickOffset('right', { x: 1900, y: 440 }, SCREEN), -100);
});

test('拖动阈值：小于阈值算点击，不算拖动', () => {
  assert.equal(DRAG_THRESHOLD_PX, 8);
  assert.equal(isDragStarted(3, 3), false);
  assert.equal(isDragStarted(7, 0), false);
  assert.equal(isDragStarted(8, 0), true);
  assert.equal(isDragStarted(6, 6), true);
});
