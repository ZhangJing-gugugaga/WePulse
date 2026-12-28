import type { Look, Skin } from './model';

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export interface GlassFractureState {
  mesh: number[][][];
  slope: number;
  origin: [number, number];
  cleanup: () => void;
  update?: (curX: number, curY: number, ready: boolean) => void;
}

export interface DepartureOptions {
  mesh?: number[][][];
  slope?: number;
  origin?: [number, number];
  flashCrack?: boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** 复刻 WePulse.html 原型断面网格：长按/单击 2 环 13 边放射裂网（~33 片），横划 6-10 段斜切刃片。 */
export function fractureMesh(
  w: number,
  h: number,
  origin: [number, number],
  slash: boolean,
  slope: number,
  randFn: () => number = Math.random,
): number[][][] {
  const pieces: number[][][] = [];
  const rand = () => randFn() - 0.5;
  if (slash) {
    const cut = (x: number): [number, number] => [x, h / 2 + (x - w / 2) * slope];
    const count = clamp(Math.round(w / 48), 6, 10);
    let start = cut(0);
    for (let j = 1; j <= count; j++) {
      const end = cut(j === count ? w : ((j + rand() * 0.62) * w) / count);
      for (const sign of [-1, 1] as const) {
        const edge = (x: number): [number, number] => [
          x === 0 || x === w ? x : clamp(x + (sign * Math.sin(x * 0.12) * w) / count * 0.48, 0, w),
          sign < 0 ? 0 : h,
        ];
        const p = edge(start[0]);
        const q = edge(end[0]);
        if ((j + sign) % 3 !== 0) pieces.push([p, q, start], [q, end, start]);
        else pieces.push([p, q, end, start]);
      }
      start = end;
    }
  } else {
    const [x, y] = origin;
    const rim: [number, number][] = [
      [0, 0],
      [clamp(x + 0.08 * w, 0.05 * w, 0.28 * w), 0],
      [0.33 * w, 0],
      [0.65 * w, 0],
      [w, 0],
      [w, 0.47 * h],
      [w, h],
      [0.73 * w, h],
      [0.47 * w, h],
      [0.25 * w, h],
      [clamp(x + 0.03 * w, 0.03 * w, 0.22 * w), h],
      [0, h],
      [0, 0.48 * h],
    ];
    const ring = rim.map(([u, v]): [number, number] => {
      const k = 0.34 + rand() * 0.35;
      return [x + (u - x) * k, y + (v - y) * k];
    });
    const outer = rim.map(([u, v]): [number, number] => {
      const k = 0.71 + rand() * 0.26;
      return [x + (u - x) * k, y + (v - y) * k];
    });
    for (let i = 0; i < rim.length; i++) {
      const j = (i + 1) % rim.length;
      pieces.push([origin, ring[i]!, ring[j]!]);
      if (i >= 2 && i <= 8) {
        pieces.push(
          [ring[i]!, outer[i]!, outer[j]!, ring[j]!],
          [outer[i]!, rim[i]!, rim[j]!, outer[j]!],
        );
      } else {
        pieces.push([ring[i]!, rim[i]!, rim[j]!, ring[j]!]);
      }
    }
  }
  return pieces;
}

export function motionOff() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches || !!document.querySelector('.wp-island--still, .library-root[data-still=true]');
}

function buildCrackSvg(w: number, h: number, mesh: number[][][], slash: boolean, slope: number): SVGSVGElement {
  const edge = mesh
    .flatMap((poly) =>
      poly.map((pt, i) => {
        const next = poly[(i + 1) % poly.length]!;
        const [a, b] = [pt[0]!, pt[1]!];
        const [c, d] = [next[0]!, next[1]!];
        if ((a === c && (a === 0 || a === w)) || (b === d && (b === 0 || b === h))) return '';
        return `M${a.toFixed(1)},${b.toFixed(1)}L${c.toFixed(1)},${d.toFixed(1)}`;
      }),
    )
    .join('');

  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, fill: 'none', 'aria-hidden': 'true' });
  svg.append(
    svgEl('path', { d: edge, stroke: '#06253680', 'stroke-width': 1.35, transform: 'translate(0 0.65)' }),
    svgEl('path', { d: edge, stroke: '#ebffffc8', 'stroke-width': 0.8 }),
  );
  if (slash) {
    const y0 = h / 2 - (slope * w) / 2;
    svg.append(
      svgEl('path', {
        d: `M0 ${y0.toFixed(1)}l${w.toFixed(1)} ${(slope * w).toFixed(1)}`,
        stroke: '#ffffff',
        'stroke-width': 1.45,
      }),
    );
  }
  return svg;
}

