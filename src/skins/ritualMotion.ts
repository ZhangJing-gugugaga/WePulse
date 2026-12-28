/**
 * 六套皮肤「离场特写（Exit）+ 时光倒流归来（Return）」运行时 v3（单时间轴相位层叠架构）。
 *
 * 为什么用单时间轴而不是多段 await tween 串接：
 * 多段 await 在低帧率/软件渲染设备上，每次段间交接都要多等一个 rAF 帧才进入下一段——5 段串接凭空多出
 * 数百毫秒空档（既卡顿又会拉长完成与归来时间）。单时间轴按 elapsedMs 在一帧内顺序渲染所有已开始相位
 * （已完成相位固定取 u=1、当前相位取实时 u，后渲染的相位自然覆盖前序相位控制的同一属性），段间零空帧、总时长严格等于设计值。
 *
 * 交互铁律：
 * 1. 蓄力在原行铺满后先播原地完成特写（裂纹满网亮闪/纸卷卷紧/落朱砂印/扣牌翻正/套色合版），特写到位那一帧才 closeSlot() 提交 complete()。
 * 2. 归来全程隐藏真实行内容（保留布局占位），舞台独占演绎，末尾 95ms 交叉淡化交棒给真实行——绝不叠字。
 * 3. 同 todoId 新离场/归来会先中止旧舞台，绝不双舞台同屏。
 * 4. 全部轨迹使用 rAF + performance.now()，可在受控时钟下 30fps 逐帧精确验收。
 */

import type { Look, Skin } from './model';
import { motionOff } from './motion';
import {
  clamp01,
  mulberry32,
  buildShardVectors,
  poseToTransform,
  voronoiCrackMesh,
  interiorEdges,
  gravityShardPose,
  type ShardVector,
} from './ritualCore';
import {
  ensureStage,
  makeMirrorBox,
  makeLightGlassBox,
  buildBoardFlapParts,
  renderBoardAngles,
  drawVinylDiscDisc,
  renderPaperRefs,
  makePrintPlate,
  startHoldRig,
  markSourceHolding,
  type RigTakeOver,
} from './ritualRig';
import { observeListReflow } from './ritualFlip';

export interface RitualRecord {
  todoId: string;
  skin: Skin;
  seed: number;
  rect: { left: number; top: number; width: number; height: number };
  mesh?: number[][][];
  origin: [number, number];
  vectors?: ShardVector[];
  slash: boolean;
  slope: number;
  base: string;
  accent: string;
  fg: string;
  at: number;
}

const archive = new Map<string, RitualRecord>();
const activeExits = new Map<string, (commit?:boolean) => void>();
const activeReturns = new Map<string, () => void>();

function saveRecord(rec: RitualRecord): void {
  archive.set(rec.todoId, rec);
  if (archive.size > 12) {
    const firstKey = archive.keys().next().value;
    if (firstKey !== undefined) archive.delete(firstKey);
  }
}

export function getRitualRecord(todoId: string): RitualRecord | undefined {
  return archive.get(todoId);
}

export function clearRitualArchive(): void {
  archive.clear();
  titleCache.clear();
  for(const stop of activeReturns.values())stop();
  for(const stop of activeExits.values())stop(true);
  document.getElementById('wp-ritual-stage')?.replaceChildren();
}

function themeColors(): { base: string; accent: string; fg: string } {
  const rs = getComputedStyle(document.documentElement);
  return {
    base: rs.getPropertyValue('--sk-base').trim() || '#f9f1dc',
    accent: rs.getPropertyValue('--sk-accent').trim() || '#8ff5dc',
    fg: rs.getPropertyValue('--sk-fg').trim() || '#f5fbff',
  };
}

function clampT(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function easeOutCubic(t: number): number {
  const c = clampT(t);
  return 1 - Math.pow(1 - c, 3);
}

function easeInCubic(t: number): number {
  const c = clampT(t);
  return c * c * c;
}

function easeInOutCubic(t: number): number {
  const c = clampT(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function easeOutBack(t: number, s = 1.35): number {
  const c = clampT(t);
  const u = c - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 基于 performance.now + rAF 的补间循环；step 接收 (进度 0..1, 已进行毫秒数) */
function tween(duration: number, step: (t: number, elapsedMs: number) => void, isAborted: () => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    if (isAborted()) {
      resolve(false);
      return;
    }
    const start = performance.now();
    let done = false;
    const tick = (now: number) => {
      if (done) return;
      if (isAborted()) {
        done = true;
        resolve(false);
        return;
      }
      const elapsedMs = Math.max(0, now - start);
      const t = clampT(elapsedMs / Math.max(1, duration));
      try {
        step(t, elapsedMs);
      } catch {
        // 单帧样式异常不阻塞整体结束与清理
      }
      if (t < 1) requestAnimationFrame(tick);
      else {
        done = true;
        resolve(true);
      }
    };
    requestAnimationFrame(tick);
  });
}

interface Phase {
  start: number;
  end: number;
  enter?: () => void;
  render: (u: number) => void;
}

/**
 * 单时间轴相位层叠运行器：
 * - 每帧对 i=0..activeIdx 依次 enter（仅一次）再 render(clamp(u_i))；后面的相位后执行，覆盖共享属性。
 * - closeAtMs 在当帧 enter 完成后、render 之前触发一次 closeSlot()。
 * - onCleanup 在 finally 中执行（清粒子、复位宿主 transform）。
 */
async function runTimeline(
  phases: Phase[],
  closeAtMs: number,
  closeSlot: () => void,
  isAborted: () => boolean,
  onCleanup?: () => void,
): Promise<void> {
  const total = phases.reduce((m, p) => Math.max(m, p.end), 0);
  const entered = new Set<number>();
  let closed = false;
  try {
    await tween(total, (_t, elapsedRaw) => {
      const elapsed = Math.min(total, elapsedRaw);
      let activeIdx = 0;
      for (let i = 0; i < phases.length; i++) {
        const ph = phases[i]!;
        if (elapsed >= ph.start) {
          if (!entered.has(i)) {
            entered.add(i);
            ph.enter?.();
          }
          activeIdx = i;
        }
      }
      if (!closed && closeAtMs >= 0 && elapsed >= closeAtMs) {
        closed = true;
        closeSlot();
      }
      for (let i = 0; i <= activeIdx; i++) {
        const ph = phases[i]!;
        if (!entered.has(i)) continue;
        const u = clampT((elapsed - ph.start) / Math.max(1, ph.end - ph.start));
        ph.render(u);
      }
    }, isAborted);
  } finally {
    onCleanup?.();
  }
}

function fixedBoxAt(
  rect: { left: number; top: number; width: number; height: number },
  cls: string,
): HTMLElement {
  const el = document.createElement('div');
  el.className = `rt-exit-box ${cls}`.trim();
  Object.assign(el.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    pointerEvents: 'none',
  });
  return el;
}

/** 盖章期间把镜像里的到期时间淡去（办完即无期限；归来提印后再恢复），避免印章压住红字两边露半截 */
function setMirrorDueOpacity(mirrorEl: HTMLElement, alpha: number): void {
  mirrorEl.querySelectorAll<HTMLElement>('.wp-due').forEach((el) => {
    el.style.transition = 'none';
    el.style.opacity = alpha.toFixed(3);
  });
}

/** 生成一枚朱砂「已办」方印（白文篆刻 SVG） */
export function buildSealStamp(size: number, label: 'ink' | 'print', accent: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', label === 'ink' ? 'rt-seal-stamp' : 'rt-print-stamp');
  svg.style.pointerEvents = 'none';
  if (label === 'ink') {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '58');
    rect.setAttribute('height', '58');
    rect.setAttribute('rx', '6');
    rect.setAttribute('fill', accent || '#b52c1e');
    svg.append(rect);
    const g = document.createElementNS(ns, 'g');
    g.setAttribute('fill', '#f8f4ea');
    const bars: [number, number, number, number][] = [
      [35, 13, 17, 4], [48, 13, 4, 13], [35, 23, 17, 4], [35, 23, 4, 13], [35, 33, 17, 4],
      [36, 40, 4, 13], [44, 40, 4, 13], [51, 40, 4, 13], [36, 45, 19, 4],
      [12, 14, 16, 4], [12, 14, 4, 19], [24, 14, 4, 19], [12, 30, 16, 4],
      [12, 40, 16, 4], [12, 48, 16, 4],
    ];
    for (const [x, y, w, h] of bars) {
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', String(x));
      r.setAttribute('y', String(y));
      r.setAttribute('width', String(w));
      r.setAttribute('height', String(h));
      g.append(r);
    }
    svg.append(g);
  } else {
    const bg = document.createElementNS(ns, 'rect');
    bg.setAttribute('x', '2');
    bg.setAttribute('y', '2');
    bg.setAttribute('width', '60');
    bg.setAttribute('height', '60');
    bg.setAttribute('fill', accent || '#ee4729');
    bg.setAttribute('stroke', '#172a8c');
    bg.setAttribute('stroke-width', '5');
    svg.append(bg);
    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', '32');
    t.setAttribute('y', '45');
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('font-size', '36');
    t.setAttribute('font-weight', '900');
    t.setAttribute('font-family', '"Microsoft YaHei", sans-serif');
    t.setAttribute('fill', '#fff3cc');
    t.textContent = '印';
    svg.append(t);
  }
  return svg;
}

