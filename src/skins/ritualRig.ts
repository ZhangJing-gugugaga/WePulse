/**
 * 长按实时蓄力装置（HoldRig）—— 一套 DOM 贯穿「长按蓄力 → 松手取消回弹 / 完成特写接力 → 离场」。
 *
 * 关键约束（由逐帧录屏踩坑沉淀）：
 * 1. 替身必须保留原行的祖先选择器上下文（.wp-panel / .wp-simple / .wp-list），否则极简行高、副标题与按钮隐藏规则失效，
 *    替身会冒出一堆按钮并把行高从 42px 撑到 48px。这里用 display:contents 上下文链原样复刻祖先类与局部变量。
 * 2. 长按结束触发完成时不能把蓄力半成品丢掉重建：RigHandle.takeOver() 交出同一批节点与 renderHold 纯函数，
 *    由离场仪式在起点进度上继续推进到满覆盖态（p=1），再演完成特写。
 * 3. 玻璃裂纹在 p=1 时必须铺满整张玻璃的全部 Voronoi 内缝，绝不留右侧一大半无裂纹就碎。
 */

import type { Look, Skin } from './model';
import { motionOff } from './motion';
import {
  clamp01,
  paperRollState,
  gearRatchetAngle,
  mulberry32,
  voronoiCrackMesh,
  crackSegmentsAt,
  printPressState,
  foldFlapAngle,
} from './ritualCore';

export interface SkinRigRefs {
  mirror?: HTMLElement;
  // paper
  flat?: HTMLElement;
  rollPos?: HTMLElement;
  cylinder?: HTMLElement;
  // glass
  canvas?: HTMLCanvasElement;
  frost?: HTMLElement;
  crackRatio?: () => number;
  // board
  topPivot?: HTMLElement;
  botPivot?: HTMLElement;
  topFront?: HTMLElement;
  topBack?: HTMLElement;
  botFront?: HTMLElement;
  botBack?: HTMLElement;
  topShade?: HTMLElement;
  botShade?: HTMLElement;
  hinge?: HTMLElement;
  leds?: HTMLElement[];
  topAngle?: () => number;
  botAngle?: () => number;
  // vinyl
  disc?: HTMLElement;
  discBaseSize?: number;
  armWrap?: HTMLElement;
  arm?: HTMLElement;
  wave?: HTMLElement;
  waveBars?: HTMLElement[];
  // ink
  inkLayer?: HTMLElement;
  blots?: HTMLElement[];
  softVeil?: HTMLElement;
  brushPath?: SVGPathElement;
  brushSvg?: SVGSVGElement;
  // print
  base?: HTMLElement;
  redLayer?: HTMLElement;
  blueLayer?: HTMLElement;
  rollerBar?: HTMLElement;
  regMarks?: HTMLElement[];
  pressureCells?: HTMLElement[];
}

export interface RigTakeOver {
  host: HTMLElement;
  width: number;
  height: number;
  progress: number;
  origin: [number, number];
  seed: number;
  mesh?: number[][][];
  refs: SkinRigRefs;
  renderHold: (p: number, now?: number) => void;
  dispose: () => void;
}

export interface RigHandle {
  host: HTMLElement;
  width: number;
  height: number;
  progress: () => number;
  setProgress: (p: number) => void;
  cancel: () => void;
  disposeNow: () => void;
  takeOver: () => RigTakeOver;
}

/** 让真实行保留占位但隐藏视觉内容（舞台替身 1:1 原位覆盖） */
export function markSourceHolding(row: HTMLElement, on: boolean): void {
  if (on) row.setAttribute('data-ritual-holding', '1');
  else row.removeAttribute('data-ritual-holding');
}

export function ensureStage(): HTMLElement {
  let stage = document.getElementById('wp-ritual-stage');
  if (!stage) {
    stage = document.createElement('div');
    stage.id = 'wp-ritual-stage';
    stage.setAttribute('aria-hidden', 'true');
    document.body.append(stage);
  }
  return stage;
}

/**
 * 高精度克隆整行：复刻祖先上下文（.wp-panel/.wp-simple/.wp-list）使所有 CSS 后代规则与变量照常生效。
 */
