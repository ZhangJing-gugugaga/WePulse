/**
 * 液态玻璃运行时控制器（Glasswork lens + adapt + Kubai 光源光泽层）。
 *
 * 分层原则（遵循 kubai-liquid-glass skill）：
 * - 折射 lens 只挂在独立悬浮的厚玻璃外板（清单面板、灵动岛胶囊、便签、设置实时样片），
 *   且仅在 Chromium 支持 backdrop-filter:url()、处于浏览器页面内壁纸环境（USE_MOCK）、
 *   用户未关折射且非「柔雾磨砂」档时启用；列表行、按钮、嵌套卡片、菜单不挂 SVG filter（省 GPU、不串 map）。
 * - 真机桌面壁纸浏览器无法读取像素：由原生 Acrylic 模糊桌面，前端使用 tintFloor 在极端白/黑背景下的安全下限。
 * - 光源跟随：只更新悬停表面自身的 --glare-dx / --glare-dy / --glare-on，由 200% 伪元素用 transform 移动，
 *   不重排文字、不给父级写继承变量（参考 holo-card §8 性能约束）。
 */

import { useEffect } from 'react';
import { USE_MOCK } from '../ipc/client';
import { liquidGlass, isLensSupported, type LensInstance, type LensOptions } from './liquidLens';
import { computeSurfaceTone, tintFloorExact, summarizeGrid, type RGB, type InkKind } from './liquidAdapt';
import { useAppearance } from './appearance';
import { getLook } from './model';
import { motionOff } from './motion';

const LENS_SELECTOR = '.wp-panel, .wp-capsule, .wp-note, .wp-live-card';
const ADAPT_SELECTOR =
  '.wp-panel, .wp-capsule, .wp-note, .wp-toast, .wp-live-card, .wp-settings, .wp-settings .wp-card';
const GLARE_SELECTOR =
  '.wp-panel, .wp-capsule, .wp-note, .wp-settings .wp-card, .wp-live-card, dialog.wp-more, dialog.wp-row-menu';

const XS = [0.18, 0.34, 0.5, 0.66, 0.82];
const YS = [0.24, 0.5, 0.76];

function lensParamsForStyle(style: number): Partial<LensOptions> {
  if (style === 2) return { rim: 62, edge: 1.45, power: 2.2, dispersion: 0.24 };
  return { rim: 44, edge: 1.15, power: 2.6, dispersion: 0.15 };
}

/** 用离屏小画布缓存模拟壁纸的 cover 布局像素，供 5×3 网格快速采样。 */
function createWallpaperSampler(source: HTMLCanvasElement) {
  const SCALE = 0.125;
  const small = document.createElement('canvas');
  const ctx = small.getContext('2d', { willReadFrequently: true })!;
  let sw = 1;
  let sh = 1;
  let ready = false;

  const capture = () => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    sw = Math.max(1, Math.round(vw * SCALE));
    sh = Math.max(1, Math.round(vh * SCALE));
    if (small.width !== sw) small.width = sw;
    if (small.height !== sh) small.height = sh;
    const scale = Math.max(sw / source.width, sh / source.height);
    const dw = source.width * scale;
    const dh = source.height * scale;
    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(source, (sw - dw) / 2, (sh - dh) / 2, dw, dh);
    ready = true;
  };

  const sampleAt = (box: DOMRect): ReturnType<typeof summarizeGrid> => {
    if (!ready) return null;
    const data = ctx.getImageData(0, 0, sw, sh).data;
    const pts: RGB[] = [];
    for (const fy of YS) {
      for (const fx of XS) {
        const px = Math.min(sw - 1, Math.max(0, Math.round((box.left + box.width * fx) * SCALE)));
        const py = Math.min(sh - 1, Math.max(0, Math.round((box.top + box.height * fy) * SCALE)));
        const i = (py * sw + px) * 4;
        pts.push([data[i]!, data[i + 1]!, data[i + 2]!]);
      }
    }
    return summarizeGrid(pts);
  };

  capture();
  return { capture, sampleAt };
}

