/**
 * Rim lens for liquid glass — TypeScript port of Glasswork's lens.js.
 *
 * Upstream: https://github.com/kubai087/glasswork/blob/4f0b6744b898b3a9b98fbd913ab24fdb83c53162/lens.js
 * (MIT License, Copyright (c) 2026 Kubai087 — 完整许可文本见 THIRD-PARTY-NOTICES.md)
 *
 * 原理：九宫格位移图（红通道=水平位移，绿通道=垂直位移，128=不动）只在边缘一圈产生向内的弯折，
 * 中间保持平坦；再通过 RGB 三通道不同 scale（红 +dispersion、蓝 -dispersion）+ screen 混合形成色散。
 * 仅 Chromium 支持 backdrop-filter: url(#...)；其它浏览器自动无操作，保留纯 CSS 玻璃。
 * 元素必须在 backdrop-filter 末尾声明 var(--glass-lens,)。
 */

export interface LensOptions {
  /** 最宽边缘宽度（CSS px），小表面自动缩为短边的 1/3.5 */
  rim: number;
  /** 最外缘向内采样距离（以边缘宽度的倍数计） */
  edge: number;
  /** 弯折沿边缘的衰减指数 (1 - d/rim)^power */
  power: number;
  /** 红相对蓝多弯折的比例；0 = 不做色散单通道位移 */
  dispersion: number;
  /** 圆角半径 px；null 时读取元素 CSS border-top-left-radius */
  radius: number | null;
  /** 超椭圆指数（2=圆角，2^k=superellipse(k)）；null 时读 CSS corner-shape */
  corner: number | null;
  enabled: boolean;
  /** 存放 url(#id) 的 CSS 自定义属性名 */
  property: string;
}

export interface LensInstance {
  supported: boolean;
  bezel: number;
  update(options?: Partial<LensOptions>): void;
  refresh(): void;
  destroy(): void;
}

export const LENS_DEFAULTS: LensOptions = {
  rim: 40,
  edge: 1.1,
  power: 2.6,
  dispersion: 0.15,
  radius: null,
  corner: null,
  enabled: true,
  property: '--glass-lens',
};

export const ROUND_CORNER = 2;
const LENS_MIN_PX = 32;
const SETTLE_MS = 140;
const SVG_NS = 'http://www.w3.org/2000/svg';

export function isLensSupported(): boolean {
  if (typeof window === 'undefined' || typeof CSS === 'undefined' || !CSS.supports?.('backdrop-filter', 'url(#a)')) {
    return false;
  }
  const ua = navigator.userAgent;
  return /Chrome\//.test(ua) && !/Firefox\//.test(ua);
}

export function cornerExponent(shape: string | null | undefined): number {
  const value = String(shape || '').trim();
  if (value === 'squircle') return 4;
  const match = /^superellipse\(\s*([^)\s]+)\s*\)$/.exec(value);
  const k = match ? Number(match[1]) : Number.NaN;
  return Number.isFinite(k) && k >= 0 ? 2 ** k : ROUND_CORNER;
}

export function rimStrength(depth: number, power: number): number {
  return depth >= 1 ? 0 : (1 - Math.max(0, depth)) ** power;
}

export function contourRadius(depth: number, radius: number, bezel: number): number {
  if (radius >= bezel) return radius - depth * bezel;
  return (1 - depth) * (radius + (bezel - radius) * depth * (2 - depth));
}

function isWithinContour(x: number, y: number, depth: number, radius: number, bezel: number, corner: number): boolean {
  const inset = depth * bezel;
  if (x < inset || y < inset) return false;
  const curve = contourRadius(depth, radius, bezel);
  const center = inset + curve;
  if (x >= center || y >= center) return true;
  if (curve <= 0) return true;
  return ((center - x) / curve) ** corner + ((center - y) / curve) ** corner <= 1;
}