export function cloneRowNode(row: HTMLElement, w?: number, h?: number): HTMLElement {
  const hiddenIdxPaths: number[][] = [];
  const walk = (src: Element, path: number[]) => {
    const children = Array.from(src.children);
    for (let i = 0; i < children.length; i++) {
      const sc = children[i]!;
      const p = [...path, i];
      if (getComputedStyle(sc).display === 'none') hiddenIdxPaths.push(p);
      else walk(sc, p);
    }
  };
  walk(row, []);

  const clone = row.cloneNode(true) as HTMLElement;
  for (const p of hiddenIdxPaths) {
    let target: Element | null = clone;
    for (const idx of p) {
      target = target?.children[idx] ?? null;
      if (!target) break;
    }
    if (target) (target as HTMLElement).style.setProperty('display', 'none', 'important');
  }
  clone.removeAttribute('data-ritual-holding');
  clone.removeAttribute('data-ritual-returning');
  clone.removeAttribute('data-completing');
  clone.removeAttribute('data-todo-id');
  clone.setAttribute('inert', '');
  clone.querySelectorAll('dialog, .wp-postpone').forEach((n) => n.remove());
  clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  clone.querySelectorAll('button, input, a').forEach((n) => {
    (n as HTMLElement).tabIndex = -1;
  });

  const width = w ?? row.getBoundingClientRect().width;
  const height = h ?? row.getBoundingClientRect().height;
  clone.style.cssText = '';
  Object.assign(clone.style, {
    position: 'absolute',
    left: '0px',
    top: '0px',
    width: `${width}px`,
    height: `${height}px`,
    margin: '0px',
    boxSizing: 'border-box',
    pointerEvents: 'none',
  });
  clone.style.setProperty('min-height', '0', 'important');

  // 用 display:contents 复刻祖先链（不产生额外盒子，但保留祖先类与局部 CSS 自定义变量继承）
  let inner: HTMLElement = clone;
  const listEl = row.closest<HTMLElement>('.wp-list');
  if (listEl) {
    const listCtx = document.createElement('div');
    listCtx.className = listEl.className;
    listCtx.style.display = 'contents';
    for (const attr of Array.from(listEl.attributes)) {
      if (attr.name.startsWith('data-')) listCtx.setAttribute(attr.name, attr.value);
    }
    listCtx.append(inner);
    inner = listCtx;
  }
  const panelEl = row.closest<HTMLElement>('.wp-panel, .wp-live-card, .wp-settings-card, .wp-card, .library-root');
  const outer = document.createElement('div');
  outer.className = panelEl ? panelEl.className : 'wp-panel';
  outer.style.display = 'contents';
  if (panelEl) {
    for (const attr of Array.from(panelEl.attributes)) {
      if (attr.name.startsWith('data-') || (attr.name === 'style' && attr.value.includes('--'))) {
        outer.setAttribute(attr.name, attr.value);
      }
    }
  } else {
    // 样片行可能不在 .wp-panel 中，显式继承来源面板文本变量
    const p = row.parentElement;
    if (p) {
      for (const v of ['--wp-text-1', '--wp-text-2', '--wp-text-3', '--wp-tone-danger', '--wp-tone-warn', '--m-ink', '--m-ink-2']) {
        const val = getComputedStyle(p).getPropertyValue(v).trim();
        if (val) outer.style.setProperty(v, val);
      }
    }
  }
  outer.append(inner);
  return outer;
}

/** 镜像承载盒：材质底 + 完整上下文克隆 */
export function makeMirrorBox(row: HTMLElement, w: number, h: number, skin: Skin): HTMLElement {
  const box = document.createElement('div');
  box.className = 'rt-mirror-box';
  Object.assign(box.style, { width: `${w}px`, height: `${h}px` });
  const cs = getComputedStyle(row);
  const rootStyle = getComputedStyle(document.documentElement);
  const accent = rootStyle.getPropertyValue('--sk-accent').trim() || '#8ff5dc';
  box.style.color = cs.color;

  const panelEl = row.closest<HTMLElement>('.wp-panel, .wp-live-card, .wp-panel-body') ?? row.parentElement;
  const panelInkDark = panelEl?.getAttribute('data-glass-ink') === 'dark';
  const inkGlass = panelInkDark || (!panelEl?.hasAttribute('data-glass-ink') && document.documentElement.dataset.pale === 'true');

  if (skin === 'glass') {
    box.style.background = inkGlass
      ? `linear-gradient(135deg, rgba(248,253,255,0.5), rgba(226,242,246,0.44))`
      : `linear-gradient(135deg, rgba(32,82,108,0.56), rgba(16,48,70,0.52))`;
    box.style.boxShadow = `inset 0 0 0 0.5px rgba(220,248,255,0.16)`;
    box.style.borderRadius = '12px';
  } else if (skin === 'paper') {
    box.style.backgroundColor = rootStyle.getPropertyValue('--sk-base').trim() || '#f9f1dc';
    box.style.backgroundImage = `var(--sk-grain)`;
    box.style.border = '1px solid rgba(120,88,42,0.16)';
    box.style.borderRadius = '3px';
    box.style.boxShadow = '0 3px 10px -4px rgba(70,45,18,0.2)';
  } else if (skin === 'ink') {
    box.style.backgroundColor = rootStyle.getPropertyValue('--sk-base').trim() || '#eef1e9';
    box.style.backgroundImage = `var(--sk-grain)`;
    box.style.border = '1px solid rgba(60,85,78,0.14)';
    box.style.borderRadius = '3px';
  } else if (skin === 'board') {
    box.style.background = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)'
      ? cs.backgroundColor
      : `linear-gradient(180deg, #2b3038, #1c1f24)`;
    box.style.borderRadius = '4px';
    box.style.boxShadow = 'inset 0 1px 0 rgba(255,255,255,0.14), 0 3px 8px rgba(0,0,0,0.45)';
  } else if (skin === 'vinyl') {
    box.style.backgroundColor = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)'
      ? cs.backgroundColor
      : rootStyle.getPropertyValue('--sk-base').trim() || '#f3d2bd';
    box.style.borderRadius = cs.borderRadius || '8px';
    box.style.boxShadow = '0 3px 10px -4px rgba(70,24,20,0.2)';
  } else {
    box.style.backgroundColor = rootStyle.getPropertyValue('--sk-base').trim() || '#fff3cc';
    box.style.border = `2px solid ${rootStyle.getPropertyValue('--sk-fg').trim() || '#172a8c'}`;
    box.style.boxShadow = `3px 3px 0 ${accent}`;
    box.style.borderRadius = '0px';
  }

  // 轻量玻璃碎片只需要文本/圆圈投影，不走完整 DOM 克隆时由调用方决定；默认走完整克隆（上下左右一致）
  box.append(cloneRowNode(row, w, h));
  return box;
}