/* ==================== 离场仪式（Exit） ==================== */

interface ExitInput {
  todoId: string;
  skin: Skin;
  look: Look;
  slash?: boolean;
  takeover?: RigTakeOver;
  sourceRow?: HTMLElement | null;
  onCloseSlot?: () => void;
  skipArchive?: boolean;
  keepSourceVisible?: boolean;
  fast?: boolean;
}

interface ExitCtx {
  stage: HTMLElement;
  w: number;
  h: number;
  rect: { left: number; top: number; width: number; height: number };
  slash: boolean;
  fast: boolean;
  takeover: RigTakeOver;
  row: HTMLElement | null;
  accent: string;
  base: string;
  closeSlot: () => void;
  own: (el: HTMLElement) => HTMLElement;
  aborted: boolean;
}

export async function playExit(input: ExitInput): Promise<void> {
  const onClose = input.onCloseSlot;
  let closeFired = false;
  const fireClose = () => {
    if (closeFired) return;
    closeFired = true;
    onClose?.();
  };

  if (motionOff()) {
    input.takeover?.dispose();
    fireClose();
    return;
  }

  const stage = ensureStage();
  let takeover = input.takeover;
  const row = input.sourceRow ?? null;
  const rowEl = (row && row.isConnected ? row : (takeover?.host.querySelector('.wp-row') as HTMLElement | null)) ?? null;
  if (!takeover) {
    if (!rowEl || !rowEl.isConnected) {
      fireClose();
      return;
    }
    const rig = startHoldRig(rowEl, input.skin, input.look, 150, true);
    if (rig) {
      rig.setProgress(0.35);
      takeover = rig.takeOver();
    } else {
      fireClose();
      return;
    }
  }

  if (!row || input.keepSourceVisible) {
    markSourceHolding(rowEl as HTMLElement, false);
  }

  const rect = takeover.host.getBoundingClientRect();
  const w = takeover.width || rect.width;
  const h = takeover.height || rect.height;
  const colors = themeColors();
  const slash = input.slash ?? false;

  const rec: RitualRecord = {
    todoId: input.todoId,
    skin: input.skin,
    seed: takeover.seed,
    rect: { left: rect.left, top: rect.top, width: w, height: h },
    origin: takeover.origin,
    slash,
    slope: -0.03,
    base: colors.base,
    accent: colors.accent,
    fg: colors.fg,
    at: Date.now(),
  };

  const prevAbort = activeExits.get(input.todoId);
  if (prevAbort) prevAbort();

  let aborted = false;
  const owned = new Set<HTMLElement>([takeover.host]);
  const own = (el: HTMLElement) => {
    owned.add(el);
    stage.append(el);
    return el;
  };
  const ctx: ExitCtx = {
    stage,
    w,
    h,
    rect: { left: rect.left, top: rect.top, width: w, height: h },
    slash,
    fast: !!input.fast,
    takeover,
    row: rowEl,
    accent: colors.accent,
    base: colors.base,
    closeSlot: fireClose,
    own,
    get aborted() {
      return aborted;
    },
  };

  const abortFn = (commit=false) => {
    if (aborted) return;
    aborted = true;
    // 切页清理动效时，保留用户已经触发的完成动作。
    if(commit)fireClose();
    // 同步清空本离场挂在舞台上的全部节点（碎片平面、纸屑、网点方块），不等下一帧 rAF，绝不与新归来叠屏
    owned.forEach((n) => n.remove());
    owned.clear();
    takeover?.host.remove();
  };
  activeExits.set(input.todoId, abortFn);

  try {
    const skin = input.skin;
    if (skin === 'glass') {
      rec.mesh = takeover.mesh ?? voronoiCrackMesh(w, h, takeover.origin, mulberry32(rec.seed));
      rec.vectors = buildShardVectors(rec.mesh, takeover.origin, w, h, slash, rec.slope, [0.6, 1, 1.4][input.look.motion] ?? 1, rec.seed);
      await exitGlass(ctx, rec.mesh, rec.vectors);
    } else {
      if (!input.skipArchive) saveRecord(rec);
      if (skin === 'paper') await exitPaper(ctx);
      else if (skin === 'board') await exitBoard(ctx);
      else if (skin === 'vinyl') await exitVinyl(ctx);
      else if (skin === 'ink') await exitInk(ctx);
      else await exitPrint(ctx);
    }
  } finally {
    if (activeExits.get(input.todoId) === abortFn) activeExits.delete(input.todoId);
    owned.forEach((n) => n.remove());
    owned.clear();
    takeover.host.remove();
    if (!input.keepSourceVisible && rowEl && rowEl.isConnected) {
      markSourceHolding(rowEl, false);
    }
  }
}