/** 长按玻璃圆圈时：蓄力光环 + 放射裂纹 + 整行裂纹网随按压时间蔓延（复刻原型 charge + scoreGlass）。 */
export function startGlassHold(row: HTMLElement, markerEl: HTMLElement, holdMs: number): GlassFractureState | null {
  if (motionOff() || !row.isConnected) return null;
  const r = row.getBoundingClientRect();
  if (r.width < 16 || r.height < 12) return null;
  const w = r.width;
  const h = r.height;
  const mr = markerEl.getBoundingClientRect();
  const cx = mr.width > 0 ? mr.left + mr.width / 2 : r.left + 18;
  const cy = mr.height > 0 ? mr.top + mr.height / 2 : r.top + h / 2;
  const origin: [number, number] = [clamp(cx - r.left, 8, w - 8), clamp(cy - r.top, 6, h - 6)];
  const mesh = fractureMesh(w, h, origin, false, 0);

  const cracks = document.createElement('div');
  cracks.className = 'wp-cracks wp-cracks--pressed';
  cracks.setAttribute('aria-hidden', 'true');
  Object.assign(cracks.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${w}px`,
    height: `${h}px`,
  });
  cracks.style.setProperty('--impact', `${origin[0]}px`);
  cracks.style.setProperty('--impact-y', `${origin[1]}px`);
  cracks.style.setProperty('--hold', `${holdMs}ms`);
  cracks.append(buildCrackSvg(w, h, mesh, false, 0));
  document.body.append(cracks);

  const charge = document.createElement('div');
  charge.className = 'wp-charge';
  charge.setAttribute('aria-hidden', 'true');
  Object.assign(charge.style, { left: `${cx}px`, top: `${cy}px` });
  const svg = svgEl('svg', { viewBox: '0 0 60 60', fill: 'none' });
  const circle = svgEl('circle', {
    cx: 30,
    cy: 30,
    r: 16,
    stroke: 'currentColor',
    'stroke-width': 1.65,
  });
  const path = svgEl('path', {
    d: 'M30 30 38 27 45 20 56 18 M38 27 49 30 M30 30 26 23 17 19 M26 23 28 13 M30 30 25 33 24 40 15 46 M30 30 37 38 45 42 M37 38 35 46',
    stroke: 'currentColor',
    'stroke-width': 1.05,
  });
  svg.append(circle, path);
  charge.append(svg);
  document.body.append(charge);

  const anims: Animation[] = [];
  const ringLen = 2 * Math.PI * 16;
  circle.style.strokeDasharray = `${ringLen}`;
  circle.style.strokeDashoffset = `${ringLen}`;
  anims.push(
    circle.animate(
      [{ strokeDashoffset: ringLen }, { strokeDashoffset: 0 }],
      { duration: holdMs, easing: 'linear', fill: 'both' },
    ),
  );
  const pathLen = 190;
  path.style.strokeDasharray = `${pathLen}`;
  path.style.strokeDashoffset = `${pathLen}`;
  anims.push(
    path.animate(
      [
        { strokeDashoffset: pathLen, opacity: 0 },
        { strokeDashoffset: 0, opacity: 1 },
      ],
      { duration: holdMs * 0.58, delay: holdMs * 0.24, easing: 'ease-out', fill: 'both' },
    ),
  );
  anims.push(
    charge.animate(
      [{ transform: 'translate(-50%,-50%) scale(0.68)' }, { transform: 'translate(-50%,-50%) scale(1.16)' }],
      { duration: holdMs, easing: 'ease-out', fill: 'both' },
    ),
  );

  return {
    mesh,
    slope: 0,
    origin,
    cleanup: () => {
      for (const a of anims) a.cancel();
      cracks.remove();
      charge.remove();
    },
  };
}

/** 横划玻璃标题时：冰晶刀锋光束 + 沿划痕实时揭开的玻璃裂纹（复刻原型 cut + scoreGlass）。 */
export function startGlassSwipe(
  row: HTMLElement,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): GlassFractureState | null {
  if (motionOff() || !row.isConnected) return null;
  const r = row.getBoundingClientRect();
  if (r.width < 16 || r.height < 12) return null;
  const w = r.width;
  const h = r.height;
  const dx0 = endX - startX;
  const dy0 = endY - startY;
  const slope = clamp(dx0 !== 0 ? dy0 / dx0 : -0.035, (-h * 0.55) / w, (h * 0.55) / w);
  const origin: [number, number] = [w / 2, h / 2];
  const mesh = fractureMesh(w, h, origin, true, slope);

  const cracks = document.createElement('div');
  cracks.className = 'wp-cracks';
  cracks.setAttribute('aria-hidden', 'true');
  Object.assign(cracks.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${w}px`,
    height: `${h}px`,
    opacity: '0',
    clipPath: 'inset(0 100% 0 0)',
  });
  cracks.append(buildCrackSvg(w, h, mesh, true, slope));
  document.body.append(cracks);

  const blade = document.createElement('i');
  blade.className = 'wp-cut';
  blade.setAttribute('aria-hidden', 'true');
  Object.assign(blade.style, {
    left: `${startX}px`,
    top: `${startY}px`,
    width: '0px',
    height: '2px',
  });
  document.body.append(blade);

  const update = (curX: number, curY: number, ready: boolean) => {
    const dx = curX - startX;
    const dy = curY - startY;
    const left = Math.max(0, Math.min(startX, curX) - r.left);
    const right = Math.max(0, r.right - Math.max(startX, curX));
    cracks.style.clipPath = `inset(0 ${right.toFixed(1)}px 0 ${left.toFixed(1)}px)`;
    cracks.style.opacity = String(Math.min(1, Math.abs(dx) / 108) * 0.96);

    const len = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    blade.style.width = `${len.toFixed(1)}px`;
    blade.style.height = ready ? '3.5px' : '2px';
    blade.style.opacity = ready ? '0.96' : '0.68';
    blade.style.transform = `translateY(-50%) rotate(${angle}rad)`;
  };
  update(endX, endY, false);

  return {
    mesh,
    slope,
    origin,
    update,
    cleanup: () => {
      cracks.remove();
      blade.remove();
    },
  };
}

