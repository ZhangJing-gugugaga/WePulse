/**
 * 纯前端预览专用的模拟桌面壁纸（仅在 USE_MOCK 下挂载）。
 *
 * 为什么画「密集文字行 + 锐利窗口边缘」而不是纯渐变色球：
 * Levi 的液态玻璃演示能一眼看出折射，是因为玻璃后面有锐利可读的文字与线条——
 * 透镜边缘把字弯折放大、中心保持清澈。实心大色球看不出边缘位移。
 *
 * 提供三档桌面场景，供外观设置里一键切换体验玻璃在不同壁纸下的折射与自动浓淡：
 * - aurora：彩色极光桌面 + 模拟编辑器/文档窗（默认）
 * - daylight：接近 Levi 演示的浅灰白昼桌面 + 锐利大字标题与文档（最适合看薄透镜）
 * - night：深色工作桌面 + 代码窗口 + 暖色光晕（检验深底玻璃提色与对比度）
 */
export type WallpaperVariant = 'aurora' | 'daylight' | 'night';

const W = 1920;
const H = 1200;

const cache = new Map<WallpaperVariant, { canvas: HTMLCanvasElement; url: string }>();
let activeVariant: WallpaperVariant = 'aurora';

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawRibbon(
  ctx: CanvasRenderingContext2D,
  color: string,
  width: number,
  pts: [number, number][],
): void {
  ctx.save();
  ctx.filter = `blur(${Math.round(width * 0.42)}px)`;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const xc = (pts[i]![0] + pts[i + 1]![0]) / 2;
    const yc = (pts[i]![1] + pts[i + 1]![1]) / 2;
    ctx.quadraticCurveTo(pts[i]![0], pts[i]![1], xc, yc);
  }
  ctx.stroke();
  ctx.restore();
}

function drawWindow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  dark: boolean,
  seed: number,
  titleLines = 0,
): void {
  const rand = seeded(seed);
  ctx.save();
  // 窗口柔和投影与圆角
  ctx.shadowColor = 'rgba(8, 20, 40, 0.24)';
  ctx.shadowBlur = 48;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = dark ? '#161b24' : '#f8fafc';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 14);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.1)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.clip();

  // 标题栏 + 三圆点
  ctx.fillStyle = dark ? '#1d2430' : '#eef2f6';
  ctx.fillRect(x, y, w, 38);
  const dots = ['#ff5f57', '#febc2e', '#28c840'];
  dots.forEach((c, i) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(x + 22 + i * 19, y + 19, 5.5, 0, Math.PI * 2);
    ctx.fill();
  });
  // 标题栏小标题条
  ctx.fillStyle = dark ? 'rgba(220,230,245,0.35)' : 'rgba(30,41,59,0.3)';
  ctx.beginPath();
  ctx.roundRect(x + w / 2 - 60, y + 14, 120, 10, 5);
  ctx.fill();

  // 左侧栏
  const sideW = Math.round(w * 0.22);
  ctx.fillStyle = dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.035)';
  ctx.fillRect(x, y + 38, sideW, h - 38);
  for (let r = 0; r < 9; r++) {
    const ly = y + 62 + r * 28;
    ctx.fillStyle =
      r === 2
        ? dark
          ? 'rgba(120,200,255,0.55)'
          : 'rgba(37,99,235,0.55)'
        : dark
          ? 'rgba(220,230,245,0.24)'
          : 'rgba(51,65,85,0.22)';
    ctx.beginPath();
    ctx.roundRect(x + 18, ly, sideW - 34 - rand() * 26, 9, 4);
    ctx.fill();
  }

  // 正文密集文字行（词块拼接，边缘折射时像真实字行一样被折弯）
  const contentX = x + sideW + 26;
  const contentW = w - sideW - 52;
  const inkMain = dark ? 'rgba(226,232,240,0.78)' : 'rgba(30,41,59,0.72)';
  const inkSub = dark ? 'rgba(203,213,225,0.48)' : 'rgba(71,85,105,0.45)';

  if (titleLines > 0) {
    // 大标题字块（模拟 Levi 的 Liquid Glass 大黑字）
    ctx.fillStyle = dark ? '#e2e8f0' : '#1e293b';
    ctx.font = `700 ${titleLines}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText('Design Notes', contentX, y + 38 + 66);
    ctx.font = `600 ${Math.round(titleLines * 0.32)}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = inkSub;
    ctx.fillText('Refraction  ·  Clarity  ·  Material', contentX, y + 38 + 96);
  }

  const startY = y + 38 + (titleLines > 0 ? 128 : 30);
  for (let r = 0; r < Math.floor((h - (startY - y) - 24) / 16); r++) {
    let cx = contentX;
    const lineEnd = contentX + contentW * (r % 7 === 6 ? 0.42 + rand() * 0.3 : 0.94);
    ctx.fillStyle = r % 6 === 0 ? inkMain : inkSub;
    while (cx < lineEnd) {
      const wordW = 14 + rand() * 46;
      const ww = Math.min(wordW, lineEnd - cx);
      if (ww < 5) break;
      ctx.beginPath();
      ctx.roundRect(cx, startY + r * 16, ww, r % 6 === 0 ? 7 : 5.5, 2);
      ctx.fill();
      cx += ww + 7 + rand() * 4;
    }
  }
  ctx.restore();
}

