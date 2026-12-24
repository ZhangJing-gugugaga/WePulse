import type { Look, Skin } from './model';

/**
 * 自包含的对比度保障（Node 原生 --test 单测无打包器扩展名解析，故此处仅保留 type-only import）。
 * 与 model.ts 的 readable 目标一致：向白（深底）或向黑（浅底）二分收敛，保证文字对比度 ≥ minRatio。
 */
function luminanceOf(hex: string): number {
  const ch = hexRgb(hex).map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
function ratioOf(a: string, b: string): number {
  const la = luminanceOf(a), lb = luminanceOf(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function readable(base: string, color: string, minRatio = 4.5): string {
  if (ratioOf(base, color) >= minRatio) return color;
  const target = luminanceOf(base) <= 0.179 ? '#ffffff' : '#000000';
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const cand = mixHex(color, target, mid);
    if (ratioOf(base, cand) >= minRatio) hi = mid;
    else lo = mid;
  }
  return mixHex(color, target, hi);
}

/**
 * 皮肤语义色板桥接：
 * 把每套皮肤的底色、强调色、材质倾向映射到全局 `--wp-*` 变量。
 * 设置页卡片/输入框/按钮/开关、弹窗、详情、Toast、便签全部读 `--wp-*`，因此无需逐个类名硬改也能整套换肤。
 */

const hexRgb = (hex: string): [number, number, number] => {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0) as [number, number, number];
};

export function alpha(hex: string, opacity: number): string {
  const [r, g, b] = hexRgb(hex);
  const a = Math.max(0, Math.min(1, opacity));
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

export function mixHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexRgb(a);
  const [br, bg, bb] = hexRgb(b);
  const k = Math.max(0, Math.min(1, t));
  return (
    '#' +
    [ar + (br - ar) * k, ag + (bg - ag) * k, ab + (bb - ab) * k]
      .map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

const SANS = "'Microsoft YaHei UI', 'PingFang SC', 'Segoe UI', system-ui, sans-serif";
const HAND = "'KaiTi', 'STKaiti', 'Kaiti SC', '楷体', serif";
const SERIF = "Georgia, 'Songti SC', 'STSong', 'SimSun', serif";
const MONO = "'Cascadia Mono', 'Consolas', 'Microsoft YaHei UI', monospace";

export interface PaletteContext {
  base: string;
  accent: string;
  fg: string;
  light: boolean;
}

export function buildBridgeVars(skin: Skin, o: Look, ctx: PaletteContext): Record<string, string> {
  const { base, accent, light } = ctx;
  const a = readable(base, accent, 4.5);
  const fg = ctx.fg;
  const secondary = readable(base, light ? '#223844' : '#d6e5ee', 5.5);
  const muted = readable(base, light ? '#3d5562' : '#b4c8d3', 4.5);
  const danger = readable(base, light ? '#a82020' : '#ffa49e', 4.5);
  const warn = readable(base, light ? '#854705' : '#ffd08a', 4.5);
  const ok = readable(base, light ? '#116b45' : '#86e8b2', 4.5);

  const common: Record<string, string> = {
    '--wp-text-1': fg,
    '--wp-text-2': secondary,
    '--wp-text-3': muted,
    '--wp-accent': a,
    '--wp-accent-strong': readable(base, light ? mixHex(a, '#000000', 0.12) : mixHex(a, '#ffffff', 0.16), 4.5),
    '--wp-primary': a,
    '--wp-glass-ink': fg,
    '--wp-pane-link': a,
    '--wp-tone-danger': danger,
    '--wp-tone-warn': warn,
    '--wp-tone-ok': ok,
    '--wp-pane-danger': danger,
    '--wp-pane-warn': warn,
    '--wp-pane-ok': ok,
    '--wp-danger-soft': alpha(danger, light ? 0.1 : 0.16),
    '--wp-warn-soft': alpha(warn, light ? 0.12 : 0.16),
    '--wp-ok-soft': alpha(ok, light ? 0.11 : 0.16),
    '--wp-danger-fill': light ? '#b83232' : '#c94747',
    '--wp-backdrop': light ? 'rgba(20, 30, 40, 0.22)' : 'rgba(0, 0, 0, 0.42)',
    '--wp-switch-off': light ? 'rgba(30, 50, 65, 0.22)' : 'rgba(255, 255, 255, 0.24)',
    '--wp-article-font': SANS,
    '--wp-article-title-font': SANS,
    '--wp-article-title-weight': '600',
  };

  switch (skin) {
    case 'glass': {
      const d = o.density / 100;
      const fillAlpha = light ? 0.45 + (1 - d) * 0.25 : 0.3 + (1 - d) * 0.42;
      return {
        ...common,
        '--wp-canvas': alpha(base, 0.88),
        '--wp-surface-1': alpha(base, light ? 0.55 : 0.5),
        '--wp-surface-2': light ? 'rgba(255,255,255,0.52)' : 'rgba(255,255,255,0.075)',
        '--wp-surface-3': light ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.13)',
        '--wp-sidebar': alpha(base, 0.36),
        '--wp-glass': alpha(base, fillAlpha),
        '--wp-glass-rim': alpha(a, 0.28),
        '--wp-reading-pane': alpha(base, light ? 0.55 : 0.5),
        '--wp-glass-glint': light ? 'rgba(255,255,255,0.4)' : 'rgba(215,248,255,0.1)',
        '--wp-glass-lip': light ? 'rgba(255,255,255,0.88)' : 'rgba(210,246,255,0.42)',
        '--wp-glass-face': `linear-gradient(135deg, ${light ? 'rgba(255,255,255,0.4)' : 'rgba(255,255,255,0.13)'}, transparent 52%, ${alpha(a, 0.06)})`,
        '--wp-title-glow': light ? '0 1px 2px rgba(255,255,255,0.7)' : '0 1px 2px rgba(0,16,28,0.75)',
        '--wp-hairline': light ? 'rgba(12,48,70,0.11)' : 'rgba(205,242,255,0.13)',
        '--wp-hairline-strong': light ? 'rgba(12,48,70,0.22)' : 'rgba(210,246,255,0.28)',
        '--wp-glass-border': light ? 'rgba(255,255,255,0.6)' : 'rgba(200,240,255,0.22)',
        '--wp-glass-hover': light ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.09)',
        '--wp-muted-soft': light ? 'rgba(15,50,75,0.06)' : 'rgba(255,255,255,0.07)',
        '--wp-quote-bg': light ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.05)',
        '--wp-tab-active': light ? 'linear-gradient(180deg,#ffffff,#e8f7f5)' : 'linear-gradient(180deg,rgba(160,240,230,0.22),rgba(120,210,235,0.1))',
        '--wp-tab-active-ring': `inset 0 0 0 1px ${alpha(a, 0.38)}, 0 4px 14px ${alpha(a, 0.12)}`,
        '--wp-shadow-card': light ? '0 8px 24px -12px rgba(10,45,70,0.22), inset 0 1px 0 rgba(255,255,255,0.7)' : '0 10px 26px -12px rgba(0,8,20,0.5), inset 0 1px 0 rgba(220,250,255,0.14)',
        '--wp-shadow-panel': light ? '0 24px 60px -18px rgba(10,40,70,0.3), inset 0 0 0 1px rgba(255,255,255,0.7)' : '0 24px 60px -16px rgba(0,6,18,0.65), 0 0 0 1px rgba(170,235,255,0.18), inset 0 1px 0 rgba(235,255,255,0.28)',
        '--wp-accent-soft': alpha(a, light ? 0.14 : 0.16),
        '--wp-font': SANS,
        '--sk-font-display': SANS,
        '--sk-font-body': SANS,
        '--wp-radius-sm': '10px',
        '--wp-radius-md': '14px',
        '--wp-radius-lg': '22px',
        '--wp-ease': 'cubic-bezier(0.22, 1, 0.36, 1)',
        '--wp-dur-fast': '140ms',
        '--wp-dur-normal': '220ms',
      };
    }

    case 'paper': {
      const rule = light ? 'rgba(92, 126, 150, 0.18)' : 'rgba(255, 214, 160, 0.12)';
      const paperRule =
        o.style === 1
          ? `linear-gradient(${rule} 1px, transparent 0) 0 0/22px 22px, linear-gradient(90deg, ${rule} 1px, transparent 0) 0 0/22px 22px`
          : o.style === 2
            ? `radial-gradient(${alpha(a, 0.22)} 1px, transparent 1.4px) 0 0/18px 18px`
            : `repeating-linear-gradient(to bottom, transparent 0 25px, ${rule} 25px 26px)`;
      return {
        ...common,
        '--wp-canvas': mixHex(base, light ? '#c8b088' : '#000000', light ? 0.16 : 0.25),
        '--wp-surface-1': base,
        '--wp-surface-2': mixHex(base, light ? '#fffaf0' : '#000000', 0.4),
        '--wp-surface-3': mixHex(base, light ? '#cbb48b' : '#000000', 0.18),
        '--wp-sidebar': mixHex(base, light ? '#c6ab7e' : '#000000', light ? 0.14 : 0.22),
        '--wp-glass': base,
        '--wp-glass-rim': alpha('#5c3d1e', 0.15),
        '--wp-reading-pane': base,
        '--wp-glass-glint': 'transparent',
        '--wp-glass-lip': alpha('#ffffff', light ? 0.5 : 0.08),
        '--wp-glass-face': base,
        '--wp-title-glow': 'none',
        '--wp-hairline': light ? 'rgba(112, 80, 38, 0.14)' : 'rgba(255, 224, 180, 0.12)',
        '--wp-hairline-strong': light ? 'rgba(112, 80, 38, 0.28)' : 'rgba(255, 224, 180, 0.24)',
        '--wp-glass-border': 'transparent',
        '--wp-glass-hover': alpha(a, 0.07),
        '--wp-muted-soft': light ? 'rgba(112,80,38,0.07)' : 'rgba(255,224,180,0.07)',
        '--wp-quote-bg': light ? 'rgba(150,110,55,0.07)' : 'rgba(0,0,0,0.2)',
        '--wp-tab-active': mixHex(base, a, light ? 0.1 : 0.18),
        '--wp-tab-active-ring': 'none',
        '--wp-shadow-card': '0 2px 5px rgba(70, 44, 16, 0.09), 1px 1px 2px rgba(70, 44, 16, 0.07)',
        '--wp-shadow-panel': '3px 12px 28px rgba(60, 36, 12, 0.2), 1px 2px 5px rgba(60, 36, 12, 0.12)',
        '--wp-accent-soft': alpha(a, light ? 0.1 : 0.16),
        '--wp-font': SANS,
        '--sk-font-display': HAND,
        '--sk-font-body': SANS,
        '--wp-article-font': HAND,
        '--wp-article-title-font': HAND,
        '--wp-article-title-weight': '400',
        '--wp-article-rule': light ? 'rgba(112,80,38,0.16)' : 'rgba(255,224,180,0.12)',
        '--wp-radius-sm': '3px',
        '--wp-radius-md': '5px',
        '--wp-radius-lg': '7px',
        '--wp-ease': 'cubic-bezier(0.25, 0.8, 0.25, 1)',
        '--wp-dur-fast': '160ms',
        '--wp-dur-normal': '260ms',
        '--sk-paper-grid': paperRule,
      };
    }

    case 'board': {
      const metalLine = light ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.03)';
      return {
        ...common,
        '--wp-canvas': mixHex(base, '#000000', light ? 0.14 : 0.38),
        '--wp-surface-1': mixHex(base, '#ffffff', light ? 0.25 : 0.03),
        '--wp-surface-2': mixHex(base, '#000000', light ? 0.1 : 0.32),
        '--wp-surface-3': mixHex(base, '#ffffff', light ? 0.45 : 0.09),
        '--wp-sidebar': mixHex(base, '#000000', light ? 0.06 : 0.22),
        '--wp-glass': mixHex(base, '#000000', light ? 0 : 0.14),
        '--wp-glass-rim': alpha(a, 0.2),
        '--wp-reading-pane': mixHex(base, '#000000', light ? 0.12 : 0.35),
        '--wp-glass-glint': 'transparent',
        '--wp-glass-lip': light ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.14)',
        '--wp-glass-face': `repeating-linear-gradient(90deg, ${metalLine} 0 1px, transparent 1px 3px), ${mixHex(base, '#000000', light ? 0 : 0.15)}`,
        '--wp-title-glow': 'none',
        '--wp-hairline': light ? 'rgba(0,0,0,0.2)' : 'rgba(0,0,0,0.62)',
        '--wp-hairline-strong': light ? 'rgba(0,0,0,0.36)' : 'rgba(255,255,255,0.17)',
        '--wp-glass-border': light ? 'rgba(0,0,0,0.3)' : 'rgba(255,255,255,0.12)',
        '--wp-glass-hover': light ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)',
        '--wp-muted-soft': light ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.07)',
        '--wp-quote-bg': 'rgba(0,0,0,0.22)',
        '--wp-tab-active': a,
        '--wp-tab-active-ring': 'none',
        '--wp-shadow-card': light ? '0 2px 0 rgba(0,0,0,0.14), inset 0 1px 0 rgba(255,255,255,0.6)' : '0 3px 0 rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.08)',
        '--wp-shadow-panel': light ? '0 20px 40px -12px rgba(0,0,0,0.3), 0 4px 0 rgba(0,0,0,0.2)' : '0 22px 44px rgba(0,0,0,0.6), 0 4px 0 rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.12)',
        '--wp-accent-soft': alpha(a, light ? 0.18 : 0.14),
        '--wp-font': MONO,
        '--sk-font-display': MONO,
        '--sk-font-body': MONO,
        '--wp-radius-sm': '5px',
        '--wp-radius-md': '7px',
        '--wp-radius-lg': '10px',
        '--wp-ease': 'cubic-bezier(0.2, 0.85, 0.3, 1)',
        '--wp-dur-fast': '100ms',
        '--wp-dur-normal': '160ms',
      };
    }

    case 'vinyl': {
      const accentLabel = readable(base, o.label, 3);
      return {
        ...common,
        '--wp-canvas': mixHex(base, light ? '#b6896c' : '#000000', light ? 0.14 : 0.28),
        '--wp-surface-1': base,
        '--wp-surface-2': mixHex(base, light ? '#fff8f1' : '#000000', 0.32),
        '--wp-surface-3': mixHex(base, light ? '#d6ad91' : '#000000', 0.18),
        '--wp-sidebar': mixHex(base, light ? '#d8b199' : '#000000', light ? 0.16 : 0.2),
        '--wp-glass': base,
        '--wp-glass-rim': alpha(a, 0.3),
        '--wp-reading-pane': mixHex(base, light ? '#fff8f0' : '#000000', 0.25),
        '--wp-glass-glint': 'transparent',
        '--wp-glass-lip': 'rgba(255,255,255,0.25)',
        '--wp-glass-face': base,
        '--wp-title-glow': 'none',
        '--wp-hairline': light ? 'rgba(96, 42, 30, 0.14)' : 'rgba(255, 206, 178, 0.13)',
        '--wp-hairline-strong': light ? 'rgba(96, 42, 30, 0.28)' : 'rgba(255, 206, 178, 0.26)',
        '--wp-glass-border': light ? 'rgba(96,42,30,0.18)' : 'rgba(255,206,178,0.2)',
        '--wp-glass-hover': alpha(a, 0.08),
        '--wp-muted-soft': alpha(a, 0.09),
        '--wp-quote-bg': light ? 'rgba(120,60,40,0.06)' : 'rgba(0,0,0,0.22)',
        '--wp-tab-active': mixHex(base, accentLabel, light ? 0.12 : 0.2),
        '--wp-tab-active-ring': `inset 0 0 0 1px ${alpha(accentLabel, 0.4)}`,
        '--wp-shadow-card': light ? '0 4px 14px rgba(80,35,20,0.1)' : '0 6px 18px rgba(0,0,0,0.32)',
        '--wp-shadow-panel': light ? '0 20px 44px rgba(80,35,20,0.22)' : '0 22px 48px rgba(0,0,0,0.5)',
        '--wp-accent-soft': alpha(a, 0.13),
        '--wp-font': SANS,
        '--sk-font-display': SERIF,
        '--sk-font-body': SANS,
        '--wp-article-font': SERIF,
        '--wp-article-title-font': SERIF,
        '--wp-article-title-weight': '700',
        '--wp-article-rule': light ? 'rgba(96,42,30,0.18)' : 'rgba(255,206,178,0.16)',
        '--wp-radius-sm': '10px',
        '--wp-radius-md': '16px',
        '--wp-radius-lg': '24px',
        '--wp-ease': 'cubic-bezier(0.25, 0.8, 0.25, 1)',
        '--wp-dur-fast': '170ms',
        '--wp-dur-normal': '260ms',
      };
    }

    case 'ink': {
      return {
        ...common,
        '--wp-canvas': mixHex(base, light ? '#cbd4c4' : '#000000', light ? 0.35 : 0.28),
        '--wp-surface-1': base,
        '--wp-surface-2': mixHex(base, light ? '#dde5d8' : '#284d57', 0.45),
        '--wp-surface-3': mixHex(base, light ? '#c4d1bf' : '#0c1e24', 0.3),
        '--wp-sidebar': mixHex(base, light ? '#d4ddce' : '#1b3b44', light ? 0.35 : 0.4),
        '--wp-glass': base,
        '--wp-glass-rim': alpha(a, 0.2),
        '--wp-reading-pane': base,
        '--wp-glass-glint': 'transparent',
        '--wp-glass-lip': 'transparent',
        '--wp-glass-face': base,
        '--wp-title-glow': 'none',
        '--wp-hairline': light ? 'rgba(45, 70, 65, 0.14)' : 'rgba(215, 235, 225, 0.13)',
        '--wp-hairline-strong': light ? 'rgba(45, 70, 65, 0.28)' : 'rgba(215, 235, 225, 0.26)',
        '--wp-glass-border': 'transparent',
        '--wp-glass-hover': light ? 'rgba(40, 75, 68, 0.06)' : 'rgba(220,240,230,0.06)',
        '--wp-muted-soft': light ? 'rgba(40,75,68,0.07)' : 'rgba(220,240,230,0.07)',
        '--wp-quote-bg': light ? 'rgba(40,75,68,0.05)' : 'rgba(0,0,0,0.2)',
        '--wp-tab-active': light ? 'rgba(168, 44, 28, 0.09)' : 'rgba(242, 178, 148, 0.13)',
        '--wp-tab-active-ring': 'none',
        '--wp-shadow-card': '0 2px 8px rgba(30, 48, 44, 0.06)',
        '--wp-shadow-panel': light ? '0 18px 40px rgba(24, 42, 38, 0.2)' : '0 20px 44px rgba(0,0,0,0.45)',
        '--wp-accent-soft': alpha(a, light ? 0.1 : 0.16),
        '--wp-font': SANS,
        '--sk-font-display': HAND,
        '--sk-font-body': SANS,
        '--wp-article-font': SERIF,
        '--wp-article-title-font': HAND,
        '--wp-article-title-weight': '400',
        '--wp-article-rule': light ? 'rgba(45,70,65,0.16)' : 'rgba(215,235,225,0.14)',
        '--wp-radius-sm': '4px',
        '--wp-radius-md': '6px',
        '--wp-radius-lg': '10px',
        '--wp-ease': 'cubic-bezier(0.16, 0.84, 0.44, 1)',
        '--wp-dur-fast': '220ms',
        '--wp-dur-normal': '360ms',
      };
    }

    case 'print': {
      const hard = `${Math.max(2, Math.round(o.offset * 0.7))}px ${Math.max(2, Math.round(o.offset * 0.7))}px 0 ${o.red}`;
      return {
        ...common,
        '--wp-canvas': light ? mixHex(base, '#f5d97e', 0.25) : mixHex(base, '#000000', 0.2),
        '--wp-surface-1': base,
        '--wp-surface-2': light ? mixHex(base, '#ffffff', 0.55) : mixHex(base, '#ffffff', 0.08),
        '--wp-surface-3': light ? mixHex(base, accent, 0.12) : mixHex(base, accent, 0.3),
        '--wp-sidebar': light ? mixHex(base, accent, 0.06) : mixHex(base, '#000000', 0.18),
        '--wp-glass': base,
        '--wp-glass-rim': a,
        '--wp-reading-pane': base,
        '--wp-glass-glint': 'transparent',
        '--wp-glass-lip': 'transparent',
        '--wp-glass-face': base,
        '--wp-title-glow': 'none',
        '--wp-hairline': light ? 'rgba(31, 54, 181, 0.22)' : 'rgba(255, 220, 98, 0.25)',
        '--wp-hairline-strong': fg,
        '--wp-glass-border': fg,
        '--wp-glass-hover': light ? mixHex(base, accent, 0.1) : mixHex(base, accent, 0.25),
        '--wp-muted-soft': light ? mixHex(base, accent, 0.1) : 'rgba(255,255,255,0.12)',
        '--wp-quote-bg': light ? mixHex(base, accent, 0.07) : 'rgba(0,0,0,0.25)',
        '--wp-tab-active': light ? accent : mixHex(base, accent, 0.45),
        '--wp-tab-active-ring': `2px solid ${fg}`,
        '--wp-shadow-card': hard,
        '--wp-shadow-panel': `${o.offset}px ${o.offset}px 0 ${o.red}`,
        '--wp-accent-soft': light ? mixHex(base, accent, 0.14) : 'rgba(255,220,98,0.16)',
        '--wp-font': SANS,
        '--sk-font-display': SANS,
        '--sk-font-body': SANS,
        '--wp-article-title-weight': '800',
        '--wp-radius-sm': '2px',
        '--wp-radius-md': '3px',
        '--wp-radius-lg': '5px',
        '--wp-ease': 'cubic-bezier(0.2, 0.9, 0.2, 1)',
        '--wp-dur-fast': '110ms',
        '--wp-dur-normal': '170ms',
      };
    }
  }
}