/**
 * 轻量文本快照（供玻璃 N 块碎片使用）：只复制圆圈、标题、副标题、到期时间的纯文本与计算位置，
 * 不克隆 SVG 图标树与按钮组，把 20 块碎片的 DOM 节点数从上千压到百级，显著减少掉帧。
 */
export function makeLightGlassBox(row: HTMLElement, w: number, h: number): HTMLElement {
  const box = document.createElement('div');
  box.className = 'rt-mirror-box';
  const rr = row.getBoundingClientRect();
  Object.assign(box.style, {
    width: `${w}px`,
    height: `${h}px`,
    background: 'linear-gradient(135deg, rgba(38,92,120,0.62), rgba(20,58,82,0.58))',
    boxShadow: 'none',
    borderRadius: '10px',
  });

  const copyLeaf = (sel: string, maxLines: number) => {
    const src = row.querySelector<HTMLElement>(sel);
    if (!src) return;
    const cs = getComputedStyle(src);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const sr = src.getBoundingClientRect();
    if (sr.width < 2 || sr.height < 2) return;
    const text = (src.textContent || '').trim();
    if (!text) return;
    const span = document.createElement('span');
    span.textContent = text;
    Object.assign(span.style, {
      position: 'absolute',
      left: `${(sr.left - rr.left).toFixed(1)}px`,
      top: `${(sr.top - rr.top).toFixed(1)}px`,
      width: `${sr.width.toFixed(1)}px`,
      maxHeight: `${(sr.height * maxLines).toFixed(1)}px`,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      lineHeight: cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      color: cs.color,
      overflow: 'hidden',
      whiteSpace: 'nowrap',
      textOverflow: 'ellipsis',
    });
    box.append(span);
  };
  copyLeaf('.wp-row-title', 2);
  copyLeaf('.wp-row-byline', 1);
  copyLeaf('.wp-due', 1);

  const boxCircle = row.querySelector('.wp-check-box');
  if (boxCircle) {
    const br = boxCircle.getBoundingClientRect();
    const dot = document.createElement('i');
    Object.assign(dot.style, {
      position: 'absolute',
      left: `${(br.left - rr.left + br.width * 0.24).toFixed(1)}px`,
      top: `${(br.top - rr.top + br.height * 0.24).toFixed(1)}px`,
      width: `${(br.width * 0.52).toFixed(1)}px`,
      height: `${(br.height * 0.52).toFixed(1)}px`,
      borderRadius: '50%',
      border: '1.3px solid rgba(235,250,255,0.75)',
      boxSizing: 'border-box',
    });
    box.append(dot);
  }
  return box;
}

/* ==================== 机械翻牌：带正反面 3D 牌片（Hold / Exit / Return 共用） ==================== */

export interface BoardFlapRefs {
  topPivot: HTMLElement;
  botPivot: HTMLElement;
  topFront: HTMLElement;
  topBack: HTMLElement;
  botFront: HTMLElement;
  botBack: HTMLElement;
  topShade: HTMLElement;
  botShade: HTMLElement;
}

export function buildBoardFlapParts(
  source: HTMLElement | null,
  w: number,
  h: number,
  skin: Skin = 'board',
): { box: HTMLElement } & BoardFlapRefs {
  const box = document.createElement('div');
  box.style.cssText = `position:relative;width:${w}px;height:${h}px;`;

  const mkHalf = (isTop: boolean) => {
    const pivot = document.createElement('div');
    Object.assign(pivot.style, {
      position: 'absolute',
      left: '0px',
      top: isTop ? '0px' : `${h / 2}px`,
      width: `${w}px`,
      height: `${h / 2}px`,
      transformOrigin: isTop ? '50% 100%' : '50% 0%',
    });
    const front = document.createElement('div');
    Object.assign(front.style, {
      position: 'absolute',
      inset: '0',
      overflow: 'hidden',
      borderRadius: '4px',
      visibility: 'visible',
    });
    if (source) {
      const inner = makeMirrorBox(source, w, h, skin);
      Object.assign(inner.style, {
        position: 'absolute',
        left: '0px',
        top: isTop ? '0px' : `${-h / 2}px`,
        width: `${w}px`,
        height: `${h}px`,
      });
      front.append(inner);
    } else {
      front.style.background = '#232830';
    }

    // 背面保持正向 DOM（不 rotateX(180deg)、不用 backface-visibility），由 renderBoardAngles 按过 90° 切换 visibility
    const back = document.createElement('div');
    Object.assign(back.style, {
      position: 'absolute',
      inset: '0',
      overflow: 'hidden',
      borderRadius: '4px',
      visibility: 'hidden',
      display: 'flex',
      justifyContent: 'center',
      alignItems: 'center',
      boxSizing: 'border-box',
      background: '#232830',
      boxShadow: 'inset 0 0 0 1px rgba(255,191,59,0.32)',
      color: '#ffbf3b',
      fontFamily: 'var(--wp-font, sans-serif)',
      fontWeight: '700',
      fontSize: isTop ? '16px' : '11.5px',
      letterSpacing: isTop ? '.06em' : '.16em',
      textShadow: '0 0 8px rgba(255,191,59,0.35)',
    });
    back.textContent = isTop ? '✓' : '已归档';

    const shade = document.createElement('div');
    Object.assign(shade.style, {
      position: 'absolute',
      inset: '0',
      borderRadius: '4px',
      background: '#07090c',
      opacity: '0',
      pointerEvents: 'none',
      zIndex: '5',
    });

    pivot.append(front, back, shade);
    return { pivot, front, back, shade };
  };
  const t = mkHalf(true);
  const b = mkHalf(false);
  t.pivot.style.zIndex = '2';
  b.pivot.style.zIndex = '1';
  box.append(t.pivot, b.pivot);
  return {
    box,
    topPivot: t.pivot, topFront: t.front, topBack: t.back, topShade: t.shade,
    botPivot: b.pivot, botFront: b.front, botBack: b.back, botShade: b.shade,
  };
}

