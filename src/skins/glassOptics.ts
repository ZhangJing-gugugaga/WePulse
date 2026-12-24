import { useEffect, type RefObject } from 'react';
import { motionOff } from './motion';

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function roundOf(el: HTMLElement): number {
  const radius = parseFloat(getComputedStyle(el).borderRadius) || 0;
  return Math.min(el.offsetWidth / 2, el.offsetHeight / 2, radius);
}

/** 沿圆角矩形外轮廓按弧长采样坐标（复刻原型 perimeter）。 */
function perimeter(el: HTMLElement) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const r = roundOf(el);
  const a = Math.max(0, w - 2 * r);
  const b = Math.max(0, h - 2 * r);
  const q = (Math.PI * r) / 2;
  const half = a + b + q * 2;
  const total = half * 2;

  function point(s: number): [number, number] {
    const pos = ((s % total) + total) % total;
    if (pos >= half) {
      const [x, y] = point(pos - half);
      return [w - x, h - y];
    }
    if (pos < a) return [r + pos, 0];
    if (pos < a + q) {
      const t = r > 0 ? (pos - a) / r : 0;
      return [w - r + r * Math.sin(t), r - r * Math.cos(t)];
    }
    if (pos < a + q + b) return [w, r + pos - a - q];
    const t = r > 0 ? (pos - a - q - b) / r : 0;
    return [w - r + r * Math.cos(t), h - r + r * Math.sin(t)];
  }

  return { w, h, r, point, total };
}

function rimContext(el: HTMLElement, canvas: HTMLCanvasElement) {
  const { w, h, point, total } = perimeter(el);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const targetW = Math.max(1, Math.round(w * dpr));
  const targetH = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  function shine(s: number, power: number, moving = false) {
    if (!ctx || total <= 1 || power <= 0.005) return;
    const stroke = (tail: number, lead: number, width: number, style: string | CanvasGradient, alpha: number, blur = 0) => {
      const path = new Path2D();
      const [sx, sy] = point(s - tail);
      path.moveTo(sx, sy);
      for (let t = -tail + 2; t < lead; t += 2) {
        const [px, py] = point(s + t);
        path.lineTo(px, py);
      }
      const [ex, ey] = point(s + lead);
      path.lineTo(ex, ey);
      ctx.lineWidth = width;
      ctx.strokeStyle = style;
      ctx.globalAlpha = clamp(power * alpha, 0, 1);
      ctx.shadowBlur = blur;
      ctx.stroke(path);
    };

    const [cx, cy] = point(s);
    ctx.shadowColor = '#b7f3ff';
    ctx.lineCap = 'round';
    if (moving) {
      for (let i = 1; i <= 12; i++) {
        const t = i / 12;
        stroke(152 * t, 68 * t, 2.4, '#eaffff', 0.22 * (1 - t) + 0.012);
      }
      stroke(90, 42, 3, '#87dcff', 0.25, 10);
      stroke(28, 19, 3.6, '#e0ffff', 0.51, 8);
      stroke(12, 9, 3, '#fff', 0.9, 5);
      ctx.globalAlpha = clamp(power, 0, 1);
      ctx.save();
      ctx.translate(cx, cy);
      const [nx, ny] = point(s + 1);
      ctx.rotate(Math.atan2(ny - cy, nx - cx));
      ctx.scale(1.12, 0.25);
      const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, 63);
      halo.addColorStop(0, '#f1ffff95');
      halo.addColorStop(0.32, '#9deeff45');
      halo.addColorStop(1, '#6aadff00');
      ctx.fillStyle = halo;
      ctx.shadowBlur = 0;
      ctx.fillRect(-63, -63, 126, 126);
      ctx.restore();
    } else {
      const span = Math.min(125, total * 0.185);
      const fade = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, span * 0.84));
      fade.addColorStop(0, '#ffffff');
      fade.addColorStop(0.1, '#f5fffff0');
      fade.addColorStop(0.32, '#c0f4ff9e');
      fade.addColorStop(0.66, '#c4e1ff36');
      fade.addColorStop(1, '#bceaff00');
      stroke(span, span, 4.2, fade, 0.28, 6);
      stroke(span, span, 2.35, fade, 1);
    }
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }

  return { w, h, point, total, shine };
}