/* ---------- 1. 玻璃 ---------- */
async function exitGlass(c: ExitCtx, mesh: number[][][], vectors: ShardVector[]): Promise<void> {
  const { takeover, w, h } = c;
  const host = takeover.host;
  const refs = takeover.refs;
  const p0 = Math.max(0.4, takeover.progress);
  const durA = c.fast ? 80 : 140;
  const durB = c.fast ? 430 : 500;

  const plane = fixedBoxAt(c.rect, 'rt-glass-plane');
  const shards: HTMLElement[] = [];
  // 提前建好碎片 DOM 但不挂载（挂载发生在特写结束同一帧），降低切帧当帧 DOM 压力
  const svgNS = 'http://www.w3.org/2000/svg';
  for (let i = 0; i < mesh.length; i++) {
    const poly = mesh[i]!;
    const shard = document.createElement('div');
    shard.className = 'rt-glass-shard';
    shard.style.clipPath = `polygon(${poly.map(([u, vv]) => `${u!.toFixed(1)}px ${vv!.toFixed(1)}px`).join(',')})`;
    const inner = document.createElement('div');
    Object.assign(inner.style, { position: 'absolute', left: '0px', top: '0px', width: `${w}px`, height: `${h}px` });
    const srcForSnap = c.row && c.row.isConnected ? c.row : host;
    const textCopy = makeLightGlassBox(srcForSnap, w, h);
    Object.assign(textCopy.style, { position: 'absolute', left: '0px', top: '0px', boxShadow: 'none', border: '0' });
    inner.append(textCopy);
    shard.append(inner);

    const s = document.createElementNS(svgNS, 'svg');
    s.setAttribute('viewBox', `0 0 ${w} ${h}`);
    s.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;';
    const pgn = document.createElementNS(svgNS, 'polygon');
    pgn.setAttribute('points', poly.map(([u, vv]) => `${u!.toFixed(1)},${vv!.toFixed(1)}`).join(' '));
    pgn.setAttribute('fill', 'none');
    pgn.setAttribute('stroke', 'rgba(238,252,255,0.62)');
    pgn.setAttribute('stroke-width', '1');
    s.append(pgn);
    shard.append(s);
    plane.append(shard);
    shards.push(shard);
  }

  await runTimeline([
    {
      start: 0,
      end: durA,
      render: (u) => {
        takeover.renderHold(lerp(p0, 1, easeOutCubic(u)), performance.now());
        const flash = Math.sin(u * Math.PI);
        if (refs.canvas) {
          refs.canvas.style.filter = `drop-shadow(0 0 ${(5 * flash).toFixed(1)}px rgba(225,252,255,0.95)) brightness(${(1 + flash * 0.4).toFixed(3)})`;
        }
        if (refs.frost) refs.frost.style.opacity = Math.min(1, 0.85 + flash * 0.15).toFixed(3);
      },
    },
    {
      start: durA,
      end: durA + durB,
      enter: () => {
        c.own(plane);
        host.remove();
      },
      render: (u) => {
        for (let i = 0; i < shards.length; i++) {
          const v = vectors[i]!;
          const s = clamp01(u * 1.18 - (v.delay / 1000) * 0.35);
          const pose = gravityShardPose(v, s, w, h);
          shards[i]!.style.transform = poseToTransform(pose);
          shards[i]!.style.opacity = pose.opacity.toFixed(3);
        }
      },
    },
  ], durA, () => {
    host.classList.add('rt-exit-box'); // 若未挂载不影响；plane 已带 rt-exit-box
    c.closeSlot();
  }, () => c.aborted, () => plane.remove());
}

/* ---------- 2. 纸质 ---------- */
async function exitPaper(c: ExitCtx): Promise<void> {
  const { takeover, w, h } = c;
  const host = takeover.host;
  const refs = takeover.refs;
  const p0 = takeover.progress;
  const durA = c.fast ? 70 : 115;
  const durB = c.fast ? 380 : 440;

  const extras: HTMLElement[] = [];
  for (let i = 0; i < 6; i++) {
    const bit = document.createElement('i');
    bit.className = 'rt-paper-bit rt-particle';
    Object.assign(bit.style, {
      position: 'fixed',
      left: `${c.rect.left + w - 28 - i * 26}px`,
      top: `${c.rect.top + h * 0.4}px`,
      width: '7px',
      height: '4px',
      background: i % 2 ? c.accent : '#f6ecd4',
      border: '1px solid rgba(120,88,42,0.2)',
      borderRadius: '1px',
      zIndex: '99975',
      pointerEvents: 'none',
    });
    extras.push(bit);
  }

  await runTimeline([
    {
      start: 0,
      end: durA,
      render: (u) => {
        takeover.renderHold(lerp(p0, 1, easeOutCubic(u)), performance.now());
        if (refs.rollPos) {
          const k = Math.sin(u * Math.PI) * 0.08;
          refs.rollPos.style.transform = `scale(${(1 + k).toFixed(3)}, ${(1 + k * 0.6).toFixed(3)})`;
        }
      },
    },
    {
      start: durA,
      end: durA + durB,
      enter: () => {
        if (refs.flat) refs.flat.style.display = 'none';
        if (refs.rollPos) refs.rollPos.style.transform = 'none';
        host.classList.add('rt-exit-box');
        extras.forEach((b) => c.own(b));
      },
      render: (u) => {
        const e = easeInOutCubic(u);
        const x = lerp(0, 330, e);
        const y = lerp(0, -300, e) - Math.sin(u * Math.PI) * 75;
        const rot = -lerp(0, 760, e);
        const sc = lerp(1, 0.22, easeInCubic(u));
        const op = u < 0.72 ? 1 : Math.max(0, 1 - (u - 0.72) / 0.26);
        host.style.transformOrigin = `${(w - 38 + 14).toFixed(1)}px ${(h / 2).toFixed(1)}px`;
        host.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
        host.style.opacity = op.toFixed(3);
        for (let i = 0; i < extras.length; i++) {
          const bt = clampT((u - i * 0.03) / 0.75);
          extras[i]!.style.transform = `translate(${((i - 2.5) * 22 * bt).toFixed(1)}px, ${(bt * bt * 95 - bt * 18).toFixed(1)}px) rotate(${((i % 2 ? -1 : 1) * 240 * bt).toFixed(1)}deg)`;
          extras[i]!.style.opacity = (1 - bt).toFixed(3);
        }
      },
    },
  ], durA, c.closeSlot, () => c.aborted, () => {
    extras.forEach((b) => b.remove());
    host.style.transform = '';
    host.style.opacity = '';
  });
}

/* ---------- 3. 机械翻牌 ---------- */
async function exitBoard(c: ExitCtx): Promise<void> {
  const { takeover } = c;
  const host = takeover.host;
  const refs = takeover.refs;
  const top0 = refs.topAngle ? refs.topAngle() : -52;
  const bot0 = refs.botAngle ? refs.botAngle() : 8;
  const durFlip = c.fast ? 240 : 310;
  const durBack = c.fast ? 60 : 110;
  const durSlide = c.fast ? 220 : 270;
  const t1 = durFlip;
  const t2 = durFlip + durBack;
  const total = t2 + durSlide;

  await runTimeline([
    {
      start: 0,
      end: t1,
      render: (u) => {
        const topAng = lerp(top0, -180, easeOutBack(clampT(u / 0.85), 0.9));
        const botAng = lerp(bot0, 180, easeInOutCubic(clampT((u - 0.2) / 0.8)));
        renderBoardAngles(refs, topAng, botAng);
        if (refs.hinge) refs.hinge.style.opacity = (1 - clampT(u * 1.8)).toFixed(2);
        refs.leds?.forEach((el) => { el.style.opacity = (1 - clampT(u * 1.6)).toFixed(2); });
      },
    },
    {
      start: t1,
      end: total,
      enter: () => {
        renderBoardAngles(refs, -180, 180);
        if (refs.hinge) refs.hinge.style.opacity = '0';
        refs.leds?.forEach((el) => { el.style.opacity = '0'; });
      },
      render: (u) => {
        // u=0..backRatio 停留看清背面，之后沿导轨向右滑出
        const backRatio = durBack / (total - t1);
        if (u <= backRatio) {
          host.style.transform = 'translateX(0px)';
          host.style.opacity = '1';
        } else {
          const su = (u - backRatio) / (1 - backRatio);
          const e = easeInCubic(su);
          host.style.transform = `translateX(${(e * Math.max(420, c.w * 1.35)).toFixed(1)}px)`;
          host.style.opacity = (1 - clampT((su - 0.62) / 0.36)).toFixed(3);
        }
      },
    },
  ], t2, () => {
    host.classList.add('rt-exit-box');
    c.closeSlot();
  }, () => c.aborted, () => {
    host.style.transform = '';
    host.style.opacity = '';
  });
}

