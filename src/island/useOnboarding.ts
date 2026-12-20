/**
 * 首次引导的启动编排：首次运行自动打开设置窗口 + 引导未完成时的可跳过入口。
 *
 * 背景（真机反馈）：装好后用户只看到一个不好用的悬浮条，「0 指引」。
 * 这里保证：首次进入已激活的清单时可打开设置引导，
 * 并且在引导完成前，灵动岛始终留一个显眼但可跳过的入口。
 *
 * 纪律：
 * - 只在引导**未完成**时自动弹设置窗口；完成后永不自动弹。
 * - 同一进程内只自动弹一次（避免每次窗口重建都弹）。
 * - 全部日常用语，禁技术术语。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { EVT } from '../ipc/contract';
import { listenEvent } from '../ipc/events';
import { invokeCmd } from '../ipc/client';
import { isOnboardDone, shouldAutoOpenSettings } from './onboardingLogic';

export { isOnboardDone, shouldAutoOpenSettings };

/** 同一进程内只自动弹一次的标记（模块级，跨组件重挂载保持） */
let autoOpened = false;

/** 仅供测试 / 调试：重置「已自动弹过」的标记 */
export function resetAutoOpenFlag(): void {
  autoOpened = false;
}

export interface OnboardingState {
  /** 引导是否未完成（未完成时展示入口） */
  pending: boolean;
  /** 是否刚刚自动打开过设置窗口（用于一次性提示） */
  justOpened: boolean;
  /** 打开设置窗口 */
  openSettings: () => void;
  /** 成员主动关掉入口后隐藏（可跳过） */
  dismissed: boolean;
  dismiss: () => void;
}

/**
 * 引导状态与设置入口。
 * 挂载时读一次 `app_info` + `cfg_get`，判定是否需要自动打开设置窗口。
 */
export function useOnboarding(): OnboardingState {
  const [pending, setPending] = useState(false);
  const [justOpened, setJustOpened] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    void (async () => {
      let info: { firstRun?: boolean } | null = null;
      let cfg: { localList?: boolean; onboardStep?: number; onboardDone?: boolean } | null = null;
      try {
        info = await invokeCmd('app_info', {});
      } catch {
        /* 拿不到应用信息时只看配置 */
      }
      try {
        cfg = await invokeCmd('cfg_get', {});
      } catch {
        /* 拿不到配置时按未完成处理但不自动弹窗 */
      }
      if (!mounted.current) return;

      const done = isOnboardDone(cfg);
      setPending(!done && !cfg?.localList);

      // 隐藏的预建清单不能在后台调用会激活窗口的 settings_open。
      if (!autoOpened && !document.hidden && document.hasFocus() && shouldAutoOpenSettings(info, cfg)) {
        autoOpened = true;
        try {
          await invokeCmd('settings_open', {});
          if (mounted.current) setJustOpened(true);
        } catch {
          /* 设置窗口打不开时保留灵动岛上的入口，不打扰成员 */
          autoOpened = false;
        }
      }
    })();
  }, []);

  useEffect(() => listenEvent(EVT.settingsChanged, () => {
    void invokeCmd('cfg_get', {}).then(cfg => setPending(!cfg.onboardDone && !cfg.localList)).catch(() => {});
  }), []);

  const openSettings = useCallback(() => {
    void invokeCmd('settings_open', {}).catch(() => {
      /* 设置窗口打不开时不影响清单 */
    });
  }, []);

  const dismiss = useCallback(() => setDismissed(true), []);

  return { pending, justOpened, openSettings, dismissed, dismiss };
}