export function useLiquidGlassController(): void {
  const prefs = useAppearance();
  const panelLook = getLook(prefs, 'panel');
  const style = panelLook.style;
  const lensOn = panelLook.lens !== false;

  // 1) 折射 lens 生命周期（MutationObserver 跟进设置样片等动态出现的表面）
  useEffect(() => {
    const instances = new Map<Element, LensInstance>();
    const active =
      prefs.skin === 'glass' && USE_MOCK && lensOn && style !== 1 && isLensSupported();

    const destroyAll = () => {
      for (const inst of instances.values()) inst.destroy();
      instances.clear();
    };

    if (!active) {
      destroyAll();
      return;
    }

    let queued = 0;
    const sync = () => {
      queued = 0;
      const params = lensParamsForStyle(style);
      const targets = new Set<HTMLElement>(
        Array.from(document.querySelectorAll<HTMLElement>(LENS_SELECTOR)),
      );
      for (const [el, inst] of instances) {
        if (!targets.has(el as HTMLElement) || !el.isConnected) {
          inst.destroy();
          instances.delete(el);
        }
      }
      for (const el of targets) {
        const existing = instances.get(el);
        if (existing) existing.update(params);
        else instances.set(el, liquidGlass(el, params));
      }
    };
    const schedule = () => {
      if (!queued) queued = requestAnimationFrame(sync);
    };

    sync();
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(queued);
      destroyAll();
    };
  }, [prefs.skin, style, lensOn]);

  // 2) 每个玻璃表面按自己背后的景物独立调节浓度、饱和保留与 --floor 对比度下限
  useEffect(() => {
    if (prefs.skin !== 'glass') return;
    const root = document.documentElement;
    let stop = false;
    let sampler: ReturnType<typeof createWallpaperSampler> | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let lastSig = new WeakMap<HTMLElement, string>();

    const run = async () => {
      if (stop || prefs.skin !== 'glass') return;
      if (USE_MOCK && !sampler) {
        const { getMockWallpaper } = await import('./mockWallpaper');
        if (stop) return;
        sampler = createWallpaperSampler(getMockWallpaper().canvas);
      }
      if (USE_MOCK && sampler) sampler.capture();

      const pale = root.dataset.pale === 'true';
      const ink: InkKind = pale ? 'dark' : 'light';
      const baseHex = root.style.getPropertyValue('--sk-base').trim() || '#0b2434';
      const mix = (a: string, b: string, t: number): RGB => {
        const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
        const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
        return [0, 1, 2].map((i) => pa[i]! * (1 - t) + pb[i]! * t) as RGB;
      };
      // 与 CSS --m-tint 公式一致：深玻璃 base*78% + #0b2c3d*22%；浅玻璃 #fff*86% + base*14%
      const tintRGB = pale ? mix('#ffffff', baseHex, 0.14) : mix(baseHex, '#0b2c3d', 0.22);
      const briFactor = style === 1 ? (pale ? 1.15 : 0.74) : pale ? 1.07 : 0.9;
      const surfaces = document.querySelectorAll<HTMLElement>(ADAPT_SELECTOR);
      surfaces.forEach((el) => {
        const sample = USE_MOCK && sampler ? sampler.sampleAt(el.getBoundingClientRect()) : null;
        const tone =
          sample !== null
            ? computeSurfaceTone({
                sample,
                ink,
                tintRGB,
                briFactor,
                autoDensity: panelLook.guard,
                fallbackDensity: 0.42,
              })
            : {
                // 真机读不到桌面壁纸像素：按极端纯白/纯黑背景 + 真实 tintRGB 精确求安全底线
                density: panelLook.guard ? 0.42 : 0.45,
                keep: 1,
                floor: tintFloorExact(pale ? [0, 0, 0] : [255, 255, 255], ink, tintRGB, briFactor),
              };
        const sig = `${tone.density.toFixed(2)}|${tone.keep.toFixed(2)}|${tone.floor.toFixed(3)}`;
        if (lastSig.get(el) === sig) return;
        lastSig.set(el, sig);
        el.style.setProperty('--density', tone.density.toFixed(3));
        el.style.setProperty('--keep', tone.keep.toFixed(3));
        el.style.setProperty('--floor', tone.floor.toFixed(3));
      });
    };

    void run();
    timer = setInterval(() => void run(), 900);
    const onScrollOrResize = () => void run();
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
    return () => {
      stop = true;
      clearInterval(timer);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
      document.querySelectorAll<HTMLElement>(ADAPT_SELECTOR).forEach((el) => {
        el.style.removeProperty('--density');
        el.style.removeProperty('--keep');
        el.style.removeProperty('--floor');
      });
      lastSig = new WeakMap();
    };
  }, [prefs.skin, panelLook.guard, panelLook.tone, panelLook.colors, style]);

  // 3) 光源跟随镜面反光（transform-only，reduced-motion 与关闭装饰时停用）
  useEffect(() => {
    if (prefs.skin !== 'glass' || panelLook.ornament === false || motionOff()) return;
    let current: HTMLElement | null = null;
    let raf = 0;
    let pending: { el: HTMLElement; cx: number; cy: number } | null = null;

    const reset = (el: HTMLElement | null) => {
      if (el) el.style.setProperty('--glare-on', '0');
    };
    const flush = () => {
      raf = 0;
      if (!pending) return;
      pending.el.style.setProperty('--glare-cx', `${pending.cx.toFixed(2)}%`);
      pending.el.style.setProperty('--glare-cy', `${pending.cy.toFixed(2)}%`);
      pending = null;
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const target = e.target as Element | null;
      const surface = target?.closest?.<HTMLElement>(GLARE_SELECTOR) ?? null;
      if (surface !== current) {
        reset(current);
        current = surface;
      }
      if (!surface) return;
      const r = surface.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const cx = Math.max(-10, Math.min(110, ((e.clientX - r.left) / r.width) * 100));
      const cy = Math.max(-10, Math.min(110, ((e.clientY - r.top) / r.height) * 100));
      surface.style.setProperty('--glare-on', '1');
      pending = { el: surface, cx, cy };
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const onLeave = () => {
      reset(current);
      current = null;
    };
    document.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    window.addEventListener('blur', onLeave);
    return () => {
      cancelAnimationFrame(raf);
      reset(current);
      document.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('blur', onLeave);
    };
  }, [prefs.skin, panelLook.ornament]);
}
