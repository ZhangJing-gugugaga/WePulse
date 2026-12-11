/**
 * 「是否需要成员手工指定聊天记录存放位置」的纯判定（无 React 依赖，可单测）。
 *
 * 与后端语义严格对齐：
 * - `needPathSetup=true`：完全找不到数据根 / 压根没装微信 → 展示路径配置指引页；
 * - `needPathSetup=false` 且 `available=false`：数据根已找到但里面还没有帐号目录
 *   （`reason.code` 为 `WX_NOT_LOGGED_IN`）→ 引导成员先登录微信，**不要**渲染成「连接失败」；
 * - `needPathSetup=false` 且 `available=true`：正常。
 *
 * 前端不得把所有 `available=false` 一律渲染成「连接失败」。
 */

import type { WxDetect } from '../../ipc/contract';

/** 是否展示「告诉我们聊天记录放在哪」的路径配置指引页 */
export function needsPathSetup(detect: WxDetect | null | undefined): boolean {
  if (!detect) return false;
  if (detect.available) return false;
  // 后端已稳定输出该字段；仅在缺失（老版本后端）时用「装了微信但连不上」兜底
  if (typeof detect.needPathSetup === 'boolean') return detect.needPathSetup;
  return typeof detect.wxVersion === 'string' && detect.wxVersion.length > 0;
}

/**
 * 数据根已找到、但里面还没有帐号目录（成员还没登录微信）。
 * 这时既不是路径问题，也不是「连接失败」，要引导登录。
 */
export function isNotLoggedInYet(detect: WxDetect | null | undefined): boolean {
  if (!detect) return false;
  if (detect.available) return false;
  if (needsPathSetup(detect)) return false;
  return detect.reason?.code === 'WX_NOT_LOGGED_IN';
}
