/**
 * 首次引导判定的纯函数（无 React / 无 IPC 依赖，单测见 `tests/fe/onboarding.test.ts`）。
 *
 * 背景（真机反馈）：装好后用户只看到一个不好用的悬浮条，「0 指引」。
 * 这里只负责判定「该不该自动把设置窗口打开」，实际打开动作在 `useOnboarding.ts`。
 */

/** 引导是否已完成（完成后不再自动弹设置窗，也不再显示入口） */
export function isOnboardDone(cfg: { onboardDone?: boolean } | null | undefined): boolean {
  return cfg?.onboardDone === true;
}

/**
 * 是否应当自动打开设置窗口：
 * `app_info.firstRun=true`，或 `cfg.onboardStep=0 && !cfg.onboardDone`。
 *
 * - 引导已完成 → 永不自动弹；
 * - 引导做到中途（非第 1 步）→ 不自动弹，避免打断成员；
 * - 拿不到应用信息或配置 → 不自动弹，只保留灵动岛上的入口。
 */
export function shouldAutoOpenSettings(
  info: { firstRun?: boolean } | null | undefined,
  cfg: { localList?: boolean; onboardStep?: number; onboardDone?: boolean } | null | undefined,
): boolean {
  if (cfg?.localList || isOnboardDone(cfg)) return false;
  if (info?.firstRun === true) return true;
  return cfg?.onboardStep === 0;
}

/** 深链可直达偏好，未完成时侧栏仍提供继续入口。 */
export function settingsEntry(current: 'loading' | 'settings' | 'onboard',
  cfg: { onboardDone?: boolean; localList?: boolean }, initialSection?: string | null) {
  const direct = current === 'loading' && (cfg.localList || !!initialSection);
  const settings = cfg.onboardDone || current === 'settings' || direct;
  return { mode: settings ? 'settings' as const : 'onboard' as const, resume: !cfg.onboardDone };
}
