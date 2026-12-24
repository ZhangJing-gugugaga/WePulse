/**
 * 纯前端预览（USE_MOCK）专用模拟桌面壁纸。
 *
 * 为什么用 Canvas 生成而不是纯 CSS 渐变：
 * 1. Canvas 位图可被 `getImageData` 采样，供 Glasswork 的 5×3 网格自适应算法真实读取每个玻璃下方的
 *    亮度、纹理与彩度（真机桌面壁纸浏览器读不到，走系统 Acrylic + 保底 tint）。
 * 2. 锐利边缘的极光丝带与模拟桌面窗口让「边缘折射与色散」肉眼可见（光带在厚玻璃边缘弯曲、色散）。
 *
 * 真机 Tauri 环境绝不调用（USE_MOCK 为 false 时直接跳过）。
 */

const W = 1600;
const H = 1000;

let cachedCanvas: HTMLCanvasElement | null = null;

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function getMockWallpaper(): { canvas: HTMLCanvasElement } {
  if (cachedCanvas) return { canvas: cachedCanvas };
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  // 1. 底色：深海蓝 → 湖蓝 → 紫罗兰 → 暖珊瑚的多段斜向渐变
  const base = ctx.createLinearGradient(0, 0, W, H);
  base.addColorStop(0, '#12315e');
  base.addColorStop(0.32, '#1a6d96');
  base.addColorStop(0.62, '#4a4697');
  base.addColorStop(1, '#c2617a');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

  // 2. 柔和大色团（screen 叠加，制造光影纵深）
  ctx.globalCompositeOperation = 'screen';
  const blooms: [number, number, number, string][] = [
    [W * 0.16, H * 0.22, 520, 'rgba(64, 224, 208, 0.62)'],
    [W * 0.85, H * 0.2, 580, 'rgba(88, 152, 255, 0.65)'],
    [W * 0.6, H * 0.88, 620, 'rgba(255, 154, 108, 0.55)'],
    [W * 0.24, H * 0.84, 480, 'rgba(168, 108, 255, 0.58)'],
  ];
  for (const [x, y, r, color] of blooms) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.globalCompositeOperation = 'source-over';

  // 3. 两条锐利边缘的极光光带（模拟 Tahoe 斜向白色光丝带，折射弯折最明显的主角）
  const drawRibbon = (offset: number, thickness: number, alpha: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-80, 250 + offset);
    ctx.bezierCurveTo(W * 0.28, 90 + offset, W * 0.48, 780 + offset, W + 80, 470 + offset);
    ctx.lineTo(W + 80, 470 + offset + thickness);
    ctx.bezierCurveTo(W * 0.48, 780 + offset + thickness, W * 0.28, 90 + offset + thickness, -80, 250 + offset + thickness);
    ctx.closePath();
    const rg = ctx.createLinearGradient(0, offset, W, 700 + offset);
    rg.addColorStop(0, `rgba(255, 236, 214, ${alpha * 0.85})`);
    rg.addColorStop(0.45, `rgba(196, 248, 255, ${alpha})`);
    rg.addColorStop(1, `rgba(255, 214, 236, ${alpha * 0.9})`);
    ctx.fillStyle = rg;
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 255, 255, ${Math.min(1, alpha * 1.2)})`;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  };
  drawRibbon(0, 46, 0.85);
  drawRibbon(165, 22, 0.48);

  // 4. 模拟桌面上已打开的窗口（有标题栏圆点与清晰文字行，玻璃外缘能把它们弯曲成色散细纹）
  const drawWindow = (x: number, y: number, w: number, h: number, tint: string) => {
    ctx.save();
    ctx.shadowColor = 'rgba(8, 18, 38, 0.32)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 16;
    roundRect(ctx, x, y, w, h, 14);
    ctx.fillStyle = tint;
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRect(ctx, x, y, w, h, 14);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(x, y, w, 32);
    const dots = ['#ff5f57', '#febc2e', '#28c840'];
    dots.forEach((d, i) => {
      ctx.beginPath();
      ctx.arc(x + 20 + i * 18, y + 16, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = d;
      ctx.fill();
    });
    for (let i = 0; i < 6; i++) {
      const ly = y + 58 + i * 26;
      const lw = w * (0.72 - (i % 3) * 0.16);
      ctx.fillStyle = i === 0 ? 'rgba(28, 38, 58, 0.5)' : 'rgba(34, 44, 66, 0.32)';
      roundRect(ctx, x + 22, ly, lw, i === 0 ? 10 : 7, 4);
      ctx.fill();
    }
    ctx.restore();
  };
  drawWindow(70, 88, 420, 250, 'rgba(240, 248, 255, 0.86)');
  drawWindow(W - 500, H - 330, 430, 260, 'rgba(28, 40, 66, 0.82)');
  drawWindow(W - 470, 76, 380, 210, 'rgba(255, 246, 232, 0.88)');

  cachedCanvas = canvas;
  return { canvas };
}

/**
 * 以 <img> 背景层挂载模拟壁纸（Blob URL，不经 CSS token 解析，规避 Chromium ~2MB 自定义属性长度上限）。
 * 固定在视口最底层 z-index:-1，位于所有窗口内容之后、html 画布之前，可被 CSS backdrop-filter 正常采样。
 */
export function applyMockWallpaper(): void {
  if (typeof document === 'undefined') return;
  const id = 'wp-mock-wallpaper-layer';
  if (document.getElementById(id)) return;
  const { canvas } = getMockWallpaper();
  canvas.toBlob((blob) => {
    if (!blob || document.getElementById(id)) return;
    const img = document.createElement('img');
    img.id = id;
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.src = URL.createObjectURL(blob);
    Object.assign(img.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: '100vw',
      height: '100vh',
      objectFit: 'cover',
      pointerEvents: 'none',
      zIndex: '0',
      userSelect: 'none',
    } satisfies Partial<CSSStyleDeclaration>);
    document.body.prepend(img);
  }, 'image/png');
}
