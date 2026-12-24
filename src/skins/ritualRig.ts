/**
 * 长按实时蓄力装置（HoldRig）：按下时长按进度 0→1 实时驱动当前行的物理变化，
 * 松手取消时用弹性曲线把进度平滑退回 0（摊开 / 平复 / 抬针 / 展平）；
 * 完成时把已经处于 progress 状态的舞台元素直接交给 Exit 仪式继续飞走（零跳帧衔接）。
 *
 * 每个皮肤的 render(p) 是纯状态渲染函数，同时被 Exit 和 Return 复用。
 */

import type { Look, Skin } from './model';
import { motionOff } from './motion';
import {
  clamp01,
  paperRollState,
  gearRatchetAngle,
  mulberry32,
  voronoiCrackMesh,
  interiorEdges,
} from './ritualCore';

export interface RigTakeOver {
  host: HTMLElement;
  progress: number;
  mesh?: number[][][];
  origin: [number, number];
  seed: number;
}

export interface RigHandle {
  host: HTMLElement;
  width: number;
  height: number;
  /** 当前实时进度 0..1 */
  progress: () => number;
  /** 外部直接设定进度（横划手势用） */
  setProgress: (p: number) => void;
  /** 取消长按：平滑回滚到 0 后移除舞台并恢复真实行 */
  cancel: () => void;
  /** 长按达标：停止计时与 RAF，保留舞台交给 Exit 仪式接管 */
  takeOver: () => RigTakeOver;
}

/** 让真实行保留占位但隐藏内容与背景（舞台替身 1:1 盖在上面） */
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

/** 高精度克隆整行作为舞台替身（删除内部 dialog 防重复与焦点泄漏） */
export function cloneRowNode(row: HTMLElement): HTMLElement {
  // 先收集原行中因 CSS 隐藏的元素路径索引，克隆后同步强制 display:none，
  // 避免替身脱离 .wp-simple 父容器后隐藏的副标题/按钮组复活撑破行高
  const hiddenIdxPaths: number[][] = [];
  const walk = (src: Element, dst: Element, path: number[]) => {
    const children = Array.from(src.children);
    for (let i = 0; i < children.length; i++) {
      const sc = children[i]!;
      const p = [...path, i];
      if (getComputedStyle(sc).display === 'none') hiddenIdxPaths.push(p);
      else walk(sc, dst.children[i] || dst, p);
    }
  };
  walk(row, row, []);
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
  clone.style.cssText += ';position:absolute;left:0;top:0;width:100%;height:100%;margin:0;pointer-events:none;';
  clone.querySelectorAll('dialog, .wp-postpone').forEach((n) => n.remove());
  clone.querySelectorAll('button, input, a').forEach((n) => {
    (n as HTMLElement).tabIndex = -1;
  });
  return clone;
}

/** 镜像承载盒：若行本身背景透明（玻璃），垫一层与玻璃协调的材质底，使碎片有实体感 */
export function makeMirrorBox(row: HTMLElement, w: number, h: number, skin: Skin): HTMLElement {
  const box = document.createElement('div');
  box.className = 'rt-mirror-box';
  Object.assign(box.style, { width: `${w}px`, height: `${h}px` });
  const cs = getComputedStyle(row);
  const rootStyle = getComputedStyle(document.documentElement);
  const accent = rootStyle.getPropertyValue('--sk-accent').trim() || '#8ff5dc';
  // 同步原面板局部 CSS 颜色变量，避免替身挂到 body 后文字色丢失（白底白字）
  const panelEl = row.closest<HTMLElement>('.wp-panel, .wp-live-card, .wp-panel-body') ?? row.parentElement;
  if (panelEl) {
    for (const v of [
      '--wp-text-1', '--wp-text-2', '--wp-text-3', '--wp-tone-danger', '--wp-tone-warn',
      '--m-ink', '--m-ink-2', '--m-ink-3', '--m-seg-ink',
    ]) {
      const val = getComputedStyle(panelEl).getPropertyValue(v).trim();
      if (val) box.style.setProperty(v, val);
    }
  }
  const panelInkDark = panelEl?.getAttribute('data-glass-ink') === 'dark';
  const inkGlass = panelInkDark || (!panelEl?.hasAttribute('data-glass-ink') && document.documentElement.dataset.pale === 'true');

  if (skin === 'glass') {
    box.style.background = inkGlass
      ? `linear-gradient(135deg, rgba(248,253,255,0.42), rgba(226,242,246,0.36))`
      : `linear-gradient(135deg, rgba(30,76,98,0.34), rgba(14,42,60,0.3))`;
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
    // print
    box.style.backgroundColor = rootStyle.getPropertyValue('--sk-base').trim() || '#fff3cc';
    box.style.border = `2px solid ${cs.getPropertyValue('--sk-fg') || '#172a8c'}`;
    box.style.boxShadow = `3px 3px 0 ${accent}`;
    box.style.borderRadius = '0px';
  }
  box.append(cloneRowNode(row));
  return box;
}

