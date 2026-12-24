/**
 * Wallpaper-adaptive glass tone — port of Glasswork's adapt.js (algorithms only, zero DOM).
 *
 * Upstream: https://github.com/kubai087/glasswork/blob/v1.1.0/adapt.js
 * (MIT License, Copyright (c) 2026 Kubai087 — 完整许可文本见 THIRD-PARTY-NOTICES.md)
 *
 * 纯函数模块：不访问 document/window，可在 Node 原生 --test 中直接单测。
 */

export type RGB = [number, number, number];
/** 墨色颜色：'light' = 浅墨白字（配深玻璃）；'dark' = 深墨黑字（配浅玻璃） */
export type InkKind = 'light' | 'dark';

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function smoothstep(v: number): number {
  const a = clamp(v, 0, 1);
  return a * a * (3 - 2 * a);
}

export const luma = ([r, g, b]: RGB): number => (r * 0.299 + g * 0.587 + b * 0.114) / 255;
export const chroma = ([r, g, b]: RGB): number => (Math.max(r, g, b) - Math.min(r, g, b)) / 255;

export interface WallpaperSample {
  /** 去掉最暗最亮各 2 点后的平均亮度 0..1 */
  luminance: number;
  /** 15 点最亮减最暗 0..1 */
  texture: number;
  /** 平均 RGB 0..255 */
  color: RGB;
  /** 彩度 0..1 */
  chroma: number;
  /** 85 分位亮度（文字最可能压到的亮斑） */
  high: number;
  /** 15 分位亮度（深墨文字最可能压到的暗斑） */
  low: number;
  /** 最亮 3 点的平均 RGB（白字最不利背景色） */
  highColor: RGB;
  /** 最暗 3 点的平均 RGB（黑字最不利背景色） */
  lowColor: RGB;
}

/**
 * 由 15 个采样点（5×3 网格 RGB）计算亮度、纹理差与去尾均值色。
 * 基于 Glasswork sampler().sample，并额外给出 85/15 分位亮度供文字安全底线使用。
 */
export function summarizeGrid(points: RGB[]): WallpaperSample | null {
  if (points.length < 5) return null;
  const entries = points.map((color) => ({ color, l: luma(color) })).sort((a, b) => a.l - b.l);
  const drop = entries.length >= 10 ? 2 : 0;
  const kept = entries.slice(drop, entries.length - drop);
  const texture = entries[entries.length - 1]!.l - entries[0]!.l;
  const mean = (pick: (v: { color: RGB; l: number }) => number) =>
    kept.reduce((sum, v) => sum + pick(v), 0) / kept.length;
  const color: RGB = [0, 1, 2].map((i) => mean((v) => v.color[i]!)) as RGB;
  const hiIdx = Math.min(entries.length - 1, Math.floor(entries.length * 0.85));
  const loIdx = Math.floor(entries.length * 0.15);
  const avgTop = (from: number, to: number): RGB => {
    const seg = entries.slice(from, to);
    return [0, 1, 2].map((i) => seg.reduce((s, v) => s + v.color[i]!, 0) / seg.length) as RGB;
  };
  return {
    luminance: mean((v) => v.l),
    texture,
    color,
    chroma: chroma(color),
    high: entries[hiIdx]!.l,
    low: entries[loIdx]!.l,
    highColor: avgTop(Math.max(0, entries.length - 4), entries.length),
    lowColor: avgTop(0, Math.min(4, entries.length)),
  };
}

/** 带 ±band 滞回区间的墨色选择，防止在临界亮度上反复闪烁。 */
export function pickInk(luminance: number, previous: InkKind | null, threshold = 0.5, band = 0.05): InkKind {
  const shift = previous === 'light' ? band : previous === 'dark' ? -band : 0;
  return luminance < threshold + shift ? 'light' : 'dark';
}

/** 根据背景亮度、纹理、彩度计算浓度 (0..1) 与保留饱和度系数 (0.45..1)。 */
export function adapt(sample: Pick<WallpaperSample, 'luminance' | 'texture' | 'color'>, ink: InkKind): { density: number; saturate: number } {
  const near =
    ink === 'dark'
      ? smoothstep((0.8 - sample.luminance) / 0.35)
      : smoothstep((sample.luminance - 0.12) / 0.4);
  const c = chroma(sample.color);
  return {
    density: clamp(near * 0.55 + sample.texture * 0.7 + c * 0.3, 0, 1),
    saturate: clamp(1 - c * 0.75, 0.45, 1),
  };
}

export const TEXT_CONTRAST = 4.5;
const INK_RGB: Record<InkKind, RGB> = { light: [245, 245, 247], dark: [20, 24, 28] };
const MAX_FLOOR = 0.92;

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
export function relativeLuminance(rgb: RGB): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}
export function contrast(a: RGB, b: RGB): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * 二分求最小 tint 不透明度 `--floor`，使墨色在背景最不利点（亮墨遇最亮点、暗墨遇最暗点）
 * 依然达到 4.5:1 对比度。
 */
