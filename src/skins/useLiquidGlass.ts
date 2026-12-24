/**
 * 液态玻璃运行时控制器（Glasswork lens + adapt）。
 *
 * 材质哲学（参考 Levi 卧云 5.0 凸透镜演示与 Apple HIG）：
 * - 玻璃是「薄、平、低着色」的透镜，不是「气泡」：折射集中在窄窄的边缘弧带，中心保持清澈低模糊；
 *   色散只在最外缘留极细一丝（0.04~0.08），绝不做彩虹描边；表面不放斜向油膜光纹与鼠标大白雾团。
 * - 折射 lens 只挂在独立悬浮的玻璃外板（清单面板、灵动岛胶囊、便签、设置窗、实时样片），
 *   内层卡片/行/按钮不挂 lens 也不各自采样变浓淡——避免「玻璃套玻璃」和「深浅补丁感」。
 * - 真机桌面壁纸浏览器无法读取像素：由原生 Acrylic 模糊桌面，前端用 tintFloor 给极端白/黑背景的安全下限。
 */

import { useEffect } from 'react';
import { USE_MOCK } from '../ipc/client';
import { liquidGlass, isLensSupported, type LensInstance, type LensOptions } from './liquidLens';
import { computeSurfaceTone, tintFloorExact, summarizeGrid, pickInk, type RGB, type InkKind } from './liquidAdapt';
import { useAppearance } from './appearance';
import { getLook } from './model';

const LENS_SELECTOR = '.wp-panel, .wp-capsule, .wp-note, .wp-settings, .wp-settings--onboard, .wp-live-card';
const ADAPT_SELECTOR = '.wp-panel, .wp-capsule, .wp-note, .wp-toast, .wp-live-card, .wp-settings, .wp-settings--onboard';

const XS = [0.18, 0.34, 0.5, 0.66, 0.82];
const YS = [0.24, 0.5, 0.76];

/**
 * 透镜参数：胶囊高度小，rim 必须窄（约 20px）才能只弯折上下弧边、留出平坦清澈的中带；
 * 色散严格克制，避免变成肥皂泡彩虹圈。
 */