/* ==================== 六套蓄力渲染器 ==================== */

interface RigParts {
  render: (p: number, now: number) => void;
  cancelExtra?: () => void;
}

function buildPaperRig(host: HTMLElement, row: HTMLElement, w: number, h: number): RigParts {
  // 纸背底层（已卷起区域露出的背面浅米色）
  const back = document.createElement('div');
  back.className = 'rt-paper-back';
  // 正面平纸（未卷起的右侧部分）
  const flat = makeMirrorBox(row, w, h, 'paper');
  flat.classList.add('rt-paper-flat');
  // 纸卷圆筒（外层定位，内层圆柱材质 + 右端同心纸圈截面）
  const rollPos = document.createElement('div');
  rollPos.className = 'rt-paper-roll-pos';
  const cylinder = document.createElement('div');
  cylinder.className = 'rt-paper-cylinder';
  const endFace = document.createElement('i');
  endFace.className = 'rt-paper-end';
  cylinder.append(endFace);
  rollPos.append(cylinder);
  host.append(back, flat, rollPos);

  return {
    render: (p) => {
      const s = paperRollState(p, w);
      const coverX = s.rollLeft + s.rollWidth * 0.42;
      back.style.opacity = '0';
      flat.style.clipPath = `inset(0 0 0 ${((coverX / w) * 100).toFixed(2)}%)`;
      rollPos.style.left = `${s.rollLeft.toFixed(2)}px`;
      rollPos.style.width = `${s.rollWidth.toFixed(2)}px`;
      rollPos.style.opacity = p <= 0.001 ? '0' : '1';
      cylinder.style.setProperty('--paper-spin', `${s.spinDeg.toFixed(1)}deg`);
      // 卷筒微微变厚撑开上下纸边
      rollPos.style.top = `${(-2 - p * 2.5).toFixed(2)}px`;
      rollPos.style.height = `${(h + 4 + p * 5).toFixed(2)}px`;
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
  holdMs: number,
): RigParts {
  const mirror = makeMirrorBox(row, w, h, 'glass');
  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.className = 'rt-glass-crack-canvas';
  host.append(mirror, canvas);
  const ctx = canvas.getContext('2d')!;

  // 真玻璃冰花：只画撞击点局部内部裂缝（去重线段 + 排除外框），随蓄力从触点向外小范围晕开，绝不横贯整行
  const edges = interiorEdges(mesh, w, h).map(([a, b]) => {
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const dist = Math.hypot(mx - origin[0], my - origin[1]);
    const startT = Math.min(0.85, Math.max(0, (dist - 14) / 95));
    return { a, b, dist, startT };
  });

  const draw = (p: number) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (p <= 0.02) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const reach = 24 + p * Math.min(92, w * 0.25);

    for (const pass of [0, 1] as const) {
      ctx.beginPath();
      for (const s of edges) {
        if (s.dist > reach) continue;
        const local = Math.min(1, (p - s.startT) / 0.22);
        if (local <= 0) continue;
        const ex = s.a[0] + (s.b[0] - s.a[0]) * local;
        const ey = s.a[1] + (s.b[1] - s.a[1]) * local;
        ctx.moveTo(s.a[0], s.a[1]);
        ctx.lineTo(ex, ey);
      }
      if (pass === 0) {
        ctx.strokeStyle = `rgba(6, 26, 44, ${0.32 * p})`;
        ctx.lineWidth = 1.5;
      } else {
        ctx.strokeStyle = `rgba(240, 253, 255, ${0.86 * Math.min(1, p * 2)})`;
        ctx.lineWidth = 0.75;
      }
      ctx.stroke();
    }

    // 指尖撞击处一点柔和冰蓝微光，不画大圆环
    const glowR = 18 - p * 6;
    const g = ctx.createRadialGradient(origin[0], origin[1], 0, origin[0], origin[1], glowR);
    g.addColorStop(0, `rgba(220, 250, 255, ${0.28 * p})`);
    g.addColorStop(1, 'rgba(220, 250, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(origin[0], origin[1], glowR, 0, Math.PI * 2);
    ctx.fill();
    void holdMs;
  };

  return {
    render: (p, now) => {
      draw(p);
      // 承压微颤（进度 >0.7 时玻璃受力微颤）
      if (p > 0.7) {
        const amp = (p - 0.7) * 2.2;
        const dx = Math.sin(now * 0.085) * amp;
        const dy = Math.cos(now * 0.11) * amp * 0.6;
        mirror.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
      } else {
        mirror.style.transform = 'none';
      }
      mirror.style.boxShadow = `inset 0 0 ${(p * 18).toFixed(0)}px rgba(180, 240, 255, ${(p * 0.16).toFixed(3)})`;
    },
  };
}

function buildBoardRig(host: HTMLElement, row: HTMLElement, w: number, h: number): RigParts {
  const topHalf = document.createElement('div');
  topHalf.className = 'rt-board-half rt-board-top';
  const topInner = makeMirrorBox(row, w, h, 'board');
  topHalf.append(topInner);

  const botHalf = document.createElement('div');
  botHalf.className = 'rt-board-half rt-board-bot';
  const botInner = makeMirrorBox(row, w, h, 'board');
  botInner.style.top = `${-h / 2}px`;
  botHalf.append(botInner);

  const hinge = document.createElement('div');
  hinge.className = 'rt-board-hinge';

  const leds = document.createElement('div');
  leds.className = 'rt-board-leds';
  const cells: HTMLElement[] = [];
  for (let i = 0; i < 8; i++) {
    const c = document.createElement('i');
    leds.append(c);
    cells.push(c);
  }
  host.append(topHalf, botHalf, hinge, leds);
  host.style.perspective = '520px';

  let lastStep = 0;
  return {
    render: (p) => {
      const angle = gearRatchetAngle(p, 8, -26);
      topHalf.style.transform = `translateY(${(-p * 4.5).toFixed(2)}px) rotateX(${angle.toFixed(1)}deg)`;
      botHalf.style.transform = `rotateX(${(-angle * 0.16).toFixed(1)}deg)`;
      const lit = Math.min(8, Math.floor(p * 8 + 0.001));
      cells.forEach((c, i) => c.classList.toggle('is-lit', i < lit));
      // 中缝蓄力张开透出琥珀光缝（阶梯式步进）
      const seamH = 2 + lit * 0.85;
      hinge.style.height = `${seamH.toFixed(1)}px`;
      hinge.style.top = `calc(50% - ${(seamH / 2 + p * 4).toFixed(1)}px)`;
      hinge.style.boxShadow = `0 0 ${(3 + p * 14).toFixed(0)}px rgba(255, 191, 59, ${(0.3 + p * 0.65).toFixed(2)})`;
      hinge.style.backgroundColor = p > 0.02 ? `rgba(255, 191, 59, ${(0.45 + p * 0.5).toFixed(2)})` : '';
      if (lit !== lastStep && lit > lastStep) {
        host.animate(
          [{ transform: 'translateX(-1.4px)' }, { transform: 'translateX(1.2px)' }, { transform: 'translateX(0)' }],
          { duration: 75 },
        );
      }
      lastStep = lit;
    },
  };
}

export function drawVinylDiscDisc(disc: HTMLElement, size: number, labelColor: string): void {
  Object.assign(disc.style, {
    width: `${size}px`,
    height: `${size}px`,
    borderRadius: '50%',
    background: `radial-gradient(circle, #d8d0c8 0 4%, ${labelColor} 4.5% 30%, #140f12 31% 100%), repeating-radial-gradient(circle, #1a1418 0 1.2px, #2d2429 1.4px 2.6px)`,
    boxShadow: '0 6px 16px -4px rgba(30, 10, 10, 0.38), inset 0 0 0 1px rgba(255,255,255,0.08)',
  });
  disc.classList.add('rt-vinyl-disc-art');
}

function buildVinylRig(host: HTMLElement, row: HTMLElement, w: number, h: number): RigParts {
  const mirror = makeMirrorBox(row, w, h, 'vinyl');
  const labelColor = getComputedStyle(document.documentElement).getPropertyValue('--v-ink').trim() || '#9a2b23';

  // 左侧旋转迷你唱片
  const discSize = h * 0.72;
  const disc = document.createElement('div');
  disc.className = 'rt-vinyl-mini-disc';
  drawVinylDiscDisc(disc, discSize, labelColor);
  Object.assign(disc.style, {
    position: 'absolute',
    left: '7px',
    top: `${(h - discSize) / 2}px`,
  });

  // 唱臂（右上角支点）
  const armWrap = document.createElement('div');
  armWrap.className = 'rt-vinyl-arm-wrap';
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

  // 底部声波律动细柱
  const wave = document.createElement('div');
  wave.className = 'rt-vinyl-wave';
  const bars: HTMLElement[] = [];
  for (let i = 0; i < 16; i++) {
    const b = document.createElement('i');
    b.style.backgroundColor = labelColor;
    wave.append(b);
    bars.push(b);
  }
  host.append(mirror, wave, disc, armWrap);

  return {
    render: (p) => {
      mirror.style.opacity = `${(1 - p * 0.55).toFixed(2)}`;
      const angle = p * p * 460;
      disc.style.transform = `rotate(${angle.toFixed(1)}deg) scale(${(0.86 + p * 0.14).toFixed(3)})`;
      disc.style.opacity = `${Math.min(1, 0.25 + p * 1.4).toFixed(2)}`;
      arm.style.transform = `rotate(${(-38 + p * 36).toFixed(1)}deg)`;
      arm.style.opacity = `${Math.min(1, 0.3 + p * 2).toFixed(2)}`;
      bars.forEach((b, i) => {
        const bh = 2 + Math.abs(Math.sin(p * 22 + i * 0.72)) * (3 + p * 14);
        b.style.height = `${bh.toFixed(1)}px`;
        b.style.opacity = `${(0.2 + p * 0.65).toFixed(2)}`;
      });
    },
  };
}

function buildInkRig(host: HTMLElement, row: HTMLElement, w: number, h: number, origin: [number, number]): RigParts {
  const mirror = makeMirrorBox(row, w, h, 'ink');
  const inkLayer = document.createElement('div');
  inkLayer.className = 'rt-ink-blots';
  const centers = [
    origin,
    [w * 0.36, h * 0.48],
    [w * 0.6, h * 0.52],
    [w * 0.82, h * 0.46],
    [w * 0.5, h * 0.6],
  ] as [number, number][];
  const blots = centers.map(([cx, cy], i) => {
    const b = document.createElement('i');
    b.style.left = `${cx}px`;
    b.style.top = `${cy}px`;
    b.style.borderRadius = `${38 + i * 7}% ${58 - i * 4}% ${46 + i * 3}% ${62 - i * 5}% / ${54 - i * 3}% ${48 + i * 4}% ${58 - i * 2}% ${46 + i * 6}%`;
    inkLayer.append(b);
    return b;
  });

  // 毛笔淡墨飞白书写线
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'rt-ink-brush-svg');
  const path = document.createElementNS(svgNS, 'path');
  const y0 = h * 0.62;
  const d = `M ${origin[0].toFixed(1)} ${y0.toFixed(1)} C ${(w * 0.3).toFixed(1)} ${(y0 - 7).toFixed(1)}, ${(w * 0.55).toFixed(1)} ${(y0 + 6).toFixed(1)}, ${(w * 0.9).toFixed(1)} ${(y0 - 3).toFixed(1)}`;
  path.setAttribute('d', d);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke-linecap', 'round');
  svg.append(path);
  host.append(mirror, inkLayer, svg);

  const len = w * 0.85;
  path.style.strokeDasharray = `${len}`;
  return {
    render: (p) => {
      blots.forEach((b, i) => {
        const localP = clamp01((p - i * 0.08) / (1 - i * 0.08));
        const size = (h * 1.1 + (i % 3) * 18) * (0.08 + localP * 0.95);
        b.style.width = `${size.toFixed(1)}px`;
        b.style.height = `${(size * 0.72).toFixed(1)}px`;
        b.style.opacity = `${(localP * 0.68).toFixed(3)}`;
        b.style.transform = `translate(-50%, -50%) scale(${(0.5 + localP * 0.5).toFixed(3)}) rotate(${i * 24 + localP * 18}deg)`;
      });
      path.style.strokeDashoffset = `${(len * (1 - clamp01(p * 1.15))).toFixed(1)}`;
      path.style.opacity = `${Math.min(1, p * 1.8) * 0.55}`;
      path.style.strokeWidth = `${(1.8 + p * 2.2).toFixed(2)}px`;
    },
  };
}

function buildPrintRig(host: HTMLElement, row: HTMLElement, w: number, h: number): RigParts {
  const base = makeMirrorBox(row, w, h, 'print');
  base.style.backgroundColor = getComputedStyle(document.documentElement).getPropertyValue('--sk-base').trim() || '#fff3cc';

  // 红版与蓝版错印副本（multiply 混合模拟油墨叠印）
  const redLayer = makeMirrorBox(row, w, h, 'print');
  redLayer.classList.add('rt-print-plate', 'rt-print-red');
  const blueLayer = makeMirrorBox(row, w, h, 'print');
  blueLayer.classList.add('rt-print-plate', 'rt-print-blue');
  redLayer.style.backgroundColor = 'transparent';
  blueLayer.style.backgroundColor = 'transparent';
  // 让红蓝版只显文字色块
  for (const layer of [redLayer, blueLayer]) {
    layer.style.border = '0';
    layer.style.boxShadow = 'none';
    layer.querySelectorAll('*').forEach((el) => {
      (el as HTMLElement).style.color = 'inherit';
      (el as HTMLElement).style.background = 'transparent';
      (el as HTMLElement).style.borderColor = 'transparent';
      (el as HTMLElement).style.boxShadow = 'none';
    });
  }
  redLayer.style.color = '#ee4729';
  blueLayer.style.color = '#172a8c';
  // 原始黑字镜像在红蓝版下方作为底版
  base.style.opacity = '1';

  // 十字套印规线
  const marks = [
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
  const regWrap = document.createElement('div');
  marks.forEach((m) => regWrap.append(m));

  const bar = document.createElement('div');
  bar.className = 'rt-print-inkbar';
  const cells: HTMLElement[] = [];
  for (let i = 0; i < 8; i++) {
    const c = document.createElement('i');
    bar.append(c);
    cells.push(c);
  }
  host.append(base, redLayer, blueLayer, regWrap, bar);

  return {
    render: (p) => {
      // 蓄力开始：色版从错位被压紧对位；取消时 progress→0 重新微错开后快速合版
      const sep = (1 - p) * 9;
      redLayer.style.transform = `translate(${(sep * 0.8).toFixed(2)}px, ${(sep * 0.45).toFixed(2)}px)`;
      blueLayer.style.transform = `translate(${(-sep * 0.8).toFixed(2)}px, ${(-sep * 0.45).toFixed(2)}px)`;
      const blendAlpha = Math.sin(Math.min(1, p * 1.4) * Math.PI) * 0.85 + (p > 0 ? 0 : 0);
      redLayer.style.opacity = p <= 0.001 ? '0' : `${(0.25 + blendAlpha * 0.75).toFixed(3)}`;
      blueLayer.style.opacity = p <= 0.001 ? '0' : `${(0.25 + blendAlpha * 0.75).toFixed(3)}`;
      base.style.opacity = `${(1 - blendAlpha * 0.85).toFixed(3)}`;
      marks.forEach((m, i) => {
        const off = (1 - p) * 11;
        const dx = (i % 2 === 0 ? -1 : 1) * off;
        const dy = (i < 2 ? -1 : 1) * off * 0.7;
        m.style.transform = `translate(-50%, -50%) translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
        m.style.opacity = `${Math.min(1, p * 2.4).toFixed(2)}`;
      });
      const lit = Math.floor(p * 8 + 0.001);
      cells.forEach((c, i) => c.classList.toggle('is-lit', i < lit));
    },
  };
}

/** 供 Exit/Return 复用的宣纸/纸卷渲染数据封装 */
export interface PaperStageRefs {
  root: HTMLElement;
  back: HTMLElement;
  flat: HTMLElement;
  rollPos: HTMLElement;
  rollW: number;
}

export function buildStandalonePaperRig(stageHost: HTMLElement, row: HTMLElement, w: number, h: number): PaperStageRefs {
  const back = document.createElement('div');
  back.className = 'rt-paper-back';
  const flat = makeMirrorBox(row, w, h, 'paper');
  const rollPos = document.createElement('div');
  rollPos.className = 'rt-paper-roll-pos';
  const cylinder = document.createElement('div');
  cylinder.className = 'rt-paper-cylinder';
  const endFace = document.createElement('i');
  endFace.className = 'rt-paper-end';
  cylinder.append(endFace);
  rollPos.append(cylinder);
  stageHost.append(back, flat, rollPos);
  return { root: stageHost, back, flat, rollPos, rollW: w };
}

export function renderPaperRefs(refs: PaperStageRefs, p: number): void {
  const w = refs.rollW;
  const h = refs.flat.offsetHeight || 48;
  const s = paperRollState(p, w);
  const coverX = s.rollLeft + s.rollWidth * 0.42;
  refs.back.style.opacity = '0';
  refs.flat.style.clipPath = `inset(0 0 0 ${((coverX / w) * 100).toFixed(2)}%)`;
  refs.rollPos.style.left = `${s.rollLeft.toFixed(2)}px`;
  refs.rollPos.style.width = `${s.rollWidth.toFixed(2)}px`;
  refs.rollPos.style.opacity = p <= 0.001 ? '0' : '1';
  refs.rollPos.style.top = `${(-2 - p * 2.5).toFixed(2)}px`;
  refs.rollPos.style.height = `${(h + 4 + p * 5).toFixed(2)}px`;
}

/** 生成一枚独立纸卷（用于撤销时从远方飞回来再摊开） */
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

export function startHoldRig(
  row: HTMLElement,
  skin: Skin,
  _look: Look,
  holdMs: number,
  swipe = false,
): RigHandle | null {
  if (motionOff() || !row.isConnected) return null;
  const r = row.getBoundingClientRect();
  if (r.width < 20 || r.height < 12) return null;
  const w = r.width;
  const h = r.height;
  const cb = row.querySelector('.wp-check-box')?.getBoundingClientRect();
  const origin: [number, number] = cb && cb.width > 0
    ? [Math.max(8, Math.min(w - 8, cb.left + cb.width / 2 - r.left)), Math.max(6, Math.min(h - 6, cb.top + cb.height / 2 - r.top))]
    : [Math.min(w - 8, w * 0.07), h / 2];

  // 生成确定性种子与裂纹网格：长按实时裂纹、松手碎裂、撤销金缮共用同一张裂纹网！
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

  let parts: RigParts;
  if (skin === 'paper') parts = buildPaperRig(host, row, w, h);
  else if (skin === 'glass') {
    parts = buildGlassRig(host, row, w, h, origin, holdMesh!, holdMs);
  } else if (skin === 'board') parts = buildBoardRig(host, row, w, h);
  else if (skin === 'vinyl') parts = buildVinylRig(host, row, w, h);
  else if (skin === 'ink') parts = buildInkRig(host, row, w, h, origin);
  else parts = buildPrintRig(host, row, w, h);

  ensureStage().append(host);
  markSourceHolding(row, true);

  let cur = 0;
  let mode: 'run' | 'cancel' | 'done' = 'run';
  let raf = 0;
  const t0 = performance.now();

  parts.render(0, t0);

  const tick = (now: number) => {
    if (mode !== 'run') return;
    if (!row.isConnected) {
      cleanup();
      return;
    }
    cur = swipe ? cur : clamp01((now - t0) / Math.max(120, holdMs));
    parts.render(cur, now);
    raf = requestAnimationFrame(tick);
  };
  if (!swipe) raf = requestAnimationFrame(tick);
  else parts.render(0, performance.now());

  function cleanup() {
    mode = 'done';
    cancelAnimationFrame(raf);
    markSourceHolding(row, false);
    host.remove();
  }

  return {
    host,
    width: w,
    height: h,
    progress: () => cur,
    setProgress: (p) => {
      if (mode !== 'run') return;
      cur = clamp01(p);
      parts.render(cur, performance.now());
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
        // 弹性摊开曲线：前段回滚快，末段带一点点纸张回弹过冲
        const eased = t < 1 ? 1 - Math.pow(1 - t, 3) * Math.cos(t * 3.2) : 0;
        cur = startP * (1 - Math.max(0, Math.min(1.04, eased)));
        parts.render(Math.max(0, cur), now);
        if (t < 1) raf = requestAnimationFrame(backTick);
        else {
          host.style.transition = 'opacity 90ms ease';
          host.style.opacity = '0';
          setTimeout(cleanup, 95);
        }
      };
      raf = requestAnimationFrame(backTick);
    },
    takeOver: () => {
      if (mode !== 'done') {
        mode = 'done';
        cancelAnimationFrame(raf);
        parts.cancelExtra?.();
      }
      return { host, progress: cur, mesh: holdMesh, origin, seed };
    },
  };
}