/* ---------- 4. 黑胶 ---------- */
async function exitVinyl(c: ExitCtx): Promise<void> {
  const { takeover, w, h } = c;
  const host = takeover.host;
  const refs = takeover.refs;
  const mirror = refs.mirror!;
  const disc = refs.disc!;
  const baseSize = refs.discBaseSize || h * 0.78;
  const fullDisc = h * 1.04;
  const spinBase = parseFloat(disc.dataset.spinDeg || '0') || 0;
  const textStart = parseFloat(mirror.style.opacity || '0.62');

  const stageBox = document.createElement('div');
  Object.assign(stageBox.style, {
    position: 'absolute', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: '2', pointerEvents: 'none',
  });
  const card = document.createElement('div');
  Object.assign(card.style, { width: `${w}px`, height: `${h}px`, borderRadius: '8px', overflow: 'hidden', position: 'relative' });
  Object.assign(mirror.style, {
    position: 'absolute', left: '50%', top: '50%', width: `${w}px`, height: `${h}px`, margin: '0px', transform: 'translate(-50%, -50%)',
  });
  card.append(mirror);
  stageBox.append(card);
  host.append(stageBox);
  if (refs.wave) refs.wave.style.display = 'none';
  if (refs.armWrap) refs.armWrap.style.display = 'none';

  Object.assign(disc.style, {
    left: `${((w - fullDisc) / 2).toFixed(2)}px`,
    top: `${((h - fullDisc) / 2).toFixed(2)}px`,
    width: `${fullDisc.toFixed(2)}px`,
    height: `${fullDisc.toFixed(2)}px`,
  });
  const miniOffsetX = (7 + baseSize / 2) - w / 2;
  const startScale = baseSize / fullDisc;

  const durA = c.fast ? 150 : 220;
  const durB = c.fast ? 380 : 460;

  const panel = document.querySelector<HTMLElement>('.wp-panel');
  const pr = panel?.getBoundingClientRect();
  const tx = (pr ? pr.left + 26 : c.rect.left) - (c.rect.left + w / 2);
  const ty = (pr ? pr.top + 28 : c.rect.top - 100) - (c.rect.top + h / 2);

  const rings: HTMLElement[] = [];
  for (let k = 0; k < 2; k++) {
    const r = document.createElement('i');
    Object.assign(r.style, {
      position: 'absolute', left: '50%', top: '50%', width: `${h}px`, height: `${h}px`,
      marginLeft: `${-h / 2}px`, marginTop: `${-h / 2}px`, border: `1.8px solid ${c.accent}`,
      borderRadius: '50%', pointerEvents: 'none', zIndex: '1',
    });
    rings.push(r);
  }

  await runTimeline([
    {
      start: 0,
      end: durA,
      render: (u) => {
        const e = easeInOutCubic(u);
        card.style.width = `${lerp(w, fullDisc, e).toFixed(1)}px`;
        card.style.height = `${lerp(h, fullDisc, e).toFixed(1)}px`;
        card.style.borderRadius = `${lerp(8, 50, e).toFixed(1)}%`;
        mirror.style.opacity = (textStart * (1 - clampT(u * 1.3))).toFixed(3);
        const sc = lerp(startScale, 1, easeOutCubic(u));
        disc.style.transform = `translate(${(miniOffsetX * (1 - e)).toFixed(2)}px, 0px) scale(${sc.toFixed(4)}) rotate(${(spinBase + u * 380).toFixed(1)}deg)`;
        disc.style.opacity = '1';
      },
    },
    {
      start: durA,
      end: durA + durB,
      enter: () => {
        stageBox.remove();
        host.classList.add('rt-exit-box');
        rings.forEach((r) => host.append(r));
      },
      render: (u) => {
        const e = easeInOutCubic(u);
        const x = lerp(0, tx, e);
        const y = lerp(0, ty, e) - Math.sin(u * Math.PI) * 30;
        const sc = lerp(1, 0.24, e);
        const op = u < 0.75 ? 1 : Math.max(0, 1 - (u - 0.75) / 0.25);
        host.style.transformOrigin = '50% 50%';
        host.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${sc.toFixed(3)})`;
        host.style.opacity = op.toFixed(3);
        disc.style.transform = `rotate(${(spinBase + 380 + u * 540).toFixed(1)}deg)`;
        disc.style.opacity = '1';
        for (let k = 0; k < rings.length; k++) {
          const rt = clampT((u - k * 0.22) / 0.6);
          rings[k]!.style.transform = `scale(${(0.9 + rt * 2.8).toFixed(2)})`;
          rings[k]!.style.opacity = rt <= 0 || rt >= 1 ? '0' : ((1 - rt) * 0.7).toFixed(3);
        }
      },
    },
  ], durA, c.closeSlot, () => c.aborted, () => {
    rings.forEach((r) => r.remove());
    host.style.transform = '';
    host.style.opacity = '';
  });
}

/* ---------- 5. 山水 ---------- */
async function exitInk(c: ExitCtx): Promise<void> {
  const { takeover, w, h } = c;
  const host = takeover.host;
  const refs = takeover.refs;
  const p0 = takeover.progress;

  const paperClip = document.createElement('div');
  Object.assign(paperClip.style, { position: 'absolute', inset: '0', overflow: 'hidden', borderRadius: '3px', zIndex: '1' });
  for (const n of [refs.mirror, refs.inkLayer, refs.softVeil, refs.brushSvg].filter(Boolean) as HTMLElement[]) paperClip.append(n);
  host.insertBefore(paperClip, host.firstChild);

  const stampSize = Math.min(32, h * 0.76);
  const stamp = buildSealStamp(stampSize, 'ink', '#b52c1e');
  Object.assign(stamp.style, {
    position: 'absolute', left: `${(w - stampSize - 20).toFixed(1)}px`, top: `${((h - stampSize) / 2).toFixed(1)}px`, zIndex: '8', opacity: '0',
  });
  paperClip.append(stamp);

  const roller = document.createElement('div');
  roller.className = 'rt-ink-roller';
  Object.assign(roller.style, {
    position: 'absolute', left: `${(w - 11).toFixed(1)}px`, top: '-5px', width: '20px', height: `${h + 12}px`, opacity: '0', zIndex: '9',
  });
  host.append(roller);

  const t1 = c.fast ? 60 : 85;         // 墨韵铺满
  const t2 = t1 + (c.fast ? 110 : 170); // 落印 + 短停留
  const t3 = t2 + (c.fast ? 190 : 250);// 木轴收卷完只剩细轴
  const total = t3 + (c.fast ? 200 : 250); // 上升烟散

  await runTimeline([
    {
      start: 0,
      end: t1,
      render: (u) => {
        takeover.renderHold(lerp(p0, 1, easeOutCubic(u)), performance.now());
        roller.style.opacity = '0';
        stamp.style.opacity = '0';
      },
    },
    {
      start: t1,
      end: t2,
      render: (u) => {
        const drop = clampT(u / 0.55);
        const sc = drop < 1 ? lerp(1.65, 0.96, easeOutCubic(drop)) : lerp(0.96, 1, (u - 0.55) / 0.45);
        stamp.style.opacity = clampT(u / 0.25).toFixed(3);
        stamp.style.transform = `scale(${sc.toFixed(3)}) rotate(${lerp(-18, -6, drop).toFixed(1)}deg)`;
        const shake = drop >= 1 && u < 0.8 ? Math.sin((u - 0.55) * 18) * 1.2 : 0;
        host.style.transform = shake ? `translateY(${shake.toFixed(2)}px)` : '';
        if (refs.mirror) setMirrorDueOpacity(refs.mirror, lerp(1, 0.12, clampT(u * 1.4)));
        roller.style.opacity = '0';
      },
    },
    {
      start: t2,
      end: total,
      enter: () => {
        host.style.transform = '';
        stamp.style.opacity = '1';
        stamp.style.transform = 'scale(1) rotate(-6deg)';
        if (refs.mirror) setMirrorDueOpacity(refs.mirror, 0.12);
      },
      render: (u) => {
        // 收轴占总长比例（前段收卷，后段烟散）
        const rollSpan = t3 - t2;
        const wholeSpan = total - t2;
        const rollU = clampT((u * wholeSpan) / rollSpan);
        const leftW = w - easeInOutCubic(rollU) * (w - 22);
        paperClip.style.clipPath = `inset(0 ${(100 - (leftW / w) * 100).toFixed(2)}% 0 0)`;
        roller.style.left = `${(leftW - 10).toFixed(1)}px`;
        roller.style.opacity = u * wholeSpan < rollSpan ? '1' : (1 - clampT(((u * wholeSpan) - rollSpan) / 160)).toFixed(2);

        if (u * wholeSpan <= rollSpan) {
          host.style.transform = '';
          host.style.opacity = '1';
        } else {
          const ru = clampT(((u * wholeSpan) - rollSpan) / Math.max(1, wholeSpan - rollSpan));
          const e = easeInOutCubic(ru);
          host.style.transform = `translateY(${(-84 * e).toFixed(1)}px) scale(${lerp(1, 0.86, e).toFixed(3)})`;
          host.style.opacity = (1 - e).toFixed(3);
        }
      },
    },
  ], t3, () => {
    host.classList.add('rt-exit-box');
    c.closeSlot();
  }, () => c.aborted, () => {
    host.style.transform = '';
    host.style.opacity = '';
  });
}

/* ---------- 6. 套色海报 ---------- */
async function exitPrint(c: ExitCtx): Promise<void> {
  const { takeover, w, h } = c;
  const host = takeover.host;
  const refs = takeover.refs;
  const p0 = takeover.progress;
  const red = refs.redLayer!;
  const blue = refs.blueLayer!;
  const sep0X = p0 * 3.2 * 0.85;
  if (refs.rollerBar) refs.rollerBar.style.opacity = '0';

  const stampSize = Math.min(36, h * 0.82);
  const stamp = buildSealStamp(stampSize, 'print', c.accent || '#ee4729');
  Object.assign(stamp.style, {
    position: 'absolute', right: '14px', top: `${((h - stampSize) / 2).toFixed(1)}px`, zIndex: '8', opacity: '0',
  });
  host.append(stamp);

  const durStamp = c.fast ? 150 : 230;
  const durPeel = c.fast ? 370 : 440;
  const sqs: HTMLElement[] = [];
  for (let i = 0; i < 5; i++) {
    const sq = document.createElement('i');
    sq.className = 'rt-particle';
    Object.assign(sq.style, {
      position: 'fixed', left: `${c.rect.left + w * (0.2 + i * 0.12)}px`, top: `${c.rect.top + h * 0.45}px`,
      width: '7px', height: '7px', background: i % 2 ? c.accent : '#172a8c', pointerEvents: 'none', borderRadius: '0', zIndex: '99975',
    });
    sqs.push(sq);
  }

  await runTimeline([
    {
      start: 0,
      end: durStamp,
      render: (u) => {
        const alignT = easeOutCubic(clampT(u / 0.45));
        const sep = 1 - alignT;
        red.style.transform = `translate(${(sep0X * sep).toFixed(2)}px, ${(sep0X * 0.53 * sep).toFixed(2)}px)`;
        blue.style.transform = `translate(${(-sep0X * sep).toFixed(2)}px, ${(-sep0X * 0.53 * sep).toFixed(2)}px)`;
        red.style.opacity = ((1 - alignT) * 0.75).toFixed(3);
        blue.style.opacity = ((1 - alignT) * 0.75).toFixed(3);
        if (refs.base) setMirrorDueOpacity(refs.base, 1 - alignT);
        refs.regMarks?.forEach((m) => { m.style.opacity = ((1 - alignT) * 0.8).toFixed(2); });
        refs.pressureCells?.forEach((el) => el.classList.toggle('is-lit', u < 0.75));

        const st = clampT((u - 0.32) / 0.45);
        stamp.style.opacity = st > 0 ? clampT(st * 3).toFixed(3) : '0';
        stamp.style.transform = `scale(${st < 1 ? lerp(1.6, 1, easeOutBack(st)) : 1}) rotate(${lerp(-24, -12, easeOutCubic(st)).toFixed(1)}deg)`;
        const push = st > 0.55 ? Math.sin((st - 0.55) * 6.9) * 2 : 0;
        host.style.transform = push ? `translate(${push.toFixed(2)}px, ${push.toFixed(2)}px)` : '';
      },
    },
    {
      start: durStamp,
      end: durStamp + durPeel,
      enter: () => {
        host.classList.add('rt-exit-box');
        sqs.forEach((s) => c.own(s));
      },
      render: (u) => {
        red.style.opacity = '0';
        blue.style.opacity = '0';
        stamp.style.opacity = '1';
        stamp.style.transform = 'rotate(-12deg) scale(1)';
        let x = 0, y = 0, rot = 0, skew = 0, sc = 1, rx = 0, op = 1;
        if (u < 0.3) {
          const k = easeOutCubic(u / 0.3);
          x = lerp(0, -10, k);
          y = lerp(0, -18, k);
          rot = lerp(0, -13, k);
          skew = lerp(0, -7, k);
          sc = lerp(1, 1.05, k);
          rx = lerp(0, -22, k);
        } else {
          const k = easeInCubic((u - 0.3) / 0.7);
          const mix = easeOutCubic(clampT((u - 0.3) / 0.25));
          x = lerp(-10, 380, k);
          y = lerp(-18, -300, k);
          rot = lerp(-13, 36, mix);
          skew = lerp(-7, 0, mix);
          sc = lerp(1.05, 0.62, k);
          rx = lerp(-22, 0, mix);
          op = u < 0.78 ? 1 : Math.max(0, 1 - (u - 0.78) / 0.22);
        }
        host.style.transformOrigin = '88% 88%';
        host.style.transform = `perspective(720px) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotateX(${rx.toFixed(1)}deg) rotate(${rot.toFixed(1)}deg) skewX(${skew.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
        host.style.opacity = op.toFixed(3);
        for (let i = 0; i < sqs.length; i++) {
          const st = clampT(u / 0.8);
          sqs[i]!.style.transform = `translate(${((i - 2) * 34 * st).toFixed(1)}px, ${(st * st * 130).toFixed(1)}px) rotate(${(i * 80 * st).toFixed(1)}deg)`;
          sqs[i]!.style.opacity = (1 - st).toFixed(3);
        }
      },
    },
  ], durStamp, c.closeSlot, () => c.aborted, () => {
    sqs.forEach((s) => s.remove());
    host.style.transform = '';
    host.style.opacity = '';
  });
}

/* ==================== 时光倒流归来仪式（Return） ==================== */

export function markReturning(row: HTMLElement | null, on: boolean): void {
  if (!row) return;
  if (on) row.setAttribute('data-ritual-returning', '1');
  else row.removeAttribute('data-ritual-returning');
}

function resolveTargetRow(todoId: string): {
  row: HTMLElement | null;
  rect: { left: number; top: number; width: number; height: number };
} {
  const row = document.querySelector<HTMLElement>(`.wp-panel-body .wp-row[data-todo-id="${CSS.escape(todoId)}"], .wp-panel-body .wp-live-row[data-todo-id="${CSS.escape(todoId)}"]`)
    ?? document.querySelector<HTMLElement>(`.wp-row[data-todo-id="${CSS.escape(todoId)}"]`);
  if (row && row.isConnected) {
    const r = row.getBoundingClientRect();
    if (r.width > 10) return { row, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
  }
  const panel = document.querySelector<HTMLElement>('.wp-panel');
  const pr = panel?.getBoundingClientRect();
  const width = pr ? Math.min(340, pr.width - 32) : Math.min(340, window.innerWidth - 48);
  return {
    row: null,
    rect: {
      left: pr ? pr.left + (pr.width - width) / 2 : (window.innerWidth - width) / 2,
      top: pr ? pr.top + Math.min(pr.height * 0.45, 190) : window.innerHeight * 0.4,
      width,
      height: 44,
    },
  };
}

const titleCache = new Map<string, string>();
export function rememberRitualTitle(todoId: string, title: string): void {
  titleCache.set(todoId, title);
}

function syntheticAnchor(rect: { left: number; top: number; width: number; height: number }, title: string): HTMLElement {
  const fake = document.createElement('div');
  fake.className = 'wp-row';
  Object.assign(fake.style, {
    position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
    visibility: 'hidden', pointerEvents: 'none',
  });
  fake.innerHTML = `<span class="wp-check-box" style="display:inline-block;width:16px;height:16px;margin:11px 10px 0 12px;border:1.5px solid currentColor;border-radius:50%;vertical-align:top"></span><span class="wp-row-title" style="display:inline-block;margin-top:10px;font-size:13px;max-width:75%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"><span></span></span>`;
  const span = fake.querySelector('.wp-row-title span');
  if (span) span.textContent = title;
  document.body.append(fake);
  return fake;
}

interface ReturnCtx {
  stage: HTMLElement;
  wrap: HTMLElement;
  w: number;
  h: number;
  rect: { left: number; top: number; width: number; height: number };
  realRow: HTMLElement | null;
  accent: string;
  base: string;
  rec?: RitualRecord;
  srcNode: HTMLElement;
  aborted: boolean;
}

export async function playReturnRitual(todoId: string, attempt = 0): Promise<void> {
  const exitAbort = activeExits.get(todoId);
  if (exitAbort) exitAbort();
  const prevReturn = activeReturns.get(todoId);
  if (prevReturn) prevReturn();

  const rec = archive.get(todoId);
  const skin: Skin = rec?.skin ?? (document.documentElement.dataset.skin as Skin) ?? 'glass';
  const stage = ensureStage();
  const { row: realRow, rect } = resolveTargetRow(todoId);
  const w = rect.width;
  const h = rect.height;

  if (motionOff()) {
    if (realRow) {
      markReturning(realRow, false);
      markSourceHolding(realRow, false);
    }
    return;
  }

  if (!realRow && attempt < 20) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return playReturnRitual(todoId, attempt + 1);
  }

  if (realRow) markReturning(realRow, true);

  const stopReflow = observeListReflow(1100);
  const title = titleCache.get(todoId) ?? '';
  const synth = realRow ? null : syntheticAnchor(rect, title);
  const srcNode = realRow ?? synth!;
  const colors = themeColors();
  const accent = rec?.accent ?? colors.accent;
  const base = rec?.base ?? colors.base;

  const wrap = fixedBoxAt(rect, 'rt-return-stage');
  wrap.style.zIndex = '20';
  stage.append(wrap);

  let aborted = false;
  const ctx: ReturnCtx = {
    stage, wrap, w, h, rect, realRow, accent, base, rec, srcNode,
    get aborted() { return aborted; },
  };

  let trackRaf = 0;
  const trackPos = () => {
    if (aborted) return;
    if (realRow && realRow.isConnected) {
      const r = realRow.getBoundingClientRect();
      if (r.width > 10) {
        wrap.style.left = `${r.left.toFixed(2)}px`;
        wrap.style.top = `${r.top.toFixed(2)}px`;
      }
    }
    trackRaf = requestAnimationFrame(trackPos);
  };
  trackRaf = requestAnimationFrame(trackPos);

  const abortFn = () => {
    if (aborted) return;
    aborted = true;
    cancelAnimationFrame(trackRaf);
    markReturning(realRow, false);
    if (realRow && realRow.isConnected) markSourceHolding(realRow, false);
    stopReflow();
    synth?.remove();
    wrap.remove();
  };
  activeReturns.set(todoId, abortFn);

  try {
    if (skin === 'glass') await returnGlass(ctx);
    else if (skin === 'paper') await returnPaper(ctx);
    else if (skin === 'board') await returnBoard(ctx);
    else if (skin === 'vinyl') await returnVinyl(ctx);
    else if (skin === 'ink') await returnInk(ctx);
    else await returnPrint(ctx);
  } finally {
    cancelAnimationFrame(trackRaf);
    if (activeReturns.get(todoId) === abortFn) activeReturns.delete(todoId);
    // 交叉淡化交棒：真实行先在舞台下方恢复可见，再把舞台 95ms 淡出移除（恒定亮度交叉淡化，不叠字）
    if (!aborted) {
      if (realRow && realRow.isConnected) {
        markSourceHolding(realRow, false);
        markReturning(realRow, false);
      }
      if (wrap.isConnected) {
        await tween(95, (t) => {
          wrap.style.opacity = (1 - t).toFixed(3);
        }, () => false);
      }
    }
    wrap.remove();
    stopReflow();
    markReturning(realRow, false);
    synth?.remove();
  }
}

async function returnGlass(c: ReturnCtx): Promise<void> {
  const { w, h, rec, wrap } = c;
  const origin = rec?.origin ?? [Math.max(8, w * 0.07), h / 2];
  const seed = rec?.seed ?? 123456;
  const mesh = rec?.mesh ?? voronoiCrackMesh(w, h, origin, mulberry32(seed));
  const vectors = rec?.vectors ?? buildShardVectors(mesh, origin, w, h, rec?.slash ?? false, -0.03, 1, seed);

  const whole = makeMirrorBox(c.srcNode, w, h, 'glass');
  whole.style.opacity = '0';
  whole.style.zIndex = '5';
  wrap.append(whole);

  const shardEls: HTMLElement[] = [];
  for (let i = 0; i < mesh.length; i++) {
    const poly = mesh[i]!;
    const shard = document.createElement('div');
    shard.className = 'rt-glass-shard';
    shard.style.clipPath = `polygon(${poly.map(([u, vv]) => `${u!.toFixed(1)}px ${vv!.toFixed(1)}px`).join(',')})`;
    shard.style.zIndex = '3';
    const inner = document.createElement('div');
    Object.assign(inner.style, { position: 'absolute', left: '0px', top: '0px', width: `${w}px`, height: `${h}px` });
    const textCopy = makeLightGlassBox(c.srcNode, w, h);
    Object.assign(textCopy.style, { position: 'absolute', left: '0px', top: '0px', boxShadow: 'none', border: '0' });
    inner.append(textCopy);
    shard.append(inner);
    wrap.append(shard);
    shardEls.push(shard);
  }

  // 香槟金缮 SVG 预先创建（opacity 0 隐藏），在主裂缝上画细丝
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'rt-kintsugi-svg');
  svg.style.zIndex = '8';
  svg.style.opacity = '0';
  const allEdges = interiorEdges(mesh, w, h).map(([a, b]) => ({
    a, b,
    dist: Math.hypot((a[0] + b[0]) / 2 - origin[0], (a[1] + b[1]) / 2 - origin[1]),
    len: Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])),
  })).filter((e) => e.len >= 6 && e.len <= 32 && e.dist < w * 0.32);
  const stride = Math.max(1, Math.floor(allEdges.length / 8));
  const chosen = allEdges.filter((_, i) => i % stride === 0).slice(0, 8);
  const lines: { el: SVGLineElement; len: number; delay: number }[] = [];
  for (const e of chosen) {
    const ln = document.createElementNS(ns, 'line');
    ln.setAttribute('x1', e.a[0].toFixed(1));
    ln.setAttribute('y1', e.a[1].toFixed(1));
    ln.setAttribute('x2', e.b[0].toFixed(1));
    ln.setAttribute('y2', e.b[1].toFixed(1));
    ln.setAttribute('stroke', '#f3d897');
    ln.setAttribute('stroke-width', '1');
    ln.setAttribute('stroke-linecap', 'round');
    ln.style.strokeDasharray = `${e.len.toFixed(2)}`;
    ln.style.strokeDashoffset = `${e.len.toFixed(2)}`;
    svg.append(ln);
    lines.push({ el: ln, len: e.len, delay: Math.min(40, e.dist * 0.12) });
  }
  wrap.append(svg);

  const sStart = 0.7;
  await runTimeline([
    {
      start: 0,
      end: 400,
      render: (u) => {
        whole.style.opacity = '0';
        for (let i = 0; i < shardEls.length; i++) {
          const v = vectors[i]!;
          const delayN = (v.delay / 1000) * 0.2;
          const localT = clampT((u - delayN) / (1 - delayN));
          const s = sStart * (1 - easeInOutCubic(localT));
          const pose = gravityShardPose(v, s, w, h);
          shardEls[i]!.style.transform = poseToTransform(pose);
          shardEls[i]!.style.opacity = Math.min(1, u * 8).toFixed(3);
        }
      },
    },
    {
      start: 400,
      end: 490,
      render: (u) => {
        whole.style.opacity = u.toFixed(3);
        for (let i = 0; i < shardEls.length; i++) {
          shardEls[i]!.style.transform = poseToTransform(gravityShardPose(vectors[i]!, 0, w, h));
          shardEls[i]!.style.opacity = '1';
        }
      },
    },
    {
      start: 490,
      end: 670,
      enter: () => {
        shardEls.forEach((el) => { el.style.display = 'none'; });
      },
      render: (u) => {
        whole.style.opacity = '1';
        svg.style.opacity = '1';
        const elapsed = u * 180;
        for (const l of lines) {
          const lt = easeOutCubic(clampT((elapsed - l.delay) / 110));
          l.el.style.strokeDashoffset = (l.len * (1 - lt)).toFixed(2);
        }
      },
    },
    {
      start: 670,
      end: 800,
      render: (u) => {
        whole.style.opacity = '1';
        svg.style.opacity = (1 - u).toFixed(3);
      },
    },
  ], -1, () => {}, () => c.aborted);
}