/** 安全地提取整行视觉文字与勾选圈印记（绝不把任务内容当 HTML 解析，也不克隆交互控件）。 */
function buildRowImprint(row: HTMLElement, r: DOMRect): HTMLDivElement {
  const layer = document.createElement('div');
  layer.className = 'wp-imprint-row';

  const checkBox = row.querySelector<HTMLElement>('.wp-check-box');
  if (checkBox) {
    const cb = checkBox.getBoundingClientRect();
    if (cb.width > 0 && cb.height > 0) {
      const cs = getComputedStyle(checkBox);
      const ring = document.createElement('span');
      ring.className = 'wp-imprint';
      Object.assign(ring.style, {
        left: `${cb.left - r.left}px`,
        top: `${cb.top - r.top}px`,
        width: `${cb.width}px`,
        height: `${cb.height}px`,
        border: cs.border,
        borderRadius: cs.borderRadius,
        background: cs.backgroundColor,
      });
      layer.append(ring);
    }
  }

  const leaves = row.querySelectorAll<HTMLElement>(
    '.wp-row-title > span, .wp-live-row-sub, .wp-row-meta .wp-row-group, .wp-row-meta .wp-tag, .wp-due, .wp-live-row-due',
  );
  if (leaves.length > 0) {
    for (const el of leaves) {
      const b = el.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0 || !el.textContent?.trim()) continue;
      const s = getComputedStyle(el);
      const copy = document.createElement('span');
      copy.className = 'wp-imprint';
      copy.textContent = el.textContent;
      Object.assign(copy.style, {
        left: `${b.left - r.left}px`,
        top: `${b.top - r.top}px`,
        width: `${b.width + 1}px`,
        height: `${b.height + 1}px`,
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        lineHeight: s.lineHeight,
        textAlign: s.textAlign,
        letterSpacing: s.letterSpacing,
        color: s.color,
        textShadow: s.textShadow,
        writingMode: s.writingMode,
        padding: s.padding,
        whiteSpace: s.whiteSpace,
        background: s.backgroundColor,
        borderRadius: s.borderRadius,
      });
      layer.append(copy);
    }
  } else {
    const s = getComputedStyle(row);
    const copy = document.createElement('span');
    copy.className = 'wp-imprint';
    copy.textContent = row.textContent ?? '';
    Object.assign(copy.style, {
      left: '0px',
      top: '0px',
      width: `${r.width}px`,
      height: `${r.height}px`,
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      lineHeight: s.lineHeight,
      color: s.color,
      textShadow: s.textShadow,
    });
    layer.append(copy);
  }
  return layer;
}

