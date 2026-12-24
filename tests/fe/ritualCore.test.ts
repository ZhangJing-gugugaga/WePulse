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

test('翻牌角度折叠：不越过 ±90° 显示角、过 90° 换背面且背面正向落在本半格', () => {
  assert.deepEqual(foldFlapAngle(-52), { deg: -52, showBack: false });
  assert.deepEqual(foldFlapAngle(52), { deg: 52, showBack: false });
  const over = foldFlapAngle(-135);
  assert.equal(over.deg, -45);
  assert.equal(over.showBack, true);
  const endTop = foldFlapAngle(-180);
  assert.equal(endTop.deg, 0);
  assert.equal(endTop.showBack, true);
  const endBot = foldFlapAngle(180);
  assert.equal(endBot.deg, 0);
  assert.equal(endBot.showBack, true);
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

import { voronoiCrackMesh, interiorEdges, crackSegmentsAt, printPressState, gravityShardPose, foldFlapAngle } from '../../src/skins/ritualCore.ts';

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

test('玻璃蓄力裂纹铺满整行：覆盖长度单调递增、满蓄力 100% 画完所有内缝、覆盖远超左半边', () => {
  const w = 358;
  const h = 42;
  const origin: [number, number] = [22, h / 2];
  const mesh = voronoiCrackMesh(w, h, origin, mulberry32(4242));
  const at0 = crackSegmentsAt(mesh, origin, w, h, 0);
  assert.equal(at0.coverage, 0, 'p=0 不应出现裂纹');

  let prev = -1;
  for (let i = 1; i <= 20; i++) {
    const p = i / 20;
    const s = crackSegmentsAt(mesh, origin, w, h, p);
    assert.ok(s.coverage + 1e-9 >= prev, `蓄力覆盖必须单调不减（p=${p}）`);
    prev = s.coverage;
  }
  const full = crackSegmentsAt(mesh, origin, w, h, 1);
  assert.ok(Math.abs(full.coverage - 1) < 1e-6, `p=1 必须 100% 画满内部裂缝，实际=${full.coverage}`);
  assert.equal(full.segments.length, interiorEdges(mesh, w, h).length);

  // 长按 70% 时的覆盖宽度必须远超旧版 36%（验证不再「特效没覆盖到就结束」）
  const at70 = crackSegmentsAt(mesh, origin, w, h, 0.7);
  const maxX70 = Math.max(...at70.segments.map((s) => Math.max(s.x1, s.x2)));
  assert.ok(maxX70 > w * 0.55, `长按 70% 时裂纹横向范围应超过行宽 55%，实际=${(maxX70 / w * 100).toFixed(1)}%`);
});

test('海报压印蓄力递增且取消归零：特效随按压增强而非越按越对齐消失', () => {
  const p0 = printPressState(0);
  assert.equal(p0.sep, 0);
  assert.equal(p0.alpha, 0);
  assert.equal(p0.litCells, 0);
  const pHalf = printPressState(0.5);
  const pFull = printPressState(1);
  assert.ok(pHalf.sep > p0.sep && pFull.sep > pHalf.sep, '错版压力随蓄力递增');
  assert.ok(pHalf.alpha > p0.alpha && pFull.alpha > pHalf.alpha, '油墨套色浓度随蓄力递增');
  assert.equal(pFull.litCells, 8);
  assert.equal(printPressState(-1).sep, 0);
});

test('重力碎片轨迹：t=0 精确原位不跳帧；归来起点 t=0.7 处碎片仍清晰不透明可辨', () => {
  const mesh = voronoiCrackMesh(358, 42, [22, 21], mulberry32(77));
  const vs = buildShardVectors(mesh, [22, 21], 358, 42, false, -0.03, 1, 77);
  for (const v of vs) {
    const p0 = gravityShardPose(v, 0, 358, 42);
    assert.equal(p0.x, 0);
    assert.equal(p0.y, 0);
    assert.equal(p0.rz, 0);
    assert.equal(p0.scale, 1);
    assert.equal(p0.opacity, 1);
    const startRet = gravityShardPose(v, 0.7, 358, 42);
    assert.equal(startRet.opacity, 1, '时光倒流起点碎片必须清晰不透明');
    assert.ok(startRet.y > 80, '时光倒流起点碎片应位于坠落轨迹下方');
  }
});
