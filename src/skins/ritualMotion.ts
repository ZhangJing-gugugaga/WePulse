/**
 * 六套皮肤「离场仪式（Exit）+ 时光倒流归来仪式（Return）」运行时。
 *
 * - 离场与归来全部在 Fixed 舞台层 #wp-ritual-stage 中执行（不被面板 overflow 裁切，绝不改变列表布局占位）。
 * - 所有轨迹由 ritualCore 的确定性 seed 生成并写入时光档案，撤销时逆向回放：
 *   纸卷从飞走方向飞回再摊开；玻璃碎片逆流拼回 + 金缮金线流淌愈合；翻牌滑回导轨逆翻落槽；
 *   黑胶旋回并形变摊成纸条；手卷飘落展平后印章提走；海报飞回拍平后色版合准、印章提起。
 */

import type { Look, Skin } from './model';
import { motionOff } from './motion';
import {
  clamp01,
  mulberry32,
  buildShardVectors,
  poseToTransform,
  vinylMorphState,
  voronoiCrackMesh,
  interiorEdges,
  gravityShardPose,
  type ShardVector,
} from './ritualCore';
import {
  ensureStage,
  makeMirrorBox,
  drawVinylDiscDisc,
  buildStandalonePaperRig,
  renderPaperRefs,
  buildLoosePaperRoll,
  markSourceHolding,
  type RigTakeOver,
} from './ritualRig';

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

function saveRecord(rec: RitualRecord): void {
  archive.set(rec.todoId, rec);
  // 只保留最近 12 条，防内存无限增长
  if (archive.size > 12) {
    const firstKey = archive.keys().next().value;
    if (firstKey !== undefined) archive.delete(firstKey);
  }
}

export function getRitualRecord(todoId: string): RitualRecord | undefined {
  return archive.get(todoId);
}

