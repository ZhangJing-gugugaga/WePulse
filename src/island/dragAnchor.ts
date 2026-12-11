/**
 * 拖动贴边的锚点判定（纯函数，无 IO，单测见 `tests/fe/dragAnchor.test.ts`）。
 *
 * 真机反馈：「稍微移动就从上面吸附到下面，抽搐瞬移」。
 * 根因有两条，都在这里解决：
 *
 * 1. **坐标系用错**：旧实现用 `window.innerWidth/innerHeight`，
 *    而灵动岛窗口本身只有 320×40 —— 判距全在窗口内部算，
 *    于是手指稍微一动，「离上边」「离下边」就互相反超，anchor 反复横跳。
 *    现在一律用**屏幕坐标**（`screenX/screenY` + 屏幕可用尺寸）判定。
 *
 * 2. **没有迟滞（hysteresis）**：即使坐标正确，两条边距离接近时仍会来回跳。
 *    现在要求「候选边的距离比当前边的距离至少近 `SWITCH_MARGIN_PX`」才允许换边，
 *    微小位移不会切 anchor。
 *
 * 另外，拖动过程中**不写 React state**（由 IslandShell 缓存在 ref 里），
 * 松手后一次性提交 anchor / offset，DOM 侧因此不会在拖动中抖动。
 */

import type { Anchor } from '../ipc/contract';

/** 判定「开始拖动」的最小位移（像素）。低于它视为点击，不算拖动。 */
export const DRAG_THRESHOLD_PX = 8;

/**
 * 换边迟滞：新候选边的距离必须比当前边至少近这么多像素才允许切换。
 * 取 32px：既能让明确拖到另一边时顺畅换边，又能让手抖级别的位移保持原边。
 */
export const SWITCH_MARGIN_PX = 32;

/** 判定用的屏幕可用区尺寸 */
export interface ScreenRect {
  width: number;
  height: number;
}

/** 判定用的指针位置（**屏幕坐标**，不是窗口内坐标） */
export interface ScreenPoint {
  x: number;
  y: number;
}

/** 四条边各自到指针的距离 */
export interface EdgeDistances {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 算出指针到屏幕四条边的距离（负数钳到 0，越界不影响判定） */
export function edgeDistances(point: ScreenPoint, screen: ScreenRect): EdgeDistances {
  const w = Math.max(1, screen.width);
  const h = Math.max(1, screen.height);
  const clamp = (v: number): number => (v < 0 ? 0 : v);
  return {
    top: clamp(point.y),
    bottom: clamp(h - point.y),
    left: clamp(point.x),
    right: clamp(w - point.x),
  };
}

/** 距离最近的边（不带迟滞，仅用于「从零开始选边」） */
export function nearestAnchor(dist: EdgeDistances): Anchor {
  // 顺序固定，保证等距时结果稳定（不会因为浮点误差随机换边）
  let best: Anchor = 'top';
  let bestDist = dist.top;
  (['bottom', 'left', 'right'] as const).forEach((edge) => {
    if (dist[edge] < bestDist) {
      best = edge;
      bestDist = dist[edge];
    }
  });
  return best;
}

/**
 * 带迟滞的选边：
 * - 候选边就是「最近的边」；
 * - 只有当候选边比当前边近至少 `SWITCH_MARGIN_PX` 时才换边，否则保持当前边。
 */
export function pickAnchorWithHysteresis(
  point: ScreenPoint,
  screen: ScreenRect,
  current: Anchor,
  margin: number = SWITCH_MARGIN_PX,
): Anchor {
  const dist = edgeDistances(point, screen);
  const candidate = nearestAnchor(dist);
  if (candidate === current) return current;
  const gain = dist[current] - dist[candidate];
  return gain >= margin ? candidate : current;
}

/**
 * 由锚点与指针位置算 offset（相对屏幕中线的偏移，像素）。
 * - 上下贴边：水平方向相对屏幕中线；
 * - 左右贴边：垂直方向相对屏幕中线。
 */
export function pickOffset(anchor: Anchor, point: ScreenPoint, screen: ScreenRect): number {
  const w = Math.max(1, screen.width);
  const h = Math.max(1, screen.height);
  const raw =
    anchor === 'top' || anchor === 'bottom'
      ? point.x - w / 2
      : point.y - h / 2;
  return Math.round(raw);
}

/** 位移是否已经达到「开始拖动」的阈值 */
export function isDragStarted(dx: number, dy: number, threshold: number = DRAG_THRESHOLD_PX): boolean {
  return Math.hypot(dx, dy) >= threshold;
}
