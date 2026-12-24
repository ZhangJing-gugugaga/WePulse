/**
 * 应用内在线更新状态钩子（主面板与设置页共用）。
 *
 * - 支持启动后静默检查（失败不打扰、忽略版本不弹窗）
 * - 支持手动点击「检查更新」、显示下载进度条、以及「暂不更新 / 忽略此版本」
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { EVT, type UpdateCheckView, type UpdateProgressPayload } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { listenEvent } from '../ipc/events';
import { toAppError } from './labels';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatUpdateProgress(progress: UpdateProgressPayload | null): string {
  if (!progress) return '正在准备下载…';
  if (progress.phase === 'installing') return '下载完成，正在安装并重启…';
  if (progress.total && progress.total > 0) {
    const pct = Math.min(100, Math.round((progress.downloaded / progress.total) * 100));
    return `正在下载 ${pct}% · ${formatUpdateBytes(progress.downloaded)} / ${formatUpdateBytes(progress.total)}`;
  }
  return `正在下载 ${formatUpdateBytes(progress.downloaded)}…`;
}

export function updateProgressRatio(progress: UpdateProgressPayload | null): number | null {
  if (!progress) return null;
  if (progress.phase === 'installing') return 1;
  if (!progress.total || progress.total <= 0) return null;
  return Math.max(0.03, Math.min(1, progress.downloaded / progress.total));
}

export interface UseUpdaterOptions {
  /** 是否在挂载后延迟静默检查一次（默认 false，仅主面板开启） */
  autoCheck?: boolean;
  /** 静默检查延迟毫秒数 */
  delayMs?: number;
}

export function useUpdater(options: UseUpdaterOptions = {}) {
  const { autoCheck = false, delayMs = 5000 } = options;
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  const [info, setInfo] = useState<UpdateCheckView | null>(null);
  const [progress, setProgress] = useState<UpdateProgressPayload | null>(null);
  const [error, setError] = useState('');
  const [dismissedSession, setDismissedSession] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const off = listenEvent(EVT.updateProgress, (payload) => {
      if (!mounted.current) return;
      setProgress(payload);
      setPhase(payload.phase === 'installing' ? 'installing' : 'downloading');
    });
    return () => {
      mounted.current = false;
      off();
    };
  }, []);

  const check = useCallback(async (manual = true) => {
    if (manual) {
      setPhase('checking');
      setError('');
      setDismissedSession(false);
    }
    try {
      const res = await invokeCmd('update_check', { manual });
      if (!mounted.current) return res;
      setInfo(res);
      if (res.available && !res.ignored) {
        setPhase('available');
      } else if (manual) {
        setPhase('up-to-date');
      } else {
        setPhase('idle');
      }
      return res;
    } catch (e) {
      if (!mounted.current) return null;
      if (manual) {
        const appErr = toAppError(e);
        setError([appErr.userMessage, appErr.nextAction].filter(Boolean).join(' · '));
        setPhase('error');
      } else {
        setPhase('idle');
      }
      return null;
    }
  }, []);

  useEffect(() => {
    if (!autoCheck) return;
    const timer = window.setTimeout(() => {
      void check(false);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [autoCheck, delayMs, check]);

  const install = useCallback(async () => {
    setError('');
    setProgress({ phase: 'downloading', downloaded: 0 });
    setPhase('downloading');
    try {
      await invokeCmd('update_install', {});
      if (mounted.current) {
        setPhase('installing');
      }
    } catch (e) {
      if (!mounted.current) return;
      const appErr = toAppError(e);
      setError([appErr.userMessage, appErr.nextAction].filter(Boolean).join(' · '));
      setPhase('error');
    }
  }, []);

  const dismissOnce = useCallback(() => {
    setDismissedSession(true);
  }, []);

  const ignoreVersion = useCallback(async () => {
    const version = info?.version;
    setDismissedSession(true);
    setPhase('idle');
    if (!version) return;
    try {
      await invokeCmd('cfg_patch', { patch: { advanced: { updateIgnoredVersion: version } } });
    } catch {
      /* 写入失败时至少本次会话内不再提示 */
    }
  }, [info?.version]);

  return {
    phase,
    info,
    progress,
    error,
    dismissedSession,
    check,
    install,
    dismissOnce,
    ignoreVersion,
  };
}