function shatterGlass(
  row: HTMLElement,
  o: Look,
  slash: boolean,
  reverse: boolean,
  opts?: DepartureOptions,
) {
  const r = row.getBoundingClientRect();
  if (r.width < 12 || r.height < 10) return;
  const w = r.width;
  const h = r.height;
  const sign = reverse ? -1 : 1;
  const slope = opts?.slope ?? (slash ? -0.035 : 0);
  const checkBox = row.querySelector<HTMLElement>('.wp-check-box');
  const cb = checkBox?.getBoundingClientRect();
  const defaultOrigin: [number, number] = slash
    ? [w / 2, h / 2]
    : cb && cb.width > 0
      ? [clamp(cb.left + cb.width / 2 - r.left, 8, w - 8), clamp(cb.top + cb.height / 2 - r.top, 6, h - 6)]
      : [clamp(w * 0.07, 10, w - 10), h / 2];
  const origin = opts?.origin ?? defaultOrigin;
  const mesh = opts?.mesh ?? fractureMesh(w, h, origin, slash, slope);
  const force = [0.38, 1.0, 1.65][o.motion] ?? 1.0;

  // 若是单击或按钮预览，先闪一道 55ms 的锐利玻璃裂纹再迸裂，更有打击层次。
  if (opts?.flashCrack) {
    const flash = document.createElement('div');
    flash.className = 'wp-cracks';
    flash.setAttribute('aria-hidden', 'true');
    Object.assign(flash.style, {
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${w}px`,
      height: `${h}px`,
    });
    flash.append(buildCrackSvg(w, h, mesh, slash, slope));
    document.body.append(flash);
    flash.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 110, fill: 'both' }).finished.finally(() => flash.remove());
  }

  const active = document.querySelectorAll('.wp-fracture');
  for (let i = 0; i <= active.length - 2; i++) active[i]?.remove();

  const plane = document.createElement('div');
  plane.className = 'wp-fracture';
  plane.setAttribute('aria-hidden', 'true');
  Object.assign(plane.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${w}px`,
    height: `${h}px`,
  });

  const template = buildRowImprint(row, r);
  const rand = () => Math.random() - 0.5;
  const animations: Promise<Animation>[] = [];

  for (const poly of mesh) {
    const x = poly.reduce((n, p) => n + p[0]!, 0) / poly.length;
    const y = poly.reduce((n, p) => n + p[1]!, 0) / poly.length;
    const angle = Math.round(115 + rand() * 240);

    const shard = document.createElement('div');
    shard.className = 'wp-shard';
    shard.style.clipPath = `polygon(${poly.map(([u, v]) => `${u!.toFixed(1)}px ${v!.toFixed(1)}px`).join(',')})`;
    shard.style.transformOrigin = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
    shard.style.setProperty('--angle', `${angle}deg`);
    shard.style.background =
      `linear-gradient(${angle}deg, #efffffa0, transparent 38%, #06263b4a 69%, #81d4eb9c), rgb(var(--sk-paint, 7 31 42) / 0.34)`;

    shard.append(template.cloneNode(true));

    const glint = document.createElement('i');
    glint.className = 'wp-shard-glint';
    shard.append(glint);

    const pts = poly.map((p) => `${p[0]!.toFixed(1)},${p[1]!.toFixed(1)}`).join(' ');
    const leadPts = poly
      .slice(0, 2)
      .map((p) => `${p[0]!.toFixed(1)},${p[1]!.toFixed(1)}`)
      .join(' ');
    const edgeSvg = svgEl('svg', {
      class: 'wp-facet-edge',
      viewBox: `0 0 ${w} ${h}`,
      fill: 'none',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    edgeSvg.append(
      svgEl('polygon', { points: pts, stroke: '#0620376b', 'stroke-width': 3.1 }),
      svgEl('polygon', { points: pts, stroke: '#dbfaffc4', 'stroke-width': 1.55 }),
      svgEl('polyline', { points: leadPts, stroke: '#ffffff', 'stroke-width': 2.15 }),
    );
    shard.append(edgeSvg);
    plane.append(shard);

    const side = y > h / 2 + (x - w / 2) * slope ? 1 : -1;
    const distance = slash
      ? (sign === 1 ? x : w - x) / Math.max(1, w)
      : Math.hypot(x - origin[0], y - origin[1]) / Math.max(1, w);
    const delay = Math.min(distance, 1) * (slash ? 48 : 64);
    const duration = 330 + Math.random() * 85;
    const dx = (slash ? sign * 11 : 7) + (x - origin[0]) * 0.1 + rand() * 28;
    const dy = side * (9 + Math.random() * 19);
    const spin = rand() * 78;
    const tilt = side * (22 + Math.random() * 76);

    const pose = (t: number, fall: number) =>
      `translate3d(${(dx * t * force).toFixed(1)}px, ${((dy * t + fall) * force).toFixed(1)}px, ${(10 * t).toFixed(1)}px) rotateZ(${(spin * t).toFixed(1)}deg) rotateX(${(tilt * t).toFixed(1)}deg) rotateY(${(spin * 1.2 * t).toFixed(1)}deg)`;

    animations.push(
      shard.animate(
        [
          { transform: 'none', opacity: 1 },
          { transform: pose(0.08, 0), offset: 0.18, opacity: 1 },
          { transform: pose(0.48, 1.5), offset: 0.47, opacity: 0.98 },
          { transform: pose(0.84, 21), offset: 0.74, opacity: 0.56 },
          { transform: pose(1.18, 62), opacity: 0 },
        ],
        { duration, delay, fill: 'both', easing: 'linear' },
      ).finished,
    );

    animations.push(
      glint.animate(
        [
          { opacity: 0.04 },
          { opacity: 0.7 + Math.random() * 0.3, offset: 0.2 + Math.random() * 0.28 },
          { opacity: 0.46, offset: 0.68 },
          { opacity: 0 },
        ],
        { duration, delay, fill: 'both' },
      ).finished,
    );
  }

  document.body.append(plane);
  Promise.allSettled(animations).then(() => plane.remove());
}

export function departure(
  source: HTMLElement,
  skin: Skin,
  o: Look,
  slash: boolean,
  reverse = false,
  opts?: DepartureOptions,
) {
  if (motionOff() || !source.isConnected) return;
  if (skin === 'glass') {
    const row = source.closest<HTMLElement>('.wp-row, .wp-live-row') ?? source;
    shatterGlass(row, o, slash, reverse, opts);
    return;
  }

  const active = document.querySelectorAll('.wp-depart');
  for (let i = 0; i <= active.length - 2; i++) active[i]?.remove();
  const r = source.getBoundingClientRect();
  const mode = o.motion;
  const sign = reverse ? -1 : 1;
  const sheet = document.createElement('div');
  sheet.className = 'wp-depart';
  sheet.setAttribute('aria-hidden', 'true');
  const css = getComputedStyle(source);
  const base = o.colors[o.tone]!.base;
  const accent = css.getPropertyValue('--sk-accent');
  Object.assign(sheet.style, { width: r.width + 'px', height: r.height + 'px', left: r.x + 'px', top: r.y + 'px' });
  document.body.append(sheet);
  const template = document.createElement('div');
  template.className = 'wp-leaf';
  template.textContent = source.textContent;
  for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'textAlign', 'letterSpacing', 'color', 'writingMode', 'padding', 'whiteSpace'] as const) {
    template.style[k] = css[k];
  }
  const motions: Promise<Animation>[] = [];
  function play(el: Element, frames: Keyframe[], duration: number, delay = 0, easing = 'cubic-bezier(0.22, 1, 0.36, 1)') {
    motions.push(el.animate(frames, { duration, delay, easing, fill: 'both' }).finished);
  }
  function part(clip = '', background = 'transparent') {
    const node = template.cloneNode(true) as HTMLElement;
    node.style.clipPath = clip;
    node.style.background = background;
    sheet.append(node);
    return node;
  }

  if (skin === 'paper') {
    const strips = [13, 9, 5][mode]!;
    template.style.backgroundImage = 'var(--sk-grain)';
    if (slash) {
      template.insertAdjacentHTML('beforeend', '<i class="wp-paper-line"></i>');
      const page = part('', base);
      page.style.backgroundImage = 'var(--sk-grain)';
      const fold = document.createElement('div');
      fold.className = 'wp-curl';
      sheet.append(fold);
      const side = reverse ? 'right' : 'left';
      const width = [12, 19, 28][mode]!;
      fold.style.width = width + '%';
      fold.style[side] = -width + '%';
      play(page, [{ clipPath: 'inset(0)' }, { clipPath: reverse ? 'inset(0 100% 0 0)' : 'inset(0 0 0 100%)' }], 298, 48);
      play(
        fold,
        [
          { transform: 'translateX(0) scaleX(.05)', opacity: 0 },
          { transform: 'translateX(' + (sign * 4200) / width + '%) scaleX(' + sign * 1.08 + ') rotate(-4deg)', opacity: 1, offset: 0.42 },
          { transform: 'translateX(' + (sign * 10200) / width + '%) scaleX(' + sign * 0.22 + ') rotate(12deg)', opacity: 0 },
        ],
        298,
        48,
      );
    } else {
      let left = Array(10).fill(0);
      for (let i = 0; i < strips; i++) {
        const right = left.map(() => (i === strips - 1 ? 100 : ((i + 1) * 100) / strips + Math.random() * 5 - 2.5));
        const coords = (arr: number[]) => arr.map((x, j) => x + '% ' + (j * 100) / 9 + '%');
        const slip = part('polygon(' + coords(left).concat(coords(right).reverse()).join(',') + ')', base);
        slip.style.backgroundImage = 'var(--sk-grain)';
        slip.style.transformOrigin = ((i + 0.5) * 100) / strips + '% 0';
        slip.style.boxShadow = 'inset 0 -2px #af936b91';
        play(
          slip,
          [
            { transform: 'none' },
            { transform: 'translateY(-8px) rotateX(-26deg) rotateZ(' + (i % 2 ? 6 : -4) + 'deg)', opacity: 1, offset: 0.32 },
            { transform: 'translate(' + (i - (strips - 1) / 2) * 7 + 'px,72px) rotateX(' + (90 + i * 9) + 'deg) rotateZ(' + (i - 5) * 6 + 'deg)', opacity: 0 },
          ],
          248,
          (i * 96) / (strips - 1),
        );
        left = right;
      }
    }
  } else if (skin === 'board') {
    const n = [1, slash ? 6 : 4, 9][mode]!;
    for (let i = 0; i < n; i++) {
      for (const top of [true, false]) {
        const flap = part('inset(' + (top ? 0 : 50) + '% ' + ((n - i - 1) * 100) / n + '% ' + (top ? 50 : 0) + '% ' + (i * 100) / n + '%)', base);
        const delay = (reverse ? n - i - 1 : i) * [0, 16, 13][mode]!;
        play(
          flap,
          [
            { transform: 'rotateX(0)', filter: 'brightness(1)' },
            { transform: 'rotateX(' + (top ? -94 : 94) + 'deg)', filter: 'brightness(.3)', opacity: 0 },
          ],
          top ? 145 : 195,
          delay + (top ? 0 : 50),
          'cubic-bezier(.58,.03,.72,.51)',
        );
      }
    }
  } else if (skin === 'vinyl') {
    const speed = [0.74, 1, 1.73][mode]!;
    const disc = document.querySelector('.wp-disc')?.getBoundingClientRect();
    const dx = disc ? disc.left + disc.width * 0.6 - r.left - r.width / 2 : -90;
    const dy = disc ? disc.top + disc.height / 2 - r.top - r.height / 2 : 0;
    play(
      part(),
      [
        { transform: 'none' },
        { transform: 'translateX(' + sign * 17 + 'px) skewX(-9deg)', offset: 0.24 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.08) rotate(' + (slash ? -85 : 165) * speed + 'deg)', opacity: 0 },
      ],
      [345, 310, 238][mode]!,
    );
    const discSpinner = document.querySelector('.wp-disc b');
    if (disc && discSpinner) play(discSpinner, [{ rotate: '0deg' }, { rotate: (slash ? sign * 155 : 320) * speed + 'deg' }], 340);
    const pulse = document.createElement('i');
    pulse.style.cssText = 'position:absolute;border:2px solid ' + accent + ';border-radius:50%;width:24px;height:24px;left:12px;top:25%';
    sheet.append(pulse);
    play(pulse, [{ transform: 'scale(.35)' }, { transform: 'scale(3.4)', opacity: 0 }], 285);
  } else if (skin === 'ink') {
    const label = part();
    play(label, [{ filter: 'blur(0)' }, { filter: 'blur(2px)', opacity: 0.8, offset: 0.45 }, { transform: 'translateY(-9px)', filter: 'blur(8px)', opacity: 0 }], 320);
    const vertical = !!source.closest('.wp-vertical');
    const spread = [0.48, 1, 1.65][mode]!;
    for (let i = 0; i < 7; i++) {
      const blot = document.createElement('i');
      blot.style.cssText =
        'position:absolute;width:38px;height:40px;border-radius:' +
        (30 + i * 5) +
        '% 61% 45% 64%;background:' +
        css.getPropertyValue('--sk-fg') +
        ';left:' +
        (vertical ? 50 : 12 + i * 12) +
        '%;top:' +
        (vertical ? 10 + i * 13 : 50) +
        '%;translate:-50% -50%';
      sheet.append(blot);
      play(
        blot,
        [
          { transform: 'scale(.01)', opacity: 0.68 },
          { transform: 'scale(' + 1.3 * spread + ')', filter: 'blur(' + spread + 'px)', opacity: 0.38, offset: 0.4 },
          { transform: 'scale(' + 2.4 * spread + ')', opacity: 0, filter: 'blur(' + 5 * spread + 'px)' },
        ],
        258,
        (slash && reverse ? 6 - i : i) * 14,
      );
    }
  } else {
    for (const d of [1, -1]) {
      const col = d === 1 ? accent : o.red;
      const layer = part();
      const x = [1, 0.8, 0][mode]! * d * sign;
      const y = [0, 0.65, 1][mode]! * d;
      layer.style.color = col;
      layer.style.mixBlendMode = document.documentElement.dataset.pale === 'true' ? 'multiply' : 'screen';
      play(
        layer,
        [
          { transform: 'none' },
          { transform: 'translate(' + x * o.offset + 'px,' + y * o.offset + 'px) scale(1.06)', offset: 0.28 },
          {
            transform: 'translate(' + x * 55 + '%,' + y * 80 + '%) ' + (slash ? 'skewX(-14deg)' : 'scale(' + (0.9 + d * 0.45) + ') rotate(' + d * 12 + 'deg)'),
            opacity: 0,
          },
        ],
        282,
      );
    }
    if (!slash) {
      const stamp = document.createElement('i');
      stamp.textContent = '✓';
      stamp.style.cssText =
        'position:absolute;display:grid;place-items:center;left:42%;top:15%;height:46px;width:46px;border:4px solid var(--sk-red);color:var(--sk-red);border-radius:50%';
      sheet.append(stamp);
      stamp.style.fontSize = '28px';
      play(stamp, [{ transform: 'scale(1.6)', opacity: 0 }, { transform: 'scale(.96) rotate(-16deg)', opacity: 1, offset: 0.26 }, { opacity: 0 }], 340);
    }
  }
  Promise.allSettled(motions).then(() => sheet.remove());
}
