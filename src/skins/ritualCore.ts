/**
 * 六套皮肤可逆物理动效的纯函数内核（零 DOM 依赖，可独立单测）。
 *
 * 核心思想「确定性时光倒流」：
 * 离场时的碎片轨迹 / 纸卷几何 / 飞走弧线全部由 seed 确定性生成并记入档案；
 * 撤销时不重新随机，而是把同一组物理轨迹按 t: 1 → 0 逆向回放，保证碎片严丝合缝拼回原位、
 * 纸卷从飞走的方向沿原抛物线飞回再摊开。
 */

export function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** Mulberry32 确定性伪随机数发生器：同 seed 必得同序列（用于碎片与轨迹复现）。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ShardVector {
  x: number;
  y: number;
  dx: number;
  dy: number;
  arch: number;
  spinZ: number;
  spinX: number;
  spinY: number;
  delay: number;
  duration: number;
  side: number;
}

export interface ShardPose {
  x: number;
  y: number;
  rx: number;
  ry: number;
  rz: number;
  scale: number;
  opacity: number;
}

/**
 * 由可复现 seed 为每块玻璃碎片计算抛射轨迹参数。
 * 归位时逆向使用同一向量，终点必然精确落在原多边形位置。
 */
export function buildShardVectors(
  mesh: number[][][],
  origin: [number, number],
  w: number,
  h: number,
  slash: boolean,
  slope: number,
  force: number,
  seed: number,
): ShardVector[] {
  const rand = mulberry32(seed);
  return mesh.map((poly) => {
    const x = poly.reduce((s, p) => s + p[0]!, 0) / poly.length;
    const y = poly.reduce((s, p) => s + p[1]!, 0) / poly.length;
    const side = y > h / 2 + (x - w / 2) * slope ? 1 : -1;
    const dist = slash
      ? Math.min(1, x / Math.max(1, w))
      : Math.min(1, Math.hypot(x - origin[0], y - origin[1]) / Math.max(1, w));
    // 消耗随机数的顺序必须固定，保证不同调用顺序无关
    const r1 = rand();
    const r2 = rand();
    const r3 = rand();
    const r4 = rand();
    const r5 = rand();
    const spinZ = (r1 - 0.5) * 180;
    const tilt = side * (16 + r2 * 60);
    const dx = ((slash ? 18 : 10) + (x - origin[0]) * 0.12 + (r3 - 0.5) * 34) * force;
    const dy = side * (16 + r4 * 34) * force;
    return {
      x,
      y,
      dx,
      dy,
      arch: (18 + r5 * 28) * force,
      spinZ,
      spinX: tilt * 1.2,
      spinY: spinZ * 0.85,
      delay: dist * 64,
      duration: 540 + r5 * 90,
      side,
    };
  });
}

/** 计算碎片在归一化时间 t (0=原位, 1=散落终点) 的三维位姿与透明度。 */
export function shardPoseAt(v: ShardVector, t: number, force = 1): ShardPose {
  const s = clamp01(t);
  // 先向外抛（有抛物线拱顶），后受重力下落
  const archY = -Math.sin(s * Math.PI) * v.arch;
  const fallY = s * s * (58 + Math.abs(v.dy) * 0.6) * force;
  const x = v.dx * s * force;
  const y = (v.dy * s + archY + fallY) * force;
  const scale = 1 - 0.16 * s;
  const opacity = s < 0.55 ? 1 : Math.max(0, 1 - (s - 0.55) / 0.42);
  const z = (n: number) => (n === 0 ? 0 : n);
  return {
    x: z(x),
    y: z(y),
    rx: z(v.spinX * s),
    ry: z(v.spinY * s),
    rz: z(v.spinZ * s),
    scale,
    opacity,
  };
}

export function poseToTransform(p: ShardPose): string {
  return `translate3d(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px, 0px) rotateZ(${p.rz.toFixed(2)}deg) rotateX(${p.rx.toFixed(2)}deg) rotateY(${p.ry.toFixed(2)}deg) scale(${p.scale.toFixed(3)})`;
}