function bendNearCorner(
  x: number,
  y: number,
  radius: number,
  bezel: number,
  corner: number,
  power: number,
): [number, number] {
  if (isWithinContour(x, y, 1, radius, bezel, corner)) return [0, 0];
  let depth = 0;
  if (isWithinContour(x, y, 0, radius, bezel, corner)) {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 14; step += 1) {
      const middle = (low + high) / 2;
      if (isWithinContour(x, y, middle, radius, bezel, corner)) low = middle;
      else high = middle;
    }
    depth = low;
  }
  const strength = rimStrength(depth, power);
  const curve = contourRadius(depth, radius, bezel);
  const center = depth * bezel + curve;
  if (x < center && y < center && curve > 0) {
    const nx = Math.max(0, (center - x) / curve) ** (corner - 1);
    const ny = Math.max(0, (center - y) / curve) ** (corner - 1);
    const length = Math.hypot(nx, ny) || 1;
    return [(nx / length) * strength, (ny / length) * strength];
  }
  return x < y ? [strength, 0] : [0, strength];
}

/** 归一化向内位移向量（外缘强度 1，平坦中心 0）。纯函数，可独立单测。 */
export function rimDisplacement(
  x: number,
  y: number,
  width: number,
  height: number,
  opts: { bezel: number; radius: number; corner?: number; power?: number },
): [number, number] {
  const rim = Math.min(opts.bezel, height / 2, width / 2);
  const r = Math.max(0, Math.min(opts.radius, width / 2, height / 2));
  const [inwardX, inwardY] = bendNearCorner(
    Math.min(x, width - x),
    Math.min(y, height - y),
    r,
    rim,
    opts.corner ?? ROUND_CORNER,
    opts.power ?? LENS_DEFAULTS.power,
  );
  if (inwardX === 0 && inwardY === 0) return [0, 0];
  return [x < width / 2 ? inwardX : -inwardX, y < height / 2 ? inwardY : -inwardY];
}

/** 九宫格切片位置：四角 + 四边（[x, y, w, h]）。纯函数。 */
export function lensLayout(width: number, height: number, size: number): [number, number, number, number][] {
  const across = Math.max(1, width - size * 2);
  const down = Math.max(1, height - size * 2);
  return [
    [0, 0, size, size],
    [width - size, 0, size, size],
    [0, height - size, size, size],
    [width - size, height - size, size, size],
    [size, 0, across, size],
    [size, height - size, across, size],
    [0, size, size, down],
    [width - size, size, size, down],
  ];
}

interface LensTiles {
  size: number;
  urls: string[];
}

const tileCache = new Map<string, Promise<LensTiles>>();
const TILE_CACHE_MAX = 48;

function lensTiles(radius: number, bezel: number, corner: number, power: number): Promise<LensTiles> {
  const key = `${radius}:${bezel}:${corner.toFixed(3)}:${power.toFixed(3)}`;
  const hit = tileCache.get(key);
  if (hit) {
    tileCache.delete(key);
    tileCache.set(key, hit);
    return hit;
  }
  const size = Math.max(1, Math.ceil(Math.max(radius, bezel)));
  const probe = size * 2 + 1;
  const geometry = { bezel, radius, corner, power };

  const task = Promise.all(
    lensLayout(probe, probe, size).map(([left, top, w, h]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d');
      if (!context) return Promise.resolve(canvas.toDataURL('image/png')).then((url) => predecode(url));
      const image = context.createImageData(w, h);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const [dx, dy] = rimDisplacement(left + x + 0.5, top + y + 0.5, probe, probe, geometry);
          const i = (y * w + x) * 4;
          image.data[i] = Math.round(128 + dx * 127);
          image.data[i + 1] = Math.round(128 + dy * 127);
          image.data[i + 2] = 128;
          image.data[i + 3] = 255;
        }
      }
      context.putImageData(image, 0, 0);
      return new Promise<string>((resolve) => {
        canvas.toBlob((blob) => {
          resolve(blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png'));
        }, 'image/png');
      }).then((url) => predecode(url));
    }),
  ).then((urls) => ({ size, urls }));

  async function predecode(url: string): Promise<string> {
    const decoded = new Image();
    decoded.src = url;
    await decoded.decode().catch(() => {});
    return url;
  }

  tileCache.set(key, task);
  while (tileCache.size > TILE_CACHE_MAX) {
    const oldest = tileCache.keys().next().value;
    if (oldest !== undefined) tileCache.delete(oldest);
  }
  return task;
}