async function returnPaper(c: ReturnCtx): Promise<void> {
  const { w, h, wrap } = c;
  const flat = makeMirrorBox(c.srcNode, w, h, 'paper');
  const rollPos = document.createElement('div');
  rollPos.className = 'rt-paper-roll-pos';
  const cylinder = document.createElement('div');
  cylinder.className = 'rt-paper-cylinder';
  const endFace = document.createElement('i');
  endFace.className = 'rt-paper-end';
  cylinder.append(endFace);
  rollPos.append(cylinder);
  const paperLayer = document.createElement('div');
  Object.assign(paperLayer.style, { position: 'absolute', inset: '0', visibility: 'hidden' });
  paperLayer.append(flat, rollPos);
  wrap.append(paperLayer);
  const pRefs = { rollW: w, rollH: h, flat, rollPos, cylinder };
  renderPaperRefs(pRefs, 1);

  const loose = document.createElement('div');
  Object.assign(loose.style, {
    position: 'absolute', left: `${w - 38}px`, top: '-4.5px', width: '38px', height: `${h + 9}px`,
    zIndex: '10', transformOrigin: '50% 50%',
  });
  loose.append(cylinder.cloneNode(true));
  wrap.append(loose);

  const fromX = w * 0.85 + 220;
  const fromY = -250;
  await runTimeline([
    {
      start: 0,
      end: 330,
      render: (u) => {
        const e = easeOutCubic(u);
        const x = lerp(fromX, 0, e);
        const y = lerp(fromY, 0, e) - Math.sin(u * Math.PI) * 34;
        loose.style.opacity = clampT(u * 4).toFixed(3);
        loose.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${lerp(-640, 0, e).toFixed(1)}deg) scale(${lerp(0.36, 1, e).toFixed(3)})`;
      },
    },
    {
      start: 330,
      end: 660,
      enter: () => {
        loose.style.display = 'none';
        paperLayer.style.visibility = 'visible';
      },
      render: (u) => {
        renderPaperRefs(pRefs, 1 - easeInOutCubic(u));
      },
    },
  ], -1, () => {}, () => c.aborted);
}

async function returnBoard(c: ReturnCtx): Promise<void> {
  const { w, h, wrap } = c;
  const parts = buildBoardFlapParts(c.srcNode, w, h, 'board');
  wrap.append(parts.box);
  renderBoardAngles(parts, -180, 180);

  await runTimeline([
    {
      start: 0,
      end: 210,
      render: (u) => {
        const x = lerp(Math.max(340, w * 1.1), 0, easeOutBack(u, 1.2));
        parts.box.style.transform = `translateX(${x.toFixed(1)}px)`;
        renderBoardAngles(parts, -180, 180);
      },
    },
    {
      start: 210,
      end: 430,
      render: (u) => {
        parts.box.style.transform = 'translateX(0px)';
        const bt = easeInOutCubic(clampT(u / 0.72));
        const tt = easeInOutCubic(clampT((u - 0.24) / 0.76));
        renderBoardAngles(parts, lerp(-180, 0, tt), lerp(180, 0, bt));
      },
    },
  ], -1, () => {}, () => c.aborted);
}

async function returnVinyl(c: ReturnCtx): Promise<void> {
  const { w, h, wrap } = c;
  const fullDisc = h * 1.04;

  const stageBox = document.createElement('div');
  Object.assign(stageBox.style, {
    position: 'absolute', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: '2', pointerEvents: 'none',
  });
  const card = document.createElement('div');
  Object.assign(card.style, { width: `${fullDisc}px`, height: `${fullDisc}px`, borderRadius: '50%', overflow: 'hidden', position: 'relative', opacity: '0' });
  const mirror = makeMirrorBox(c.srcNode, w, h, 'vinyl');
  Object.assign(mirror.style, {
    position: 'absolute', left: '50%', top: '50%', width: `${w}px`, height: `${h}px`, margin: '0px', transform: 'translate(-50%, -50%)', opacity: '0',
  });
  card.append(mirror);
  stageBox.append(card);

  const disc = document.createElement('div');
  drawVinylDiscDisc(disc, fullDisc, c.accent || '#9a2b23');
  disc.style.position = 'absolute';
  disc.style.left = `${((w - fullDisc) / 2).toFixed(1)}px`;
  disc.style.top = `${((h - fullDisc) / 2).toFixed(1)}px`;
  disc.style.zIndex = '5';
  disc.style.transformOrigin = '50% 50%';
  wrap.append(stageBox, disc);

  const panel = document.querySelector<HTMLElement>('.wp-panel');
  const pr = panel?.getBoundingClientRect();
  const fromX = (pr ? pr.left + 26 : c.rect.left) - (c.rect.left + w / 2);
  const fromY = (pr ? pr.top + 28 : c.rect.top - 100) - (c.rect.top + h / 2);

  await runTimeline([
    {
      start: 0,
      end: 310,
      render: (u) => {
        const e = easeOutCubic(u);
        const x = lerp(fromX, 0, e);
        const y = lerp(fromY, 0, e) - Math.sin(u * Math.PI) * 24;
        disc.style.opacity = clampT(u * 3).toFixed(3);
        disc.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${lerp(0.3, 1, e).toFixed(3)}) rotate(${lerp(-480, 0, e).toFixed(1)}deg)`;
        card.style.opacity = '0';
        mirror.style.opacity = '0';
      },
    },
    {
      start: 310,
      end: 640,
      enter: () => {
        card.style.opacity = '1';
      },
      render: (u) => {
        const e = easeInOutCubic(u);
        card.style.width = `${lerp(fullDisc, w, e).toFixed(1)}px`;
        card.style.height = `${lerp(fullDisc, h, e).toFixed(1)}px`;
        card.style.borderRadius = `${lerp(50, 8, e).toFixed(1)}%`;
        mirror.style.opacity = clampT((u - 0.16) / 0.72).toFixed(3);
        disc.style.transform = `scale(${lerp(1, 0.7, easeInCubic(u)).toFixed(3)}) rotate(${(u * 90).toFixed(1)}deg)`;
        disc.style.opacity = (1 - clampT(u / 0.55)).toFixed(3);
      },
    },
  ], -1, () => {}, () => c.aborted);
}