export function tintFloor(luminance: number, texture: number, ink: InkKind, tintLevel: number): number {
  const spread = clamp(Number(texture) || 0, 0, 1) / 2;
  const mean = clamp(Number(luminance) || 0, 0, 1);
  const backdrop = ink === 'light' ? Math.min(1, mean + spread) : Math.max(0, mean - spread);
  const reads = (alpha: number) => {
    const mixed = backdrop + (tintLevel - backdrop) * alpha;
    const gray: RGB = [mixed * 255, mixed * 255, mixed * 255];
    return contrast(INK_RGB[ink], gray) >= TEXT_CONTRAST;
  };
  if (reads(0)) return 0;
  if (!reads(MAX_FLOOR)) return MAX_FLOOR;
  let low = 0;
  let high = MAX_FLOOR;
  for (let step = 0; step < 16; step += 1) {
    const middle = (low + high) / 2;
    if (reads(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/** 精确 sRGB alpha 混合：CSS 普通 background 叠在 backdrop-filter 之后的标准合成公式。 */
export function blendOver(backdrop: RGB, tint: RGB, alpha: number): RGB {
  const a = clamp(alpha, 0, 1);
  return [
    backdrop[0] * (1 - a) + tint[0] * a,
    backdrop[1] * (1 - a) + tint[1] * a,
    backdrop[2] * (1 - a) + tint[2] * a,
  ];
}

/**
 * 按真实三通道 tint 颜色求最小不透明度 --floor（替代把 tint 近似成灰度的旧做法）。
 * 对 backdrop 先做亮度系数近似（模拟 backdrop-filter brightness），再逐通道做 sRGB alpha 合成并验 WCAG 对比度。
 */
/** 小字号中文待办在玻璃上的阅读舒适对比度目标（高于 AA 4.5 及格线，避免周边亮背景同化干扰） */
export const COMFORT_CONTRAST = 5.8;

export function tintFloorExact(backdropRGB: RGB, ink: InkKind, tintRGB: RGB, briFactor = 1, minContrast = COMFORT_CONTRAST): number {
  const bg: RGB = [
    clamp(backdropRGB[0] * briFactor, 0, 255),
    clamp(backdropRGB[1] * briFactor, 0, 255),
    clamp(backdropRGB[2] * briFactor, 0, 255),
  ];
  const targetInk = ink === 'light' ? [245, 251, 255] as RGB : [12, 28, 38] as RGB;
  const passes = (alpha: number) => contrast(targetInk, blendOver(bg, tintRGB, alpha)) >= minContrast;
  let raw: number;
  if (passes(0)) raw = 0;
  else if (!passes(MAX_FLOOR)) raw = MAX_FLOOR;
  else {
    let low = 0;
    let high = MAX_FLOOR;
    for (let step = 0; step < 18; step += 1) {
      const mid = (low + high) / 2;
      if (passes(mid)) high = mid;
      else low = mid;
    }
    raw = high;
  }
  // 工程余量 +0.06：吸收叠在 tint 上方的内倒角光带、室内灯位柔光以及 blur 扩散边缘带来的额外增亮
  return clamp(raw + (raw > 0 && raw < MAX_FLOOR ? 0.06 : 0), 0, 0.95);
}

export interface SurfaceAdaptInput {
  sample: WallpaperSample | null;
  /** 'dark' = 深墨黑字（配浅玻璃），'light' = 浅墨白字（配深烟玻璃） */
  ink: InkKind;
  /** 材质 tint 的实际 RGB 颜色 0..255 */
  tintRGB: RGB;
  /** backdrop-filter 中 brightness() 的近似倍率 */
  briFactor?: number;
  /** 自适应开关（关闭时只保留 floor 安全底线，密度用固定值） */
  autoDensity: boolean;
  fallbackDensity?: number;
}

/** 计算写进元素内联样式 --density / --keep / --floor 的三个数值。 */
export function computeSurfaceTone(input: SurfaceAdaptInput): { density: number; keep: number; floor: number } {
  const { sample, ink, tintRGB, briFactor = 1, autoDensity, fallbackDensity = 0.4 } = input;
  if (!sample) {
    return { density: fallbackDensity, keep: 1, floor: 0.22 };
  }
  const a = adapt(sample, ink);
  const worstBg = ink === 'light' ? sample.highColor : sample.lowColor;
  return {
    density: autoDensity ? a.density : fallbackDensity,
    keep: autoDensity ? a.saturate : 1,
    floor: tintFloorExact(worstBg, ink, tintRGB, briFactor),
  };
}