interface BuiltFilter {
  id: string;
  host: SVGSVGElement;
  filter: SVGFilterElement;
  pieces: SVGFEImageElement[];
  passes: { el: SVGFEDisplacementMapElement }[];
  tiles: LensTiles;
}

function svgNode<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: SVGElement,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  parent?.append(el);
  return el;
}

let filterCount = 0;

function buildFilter(width: number, height: number, tiles: LensTiles, split: boolean): BuiltFilter {
  const id = `wepulse-glass-lens-${++filterCount}`;
  const host = svgNode('svg', {
    'aria-hidden': 'true',
    width: 0,
    height: 0,
    style: 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;pointer-events:none',
  });
  const filter = svgNode(
    'filter',
    {
      id,
      filterUnits: 'userSpaceOnUse',
      'color-interpolation-filters': 'sRGB',
      x: 0,
      y: 0,
      width,
      height,
    },
    host,
  );
  svgNode('feFlood', { 'flood-color': 'rgb(128,128,128)', result: 'flat' }, filter);
  const rects = lensLayout(width, height, tiles.size);
  const pieces = rects.map(([x, y, w, h], index) =>
    svgNode(
      'feImage',
      { href: tiles.urls[index]!, preserveAspectRatio: 'none', x, y, width: w, height: h, result: `t${index}` },
      filter,
    ),
  );
  const merge = svgNode('feMerge', { result: 'map' }, filter);
  svgNode('feMergeNode', { in: 'flat' }, merge);
  rects.forEach((_, index) => svgNode('feMergeNode', { in: `t${index}` }, merge));

  const passes: { el: SVGFEDisplacementMapElement }[] = [];
  const addPass = () => {
    passes.push({
      el: svgNode(
        'feDisplacementMap',
        { in: 'SourceGraphic', in2: 'map', xChannelSelector: 'R', yChannelSelector: 'G', scale: 0 },
        filter,
      ),
    });
  };
  if (split) {
    (['r', 'g', 'b'] as const).forEach((name, channel) => {
      addPass();
      const keep = Array.from({ length: 20 }, (_, cell) => Number(cell === channel * 6 || cell === 18)).join(' ');
      svgNode('feColorMatrix', { type: 'matrix', values: keep, result: name }, filter);
    });
    svgNode('feBlend', { in: 'r', in2: 'g', mode: 'screen' }, filter);
    svgNode('feBlend', { in2: 'b', mode: 'screen' }, filter);
  } else {
    addPass();
  }
  document.body.append(host);
  return { id, host, filter, pieces, passes, tiles };
}

function placeFilter(lens: BuiltFilter, width: number, height: number): void {
  lens.filter.setAttribute('width', String(width));
  lens.filter.setAttribute('height', String(height));
  lensLayout(width, height, lens.tiles.size).forEach(([x, y, w, h], index) => {
    const piece = lens.pieces[index]!;
    piece.setAttribute('x', String(x));
    piece.setAttribute('y', String(y));
    piece.setAttribute('width', String(w));
    piece.setAttribute('height', String(h));
  });
}