/** 测试/清理用：清空时光档案 */
export function clearRitualArchive(): void {
  archive.clear();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rafLoop(duration: number, step: (t: number, now: number) => void): Promise<void> {
  return new Promise((resolve) => {
    const start = performance.now();
    const tick = (now: number) => {
      const t = clamp01((now - start) / Math.max(1, duration));
      step(t, now);
      if (t < 1) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function anim(el: Element, frames: Keyframe[], opts: KeyframeAnimationOptions): Promise<void> {
  try {
    return el.animate(frames, { fill: 'both', ...opts }).finished.then(() => {}).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}


function themeColors(): { base: string; accent: string; fg: string } {
  const rs = getComputedStyle(document.documentElement);
  return {
    base: rs.getPropertyValue('--sk-base').trim() || '#f9f1dc',
    accent: rs.getPropertyValue('--sk-accent').trim() || '#8ff5dc',
    fg: rs.getPropertyValue('--sk-fg').trim() || '#f5fbff',
  };
}

/** 生成一枚朱砂「已办」方印（白文篆刻风格 SVG，避免笔画糊成一团） */
export function buildSealStamp(size: number, label: 'ink' | 'print', accent: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', label === 'ink' ? 'rt-seal-stamp' : 'rt-print-stamp');
  if (label === 'ink') {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '58');
    rect.setAttribute('height', '58');
    rect.setAttribute('rx', '6');
    rect.setAttribute('fill', accent || '#b52c1e');
    svg.append(rect);
    // 白文「已办」二字印面笔画（2×2 网格：右上「已」、右下「辦」简化篆意，左上小方框、左下双横）
    const g = document.createElementNS(ns, 'g');
    g.setAttribute('fill', '#f8f4ea');
    const bars: [number, number, number, number][] = [
      // 右上「已」：折角+竖弯钩
      [35, 13, 17, 4], [48, 13, 4, 13], [35, 23, 17, 4], [35, 23, 4, 13], [35, 33, 17, 4],
      // 右下「辦」篆意：双竖中横
      [36, 40, 4, 13], [44, 40, 4, 13], [51, 40, 4, 13], [36, 45, 19, 4],
      // 左半印文小框与横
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
    // 海报硬边印章：粗黑边朱红底 + 白色硬边勾/方块字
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
  slash: boolean;
  takeover?: RigTakeOver;
  sourceRow?: HTMLElement;
  skipArchive?: boolean;
}

export async function playExit(input: ExitInput): Promise<void> {
  const stage = ensureStage();
  const colors = themeColors();
  const row = input.sourceRow;
  const srcRect =
    input.takeover?.host.getBoundingClientRect() ??
    row?.getBoundingClientRect() ??
    ({ left: window.innerWidth / 2 - 170, top: window.innerHeight / 2, width: 340, height: 48 } as DOMRect);
  const w = srcRect.width;
  const h = srcRect.height;

  const rec: RitualRecord = {
    todoId: input.todoId,
    skin: input.skin,
    seed: input.takeover?.seed ?? ((Math.random() * 0xffffffff) >>> 0),
    rect: { left: srcRect.left, top: srcRect.top, width: w, height: h },
    origin: input.takeover?.origin ?? [Math.max(8, w * 0.07), h / 2],
    slash: input.slash,
    slope: -0.03,
    base: colors.base,
    accent: colors.accent,
    fg: colors.fg,
    at: Date.now(),
  };

  if (motionOff()) {
    // 减少动态：极简淡出，仍记录档案以便无动画恢复
    input.takeover?.host.remove();
    return;
  }

  if (input.skin === 'glass') {
    const mesh = input.takeover?.mesh ?? voronoiCrackMesh(w, h, rec.origin, mulberry32(rec.seed));
    rec.mesh = mesh;
    rec.vectors = buildShardVectors(mesh, rec.origin, w, h, input.slash, rec.slope, [0.6, 1, 1.4][input.look.motion] ?? 1, rec.seed);
    if (!input.skipArchive) saveRecord(rec);
    await exitGlass(stage, w, h, srcRect, mesh, rec.vectors, input.takeover, row);
    markSourceHoldingIfNeeded(row);
    return;
  }

  if (!input.skipArchive) saveRecord(rec);
  if (input.skin === 'paper') await exitPaper(stage, w, h, srcRect, input.takeover, row, rec.accent);
  else if (input.skin === 'board') await exitBoard(stage, w, h, srcRect, input.takeover, row);
  else if (input.skin === 'vinyl') await exitVinyl(stage, w, h, srcRect, input.takeover, row, rec.accent);
  else if (input.skin === 'ink') await exitInk(stage, w, h, srcRect, input.takeover, row, rec.accent);
  else await exitPrint(stage, w, h, srcRect, input.takeover, row, rec.accent, rec.base);

  markSourceHoldingIfNeeded(row);
}

function markSourceHoldingIfNeeded(row?: HTMLElement): void {
  // 行即将被 React 移除或重渲染，延迟清一次兜底（若行已不在 DOM 无副作用）
  if (row) setTimeout(() => markSourceHolding(row, false), 600);
}

function fixedBoxAt(rect: { left: number; top: number; width: number; height: number }, cls: string): HTMLElement {
  const el = document.createElement('div');
  el.className = `rt-exit-box ${cls}`;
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

async function exitGlass(
  stage: HTMLElement,
  w: number,
  h: number,
  rect: { left: number; top: number; width: number; height: number },
  mesh: number[][][],
  vectors: ShardVector[],
  takeover?: RigTakeOver,
  row?: HTMLElement,
): Promise<void> {
  const plane = fixedBoxAt(rect, 'rt-glass-plane');
  const shards: { el: HTMLElement; v: ShardVector }[] = [];
  const srcMirror = takeover?.host.querySelector('.rt-mirror-box') as HTMLElement | null;

  for (let i = 0; i < mesh.length; i++) {
    const poly = mesh[i]!;
    const v = vectors[i]!;
    const shard = document.createElement('div');
    shard.className = 'rt-glass-shard';
    shard.style.clipPath = `polygon(${poly.map(([u, vv]) => `${u!.toFixed(1)}px ${vv!.toFixed(1)}px`).join(',')})`;

    const inner = document.createElement('div');
    Object.assign(inner.style, { position: 'absolute', left: '0', top: '0', width: `${w}px`, height: `${h}px` });
    const bg = document.createElement('div');
    Object.assign(bg.style, {
      position: 'absolute',
      inset: '0',
      background: 'linear-gradient(135deg, rgba(235,252,255,0.18), rgba(140,220,250,0.05) 45%, rgba(20,70,100,0.1))',
      boxShadow: 'inset 0 0 0 0.5px rgba(235,252,255,0.35)',
    });
    const textCopy = row
      ? makeMirrorBox(row, w, h, 'glass')
      : srcMirror
        ? (srcMirror.cloneNode(true) as HTMLElement)
        : document.createElement('div');
    Object.assign(textCopy.style, { left: '0', top: '0', backgroundColor: 'transparent', backgroundImage: 'none', boxShadow: 'none', border: '0' });
    inner.append(bg, textCopy);
    shard.append(inner);
    plane.append(shard);
    shards.push({ el: shard, v });
  }

  if (takeover?.host) {
    takeover.host.remove();
  }
  stage.append(plane);

  await Promise.all(
    shards.map(({ el, v }) => {
      const ts = [0, 0.08, 0.2, 0.4, 0.68, 1];
      const frames = ts.map((t) => {
        const pose = gravityShardPose(v, t, w, h);
        return { transform: poseToTransform(pose), opacity: pose.opacity };
      });
      return anim(el, frames, {
        duration: 430 + (v.duration % 90),
        delay: v.delay * 0.6,
        easing: 'cubic-bezier(0.3, 0, 0.7, 1)',
      });
    }),
  );
  plane.remove();
}

async function exitPaper(
  stage: HTMLElement,
  w: number,
  h: number,
  rect: { left: number; top: number; width: number; height: number },
  takeover: RigTakeOver | undefined,
  row: HTMLElement | undefined,
  accent: string,
): Promise<void> {
  const box = fixedBoxAt(rect, 'rt-paper-box');
  const refs = buildStandalonePaperRig(box, row ?? box, w, h);
  // 若 row 为 box 导致 clone 空，从 takeover 里取原镜像
  if (!row && takeover?.host.querySelector('.rt-paper-flat')) {
    const oldFlat = takeover.host.querySelector('.rt-paper-flat') as HTMLElement;
    refs.flat.innerHTML = oldFlat.innerHTML;
    refs.flat.style.background = getComputedStyle(oldFlat).background;
  }
  stage.append(box);

  // 1) 快速卷完剩余纸面（90ms）
  const startP = takeover?.progress ?? 0.4;
  takeover?.host.remove();
  await rafLoop(95, (t) => {
    const p = startP + (1 - startP) * easeOutCubic(t);
    renderPaperRefs(refs, p);
  });
  renderPaperRefs(refs, 1);
  // 纸卷单独居中飞出
  const rollWrap = document.createElement('div');
  rollWrap.className = 'rt-loose-roll-wrap';
  const rw = 38;
  Object.assign(rollWrap.style, {
    position: 'absolute',
    left: `${w - rw}px`,
    top: '-6px',
    width: `${rw}px`,
    height: `${h + 6}px`,
  });
  const cyl = document.createElement('div');
  cyl.className = 'rt-paper-cylinder';
  const endFace = document.createElement('i');
  endFace.className = 'rt-paper-end';
  cyl.append(endFace);
  rollWrap.append(cyl);
  refs.flat.remove();
  refs.back.remove();
  refs.rollPos.remove();
  box.append(rollWrap);

  // 2) 纸屑散落 + 纸卷蓄力后抛物线飞旋消失
  spawnPaperBits(box, w, h, accent);
  const dx = 360;
  const dy = -290;
  await anim(
    rollWrap,
    [
      { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 },
      { transform: 'translate(-18px, 8px) rotate(-120deg) scale(1.06)', opacity: 1, offset: 0.14 },
      { transform: `translate(${dx * 0.35}px, ${dy * 0.65}px) rotate(260deg) scale(0.82)`, opacity: 1, offset: 0.42 },
      { transform: `translate(${dx}px, ${dy + 90}px) rotate(780deg) scale(0.28)`, opacity: 0 },
    ],
    { duration: 430, easing: 'cubic-bezier(0.3, 0, 0.6, 1)' },
  );
  box.remove();
}

function spawnPaperBits(container: HTMLElement, w: number, h: number, accent: string): void {
  for (let i = 0; i < 7; i++) {
    const bit = document.createElement('i');
    bit.className = 'rt-paper-bit';
    const size = 3 + (i % 3) * 2;
    Object.assign(bit.style, {
      position: 'absolute',
      left: `${w * 0.35 + i * (w * 0.06)}px`,
      top: `${h * 0.3}px`,
      width: `${size * 1.8}px`,
      height: `${size}px`,
      background: i === 0 ? accent : '#f5ead2',
      border: '1px solid rgba(120,88,42,0.2)',
      borderRadius: '1px',
    });
    container.append(bit);
    anim(
      bit,
      [
        { transform: 'translate(0,0) rotate(0deg)', opacity: 1 },
        { transform: `translate(${(i - 3) * 18}px, ${-18 - i * 5}px) rotate(${(i % 2 ? -1 : 1) * 120}deg)`, opacity: 1, offset: 0.35 },
        { transform: `translate(${(i - 3) * 28}px, 70px) rotate(${(i % 2 ? -1 : 1) * 290}deg)`, opacity: 0 },
      ],
      { duration: 560, delay: i * 12, easing: 'ease-out' },
    ).then(() => bit.remove());
  }
}

function buildBoardBox(source: HTMLElement | undefined, w: number, h: number, forceGlass = false): {
  box: HTMLElement;
  topPivot: HTMLElement;
  botPivot: HTMLElement;
  topFront: HTMLElement;
  botFront: HTMLElement;
} {
  const box = document.createElement('div');
  box.className = 'rt-board-box';
  Object.assign(box.style, { width: `${w}px`, height: `${h}px`, perspective: '560px' });

  const mkHalf = (isTop: boolean) => {
    const pivot = document.createElement('div');
    pivot.className = `rt-flap-pivot ${isTop ? 'is-top' : 'is-bot'}`;
    Object.assign(pivot.style, {
      position: 'absolute',
      left: '0',
      top: isTop ? '0' : `${h / 2}px`,
      width: `${w}px`,
      height: `${h / 2}px`,
      transformStyle: 'preserve-3d',
    });
    const front = document.createElement('div');
    front.className = 'rt-flap-face rt-flap-front';
    Object.assign(front.style, {
      position: 'absolute',
      inset: '0',
      overflow: 'hidden',
      backfaceVisibility: 'hidden',
      borderRadius: '4px',
    });
    const inner = source
      ? makeMirrorBox(source, w, h, 'board')
      : document.createElement('div');
    inner.style.top = isTop ? '0' : `${-h / 2}px`;
    inner.style.position = 'absolute';
    inner.style.left = '0';
    inner.style.width = `${w}px`;
    inner.style.height = `${h}px`;
    front.append(inner);

    const back = document.createElement('div');
    back.className = 'rt-flap-face rt-flap-back';
    Object.assign(back.style, {
      position: 'absolute',
      inset: '0',
      backfaceVisibility: 'hidden',
      transform: 'rotateX(180deg)',
      borderRadius: '4px',
      display: 'flex',
      justifyContent: 'center',
      alignItems: isTop ? 'flex-end' : 'flex-start',
      padding: isTop ? '0 0 3px' : '3px 0 0',
      boxSizing: 'border-box',
      background: 'linear-gradient(180deg, #2a2f36, #1c1f24)',
      color: '#ffbf3b',
      fontFamily: 'var(--wp-font)',
      fontWeight: '700',
      fontSize: isTop ? '15px' : '12.5px',
      letterSpacing: '.14em',
      textShadow: '0 0 8px rgba(255,191,59,0.35)',
    });
    back.textContent = isTop ? '✓' : '已归档';

    pivot.append(front, back);
    box.append(pivot);
    return { pivot, front };
  };
  const t = mkHalf(true);
  const b = mkHalf(false);
  void forceGlass;
  return { box, topPivot: t.pivot, botPivot: b.pivot, topFront: t.front, botFront: b.front };
}

async function exitBoard(
  stage: HTMLElement,
  w: number,
  h: number,
  rect: { left: number; top: number; width: number; height: number },
  takeover: RigTakeOver | undefined,
  row: HTMLElement | undefined,
): Promise<void> {
  const mirrorInHost = takeover?.host.querySelector('.rt-mirror-box') as HTMLElement | null;
  const parts = buildBoardBox(undefined, w, h);
  if (mirrorInHost || row) {
    const orig = row ? makeMirrorBox(row, w, h, 'board') : (mirrorInHost!.cloneNode(true) as HTMLElement);
    const buildInner = (top: boolean) => {
      const c = orig.cloneNode(true) as HTMLElement;
      Object.assign(c.style, { position: 'absolute', left: '0', top: top ? '0px' : `${-h / 2}px`, width: `${w}px`, height: `${h}px`, margin: '0' });
      return c;
    };
    parts.topFront.innerHTML = '';
    parts.botFront.innerHTML = '';
    parts.topFront.append(buildInner(true));
    parts.botFront.append(buildInner(false));
  }

  // 先放到舞台原位（替换长按 host）
  takeover?.host.remove();
  const wrap = fixedBoxAt(rect, 'rt-board-wrap');
  wrap.append(parts.box);
  stage.append(wrap);

  // 1) 上片先翻 → 下片后翻至背面「✓ 已归档」
  await Promise.all([
    anim(parts.topPivot, [{ transform: 'rotateX(-24deg)' }, { transform: 'rotateX(-180deg)' }], {
      duration: 150,
      easing: 'cubic-bezier(0.55, 0.06, 0.68, 0.19)',
    }),
    anim(parts.botPivot, [{ transform: 'rotateX(0deg)' }, { transform: 'rotateX(180deg)' }], {
      duration: 150,
      delay: 55,
      easing: 'cubic-bezier(0.55, 0.06, 0.68, 0.19)',
    }),
  ]);
  // 2) 背面停留一瞬后，整盒沿导轨向右滑出机壳
  await sleep(90);
  await anim(
    wrap,
    [
      { transform: 'translateX(0)', filter: 'brightness(1)' },
      { transform: 'translateX(28px)', filter: 'brightness(1.35)', offset: 0.2 },
      { transform: `translateX(${Math.max(420, w * 1.4)}px)`, filter: 'brightness(0.7)', opacity: 0 },
    ],
    { duration: 230, easing: 'cubic-bezier(0.55, 0, 0.85, 0.45)' },
  );
  wrap.remove();
}

async function exitVinyl(
  stage: HTMLElement,
  w: number,
  h: number,
  rect: { left: number; top: number; width: number; height: number },
  takeover: RigTakeOver | undefined,
  row: HTMLElement | undefined,
  accent: string,
): Promise<void> {
  const wrap = fixedBoxAt(rect, 'rt-vinyl-wrap');
  wrap.style.overflow = 'visible';
  const body = document.createElement('div');
  body.className = 'rt-vinyl-morph-body';
  Object.assign(body.style, {
    position: 'absolute',
    left: '50%',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    width: `${w}px`,
    height: `${h}px`,
    overflow: 'hidden',
  });
  const mirror = row
    ? makeMirrorBox(row, w, h, 'vinyl')
    : takeover?.host.querySelector('.rt-mirror-box')
      ? (takeover.host.querySelector('.rt-mirror-box')!.cloneNode(true) as HTMLElement)
      : document.createElement('div');
  Object.assign(mirror.style, { position: 'absolute', left: '0', top: '0', width: `${w}px`, height: `${h}px`, margin: '0' });

  const discWrap = document.createElement('div');
  Object.assign(discWrap.style, {
    position: 'absolute',
    left: '50%',
    top: '50%',
    transform: 'translate(-50%, -50%)',
  });
  const disc = document.createElement('div');
  drawVinylDiscDisc(disc, h * 1.02, accent);
  discWrap.append(disc);

  body.append(mirror, discWrap);
  wrap.append(body);
  takeover?.host.remove();
  stage.append(wrap);

  // 1) 矩形行收拢形变成黑胶圆碟（220ms）
  await rafLoop(220, (t) => {
    const p = easeOutCubic(t);
    const m = vinylMorphState(p, w, h);
    body.style.width = `${m.width.toFixed(1)}px`;
    body.style.height = `${(h + (disc.clientHeight || h) * 0 - h) + h}px`;
    body.style.borderRadius = `${m.radiusPct.toFixed(1)}%`;
    mirror.style.opacity = m.textOpacity.toFixed(3);
    disc.style.transform = `scale(${m.discScale.toFixed(3)}) rotate(${m.spinDeg.toFixed(1)}deg)`;
    disc.style.opacity = `${Math.min(1, p * 2)}`;
  });

  // 2) 声波涟漪两圈扩散
  for (let k = 0; k < 2; k++) {
    const ring = document.createElement('i');
    Object.assign(ring.style, {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: `${h}px`,
      height: `${h}px`,
      marginLeft: `${-h / 2}px`,
      marginTop: `${-h / 2}px`,
      border: `2px solid ${accent}`,
      borderRadius: '50%',
      pointerEvents: 'none',
    });
    wrap.append(ring);
    anim(
      ring,
      [{ transform: 'scale(0.9)', opacity: 0.7 }, { transform: 'scale(3.4)', opacity: 0 }],
      { duration: 420, delay: k * 110, easing: 'ease-out' },
    ).then(() => ring.remove());
  }

  // 3) 黑胶碟自转着沿弧线飞进左上角唱片架（缩小旋转消失）
  await anim(
    body,
    [
      { transform: 'translate(-50%, -50%) translate(0,0) rotate(0deg) scale(1)', opacity: 1 },
      { transform: 'translate(-50%, -50%) translate(-48px,-26px) rotate(190deg) scale(0.94)', opacity: 1, offset: 0.28 },
      { transform: `translate(-50%, -50%) translate(${-rect.left - 40}px, ${-rect.top - 18}px) rotate(720deg) scale(0.22)`, opacity: 0.2 },
    ],
    { duration: 390, easing: 'cubic-bezier(0.35, 0, 0.65, 1)' },
  );
  wrap.remove();
}

async function exitInk(
  stage: HTMLElement,
  w: number,
  h: number,
  rect: { left: number; top: number; width: number; height: number },
  takeover: RigTakeOver | undefined,
  row: HTMLElement | undefined,
  accent: string,
): Promise<void> {
  const wrap = fixedBoxAt(rect, 'rt-ink-wrap');
  const paper = makeMirrorBox(row ?? (takeover?.host as HTMLElement), w, h, 'ink');
  if (!row && takeover?.host.querySelector('.rt-mirror-box')) {
    paper.innerHTML = '';
    paper.append(takeover.host.querySelector('.rt-mirror-box')!.cloneNode(true));
  }
  Object.assign(paper.style, { position: 'absolute', left: '0', top: '0', width: `${w}px`, height: `${h}px` });
  // 宣纸裁剪包装层：用于收轴时卷纸收窄
  const paperClip = document.createElement('div');
  Object.assign(paperClip.style, {
    position: 'absolute',
    inset: '0',
    overflow: 'hidden',
    borderRadius: '3px',
  });
  paperClip.append(paper);

  // 朱砂印章
  const stamp = buildSealStamp(Math.min(38, h * 0.8), 'ink', accent || '#b52c1e');
  Object.assign(stamp.style, {
    position: 'absolute',
    left: `${w - 30}px`,
    top: `${(h - Math.min(38, h * 0.8)) / 2}px`,
  });

  // 紫檀木轴（收卷时出现）
  const roller = document.createElement('div');
  roller.className = 'rt-ink-roller';
  Object.assign(roller.style, {
    position: 'absolute',
    left: '0px',
    top: '-5px',
    width: '20px',
    height: `${h + 12}px`,
    opacity: '0',
  });

  paperClip.append(stamp);
  wrap.append(paperClip, roller);
  takeover?.host.remove();
  stage.append(wrap);

  // 1) 钤印：朱砂章盖下 + 纸面微震；墨晕淡去
  paper.style.filter = 'none';
  await anim(
    stamp,
    [
      { transform: 'scale(1.9) rotate(-18deg)', opacity: 0 },
      { transform: 'scale(0.94) rotate(-5deg)', opacity: 1, offset: 0.55 },
      { transform: 'scale(1) rotate(-6deg)', opacity: 1 },
    ],
    { duration: 140, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' },
  );
  anim(wrap, [{ transform: 'translateY(0)' }, { transform: 'translateY(1.5px)' }, { transform: 'translateY(0)' }], { duration: 120 });
  await sleep(120);

  // 2) 收轴：木轴从右向左把宣纸卷入（印章随 paperClip 一起被卷入），卷紧后上升消散
  roller.style.opacity = '1';
  await rafLoop(260, (t) => {
    const p = easeInOutCubic(t);
    const leftW = w * (1 - p * 0.92);
    paperClip.style.clipPath = `inset(0 ${(100 - (leftW / w) * 100).toFixed(2)}% 0 0)`;
    roller.style.left = `${(leftW - 8).toFixed(1)}px`;
  });

  // 3) 卷好的小轴轻烟般上升消散
  await anim(
    wrap,
    [
      { transform: 'translateY(0) scale(1)', opacity: 1 },
      { transform: 'translateY(-96px) scale(0.82)', opacity: 0, filter: 'blur(3px)' },
    ],
    { duration: 260, easing: 'cubic-bezier(0.4, 0, 0.6, 1)' },
  );
  wrap.remove();
}

async function exitPrint(
  stage: HTMLElement,
  w: number,
  h: number,
  rect: { left: number; top: number; width: number; height: number },
  takeover: RigTakeOver | undefined,
  row: HTMLElement | undefined,
  accent: string,
  base: string,
): Promise<void> {
  const wrap = fixedBoxAt(rect, 'rt-print-wrap');
  const poster = makeMirrorBox(row ?? (takeover?.host as HTMLElement), w, h, 'print');
  if (!row && takeover?.host) {
    const b = takeover.host.querySelector('.rt-mirror-box') as HTMLElement | null;
    if (b) {
      poster.innerHTML = '';
      poster.append(b.cloneNode(true));
    }
  }
  poster.style.backgroundColor = base || poster.style.backgroundColor;
  Object.assign(poster.style, {
    position: 'absolute',
    inset: '0',
    width: `${w}px`,
    height: `${h}px`,
    boxShadow: `5px 5px 0 ${accent}`,
  });
  const stamp = buildSealStamp(Math.min(42, h * 0.86), 'print', accent);
  Object.assign(stamp.style, {
    position: 'absolute',
    right: '16px',
    top: `${(h - Math.min(42, h * 0.86)) / 2}px`,
  });
  wrap.append(poster, stamp);
  takeover?.host.remove();
  stage.append(wrap);

  // 1) 盖章压印
  await anim(
    stamp,
    [
      { transform: 'scale(1.7) rotate(-24deg)', opacity: 0 },
      { transform: 'scale(0.95) rotate(-10deg)', opacity: 1, offset: 0.6 },
      { transform: 'scale(1) rotate(-12deg)', opacity: 1 },
    ],
    { duration: 125, easing: 'ease-out' },
  );
  await sleep(80);

  // 2) 掀起左上角 → 翻滚飞出右上角
  await anim(
    wrap,
    [
      { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1, transformOrigin: '82% 85%' },
      { transform: 'translate(10px,-8px) rotate(-11deg) skewX(-6deg) scale(1.04)', opacity: 1, offset: 0.26, transformOrigin: '82% 85%' },
      { transform: 'translate(150px,-110px) rotate(18deg) scale(0.88)', opacity: 1, offset: 0.62, transformOrigin: '82% 85%' },
      { transform: 'translate(420px,-320px) rotate(46deg) scale(0.62)', opacity: 0, transformOrigin: '82% 85%' },
    ],
    { duration: 440, easing: 'cubic-bezier(0.32, 0, 0.55, 1)' },
  );
  // 网点方块残片
  for (let i = 0; i < 5; i++) {
    const sq = document.createElement('i');
    Object.assign(sq.style, {
      position: 'fixed',
      left: `${rect.left + w * (0.2 + i * 0.13)}px`,
      top: `${rect.top + h * 0.4}px`,
      width: '8px',
      height: '8px',
      background: i % 2 ? accent : '#172a8c',
      pointerEvents: 'none',
      borderRadius: '0',
    });
    stage.append(sq);
    anim(
      sq,
      [{ transform: 'translate(0,0) rotate(0)', opacity: 1 }, { transform: `translate(${(i - 2) * 40}px, ${90 + i * 12}px) rotate(${i * 75}deg)`, opacity: 0 }],
      { duration: 480, easing: 'ease-in' },
    ).then(() => sq.remove());
  }
  wrap.remove();
}

/* ==================== 时光倒流归来仪式（Return） ==================== */

export function markReturning(row: HTMLElement | null, on: boolean): void {
  if (!row) return;
  if (on) row.setAttribute('data-ritual-returning', '1');
  else row.removeAttribute('data-ritual-returning');
}

function resolveTargetRow(todoId: string): { row: HTMLElement | null; rect: { left: number; top: number; width: number; height: number } } {
  const row = document.querySelector<HTMLElement>(`.wp-row[data-todo-id="${CSS.escape(todoId)}"]`);
  if (row && row.isConnected) {
    const r = row.getBoundingClientRect();
    if (r.width > 10) return { row, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
  }
  // 当前视图/分组里未显示该行：在清单面板中央偏下位置演绎归来动画，保证用户看得见「撤销回来了」
  const panel = document.querySelector<HTMLElement>('.wp-panel');
  const pr = panel?.getBoundingClientRect();
  const width = pr ? Math.min(340, pr.width - 32) : Math.min(340, window.innerWidth - 48);
  return {
    row: null,
    rect: {
      left: pr ? pr.left + (pr.width - width) / 2 : (window.innerWidth - width) / 2,
      top: pr ? pr.top + Math.min(pr.height * 0.55, 200) : window.innerHeight * 0.4,
      width,
      height: 46,
    },
  };
}

/** 存储任务文本用于无行时的替身重建 */
const titleCache = new Map<string, string>();
export function rememberRitualTitle(todoId: string, title: string): void {
  titleCache.set(todoId, title);
}

function syntheticRow(rect: { left: number; top: number; width: number; height: number }, title: string, skin: Skin): HTMLElement {
  const fake = document.createElement('div');
  fake.className = 'wp-row';
  Object.assign(fake.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    visibility: 'hidden',
    pointerEvents: 'none',
  });
  fake.innerHTML = `<span class="wp-check-box" style="display:inline-block;width:16px;height:16px;margin:12px 10px 0 12px;border:1.5px solid currentColor;border-radius:50%;vertical-align:top"></span><span class="wp-row-title" style="display:inline-block;margin-top:10px;font-size:13px;max-width:75%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"><span></span></span>`;
  const span = fake.querySelector('.wp-row-title span');
  if (span) span.textContent = title;
  void skin;
  document.body.append(fake);
  return fake;
}

/**
 * 撤销完成时播放「时光倒流」归来仪式。
 * 必须在数据恢复、列表刷新后调用；如果该行当前不可见，也在面板上方播放归来动画。
 */
export async function playReturnRitual(todoId: string): Promise<void> {
  const rec = archive.get(todoId);
  const { row: realRow, rect } = resolveTargetRow(todoId);
  const skin: Skin = rec?.skin ?? (document.documentElement.dataset.skin as Skin) ?? 'glass';
  const w = rect.width;
  const h = rect.height;
  const title = titleCache.get(todoId) ?? '';
  const synth = realRow ? null : syntheticRow(rect, title, skin);
  const srcNode = realRow ?? synth!;
  const accent = rec?.accent ?? themeColors().accent;
  const base = rec?.base ?? themeColors().base;

  // 真实行保持可见（数据已恢复）；归来舞台替身从散落处飞回落点叠合后消失，不做长时间隐藏以免留白条
  markReturning(realRow, false);

  const done = () => {
    markReturning(realRow, false);
    synth?.remove();
  };

  if (motionOff()) {
    if (realRow) {
      await anim(realRow, [{ opacity: 0.2 }, { opacity: 1 }], { duration: 160 });
    }
    done();
    return;
  }

  try {
    if (skin === 'glass') await returnGlass(rect, w, h, srcNode, rec);
    else if (skin === 'paper') await returnPaper(rect, w, h, srcNode);
    else if (skin === 'board') await returnBoard(rect, w, h, srcNode);
    else if (skin === 'vinyl') await returnVinyl(rect, w, h, srcNode, accent);
    else if (skin === 'ink') await returnInk(rect, w, h, srcNode, accent);
    else await returnPrint(rect, w, h, srcNode, accent, base);
  } finally {
    done();
  }
}

async function returnGlass(
  rect: { left: number; top: number; width: number; height: number },
  w: number,
  h: number,
  srcNode: HTMLElement,
  rec?: RitualRecord,
): Promise<void> {
  const stage = ensureStage();
  const plane = fixedBoxAt(rect, 'rt-glass-return-plane');

  const seed = rec?.seed ?? 123456;
  const origin = rec?.origin ?? [Math.max(8, w * 0.07), h / 2];
  const mesh = rec?.mesh ?? voronoiCrackMesh(w, h, origin, mulberry32(seed));
  const vectors = rec?.vectors ?? buildShardVectors(mesh, origin, w, h, false, 0, 1, seed);

  const whole = makeMirrorBox(srcNode, w, h, 'glass');
  whole.style.opacity = '0';
  whole.style.zIndex = '3';
  plane.append(whole);
  const shardEls: { el: HTMLElement; v: ShardVector }[] = [];

  for (let i = 0; i < mesh.length; i++) {
    const poly = mesh[i]!;
    const v = vectors[i]!;
    const shard = document.createElement('div');
    shard.className = 'rt-glass-shard';
    shard.style.clipPath = `polygon(${poly.map(([u, vv]) => `${u!.toFixed(1)}px ${vv!.toFixed(1)}px`).join(',')})`;
    const inner = document.createElement('div');
    Object.assign(inner.style, { position: 'absolute', left: '0', top: '0', width: `${w}px`, height: `${h}px` });
    const bg = document.createElement('div');
    Object.assign(bg.style, {
      position: 'absolute',
      inset: '0',
      background: 'linear-gradient(135deg, rgba(235,252,255,0.14), rgba(140,220,250,0.04) 45%, rgba(20,70,100,0.08))',
      boxShadow: 'inset 0 0 0 0.5px rgba(235,252,255,0.3)',
    });
    const mirror = makeMirrorBox(srcNode, w, h, 'glass');
    Object.assign(mirror.style, { position: 'absolute', left: '0', top: '0', background: 'transparent', backgroundImage: 'none', boxShadow: 'none', border: '0' });
    inner.append(bg, mirror);
    shard.append(inner);
    plane.append(shard);
    shardEls.push({ el: shard, v });
  }

  // 时光倒流的柔和冰蓝涟漪
  const ring = document.createElement('i');
  ring.className = 'rt-time-ring';
  Object.assign(ring.style, { left: `${origin[0]}px`, top: `${origin[1]}px`, borderColor: 'rgba(215,250,255,0.55)' });
  plane.append(ring);
  stage.append(plane);

  anim(
    ring,
    [
      { transform: 'translate(-50%, -50%) scale(2.8)', opacity: 0 },
      { transform: 'translate(-50%, -50%) scale(1.4)', opacity: 0.45, offset: 0.5 },
      { transform: 'translate(-50%, -50%) scale(0.3)', opacity: 0 },
    ],
    { duration: 420, easing: 'ease-in-out' },
  );

  // 1) 玻璃碴沿重力坠落轨迹逆流飞回原位拼合（t: 1 -> 0）
  await Promise.all(
    shardEls.map(({ el, v }) => {
      const ts = [1, 0.84, 0.66, 0.46, 0.28, 0.12, 0];
      const frames = ts.map((t) => {
        const pose = gravityShardPose(v, t, w, h);
        return { transform: poseToTransform(pose), opacity: t === 1 ? 0.35 : 1 };
      });
      return anim(el, frames, {
        duration: 390,
        delay: Math.max(0, 45 - v.delay * 0.5),
        easing: 'cubic-bezier(0.32, 0, 0.18, 1)',
      });
    }),
  );

  // 2) 先让完整光洁面快速覆盖拼缝（不叠字），再在其上方画金缮细线
  await anim(whole, [{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  shardEls.forEach(({ el }) => { el.style.opacity = '0'; });

  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'rt-kintsugi-svg');
  svg.style.zIndex = '6';
  // 只挑有代表性的主裂缝（间距均匀、长度适中的 ~12 条），画香槟金细丝，绝不画满成网
  const allEdges = interiorEdges(mesh, w, h).map((seg) => {
    const [a, b] = seg;
    return {
      a, b,
      dist: Math.hypot((a[0] + b[0]) / 2 - origin[0], (a[1] + b[1]) / 2 - origin[1]),
      len: Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])),
    };
  }).filter((e) => e.len >= 7 && e.len <= 28 && e.dist < 95);
  const stride = Math.max(1, Math.floor(allEdges.length / 8));
  const chosen = allEdges.filter((_, i) => i % stride === 0).slice(0, 8);

  const lineAnims: Promise<unknown>[] = [];
  for (const e of chosen) {
    const ln = document.createElementNS(ns, 'line');
    ln.setAttribute('x1', e.a[0].toFixed(1));
    ln.setAttribute('y1', e.a[1].toFixed(1));
    ln.setAttribute('x2', e.b[0].toFixed(1));
    ln.setAttribute('y2', e.b[1].toFixed(1));
    ln.setAttribute('stroke', '#f0d494');
    ln.setAttribute('stroke-width', '0.95');
    ln.setAttribute('stroke-linecap', 'round');
    svg.append(ln);
    ln.style.strokeDasharray = `${e.len.toFixed(2)}`;
    ln.style.strokeDashoffset = `${e.len.toFixed(2)}`;
    const delay = Math.min(50, e.dist * 0.12);
    lineAnims.push(
      ln.animate([{ strokeDashoffset: e.len }, { strokeDashoffset: 0 }], {
        duration: 110,
        delay,
        easing: 'ease-out',
        fill: 'both',
      }).finished.catch(() => {}),
    );
  }
  plane.append(svg);
  await Promise.all(lineAnims);
  await sleep(35);
  await anim(svg, [{ opacity: 1 }, { opacity: 0 }], { duration: 170, easing: 'ease-in' });
  plane.remove();
}

async function returnPaper(
  rect: { left: number; top: number; width: number; height: number },
  w: number,
  h: number,
  srcNode: HTMLElement,
): Promise<void> {
  const stage = ensureStage();
  // 1) 先飞一根紧致纸卷回来，落在右侧卷筒终点位置
  const loose = buildLoosePaperRoll(h);
  loose.setProgress(1);
  const landLeft = rect.left + w - 38;
  const landTop = rect.top - 6;
  Object.assign(loose.wrap.style, {
    position: 'fixed',
    left: `${landLeft}px`,
    top: `${landTop}px`,
    zIndex: '10',
  });
  stage.append(loose.wrap);

  const fromX = w * 0.95 + 240;
  const fromY = -260;
  await anim(
    loose.wrap,
    [
      { transform: `translate(${fromX}px, ${fromY}px) rotate(660deg) scale(0.35)`, opacity: 0 },
      { transform: `translate(${fromX * 0.4}px, ${fromY * 0.72}px) rotate(220deg) scale(0.75)`, opacity: 1, offset: 0.48 },
      { transform: 'translate(0, 0) rotate(0deg) scale(1)', opacity: 1 },
    ],
    { duration: 350, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );

  // 2) 纸卷向左滚开，把纸条重新摊平铺满整行（复用 paperRollState 与长按完全对称）
  const box = fixedBoxAt(rect, 'rt-paper-return-box');
  const refs = buildStandalonePaperRig(box, srcNode, w, h);
  stage.append(box);
  loose.wrap.remove();

  await rafLoop(330, (t) => {
    const p = 1 - easeInOutCubic(t);
    renderPaperRefs(refs, p);
  });
  renderPaperRefs(refs, 0);
  box.remove();
}

async function returnBoard(
  rect: { left: number; top: number; width: number; height: number },
  w: number,
  h: number,
  srcNode: HTMLElement,
): Promise<void> {
  const stage = ensureStage();
  const wrap = fixedBoxAt(rect, 'rt-board-return-wrap');
  const parts = buildBoardBox(srcNode, w, h);
  wrap.append(parts.box);
  stage.append(wrap);

  // 初始为背面朝上（翻牌完成态）
  parts.topPivot.style.transform = 'rotateX(-180deg)';
  parts.botPivot.style.transform = 'rotateX(180deg)';

  // 1) 沿导轨从右侧滑回卡槽（带回弹）
  await anim(
    wrap,
    [
      { transform: `translateX(${Math.max(360, w * 1.2)}px)`, opacity: 0.2 },
      { transform: 'translateX(-7px)', opacity: 1, offset: 0.78 },
      { transform: 'translateX(0)', opacity: 1 },
    ],
    { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
  // 2) 逆翻回正面（下片先翻、上片后扣，与离场的「上先翻下后翻」严格倒序）
  await Promise.all([
    anim(parts.botPivot, [{ transform: 'rotateX(180deg)' }, { transform: 'rotateX(0deg)' }], {
      duration: 140,
      easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)',
    }),
    anim(parts.topPivot, [{ transform: 'rotateX(-180deg)' }, { transform: 'rotateX(0deg)' }], {
      duration: 140,
      delay: 50,
      easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)',
    }),
  ]);
  wrap.remove();
}

async function returnVinyl(
  rect: { left: number; top: number; width: number; height: number },
  w: number,
  h: number,
  srcNode: HTMLElement,
  accent: string,
): Promise<void> {
  const stage = ensureStage();
  const wrap = fixedBoxAt(rect, 'rt-vinyl-return-wrap');
  const body = document.createElement('div');
  const discSize = h * 1.02;
  Object.assign(body.style, {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: `${discSize}px`,
    height: `${h}px`,
    transform: 'translate(-50%, -50%)',
    overflow: 'hidden',
    borderRadius: '50%',
  });
  const mirror = makeMirrorBox(srcNode, w, h, 'vinyl');
  Object.assign(mirror.style, { position: 'absolute', left: '0', top: '0', width: `${w}px`, height: `${h}px`, opacity: '0', margin: '0' });
  const disc = document.createElement('div');
  drawVinylDiscDisc(disc, discSize, accent);
  Object.assign(disc.style, { position: 'absolute', left: '50%', top: '50%', marginLeft: `${-discSize / 2}px`, marginTop: `${-discSize / 2}px` });
  body.append(mirror, disc);
  wrap.append(body);
  stage.append(wrap);

  // 1) 黑胶圆盘旋回落点
  await anim(
    body,
    [
      { transform: 'translate(-50%, -50%) translate(240px, -240px) scale(0.3)', opacity: 0.2 },
      { transform: 'translate(-50%, -50%) translate(60px, -42px) scale(0.85)', opacity: 1, offset: 0.65 },
      { transform: 'translate(-50%, -50%) translate(0, 0) scale(1)', opacity: 1 },
    ],
    { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
  anim(disc, [{ transform: 'rotate(480deg)' }, { transform: 'rotate(0deg)' }], { duration: 520, easing: 'ease-out' });

  // 2) 圆碟摊平展开回纸条行
  await rafLoop(300, (t) => {
    const p = 1 - easeInOutCubic(t); // p: 1 -> 0 逆形变
    const m = vinylMorphState(p, w, h);
    body.style.width = `${m.width.toFixed(1)}px`;
    body.style.borderRadius = `${m.radiusPct.toFixed(1)}%`;
    mirror.style.opacity = `${(1 - m.textOpacity).toFixed(3)}`;
    disc.style.opacity = `${m.textOpacity.toFixed(3)}`;
  });
  wrap.remove();
}

async function returnInk(
  rect: { left: number; top: number; width: number; height: number },
  w: number,
  h: number,
  srcNode: HTMLElement,
  accent: string,
): Promise<void> {
  const stage = ensureStage();
  const wrap = fixedBoxAt(rect, 'rt-ink-return-wrap');
  const paperClip = document.createElement('div');
  Object.assign(paperClip.style, { position: 'absolute', inset: '0', overflow: 'hidden' });
  const paper = makeMirrorBox(srcNode, w, h, 'ink');
  Object.assign(paper.style, { position: 'absolute', left: '0', top: '0', width: `${w}px`, height: `${h}px` });
  paperClip.append(paper);

  const stamp = buildSealStamp(Math.min(38, h * 0.8), 'ink', accent || '#b52c1e');
  Object.assign(stamp.style, {
    position: 'absolute',
    left: `${w - 30}px`,
    top: `${(h - Math.min(38, h * 0.8)) / 2}px`,
    transform: 'rotate(-6deg)',
  });
  const roller = document.createElement('div');
  roller.className = 'rt-ink-roller';
  Object.assign(roller.style, {
    position: 'absolute',
    left: `${w * 0.08 - 8}px`,
    top: '-5px',
    width: '20px',
    height: `${h + 12}px`,
  });
  stamp.style.opacity = '0';
  paperClip.append(stamp);
  wrap.append(paperClip, roller);
  stage.append(wrap);

  // 1) 手卷带着印章从上方飘落原位，木轴向右滚开展卷（纸面露宽从 8% 扩展到 100%）
  await anim(wrap, [{ transform: 'translateY(-110px) scale(0.8)', opacity: 0 }, { transform: 'translateY(0) scale(1)', opacity: 1 }], {
    duration: 210,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  });
  await rafLoop(290, (t) => {
    const p = 1 - easeInOutCubic(t); // 1 -> 0
    const leftW = w * (1 - p * 0.92);
    paperClip.style.clipPath = `inset(0 ${(100 - (leftW / w) * 100).toFixed(2)}% 0 0)`;
    roller.style.left = `${(leftW - 10).toFixed(1)}px`;
    roller.style.opacity = `${(1 - clamp01((t - 0.8) / 0.2)).toFixed(2)}`;
    stamp.style.opacity = `${clamp01((t - 0.72) / 0.28).toFixed(3)}`;
  });

  // 2) 印章「被时光提起带走印泥」：旋转提起、朱砂淡去消散，纸面完好如初
  await anim(
    stamp,
    [
      { transform: 'rotate(-6deg) scale(1) translateY(0)', opacity: 1 },
      { transform: 'rotate(8deg) scale(1.28) translateY(-22px)', opacity: 0 },
    ],
    { duration: 260, easing: 'cubic-bezier(0.3, 0, 0.4, 1)' },
  );
  wrap.remove();
}

async function returnPrint(
  rect: { left: number; top: number; width: number; height: number },
  w: number,
  h: number,
  srcNode: HTMLElement,
  accent: string,
  base: string,
): Promise<void> {
  const stage = ensureStage();
  const wrap = fixedBoxAt(rect, 'rt-print-return-wrap');
  const poster = makeMirrorBox(srcNode, w, h, 'print');
  Object.assign(poster.style, {
    position: 'absolute',
    inset: '0',
    width: `${w}px`,
    height: `${h}px`,
    backgroundColor: base || poster.style.backgroundColor,
    boxShadow: `5px 5px 0 ${accent}`,
  });

  // 红蓝错版残影两层
  const mkPlate = (color: string) => {
    const p = makeMirrorBox(srcNode, w, h, 'print');
    Object.assign(p.style, {
      position: 'absolute',
      inset: '0',
      background: 'transparent',
      boxShadow: 'none',
      border: '0',
      color,
      mixBlendMode: 'multiply',
    });
    p.querySelectorAll('*').forEach((el) => {
      (el as HTMLElement).style.color = 'inherit';
      (el as HTMLElement).style.background = 'transparent';
      (el as HTMLElement).style.borderColor = 'transparent';
      (el as HTMLElement).style.boxShadow = 'none';
    });
    return p;
  };
  const red = mkPlate('#ee4729');
  const blue = mkPlate('#172a8c');
  const stamp = buildSealStamp(Math.min(42, h * 0.86), 'print', accent);
  Object.assign(stamp.style, {
    position: 'absolute',
    right: '16px',
    top: `${(h - Math.min(42, h * 0.86)) / 2}px`,
    transform: 'rotate(-12deg)',
  });
  wrap.append(poster, red, blue, stamp);
  stage.append(wrap);

  // 1) 海报从右上飞回平拍桌面（带硬边投影收拢与纸面微弹）
  await anim(
    wrap,
    [
      { transform: 'translate(300px, -260px) rotate(38deg) scale(0.68)', opacity: 0 },
      { transform: 'translate(60px, -50px) rotate(12deg) scale(1.02)', opacity: 1, offset: 0.62 },
      { transform: 'translate(-2px, 2px) rotate(-1.5deg) scale(1)', opacity: 1, offset: 0.86 },
      { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 },
    ],
    { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );

  // 2) 红蓝色版啪地合准成清晰字
  await rafLoop(150, (t) => {
    const sep = (1 - easeOutCubic(t)) * 9;
    red.style.transform = `translate(${(sep * 0.8).toFixed(1)}px, ${(sep * 0.4).toFixed(1)}px)`;
    blue.style.transform = `translate(${(-sep * 0.8).toFixed(1)}px, ${(-sep * 0.4).toFixed(1)}px)`;
    red.style.opacity = `${(1 - t) * 0.85}`;
    blue.style.opacity = `${(1 - t) * 0.85}`;
  });
  red.remove();
  blue.remove();

  // 3) 印章旋起消散（时间倒流提走印章）
  await anim(
    stamp,
    [{ transform: 'rotate(-12deg) scale(1)', opacity: 1 }, { transform: 'rotate(16deg) scale(1.4) translateY(-16px)', opacity: 0 }],
    { duration: 200, easing: 'ease-in' },
  );
  wrap.remove();
}

/**
 * 兼容设置页「在样片上预览完成动效」按钮与外部 departure 调用：
 * 直接以完整展开态开始播放对应皮肤的离场仪式（不产生撤销档案污染真实数据）。
 */
export function playPreviewRitual(source: HTMLElement, skin: Skin, look: Look, slash: boolean): void {
  const row = source.closest<HTMLElement>('.wp-row, .wp-live-row') ?? source;
  const r = row.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return;
  const seed = (Math.random() * 0xffffffff) >>> 0;
  const origin: [number, number] = [Math.max(8, r.width * 0.08), r.height / 2];

  if (skin === 'glass') {
    const mesh = voronoiCrackMesh(r.width, r.height, origin, mulberry32(seed));
    const vectors = buildShardVectors(mesh, origin, r.width, r.height, slash, -0.03, [0.6, 1, 1.4][look.motion] ?? 1, seed);
    void exitGlass(ensureStage(), r.width, r.height, r, mesh, vectors, undefined, row);
    return;
  }

  const fakeHost = document.createElement('div');
  Object.assign(fakeHost.style, {
    position: 'fixed',
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
    opacity: '0',
    pointerEvents: 'none',
  });
  document.body.append(fakeHost);
  const tk: RigTakeOver = { host: fakeHost, progress: 0.45, origin, seed };
  void playExit({ todoId: '__preview__' + Date.now(), skin, look, slash, takeover: tk, sourceRow: row, skipArchive: true }).then(() => {
    fakeHost.remove();
  });
}

/** 供 TodoRow 的真实行完成（无长按接管句柄，如单击/横划/右键菜单完成）直接调用 */
export function triggerRowExit(todoId: string, row: HTMLElement, skin: Skin, look: Look, slash: boolean): void {
  const text = row.querySelector('.wp-row-title')?.textContent ?? '';
  rememberRitualTitle(todoId, text);
  // 保留原完成高度动画由 useCompletion 处理；舞台替身无缝盖住行播离场
  markSourceHolding(row, true);
  const fakeHost = document.createElement('div');
  fakeHost.style.cssText = `position:fixed;left:${row.getBoundingClientRect().left}px;top:${row.getBoundingClientRect().top}px;width:${row.getBoundingClientRect().width}px;height:${row.getBoundingClientRect().height}px;opacity:0;`;
  fakeHost.append(makeMirrorBox(row, row.getBoundingClientRect().width, row.getBoundingClientRect().height, skin));
  document.body.append(fakeHost);
  void playExit({
    todoId,
    skin,
    look,
    slash,
    takeover: {
      host: fakeHost,
      progress: 0.5,
      origin: [Math.max(8, row.offsetWidth * 0.07), row.offsetHeight / 2],
      seed: (Math.random() * 0xffffffff) >>> 0,
    },
    sourceRow: row,
  }).then(() => {
    fakeHost.remove();
  });
}