/** 玻璃边缘高精追光（主边 + 鼠标在面板内时对角折射边）。 */
export function useGlassRim(
  hostRef: RefObject<HTMLElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  enabled: boolean,
  lightStrength: number,
) {
  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const clear = () => {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
    if (!enabled || lightStrength <= 0 || motionOff()) {
      clear();
      return;
    }

    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    let lastS: number | null = null;

    const draw = () => {
      frame = 0;
      if (!host.offsetWidth || !host.offsetHeight || motionOff()) {
        clear();
        return;
      }
      const r = host.getBoundingClientRect();
      const w = r.width;
      const h = r.height;
      const ctx = rimContext(host, canvas);
      if (!ctx) return;
      if (!pointer) return;

      const x = pointer.x - r.left;
      const y = pointer.y - r.top;
      const radius = roundOf(host);
      const distance = Math.hypot(x - clamp(x, radius, w - radius), y - clamp(y, radius, h - radius)) - radius;
      const inside = distance <= 0;
      if (!inside && distance > 240) return;

      const dx = x - w / 2;
      const dy = y - h / 2;
      const scale = Math.max(Math.abs(dx) / Math.max(1, w / 2), Math.abs(dy) / Math.max(1, h / 2), 0.001);
      const u = inside ? w / 2 + dx / scale : x;
      const v = inside ? h / 2 + dy / scale : y;

      let best = Infinity;
      let s = 0;
      for (let j = 0; j < ctx.total; j += 3) {
        const [a, b] = ctx.point(j);
        const d = (u - a) ** 2 + (v - b) ** 2;
        if (d < best) {
          s = j;
          best = d;
        }
      }
      if (inside && Math.hypot(dx, dy) < 12) s = lastS ?? w * 0.4;
      lastS = s;

      const power = inside ? 1 : 0.3 + 0.7 * Math.max(0, 1 - distance / 240);
      ctx.shine(s, power);
      if (inside) ctx.shine(s + ctx.total / 2, 0.85);
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      pointer = { x: e.clientX, y: e.clientY };
      schedule();
    };
    const onClear = () => {
      pointer = null;
      schedule();
    };

    const ro = new ResizeObserver(schedule);
    ro.observe(host);
    document.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onClear);
    window.addEventListener('blur', onClear);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      document.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onClear);
      window.removeEventListener('blur', onClear);
      clear();
    };
  }, [hostRef, canvasRef, enabled, lightStrength]);
}

/** 胶囊/提醒卡弹出时绕圆角边缘跑一圈彗星流光（复刻原型 orbit）。 */
export function playRimOrbit(host: HTMLElement | null, canvas: HTMLCanvasElement | null, enabled: boolean): () => void {
  if (!host || !canvas || !enabled || motionOff()) return () => {};
  let raf = 0;
  const start = performance.now();
  const duration = 1480;

  const step = (now: number) => {
    if (!host.isConnected || !canvas.isConnected || motionOff()) return;
    const t = Math.min(1, (now - start) / duration);
    const ctx = rimContext(host, canvas);
    if (ctx) {
      const intensity = Math.min(1, t * 13, (1 - t) * 8) * (0.85 + 0.15 * Math.cos(4 * Math.PI * t));
      ctx.shine(ctx.total * t + host.offsetWidth * 0.24, intensity, true);
    }
    if (t < 1) {
      raf = requestAnimationFrame(step);
    } else {
      const c2 = canvas.getContext('2d');
      if (c2) c2.clearRect(0, 0, canvas.width, canvas.height);
    }
  };
  raf = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(raf);
    const c2 = canvas.getContext('2d');
    if (c2) c2.clearRect(0, 0, canvas.width, canvas.height);
  };
}

/** 更新玻璃待办行悬停光刃坐标（顶部跟随鼠标、底部镜像反向滑动）。 */
export function updateGlassRowRay(target: EventTarget | null, clientX: number) {
  const row = (target as HTMLElement | null)?.closest?.<HTMLElement>('.wp-row, .wp-live-row');
  if (!row) return;
  const r = row.getBoundingClientRect();
  if (r.width <= 0) return;
  row.style.setProperty('--sk-ray', `${clamp((100 * (clientX - r.left)) / r.width, 16, 84)}%`);
}