export function liquidGlass(el: HTMLElement, options: Partial<LensOptions> = {}): LensInstance {
  let opts: LensOptions = { ...LENS_DEFAULTS, ...options };
  const supported = isLensSupported();
  let current: { key: string; lens: BuiltFilter; width: number; height: number } | null = null;
  let token = 0;
  let frame = 0;
  let lastChange = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let observer: ResizeObserver | null = null;
  let destroyed = false;

  const clear = () => {
    token += 1;
    el.style.removeProperty(opts.property);
    current?.lens.host.remove();
    current = null;
  };

  const setScale = (lens: BuiltFilter, bezel: number) => {
    const scale = 2 * opts.edge * bezel;
    const split = lens.passes.length > 1;
    lens.passes.forEach((p, channel) => {
      const share = split ? 1 + (1 - channel) * opts.dispersion : 1;
      p.el.setAttribute('scale', (scale * share).toFixed(1));
    });
  };

  async function fit() {
    frame = 0;
    if (destroyed || !el.isConnected) return;
    // 自愈：React 重设内联 style 时可能把命令式写入的 --glass-lens 覆盖掉；
    // 若实例仍持有有效 filter 但变量丢失，立即补回（仅缺失时写，配合 observer 自收敛不循环）。
    if (current && opts.enabled && el.style.getPropertyValue(opts.property) !== `url(#${current.lens.id})`) {
      el.style.setProperty(opts.property, `url(#${current.lens.id})`);
    }
    const width = Math.round(el.offsetWidth);
    const height = Math.round(el.offsetHeight);
    if (!opts.enabled || width < LENS_MIN_PX || height < LENS_MIN_PX) {
      clear();
      return;
    }
    const style = getComputedStyle(el);
    const cssRadius = Number.parseFloat(style.borderTopLeftRadius) || 0;
    const radius = Math.round(Math.min(opts.radius ?? cssRadius, width / 2, height / 2));
    const corner = opts.corner ?? cornerExponent(style.getPropertyValue('corner-top-left-shape'));
    const bezel = Math.round(Math.max(4, Math.min(opts.rim, Math.min(width, height) / 3.5)));
    const split = opts.dispersion > 0;
    const key = `${radius}:${bezel}:${corner.toFixed(3)}:${opts.power.toFixed(3)}:${split}`;
    api.bezel = bezel;

    if (current?.key === key) {
      if (current.width !== width || current.height !== height) {
        placeFilter(current.lens, width, height);
        current.width = width;
        current.height = height;
      }
      setScale(current.lens, bezel);
      return;
    }

    const now = performance.now();
    const settling = current && now - lastChange < SETTLE_MS;
    lastChange = now;
    if (settling) {
      if (current && (current.width !== width || current.height !== height)) {
        placeFilter(current.lens, width, height);
        current.width = width;
        current.height = height;
      }
      if (current) setScale(current.lens, bezel);
      clearTimeout(settle);
      settle = setTimeout(schedule, SETTLE_MS);
      return;
    }

    if (current && (current.width !== width || current.height !== height)) {
      placeFilter(current.lens, width, height);
      current.width = width;
      current.height = height;
      setScale(current.lens, bezel);
    }

    const mine = ++token;
    const tiles = await lensTiles(radius, bezel, corner, opts.power);
    if (mine !== token || destroyed || !el.isConnected) return;
    const lens = buildFilter(width, height, tiles, split);
    setScale(lens, bezel);
    const previous = current;
    current = { key, lens, width, height };
    el.style.setProperty(opts.property, `url(#${lens.id})`);
    if (previous) requestAnimationFrame(() => requestAnimationFrame(() => previous.lens.host.remove()));
  }

  function schedule() {
    if (!frame && !destroyed) frame = requestAnimationFrame(fit);
  }

  const api: LensInstance = {
    supported,
    bezel: 0,
    update(next: Partial<LensOptions> = {}) {
      opts = { ...opts, ...next };
      schedule();
    },
    refresh: () => schedule(),
    destroy,
  };

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    observer?.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    clear();
  }

  if (!supported) {
    return { ...api, update: () => {}, refresh: () => {}, destroy: () => {} };
  }

  observer = new ResizeObserver(schedule);
  observer.observe(el);
  schedule();
  return api;
}