export function lensParamsForStyle(style: number, capsule = false): Partial<LensOptions> {
  if (style === 2) {
    return capsule
      ? { rim: 22, edge: 1.18, power: 2.3, dispersion: 0.09 }
      : { rim: 52, edge: 1.32, power: 2.2, dispersion: 0.13 };
  }
  return capsule
    ? { rim: 20, edge: 1.0, power: 2.5, dispersion: 0.04 }
    : { rim: 40, edge: 1.08, power: 2.5, dispersion: 0.06 };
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
    const active = prefs.skin === 'glass' && USE_MOCK && lensOn && style !== 1 && isLensSupported();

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
      const paramsByKind = {
        board: lensParamsForStyle(style, false),
        capsule: lensParamsForStyle(style, true),
      };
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
        const params = el.classList.contains('wp-capsule') ? paramsByKind.capsule : paramsByKind.board;
        const key = `${params.rim}|${params.edge}|${params.power}|${params.dispersion}`;
        const existing = instances.get(el) as (LensInstance & { __paramsKey?: string }) | undefined;
        if (existing) {
          if (existing.__paramsKey !== key) {
            existing.update(params);
            existing.__paramsKey = key;
          }
        } else {
          const inst = liquidGlass(el, params) as LensInstance & { __paramsKey?: string };
          inst.__paramsKey = key;
          instances.set(el, inst);
        }
      }
    };
    const schedule = () => {
      if (!queued) queued = requestAnimationFrame(sync);
    };

    sync();
    const mo = new MutationObserver((records) => {
      // 仅在外部改动 style 且丢了 lens 变量、或子节点增删时触发 sync，避免自写属性死循环
      const needSync = records.some((r) => {
        if (r.type === 'childList') return true;
        const el = r.target as HTMLElement;
        return el.classList?.contains('wp-panel') || el.classList?.contains('wp-capsule') || el.classList?.contains('wp-live-card') || el.classList?.contains('wp-settings') || el.classList?.contains('wp-note');
      });
      if (needSync) schedule();
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(queued);
      destroyAll();
    };
  }, [prefs.skin, style, lensOn]);

  // 2) 每个外层玻璃板按自己背后的景物独立调节浓度、饱和保留与 --floor 对比度下限
  useEffect(() => {
    if (prefs.skin !== 'glass') return;
    const root = document.documentElement;
    let stop = false;
    let sampler: ReturnType<typeof createWallpaperSampler> | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let lastSig = new WeakMap<HTMLElement, string>();

    const run = async (rebuildSampler = false) => {
      if (stop || prefs.skin !== 'glass') return;
      if (USE_MOCK && (!sampler || rebuildSampler)) {
        const { getMockWallpaper } = await import('./mockWallpaper');
        if (stop) return;
        sampler = createWallpaperSampler(getMockWallpaper().canvas);
      }
      if (USE_MOCK && sampler) sampler.capture();

      const pale = root.dataset.pale === 'true';
      const baseHex = root.style.getPropertyValue('--sk-base').trim() || '#0b2434';
      const mix = (a: string, b: string, t: number): RGB => {
        const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
        const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
        return [0, 1, 2].map((i) => pa[i]! * (1 - t) + pb[i]! * t) as RGB;
      };
      const surfaces = document.querySelectorAll<HTMLElement>(ADAPT_SELECTOR);
      surfaces.forEach((el) => {
        const sample = USE_MOCK && sampler ? sampler.sampleAt(el.getBoundingClientRect()) : null;
        // 面板等大块面统一锁定配色墨色（稳定不花）；灵动岛胶囊因内部只有两行字与图标，按正下方亮度独立选水滴浅玻/烟玻
        let ink: InkKind = pale ? 'dark' : 'light';
        if (el.classList.contains('wp-capsule') && panelLook.guard && sample) {
          const prevCap = el.dataset.capInk as InkKind | undefined;
          ink = pickInk(sample.luminance, prevCap ?? null, 0.46, 0.06);
        } else if (el.classList.contains('wp-capsule')) {
          ink = pale ? 'dark' : 'light';
        }
        if (el.classList.contains('wp-capsule')) {
          if (el.dataset.capInk !== ink) el.dataset.capInk = ink;
        }
        if (el.dataset.glassInk) delete el.dataset.glassInk;
        const tintRGB = ink === 'dark'
          ? mix('#ffffff', baseHex, 0.06)
          : mix(baseHex, '#1b6b82', 0.34);
        const briFactor = style === 1 ? (ink === 'dark' ? 1.08 : 0.86) : ink === 'dark' ? 1.06 : 1.12;
        // 灵动岛胶囊文字带同色辉光托底，底色目标对比度取 4.6 即可让 tint 极薄如水光
        const isCap = el.classList.contains('wp-capsule');
        const capFloor = sample
          ? tintFloorExact(ink === 'dark' ? sample.lowColor ?? sample.color : sample.highColor ?? sample.color, ink, tintRGB, briFactor, 4.6)
          : tintFloorExact(ink === 'dark' ? [0, 0, 0] : [255, 255, 255], ink, tintRGB, briFactor, 4.6);
        const tone =
          isCap && sample !== null
            ? { density: computeSurfaceTone({ sample, ink, tintRGB, briFactor, autoDensity: panelLook.guard, fallbackDensity: 0.3 }).density, keep: 1, floor: capFloor }
            : sample !== null
            ? computeSurfaceTone({
                sample,
                ink,
                tintRGB,
                briFactor,
                autoDensity: panelLook.guard,
                fallbackDensity: 0.36,
              })
            : {
                density: panelLook.guard ? 0.36 : 0.4,
                keep: 1,
                floor: tintFloorExact(ink === 'dark' ? [0, 0, 0] : [255, 255, 255], ink, tintRGB, briFactor),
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
    const onWallpaperChange = () => {
      void run(true);
    };
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
    window.addEventListener('wepulse:wallpaper-change', onWallpaperChange);
    return () => {
      stop = true;
      clearInterval(timer);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('wepulse:wallpaper-change', onWallpaperChange);
      document.querySelectorAll<HTMLElement>(ADAPT_SELECTOR).forEach((el) => {
        el.style.removeProperty('--density');
        el.style.removeProperty('--keep');
        el.style.removeProperty('--floor');
        delete el.dataset.glassInk;
        delete el.dataset.capInk;
      });
      lastSig = new WeakMap();
    };
  }, [prefs.skin, panelLook.guard, panelLook.tone, panelLook.colors, style]);
}