function buildWallpaper(variant: WallpaperVariant): { canvas: HTMLCanvasElement; url: string } {
  const hit = cache.get(variant);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  if (variant === 'aurora') {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#1b3a5b');
    g.addColorStop(0.45, '#2d6a88');
    g.addColorStop(1, '#4d4a78');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    drawRibbon(ctx, 'rgba(255, 178, 118, 0.85)', 190, [[-100, 980], [420, 620], [920, 360], [1500, 120], [2050, 80]]);
    drawRibbon(ctx, 'rgba(92, 224, 210, 0.78)', 170, [[-120, 360], [460, 520], [1050, 780], [1680, 1040], [2040, 1160]]);
    drawRibbon(ctx, 'rgba(120, 170, 255, 0.85)', 240, [[300, -120], [760, 340], [1320, 560], [1980, 760]]);
    drawRibbon(ctx, 'rgba(255, 214, 150, 0.42)', 80, [[-80, 880], [560, 520], [1200, 280], [1900, 120]]);

    drawWindow(ctx, 80, 90, 920, 660, false, 11);
    drawWindow(ctx, 1180, 150, 660, 820, true, 23);
    drawWindow(ctx, 210, 850, 880, 270, false, 37);
    drawWindow(ctx, 1240, 1010, 540, 160, false, 51);
  } else if (variant === 'daylight') {
    ctx.fillStyle = '#eef1f4';
    ctx.fillRect(0, 0, W, H);
    // 柔和天光与局部色彩岛（像 Levi 演示底图那样干净但有颜色可折射）
    drawRibbon(ctx, 'rgba(126, 184, 255, 0.55)', 220, [[-100, 240], [420, 180], [980, 260], [1560, 160], [2060, 220]]);
    drawRibbon(ctx, 'rgba(255, 196, 150, 0.5)', 180, [[100, 1080], [620, 920], [1240, 1020], [1920, 880]]);
    drawRibbon(ctx, 'rgba(134, 232, 212, 0.48)', 160, [[-80, 640], [520, 700], [1180, 640], [2000, 720]]);

    // 背景上的大字号锐利装饰文字（透镜滑过时文字边缘弯折最醒目）
    ctx.fillStyle = 'rgba(24, 32, 44, 0.88)';
    ctx.font = '800 128px "Segoe UI", system-ui, sans-serif';
    ctx.fillText('Liquid Glass', 90, 220);
    ctx.fillText('Clarity & Light', 1060, 1080);
    ctx.font = '700 56px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(35, 70, 120, 0.7)';
    ctx.fillText('Refraction', 1130, 300);
    ctx.fillText('Thin · Flat · Clear', 130, 620);

    drawWindow(ctx, 120, 320, 780, 540, false, 71, 44);
    drawWindow(ctx, 1080, 360, 720, 540, true, 83);
    drawWindow(ctx, 480, 740, 820, 380, false, 97, 36);
  } else {
    ctx.fillStyle = '#0d131c';
    ctx.fillRect(0, 0, W, H);
    drawRibbon(ctx, 'rgba(255, 156, 88, 0.52)', 220, [[1400, -80], [1560, 340], [1740, 760], [1960, 1180]]);
    drawRibbon(ctx, 'rgba(56, 189, 248, 0.45)', 240, [[-80, 180], [420, 360], [880, 680], [1380, 1080]]);
    drawRibbon(ctx, 'rgba(99, 102, 241, 0.35)', 200, [[600, -80], [840, 380], [680, 900]]);

    drawWindow(ctx, 90, 100, 860, 780, true, 113);
    drawWindow(ctx, 1040, 80, 790, 620, true, 131);
    drawWindow(ctx, 1010, 780, 780, 330, false, 149);
    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
    ctx.font = '800 92px "Segoe UI", system-ui, sans-serif';
    ctx.fillText('Deep Focus', 130, 1040);
  }

  // 底部 Dock 栏（真桌面参照物）
  const dockW = 560;
  const dockX = (W - dockW) / 2;
  ctx.fillStyle = variant === 'daylight' ? 'rgba(255,255,255,0.62)' : 'rgba(20,28,40,0.38)';
  ctx.beginPath();
  ctx.roundRect(dockX, H - 76, dockW, 58, 16);
  ctx.fill();
  const palette = ['#5ac8fa', '#ff9f5a', '#6be0b8', '#a78bfa', '#f472b6', '#facc15', '#60a5fa', '#34d399', '#fb7185'];
  for (let i = 0; i < 9; i++) {
    ctx.fillStyle = palette[i]!;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.roundRect(dockX + 20 + i * 60, H - 67, 40, 40, 11);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 导出 Blob URL（2MB 以上 dataURL 会被 Chromium CSS 单 token 上限静默丢弃）
  const result = { canvas, url: '' };
  canvas.toBlob((blob) => {
    if (blob) result.url = URL.createObjectURL(blob);
  }, 'image/png');
  cache.set(variant, result);
  return result;
}

export function getMockWallpaper(variant: WallpaperVariant = activeVariant): {
  canvas: HTMLCanvasElement;
  url: string;
} {
  return buildWallpaper(variant);
}

const LS_VARIANT_KEY = 'wepulse.mock.wallpaper.variant';

export function getSavedWallpaperVariant(): WallpaperVariant {
  try {
    const v = localStorage.getItem(LS_VARIANT_KEY);
    if (v === 'daylight' || v === 'night' || v === 'aurora') return v;
  } catch {
    // ignore
  }
  return 'aurora';
}

export function applyMockWallpaper(variant?: WallpaperVariant): void {
  if (typeof document === 'undefined') return;
  if (variant) {
    activeVariant = variant;
    try {
      localStorage.setItem(LS_VARIANT_KEY, variant);
    } catch {
      // ignore
    }
  } else {
    activeVariant = getSavedWallpaperVariant();
  }
  const v = activeVariant;
  getMockWallpaper(v);
  document.documentElement.dataset.wallpaper = v;
  // 确保固定全屏壁纸 <img> 存在（z-index: 0 位于 #root 之下；#root 在 mock 下 position:relative; z-index:1）
  let img = document.getElementById('wp-mock-wallpaper-img') as HTMLImageElement | null;
  if (!img) {
    img = document.createElement('img');
    img.id = 'wp-mock-wallpaper-img';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    Object.assign(img.style, {
      position: 'fixed',
      inset: '0',
      width: '100vw',
      height: '100vh',
      objectFit: 'cover',
      zIndex: '0',
      pointerEvents: 'none',
      userSelect: 'none',
      margin: '0',
    } as Partial<CSSStyleDeclaration>);
    document.body.prepend(img);
  }
  const root = document.getElementById('root');
  if (root && getComputedStyle(root).position === 'static') {
    root.style.position = 'relative';
    root.style.zIndex = '1';
  }
  const applySrc = (url: string) => {
    if (!url) return;
    if (img && img.dataset.variant !== v) {
      img.src = url;
      img.dataset.variant = v;
    }
  };
  // 异步 Blob URL 首次生成好后回填
  const poll = () => {
    const fresh = getMockWallpaper(v);
    if (fresh.url) applySrc(fresh.url);
    else setTimeout(poll, 40);
  };
  poll();
  window.dispatchEvent(new CustomEvent('wepulse:wallpaper-change', { detail: { variant: v } }));
}
