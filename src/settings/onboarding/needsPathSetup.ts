/**
 * 「是否需要成员手工指定聊天记录存放位置」的纯判定（无 React 依赖，可单测）。
 *
 * 出现时机：
 * - 后端明确给了 `needPathSetup=true`；
 * - 或 `available=false` 但 `wxVersion` 有值（说明电脑上的微信是装了的，只是找不到数据）。
 *
 * 只要判定为真，界面就必须展示路径配置指引页，而不是「连接失败」死胡同。
 */

import type { WxDetect } from '../../ipc/contract';

export function needsPathSetup(detect: WxDetect | null | undefined): boolean {
  if (!detect) return false;
  if (detect.available) return false;
  if (detect.needPathSetup === true) return true;
  return typeof detect.wxVersion === 'string' && detect.wxVersion.length > 0;
}