/** 纸卷实时几何：progress 0..1（从左向右收卷，卷筒越卷越粗） */
export interface PaperRollState {
  /** 未卷入平纸左边界百分比（卷筒左侧已卷起的部分被收起） */
  flatLeftPct: number;
  rollLeft: number;
  rollWidth: number;
  /** 卷轴截面纸圈旋转相位（滚动视觉反馈） */
  spinDeg: number;
}

export function paperRollState(progress: number, rowW: number): PaperRollState {
  const p = clamp01(progress);
  const rollWidth = 14 + p * 24; // 从薄纸芯 14px 卷到粗纸卷 38px
  const rollLeft = p * Math.max(0, rowW - rollWidth);
  return {
    flatLeftPct: p * 100,
    rollLeft,
    rollWidth,
    spinDeg: -p * 540,
  };
}

/**
 * 翻牌角度折叠（不依赖 preserve-3d / backface-visibility，软件与 GPU 渲染完全一致）：
 * 真实转角 angleDeg ∈ [-180, 0]（上片）或 [0, 180]（下片）；
 * 超过 90° 后映射回 [0, 90] 显示角并切换背面可见性，使牌片始终留在本半格槽位内、背面文字正向可读。
 */
export function foldFlapAngle(angleDeg: number): { deg: number; showBack: boolean } {
  const mag = Math.min(180, Math.max(0, Math.abs(angleDeg)));
  const sign = angleDeg < 0 ? -1 : 1;
  const showBack = mag > 90;
  const folded = showBack ? 180 - mag : mag;
  const deg = folded === 0 ? 0 : sign * folded;
  return { deg, showBack };
}

/** 机械翻牌蓄力顿挫角：阶梯式步进，不平滑漂移（模拟棘轮一格一格咬合） */
export function gearRatchetAngle(progress: number, steps = 8, maxDeg = -22): number {
  const p = clamp01(progress);
  const step = Math.min(steps, Math.floor(p * steps + 0.001));
  const v = (step / steps) * maxDeg;
  return v === 0 ? 0 : v;
}

/** 黑胶圆碟形变：progress 0..1 把矩形行收成一枚圆碟 */
export function vinylMorphState(
  progress: number,
  rowW: number,
  rowH: number,
): { width: number; radiusPct: number; discScale: number; textOpacity: number; spinDeg: number } {
  const p = clamp01(progress);
  const ease = 1 - Math.pow(1 - p, 3);
  const discSize = rowH * 1.06;
  return {
    width: rowW - (rowW - discSize) * ease,
    radiusPct: ease * 50,
    discScale: 0.22 + 0.78 * ease,
    textOpacity: Math.max(0, 1 - p * 2.2),
    spinDeg: p * 420,
  };
}

/** 撤销/完成状态机：纯逻辑守卫，避免动画重入互相覆盖 */
export type RitualPhase = 'idle' | 'holding' | 'exiting' | 'done' | 'returning';

export function canTransition(from: RitualPhase, to: RitualPhase): boolean {
  const allowed: Record<RitualPhase, RitualPhase[]> = {
    idle: ['holding', 'exiting'],
    holding: ['idle', 'exiting'],
    exiting: ['done'],
    done: ['returning'],
    returning: ['idle'],
  };
  return allowed[from].includes(to);
}

/** 抛物线弧线路径采样（供纸卷/唱片/海报飞走与飞回共用弧线） */
export function arcPoint(
  from: { x: number; y: number },
  to: { x: number; y: number },
  lift: number,
  t: number,
): { x: number; y: number } {
  const s = clamp01(t);
  const x = from.x + (to.x - from.x) * s;
  const y = from.y + (to.y - from.y) * s - Math.sin(s * Math.PI) * lift;
  return { x, y };
}