/** 六套翻牌 Hold / Exit / Return 共用的角度渲染：折叠显示角 + 正背面切换 + 折页阴影 */
export function renderBoardAngles(refs: Partial<BoardFlapRefs>, topAngle: number, botAngle: number): void {
  const apply = (
    pivot: HTMLElement | undefined,
    front: HTMLElement | undefined,
    back: HTMLElement | undefined,
    shade: HTMLElement | undefined,
    a: number,
    origin: string,
  ) => {
    if (!pivot || !front || !back) return;
    const f = foldFlapAngle(a);
    pivot.style.transformOrigin = origin;
    pivot.style.transform = `perspective(600px) rotateX(${f.deg.toFixed(2)}deg)`;
    front.style.visibility = f.showBack ? 'hidden' : 'visible';
    back.style.visibility = f.showBack ? 'visible' : 'hidden';
    if (shade) {
      const rad = (Math.min(90, Math.abs(f.deg)) * Math.PI) / 180;
      const foldShadow = Math.pow(1 - Math.cos(rad), 1.1) * 0.85;
      shade.style.opacity = foldShadow.toFixed(3);
    }
  };
  apply(refs.topPivot, refs.topFront, refs.topBack, refs.topShade, topAngle, '50% 100%');
  apply(refs.botPivot, refs.botFront, refs.botBack, refs.botShade, botAngle, '50% 0%');
}

/* ==================== 纸卷与黑胶共享几何渲染（供 Exit / Return 对称调用） ==================== */

export function renderPaperRefs(refs: { rollW: number; rollH: number; flat: HTMLElement; rollPos: HTMLElement; cylinder?: HTMLElement }, p: number): void {
  const w = refs.rollW;
  const h = refs.rollH || 46;
  const s = paperRollState(p, w);
  const coverX = s.rollLeft + s.rollWidth * 0.62;
  refs.flat.style.clipPath = `inset(0 0 0 ${((coverX / w) * 100).toFixed(2)}%)`;
  refs.flat.style.zIndex = '1';
  refs.rollPos.style.zIndex = '3';
  refs.rollPos.style.left = `${s.rollLeft.toFixed(2)}px`;
  refs.rollPos.style.width = `${s.rollWidth.toFixed(2)}px`;
  refs.rollPos.style.opacity = p <= 0.001 ? '0' : '1';
  refs.rollPos.style.top = `${(-2 - p * 2.5).toFixed(2)}px`;
  refs.rollPos.style.height = `${(h + 4 + p * 5).toFixed(2)}px`;
  if (refs.cylinder) {
    refs.cylinder.style.setProperty('--paper-spin', `${s.spinDeg.toFixed(1)}deg`);
    refs.cylinder.style.backgroundPosition = `${(-p * 190).toFixed(1)}px 0px, 0px 0px`;
  }
}

export function drawVinylDiscDisc(disc: HTMLElement, size: number, labelColor: string): void {
  Object.assign(disc.style, {
    width: `${size}px`,
    height: `${size}px`,
    borderRadius: '50%',
    background: `radial-gradient(circle, #d8d0c8 0 4%, ${labelColor} 4.5% 30%, #140f12 31% 100%), repeating-radial-gradient(circle, #1a1418 0 1.2px, #2d2429 1.4px 2.6px)`,
    boxShadow: '0 6px 16px -4px rgba(30, 10, 10, 0.38), inset 0 0 0 1px rgba(255,255,255,0.08)',
    boxSizing: 'border-box',
  });
  disc.classList.add('rt-vinyl-disc-art');
}

/* ==================== 六套蓄力渲染器（内部 DOM 保留在 RigTakeOver.refs 中供离场续用） ==================== */

interface BuiltRig {
  refs: SkinRigRefs;
  render: (p: number, now: number) => void;
}

function buildPaperRig(host: HTMLElement, row: HTMLElement, w: number, h: number): BuiltRig {
  const flat = makeMirrorBox(row, w, h, 'paper');
  flat.classList.add('rt-paper-flat');
  const rollPos = document.createElement('div');
  rollPos.className = 'rt-paper-roll-pos';
  const cylinder = document.createElement('div');
  cylinder.className = 'rt-paper-cylinder';
  const endFace = document.createElement('i');
  endFace.className = 'rt-paper-end';
  cylinder.append(endFace);
  rollPos.append(cylinder);
  host.append(flat, rollPos);

  const refs: SkinRigRefs = { mirror: flat, flat, rollPos, cylinder };
  return {
    refs,
    render: (p) => {
      renderPaperRefs({ rollW: w, rollH: h, flat, rollPos, cylinder }, p);
    },
  };
}

