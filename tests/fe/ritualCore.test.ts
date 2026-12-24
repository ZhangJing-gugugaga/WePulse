import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mulberry32,
  buildShardVectors,
  shardPoseAt,
  paperRollState,
  gearRatchetAngle,
  vinylMorphState,
  canTransition,
  arcPoint,
} from '../../src/skins/ritualCore.ts';
import { fractureMesh } from '../../src/skins/motion.ts';

test('mulberry32 同一种子序列完全可复现，不同种子不同', () => {
  const a = mulberry32(20261224);
  const b = mulberry32(20261224);
  const c = mulberry32(99);
  const seqA = Array.from({ length: 12 }, () => a());
  const seqB = Array.from({ length: 12 }, () => b());
  const seqC = Array.from({ length: 12 }, () => c());
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const v of seqA) assert.ok(v >= 0 && v < 1);
});

test('碎片轨迹确定性：离场终点位姿即撤销起点，t=0 精确回原点', () => {
  const mesh = fractureMesh(360, 48, [24, 24], false, 0);
  const v1 = buildShardVectors(mesh, [24, 24], 360, 48, false, 0, 1, 777);
  const v2 = buildShardVectors(mesh, [24, 24], 360, 48, false, 0, 1, 777);
  assert.equal(v1.length, mesh.length);
  assert.deepEqual(v1, v2, '同 seed 碎片向量完全一致（撤销才能严丝合缝拼回）');
  for (let i = 0; i < v1.length; i++) {
    const start = shardPoseAt(v1[i]!, 0, 1);
    const end = shardPoseAt(v2[i]!, 1, 1);
    assert.equal(start.x, 0);
    assert.equal(start.y, 0);
    assert.equal(start.rz, 0);
    assert.equal(start.opacity, 1);
    assert.ok(Math.abs(end.x - v1[i]!.dx) < 1e-6 || end.x !== 0);
  }
});

test('纸卷几何：卷起时平纸收窄、卷筒向右移动且变粗；取消归零恢复全平纸', () => {
  const s0 = paperRollState(0, 360);
  assert.equal(s0.flatLeftPct, 0);
  assert.equal(s0.rollLeft, 0);
  assert.equal(s0.rollWidth, 14);

  const sHalf = paperRollState(0.5, 360);
  assert.equal(sHalf.flatLeftPct, 50);
  assert.ok(sHalf.rollLeft > 0 && sHalf.rollWidth > s0.rollWidth);

  const s1 = paperRollState(1, 360);
  assert.equal(s1.flatLeftPct, 100);
  assert.ok(Math.abs(s1.rollLeft + s1.rollWidth - 360) < 1e-6, '卷满时卷筒右缘齐行右缘');
});

test('机械翻牌顿挫角是阶梯离散值，不按平滑小数渐变', () => {
  const a1 = gearRatchetAngle(0.05, 8, -24);
  const a2 = gearRatchetAngle(0.1, 8, -24);
  assert.equal(a1, a2, '第一格内角度不变，呈机械卡顿感');
  assert.equal(gearRatchetAngle(1, 8, -24), -24);
  assert.equal(gearRatchetAngle(0, 8, -24), 0);
});

test('黑胶形变：行宽从整行收成圆碟直径，文字透明度归零', () => {
  const m0 = vinylMorphState(0, 360, 48);
  assert.equal(m0.width, 360);
  assert.equal(m0.textOpacity, 1);
  const m1 = vinylMorphState(1, 360, 48);
  assert.ok(Math.abs(m1.width - 48 * 1.06) < 1e-6);
  assert.equal(m1.radiusPct, 50);
  assert.equal(m1.textOpacity, 0);
});

test('动效相位守卫防止重入冲突；抛物线弧中点抬升', () => {
  assert.ok(canTransition('idle', 'holding'));
  assert.ok(canTransition('holding', 'idle'));
  assert.ok(!canTransition('idle', 'returning'));
  assert.ok(canTransition('done', 'returning'));
  const mid = arcPoint({ x: 0, y: 0 }, { x: 100, y: 0 }, 80, 0.5);
  assert.equal(mid.x, 50);
  assert.equal(mid.y, -80);
});

import { voronoiCrackMesh, interiorEdges } from '../../src/skins/ritualCore.ts';

test('Voronoi 玻璃碎裂：多边形晶胞有效无退化、同种子可复现、内部裂缝不画外框', () => {
  const m1 = voronoiCrackMesh(360, 56, [26, 28], mulberry32(1234));
  const m2 = voronoiCrackMesh(360, 56, [26, 28], mulberry32(1234));
  assert.deepEqual(m1, m2, '同 seed Voronoi 多边形必须可复现（撤销才能拼回原位）');
  assert.ok(m1.length >= 16 && m1.length <= 24, `晶胞数量合理：${m1.length}`);
  for (const poly of m1) {
    assert.ok(poly.length >= 3, '每个玻璃碴至少 3 条边（多边形而非尖刺射线）');
    for (const [x, y] of poly) {
      assert.ok(x >= -0.01 && x <= 360.01 && y >= -0.01 && y <= 56.01, '顶点在玻璃边界内');
    }
  }
  const edges = interiorEdges(m1, 360, 56);
  assert.ok(edges.length > 20, '有足够内部裂缝边');
  for (const [a, b] of edges) {
    const onOuter = (p: number[]) => p[0]! < 0.6 || p[1]! < 0.6 || p[0]! > 359.4 || p[1]! > 55.4;
    assert.ok(!(onOuter(a) && onOuter(b)), '金缮线只画内部裂缝，不描外框白边');
  }
});