/* ==================== Voronoi 玻璃碎裂几何（纯函数） ==================== */

type Pt = [number, number];

/** 用半平面 (p - mid)·n <= 0 裁剪凸多边形（Sutherland–Hodgman 半平面版）。 */
function clipPolyHalfPlane(poly: Pt[], mid: Pt, normal: Pt): Pt[] {
  const out: Pt[] = [];
  if (!poly.length) return out;
  const side = (p: Pt) => (p[0] - mid[0]) * normal[0] + (p[1] - mid[1]) * normal[1];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const da = side(a);
    const db = side(b);
    if (da <= 0) out.push(a);
    if ((da <= 0 && db > 0) || (da > 0 && db <= 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** 由多边形边列表提取去重后的内部裂缝线段（排除紧贴外框的边）。 */
export function interiorEdges(mesh: number[][][], w: number, h: number): [[number, number], [number, number]][] {
  const seen = new Set<string>();
  const edges: [[number, number], [number, number]][] = [];
  const onOuter = (x: number, y: number) =>
    x < 0.6 || y < 0.6 || x > w - 0.6 || y > h - 0.6;
  for (const poly of mesh) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i] as Pt;
      const b = poly[(i + 1) % poly.length] as Pt;
      if (onOuter(a[0], a[1]) && onOuter(b[0], b[1])) continue; // 外框边不画，避免描出白框
      const ka = `${a[0].toFixed(1)},${a[1].toFixed(1)}`;
      const kb = `${b[0].toFixed(1)},${b[1].toFixed(1)}`;
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([[a[0], a[1]], [b[0], b[1]]]);
    }
  }
  return edges;
}

/**
 * 真玻璃 Voronoi 多边形碎裂网格（替代放射扇形三角形，绝不出现满屏横贯直线的涂鸦感）。
 * - 撞击点周围密集布置细碎冰晶核（5 颗），外围分层散布较大玻璃块（17 颗）；
 * - 外轮廓切成八角形以贴合圆角玻璃边缘；
 * - 返回每个 Voronoi 晶胞的多边形顶点数组，碎片带自然不规则多边形边。
 */
export function voronoiCrackMesh(
  w: number,
  h: number,
  origin: Pt,
  randFn: () => number = Math.random,
): number[][][] {
  const seeds: Pt[] = [];
  // 核心细碎冰晶簇（靠近撞击点）
  for (let i = 0; i < 5; i++) {
    const ang = (i / 5) * Math.PI * 2 + randFn() * 0.6;
    const r = 9 + randFn() * 20;
    seeds.push([
      Math.max(4, Math.min(w - 4, origin[0] + Math.cos(ang) * r)),
      Math.max(3, Math.min(h - 3, origin[1] + Math.sin(ang) * r * 0.65)),
    ]);
  }
  // 外围分层散布（4 列 × 4 行抖动网格，均匀无长刺）
  const cols = 4;
  const rows = 4;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const gx = ((c + 0.18 + randFn() * 0.64) / cols) * w;
      const gy = ((r + 0.15 + randFn() * 0.7) / rows) * h;
      seeds.push([gx, gy]);
    }
  }

  // 圆角近似的八边形外接框（四角切去 10% 小角）
  const cx = Math.min(w * 0.18, 22);
  const cy = Math.min(h * 0.32, 14);
  const boundary: Pt[] = [
    [cx, 0], [w - cx, 0], [w, cy], [w, h - cy],
    [w - cx, h], [cx, h], [0, h - cy], [0, cy],
  ];

  const cells: number[][][] = [];
  for (let i = 0; i < seeds.length; i++) {
    let poly = boundary.slice();
    const s = seeds[i]!;
    for (let j = 0; j < seeds.length && poly.length >= 3; j++) {
      if (i === j) continue;
      const o = seeds[j]!;
      const mid: Pt = [(s[0] + o[0]) / 2, (s[1] + o[1]) / 2];
      const normal: Pt = [o[0] - s[0], o[1] - s[1]];
      poly = clipPolyHalfPlane(poly, mid, normal);
    }
    if (poly.length >= 3) cells.push(poly);
  }
  return cells;
}

