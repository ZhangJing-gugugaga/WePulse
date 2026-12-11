/**
 * 剪贴板写入（优先走 Tauri 插件，浏览器/mock 环境回退到 Web API）。
 *
 * 失败时返回 false，由调用方给出「复制没成功，请手动选中复制」的提示。
 */

export async function writeClipboard(text: string): Promise<boolean> {
  // 1. 真实宿主：Tauri 剪贴板插件
  try {
    const mod = await import('@tauri-apps/plugin-clipboard-manager');
    await mod.writeText(text);
    return true;
  } catch {
    /* 浏览器或 mock 环境，继续走 Web API */
  }

  // 2. Web Clipboard API（需要安全上下文）
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 继续走兜底 */
  }

  // 3. 兜底：隐藏 textarea + execCommand
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