function buildGlassRig(
  host: HTMLElement,
  row: HTMLElement,
  w: number,
  h: number,
  origin: [number, number],
  mesh: number[][][],
): BuiltRig {
  const mirror = makeMirrorBox(row, w, h, 'glass');
  const frost = document.createElement('div');
  Object.assign(frost.style, {
    position: 'absolute',
    inset: '0',
    borderRadius: '12px',
    background: 'linear-gradient(135deg, rgba(235,252,255,0.22), rgba(180,232,250,0.1) 55%, rgba(235,252,255,0.18))',
    opacity: '0',
    zIndex: '3',
    pointerEvents: 'none',
  });
  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.className = 'rt-glass-crack-canvas';
  canvas.style.zIndex = '4';
  canvas.style.borderRadius = '12px';
  host.append(mirror, frost, canvas);
  const ctx = canvas.getContext('2d')!;

  const draw = (p: number) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { ratio, segments, coverage } = crackSegmentsAt(mesh, origin, w, h, p);
    canvas.dataset.crackRatio = ratio.toFixed(3);
    canvas.dataset.crackCoverage = coverage.toFixed(3);
    if (ratio <= 0.01) return;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const pass of [0, 1] as const) {
      ctx.beginPath();
      for (const s of segments) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      if (pass === 0) {
        ctx.strokeStyle = `rgba(6, 28, 48, ${0.52 * Math.min(1, ratio * 1.6)})`;
        ctx.lineWidth = 2;
      } else {
        ctx.strokeStyle = `rgba(248, 254, 255, ${0.96 * Math.min(1, ratio * 2)})`;
        ctx.lineWidth = 1.05;
      }
      ctx.stroke();
    }

    // 触点处冰蓝微光
    const glowR = 20 - ratio * 6;
    const g = ctx.createRadialGradient(origin[0], origin[1], 0, origin[0], origin[1], glowR);
    g.addColorStop(0, `rgba(220, 250, 255, ${0.3 * ratio})`);
    g.addColorStop(1, 'rgba(220, 250, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(origin[0], origin[1], glowR, 0, Math.PI * 2);
    ctx.fill();
  };

  return {
    refs: { mirror, frost, canvas, crackRatio: () => parseFloat(canvas.dataset.crackRatio || '0') },
    render: (p, now) => {
      draw(p);
      frost.style.opacity = (p * 0.85).toFixed(3);
      if (p > 0.68) {
        const amp = (p - 0.68) * 2.2;
        mirror.style.transform = `translate3d(${(Math.sin(now * 0.085) * amp).toFixed(2)}px, ${(Math.cos(now * 0.11) * amp * 0.6).toFixed(2)}px, 0)`;
      } else {
        mirror.style.transform = 'none';
      }
      mirror.style.boxShadow = `inset 0 0 ${(p * 20).toFixed(0)}px rgba(195, 245, 255, ${(p * 0.22).toFixed(3)}), inset 0 0 0 0.8px rgba(235,252,255,${(0.16 + p * 0.24).toFixed(3)})`;
    },
  };
}

function buildBoardRig(host: HTMLElement, row: HTMLElement, w: number, h: number): BuiltRig {
  const parts = buildBoardFlapParts(row, w, h, 'board');
  const hinge = document.createElement('div');
  hinge.className = 'rt-board-hinge';
  hinge.style.zIndex = '6';
  const leds = document.createElement('div');
  leds.className = 'rt-board-leds';
  leds.style.zIndex = '7';
  const cells: HTMLElement[] = [];
  for (let i = 0; i < 8; i++) {
    const c = document.createElement('i');
    leds.append(c);
    cells.push(c);
  }
  host.append(parts.box, hinge, leds);
  host.style.perspective = '560px';

  let lastStep = 0;
  let curTop = 0;
  let curBot = 0;
  const refs: SkinRigRefs = {
    topPivot: parts.topPivot,
    botPivot: parts.botPivot,
    topFront: parts.topFront,
    topBack: parts.topBack,
    botFront: parts.botFront,
    botBack: parts.botBack,
    topShade: parts.topShade,
    botShade: parts.botShade,
    hinge,
    leds: cells,
    topAngle: () => curTop,
    botAngle: () => curBot,
  };
  return {
    refs,
    render: (p) => {
      // 蓄力预翻到 -52°（比旧 -26° 更有张力但仍保持可读，未到 90° 翻面）
      const angle = gearRatchetAngle(p, 8, -52);
      curTop = angle;
      curBot = p * 8;
      renderBoardAngles(refs, curTop, curBot);
      const lit = Math.min(8, Math.floor(p * 8 + 0.001));
      cells.forEach((c, i) => c.classList.toggle('is-lit', i < lit));
      const seamH = 1.5 + p * 3.2;
      hinge.style.height = `${seamH.toFixed(1)}px`;
      hinge.style.top = `calc(50% - ${(seamH / 2 + p * 1.5).toFixed(1)}px)`;
      hinge.style.opacity = `${(0.45 + p * 0.55).toFixed(2)}`;
      hinge.style.boxShadow = `0 0 ${(2 + p * 16).toFixed(0)}px rgba(255, 191, 59, ${(0.25 + p * 0.7).toFixed(2)})`;
      hinge.style.backgroundColor = p > 0.02 ? `rgba(255, 191, 59, ${(0.4 + p * 0.55).toFixed(2)})` : 'rgba(20,22,26,0.5)';
      leds.style.opacity = `${Math.min(1, p * 3).toFixed(2)}`;
      if (lit !== lastStep && lit > lastStep) {
        host.animate(
          [{ transform: 'translateX(-1.2px)' }, { transform: 'translateX(1px)' }, { transform: 'translateX(0)' }],
          { duration: 60 },
        );
      }
      lastStep = lit;
    },
  };
}

