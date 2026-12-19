/**
 * 拖动贴边的**前端配合**（后端是权威判定方）。
 *
 * 分工（与后端对齐）：
 * - 后端：`island_layout` 收到 `dragX` / `dragY` 后，用自己的屏幕几何换算成屏幕绝对坐标，
 *   做「最近边 + 48 DIP 吸附区」判定并算出偏移；松手时
 *   位置跟随桌面刷新缓出，清单自由停靠、`reduceMotion` 时直接落位。
 * - 前端：**只上报指针在岛窗口内的 CSS 坐标**，不自己算 anchor / offset，
 *   也不要用 `cfg_patch` 回写 `display.anchor/offset`
 *   （那里用的是窗口相对坐标，会把后端算好的权威值覆盖成错的）。
 *
 * 旧实现为什么抽搐（真机反馈「稍微移动就从上面吸附到下面」）：
 * 1. 用 `window.innerWidth/innerHeight` 取最近边 —— 岛窗口本身很小，
 *    指针上下挪 1px 就 top↔bottom 翻转；
 * 2. 拖动中每帧 `setAnchor`/`setOffset`，反复触发 `island_layout`；
 * 3. 松手后 `cfg_patch` 用窗口相对坐标覆盖后端权威值。
 * 三条现在都由「前端只报坐标 + 后端权威判定」根除。
 */

/** 判定「开始拖动」的最小位移（像素）。低于它视为点击，不算拖动。 */
export const DRAG_THRESHOLD_PX = 8;

/** 位移是否已经达到「开始拖动」的阈值 */
export function isDragStarted(dx: number, dy: number, threshold: number = DRAG_THRESHOLD_PX): boolean {
  return Math.hypot(dx, dy) >= threshold;
}

/**
 * 上报给后端的拖动坐标：指针在**岛窗口内**的 CSS 坐标。
 * 直接取 `pointermove` 的 `clientX/clientY` 即可（相对岛窗口），
 * 由后端用自己的屏幕几何换算成屏幕绝对坐标。
 */
export interface DragPoint {
  dragX: number;
  dragY: number;
}

/** 从指针事件取出要上报的坐标 */
export function toDragPoint(clientX: number, clientY: number): DragPoint {
  return { dragX: Math.round(clientX), dragY: Math.round(clientY) };
}

export const SNAP_ZONE_DIP = 48;
export function outsideSnapZone(edgeDistances: number[], scale = 1): boolean {
  return Math.min(...edgeDistances) > SNAP_ZONE_DIP * scale;
}