async function returnInk(c: ReturnCtx): Promise<void> {
  const { w, h, wrap } = c;
  const paperClip = document.createElement('div');
  Object.assign(paperClip.style, { position: 'absolute', inset: '0', overflow: 'hidden', borderRadius: '3px', zIndex: '1' });
  const paper = makeMirrorBox(c.srcNode, w, h, 'ink');
  setMirrorDueOpacity(paper, 0.12);
  paperClip.append(paper);

  const stampSize = Math.min(32, h * 0.76);
  const stamp = buildSealStamp(stampSize, 'ink', '#b52c1e');
  Object.assign(stamp.style, {
    position: 'absolute', left: `${(w - stampSize - 20).toFixed(1)}px`, top: `${((h - stampSize) / 2).toFixed(1)}px`, zIndex: '8',
  });
  paperClip.append(stamp);

  const roller = document.createElement('div');
  roller.className = 'rt-ink-roller';
  Object.assign(roller.style, {
    position: 'absolute', left: `${(w * 0.08 - 10).toFixed(1)}px`, top: '-5px', width: '20px', height: `${h + 12}px`, zIndex: '9',
  });
  wrap.append(paperClip, roller);

  await runTimeline([
    {
      start: 0,
      end: 190,
      render: (u) => {
        const e = easeOutCubic(u);
        wrap.style.transform = `translateY(${lerp(-95, 0, e).toFixed(1)}px) scale(${lerp(0.86, 1, e).toFixed(3)})`;
        wrap.style.opacity = clampT(u * 2.5).toFixed(3);
      },
    },
    {
      start: 190,
      end: 490,
      render: (u) => {
        wrap.style.transform = '';
        wrap.style.opacity = '1';
        const leftW = lerp(w * 0.08, w, easeInOutCubic(u));
        paperClip.style.clipPath = `inset(0 ${(100 - (leftW / w) * 100).toFixed(2)}% 0 0)`;
        roller.style.left = `${(leftW - 10).toFixed(1)}px`;
        roller.style.opacity = (1 - clampT((u - 0.82) / 0.18)).toFixed(2);
      },
    },
    {
      start: 490,
      end: 720,
      render: (u) => {
        paperClip.style.clipPath = 'inset(0 0% 0 0)';
        roller.style.opacity = '0';
        const e = easeInCubic(u);
        stamp.style.transform = `translateY(${(-26 * e).toFixed(1)}px) scale(${lerp(1, 1.28, e).toFixed(3)}) rotate(${lerp(-6, 10, e).toFixed(1)}deg)`;
        stamp.style.opacity = (1 - e).toFixed(3);
        setMirrorDueOpacity(paper, lerp(0.12, 1, clampT(u * 1.4)));
      },
    },
  ], -1, () => {}, () => c.aborted);
}

