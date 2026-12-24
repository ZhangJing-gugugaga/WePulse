import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rimDisplacement,
  lensLayout,
  cornerExponent,
  rimStrength,
} from '../../src/skins/liquidLens.ts';
import {
  adapt,
  contrast,
  pickInk,
  summarizeGrid,
  tintFloor,
  tintFloorExact,
  blendOver,
  computeSurfaceTone,
} from '../../src/skins/liquidAdapt.ts';

test('rim lens: 中心平坦不弯折，外缘向内弯折最强且方向指向中心', () => {
  const opts = { bezel: 40, radius: 24, corner: 2, power: 2.6 };
  assert.deepEqual(rimDisplacement(50, 50, 100, 100, opts), [0, 0]);
  const topLeft = rimDisplacement(1, 20, 100, 100, opts);
  assert.ok(topLeft[0] > 0, '左缘应向右（内）弯折');
  assert.ok(topLeft[0] > 0.5, '靠近外缘弯折应强');

  const topRight = rimDisplacement(99, 20, 100, 100, opts);
  assert.ok(topRight[0] < 0, '右缘应向左（内）弯折');

  const bottomLeft = rimDisplacement(20, 99, 100, 100, opts);
  assert.ok(bottomLeft[1] < 0, '下缘应向上（内）弯折');

  // 弯折强度随进入边缘内部单调递减（垂直边中点列）
  const s0 = rimStrength(0, 2.6);
  const s05 = rimStrength(0.5, 2.6);
  const s1 = rimStrength(1, 2.6);
  assert.ok(s0 > s05 && s05 > s1 && s1 === 0);
});

test('rim lens: 四角沿法线斜向内弯折，九宫格覆盖完整矩形无缝', () => {
  const [dx, dy] = rimDisplacement(0.5, 0.5, 100, 100, { bezel: 30, radius: 30, corner: 2, power: 2.6 });
  assert.ok(dx > 0 && dy > 0 && Math.abs(dx - dy) < 0.05, '45° 圆角顶点应近似沿对角线弯折');
  const layout = lensLayout(380, 540, 40);
  assert.equal(layout.length, 8);
  // 左上 + 右边条 = 380 宽
  assert.equal(layout[0]![2]! + layout[4]![2]! + layout[1]![2]!, 380);
  assert.equal(cornerExponent('squircle'), 4);
  assert.equal(cornerExponent('superellipse(1.25)'), 2 ** 1.25);
  assert.equal(cornerExponent('round'), 2);
});

test('adapt: pickInk 在阈值 ±0.05 滞回带内保持上一墨色不闪烁', () => {
  // 'light' = 浅墨白字（深底时用），'dark' = 深墨黑字（浅底时用）
  assert.equal(pickInk(0.48, null), 'light', '亮度低于 0.5 默认用白字');
  assert.equal(pickInk(0.52, 'light'), 'light', '已用白字时在 0.55 以内不翻成黑字');
  assert.equal(pickInk(0.56, 'light'), 'dark');
  assert.equal(pickInk(0.48, 'dark'), 'dark', '已用黑字时在 0.45 以上不翻成白字');
  assert.equal(pickInk(0.44, 'dark'), 'light');
});

test('adapt: 背景越花、彩度越高，玻璃自动越浓且抑制过艳串色', () => {
  const calm = adapt({ luminance: 0.5, texture: 0.02, color: [128, 128, 128] }, 'dark');
  const busy = adapt({ luminance: 0.45, texture: 0.45, color: [250, 30, 120] }, 'dark');
  assert.ok(busy.density > calm.density);
  assert.ok(busy.saturate < calm.saturate);
  assert.ok(busy.saturate >= 0.45 && busy.saturate <= 1);
});

test('tintFloor: 深/浅两种墨色在极端背景上均保底 ≥ 4.5:1 对比度', () => {
  for (const ink of ['dark', 'light'] as const) {
    for (const lum of [0.05, 0.3, 0.5, 0.75, 0.95]) {
      for (const texture of [0, 0.3, 0.9]) {
        // 'dark' 黑字配白色 tint（tintLevel 1.0），'light' 白字配深色 tint（tintLevel 0.08）
        const tintLevel = ink === 'dark' ? 1.0 : 0.08;
        const floor = tintFloor(lum, texture, ink, tintLevel);
        const spread = texture / 2;
        const backdrop = ink === 'light' ? Math.min(1, lum + spread) : Math.max(0, lum - spread);
        const mixed = backdrop + (tintLevel - backdrop) * floor;
        const ratio = contrast(
          ink === 'light' ? [245, 245, 247] : [20, 24, 28],
          [mixed * 255, mixed * 255, mixed * 255],
        );
        assert.ok(ratio >= 4.49, `${ink} lum=${lum} tex=${texture} 实测对比度 ${ratio.toFixed(2)} 不足`);
      }
    }
  }
});

test('summarizeGrid + computeSurfaceTone: 去极值平均并输出合法的三个 CSS 变量', () => {
  const pts = Array.from({ length: 15 }, (_, i) => [40 + i * 12, 50 + i * 11, 60 + i * 10] as [number, number, number]);
  const sample = summarizeGrid(pts)!;
  assert.ok(sample.luminance > 0.25 && sample.luminance < 0.75);
  assert.ok(sample.texture > 0.25);
  const tone = computeSurfaceTone({ sample, ink: 'light', tintRGB: [14, 38, 53], briFactor: 0.9, autoDensity: true });
  assert.ok(tone.density >= 0 && tone.density <= 1);
  assert.ok(tone.keep >= 0.45 && tone.keep <= 1);
  assert.ok(tone.floor >= 0 && tone.floor <= 0.92);
});

test('tintFloorExact: 真实三通道青蓝 tint 叠在亮白窗背景上逐像素混合后 ≥ 4.5:1', () => {
  // 实拍对抗回归：tint rgb(11,38,54)、backdrop rgb(220,235,245)（blur+saturate 后的白窗）配白字
  const tint: [number, number, number] = [11, 38, 54];
  const bg: [number, number, number] = [220, 235, 245];
  const floor = tintFloorExact(bg, 'light', tint, 0.91);
  const afterBg = bg.map((v) => Math.min(255, v * 0.91)) as [number, number, number];
  const ratio = contrast([245, 251, 255], blendOver(afterBg, tint, floor));
  assert.ok(ratio >= 4.5, `亮白底白字实测对比度 ${ratio.toFixed(2)} 应 ≥ 4.5`);
  // 旧灰度近似给出的 0.535 在该场景确实不够 4.5（确保测试有鉴别力）
  assert.ok(contrast([245, 251, 255], blendOver(afterBg, tint, 0.535)) < 4.5);

  // 浅玻璃深墨在暗背景上的精确保护
  const f2 = tintFloorExact([18, 36, 50], 'dark', [250, 253, 252], 1.07);
  const r2 = contrast([12, 28, 38], blendOver([18, 36, 50].map((v) => Math.min(255, v * 1.07)) as [number, number, number], [250, 253, 252], f2));
  assert.ok(r2 >= 4.5);
});