function buildVinylRig(host: HTMLElement, row: HTMLElement, w: number, h: number): BuiltRig {
  const mirror = makeMirrorBox(row, w, h, 'vinyl');
  mirror.style.zIndex = '1';
  const labelColor = getComputedStyle(document.documentElement).getPropertyValue('--v-ink').trim() || '#9a2b23';
  const discSize = Math.round(h * 0.78);

  const disc = document.createElement('div');
  disc.className = 'rt-vinyl-mini-disc';
  drawVinylDiscDisc(disc, discSize, labelColor);
  disc.style.zIndex = '5';
  Object.assign(disc.style, {
    position: 'absolute',
    left: '7px',
    top: `${((h - discSize) / 2).toFixed(1)}px`,
  });

  const armWrap = document.createElement('div');
  armWrap.className = 'rt-vinyl-arm-wrap';
  armWrap.style.zIndex = '6';
  Object.assign(armWrap.style, {
    position: 'absolute',
    right: '14px',
    top: '3px',
    width: '10px',
    height: '10px',
  });
  const arm = document.createElement('div');
  arm.className = 'rt-vinyl-arm';
  armWrap.append(arm);

  const wave = document.createElement('div');
  wave.className = 'rt-vinyl-wave';
  wave.style.zIndex = '4';
  const bars: HTMLElement[] = [];
  for (let i = 0; i < 16; i++) {
    const b = document.createElement('i');
    b.style.backgroundColor = labelColor;
    wave.append(b);
    bars.push(b);
  }
  host.append(mirror, wave, disc, armWrap);

  const refs: SkinRigRefs = { mirror, disc, discBaseSize: discSize, armWrap, arm, wave, waveBars: bars };
  return {
    refs,
    render: (p) => {
      mirror.style.opacity = `${(1 - p * 0.38).toFixed(3)}`;
      const angle = p * p * 520;
      const sc = 0.9 + p * 0.1;
      disc.dataset.spinDeg = angle.toFixed(1);
      disc.style.transform = `rotate(${angle.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
      disc.style.opacity = `${Math.min(1, 0.22 + p * 1.6).toFixed(3)}`;
      arm.style.transform = `rotate(${(-40 + p * 38).toFixed(1)}deg)`;
      arm.style.opacity = `${Math.min(1, 0.28 + p * 1.8).toFixed(3)}`;
      armWrap.style.opacity = `${Math.min(1, 0.28 + p * 1.8).toFixed(3)}`;
      bars.forEach((b, i) => {
        const bh = 2 + Math.abs(Math.sin(p * 26 + i * 0.72)) * (3 + p * 15);
        b.style.height = `${bh.toFixed(1)}px`;
        b.style.opacity = `${(0.16 + p * 0.72).toFixed(3)}`;
      });
      wave.style.opacity = `${Math.min(1, p * 2.4).toFixed(2)}`;
    },
  };
}

function buildInkRig(host: HTMLElement, row: HTMLElement, w: number, h: number, origin: [number, number]): BuiltRig {
  const mirror = makeMirrorBox(row, w, h, 'ink');
  mirror.style.zIndex = '1';
  const inkLayer = document.createElement('div');
  inkLayer.className = 'rt-ink-blots';
  inkLayer.style.zIndex = '2';
  const centers = [
    origin,
    [w * 0.29, h * 0.48],
    [w * 0.51, h * 0.54],
    [w * 0.73, h * 0.46],
    [w * 0.92, h * 0.52],
  ] as [number, number][];
  const blots = centers.map(([cx, cy], i) => {
    const b = document.createElement('i');
    b.style.left = `${cx}px`;
    b.style.top = `${cy}px`;
    b.style.borderRadius = `${38 + i * 7}% ${58 - i * 4}% ${46 + i * 3}% ${62 - i * 5}% / ${54 - i * 3}% ${48 + i * 4}% ${58 - i * 2}% ${46 + i * 6}%`;
    inkLayer.append(b);
    return b;
  });

  // 宣纸柔雾层：墨韵浓时把下方字轻轻化开，避免浓墨与黑字打架
  const softVeil = document.createElement('div');
  Object.assign(softVeil.style, {
    position: 'absolute',
    inset: '0',
    background: 'linear-gradient(90deg, rgba(238,242,234,0.42), rgba(236,240,232,0.56), rgba(238,242,234,0.45))',
    opacity: '0',
    zIndex: '3',
    pointerEvents: 'none',
  });

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'rt-ink-brush-svg');
  svg.style.zIndex = '4';
  const path = document.createElementNS(svgNS, 'path');
  const y0 = h * 0.64;
  const d = `M ${origin[0].toFixed(1)} ${y0.toFixed(1)} C ${(w * 0.3).toFixed(1)} ${(y0 - 7).toFixed(1)}, ${(w * 0.55).toFixed(1)} ${(y0 + 6).toFixed(1)}, ${(w * 0.92).toFixed(1)} ${(y0 - 3).toFixed(1)}`;
  path.setAttribute('d', d);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke-linecap', 'round');
  svg.append(path);
  host.append(mirror, inkLayer, softVeil, svg);

  const len = w * 0.9;
  path.style.strokeDasharray = `${len}`;
  const refs: SkinRigRefs = { mirror, inkLayer, blots, softVeil, brushPath: path, brushSvg: svg as unknown as SVGSVGElement };
  return {
    refs,
    render: (p) => {
      blots.forEach((b, i) => {
        const localP = clamp01((p - i * 0.05) / (1 - i * 0.05));
        // p=1 时五团浓墨相互交叠浸透整行（单团宽约 0.42*w≈150px、高约 66px，实心墨核覆盖整行）
        const size = w * (0.2 + localP * 0.22) * (i === 0 ? 1.06 : 1);
        b.style.width = `${size.toFixed(1)}px`;
        b.style.height = `${(size * 0.48).toFixed(1)}px`;
        b.style.opacity = `${(localP * 0.78).toFixed(3)}`;
        b.style.transform = `translate(-50%, -50%) scale(${(0.5 + localP * 0.5).toFixed(3)}) rotate(${i * 24 + localP * 16}deg)`;
      });
      path.style.strokeDashoffset = `${(len * (1 - clamp01(p * 1.05))).toFixed(1)}`;
      path.style.opacity = `${(Math.min(1, p * 1.8) * 0.48).toFixed(3)}`;
      path.style.strokeWidth = `${(2 + p * 1.4).toFixed(2)}px`;
      softVeil.style.opacity = `${(p * 0.3).toFixed(3)}`;
    },
  };
}

export function makePrintPlate(row: HTMLElement, w: number, h: number, color: string): HTMLElement {
  const p = makeMirrorBox(row, w, h, 'print');
  Object.assign(p.style, {
    position: 'absolute',
    left: '0px',
    top: '0px',
    background: 'transparent',
    boxShadow: 'none',
    border: '0',
    color,
  });
  p.querySelectorAll('*').forEach((el) => {
    (el as HTMLElement).style.setProperty('color', color, 'important');
    (el as HTMLElement).style.setProperty('background', 'transparent', 'important');
    (el as HTMLElement).style.setProperty('border-color', 'transparent', 'important');
    (el as HTMLElement).style.setProperty('box-shadow', 'none', 'important');
    (el as HTMLElement).style.setProperty('text-shadow', 'none', 'important');
  });
  return p;
}

function buildPrintRig(host: HTMLElement, row: HTMLElement, w: number, h: number): BuiltRig {
  const base = makeMirrorBox(row, w, h, 'print');
  base.style.zIndex = '1';
  const redLayer = makePrintPlate(row, w, h, '#ee4729');
  redLayer.classList.add('rt-print-plate');
  redLayer.style.zIndex = '2';
  const blueLayer = makePrintPlate(row, w, h, '#172a8c');
  blueLayer.classList.add('rt-print-plate');
  blueLayer.style.zIndex = '3';
  // 让蓝版压在红版上方但同色系混合自然
  redLayer.style.mixBlendMode = 'multiply';
  blueLayer.style.mixBlendMode = 'multiply';

  // 印刷滚筒条：随蓄力从左向右压过整行（看得见的「覆盖进度」）
  const rollerBar = document.createElement('div');
  Object.assign(rollerBar.style, {
    position: 'absolute',
    left: '0px',
    top: '-3px',
    width: '20px',
    height: `${h + 6}px`,
    borderRadius: '4px',
    background: 'linear-gradient(90deg, rgba(23,42,140,0.35), rgba(255,243,204,0.85) 45%, rgba(238,71,41,0.38))',
    boxShadow: '0 2px 8px rgba(23,42,140,0.25)',
    opacity: '0',
    zIndex: '6',
  });

  const regMarks = [
    [18, 14],
    [w - 18, 14],
    [18, h - 14],
    [w - 18, h - 14],
  ].map(([mx, my]) => {
    const m = document.createElement('i');
    m.className = 'rt-print-reg';
    m.style.left = `${mx}px`;
    m.style.top = `${my}px`;
    return m;
  });

  const bar = document.createElement('div');
  bar.className = 'rt-print-inkbar';
  bar.style.zIndex = '7';
  const cells: HTMLElement[] = [];
  for (let i = 0; i < 8; i++) {
    const c = document.createElement('i');
    bar.append(c);
    cells.push(c);
  }
  host.append(base, redLayer, blueLayer, ...regMarks, bar, rollerBar);

  const refs: SkinRigRefs = {
    mirror: base, base, redLayer, blueLayer, rollerBar, regMarks, pressureCells: cells,
  };
  return {
    refs,
    render: (p) => {
      // 蓄力强度递增：油墨套色压力越来越大（printPressState 纯函数，取消 p→0 归零复原）
      const ps = printPressState(p);
      const sep = ps.sep;
      redLayer.style.transform = `translate(${(sep * 0.85).toFixed(2)}px, ${(sep * 0.45).toFixed(2)}px)`;
      blueLayer.style.transform = `translate(${(-sep * 0.85).toFixed(2)}px, ${(-sep * 0.45).toFixed(2)}px)`;
      const alpha = ps.alpha;
      redLayer.style.opacity = p <= 0.002 ? '0' : alpha.toFixed(3);
      blueLayer.style.opacity = p <= 0.002 ? '0' : alpha.toFixed(3);
      base.style.opacity = '1';
      regMarks.forEach((m, i) => {
        m.style.opacity = `${Math.min(0.85, p * 1.8).toFixed(2)}`;
        m.style.transform = `translate(-50%, -50%) rotate(${(p * 45 * (i % 2 ? 1 : -1)).toFixed(1)}deg)`;
      });
      const lit = Math.floor(p * 8 + 0.001);
      cells.forEach((c, i) => c.classList.toggle('is-lit', i < lit));
      rollerBar.style.opacity = p <= 0.005 ? '0' : '0.92';
      rollerBar.style.left = `${(-18 + p * (w - 2)).toFixed(1)}px`;
    },
  };
}

/** 生成一枚独立纸卷（归来时从远方飞回到行尾纸筒落点） */
export function buildLoosePaperRoll(h: number): { wrap: HTMLElement; setProgress: (p: number) => void } {
  const wrap = document.createElement('div');
  wrap.className = 'rt-loose-roll-wrap';
  const cylinder = document.createElement('div');
  cylinder.className = 'rt-paper-cylinder';
  const endFace = document.createElement('i');
  endFace.className = 'rt-paper-end';
  cylinder.append(endFace);
  wrap.append(cylinder);
  return {
    wrap,
    setProgress: (p) => {
      const rw = 14 + p * 24;
      wrap.style.width = `${rw.toFixed(1)}px`;
      wrap.style.height = `${(h + 6).toFixed(1)}px`;
    },
  };
}

/* ==================== 对外启动函数 ==================== */

/** 追踪每行当前占用中的 Rig，防止重按/取消中再按时两套替身叠在一起 */
const activeRowRigs = new WeakMap<HTMLElement, RigHandle>();

export function startHoldRig(
  row: HTMLElement,
  skin: Skin,
  _look: Look,
  holdMs: number,
  swipe = false,
): RigHandle | null {
  if (motionOff() || !row.isConnected) return null;
  const prev = activeRowRigs.get(row);
  if (prev) prev.disposeNow();

  const r = row.getBoundingClientRect();
  if (r.width < 20 || r.height < 12) return null;
  const w = r.width;
  const h = r.height;
  const cb = row.querySelector('.wp-check-box')?.getBoundingClientRect();
  const origin: [number, number] = cb && cb.width > 0
    ? [Math.max(8, Math.min(w - 8, cb.left + cb.width / 2 - r.left)), Math.max(6, Math.min(h - 6, cb.top + cb.height / 2 - r.top))]
    : [Math.min(w - 8, w * 0.07), h / 2];

  const seed = (Math.floor(performance.now() * 997) ^ (w * 31) ^ Math.floor(Math.random() * 0xffff)) >>> 0;
  const holdMesh = skin === 'glass' ? voronoiCrackMesh(w, h, origin, mulberry32(seed)) : undefined;

  const host = document.createElement('div');
  host.className = `rt-hold-host rt-skin-${skin}`;
  Object.assign(host.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${w}px`,
    height: `${h}px`,
  });

  let built: BuiltRig;
  if (skin === 'paper') built = buildPaperRig(host, row, w, h);
  else if (skin === 'glass') built = buildGlassRig(host, row, w, h, origin, holdMesh!);
  else if (skin === 'board') built = buildBoardRig(host, row, w, h);
  else if (skin === 'vinyl') built = buildVinylRig(host, row, w, h);
  else if (skin === 'ink') built = buildInkRig(host, row, w, h, origin);
  else built = buildPrintRig(host, row, w, h);

  ensureStage().append(host);
  markSourceHolding(row, true);

  let cur = 0;
  let mode: 'run' | 'cancel' | 'done' = 'run';
  let raf = 0;
  const t0 = performance.now();
  built.render(0, t0);

  const handle: RigHandle = {
    host,
    width: w,
    height: h,
    progress: () => cur,
    setProgress: (p) => {
      if (mode !== 'run') return;
      cur = clamp01(p);
      built.render(cur, performance.now());
    },
    cancel: () => {
      if (mode !== 'run') return;
      mode = 'cancel';
      cancelAnimationFrame(raf);
      const startP = cur;
      const startAt = performance.now();
      const duration = 290;
      const backTick = (now: number) => {
        if (mode !== 'cancel') return;
        if (!host.isConnected || !row.isConnected) {
          cleanup();
          return;
        }
        const t = clamp01((now - startAt) / duration);
        // 弹性回退（末段极轻微过冲<3%，不引起反向跳变）
        const eased = t < 1 ? 1 - Math.pow(1 - t, 3) * Math.cos(t * 2.6) : 1;
        cur = Math.max(0, startP * (1 - Math.min(1.03, eased)));
        built.render(cur, now);
        if (t < 1) raf = requestAnimationFrame(backTick);
        else cleanup();
      };
      raf = requestAnimationFrame(backTick);
    },
    disposeNow: () => {
      cleanup();
    },
    takeOver: () => {
      if (mode !== 'done') {
        mode = 'done';
        cancelAnimationFrame(raf);
      }
      if (activeRowRigs.get(row) === handle) activeRowRigs.delete(row);
      return {
        host,
        width: w,
        height: h,
        progress: cur,
        origin,
        seed,
        mesh: holdMesh,
        refs: built.refs,
        renderHold: (p: number, now?: number) => built.render(p, now ?? performance.now()),
        dispose: () => {
          markSourceHolding(row, false);
          host.remove();
        },
      };
    },
  };

  function cleanup() {
    mode = 'done';
    cancelAnimationFrame(raf);
    if (activeRowRigs.get(row) === handle) {
      activeRowRigs.delete(row);
      markSourceHolding(row, false);
    }
    host.remove();
  }

  activeRowRigs.set(row, handle);

  const tick = (now: number) => {
    if (mode !== 'run') return;
    if (!row.isConnected) {
      cleanup();
      return;
    }
    cur = swipe ? cur : clamp01((now - t0) / Math.max(120, holdMs));
    built.render(cur, now);
    raf = requestAnimationFrame(tick);
  };
  if (!swipe) raf = requestAnimationFrame(tick);
  return handle;
}