async function returnPrint(c: ReturnCtx): Promise<void> {
  const { w, h, wrap, accent } = c;
  const poster = makeMirrorBox(c.srcNode, w, h, 'print');
  setMirrorDueOpacity(poster, 0);
  poster.style.position = 'absolute';
  poster.style.inset = '0';
  poster.style.boxShadow = `4px 4px 0 ${accent}`;

  const red = makePrintPlate(c.srcNode, w, h, '#ee4729');
  const blue = makePrintPlate(c.srcNode, w, h, '#172a8c');
  red.style.mixBlendMode = 'multiply';
  blue.style.mixBlendMode = 'multiply';
  red.style.opacity = '0';
  blue.style.opacity = '0';

  const stampSize = Math.min(36, h * 0.82);
  const stamp = buildSealStamp(stampSize, 'print', accent || '#ee4729');
  Object.assign(stamp.style, {
    position: 'absolute', right: '14px', top: `${((h - stampSize) / 2).toFixed(1)}px`, zIndex: '8', transform: 'rotate(-12deg)',
  });
  wrap.append(poster, red, blue, stamp);

  await runTimeline([
    {
      start: 0,
      end: 300,
      render: (u) => {
        const e = easeOutCubic(u);
        const x = lerp(280, 0, e);
        const y = lerp(-240, 0, e);
        const rot = lerp(32, 0, e);
        const sc = lerp(0.68, 1, easeOutBack(u, 1.1));
        wrap.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
        wrap.style.opacity = clampT(u * 3).toFixed(3);
        const st = easeOutCubic(clampT((u - 0.45) / 0.55));
        const sep = (1 - st) * 8;
        red.style.opacity = st >= 1 ? '0' : ((1 - st) * 0.8).toFixed(3);
        blue.style.opacity = st >= 1 ? '0' : ((1 - st) * 0.8).toFixed(3);
        red.style.transform = `translate(${(sep * 0.8).toFixed(1)}px, ${(sep * 0.4).toFixed(1)}px)`;
        blue.style.transform = `translate(${(-sep * 0.8).toFixed(1)}px, ${(-sep * 0.4).toFixed(1)}px)`;
      },
    },
    {
      start: 300,
      end: 520,
      render: (u) => {
        wrap.style.transform = '';
        wrap.style.opacity = '1';
        red.style.opacity = '0';
        blue.style.opacity = '0';
        const e = easeInOutCubic(u);
        stamp.style.transform = `rotate(${lerp(-12, 16, e).toFixed(1)}deg) scale(${lerp(1, 1.35, e).toFixed(3)}) translateY(${(-18 * e).toFixed(1)}px)`;
        stamp.style.opacity = (1 - e).toFixed(3);
        setMirrorDueOpacity(poster, clampT(u * 1.3));
      },
    },
  ], -1, () => {}, () => c.aborted);
}

/* ==================== 外部兼容入口（设置页样片预览） ==================== */

export function playPreviewRitual(source: HTMLElement, skin: Skin, look: Look, slash: boolean): void {
  const row = source.closest<HTMLElement>('.wp-row, .wp-live-row') ?? source;
  const r = row.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return;
  const rig = startHoldRig(row, skin, look, 300, true);
  if (!rig) return;
  rig.setProgress(0.72);
  const takeover = rig.takeOver();
  markSourceHolding(row, false);
  void playExit({
    todoId: `__preview__${Date.now()}`,
    skin,
    look,
    slash,
    takeover,
    sourceRow: row,
    keepSourceVisible: true,
    skipArchive: true,
  });
}