export interface CrackSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * 玻璃蓄力裂纹推进：按径向波前从按压点向整张玻璃蔓延。
 * - p=0 无裂纹；p 增大时绘制长度覆盖率单调不减；
 * - ratio 到 1（p >= 0.94）时所有 Voronoi 内部裂缝 100% 画完（coverage = 1），绝不留半边无裂纹就碎。
 */
export function crackSegmentsAt(
  mesh: number[][][],
  origin: Pt,
  w: number,
  h: number,
  pRaw: number,
): { ratio: number; segments: CrackSegment[]; coverage: number } {
  const raw = interiorEdges(mesh, w, h).map(([a, b]) => ({
    a,
    b,
    da: Math.hypot(a[0] - origin[0], a[1] - origin[1]),
    db: Math.hypot(b[0] - origin[0], b[1] - origin[1]),
    len: Math.hypot(b[0] - a[0], b[1] - a[1]),
  }));
  const maxR = raw.reduce((m, e) => Math.max(m, e.da, e.db), 40);
  const totalLen = raw.reduce((s, e) => s + e.len, 0) || 1;
  const ratio = clamp01(pRaw / 0.94);
  const reach = ratio * (maxR + 26);
  const segments: CrackSegment[] = [];
  let drawnLen = 0;

  if (ratio > 0.01) {
    for (const s of raw) {
      const { a, b, da, db } = s;
      if (Math.min(da, db) > reach) continue;
      let t = 1;
      if (Math.max(da, db) > reach) {
        const steps = 16;
        for (let k = 1; k <= steps; k++) {
          const tk = k / steps;
          const px = a[0] + (b[0] - a[0]) * tk;
          const py = a[1] + (b[1] - a[1]) * tk;
          if (Math.hypot(px - origin[0], py - origin[1]) > reach) {
            t = (k - 1) / steps;
            break;
          }
        }
      }
      const x2 = a[0] + (b[0] - a[0]) * t;
      const y2 = a[1] + (b[1] - a[1]) * t;
      segments.push({ x1: a[0], y1: a[1], x2, y2 });
      drawnLen += s.len * t;
    }
  }
  return { ratio, segments, coverage: drawnLen / totalLen };
}

/** 套色海报蓄力压印状态：错版压力与墨量随蓄力递增（取消 p→0 时归零复原，绝不反向收敛消失） */
export function printPressState(pRaw: number): { sep: number; alpha: number; rollerXNorm: number; litCells: number } {
  const p = clamp01(pRaw);
  return {
    sep: p * 3.2,
    alpha: p <= 0.002 ? 0 : Math.min(0.78, p * 1.25),
    rollerXNorm: p,
    litCells: Math.min(8, Math.floor(p * 8 + 0.001)),
  };
}

/** 重力碎裂轨迹位姿：先向两侧微迸开再加速坠向桌面下方；只用 2D 旋转与位移避免 3D 翻面重栅格化掉帧。 */
export function gravityShardPose(v: ShardVector, t: number, w: number, _h: number): ShardPose {
  const s = clamp01(t);
  const cx = v.x - w / 2;
  const scatterX = (cx / Math.max(1, w)) * 52 + v.dx * 0.7;
  const x = scatterX * Math.sqrt(s);
  const y = s * 26 + s * s * 290 + v.dy * 0.45 * s;
  const z = (n: number) => (n === 0 ? 0 : n);
  return {
    x: z(x),
    y: z(y),
    rx: 0,
    ry: 0,
    rz: z(v.spinZ * s * 0.55),
    scale: 1 - 0.14 * s,
    opacity: s < 0.72 ? 1 : Math.max(0, 1 - (s - 0.72) / 0.26),
  };
}
